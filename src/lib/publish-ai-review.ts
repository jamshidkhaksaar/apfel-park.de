import { resolveGeminiKey } from '@/lib/ai-provider-credentials';
import { query } from '@/lib/db';

export type ReviewIssueSeverity = 'info' | 'warning' | 'critical';
export type ReviewVerdict = 'ok' | 'warnings' | 'critical';

export type ReviewIssue = {
  severity: ReviewIssueSeverity;
  field: string;
  code: string;
  messageDe: string;
};

export type PublishReviewProductInput = {
  id: string;
  title: string;
  subtitle?: string | null;
  description?: string | null;
  brand?: string | null;
  model?: string | null;
  category?: string | null;
  condition?: string | null;
  price: number;
  compareAtPrice?: number | null;
  stock: number;
  gtin?: string | null;
  batteryHealth?: number | null;
  conditionNote?: string | null;
  hasRealProductPhotos?: boolean | null;
  images?: string[] | null;
  featureBullets?: string[] | null;
  specs?: Record<string, unknown> | null;
  variants?: Array<{
    color?: string | null;
    storage?: string | null;
    price?: number | null;
    stock?: number | null;
  }> | null;
  color?: string | null;
  storage?: string | null;
};

export type SiblingProductSummary = {
  id: string;
  title: string;
  brand?: string | null;
  model?: string | null;
  condition: string;
  price: number;
  storage: string | null;
  color: string | null;
  isActive: boolean;
};

export type NonMandatoryAutoFill = {
  description?: string;
  subtitle?: string;
  featureBullets?: string[];
  specs?: Record<string, string>;
};

export type PublishAiReviewResult = {
  verdict: ReviewVerdict;
  issues: ReviewIssue[];
  aiAutoFilledFields: string[];
  autoFillPatch?: NonMandatoryAutoFill;
  geminiUsed: boolean;
  geminiSkippedReason?: string;
};

const DEVICE_CATEGORIES = new Set(['smartphones', 'tablets', 'laptops', 'consoles']);

const COLOR_FAMILIES: Array<{ family: string; tokens: string[] }> = [
  { family: 'black', tokens: ['schwarz', 'black', 'mitternacht', 'midnight', 'obsidian', 'onyx', 'phantom black', 'jet black', 'space black'] },
  { family: 'white', tokens: ['weiß', 'weiss', 'white', 'polarstern', 'starlight', 'porcelain', 'snow', 'chalk'] },
  { family: 'silver', tokens: ['silber', 'silver', 'platin', 'platinum'] },
  { family: 'gray', tokens: ['grau', 'gray', 'grey', 'graphit', 'graphite', 'spacegrau', 'space gray', 'space grey', 'anthrazit', 'slate'] },
  { family: 'gold', tokens: ['gold', 'champagner', 'champagne', 'wüstensand', 'desert'] },
  { family: 'blue', tokens: ['blau', 'blue', 'sierra', 'ultramaring', 'ultramarin', 'navy', 'cobalt', 'icyblue', 'iceblue', 'tiefblau', 'deep blue'] },
  { family: 'green', tokens: ['grün', 'gruen', 'green', 'mint', 'salbei', 'sage', 'alpin', 'alpine', 'emerald', 'smaragd', 'teal', 'türkis'] },
  { family: 'red', tokens: ['rot', 'red', 'karmesin', 'crimson', 'bordeaux', 'koralle', 'coral'] },
  { family: 'pink', tokens: ['rosa', 'pink', 'roségold', 'rosegold', 'rose gold', 'magenta'] },
  { family: 'purple', tokens: ['lila', 'violett', 'purple', 'lavendel', 'lavender', 'flieder', 'violet'] },
  { family: 'orange', tokens: ['orange', 'cosmic orange', 'apricot', 'kupfer', 'copper'] },
  { family: 'yellow', tokens: ['gelb', 'yellow', 'amber', 'bernstein'] },
  { family: 'titanium', tokens: ['titan natur', 'natural titanium', 'natur titan'] },
];

const MODEL_QUALIFIERS = ['pro max', 'ultra', 'plus', 'mini', 'air', 'pro', 'fe', 'lite', 'fold', 'flip'] as const;

export function extractStorageGb(text: string | null | undefined): number | null {
  if (!text) return null;
  const match = text.match(/\b(16|32|64|128|256|512)\s*gb\b|\b(1|2|4)\s*tb\b/i);
  if (!match) return null;
  if (match[1]) return Number.parseInt(match[1], 10);
  if (match[2]) return Number.parseInt(match[2], 10) * 1024;
  return null;
}

export function formatStorageLabel(gb: number): string {
  return gb >= 1024 && gb % 1024 === 0 ? `${gb / 1024} TB` : `${gb} GB`;
}

function detectColorFamily(text: string | null | undefined): string | null {
  if (!text) return null;
  const lower = text.toLowerCase();
  for (const entry of COLOR_FAMILIES) {
    for (const token of entry.tokens) {
      const escaped = token.replace(/[.*+?^$()|[\]\\]/g, '\\$&');
      if (new RegExp(`(?:^|[\\s·,/()\-])${escaped}(?:$|[\\s·,/()\-])`, 'i').test(lower)) {
        return entry.family;
      }
    }
  }
  return null;
}

export function resolveProductColor(product: PublishReviewProductInput): string | null {
  const candidates = [
    product.color,
    product.variants?.[0]?.color,
    typeof product.specs?.Farbe === 'string' ? product.specs.Farbe : null,
    typeof product.specs?.Color === 'string' ? product.specs.Color : null,
    typeof product.specs?.farbe === 'string' ? product.specs.farbe : null,
  ];
  for (const item of candidates) {
    if (typeof item === 'string' && item.trim()) return item.trim();
  }
  return null;
}

export function resolveProductStorage(product: PublishReviewProductInput): string | null {
  const candidates = [
    product.storage,
    product.variants?.[0]?.storage,
    typeof product.specs?.Speicher === 'string' ? product.specs.Speicher : null,
    typeof product.specs?.Storage === 'string' ? product.specs.Storage : null,
    typeof product.specs?.speicher === 'string' ? product.specs.speicher : null,
  ];
  for (const item of candidates) {
    if (typeof item === 'string' && item.trim()) return item.trim();
  }
  return null;
}

function highestVerdict(issues: ReviewIssue[]): ReviewVerdict {
  if (issues.some((i) => i.severity === 'critical')) return 'critical';
  if (issues.some((i) => i.severity === 'warning')) return 'warnings';
  return 'ok';
}

function median(values: number[]): number | null {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

function extractModelQualifiers(text: string): Set<string> {
  const lower = text.toLowerCase();
  const found = new Set<string>();
  let remaining = lower;
  for (const q of MODEL_QUALIFIERS) {
    const re = new RegExp(`\\b${q.replace(' ', '\\s+')}\\b`, 'i');
    if (re.test(remaining)) {
      found.add(q);
      remaining = remaining.replace(re, ' ');
    }
  }
  return found;
}

/**
 * Instant, deterministic 4-eyes checks comparing title/subject, variant fields,
 * mandatory fields, and sibling products in the same model/family.
 */
export function runDeterministicPublishChecks(
  product: PublishReviewProductInput,
  siblings: SiblingProductSummary[] = [],
): { verdict: ReviewVerdict; issues: ReviewIssue[] } {
  const issues: ReviewIssue[] = [];
  const category = (product.category ?? '').trim().toLowerCase();
  const condition = (product.condition ?? 'new').trim().toLowerCase();
  const variantStorage = resolveProductStorage(product);
  const variantColor = resolveProductColor(product);
  const titleText = [product.title, product.subtitle].filter(Boolean).join(' ');

  // 1. Title/Subject vs Variant Storage Mismatch
  const titleStorageGb = extractStorageGb(titleText);
  const variantStorageGb = extractStorageGb(variantStorage);
  if (titleStorageGb !== null && variantStorageGb !== null && titleStorageGb !== variantStorageGb) {
    issues.push({
      severity: 'critical',
      field: 'storage',
      code: 'storage_mismatch',
      messageDe: `Speicher-Konflikt: Titel nennt ${formatStorageLabel(titleStorageGb)}, Variante hat ${formatStorageLabel(variantStorageGb)}.`,
    });
  }

  // 2. Title/Subject vs Variant Color Mismatch
  const titleColorFamily = detectColorFamily(titleText);
  const variantColorFamily = detectColorFamily(variantColor);
  if (titleColorFamily && variantColorFamily && titleColorFamily !== variantColorFamily) {
    issues.push({
      severity: 'critical',
      field: 'color',
      code: 'color_mismatch',
      messageDe: `Farb-Konflikt: Titel enthält eine andere Farbe als Variante (${variantColor}).`,
    });
  }

  // 3. Title vs Model Qualifier Mismatch (e.g. Pro Max vs Pro)
  if (product.model && product.title) {
    const titleQ = extractModelQualifiers(product.title);
    const modelQ = extractModelQualifiers(product.model);
    const diff = [...titleQ].filter((q) => !modelQ.has(q)).concat([...modelQ].filter((q) => !titleQ.has(q)));
    if (diff.length > 0 && (titleQ.size > 0 || modelQ.size > 0)) {
      issues.push({
        severity: 'critical',
        field: 'model',
        code: 'model_mismatch',
        messageDe: `Modell-Konflikt zwischen Titel ("${product.title}") und Modellfeld ("${product.model}").`,
      });
    }
  }

  // 4. Price Sanity & Sibling Consistency Checks
  const price = Number(product.price);
  if (!Number.isFinite(price) || price <= 0) {
    issues.push({
      severity: 'critical',
      field: 'price',
      code: 'price_invalid',
      messageDe: 'Ungültiger Preis (<= 0 €).',
    });
  } else {
    if (DEVICE_CATEGORIES.has(category) && price < 50) {
      issues.push({
        severity: 'critical',
        field: 'price',
        code: 'price_too_low',
        messageDe: `Preis (${price.toFixed(2)} €) ist für ${category} verdächtig niedrig — Tippfehler prüfen!`,
      });
    }

    const effectiveStorageGb = variantStorageGb ?? titleStorageGb;
    const sameConditionSiblings = siblings.filter(
      (s) => s.id !== product.id && s.condition.toLowerCase() === condition && Number.isFinite(s.price) && s.price > 0,
    );

    let flaggedPriceAnomaly = false;

    // 4a. Same model + same storage + same condition in different colors
    if (effectiveStorageGb !== null) {
      const sameStorageSiblings = sameConditionSiblings.filter(
        (s) => (extractStorageGb(s.storage) ?? extractStorageGb(s.title)) === effectiveStorageGb,
      );
      for (const sib of sameStorageSiblings) {
        const diffAbs = Math.abs(price - sib.price);
        const diffPct = diffAbs / Math.max(sib.price, 1);
        if (diffAbs >= 50 || diffPct > 0.12) {
          flaggedPriceAnomaly = true;
          issues.push({
            severity: 'critical',
            field: 'price',
            code: 'sibling_color_price_anomaly',
            messageDe: `Preis-Ausreißer vs. Geschwister-Farbe (${sib.color || sib.title}): ${price.toFixed(0)} € statt ${sib.price.toFixed(0)} € (${formatStorageLabel(effectiveStorageGb)}) — möglicher Tippfehler!`,
          });
          break;
        } else if (diffAbs >= 20 || diffPct > 0.05) {
          flaggedPriceAnomaly = true;
          issues.push({
            severity: 'warning',
            field: 'price',
            code: 'sibling_color_price_diff',
            messageDe: `Preis weicht von gleicher Speichervariante (${sib.color || 'andere Farbe'}) ab: ${price.toFixed(0)} € vs. ${sib.price.toFixed(0)} €.`,
          });
          break;
        }
      }

      // 4b. Higher storage priced <= lower storage (or lower storage >= higher storage)
      for (const sib of sameConditionSiblings) {
        const sibStorageGb = extractStorageGb(sib.storage) ?? extractStorageGb(sib.title);
        if (sibStorageGb === null || sibStorageGb === effectiveStorageGb) continue;
        if (effectiveStorageGb > sibStorageGb && price <= sib.price) {
          flaggedPriceAnomaly = true;
          issues.push({
            severity: 'critical',
            field: 'price',
            code: 'storage_price_inversion',
            messageDe: `Speicher-Preisinversion: ${formatStorageLabel(effectiveStorageGb)} (${price.toFixed(0)} €) ist nicht teurer als ${formatStorageLabel(sibStorageGb)} (${sib.price.toFixed(0)} €).`,
          });
          break;
        }
        if (effectiveStorageGb < sibStorageGb && price >= sib.price) {
          flaggedPriceAnomaly = true;
          issues.push({
            severity: 'critical',
            field: 'price',
            code: 'storage_price_inversion',
            messageDe: `Speicher-Preisinversion: ${formatStorageLabel(effectiveStorageGb)} (${price.toFixed(0)} €) ist nicht günstiger als ${formatStorageLabel(sibStorageGb)} (${sib.price.toFixed(0)} €).`,
          });
          break;
        }
      }
    }

    // 4c. >25% deviation from sibling median
    if (!flaggedPriceAnomaly && sameConditionSiblings.length > 0) {
      const med = median(sameConditionSiblings.map((s) => s.price));
      if (med && Math.abs(price - med) / med > 0.25) {
        issues.push({
          severity: 'critical',
          field: 'price',
          code: 'sibling_median_deviation',
          messageDe: `Preis (${price.toFixed(0)} €) weicht um >25% vom Modell-Median (${med.toFixed(0)} €) ab.`,
        });
      }
    }
  }

  // 5. Mandatory User-Field Completeness Checks
  const images = Array.isArray(product.images) ? product.images.filter(Boolean) : [];
  if (images.length === 0) {
    issues.push({
      severity: 'critical',
      field: 'images',
      code: 'images_missing',
      messageDe: 'Keine Produktfotos hinterlegt.',
    });
  } else if (product.hasRealProductPhotos === false) {
    issues.push({
      severity: 'warning',
      field: 'has_real_product_photos',
      code: 'original_photos_missing',
      messageDe: 'Keine Originalfotos markiert (Katalogfotos aktiv).',
    });
  }

  if (DEVICE_CATEGORIES.has(category) && condition !== 'used' && !product.gtin?.trim()) {
    issues.push({
      severity: 'warning',
      field: 'gtin',
      code: 'gtin_missing',
      messageDe: 'GTIN / EAN fehlt.',
    });
  }

  if (!Number.isFinite(product.stock) || product.stock <= 0) {
    issues.push({
      severity: 'warning',
      field: 'stock',
      code: 'stock_zero',
      messageDe: 'Bestand ist 0 (Produkt wäre nicht kaufbar).',
    });
  }

  if (condition !== 'new') {
    if (product.batteryHealth == null) {
      issues.push({
        severity: 'warning',
        field: 'battery_health',
        code: 'battery_health_missing',
        messageDe: 'Akkuzustand (%) fehlt für Gebraucht-/Open-Box-Gerät.',
      });
    }
    if (!product.conditionNote?.trim()) {
      issues.push({
        severity: 'warning',
        field: 'condition_note',
        code: 'condition_note_missing',
        messageDe: 'Zustandsbeschreibung fehlt für Gebraucht-/Open-Box-Gerät.',
      });
    }
  }

  return { verdict: highestVerdict(issues), issues };
}

/**
 * Strictly filters AI auto-fill suggestions so mandatory user fields
 * (price, stock, gtin, condition, hasRealProductPhotos, images, variants, title)
 * can NEVER be modified or invented by AI.
 */
export function sanitizeNonMandatoryAutoFill(
  product: PublishReviewProductInput,
  rawAutoFill: unknown,
): { patch: NonMandatoryAutoFill; fields: string[] } {
  if (!rawAutoFill || typeof rawAutoFill !== 'object' || Array.isArray(rawAutoFill)) {
    return { patch: {}, fields: [] };
  }
  const src = rawAutoFill as Record<string, unknown>;
  const patch: NonMandatoryAutoFill = {};
  const fields: string[] = [];

  if (
    (!product.description || product.description.trim().length < 20) &&
    typeof src.description === 'string' &&
    src.description.trim().length >= 20
  ) {
    patch.description = src.description.trim().slice(0, 2000);
    fields.push('description');
  }

  if (
    (!product.subtitle || !product.subtitle.trim()) &&
    typeof src.subtitle === 'string' &&
    src.subtitle.trim().length >= 5
  ) {
    patch.subtitle = src.subtitle.trim().slice(0, 180);
    fields.push('subtitle');
  }

  const existingBullets = Array.isArray(product.featureBullets)
    ? product.featureBullets.filter((b) => typeof b === 'string' && b.trim())
    : [];
  if (existingBullets.length === 0 && Array.isArray(src.featureBullets)) {
    const cleanBullets = src.featureBullets
      .filter((b): b is string => typeof b === 'string' && b.trim().length >= 4)
      .map((b) => b.trim().slice(0, 140))
      .slice(0, 6);
    if (cleanBullets.length > 0) {
      patch.featureBullets = cleanBullets;
      fields.push('featureBullets');
    }
  }

  if (src.specs && typeof src.specs === 'object' && !Array.isArray(src.specs)) {
    const existingSpecs = (product.specs && typeof product.specs === 'object' ? product.specs : {}) as Record<string, unknown>;
    const existingKeysLower = new Set(Object.keys(existingSpecs).map((k) => k.toLowerCase()));
    const FORBIDDEN_SPEC_KEYS = new Set(['price', 'preis', 'stock', 'bestand', 'gtin', 'ean', 'imei', 'serial', 'seriennummer', 'battery_health', 'akkuzustand', 'condition', 'zustand']);
    const addedSpecs: Record<string, string> = {};
    for (const [k, v] of Object.entries(src.specs as Record<string, unknown>)) {
      const cleanKey = k.trim().slice(0, 60);
      const cleanVal = typeof v === 'string' ? v.trim().slice(0, 160) : '';
      if (!cleanKey || !cleanVal) continue;
      if (existingKeysLower.has(cleanKey.toLowerCase())) continue;
      if (FORBIDDEN_SPEC_KEYS.has(cleanKey.toLowerCase())) continue;
      addedSpecs[cleanKey] = cleanVal;
      if (Object.keys(addedSpecs).length >= 6) break;
    }
    if (Object.keys(addedSpecs).length > 0) {
      patch.specs = addedSpecs;
      fields.push('specs');
    }
  }

  return { patch, fields };
}

type GeminiFetchFn = (url: string, init: RequestInit) => Promise<Response>;

export async function runGeminiFourEyesPass(
  product: PublishReviewProductInput,
  siblings: SiblingProductSummary[],
  deterministicIssues: ReviewIssue[],
  deps?: {
    resolveKey?: () => Promise<string>;
    fetchFn?: GeminiFetchFn;
    timeoutMs?: number;
  },
): Promise<{
  issues: ReviewIssue[];
  autoFillPatch: NonMandatoryAutoFill;
  aiAutoFilledFields: string[];
  geminiUsed: boolean;
  geminiSkippedReason?: string;
}> {
  const timeoutMs = deps?.timeoutMs ?? 12_000;
  try {
    const key = await (deps?.resolveKey ?? resolveGeminiKey)();
    const model = process.env.GEMINI_RESEARCH_MODEL?.trim() || 'gemini-3.8-flash';
    if (!/^gemini-[a-z0-9.-]+$/.test(model)) {
      throw new Error('gemini_model_invalid');
    }

    const thinkingConfig = /^gemini-3[.-]/.test(model)
      ? { thinkingLevel: 'LOW' }
      : /^gemini-2\.5[.-]/.test(model)
        ? { thinkingBudget: 512 }
        : undefined;

    const systemPrompt = [
      'Du bist der 4-Augen-Qualitätsprüfer für Apfel Park (Smartphone- & Elektronik-Shop in Hamburg).',
      'Prüfe das Produkt vor der Veröffentlichung auf Plausibilität (Titel vs. Speicher/Farbe/Modell, Preis vs. Geschwistervarianten, fehlende wichtige Hinweise).',
      'Antworte ausschließlich als JSON-Objekt mit genau diesem Schema:',
      '{"verdict":"ok"|"warnings"|"critical","issues":[{"severity":"warning"|"critical","field":"string","messageDe":"kurzer deutscher Satz"}],"autoFill":{"description"?:string,"subtitle"?:string,"featureBullets"?:string[],"specs"?:Record<string,string>}}',
      'STRENGE REGEL: Erfinde oder ändere NIEMALS Pflichtfelder des Benutzers (price, stock, gtin, condition, hasRealProductPhotos, images, variants, title). Fülle autoFill NUR für offensichtlich fehlende, allgemeine Produktbeschreibungen/Highlights/technische Basisdaten aus.',
      'Halte issues kurz (max. 4 Punkte) und wiederhole nicht exakt die bereits gefundenen deterministischen Probleme.',
    ].join('\n');

    const payload = {
      product: {
        title: product.title,
        subtitle: product.subtitle ?? null,
        descriptionLength: (product.description ?? '').trim().length,
        brand: product.brand ?? null,
        model: product.model ?? null,
        category: product.category ?? null,
        condition: product.condition ?? 'new',
        price: product.price,
        stock: product.stock,
        color: resolveProductColor(product),
        storage: resolveProductStorage(product),
        gtinPresent: Boolean(product.gtin?.trim()),
        hasRealProductPhotos: Boolean(product.hasRealProductPhotos),
        imageCount: product.images?.length ?? 0,
        featureBulletCount: product.featureBullets?.length ?? 0,
        existingSpecKeys: Object.keys(product.specs ?? {}),
      },
      siblings: siblings.slice(0, 12).map((s) => ({
        title: s.title,
        condition: s.condition,
        color: s.color,
        storage: s.storage,
        price: s.price,
      })),
      deterministicIssues: deterministicIssues.map((i) => i.messageDe),
    };

    const fetcher = deps?.fetchFn ?? fetch;
    const response = await fetcher(
      `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`,
      {
        method: 'POST',
        redirect: 'error',
        signal: AbortSignal.timeout(timeoutMs),
        headers: {
          'Content-Type': 'application/json',
          'x-goog-api-key': key,
        },
        body: JSON.stringify({
          systemInstruction: { parts: [{ text: systemPrompt }] },
          contents: [{ role: 'user', parts: [{ text: JSON.stringify(payload) }] }],
          generationConfig: {
            temperature: 0,
            maxOutputTokens: 1200,
            responseMimeType: 'application/json',
            ...(thinkingConfig ? { thinkingConfig } : {}),
          },
        }),
      },
    );

    if (!response.ok) {
      throw new Error(`gemini_http_${response.status}`);
    }

    const body = (await response.json()) as {
      candidates?: Array<{
        content?: { parts?: Array<{ text?: string; thought?: boolean }> };
      }>;
    };
    const text =
      body.candidates?.[0]?.content?.parts
        ?.filter((p) => !p.thought)
        .map((p) => p.text ?? '')
        .join('') ?? '';

    const parsed = JSON.parse(text) as {
      issues?: Array<{ severity?: string; field?: string; messageDe?: string }>;
      autoFill?: unknown;
    };

    const aiIssues: ReviewIssue[] = Array.isArray(parsed.issues)
      ? parsed.issues
          .filter((i) => i && typeof i.messageDe === 'string' && i.messageDe.trim())
          .slice(0, 4)
          .map((i) => ({
            severity: i.severity === 'critical' ? 'critical' : 'warning',
            field: typeof i.field === 'string' && i.field.trim() ? i.field.trim().slice(0, 40) : 'general',
            code: 'ai_review_finding',
            messageDe: i.messageDe!.trim().slice(0, 220),
          }))
      : [];

    const { patch, fields } = sanitizeNonMandatoryAutoFill(product, parsed.autoFill);
    return {
      issues: aiIssues,
      autoFillPatch: patch,
      aiAutoFilledFields: fields,
      geminiUsed: true,
    };
  } catch (error) {
    const reason = error instanceof Error ? error.message : 'gemini_unavailable';
    return {
      issues: [
        {
          severity: 'warning',
          field: 'ai',
          code: 'gemini_skipped',
          messageDe: 'KI-Detailprüfung übersprungen — manuell prüfen.',
        },
      ],
      autoFillPatch: {},
      aiAutoFilledFields: [],
      geminiUsed: false,
      geminiSkippedReason: reason,
    };
  }
}

export async function reviewProductForPublication(
  productId: string,
  options?: {
    skipGemini?: boolean;
    persistAutoFill?: boolean;
    resolveKey?: () => Promise<string>;
    fetchFn?: GeminiFetchFn;
  },
): Promise<{
  product: PublishReviewProductInput;
  review: PublishAiReviewResult;
}> {
  const row = (
    await query(
      `SELECT id, title, subtitle, description, brand, model, category, condition,
              price, compare_at_price, stock, gtin, battery_health, condition_note,
              has_real_product_photos, images, feature_bullets, specs, variants, import_metadata
         FROM products
        WHERE id = $1`,
      [productId],
    )
  ).rows[0] as Record<string, unknown> | undefined;

  if (!row) {
    throw new Error('product_not_found');
  }

  const variants = Array.isArray(row.variants)
    ? (row.variants as PublishReviewProductInput['variants'])
    : [];

  const product: PublishReviewProductInput = {
    id: String(row.id),
    title: String(row.title ?? ''),
    subtitle: typeof row.subtitle === 'string' ? row.subtitle : null,
    description: typeof row.description === 'string' ? row.description : null,
    brand: typeof row.brand === 'string' ? row.brand : null,
    model: typeof row.model === 'string' ? row.model : null,
    category: typeof row.category === 'string' ? row.category : null,
    condition: typeof row.condition === 'string' ? row.condition : 'new',
    price: Number(row.price ?? 0),
    compareAtPrice: row.compare_at_price != null ? Number(row.compare_at_price) : null,
    stock: Number(row.stock ?? 0),
    gtin: typeof row.gtin === 'string' ? row.gtin : null,
    batteryHealth: row.battery_health != null ? Number(row.battery_health) : null,
    conditionNote: typeof row.condition_note === 'string' ? row.condition_note : null,
    hasRealProductPhotos:
      typeof row.has_real_product_photos === 'boolean' ? row.has_real_product_photos : null,
    images: Array.isArray(row.images) ? (row.images as string[]) : [],
    featureBullets: Array.isArray(row.feature_bullets) ? (row.feature_bullets as string[]) : [],
    specs:
      row.specs && typeof row.specs === 'object' && !Array.isArray(row.specs)
        ? (row.specs as Record<string, unknown>)
        : {},
    variants,
  };

  // Query sibling products in the same family or matching normalized brand + model
  const siblingRows = (
    await query(
      `SELECT DISTINCT p.id, p.title, p.brand, p.model, p.condition, p.price, p.is_active,
              p.variants, p.specs, m.option_values
         FROM products p
         LEFT JOIN product_family_members m ON m.product_id = p.id
        WHERE p.id <> $1
          AND p.import_metadata->>'catalogDeletedAt' IS NULL
          AND (
            m.family_id IN (SELECT family_id FROM product_family_members WHERE product_id = $1)
            OR (
              $2::text IS NOT NULL AND $3::text IS NOT NULL
              AND lower(coalesce(p.brand, '')) = lower($2)
              AND lower(coalesce(p.model, '')) = lower($3)
            )
          )
        ORDER BY p.is_active DESC, p.price ASC
        LIMIT 25`,
      [productId, product.brand?.trim() || null, product.model?.trim() || null],
    )
  ).rows as Array<Record<string, unknown>>;

  const siblings: SiblingProductSummary[] = siblingRows.map((s) => {
    const opt = (s.option_values && typeof s.option_values === 'object' ? s.option_values : {}) as Record<string, unknown>;
    const sibVariants = Array.isArray(s.variants) ? (s.variants as Array<Record<string, unknown>>) : [];
    const sibSpecs = (s.specs && typeof s.specs === 'object' ? s.specs : {}) as Record<string, unknown>;
    const storage =
      (typeof opt.storage === 'string' && opt.storage !== 'unspecified' ? opt.storage : null) ||
      (typeof sibVariants[0]?.storage === 'string' ? sibVariants[0].storage : null) ||
      (typeof sibSpecs.Speicher === 'string' ? sibSpecs.Speicher : null) ||
      null;
    const color =
      (typeof opt.color === 'string' && opt.color !== 'unspecified' ? opt.color : null) ||
      (typeof sibVariants[0]?.color === 'string' ? sibVariants[0].color : null) ||
      (typeof sibSpecs.Farbe === 'string' ? sibSpecs.Farbe : null) ||
      null;
    return {
      id: String(s.id),
      title: String(s.title ?? ''),
      brand: typeof s.brand === 'string' ? s.brand : null,
      model: typeof s.model === 'string' ? s.model : null,
      condition: String(s.condition ?? 'new'),
      price: Number(s.price ?? 0),
      storage,
      color,
      isActive: Boolean(s.is_active),
    };
  });

  const det = runDeterministicPublishChecks(product, siblings);

  let aiIssues: ReviewIssue[] = [];
  let autoFillPatch: NonMandatoryAutoFill = {};
  let aiAutoFilledFields: string[] = [];
  let geminiUsed = false;
  let geminiSkippedReason: string | undefined;

  if (!options?.skipGemini) {
    const gemini = await runGeminiFourEyesPass(product, siblings, det.issues, {
      resolveKey: options?.resolveKey,
      fetchFn: options?.fetchFn,
    });
    aiIssues = gemini.issues;
    autoFillPatch = gemini.autoFillPatch;
    aiAutoFilledFields = gemini.aiAutoFilledFields;
    geminiUsed = gemini.geminiUsed;
    geminiSkippedReason = gemini.geminiSkippedReason;
  }

  // Persist non-mandatory auto-fills ONLY (never touches price/stock/gtin/condition/images)
  if ((options?.persistAutoFill ?? true) && aiAutoFilledFields.length > 0) {
    const mergedSpecs = autoFillPatch.specs
      ? { ...(product.specs ?? {}), ...autoFillPatch.specs }
      : null;
    await query(
      `UPDATE products
          SET description = COALESCE($2, description),
              subtitle = COALESCE($3, subtitle),
              feature_bullets = COALESCE($4::text[], feature_bullets),
              specs = COALESCE($5::jsonb, specs),
              updated_at = now()
        WHERE id = $1`,
      [
        productId,
        autoFillPatch.description ?? null,
        autoFillPatch.subtitle ?? null,
        autoFillPatch.featureBullets ?? null,
        mergedSpecs ? JSON.stringify(mergedSpecs) : null,
      ],
    );
  }

  const allIssues = [...det.issues, ...aiIssues];
  return {
    product,
    review: {
      verdict: highestVerdict(allIssues),
      issues: allIssues,
      aiAutoFilledFields,
      autoFillPatch,
      geminiUsed,
      geminiSkippedReason,
    },
  };
}
