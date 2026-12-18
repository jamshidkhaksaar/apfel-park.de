import type { Metadata } from "next";
import Link from "next/link";
import { notFound, permanentRedirect, redirect } from "next/navigation";

import { createMetadata } from "@/lib/metadata";
import { germanyPriceTitle } from "@/lib/price-title";
import { getInStockAlternatives, getProductBySlug, getCurrentSlugForOldSlug, getRelatedProducts, getRetiredProductBySlug } from "@/lib/products";
import { retiredProductTarget } from "@/lib/retired-product-redirect";
import { conditionLabel } from "@/lib/condition-labels";
import { subcategoryLabel } from "@/lib/product-subcategory";
import ProductReviews from "@/components/ProductReviews";
import { getApprovedReviews, getRatingSummary } from "@/lib/product-reviews";
import { type Locale } from "@/lib/i18n";
import {
  merchantReturnPolicy,
  offerPriceValidUntil,
  offerShippingDetails,
  germanyShippingAmount,
  offerValidFrom,
  productCategoryLabel,
  productConditionLabel,
  schemaItemCondition,
  offerDeliveryMethods,
  schemaAvailability,
} from "@/lib/schema";
import { safeJsonStringify } from "@/lib/security";
import { siteInfo } from "@/lib/site";
import ProductViewTracker from "@/components/ProductViewTracker";
import ProductDetailExperience from "@/components/ProductDetailExperience";
import { isPayPalConfigured } from '@/lib/payment-availability.server';
import RelatedProductsCarousel from "@/components/RelatedProductsCarousel";
import ProductProfessionalExperience from "@/components/ProductProfessionalExperience";
import ConditionExplainer from "@/components/store/ConditionExplainer";
import { requireLocale } from "@/lib/route-locale";
import { validatedGtin } from "@/lib/product-identifiers";
import { productVariantIdentifiers } from "@/lib/product-variant-identifiers";
import { PRODUCT_PAGE_CONTAINER_CLASS } from "@/lib/product-page-layout";
import { getProductModelCollectionLink } from "@/lib/product-model-collection";
import { getProductExperienceView } from "@/lib/product-experience-repository";

export const dynamic = "force-dynamic";

const formatMoney = (lang: Locale, value: number) =>
  new Intl.NumberFormat(lang === "de" ? "de-DE" : "en-US", {
    style: "currency",
    currency: "EUR",
  }).format(value);

const compactText = (value: string, maxLength: number): string => {
  const normalized = value.replace(/\s+/g, ' ').trim();
  if (normalized.length <= maxLength) return normalized;
  const candidate = normalized.slice(0, maxLength + 1);
  const lastSpace = candidate.lastIndexOf(' ');
  const clipped = lastSpace >= Math.floor(maxLength * 0.65)
    ? candidate.slice(0, lastSpace)
    : normalized.slice(0, maxLength);
  return `${clipped.replace(/[\s,;:.-]+$/, '')}…`;
};

const productVariantLabel = (title: string, subtitle: string): string => {
  const parts = subtitle
    .split(/[·|]/)
    .map((part) => part.trim())
    .filter(Boolean);
  const titleKey = title.toLocaleLowerCase();
  return parts.find((part) => {
    const normalized = part.replace(/\s+/g, " ").trim();
    return normalized.length <= 36
      && normalized.split(" ").length <= 6
      && !/[.!?]/.test(normalized)
      && !titleKey.includes(normalized.toLocaleLowerCase());
  }) || "";
};

const productReference = (sku: string | undefined, slug: string): string => {
  const compactSku = (sku || slug).replace(/[^a-z0-9]/gi, "").toUpperCase();
  return compactSku.slice(-6);
};

const gtinProperties = (value: string | undefined) => {
  const digits = validatedGtin(value);
  if (digits?.length === 8) return { gtin8: digits };
  if (digits?.length === 12) return { gtin12: digits };
  if (digits?.length === 13) return { gtin13: digits };
  if (digits?.length === 14) return { gtin14: digits };
  return {};
};

/**
 * A sold or switched-off product sends its visitors (and Google) to the
 * closest page that still sells the same thing instead of a 404. Removed from
 * the catalogue: permanent, so the ranking moves over. Only switched off:
 * temporary, so the page comes back as soon as it is reactivated.
 */
const redirectRetiredProduct = async (slug: string, locale: Locale): Promise<void> => {
  const retired = await getRetiredProductBySlug(slug);
  if (!retired) return;
  const target = retiredProductTarget(retired, locale);
  if (retired.deleted) permanentRedirect(target);
  redirect(target);
};

export const generateMetadata = async ({
  params,
}: {
  params: Promise<{ lang: string; slug: string }>;
}): Promise<Metadata> => {
  const { lang: rawLang, slug } = await params;
  const lang = requireLocale(rawLang);
  const locale = lang;
  const product = await getProductBySlug(slug, locale);
  if (!product) {
    const currentSlug = await getCurrentSlugForOldSlug(slug);
    if (currentSlug) {
      permanentRedirect(`/${locale}/store/${currentSlug}`);
    }
    await redirectRetiredProduct(slug, locale);
    // Throw during metadata resolution so Next can send a genuine 404 before
    // the dynamic page starts streaming. Next also adds robots noindex here.
    notFound();
  }

  const conditionLabel = productConditionLabel(locale, product.condition);
  const price = formatMoney(locale, product.price);
  const variantLabel = productVariantLabel(product.title, product.subtitle);
  const reference = productReference(product.sku, product.slug);
  // Keep English purchase intent explicit: new/open-box offer names and
  // attributes can otherwise be identical across the two locale URLs.
  const titlePrefix = locale === "en" ? "Buy " : "";
  // A product name is the model only: spec strings after a separator
  // ("iPad Air · 8GB · …") belong to the attributes, not the title.
  const modelName = product.title.split(/\s+[·|]\s+/)[0].trim() || product.title;
  const seoProductName = titlePrefix + modelName.replace(/\bApple (?=iPhone\b)/gi, "");
  const descriptiveName = [product.title, variantLabel].filter(Boolean).join(" ");
  const titleCondition = product.condition === "used"
    ? "A+"
    : product.condition === "open_box"
      ? "Open Box"
      : "";
  // Only name attributes shared by every variant; never advertise one variant
  // as if it represented a multi-storage or multi-color product page.
  const singleValue = (values: string[]) => {
    const unique = [...new Set(values.map(value => value.trim()))];
    return unique.length === 1 ? unique[0] : "";
  };
  const specValue = (pattern: RegExp) => product.specs.find(spec => pattern.test(spec.label))?.value ?? "";
  const storage = product.variants.length
    ? singleValue(product.variants.map(variant => variant.storage))
    : specValue(/^(speicher|storage)$/i);
  const color = product.variants.length
    ? singleValue(product.variants.map(variant => variant.color))
    : specValue(/^(farbe|colou?r)$/i);
  const attributes = [storage, color].filter(value => value && !seoProductName.toLocaleLowerCase().includes(value.toLocaleLowerCase()));
  // Build the title from readable parts only: model, storage, colour and
  // condition. When it does not fit, drop the least useful part first (colour,
  // then the "(Modell …)" code). No item reference and no ellipsis: both read
  // as noise in a search result. The description still carries the reference.
  // The root layout owns the remaining 13-character brand.
  const titleBudget = 47;
  const shortProductName = seoProductName.replace(/\s*\((?:Modell|Model)\s[^)]*\)/i, "").trim() || seoProductName;
  const joinTitle = (...parts: string[]) => parts.filter(Boolean).join(" ");
  const clipWords = (value: string, maxLength: number): string => {
    if (value.length <= maxLength) return value;
    // Prefer ending at a natural break ("Display für iPhone 16 Pro – Soft
    // OLED" keeps the part before the dash) over cutting mid-phrase.
    const segments = value.split(/\s+[–—|:-]\s+|,\s+/);
    let kept = segments[0];
    for (const segment of segments.slice(1)) {
      if (`${kept} ${segment}`.length > maxLength) break;
      kept = `${kept} ${segment}`;
    }
    if (kept.length <= maxLength && kept.length >= Math.floor(maxLength * 0.5)) return kept;
    const cut = value.slice(0, maxLength + 1);
    const lastSpace = cut.lastIndexOf(" ");
    return (lastSpace > 0 ? cut.slice(0, lastSpace) : value.slice(0, maxLength))
      .replace(/[\s,;:.·–—-]+$/, "")
      // A cut-off phrase ("… aus magnetischem") says less than no phrase.
      .replace(/\s+(?:aus|mit|und|von|with|and|of)\s+\S+$/i, "")
      .replace(/\s+(?:für|aus|mit|und|von|zum|zur|for|with|and|of|the|a)$/i, "")
      .replace(/[\s,;:.·–—-]+$/, "");
  };
  const titleCandidates = [
    joinTitle(seoProductName, ...attributes, titleCondition),
    joinTitle(seoProductName, attributes[0] ?? "", titleCondition),
    joinTitle(shortProductName, ...attributes, titleCondition),
    joinTitle(shortProductName, attributes[0] ?? "", titleCondition),
    joinTitle(seoProductName, titleCondition),
    joinTitle(shortProductName, titleCondition),
  ];
  const identityOrSeoTitle = titleCandidates.find(candidate => candidate.length <= titleBudget)
    ?? joinTitle(clipWords(shortProductName, titleBudget - (titleCondition ? titleCondition.length + 1 : 0)), titleCondition);
  // English searches from Germany ask "… price in Germany": devices in stock
  // put the live price in the title. Variants with different prices read "from".
  const variantPrices = product.variants.map(variant => variant.price).filter((value): value is number => typeof value === "number" && value > 0);
  const lowestPrice = Math.min(product.price, ...variantPrices);
  const priceTitle = locale === "en"
    && (product.stock ?? 0) > 0
    && (product.category === "smartphones" || product.category === "tablets")
    ? germanyPriceTitle(
        [modelName.replace(/^Apple (?=iPhone\b)/i, ""), ...attributes, titleCondition].filter(Boolean).join(" "),
        lowestPrice,
        { from: variantPrices.some(value => value !== lowestPrice) },
      )
    : null;
  const resolvedSeoTitle = priceTitle ?? identityOrSeoTitle;
  const seoDescription = compactText(
    (product.stock ?? 0) <= 0
      ? locale === "de"
        ? `${descriptiveName}: derzeit ausverkauft. ${conditionLabel}, geprüft, mit Garantie. Artikeldetails und Verfügbarkeit bei Apfel Park.`
        : `${descriptiveName}: currently out of stock. ${conditionLabel}, tested, with warranty. Product details and availability from Apfel Park.`
      : locale === "de"
        ? `${descriptiveName} für ${price}: ${conditionLabel}, geprüft, mit Garantie. Artikel ${reference}. Versand in ganz Deutschland oder Abholung in Hamburg.`
        : `${descriptiveName} for ${price}: ${conditionLabel}, tested, with warranty. Item ${reference}. Shipping across Germany or pickup in Hamburg.`,
    155,
  );

  // No og:type=product here: Next's `other` emits name= attributes, but the
  // OpenGraph product namespace needs property=, so the tags were inert and
  // og:type ended up declared twice with conflicting values. Price, condition
  // and availability already reach Google through the Product JSON-LD below.
  return createMetadata(
    lang,
    resolvedSeoTitle,
    seoDescription,
    `/store/${slug}`,
    product.image,
  );
};

export default async function ProductDetailPage({
  params,
  searchParams,
}: {
  params: Promise<{ lang: string; slug: string }>;
  searchParams?: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { lang: rawLang, slug } = await params;
  // A post-purchase invitation arrives as ?order=<id>&rt=<token>.
  const invitation = (await searchParams) ?? {};
  const lang = requireLocale(rawLang);
  const locale = lang;
  const product = await getProductBySlug(slug, locale);

  if (!product) {
    const currentSlug = await getCurrentSlugForOldSlug(slug);
    if (currentSlug) {
      // 308, not 307: redirect() is a TEMPORARY redirect, which leaves the old
      // URL indexed and does not consolidate link equity onto the new slug --
      // the whole point of keeping slug history. Same trap as src/app/page.tsx.
      permanentRedirect(`/${locale}/store/${currentSlug}`);
    }
    await redirectRetiredProduct(slug, locale);
    notFound();
  }

  const [relatedProducts, reviews, ratingSummary, experience] = await Promise.all([
    getRelatedProducts(product, 4, locale),
    getApprovedReviews(product.id),
    getRatingSummary(product.id),
    getProductExperienceView(product.id, locale),
  ]);
  const isOutOfStock = (product.stock ?? 0) <= 0;
  const alternatives = isOutOfStock ? await getInStockAlternatives(product, 6, locale) : [];
  const modelCollection = getProductModelCollectionLink(
    `${product.title} ${product.model ?? ""}`,
    product.category,
    locale,
  );
  const fulfillmentFaqPattern = /abhol|versand|liefer|pickup|shipping|deliver/i;
  const displayFaq = isOutOfStock
    ? product.faq.map((entry) =>
        fulfillmentFaqPattern.test(`${entry.question} ${entry.answer}`)
          ? {
              ...entry,
              answer: locale === "de"
                ? "Dieses Produkt ist derzeit ausverkauft. Abholung und Versand sind erst wieder möglich, wenn es im Shop als verfügbar angezeigt wird."
                : "This product is currently out of stock. Pickup and shipping resume only after the store shows it as available.",
            }
          : entry,
      )
    : product.faq;
  const categoryPath = product.category === "consoles" ? "gaming" : product.category;
  const productJsonLd = {
    "@context": "https://schema.org",
    "@type": product.variants.length > 0 ? "ProductGroup" : "Product",
    // Canonical product URL as @id, so Shopping and AI agents resolve every
    // offer and variant back to one entity.
    "@id": `${siteInfo.url}/${locale}/store/${product.slug}`,
    name: product.title,
    description: product.description || product.subtitle,
    url: `${siteInfo.url}/${locale}/store/${product.slug}`,
    image: product.images.map((image) => image.startsWith("http") ? image : `${siteInfo.url}${image}`),
    sku: product.sku || undefined,
    ...(product.mpn ? { mpn: product.mpn } : {}),
    ...(product.variants.length > 0 ? {} : gtinProperties(product.gtin)),
    ...(product.variants.length > 0 ? { productGroupID: product.id } : {}),
    category: productCategoryLabel(locale, product.category),
    ...(product.model ? { model: product.model } : {}),
    ...(product.specs.length > 0
      ? {
          additionalProperty: product.specs.map((spec) => ({
            "@type": "PropertyValue",
            name: spec.label,
            value: spec.value,
          })),
        }
      : {}),
    brand: product.brand ? { "@type": "Brand", name: product.brand } : undefined,
    aggregateRating: ratingSummary
      ? {
          "@type": "AggregateRating",
          ratingValue: ratingSummary.average,
          reviewCount: ratingSummary.count,
          bestRating: 5,
          worstRating: 1,
        }
      : undefined,
    manufacturer: product.gpsr?.manufacturer
      ? { "@type": "Organization", name: product.gpsr.manufacturer.name }
      : undefined,
    hasCertification: product.eprelId
      ? {
          "@type": "Certification",
          issuedBy: { "@type": "Organization", name: "European_Commission" },
          name: "EPREL",
          certificationIdentification: product.eprelId,
        }
      : undefined,
    hasEnergyConsumptionDetails:
      product.energyLabel?.efficiencyClass && /^[A-G]$/.test(product.energyLabel.efficiencyClass)
        ? {
            "@type": "EnergyConsumptionDetails",
            hasEnergyEfficiencyCategory: `https://schema.org/EUEnergyEfficiencyCategory${product.energyLabel.efficiencyClass}`,
          }
        : undefined,
    ...(product.variants.length > 0
      ? {
          // ProductGroup also carries the buyable default offer at the top
          // level: variant offers stay in hasVariant, while parsers that read
          // only `offers` still see price, condition and availability.
          offers: {
            "@type": "Offer",
            priceCurrency: "EUR",
            price: product.price,
            validFrom: offerValidFrom(product.createdAt),
            priceValidUntil: offerPriceValidUntil(),
            availability: schemaAvailability(product.stock),
            url: `${siteInfo.url}/${locale}/store/${product.slug}`,
            itemCondition: schemaItemCondition(product.condition),
            availableDeliveryMethod: offerDeliveryMethods,
            seller: { "@type": "Organization", "@id": `${siteInfo.url}/#online-store` },
            hasMerchantReturnPolicy: merchantReturnPolicy(),
            shippingDetails: isOutOfStock ? undefined : offerShippingDetails(),
          },
          variesBy: product.variants.some((variant) => Boolean(variant.color))
            ? ["https://schema.org/color"]
            : undefined,
          hasVariant: product.variants.map((variant, index) => {
            const identifiers = productVariantIdentifiers(product, variant);
            const variantToken = variant.sku || `${variant.color} ${variant.storage}`.trim();
            const price = variant.price ?? product.price;
            const stock = variant.stock ?? product.stock;
            const image = variant.images?.[0] ||
              (variant.imageIndex !== undefined ? product.images[variant.imageIndex] : undefined) ||
              product.image;
            return {
              "@type": "Product",
              "@id": `${siteInfo.url}/${locale}/store/${product.slug}#variant-${index + 1}`,
              name: [product.title, variant.color, variant.storage].filter(Boolean).join(" "),
              description: [product.description || product.subtitle, variant.color, variant.storage].filter(Boolean).join(" · "),
              sku: identifiers.sku,
              mpn: identifiers.mpn,
              ...gtinProperties(identifiers.gtin),
              color: variant.color,
              additionalProperty: variant.storage
                ? [{ "@type": "PropertyValue", name: "storage", value: variant.storage }]
                : undefined,
              image: image.startsWith("http") ? image : `${siteInfo.url}${image}`,
              offers: {
                "@type": "Offer",
                priceCurrency: "EUR",
                price,
                validFrom: offerValidFrom(product.createdAt),
                priceValidUntil: offerPriceValidUntil(),
                availability: schemaAvailability(stock),
                url: `${siteInfo.url}/${locale}/store/${product.slug}?variant=${encodeURIComponent(variantToken)}`,
                itemCondition: schemaItemCondition(product.condition),
                availableDeliveryMethod: offerDeliveryMethods,
                seller: { "@type": "Organization", "@id": `${siteInfo.url}/#online-store` },
                hasMerchantReturnPolicy: merchantReturnPolicy(),
                shippingDetails: stock && stock > 0 ? offerShippingDetails() : undefined,
              },
            };
          }),
        }
      : {
          offers: {
            "@type": "Offer",
            priceCurrency: "EUR",
            price: product.price,
            validFrom: offerValidFrom(product.createdAt),
            priceValidUntil: offerPriceValidUntil(),
            availability: schemaAvailability(product.stock),
            url: `${siteInfo.url}/${locale}/store/${product.slug}`,
            itemCondition: schemaItemCondition(product.condition),
            availableDeliveryMethod: offerDeliveryMethods,
            seller: { "@type": "Organization", "@id": `${siteInfo.url}/#online-store` },
            hasMerchantReturnPolicy: merchantReturnPolicy(),
            shippingDetails: isOutOfStock ? undefined : offerShippingDetails(),
          },
        }),
  };

  const breadcrumbJsonLd = {
    "@context": "https://schema.org",
    "@type": "BreadcrumbList",
    itemListElement: [
      { "@type": "ListItem", position: 1, name: locale === "de" ? "Shop" : "Store", item: `${siteInfo.url}/${locale}/store` },
      { "@type": "ListItem", position: 2, name: productCategoryLabel(locale, product.category), item: `${siteInfo.url}/${locale}/${categoryPath}` },
      ...(modelCollection
        ? [{ "@type": "ListItem", position: 3, name: modelCollection.label, item: `${siteInfo.url}/${locale}${modelCollection.href}` }]
        : []),
      { "@type": "ListItem", position: modelCollection ? 4 : 3, name: product.title, item: `${siteInfo.url}/${locale}/store/${product.slug}` },
    ],
  };
  return (
    <div className="bg-store-ground pb-[calc(9rem+env(safe-area-inset-bottom))] md:pb-0">
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: safeJsonStringify(productJsonLd) }}
      />
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: safeJsonStringify(breadcrumbJsonLd) }}
      />

      <ProductViewTracker
        productId={product.id}
        title={product.title}
        category={product.category}
        condition={product.condition}
        price={product.price}
        locale={locale}
        slug={product.slug}
      />
      <section className="py-5 md:py-10">
        <div className={PRODUCT_PAGE_CONTAINER_CLASS}>
          <div className="mb-4 flex flex-wrap items-center gap-3 text-xs font-semibold uppercase tracking-[0.22em] text-muted md:mb-6">
            <Link href={`/${locale}/store`} className="inline-flex items-center transition hover:text-gold">
              {locale === "de" ? "Shop" : "Store"}
            </Link>
            <span>/</span>
            <Link href={`/${locale}/${categoryPath}`} className="inline-flex items-center transition hover:text-gold">
              {productCategoryLabel(locale, product.category)}
            </Link>
            {modelCollection ? (
              <>
                <span>/</span>
                <Link href={`/${locale}${modelCollection.href}`} className="inline-flex items-center transition hover:text-gold">
                  {modelCollection.label}
                </Link>
              </>
            ) : null}
            <span className="hidden md:inline">/</span>
            <span className="hidden text-foreground md:inline">{product.title}</span>
          </div>

          <ProductDetailExperience
            key={product.id}
            locale={locale}
            paypalEnabled={isPayPalConfigured()}
            shippingAmount={germanyShippingAmount()}
            product={{ ...product, faq: displayFaq }}
            ratingSummary={ratingSummary}
            initialVariantToken={typeof invitation.variant === "string" ? invitation.variant : undefined}
            experience={experience}
          />

          <ConditionExplainer locale={locale} variant="compact" />

      <section className="pb-4">
        <ProductReviews
          locale={locale}
          productId={product.id}
          reviews={reviews}
          summary={ratingSummary}
          orderId={typeof invitation.order === "string" ? invitation.order : null}
          token={typeof invitation.rt === "string" ? invitation.rt : null}
        />
      </section>
      <ProductProfessionalExperience
        locale={locale}
        profile={experience.profile}
        comparisons={experience.comparisons}
        bundles={experience.bundles}
        current={{
          id: product.id,
          slug: product.slug,
          title: product.title,
          image: product.image,
          price: product.price,
          stock: product.stock ?? 0,
          condition: product.condition,
          dimensions: experience.profile.dimensions,
        }}
      />
        </div>
      </section>

      {alternatives.length > 0 ? (
        <section className="border-t border-border py-10 md:py-14" aria-labelledby="alternatives-heading">
          <div className="container-page">
            <h2 id="alternatives-heading" className="text-2xl font-semibold text-foreground">
              {locale === "de" ? "Verfügbare Alternativen" : "Available alternatives"}
            </h2>
            <p className="mt-2 max-w-2xl text-sm leading-6 text-muted">
              {locale === "de"
                ? "Dieses Gerät ist aktuell vergriffen. Diese Geräte sind sofort abholbar oder lieferbar."
                : "This device is currently sold out. These devices are in stock for pickup or delivery."}
            </p>
            <ul className="mt-5 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
              {alternatives.map((item) => (
                <li key={item.id}>
                  <Link
                    href={`/${locale}/store/${item.slug}`}
                    className="flex h-full flex-col rounded-2xl border border-border/60 bg-surface/40 p-4 transition hover:border-gold/40"
                  >
                    <span className="text-sm font-semibold leading-snug text-foreground">{item.title}</span>
                    <span className="mt-1 text-xs text-muted">{conditionLabel(locale, item.condition)}</span>
                    <span className="mt-3 text-sm font-semibold tabular-nums text-gold">{formatMoney(locale, item.price)}</span>
                  </Link>
                </li>
              ))}
            </ul>
          </div>
        </section>
      ) : null}

      {relatedProducts.length > 0 ? (
        <section className="border-t border-border py-10 md:py-14">
          <div className="container-page">
            <RelatedProductsCarousel
              locale={locale}
              products={relatedProducts.map((related) => ({
                id: related.id,
                slug: related.slug,
                title: related.title,
                image: related.image,
                price: related.price,
                metaLabel: [
                  related.subcategory && related.subcategory !== related.category
                    ? subcategoryLabel(related.subcategory, locale)
                    : null,
                  related.condition !== "new" ? conditionLabel(locale, related.condition) : null,
                ].filter(Boolean).join(" · "),
              }))}
            />
          </div>
        </section>
      ) : null}
    </div>
  );
}
