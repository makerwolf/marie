import { describe, expect, it } from 'vitest';
import { missingLine, totalsView, type TotalsInput } from './receiptTotalsModel';

const sums = { net: 10_000, tax: 2000, gross: 12_000 };
const view = (change: Partial<TotalsInput> = {}) => totalsView({ sums, lineCount: 1, document: null, expense: true, hasUntaxedLine: false, ...change });
const doc = (net: number | null, tax: number | null, gross: number | null) => ({ net, tax, gross });

describe('totalsView', () => {
  it('says nothing about a match when nothing is known of the document', () => {
    expect(view()).toEqual({ kind: 'rows', sums, match: null });
    expect(view({ sums: null, document: doc(null, null, 12_000) })).toEqual({ kind: 'rows', sums: null, match: null });
  });

  it('matches exactly, or apart from one minor unit per line', () => {
    expect(view({ document: doc(10_000, 2000, 12_000) })).toMatchObject({ kind: 'rows', match: 'exact' });
    expect(view({ document: doc(null, null, 12_001) })).toMatchObject({ kind: 'rows', match: 'rounding' });
    expect(view({ document: doc(null, null, 12_002), lineCount: 2 })).toMatchObject({ kind: 'rows', match: 'rounding' });
    expect(view({ document: doc(null, null, 12_002) })).toMatchObject({ kind: 'differs' });
  });

  it('names a difference of the gross amount by its direction, else of the tax, else of the net amount', () => {
    expect(view({ document: doc(null, null, 12_500) })).toEqual({ kind: 'differs', sums, field: 'gross', title: 'missing', document: 12_500, recorded: 12_000 });
    expect(view({ document: doc(null, null, 11_000) })).toMatchObject({ title: 'excess' });
    expect(view({ document: doc(null, null, -12_000) })).toMatchObject({ title: 'other' });
    expect(view({ document: doc(10_400, 1600, 12_000) })).toMatchObject({ field: 'tax', title: 'tax', document: 1600, recorded: 2000 });
    expect(view({ document: doc(10_400, null, 12_000) })).toMatchObject({ field: 'net', title: 'net' });
  });

  it('knows the state without lines, with the gross amount put together from net and tax', () => {
    expect(view({ sums: null, lineCount: 0, document: doc(null, null, 12_000) })).toEqual({ kind: 'empty', field: 'gross', value: 12_000 });
    expect(view({ sums: null, lineCount: 0, document: doc(10_000, 2000, null) })).toEqual({ kind: 'empty', field: 'gross', value: 12_000 });
    expect(view({ sums: null, lineCount: 0, document: doc(10_000, null, null) })).toEqual({ kind: 'empty', field: 'net', value: 10_000 });
    expect(view({ sums: null, lineCount: 0 })).toMatchObject({ kind: 'rows' });
  });

  it('takes VAT that is not deducted as no difference: an expense, a code without tax and the whole gross amount', () => {
    const untaxed = { sums: { net: 12_000, tax: 0, gross: 12_000 }, document: doc(10_000, 2000, 12_000), hasUntaxedLine: true };
    expect(view(untaxed)).toMatchObject({ kind: 'notDeducted', gross: 12_000, tax: 2000, match: 'exact' });
    expect(view({ ...untaxed, expense: false })).toMatchObject({ kind: 'differs', field: 'tax' });
    expect(view({ ...untaxed, hasUntaxedLine: false })).toMatchObject({ kind: 'differs' });
    expect(view({ ...untaxed, document: doc(10_000, 2000, 13_000) })).toMatchObject({ kind: 'differs', field: 'gross' });
    expect(view({ ...untaxed, document: doc(null, 2000, null) })).toMatchObject({ kind: 'differs', field: 'tax' });
  });
});

describe('missingLine', () => {
  it('holds the difference, with the tax only when it fits an offered rate', () => {
    expect(missingLine(doc(null, 3000, 18_000), sums, 18_000, [1000, 2000])).toEqual({ gross: 6000, tax: 1000 });
    expect(missingLine(doc(null, 2000, 18_000), sums, 18_000, [2000])).toEqual({ gross: 6000, tax: null });
    expect(missingLine(doc(null, null, 18_000), sums, 18_000, [2000])).toEqual({ gross: 6000, tax: null });
    expect(missingLine(doc(10_000, 2000, 12_000), null, 12_000, [2000])).toEqual({ gross: 12_000, tax: 2000 });
  });
});
