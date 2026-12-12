import { OutsideKnowledgeError } from '@marie/country-api';
import { describe, expect, it } from 'vitest';
import { austria } from './index.js';

const rules = austria.recapitulativeStatement;
if (rules === undefined) throw new Error('Austria has a recapitulative statement.');

describe('country module AT: the recapitulative statement rules (ADR-0051 slice 5)', () => {
  it('reports by the month, by the quarter for whoever files the VAT return by quarter and for a small business', () => {
    expect(rules.periodKind({ schemeKey: 'AT:standard', vatFilingFrequency: 'monthly' })).toBe('month');
    expect(rules.periodKind({ schemeKey: 'AT:standard', vatFilingFrequency: 'quarterly' })).toBe('quarter');
    expect(rules.periodKind({ schemeKey: 'AT:small_business', vatFilingFrequency: 'none' })).toBe('quarter');
    expect(rules.periodKind({ schemeKey: 'AT:small_business', vatFilingFrequency: 'monthly' })).toBe('quarter');
  });

  it('puts a service in the period of its performance, whatever the invoice date', () => {
    const input = { kind: 'service' as const, issueDate: '2026-05-03', supplyDate: '2026-03-20' };
    expect(rules.periodOf({ ...input, periodKind: 'month' })).toEqual({ kind: 'month', year: 2026, number: 3 });
    expect(rules.periodOf({ ...input, periodKind: 'quarter' })).toEqual({ kind: 'quarter', year: 2026, number: 1 });
    // invoiced before the performance: still the month of the performance
    expect(rules.periodOf({ kind: 'service', periodKind: 'month', issueDate: '2026-02-01', supplyDate: '2026-04-10' })).toEqual({ kind: 'month', year: 2026, number: 4 });
  });

  it('puts goods in the period of the invoice, at the latest in the period in which the month after the supply ends', () => {
    const goods = (issueDate: string, supplyDate: string, periodKind: 'month' | 'quarter') => rules.periodOf({ kind: 'goods', periodKind, issueDate, supplyDate });
    // invoice in the supply month, or the month after: the invoice decides
    expect(goods('2026-03-28', '2026-03-20', 'month')).toEqual({ kind: 'month', year: 2026, number: 3 });
    expect(goods('2026-04-10', '2026-03-20', 'month')).toEqual({ kind: 'month', year: 2026, number: 4 });
    // a late invoice (two months after the supply) is capped at the month after the supply
    expect(goods('2026-06-10', '2026-03-20', 'month')).toEqual({ kind: 'month', year: 2026, number: 4 });
    // an invoice before the supply is reported when it is issued
    expect(goods('2026-02-20', '2026-03-20', 'month')).toEqual({ kind: 'month', year: 2026, number: 2 });
    // across the turn of the year
    expect(goods('2027-03-01', '2026-12-20', 'month')).toEqual({ kind: 'month', year: 2027, number: 1 });
    // quarters: a supply in the first two months stays in its quarter however late the invoice is, one in the last month follows the invoice up to the next quarter
    expect(goods('2026-09-15', '2026-04-20', 'quarter')).toEqual({ kind: 'quarter', year: 2026, number: 2 });
    expect(goods('2026-08-15', '2026-05-20', 'quarter')).toEqual({ kind: 'quarter', year: 2026, number: 2 });
    expect(goods('2026-06-28', '2026-06-20', 'quarter')).toEqual({ kind: 'quarter', year: 2026, number: 2 });
    expect(goods('2026-07-05', '2026-06-20', 'quarter')).toEqual({ kind: 'quarter', year: 2026, number: 3 });
    expect(goods('2026-11-05', '2026-06-20', 'quarter')).toEqual({ kind: 'quarter', year: 2026, number: 3 });
    expect(goods('2027-01-20', '2026-12-20', 'quarter')).toEqual({ kind: 'quarter', year: 2027, number: 1 });
  });

  it('types whole units, cutting the cents off and never rounding', () => {
    expect(rules.wholeUnits(99_99)).toBe(99);
    expect(rules.wholeUnits(270_889_275)).toBe(2_708_892);
    expect(rules.wholeUnits(99)).toBe(0);
    expect(rules.wholeUnits(-1_50)).toBe(-1);
  });

  it('is due at the end of the month that follows the period', () => {
    expect(rules.dueDate({ kind: 'month', year: 2026, number: 1 })).toBe('2026-02-28');
    expect(rules.dueDate({ kind: 'month', year: 2028, number: 1 })).toBe('2028-02-29');
    expect(rules.dueDate({ kind: 'month', year: 2026, number: 12 })).toBe('2027-01-31');
    expect(rules.dueDate({ kind: 'quarter', year: 2026, number: 1 })).toBe('2026-04-30');
    expect(rules.dueDate({ kind: 'quarter', year: 2026, number: 4 })).toBe('2027-01-31');
  });

  it('knows the dates of a period, files nothing for an empty one and cites sources', () => {
    expect(rules.periodDates({ kind: 'quarter', year: 2026, number: 2 })).toEqual({ from: '2026-04-01', to: '2026-06-30' });
    expect(rules.periodDates({ kind: 'month', year: 2027, number: 2 })).toEqual({ from: '2027-02-01', to: '2027-02-28' });
    expect(() => rules.periodDates({ kind: 'month', year: 2026, number: 13 })).toThrow(RangeError);
    expect(rules.emptyPeriodFiled).toBe(false);
    expect(rules.formName['de-AT']).toContain('Zusammenfassende Meldung');
    expect(rules.sources.length).toBeGreaterThan(0);
    for (const source of rules.sources) expect(source.reviewedByTaxAdvisor).toBe(false);
  });

  it('refuses a date outside the years it knows', () => {
    expect(() => rules.periodOf({ kind: 'service', periodKind: 'month', issueDate: '2028-01-05', supplyDate: '2028-01-05' })).toThrow(OutsideKnowledgeError);
    expect(() => rules.periodOf({ kind: 'service', periodKind: 'month', issueDate: '2025-12-05', supplyDate: '2025-12-05' })).toThrow(OutsideKnowledgeError);
  });

  it('knows the VAT ID prefixes of the 27 member states, Greece as EL, and XI for goods only', () => {
    const states = ['AT', 'BE', 'BG', 'CY', 'CZ', 'DE', 'DK', 'EE', 'EL', 'ES', 'FI', 'FR', 'HR', 'HU', 'IE', 'IT', 'LT', 'LU', 'LV', 'MT', 'NL', 'PL', 'PT', 'RO', 'SE', 'SI', 'SK'];
    expect(states).toHaveLength(27);
    for (const state of states) expect(rules.isReportableVatIdPrefix(state, 'service')).toBe(true);
    for (const other of ['CH', 'GB', 'NO', 'US', 'GR', 'XX']) expect(rules.isReportableVatIdPrefix(other, 'goods')).toBe(false);
    expect(rules.isReportableVatIdPrefix('XI', 'goods')).toBe(true);
    expect(rules.isReportableVatIdPrefix('XI', 'triangular')).toBe(false);
    expect(rules.isReportableVatIdPrefix('XI', 'service')).toBe(false);
  });
});
