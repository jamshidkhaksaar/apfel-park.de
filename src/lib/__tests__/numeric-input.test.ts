import { describe, expect, it } from 'vitest';
import {
  formatEuroInput,
  parseFlexibleCents,
  parseFlexibleEuroAmount,
  parsePositiveIntInput,
  shouldBlockNumberWheel,
} from '@/lib/numeric-input';

describe('parseFlexibleEuroAmount & numeric-input helpers', () => {
  it('parses German and English decimal formats without stripping decimal dots', () => {
    expect(parseFlexibleEuroAmount('125')).toBe(125);
    expect(parseFlexibleEuroAmount('1019.90')).toBe(1019.9);
    expect(parseFlexibleEuroAmount('1019,90')).toBe(1019.9);
    expect(parseFlexibleEuroAmount('1.019,90')).toBe(1019.9);
    expect(parseFlexibleEuroAmount('1,019.90')).toBe(1019.9);
    expect(parseFlexibleEuroAmount('1.299')).toBe(1299);
    expect(parseFlexibleEuroAmount('0.50')).toBe(0.5);
    expect(parseFlexibleEuroAmount('€ 1.249,50')).toBe(1249.5);
    expect(parseFlexibleEuroAmount('')).toBeNull();
    expect(parseFlexibleEuroAmount('   ')).toBeNull();
    expect(parseFlexibleEuroAmount('abc')).toBeNull();
    expect(parseFlexibleEuroAmount('12.34.56')).toBeNull();
  });

  it('supports natural 3-digit & 4-digit quotation price typing into cents without .toFixed(2) corruption', () => {
    // Simulates keystroke progression: "1" -> "12" -> "125" -> "125,5" -> "125,50"
    expect(parseFlexibleCents('1')).toBe(100);
    expect(parseFlexibleCents('12')).toBe(1200);
    expect(parseFlexibleCents('125')).toBe(12500);
    expect(parseFlexibleCents('125,5')).toBe(12550);
    expect(parseFlexibleCents('125,50')).toBe(12550);
    expect(parseFlexibleCents('1299.50')).toBe(129950);
    expect(parseFlexibleCents('')).toBeNull();
  });

  it('formats euro values cleanly for de and en locales', () => {
    expect(formatEuroInput(125, 'de', true)).toBe('125,00');
    expect(formatEuroInput(125, 'en', true)).toBe('125.00');
    expect(formatEuroInput(1199, 'de', false)).toBe('1199');
    expect(formatEuroInput(1199.5, 'de', false)).toBe('1199,5');
  });

  it('parses integer quantities cleanly and allows empty draft states', () => {
    expect(parsePositiveIntInput('', 1, 100)).toBeNull();
    expect(parsePositiveIntInput('0', 1, 100)).toBeNull();
    expect(parsePositiveIntInput('1', 1, 100)).toBe(1);
    expect(parsePositiveIntInput('25', 1, 100)).toBe(25);
    expect(parsePositiveIntInput('101', 1, 100)).toBeNull();
  });

  it('blocks mouse-wheel mutation on focused number inputs only', () => {
    const numberInput = { tagName: 'INPUT', type: 'number' };
    const textInput = { tagName: 'INPUT', type: 'text' };
    const div = { tagName: 'DIV' };
    expect(shouldBlockNumberWheel(numberInput, numberInput)).toBe(true);
    expect(shouldBlockNumberWheel(numberInput, div)).toBe(true);
    expect(shouldBlockNumberWheel(textInput, textInput)).toBe(false);
    expect(shouldBlockNumberWheel(null, numberInput)).toBe(false);
  });
});
