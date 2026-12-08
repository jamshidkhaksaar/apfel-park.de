import type { NextRequest } from "next/server";

import {
  mobileError,
  mobileJson,
  parseMobileOfferId,
  resolveCompatibleAccessories,
  serializeMobileOffer,
  serializeMobileOfferVariants,
  type MobileOfferDetail,
} from "@/lib/mobile-api";
import { getProducts } from "@/lib/products";

export const dynamic = "force-dynamic";

export async function GET(
  _request: NextRequest,
  context: { params: Promise<{ id: string }> },
) {
  try {
    const { id: rawId } = await context.params;
    const { productKey, variantIndex } = parseMobileOfferId(rawId);
    if (!productKey) {
      return mobileError("INVALID_OFFER_ID", "Ungültige Angebots-ID.", 400);
    }

    const catalog = await getProducts(undefined, undefined, "de");
    const product = catalog.find(
      (entry) => entry.id === productKey || entry.slug === productKey,
    );

    if (!product) {
      return mobileError("OFFER_NOT_FOUND", "Angebot wurde nicht gefunden.", 404);
    }

    const explicitVariant =
      variantIndex !== null
        ? product.variants[variantIndex] ?? null
        : undefined;
    if (variantIndex !== null && !explicitVariant) {
      return mobileError("VARIANT_NOT_FOUND", "Ausgewählte Variante wurde nicht gefunden.", 404);
    }

    const baseOffer = serializeMobileOffer(product, explicitVariant);
    const compatibleAccessories = resolveCompatibleAccessories(product, catalog, 6);
    const variants = serializeMobileOfferVariants(product);

    const detail: MobileOfferDetail = {
      ...baseOffer,
      description: product.description || "",
      conditionNoteDe: product.conditionNote?.trim() || null,
      specs: product.specs ?? [],
      features: product.featureBullets ?? [],
      faq: product.faq ?? [],
      variants,
      compatibleAccessories,
    };

    return mobileJson({ ok: true, offer: detail }, { cache: "public" });
  } catch (error) {
    console.error("GET /api/mobile/v1/offers/[id] failed:", error);
    return mobileError("OFFER_LOAD_FAILED", "Angebot konnte nicht geladen werden.", 500);
  }
}
