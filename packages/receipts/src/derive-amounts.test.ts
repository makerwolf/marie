import { describe, expect, it } from 'vitest';
import { evalBlock, evalLine, parseAmount, parseRate, type LineInput } from './derive-amounts.js';

const line = (overrides: Partial<LineInput>): LineInput => ({ amount: '', mode: 'gross', rate: '', rateTyped: false, tax: '', taxTyped: false, ...overrides });

describe('amounts as typed in Austria', () => {
  it.each([
    ['12', 1200],
    ['12,5', 1250],
    ['12,50', 1250],
    ['12.50', 1250],
    ['1.234,56', 123_456],
    ['1,234.56', 123_456],
    ['1.234.567', 123_456_700],
    ['-3,5', -350],
    ['0,05', 5],
  ])('%s is %i minor units', (text, cents) => {
    expect(parseAmount(text)).toEqual({ ok: true, value: cents });
  });

  it('refuses currency symbols and codes unless the matching receipt currency is given', () => {
    for (const sample of ['12 €', '€ 12,50', '12,50 EUR', '$12.50', 'USD 12.50', 'CHF 1,234.56']) {
      expect(parseAmount(sample)).toEqual({ ok: false, code: 'invalidAmount' });
    }
    expect(parseAmount('12 €', 'EUR')).toEqual({ ok: true, value: 1200 });
    expect(parseAmount('€ 12,50', 'EUR')).toEqual({ ok: true, value: 1250 });
    expect(parseAmount('-€ 12,50', 'EUR')).toEqual({ ok: true, value: -1250 });
    expect(parseAmount('€ -12,50', 'EUR')).toEqual({ ok: true, value: -1250 });
    expect(parseAmount('12,50 EUR', 'EUR')).toEqual({ ok: true, value: 1250 });
    expect(parseAmount('EUR 12,50', 'EUR')).toEqual({ ok: true, value: 1250 });
    expect(parseAmount('12,50 eur', 'EUR')).toEqual({ ok: true, value: 1250 });
    for (const wrongForEur of ['$12.50', 'USD 12.50', 'CHF 1,234.56', '£12.50', 'EUR 12,50 EUR', '€ 12,50 EUR']) {
      expect(parseAmount(wrongForEur, 'EUR')).toEqual({ ok: false, code: 'invalidAmount' });
    }
    expect(parseAmount('$12.50', 'USD')).toEqual({ ok: true, value: 1250 });
    expect(parseAmount('-$12.50', 'USD')).toEqual({ ok: true, value: -1250 });
    expect(parseAmount('USD 12.50', 'USD')).toEqual({ ok: true, value: 1250 });
    expect(parseAmount('12.50 USD', 'USD')).toEqual({ ok: true, value: 1250 });
    for (const wrongForUsd of ['12,50 €', '12,50 EUR', 'CHF 12.50']) {
      expect(parseAmount(wrongForUsd, 'USD')).toEqual({ ok: false, code: 'invalidAmount' });
    }
    expect(parseAmount('CHF 1,234.56', 'CHF')).toEqual({ ok: true, value: 123_456 });
    expect(parseAmount('1,234.56 CHF', 'CHF')).toEqual({ ok: true, value: 123_456 });
    expect(parseAmount('$12.50', 'CHF')).toEqual({ ok: false, code: 'invalidAmount' });
    expect(parseAmount('12,50 €', 'CHF')).toEqual({ ok: false, code: 'invalidAmount' });
  });

  it('refuses a bare 1.234 as ambiguous, and 1,234 too', () => {
    expect(parseAmount('1.234')).toEqual({ ok: false, code: 'ambiguousAmount' });
    expect(parseAmount('1,234')).toEqual({ ok: false, code: 'ambiguousAmount' });
  });

  it.each(['', 'abc', '1.2.3,4', '12,345,67', '1,2345', '--1', '1e5'])('refuses %j', (text) => {
    expect(parseAmount(text).ok).toBe(false);
  });

  it('rates', () => {
    expect(parseRate('20')).toEqual({ ok: true, value: 2000 });
    expect(parseRate('20 %')).toEqual({ ok: true, value: 2000 });
    expect(parseRate('5,5')).toEqual({ ok: true, value: 550 });
    expect(parseRate('101').ok).toBe(false);
    expect(parseRate('abc').ok).toBe(false);
  });
});

describe('one line', () => {
  it('gross amount and rate: net and tax with half-away-from-zero rounding', () => {
    const result = evalLine(line({ amount: '12,00', rate: '20', rateTyped: true }));
    expect(result).toMatchObject({ complete: true, net: 1000, tax: 200, gross: 1200, rateBp: 2000, derived: ['net', 'tax'] });
    // 10,05 gross at 20 %: net 8,375 -> 8,38 (half away from zero), tax 1,67.
    expect(evalLine(line({ amount: '10,05', rate: '20', rateTyped: true }))).toMatchObject({ net: 838, tax: 167, gross: 1005 });
  });

  it('net amount and rate', () => {
    expect(evalLine(line({ amount: '10,05', mode: 'net', rate: '20', rateTyped: true }))).toMatchObject({ net: 1005, tax: 201, gross: 1206 });
  });

  it('gross amount and tax: the rate is found, and snapped to a whole percent when the printed amounts are rounded', () => {
    expect(evalLine(line({ amount: '12,00', tax: '2,00', taxTyped: true }))).toMatchObject({ net: 1000, rateBp: 2000, derived: ['net', 'rate'], snappedFromBp: null });
    // 1,99 tax on 9,99 net is 19.92 %: whole 20 % gives 2,00, not 1,99, so the rate stays one decimal.
    expect(evalLine(line({ amount: '11,98', tax: '1,99', taxTyped: true }))).toMatchObject({ net: 999, rateBp: expect.any(Number) });
    expect(evalLine(line({ amount: '4,90', tax: '0,49', taxTyped: true, mode: 'net' })).rateBp).toBe(1000);
  });

  it('the typed side of the pair wins; the other one is ignored', () => {
    const typedTax = evalLine(line({ amount: '12,00', rate: '10', rateTyped: false, tax: '2,00', taxTyped: true }));
    expect(typedTax.rateBp).toBe(2000);
    const typedRate = evalLine(line({ amount: '12,00', rate: '20', rateTyped: true, tax: '9,99', taxTyped: false }));
    expect(typedRate.tax).toBe(200);
  });

  it('a negative line (credit) keeps the sign through the rounding', () => {
    expect(evalLine(line({ amount: '-12,00', rate: '20', rateTyped: true }))).toMatchObject({ net: -1000, tax: -200, gross: -1200 });
  });

  it('names what is wrong, per field', () => {
    expect(evalLine(line({ amount: '1.234', rate: '20', rateTyped: true })).errors).toEqual({ amount: 'ambiguousAmount' });
    expect(evalLine(line({ amount: '12', rate: 'x', rateTyped: true })).errors).toEqual({ rate: 'invalidRate' });
    expect(evalLine(line({ amount: '12' })).errors).toEqual({ rate: 'rateOrTax', tax: 'rateOrTax' });
    expect(evalLine(line({ rate: '20', rateTyped: true })).errors).toEqual({ amount: 'required' });
    expect(evalLine(line({})).blank).toBe(true);
  });

  it('does not overflow', () => {
    const huge = evalLine(line({ amount: '90071992547409,90', rate: '20', rateTyped: true }));
    expect(huge.complete).toBe(true);
    expect(evalLine(line({ amount: '999999999999999999', rate: '20', rateTyped: true })).complete).toBe(false);
  });
});

describe('the block', () => {
  it('totals are the sums of the lines (two rates, entered gross)', () => {
    const block = evalBlock({
      lines: [line({ amount: '12,00', rate: '20', rateTyped: true }), line({ amount: '5,50', rate: '10', rateTyped: true })],
    });
    expect(block.ok).toBe(true);
    expect(block.sums).toEqual({ net: 1000 + 500, tax: 200 + 50, gross: 1750 });
    expect(block.totals).toEqual(block.sums);
  });

  it('a printed total is only compared: the difference is reported, the totals take the printed value', () => {
    const block = evalBlock({ lines: [line({ amount: '12,00', rate: '20', rateTyped: true })], override: { net: '', tax: '', gross: '12,10' } });
    expect(block.sums?.gross).toBe(1200);
    expect(block.totals?.gross).toBe(1210);
    expect(block.overrideDiff).toEqual({ net: 0, tax: 0, gross: 10 });
  });

  it('a bare 1.234 in a printed total is refused too', () => {
    expect(evalBlock({ lines: [line({ amount: '12', rate: '20', rateTyped: true })], override: { net: '', tax: '', gross: '1.234' } }).overrideErrors).toEqual({ gross: 'ambiguousAmount' });
  });

  it('blank lines are ignored; one wrong line makes the block not ok but the other lines are still calculated', () => {
    const block = evalBlock({ lines: [line({}), line({ amount: '12', rate: '20', rateTyped: true }), line({ amount: 'x', rate: '20', rateTyped: true })] });
    expect(block.ok).toBe(false);
    expect(block.sums?.gross).toBe(1200);
  });

  it('no complete line: no totals', () => {
    expect(evalBlock({ lines: [line({})] })).toMatchObject({ sums: null, totals: null, ok: false });
  });

  it('passes receipt currency into line and override parsing', () => {
    const okBlock = evalBlock({
      currency: 'EUR',
      lines: [line({ amount: '12,00 €', rate: '20', rateTyped: true, tax: '2,00 €', taxTyped: false })],
      override: { net: '', tax: '', gross: '12,00 EUR' },
    });
    expect(okBlock.ok).toBe(true);
    expect(okBlock.totals).toEqual({ net: 1000, tax: 200, gross: 1200 });

    const mismatch = evalBlock({
      currency: 'EUR',
      lines: [line({ amount: '$12.00', rate: '20', rateTyped: true })],
      override: { net: '', tax: '', gross: 'USD 12.00' },
    });
    expect(mismatch.ok).toBe(false);
    expect(mismatch.lines[0]?.errors).toEqual({ amount: 'invalidAmount' });
    expect(mismatch.overrideErrors).toEqual({ gross: 'invalidAmount' });
  });
});
