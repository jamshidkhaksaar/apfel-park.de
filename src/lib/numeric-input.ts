/**
 * Safe, locale-tolerant parsing and formatting helpers for EUR prices and
 * integer quantities across all storefront and admin forms.
 */

const STRIP_RE = /[\s€\u00A0\u202F]/g;

/**
 * Parse a user-entered EUR amount in either German or English notation.
 *
 * Examples:
 * - "125"        -> 125
 * - "1019.90"    -> 1019.9   (never misread as 101990 in DE locale)
 * - "1019,90"    -> 1019.9
 * - "1.019,90"   -> 1019.9
 * - "1,019.90"   -> 1019.9
 * - "1.299"      -> 1299     (German thousands separator)
 * - "0.50"       -> 0.5
 * - ""           -> null
 */
export function parseFlexibleEuroAmount(raw: string): number | null {
  if (typeof raw !== "string") return null;
  const cleaned = raw.replace(STRIP_RE, "").trim();
  if (!cleaned) return null;
  if (!/^[0-9.,]+$/.test(cleaned)) return null;

  const dotCount = (cleaned.match(/\./g) ?? []).length;
  const commaCount = (cleaned.match(/,/g) ?? []).length;

  let normalized: string;

  if (dotCount > 0 && commaCount > 0) {
    const lastDot = cleaned.lastIndexOf(".");
    const lastComma = cleaned.lastIndexOf(",");
    if (lastComma > lastDot) {
      // German format: 1.019,90
      if (commaCount > 1) return null;
      const [intPart, decPart] = cleaned.split(",");
      if (!/^\d{1,3}(\.\d{3})*$/.test(intPart) && !/^\d+$/.test(intPart.replace(/\./g, ""))) {
        return null;
      }
      normalized = `${intPart.replace(/\./g, "")}.${decPart}`;
    } else {
      // English format: 1,019.90
      if (dotCount > 1) return null;
      const [intPart, decPart] = cleaned.split(".");
      if (!/^\d{1,3}(,\d{3})*$/.test(intPart) && !/^\d+$/.test(intPart.replace(/,/g, ""))) {
        return null;
      }
      normalized = `${intPart.replace(/,/g, "")}.${decPart}`;
    }
  } else if (commaCount > 0) {
    if (commaCount === 1) {
      normalized = cleaned.replace(",", ".");
    } else if (/^\d{1,3}(,\d{3})+$/.test(cleaned)) {
      normalized = cleaned.replace(/,/g, "");
    } else {
      return null;
    }
  } else if (dotCount > 0) {
    if (dotCount === 1) {
      const [intPart, fracPart] = cleaned.split(".");
      // Treat 1.299 (non-zero 1-3 digit prefix + exactly 3 trailing digits) as German thousands,
      // while 1019.90 / 1019.5 / 0.125 / 12.3456 are always decimal.
      if (/^[1-9]\d{0,2}$/.test(intPart) && /^\d{3}$/.test(fracPart)) {
        normalized = `${intPart}${fracPart}`;
      } else {
        normalized = cleaned;
      }
    } else if (/^\d{1,3}(\.\d{3})+$/.test(cleaned)) {
      normalized = cleaned.replace(/\./g, "");
    } else {
      return null;
    }
  } else {
    normalized = cleaned;
  }

  if (normalized === "." || normalized === "") return null;
  const value = Number(normalized);
  if (!Number.isFinite(value) || value < 0) return null;
  return Math.round(value * 100) / 100;
}

export function parseFlexibleCents(raw: string): number | null {
  const euros = parseFlexibleEuroAmount(raw);
  if (euros === null) return null;
  return Math.round(euros * 100);
}

export function formatEuroInput(
  value: number,
  locale: "de" | "en" = "de",
  fixedDecimals = true,
): string {
  if (!Number.isFinite(value)) return "";
  const rounded = Math.round(value * 100) / 100;
  const raw = fixedDecimals
    ? rounded.toFixed(2)
    : Number.isInteger(rounded)
      ? String(rounded)
      : rounded.toFixed(2).replace(/0$/, "");
  return locale === "de" ? raw.replace(".", ",") : raw;
}

export function parsePositiveIntInput(
  raw: string,
  min = 1,
  max = 9999,
): number | null {
  const cleaned = raw.trim();
  if (!/^\d+$/.test(cleaned)) return null;
  const parsed = Number.parseInt(cleaned, 10);
  if (!Number.isSafeInteger(parsed) || parsed < min || parsed > max) return null;
  return parsed;
}

/**
 * Returns true if a wheel event could accidentally mutate a focused
 * <input type="number"> element.
 */
export function shouldBlockNumberWheel(
  activeElement: { tagName?: string; type?: string } | null | undefined,
  target?: { tagName?: string; type?: string } | null,
): boolean {
  const isNumberInput = (el: { tagName?: string; type?: string } | null | undefined) =>
    Boolean(el && el.tagName?.toUpperCase() === "INPUT" && el.type?.toLowerCase() === "number");
  if (!isNumberInput(activeElement)) return false;
  if (!target) return true;
  return activeElement === target || isNumberInput(activeElement);
}
