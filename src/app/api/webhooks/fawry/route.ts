import { NextRequest, NextResponse } from "next/server";
import { getSupabaseServiceClient } from "@/lib/supabase-server";
import { getFawryConfig, money, verifyFawryNotification } from "@/lib/fawry";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  try {
    if (process.env.FAWRY_REFERENCE_ENABLED !== "true") return NextResponse.json({ ok: false }, { status: 503 });
    const config = getFawryConfig();
    const body = await req.json().catch(() => null) as Record<string, unknown> | null;
    if (!body) return NextResponse.json({ ok: false }, { status: 400 });
    let valid = false;
    try { valid = verifyFawryNotification(body, config.secureKey); } catch { valid = false; }
    if (!valid) return NextResponse.json({ ok: false }, { status: 401 });

    const merchantRefNum = String(body.merchantRefNumber || "");
    const fawryRefNumber = String(body.fawryRefNumber || "");
    const orderStatus = String(body.orderStatus || "").toUpperCase();
    const paymentMethod = String(body.paymentMethod || "").toUpperCase();
    if (!merchantRefNum || !fawryRefNumber || paymentMethod !== "PAYATFAWRY") return NextResponse.json({ ok: false }, { status: 400 });

    const admin = getSupabaseServiceClient();
    const { data: payment } = await admin.from("payments")
      .select("id, order_id, amount, status, fawry_ref_number")
      .eq("provider", "fawry").eq("merchant_ref_num", merchantRefNum).maybeSingle();
    if (!payment) return NextResponse.json({ ok: false }, { status: 404 });
    if (money(payment.amount) !== money(body.orderAmount)) return NextResponse.json({ ok: false }, { status: 409 });
    if (payment.fawry_ref_number && payment.fawry_ref_number !== fawryRefNumber) return NextResponse.json({ ok: false }, { status: 409 });

    const mapped =
      orderStatus === "PAID" ? "paid" :
      orderStatus === "EXPIRED" ? "expired" :
      orderStatus === "CANCELED" || orderStatus === "CANCELLED" ? "cancelled" :
      orderStatus === "REFUNDED" || orderStatus === "PARTIAL_REFUNDED" ? "refunded" :
      orderStatus === "FAILED" ? "failed" : "pending";

    // A paid payment is terminal; late expiry/failure notifications must not downgrade it.
    if (payment.status !== "paid") {
      const now = new Date().toISOString();
      const paymentUpdate = await admin.from("payments").update({
        status: mapped, fawry_ref_number: fawryRefNumber,
        paid_at: mapped === "paid" ? (body.paymentTime ? new Date(Number(body.paymentTime)).toISOString() : now) : null,
        updated_at: now,
      }).eq("id", payment.id);
      if (paymentUpdate.error) return NextResponse.json({ ok: false }, { status: 500 });
      const orderUpdate = await admin.from("orders").update({
        payment_status: mapped, payment_provider: "fawry",
      }).eq("id", payment.order_id);
      if (orderUpdate.error) return NextResponse.json({ ok: false }, { status: 500 });
    }

    const eventId = String(body.requestId || `${merchantRefNum}:${orderStatus}:${String(body.paymentTime || "")}`);
    const event = await admin.from("payment_events").insert({
      provider: "fawry", provider_event_id: eventId, payment_id: payment.id,
      event_type: orderStatus, payload: body,
    });
    if (event.error && event.error.code !== "23505") return NextResponse.json({ ok: false }, { status: 500 });
    return new NextResponse(null, { status: 200 });
  } catch (error) {
    console.error("fawry webhook error", error);
    return NextResponse.json({ ok: false }, { status: 500 });
  }
}
