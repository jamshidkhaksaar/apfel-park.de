import type { NextRequest } from "next/server";

import {
  attachProviderReference,
  buildConditionConsent,
  createPendingOrder,
  getCheckoutBaseUrl,
  getPaymentMode,
  markOrderCancelled,
  normalizeCheckoutCustomer,
  validateCartItems,
  type CartInputItem,
  type CustomerDetails,
  type ShippingMethod,
  type ValidatedCartLine,
} from "@/lib/checkout";
import { createCheckoutFingerprint } from "@/lib/checkout-idempotency";
import { applyCouponToValidatedCart } from "@/lib/coupon-repository";
import {
  consumeMobileRateLimit,
  findExistingOrderByIdempotencyKey,
  formatMobileOrderNumber,
  getMobileShopConfig,
  mobileError,
  mobileJson,
  normalizeMobileCartItems,
  parseStrictMobileShippingMethod,
  signMobileReceiptToken,
  type ExistingCheckoutOrderRow,
} from "@/lib/mobile-api";
import { buildPayPalDiscountedAmount, getPaymentIntentAmount } from "@/lib/payment-coupon";

export const dynamic = "force-dynamic";

const STRIPE_INTENT_URL = "https://api.stripe.com/v1/payment_intents";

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

type MobileIntentPayload = {
  items?: unknown;
  shippingMethod?: unknown;
  paymentMethod?: unknown;
  idempotencyKey?: unknown;
  couponCode?: unknown;
  termsConsent?: unknown;
  conditionConsent?: unknown;
  customer?: CustomerDetails;
};

type StripeIntentResponse = {
  id?: string;
  client_secret?: string;
  status?: string;
  error?: { message?: string };
};

type PayPalOrderResponse = {
  id?: string;
  status?: string;
  links?: Array<{ href: string; rel: string }>;
  message?: string;
};

const normText = (value: unknown): string => (typeof value === "string" ? value.trim() : "");

const normalizeIncomingCartLines = (items: CartInputItem[]) => {
  const merged = new Map<string, { productId: string; variantColor: string; variantStorage: string; quantity: number }>();
  for (const item of items) {
    const productId = item.productId.trim();
    const variantColor = normText(item.variantColor);
    const variantStorage = normText(item.variantStorage);
    const parsedQty = Math.floor(Number(item.quantity));
    const quantity = Number.isFinite(parsedQty) ? Math.min(10, Math.max(1, parsedQty)) : 1;
    const key = `${productId}:${variantColor}:${variantStorage}`;
    const prev = merged.get(key);
    merged.set(key, {
      productId,
      variantColor,
      variantStorage,
      quantity: prev ? Math.min(10, prev.quantity + quantity) : quantity,
    });
  }
  return Array.from(merged.values()).sort((a, b) =>
    `${a.productId}:${a.variantColor}:${a.variantStorage}`.localeCompare(
      `${b.productId}:${b.variantColor}:${b.variantStorage}`,
    ),
  );
};

const normalizeStoredOrderLines = (rawItems: unknown) => {
  if (!Array.isArray(rawItems)) return [];
  return (rawItems as Array<Partial<ValidatedCartLine>>)
    .map((line) => ({
      productId: normText(line.productId),
      variantColor: normText(line.variantColor),
      variantStorage: normText(line.variantStorage),
      quantity: Math.max(1, Math.floor(Number(line.quantity ?? 1))),
      condition: normText(line.condition) || "new",
    }))
    .sort((a, b) =>
      `${a.productId}:${a.variantColor}:${a.variantStorage}`.localeCompare(
        `${b.productId}:${b.variantColor}:${b.variantStorage}`,
      ),
    );
};

const addressesMatch = (
  stored: Record<string, unknown> | null,
  incoming: CustomerDetails["address"],
  shippingMethod: ShippingMethod,
): boolean => {
  if (shippingMethod === "pickup") return true;
  if (!stored || !incoming) return false;
  return (
    normText(stored.line1) === normText(incoming.line1) &&
    normText(stored.line2) === normText(incoming.line2) &&
    normText(stored.postalCode) === normText(incoming.postalCode) &&
    normText(stored.city) === normText(incoming.city) &&
    (normText(stored.country).toUpperCase() || "DE") === (normText(incoming.country).toUpperCase() || "DE")
  );
};

/**
 * Verifies that a retry carrying an existing `idempotencyKey` matches the
 * persisted order without re-validating stock or single-use coupon limits.
 * This allows last-unit (stock 1 -> 0) and single-use-coupon retries to resume
 * cleanly or receive `already_paid`.
 */
const existingOrderMatchesIncomingRequest = (
  existing: ExistingCheckoutOrderRow,
  input: {
    paymentMethod: "stripe" | "paypal";
    shippingMethod: ShippingMethod;
    customer: CustomerDetails;
    couponCode: string;
    items: CartInputItem[];
  },
): boolean => {
  if (existing.provider !== input.paymentMethod) return false;
  if (existing.shipping_method !== input.shippingMethod) return false;
  if (normText(existing.customer_email).toLowerCase() !== input.customer.email.trim().toLowerCase()) return false;
  if (normText(existing.customer_name) !== input.customer.name.trim()) return false;
  if (!addressesMatch(existing.customer_address, input.customer.address, input.shippingMethod)) return false;

  const storedCoupon = normText(existing.coupon_code).toUpperCase();
  const incomingCoupon = input.couponCode.trim().toUpperCase();
  if (storedCoupon !== incomingCoupon) return false;

  const storedLines = normalizeStoredOrderLines(existing.items);
  const incomingLines = normalizeIncomingCartLines(input.items);
  if (storedLines.length === 0 || storedLines.length !== incomingLines.length) return false;

  // Compare line-by-line sorted by productId (and variant when supplied).
  const remainingStored = storedLines.slice();
  for (const incoming of incomingLines) {
    const matchIndex = remainingStored.findIndex((stored) => {
      if (stored.productId !== incoming.productId) return false;
      if (stored.quantity !== incoming.quantity) return false;
      if (incoming.variantColor && stored.variantColor !== incoming.variantColor) return false;
      if (incoming.variantStorage && stored.variantStorage !== incoming.variantStorage) return false;
      return true;
    });
    if (matchIndex === -1) return false;
    remainingStored.splice(matchIndex, 1);
  }
  return remainingStored.length === 0;
};

const existingMatchesFingerprint = (
  existing: ExistingCheckoutOrderRow,
  paymentMethod: "stripe" | "paypal",
  fingerprint: string,
  totalAmountCents: number,
): boolean =>
  existing.provider === paymentMethod &&
  existing.metadata?.checkoutFingerprint === fingerprint &&
  Math.round(Number(existing.total_amount) * 100) === totalAmountCents;

const buildPayPalUrls = (origin: string, orderId: string) => ({
  returnUrl: `${origin}/api/mobile/v1/checkout/paypal/return?order_id=${encodeURIComponent(orderId)}&status=approved`,
  cancelUrl: `${origin}/api/mobile/v1/checkout/paypal/return?order_id=${encodeURIComponent(orderId)}&status=cancelled`,
});

export async function POST(request: NextRequest) {
  const limit = await consumeMobileRateLimit(request.headers, "checkout_intent", 15, 15 * 60);
  if (!limit.allowed) {
    return mobileError(
      "RATE_LIMITED",
      "Zu viele Zahlungsversuche. Bitte warte kurz und versuche es erneut.",
      429,
      { "Retry-After": String(limit.retryAfter) },
    );
  }

  const config = await getMobileShopConfig();
  if (!config.checkoutEnabled) {
    return mobileError(
      "CHECKOUT_DISABLED",
      config.bannerDe ?? "Der mobile Checkout ist vorübergehend pausiert. Bitte versuche es später erneut.",
      503,
    );
  }

  let payload: MobileIntentPayload;
  try {
    payload = (await request.json()) as MobileIntentPayload;
  } catch {
    return mobileError("INVALID_JSON", "Ungültige Anfrage.", 400);
  }

  const shippingMethod = parseStrictMobileShippingMethod(payload.shippingMethod);
  if (!shippingMethod) {
    return mobileError(
      "INVALID_SHIPPING_METHOD",
      "Bitte wähle eine gültige Versandart ('germany' oder 'pickup').",
      400,
    );
  }

  const paymentMethod =
    payload.paymentMethod === "stripe" || payload.paymentMethod === "paypal"
      ? payload.paymentMethod
      : null;
  if (!paymentMethod) {
    return mobileError(
      "INVALID_PAYMENT_METHOD",
      "Bitte wähle eine gültige Zahlungsmethode ('stripe' oder 'paypal').",
      400,
    );
  }

  if (
    (paymentMethod === "stripe" && !config.paymentMethods.card && !config.paymentMethods.googlePay) ||
    (paymentMethod === "paypal" && !config.paymentMethods.paypal)
  ) {
    return mobileError(
      "PAYMENT_METHOD_UNAVAILABLE",
      "Diese Zahlungsmethode ist derzeit nicht verfügbar.",
      503,
    );
  }

  const idempotencyKey = typeof payload.idempotencyKey === "string" ? payload.idempotencyKey.trim() : "";
  if (idempotencyKey.length < 8 || idempotencyKey.length > 128) {
    return mobileError(
      "MISSING_IDEMPOTENCY_KEY",
      "Ungültiger oder fehlender Idempotency-Key.",
      400,
    );
  }

  if (payload.termsConsent !== true) {
    return mobileError(
      "TERMS_CONSENT_REQUIRED",
      "Bitte akzeptiere die AGB und die Widerrufsbelehrung.",
      400,
    );
  }

  const items = normalizeMobileCartItems(payload.items);
  if (items.length === 0) {
    return mobileError("EMPTY_CART", "Dein Warenkorb ist leer.", 400);
  }

  let pendingOrderId: string | null = null;
  let providerRequestStarted = false;
  let remoteProviderId: string | null = null;

  try {
    const customer = normalizeCheckoutCustomer(payload.customer, shippingMethod, "de");
    const rawCoupon = typeof payload.couponCode === "string" ? payload.couponCode.trim() : "";

    // Look up existing idempotencyKey BEFORE validateCartItems/applyCoupon so
    // last-unit reservations (stock 1 -> 0) and single-use coupons resume cleanly
    // or return `already_paid` without throwing OUT_OF_STOCK / INVALID_COUPON.
    const existing = await findExistingOrderByIdempotencyKey(idempotencyKey);
    if (existing) {
      if (
        !existingOrderMatchesIncomingRequest(existing, {
          paymentMethod,
          shippingMethod,
          customer,
          couponCode: rawCoupon,
          items,
        })
      ) {
        return mobileError(
          "IDEMPOTENCY_CONFLICT",
          "Dieser Checkout-Schlüssel gehört zu einem anderen Warenkorb. Bitte starte einen neuen Versuch.",
          409,
        );
      }

      const storedLines = normalizeStoredOrderLines(existing.items);
      if (storedLines.some((line) => line.condition !== "new") && payload.conditionConsent !== true) {
        return mobileError(
          "CONDITION_CONSENT_REQUIRED",
          "Bitte bestätige den Gerätezustand der Open-Box-/Gebrauchtartikel.",
          400,
        );
      }

      const existingTotalCents = Math.round(Number(existing.total_amount) * 100);
      const existingOrderNumber = formatMobileOrderNumber(existing.order_number);

      if (existing.payment_status === "paid" || existing.status === "paid") {
        return mobileJson(
          {
            ok: true,
            status: "already_paid",
            orderId: existing.id,
            orderNumber: existingOrderNumber,
            receiptToken: signMobileReceiptToken(existing.id),
            paymentMethod,
            resumed: true,
            totalCents: existingTotalCents,
            currency: "EUR",
          },
          { cache: "private" },
        );
      }

      if (existing.status === "cancelled" || existing.payment_status === "failed") {
        return mobileError(
          "ORDER_CANCELLED",
          "Dieser Zahlungsversuch wurde bereits abgebrochen. Bitte starte einen neuen Versuch.",
          409,
        );
      }

      if (existing.status === "pending" && existing.payment_status === "unpaid") {
        if (paymentMethod === "stripe" && existing.provider_order_id) {
          const secretKey = process.env.STRIPE_SECRET_KEY?.trim();
          if (!secretKey) {
            return mobileError("STRIPE_NOT_CONFIGURED", "Stripe ist nicht konfiguriert.", 503);
          }
          try {
            const retrieveResp = await fetch(
              `${STRIPE_INTENT_URL}/${encodeURIComponent(existing.provider_order_id)}`,
              {
                method: "GET",
                headers: { Authorization: `Bearer ${secretKey}` },
                signal: AbortSignal.timeout(10_000),
              },
            );
            const intent = (await retrieveResp.json()) as StripeIntentResponse;
            if (!retrieveResp.ok || !intent.id) {
              return mobileError(
                "STRIPE_RESUME_UNAVAILABLE",
                "Die offene Zahlung konnte vorübergehend nicht abgerufen werden. Bitte versuche es gleich erneut.",
                503,
              );
            }
            const receiptToken = signMobileReceiptToken(existing.id);
            if (intent.status === "succeeded") {
              return mobileJson(
                {
                  ok: true,
                  status: "already_paid",
                  orderId: existing.id,
                  orderNumber: existingOrderNumber,
                  receiptToken,
                  paymentMethod: "stripe",
                  resumed: true,
                  totalCents: existingTotalCents,
                  currency: "EUR",
                },
                { cache: "private" },
              );
            }
            if (intent.status === "canceled") {
              return mobileError(
                "ORDER_CANCELLED",
                "Dieser Zahlungsversuch ist abgelaufen. Bitte starte einen neuen Versuch.",
                409,
              );
            }
            if (intent.client_secret) {
              return mobileJson(
                {
                  ok: true,
                  status: "requires_payment",
                  orderId: existing.id,
                  orderNumber: existingOrderNumber,
                  receiptToken,
                  paymentMethod: "stripe",
                  resumed: true,
                  totalCents: existingTotalCents,
                  currency: "EUR",
                  stripe: {
                    clientSecret: intent.client_secret,
                    paymentIntentId: intent.id,
                    publishableKey: config.stripePublishableKey,
                    merchantDisplayName: "Apfel Park",
                    merchantCountryCode: "DE",
                    currencyCode: "EUR",
                  },
                },
                { cache: "private" },
              );
            }
            return mobileError(
              "STRIPE_RESUME_UNAVAILABLE",
              "Die offene Zahlung konnte vorübergehend nicht fortgesetzt werden. Bitte versuche es gleich erneut.",
              503,
            );
          } catch {
            return mobileError(
              "STRIPE_RESUME_UNAVAILABLE",
              "Die offene Zahlung konnte vorübergehend nicht abgerufen werden. Bitte versuche es gleich erneut.",
              503,
            );
          }
        }

        if (paymentMethod === "paypal" && existing.provider_order_id) {
          try {
            const accessToken = await getPayPalAccessToken();
            const retrieveResp = await fetch(
              `${getPayPalBaseUrl()}/v2/checkout/orders/${encodeURIComponent(existing.provider_order_id)}`,
              {
                method: "GET",
                headers: { Authorization: `Bearer ${accessToken}` },
                signal: AbortSignal.timeout(10_000),
              },
            );
            const ppData = (await retrieveResp.json()) as PayPalOrderResponse;
            if (!retrieveResp.ok || !ppData.id) {
              return mobileError(
                "PAYPAL_RESUME_UNAVAILABLE",
                "Die offene PayPal-Zahlung konnte vorübergehend nicht abgerufen werden. Bitte versuche es gleich erneut.",
                503,
              );
            }
            const receiptToken = signMobileReceiptToken(existing.id);
            if (ppData.status === "COMPLETED") {
              return mobileJson(
                {
                  ok: true,
                  status: "already_paid",
                  orderId: existing.id,
                  orderNumber: existingOrderNumber,
                  receiptToken,
                  paymentMethod: "paypal",
                  resumed: true,
                  totalCents: existingTotalCents,
                  currency: "EUR",
                },
                { cache: "private" },
              );
            }
            if (ppData.status === "VOIDED") {
              return mobileError(
                "ORDER_CANCELLED",
                "Diese PayPal-Zahlung ist abgelaufen. Bitte starte einen neuen Versuch.",
                409,
              );
            }
            const { returnUrl, cancelUrl } = buildPayPalUrls(getCheckoutBaseUrl(), existing.id);
            const approvalLink = ppData.links?.find(
              (link) => link.rel === "approve" || link.rel === "payer-action",
            )?.href;
            // If already APPROVED by the buyer, route immediately through the return bridge so the app captures cleanly.
            const resolvedApprovalUrl =
              approvalLink ??
              (ppData.status === "APPROVED"
                ? `${returnUrl}&token=${encodeURIComponent(ppData.id)}`
                : null);

            if (resolvedApprovalUrl) {
              return mobileJson(
                {
                  ok: true,
                  status: "requires_action",
                  orderId: existing.id,
                  orderNumber: existingOrderNumber,
                  receiptToken,
                  paymentMethod: "paypal",
                  resumed: true,
                  totalCents: existingTotalCents,
                  currency: "EUR",
                  paypal: {
                    paypalOrderId: ppData.id,
                    approvalUrl: resolvedApprovalUrl,
                    returnUrl,
                    cancelUrl,
                  },
                },
                { cache: "private" },
              );
            }
            return mobileError(
              "PAYPAL_RESUME_UNAVAILABLE",
              "Die offene PayPal-Zahlung konnte nicht fortgesetzt werden. Bitte prüfe deinen Bestellstatus.",
              503,
            );
          } catch {
            return mobileError(
              "PAYPAL_RESUME_UNAVAILABLE",
              "Die offene PayPal-Zahlung konnte vorübergehend nicht abgerufen werden. Bitte versuche es gleich erneut.",
              503,
            );
          }
        }

        // Pending order exists without a confirmed provider_order_id (indeterminate prior attempt).
        if (
          existing.provider_status === "stripe_intent_outcome_unknown" ||
          existing.provider_status === "paypal_order_outcome_unknown" ||
          existing.provider_status === "stripe_intent_requesting" ||
          existing.provider_status === "paypal_order_requesting"
        ) {
          return mobileError(
            "CHECKOUT_RESUME_PENDING",
            "Deine vorherige Zahlungsanfrage wird noch verarbeitet. Bitte warte einen Moment und versuche es erneut.",
            503,
          );
        }
      }
    }

    // Fresh attempt: validate cart stock/pricing and optional coupon.
    let cart = await validateCartItems(items, shippingMethod);
    if (rawCoupon) {
      const applied = await applyCouponToValidatedCart(rawCoupon, cart);
      if (!applied.ok) {
        return mobileError("INVALID_COUPON", "Der Gutscheincode ist ungültig oder nicht anwendbar.", 400);
      }
      cart = applied.cart;
    }

    const hasNonNewItems = cart.items.some((line) => line.condition !== "new");
    if (hasNonNewItems && payload.conditionConsent !== true) {
      return mobileError(
        "CONDITION_CONSENT_REQUIRED",
        "Bitte bestätige den Gerätezustand der Open-Box-/Gebrauchtartikel.",
        400,
      );
    }

    const fingerprint = createCheckoutFingerprint({
      provider: paymentMethod,
      locale: "de",
      customer,
      cart,
    });

    // Create pending order + atomic inventory reservation.
    let order: Awaited<ReturnType<typeof createPendingOrder>>;
    try {
      order = await createPendingOrder({
        cart,
        customer,
        provider: paymentMethod,
        locale: "de",
        idempotencyKey,
        consentMode: null,
        conditionConsent: buildConditionConsent(cart, true),
        termsConsentAt: new Date().toISOString(),
      });
    } catch (createError) {
      // Handle micro-race where a concurrent request paid the same idempotencyKey.
      const raced = await findExistingOrderByIdempotencyKey(idempotencyKey);
      if (
        raced &&
        existingMatchesFingerprint(raced, paymentMethod, fingerprint, cart.totalAmountCents) &&
        (raced.payment_status === "paid" || raced.status === "paid")
      ) {
        return mobileJson(
          {
            ok: true,
            status: "already_paid",
            orderId: raced.id,
            orderNumber: formatMobileOrderNumber(raced.order_number),
            receiptToken: signMobileReceiptToken(raced.id),
            paymentMethod,
            resumed: true,
            totalCents: cart.totalAmountCents,
            currency: "EUR",
          },
          { cache: "private" },
        );
      }
      throw createError;
    }

    pendingOrderId = order.id;
    const receiptToken = signMobileReceiptToken(order.id);
    const orderNumber = formatMobileOrderNumber(order.orderNumber);

    if (paymentMethod === "stripe") {
      const secretKey = process.env.STRIPE_SECRET_KEY?.trim();
      if (!secretKey) {
        await markOrderCancelled({ provider: "stripe", orderId: order.id, providerStatus: "stripe_unconfigured" });
        return mobileError("STRIPE_NOT_CONFIGURED", "Stripe ist nicht konfiguriert.", 503);
      }

      const form = new URLSearchParams({
        amount: String(getPaymentIntentAmount(cart)),
        currency: cart.currency.toLowerCase(),
        "automatic_payment_methods[enabled]": "true",
        receipt_email: customer.email,
        description: `Apfel Park ${orderNumber ?? order.id}`,
        "metadata[order_id]": order.id,
        "metadata[order_number]": order.orderNumber ? String(order.orderNumber) : "",
        "metadata[channel]": "android_app",
      });

      if (!(await attachProviderReference({ orderId: order.id, provider: "stripe", providerStatus: "stripe_intent_requesting" }))) {
        throw new Error("Stripe PaymentIntent request state could not be recorded");
      }
      providerRequestStarted = true;

      const response = await fetch(STRIPE_INTENT_URL, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${secretKey}`,
          "Content-Type": "application/x-www-form-urlencoded",
          "Idempotency-Key": `pi_${order.id}`,
        },
        body: form.toString(),
        signal: AbortSignal.timeout(10_000),
      });

      const intent = (await response.json()) as StripeIntentResponse;
      remoteProviderId = intent.id ?? null;

      if (!response.ok || !intent.client_secret || !intent.id) {
        const indeterminate = response.status >= 500 || response.ok || Boolean(intent.id);
        if (indeterminate) {
          await attachProviderReference({
            orderId: order.id,
            provider: "stripe",
            providerOrderId: intent.id ?? null,
            providerStatus: "stripe_intent_outcome_unknown",
          });
        } else {
          await markOrderCancelled({ provider: "stripe", orderId: order.id, providerStatus: "intent_creation_failed" });
        }
        return mobileError(
          "STRIPE_INTENT_FAILED",
          "Zahlung konnte nicht gestartet werden. Bitte versuche es erneut.",
          indeterminate ? 503 : 502,
        );
      }

      const attached = await attachProviderReference({
        orderId: order.id,
        provider: "stripe",
        providerOrderId: intent.id,
        providerStatus: "requires_payment_method",
      });
      if (!attached) {
        throw new Error("Stripe PaymentIntent could not be bound to the local order");
      }

      return mobileJson(
        {
          ok: true,
          status: "requires_payment",
          orderId: order.id,
          orderNumber,
          receiptToken,
          paymentMethod: "stripe",
          resumed: Boolean(existing),
          totalCents: cart.totalAmountCents,
          currency: "EUR",
          stripe: {
            clientSecret: intent.client_secret,
            paymentIntentId: intent.id,
            publishableKey: config.stripePublishableKey,
            merchantDisplayName: "Apfel Park",
            merchantCountryCode: "DE",
            currencyCode: "EUR",
          },
        },
        { cache: "private" },
      );
    }

    // PayPal flow
    const accessToken = await getPayPalAccessToken();
    const origin = getCheckoutBaseUrl();
    const { returnUrl, cancelUrl } = buildPayPalUrls(origin, order.id);

    if (!(await attachProviderReference({ orderId: order.id, provider: "paypal", providerStatus: "paypal_order_requesting" }))) {
      throw new Error("PayPal request state could not be recorded");
    }
    providerRequestStarted = true;

    const ppResponse = await fetch(`${getPayPalBaseUrl()}/v2/checkout/orders`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${accessToken}`,
        "Content-Type": "application/json",
        "PayPal-Request-Id": order.id,
      },
      body: JSON.stringify({
        intent: "CAPTURE",
        purchase_units: [
          {
            reference_id: order.id,
            invoice_id: order.orderNumber ? `A-${order.orderNumber}` : order.id,
            custom_id: order.id,
            amount: buildPayPalDiscountedAmount(cart),
            items: cart.items.map((item) => ({
              name: item.title.slice(0, 127),
              sku: item.sku || item.productId,
              quantity: String(item.quantity),
              category: "PHYSICAL_GOODS",
              unit_amount: { currency_code: cart.currency, value: item.unitAmount.toFixed(2) },
            })),
          },
        ],
        payment_source: {
          paypal: {
            experience_context: {
              brand_name: "Apfel Park",
              locale: "de-DE",
              landing_page: "LOGIN",
              user_action: "PAY_NOW",
              return_url: returnUrl,
              cancel_url: cancelUrl,
            },
          },
        },
      }),
      signal: AbortSignal.timeout(10_000),
    });

    const ppData = (await ppResponse.json()) as PayPalOrderResponse;
    remoteProviderId = ppData.id ?? null;
    const approvalUrl = ppData.links?.find((link) => link.rel === "approve" || link.rel === "payer-action")?.href;

    if (!ppResponse.ok || !ppData.id || !approvalUrl) {
      const indeterminate = ppResponse.status >= 500 || ppResponse.ok || Boolean(ppData.id);
      if (indeterminate) {
        await attachProviderReference({
          orderId: order.id,
          provider: "paypal",
          providerOrderId: ppData.id ?? null,
          providerStatus: "paypal_order_outcome_unknown",
        });
      } else {
        await markOrderCancelled({ provider: "paypal", orderId: order.id, providerStatus: "order_creation_failed" });
      }
      return mobileError(
        "PAYPAL_CREATE_FAILED",
        "PayPal-Zahlung konnte nicht gestartet werden. Bitte versuche es erneut.",
        indeterminate ? 503 : 502,
      );
    }

    const attached = await attachProviderReference({
      orderId: order.id,
      provider: "paypal",
      providerOrderId: ppData.id,
      providerStatus: ppData.status ?? "CREATED",
    });
    if (!attached) {
      throw new Error("PayPal order could not be bound to the local order");
    }

    return mobileJson(
      {
        ok: true,
        status: "requires_action",
        orderId: order.id,
        orderNumber,
        receiptToken,
        paymentMethod: "paypal",
        resumed: Boolean(existing),
        totalCents: cart.totalAmountCents,
        currency: "EUR",
        paypal: {
          paypalOrderId: ppData.id,
          approvalUrl,
          returnUrl,
          cancelUrl,
        },
      },
      { cache: "private" },
    );
  } catch (error) {
    if (pendingOrderId) {
      try {
        if (remoteProviderId) {
          await attachProviderReference({
            orderId: pendingOrderId,
            provider: paymentMethod,
            providerOrderId: remoteProviderId,
            providerStatus: "provider_response_recovered",
          });
        } else if (!providerRequestStarted) {
          await markOrderCancelled({
            provider: paymentMethod,
            orderId: pendingOrderId,
            providerStatus: "provider_request_failed",
          });
        } else {
          await attachProviderReference({
            orderId: pendingOrderId,
            provider: paymentMethod,
            providerStatus: `${paymentMethod}_outcome_unknown`,
          });
        }
      } catch (cleanupError) {
        console.error("Mobile checkout intent cleanup failed:", {
          orderId: pendingOrderId,
          error: cleanupError instanceof Error ? cleanupError.message : "cleanup failed",
        });
      }
    }

    const message = error instanceof Error ? error.message : "Zahlung konnte nicht gestartet werden.";
    const isStockError = /out of stock|no longer available|insufficient/i.test(message);
    return mobileError(
      isStockError ? "OUT_OF_STOCK" : "CHECKOUT_INTENT_FAILED",
      isStockError ? "Mindestens ein Artikel ist leider nicht mehr auf Lager." : message,
      400,
    );
  }
}
