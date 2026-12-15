import { describe, expect, it, vi } from 'vitest';
import {
  runDeterministicPublishChecks,
  runGeminiFourEyesPass,
  sanitizeNonMandatoryAutoFill,
  type PublishReviewProductInput,
  type SiblingProductSummary,
} from '@/lib/publish-ai-review';

const baseProduct = (overrides: Partial<PublishReviewProductInput> = {}): PublishReviewProductInput => ({
  id: '00000000-0000-4000-8000-000000000001',
  title: 'Apple iPhone 17 Pro 256 GB',
  brand: 'Apple',
  model: 'iPhone 17 Pro',
  category: 'smartphones',
  condition: 'new',
  price: 1249,
  stock: 2,
  gtin: '1959490000001',
  hasRealProductPhotos: true,
  images: ['/uploads/iphone17pro.webp'],
  variants: [{ color: 'Cosmic Orange', storage: '256 GB', price: 1249, stock: 2 }],
  ...overrides,
});

describe('publish-ai-review deterministic & AI 4-eyes checks', () => {
  it('passes cleanly when product matches siblings and all mandatory fields are present', () => {
    const siblings: SiblingProductSummary[] = [
      {
        id: '00000000-0000-4000-8000-000000000002',
        title: 'Apple iPhone 17 Pro 256 GB',
        brand: 'Apple',
        model: 'iPhone 17 Pro',
        condition: 'new',
        price: 1249,
        storage: '256 GB',
        color: 'Silber',
        isActive: true,
      },
    ];
    const res = runDeterministicPublishChecks(baseProduct(), siblings);
    expect(res.verdict).toBe('ok');
    expect(res.issues).toHaveLength(0);
  });

  it('flags title vs variant storage mismatch as critical', () => {
    const res = runDeterministicPublishChecks(
      baseProduct({
        title: 'Apple iPhone 17 Pro 256 GB',
        variants: [{ color: 'Schwarz', storage: '128 GB', price: 1149, stock: 1 }],
      }),
    );
    expect(res.verdict).toBe('critical');
    expect(res.issues.some((i) => i.code === 'storage_mismatch')).toBe(true);
  });

  it('flags title vs variant color mismatch and model qualifier mismatch as critical', () => {
    const res = runDeterministicPublishChecks(
      baseProduct({
        title: 'Apple iPhone 17 Pro Max Schwarz 256 GB',
        model: 'iPhone 17 Pro',
        variants: [{ color: 'Cosmic Orange', storage: '256 GB', price: 1249, stock: 1 }],
      }),
    );
    expect(res.verdict).toBe('critical');
    expect(res.issues.some((i) => i.code === 'color_mismatch')).toBe(true);
    expect(res.issues.some((i) => i.code === 'model_mismatch')).toBe(true);
  });

  it('flags color-sibling price anomaly (e.g. 1019 € vs 1249 € typo)', () => {
    const siblings: SiblingProductSummary[] = [
      {
        id: '00000000-0000-4000-8000-000000000002',
        title: 'Apple iPhone 17 Pro 256 GB',
        brand: 'Apple',
        model: 'iPhone 17 Pro',
        condition: 'new',
        price: 1249,
        storage: '256 GB',
        color: 'Silber',
        isActive: true,
      },
    ];
    const res = runDeterministicPublishChecks(baseProduct({ price: 1019 }), siblings);
    expect(res.verdict).toBe('critical');
    expect(res.issues.some((i) => i.code === 'sibling_color_price_anomaly')).toBe(true);
  });

  it('flags higher-storage variant priced lower than or equal to lower-storage variant', () => {
    const siblings: SiblingProductSummary[] = [
      {
        id: '00000000-0000-4000-8000-000000000003',
        title: 'Apple iPhone 17 Pro 128 GB',
        brand: 'Apple',
        model: 'iPhone 17 Pro',
        condition: 'new',
        price: 1099,
        storage: '128 GB',
        color: 'Schwarz',
        isActive: true,
      },
    ];
    const res = runDeterministicPublishChecks(
      baseProduct({
        title: 'Apple iPhone 17 Pro 256 GB',
        price: 1049,
        variants: [{ color: 'Schwarz', storage: '256 GB', price: 1049, stock: 1 }],
      }),
      siblings,
    );
    expect(res.verdict).toBe('critical');
    expect(res.issues.some((i) => i.code === 'storage_price_inversion')).toBe(true);
  });

  it('flags mandatory user-field completeness gaps (original photos, gtin, stock, battery)', () => {
    const res = runDeterministicPublishChecks(
      baseProduct({
        condition: 'used',
        stock: 0,
        hasRealProductPhotos: false,
        batteryHealth: null,
        conditionNote: '',
      }),
    );
    expect(res.verdict).toBe('warnings');
    const codes = res.issues.map((i) => i.code);
    expect(codes).toContain('original_photos_missing');
    expect(codes).toContain('stock_zero');
    expect(codes).toContain('battery_health_missing');
    expect(codes).toContain('condition_note_missing');
  });

  it('NEVER allows AI auto-fill to touch mandatory user fields', () => {
    const product = baseProduct({
      description: '',
      subtitle: '',
      featureBullets: [],
      specs: { Display: '6,3 Zoll' },
    });
    const { patch, fields } = sanitizeNonMandatoryAutoFill(product, {
      price: 1,
      stock: 999,
      gtin: '0000000000000',
      condition: 'used',
      hasRealProductPhotos: true,
      images: ['/evil.jpg'],
      title: 'Overwritten Title',
      description: 'Hochwertiges Apple iPhone 17 Pro mit A19 Pro Chip und Triple-Kamera-System.',
      subtitle: 'Pro-Leistung im kompakten Titan-Design',
      featureBullets: ['A19 Pro Chip', 'ProMotion 120 Hz Display'],
      specs: {
        Display: 'SHOULD NOT OVERWRITE EXISTING',
        price: '1 EUR',
        Prozessor: 'Apple A19 Pro',
      },
    });

    expect(fields).toEqual(['description', 'subtitle', 'featureBullets', 'specs']);
    expect(patch).not.toHaveProperty('price');
    expect(patch).not.toHaveProperty('stock');
    expect(patch).not.toHaveProperty('gtin');
    expect(patch).not.toHaveProperty('images');
    expect(patch).not.toHaveProperty('title');
    expect(patch.specs).toEqual({ Prozessor: 'Apple A19 Pro' });
  });

  it('fails safe when Gemini times out or errors without blocking submission', async () => {
    const failingFetch = vi.fn(async () => {
      throw new Error('AbortError: timeout');
    });
    const res = await runGeminiFourEyesPass(baseProduct(), [], [], {
      resolveKey: async () => 'synthetic-key',
      fetchFn: failingFetch as unknown as typeof fetch,
      timeoutMs: 100,
    });
    expect(res.geminiUsed).toBe(false);
    expect(res.issues).toHaveLength(1);
    expect(res.issues[0].code).toBe('gemini_skipped');
    expect(res.issues[0].messageDe).toContain('KI-Detailprüfung übersprungen');
  });
});
