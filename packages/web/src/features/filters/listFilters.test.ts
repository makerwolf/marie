import { describe, expect, it } from 'vitest';
import { PERIOD_THIS_YEAR, type Period } from './period';
import { activeFilterCount, effectiveDateField, listFiltersToSearch, parseListFilters, withoutListFilterKeys, type ListFilterOptions, type ListFilters } from './listFilters';

const FULL: ListFilterOptions = { dateFields: ['payment', 'supply'], directions: ['in', 'out'], amount: true, missing: true };

describe('reading the URL', () => {
  it('opens at the default period without any key', () => {
    expect(parseListFilters({}, FULL)).toEqual({ period: { kind: 'all' } });
    expect(parseListFilters({}, { defaultPeriod: PERIOD_THIS_YEAR })).toEqual({ period: PERIOD_THIS_YEAR });
  });

  it('reads presets, a named month and quarter, and custom days', () => {
    expect(parseListFilters({ period: 'last-quarter' }, FULL).period).toEqual({ kind: 'preset', preset: 'lastQuarter' });
    expect(parseListFilters({ period: '2026-03' }, FULL).period).toEqual({ kind: 'month', year: 2026, month: 3 });
    expect(parseListFilters({ period: '2026-Q1' }, FULL).period).toEqual({ kind: 'quarter', year: 2026, quarter: 1 });
    expect(parseListFilters({ period: 'custom', from: '2026-03-01', to: '2026-03-15' }, FULL).period).toEqual({ kind: 'custom', from: '2026-03-01', to: '2026-03-15' });
    expect(parseListFilters({ period: 'custom', to: '2026-03-15' }, FULL).period).toEqual({ kind: 'custom', to: '2026-03-15' });
    expect(parseListFilters({ period: 'all' }, { defaultPeriod: PERIOD_THIS_YEAR }).period).toEqual({ kind: 'all' });
  });

  it('lets broken values fall away and never throws', () => {
    const broken: Record<string, unknown>[] = [
      { period: '2026-13' },
      { period: '2026-Q5' },
      { period: 'next-week' },
      { period: 42 },
      { period: { a: 1 } },
      { period: 'custom', from: 'gestern', to: '2026-02-30' },
      { period: null, date: 'issue', dir: 5, min: -3, max: 'viel', missing: 'all' },
      { min: 1.5, max: Number.NaN },
    ];
    for (const search of broken) {
      const parsed = parseListFilters(search, FULL);
      expect(parsed.period.kind === 'all' || parsed.period.kind === 'custom').toBe(true);
      expect(parsed.dateField).toBeUndefined();
      expect(parsed.direction).toBeUndefined();
      expect(parsed.amountFrom).toBeUndefined();
      expect(parsed.amountTo).toBeUndefined();
      expect(parsed.missing).toBeUndefined();
    }
    expect(parseListFilters({ period: 'custom', from: 'gestern', to: '2026-02-30' }, FULL).period).toEqual({ kind: 'custom' });
    expect(parseListFilters({ period: 'custom', from: '2026-03-15', to: '2026-03-01' }, FULL).period).toEqual({ kind: 'custom', from: '2026-03-15' });
    expect(parseListFilters({ min: 5000, max: 1000 }, FULL)).toEqual({ period: { kind: 'all' }, amountFrom: 5000 });
  });

  it('takes only what the list supports', () => {
    const search = { date: 'payment', dir: 'in', min: 100, missing: 'date' };
    expect(parseListFilters(search, {})).toEqual({ period: { kind: 'all' } });
    expect(parseListFilters(search, { dateFields: ['supply'], directions: ['out'] })).toEqual({ period: { kind: 'all' } });
    expect(parseListFilters(search, FULL)).toEqual({ period: { kind: 'all' }, dateField: 'payment', direction: 'in', amountFrom: 100, missing: 'date' });
  });

  it('reads minor units as a number or as digits', () => {
    expect(parseListFilters({ min: '4990' }, FULL).amountFrom).toBe(4990);
    expect(parseListFilters({ min: 0 }, FULL).amountFrom).toBe(0);
  });
});

describe('writing the URL', () => {
  const periods: Period[] = [
    { kind: 'all' },
    { kind: 'preset', preset: 'thisMonth' },
    { kind: 'preset', preset: 'lastYear' },
    { kind: 'month', year: 2026, month: 3 },
    { kind: 'quarter', year: 2026, quarter: 4 },
    { kind: 'custom' },
    { kind: 'custom', from: '2026-03-01' },
    { kind: 'custom', from: '2026-03-01', to: '2026-03-15' },
  ];

  it('leaves out the defaults, so a list at "Alle" has a clean URL', () => {
    expect(listFiltersToSearch({ period: { kind: 'all' } })).toEqual({});
    expect(listFiltersToSearch({ period: PERIOD_THIS_YEAR }, { defaultPeriod: PERIOD_THIS_YEAR })).toEqual({});
  });

  it('says "all" when the list opens at another period', () => {
    expect(listFiltersToSearch({ period: { kind: 'all' } }, { defaultPeriod: PERIOD_THIS_YEAR })).toEqual({ period: 'all' });
  });

  it('round-trips every kind of period and every other filter', () => {
    for (const defaultPeriod of [{ kind: 'all' } as Period, PERIOD_THIS_YEAR]) {
      for (const period of periods) {
        const filters: ListFilters = { period, dateField: 'supply', direction: 'out', amountFrom: 4000, amountTo: 5000, missing: 'amount' };
        const search = listFiltersToSearch(filters, { defaultPeriod });
        expect(parseListFilters(search, { ...FULL, defaultPeriod })).toEqual(filters);
        // the same through a URL: numbers and text survive as the router hands them over
        expect(parseListFilters(JSON.parse(JSON.stringify(search)), { ...FULL, defaultPeriod })).toEqual(filters);
      }
    }
  });

  it('strips the filter keys from a search object', () => {
    expect(withoutListFilterKeys({ tab: 'open', period: 'this-year', dir: 'in', min: 1 })).toEqual({ tab: 'open' });
  });
});

describe('counting and the second date', () => {
  it('counts what is set', () => {
    expect(activeFilterCount({ period: { kind: 'all' } })).toBe(0);
    expect(activeFilterCount({ period: { kind: 'custom' } })).toBe(0);
    expect(activeFilterCount({ period: { kind: 'all' } }, { defaultPeriod: PERIOD_THIS_YEAR })).toBe(1);
    expect(activeFilterCount({ period: PERIOD_THIS_YEAR }, { defaultPeriod: PERIOD_THIS_YEAR })).toBe(0);
    expect(activeFilterCount({ period: { kind: 'month', year: 2026, month: 3 }, direction: 'in', amountTo: 5, missing: 'date' })).toBe(4);
  });

  it('applies the chosen second date only where the period offers it', () => {
    const filters: ListFilters = { period: { kind: 'all' }, dateField: 'payment' };
    expect(effectiveDateField(filters, ['payment'])).toBe('payment');
    expect(effectiveDateField(filters, ['supply'])).toBeUndefined();
    expect(effectiveDateField(filters, [])).toBeUndefined();
    expect(effectiveDateField(filters, undefined)).toBe('payment');
  });
});
