import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const hoisted = vi.hoisted(() => ({
  queryMock: vi.fn(),
  withTransactionMock: vi.fn(),
  validateCartItemsMock: vi.fn(),
  applyCouponToValidatedCartMock: vi.fn(),
  createPendingOrderMock: vi.fn(),
  attachProviderReferenceMock: vi.fn(),
  markOrderCancelledMock: vi.fn(),
  getOrderByNumberAndEmailMock: vi.fn(),
  sendMobileOrderRecoveryEmailMock: vi.fn(),
  getProductsMock: vi.fn(),
}));

vi.mock("@/lib/db", () => ({
  query: hoisted.queryMock,
  withTransaction: hoisted.withTransactionMock,
}));

vi.mock("@/lib/checkout", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/checkout")>();
  return {
    ...actual,
    validateCartItems: hoisted.validateCartItemsMock,
    createPendingOrder: hoisted.createPendingOrderMock,
    attachProviderReference: hoisted.attachProviderReferenceMock,
    markOrderCancelled: hoisted.markOrderCancelledMock,
    getOrderByNumberAndEmail: hoisted.getOrderByNumberAndEmailMock,
  };
});

vi.mock("@/lib/coupon-repository", () => ({
  applyCouponToValidatedCart: hoisted.applyCouponToValidatedCartMock,
}));

vi.mock("@/lib/email", () => ({
  sendMobileOrderRecoveryEmail: hoisted.sendMobileOrderRecoveryEmailMock,
}));

vi.mock("@/lib/products", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/products")>();
  return {
    ...actual,
    getProducts: hoisted.getProductsMock,
  };
});

import {
  buildMobileShopConfig,
  buildMobileTaxSummary,
  parseStrictMobileShippingMethod,
  resolveCompatibleAccessories,
  serializeMobileOffer,
  signMobileReceiptToken,
  verifyMobileReceiptToken,
} from "@/lib/mobile-api";
import { createCheckoutFingerprint } from "@/lib/checkout-idempotency";
import type { Product } from "@/lib/products";
import { POST as postQuote } from "@/app/api/mobile/v1/checkout/quote/route";
import { POST as postIntent } from "@/app/api/mobile/v1/checkout/intent/route";
import { GET as getOrder } from "@/app/api/mobile/v1/orders/[id]/route";
import { POST as postRecover } from "@/app/api/mobile/v1/orders/recover/route";

const TEST_SECRET = "test-mobile-receipt-hmac-secret-32-chars-minimum";
const ORDER_A = "11111111-1111-4111-8111-111111111111";
const ORDER_B = "22222222-2222-4222-8222-222222222222";
const PRODUCT_ID = "33333333-3333-4333-8333-333333333333";

const makeProduct = (overrides: Partial<Product> = {}): Product => ({
  id: PRODUCT_ID,
  title: "Apple iPhone 15 128GB Schwarz",
  subtitle: "Top Zustand",
  description: "Geprüftes Smartphone",
  price: 579,
  compareAtPrice: 649,
  category: "smartphones",
  condition: "used",
  isOpenBox: false,
  batteryHealth: 94,
  hasRealProductPhotos: true,
  image: "/uploads/iphone15.jpg",
  images: ["/uploads/iphone15.jpg", "/uploads/iphone15-back.jpg"],
  brand: "Apple",
  model: "iPhone 15",
  sku: "AP-IP15-128-BLK",
  identifierStatus: "assigned",
  stock: 2,
  pickupStock: 1,
  slug: "iphone-15-128gb-schwarz",
  featureBullets: ["Geprüft in Hamburg"],
  specs: [{ label: "Farbe", value: "Schwarz" }, { label: "Speicher", value: "128 GB" }],
  faq: [],
  variants: [],
  hasDiscount: true,
  updatedAt: "2026-12-08T10:00:00.000Z",
  ...overrides,
});

const makeValidatedCart = (shippingMethod: "germany" | "pickup", condition = "used") => {
  const shippingCents = shippingMethod === "germany" ? 690 : 0;
  const subtotalCents = 57900;
  const totalCents = subtotalCents + shippingCents;
  return {
    items: [
      {
        key: `${PRODUCT_ID}::`,
        productId: PRODUCT_ID,
        slug: "iphone-15-128gb-schwarz",
        title: "Apple iPhone 15 128GB Schwarz",
        image: "/uploads/iphone15.jpg",
        sku: "AP-IP15-128-BLK",
        category: "smartphones",
        quantity: 1,
        unitAmount: 579,
        unitAmountCents: 57900,
        lineAmount: 579,
        lineAmountCents: 57900,
        stock: 1,
        condition,
      },
    ],
    currency: "EUR",
    subtotalAmount: 579,
    subtotalAmountCents: subtotalCents,
    shippingAmount: shippingCents / 100,
    shippingAmountCents: shippingCents,
    totalAmount: totalCents / 100,
    totalAmountCents: totalCents,
    vatRate: 0.19,
    vatAmount: Math.round(totalCents - totalCents / 1.19) / 100,
    vatAmountCents: Math.round(totalCents - totalCents / 1.19),
    shippingMethod,
  };
};

const makeJsonRequest = (
  url: string,
  body: unknown,
  headers: Record<string, string> = {},
): NextRequest =>
  new NextRequest(url, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-app-install-id": "install_test_12345678",
      "x-real-ip": "203.0.113.10",
      ...headers,
    },
    body: JSON.stringify(body),
  });

const allowRateLimitMock = () => {
  hoisted.withTransactionMock.mockImplementation(async (callback: (client: { query: ReturnType<typeof vi.fn> }) => Promise<unknown>) => {
    const client = {
      query: vi.fn().mockResolvedValue({ rows: [{ count: 1, retry_after: 60 }] }),
    };
    return callback(client);
  });
};

describe("mobile v1 backend API", () => {
  const originalEnv = { ...process.env };
  const originalFetch = global.fetch;

  beforeEach(() => {
    vi.clearAllMocks();
    process.env.ORDER_RECEIPT_HMAC_SECRET = TEST_SECRET;
    process.env.APP_SESSION_SECRET = TEST_SECRET;
    process.env.STRIPE_SECRET_KEY = "sk_test_mock_key_12345";
    process.env.NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY = "pk_test_mock_key_12345";
    process.env.PAYPAL_CLIENT_ID = "paypal_client_test";
    process.env.PAYPAL_CLIENT_SECRET = "paypal_secret_test";
    process.env.SHOP_GERMANY_SHIPPING_AMOUNT = "6.9";
    allowRateLimitMock();
  });

  afterEach(() => {
    process.env = { ...originalEnv };
    global.fetch = originalFetch;
  });

  describe("shop config payment methods", () => {
    it("offers card and Google Pay only when the app has a Stripe publishable key", () => {
      delete process.env.NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY;
      delete process.env.STRIPE_PUBLISHABLE_KEY;
      const without = buildMobileShopConfig(null);
      expect(without.stripePublishableKey).toBeNull();
      expect(without.paymentMethods.card).toBe(false);
      expect(without.paymentMethods.googlePay).toBe(false);
      expect(without.paymentMethods.paypal).toBe(true);

      process.env.STRIPE_PUBLISHABLE_KEY = "pk_test_app_only";
      const appOnly = buildMobileShopConfig(null);
      expect(appOnly.stripePublishableKey).toBe("pk_test_app_only");
      expect(appOnly.paymentMethods.googlePay).toBe(true);
    });
  });

  describe("offer serialization & compatible accessories", () => {
    it("serializes used offers with margin_scheme_25a, Gebraucht A+, unit photo provenance, and battery health", () => {
      const offer = serializeMobileOffer(makeProduct());
      expect(offer.condition).toBe("used");
      expect(offer.conditionLabelDe).toBe("Gebraucht A+");
      expect(offer.taxRegime).toBe("margin_scheme_25a");
      expect(offer.taxNoticeDe).toContain("§ 25a UStG");
      expect(offer.photoProvenance).toBe("unit");
      expect(offer.photoProvenanceLabelDe).toBe("Originalfoto");
      expect(offer.batteryHealth).toBe(94);
      expect(offer.batteryHealthLabelDe).toBe("94 %");
      expect(offer.priceCents).toBe(57900);
      expect(offer.compareAtPriceCents).toBe(64900);
      expect(offer.deliveryEtaDe).toBe("1–3 Werktage");
      expect(offer.image).toBe("https://apfel-park.de/uploads/iphone15.jpg");
    });

    it("serializes new and open_box offers with standard_vat, catalog provenance, and battery range", () => {
      const openBoxOffer = serializeMobileOffer(
        makeProduct({
          condition: "open_box",
          isOpenBox: true,
          hasRealProductPhotos: false,
          batteryHealth: undefined,
          batteryHealthRange: { min: 90, max: 95 },
        }),
      );
      expect(openBoxOffer.conditionLabelDe).toBe("Open Box");
      expect(openBoxOffer.taxRegime).toBe("standard_vat");
      expect(openBoxOffer.taxNoticeDe).toContain("19 % MwSt.");
      expect(openBoxOffer.photoProvenance).toBe("catalog");
      expect(openBoxOffer.photoProvenanceLabelDe).toBe("Katalogfoto");
      expect(openBoxOffer.batteryHealth).toBeNull();
      expect(openBoxOffer.batteryHealthRange).toEqual({ min: 90, max: 95 });
      expect(openBoxOffer.batteryHealthLabelDe).toBe("90–95 %");

      const newOffer = serializeMobileOffer(
        makeProduct({ condition: "new", hasRealProductPhotos: false, batteryHealth: undefined }),
      );
      expect(newOffer.conditionLabelDe).toBe("Neu");
      expect(newOffer.taxRegime).toBe("standard_vat");
    });

    it("only returns explicitly model-matched in-stock accessories and never guesses fits", () => {
      const iphone15 = makeProduct({ id: "phone-15", title: "Apple iPhone 15 128GB", model: "iPhone 15" });
      const exactGlass = makeProduct({
        id: "acc-1",
        category: "accessories",
        subcategory: "screen-protection",
        title: "Panzerglas Schutzfolie für iPhone 15",
        model: "iPhone 15",
        stock: 5,
        price: 12.9,
      });
      const multiModelCase = makeProduct({
        id: "acc-2",
        category: "accessories",
        subcategory: "cases-clear",
        title: "MagSafe Clear Case für iPhone 14 / iPhone 15",
        model: undefined,
        stock: 3,
        price: 19.9,
      });
      const wrongVariantCase = makeProduct({
        id: "acc-3",
        category: "accessories",
        subcategory: "cases-hard",
        title: "GUESS Hardcase für iPhone 15 Pro Max",
        model: "iPhone 15 Pro Max",
        stock: 10,
        price: 29.9,
      });
      const outOfStockExact = makeProduct({
        id: "acc-4",
        category: "accessories",
        subcategory: "cases-silicone",
        title: "Silikonhülle für iPhone 15",
        model: "iPhone 15",
        stock: 0,
        price: 14.9,
      });
      const genericCable = makeProduct({
        id: "acc-5",
        category: "accessories",
        subcategory: "charging",
        title: "USB-C Ladekabel 2m Universal",
        model: undefined,
        stock: 20,
        price: 9.9,
      });

      const matches = resolveCompatibleAccessories(iphone15, [
        iphone15,
        exactGlass,
        multiModelCase,
        wrongVariantCase,
        outOfStockExact,
        genericCable,
      ]);

      expect(matches.map((item) => item.productId)).toEqual(["acc-2", "acc-1"]);

      const unmappedDevice = makeProduct({ id: "phone-x", title: "Nothing Phone 3a", model: "Nothing Phone 3a" });
      expect(resolveCompatibleAccessories(unmappedDevice, [exactGlass, wrongVariantCase, genericCable])).toEqual([]);
    });

    it("computes mixed cart tax summary cleanly", () => {
      const summary = buildMobileTaxSummary(
        [
          { condition: "used", lineAmountCents: 50000 },
          { condition: "new", lineAmountCents: 1990 },
        ],
        690,
        0,
        0.19,
      );
      expect(summary.regime).toBe("mixed");
      expect(summary.noticeDe).toContain("§ 25a UStG");
      expect(summary.vatAmountCents).toBeGreaterThan(0);
    });
  });

  describe("strict shippingMethod validation on quote", () => {
    it("rejects omitted or invalid shippingMethod with 400 and never defaults to pickup", async () => {
      expect(parseStrictMobileShippingMethod(undefined)).toBeNull();
      expect(parseStrictMobileShippingMethod("")).toBeNull();
      expect(parseStrictMobileShippingMethod("standard")).toBeNull();
      expect(parseStrictMobileShippingMethod("germany")).toBe("germany");
      expect(parseStrictMobileShippingMethod("pickup")).toBe("pickup");

      const omittedResp = await postQuote(
        makeJsonRequest("https://apfel-park.de/api/mobile/v1/checkout/quote", {
          items: [{ productId: PRODUCT_ID, quantity: 1 }],
        }),
      );
      expect(omittedResp.status).toBe(400);
      expect(omittedResp.headers.get("cache-control")).toBe("private, no-store");
      const omittedBody = await omittedResp.json();
      expect(omittedBody.ok).toBe(false);
      expect(omittedBody.code).toBe("INVALID_SHIPPING_METHOD");

      const invalidResp = await postQuote(
        makeJsonRequest("https://apfel-park.de/api/mobile/v1/checkout/quote", {
          items: [{ productId: PRODUCT_ID, quantity: 1 }],
          shippingMethod: "express",
        }),
      );
      expect(invalidResp.status).toBe(400);
      expect(hoisted.validateCartItemsMock).not.toHaveBeenCalled();
    });

    it("returns itemized quote, stock adjustment warnings, and coupon status for explicit shippingMethod", async () => {
      hoisted.queryMock.mockResolvedValueOnce({ rows: [{ value: { checkoutEnabled: true } }] });
      hoisted.validateCartItemsMock.mockResolvedValueOnce(makeValidatedCart("germany", "used"));
      hoisted.applyCouponToValidatedCartMock.mockResolvedValueOnce({ ok: false, error: "expired" });

      const resp = await postQuote(
        makeJsonRequest("https://apfel-park.de/api/mobile/v1/checkout/quote", {
          items: [{ productId: PRODUCT_ID, quantity: 2 }],
          shippingMethod: "germany",
          couponCode: "OLD10",
        }),
      );
      expect(resp.status).toBe(200);
      const data = await resp.json();
      expect(data.ok).toBe(true);
      expect(data.shippingMethod).toBe("germany");
      expect(data.shippingCents).toBe(690);
      expect(data.totalCents).toBe(58590);
      expect(data.hasNonNewItems).toBe(true);
      expect(data.taxSummary.regime).toBe("margin_scheme_25a");
      expect(data.coupon.applied).toBe(false);
      expect(data.coupon.errorCode).toBe("expired");
      expect(data.stockWarnings).toHaveLength(1);
      expect(data.stockWarnings[0].reason).toBe("adjusted");
      expect(data.stockWarnings[0].requestedQuantity).toBe(2);
      expect(data.stockWarnings[0].adjustedQuantity).toBe(1);
    });
  });

  describe("scoped guest receipt HMAC bearer tokens", () => {
    it("verifies valid tokens, rejects wrong order ID, tampered, or expired tokens without leaking secrets", () => {
      const now = 1_800_000_000;
      const token = signMobileReceiptToken(ORDER_A, { secret: TEST_SECRET, nowSeconds: now, ttlSeconds: 3600 });
      expect(token).not.toContain(TEST_SECRET);
      expect(verifyMobileReceiptToken(token, ORDER_A, { secret: TEST_SECRET, nowSeconds: now + 100 })).toBe(true);
      expect(verifyMobileReceiptToken(token, ORDER_B, { secret: TEST_SECRET, nowSeconds: now + 100 })).toBe(false);
      expect(verifyMobileReceiptToken(token, ORDER_A, { secret: TEST_SECRET, nowSeconds: now + 3601 })).toBe(false);
      expect(verifyMobileReceiptToken(`${token}x`, ORDER_A, { secret: TEST_SECRET, nowSeconds: now + 10 })).toBe(false);
    });

    it("returns 401 on GET /orders/[id] when bearer token is missing or scoped to another order", async () => {
      const missingAuthResp = await getOrder(
        new NextRequest(`https://apfel-park.de/api/mobile/v1/orders/${ORDER_A}`),
        { params: Promise.resolve({ id: ORDER_A }) },
      );
      expect(missingAuthResp.status).toBe(401);
      expect(missingAuthResp.headers.get("cache-control")).toBe("private, no-store");

      const wrongOrderToken = signMobileReceiptToken(ORDER_B);
      const wrongOrderResp = await getOrder(
        new NextRequest(`https://apfel-park.de/api/mobile/v1/orders/${ORDER_A}`, {
          headers: { authorization: `Bearer ${wrongOrderToken}` },
        }),
        { params: Promise.resolve({ id: ORDER_A }) },
      );
      expect(wrongOrderResp.status).toBe(401);

      const validToken = signMobileReceiptToken(ORDER_A);
      hoisted.queryMock.mockResolvedValueOnce({
        rows: [
          {
            id: ORDER_A,
            order_number: 1042,
            customer_name: "Max Mustermann",
            customer_email: "max@example.de",
            customer_address: { line1: "Hauptstr. 1", postalCode: "20095", city: "Hamburg", country: "DE" },
            subtotal_amount: 579,
            discount_amount: 0,
            shipping_amount: 6.9,
            vat_rate: 0.19,
            vat_amount: 0,
            total_amount: 585.9,
            currency: "EUR",
            coupon_code: null,
            status: "paid",
            payment_status: "paid",
            shipping_method: "germany",
            provider: "stripe",
            items: makeValidatedCart("germany", "used").items,
            metadata: { fulfillmentStage: "shipped", shippingCarrier: "dhl", trackingId: "00340434161094042557" },
            created_at: new Date("2026-12-08T12:00:00.000Z"),
            paid_at: new Date("2026-12-08T12:01:00.000Z"),
          },
        ],
      });

      const okResp = await getOrder(
        new NextRequest(`https://apfel-park.de/api/mobile/v1/orders/${ORDER_A}`, {
          headers: { authorization: `Bearer ${validToken}` },
        }),
        { params: Promise.resolve({ id: ORDER_A }) },
      );
      expect(okResp.status).toBe(200);
      expect(okResp.headers.get("cache-control")).toBe("private, no-store");
      const okData = await okResp.json();
      expect(okData.ok).toBe(true);
      expect(okData.order.orderNumber).toBe("#A-1042");
      expect(okData.order.fulfillmentStage).toBe("shipped");
      expect(okData.order.carrier).toBe("dhl");
      expect(okData.order.trackingId).toBe("00340434161094042557");
      expect(okData.order.trackingUrl).toContain("00340434161094042557");
    });
  });

  describe("checkout intent kill-switch & idempotent resume", () => {
    const validCustomer = {
      name: "Max Mustermann",
      email: "max@example.de",
      address: { line1: "Musterstr. 5", postalCode: "20095", city: "Hamburg", country: "DE" },
    };

    it("blocks new mobile checkout intents with 503 when mobile_shop_config.checkoutEnabled is false", async () => {
      expect(buildMobileShopConfig({ checkoutEnabled: false, bannerDe: "Wartung" }).checkoutEnabled).toBe(false);
      hoisted.queryMock.mockResolvedValueOnce({
        rows: [{ value: { checkoutEnabled: false, bannerDe: "Kurze Wartung im Mobile-Checkout" } }],
      });

      const resp = await postIntent(
        makeJsonRequest("https://apfel-park.de/api/mobile/v1/checkout/intent", {
          items: [{ productId: PRODUCT_ID, quantity: 1 }],
          shippingMethod: "germany",
          paymentMethod: "stripe",
          idempotencyKey: "attempt-kill-switch-001",
          termsConsent: true,
          conditionConsent: true,
          customer: validCustomer,
        }),
      );

      expect(resp.status).toBe(503);
      const data = await resp.json();
      expect(data.ok).toBe(false);
      expect(data.code).toBe("CHECKOUT_DISABLED");
      expect(data.error).toContain("Kurze Wartung");
      expect(hoisted.createPendingOrderMock).not.toHaveBeenCalled();
    });

    it("keeps /config shipping synced to SHOP_GERMANY_SHIPPING_AMOUNT even if store_settings overrides shippingGermanyEur", () => {
      process.env.SHOP_GERMANY_SHIPPING_AMOUNT = "6.9";
      const cfg = buildMobileShopConfig({ checkoutEnabled: true, shippingGermanyEur: 9.99 });
      expect(cfg.shippingGermanyEur).toBe(6.9);
      expect(cfg.shippingGermanyCents).toBe(690);
    });

    it("resumes a pending last-unit + single-use-coupon Stripe intent even when live stock is now 0", async () => {
      const cart = makeValidatedCart("germany", "used");
      const fingerprint = createCheckoutFingerprint({
        provider: "stripe",
        locale: "de",
        customer: { name: validCustomer.name, email: validCustomer.email, phone: null, address: { ...validCustomer.address, line2: "" } },
        cart,
      });

      // Live stock is now 0 after attempt #1 reserved the last unit.
      hoisted.validateCartItemsMock.mockRejectedValue(new Error("Apple iPhone 15 128GB Schwarz is out of stock"));
      hoisted.applyCouponToValidatedCartMock.mockResolvedValue({ ok: false, error: "limit_reached" });

      hoisted.queryMock
        .mockResolvedValueOnce({ rows: [{ value: { checkoutEnabled: true } }] })
        .mockResolvedValueOnce({
          rows: [
            {
              id: ORDER_A,
              order_number: 1099,
              status: "pending",
              payment_status: "unpaid",
              provider: "stripe",
              provider_order_id: "pi_live_existing_123",
              provider_status: "requires_payment_method",
              total_amount: 575.9,
              currency: "EUR",
              customer_email: validCustomer.email,
              customer_name: validCustomer.name,
              customer_phone: null,
              customer_address: { ...validCustomer.address, line2: "" },
              shipping_method: "germany",
              coupon_code: "SINGLE10",
              items: cart.items,
              metadata: { checkoutFingerprint: fingerprint },
            },
          ],
        });

      const fetchMock = vi.fn().mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            id: "pi_live_existing_123",
            client_secret: "pi_live_existing_123_secret_abc",
            status: "requires_payment_method",
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        ),
      );
      global.fetch = fetchMock as unknown as typeof fetch;

      const resp = await postIntent(
        makeJsonRequest("https://apfel-park.de/api/mobile/v1/checkout/intent", {
          items: [{ productId: PRODUCT_ID, quantity: 1 }],
          shippingMethod: "germany",
          paymentMethod: "stripe",
          couponCode: "SINGLE10",
          idempotencyKey: "attempt-resume-stripe-001",
          termsConsent: true,
          conditionConsent: true,
          customer: validCustomer,
        }),
      );

      expect(resp.status).toBe(200);
      const data = await resp.json();
      expect(data.ok).toBe(true);
      expect(data.status).toBe("requires_payment");
      expect(data.resumed).toBe(true);
      expect(data.orderId).toBe(ORDER_A);
      expect(data.totalCents).toBe(57590);
      expect(data.stripe.clientSecret).toBe("pi_live_existing_123_secret_abc");
      expect(verifyMobileReceiptToken(data.receiptToken, ORDER_A)).toBe(true);
      expect(hoisted.validateCartItemsMock).not.toHaveBeenCalled();
      expect(hoisted.applyCouponToValidatedCartMock).not.toHaveBeenCalled();
      expect(hoisted.createPendingOrderMock).not.toHaveBeenCalled();
    });

    it("returns status already_paid + scoped receiptToken even when live stock is now 0", async () => {
      const cart = makeValidatedCart("germany", "used");
      const fingerprint = createCheckoutFingerprint({
        provider: "stripe",
        locale: "de",
        customer: { name: validCustomer.name, email: validCustomer.email, phone: null, address: { ...validCustomer.address, line2: "" } },
        cart,
      });

      hoisted.validateCartItemsMock.mockRejectedValue(new Error("Apple iPhone 15 128GB Schwarz is out of stock"));

      hoisted.queryMock
        .mockResolvedValueOnce({ rows: [{ value: { checkoutEnabled: true } }] })
        .mockResolvedValueOnce({
          rows: [
            {
              id: ORDER_A,
              order_number: 1100,
              status: "paid",
              payment_status: "paid",
              provider: "stripe",
              provider_order_id: "pi_paid_123",
              provider_status: "succeeded",
              total_amount: 585.9,
              currency: "EUR",
              customer_email: validCustomer.email,
              customer_name: validCustomer.name,
              customer_phone: null,
              customer_address: { ...validCustomer.address, line2: "" },
              shipping_method: "germany",
              coupon_code: null,
              items: cart.items,
              metadata: { checkoutFingerprint: fingerprint },
            },
          ],
        });

      const resp = await postIntent(
        makeJsonRequest("https://apfel-park.de/api/mobile/v1/checkout/intent", {
          items: [{ productId: PRODUCT_ID, quantity: 1 }],
          shippingMethod: "germany",
          paymentMethod: "stripe",
          idempotencyKey: "attempt-already-paid-001",
          termsConsent: true,
          conditionConsent: true,
          customer: validCustomer,
        }),
      );

      expect(resp.status).toBe(200);
      const data = await resp.json();
      expect(data.ok).toBe(true);
      expect(data.status).toBe("already_paid");
      expect(data.orderId).toBe(ORDER_A);
      expect(data.orderNumber).toBe("#A-1100");
      expect(verifyMobileReceiptToken(data.receiptToken, ORDER_A)).toBe(true);
      expect(hoisted.validateCartItemsMock).not.toHaveBeenCalled();
      expect(hoisted.createPendingOrderMock).not.toHaveBeenCalled();
    });

    it("returns 503 without creating a duplicate order when bound Stripe provider lookup transiently fails", async () => {
      const cart = makeValidatedCart("germany", "used");
      hoisted.queryMock
        .mockResolvedValueOnce({ rows: [{ value: { checkoutEnabled: true } }] })
        .mockResolvedValueOnce({
          rows: [
            {
              id: ORDER_A,
              order_number: 1101,
              status: "pending",
              payment_status: "unpaid",
              provider: "stripe",
              provider_order_id: "pi_bound_transient_503",
              provider_status: "requires_payment_method",
              total_amount: 585.9,
              currency: "EUR",
              customer_email: validCustomer.email,
              customer_name: validCustomer.name,
              customer_phone: null,
              customer_address: { ...validCustomer.address, line2: "" },
              shipping_method: "germany",
              coupon_code: null,
              items: cart.items,
              metadata: {},
            },
          ],
        });

      global.fetch = vi.fn().mockResolvedValueOnce(
        new Response(JSON.stringify({ error: { message: "Stripe temporary error" } }), { status: 503 }),
      ) as unknown as typeof fetch;

      const resp = await postIntent(
        makeJsonRequest("https://apfel-park.de/api/mobile/v1/checkout/intent", {
          items: [{ productId: PRODUCT_ID, quantity: 1 }],
          shippingMethod: "germany",
          paymentMethod: "stripe",
          idempotencyKey: "attempt-bound-503-001",
          termsConsent: true,
          conditionConsent: true,
          customer: validCustomer,
        }),
      );

      expect(resp.status).toBe(503);
      const data = await resp.json();
      expect(data.code).toBe("STRIPE_RESUME_UNAVAILABLE");
      expect(hoisted.createPendingOrderMock).not.toHaveBeenCalled();
    });

    it("resumes an APPROVED PayPal order cleanly without creating a second PayPal order", async () => {
      const cart = makeValidatedCart("germany", "used");
      hoisted.queryMock
        .mockResolvedValueOnce({ rows: [{ value: { checkoutEnabled: true } }] })
        .mockResolvedValueOnce({
          rows: [
            {
              id: ORDER_A,
              order_number: 1102,
              status: "pending",
              payment_status: "unpaid",
              provider: "paypal",
              provider_order_id: "PP_APPROVED_123",
              provider_status: "CREATED",
              total_amount: 585.9,
              currency: "EUR",
              customer_email: validCustomer.email,
              customer_name: validCustomer.name,
              customer_phone: null,
              customer_address: { ...validCustomer.address, line2: "" },
              shipping_method: "germany",
              coupon_code: null,
              items: cart.items,
              metadata: {},
            },
          ],
        });

      global.fetch = vi.fn()
        .mockResolvedValueOnce(
          new Response(JSON.stringify({ access_token: "pp_access_token" }), { status: 200 }),
        )
        .mockResolvedValueOnce(
          new Response(
            JSON.stringify({ id: "PP_APPROVED_123", status: "APPROVED", links: [] }),
            { status: 200 },
          ),
        ) as unknown as typeof fetch;

      const resp = await postIntent(
        makeJsonRequest("https://apfel-park.de/api/mobile/v1/checkout/intent", {
          items: [{ productId: PRODUCT_ID, quantity: 1 }],
          shippingMethod: "germany",
          paymentMethod: "paypal",
          idempotencyKey: "attempt-pp-approved-001",
          termsConsent: true,
          conditionConsent: true,
          customer: validCustomer,
        }),
      );

      expect(resp.status).toBe(200);
      const data = await resp.json();
      expect(data.ok).toBe(true);
      expect(data.status).toBe("requires_action");
      expect(data.resumed).toBe(true);
      expect(data.paypal.paypalOrderId).toBe("PP_APPROVED_123");
      expect(data.paypal.approvalUrl).toContain("token=PP_APPROVED_123");
      expect(hoisted.createPendingOrderMock).not.toHaveBeenCalled();
    });

    it("returns 409 IDEMPOTENCY_CONFLICT when retry payload differs from existing order", async () => {
      const cart = makeValidatedCart("germany", "used");
      hoisted.queryMock
        .mockResolvedValueOnce({ rows: [{ value: { checkoutEnabled: true } }] })
        .mockResolvedValueOnce({
          rows: [
            {
              id: ORDER_A,
              order_number: 1103,
              status: "pending",
              payment_status: "unpaid",
              provider: "stripe",
              provider_order_id: "pi_conflict_123",
              provider_status: "requires_payment_method",
              total_amount: 585.9,
              currency: "EUR",
              customer_email: validCustomer.email,
              customer_name: validCustomer.name,
              customer_phone: null,
              customer_address: { ...validCustomer.address, line2: "" },
              shipping_method: "germany",
              coupon_code: null,
              items: cart.items,
              metadata: {},
            },
          ],
        });

      const resp = await postIntent(
        makeJsonRequest("https://apfel-park.de/api/mobile/v1/checkout/intent", {
          items: [{ productId: PRODUCT_ID, quantity: 2 }],
          shippingMethod: "germany",
          paymentMethod: "stripe",
          idempotencyKey: "attempt-conflict-001",
          termsConsent: true,
          conditionConsent: true,
          customer: validCustomer,
        }),
      );

      expect(resp.status).toBe(409);
      const data = await resp.json();
      expect(data.code).toBe("IDEMPOTENCY_CONFLICT");
      expect(hoisted.validateCartItemsMock).not.toHaveBeenCalled();
      expect(hoisted.createPendingOrderMock).not.toHaveBeenCalled();
    });
  });

  describe("order recovery anti-enumeration", () => {
    it("always returns generic 200 and sends email only on exact order + email match", async () => {
      hoisted.getOrderByNumberAndEmailMock.mockResolvedValueOnce(null);
      const missResp = await postRecover(
        makeJsonRequest("https://apfel-park.de/api/mobile/v1/orders/recover", {
          orderNumber: "#A-9999",
          email: "unknown@example.de",
        }),
      );
      expect(missResp.status).toBe(200);
      const missData = await missResp.json();
      expect(missData.ok).toBe(true);
      expect(hoisted.sendMobileOrderRecoveryEmailMock).not.toHaveBeenCalled();

      hoisted.getOrderByNumberAndEmailMock.mockResolvedValueOnce({ id: ORDER_A });
      hoisted.sendMobileOrderRecoveryEmailMock.mockResolvedValueOnce({ success: true });
      const hitResp = await postRecover(
        makeJsonRequest("https://apfel-park.de/api/mobile/v1/orders/recover", {
          orderNumber: "#A-1042",
          email: "max@example.de",
        }),
      );
      expect(hitResp.status).toBe(200);
      const hitData = await hitResp.json();
      expect(hitData).toEqual(missData);
      expect(hoisted.sendMobileOrderRecoveryEmailMock).toHaveBeenCalledTimes(1);
      const emailArg = hoisted.sendMobileOrderRecoveryEmailMock.mock.calls[0][0];
      expect(emailArg.to).toBe("max@example.de");
      expect(emailArg.webRecoveryUrl).toContain(`/de/store/order/${ORDER_A}?token=`);
      expect(emailArg.appDeepLink).toContain(`apfelpark://order/${ORDER_A}?token=`);
    });
  });
});
