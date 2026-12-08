import AdminOrderInvoicePanel from "@/components/admin/AdminOrderInvoicePanel";
import { normalizeInvoiceAddress } from "@/lib/order-invoice";
import Link from "next/link";
import { notFound } from "next/navigation";

import { getAdminDictionary, getAdminLocale, getAdminNumberLocale } from "@/lib/admin-i18n-server";
import { getAdminPaymentStatus } from "@/lib/admin-payment-status";
import { shippingCarriers, carrierLabel, fulfillmentStages } from '@/lib/order-shipping';
import { query } from '@/lib/db';
import AdminShell from "../../../../components/admin/AdminShell";
import { resendOrderNotification, syncOrderRefundStatus, updateOrderFulfillment } from "../actions";
import { formatVariant, getOrderDetail } from "../order-data";
import { getOrderErrorMessageKey } from "../order-errors";

export const dynamic = "force-dynamic";

const STATUS_OPTIONS = ["pending", "paid", "shipped", "delivered", "cancelled"] as const;

export default async function OrderDetailPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ updated?: string; notified?: string; notifyError?: string; error?: string }>;
}) {
  const { id } = await params;
  const { updated, notified, notifyError, error } = await searchParams;
  const [order, dict, numberLocale, locale] = await Promise.all([
    getOrderDetail(id),
    getAdminDictionary(),
    getAdminNumberLocale(),
    getAdminLocale(),
  ]);

  if (!order) {
    notFound();
  }
  const shippingEmailSettings = await query("SELECT value FROM store_settings WHERE key='shipping_email_settings'");
  const shippingEmailApproved = shippingEmailSettings.rows[0]?.value?.approvedVersion === 'shipping-v1' && Boolean(shippingEmailSettings.rows[0]?.value?.approvedAt);

  const t = dict.ordersPage.detail;
  const currency = new Intl.NumberFormat(numberLocale, {
    style: "currency",
    currency: order.currency || "EUR",
  });
  const dateFormat = new Intl.DateTimeFormat(numberLocale, { dateStyle: "medium", timeStyle: "short" });
  const formatDate = (value: string | null) => (value ? dateFormat.format(new Date(value)) : "-");
  const items = Array.isArray(order.items) ? order.items : [];
  const address = order.customer_address;
  const orderLabel = order.order_number ? `#A-${order.order_number}` : `#${order.id.slice(0, 8)}`;
  const isShipping = order.shipping_method === "germany";
  const errorMessage = error ? dict.ordersPage.errors[getOrderErrorMessageKey(error)] : null;
  const payment = getAdminPaymentStatus(order, locale);

  const infoRows: Array<[string, string]> = [
    [t.createdAt, formatDate(order.created_at)],
    [t.paidAt, formatDate(order.paid_at)],
    [dict.ordersPage.table.status, order.payment_status === "refunded" ? `${dict.ordersPage.status.refunded} (${dict.ordersPage.status.cancelled})` : order.payment_status === "partially_refunded" ? `${order.status ?? "-"} · ${dict.ordersPage.status.partiallyRefunded}` : (order.status ?? "-")],
    [locale === "de" ? "Zahlung" : "Payment", payment.label],
    [locale === "de" ? "Zahlungsdetails" : "Payment details", payment.detail || "-"],
    [locale === "de" ? "Kundenhinweis bei offener Zahlung" : "Unpaid email to customer",
      order.customer_unpaid_email_sent_at ? formatDate(order.customer_unpaid_email_sent_at) :
        order.customer_unpaid_email_last_error ? (locale === "de" ? "Fehlgeschlagen – erneuter Versuch geplant" : "Failed – retry scheduled") :
          (locale === "de" ? "Noch nicht gesendet" : "Not sent yet")],
    [t.provider, order.provider ?? "-"],
    [t.paymentId, order.provider_payment_id ?? "-"],
    [t.sessionId, order.provider_session_id ?? "-"],
    [
      t.orderEmail,
      order.admin_notification_sent_at
        ? `${t.emailSent}: ${formatDate(order.admin_notification_sent_at)}`
        : t.emailNotSent,
    ],
    [t.trackingId, order.tracking_id ?? "-"],
    [locale === 'de' ? 'Versanddienst' : 'Carrier', order.shipping_carrier && shippingCarriers.includes(order.shipping_carrier as typeof shippingCarriers[number]) ? carrierLabel(order.shipping_carrier as typeof shippingCarriers[number]) : '-'],
    [locale === 'de' ? 'Versandphase' : 'Fulfillment stage', order.fulfillment_stage ?? order.status ?? '-'],
    [locale === 'de' ? 'Versand-E-Mail' : 'Shipping email', order.shipping_email_sent_at ? formatDate(order.shipping_email_sent_at) : order.shipping_email_claimed_at ? (locale === 'de' ? 'Zustellung prüfen' : 'Review delivery') : (locale === 'de' ? 'Noch nicht gesendet' : 'Not sent')],
    [
      "Condition consent",
      order.condition_consent?.accepted
        ? `✓ ${order.condition_consent.at ? formatDate(order.condition_consent.at) : ""} (${(order.condition_consent.items ?? [])
            .map((item) => `${item.title ?? "?"}: ${item.condition ?? "?"}`)
            .join(", ")})`
        : "-",
    ],
    [t.locale, order.checkout_locale?.toUpperCase() ?? "-"],
  ];

  return (
    <AdminShell title={`${dict.ordersPage.title} ${orderLabel}`}>
      {updated ? (
        <div className="mb-4 rounded-xl border border-emerald-500/40 bg-emerald-500/10 px-4 py-3 text-sm text-emerald-600">
          {dict.ordersPage.saved}
        </div>
      ) : null}
      {errorMessage ? (
        <div className="mb-4 rounded-xl border border-red-500/40 bg-red-500/10 px-4 py-3 text-sm text-red-600">
          {errorMessage}
        </div>
      ) : null}
      {notified ? (
        <div className="mb-4 rounded-xl border border-emerald-500/40 bg-emerald-500/10 px-4 py-3 text-sm text-emerald-600">
          {t.notificationSent}
        </div>
      ) : null}
      {notifyError ? (
        <div className="mb-4 rounded-xl border border-red-500/40 bg-red-500/10 px-4 py-3 text-sm text-red-600">
          {t.notificationError}
        </div>
      ) : null}
      <div className="flex flex-wrap items-center justify-between gap-4">
        <Link
          href="/admin/orders"
          className="text-xs font-semibold uppercase tracking-[0.25em] text-muted underline-offset-4 hover:underline"
        >
          &larr; {t.back}
        </Link>
        <Link
          href={`/admin/orders/${order.id}/packing-slip`}
          target="_blank"
          className="rounded-full bg-foreground px-6 py-3 text-xs font-semibold uppercase tracking-[0.25em] text-background"
        >
          {t.printSlip}
        </Link>
      </div>

      <div className="mt-6 glass-panel rounded-2xl p-6">
        <p className="text-xs font-semibold uppercase tracking-[0.2em] text-muted">{t.fulfillment}</p>
        <form action={updateOrderFulfillment} className="mt-4 flex flex-wrap items-end gap-4">
          <input type="hidden" name="id" value={order.id} />
          <input type="hidden" name="returnTo" value="detail" />
          {order.payment_status === 'paid' ? <label className="flex flex-col gap-2 text-xs font-semibold uppercase tracking-[0.2em] text-muted">
            {locale === 'de' ? 'Versandphase' : 'Fulfillment stage'}
            <select name="fulfillmentStage" defaultValue={order.fulfillment_stage || order.status || 'paid'} className="rounded-lg border border-border/60 bg-surface-strong/40 px-3 py-2.5 text-sm normal-case tracking-normal text-foreground">
              {fulfillmentStages.map(stage => <option key={stage} value={stage}>{({ paid: locale === 'de' ? 'Bezahlt' : 'Paid', packed: locale === 'de' ? 'Verpackt' : 'Packed', shipping: locale === 'de' ? 'Versandbereit' : 'Preparing shipment', shipped: locale === 'de' ? 'Versendet' : 'Shipped', delivered: locale === 'de' ? 'Zugestellt' : 'Delivered' })[stage]}</option>)}
            </select>
          </label> : <label className="flex flex-col gap-2 text-xs font-semibold uppercase tracking-[0.2em] text-muted">
            {dict.ordersPage.table.status}
            <select
              name="status"
              defaultValue={order.status ?? "pending"}
              className="rounded-lg border border-border/60 bg-surface-strong/40 px-3 py-2.5 text-sm normal-case tracking-normal text-foreground focus:outline-none"
            >
              {STATUS_OPTIONS.filter((option) =>
                order.payment_status === "paid"
                  ? option === "paid" || option === "shipped" || option === "delivered"
                  : option === "pending" || option === "cancelled",
              ).map((option) => (
                <option key={option} value={option} disabled={option === "paid"}>
                  {dict.ordersPage.status[option]}
                </option>
              ))}
            </select>
          </label>}
          {order.payment_status === 'paid' ? <label className="flex flex-col gap-2 text-xs font-semibold uppercase tracking-[0.2em] text-muted">
            {locale === 'de' ? 'Versanddienst' : 'Shipping carrier'}
            <select name="shippingCarrier" defaultValue={order.shipping_carrier || ''} className="rounded-lg border border-border/60 bg-surface-strong/40 px-3 py-2.5 text-sm normal-case tracking-normal text-foreground">
              <option value="">{locale === 'de' ? 'Bitte auswählen' : 'Select carrier'}</option>
              {shippingCarriers.map(carrier => <option key={carrier} value={carrier}>{carrierLabel(carrier)}</option>)}
            </select>
          </label> : null}
          <label className="flex min-w-[260px] flex-1 flex-col gap-2 text-xs font-semibold uppercase tracking-[0.2em] text-muted">
            {t.trackingId}
            <input
              type="text"
              name="trackingId"
              defaultValue={order.tracking_id ?? ""}
              placeholder={t.trackingPlaceholder}
              className="rounded-lg border border-border/60 bg-surface-strong/40 px-3 py-2.5 text-sm normal-case tracking-normal text-foreground placeholder:text-muted focus:outline-none"
            />
          </label>
          <button
            type="submit"
            className="rounded-full bg-foreground px-6 py-3 text-xs font-semibold uppercase tracking-[0.25em] text-background"
          >
            {t.save}
          </button>
        </form>
        {order.payment_status === 'paid' ? <p className="mt-3 text-xs text-muted">{shippingEmailApproved ? (locale === 'de' ? 'Eine neue Versandphase sendet dem Kunden einmalig eine E-Mail. Eine Sendungsnummer erfordert einen Versanddienst.' : 'A new fulfillment stage sends one customer email. A tracking number requires a carrier.') : (locale === 'de' ? 'Versand-E-Mails an Kunden warten auf die Freigabe der Design-Vorschau. Eine Sendungsnummer erfordert einen Versanddienst.' : 'Customer shipping emails await approval of the design preview. A tracking number requires a carrier.')}</p> : null}
        {order.shipping_email_last_error ? <p className="mt-2 text-xs text-red-600">{locale === 'de' ? 'Versand-E-Mail benötigt Zustellungsprüfung:' : 'Shipping email needs delivery review:'} {order.shipping_email_last_error}</p> : null}
        {order.payment_status === "paid" || order.payment_status === "partially_refunded" ? (
          <div className="mt-4 flex flex-wrap items-center gap-3 border-t border-border/60 pt-4">
            {order.payment_status === "paid" ? (
              <form action={resendOrderNotification}>
                <input type="hidden" name="id" value={order.id} />
                <button
                  type="submit"
                  className="rounded-full border border-border/60 px-5 py-2.5 text-xs font-semibold uppercase tracking-[0.2em] text-foreground"
                >
                  {t.resendEmail}
                </button>
              </form>
            ) : null}
            {order.provider === "paypal" || order.provider === "stripe" ? (
              <form action={syncOrderRefundStatus}>
                <input type="hidden" name="id" value={order.id} />
                <input type="hidden" name="returnTo" value="detail" />
                <button
                  type="submit"
                  className="rounded-full border border-amber-500/50 bg-amber-500/10 px-5 py-2.5 text-xs font-semibold uppercase tracking-[0.2em] text-amber-700 dark:text-amber-300"
                >
                  {locale === "de" ? "Erstattung prüfen (Erstattet / Storniert)" : "Sync refund (Mark Refunded / Cancelled)"}
                </button>
              </form>
            ) : null}
          </div>
        ) : null}
      </div>

      <AdminOrderInvoicePanel orderId={order.id} locale={locale} paid={order.payment_status === "paid" && order.status !== "cancelled"} billingAddress={normalizeInvoiceAddress(order.customer_address, order.customer_name ?? "")} />

      <div className="mt-6 grid gap-6 lg:grid-cols-2">
        <div className="glass-panel rounded-2xl p-6">
          <p className="text-xs font-semibold uppercase tracking-[0.2em] text-muted">{t.orderInfo}</p>
          <dl className="mt-4 space-y-3 text-sm">
            {infoRows.map(([label, value]) => (
              <div key={label} className="flex items-start justify-between gap-4">
                <dt className="text-muted">{label}</dt>
                <dd className="break-all text-right font-medium text-foreground">{value}</dd>
              </div>
            ))}
          </dl>
        </div>

        <div className="glass-panel rounded-2xl p-6">
          <p className="text-xs font-semibold uppercase tracking-[0.2em] text-muted">{t.customer}</p>
          <dl className="mt-4 space-y-3 text-sm">
            <div className="flex items-start justify-between gap-4">
              <dt className="text-muted">{t.customer}</dt>
              <dd className="text-right font-medium text-foreground">{order.customer_name ?? "-"}</dd>
            </div>
            <div className="flex items-start justify-between gap-4">
              <dt className="text-muted">{t.email}</dt>
              <dd className="break-all text-right font-medium text-foreground">{order.customer_email ?? "-"}</dd>
            </div>
            <div className="flex items-start justify-between gap-4">
              <dt className="text-muted">{t.phone}</dt>
              <dd className="text-right font-medium text-foreground">
                {order.customer_phone || t.notProvided}
              </dd>
            </div>
          </dl>

          <p className="mt-6 text-xs font-semibold uppercase tracking-[0.2em] text-muted">{t.shippingAddress}</p>
          {isShipping && address ? (
            <address className="mt-3 text-sm not-italic leading-relaxed text-foreground">
              {order.customer_name}
              <br />
              {address.line1}
              {address.line2 ? (
                <>
                  <br />
                  {address.line2}
                </>
              ) : null}
              <br />
              {address.postalCode} {address.city}
              <br />
              {address.country === "DE" ? "Deutschland" : address.country}
            </address>
          ) : (
            <p className="mt-3 text-sm text-muted">{t.pickupNote}</p>
          )}
        </div>
      </div>

      <div className="mt-6 glass-panel rounded-2xl p-6">
        <p className="text-xs font-semibold uppercase tracking-[0.2em] text-muted">{t.items}</p>
        <div className="mt-4 overflow-hidden rounded-xl border border-border/60">
          <table className="w-full text-left text-sm">
            <thead className="bg-surface-strong/60 text-xs uppercase tracking-[0.2em] text-muted">
              <tr>
                <th className="px-4 py-3">{dict.ordersPage.stats.product}</th>
                <th className="px-4 py-3">{t.sku}</th>
                <th className="px-4 py-3 text-right">{t.quantity}</th>
                <th className="px-4 py-3 text-right">{t.unitPrice}</th>
                <th className="px-4 py-3 text-right">{t.lineTotal}</th>
              </tr>
            </thead>
            <tbody>
              {items.map((item, index) => (
                <tr key={index} className="border-t border-border/50">
                  <td className="px-4 py-3 font-medium text-foreground">
                    {item.title ?? "-"}
                    {formatVariant(item) ? (
                      <span className="ml-2 text-xs text-muted">{formatVariant(item)}</span>
                    ) : null}
                  </td>
                  <td className="px-4 py-3 text-muted">{item.sku ?? "-"}</td>
                  <td className="px-4 py-3 text-right text-muted">{item.quantity ?? "-"}</td>
                  <td className="px-4 py-3 text-right text-muted">
                    {typeof item.unitAmount === "number" ? currency.format(item.unitAmount) : "-"}
                  </td>
                  <td className="px-4 py-3 text-right text-muted">
                    {typeof item.lineAmount === "number" ? currency.format(item.lineAmount) : "-"}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        <dl className="ml-auto mt-6 w-full max-w-xs space-y-2 text-sm">
          <div className="flex items-center justify-between">
            <dt className="text-muted">{t.subtotal}</dt>
            <dd className="font-medium text-foreground">
              {order.subtotal_amount != null ? currency.format(Number(order.subtotal_amount)) : "-"}
            </dd>
          </div>
          {Number(order.discount_amount ?? 0)>0?<div className="flex items-center justify-between text-emerald-500"><dt>{order.coupon_code?`Coupon ${order.coupon_code}`:"Discount"}</dt><dd className="font-medium">−{currency.format(Number(order.discount_amount))}</dd></div>:null}
          <div className="flex items-center justify-between">
            <dt className="text-muted">{t.shipping}</dt>
            <dd className="font-medium text-foreground">
              {order.shipping_amount != null ? currency.format(Number(order.shipping_amount)) : "-"}
            </dd>
          </div>
          <div className="flex items-center justify-between">
            <dt className="text-muted">{t.vat}</dt>
            <dd className="font-medium text-foreground">
              {order.vat_amount != null ? currency.format(Number(order.vat_amount)) : "-"}
            </dd>
          </div>
          <div className="flex items-center justify-between border-t border-border/60 pt-2 text-base">
            <dt className="font-semibold text-foreground">{t.total}</dt>
            <dd className="font-semibold text-foreground">{currency.format(Number(order.total_amount))}</dd>
          </div>
        </dl>
      </div>
    </AdminShell>
  );
}
