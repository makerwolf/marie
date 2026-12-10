import { describe, expect, it } from 'vitest';
import { leftByRate, receivedBelow, spreadDeductions, takeDeductions } from './deductions.js';

const TAX_OF = (rateBp: number) => (rateBp === 2000 ? 'AT:vat.standard' : rateBp === 1000 ? 'AT:vat.reduced_10' : 'AT:vat.exempt.small_business');
const line = (position: number, rateBp: number, net: number, tax: number, taxCodeKey = TAX_OF(rateBp)) => ({ position, taxCodeKey, rateBp, net, tax });
const std = (net: number, tax: number) => ({ taxCodeKey: 'AT:vat.standard', rateBp: 2000, net, tax });
const red = (net: number, tax: number) => ({ taxCodeKey: 'AT:vat.reduced_10', rateBp: 1000, net, tax });

describe('what is left of an advance invoice (ADR-0047, section 6)', () => {
  it('is what was received less what issued invoices deducted, per tax code and rate; rows with nothing left are not listed', () => {
    const received = [red(100, 10), std(500, 100)];
    expect(leftByRate(received, [])).toEqual(received);
    expect(leftByRate(received, [std(250, 50), std(100, 20), red(100, 10)])).toEqual([std(150, 30)]);
  });

  it('never goes below zero', () => {
    expect(leftByRate([std(10, 2)], [std(50, 1)])).toEqual([std(0, 1)]);
  });

  it('knows when less is received than was deducted at some tax code and rate', () => {
    expect(receivedBelow([std(100, 20)], [std(100, 20)])).toBe(false);
    expect(receivedBelow([std(100, 20)], [std(101, 20)])).toBe(true);
    expect(receivedBelow([std(100, 19)], [std(100, 20)])).toBe(true);
    expect(receivedBelow([std(100, 20)], [red(10, 1)])).toBe(true);
    expect(receivedBelow([], [])).toBe(false);
  });
});

describe('taking an amount from what is left', () => {
  const both = [line(1, 2000, 100_000, 20_000), line(2, 1000, 100_000, 10_000)];
  const take = (lines: ReturnType<typeof line>[], left: ReturnType<typeof std>[], amount?: number, refuseNothingLeft = true) => takeDeductions(lines, [{ advanceDocumentId: 'a', left, amount }], { refuseNothingLeft });

  it('without an amount takes all that is left, exactly, at every tax code and rate (a rate no line has is left to spreadDeductions to report)', () => {
    const { rows, problems } = take(both, [red(33_333, 3_333), std(50_001, 10_000)]);
    expect(problems).toEqual([]);
    expect(rows).toEqual([
      { advanceDocumentId: 'a', ...red(33_333, 3_333) },
      { advanceDocumentId: 'a', ...std(50_001, 10_000) },
    ]);
    const missing = take([line(1, 2000, 100, 20)], [red(10, 1), std(50, 10)]);
    expect(missing.rows).toHaveLength(2);
    expect(spreadDeductions([line(1, 2000, 100, 20)], missing.rows).problems.map((problem) => problem.code)).toEqual(['deduction_rate_not_in_lines']);
  });

  it('takes the lowest rate first and ends inside a rate: the tax is the share of the tax left, the net is the rest', () => {
    // left: 110 at 10 % (net 100, tax 10) and 120 at 20 % (net 100, tax 20); 150 = all of the 10 % row and 40 of the 20 % row
    const { rows, problems } = take(both, [std(10_000, 2_000), red(10_000, 1_000)], 15_000);
    expect(problems).toEqual([]);
    expect(rows).toEqual([
      { advanceDocumentId: 'a', ...red(10_000, 1_000) },
      { advanceDocumentId: 'a', ...std(3_333, 667) },
    ]);
    expect(rows.reduce((sum, row) => sum + row.net + row.tax, 0)).toBe(15_000);
  });

  it('rounds the tax share half up', () => {
    const one = [line(1, 2000, 100, 20)];
    // 1 of a row with net 2 and tax 1 (gross 3): tax 1/3 -> 0, net 1; 2 of it: tax 2/3 -> 1, net 1
    expect(take(one, [std(2, 1)], 1).rows).toEqual([{ advanceDocumentId: 'a', ...std(1, 0) }]);
    expect(take(one, [std(2, 1)], 2).rows).toEqual([{ advanceDocumentId: 'a', ...std(1, 1) }]);
    // exactly a half: 1 of gross 4 with tax 2 is 0.5 -> 1
    expect(take(one, [std(2, 2)], 1).rows).toEqual([{ advanceDocumentId: 'a', ...std(0, 1) }]);
  });

  it('an amount that takes all of a row takes its net and tax exactly', () => {
    expect(take([line(1, 2000, 100_000, 20_000)], [std(33_333, 6_667)], 40_000).rows).toEqual([{ advanceDocumentId: 'a', ...std(33_333, 6_667) }]);
  });

  it('skips a rate no line has when an amount is given, and takes the rest from the rows the lines have', () => {
    const { rows, problems } = take([line(1, 2000, 100_000, 20_000)], [red(10_000, 1_000), std(10_000, 2_000)], 5_000);
    expect(problems).toEqual([]);
    expect(rows).toEqual([{ advanceDocumentId: 'a', ...std(4_167, 833) }]);
  });

  it('is limited by what the lines of the rate still hold: rows taken before use their room up', () => {
    // the lines hold net 100 / tax 20 at 20 %; the first advance invoice takes 60 of it, the second asks for 100 and can get only 60
    const result = takeDeductions(
      [line(1, 2000, 100, 20)],
      [
        { advanceDocumentId: 'a', left: [std(50, 10)] },
        { advanceDocumentId: 'b', left: [std(100, 20)], amount: 100 },
      ],
      { refuseNothingLeft: true },
    );
    expect(result.rows).toEqual([
      { advanceDocumentId: 'a', ...std(50, 10) },
      { advanceDocumentId: 'b', ...std(50, 10) },
    ]);
    expect(result.problems).toEqual([expect.objectContaining({ code: 'deduction_amount_too_large', advanceDocumentId: 'b', amounts: { net: 100, tax: 0, netLeft: 60, taxLeft: 0 } })]);
  });

  it('an amount larger than what can be taken is a problem, not a smaller deduction', () => {
    const { rows, problems } = take(both, [std(10_000, 2_000)], 13_000);
    expect(problems).toEqual([expect.objectContaining({ code: 'deduction_amount_too_large', amounts: { net: 13_000, tax: 0, netLeft: 12_000, taxLeft: 0 } })]);
    expect(rows).toEqual([{ advanceDocumentId: 'a', ...std(10_000, 2_000) }]);
  });

  it('nothing left on a named advance invoice is a problem of its own, except where the caller allows it (a final invoice)', () => {
    expect(take(both, [], undefined).problems).toEqual([expect.objectContaining({ code: 'advance_nothing_left', advanceDocumentId: 'a' })]);
    expect(take(both, [], 100).problems).toEqual([expect.objectContaining({ code: 'advance_nothing_left' })]);
    expect(take(both, [], undefined, false)).toEqual({ rows: [], problems: [] });
  });

  it('whatever the amount, the rows add up to it or the problem says so, never exceed what is left or the room, and spread over the lines (300 random cases)', () => {
    let seed = 7;
    const next = (max: number) => {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      return seed % (max + 1);
    };
    for (let round = 0; round < 300; round += 1) {
      const rates = [
        { taxCodeKey: 'AT:vat.reduced_10', rateBp: 1000 },
        { taxCodeKey: 'AT:vat.standard', rateBp: 2000 },
      ];
      const lines = rates.map((rate, index) => line(index + 1, rate.rateBp, 1 + next(50_000), next(10_000), rate.taxCodeKey));
      const left = rates.map((rate) => ({ ...rate, net: 1 + next(50_000), tax: next(10_000) }));
      const leftGross = left.reduce((sum, row) => sum + row.net + row.tax, 0);
      const amount = 1 + next(leftGross);
      const { rows, problems } = takeDeductions(lines, [{ advanceDocumentId: 'a', left, amount }], { refuseNothingLeft: true });
      const taken = rows.reduce((sum, row) => sum + row.net + row.tax, 0);
      if (problems.length === 0) expect(taken).toBe(amount);
      else expect(taken).toBeLessThan(amount);
      for (const row of rows) {
        const have = left.find((candidate) => candidate.rateBp === row.rateBp) as (typeof left)[number];
        const room = lines.find((candidate) => candidate.rateBp === row.rateBp) as (typeof lines)[number];
        expect(row.net).toBeGreaterThanOrEqual(0);
        expect(row.tax).toBeGreaterThanOrEqual(0);
        expect(row.net).toBeLessThanOrEqual(Math.min(have.net, room.net));
        expect(row.tax).toBeLessThanOrEqual(Math.min(have.tax, room.tax));
      }
      expect(spreadDeductions(lines, rows).problems).toEqual([]);
    }
  });
});
