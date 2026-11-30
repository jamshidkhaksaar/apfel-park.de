import type { NextConfig } from "next";

// Every page under (site)/[lang]/ is also requested WITHOUT the locale prefix
// in the wild -- people type and link /smartphones, not /de/smartphones. Those
// were returning 404: Search Console listed 40 such URLs as "Not found",
// including /smartphones, /laptops and /device-conditions. With only 18
// referring domains, throwing away an inbound link is expensive.
// 'impressum' is omitted because it already has an explicit redirect below.
const LOCALE_ROUTES = [
  'about', 'accessories', 'cart', 'checkout', 'contact', 'delivery-returns',
  'device-conditions', 'faq', 'gaming', 'gebrauchte-handys', 'gebrauchte-iphones',
  'iphone-17', 'iphone-16-pro-max', 'samsung-handys', 'xiaomi-redmi-handys',
  'handys-ohne-vertrag', 'trade-in', 'laptops', 'open-box', 'privacy', 'repairs', 'smartphones',
  'store', 'tablets', 'terms', 'withdrawal', 'ratgeber/smartphone-laenger-nutzen',
] as const;

const localePrefixRedirects = LOCALE_ROUTES.flatMap((route) => [
  { source: `/${route}`, destination: `/de/${route}`, permanent: true },
  // Public store pages have one child segment (product slug or catalog).
  // Signed /store/preview/:token is a private root route, not a locale alias.
  route === 'store'
    ? { source: '/store/:path((?!preview(?:/|$))[^/]+)', destination: '/de/store/:path', permanent: true }
    : { source: `/${route}/:path*`, destination: `/de/${route}/:path*`, permanent: true },
]);

const contentSecurityPolicy = [
  "default-src 'self'",
  "base-uri 'self'",
  "object-src 'none'",
  "frame-ancestors 'self'",
  "form-action 'self' https://www.paypal.com https://www.sandbox.paypal.com",
  "script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval' https://js.stripe.com https://www.googletagmanager.com https://connect.facebook.net https://analytics.tiktok.com https://analytics.ahrefs.com https://www.google.com https://www.gstatic.com https://apis.google.com https://invitejs.trustpilot.com https://static.cloudflareinsights.com https://js.ciphera.net",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob: https://www.google-analytics.com https://www.googletagmanager.com https://www.gstatic.com https://*.googleusercontent.com https://maps.gstatic.com https://maps.googleapis.com https://www.facebook.com https://analytics.tiktok.com https://img.idealo.com",
  "font-src 'self' data:",
  "connect-src 'self' blob: https://api.stripe.com https://r.stripe.com https://m.stripe.network https://*.paypal.com https://www.google-analytics.com https://region1.google-analytics.com https://www.googletagmanager.com https://www.google.com https://*.google.com https://connect.facebook.net https://www.facebook.com https://analytics.tiktok.com https://*.tiktok.com https://analytics.ahrefs.com https://cloudflareinsights.com https://pulse-api.ciphera.net",
  "frame-src 'self' https://js.stripe.com https://hooks.stripe.com https://*.stripe.com https://www.google.com https://*.paypal.com https://widget.trustpilot.com",
  "worker-src 'self' blob:",
  "media-src 'self' blob: data: https://www.apple.com https://*.apple.com",
  "manifest-src 'self'",
].join("; ");

// Checkout alone needs the optional Places SDK. Keep every base directive intact.
const checkoutGoogleSources: Record<string, string> = {
  'script-src': 'https://maps.googleapis.com https://maps.gstatic.com',
  'connect-src': 'https://maps.googleapis.com https://places.googleapis.com https://maps.gstatic.com',
  'style-src': 'https://fonts.googleapis.com',
  'font-src': 'https://fonts.gstatic.com',
};
const checkoutContentSecurityPolicy = contentSecurityPolicy.split('; ').map((directive) => {
  const sources = checkoutGoogleSources[directive.split(' ')[0]];
  return sources ? `${directive} ${sources}` : directive;
}).join('; ');

const nextConfig: NextConfig = {
  output: 'standalone',
  serverExternalPackages: ['bwip-js'],
  deploymentId: process.env.DEPLOYMENT_VERSION,
  experimental: {
    proxyClientMaxBodySize: '25mb',
  },
  
  // Generate unique build IDs to help with cache invalidation
  generateBuildId: async () => {
    return `build-${Date.now()}`;
  },

  // Image optimization settings
  images: {
    // Enable modern image formats for better compression
    formats: ['image/avif', 'image/webp'],
    localPatterns: [
      {
        pathname: '/uploads/**',
      },
      {
        pathname: '/branding/**',
      },
      {
        pathname: '/images/**',
      },
      {
        pathname: '/favicon.ico',
      },
    ],
    // Device sizes for responsive images
    deviceSizes: [640, 750, 828, 1080, 1200, 1920, 2048],
    // Image sizes for next/image
    imageSizes: [16, 32, 48, 64, 96, 128, 160, 192, 256, 320, 384, 512],
    // Minimum cache TTL for optimized images (1 year)
    minimumCacheTTL: 31536000,
  },
  
  // 301s for legacy WordPress-era URLs still in Google's index (each maps to
  // the closest relevant page; never blanket-redirect everything to home).
  async redirects() {
    return [
      // In-store TV loop: the clean URL streams the static file below.
      // Never indexed (robots.txt disallow + X-Robots-Tag on both paths).
      { source: '/shop-tv', destination: '/shop-tv/index.html', permanent: false },
      // Preserve the old portrait URL; new markup uses the correct spelling.
      { source: '/images/owner/bismiallah-safi.webp', destination: '/images/owner/bismaillah-safi.webp', statusCode: 301 },
      // A distinct query also escapes a browser-cached old permanent locale hop.
      { source: '/:lang(de|en)/store/preview/:token', destination: '/store/preview/:token?preview_route=1', permanent: false },
      { source: '/urun/:slug*', destination: '/de/store', permanent: true },
      // Turkish WooCommerce category URLs. Phone category first, then the rest.
      { source: '/urun-kategori/iphone', destination: '/de/smartphones', permanent: true },
      { source: '/urun-kategori/:path*', destination: '/de/store', permanent: true },
      { source: '/product/:slug*', destination: '/de/store', permanent: true },
      { source: '/product-category/:path*', destination: '/de/store', permanent: true },
      { source: '/shop', destination: '/de/store', permanent: true },
      { source: '/shop/:path*', destination: '/de/store', permanent: true },
      { source: '/warenkorb', destination: '/de/cart', permanent: true },
      { source: '/warenkorb/:path*', destination: '/de/cart', permanent: true },
      { source: '/:lang(de|en)/shop', destination: '/:lang/store', permanent: true },
      { source: '/:lang(de|en)/shop/:path*', destination: '/:lang/store', permanent: true },
      { source: '/tech-help', destination: '/de/repairs', permanent: true },
      { source: '/tech-help/:path*', destination: '/de/repairs', permanent: true },
      { source: '/service/smartphone-reparatur', destination: '/de/repairs', permanent: true },
      { source: '/service/smartphone-reparatur/:path*', destination: '/de/repairs', permanent: true },
      // Legacy repair service URLs. Specific services map to their own page;
      // anything else lands on the repairs overview rather than a dead 404.
      { source: '/service/camera-repair', destination: '/de/repairs/camera', permanent: true },
      { source: '/service/water-damage-repair', destination: '/de/repairs/water-damage', permanent: true },
      { source: '/service/:path*', destination: '/de/repairs', permanent: true },
      { source: '/services', destination: '/de/repairs', permanent: true },
      { source: '/services/:path*', destination: '/de/repairs', permanent: true },
      { source: '/portfolio-category/screen-repair', destination: '/de/repairs/display-battery', permanent: true },
      { source: '/portfolio-category/:path*', destination: '/de/repairs', permanent: true },
      // RAM upgrades are a laptop service; the repairs pages do not cover them.
      { source: '/portfolio/ram-memory-upgrade', destination: '/de/laptops', permanent: true },
      { source: '/portfolio/:path*', destination: '/de/repairs', permanent: true },
      { source: '/handy-reparatur-hamburg', destination: '/de/repairs', permanent: true },
      { source: '/smartphone-reparatur-hamburg', destination: '/de/repairs', permanent: true },
      { source: '/iphone-reparatur-hamburg', destination: '/de/repairs/apple', permanent: true },
      { source: '/category/:path*', destination: '/de/store', permanent: true },
      { source: '/team-member/:path*', destination: '/de/about', permanent: true },
      { source: '/testimonial/:path*', destination: '/de/about', permanent: true },
      { source: '/home-onepage', destination: '/de', permanent: true },
      { source: '/contact-us', destination: '/de/contact', permanent: true },
      { source: '/kontakt', destination: '/de/contact', permanent: true },
      { source: '/about-us', destination: '/de/about', permanent: true },
      { source: '/our-team', destination: '/de/about', permanent: true },
      { source: '/impressum', destination: '/de/impressum', statusCode: 301 },
      { source: '/impressum.html', destination: '/de/impressum', statusCode: 301 },
      { source: '/privacy-policy', destination: '/de/privacy', permanent: true },
      { source: '/datenschutz', destination: '/de/privacy', statusCode: 301 },
      // The Wilhelmsburg landing page has a localized slug per language. The
      // English page was published under the German slug, so indexed English
      // URLs get a true 301; the German page keeps its own slug only.
      { source: '/en/handy-shop-hamburg-wilhelmsburg', destination: '/en/phone-store-hamburg-wilhelmsburg', statusCode: 301 },
      { source: '/de/phone-store-hamburg-wilhelmsburg', destination: '/de/handy-shop-hamburg-wilhelmsburg', statusCode: 301 },
      // English collection slugs. The German slugs were live under /en/, so each
      // one keeps its earned links through a real 301 while English pages move
      // to a readable URL. German routes are untouched.
      { source: '/en/samsung-handys', destination: '/en/samsung-phones', statusCode: 301 },
      { source: '/en/xiaomi-redmi-handys', destination: '/en/xiaomi-redmi-phones', statusCode: 301 },
      { source: '/en/handys-ohne-vertrag', destination: '/en/unlocked-phones', statusCode: 301 },
      { source: '/en/gebrauchte-handys', destination: '/en/used-phones', statusCode: 301 },
      { source: '/en/gebrauchte-iphones', destination: '/en/used-iphones', statusCode: 301 },
      { source: '/en/firmenkunden', destination: '/en/business', statusCode: 301 },
      { source: '/cdn-cgi/l/:path*', destination: '/de/contact', permanent: false },
      ...localePrefixRedirects,
    ];
  },

  // The English slugs are aliases of the existing German-slug routes: rewrite
  // keeps one page implementation, one canonical URL per locale.
  async rewrites() {
    return [
      { source: '/en/samsung-phones', destination: '/en/samsung-handys' },
      { source: '/en/xiaomi-redmi-phones', destination: '/en/xiaomi-redmi-handys' },
      { source: '/en/unlocked-phones', destination: '/en/handys-ohne-vertrag' },
      { source: '/en/used-phones', destination: '/en/gebrauchte-handys' },
      { source: '/en/used-iphones', destination: '/en/gebrauchte-iphones' },
      { source: '/en/business', destination: '/en/firmenkunden' },
    ];
  },

  async headers() {
    return [
      {
        source: '/:path*',
        headers: [
          {
            key: 'X-DNS-Prefetch-Control',
            value: 'on'
          },
          {
            key: 'Strict-Transport-Security',
            value: 'max-age=63072000; includeSubDomains; preload'
          },
          {
            key: 'X-Frame-Options',
            value: 'SAMEORIGIN'
          },
          // X-Content-Type-Options is deliberately not set here. nginx already
          // adds it with `always` to every response it serves, proxied ones
          // included, and two copies of the header on one response is what the
          // AEO spec's nosniff check reads as "got nosniff, nosniff" instead of
          // a pass.
          {
            key: 'Referrer-Policy',
            value: 'strict-origin-when-cross-origin'
          },
          {
            key: 'Content-Security-Policy',
            value: contentSecurityPolicy
          },
          {
            key: 'Permissions-Policy',
            value: 'camera=(), microphone=(), geolocation=(), browsing-topics=(), usb=(), payment=(self "https://js.stripe.com" "https://hooks.stripe.com" "https://www.paypal.com" "https://www.sandbox.paypal.com")'
          },
          {
            key: 'Cross-Origin-Opener-Policy',
            value: 'same-origin-allow-popups'
          }
        ]
      },
      // The in-store TV loop (public/shop-tv/index.html) must stream on the
      // shop TV but never be crawled or indexed. The page itself carries a
      // noindex meta tag; this answers crawlers even before the body loads.
      ...['/shop-tv', '/shop-tv/index.html'].map((source) => ({
        source,
        headers: [{ key: 'X-Robots-Tag', value: 'noindex, nofollow, noimageindex, nosnippet' }],
      })),
      // Later exact matches override only CSP; all other global headers remain.
      ...['/de/checkout', '/en/checkout'].map((source) => ({
        source,
        headers: [{ key: 'Content-Security-Policy', value: checkoutContentSecurityPolicy }],
      })),
    ];
  }
};

export default nextConfig;
