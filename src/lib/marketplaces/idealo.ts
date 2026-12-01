import { readFile, writeFile, mkdir } from "node:fs/promises";
import { dirname } from "node:path";

import { evaluateProductChannelReadiness } from "@/lib/product-channel-readiness";
import { googleMerchantItemId, googleMerchantTitle } from "@/lib/google-merchant";
import { validatedGtin } from "@/lib/product-identifiers";
import { getProducts, type Product } from "@/lib/products";
import { germanyShippingAmount } from "@/lib/schema";
import { siteInfo } from "@/lib/site";

/**
 * idealo Partner Web Service v2 (https://idealo.github.io/partner-web-service/docs/v2/).
 * There is no sandbox: every PUT/DELETE changes the live idealo listing.
 */
const TOKEN_URL = "https://api.idealo.com/mer/businessaccount/api/v1/oauth/token";
const OFFER_BASE_URL = "https://import.idealo.com";

/** Matches the shop's /delivery-returns promise: insured, 1-3 working days after payment. */
const DELIVERY_TIME = "1-3 Werktage";

const categoryPathFor: Record<Product["category"], string[]> = {
  smartphones: ["Handys & Smartphones", "Smartphones"],
  tablets: ["Computer", "Tablets"],
  parts: ["Handys & Smartphones", "Handy-Ersatzteile"],
  accessories: ["Handys & Smartphones", "Handy-Zubehör"],
  consoles: ["Gaming", "Spielkonsolen"],
  laptops: ["Computer", "Notebooks"],
};

/** Categories under the EU energy label for smartphones and tablets (Reg. (EU) 2023/1669). */
const energyLabelCategories = new Set<Product["category"]>(["smartphones", "tablets"]);

export type IdealoOffer = {
  sku: string;
  title: string;
  price: string;
  formerPrice?: string;
  url: string;
  merchantName: string;
  paymentCosts: Record<string, string>;
  deliveryCosts: Record<string, string>;
  delivery: string;
  fulfillmentType: "PARCEL_SERVICE";
  conditionType: "NEW" | "AS_NEW" | "USED";
  condition: "UNDEFINED";
  brand?: string;
  categoryPath: string[];
  description?: string;
  imageUrls: string[];
  eans?: string[];
  hans?: string[];
  energyLabels?: {
    efficiencyClass: string;
    spectrum: string;
    labelUrl: string;
    dataSheetUrl: string;
    version: number;
  }[];
};

export type IdealoSkipped = { sku: string; title: string; reason: string };

/**
 * Google requires a decision on manufacturer identifiers (GTIN/MPN, or "none
 * exist") before it lists a product; idealo does not, and accepts offers without
 * an EAN. So for idealo that single readiness error is ignored. Every other
 * Google readiness rule still applies, including the energy-label review, and
 * products switched off for the Google feed in the admin stay off idealo too.
 */
const IDENTIFIER_DECISION_PENDING = /confirm whether manufacturer identifiers exist\.$/;

export const idealoReadiness = (product: Product): { ready: boolean; errors: string[] } => {
  const errors = evaluateProductChannelReadiness(product).google.errors
    .filter((error) => !IDENTIFIER_DECISION_PENDING.test(error));
  return { ready: errors.length === 0, errors };
};

const eligibleIdealoProducts = (products: Product[]): Product[] =>
  products.filter((product) => product.googleFeedEnabled !== false && idealoReadiness(product).ready);

const money = (value: number): string => (Math.round((value + Number.EPSILON) * 100) / 100).toFixed(2);

const absoluteUrl = (value: string): string =>
  /^https?:\/\//i.test(value) ? value : new URL(value.startsWith("/") ? value : `/${value}`, siteInfo.url).toString();

const cleanText = (value: string, maxLength: number): string => value.replace(/\s+/g, " ").trim().slice(0, maxLength);

const conditionTypeFor = (product: Product): IdealoOffer["conditionType"] =>
  product.condition === "new" ? "NEW" : product.condition === "open_box" ? "AS_NEW" : "USED";

const energyLabelsFor = (product: Product): IdealoOffer["energyLabels"] | null => {
  const label = product.energyLabel;
  if (!label?.efficiencyClass || !label.labelImage || !(label.ficheDe || label.ficheEn)) return null;
  return [{
    efficiencyClass: label.efficiencyClass,
    spectrum: "A-G",
    labelUrl: absoluteUrl(label.labelImage),
    dataSheetUrl: absoluteUrl((label.ficheDe || label.ficheEn)!),
    version: 1,
  }];
};

/**
 * Builds idealo offers for the products and variants the Google feed lists, plus
 * those held back only by a pending GTIN/MPN decision (see idealoReadiness).
 * Only in-stock items become offers: idealo has no availability flag, so an
 * out-of-stock item must be deleted instead of being listed.
 */
export const buildIdealoOffers = (products: Product[]): { offers: IdealoOffer[]; skipped: IdealoSkipped[] } => {
  const offers: IdealoOffer[] = [];
  const skipped: IdealoSkipped[] = [];
  const shipping = money(germanyShippingAmount());

  for (const product of eligibleIdealoProducts(products)) {
    const entries: [Product["variants"][number] | undefined, number][] = product.variants.length > 0
      ? product.variants.map((variant, index) => [variant, index])
      : [[undefined, 0]];

    for (const [variant, index] of entries) {
      const sku = googleMerchantItemId(product.id, variant, index);
      const title = googleMerchantTitle(product, variant);
      const stock = variant?.stock ?? product.stock ?? 0;
      if (stock <= 0) {
        skipped.push({ sku, title, reason: "out of stock" });
        continue;
      }
      const price = variant?.price ?? product.price;
      if (!Number.isFinite(price) || price <= 0) {
        skipped.push({ sku, title, reason: "no positive price" });
        continue;
      }
      const energyLabels = energyLabelsFor(product);
      if (product.condition === "new" && energyLabelCategories.has(product.category) && !energyLabels) {
        skipped.push({ sku, title, reason: "new smartphone/tablet without energy label image and data sheet" });
        continue;
      }

      const compareAtPrice = variant?.compareAtPrice ?? product.compareAtPrice;
      const mayUseProductIdentifier = !variant || product.variants.length === 1;
      const gtin = validatedGtin(variant?.gtin || (mayUseProductIdentifier ? product.gtin : undefined));
      const mpn = variant?.mpn?.trim() || (mayUseProductIdentifier ? product.mpn?.trim() : undefined);
      const variantToken = variant?.sku || [variant?.color, variant?.storage].filter(Boolean).join(" ") || (variant ? `variant-${index + 1}` : undefined);
      const url = `${siteInfo.url}/de/store/${product.slug}${variantToken ? `?variant=${encodeURIComponent(variantToken)}` : ""}`;
      const variantImages = variant?.images?.filter(Boolean) ?? [];
      const indexedImage = variant?.imageIndex !== undefined ? product.images[variant.imageIndex] : undefined;
      const primaryImage = variantImages[0] || indexedImage || product.image;
      const imagePool = variantImages.length > 0 ? variantImages : product.images;
      const imageUrls = [primaryImage, ...imagePool.filter((image) => image !== primaryImage)]
        .filter(Boolean)
        .slice(0, 10)
        .map(absoluteUrl);
      const description = cleanText(
        product.description || product.subtitle || product.featureBullets.join(" ") || product.title,
        5000,
      );

      offers.push({
        sku,
        title,
        price: money(price),
        ...(compareAtPrice && compareAtPrice > price ? { formerPrice: money(compareAtPrice) } : {}),
        url,
        merchantName: siteInfo.name,
        // Stripe (cards) and PayPal are the website's payment providers; no surcharge.
        paymentCosts: { CREDIT_CARD: "0.00", PAYPAL: "0.00" },
        deliveryCosts: { HERMES: shipping },
        delivery: DELIVERY_TIME,
        fulfillmentType: "PARCEL_SERVICE",
        conditionType: conditionTypeFor(product),
        condition: "UNDEFINED",
        ...(product.brand ? { brand: product.brand } : {}),
        categoryPath: categoryPathFor[product.category],
        ...(description ? { description } : {}),
        imageUrls,
        ...(gtin ? { eans: [gtin] } : {}),
        ...(mpn ? { hans: [mpn] } : {}),
        ...(energyLabels ? { energyLabels } : {}),
      });
    }
  }
  return { offers, skipped };
};

// ---------------------------------------------------------------------------
// API client
// ---------------------------------------------------------------------------

let tokenCache: { token: string; shopId: string; expiresAt: number } | null = null;

const required = (name: string): string => {
  const value = process.env[name]?.trim();
  if (!value) throw new Error(`${name} is not configured`);
  return value;
};

const assertConfiguredShop = (shopId: string): void => {
  const configuredShop = process.env.IDEALO_SHOP_ID?.trim();
  if (configuredShop && configuredShop !== shopId) {
    throw new Error(`idealo token belongs to shop ${shopId}, but IDEALO_SHOP_ID is ${configuredShop}`);
  }
};

export const getIdealoToken = async (): Promise<{ token: string; shopId: string }> => {
  if (tokenCache && tokenCache.expiresAt - 120_000 > Date.now()) {
    assertConfiguredShop(tokenCache.shopId);
    return tokenCache;
  }
  const basic = Buffer.from(`${required("IDEALO_CLIENT_ID")}:${required("IDEALO_CLIENT_SECRET")}`).toString("base64");
  const response = await fetch(TOKEN_URL, {
    method: "POST",
    headers: { Authorization: `Basic ${basic}`, "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "client_credentials" }),
    signal: AbortSignal.timeout(15_000),
  });
  const payload = await response.json().catch(() => null) as
    | { access_token?: string; expires_in?: number; shop_id?: number | string }
    | null;
  if (!response.ok || !payload?.access_token || payload.shop_id === undefined) {
    throw new Error(`idealo OAuth failed with HTTP ${response.status}`);
  }
  const shopId = String(payload.shop_id);
  assertConfiguredShop(shopId);
  tokenCache = {
    token: payload.access_token,
    shopId,
    expiresAt: Date.now() + Math.max(300, Number(payload.expires_in ?? 3600)) * 1000,
  };
  return tokenCache;
};

const wait = (milliseconds: number) => new Promise<void>((resolve) => setTimeout(resolve, milliseconds));

const offerRequest = async (method: "PUT" | "DELETE", sku: string, body?: unknown): Promise<number> => {
  for (let attempt = 1; ; attempt += 1) {
    const { token, shopId } = await getIdealoToken();
    const response = await fetch(
      `${OFFER_BASE_URL}/shop/${encodeURIComponent(shopId)}/offer/${encodeURIComponent(sku)}`,
      {
        method,
        headers: {
          Authorization: `Bearer ${token}`,
          ...(body ? { "Content-Type": "application/json" } : {}),
        },
        body: body ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(20_000),
      },
    );
    if (response.ok) return response.status;
    if (method === "DELETE" && response.status === 404) return 404;
    if (response.status === 401 && attempt === 1) {
      tokenCache = null;
      continue;
    }
    if ((response.status === 429 || response.status >= 500) && attempt < 4) {
      await wait(attempt * 2_000);
      continue;
    }
    const detail = (await response.text()).slice(0, 1200);
    throw new Error(`idealo ${method} ${sku} failed with HTTP ${response.status}: ${detail}`);
  }
};

export const putIdealoOffer = (offer: IdealoOffer) => offerRequest("PUT", offer.sku, offer);
export const deleteIdealoOffer = (sku: string) => offerRequest("DELETE", sku);

// ---------------------------------------------------------------------------
// Full reconciliation
// ---------------------------------------------------------------------------

type SyncRunSummary = {
  finishedAt: string;
  scope: "all" | "selected";
  offersReady: number;
  skipped: number;
  upserted: number;
  deleted: number;
  failed: { sku: string; error: string }[];
};

type SyncState = { shopId: string; skus: string[]; updatedAt: string; lastRun?: SyncRunSummary };

export type IdealoStatus = {
  configured: boolean;
  liveSyncEnabled: boolean;
  shopId: string | null;
  liveOffers: number;
  lastRun: SyncRunSummary | null;
};

/** Read-only status for the admin dashboard; never contacts idealo. */
export const readIdealoStatus = async (): Promise<IdealoStatus> => {
  const state = await readState();
  return {
    configured: Boolean(process.env.IDEALO_CLIENT_ID?.trim() && process.env.IDEALO_CLIENT_SECRET?.trim()),
    liveSyncEnabled: process.env.IDEALO_SYNC_ENABLED === "1",
    shopId: state?.shopId ?? (process.env.IDEALO_SHOP_ID?.trim() || null),
    liveOffers: state?.skus.length ?? 0,
    lastRun: state?.lastRun ?? null,
  };
};

const statePath = (): string =>
  process.env.IDEALO_STATE_FILE?.trim() || "/srv/apfel-park/app/shared/idealo-offers-state.json";

const readState = async (): Promise<SyncState | null> => {
  try {
    return JSON.parse(await readFile(statePath(), "utf8")) as SyncState;
  } catch {
    return null;
  }
};

const writeState = async (state: SyncState): Promise<void> => {
  await mkdir(dirname(statePath()), { recursive: true });
  await writeFile(statePath(), `${JSON.stringify(state, null, 2)}\n`, "utf8");
};

export type IdealoSyncResult = {
  dryRun: boolean;
  offers: IdealoOffer[];
  skipped: IdealoSkipped[];
  upserted: string[];
  deleted: string[];
  failed: { sku: string; error: string }[];
};

/**
 * Pushes every ready, in-stock product to idealo and deletes offers that were
 * pushed earlier but are no longer ready or in stock. Set IDEALO_SYNC_ENABLED=1
 * to allow live writes; otherwise this only reports what it would do.
 */
export const syncIdealoOffers = async (
  options: { dryRun?: boolean; onlySkus?: string[]; products?: Product[] } = {},
): Promise<IdealoSyncResult> => {
  const dryRun = options.dryRun ?? process.env.IDEALO_SYNC_ENABLED !== "1";
  const products = options.products ?? await getProducts(undefined, undefined, "de", { failOnError: true });
  const built = buildIdealoOffers(products);
  const only = options.onlySkus?.length ? new Set(options.onlySkus) : null;
  const offers = only ? built.offers.filter((offer) => only.has(offer.sku)) : built.offers;
  const result: IdealoSyncResult = { dryRun, offers, skipped: built.skipped, upserted: [], deleted: [], failed: [] };

  const previous = await readState();
  const wanted = new Set(built.offers.map((offer) => offer.sku));
  const toDelete = only
    ? [...only].filter((sku) => !wanted.has(sku))
    : (previous?.skus ?? []).filter((sku) => !wanted.has(sku));

  if (dryRun) {
    result.deleted = toDelete;
    return result;
  }

  const { shopId } = await getIdealoToken();
  if (previous && previous.shopId !== shopId) {
    throw new Error(`idealo state file belongs to shop ${previous.shopId}, token is for shop ${shopId}`);
  }

  for (const offer of offers) {
    try {
      await putIdealoOffer(offer);
      result.upserted.push(offer.sku);
    } catch (error) {
      result.failed.push({ sku: offer.sku, error: error instanceof Error ? error.message : String(error) });
    }
  }
  for (const sku of toDelete) {
    try {
      await deleteIdealoOffer(sku);
      result.deleted.push(sku);
    } catch (error) {
      result.failed.push({ sku, error: error instanceof Error ? error.message : String(error) });
    }
  }

  // Remember what is live on idealo so later runs can remove it. Failed
  // deletions stay in the state and are retried next run.
  const live = new Set([...(previous?.skus ?? []), ...result.upserted]);
  for (const sku of result.deleted) live.delete(sku);
  const finishedAt = new Date().toISOString();
  await writeState({
    shopId,
    skus: [...live].sort(),
    updatedAt: finishedAt,
    lastRun: {
      finishedAt,
      scope: only ? "selected" : "all",
      offersReady: offers.length,
      skipped: result.skipped.length,
      upserted: result.upserted.length,
      deleted: result.deleted.length,
      failed: result.failed.slice(0, 20).map((item) => ({ sku: item.sku, error: item.error.slice(0, 300) })),
    },
  });
  return result;
};
