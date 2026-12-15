"use client";

import { useState } from "react";

import { formatEuroInput, parseFlexibleEuroAmount } from "@/lib/numeric-input";

export function BufferedDecimalInput({
  id,
  value,
  onChange,
  locale = "de",
  fixedDecimals = true,
  min = 0,
  max = 1000000,
  allowEmpty = false,
  className,
  placeholder,
  disabled,
  ariaLabel,
}: {
  id?: string;
  value: number;
  onChange: (next: number) => void;
  locale?: "de" | "en";
  fixedDecimals?: boolean;
  min?: number;
  max?: number;
  allowEmpty?: boolean;
  className?: string;
  placeholder?: string;
  disabled?: boolean;
  ariaLabel?: string;
}) {
  const formatted =
    allowEmpty && value === 0 ? "" : formatEuroInput(value, locale, fixedDecimals);
  const [draft, setDraft] = useState<string | null>(null);
  const displayValue = draft ?? formatted;

  return (
    <input
      id={id}
      type="text"
      inputMode="decimal"
      autoComplete="off"
      disabled={disabled}
      placeholder={placeholder}
      aria-label={ariaLabel}
      className={className}
      value={displayValue}
      onFocus={() => {
        setDraft(formatted);
      }}
      onChange={(event) => {
        const nextRaw = event.target.value.replace(/[^0-9.,\s]/g, "");
        setDraft(nextRaw);
        if (!nextRaw.trim()) {
          if (min <= 0) onChange(0);
          return;
        }
        const parsed = parseFlexibleEuroAmount(nextRaw);
        if (parsed !== null && parsed >= min && parsed <= max) {
          onChange(parsed);
        }
      }}
      onBlur={() => {
        const current = draft ?? formatted;
        const parsed = parseFlexibleEuroAmount(current);
        if (parsed === null) {
          const fallback = Math.max(min, Number.isFinite(value) ? value : min);
          onChange(fallback);
        } else {
          const clamped = Math.min(max, Math.max(min, parsed));
          onChange(clamped);
        }
        setDraft(null);
      }}
    />
  );
}

export function BufferedIntInput({
  id,
  value,
  onChange,
  min = 0,
  max = 9999,
  className,
  placeholder,
  disabled,
  ariaLabel,
}: {
  id?: string;
  value: number;
  onChange: (next: number) => void;
  min?: number;
  max?: number;
  className?: string;
  placeholder?: string;
  disabled?: boolean;
  ariaLabel?: string;
}) {
  const formatted = String(value);
  const [draft, setDraft] = useState<string | null>(null);
  const displayValue = draft ?? formatted;

  return (
    <input
      id={id}
      type="text"
      inputMode="numeric"
      autoComplete="off"
      disabled={disabled}
      placeholder={placeholder}
      aria-label={ariaLabel}
      className={className}
      value={displayValue}
      onFocus={() => {
        setDraft(formatted);
      }}
      onChange={(event) => {
        const digits = event.target.value.replace(/[^0-9]/g, "").slice(0, 6);
        setDraft(digits);
        if (!digits) return;
        const parsed = Number.parseInt(digits, 10);
        if (Number.isSafeInteger(parsed) && parsed >= min && parsed <= max) {
          onChange(parsed);
        }
      }}
      onBlur={() => {
        const current = draft ?? formatted;
        if (!current) {
          const fallback = Math.min(max, Math.max(min, value));
          onChange(fallback);
        } else {
          const parsed = Number.parseInt(current, 10);
          const clamped = Number.isSafeInteger(parsed)
            ? Math.min(max, Math.max(min, parsed))
            : min;
          onChange(clamped);
        }
        setDraft(null);
      }}
    />
  );
}
