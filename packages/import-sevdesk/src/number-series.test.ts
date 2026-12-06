import { describe, expect, it } from 'vitest';
import { convertFormat, proposeSeries, proposeSeriesAll, sampleOf } from './number-series.js';
import { summarizeNumbers } from './open-invoices.js';

const record = (forObject: string, type: string, format: string, nextSequence: string) => ({ id: '1', forObject, type, format, nextSequence });
const invoiceRecord = (format: string, next: string) => record('Invoice', 'RE', format, next);

describe('convertFormat', () => {
  it('converts the counter and the year tokens', () => {
    expect(convertFormat('%NUMBER')?.template).toBe('{seq:#}');
    expect(convertFormat('RE-%YY-%NUMBER')?.template).toBe('RE-{YY}-{seq:#}');
    expect(convertFormat('RE-%YYYY/%NUMBER')?.template).toBe('RE-{YYYY}/{seq:#}');
  });

  it.each(['RE-%YY-%MONTH-%NUMBER', 'RE-%NUMBER-%NUMBER', 'RE-%YY', '', 'RE-{x}-%NUMBER', 'RE-%-%NUMBER', 'RE-%number', 'RE-%YYY-%NUMBER'])('does not convert %j', (format) => {
    expect(convertFormat(format)).toBeNull();
  });
});

describe('proposeSeries', () => {
  const formats = summarizeNumbers(['RE-25-0007', 'RE-25-0031', 'RE-26-0002', 'RE-26-0040', 'ST-26-0001']);

  it('takes the width from the newest numbers that fit, with the year as a wildcard, and continues after the highest counter', () => {
    expect(proposeSeries([invoiceRecord('RE-%YY-%NUMBER', '12')], 'invoice', formats, 2026)).toEqual({ status: 'proposal', pattern: 'RE-{YY}-{seq:4}', reset: 'never', nextValue: 41 });
  });

  it('guards against the numbers of the same year only: a counter set back at the turn of the year is taken as it is', () => {
    expect(proposeSeries([invoiceRecord('RE-%YY-%NUMBER', '1')], 'invoice', formats, 2027)).toMatchObject({ pattern: 'RE-{YY}-{seq:4}', nextValue: 1 });
    expect(proposeSeries([invoiceRecord('RE-%NUMBER', '1')], 'invoice', summarizeNumbers(['RE-0007', 'RE-0031']), 2027)).toMatchObject({ nextValue: 32 });
  });

  it('keeps the next value of the old system when it is larger', () => {
    expect(proposeSeries([invoiceRecord('RE-%YY-%NUMBER', '100')], 'invoice', formats, 2026)).toMatchObject({ nextValue: 100 });
  });

  it('takes the digits of the next value as the width when no old number fits', () => {
    expect(proposeSeries([invoiceRecord('XX-%NUMBER', '0042')], 'invoice', formats, 2026)).toEqual({ status: 'proposal', pattern: 'XX-{seq:4}', reset: 'never', nextValue: 42 });
    expect(proposeSeries([invoiceRecord('%NUMBER', '7')], 'invoice', [], 2026)).toEqual({ status: 'proposal', pattern: '{seq:1}', reset: 'never', nextValue: 7 });
  });

  it('proposes the estimate series from the digits of the next value', () => {
    expect(proposeSeries([record('Order', 'AN', 'AN-%YYYY-%NUMBER', '0005')], 'estimate', null, 2026)).toEqual({ status: 'proposal', pattern: 'AN-{YYYY}-{seq:4}', reset: 'never', nextValue: 5 });
  });

  it('gives a reason when there is no proposal', () => {
    expect(proposeSeries([], 'invoice', formats, 2026)).toEqual({ status: 'none', reason: 'sequence_missing' });
    expect(proposeSeries([record('Order', 'AN', 'AN-%NUMBER', '1')], 'invoice', formats, 2026)).toEqual({ status: 'none', reason: 'sequence_missing' });
    expect(proposeSeries([invoiceRecord('RE-%YY-%MONTH-%NUMBER', '1')], 'invoice', formats, 2026)).toEqual({ status: 'none', reason: 'sequence_format_unknown' });
    expect(proposeSeries([invoiceRecord('RE-%NUMBER', 'x1')], 'invoice', formats, 2026)).toEqual({ status: 'none', reason: 'sequence_next_unreadable' });
    expect(proposeSeries([invoiceRecord('RE-%NUMBER', '0')], 'invoice', formats, 2026)).toEqual({ status: 'none', reason: 'sequence_next_unreadable' });
    expect(proposeSeries([invoiceRecord('RE-%NUMBER', '1234567890')], 'invoice', [], 2026)).toEqual({ status: 'none', reason: 'sequence_counter_too_wide' });
    expect(proposeSeries([invoiceRecord('RE-%NUMBER', '1'), invoiceRecord('RE-%YY-%NUMBER', '1')], 'invoice', formats, 2026)).toEqual({ status: 'none', reason: 'sequence_ambiguous' });
    expect(proposeSeries([{ forObject: 5, type: null }], 'invoice', formats, 2026)).toEqual({ status: 'none', reason: 'sequence_missing' });
  });

  it('proposes both scopes', () => {
    const all = proposeSeriesAll([invoiceRecord('RE-%NUMBER', '1')], [], [], 2026);
    expect(all.invoice.status).toBe('proposal');
    expect(all.estimate).toEqual({ status: 'none', reason: 'sequence_missing' });
  });
});

describe('sampleOf', () => {
  it('prints a pattern for a counter and a year', () => {
    expect(sampleOf('RE-{YY}-{seq:4}', 12, 2026)).toBe('RE-26-0012');
    expect(sampleOf('{YYYY}/{seq:2}', 3, 2026)).toBe('2026/03');
  });
});
