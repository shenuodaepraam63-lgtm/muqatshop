import { randomInt } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { getSupabaseServiceClient } from "@/lib/supabase-server";
import { createFawryChargeSignature, getFawryConfig, money } from "@/lib/fawry";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
function fail(message: string, status = 400) { return NextResponse.json({ ok: false, error: message }, { status }); }
function makeMerchantRefNum() { return `${Date.now()}${randomInt(10, 100)}`; }

export async function POST(req: NextRequest) {
  try {
    if (process.env.FAWRY_REFERENCE_ENABLED !== "true") return fail("الدفع بفوري غير مفعّل حاليًا", 503);
    const token = (req.headers.get("authorization") || "").replace(/^Bearer\\s+/i, "").trim();
    if (!token) return fail("يجب تسجيل الدخول", 401);
    const admin = getSupabaseServiceClient();
    const { data: { user }, error: authError } = await admin.auth.getUser(token);
    if (authError || !user?.id) return fail("جلسة غير صالحة", 401);
    const body = await req.json().catch(() => null) as { orderId?: string } | null;
    const orderId = String(body?.orderId || "").trim();
    if (!orderId) return fail("معرّف الطلب مطلوب");
    const { data: order } = await admin.from("orders")
      .select("id, order_number, customer_name, customer_email, customer_id, phone, total, payment_method, payment_status")
      .eq("id", orderId).maybeSingle();
    if (!order) return fail("الطلب غير موجود", 404);
    const ownsOrder = (order.customer_id && order.customer_id === user.id) ||
      (user.email && String(order.customer_email || "").toLowerCase() === user.email.toLowerCase());
    if (!ownsOrder) return fail("الطلب غير موجود", 404);
    if (order.payment_method !== "fawry_reference") return fail("طريقة الدفع لهذا الطلب ليست فوري", 409);
    if (order.payment_status === "paid") return fail("تم دفع هذا الطلب بالفعل", 409);
    if (!order.customer_email) return fail("أضف بريدًا إلكترونيًا صالحًا إلى حسابك قبل الدفع بفوري", 400);

    const config = getFawryConfig();
    const { data: existing } = await admin.from("payments")
      .select("id, merchant_ref_num, fawry_ref_number, amount, status, expires_at")
      .eq("order_id", orderId).maybeSingle();
    if (existing?.status === "paid") return fail("تم دفع هذا الطلب بالفعل", 409);
    if (existing?.status === "pending" && existing.fawry_ref_number) {
      return NextResponse.json({ ok: true, orderNumber: order.order_number, referenceNumber: existing.fawry_ref_number, amount: money(existing.amount), expiresAt: existing.expires_at, status: "pending" });
    }
    if (existing?.status === "pending") return fail("عملية الدفع قيد الإنشاء بالفعل. حاول بعد قليل.", 409);

    const amount = money(order.total);
    const merchantRefNum = makeMerchantRefNum();
    const expiresAt = new Date(Date.now() + 24 * 60 * 60 * 1000);
    const paymentRow = {
      order_id: orderId, provider: "fawry", method: "PAYATFAWRY",
      merchant_ref_num: merchantRefNum, fawry_ref_number: null,
      amount, currency: "EGP", status: "pending",
      expires_at: expiresAt.toISOString(), updated_at: new Date().toISOString(),
    };
    const saved = existing
      ? await admin.from("payments").update(paymentRow).eq("id", existing.id).select("id").single()
      : await admin.from("payments").insert(paymentRow).select("id").single();
    if (saved.error || !saved.data?.id) {
      console.error("fawry payment record failed", saved.error);
      return fail("تعذر تجهيز عملية الدفع", 500);
    }
    const signature = createFawryChargeSignature({
      merchantCode: config.merchantCode, merchantRefNum,
      paymentMethod: "PAYATFAWRY", amount, secureKey: config.secureKey,
    });
    const chargePayload = {
      merchantCode: config.merchantCode, merchantRefNum,
      customerName: String(order.customer_name || "Muqatshop Customer"),
      customerMobile: String(order.phone || ""),
      customerEmail: String(order.customer_email),
      paymentMethod: "PAYATFAWRY", amount, currencyCode: "EGP",
      language: "ar-eg", description: `Muqatshop order ${order.order_number}`,
      paymentExpiry: expiresAt.getTime(),
      chargeItems: [{ itemId: String(order.order_number), description: `Order ${order.order_number}`, price: amount, quantity: 1 }],
      signature,
    };
    let response: Response;
    try {
      response = await fetch(config.chargeUrl, {
        method: "POST", headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify(chargePayload), cache: "no-store", signal: AbortSignal.timeout(15000),
      });
    } catch (error) {
      await admin.from("payments").update({ status: "failed", updated_at: new Date().toISOString() }).eq("id", saved.data.id);
      console.error("fawry charge request failed", error);
      return fail("تعذر الاتصال بفوري. يمكنك إعادة المحاولة أو اختيار الدفع عند الاستلام.", 502);
    }
    const result = await response.json().catch(() => null) as Record<string, unknown> | null;
    const referenceNumber = String(result?.referenceNumber || "");
    if (!response.ok || Number(result?.statusCode) !== 200 || !referenceNumber) {
      await admin.from("payments").update({ status: "failed", provider_response: result || { httpStatus: response.status }, updated_at: new Date().toISOString() }).eq("id", saved.data.id);
      console.error("fawry charge rejected", { httpStatus: response.status, statusCode: result?.statusCode });
      return fail("لم تقبل فوري طلب الدفع. حاول مرة أخرى أو اختر الدفع عند الاستلام.", 502);
    }
    await admin.from("payments").update({
      fawry_ref_number: referenceNumber, provider_response: result, updated_at: new Date().toISOString(),
    }).eq("id", saved.data.id);
    return NextResponse.json({ ok: true, orderNumber: order.order_number, referenceNumber, amount, expiresAt: expiresAt.toISOString(), status: "pending" });
  } catch (error) {
    console.error("fawry create payment error", error);
    return fail("حدث خطأ غير متوقع أثناء تجهيز الدفع", 500);
  }
}
