import { afterEach, describe, expect, it, vi } from "vitest";

import { inspectProviderRefundStatus } from "@/lib/order-refund-sync";
import { getOrderErrorMessageKey } from "@/app/admin/orders/order-errors";

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("inspectProviderRefundStatus", () => {
  it("detects a full PayPal refund from the capture status", async () => {
    vi.stubEnv("PAYPAL_CLIENT_ID", "cid");
    vi.stubEnv("PAYPAL_CLIENT_SECRET", "csec");
    const fetchImpl = vi.fn<typeof fetch>(async (url) => {
      if (String(url).includes("/v1/oauth2/token")) {
        return Response.json({ access_token: "tok" });
      }
      if (String(url).includes("/v2/payments/captures/CAP-1")) {
        return Response.json({ status: "REFUNDED" });
      }
      return new Response("", { status: 404 });
    });
    const res = await inspectProviderRefundStatus({
      provider: "paypal",
      providerOrderId: "ORD-1",
      providerPaymentId: "CAP-1",
      expectedCents: 80590,
      mode: "live",
      fetchImpl,
    });
    expect(res).toEqual({ outcome: "refunded", fullyRefunded: true, providerStatus: "REFUNDED" });
  });

  it("detects a partial PayPal refund from completed refunds on the order", async () => {
    vi.stubEnv("PAYPAL_CLIENT_ID", "cid");
    vi.stubEnv("PAYPAL_CLIENT_SECRET", "csec");
    const fetchImpl = vi.fn<typeof fetch>(async (url) => {
      if (String(url).includes("/v1/oauth2/token")) {
        return Response.json({ access_token: "tok" });
      }
      if (String(url).includes("/v2/checkout/orders/ORD-2")) {
        return Response.json({
          status: "COMPLETED",
          purchase_units: [{
            payments: {
              captures: [{ status: "COMPLETED" }],
              refunds: [{ status: "COMPLETED", amount: { value: "200.00" } }],
            },
          }],
        });
      }
      return new Response("", { status: 404 });
    });
    const res = await inspectProviderRefundStatus({
      provider: "paypal",
      providerOrderId: "ORD-2",
      expectedCents: 80590,
      mode: "live",
      fetchImpl,
    });
    expect(res).toEqual({ outcome: "refunded", fullyRefunded: false, providerStatus: "PARTIALLY_REFUNDED" });
  });

  it("returns not_refunded for an unrefunded Stripe PaymentIntent", async () => {
    vi.stubEnv("STRIPE_SECRET_KEY", "sk_test_123");
    const fetchImpl = vi.fn<typeof fetch>(async () =>
      Response.json({
        status: "succeeded",
        latest_charge: { refunded: false, amount: 14900, amount_refunded: 0 },
      }),
    );
    const res = await inspectProviderRefundStatus({
      provider: "stripe",
      providerPaymentId: "pi_123",
      expectedCents: 14900,
      mode: "live",
      fetchImpl,
    });
    expect(res).toEqual({ outcome: "not_refunded", providerStatus: "succeeded" });
  });

  it("detects a full Stripe refund from latest_charge", async () => {
    vi.stubEnv("STRIPE_SECRET_KEY", "sk_test_123");
    const fetchImpl = vi.fn<typeof fetch>(async () =>
      Response.json({
        status: "succeeded",
        latest_charge: { refunded: true, amount: 14900, amount_refunded: 14900 },
      }),
    );
    const res = await inspectProviderRefundStatus({
      provider: "stripe",
      providerPaymentId: "pi_123",
      expectedCents: 14900,
      mode: "live",
      fetchImpl,
    });
    expect(res).toEqual({ outcome: "refunded", fullyRefunded: true, providerStatus: "refunded" });
  });

  it("maps new refund sync error keys cleanly", () => {
    expect(getOrderErrorMessageKey("no_provider_refund")).toBe("noProviderRefund");
    expect(getOrderErrorMessageKey("provider_sync_failed")).toBe("providerSyncFailed");
  });
});
