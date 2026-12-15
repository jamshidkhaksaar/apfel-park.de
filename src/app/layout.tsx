import type { Metadata } from "next";
import { Inter, Sora } from "next/font/google";
import { cookies, headers } from "next/headers";

import { createAdminDbClient } from "@/lib/admin-db";
import { BrandingProvider, type BrandingAssets } from "@/components/BrandingProvider";
import { getPromoProducts, getPromoPopupSettings } from "@/lib/products";
import { safeJsonStringify } from "@/lib/security";
import { merchantReturnPolicy, organizationShippingService } from "@/lib/schema";
import { getSeoSettings, splitKeywords } from "@/lib/seo";
import { siteInfo } from "@/lib/site";
import { businessSchemaIdentity, googleBusinessProfileUrl, onlineStoreSchemaId, onlineStoreSchemaIdentity } from '@/lib/business-identity';
import { isTrackedHost } from "@/lib/analytics";
import { canBootstrapPublicAnalytics, isPrivateAnalyticsPath } from "@/lib/analytics-url";
import { getMarketingIntegrations, getSiteSocialLinks, getWhatsAppWidgetSettings } from "@/lib/site-settings-server";
import { getEffectiveCampaign } from "@/lib/seasonal-theme-server";

import "./globals.css";
import AppWrapper from "../components/AppWrapper";
import NumericInputScrollGuard from "../components/NumericInputScrollGuard";
import LanguageTransitionProvider from "../components/LanguageTransition";
import ThemeProvider, { ThemeScript } from "../components/ThemeProvider";

const inter = Inter({
  variable: "--font-sans",
  subsets: ["latin"],
});

const soraDisplay = Sora({
  variable: "--font-display",
  subsets: ["latin"],
  weight: ["400", "500", "600", "700", "800"],
});

const normalizeImageUrl = (value: string) => {
  if (!value) return undefined;
  if (value.startsWith("http://") || value.startsWith("https://")) return value;
  return `https://apfel-park.de${value.startsWith("/") ? value : `/${value}`}`;
};

export const generateMetadata = async (): Promise<Metadata> => {
  const [seo, requestHeaders] = await Promise.all([getSeoSettings(), headers()]);
  const requestPath = requestHeaders.get("x-apfel-pathname");
  const ogImage = normalizeImageUrl(seo.global.defaultOgImage);

  const defaultTitle = "Apfel Park – iPhone & Smartphones kaufen in Hamburg";
  const defaultDescription =
    "Smartphones und iPhones in Hamburg-Wilhelmsburg: neu, Open Box und gebraucht mit klar ausgewiesenem Zustand. Ankauf und Reparatur vor Ort.";

  return {
    metadataBase: new URL("https://apfel-park.de"),
    referrer: !requestPath || isPrivateAnalyticsPath(requestPath) ? "no-referrer" : undefined,
    title: {
      default: defaultTitle,
      template: "%s | Apfel Park",
    },
    description: defaultDescription,
    keywords: splitKeywords(seo.global.defaultKeywords.de),
    verification: {
      google: seo.global.googleVerification || undefined,
      other: {
        ...(seo.global.bingVerification ? { "msvalidate.01": seo.global.bingVerification } : {}),
        "facebook-domain-verification": "0t4jnlg1dykib884mbuxgkzymjxkyi",
      },
    },
    openGraph: {
      title: defaultTitle,
      description: defaultDescription,
      type: "website",
      url: "https://apfel-park.de",
      siteName: "Apfel Park",
      images: ogImage ? [{ url: ogImage }] : undefined,
    },
    twitter: {
      card: "summary_large_image",
      title: defaultTitle,
      description: defaultDescription,
      images: ogImage ? [ogImage] : undefined,
    },
  };
};

const getBrandingAssets = async (): Promise<BrandingAssets | null> => {
  try {
    const admin = createAdminDbClient();
    const { data } = await admin
      .from("store_settings")
      .select("value")
      .eq("key", "branding_assets")
      .maybeSingle();

    return (data?.value as BrandingAssets | null) ?? null;
  } catch {
    return null;
  }
};

export default async function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  const [cookieStore, requestHeaders] = await Promise.all([cookies(), headers()]);
  const requestPath = requestHeaders.get("x-apfel-pathname");
  const publicAnalyticsDocument = canBootstrapPublicAnalytics(requestPath);
  // Pulse (Ciphera) is cookie-free; it only counts the live domain so local
  // and staging copies never show up as visits.
  const requestHost = (requestHeaders.get("x-forwarded-host") ?? requestHeaders.get("host") ?? "").split(",")[0].trim().replace(/:\d+$/, "");
  const pulseAnalytics = publicAnalyticsDocument && isTrackedHost(requestHost);
  const langCookie = cookieStore.get("apfel-lang");
  const pathLocale = requestHeaders.get("x-apfel-pathname")?.match(/^\/(de|en)(?:\/|$)/)?.[1];
  const lang = pathLocale === "en" || pathLocale === "de"
    ? pathLocale
    : langCookie?.value === "en"
      ? "en"
      : "de";
  const campaign = await getEffectiveCampaign();
  // The campaign art direction is for customers only. The admin and the login
  // keep their normal palette: staff reported poor readability on the red
  // and black campaign tokens.
  const isStaffSurface = /^\/(admin|login)(\/|$)/.test(requestPath ?? "");
  const season = isStaffSurface ? null : campaign.theme;
  const themeCookie = cookieStore.get("apfel-theme");
  const hasThemeCookie = themeCookie?.value === "dark" || themeCookie?.value === "mono";
  // A campaign art direction needs the dark token set. The cookie is left
  // untouched, so the customer's own choice returns when the window closes.
  const theme: "dark" | "mono" = season?.forcedTheme
    ?? (themeCookie?.value === "dark" ? "dark" : "mono");
  const [branding, promo, marketing, whatsapp, socialLinks] = await Promise.all([
    getBrandingAssets(),
    getPromoPopupSettings(),
    getMarketingIntegrations(),
    getWhatsAppWidgetSettings(),
    getSiteSocialLinks(),
  ]);
  const promoProducts = promo.enabled
    ? await getPromoProducts(promo.pinnedProductIds)
    : [];
  const organizationJsonLd = {
    "@context": "https://schema.org",
    "@graph": [
      {
        ...businessSchemaIdentity,
        image: normalizeImageUrl(branding?.ogImage ?? ""),
        logo: normalizeImageUrl(branding?.logo ?? ""),
        currenciesAccepted: "EUR",
        openingHoursSpecification: [{
          "@type": "OpeningHoursSpecification",
          dayOfWeek: ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"],
          opens: "09:30",
          closes: "20:00",
        }],
        hasMap: siteInfo.map.linkUrl,
        // The Google Business Profile is the strongest public corroboration of
        // this entity, so it belongs in sameAs alongside the social profiles.
        sameAs: [...new Set([googleBusinessProfileUrl, ...Object.values(socialLinks)])],
      },
      {
        ...onlineStoreSchemaIdentity,
        logo: normalizeImageUrl(branding?.logo ?? ""),
        image: normalizeImageUrl(branding?.ogImage ?? ""),
        hasMerchantReturnPolicy: merchantReturnPolicy(),
        hasShippingService: organizationShippingService(),
        sameAs: [...new Set(Object.values(socialLinks))],
      },
      {
        "@type": "WebSite",
        "@id": `${siteInfo.url}/#website`,
        name: siteInfo.name,
        url: siteInfo.url,
        publisher: { "@id": onlineStoreSchemaId },
        inLanguage: ["de-DE", "en-DE"],
      },
    ],
  };

  return (
    <html
      lang={lang}
      data-theme={theme}
      data-theme-source={season ? "season" : hasThemeCookie ? "cookie" : "default"}
      data-season={season?.id}
      data-scroll-behavior="smooth"
      translate="no"
      suppressHydrationWarning
    >
      <head>
        <meta id="apfel-theme-color" name="theme-color" content={season ? "#070709" : theme === "dark" ? "#0b0b0c" : "#ffffff"} />
        <ThemeScript />
        {publicAnalyticsDocument ? <script
          id="ahrefs-web-analytics"
          src="https://analytics.ahrefs.com/analytics.js"
          data-key="LaVNM6b1mT7pRZ+y3FqQEw"
          async
        /> : null}
        {pulseAnalytics ? <script
          id="pulse-analytics"
          src="https://js.ciphera.net/script.js"
          data-domain="apfel-park.de"
          defer
        /> : null}
        <script
          type="application/ld+json"
          dangerouslySetInnerHTML={{ __html: safeJsonStringify(organizationJsonLd) }}
        />
      </head>
      <body
        className={`${inter.variable} ${soraDisplay.variable} bg-background font-sans text-foreground antialiased`}
      >
        <NumericInputScrollGuard />
        <BrandingProvider branding={branding}>
          <ThemeProvider initialTheme={theme} locked={Boolean(season)}>
            <LanguageTransitionProvider>
              <AppWrapper
                lang={lang as "de" | "en"}
                campaign={Boolean(season)}
                promo={promo}
                discountedProducts={promoProducts.map((product) => ({
                  id: product.id,
                  title: product.title,
                  slug: product.slug,
                  price: product.price,
                  compareAtPrice: product.compareAtPrice,
                }))}
                marketing={marketing}
                whatsapp={whatsapp}
              >
                {children}
              </AppWrapper>
            </LanguageTransitionProvider>
          </ThemeProvider>
        </BrandingProvider>
      </body>
    </html>
  );
}
