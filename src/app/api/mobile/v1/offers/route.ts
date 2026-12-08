import type { NextRequest } from "next/server";

import {
  getSellableOfferStock,
  mobileError,
  mobileJson,
  normalizeMobileCondition,
  serializeMobileOffer,
} from "@/lib/mobile-api";
import { normalizeStorageValue } from "@/lib/product-storage";
import {
  catalogSearchScore,
  getProducts,
  normalizeProductBrand,
  type Product,
  type ProductCategory,
} from "@/lib/products";

export const dynamic = "force-dynamic";

const ALLOWED_CATEGORIES = new Set<ProductCategory>([
  "smartphones",
  "tablets",
  "accessories",
  "parts",
  "consoles",
  "laptops",
]);

const ALLOWED_CONDITIONS = new Set(["new", "open_box", "used"]);

const parsePositiveInt = (raw: string | null, fallback: number, min: number, max: number): number => {
  if (!raw) return fallback;
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(max, Math.max(min, parsed));
};

const parseOptionalPriceCents = (raw: string | null): number | null => {
  if (!raw || !raw.trim()) return null;
  const parsed = Number(raw.replace(",", "."));
  if (!Number.isFinite(parsed) || parsed < 0) return null;
  return Math.round(parsed * 100);
};

export async function GET(request: NextRequest) {
  try {
    const params = request.nextUrl.searchParams;
    const rawQuery = (params.get("q") ?? "").trim();
    const rawCategory = (params.get("category") ?? "").trim().toLowerCase();
    const rawCondition = (params.get("condition") ?? "").trim().toLowerCase();
    const rawBrand = (params.get("brand") ?? "").trim().toLowerCase();
    const rawStorage = (params.get("storage") ?? "").trim();
    const normalizedStorage = rawStorage ? normalizeStorageValue(rawStorage) : null;
    const minPriceCents = parseOptionalPriceCents(params.get("minPrice"));
    const maxPriceCents = parseOptionalPriceCents(params.get("maxPrice"));
    const sort = (params.get("sort") ?? "featured").trim().toLowerCase();
    const page = parsePositiveInt(params.get("page"), 1, 1, 200);
    const limit = parsePositiveInt(params.get("limit"), 24, 1, 50);

    const categoryFilter = ALLOWED_CATEGORIES.has(rawCategory as ProductCategory)
      ? (rawCategory as ProductCategory)
      : undefined;
    const allProducts = await getProducts(categoryFilter, undefined, "de");

    // In-stock active offers only.
    const inStockEntries: Array<{ product: Product; score: number }> = [];
    for (const product of allProducts) {
      if (getSellableOfferStock(product) <= 0) continue;
      if (rawCategory && ALLOWED_CATEGORIES.has(rawCategory as ProductCategory) && product.category !== rawCategory) {
        continue;
      }
      if (rawCondition && ALLOWED_CONDITIONS.has(rawCondition)) {
        if (normalizeMobileCondition(product.condition) !== rawCondition) continue;
      }
      if (rawBrand) {
        const brandNorm = (normalizeProductBrand(product.brand) ?? product.brand ?? "").toLowerCase();
        if (brandNorm !== rawBrand) continue;
      }
      if (rawQuery) {
        const score = catalogSearchScore(product, rawQuery);
        if (score <= 0) continue;
        inStockEntries.push({ product, score });
      } else {
        inStockEntries.push({ product, score: 0 });
      }
    }

    const serialized = inStockEntries
      .map(({ product, score }) => ({ offer: serializeMobileOffer(product), product, score }))
      .filter(({ offer, product }) => {
        if (offer.stock <= 0 || offer.priceCents <= 0) return false;
        if (minPriceCents !== null && offer.priceCents < minPriceCents) return false;
        if (maxPriceCents !== null && offer.priceCents > maxPriceCents) return false;
        if (normalizedStorage) {
          const offerStorage = offer.storage ? normalizeStorageValue(offer.storage) : null;
          const anyVariantMatches = product.variants.some(
            (variant) => (variant.stock ?? 0) > 0 && normalizeStorageValue(variant.storage) === normalizedStorage,
          );
          if (offerStorage !== normalizedStorage && !anyVariantMatches) return false;
        }
        return true;
      });

    serialized.sort((a, b) => {
      if (rawQuery && a.score !== b.score) {
        return b.score - a.score;
      }
      if (sort === "price_asc") {
        return a.offer.priceCents - b.offer.priceCents;
      }
      if (sort === "price_desc") {
        return b.offer.priceCents - a.offer.priceCents;
      }
      if (sort === "newest") {
        const timeA = a.product.createdAt ? Date.parse(a.product.createdAt) : 0;
        const timeB = b.product.createdAt ? Date.parse(b.product.createdAt) : 0;
        return timeB - timeA;
      }
      // Featured default: prioritize Apple smartphones (iPhones) first, then smartphones, then featured flag.
      const rankCategory = (item: typeof a) => {
        const isApplePhone =
          item.offer.category === "smartphones" && (item.offer.brand ?? "").toLowerCase() === "apple";
        if (isApplePhone) return 0;
        if (item.offer.category === "smartphones") return 1;
        if (item.offer.category === "tablets") return 2;
        if (item.offer.category === "accessories") return 3;
        return 4;
      };
      const catDiff = rankCategory(a) - rankCategory(b);
      if (catDiff !== 0) return catDiff;
      const featDiff = Number(Boolean(b.product.isFeatured)) - Number(Boolean(a.product.isFeatured));
      if (featDiff !== 0) return featDiff;
      return a.offer.priceCents - b.offer.priceCents;
    });

    const total = serialized.length;
    const totalPages = Math.max(1, Math.ceil(total / limit));
    const safePage = Math.min(page, totalPages);
    const start = (safePage - 1) * limit;
    const offers = serialized.slice(start, start + limit).map((entry) => entry.offer);

    return mobileJson(
      {
        ok: true,
        offers,
        pagination: {
          page: safePage,
          limit,
          total,
          totalPages,
          hasMore: safePage < totalPages,
        },
      },
      { cache: "public" },
    );
  } catch (error) {
    console.error("GET /api/mobile/v1/offers failed:", error);
    return mobileError("OFFERS_LOAD_FAILED", "Angebote konnten nicht geladen werden.", 500);
  }
}
