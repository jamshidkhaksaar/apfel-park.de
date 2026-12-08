export type ProviderRefundInspection =
  | { outcome: "refunded"; fullyRefunded: boolean; providerStatus: string }
  | { outcome: "not_refunded"; providerStatus: string };

const toCents = (value: unknown): number | null => {
  const num = Number(value);
  if (!Number.isFinite(num) || num < 0) return null;
  return Math.round(num * 100);
};

export async function inspectProviderRefundStatus({
  provider,
  providerOrderId,
  providerPaymentId,
  expectedCents,
  mode,
  fetchImpl = fetch,
}: {
  provider: "stripe" | "paypal";
  providerOrderId?: string | null;
  providerPaymentId?: string | null;
  expectedCents: number;
  mode: "live" | "sandbox";
  fetchImpl?: typeof fetch;
}): Promise<ProviderRefundInspection> {
  if (provider === "paypal") {
    const clientId = process.env.PAYPAL_CLIENT_ID?.trim();
    const clientSecret = process.env.PAYPAL_CLIENT_SECRET?.trim();
    if (!clientId || !clientSecret) {
      throw new Error("PayPal is not configured");
    }
    const baseUrl = mode === "live" ? "https://api-m.paypal.com" : "https://api-m.sandbox.paypal.com";
    const tokenRes = await fetchImpl(`${baseUrl}/v1/oauth2/token`, {
      method: "POST",
      headers: {
        Authorization: `Basic ${Buffer.from(`${clientId}:${clientSecret}`).toString("base64")}`,
        "Content-Type": "application/x-www-form-urlencoded",
      },
      body: "grant_type=client_credentials",
      signal: AbortSignal.timeout(15_000),
    });
    const tokenData = (await tokenRes.json().catch(() => ({}))) as { access_token?: string; message?: string };
    if (!tokenRes.ok || !tokenData.access_token) {
      throw new Error(tokenData.message || "PayPal authentication failed");
    }

    const headers = { Authorization: `Bearer ${tokenData.access_token}` };
    let captureStatus = "";

    if (providerPaymentId) {
      const capRes = await fetchImpl(
        `${baseUrl}/v2/payments/captures/${encodeURIComponent(providerPaymentId)}`,
        { headers, signal: AbortSignal.timeout(15_000) },
      );
      if (capRes.ok) {
        const cap = (await capRes.json().catch(() => ({}))) as { status?: string };
        captureStatus = (cap.status || "").toUpperCase();
        if (captureStatus === "REFUNDED") {
          return { outcome: "refunded", fullyRefunded: true, providerStatus: "REFUNDED" };
        }
        if (captureStatus === "PARTIALLY_REFUNDED") {
          return { outcome: "refunded", fullyRefunded: false, providerStatus: "PARTIALLY_REFUNDED" };
        }
      }
    }

    if (providerOrderId) {
      const ordRes = await fetchImpl(
        `${baseUrl}/v2/checkout/orders/${encodeURIComponent(providerOrderId)}`,
        { headers, signal: AbortSignal.timeout(15_000) },
      );
      if (!ordRes.ok) {
        throw new Error(`PayPal order lookup failed (${ordRes.status})`);
      }
      const ord = (await ordRes.json().catch(() => ({}))) as {
        status?: string;
        purchase_units?: Array<{
          payments?: {
            captures?: Array<{ status?: string }>;
            refunds?: Array<{ status?: string; amount?: { value?: string } }>;
          };
        }>;
      };
      const payments = ord.purchase_units?.[0]?.payments;
      const captures = payments?.captures ?? [];
      if (captures.some((c) => (c.status || "").toUpperCase() === "REFUNDED")) {
        return { outcome: "refunded", fullyRefunded: true, providerStatus: "REFUNDED" };
      }
      const completedRefunds = (payments?.refunds ?? []).filter(
        (r) => (r.status || "").toUpperCase() === "COMPLETED",
      );
      if (completedRefunds.length > 0) {
        const refundedCents = completedRefunds.reduce(
          (sum, r) => sum + (toCents(r.amount?.value) ?? 0),
          0,
        );
        const fullyRefunded = expectedCents > 0 ? refundedCents >= expectedCents : true;
        return {
          outcome: "refunded",
          fullyRefunded,
          providerStatus: fullyRefunded ? "REFUNDED" : "PARTIALLY_REFUNDED",
        };
      }
      if (captures.some((c) => (c.status || "").toUpperCase() === "PARTIALLY_REFUNDED")) {
        return { outcome: "refunded", fullyRefunded: false, providerStatus: "PARTIALLY_REFUNDED" };
      }
      return { outcome: "not_refunded", providerStatus: captureStatus || ord.status || "COMPLETED" };
    }

    return { outcome: "not_refunded", providerStatus: captureStatus || "UNKNOWN" };
  }

  // Stripe
  const secretKey = process.env.STRIPE_SECRET_KEY?.trim();
  if (!secretKey) throw new Error("Stripe is not configured");
  const intentId =
    (providerPaymentId?.startsWith("pi_") ? providerPaymentId : null)
    || (providerOrderId?.startsWith("pi_") ? providerOrderId : null);
  if (!intentId) throw new Error("Missing Stripe PaymentIntent ID");

  const res = await fetchImpl(
    `https://api.stripe.com/v1/payment_intents/${encodeURIComponent(intentId)}?expand[]=latest_charge`,
    {
      headers: { Authorization: `Bearer ${secretKey}` },
      signal: AbortSignal.timeout(15_000),
    },
  );
  const pi = (await res.json().catch(() => ({}))) as {
    status?: string;
    latest_charge?: {
      refunded?: boolean;
      amount?: number;
      amount_refunded?: number;
    } | string | null;
    error?: { message?: string };
  };
  if (!res.ok) {
    throw new Error(pi.error?.message || `Stripe lookup failed (${res.status})`);
  }
  const charge = typeof pi.latest_charge === "object" && pi.latest_charge ? pi.latest_charge : null;
  const amountRefunded = typeof charge?.amount_refunded === "number" ? charge.amount_refunded : 0;
  const chargeAmount = typeof charge?.amount === "number" ? charge.amount : expectedCents;
  if (charge?.refunded === true || amountRefunded > 0) {
    const fullyRefunded = charge?.refunded === true || (chargeAmount > 0 && amountRefunded >= chargeAmount);
    return {
      outcome: "refunded",
      fullyRefunded,
      providerStatus: fullyRefunded ? "refunded" : "partially_refunded",
    };
  }
  return { outcome: "not_refunded", providerStatus: pi.status || "succeeded" };
}
