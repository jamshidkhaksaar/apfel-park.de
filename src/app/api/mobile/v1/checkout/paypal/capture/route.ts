import type { NextRequest } from "next/server";

import {
  getOrderForConfirmation,
  getPayPalCaptureExpectation,
  getPaymentMode,
  isOrderInProviderState,
  markOrderPaid,
} from "@/lib/checkout";
import { sendPurchaseTrackingEvents } from "@/lib/marketing";
import {
  consumeMobileRateLimit,
  extractBearerToken,
  formatMobileOrderNumber,
  isUuid,
  mobileError,
  mobileJson,
  verifyMobileReceiptToken,
} from "@/lib/mobile-api";
import { notifyPaidOrderAdmin } from "@/lib/order-notifications";
import { paypalCaptureIdentityMatches } from "@/lib/payment-coupon";

export const dynamic = "force-dynamic";

const getPayPalBaseUrl = () =>
  getPaymentMode() === "live" ? "https://api-m.paypal.com" : "https://api-m.sandbox.paypal.com";

const getPayPalAccessToken = async (): Promise<string> => {
  const clientId = process.env.PAYPAL_CLIENT_ID?.trim();
  const clientSecret = process.env.PAYPAL_CLIENT_SECRET?.trim();
  if (!clientId || !clientSecret) throw new Error("PayPal is not configured");

  const response = await fetch(`${getPayPalBaseUrl()}/v1/oauth2/token`, {
    method: "POST",
    headers: {
      Authorization: `Basic ${Buffer.from(`${clientId}:${clientSecret}`).toString("base64")}`,
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body: "grant_type=client_credentials",
    signal: AbortSignal.timeout(10_000),
  });

  const data = (await response.json()) as { access_token?: string; error_description?: string };
  if (!response.ok || !data.access_token) {
    throw new Error(data.error_description || "PayPal-Authentifizierung fehlgeschlagen.");
  }
  return data.access_token;
};

type CapturePayload = {
  orderId?: unknown;
  paypalOrderId?: unknown;
};

export async function POST(request: NextRequest) {
  const limit = await consumeMobileRateLimit(request.headers, "paypal_capture", 20, 15 * 60);
  if (!limit.allowed) {
    return mobileError(
      "RATE_LIMITED",
      "Zu viele Anfragen. Bitte warte kurz und versuche es erneut.",
      429,
      { "Retry-After": String(limit.retryAfter) },
    );
  }

  let payload: CapturePayload;
  try {
    payload = (await request.json()) as CapturePayload;
  } catch {
    return mobileError("INVALID_JSON", "Ungültige Anfrage.", 400);
  }

  const orderId = typeof payload.orderId === "string" ? payload.orderId.trim() : "";
  const paypalOrderId = typeof payload.paypalOrderId === "string" ? payload.paypalOrderId.trim() : "";
  if (!isUuid(orderId) || !paypalOrderId || paypalOrderId.length > 128) {
    return mobileError("INVALID_ORDER_REFERENCE", "Bestellreferenz fehlt oder ist ungültig.", 400);
  }

  const bearerToken = extractBearerToken(request.headers);
  if (!verifyMobileReceiptToken(bearerToken, orderId)) {
    return mobileError("UNAUTHORIZED", "Zugriff auf diese Bestellung ist nicht autorisiert.", 401);
  }

  try {
    // Idempotent shortcut if webhook or previous retry already marked the order paid.
    const alreadyPaid = await isOrderInProviderState({
      provider: "paypal",
      orderId,
      providerOrderId: paypalOrderId,
      statuses: ["paid"],
      paymentStatuses: ["paid"],
    });
    if (alreadyPaid) {
      const confirmed = await getOrderForConfirmation(orderId);
      return mobileJson(
        {
          ok: true,
          status: "paid",
          orderId,
          orderNumber: formatMobileOrderNumber(confirmed?.order_number),
        },
        { cache: "private" },
      );
    }

    const expected = await getPayPalCaptureExpectation(orderId, paypalOrderId);
    if (!expected) {
      return mobileError(
        "PAYPAL_ORDER_MISMATCH",
        "Die PayPal-Zahlung passt zu keiner offenen Bestellung.",
        400,
      );
    }

    const accessToken = await getPayPalAccessToken();
    const response = await fetch(
      `${getPayPalBaseUrl()}/v2/checkout/orders/${encodeURIComponent(paypalOrderId)}/capture`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${accessToken}`,
          "Content-Type": "application/json",
          "PayPal-Request-Id": `${orderId}-capture`,
        },
        signal: AbortSignal.timeout(10_000),
      },
    );

    const data = (await response.json()) as {
      id?: string;
      status?: string;
      purchase_units?: Array<{
        reference_id?: string;
        custom_id?: string;
        payments?: {
          captures?: Array<{
            id?: string;
            status?: string;
            amount?: { value?: string; currency_code?: string };
          }>;
        };
      }>;
      message?: string;
    };

    if (!response.ok || data.status !== "COMPLETED") {
      return mobileError(
        "PAYPAL_CAPTURE_INCOMPLETE",
        data.message || "PayPal-Zahlung wurde noch nicht abgeschlossen.",
        400,
      );
    }

    const purchaseUnit = data.purchase_units?.[0];
    if (
      !paypalCaptureIdentityMatches({
        paypalOrderId,
        responseOrderId: data.id,
        referenceId: purchaseUnit?.reference_id,
        customId: purchaseUnit?.custom_id,
        localOrderId: orderId,
      })
    ) {
      return mobileError(
        "PAYPAL_IDENTITY_MISMATCH",
        "PayPal-Zahlung stimmt nicht mit dieser Bestellung überein.",
        400,
      );
    }

    const capture = purchaseUnit?.payments?.captures?.[0];
    const capturedCents = capture?.amount?.value ? Math.round(Number(capture.amount.value) * 100) : null;
    if (
      capturedCents !== expected.cents ||
      capture?.amount?.currency_code?.toUpperCase() !== expected.currency
    ) {
      return mobileError(
        "PAYPAL_AMOUNT_MISMATCH",
        "Der von PayPal bestätigte Betrag stimmt nicht mit der Bestellung überein.",
        400,
      );
    }

    const order = await markOrderPaid({
      orderId,
      provider: "paypal",
      providerOrderId: paypalOrderId,
      providerPaymentId: capture?.id ?? data.id ?? paypalOrderId,
      providerStatus: capture?.status ?? data.status,
    });

    if (
      !order &&
      !(await isOrderInProviderState({
        provider: "paypal",
        orderId,
        providerOrderId: paypalOrderId,
        statuses: ["paid"],
        paymentStatuses: ["paid"],
      }))
    ) {
      return mobileError(
        "PAYPAL_RECONCILIATION_PENDING",
        "Die PayPal-Zahlung wird noch abgeglichen. Bitte prüfe den Bestellstatus gleich erneut.",
        503,
      );
    }

    if (order) {
      await sendPurchaseTrackingEvents(
        {
          eventId: `purchase-${order.id}`,
          orderId: order.id,
          email: order.customer_email,
          firstName: order.customer_name,
          value: Number(order.total_amount),
          currency: order.currency || "EUR",
          items: Array.isArray(order.items) ? order.items : [],
        },
        {
          consentMode: order.consent_mode,
          url: "https://apfel-park.de/de/checkout/success",
        },
      );
    }

    const notification = await notifyPaidOrderAdmin(orderId);
    if (notification.status === "failed") {
      console.error("Mobile PayPal capture completed but admin notification failed", { orderId });
    }

    const confirmed = order ?? (await getOrderForConfirmation(orderId));
    return mobileJson(
      {
        ok: true,
        status: "paid",
        orderId,
        orderNumber: formatMobileOrderNumber(confirmed?.order_number),
      },
      { cache: "private" },
    );
  } catch (error) {
    console.error("POST /api/mobile/v1/checkout/paypal/capture failed:", error);
    return mobileError(
      "PAYPAL_CAPTURE_FAILED",
      error instanceof Error ? error.message : "PayPal-Zahlung konnte nicht bestätigt werden.",
      400,
    );
  }
}
