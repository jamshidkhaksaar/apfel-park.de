"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";

import { canManageOrders } from "@/lib/admin-auth";
import { createAdminServerClient } from "@/lib/admin-auth-server";
import { validateAdminOrderTransition } from "@/lib/admin-order-transition";
import { query } from "@/lib/db";
import { enqueueMarketplaceJob } from "@/lib/marketplaces";
import { notifyPaidOrderAdmin } from "@/lib/order-notifications";
import { sanitizeInput } from "@/lib/security";
import { attachProviderReference, getPaymentMode, isOrderInProviderState, markOrderCancelled, markOrderRefunded } from "@/lib/checkout";
import { inspectProviderRefundStatus } from "@/lib/order-refund-sync";
import { toDatabaseTimestampToken } from "@/lib/database-timestamp";
import { inspectPayPalOrderForAdminCancellation } from "@/lib/paypal-order-admin";
import { expireStripeCheckoutSessionForAdmin } from "@/lib/stripe-checkout-admin";
import { fulfillmentStages, shippingCarriers, type FulfillmentStage, type ShippingCarrier } from '@/lib/order-shipping';
import { notifyShippingStage } from '@/lib/order-shipping-notifications';

const ALLOWED_STATUSES = new Set(["pending", "paid", "shipped", "delivered", "cancelled"]);

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function updateOrderFulfillment(formData: FormData) {
  const adminClient = await createAdminServerClient();
  const {
    data: { user },
    error: authError,
  } = await adminClient.auth.getUser();

  if (authError || !canManageOrders(user)) {
    redirect("/admin/orders?error=auth");
  }

  const id = sanitizeInput(formData.get("id"));
  const requestedStage = sanitizeInput(formData.get('fulfillmentStage')).toLowerCase();
  const stage = fulfillmentStages.includes(requestedStage as FulfillmentStage) ? requestedStage as FulfillmentStage : null;
  const nextStatus = stage ? (stage === 'packed' || stage === 'shipping' ? 'paid' : stage) : sanitizeInput(formData.get("status")).toLowerCase();
  const hasTracking = formData.has("trackingId");
  const trackingId = sanitizeInput(formData.get("trackingId"));
  const requestedCarrier = sanitizeInput(formData.get('shippingCarrier')).toLowerCase();
  const carrier = shippingCarriers.includes(requestedCarrier as ShippingCarrier) ? requestedCarrier as ShippingCarrier : null;
  const returnTo = sanitizeInput(formData.get("returnTo"));

  if (!UUID_PATTERN.test(id) || !ALLOWED_STATUSES.has(nextStatus)) {
    redirect("/admin/orders?error=invalid");
  }
  const currentResult = await query(
    `SELECT status, payment_status, provider, provider_order_id, provider_session_id, provider_status, metadata,
            created_at::text AS created_at, paid_at, provider_payment_id, updated_at::text AS updated_at,
            EXISTS (SELECT 1 FROM payment_webhook_events e WHERE e.provider = 'paypal'
              AND (e.event_type LIKE 'PAYMENT.CAPTURE.%' OR e.event_type LIKE 'PAYMENT.AUTHORIZATION.%'
                   OR e.event_type = 'CHECKOUT.ORDER.APPROVED')
              AND (e.payload #>> '{resource,custom_id}' = orders.id::text
                   OR e.payload #>> '{resource,purchase_units,0,custom_id}' = orders.id::text
                   OR e.payload #>> '{resource,id}' = orders.provider_order_id
                   OR e.payload #>> '{resource,supplementary_data,related_ids,order_id}' = orders.provider_order_id)) AS paypal_payment_evidence
     FROM orders WHERE id = $1 LIMIT 1`,
    [id],
  );
  const current = currentResult.rows[0] as { status?: string; payment_status?: string; provider?: "stripe" | "paypal"; provider_order_id?: string | null; provider_session_id?: string | null; provider_status?: string | null; metadata?: { paymentMode?: unknown; paypalCaptureStartedAt?: unknown; trackingId?: string } | null; updated_at?: unknown; created_at?: string; paid_at?: string | null; provider_payment_id?: string | null; paypal_payment_evidence?: boolean } | undefined;
  if (!current) redirect("/admin/orders?error=not-found");
  const orderPath = returnTo === "detail" ? `/admin/orders/${id}` : "/admin/orders";
  const redirectError = (reason: string): never => redirect(`${orderPath}?error=${reason}`);
  if (current.payment_status === 'paid' && (!stage || (trackingId && !carrier) || ((stage === 'shipped' || stage === 'delivered') && (!trackingId || !carrier)))) return redirectError('invalid');
  const currentUpdatedAt = toDatabaseTimestampToken(current.updated_at);
  if (!currentUpdatedAt) return redirectError("conflict");
  const decision = validateAdminOrderTransition({
    currentStatus: current.status ?? "",
    paymentStatus: current.payment_status ?? "",
    nextStatus,
    providerOrderId: current.provider_order_id,
    providerSessionId: current.provider_session_id,
    providerStatus: current.provider_status,
  });
  let remoteCancellation: { providerStatus: string; expectedProviderStatus?: string; updatedAt: string } | null = null;
  if (!decision.allowed) {
    const providerSessionId = current.provider_session_id;
    const providerOrderId = current.provider_order_id;
    const canExpireStripeCheckout = decision.reason === "provider_active"
      && nextStatus === "cancelled"
      && current.provider === "stripe"
      && Boolean(providerSessionId);
    const canInspectPayPalOrder = decision.reason === "provider_active"
      && nextStatus === "cancelled"
      && current.provider === "paypal"
      && Boolean(providerOrderId);
    if (!canExpireStripeCheckout && !canInspectPayPalOrder) return redirectError(decision.reason);

    if (canInspectPayPalOrder && providerOrderId) {
      const mode = getPaymentMode();
      const originalMode = current.metadata?.paymentMode;
      if ((originalMode !== "live" && originalMode !== "sandbox") || originalMode !== mode) {
        return redirectError("provider_cancel_failed");
      }
      const clientId = process.env.PAYPAL_CLIENT_ID?.trim();
      const clientSecret = process.env.PAYPAL_CLIENT_SECRET?.trim();
      if (!clientId || !clientSecret) return redirectError("provider_cancel_failed");
      let inspection: Awaited<ReturnType<typeof inspectPayPalOrderForAdminCancellation>> | null = null;
      try {
        inspection = await inspectPayPalOrderForAdminCancellation({
          orderId: providerOrderId,
          localOrderId: id,
          clientId,
          clientSecret,
          mode,
          allowUncapturedMissingOrder: current.status === "pending" && current.payment_status === "unpaid"
            && ["CREATED", "PAYER_ACTION_REQUIRED", "paypal_admin_cancel_check"].includes(current.provider_status ?? "")
            && current.paid_at === null && current.provider_payment_id === null
            && current.paypal_payment_evidence === false
            && !Object.hasOwn(current.metadata ?? {}, "paypalCaptureStartedAt")
            && Boolean(current.created_at)
            && Date.now() - new Date(current.created_at ?? "").getTime() >= 6 * 60 * 60 * 1000,
        });
      } catch (error) {
        console.error("Admin PayPal order cancellation check failed", {
          orderId: id,
          error: error instanceof Error ? error.message : "PayPal order lookup failed",
        });
      }
      if (!inspection) return redirectError("provider_cancel_failed");
      if (inspection.outcome === "protected") return redirectError("provider_paid");
      if (inspection.outcome === "active") return redirectError("provider_active");

      if (["CREATED", "PAYER_ACTION_REQUIRED", "PAYPAL_ORDER_NOT_FOUND"].includes(inspection.providerStatus)) {
        if (Object.hasOwn(current.metadata ?? {}, "paypalCaptureStartedAt")) return redirectError("provider_active");
        // Fresh remote evidence is capture-free, but prevent a concurrent buyer
        // return from starting capture between that lookup and cancellation.
        const fenced = await query(
          `UPDATE orders SET provider_status = 'paypal_admin_cancel_check', updated_at = now()
           WHERE id = $1 AND provider = 'paypal' AND provider_order_id = $2
             AND status = 'pending' AND payment_status = 'unpaid'
             AND updated_at = $3::timestamptz
             AND NOT (COALESCE(metadata, '{}'::jsonb) ? 'paypalCaptureStartedAt')
           RETURNING updated_at::text AS updated_at`,
          [id, providerOrderId, currentUpdatedAt],
        );
        const fencedAt = toDatabaseTimestampToken(fenced.rows[0]?.updated_at);
        if (!fencedAt) return redirectError("conflict");
        remoteCancellation = {
          providerStatus: "cancelled_by_admin",
          expectedProviderStatus: "paypal_admin_cancel_check",
          updatedAt: fencedAt,
        };
      } else {
        const snapshot = await attachProviderReference({
          orderId: id,
          provider: "paypal",
          providerOrderId,
          providerStatus: inspection.providerStatus,
        });
        if (!snapshot) return redirectError("conflict");
        remoteCancellation = { providerStatus: inspection.providerStatus, updatedAt: snapshot.updatedAt };
      }
    }

    if (canExpireStripeCheckout) {
      const secretKey = process.env.STRIPE_SECRET_KEY?.trim();
      if (!secretKey || !providerSessionId) return redirectError("provider_cancel_failed");
      let expiration: Awaited<ReturnType<typeof expireStripeCheckoutSessionForAdmin>> | null = null;
      try {
        expiration = await expireStripeCheckoutSessionForAdmin({
          sessionId: providerSessionId,
          orderId: id,
          secretKey,
        });
      } catch (error) {
        console.error("Admin Stripe Checkout cancellation failed", {
          orderId: id,
          error: error instanceof Error ? error.message : "Stripe cancellation failed",
        });
      }
      if (!expiration) return redirectError("provider_cancel_failed");
      if (expiration.outcome === "protected") return redirectError("provider_paid");

      const snapshot = await attachProviderReference({
        orderId: id,
        provider: "stripe",
        providerSessionId,
        providerStatus: expiration.providerStatus,
      });
      if (!snapshot) {
        if (await isOrderInProviderState({ provider: "stripe", orderId: id, statuses: ["cancelled"] })) {
          revalidatePath("/admin/orders");
          revalidatePath(`/admin/orders/${id}`);
          redirect(`${orderPath}?updated=1`);
        }
        return redirectError("conflict");
      }
      remoteCancellation = { providerStatus: expiration.providerStatus, updatedAt: snapshot.updatedAt };
    }
  }

  if ((decision.allowed && decision.mode === "cancel") || remoteCancellation) {
    if (current.provider !== "stripe" && current.provider !== "paypal") redirect("/admin/orders?error=invalid-provider");
    const cancelledOrderId = await markOrderCancelled({
      orderId: id,
      provider: current.provider,
      providerOrderId: current.provider_order_id,
      providerSessionId: current.provider_session_id,
      providerStatus: remoteCancellation?.providerStatus ?? "cancelled_by_admin",
      expectedStatus: current.status,
      expectedPaymentStatus: current.payment_status,
      expectedProviderStatus: remoteCancellation?.expectedProviderStatus ?? remoteCancellation?.providerStatus ?? current.provider_status,
      expectedProviderOrderId: current.provider_order_id,
      expectedProviderSessionId: current.provider_session_id,
      expectedUpdatedAt: remoteCancellation?.updatedAt ?? currentUpdatedAt,
    });
    if (!cancelledOrderId) {
      if (!(await isOrderInProviderState({ provider: current.provider, orderId: id, statuses: ["cancelled"] }))) {
        redirectError("conflict");
      }
    }
  } else if (decision.allowed && decision.mode === "fulfillment") {
    const update = await query(
      `UPDATE orders
       SET status = $2,
           metadata = COALESCE(metadata, '{}'::jsonb) || jsonb_build_object('trackingId', $3::text, 'shippingCarrier', $6::text, 'fulfillmentStage', $7::text),
           updated_at = now()
       WHERE id = $1 AND payment_status = $4 AND status = $5
       RETURNING id`,
      [id, nextStatus, hasTracking ? trackingId || null : null, current.payment_status, current.status, carrier, stage],
    );
    if (!update.rows[0]) redirectError("conflict");
    if (trackingId && stage === 'shipped' && (current.status !== 'shipped' || current.metadata?.trackingId !== trackingId)) {
      const marketplaceOrders = await query(
        `SELECT marketplace, external_order_id FROM marketplace_orders WHERE order_id = $1`,
        [id],
      );
      await Promise.all(
        marketplaceOrders.rows.map((order: { marketplace: "amazon_de" | "ebay_de"; external_order_id: string }) =>
          enqueueMarketplaceJob(order.marketplace, "confirm_shipment", undefined, {
            externalOrderId: order.external_order_id,
            carrier: "other",
            trackingNumber: trackingId,
          }),
        ),
      );
    }
    if (stage) {
      try { await notifyShippingStage(id, stage, carrier, trackingId); }
      catch (error) { console.error('Shipping notification failed', { orderId: id, error: error instanceof Error ? error.message : 'unknown' }); }
    }
  }

  revalidatePath("/admin/orders");
  revalidatePath(`/admin/orders/${id}`);

  redirect(`${orderPath}?updated=1`);
}

export async function resendOrderNotification(formData: FormData) {
  const adminClient = await createAdminServerClient();
  const {
    data: { user },
    error: authError,
  } = await adminClient.auth.getUser();

  if (authError || !canManageOrders(user)) {
    redirect("/admin/orders?error=auth");
  }

  const id = sanitizeInput(formData.get("id"));
  if (!UUID_PATTERN.test(id)) {
    redirect("/admin/orders?error=invalid");
  }

  const result = await notifyPaidOrderAdmin(id, { force: true });
  revalidatePath("/admin/orders");
  revalidatePath(`/admin/orders/${id}`);
  redirect(
    result.status === "sent"
      ? `/admin/orders/${id}?notified=1`
      : `/admin/orders/${id}?notifyError=1`,
  );
}

export async function syncOrderRefundStatus(formData: FormData) {
  const adminClient = await createAdminServerClient();
  const {
    data: { user },
    error: authError,
  } = await adminClient.auth.getUser();

  if (authError || !canManageOrders(user)) {
    redirect("/admin/orders?error=auth");
  }

  const id = sanitizeInput(formData.get("id"));
  const returnTo = sanitizeInput(formData.get("returnTo"));
  if (!UUID_PATTERN.test(id)) {
    redirect("/admin/orders?error=invalid");
  }

  const orderPath = returnTo === "detail" ? `/admin/orders/${id}` : "/admin/orders";
  const result = await query(
    `SELECT id, status, payment_status, provider, provider_order_id, provider_payment_id, total_amount, metadata
       FROM orders
      WHERE id = $1
      LIMIT 1`,
    [id],
  );
  const current = result.rows[0] as {
    id: string;
    status?: string | null;
    payment_status?: string | null;
    provider?: "stripe" | "paypal" | null;
    provider_order_id?: string | null;
    provider_payment_id?: string | null;
    total_amount?: number | string | null;
    metadata?: { paymentMode?: unknown } | null;
  } | undefined;
  if (!current) redirect("/admin/orders?error=not-found");
  if (current.payment_status === "refunded") {
    revalidatePath("/admin/orders");
    revalidatePath(`/admin/orders/${id}`);
    redirect(`${orderPath}?updated=1`);
  }
  if (
    (current.payment_status !== "paid" && current.payment_status !== "partially_refunded")
    || (current.provider !== "paypal" && current.provider !== "stripe")
  ) {
    redirect(`${orderPath}?error=invalid`);
  }

  const mode = current.metadata?.paymentMode === "sandbox" ? "sandbox" : getPaymentMode();
  const expectedCents = Math.round(Number(current.total_amount ?? 0) * 100);
  let inspection: Awaited<ReturnType<typeof inspectProviderRefundStatus>> | null = null;
  try {
    inspection = await inspectProviderRefundStatus({
      provider: current.provider,
      providerOrderId: current.provider_order_id,
      providerPaymentId: current.provider_payment_id,
      expectedCents: Number.isFinite(expectedCents) ? expectedCents : 0,
      mode,
    });
  } catch (error) {
    console.error("Admin refund status sync failed", {
      orderId: id,
      provider: current.provider,
      error: error instanceof Error ? error.message : "unknown",
    });
  }

  if (!inspection) redirect(`${orderPath}?error=provider_sync_failed`);
  if (inspection.outcome !== "refunded") redirect(`${orderPath}?error=no_provider_refund`);

  await markOrderRefunded({
    orderId: id,
    provider: current.provider,
    providerOrderId: current.provider_order_id,
    providerPaymentId: current.provider_payment_id,
    providerStatus: inspection.providerStatus,
    fullyRefunded: inspection.fullyRefunded,
  });

  revalidatePath("/admin/orders");
  revalidatePath(`/admin/orders/${id}`);
  redirect(`${orderPath}?updated=1`);
}
