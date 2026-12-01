import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { buildIdealoOffers, idealoReadiness, readIdealoStatus, syncIdealoOffers } from "../marketplaces/idealo";
import { evaluateProductChannelReadiness } from "../product-channel-readiness";
import type { Product } from "../products";

const product = {
  id: "11111111-2222-3333-4444-555555555555",
  title: "Apple iPhone 13",
  subtitle: "Gebraucht, geprüft",
  description: "Geprüftes gebrauchtes iPhone",
  price: 399,
  compareAtPrice: 449,
  category: "smartphones",
  condition: "used",
  conditionNote: "Leichte Gebrauchsspuren am Rahmen, Display ohne Kratzer.",
  isOpenBox: true,
  hasRealProductPhotos: true,
  image: "/uploads/iphone13.webp",
  images: ["/uploads/iphone13.webp", "/uploads/iphone13-back.webp"],
  brand: "Apple",
  sku: "IP13",
  identifierStatus: "not_applicable",
  stock: 1,
  slug: "apple-iphone-13",
  featureBullets: [],
  specs: [],
  faq: [],
  variants: [],
  hasDiscount: true,
} satisfies Product;


describe("idealo offer builder", () => {
  it("maps a used in-stock phone to a complete idealo offer", () => {
    const { offers, skipped } = buildIdealoOffers([product]);
    expect(skipped).toEqual([]);
    expect(offers).toHaveLength(1);
    const offer = offers[0];
    expect(offer.sku).toBe(product.id);
    expect(offer.price).toBe("399.00");
    expect(offer.formerPrice).toBe("449.00");
    expect(offer.conditionType).toBe("USED");
    expect(offer.deliveryCosts).toEqual({ HERMES: "6.90" });
    expect(offer.paymentCosts).toEqual({ CREDIT_CARD: "0.00", PAYPAL: "0.00" });
    expect(offer.delivery).toBe("1-3 Werktage");
    expect(offer.url).toMatch(/^https:\/\/.+\/de\/store\/apple-iphone-13$/);
    expect(offer.imageUrls[0]).toMatch(/^https:\/\/.+\/uploads\/iphone13\.webp$/);
    expect(offer.price).toMatch(/^\d{1,9}\.\d{2}$/);
  });

  it("lists each in-stock variant and skips out-of-stock ones", () => {
    const { offers, skipped } = buildIdealoOffers([{
      ...product,
      variants: [
        { color: "Schwarz", storage: "128 GB", price: 399, stock: 1, sku: "IP13-BLK-128" },
        { color: "Blau", storage: "256 GB", price: 449, stock: 0, sku: "IP13-BLU-256" },
      ],
    }]);
    expect(offers.map((offer) => offer.title)).toEqual(["Apple iPhone 13 Gebraucht Schwarz 128 GB"]);
    expect(offers[0].url).toContain("?variant=IP13-BLK-128");
    expect(skipped).toEqual([expect.objectContaining({ reason: "out of stock" })]);
  });

  it("requires an energy label for new smartphones and sends it when present", () => {
    const fresh = { ...product, condition: "new" as const, compareAtPrice: undefined };
    expect(buildIdealoOffers([fresh]).skipped[0]?.reason).toMatch(/energy label/);

    const labelled = buildIdealoOffers([{
      ...fresh,
      eprelId: "1234567",
      energyLabel: { efficiencyClass: "B", labelImage: "/eprel/label.png", ficheDe: "/eprel/fiche-de.pdf" },
    }]).offers[0];
    expect(labelled.conditionType).toBe("NEW");
    expect(labelled.formerPrice).toBeUndefined();
    expect(labelled.energyLabels).toEqual([expect.objectContaining({
      efficiencyClass: "B",
      spectrum: "A-G",
      version: 1,
      labelUrl: expect.stringMatching(/\/eprel\/label\.png$/),
      dataSheetUrl: expect.stringMatching(/\/eprel\/fiche-de\.pdf$/),
    })]);
  });

  it("maps open-box products to AS_NEW and leaves out products excluded from the feed", () => {
    const { offers } = buildIdealoOffers([
      { ...product, condition: "open_box" },
      { ...product, id: "excluded", googleFeedEnabled: false },
    ]);
    expect(offers).toHaveLength(1);
    expect(offers[0].conditionType).toBe("AS_NEW");
  });
});

describe("idealo eligibility", () => {
  it("lists a product whose barcode decision is still pending, which Google would block", () => {
    const pending = { ...product, identifierStatus: "unknown" as const, gtin: undefined, mpn: undefined };
    expect(evaluateProductChannelReadiness(pending).google.ready).toBe(false);
    expect(idealoReadiness(pending)).toEqual({ ready: true, errors: [] });
    expect(buildIdealoOffers([pending]).offers).toHaveLength(1);
  });

  it("still blocks every other Google readiness problem", () => {
    expect(idealoReadiness({ ...product, energyReviewRequired: true }).ready).toBe(false);
    expect(idealoReadiness({ ...product, brand: undefined }).errors).toContain("Add the product brand for Google Merchant.");
    expect(idealoReadiness({ ...product, conditionNote: undefined }).ready).toBe(false);
    expect(buildIdealoOffers([{ ...product, energyReviewRequired: true }]).offers).toHaveLength(0);
  });
});

describe("idealo sync", () => {
  const fetchMock = vi.fn();
  let stateFile = "";

  beforeEach(async () => {
    stateFile = join(await mkdtemp(join(tmpdir(), "idealo-")), "state.json");
    vi.stubEnv("IDEALO_STATE_FILE", stateFile);
    vi.stubEnv("IDEALO_CLIENT_ID", "client");
    vi.stubEnv("IDEALO_CLIENT_SECRET", "secret");
    vi.stubGlobal("fetch", fetchMock);
    fetchMock.mockReset();
    fetchMock.mockImplementation(async (url: string) => {
      if (url.includes("/oauth/token")) {
        return new Response(JSON.stringify({ access_token: "token", expires_in: 3600, shop_id: 340058 }), { status: 200 });
      }
      return new Response(null, { status: 200 });
    });
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it("sends nothing in a dry run", async () => {
    const result = await syncIdealoOffers({ dryRun: true, products: [product] });
    expect(result.offers).toHaveLength(1);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("puts ready offers, deletes offers that are gone, and records the live set", async () => {
    await writeFile(stateFile, JSON.stringify({ shopId: "340058", skus: ["old-sku"], updatedAt: "" }));
    const result = await syncIdealoOffers({ dryRun: false, products: [product] });

    expect(result.upserted).toEqual([product.id]);
    expect(result.deleted).toEqual(["old-sku"]);
    const calls = fetchMock.mock.calls.filter(([url]) => String(url).includes("import.idealo.com"));
    expect(calls.map(([url, init]) => `${init.method} ${url}`)).toEqual([
      `PUT https://import.idealo.com/shop/340058/offer/${product.id}`,
      "DELETE https://import.idealo.com/shop/340058/offer/old-sku",
    ]);
    expect(JSON.parse(String(calls[0][1].body)).sku).toBe(product.id);
    expect(JSON.parse(await readFile(stateFile, "utf8")).skus).toEqual([product.id]);

    vi.stubEnv("IDEALO_SYNC_ENABLED", "1");
    const status = await readIdealoStatus();
    expect(status).toMatchObject({ configured: true, liveSyncEnabled: true, shopId: "340058", liveOffers: 1 });
    expect(status.lastRun).toMatchObject({ scope: "all", offersReady: 1, upserted: 1, deleted: 1, failed: [] });
  });

  it("refuses to write when the token belongs to another shop", async () => {
    vi.stubEnv("IDEALO_SHOP_ID", "999");
    await expect(syncIdealoOffers({ dryRun: false, products: [product] })).rejects.toThrow(/shop 340058/);
  });
});
