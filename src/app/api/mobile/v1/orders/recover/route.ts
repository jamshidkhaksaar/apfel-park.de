import type { NextRequest } from "next/server";

import { getOrderByNumberAndEmail } from "@/lib/checkout";
import { sendMobileOrderRecoveryEmail } from "@/lib/email";
import {
  consumeMobileRateLimit,
  formatMobileOrderNumber,
  mobileError,
  mobileJson,
  signMobileReceiptToken,
} from "@/lib/mobile-api";
import { isValidEmail, sanitizeInput } from "@/lib/security";

export const dynamic = "force-dynamic";

const GENERIC_SUCCESS_MESSAGE_DE =
  "Falls eine passende Bestellung existiert, haben wir dir soeben einen Zugangslink per E-Mail gesendet.";

type RecoverPayload = {
  orderNumber?: unknown;
  email?: unknown;
};

export async function POST(request: NextRequest) {
  const limit = await consumeMobileRateLimit(request.headers, "order_recover", 6, 15 * 60);
  if (!limit.allowed) {
    return mobileError(
      "RATE_LIMITED",
      "Zu viele Anfragen. Bitte versuche es in einigen Minuten erneut.",
      429,
      { "Retry-After": String(limit.retryAfter) },
    );
  }

  let payload: RecoverPayload;
  try {
    payload = (await request.json()) as RecoverPayload;
  } catch {
    return mobileError("INVALID_JSON", "Ungültige Anfrage.", 400);
  }

  const orderNumber = sanitizeInput(typeof payload.orderNumber === "string" ? payload.orderNumber : "");
  const email = sanitizeInput(typeof payload.email === "string" ? payload.email : "").toLowerCase();

  if (!orderNumber || !isValidEmail(email)) {
    return mobileError(
      "INVALID_INPUT",
      "Bitte gib eine gültige Bestellnummer (z. B. #A-1042) und deine E-Mail-Adresse ein.",
      400,
    );
  }

  try {
    const matched = await getOrderByNumberAndEmail(orderNumber, email);
    if (matched) {
      // 48-hour recovery token bound strictly to the matched order ID.
      const receiptToken = signMobileReceiptToken(matched.id, { ttlSeconds: 48 * 60 * 60 });
      const encodedToken = encodeURIComponent(receiptToken);
      const webRecoveryUrl = `https://apfel-park.de/de/store/order/${matched.id}?token=${encodedToken}`;
      const appDeepLink = `apfelpark://order/${matched.id}?token=${encodedToken}`;
      const displayOrderNumber = formatMobileOrderNumber(orderNumber.replace(/^#?A?-?/i, "")) ?? orderNumber;

      const sent = await sendMobileOrderRecoveryEmail({
        to: email,
        orderNumber: displayOrderNumber,
        webRecoveryUrl,
        appDeepLink,
      });

      if (!sent.success) {
        console.error("Mobile order recovery email failed:", {
          orderId: matched.id,
          error: sent.error,
        });
      }
    }
  } catch (error) {
    // Log internally, never leak order existence or internal errors to caller.
    console.error("POST /api/mobile/v1/orders/recover failed:", error);
  }

  // Always return generic 200 to prevent order number / email enumeration.
  return mobileJson({ ok: true, messageDe: GENERIC_SUCCESS_MESSAGE_DE }, { cache: "private" });
}
