import { describe, expect, it } from 'vitest';
import { sampleReceipt } from '../testing.js';
import type { TruthFile } from '../schema.js';
import { buildTruth, changedFields, consistencyHints, formatAmount, formatDate, formatRate, parseAmount, parseDate, parseRate, toFormInput, type FormInput } from './form.js';

const original = (extra: Partial<TruthFile> = {}): TruthFile => ({ ...sampleReceipt(), ...extra });
const value = (text: string): FormInput[keyof FormInput] => ({ state: 'value', text });

describe('parseAmount', () => {
  it.each([
    ['12,50', 1250], ['12.50', 1250], ['1.234,56', 123456], ['1,234.56', 123456], ['12', 1200], ['0,05', 5], ['-3,5', -350],
    ['1.234.567', 123456700], ['12,5 €', 1250], [' 7 ', 700], ['-0', 0],
  ])('%s', (text, cents) => {
    expect(parseAmount(text)).toEqual({ ok: true, value: cents });
  });
  it.each([['1.234'], ['1,234'], ['1,2,3'], ['12,345.6,7'], ['abc'], [''], ['1.23,4.5'], ['12,'], ['1.2345,00'], ['0.1.234']])('rejects %s', (text) => {
    expect(parseAmount(text).ok).toBe(false);
  });
  it('is exact for values that floats get wrong', () => {
    expect(parseAmount('0,29')).toEqual({ ok: true, value: 29 });
    expect(parseAmount('1.005,15')).toEqual({ ok: true, value: 100515 });
  });
  it('round-trips through formatAmount', () => {
    for (const cents of [0, 5, 100, 1250, -350, 123456]) expect(parseAmount(formatAmount(cents))).toEqual({ ok: true, value: cents });
  });
});

describe('parseDate, parseRate', () => {
  it('accepts German and ISO dates and rejects impossible ones', () => {
    expect(parseDate('01.04.2026')).toEqual({ ok: true, value: '2026-04-01' });
    expect(parseDate('1.4.2026')).toEqual({ ok: true, value: '2026-04-01' });
    expect(parseDate('2026-04-01')).toEqual({ ok: true, value: '2026-04-01' });
    expect(parseDate('31.02.2026').ok).toBe(false);
    expect(parseDate('01.04.26').ok).toBe(false);
    expect(formatDate('2026-04-01')).toBe('01.04.2026');
  });
  it('parses rates to basis points', () => {
    expect(parseRate('20')).toEqual({ ok: true, value: 2000 });
    expect(parseRate('7,5 %')).toEqual({ ok: true, value: 750 });
    expect(parseRate('10.25')).toEqual({ ok: true, value: 1025 });
    expect(parseRate('101').ok).toBe(false);
    expect(parseRate('x').ok).toBe(false);
    expect([2000, 750, 725, 0].map(formatRate)).toEqual(['20', '7,5', '7,25', '0']);
  });
});

describe('buildTruth', () => {
  it('keeps the original when the form is empty and reports no changes', () => {
    const o = original();
    const built = buildTruth({}, o, { requireCritical: true });
    expect(built).toMatchObject({ ok: true, changedFields: [] });
    expect(built.ok && built.truth).toEqual(o);
  });
  it('round-trips toFormInput for every field', () => {
    const o = original({ serviceDate: { from: '2026-03-01', to: '2026-03-31' } });
    const built = buildTruth(toFormInput(o), o, { requireCritical: true });
    expect(built.ok && built.truth).toEqual(o);
  });
  it('stores edits as minor units and ISO dates and lists changed fields', () => {
    const built = buildTruth(
      { gross: value('1.234,50'), issueDate: value('2.3.2026'), dueDate: { state: 'null' }, taxBreakdown: { state: 'value', rows: [{ rate: '20', base: '1.028,75', tax: '205,75' }, { rate: '', base: '', tax: '' }] } },
      original(),
      { requireCritical: true },
    );
    expect(built.ok).toBe(true);
    if (!built.ok) return;
    expect(built.truth).toMatchObject({ gross: 123450, issueDate: '2026-03-02', dueDate: null, taxBreakdown: [{ rateBp: 2000, base: 102875, tax: 20575 }] });
    expect(built.changedFields).toEqual(['issueDate', 'dueDate', 'gross', 'taxBreakdown']);
  });
  it('reports a code per field, with the row for tables', () => {
    const built = buildTruth(
      { gross: value('1,234'), issueDate: value('31.02.2026'), supplierName: value('  '), net: { state: 'null' }, currency: { state: 'null' }, taxBreakdown: { state: 'value', rows: [{ rate: '20', base: 'x', tax: '1' }] } },
      original(),
      { requireCritical: true },
    );
    expect(built).toMatchObject({
      ok: false,
      errors: {
        gross: { code: 'ambiguousAmount' },
        issueDate: { code: 'invalidDate' },
        supplierName: { code: 'required' },
        currency: { code: 'notNullable' },
        taxBreakdown: { code: 'invalidAmount', row: 0, column: 'base' },
      },
    });
    expect(built.ok ? [] : Object.keys(built.errors)).not.toContain('net');
  });
  it('flags a half-filled table row', () => {
    const built = buildTruth({ taxBreakdown: { state: 'value', rows: [{ rate: '20', base: '', tax: '1' }] } }, original(), { requireCritical: true });
    expect(built).toMatchObject({ ok: false, errors: { taxBreakdown: { code: 'incompleteRow', row: 0, column: 'base' } } });
  });
  it('marks unchecked fields as unlabelled with the placeholder, and requires the critical ones for verified', () => {
    const o = original();
    const built = buildTruth({ iban: { state: 'unchecked' }, supplierAddress: { state: 'unchecked' } }, o, { requireCritical: true });
    expect(built.ok && built.truth).toEqual({ ...o, unlabelled: ['supplierAddress', 'iban'] });
    expect(built.ok && built.changedFields).toEqual(['supplierAddress', 'iban']);
    expect(buildTruth({ gross: { state: 'unchecked' } }, o, { requireCritical: true })).toMatchObject({ ok: false, errors: { gross: { code: 'criticalUnchecked' } } });
  });
  it('turns an unlabelled field into a labelled one by filling it in, and counts it as changed', () => {
    const o = original({ unlabelled: ['dueDate'], dueDate: null });
    const built = buildTruth({ dueDate: value('14.04.2026') }, o, { requireCritical: true });
    expect(built.ok && built.truth.dueDate).toBe('2026-04-14');
    expect(built.ok && built.truth.unlabelled).toBeUndefined();
    expect(built.ok && built.changedFields).toEqual(['dueDate']);
  });
  it('handles service periods and lines', () => {
    const built = buildTruth(
      { serviceDate: { state: 'value', from: '01.03.2026', to: '' }, lines: { state: 'value', rows: [{ description: 'Tee', amount: '2,40', rate: '10', basis: '' }] } },
      original(),
      { requireCritical: true },
    );
    expect(built.ok && built.truth).toMatchObject({ serviceDate: { from: '2026-03-01', to: '2026-03-01' }, lines: [{ description: 'Tee', amount: 240, rateBp: 1000, basis: 'net' }] });
  });
  it('detects changes against the original, not against the previous review', () => {
    const o = original();
    expect(changedFields(o, { ...o, supplierName: 'Anders GmbH' })).toEqual(['supplierName']);
  });
});

describe('consistencyHints', () => {
  it('is silent for a consistent receipt', () => {
    expect(consistencyHints(original())).toEqual([]);
  });
  it('reports each broken relation, within one cent per row', () => {
    const hints = consistencyHints(original({ net: 10001, tax: 1999, gross: 12100, taxBreakdown: [{ rateBp: 2000, base: 10000, tax: 2001 }] }));
    expect(hints.map((h) => h.code)).toEqual(['baseSumNet', 'taxSumTax', 'netPlusTaxGross']);
    expect(consistencyHints(original({ taxBreakdown: [{ rateBp: 2000, base: 10000, tax: 2001 }], tax: 2001, gross: 12001 })).map((h) => h.code)).toEqual([]);
    expect(consistencyHints(original({ taxBreakdown: [{ rateBp: 2000, base: 10000, tax: 2002 }], tax: 2002, gross: 12002 }))).toEqual([{ code: 'rateTimesBase', row: 0, expected: '20,00', actual: '20,02' }]);
  });
  it('skips unlabelled and null values', () => {
    expect(consistencyHints(original({ net: null, tax: null }))).toEqual([]);
    expect(consistencyHints(original({ net: 1, unlabelled: ['net'] }))).toEqual([]);
  });
});
