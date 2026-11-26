import { describe, expect, it } from 'vitest';
import { createMoneyKit, kit, KIT_SOURCE, type LineInput, type StoredAmounts } from './derive.js';

const { evalLine, evalBlock, linesFromStored, parseAmount, parseRate, formatAmount, formatRate } = kit;

/** A line as typed: amount, mode, and one side of the pair. */
const line = (amount: string, mode: 'gross' | 'net', pair: { rate?: string; tax?: string } = {}): LineInput => ({
  amount,
  mode,
  rate: pair.rate ?? '',
  rateTyped: pair.rate !== undefined,
  tax: pair.tax ?? '',
  taxTyped: pair.tax !== undefined,
});

describe('evalLine: amount and rate (the tax is calculated)', () => {
  it('gross 4,00 at 20 %: net 3,33, tax 0,67', () => {
    expect(evalLine(line('4,00', 'gross', { rate: '20' }))).toMatchObject({ complete: true, base: 333, tax: 67, gross: 400, rateBp: 2000, derived: ['base', 'tax'] });
  });
  it('gross 43,04 at 10 %: net 39,13, tax 3,91', () => {
    expect(evalLine(line('43,04', 'gross', { rate: '10' }))).toMatchObject({ base: 3913, tax: 391, gross: 4304 });
  });
  it('net 100,00 at 20 %: tax 20,00, gross 120,00; only the tax is calculated', () => {
    expect(evalLine(line('100,00', 'net', { rate: '20' }))).toMatchObject({ base: 10000, tax: 2000, gross: 12000, derived: ['tax'] });
  });
  it('the same number is read differently in the other mode (the number is kept, not converted)', () => {
    expect(evalLine(line('119', 'gross', { rate: '19' }))).toMatchObject({ base: 10000, tax: 1900 });
    expect(evalLine(line('119', 'net', { rate: '19' }))).toMatchObject({ base: 11900, tax: 2261, gross: 14161 });
  });
  it('rounds half away from zero, also for negative amounts', () => {
    expect(evalLine(line('0,05', 'net', { rate: '10' }))).toMatchObject({ tax: 1 }); // 0,5 cent -> 1
    expect(evalLine(line('-0,05', 'net', { rate: '10' }))).toMatchObject({ tax: -1, gross: -6 });
    expect(evalLine(line('1,05', 'gross', { rate: '5' }))).toMatchObject({ base: 100, tax: 5 });
  });
  it('is exact beyond what floats can do', () => {
    const big = 900_000_000_000_000; // cents; times 10000 would overflow a double
    expect(evalLine({ ...line('9000000000000,00', 'net', { rate: '19' }) })).toMatchObject({ base: big, tax: 171_000_000_000_000 });
  });
  it('rate 0: tax 0, in both modes; a document without tax is one line with rate 0', () => {
    expect(evalLine(line('120,00', 'gross', { rate: '0' }))).toMatchObject({ complete: true, base: 12000, tax: 0, gross: 12000, rateBp: 0 });
    expect(evalLine(line('120,00', 'net', { rate: '0' }))).toMatchObject({ base: 12000, tax: 0, gross: 12000 });
  });
  it('works for credit notes in both modes', () => {
    expect(evalLine(line('-119,00', 'gross', { rate: '19' }))).toMatchObject({ base: -10000, tax: -1900, gross: -11900 });
    expect(evalLine(line('-100,00', 'net', { rate: '19' }))).toMatchObject({ base: -10000, tax: -1900, gross: -11900 });
  });
  it('a rate with decimals: 4,9 %', () => {
    expect(evalLine(line('1049,00', 'gross', { rate: '4,9' }))).toMatchObject({ base: 100000, tax: 4900, rateBp: 490 });
  });
  it('ignores the text of a side that is not typed', () => {
    const ev = evalLine({ ...line('4,00', 'gross', { rate: '20' }), tax: '9,99', taxTyped: false });
    expect(ev).toMatchObject({ tax: 67, taxTyped: false });
  });
});

describe('evalLine: amount and tax (the rate is calculated)', () => {
  it('gross 43,04 and tax 3,91 give 10 %', () => {
    expect(evalLine(line('43,04', 'gross', { tax: '3,91' }))).toMatchObject({ complete: true, base: 3913, rateBp: 1000, derived: ['base', 'rate'] });
  });
  it('net 100,00 and tax 19,00 give 19 %', () => {
    expect(evalLine(line('100,00', 'net', { tax: '19,00' }))).toMatchObject({ base: 10000, gross: 11900, rateBp: 1900, derived: ['rate'] });
  });
  it('rounds the rate to one decimal percent', () => {
    expect(evalLine(line('200,00', 'net', { tax: '12,34' })).rateBp).toBe(620); // 6,17 % -> 6,2
  });
  it('snaps to a whole percent within 0,15 points when that reproduces the printed tax, and says what it was', () => {
    expect(evalLine(line('15,02', 'net', { tax: '3,00' }))).toMatchObject({ rateBp: 2000, snappedFromBp: 1997 }); // 19,97 % printed rounding
    expect(evalLine(line('100,00', 'net', { tax: '19,98' }))).toMatchObject({ rateBp: 2000, snappedFromBp: 1998 });
    expect(evalLine(line('100,00', 'net', { tax: '20,00' }))).toMatchObject({ rateBp: 2000, snappedFromBp: null });
  });
  it('keeps 4,9 % when 5 % would give another tax; 7,5 % stays', () => {
    expect(evalLine(line('1000,00', 'net', { tax: '49,00' }))).toMatchObject({ rateBp: 490, snappedFromBp: null });
    expect(evalLine(line('100,00', 'net', { tax: '7,50' })).rateBp).toBe(750);
  });
  it('tax 0 gives 0 %; a net of 0 has no rate', () => {
    expect(evalLine(line('120,00', 'net', { tax: '0,00' }))).toMatchObject({ complete: true, rateBp: 0 });
    const zero = evalLine(line('19,00', 'gross', { tax: '19,00' })); // net 0
    expect(zero).toMatchObject({ complete: false, rateBp: null, errors: { rate: 'rateUnknown' } });
  });
  it('an impossible rate is not invented (negative, above 100 %)', () => {
    expect(evalLine(line('100,00', 'net', { tax: '-5,00' })).errors).toEqual({ rate: 'rateUnknown' });
    expect(evalLine(line('1,00', 'net', { tax: '2,00' })).errors).toEqual({ rate: 'rateUnknown' });
  });
  it('works for credit notes', () => {
    expect(evalLine(line('-119,00', 'gross', { tax: '-19,00' }))).toMatchObject({ base: -10000, rateBp: 1900 });
  });
  it('carries the snapped-from rate only while the rate is calculated', () => {
    const both: LineInput = { ...line('100,00', 'net', { tax: '19,98' }), rate: '20', rateTyped: true };
    expect(evalLine(both).snappedFromBp).toBeNull();
  });
});

describe('evalLine: both sides typed, errors, blank', () => {
  it('the typed tax decides the amounts, the typed rate stays as typed (nothing is derived)', () => {
    const ev = evalLine({ ...line('119,00', 'gross', { tax: '19,00' }), rate: '7', rateTyped: true });
    expect(ev).toMatchObject({ base: 10000, tax: 1900, rateBp: 700, derived: ['base'] });
  });
  it('a line with nothing typed is blank', () => {
    expect(evalLine(line('', 'gross'))).toMatchObject({ blank: true, complete: false, errors: {} });
  });
  it('flags what is missing, per field', () => {
    expect(evalLine(line('4,00', 'gross')).errors).toEqual({ rate: 'rateOrTax', tax: 'rateOrTax' });
    expect(evalLine(line('', 'gross', { rate: '20' })).errors).toEqual({ amount: 'required' });
  });
  it('flags text that is not a number, ambiguous amounts and impossible rates', () => {
    expect(evalLine(line('abc', 'gross', { rate: '20' })).errors).toEqual({ amount: 'invalidAmount' });
    expect(evalLine(line('1.234', 'gross', { rate: '20' })).errors).toEqual({ amount: 'ambiguousAmount' });
    expect(evalLine(line('4,00', 'gross', { rate: '120' })).errors).toEqual({ rate: 'invalidRate' });
    expect(evalLine(line('4,00', 'gross', { tax: 'x' })).errors).toEqual({ tax: 'invalidAmount' });
  });
  it('gives up on results that are not safe integers', () => {
    expect(evalLine(line('90071992547409,92', 'net', { rate: '20' })).complete).toBe(false);
  });
});

describe('evalBlock', () => {
  it('one line: totals are the line, per-rate tax, derived paths', () => {
    const block = evalBlock({ lines: [line('4,00', 'gross', { rate: '20' })] });
    expect(block).toMatchObject({ ok: true, rows: [{ rateBp: 2000, base: 333, tax: 67 }], sums: { net: 333, tax: 67, gross: 400 }, totals: { net: 333, tax: 67, gross: 400 }, perRate: [{ rateBp: 2000, tax: 67 }] });
    expect(block.derived).toEqual(['taxBreakdown[0].base', 'taxBreakdown[0].tax', 'net', 'tax']); // gross was typed
  });
  it('net line with typed tax: only net and tax are read; gross and the rate are calculated', () => {
    const block = evalBlock({ lines: [line('100,00', 'net', { tax: '19,00' })] });
    expect(block.derived).toEqual(['taxBreakdown[0].rateBp', 'gross']);
  });
  it('several lines: sums, per-rate grouping, blank lines dropped', () => {
    const block = evalBlock({ lines: [line('119,00', 'gross', { rate: '19' }), line('', 'gross'), line('10,70', 'gross', { rate: '7' }), line('119,00', 'gross', { rate: '19' })] });
    expect(block.rows).toEqual([{ rateBp: 1900, base: 10000, tax: 1900 }, { rateBp: 700, base: 1000, tax: 70 }, { rateBp: 1900, base: 10000, tax: 1900 }]);
    expect(block.totals).toEqual({ net: 21000, tax: 3870, gross: 24870 });
    expect(block.perRate).toEqual([{ rateBp: 1900, tax: 3800 }, { rateBp: 700, tax: 70 }]);
    expect(block.derived).toContain('net');
    expect(block.derived).not.toContain('gross'); // every line typed as gross
  });
  it('mixed modes: neither gross nor net count as read', () => {
    const block = evalBlock({ lines: [line('100,00', 'net', { rate: '19' }), line('10,70', 'gross', { rate: '7' })] });
    expect(block.derived).toEqual(expect.arrayContaining(['gross', 'net', 'tax']));
  });
  it('tax is read only when every line has a typed tax', () => {
    expect(evalBlock({ lines: [line('100,00', 'net', { tax: '19,00' }), line('10,00', 'net', { tax: '0,70' })] }).derived).not.toContain('tax');
    expect(evalBlock({ lines: [line('100,00', 'net', { tax: '19,00' }), line('10,00', 'net', { rate: '7' })] }).derived).toContain('tax');
  });
  it('negative amounts', () => {
    const block = evalBlock({ lines: [line('-119,00', 'gross', { rate: '19' }), line('-10,70', 'gross', { tax: '-0,70' })] });
    expect(block.totals).toEqual({ net: -11000, tax: -1970, gross: -12970 });
    expect(block.rows[1]).toEqual({ rateBp: 700, base: -1000, tax: -70 });
  });
  it('printed totals replace the sums and the difference is reported; typed totals are not derived', () => {
    const block = evalBlock({ lines: [line('4,00', 'gross', { rate: '20' })], override: { net: '', tax: '', gross: '4,01' } });
    expect(block.totals).toEqual({ net: 333, tax: 67, gross: 401 });
    expect(block.overrideDiff).toEqual({ net: 0, tax: 0, gross: 1 });
    expect(block.derived).not.toContain('gross');
    expect(block.derived).toContain('net');
  });
  it('printed totals with errors are reported and block ok', () => {
    const block = evalBlock({ lines: [line('4,00', 'gross', { rate: '20' })], override: { net: 'x', tax: '', gross: '' } });
    expect(block.ok).toBe(false);
    expect(block.overrideErrors).toEqual({ net: 'invalidAmount' });
  });
  it('is not ok without a complete line, or with an incomplete one; names the first error', () => {
    expect(evalBlock({ lines: [line('', 'gross')] }).ok).toBe(false);
    const block = evalBlock({ lines: [line('', 'gross'), line('4,00', 'gross', { rate: '20' }), line('3,00', 'gross')] });
    expect(block.ok).toBe(false);
    expect(block.firstError).toEqual({ line: 2, row: 1, column: 'rate', code: 'rateOrTax' });
  });
  it('stale typed values cannot make an inconsistent line look consistent: totals are always the sums', () => {
    // the previous version took a typed total for the net while the rate came from gross and tax
    const block = evalBlock({ lines: [line('119,00', 'gross', { tax: '19,00' })] });
    expect(block.rows[0]).toEqual({ rateBp: 1900, base: 10000, tax: 1900 });
    expect(block.totals).toEqual({ net: 10000, tax: 1900, gross: 11900 });
    // a typed tax that disagrees with the typed rate: the tax decides the amounts, the rate stays; the hint of the form reports it
    const odd = evalBlock({ lines: [{ ...line('119,00', 'gross', { tax: '19,00' }), rate: '7', rateTyped: true }] });
    expect(odd.totals).toEqual({ net: 10000, tax: 1900, gross: 11900 });
    expect(odd.rows[0]?.rateBp).toBe(700);
  });
});

describe('linesFromStored', () => {
  const rows = (...r: [number, number, number][]): StoredAmounts['rows'] => r.map(([rateBp, base, tax]) => ({ rateBp, base, tax }));
  const stored = (r: StoredAmounts['rows'], extra: Partial<StoredAmounts> = {}): StoredAmounts => {
    const net = r.reduce((s, x) => s + x.base, 0);
    const tax = r.reduce((s, x) => s + x.tax, 0);
    return { checked: true, net, tax, gross: net + tax, rows: r, derivedFields: [], ...extra };
  };
  const roundTrips = (s: StoredAmounts): void => {
    for (const mode of ['gross', 'net'] as const) {
      const loaded = linesFromStored(s, mode);
      const block = evalBlock({ lines: loaded.lines, override: loaded.override.open ? loaded.override : undefined });
      expect(block.rows).toEqual(s.rows);
      expect(block.totals).toEqual({ net: s.net, tax: s.tax, gross: s.gross });
    }
  };

  it('shows each row in the remembered mode with amount and rate typed and the tax calculated when it agrees', () => {
    const gross = linesFromStored(stored(rows([1000, 3913, 391])), 'gross');
    expect(gross.lines).toEqual([{ amount: '43,04', mode: 'gross', rate: '10', rateTyped: true, tax: '3,91', taxTyped: false }]);
    const net = linesFromStored(stored(rows([1000, 3913, 391])), 'net');
    expect(net.lines).toEqual([{ amount: '39,13', mode: 'net', rate: '10', rateTyped: true, tax: '3,91', taxTyped: false }]);
    expect(gross.override.open).toBe(false);
  });
  it('a stored tax that differs from rate and amount counts as typed', () => {
    const loaded = linesFromStored(stored(rows([2000, 10000, 1999])), 'net');
    expect(loaded.lines[0]).toMatchObject({ rateTyped: true, taxTyped: true, tax: '19,99' });
    roundTrips(stored(rows([2000, 1502, 300])));
  });
  it('round trips: tax with rate 0, 4,9 %, negative, several rates, odd cents, both modes', () => {
    roundTrips(stored(rows([0, 12000, 0])));
    roundTrips(stored(rows([490, 100000, 4900])));
    roundTrips(stored(rows([1900, -10000, -1900], [700, -1000, -70])));
    roundTrips(stored(rows([2000, 614, 123], [1000, 1598, 160])));
    roundTrips(stored(rows([2000, 333, 67])));
    roundTrips(stored(rows([2000, 10000, 1999], [0, 5, 3]))); // tax that fits no rate
    roundTrips(stored(rows([1997, 10000, 1997])));
  });
  it('uses the derived fields of an earlier review to restore the typed side, and falls back when they do not reproduce the row', () => {
    const s = stored(rows([2000, 3333, 667]), { derivedFields: ['taxBreakdown[0].rateBp'] });
    expect(linesFromStored(s, 'net').lines[0]).toMatchObject({ rateTyped: false, taxTyped: true });
    const t = stored(rows([2000, 3333, 667]), { derivedFields: ['taxBreakdown[0].tax'] });
    expect(linesFromStored(t, 'net').lines[0]).toMatchObject({ rateTyped: true, taxTyped: false });
    // a rate that the amounts cannot give (5 % printed, amounts say 4,9 %) stays typed
    const odd = stored(rows([500, 100000, 4900]), { derivedFields: ['taxBreakdown[0].rateBp'] });
    expect(linesFromStored(odd, 'net').lines[0]).toMatchObject({ rateTyped: true, taxTyped: true });
    roundTrips(odd);
  });
  it('printed totals that differ from the sums open the override with the differing ones filled in; matching ones do not', () => {
    const loaded = linesFromStored(stored(rows([2000, 333, 67]), { gross: 401 }), 'gross');
    expect(loaded.override).toEqual({ open: true, net: '', tax: '', gross: '4,01' });
    roundTrips(stored(rows([2000, 333, 67]), { gross: 401 }));
    roundTrips(stored(rows([2000, 333, 67]), { net: 400, tax: 60 }));
  });
  it('a null or unlabelled total is not compared', () => {
    expect(linesFromStored(stored(rows([2000, 333, 67]), { net: null, tax: null }), 'gross').override.open).toBe(false);
  });
  it('no rows but a gross total: one line with the gross amount and an empty pair', () => {
    const loaded = linesFromStored({ checked: true, net: null, tax: null, gross: 1234, rows: [], derivedFields: [] }, 'net');
    expect(loaded.lines).toEqual([{ amount: '12,34', mode: 'gross', rate: '', rateTyped: false, tax: '', taxTyped: false }]);
    expect(loaded.override.open).toBe(false);
  });
});

describe('text handling shared with the form', () => {
  it('parses and formats amounts and rates', () => {
    expect(parseAmount('1.234,56')).toEqual({ ok: true, value: 123456 });
    expect(parseAmount('1.234')).toEqual({ ok: false, code: 'ambiguousAmount' });
    expect(parseRate('4,9')).toEqual({ ok: true, value: 490 });
    expect(formatAmount(-5)).toBe('-0,05');
    expect(formatRate(490)).toBe('4,9');
    expect(formatRate(2000)).toBe('20');
  });
});

describe('one implementation for server and page', () => {
  it('the source text shipped to the page is self-contained and gives the same answers as the module', () => {
    expect(KIT_SOURCE).not.toMatch(/`|\$\{|<\/script/i); // nothing that could break the page's script block
    const shipped = (0, eval)(KIT_SOURCE) as typeof kit;
    const lines = [line('4,00', 'gross', { rate: '20' }), line('15,02', 'net', { tax: '3,00' }), line('-11,90', 'gross', { tax: '-1,90' }), line('1', 'net')];
    for (const l of lines) expect(shipped.evalLine(l)).toEqual(evalLine(l));
    expect(shipped.evalBlock({ lines })).toEqual(evalBlock({ lines }));
    const s: StoredAmounts = { checked: true, net: 333, tax: 67, gross: 401, rows: [{ rateBp: 2000, base: 333, tax: 67 }], derivedFields: [] };
    expect(shipped.linesFromStored(s, 'gross')).toEqual(linesFromStored(s, 'gross'));
    expect(createMoneyKit().formatAmount(1234)).toBe('12,34');
  });
});
