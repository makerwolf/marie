import { describe, expect, it } from 'vitest';
import { canonical, normaliseAddress, normaliseCompactId, normaliseIdentifier, normaliseText, parseAmountText, parseDateText } from './normalise.js';

describe('text normalisation', () => {
  it('ignores case and whitespace in names', () => {
    expect(normaliseText('  Probe   Handel\nGmbH ')).toBe('probe handel gmbh');
    expect(canonical('supplierName', 'PROBE HANDEL GMBH')).toBe(canonical('supplierName', 'Probe Handel GmbH'));
  });
  it('treats commas and line breaks in addresses as spaces', () => {
    expect(normaliseAddress('Testgasse 1,\n1000 Musterhausen')).toBe('testgasse 1 1000 musterhausen');
  });
  it('removes spaces and upper-cases identifiers', () => {
    expect(normaliseIdentifier('re 2026-001')).toBe('RE2026-001');
    expect(normaliseCompactId('at u 1234.5675')).toBe('ATU12345675');
    expect(canonical('iban', 'AT61 1904 3002 3457 3201')).toBe('AT611904300234573201');
  });
});

describe('canonical values', () => {
  it('keeps null as null and amounts as integers', () => {
    expect(canonical('gross', null)).toBeNull();
    expect(canonical('gross', 12000)).toBe('12000');
  });
  it('compares tax breakdowns as sets', () => {
    const a = canonical('taxBreakdown', [
      { rateBp: 2000, base: 100, tax: 20 },
      { rateBp: 1000, base: 50, tax: 5 },
    ]);
    const b = canonical('taxBreakdown', [
      { rateBp: 1000, base: 50, tax: 5 },
      { rateBp: 2000, base: 100, tax: 20 },
    ]);
    expect(a).toBe(b);
    expect(canonical('taxBreakdown', [{ rateBp: 2000, base: 100, tax: 21 }])).not.toBe(canonical('taxBreakdown', [{ rateBp: 2000, base: 100, tax: 20 }]));
  });
  it('ignores line descriptions', () => {
    const line = { description: 'a', amount: 5, rateBp: 0, basis: 'net' as const };
    expect(canonical('lines', [line])).toBe(canonical('lines', [{ ...line, description: 'b' }]));
  });
});

describe('parseAmountText', () => {
  it.each([
    ['1.234,56', 123456],
    ['1,234.56', 123456],
    ['1234.56', 123456],
    ['12,5', 1250],
    ['12', 1200],
    ['1.234', 123400],
    ['1,234,567', 123456700],
    ['-12,00', -1200],
    ['12,00-', -1200],
    ['(12.00)', -1200],
    ['€ 99,90', 9990],
    ['$12.00', 1200],
  ])('%s', (text, minor) => {
    expect(parseAmountText(text)).toBe(minor);
  });
  it('returns null without a number', () => {
    expect(parseAmountText('abc')).toBeNull();
  });
});

describe('parseDateText', () => {
  it.each([
    ['15.03.2026', '2026-03-15'],
    ['5.3.2026', '2026-03-05'],
    ['15/03/2026', '2026-03-15'],
    ['2026-03-15', '2026-03-15'],
    ['Datum: 15.03.26', '2026-03-15'],
  ])('%s', (text, iso) => {
    expect(parseDateText(text)).toBe(iso);
  });
  it('rejects impossible dates', () => {
    expect(parseDateText('31.02.2026')).toBeNull();
    expect(parseDateText('no date')).toBeNull();
  });
});
