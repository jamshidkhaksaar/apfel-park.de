import { createHmac, timingSafeEqual } from "node:crypto";
import { NextResponse } from "next/server";

import { query, withTransaction } from "@/lib/db";
import { deviceModelNeedles } from "@/lib/device-model";
import { carrierLabel, trackingLink, type FulfillmentStage, type ShippingCarrier } from "@/lib/order-shipping";
import { formatBatteryHealth, type BatteryHealthRange } from "@/lib/product-offer-options";
import { productStorages } from "@/lib/product-storage";
import type { Product, ProductCategory, ProductCondition, ProductFaqEntry, ProductSpec, ProductVariant } from "@/lib/products";
import { getTrustedClientIp } from "@/lib/public-rate-limit";
import { siteInfo } from "@/lib/site";
import type { CartInputItem, ShippingMethod, ValidatedCartLine } from "@/lib/checkout";

export const MOBILE_CACHE_PUBLIC = "public, max-age=30, stale-while-revalidate=60";
export const MOBILE_CACHE_PRIVATE = "private, no-store";

export type MobileTaxRegime = "standard_vat" | "margin_scheme_25a";
export type MobileCartTaxRegime = MobileTaxRegime | "mixed";
export type MobilePhotoProvenance = "unit" | "catalog";
export type MobileConditionLabelDe = "Neu" | "Open Box" | "Gebraucht A+";

export type MobileShopConfig = {
  checkoutEnabled: boolean;
  minAppVersion: string;
  bannerDe: string | null;
  currency: "EUR";
  shippingGermanyCents: number;
  shippingGermanyEur: number;
  pickupShippingCents: 0;
  deliveryEtaDe: string;
  stripePublishableKey: string | null;
  paymentMethods: {
    googlePay: boolean;
    card: boolean;
    paypal: boolean;
  };
  pickupLocation: {
    name: string;
    landmark: string;
    street: string;
    postalCode: string;
    city: string;
    country: string;
    formattedAddress: string;
    hoursDe: string;
    phoneDisplay: string;
    phoneE164: string;
    whatsappDisplay: string;
    email: string;
    mapUrl: string;
  };
  legalUrls: {
    terms: string;
    withdrawal: string;
    privacy: string;
    imprint: string;
    deliveryReturns: string;
    deviceConditions: string;
    contact: string;
  };
};

export type MobileOffer = {
  id: string;
  productId: string;
  slug: string;
  sku: string | null;
  title: string;
  subtitle: string;
  brand: string | null;
  model: string | null;
  category: ProductCategory;
  condition: ProductCondition;
  conditionLabelDe: MobileConditionLabelDe;
  color: string | null;
  storage: string | null;
  variantColor: string | null;
  variantStorage: string | null;
  priceCents: number;
  compareAtPriceCents: number | null;
  stock: number;
  pickupStock: number;
  batteryHealth: number | null;
  batteryHealthRange: BatteryHealthRange | null;
  batteryHealthLabelDe: string | null;
  photoProvenance: MobilePhotoProvenance;
  photoProvenanceLabelDe: "Originalfoto" | "Katalogfoto";
  taxRegime: MobileTaxRegime;
  taxNoticeDe: string;
  deliveryEtaDe: string;
  image: string;
  images: string[];
  webUrl: string;
  updatedAt: string | null;
};

export type MobileOfferVariant = {
  id: string;
  sku: string | null;
  color: string;
  storage: string;
  priceCents: number;
  compareAtPriceCents: number | null;
  stock: number;
  images: string[];
  isDefault: boolean;
};

export type MobileOfferDetail = MobileOffer & {
  description: string;
  conditionNoteDe: string | null;
  specs: ProductSpec[];
  features: string[];
  faq: ProductFaqEntry[];
  variants: MobileOfferVariant[];
  compatibleAccessories: MobileOffer[];
};

export type MobileOrderReceiptItem = {
  productId: string;
  title: string;
  sku: string | null;
  image: string;
  quantity: number;
  unitAmountCents: number;
  lineAmountCents: number;
  condition: string;
  variantColor: string | null;
  variantStorage: string | null;
};

export type MobileOrderReceipt = {
  id: string;
  orderNumber: string | null;
  status: string;
  paymentStatus: string;
  paymentMethod: string;
  fulfillmentStage: "pending" | FulfillmentStage | "cancelled";
  trackingId: string | null;
  carrier: string | null;
  carrierLabelDe: string | null;
  trackingUrl: string | null;
  shippingMethod: ShippingMethod;
  customerName: string;
  customerEmail: string;
  customerAddress: {
    line1?: string;
    line2?: string;
    postalCode?: string;
    city?: string;
    country?: string;
  } | null;
  items: MobileOrderReceiptItem[];
  subtotalCents: number;
  discountCents: number;
  shippingCents: number;
  vatAmountCents: number;
  totalCents: number;
  currency: "EUR";
  couponCode: string | null;
  taxSummary: {
    regime: MobileCartTaxRegime;
    noticeDe: string;
  };
  createdAt: string;
  paidAt: string | null;
  support: {
    email: string;
    phoneDisplay: string;
    phoneE164: string;
    withdrawalUrl: string;
    contactUrl: string;
    pickupAddress: string;
  };
};

export type ExistingCheckoutOrderRow = {
  id: string;
  order_number: number | null;
  status: string;
  payment_status: string;
  provider: string;
  provider_order_id: string | null;
  provider_status: string | null;
  total_amount: string | number;
  currency: string | null;
  customer_email: string | null;
  customer_name: string | null;
  customer_phone: string | null;
  customer_address: Record<string, unknown> | null;
  shipping_method: string | null;
  coupon_code: string | null;
  items: unknown;
  metadata: Record<string, unknown> | null;
};

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const INSTALL_ID_REGEX = /^[a-zA-Z0-9_-]{8,128}$/;
const DEFAULT_RECEIPT_TTL_SECONDS = 30 * 24 * 60 * 60;
const MIN_HMAC_SECRET_LENGTH = 16;

export const isUuid = (value: string): boolean => UUID_REGEX.test(value.trim());

export const formatMobileOrderNumber = (orderNumber: number | string | null | undefined): string | null => {
  if (orderNumber === null || orderNumber === undefined || orderNumber === "") return null;
  const raw = String(orderNumber).trim();
  if (!raw) return null;
  return raw.startsWith("#") ? raw : `#A-${raw}`;
};

export const mobileJson = (
  body: unknown,
  options: { status?: number; cache?: "public" | "private"; headers?: Record<string, string> } = {},
) => {
  const response = NextResponse.json(body, { status: options.status ?? 200 });
  response.headers.set("Cache-Control", options.cache === "public" ? MOBILE_CACHE_PUBLIC : MOBILE_CACHE_PRIVATE);
  response.headers.set("X-Content-Type-Options", "nosniff");
  if (options.headers) {
    for (const [key, value] of Object.entries(options.headers)) {
      response.headers.set(key, value);
    }
  }
  return response;
};

export const mobileError = (
  code: string,
  error: string,
  status: number,
  headers?: Record<string, string>,
) => mobileJson({ ok: false, code, error }, { status, cache: "private", headers });

export const parseStrictMobileShippingMethod = (value: unknown): ShippingMethod | null => {
  if (value === "germany" || value === "pickup") return value;
  return null;
};

export const getPublicSiteOrigin = (): string => {
  const configured = process.env.SITE_URL?.trim() || process.env.NEXT_PUBLIC_SITE_URL?.trim() || siteInfo.url;
  try {
    const parsed = new URL(configured);
    if (process.env.NODE_ENV === "production" && parsed.protocol !== "https:") {
      return siteInfo.url;
    }
    return parsed.origin;
  } catch {
    return siteInfo.url;
  }
};

export const toAbsoluteAssetUrl = (value: string | null | undefined): string => {
  const trimmed = (value ?? "").trim();
  if (!trimmed) return `${getPublicSiteOrigin()}/branding/logo.jpg`;
  if (/^https?:\/\//i.test(trimmed)) return trimmed;
  const origin = getPublicSiteOrigin();
  return `${origin}${trimmed.startsWith("/") ? trimmed : `/${trimmed}`}`;
};

const toCents = (eur: number): number => Math.round(eur * 100);

export const getDefaultShippingGermanyEur = (): number => {
  const raw = Number(process.env.SHOP_GERMANY_SHIPPING_AMOUNT ?? "6.9");
  return Number.isFinite(raw) && raw >= 0 ? Math.round(raw * 100) / 100 : 6.9;
};

export const buildMobileShopConfig = (
  storedValue?: Record<string, unknown> | null,
): MobileShopConfig => {
  const origin = "https://apfel-park.de";
  // Always derive shipping from SHOP_GERMANY_SHIPPING_AMOUNT so /config,
  // /checkout/quote, and /checkout/intent can never disagree.
  const shippingGermanyEur = getDefaultShippingGermanyEur();

  // The app needs the publishable key to open Stripe's payment sheet. It may be
  // set for the app alone (STRIPE_PUBLISHABLE_KEY) so the website keeps its
  // hosted Stripe Checkout. Without it, card and Google Pay are not offered:
  // a PaymentIntent the app cannot confirm would only hold stock in reserve.
  const stripeKey = process.env.STRIPE_PUBLISHABLE_KEY?.trim() || process.env.NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY?.trim() || null;
  const stripeEnabled = Boolean(process.env.STRIPE_SECRET_KEY?.trim() && stripeKey);
  const paypalEnabled = Boolean(process.env.PAYPAL_CLIENT_ID?.trim() && process.env.PAYPAL_CLIENT_SECRET?.trim());
  const paymentOverrides =
    storedValue?.paymentMethods && typeof storedValue.paymentMethods === "object"
      ? (storedValue.paymentMethods as Record<string, unknown>)
      : null;

  const minAppVersion =
    typeof storedValue?.minAppVersion === "string" && storedValue.minAppVersion.trim()
      ? storedValue.minAppVersion.trim().slice(0, 32)
      : "1.0.0";

  const bannerDe =
    typeof storedValue?.bannerDe === "string" && storedValue.bannerDe.trim()
      ? storedValue.bannerDe.trim().slice(0, 300)
      : null;

  const deliveryEtaDe =
    typeof storedValue?.deliveryEtaDe === "string" && storedValue.deliveryEtaDe.trim()
      ? storedValue.deliveryEtaDe.trim().slice(0, 80)
      : "1–3 Werktage";

  return {
    checkoutEnabled: storedValue?.checkoutEnabled !== false,
    minAppVersion,
    bannerDe,
    currency: "EUR",
    shippingGermanyCents: toCents(shippingGermanyEur),
    shippingGermanyEur,
    pickupShippingCents: 0,
    deliveryEtaDe,
    stripePublishableKey: stripeKey,
    paymentMethods: {
      googlePay: stripeEnabled && paymentOverrides?.googlePay !== false,
      card: stripeEnabled && paymentOverrides?.card !== false,
      paypal: paypalEnabled && paymentOverrides?.paypal !== false,
    },
    pickupLocation: {
      name: "Apfel Park Hamburg-Wilhelmsburg",
      landmark: siteInfo.address.landmark,
      street: siteInfo.address.street,
      postalCode: siteInfo.address.postalCode,
      city: siteInfo.address.city,
      country: siteInfo.address.country,
      formattedAddress: `${siteInfo.address.street}, ${siteInfo.address.postalCode} ${siteInfo.address.city}`,
      hoursDe: `${siteInfo.hours.days}, ${siteInfo.hours.time}`,
      phoneDisplay: siteInfo.phone,
      phoneE164: siteInfo.phoneE164,
      whatsappDisplay: siteInfo.whatsappDisplay,
      email: siteInfo.email,
      mapUrl: siteInfo.map.linkUrl,
    },
    legalUrls: {
      terms: `${origin}/de/terms`,
      withdrawal: `${origin}/de/withdrawal`,
      privacy: `${origin}/de/privacy`,
      imprint: `${origin}/de/impressum`,
      deliveryReturns: `${origin}/de/delivery-returns`,
      deviceConditions: `${origin}/de/device-conditions`,
      contact: `${origin}/de/contact`,
    },
  };
};

export async function getMobileShopConfig(): Promise<MobileShopConfig> {
  try {
    const result = await query(
      `SELECT value FROM store_settings WHERE key = $1 LIMIT 1`,
      ["mobile_shop_config"],
    );
    const raw = result.rows[0]?.value;
    const record = raw && typeof raw === "object" && !Array.isArray(raw)
      ? (raw as Record<string, unknown>)
      : null;
    return buildMobileShopConfig(record);
  } catch (error) {
    console.error("getMobileShopConfig failed, using defaults:", error);
    return buildMobileShopConfig(null);
  }
}

export const normalizeMobileCondition = (condition: string | null | undefined): ProductCondition => {
  if (condition === "used") return "used";
  if (condition === "open_box") return "open_box";
  return "new";
};

export const conditionLabelDeFor = (condition: ProductCondition): MobileConditionLabelDe => {
  if (condition === "used") return "Gebraucht A+";
  if (condition === "open_box") return "Open Box";
  return "Neu";
};

export const taxRegimeForCondition = (condition: ProductCondition): MobileTaxRegime =>
  condition === "used" ? "margin_scheme_25a" : "standard_vat";

export const taxNoticeDeForRegime = (regime: MobileTaxRegime): string =>
  regime === "margin_scheme_25a"
    ? "Differenzbesteuerung nach § 25a UStG – kein MwSt.-Ausweis"
    : "inkl. 19 % MwSt.";

export const buildMobileTaxSummary = (
  items: ReadonlyArray<{ condition: string; lineAmountCents: number }>,
  shippingCents: number,
  discountCents: number,
  vatRate: number,
): { regime: MobileCartTaxRegime; vatRate: number; vatAmountCents: number; noticeDe: string } => {
  const usedItems = items.filter((item) => normalizeMobileCondition(item.condition) === "used");
  const standardItems = items.filter((item) => normalizeMobileCondition(item.condition) !== "used");

  if (usedItems.length > 0 && standardItems.length === 0) {
    return {
      regime: "margin_scheme_25a",
      vatRate: 0,
      vatAmountCents: 0,
      noticeDe: taxNoticeDeForRegime("margin_scheme_25a"),
    };
  }

  if (usedItems.length === 0) {
    const subtotal = standardItems.reduce((sum, item) => sum + item.lineAmountCents, 0);
    const taxableTotal = Math.max(0, subtotal - discountCents) + shippingCents;
    const vatAmountCents = vatRate > 0 ? Math.round(taxableTotal - taxableTotal / (1 + vatRate)) : 0;
    return {
      regime: "standard_vat",
      vatRate,
      vatAmountCents,
      noticeDe: taxNoticeDeForRegime("standard_vat"),
    };
  }

  const totalMerchandise = items.reduce((sum, item) => sum + item.lineAmountCents, 0);
  const standardMerchandise = standardItems.reduce((sum, item) => sum + item.lineAmountCents, 0);
  const standardDiscountShare =
    totalMerchandise > 0 ? Math.round((discountCents * standardMerchandise) / totalMerchandise) : 0;
  const taxableBase = Math.max(0, standardMerchandise - standardDiscountShare) + shippingCents;
  const vatAmountCents = vatRate > 0 ? Math.round(taxableBase - taxableBase / (1 + vatRate)) : 0;
  return {
    regime: "mixed",
    vatRate,
    vatAmountCents,
    noticeDe:
      "Gemischter Warenkorb: Gebrauchtware nach § 25a UStG (kein MwSt.-Ausweis), Neu-/Open-Box-Artikel inkl. 19 % MwSt.",
  };
};

export const selectPrimaryVariant = (product: Product): ProductVariant | null => {
  if (!product.variants.length) return null;
  return (
    product.variants.find((variant) => variant.isDefault && (variant.stock ?? 0) > 0) ??
    product.variants.find((variant) => (variant.stock ?? 0) > 0) ??
    product.variants.find((variant) => variant.isDefault) ??
    product.variants[0] ??
    null
  );
};

export const getSellableOfferStock = (product: Product, variant?: ProductVariant | null): number => {
  const chosen = variant ?? selectPrimaryVariant(product);
  const raw = chosen?.stock ?? product.stock ?? 0;
  return typeof raw === "number" && Number.isFinite(raw) ? Math.max(0, Math.floor(raw)) : 0;
};

const findSpecValue = (product: Product, needles: string[]): string | null => {
  for (const spec of product.specs ?? []) {
    const label = spec.label.toLowerCase();
    if (needles.some((needle) => label.includes(needle)) && spec.value.trim()) {
      return spec.value.trim();
    }
  }
  return null;
};

const resolveOfferImages = (product: Product, variant?: ProductVariant | null): string[] => {
  const rawList: string[] = [];
  if (variant?.images?.length) rawList.push(...variant.images);
  if (
    typeof variant?.imageIndex === "number" &&
    variant.imageIndex >= 0 &&
    variant.imageIndex < product.images.length
  ) {
    rawList.push(product.images[variant.imageIndex]);
  }
  if (product.image) rawList.push(product.image);
  if (product.images?.length) rawList.push(...product.images);

  const unique: string[] = [];
  const seen = new Set<string>();
  for (const entry of rawList) {
    const trimmed = entry?.trim();
    if (!trimmed) continue;
    const absolute = toAbsoluteAssetUrl(trimmed);
    if (!seen.has(absolute)) {
      seen.add(absolute);
      unique.push(absolute);
    }
  }
  if (unique.length === 0) {
    unique.push(toAbsoluteAssetUrl(null));
  }
  return unique;
};

export const serializeMobileOffer = (
  product: Product,
  explicitVariant?: ProductVariant | null,
): MobileOffer => {
  const variant = explicitVariant !== undefined ? explicitVariant : selectPrimaryVariant(product);
  const condition = normalizeMobileCondition(product.condition);
  const taxRegime = taxRegimeForCondition(condition);
  const photoProvenance: MobilePhotoProvenance = product.hasRealProductPhotos ? "unit" : "catalog";
  const unitPrice = variant?.price ?? product.price;
  const priceCents = toCents(unitPrice);
  const rawCompare = variant?.compareAtPrice ?? product.compareAtPrice;
  const compareAtPriceCents =
    typeof rawCompare === "number" && Number.isFinite(rawCompare) && rawCompare > unitPrice
      ? toCents(rawCompare)
      : null;

  const stock = getSellableOfferStock(product, variant);
  const rawPickup = variant?.pickupStock ?? product.pickupStock ?? 0;
  const pickupStock = typeof rawPickup === "number" && Number.isFinite(rawPickup) ? Math.max(0, Math.floor(rawPickup)) : 0;

  const batteryHealth =
    typeof product.batteryHealth === "number" && Number.isFinite(product.batteryHealth)
      ? Math.round(product.batteryHealth)
      : null;
  const batteryHealthRange = batteryHealth === null && product.batteryHealthRange ? product.batteryHealthRange : null;
  const rawBatteryLabel = formatBatteryHealth(batteryHealth, batteryHealthRange ?? undefined);
  const batteryHealthLabelDe = rawBatteryLabel ? rawBatteryLabel.replace(/%$/, " %") : null;

  const variantIndex = variant ? product.variants.indexOf(variant) : -1;
  const defaultVariant = selectPrimaryVariant(product);
  const isNonPrimaryVariant = Boolean(variant && defaultVariant && variant !== defaultVariant && variantIndex >= 0);
  const id = isNonPrimaryVariant ? `${product.id}~${variantIndex}` : product.id;

  const displayColor = variant?.color?.trim() || findSpecValue(product, ["farbe", "color", "colour"]) || null;
  const displayStorage = variant?.storage?.trim() || productStorages(product)[0] || null;
  const images = resolveOfferImages(product, variant);

  return {
    id,
    productId: product.id,
    slug: product.slug,
    sku: variant?.sku?.trim() || product.sku?.trim() || null,
    title: product.title,
    subtitle: product.subtitle || "",
    brand: product.brand?.trim() || null,
    model: product.model?.trim() || null,
    category: product.category,
    condition,
    conditionLabelDe: conditionLabelDeFor(condition),
    color: displayColor,
    storage: displayStorage,
    variantColor: variant?.color ?? null,
    variantStorage: variant?.storage ?? null,
    priceCents,
    compareAtPriceCents,
    stock,
    pickupStock,
    batteryHealth,
    batteryHealthRange,
    batteryHealthLabelDe,
    photoProvenance,
    photoProvenanceLabelDe: photoProvenance === "unit" ? "Originalfoto" : "Katalogfoto",
    taxRegime,
    taxNoticeDe: taxNoticeDeForRegime(taxRegime),
    deliveryEtaDe: "1–3 Werktage",
    image: images[0],
    images,
    webUrl: `https://apfel-park.de/de/store/${product.slug}`,
    updatedAt: product.updatedAt ?? null,
  };
};

export const serializeMobileOfferVariants = (product: Product): MobileOfferVariant[] => {
  if (!product.variants.length) return [];
  const primary = selectPrimaryVariant(product);
  return product.variants
    .map((variant, index) => {
      const stock = typeof variant.stock === "number" && Number.isFinite(variant.stock)
        ? Math.max(0, Math.floor(variant.stock))
        : 0;
      const price = variant.price ?? product.price;
      const compareAt = variant.compareAtPrice ?? product.compareAtPrice;
      const isDefault = primary === variant;
      return {
        id: isDefault ? product.id : `${product.id}~${index}`,
        sku: variant.sku?.trim() || product.sku?.trim() || null,
        color: variant.color || "",
        storage: variant.storage || "",
        priceCents: toCents(price),
        compareAtPriceCents:
          typeof compareAt === "number" && Number.isFinite(compareAt) && compareAt > price
            ? toCents(compareAt)
            : null,
        stock,
        images: resolveOfferImages(product, variant),
        isDefault,
      };
    })
    .filter((variant) => variant.stock > 0);
};

export const parseMobileOfferId = (rawId: string): { productKey: string; variantIndex: number | null } => {
  const trimmed = rawId.trim();
  const tilde = trimmed.lastIndexOf("~");
  if (tilde > 0) {
    const productKey = trimmed.slice(0, tilde);
    const indexRaw = trimmed.slice(tilde + 1);
    if (/^\d+$/.test(indexRaw)) {
      return { productKey, variantIndex: Number(indexRaw) };
    }
  }
  return { productKey: trimmed, variantIndex: null };
};

export const extractExplicitDeviceModels = (text: string): string[] => {
  const results = new Set<string>();
  const addFrom = (chunk: string) => {
    for (const needle of deviceModelNeedles(chunk)) {
      const normalized = needle.toLowerCase().replace(/\s+/g, " ").trim();
      if (normalized) results.add(normalized);
    }
  };

  addFrom(text);

  // Split multi-model compatibility lists such as "iPhone 14 / iPhone 15"
  // while keeping exact variant qualifiers (Pro / Pro Max / Plus / mini) intact.
  for (const segment of text.split(/[/,|&+()]|\bund\b|\bfür\b|\bfor\b/i)) {
    const trimmed = segment.trim();
    if (trimmed.length >= 4) {
      addFrom(trimmed);
    }
  }

  return Array.from(results);
};

const ACCESSORY_SUBCATEGORY_PRIORITY = [
  "cases-hard",
  "cases-silicone",
  "cases-clear",
  "cases-wallet",
  "cases-other",
  "screen-protection",
  "charging",
];

export const resolveCompatibleAccessories = (
  device: Product,
  catalog: readonly Product[],
  limit = 6,
): MobileOffer[] => {
  if (device.category !== "smartphones" && device.category !== "tablets") {
    return [];
  }

  const deviceNeedles = new Set(
    extractExplicitDeviceModels(`${device.brand ?? ""} ${device.model ?? ""} ${device.title}`),
  );
  if (deviceNeedles.size === 0) {
    return [];
  }

  const matched: Product[] = [];
  for (const candidate of catalog) {
    if (candidate.id === device.id) continue;
    if (candidate.category !== "accessories") continue;
    if (getSellableOfferStock(candidate) <= 0) continue;

    const compatSpecText = (candidate.specs ?? [])
      .filter((spec) => /kompatib|modell|model|passend|device|gerät/i.test(spec.label))
      .map((spec) => spec.value)
      .join(" / ");
    const candidateText = [candidate.title, candidate.model ?? "", candidate.subtitle ?? "", compatSpecText]
      .filter(Boolean)
      .join(" | ");
    const candidateNeedles = extractExplicitDeviceModels(candidateText);
    if (candidateNeedles.length === 0) continue;

    const hasExactMatch = candidateNeedles.some((needle) => deviceNeedles.has(needle));
    if (hasExactMatch) {
      matched.push(candidate);
    }
  }

  if (matched.length === 0) return [];

  const rank = (item: Product) => {
    const index = ACCESSORY_SUBCATEGORY_PRIORITY.indexOf(item.subcategory ?? "");
    return index === -1 ? ACCESSORY_SUBCATEGORY_PRIORITY.length : index;
  };

  const sorted = matched.slice().sort((a, b) => {
    const rankDiff = rank(a) - rank(b);
    if (rankDiff !== 0) return rankDiff;
    return a.price - b.price;
  });

  const selected: Product[] = [];
  const usedSubcategories = new Set<string>();
  const overflow: Product[] = [];

  for (const item of sorted) {
    const key = item.subcategory || `uncategorized:${item.id}`;
    if (!usedSubcategories.has(key)) {
      usedSubcategories.add(key);
      selected.push(item);
    } else {
      overflow.push(item);
    }
  }

  return [...selected, ...overflow]
    .slice(0, Math.max(0, limit))
    .map((item) => serializeMobileOffer(item));
};

const resolveReceiptHmacSecret = (explicitSecret?: string): string => {
  const secret =
    explicitSecret?.trim() ||
    process.env.ORDER_RECEIPT_HMAC_SECRET?.trim() ||
    process.env.SESSION_SECRET?.trim() ||
    process.env.APP_SESSION_SECRET?.trim() ||
    process.env.STRIPE_WEBHOOK_SECRET?.trim() ||
    "";

  if (secret.length < MIN_HMAC_SECRET_LENGTH) {
    throw new Error("Mobile receipt signing secret is not configured");
  }
  return secret;
};

const computeReceiptSignature = (orderId: string, expiresAt: number, secret: string): Buffer =>
  createHmac("sha256", secret).update(`mobile-receipt-v1:${orderId}:${expiresAt}`).digest();

export const signMobileReceiptToken = (
  orderId: string,
  options: { secret?: string; nowSeconds?: number; ttlSeconds?: number } = {},
): string => {
  const normalizedOrderId = orderId.trim();
  if (!normalizedOrderId) {
    throw new Error("Order ID is required for receipt token");
  }
  const secret = resolveReceiptHmacSecret(options.secret);
  const nowSeconds = options.nowSeconds ?? Math.floor(Date.now() / 1000);
  const ttlSeconds = options.ttlSeconds ?? DEFAULT_RECEIPT_TTL_SECONDS;
  if (!Number.isSafeInteger(nowSeconds) || !Number.isSafeInteger(ttlSeconds) || ttlSeconds <= 0) {
    throw new Error("Invalid receipt token lifetime");
  }
  const expiresAt = nowSeconds + ttlSeconds;
  const sig = computeReceiptSignature(normalizedOrderId, expiresAt, secret).toString("base64url");
  return `v1.${expiresAt}.${sig}`;
};

export const verifyMobileReceiptToken = (
  token: string | null | undefined,
  orderId: string,
  options: { secret?: string; nowSeconds?: number } = {},
): boolean => {
  try {
    const normalizedOrderId = orderId.trim();
    const rawToken = token?.trim() ?? "";
    if (!normalizedOrderId || !rawToken) return false;
    const parts = rawToken.split(".");
    if (parts.length !== 3 || parts[0] !== "v1") return false;
    const expiresAt = Number(parts[1]);
    const nowSeconds = options.nowSeconds ?? Math.floor(Date.now() / 1000);
    if (!Number.isSafeInteger(expiresAt) || expiresAt < nowSeconds) return false;
    const received = Buffer.from(parts[2], "base64url");
    const expected = computeReceiptSignature(normalizedOrderId, expiresAt, resolveReceiptHmacSecret(options.secret));
    return received.length === expected.length && timingSafeEqual(received, expected);
  } catch {
    return false;
  }
};

export const extractBearerToken = (headers: Headers): string | null => {
  const auth = headers.get("authorization")?.trim() ?? "";
  if (!auth) return null;
  const match = /^Bearer\s+(.+)$/i.exec(auth);
  return match?.[1]?.trim() || null;
};

export const extractAppInstallId = (headers: Headers): string | null => {
  const value = headers.get("x-app-install-id")?.trim() ?? "";
  return INSTALL_ID_REGEX.test(value) ? value : null;
};

const consumeRateLimitBucket = async (
  action: string,
  bucketKey: string,
  secret: string,
  maximum: number,
  windowSeconds: number,
): Promise<{ allowed: boolean; retryAfter: number }> => {
  const bucketHash = createHmac("sha256", secret).update(`${action}:${bucketKey}`).digest("hex");
  return withTransaction(async (client) => {
    await client.query(`DELETE FROM public_request_rate_limits WHERE reset_at < now() - interval '1 day'`);
    const result = await client.query(
      `INSERT INTO public_request_rate_limits(action,bucket_hash,count,reset_at,updated_at)
       VALUES($1,$2,1,now()+($3::int * interval '1 second'),now())
       ON CONFLICT(action,bucket_hash) DO UPDATE SET
         count=CASE WHEN public_request_rate_limits.reset_at<=now() THEN 1 ELSE public_request_rate_limits.count+1 END,
         reset_at=CASE WHEN public_request_rate_limits.reset_at<=now() THEN now()+($3::int * interval '1 second') ELSE public_request_rate_limits.reset_at END,
         updated_at=now()
       RETURNING count,GREATEST(1,CEIL(EXTRACT(EPOCH FROM (reset_at-now()))))::int AS retry_after`,
      [action, bucketHash, windowSeconds],
    );
    const row = result.rows[0] as { count?: number; retry_after?: number } | undefined;
    return {
      allowed: Number(row?.count ?? maximum + 1) <= maximum,
      retryAfter: Number(row?.retry_after ?? windowSeconds),
    };
  });
};

/**
 * CGNAT-safe rate limiter:
 * - When `X-App-Install-Id` is present, enforces `maximum` per install ID and
 *   a generous `maximum * 6` shared-IP cap so German mobile carrier CGNAT users
 *   do not lock each other out while still preventing install-ID spoofing floods.
 * - Without `X-App-Install-Id`, enforces `maximum` strictly per client IP.
 */
export const consumeMobileRateLimit = async (
  headers: Headers,
  action: string,
  maximum: number,
  windowSeconds: number,
): Promise<{ allowed: boolean; retryAfter: number }> => {
  const secret =
    process.env.APP_SESSION_SECRET?.trim() ||
    process.env.SESSION_SECRET?.trim() ||
    process.env.ORDER_RECEIPT_HMAC_SECRET?.trim() ||
    process.env.STRIPE_WEBHOOK_SECRET?.trim() ||
    "";

  if (!secret) {
    return { allowed: false, retryAfter: windowSeconds };
  }

  const installId = extractAppInstallId(headers);
  const ip = getTrustedClientIp(headers);

  try {
    if (installId) {
      const installLimit = await consumeRateLimitBucket(
        `mobile_${action}_install`,
        installId,
        secret,
        maximum,
        windowSeconds,
      );
      if (!installLimit.allowed) return installLimit;

      const ipCgnatCap = Math.max(maximum * 6, 40);
      return await consumeRateLimitBucket(
        `mobile_${action}_ip`,
        ip,
        secret,
        ipCgnatCap,
        windowSeconds,
      );
    }

    return await consumeRateLimitBucket(
      `mobile_${action}_ip_strict`,
      ip,
      secret,
      maximum,
      windowSeconds,
    );
  } catch (error) {
    console.error("Mobile rate limit failed closed:", error);
    return { allowed: false, retryAfter: windowSeconds };
  }
};

export const normalizeMobileCartItems = (rawItems: unknown): CartInputItem[] => {
  if (!Array.isArray(rawItems)) return [];
  return rawItems
    .filter((entry): entry is Record<string, unknown> => Boolean(entry && typeof entry === "object"))
    .map((entry) => ({
      productId: typeof entry.productId === "string" ? entry.productId.trim() : "",
      variantColor: typeof entry.variantColor === "string" ? entry.variantColor : null,
      variantStorage: typeof entry.variantStorage === "string" ? entry.variantStorage : null,
      quantity: typeof entry.quantity === "number" ? entry.quantity : Number(entry.quantity),
    }))
    .filter((item) => item.productId.length > 0);
};

export async function findExistingOrderByIdempotencyKey(
  idempotencyKey: string,
): Promise<ExistingCheckoutOrderRow | null> {
  const trimmed = idempotencyKey.trim();
  if (!trimmed) return null;
  const result = await query(
    `SELECT id, order_number, status, payment_status, provider, provider_order_id, provider_status,
            total_amount, currency, customer_email, customer_name, customer_phone,
            customer_address, shipping_method, coupon_code, items, metadata
     FROM orders
     WHERE idempotency_key = $1
     LIMIT 1`,
    [trimmed],
  );
  return (result.rows[0] as ExistingCheckoutOrderRow | undefined) ?? null;
}

const VALID_CARRIERS = new Set<ShippingCarrier>(["dhl", "dpd", "hermes", "gls", "ups", "deutsche_post", "other"]);
const VALID_STAGES = new Set<FulfillmentStage>(["paid", "packed", "shipping", "shipped", "delivered"]);

export async function getMobileOrderReceiptById(orderId: string): Promise<MobileOrderReceipt | null> {
  if (!isUuid(orderId)) return null;
  const result = await query(
    `SELECT id, order_number, customer_name, customer_email, customer_address,
            subtotal_amount, discount_amount, shipping_amount, vat_rate, vat_amount, total_amount,
            currency, coupon_code, status, payment_status, shipping_method, provider,
            items, metadata, created_at, paid_at
     FROM orders
     WHERE id = $1
     LIMIT 1`,
    [orderId],
  );
  const row = result.rows[0] as Record<string, unknown> | undefined;
  if (!row) return null;

  const metadata =
    row.metadata && typeof row.metadata === "object" && !Array.isArray(row.metadata)
      ? (row.metadata as Record<string, unknown>)
      : {};

  const status = String(row.status ?? "pending");
  const paymentStatus = String(row.payment_status ?? "unpaid");
  const rawStage = typeof metadata.fulfillmentStage === "string" ? metadata.fulfillmentStage : null;
  const fulfillmentStage: MobileOrderReceipt["fulfillmentStage"] =
    status === "cancelled"
      ? "cancelled"
      : rawStage && VALID_STAGES.has(rawStage as FulfillmentStage)
        ? (rawStage as FulfillmentStage)
        : paymentStatus === "paid"
          ? "paid"
          : "pending";

  const rawCarrier = typeof metadata.shippingCarrier === "string" ? metadata.shippingCarrier : null;
  const carrier = rawCarrier && VALID_CARRIERS.has(rawCarrier as ShippingCarrier) ? (rawCarrier as ShippingCarrier) : null;
  const trackingId =
    typeof metadata.trackingId === "string" && metadata.trackingId.trim() ? metadata.trackingId.trim() : null;

  const rawItems = Array.isArray(row.items) ? (row.items as Array<Partial<ValidatedCartLine>>) : [];
  const items: MobileOrderReceiptItem[] = rawItems.map((item) => {
    const unitCents =
      typeof item.unitAmountCents === "number"
        ? Math.round(item.unitAmountCents)
        : toCents(Number(item.unitAmount ?? 0));
    const qty = Math.max(1, Math.floor(Number(item.quantity ?? 1)));
    const lineCents =
      typeof item.lineAmountCents === "number"
        ? Math.round(item.lineAmountCents)
        : unitCents * qty;
    return {
      productId: String(item.productId ?? ""),
      title: String(item.title ?? "Artikel"),
      sku: item.sku ? String(item.sku) : null,
      image: toAbsoluteAssetUrl(item.image),
      quantity: qty,
      unitAmountCents: unitCents,
      lineAmountCents: lineCents,
      condition: normalizeMobileCondition(item.condition),
      variantColor: item.variantColor ? String(item.variantColor) : null,
      variantStorage: item.variantStorage ? String(item.variantStorage) : null,
    };
  });

  const subtotalCents = toCents(Number(row.subtotal_amount ?? 0));
  const discountCents = toCents(Number(row.discount_amount ?? 0));
  const shippingCents = toCents(Number(row.shipping_amount ?? 0));
  const vatAmountCents = toCents(Number(row.vat_amount ?? 0));
  const totalCents = toCents(Number(row.total_amount ?? 0));
  const vatRate = Number(row.vat_rate ?? 0.19);
  const taxSummary = buildMobileTaxSummary(items, shippingCents, discountCents, vatRate);

  const rawAddress =
    row.customer_address && typeof row.customer_address === "object" && !Array.isArray(row.customer_address)
      ? (row.customer_address as MobileOrderReceipt["customerAddress"])
      : null;

  const shippingMethod: ShippingMethod = row.shipping_method === "germany" ? "germany" : "pickup";

  return {
    id: String(row.id),
    orderNumber: formatMobileOrderNumber(row.order_number as number | null | undefined),
    status,
    paymentStatus,
    paymentMethod: String(row.provider ?? "stripe"),
    fulfillmentStage,
    trackingId,
    carrier,
    carrierLabelDe: carrier ? carrierLabel(carrier) : null,
    trackingUrl: carrier && trackingId ? trackingLink(carrier, trackingId) : null,
    shippingMethod,
    customerName: String(row.customer_name ?? ""),
    customerEmail: String(row.customer_email ?? ""),
    customerAddress: rawAddress,
    items,
    subtotalCents,
    discountCents,
    shippingCents,
    vatAmountCents,
    totalCents,
    currency: "EUR",
    couponCode: typeof row.coupon_code === "string" && row.coupon_code.trim() ? row.coupon_code.trim() : null,
    taxSummary: {
      regime: taxSummary.regime,
      noticeDe: taxSummary.noticeDe,
    },
    createdAt: row.created_at instanceof Date ? row.created_at.toISOString() : String(row.created_at ?? ""),
    paidAt: row.paid_at ? (row.paid_at instanceof Date ? row.paid_at.toISOString() : String(row.paid_at)) : null,
    support: {
      email: siteInfo.email,
      phoneDisplay: siteInfo.phone,
      phoneE164: siteInfo.phoneE164,
      withdrawalUrl: "https://apfel-park.de/de/withdrawal",
      contactUrl: "https://apfel-park.de/de/contact",
      pickupAddress: `${siteInfo.address.street}, ${siteInfo.address.postalCode} ${siteInfo.address.city}`,
    },
  };
}
