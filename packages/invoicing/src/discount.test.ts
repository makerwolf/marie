import { describe, expect, it } from 'vitest';
import { computeDocumentAmounts, discountOf, spreadDiscountAndTax, type LineInput, type PriceMode } from './totals.js';

const STD = 'AT:vat.standard';
const RED = 'AT:vat.reduced10';
const line = (unitPrice: number, taxCodeKey = STD, rateBp = 2000, quantityMilli = 1000): LineInput => ({ quantityMilli, unitPrice, taxCodeKey, rateBp });
const TWO_RATES = [line(10_000), line(5_000, RED, 1000), line(3_333)];

/** What must hold for any document: the lines add up to the totals and to the rate rows, and a line's net and tax are its gross. */
function expectConsistent(result: ReturnType<typeof computeDocumentAmounts>): void {
  for (const l of result.lines) expect(l.net + l.tax).toBe(l.gross);
  expect(result.lines.reduce((s, l) => s + l.net, 0)).toBe(result.net);
  expect(result.lines.reduce((s, l) => s + l.tax, 0)).toBe(result.tax);
  expect(result.lines.reduce((s, l) => s + l.documentDiscountNet, 0)).toBe(result.discountNet);
  expect(result.byRate.reduce((s, r) => s + r.net, 0)).toBe(result.net);
  expect(result.byRate.reduce((s, r) => s + r.tax, 0)).toBe(result.tax);
  expect(result.gross).toBe(result.net + result.tax);
}

describe('a discount on the whole document', () => {
  it('changes nothing without a discount', () => {
    const plain = computeDocumentAmounts(TWO_RATES, 'net');
    expect(plain.discountNet).toBe(0);
    expect(computeDocumentAmounts(TWO_RATES, 'net', null)).toEqual(plain);
    expect(plain.lines.every((l) => l.documentDiscountNet === 0)).toBe(true);
  });

  it('takes a percentage off each rate group and the tax from the reduced net', () => {
    const result = computeDocumentAmounts(TWO_RATES, 'net', { percentBp: 1000 });
    // 13 333 at 20 %: discount 1333 (1333.3 rounded), 5000 at 10 %: discount 500.
    expect(result.discountNet).toBe(1333 + 500);
    const std = result.byRate.find((r) => r.rateBp === 2000);
    expect(std?.net).toBe(13_333 - 1333);
    expect(std?.tax).toBe(Math.round((13_333 - 1333) * 0.2));
    expectConsistent(result);
  });

  it('spreads a net amount over the rates by their net', () => {
    const result = computeDocumentAmounts(TWO_RATES, 'net', { amount: 1000 });
    expect(result.discountNet).toBe(1000);
    expect(result.net).toBe(18_333 - 1000);
    expectConsistent(result);
  });

  it('spreads a gross amount over the rates by gross and turns each part into net', () => {
    const result = computeDocumentAmounts(TWO_RATES, 'gross', { amount: 2000 });
    expectConsistent(result);
    expect(result.discountNet).toBeLessThan(2000);
    expect(result.discountNet).toBeGreaterThan(1600);
    const before = computeDocumentAmounts(TWO_RATES, 'gross');
    expect(Math.abs(before.gross - result.gross - 2000)).toBeLessThanOrEqual(2);
  });

  it('spreads within a rate group over the lines by net and keeps every cent', () => {
    const lines = [line(3_333), line(3_333), line(3_334)];
    const result = computeDocumentAmounts(lines, 'net', { amount: 101 });
    expect(result.discountNet).toBe(101);
    expectConsistent(result);
  });

  it('refuses a discount larger than the lines and a percentage out of range', () => {
    expect(() => computeDocumentAmounts(TWO_RATES, 'net', { amount: 18_334 })).toThrow(RangeError);
    expect(() => computeDocumentAmounts(TWO_RATES, 'gross', { amount: 100_000 })).toThrow(RangeError);
    expect(() => computeDocumentAmounts(TWO_RATES, 'net', { percentBp: 0 })).toThrow(RangeError);
    expect(() => computeDocumentAmounts(TWO_RATES, 'net', { percentBp: 10_001 })).toThrow(RangeError);
    expect(() => computeDocumentAmounts(TWO_RATES, 'net', { amount: 0 })).toThrow(RangeError);
  });

  it('allows the whole amount: 100 % leaves nothing to pay', () => {
    const result = computeDocumentAmounts(TWO_RATES, 'net', { percentBp: 10_000 });
    expect(result.net).toBe(0);
    expect(result.gross).toBe(0);
    expectConsistent(result);
  });

  it('keeps the invariants on many random documents', () => {
    let seed = 7;
    const next = (): number => {
      seed = (Math.imul(seed, 1103515245) + 12345) >>> 0;
      return seed / 4294967296;
    };
    const rates: [string, number][] = [[STD, 2000], [RED, 1000], ['AT:vat.zero', 0]];
    for (let run = 0; run < 300; run += 1) {
      const mode: PriceMode = next() < 0.5 ? 'net' : 'gross';
      const lines = Array.from({ length: 1 + Math.floor(next() * 6) }, () => {
        const [key, rate] = rates[Math.floor(next() * rates.length)] as [string, number];
        return line(1 + Math.floor(next() * 50_000), key, rate, 100 + Math.floor(next() * 5000));
      });
      const plain = computeDocumentAmounts(lines, mode);
      const discount = next() < 0.5 ? { percentBp: 1 + Math.floor(next() * 10_000) } : { amount: 1 + Math.floor(next() * (mode === 'net' ? plain.net : plain.gross)) };
      let result;
      try {
        result = computeDocumentAmounts(lines, mode, discount);
      } catch (error) {
        expect(error).toBeInstanceOf(RangeError);
        continue;
      }
      expectConsistent(result);
      expect(result.discountNet).toBeLessThanOrEqual(plain.net);
    }
  });

  it('is the one stage the import uses: given line nets it gives the same shares and tax', () => {
    const computed = computeDocumentAmounts(TWO_RATES, 'net', { amount: 777 });
    const spread = spreadDiscountAndTax(
      TWO_RATES.map((l) => ({ net: l.unitPrice, taxCodeKey: l.taxCodeKey, rateBp: l.rateBp })),
      'net',
      { amount: 777 },
    );
    expect(spread.shares).toEqual(computed.lines.map((l) => l.documentDiscountNet));
    expect(spread.tax).toEqual(computed.lines.map((l) => l.tax));
  });

  it('reads the stored columns back as the input', () => {
    expect(discountOf({ discountBp: 500, discountAmount: null })).toEqual({ percentBp: 500 });
    expect(discountOf({ discountBp: null, discountAmount: 900 })).toEqual({ amount: 900 });
    expect(discountOf({ discountBp: null, discountAmount: null })).toBeNull();
  });
});
