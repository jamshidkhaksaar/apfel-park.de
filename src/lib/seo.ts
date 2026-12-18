import type { MetadataRoute } from "next";

import { createAdminDbClient } from "@/lib/admin-db";
import { locales } from "@/lib/i18n";
import { accessoryCollectionSlugs, getAccessoryCollection } from "@/lib/accessory-collections";
import { countActiveCategoryProducts, countActiveSubcategoryProducts, getProducts, type ProductCategory } from "@/lib/products";
import { isCategoryIndexable } from "@/lib/category-indexing";
import { isRepairBenchmarkPublished } from "@/lib/repair-price-benchmark";
import { repairServiceSlugs } from "@/lib/repair-services";
import { blackFriday } from "@/lib/black-friday";
import { campaignPageChangedAt } from "@/lib/black-week-calendar";
import { showcasePages, type ShowcaseSlug } from "@/lib/showcase-pages";
import {
  buildDefaultSeoSettings,
  getSeoRouteIdByPath,
  seoRouteDefinitions,
  splitKeywords,
  type SeoChangeFrequency,
  type SeoPageSettings,
  type SeoRouteId,
  type SeoSettings,
} from "@/lib/seo-shared";
import { siteInfo } from "@/lib/site";

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const parseBoolean = (value: unknown, fallback: boolean) =>
  typeof value === "boolean" ? value : fallback;

const parseString = (value: unknown, fallback: string) =>
  typeof value === "string" ? value : fallback;

const parsePriority = (value: unknown, fallback: number) => {
  if (typeof value !== "number" || Number.isNaN(value)) return fallback;
  return Math.min(1, Math.max(0, Math.round(value * 100) / 100));
};

const parseChangeFrequency = (
  value: unknown,
  fallback: SeoChangeFrequency,
): SeoChangeFrequency => {
  const allowed = new Set<SeoChangeFrequency>([
    "always",
    "hourly",
    "daily",
    "weekly",
    "monthly",
    "yearly",
    "never",
  ]);
  return typeof value === "string" && allowed.has(value as SeoChangeFrequency)
    ? (value as SeoChangeFrequency)
    : fallback;
};

const normalizeSettings = (input: unknown): SeoSettings => {
  const defaults = buildDefaultSeoSettings();
  if (!isObject(input)) return defaults;

  const globalInput = isObject(input.global) ? input.global : {};
  const pagesInput = isObject(input.pages) ? input.pages : {};

  return {
    global: {
      defaultOgImage: parseString(globalInput.defaultOgImage, defaults.global.defaultOgImage),
      googleVerification: parseString(globalInput.googleVerification, defaults.global.googleVerification),
      bingVerification: parseString(globalInput.bingVerification, defaults.global.bingVerification),
      enableSitemap: parseBoolean(globalInput.enableSitemap, defaults.global.enableSitemap),
      enableRobots: parseBoolean(globalInput.enableRobots, defaults.global.enableRobots),
      forceCanonical: parseBoolean(globalInput.forceCanonical, defaults.global.forceCanonical),
      defaultKeywords: {
        de: parseString(
          isObject(globalInput.defaultKeywords) ? globalInput.defaultKeywords.de : undefined,
          defaults.global.defaultKeywords.de,
        ),
        en: parseString(
          isObject(globalInput.defaultKeywords) ? globalInput.defaultKeywords.en : undefined,
          defaults.global.defaultKeywords.en,
        ),
      },
    },
    pages: seoRouteDefinitions.reduce(
      (acc, route) => {
        const routeInput: Record<string, unknown> = isObject(pagesInput[route.id])
          ? (pagesInput[route.id] as Record<string, unknown>)
          : {};
        const localesInput: Record<string, unknown> = isObject(routeInput.locales)
          ? (routeInput.locales as Record<string, unknown>)
          : {};

        acc[route.id] = {
          index: parseBoolean(routeInput.index, defaults.pages[route.id].index),
          priority: parsePriority(routeInput.priority, defaults.pages[route.id].priority),
          changeFrequency: parseChangeFrequency(
            routeInput.changeFrequency,
            defaults.pages[route.id].changeFrequency,
          ),
          locales: {
            de: {
              title: parseString(
                isObject(localesInput.de) ? localesInput.de.title : undefined,
                defaults.pages[route.id].locales.de.title,
              ),
              description: parseString(
                isObject(localesInput.de) ? localesInput.de.description : undefined,
                defaults.pages[route.id].locales.de.description,
              ),
              keywords: parseString(
                isObject(localesInput.de) ? localesInput.de.keywords : undefined,
                defaults.pages[route.id].locales.de.keywords,
              ),
            },
            en: {
              title: parseString(
                isObject(localesInput.en) ? localesInput.en.title : undefined,
                defaults.pages[route.id].locales.en.title,
              ),
              description: parseString(
                isObject(localesInput.en) ? localesInput.en.description : undefined,
                defaults.pages[route.id].locales.en.description,
              ),
              keywords: parseString(
                isObject(localesInput.en) ? localesInput.en.keywords : undefined,
                defaults.pages[route.id].locales.en.keywords,
              ),
            },
          },
        };
        return acc;
      },
      {} as Record<SeoRouteId, SeoPageSettings>,
    ),
  };
};

export const getSeoSettings = async (
  options: { failOnError?: boolean } = {},
): Promise<SeoSettings> => {
  try {
    const admin = createAdminDbClient();
    const { data, error } = await admin
      .from("store_settings")
      .select("value")
      .eq("key", "seo_settings")
      .maybeSingle();

    if (error) throw error;
    return normalizeSettings(data?.value);
  } catch (error) {
    if (options.failOnError) throw error;
    return buildDefaultSeoSettings();
  }
};

const SOLD_OUT_SITEMAP_GRACE_MS = 14 * 24 * 60 * 60 * 1000;

export const getSitemapEntries = async (): Promise<MetadataRoute.Sitemap> => {
  // A temporary dependency failure must not become a successful, shortened
  // sitemap. Ordinary page metadata keeps its existing soft fallback.
  const settings = await getSeoSettings({ failOnError: true });
  if (!settings.global.enableSitemap) return [];
  const products = await getProducts(undefined, undefined, "de", { failOnError: true });
  const categoryRoutes: Partial<Record<SeoRouteId, string>> = {
    smartphones: "smartphones",
    tablets: "tablets",
    parts: "parts",
    accessories: "accessories",
    laptops: "laptops",
    gaming: "consoles",
  };

  // A category only belongs in the sitemap once it clears the thin-content
  // threshold; the same rule drives its robots tag in generateMetadata.
  const categoryCounts = new Map<string, number>();
  await Promise.all(
    [...new Set(Object.values(categoryRoutes))].map(async (category) => {
      categoryCounts.set(category, await countActiveCategoryProducts(category as ProductCategory, { failOnError: true }));
    }),
  );

  const staticEntries = seoRouteDefinitions.flatMap((route) => {
    const pageSettings = settings.pages[route.id];
    if (!pageSettings.index) return [];

    const category = categoryRoutes[route.id];
    if (category && !isCategoryIndexable(categoryCounts.get(category) ?? 0, category)) return [];

    // Editorial showcase pages carry their own content date so improving them
    // moves the sitemap lastmod and prompts a recrawl of the refreshed copy.
    const slug = route.path.slice(1);
    const showcase = slug in showcasePages ? showcasePages[slug as ShowcaseSlug] : null;
    const lastModified = showcase?.updated ? new Date(showcase.updated) : undefined;

    // A page translated to a different slug must be listed under its own
    // localized path in every locale, never under the German slug.
    const pathFor = (locale: (typeof locales)[number]) => route.paths?.[locale] ?? route.path;

    return locales.map((locale) => ({
      url: `${siteInfo.url}/${locale}${pathFor(locale)}`,
      lastModified,
      alternates: {
        languages: {
          de: `${siteInfo.url}/de${pathFor("de")}`,
          en: `${siteInfo.url}/en${pathFor("en")}`,
          "x-default": `${siteInfo.url}/de${pathFor("de")}`,
        },
      },
    }));
  });

  const productEntries = products.flatMap((product) => {
    // updated_at, not created_at: a price, stock or content edit has to move
    // the sitemap lastmod or crawlers keep the stale copy.
    const stamp = product.updatedAt ?? product.createdAt;
    const changedAt = stamp ? new Date(stamp) : null;
    const lastModified = changedAt && !Number.isNaN(changedAt.getTime()) ? changedAt : undefined;

    // Sold-out pages stay live (200) for the equity they already earned, but the
    // sitemap advertises only inventory a crawler can actually buy today. A page
    // that sold out in the last two weeks stays listed: a product that sells on
    // its first day would otherwise never be discovered, and crawlers need one
    // more visit to pick up the sold-out state.
    if ((product.stock ?? 0) <= 0) {
      const recentlySoldOut = lastModified && Date.now() - lastModified.getTime() <= SOLD_OUT_SITEMAP_GRACE_MS;
      if (!recentlySoldOut) return [];
    }

    return locales.map((locale) => ({
      url: `${siteInfo.url}/${locale}/store/${product.slug}`,
      lastModified,
      alternates: {
        languages: {
          de: `${siteInfo.url}/de/store/${product.slug}`,
          en: `${siteInfo.url}/en/store/${product.slug}`,
          "x-default": `${siteInfo.url}/de/store/${product.slug}`,
        },
      },
    }));
  });

  // Skip subcategories with nothing sellable; those pages are noindexed, so
  // listing them would advertise thin content.
  const stockedCollectionSlugs = (
    await Promise.all(
      accessoryCollectionSlugs.map(async (slug) => {
        const copy = getAccessoryCollection(slug, "de");
        if (!copy) return null;
        return (await countActiveSubcategoryProducts(copy.subcategory, { failOnError: true })) > 0 ? slug : null;
      }),
    )
  ).filter((slug): slug is string => slug !== null);

  const accessoryCollectionEntries = stockedCollectionSlugs.flatMap((slug) =>
    locales.map((locale) => ({
      url: `${siteInfo.url}/${locale}/accessories/${slug}`,
      alternates: {
        languages: {
          de: `${siteInfo.url}/de/accessories/${slug}`,
          en: `${siteInfo.url}/en/accessories/${slug}`,
          "x-default": `${siteInfo.url}/de/accessories/${slug}`,
        },
      },
    })),
  );

  const repairServiceEntries = repairServiceSlugs.flatMap((service) =>
    locales.map((locale) => ({
      url: `${siteInfo.url}/${locale}/repairs/${service}`,
      alternates: {
        languages: {
          de: `${siteInfo.url}/de/repairs/${service}`,
          en: `${siteInfo.url}/en/repairs/${service}`,
          "x-default": `${siteInfo.url}/de/repairs/${service}`,
        },
      },
    })),
  );

  const catalogEntries = locales.map((locale) => ({
    url: `${siteInfo.url}/${locale}/store/catalog`,
    alternates: {
      languages: {
        de: `${siteInfo.url}/de/store/catalog`,
        en: `${siteInfo.url}/en/store/catalog`,
        "x-default": `${siteInfo.url}/de/store/catalog`,
      },
    },
  }));

  const guideEntries = locales.map((locale) => ({
    url: `${siteInfo.url}/${locale}/ratgeber/smartphone-laenger-nutzen`,
    alternates: {
      languages: {
        de: `${siteInfo.url}/de/ratgeber/smartphone-laenger-nutzen`,
        en: `${siteInfo.url}/en/ratgeber/smartphone-laenger-nutzen`,
        "x-default": `${siteInfo.url}/de/ratgeber/smartphone-laenger-nutzen`,
      },
    },
  }));

  const repairComparisonEntries = isRepairBenchmarkPublished()
    ? locales.map((locale) => ({
        url: `${siteInfo.url}/${locale}/repairs/preisvergleich-hamburg`,
        lastModified: new Date("2026-08-29T00:00:00+02:00"),
        alternates: {
          languages: {
            de: `${siteInfo.url}/de/repairs/preisvergleich-hamburg`,
            en: `${siteInfo.url}/en/repairs/preisvergleich-hamburg`,
            "x-default": `${siteInfo.url}/de/repairs/preisvergleich-hamburg`,
          },
        },
      }))
    : [];

  // The campaign page is one permanent URL all year (teaser → sale → "next
  // Black Week" page), so it keeps its ranking from year to year. Its lastmod
  // is the last phase switch, not "now": a date that moves on every fetch
  // teaches crawlers to ignore lastmod, and it lets IndexNow re-send the page
  // exactly when its content changes.
  const campaignChangedAt = campaignPageChangedAt();
  const seasonalEntries = locales.map((locale) => ({
        url: `${siteInfo.url}/${locale}${blackFriday.href}`,
        lastModified: campaignChangedAt,
        alternates: {
          languages: {
            de: `${siteInfo.url}/de${blackFriday.href}`,
            en: `${siteInfo.url}/en${blackFriday.href}`,
            "x-default": `${siteInfo.url}/de${blackFriday.href}`,
          },
        },
      }));

  const tradeInEntries = locales.map((locale) => ({
    url: `${siteInfo.url}/${locale}/trade-in`,
    alternates: {
      languages: {
        de: `${siteInfo.url}/de/trade-in`,
        en: `${siteInfo.url}/en/trade-in`,
        "x-default": `${siteInfo.url}/de/trade-in`,
      },
    },
  }));

  return [...staticEntries, ...seasonalEntries, ...repairServiceEntries, ...repairComparisonEntries, ...accessoryCollectionEntries, ...catalogEntries, ...guideEntries, ...tradeInEntries, ...productEntries];
};

/**
 * AI answer engines and assistants. These are listed explicitly so the public
 * catalogue, prices and repair facts stay citable in AI answers and so the
 * policy does not silently regress if the "*" group is ever tightened.
 */
const AI_CRAWLERS = [
  "GPTBot", // OpenAI crawler (ChatGPT)
  "OAI-SearchBot", // OpenAI search index
  "ChatGPT-User", // ChatGPT browsing on a user's request
  "ClaudeBot", // Anthropic crawler
  "Claude-User", // Claude browsing on a user's request
  "anthropic-ai", // Anthropic training
  "PerplexityBot", // Perplexity index
  "Perplexity-User", // Perplexity browsing on a user's request
  "Google-Extended", // Gemini / Vertex grounding
  "Applebot-Extended", // Apple Intelligence
  "CCBot", // Common Crawl corpora
  "Bytespider", // ByteDance
  "Amazonbot", // Amazon
  "meta-externalagent", // Meta AI
  "DuckAssistBot", // DuckDuckGo AI
  "cohere-ai", // Cohere
] as const;

export const getRobotsConfig = async (): Promise<MetadataRoute.Robots> => {
  const settings = await getSeoSettings();
  const common = {
    sitemap: settings.global.enableSitemap ? `${siteInfo.url}/sitemap.xml` : undefined,
  };

  if (!settings.global.enableRobots) {
    return {
      ...common,
      rules: {
        userAgent: "*",
        disallow: "/",
      },
    };
  }

  // Longest-match wins, so the specific /api/meta allow overrides the broader
  // /api/ disallow. Every named group repeats both lists: a named group
  // replaces the "*" group for that crawler rather than extending it.
  // The machine-readable surface is deliberately open to every crawler,
  // including the AI agents that cite the shop in answers: robots.txt, the
  // markdown twins, llms.txt / llms-full.txt and ai.txt. Keep this list in
  // sync with src/lib/llms.ts and src/app/ai.txt/route.ts.
  const allow = [
    "/",
    "/api/meta/catalog.csv",
    "/google-merchant.xml",
    "/google-local-inventory.txt",
    "/llms.txt",
    "/llms-full.txt",
    "/ai.txt",
  ];
  // /shop-tv is the in-store TV loop (public/shop-tv/index.html). The TV
  // needs the URL to stream, but it must never be crawled or indexed.
  const disallow = ["/admin", "/api/", "/shop-tv"];

  return {
    ...common,
    rules: [
      {
        userAgent: "*",
        allow,
        disallow,
      },
      ...AI_CRAWLERS.map((userAgent) => ({ userAgent, allow, disallow })),
    ],
  };
};

export {
  buildDefaultSeoSettings,
  getSeoRouteIdByPath,
  seoRouteDefinitions,
  splitKeywords,
};
export type {
  SeoChangeFrequency,
  SeoGlobalSettings,
  SeoLocaleFields,
  SeoPageSettings,
  SeoRouteDefinition,
  SeoRouteId,
  SeoSettings,
} from "@/lib/seo-shared";
