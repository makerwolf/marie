import { apportion, divideRounded, takePayment, type Amounts } from '@marie/core';
import { computeTotals, type Invoice, type InvoiceLine } from '@marie/einvoice';
import { describe, expect, it } from 'vitest';
import { formatNumber, parsePattern } from './numbering.js';
import { computeDocumentAmounts, lineBase, netUnitPrice, type LineInput, type PriceMode } from './totals.js';

/** A small deterministic generator (mulberry32), so a failing case can be reproduced from its seed. */
function random(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const RATES = [0, 490, 1000, 1300, 1900, 2000];

function randomDocument(seed: number): { lines: LineInput[]; mode: PriceMode } {
  const next = random(seed);
  const int = (min: number, max: number): number => min + Math.floor(next() * (max - min + 1));
  const mode: PriceMode = next() < 0.5 ? 'net' : 'gross';
  const count = int(1, 9);
  const lines: LineInput[] = [];
  for (let index = 0; index < count; index += 1) {
    const rateBp = RATES[int(0, RATES.length - 1)] as number;
    const discountKind = int(0, 2);
    lines.push({
      quantityMilli: discountKind === 2 ? int(1000, 80_000) : int(1, 80_000),
      unitPrice: discountKind === 2 ? int(100, 900_000) : int(1, 900_000),
      discountBp: discountKind === 1 ? int(1, 5000) : null,
      discountAmount: discountKind === 2 ? int(1, 50) : null,
      taxCodeKey: `T:${rateBp}`,
      rateBp,
    });
  }
  return { lines, mode };
}

const exact = (numerator: number, denominator: number): number => Number(divideRounded(BigInt(numerator), BigInt(denominator)));

describe('document amounts', () => {
  it('worked example: net prices, two rates, a percentage discount', () => {
    const result = computeDocumentAmounts(
      [
        { quantityMilli: 1500, unitPrice: 120_00, discountBp: 1000, taxCodeKey: 'S20', rateBp: 2000 },
        { quantityMilli: 3000, unitPrice: 33_33, discountBp: null, taxCodeKey: 'S20', rateBp: 2000 },
        { quantityMilli: 1000, unitPrice: 50_00, discountBp: null, taxCodeKey: 'S10', rateBp: 1000 },
      ],
      'net',
    );
    // 1.5 x 120.00 = 180.00 less 10 % = 162.00; 3 x 33.33 = 99.99; 50.00
    expect(result.lines.map((line) => line.net)).toEqual([162_00, 99_99, 50_00]);
    // 20 %: (162.00 + 99.99) x 0.2 = 52.398 -> 52.40, spread over the two lines in proportion to their nets
    expect(result.byRate).toEqual([
      { taxCodeKey: 'S20', rateBp: 2000, net: 261_99, tax: 52_40 },
      { taxCodeKey: 'S10', rateBp: 1000, net: 50_00, tax: 5_00 },
    ]);
    expect(result.lines.map((line) => line.tax)).toEqual([32_40, 20_00, 5_00]);
    expect(result.net).toBe(311_99);
    expect(result.tax).toBe(57_40);
    expect(result.gross).toBe(369_39);
  });

  it('computes tax on the sum, not per line (three lines of 1.02 at 20 %)', () => {
    const line: LineInput = { quantityMilli: 1000, unitPrice: 1_02, taxCodeKey: 'S20', rateBp: 2000 };
    const result = computeDocumentAmounts([line, line, line], 'net');
    // Per line 3 x round(0.204) = 0.60; on the sum round(3.06 x 0.2) = 0.61.
    expect(result.tax).toBe(61);
    expect(result.lines.map((l) => l.tax).reduce((a, b) => a + b, 0)).toBe(61);
  });

  it('converts a gross price to a net unit price first, rounding half away from zero', () => {
    expect(netUnitPrice(120_00, 'gross', 2000)).toBe(100_00);
    expect(netUnitPrice(10_00, 'gross', 2000)).toBe(8_33);
    expect(netUnitPrice(1_00, 'gross', 1000)).toBe(91);
    expect(netUnitPrice(5_00, 'net', 2000)).toBe(5_00);
    expect(lineBase({ quantityMilli: 2000, unitPrice: 10_00, taxCodeKey: 'S20', rateBp: 2000 }, 'gross').net).toBe(16_66);
  });

  it('refuses a discount above the line and both kinds of discount at once', () => {
    expect(() => lineBase({ quantityMilli: 1000, unitPrice: 10_00, discountAmount: 11_00, taxCodeKey: 'x', rateBp: 0 }, 'net')).toThrow(RangeError);
    expect(() => lineBase({ quantityMilli: 1000, unitPrice: 10_00, discountAmount: 1, discountBp: 100, taxCodeKey: 'x', rateBp: 0 }, 'net')).toThrow(RangeError);
  });

  describe('property: nothing drifts by a cent (300 random documents)', () => {
    for (let seed = 1; seed <= 300; seed += 1) {
      it(`seed ${seed}`, () => {
        const { lines, mode } = randomDocument(seed);
        const doc = computeDocumentAmounts(lines, mode);

        // lines add up to the document, line by line net + tax = gross
        expect(doc.lines.reduce((s, l) => s + l.net, 0)).toBe(doc.net);
        expect(doc.lines.reduce((s, l) => s + l.tax, 0)).toBe(doc.tax);
        expect(doc.net + doc.tax).toBe(doc.gross);
        doc.lines.forEach((line) => expect(line.net + line.tax).toBe(line.gross));

        // the tax of each rate is the rounded tax on the sum of its nets, and the lines of the rate add up to it
        for (const group of doc.byRate) {
          const members = lines.map((line, index) => ({ line, amounts: doc.lines[index] as (typeof doc.lines)[number] })).filter(({ line }) => line.taxCodeKey === group.taxCodeKey);
          const netSum = members.reduce((s, m) => s + m.amounts.net, 0);
          expect(group.net).toBe(netSum);
          expect(group.tax).toBe(exact(netSum * group.rateBp, 10_000));
          expect(members.reduce((s, m) => s + m.amounts.tax, 0)).toBe(group.tax);
        }
        expect(doc.byRate.reduce((s, g) => s + g.tax, 0)).toBe(doc.tax);

        // the e-invoice computes the same document: line nets, tax per category and rate, total
        const xml: Invoice = {
          number: 'T-1',
          typeCode: '380',
          issueDate: '2026-05-10',
          deliveryDate: '2026-05-10',
          currency: 'EUR',
          seller: { name: 'S', address: { line1: 'a', postCode: '1', city: 'c', countryCode: 'AT' }, vatId: 'ATU12345678' },
          buyer: { name: 'B', address: { line1: 'a', postCode: '1', city: 'c', countryCode: 'AT' } },
          lines: lines.map((line, index): InvoiceLine => {
            const amounts = doc.lines[index] as (typeof doc.lines)[number];
            return {
              id: String(index + 1),
              name: 'x',
              quantityMilli: line.quantityMilli,
              unitCode: 'C62',
              unitPrice: amounts.unitPriceNet,
              vatCategory: 'S',
              vatRate: line.rateBp,
              ...(amounts.discountNet !== 0 && { allowance: amounts.discountNet }),
            };
          }),
        };
        const totals = computeTotals(xml);
        expect(totals.lineNets).toEqual(doc.lines.map((l) => l.net));
        expect(totals.lineTotal).toBe(doc.net);
        expect(totals.taxTotal).toBe(doc.tax);
        expect(totals.grandTotal).toBe(doc.gross);
        for (const group of doc.byRate) {
          expect(totals.vatBreakdown.find((b) => b.rate === group.rateBp)?.tax).toBe(group.tax);
        }

        // payments: any split of the total, taken line by line from what is open, adds up to the document exactly
        const next = random(seed * 7919);
        let open: Amounts[] = doc.lines.map((l) => ({ net: l.net, tax: l.tax, gross: l.gross }));
        const taken: Array<{ net: number; tax: number; gross: number }> = doc.lines.map(() => ({ net: 0, tax: 0, gross: 0 }));
        let remaining = doc.gross;
        const bookedTax = new Map<string, number>();
        while (remaining > 0) {
          const amount = next() < 0.3 ? remaining : Math.max(1, Math.floor(next() * remaining));
          const parts = takePayment(open, amount);
          expect(parts, `payment of ${amount} of ${remaining}`).not.toBeNull();
          const split = parts as Amounts[];
          expect(split.reduce((s, p) => s + p.gross, 0)).toBe(amount);
          split.forEach((part, index) => {
            expect(part.net + part.tax).toBe(part.gross);
            expect(part.gross).toBeLessThanOrEqual((open[index] as Amounts).gross);
            (taken[index] as { net: number; tax: number; gross: number }).net += part.net;
            (taken[index] as { net: number; tax: number; gross: number }).tax += part.tax;
            (taken[index] as { net: number; tax: number; gross: number }).gross += part.gross;
            const code = (lines[index] as LineInput).taxCodeKey;
            bookedTax.set(code, (bookedTax.get(code) ?? 0) + part.tax);
          });
          open = open.map((line, index) => ({ net: line.net - (split[index] as Amounts).net, tax: line.tax - (split[index] as Amounts).tax, gross: line.gross - (split[index] as Amounts).gross }));
          remaining -= amount;
        }
        expect(taken).toEqual(doc.lines.map((l) => ({ net: l.net, tax: l.tax, gross: l.gross })));
        for (const group of doc.byRate) expect(bookedTax.get(group.taxCodeKey) ?? 0).toBe(group.tax);
      });
    }
  });
});

describe('apportion', () => {
  it('splits exactly, largest remainder first, ties to the earlier position', () => {
    expect(apportion(100, [1, 1, 1])).toEqual([34, 33, 33]);
    expect(apportion(5, [1, 2, 2])).toEqual([1, 2, 2]);
    expect(apportion(0, [0, 0])).toEqual([0, 0]);
    expect(apportion(7, [0, 5])).toEqual([0, 7]);
  });
  it('refuses a total with nothing to put it on, and negative input', () => {
    expect(() => apportion(1, [0, 0])).toThrow(RangeError);
    expect(() => apportion(-1, [1])).toThrow(RangeError);
    expect(() => apportion(1, [-1, 2])).toThrow(RangeError);
  });
  it('always adds up', () => {
    const next = random(42);
    for (let i = 0; i < 500; i += 1) {
      const weights = Array.from({ length: 1 + Math.floor(next() * 8) }, () => Math.floor(next() * 100_000));
      const total = Math.floor(next() * 1_000_000);
      if (weights.every((w) => w === 0)) continue;
      expect(apportion(total, weights).reduce((a, b) => a + b, 0)).toBe(total);
    }
  });
});

describe('number patterns', () => {
  const constraints = { maxLength: 20, allowedCharacters: /^[A-Za-z0-9][A-Za-z0-9/._-]*$/, consecutiveWithinSeries: true as const, multipleSeriesAllowed: true, source: { citation: 'x', url: 'https://x', checkedOn: '2026-11-26', reviewedByTaxAdvisor: false } };
  it('formats the counter, the year and literals', () => {
    expect(formatNumber('{YYYY}-{seq:4}', 7, 2026)).toBe('2026-0007');
    expect(formatNumber('RE{YY}/{seq:3}', 42, 2026)).toBe('RE26/042');
    expect(formatNumber('ST-{YYYY}-{seq:4}', 12345, 2026)).toBe('ST-2026-12345');
  });
  it('checks a pattern against the country module\'s constraints and the restart rule', () => {
    expect(parsePattern('{YYYY}-{seq:4}', 'yearly', constraints)).toEqual({ width: 4, usesYear: true });
    expect(() => parsePattern('{seq:4}', 'yearly', constraints)).toThrow(/year/);
    expect(parsePattern('{seq:4}', 'never', constraints).usesYear).toBe(false);
    expect(() => parsePattern('{YYYY}', 'never', constraints)).toThrow(/counter/);
    expect(() => parsePattern('{seq:2}{seq:2}', 'never', constraints)).toThrow(/counter/);
    expect(() => parsePattern('{foo}{seq:2}', 'never', constraints)).toThrow(/braces/);
    expect(() => parsePattern('AAAAAAAAAAAAAAAA-{seq:6}', 'never', constraints)).toThrow(/longer/);
    expect(() => parsePattern('a b-{seq:3}', 'never', constraints)).toThrow(/characters/);
  });
});
