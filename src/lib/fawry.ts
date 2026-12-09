import "server-only";
import { createHash, timingSafeEqual } from "node:crypto";

export function getFawryConfig() {
  const merchantCode = process.env.FAWRY_MERCHANT_CODE?.trim();
  const secureKey = process.env.FAWRY_SECURE_KEY?.trim();
  const environment = process.env.FAWRY_ENV === "production" ? "production" : "staging";
  if (!merchantCode || !secureKey) throw new Error("FAWRY_CONFIGURATION_MISSING");
  return {
    merchantCode, secureKey, environment,
    chargeUrl: environment === "production"
      ? "https://www.atfawry.com/ECommerceWeb/api/payments/charge"
      : "https://atfawry.fawrystaging.com/ECommerceWeb/api/payments/charge",
  } as const;
}
export function sha256(value: string) {
  return createHash("sha256").update(value, "utf8").digest("hex");
}
export function safeHexEqual(actual: string, expected: string) {
  if (!/^[a-f0-9]{64}$/i.test(actual) || !/^[a-f0-9]{64}$/i.test(expected)) return false;
  const a = Buffer.from(actual, "hex"), b = Buffer.from(expected, "hex");
  return a.length === b.length && timingSafeEqual(a, b);
}
export function money(value: unknown) {
  const n = Number(value);
  if (!Number.isFinite(n)) throw new Error("INVALID_PAYMENT_AMOUNT");
  return n.toFixed(2);
}
export function createFawryChargeSignature(input: { merchantCode: string; merchantRefNum: string; paymentMethod: "PAYATFAWRY"; amount: string; secureKey: string }) {
  return sha256(input.merchantCode + input.merchantRefNum + input.paymentMethod + input.amount + input.secureKey);
}
export function verifyFawryNotification(body: Record<string, unknown>, secureKey: string) {
  const ref = String(body.fawryRefNumber || "");
  const merchantRef = String(body.merchantRefNumber || "");
  const paymentAmount = money(body.paymentAmount);
  const orderAmount = money(body.orderAmount);
  const status = String(body.orderStatus || "");
  const method = String(body.paymentMethod || "");
  const paymentReference = String(body.paymentRefrenceNumber || "");
  const expected = sha256(ref + merchantRef + paymentAmount + orderAmount + status + method + paymentReference + secureKey);
  return safeHexEqual(String(body.messageSignature || ""), expected);
}
