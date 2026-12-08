import type { NextRequest } from "next/server";

import { validateCartItems } from "@/lib/checkout";
import { applyCouponToValidatedCart } from "@/lib/coupon-repository";
import {
  buildMobileTaxSummary,
  conditionLabelDeFor,
  consumeMobileRateLimit,
  getMobileShopConfig,
  mobileError,
  mobileJson,
  normalizeMobileCartItems,
  normalizeMobileCondition,
  parseStrictMobileShippingMethod,
  taxRegimeForCondition,
  toAbsoluteAssetUrl,
} from "@/lib/mobile-api";

export const dynamic = "force-dynamic";

type QuotePayload = {
  items?: unknown;
  shippingMethod?: unknown;
  couponCode?: unknown;
};

const COUPON_ERROR_DE: Record<string, string> = {
  invalid: "Gutscheincode ist ungültig.",
  inactive: "Dieser Gutscheincode ist nicht mehr aktiv.",
  not_started: "Dieser Gutscheincode ist noch nicht gültig.",
  expired: "Dieser Gutscheincode ist abgelaufen.",
  not_today: "Dieser Gutscheincode ist heute nicht gültig.",
  limit_reached: "Dieser Gutscheincode wurde bereits vollständig eingelöst.",
  minimum_not_met: "Mindestbestellwert für diesen Gutscheincode nicht erreicht.",
  not_eligible: "Dieser Gutscheincode gilt nicht für die Artikel im Warenkorb.",
};

export async function POST(request: NextRequest) {
  const limit = await consumeMobileRateLimit(request.headers, "checkout_quote", 60, 5 * 60);
  if (!limit.allowed) {
    return mobileError(
      "RATE_LIMITED",
      "Zu viele Anfragen. Bitte versuche es in einem Moment erneut.",
      429,
      { "Retry-After": String(limit.retryAfter) },
    );
  }

  let payload: QuotePayload;
  try {
    payload = (await request.json()) as QuotePayload;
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

  const items = normalizeMobileCartItems(payload.items);
  if (items.length === 0) {
    return mobileError("EMPTY_CART", "Dein Warenkorb ist leer.", 400);
  }

  try {
    const [config, baseCart] = await Promise.all([
      getMobileShopConfig(),
      validateCartItems(items, shippingMethod),
    ]);

    let cart = baseCart;
    const rawCoupon = typeof payload.couponCode === "string" ? payload.couponCode.trim() : "";
    let couponInfo: {
      applied: boolean;
      code: string | null;
      discountCents: number;
      errorCode: string | null;
      errorMessageDe: string | null;
    } = {
      applied: false,
      code: rawCoupon ? rawCoupon.toUpperCase() : null,
      discountCents: 0,
      errorCode: null,
      errorMessageDe: null,
    };

    if (rawCoupon) {
      const applied = await applyCouponToValidatedCart(rawCoupon, cart);
      if (applied.ok) {
        cart = applied.cart;
        couponInfo = {
          applied: true,
          code: cart.couponCode ?? rawCoupon.toUpperCase(),
          discountCents: cart.discountAmountCents ?? 0,
          errorCode: null,
          errorMessageDe: null,
        };
      } else {
        couponInfo = {
          applied: false,
          code: rawCoupon.toUpperCase(),
          discountCents: 0,
          errorCode: applied.error,
          errorMessageDe: COUPON_ERROR_DE[applied.error] ?? "Gutscheincode konnte nicht angewendet werden.",
        };
      }
    }

    const requestedByKey = new Map<string, number>();
    for (const item of items) {
      const qty = Math.max(1, Math.floor(Number.isFinite(item.quantity) ? item.quantity : 1));
      const key = `${item.productId}:${(item.variantColor ?? "").trim()}:${(item.variantStorage ?? "").trim()}`;
      requestedByKey.set(key, (requestedByKey.get(key) ?? 0) + qty);
    }

    const stockWarnings: Array<{
      productId: string;
      title: string;
      requestedQuantity: number;
      adjustedQuantity: number;
      availableStock: number;
      reason: "adjusted" | "out_of_stock";
    }> = [];

    const quoteItems = cart.items.map((line) => {
      const exactKey = `${line.productId}:${line.variantColor ?? ""}:${line.variantStorage ?? ""}`;
      const fallbackKey = `${line.productId}::`;
      const requestedQuantity = requestedByKey.get(exactKey) ?? requestedByKey.get(fallbackKey) ?? line.quantity;
      const availableStock = typeof line.stock === "number" ? Math.max(0, Math.floor(line.stock)) : line.quantity;
      const condition = normalizeMobileCondition(line.condition);

      if (requestedQuantity > line.quantity) {
        stockWarnings.push({
          productId: line.productId,
          title: line.title,
          requestedQuantity,
          adjustedQuantity: line.quantity,
          availableStock,
          reason: "adjusted",
        });
      }

      return {
        key: line.key,
        productId: line.productId,
        slug: line.slug,
        sku: line.sku ?? null,
        title: line.title,
        image: toAbsoluteAssetUrl(line.image),
        category: line.category,
        condition,
        conditionLabelDe: conditionLabelDeFor(condition),
        variantColor: line.variantColor ?? null,
        variantStorage: line.variantStorage ?? null,
        requestedQuantity,
        quantity: line.quantity,
        availableStock,
        unitAmountCents: line.unitAmountCents,
        lineAmountCents: line.lineAmountCents,
        taxRegime: taxRegimeForCondition(condition),
      };
    });

    const discountCents = cart.discountAmountCents ?? 0;
    const discountedSubtotalCents =
      cart.discountedSubtotalAmountCents ?? Math.max(0, cart.subtotalAmountCents - discountCents);
    const taxSummary = buildMobileTaxSummary(
      quoteItems,
      cart.shippingAmountCents,
      discountCents,
      cart.vatRate,
    );
    const hasNonNewItems = quoteItems.some((line) => line.condition !== "new");

    return mobileJson(
      {
        ok: true,
        checkoutEnabled: config.checkoutEnabled,
        bannerDe: config.bannerDe,
        currency: "EUR",
        shippingMethod: cart.shippingMethod,
        items: quoteItems,
        subtotalCents: cart.subtotalAmountCents,
        discountCents,
        discountedSubtotalCents,
        shippingCents: cart.shippingAmountCents,
        totalCents: cart.totalAmountCents,
        taxSummary,
        coupon: couponInfo,
        hasNonNewItems,
        stockWarnings,
      },
      { cache: "private" },
    );
  } catch (error) {
    const message = error instanceof Error ? error.message : "Warenkorb konnte nicht geprüft werden.";
    const isOutOfStock = /out of stock|no longer available/i.test(message);
    return mobileError(
      isOutOfStock ? "OUT_OF_STOCK" : "QUOTE_FAILED",
      isOutOfStock
        ? "Ein Artikel im Warenkorb ist leider nicht mehr verfügbar oder ausverkauft."
        : message,
      400,
    );
  }
}
