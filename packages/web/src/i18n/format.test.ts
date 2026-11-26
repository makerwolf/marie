import { describe, expect, it } from 'vitest';
import { formatAmount, formatBasisPoints, formatDate, formatDateTime, formatMoney, minorToDecimalString, todayIso } from './format';

const NBSP = ' ';

describe('amounts', () => {
  it('de-AT: 1.234,56 € with the symbol after the number', () => {
    expect(formatMoney(123_456, 'EUR', 'de-AT')).toBe(`1.234,56${NBSP}€`);
    expect(formatMoney(5, 'EUR', 'de-AT')).toBe(`0,05${NBSP}€`);
    expect(formatMoney(0, 'EUR', 'de-AT')).toBe(`0,00${NBSP}€`);
    expect(formatMoney(-123_456, 'EUR', 'de-AT')).toBe(`-1.234,56${NBSP}€`);
  });

  it('en: €1,234.56 with the symbol before the number', () => {
    expect(formatMoney(123_456, 'EUR', 'en')).toBe('€1,234.56');
    expect(formatMoney(-123_456, 'EUR', 'en')).toBe('-€1,234.56');
    expect(formatMoney(5, 'EUR', 'en')).toBe('€0.05');
  });

  it('groups four-digit numbers like larger ones, so that a column of amounts lines up', () => {
    expect(formatAmount(123_450, 'EUR', 'de-AT')).toBe('1.234,50');
    expect(formatAmount(12_345_000, 'EUR', 'de-AT')).toBe('123.450,00');
    expect(formatAmount(123_450, 'EUR', 'en')).toBe('1,234.50');
  });

  it('is exact for amounts that a floating-point division would round', () => {
    // 9_007_199_254_740_991 cents is the largest safe integer.
    expect(formatAmount(9_007_199_254_740_991, 'EUR', 'de-AT')).toBe('90.071.992.547.409,91');
    expect(minorToDecimalString(1_005, 2)).toBe('10.05');
    expect(minorToDecimalString(-1, 2)).toBe('-0.01');
  });

  it('knows currencies without decimals and other symbols', () => {
    expect(formatAmount(1234, 'JPY', 'en')).toBe('1,234');
    expect(formatMoney(100_000, 'USD', 'en')).toBe('$1,000.00');
    expect(formatMoney(100_000, 'CHF', 'de-AT')).toMatch(/^1\.000,00 CHF$/u);
  });

  it('shows basis points as a percentage', () => {
    expect(formatBasisPoints(2000, 'de-AT')).toBe(`20${NBSP}%`);
    expect(formatBasisPoints(550, 'de-AT')).toBe(`5,5${NBSP}%`);
    expect(formatBasisPoints(1300, 'en')).toBe('13%');
  });
});

describe('dates', () => {
  it('a calendar date is the same day in every time zone', () => {
    expect(formatDate('2026-11-26', 'de-AT', 'short')).toBe('26.11.2026');
    expect(formatDate('2026-11-26', 'de-AT')).toBe('26.11.2026');
    expect(formatDate('2026-11-26', 'en')).toBe('26 Nov 2026');
    expect(formatDate('2026-03-01', 'de-AT', 'long')).toBe('1. März 2026');
    expect(formatDate('2026-03-01', 'en', 'long')).toBe('1 March 2026');
  });

  it('leaves what is not a date as it is', () => {
    expect(formatDate('soon', 'en')).toBe('soon');
    expect(formatDateTime('soon', 'en')).toBe('soon');
  });

  it('a moment is shown in the viewer’s zone', () => {
    expect(formatDateTime('2026-11-26T12:30:00Z', 'de-AT')).toMatch(/^26\.11\.2026,? \d{1,2}:\d{2}$/u);
  });

  it('todayIso uses the local calendar day', () => {
    expect(todayIso(new Date(2026, 0, 5, 23, 59))).toBe('2026-01-05');
  });
});
