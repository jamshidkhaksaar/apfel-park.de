import type { Metadata } from "next";

import CheckoutClient from "@/components/checkout/CheckoutClient";
import { isPayPalConfigured } from '@/lib/payment-availability.server';
import { createMetadata } from "@/lib/metadata";
import { requireLocale } from "@/lib/route-locale";
import { hasActiveCouponCampaign } from "@/lib/coupon-repository";

export const dynamic = "force-dynamic";

export const generateMetadata = async ({
  params,
}: {
  params: Promise<{ lang: string }>;
}): Promise<Metadata> => {
  const { lang: rawLang } = await params;
  const lang = requireLocale(rawLang);
  return createMetadata(
    lang,
    lang === "de" ? "Sicherer Checkout" : "Secure Checkout",
    lang === "de"
      ? "Schließe deine Bestellung bei Apfel Park sicher ab und bezahle bequem per Kreditkarte, Apple Pay oder Klarna."
      : "Complete your Apfel Park order securely and pay by credit card, Apple Pay, or Klarna.",
    "/checkout",
    undefined,
    { noindex: true },
  );
};

export default async function CheckoutPage({
  params,
  searchParams,
}: {
  params: Promise<{ lang: string }>;
  searchParams: Promise<{ shipping?: string; coupon?: string }>;
}) {
  const [{ lang }, query, couponEnabled] = await Promise.all([params, searchParams, hasActiveCouponCampaign()]);
  const locale = lang === "en" ? "en" : "de";

  return (
    <section className="section-pad bg-background">
      <div className="container-page">
        <CheckoutClient
          locale={locale}
          googlePlacesApiKey={process.env.GOOGLE_PLACES_BROWSER_API_KEY?.trim() || null}
          // The store sells across Germany, so shipping is the starting option;
          // pickup in Hamburg stays one tap away and is kept when the cart chose it.
          initialShippingMethod={query.shipping === "pickup" ? "pickup" : "germany"}
          stripePublishableKey={process.env.NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY?.trim() || null}
          // Shown on the shipping options so the cost is visible before choosing.
          germanyShippingAmount={Number(process.env.SHOP_GERMANY_SHIPPING_AMOUNT ?? "6.9")}
          // Offering a payment method that cannot complete loses the sale at
          // the last step: PayPal returned "PayPal is not configured" after the
          // customer had filled in the whole form.
          paypalEnabled={isPayPalConfigured()}
          couponEnabled={couponEnabled}
          initialCoupon={typeof query.coupon==="string" && /^[A-Z0-9][A-Z0-9_-]{2,63}$/i.test(query.coupon) ? query.coupon.toUpperCase() : ""}
        />
      </div>
    </section>
  );
}
