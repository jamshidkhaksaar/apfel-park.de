import { showcasePages, showcaseDescription } from './showcase-pages';
import { dictionary, partsCatalogCopy, type Locale } from "@/lib/i18n";
import { businessIdentity } from '@/lib/business-identity';

export type SeoRouteId =
  | "home"
  | "about"
  | "repairs"
  | "smartphones"
  | "hamburgStore"
  | "iphone18Pro"
  | "iphone18ProMax"
  | "iphoneDuo"
  | "galaxyZFold8"
  | "galaxyZFold8Ultra"
  | "pixel11"
  | "pixel11ProFold"
  | "iphone17"
  | "iphone16ProMax"
  | "samsungPhones"
  | "xiaomiRedmiPhones"
  | "phonesWithoutContract"
  | "usedPhones"
  | "usedIphones"
  | "tablets"
  | "parts"
  | "accessories"
  | "laptops"
  | "gaming"
  | "store"
  | "openBox"
  | "contact"
  | "faq"
  | "deviceConditions"
  | "deliveryReturns"
  | "business"
  | "withdrawal"
  | "impressum"
  | "privacy"
  | "terms";

export type SeoChangeFrequency =
  | "always"
  | "hourly"
  | "daily"
  | "weekly"
  | "monthly"
  | "yearly"
  | "never";

export type SeoLocaleFields = {
  title: string;
  description: string;
  keywords: string;
};

export type SeoPageSettings = {
  index: boolean;
  priority: number;
  changeFrequency: SeoChangeFrequency;
  locales: Record<Locale, SeoLocaleFields>;
};

export type SeoGlobalSettings = {
  defaultOgImage: string;
  googleVerification: string;
  bingVerification: string;
  enableSitemap: boolean;
  enableRobots: boolean;
  forceCanonical: boolean;
  defaultKeywords: Record<Locale, string>;
};

export type SeoSettings = {
  global: SeoGlobalSettings;
  pages: Record<SeoRouteId, SeoPageSettings>;
};

export type SeoRouteDefinition = {
  id: SeoRouteId;
  path: string;
  /** Per-locale slugs when a page is translated to a different path. */
  paths?: Partial<Record<Locale, string>>;
  labels: Record<Locale, string>;
  priority: number;
  changeFrequency: SeoChangeFrequency;
  defaultTitle: Record<Locale, string>;
  defaultDescription: Record<Locale, string>;
  defaultKeywords: Record<Locale, string>;
};

export const siteKeywords = {
  de: [
    "Apfel Park Hamburg",
    "iPhone kaufen Hamburg",
    "Smartphone kaufen Hamburg",
    "iPhone gebraucht Hamburg",
    "Open Box iPhone",
    "Handy Ankauf Hamburg",
    "Handyreparatur Hamburg",
    "iPhone Reparatur Hamburg",
    "Handy Zubehör Hamburg",
    "Smartphone Shop Hamburg Wilhelmsburg",
  ].join(", "),
  en: [
    "Apfel Park Hamburg",
    "buy iPhone Hamburg",
    "buy smartphone Hamburg",
    "Open Box iPhone Hamburg",
    "open box iPhone",
    "sell phone Hamburg",
    "smartphone repair Hamburg",
    "iPhone repair Hamburg",
    "phone accessories Hamburg",
    "smartphone store Hamburg Wilhelmsburg",
  ].join(", "),
} satisfies Record<Locale, string>;

export const seoRouteDefinitions: SeoRouteDefinition[] = [
  {
    id: "parts", path: "/parts",
    labels: { de: "Ersatzteile", en: "Spare parts" },
    priority: 0.8, changeFrequency: "weekly",
    defaultTitle: { de: partsCatalogCopy.de.title, en: partsCatalogCopy.en.title },
    defaultDescription: { de: partsCatalogCopy.de.description, en: partsCatalogCopy.en.description },
    defaultKeywords: { de: "TRUSMI Ersatzteile, iPhone Ersatzdisplay, Ersatzakku, Smartphone Ersatzteile Großhandel", en: "TRUSMI spare parts, iPhone replacement display, replacement battery, smartphone parts wholesale" },
  },
  {
    id: "home",
    path: "",
    labels: { de: "Startseite", en: "Home" },
    priority: 1,
    changeFrequency: "weekly",
    defaultTitle: {
      de: dictionary.de.meta.home.title,
      en: dictionary.en.meta.home.title,
    },
    defaultDescription: {
      de: dictionary.de.meta.home.description,
      en: dictionary.en.meta.home.description,
    },
    defaultKeywords: {
      de: "Apfel Park Hamburg, Handyreparatur Hamburg, Smartphone Shop Hamburg, iPhone Reparatur Hamburg",
      en: "Apfel Park Hamburg, smartphone repair Hamburg, phone store Hamburg, iPhone repair Hamburg",
    },
  },
  {
    id: "about",
    path: "/about",
    labels: { de: "Über uns", en: "About" },
    priority: 0.8,
    changeFrequency: "monthly",
    defaultTitle: {
      de: dictionary.de.meta.about.title,
      en: dictionary.en.meta.about.title,
    },
    defaultDescription: {
      de: dictionary.de.meta.about.description,
      en: dictionary.en.meta.about.description,
    },
    defaultKeywords: {
      de: "Über Apfel Park, Smartphone Laden Hamburg, Technikgeschäft Hamburg",
      en: "about Apfel Park, smartphone store Hamburg, tech shop Hamburg",
    },
  },
  {
    id: "repairs",
    path: "/repairs",
    labels: { de: "Reparaturen", en: "Repairs" },
    priority: 0.95,
    changeFrequency: "weekly",
    defaultTitle: {
      de: dictionary.de.meta.repairs.title,
      en: dictionary.en.meta.repairs.title,
    },
    defaultDescription: {
      de: dictionary.de.meta.repairs.description,
      en: dictionary.en.meta.repairs.description,
    },
    defaultKeywords: {
      de: "Handyreparatur Hamburg, iPhone Reparatur Hamburg, Display Reparatur Hamburg, Akku Austausch Hamburg",
      en: "phone repair Hamburg, iPhone repair Hamburg, screen repair Hamburg, battery replacement Hamburg",
    },
  },
  {
    id: "smartphones",
    path: "/smartphones",
    labels: { de: "Smartphones", en: "Smartphones" },
    priority: 0.9,
    changeFrequency: "weekly",
    defaultTitle: {
      de: "Smartphones neu, Open Box & gebraucht (Zustand A+) online kaufen",
      en: "Buy New, Open Box & Used (Grade A+) Smartphones Online",
    },
    defaultDescription: {
      de: "Smartphones von Apple, Samsung und Xiaomi: Neu (Versiegelt), Neu – Open Box oder Gebraucht – Zustand A+ kaufen. Versicherter Versand in ganz Deutschland in 1–3 Werktagen oder Abholung im LunaCenter in Hamburg-Wilhelmsburg.",
      en: "Smartphones from Apple, Samsung and Xiaomi: New (Sealed), New – Open Box or Used – Grade A+. Insured delivery across Germany in 1–3 business days or collection at the LunaCenter in Hamburg-Wilhelmsburg.",
    },
    defaultKeywords: {
      de: "Handy kaufen Hamburg, Smartphones Hamburg, iPhone kaufen Hamburg, Samsung kaufen Hamburg, Open Box Handy Hamburg, Zustand A+ Smartphone, Handy Abholung LunaCenter",
      en: "buy phone Hamburg, smartphones Hamburg, buy iPhone Hamburg, buy Samsung Hamburg, Open Box phone Hamburg, Grade A+ smartphone, phone pickup LunaCenter",
    },
  },
  {
    id: "hamburgStore",
    path: "/handy-shop-hamburg-wilhelmsburg",
    paths: {
      de: "/handy-shop-hamburg-wilhelmsburg",
      en: "/phone-store-hamburg-wilhelmsburg",
    },
    labels: { de: "Handy Shop Wilhelmsburg", en: "Phone Store Wilhelmsburg" },
    priority: 0.93,
    changeFrequency: "daily",
    defaultTitle: {
      de: "Handy-Reparatur Hamburg-Wilhelmsburg",
      en: "Phone Store Hamburg-Wilhelmsburg",
    },
    defaultDescription: {
      de: "Handy-Reparatur, Smartphones und Zubehör bei Apfel Park in Hamburg-Wilhelmsburg. Geräte online vergleichen, vor Ort abholen oder liefern lassen.",
      en: "Buy smartphones, iPhones, Samsung phones and accessories at Apfel Park in Hamburg-Wilhelmsburg. Live stock, store collection or delivery.",
    },
    defaultKeywords: {
      de: "Handy Reparatur Wilhelmsburg, Handy Reparatur Hamburg, iPhone Reparatur Wilhelmsburg, Handy Shop Wilhelmsburg",
      en: "phone store Hamburg, phone store Wilhelmsburg, buy smartphone Hamburg, buy iPhone Hamburg",
    },
  },
  {
    id: "iphone18Pro",
    path: "/iphone-18-pro",
    labels: { de: "iPhone 18 Pro", en: "iPhone 18 Pro" },
    priority: 0.96,
    changeFrequency: "daily",
    defaultTitle: {
      de: showcasePages["iphone-18-pro"].name + " entdecken | Apfel Park",
      en: showcasePages["iphone-18-pro"].name + " overview | Apfel Park",
    },
    defaultDescription: {
      de: showcaseDescription("iphone-18-pro", "de"),
      en: showcaseDescription("iphone-18-pro", "en"),
    },
    defaultKeywords: {
      de: "iPhone 18 Pro kaufen, iPhone 18 Pro Preis, Apple iPhone 18 Pro Hamburg, iPhone 18 Pro Vorbestellung",
      en: "buy iPhone 18 Pro, iPhone 18 Pro price, Apple iPhone 18 Pro Germany, iPhone 18 Pro specs",
    },
  },
  {
    id: "iphone18ProMax",
    path: "/iphone-18-pro-max",
    labels: { de: "iPhone 18 Pro Max", en: "iPhone 18 Pro Max" },
    priority: 0.96,
    changeFrequency: "daily",
    defaultTitle: {
      de: showcasePages["iphone-18-pro-max"].name + " entdecken | Apfel Park",
      en: showcasePages["iphone-18-pro-max"].name + " overview | Apfel Park",
    },
    defaultDescription: {
      de: showcaseDescription("iphone-18-pro-max", "de"),
      en: showcaseDescription("iphone-18-pro-max", "en"),
    },
    defaultKeywords: {
      de: "iPhone 18 Pro Max kaufen, iPhone 18 Pro Max Preis, iPhone 18 Pro Max ohne Vertrag, Apple iPhone 18 Pro Max Hamburg, iPhone 18 Pro Max 256GB",
      en: "buy iPhone 18 Pro Max, iPhone 18 Pro Max specs, iPhone 18 Pro Max price, Apple iPhone 18 Pro Max Germany, iPhone 18 Pro Max pre-order",
    },
  },
  {
    id: "iphoneDuo",
    path: "/iphone-duo",
    labels: { de: "iPhone Duo (Foldable)", en: "iPhone Duo (Foldable)" },
    priority: 0.96,
    changeFrequency: "daily",
    defaultTitle: {
      de: showcasePages["iphone-duo"].name + " entdecken | Apfel Park",
      en: showcasePages["iphone-duo"].name + " overview | Apfel Park",
    },
    defaultDescription: {
      de: showcaseDescription("iphone-duo", "de"),
      en: showcaseDescription("iphone-duo", "en"),
    },
    defaultKeywords: {
      de: "iPhone Duo kaufen, iPhone Duo Preis, iPhone Foldable, Apple iPhone Duo, iPhone Klapphandy, iPhone Duo Hamburg Vorbestellung",
      en: "buy iPhone Duo, iPhone Duo price, iPhone Foldable, Apple iPhone Duo specs, foldable iPhone Germany",
    },
  },
  {
    id: "galaxyZFold8",
    path: "/galaxy-z-fold-8",
    labels: { de: "Galaxy Z Fold8", en: "Galaxy Z Fold8" },
    priority: 0.96,
    changeFrequency: "daily",
    defaultTitle: {
      de: showcasePages["galaxy-z-fold-8"].name + " entdecken | Apfel Park",
      en: showcasePages["galaxy-z-fold-8"].name + " overview | Apfel Park",
    },
    defaultDescription: {
      de: showcaseDescription("galaxy-z-fold-8", "de"),
      en: showcaseDescription("galaxy-z-fold-8", "en"),
    },
    defaultKeywords: {
      de: "Samsung Galaxy Z Fold 8 kaufen, Galaxy Z Fold 8 Preis, Samsung Z Fold 8 ohne Vertrag, Galaxy Z Fold 8 Hamburg, Samsung Foldable",
      en: "buy Samsung Galaxy Z Fold 8, Galaxy Z Fold 8 price, Samsung Z Fold 8 specs, Galaxy Z Fold 8 Germany",
    },
  },
  {
    id: "galaxyZFold8Ultra",
    path: "/galaxy-z-fold-8-ultra",
    labels: { de: "Galaxy Z Fold8 Ultra", en: "Galaxy Z Fold8 Ultra" },
    priority: 0.96,
    changeFrequency: "daily",
    defaultTitle: {
      de: showcasePages["galaxy-z-fold-8-ultra"].name + " entdecken | Apfel Park",
      en: showcasePages["galaxy-z-fold-8-ultra"].name + " overview | Apfel Park",
    },
    defaultDescription: {
      de: showcaseDescription("galaxy-z-fold-8-ultra", "de"),
      en: showcaseDescription("galaxy-z-fold-8-ultra", "en"),
    },
    defaultKeywords: {
      de: "Samsung Galaxy Z Fold 8 Ultra kaufen, Galaxy Z Fold 8 Ultra Preis, Samsung Fold 8 Ultra 512GB, Galaxy Z Fold Ultra Hamburg",
      en: "buy Galaxy Z Fold 8 Ultra, Samsung Z Fold 8 Ultra price, Galaxy Z Fold 8 Ultra specs Germany",
    },
  },
  {
    id: "pixel11",
    path: "/pixel-11",
    labels: { de: "Google Pixel 11", en: "Google Pixel 11" },
    priority: 0.96,
    changeFrequency: "daily",
    defaultTitle: {
      de: showcasePages["pixel-11"].name + " entdecken | Apfel Park",
      en: showcasePages["pixel-11"].name + " overview | Apfel Park",
    },
    defaultDescription: {
      de: showcaseDescription("pixel-11", "de"),
      en: showcaseDescription("pixel-11", "en"),
    },
    defaultKeywords: {
      de: "Google Pixel 11 kaufen, Pixel 11 Preis, Google Pixel 11 ohne Vertrag, Pixel 11 Hamburg, Google Handy kaufen",
      en: "buy Google Pixel 11, Google Pixel 11 price, Pixel 11 specs, Google Pixel 11 Germany",
    },
  },
  {
    id: "pixel11ProFold",
    path: "/pixel-11-pro-fold",
    labels: { de: "Pixel 11 Pro Fold", en: "Pixel 11 Pro Fold" },
    priority: 0.96,
    changeFrequency: "daily",
    defaultTitle: {
      de: showcasePages["pixel-11-pro-fold"].name + " entdecken | Apfel Park",
      en: showcasePages["pixel-11-pro-fold"].name + " overview | Apfel Park",
    },
    defaultDescription: {
      de: showcaseDescription("pixel-11-pro-fold", "de"),
      en: showcaseDescription("pixel-11-pro-fold", "en"),
    },
    defaultKeywords: {
      de: "Google Pixel 11 Pro Fold kaufen, Pixel 11 Pro Fold Preis, Google Foldable kaufen Hamburg, Pixel Fold 2026",
      en: "buy Google Pixel 11 Pro Fold, Pixel 11 Pro Fold price, Google foldable Germany, Pixel Pro Fold specs",
    },
  },
  {
    id: "iphone17",
    path: "/iphone-17",
    labels: { de: "iPhone 17", en: "iPhone 17" },
    priority: 0.94,
    changeFrequency: "daily",
    defaultTitle: {
      de: "iPhone 17 kaufen – Versand in ganz Deutschland",
      en: "iPhone 17 in Germany – Prices & Delivery",
    },
    defaultDescription: {
      de: "iPhone 17, Pro, Pro Max und iPhone Air vergleichen: Speicher, Zustand, Preis und Verfügbarkeit. Versand in ganz Deutschland oder Abholung in Hamburg.",
      en: "Buy iPhone 17, Air, Pro or Pro Max in Germany. Compare current prices, storage and condition, with delivery across Germany or Hamburg pickup.",
    },
    defaultKeywords: {
      de: "iPhone 17 kaufen, iPhone 17 Pro kaufen, iPhone 17 Pro Max kaufen, iPhone 17 Air kaufen",
      en: "buy iPhone 17, buy iPhone 17 Pro, buy iPhone 17 Pro Max, buy iPhone 17 Air",
    },
  },
  {
    id: "iphone16ProMax",
    path: "/iphone-16-pro-max",
    labels: { de: "iPhone 16 Pro Max", en: "iPhone 16 Pro Max" },
    priority: 0.94,
    changeFrequency: "daily",
    defaultTitle: {
      de: "iPhone 16 Pro Max kaufen – Angebote & Versand",
      en: "iPhone 16 Pro Max in Germany – Prices & Stock",
    },
    defaultDescription: {
      de: "iPhone 16 Pro Max Angebote mit transparentem Zustand, Speicher, Preis und Verfügbarkeit vergleichen. Versand in ganz Deutschland oder Abholung in Hamburg.",
      en: "Buy an iPhone 16 Pro Max in Germany. Compare current prices, storage, condition and availability, with delivery across Germany or Hamburg pickup.",
    },
    defaultKeywords: {
      de: "iPhone 16 Pro Max, iPhone 16 Pro Max kaufen, iPhone 16 Pro Max gebraucht",
      en: "buy iPhone 16 Pro Max, iPhone 16 Pro Max price Germany, used iPhone 16 Pro Max",
    },
  },
  {
    id: "samsungPhones",
    path: "/samsung-handys",
    paths: { de: "/samsung-handys", en: "/samsung-phones" },
    labels: { de: "Samsung Handys", en: "Samsung Phones" },
    priority: 0.92,
    changeFrequency: "daily",
    defaultTitle: {
      de: "Samsung Handys online kaufen",
      en: "Buy Samsung Galaxy Phones Online",
    },
    defaultDescription: {
      de: "Samsung Galaxy Handys ohne Vertrag kaufen. Neu, Open Box oder gebraucht (Zustand A+) mit transparentem Zustand und Versand in ganz Deutschland.",
      en: "Buy Samsung Galaxy phones without a mobile contract. New, open-box or used (Grade A+) with clear condition and delivery across Germany.",
    },
    defaultKeywords: {
      de: "Samsung Handys, Samsung Handy ohne Vertrag, Samsung Galaxy kaufen",
      en: "buy Samsung phone Germany, Samsung Galaxy without contract, Samsung phones",
    },
  },
  {
    id: "xiaomiRedmiPhones",
    path: "/xiaomi-redmi-handys",
    paths: { de: "/xiaomi-redmi-handys", en: "/xiaomi-redmi-phones" },
    labels: { de: "Xiaomi, Redmi & Poco Handys", en: "Xiaomi, Redmi & Poco Phones" },
    priority: 0.9,
    changeFrequency: "daily",
    defaultTitle: {
      de: "Xiaomi & Redmi Handys online kaufen",
      en: "Buy Xiaomi, Redmi & Poco Phones Online",
    },
    defaultDescription: {
      de: "Xiaomi, Redmi und Poco Smartphones ohne Vertrag vergleichen: Preis, Speicher, Zustand und Verfügbarkeit; Versand oder Abholung in Hamburg.",
      en: "Compare Xiaomi, Redmi and Poco phones without a contract by price, storage, condition and availability, with Germany delivery or Hamburg pickup.",
    },
    defaultKeywords: {
      de: "Xiaomi Handy kaufen, Xiaomi Handy ohne Vertrag, Redmi Handy kaufen, Poco Handy kaufen",
      en: "buy Xiaomi phone Germany, buy Redmi phone, Xiaomi phone without contract, buy Poco phone",
    },
  },
  {
    id: "phonesWithoutContract",
    path: "/handys-ohne-vertrag",
    paths: { de: "/handys-ohne-vertrag", en: "/unlocked-phones" },
    labels: { de: "Handys ohne Vertrag", en: "Phones Without Contract" },
    priority: 0.92,
    changeFrequency: "daily",
    defaultTitle: {
      de: "Handys ohne Vertrag kaufen in Hamburg",
      en: "Buy contract-free phones online",
    },
    defaultDescription: {
      de: "Handys ohne Vertrag von Apple, Samsung, Google und Xiaomi vergleichen. Neu, Open Box oder gebraucht mit Zustandsangabe und Versand in Deutschland.",
      en: "Buy contract-free phones from Apple, Samsung, Google, Xiaomi and more. New, open-box or used with clear condition details and delivery in Germany.",
    },
    defaultKeywords: {
      de: "Handy ohne Vertrag, Handy günstig ohne Vertrag, Smartphone ohne Vertrag",
      en: "buy phone without contract Germany, SIM-free phone Germany, device only phone",
    },
  },
  {
    id: "usedPhones",
    path: "/gebrauchte-handys",
    paths: { de: "/gebrauchte-handys", en: "/used-phones" },
    labels: { de: "Gebrauchte Handys", en: "Used Phones" },
    priority: 0.92,
    changeFrequency: "daily",
    defaultTitle: {
      de: "Gebrauchte Handys kaufen in Hamburg",
      en: "Used & Open-Box Phones Online",
    },
    defaultDescription: {
      de: "Gebrauchte und Open-Box-Handys von Apple, Samsung und Google vergleichen: Zustand und Preis, Versand in ganz Deutschland oder Abholung in Hamburg.",
      en: "Compare used and open-box phones from Apple, Samsung, Google and more with clear condition details, delivery in Germany or collection in Hamburg.",
    },
    defaultKeywords: {
      de: "Handy gebraucht kaufen, gebrauchte Handys, Open Box Smartphone kaufen",
      en: "buy used phone, open-box smartphones, affordable phones Germany",
    },
  },
  {
    id: "usedIphones",
    path: "/gebrauchte-iphones",
    paths: { de: "/gebrauchte-iphones", en: "/used-iphones" },
    labels: { de: "Gebrauchte iPhones", en: "Used iPhones" },
    priority: 0.93,
    changeFrequency: "daily",
    defaultTitle: {
      de: "Gebrauchte iPhones kaufen in Hamburg & online",
      en: "Buy Used iPhones Online",
    },
    defaultDescription: {
      de: "Gebrauchte & Open-Box-iPhones aus unserem Laden in Hamburg-Wilhelmsburg: Zustand, Speicher, Preis vergleichen. Abholung oder Versand in ganz Deutschland.",
      en: "Buy used and open-box iPhones. Compare condition, storage, price and availability with delivery across Germany or pickup in Hamburg.",
    },
    defaultKeywords: {
      de: "iPhone gebraucht kaufen, gebrauchte iPhones, gebrauchtes Apple iPhone",
      en: "buy used iPhone, used iPhones Germany, tested Apple iPhone",
    },
  },
  {
    id: "tablets",
    path: "/tablets",
    labels: { de: "Tablets", en: "Tablets" },
    priority: 0.85,
    changeFrequency: "weekly",
    defaultTitle: {
      de: dictionary.de.meta.tablets.title,
      en: dictionary.en.meta.tablets.title,
    },
    defaultDescription: {
      de: dictionary.de.meta.tablets.description,
      en: dictionary.en.meta.tablets.description,
    },
    defaultKeywords: {
      de: "Tablets Hamburg, iPad kaufen Hamburg, Android Tablet Hamburg",
      en: "tablets Hamburg, buy iPad Hamburg, Android tablet Hamburg",
    },
  },
  {
    id: "accessories",
    path: "/accessories",
    labels: { de: "Zubehör", en: "Accessories" },
    priority: 0.85,
    changeFrequency: "weekly",
    defaultTitle: {
      de: dictionary.de.meta.accessories.title,
      en: dictionary.en.meta.accessories.title,
    },
    defaultDescription: {
      de: dictionary.de.meta.accessories.description,
      en: dictionary.en.meta.accessories.description,
    },
    defaultKeywords: {
      de: "Handy Zubehör Hamburg, iPhone Hüllen Hamburg, Ladegeräte Hamburg, Handy Schutzglas Hamburg",
      en: "phone accessories Hamburg, iPhone cases Hamburg, chargers Hamburg, screen protector Hamburg",
    },
  },
  {
    id: "laptops",
    path: "/laptops",
    labels: { de: "Laptops", en: "Laptops" },
    priority: 0.85,
    changeFrequency: "weekly",
    defaultTitle: {
      de: dictionary.de.meta.laptops.title,
      en: dictionary.en.meta.laptops.title,
    },
    defaultDescription: {
      de: dictionary.de.meta.laptops.description,
      en: dictionary.en.meta.laptops.description,
    },
    defaultKeywords: {
      de: "Laptops Hamburg, MacBook Hamburg, gebrauchte Laptops Hamburg, Notebook kaufen Hamburg",
      en: "laptops Hamburg, MacBook Hamburg, used laptops Hamburg, notebook store Hamburg",
    },
  },
  {
    id: "gaming",
    path: "/gaming",
    labels: { de: "Gaming", en: "Gaming" },
    priority: 0.8,
    changeFrequency: "weekly",
    defaultTitle: {
      de: dictionary.de.meta.gaming.title,
      en: dictionary.en.meta.gaming.title,
    },
    defaultDescription: {
      de: dictionary.de.meta.gaming.description,
      en: dictionary.en.meta.gaming.description,
    },
    defaultKeywords: {
      de: "Gaming Zubehör Hamburg, Controller kaufen Hamburg, Konsolen Zubehör Hamburg",
      en: "gaming accessories Hamburg, buy controller Hamburg, console accessories Hamburg",
    },
  },
  {
    id: "store",
    path: "/store",
    labels: { de: "Online Shop", en: "Online Store" },
    priority: 0.9,
    changeFrequency: "daily",
    defaultTitle: {
      de: "Smartphones, Tablets & Zubehör online kaufen – neu, Open Box & gebraucht (Zustand A+)",
      en: "Buy New, Open Box & Used (Grade A+) Smartphones & Tablets Online",
    },
    defaultDescription: {
      de: "Smartphones, Tablets und Zubehör bei Apfel Park kaufen: Neu (Versiegelt), Neu – Open Box oder Gebraucht – Zustand A+. Versicherter Versand in ganz Deutschland in 1–3 Werktagen oder Abholung im LunaCenter in Hamburg-Wilhelmsburg.",
      en: "Buy smartphones, tablets and accessories at Apfel Park: New (Sealed), New – Open Box or Used – Grade A+. Insured delivery across Germany in 1–3 business days or collection at the LunaCenter in Hamburg-Wilhelmsburg.",
    },
    defaultKeywords: {
      de: "Online Shop Hamburg, Smartphones kaufen Hamburg, Open Box iPhone, Zustand A+ Handy, Zubehör online Hamburg",
      en: "online store Hamburg, buy smartphones Hamburg, Open Box iPhone, Grade A+ phone, accessories online Hamburg",
    },
  },
  {
    id: "openBox",
    path: "/open-box",
    labels: { de: "Open Box", en: "Open Box" },
    priority: 0.85,
    changeFrequency: "weekly",
    // German buyers search "B-Ware" (430/mo, KD 0), not "Open Box" (10/mo).
    // The title leads with the term people actually type; English keeps
    // "open box", since B-Ware means nothing to an English reader.
    defaultTitle: {
      de: "B-Ware & Open-Box Handys online kaufen",
      en: "Buy Open-Box Phones & Tablets Online",
    },
    defaultDescription: {
      de: "B-Ware und Open-Box Smartphones bei Apfel Park mit klar ausgewiesenem Zustand, Preis und Verfügbarkeit – Versand in ganz Deutschland.",
      en: "What does Open Box mean? See current open-box devices with clearly stated condition, price and availability at Apfel Park, with delivery across Germany.",
    },
    defaultKeywords: {
      de: "B-Ware Handy, B Ware Smartphone, B-Ware Hamburg, Open Box iPhone, Open Box Smartphone, iPhone günstiger Hamburg",
      en: "open box iPhone, buy open box iPhone, open box smartphone, cheap iPhone Hamburg",
    },
  },
  {
    id: "contact",
    path: "/contact",
    labels: { de: "Kontakt", en: "Contact" },
    priority: 0.85,
    changeFrequency: "monthly",
    defaultTitle: {
      de: dictionary.de.meta.contact.title,
      en: dictionary.en.meta.contact.title,
    },
    defaultDescription: {
      de: dictionary.de.meta.contact.description,
      en: dictionary.en.meta.contact.description,
    },
    defaultKeywords: {
      de: `Kontakt Apfel Park, Handy Laden Hamburg Kontakt, ${businessIdentity.address.street} Hamburg`,
      en: `contact Apfel Park, phone store Hamburg contact, ${businessIdentity.address.street} Hamburg`,
    },
  },
  {
    id: "faq",
    path: "/faq",
    labels: { de: "FAQ", en: "FAQ" },
    priority: 0.7,
    changeFrequency: "monthly",
    defaultTitle: {
      de: dictionary.de.meta.faq.title,
      en: dictionary.en.meta.faq.title,
    },
    defaultDescription: {
      de: dictionary.de.meta.faq.description,
      en: dictionary.en.meta.faq.description,
    },
    defaultKeywords: {
      de: "FAQ Handyreparatur Hamburg, Fragen Smartphone Reparatur Hamburg",
      en: "FAQ phone repair Hamburg, smartphone repair questions Hamburg",
    },
  },
  {
    id: "deviceConditions",
    path: "/device-conditions",
    labels: { de: "Gerätezustände", en: "Device Conditions" },
    priority: 0.5,
    changeFrequency: "monthly",
    defaultTitle: {
      de: "Gerätezustände: Neu, Open Box & Gebraucht",
      en: "Device Conditions: New, Open Box & Used",
    },
    defaultDescription: {
      de: "So bewerten wir unsere Geräte: Was Neu, Open Box und Gebraucht bei Apfel Park bedeuten – transparent erklärt, einschließlich Akkuzustand.",
      en: "How we grade devices: what New, Open Box and Used mean at Apfel Park, including battery-health details where available.",
    },
    defaultKeywords: {
      de: "Gerätezustand iPhone, Open Box Bedeutung, gebrauchtes iPhone Zustand",
      en: "device condition iPhone, open box meaning, used iPhone condition",
    },
  },
  {
    id: "deliveryReturns",
    path: "/delivery-returns",
    labels: { de: "Versand & Rückgabe", en: "Delivery & Returns" },
    priority: 0.4,
    changeFrequency: "yearly",
    defaultTitle: {
      de: "Versand & Rückgabe",
      en: "Delivery & Returns",
    },
    defaultDescription: {
      de: "Versandkosten, Lieferzeiten und Rückgabe bei Apfel Park: schneller Versand in Deutschland oder kostenlose Abholung in Hamburg. 14 Tage Widerrufsrecht.",
      en: "Shipping costs, delivery times and returns at Apfel Park: fast shipping across Germany or free pickup in Hamburg. 14-day right of withdrawal.",
    },
    defaultKeywords: {
      de: "Versand Apfel Park, Rückgabe Apfel Park, Lieferzeit Hamburg",
      en: "shipping Apfel Park, returns Apfel Park, delivery Hamburg",
    },
  },
  {
    id: "business",
    path: "/firmenkunden",
    paths: { de: "/firmenkunden", en: "/business" },
    labels: { de: "Firmenkunden & B2B", en: "Business & B2B" },
    priority: 0.7,
    changeFrequency: "monthly",
    defaultTitle: {
      de: "Ersatzteile & Service für Firmen",
      en: "Phone Parts & Services for Businesses",
    },
    defaultDescription: {
      de: "Reparaturen, Geräte, Zubehör und Ersatzteile für Firmen auf Rechnung. Mengenbestellungen und Gerätebeschaffung: Angebot in 1–2 Werktagen anfragen.",
      en: "Repairs, devices, accessories and phone parts for businesses on invoice. Request bulk orders or device sourcing, with a quote in 1–2 business days.",
    },
    defaultKeywords: {
      de: "Handy Reparatur Firma Hamburg, Firmengeräte Reparatur Hamburg, B2B Handy Hamburg, Handyzubehör Mengen, Firmenhandy Service Hamburg",
      en: "business phone repair Hamburg, B2B phone services Hamburg, company device repair Hamburg",
    },
  },
  {
    id: "withdrawal",
    path: "/withdrawal",
    labels: { de: "Widerruf", en: "Withdrawal" },
    priority: 0.1,
    changeFrequency: "yearly",
    defaultTitle: {
      de: "Widerrufsbelehrung",
      en: "Right of Withdrawal",
    },
    defaultDescription: {
      de: "Informationen zum Widerruf Ihrer Bestellung bei Apfel Park: Fristen, Rücksendung, Erstattung und das Online-Formular zur Erklärung Ihres Widerrufs.",
      en: "Right of withdrawal, deadlines and model cancellation form for orders placed with Apfel Park in Germany.",
    },
    defaultKeywords: {
      de: "Widerruf Apfel Park, Vertrag widerrufen",
      en: "withdrawal Apfel Park, cancel order",
    },
  },
  {
    id: "impressum",
    path: "/impressum",
    labels: { de: "Impressum", en: "Legal Notice" },
    priority: 0.2,
    changeFrequency: "yearly",
    defaultTitle: {
      de: "Impressum",
      en: "Legal Notice",
    },
    defaultDescription: {
      de: dictionary.de.business.noticeDescription,
      en: dictionary.en.business.noticeDescription,
    },
    defaultKeywords: {
      de: "Impressum Apfel Park",
      en: "Apfel Park legal notice",
    },
  },
  {
    id: "privacy",
    path: "/privacy",
    labels: { de: "Datenschutz", en: "Privacy" },
    priority: 0.2,
    changeFrequency: "yearly",
    defaultTitle: {
      de: dictionary.de.meta.privacy.title,
      en: dictionary.en.meta.privacy.title,
    },
    defaultDescription: {
      de: dictionary.de.meta.privacy.description,
      en: dictionary.en.meta.privacy.description,
    },
    defaultKeywords: {
      de: "Datenschutz Apfel Park",
      en: "Apfel Park privacy policy",
    },
  },
  {
    id: "terms",
    path: "/terms",
    labels: { de: "AGB", en: "Terms" },
    priority: 0.2,
    changeFrequency: "yearly",
    defaultTitle: {
      de: dictionary.de.meta.terms.title,
      en: dictionary.en.meta.terms.title,
    },
    defaultDescription: {
      de: dictionary.de.meta.terms.description,
      en: "Terms for purchases, payments, delivery, statutory rights and services provided by Apfel Park in Germany.",
    },
    defaultKeywords: {
      de: "AGB Apfel Park",
      en: "Apfel Park terms and conditions",
    },
  },
];

const routePathMap = Object.fromEntries(
  seoRouteDefinitions.map((route) => [route.path || "/", route.id]),
) as Record<string, SeoRouteId>;

export const buildDefaultSeoSettings = (): SeoSettings => ({
  global: {
    defaultOgImage: "/opengraph-image",
    googleVerification: "",
    bingVerification: "",
    enableSitemap: true,
    enableRobots: true,
    forceCanonical: true,
    defaultKeywords: siteKeywords,
  },
  pages: seoRouteDefinitions.reduce(
    (acc, route) => {
      acc[route.id] = {
        index: true,
        priority: route.priority,
        changeFrequency: route.changeFrequency,
        locales: {
          de: {
            title: route.defaultTitle.de,
            description: route.defaultDescription.de,
            keywords: route.defaultKeywords.de,
          },
          en: {
            title: route.defaultTitle.en,
            description: route.defaultDescription.en,
            keywords: route.defaultKeywords.en,
          },
        },
      };
      return acc;
    },
    {} as Record<SeoRouteId, SeoPageSettings>,
  ),
});

export const getSeoRouteIdByPath = (path: string): SeoRouteId | null => {
  const normalizedPath = path || "/";
  return routePathMap[normalizedPath] ?? null;
};

export const splitKeywords = (keywords?: string | null): string[] =>
  (keywords ?? "")
    .split(",")
    .map((value) => value.trim())
    .filter(Boolean);
