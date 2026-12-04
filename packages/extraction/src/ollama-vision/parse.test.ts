import { describe, expect, it } from 'vitest';
import { ibanChecksumValid, normaliseCurrency, normaliseIban, normaliseVatId, parseAmount, parseDate, parseRateBp, vatIdShapeValid } from './parse.js';

describe('parseAmount', () => {
  const table: [string, number | null][] = [
    ['43,04', 4304],
    ['43.04', 4304],
    ['1.234,56', 123456],
    ['1,234.56', 123456],
    ['1 234,56', 123456],
    ['1 234,56', 123456],
    ["1'234.56", 123456],
    ['12.345.678,90', 1234567890],
    ['1.234', 123400], // three digits after the only mark: thousands
    ['1,234', 123400],
    ['12,5', 1250],
    ['12', 1200],
    ['0,05', 5],
    ['-12,00', -1200],
    ['−12,00', -1200], // Unicode minus
    ['12,00-', -1200], // trailing minus
    ['(12.00)', -1200],
    ['12,00 CR', -1200],
    ['-12,00-', 1200], // double negative is not "more negative"
    ['€ 1.299,99', 129999],
    ['1.299,99 €', 129999],
    ['EUR 1299.99', 129999],
    ['Euro 12,00', 1200],
    ['EURO 12,00', 1200],
    ['12,00 Euro', 1200],
    ['$1,299.99', 129999],
    ['US$ 12.00', 1200],
    ['SFr. 12.00', 1200],
    ['USD 12.00', 1200],
    ['-0,00', 0],
    ['0,125', null], // 3 decimals
    ['1,2345', null],
    ['1,234.567', null],
    ['1.23.456', null],
    ['12,34,56', null],
    ['1 23,45', null],
    ['', null],
    ['abc', null],
    ['12 EUR 30', null],
    ['1,00 x 5', null],
    ['--5', null],
  ];
  for (const [input, expected] of table) {
    it(`${JSON.stringify(input)} -> ${expected}`, () => {
      expect(parseAmount(input)).toBe(expected);
    });
  }
});

describe('parseDate', () => {
  const table: [string, string | null][] = [
    ['2026-07-21', '2026-07-21'],
    ['21.07.2026', '2026-07-21'],
    ['21.7.26', '2026-07-21'],
    ['1.1.2026', '2026-01-01'],
    ['21/07/2026', '2026-07-21'],
    ['03/04/2026', '2026-04-03'], // day first
    ['2026/07/21', '2026-07-21'],
    ['Datum: 21.07.2026 10:48', '2026-07-21'],
    ['21. Juli 2026', '2026-07-21'],
    ['21 Jul 2026', '2026-07-21'],
    ['3. März 2026', '2026-03-03'],
    ['März 3, 2026', '2026-03-03'],
    ['MÄRZ 3, 2026', '2026-03-03'],
    ['15. Jänner 2026', '2026-01-15'],
    ['15. Jän. 2026', '2026-01-15'],
    ['Jänner 15, 2026', '2026-01-15'],
    ['3. Maerz 2026', '2026-03-03'],
    ['1. Sept. 2026', '2026-09-01'],
    ['July 21, 2026', '2026-07-21'],
    ['Jul 1st, 2026', '2026-07-01'],
    ['21-Jul-2026', '2026-07-21'],
    ['29.02.2024', '2024-02-29'],
    ['29.02.2026', null], // not a leap year
    ['31.04.2026', null],
    ['32.01.2026', null],
    ['13/13/2026', null],
    ['21.07.1999', null], // outside the plausible range
    ['soon', null],
    ['', null],
  ];
  for (const [input, expected] of table) {
    it(`${JSON.stringify(input)} -> ${expected}`, () => {
      expect(parseDate(input)).toBe(expected);
    });
  }
});

describe('parseRateBp', () => {
  it.each([
    ['20 %', 2000],
    ['20%', 2000],
    ['20,0 %', 2000],
    ['7.5 %', 750],
    ['10', 1000],
    ['0 %', 0],
    ['USt 19 %', 1900],
    ['19 Prozent', 1900],
    ['MwSt. 5,5%', 550],
  ])('%s -> %i', (input, bp) => expect(parseRateBp(input)).toBe(bp));
  it.each(['', 'none', '120 %'])('%j -> null', (input) => expect(parseRateBp(input)).toBeNull());
});

describe('IBAN', () => {
  it('validates the checksum', () => {
    expect(ibanChecksumValid('AT611904300234573201')).toBe(true);
    expect(ibanChecksumValid('DE89370400440532013000')).toBe(true);
    expect(ibanChecksumValid('AT611904300234573202')).toBe(false);
    expect(ibanChecksumValid('XX')).toBe(false);
  });
  it('normalises spacing, case and labels', () => {
    expect(normaliseIban('at61 1904 3002 3457 3201')).toBe('AT611904300234573201');
    expect(normaliseIban('IBAN: AT61 1904 3002 3457 3201')).toBe('AT611904300234573201');
    expect(normaliseIban('not an iban')).toBeNull();
  });
  it('keeps an IBAN with a bad checksum (the checksum is a confidence signal, not a filter)', () => {
    expect(normaliseIban('AT611904300234573202')).toBe('AT611904300234573202');
  });
});

describe('VAT ID', () => {
  it.each([
    ['UID: ATU71430908', 'ATU71430908'],
    ['USt-IdNr. DE 123 456 789', 'DE123456789'],
    ['VAT ID: GB 123.456.789', 'GB123456789'],
    ['atu71430908', 'ATU71430908'],
  ])('%s -> %s', (input, expected) => expect(normaliseVatId(input)).toBe(expected));
  it('checks the shape', () => {
    expect(vatIdShapeValid('ATU71430908')).toBe(true);
    expect(vatIdShapeValid('ATU7143090')).toBe(false);
    expect(vatIdShapeValid('DE123456789')).toBe(true);
    expect(vatIdShapeValid('DE12345')).toBe(false);
    expect(vatIdShapeValid('FR12345678901')).toBe(true);
    expect(vatIdShapeValid('12345')).toBe(false);
  });
});

describe('currency', () => {
  it.each([
    ['EUR', 'EUR'],
    ['eur', 'EUR'],
    ['€', 'EUR'],
    ['Euro', 'EUR'],
    ['$', 'USD'],
    ['USD', 'USD'],
    ['£', 'GBP'],
    ['XYZ', null],
    ['', null],
  ])('%s -> %s', (input, expected) => expect(normaliseCurrency(input)).toBe(expected));
});
