import { describe, expect, it } from 'vitest';
import { lineDeductions, receivedByRate, spreadDeductions } from './deductions.js';

const TAX_OF = (rateBp: number) => (rateBp === 2000 ? 'AT:vat.standard' : rateBp === 1000 ? 'AT:vat.reduced_10' : 'AT:vat.exempt.small_business');
const line = (position: number, rateBp: number, net: number, tax: number, taxCodeKey = TAX_OF(rateBp)) => ({ position, taxCodeKey, rateBp, net, tax });
const payment = (state: 'draft' | 'posted' | 'reversed', parts: Array<[number, number, number]>) => ({ state, allocation: parts.map(([position, net, tax]) => ({ position, net, tax, gross: net + tax })) });

describe('what was received on an advance invoice', () => {
  it('adds the posted payments less the posted refunds per tax code and rate of the line; drafts and reversed rows do not count', () => {
    const lines = [line(1, 2000, 100, 20), line(2, 1000, 50, 5)];
    expect(
      receivedByRate(lines, [payment('posted', [[1, 60, 12], [2, 20, 2]]), payment('posted', [[1, -10, -2]]), payment('draft', [[1, 40, 8]]), payment('reversed', [[2, 30, 3]])]),
    ).toEqual([
      { taxCodeKey: 'AT:vat.reduced_10', rateBp: 1000, net: 20, tax: 2 },
      { taxCodeKey: 'AT:vat.standard', rateBp: 2000, net: 50, tax: 10 },
    ]);
  });

  it('keeps distinct 0% tax codes apart instead of merging them under rateBp 0', () => {
    const lines = [
      line(1, 0, 100, 0, 'AT:vat.out_of_scope.eu_b2b_service'),
      line(2, 0, 200, 0, 'AT:vat.out_of_scope.third_country_service'),
    ];
    expect(receivedByRate(lines, [payment('posted', [[1, 100, 0], [2, 200, 0]])])).toEqual([
      { taxCodeKey: 'AT:vat.out_of_scope.eu_b2b_service', rateBp: 0, net: 100, tax: 0 },
      { taxCodeKey: 'AT:vat.out_of_scope.third_country_service', rateBp: 0, net: 200, tax: 0 },
    ]);
  });

  it('is empty when nothing was received, or everything was paid back', () => {
    const lines = [line(1, 2000, 100, 20)];
    expect(receivedByRate(lines, [])).toEqual([]);
    expect(receivedByRate(lines, [payment('posted', [[1, 100, 20]]), payment('posted', [[1, -100, -20]])])).toEqual([]);
  });
});

describe('spreading a deduction over the lines of its rate', () => {
  it('spreads net and tax each in proportion to what the lines hold, largest remainder, ties to the earlier line', () => {
    // three lines of one rate: nets 10.01 each, the group tax 6.01 spread 2.01 / 2.00 / 2.00
    const lines = [line(1, 2000, 1001, 201), line(2, 2000, 1001, 200), line(3, 2000, 1001, 200)];
    const { rows, problems } = spreadDeductions(lines, [{ advanceDocumentId: 'a', taxCodeKey: 'AT:vat.standard', rateBp: 2000, net: 835, tax: 167 }]);
    expect(problems).toEqual([]);
    expect(rows[0]?.allocation).toEqual([
      { position: 1, net: 279, tax: 56 },
      { position: 2, net: 278, tax: 56 },
      { position: 3, net: 278, tax: 55 },
    ]);
  });

  it('always adds up to the row, never gives a line more than it holds, and is deterministic (200 random cases)', () => {
    let seed = 7;
    const random = (max: number) => {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      return seed % (max + 1);
    };
    for (let run = 0; run < 200; run += 1) {
      const count = 1 + random(5);
      const lines = Array.from({ length: count }, (_, index) => {
        const net = 1 + random(100000);
        return line(index + 1, random(1) === 0 ? 2000 : 1000, net, Math.round(net * 0.2));
      });
      const rates = [...new Set(lines.map((entry) => entry.rateBp))];
      const rows = rates.flatMap((rateBp) => {
        const atRate = lines.filter((entry) => entry.rateBp === rateBp);
        const net = atRate.reduce((sum, entry) => sum + entry.net, 0);
        const tax = atRate.reduce((sum, entry) => sum + entry.tax, 0);
        // two advance invoices at each rate, together at most what the lines hold
        const first = { net: random(Math.floor(net / 2)), tax: random(Math.floor(tax / 2)) };
        const second = { net: random(net - first.net), tax: random(tax - first.tax) };
        return [{ advanceDocumentId: 'a', taxCodeKey: TAX_OF(rateBp), rateBp, ...first }, { advanceDocumentId: 'b', taxCodeKey: TAX_OF(rateBp), rateBp, ...second }].filter((row) => row.net + row.tax > 0);
      });
      const first = spreadDeductions(lines, rows);
      expect(first.problems).toEqual([]);
      expect(spreadDeductions(lines, rows)).toEqual(first);
      const perLine = lineDeductions(first.rows);
      for (const entry of lines) {
        const taken = perLine.get(entry.position) ?? { net: 0, tax: 0 };
        expect(taken.net).toBeLessThanOrEqual(entry.net);
        expect(taken.tax).toBeLessThanOrEqual(entry.tax);
      }
      for (const row of first.rows) {
        expect(row.allocation.reduce((sum, part) => sum + part.net, 0)).toBe(row.net);
        expect(row.allocation.reduce((sum, part) => sum + part.tax, 0)).toBe(row.tax);
      }
    }
  });

  it('reports a tax code or rate the lines do not have, and more than the lines hold, instead of computing something', () => {
    const lines = [line(1, 2000, 100, 20), line(2, 2000, 50, 10), line(3, 0, 100, 0, 'AT:vat.out_of_scope.eu_b2b_service')];
    const { rows, problems } = spreadDeductions(lines, [
      { advanceDocumentId: 'a', taxCodeKey: 'AT:vat.reduced_10', rateBp: 1000, net: 10, tax: 1 },
      { advanceDocumentId: 'b', taxCodeKey: 'AT:vat.standard', rateBp: 2000, net: 151, tax: 30 },
      { advanceDocumentId: 'c', taxCodeKey: 'AT:vat.standard', rateBp: 2000, net: 150, tax: 31 },
      { advanceDocumentId: 'e', taxCodeKey: 'AT:vat.out_of_scope.third_country_service', rateBp: 0, net: 50, tax: 0 },
      { advanceDocumentId: 'd', taxCodeKey: 'AT:vat.standard', rateBp: 2000, net: 150, tax: 30 },
    ]);
    expect(problems.map((problem) => [problem.code, problem.advanceDocumentId])).toEqual([
      ['deduction_rate_not_in_lines', 'a'],
      ['deduction_exceeds_lines', 'b'],
      ['deduction_exceeds_lines', 'c'],
      ['deduction_rate_not_in_lines', 'e'],
    ]);
    expect(rows.map((row) => row.advanceDocumentId)).toEqual(['d']);
  });

  it('handles negative final-invoice discount lines and negative advance amounts without throwing RangeError', () => {
    const lines = [line(1, 2000, 1000, 200), line(2, 2000, -200, -40)];
    const { rows, problems } = spreadDeductions(lines, [
      { advanceDocumentId: 'pos', taxCodeKey: 'AT:vat.standard', rateBp: 2000, net: 500, tax: 100 },
    ]);
    expect(problems).toEqual([]);
    expect(rows[0]?.allocation).toEqual([{ position: 1, net: 500, tax: 100 }]);

    const negativeAdvance = spreadDeductions(lines, [
      { advanceDocumentId: 'neg', taxCodeKey: 'AT:vat.standard', rateBp: 2000, net: -100, tax: -20 },
    ]);
    expect(negativeAdvance.rows).toEqual([]);
    expect(negativeAdvance.problems[0]?.code).toBe('deduction_exceeds_lines');
  });

  it('a second deduction takes from what is left, so two advance invoices never take more than a line holds', () => {
    const lines = [line(1, 2000, 100, 20), line(2, 2000, 100, 20)];
    const { rows, problems } = spreadDeductions(lines, [
      { advanceDocumentId: 'a', taxCodeKey: 'AT:vat.standard', rateBp: 2000, net: 101, tax: 21 },
      { advanceDocumentId: 'b', taxCodeKey: 'AT:vat.standard', rateBp: 2000, net: 99, tax: 19 },
    ]);
    expect(problems).toEqual([]);
    const perLine = lineDeductions(rows);
    expect(perLine.get(1)).toEqual({ net: 100, tax: 20 });
    expect(perLine.get(2)).toEqual({ net: 100, tax: 20 });
  });
});
