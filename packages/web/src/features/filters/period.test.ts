import { describe, expect, it } from 'vitest';
import { createTranslator } from '../../i18n/translator';
import { PERIOD_ALL, PERIOD_PRESETS, instantRangeOf, isIsoDate, periodLabel, periodNarrows, periodRange, periodsEqual, type Period } from './period';

const preset = (name: (typeof PERIOD_PRESETS)[number]): Period => ({ kind: 'preset', preset: name });

describe('the days of a period', () => {
  it('reads the relative choices from today, ends inclusive', () => {
    expect(periodRange(preset('thisMonth'), '2026-12-13')).toEqual({ from: '2026-12-01', to: '2026-12-31' });
    expect(periodRange(preset('lastMonth'), '2026-12-13')).toEqual({ from: '2026-11-01', to: '2026-11-30' });
    expect(periodRange(preset('thisQuarter'), '2026-12-13')).toEqual({ from: '2026-10-01', to: '2026-12-31' });
    expect(periodRange(preset('lastQuarter'), '2026-12-13')).toEqual({ from: '2026-07-01', to: '2026-09-30' });
    expect(periodRange(preset('thisYear'), '2026-12-13')).toEqual({ from: '2026-01-01', to: '2026-12-31' });
    expect(periodRange(preset('lastYear'), '2026-12-13')).toEqual({ from: '2025-01-01', to: '2025-12-31' });
  });

  it('crosses the turn of the year: last month in January, last quarter in the first quarter', () => {
    expect(periodRange(preset('lastMonth'), '2027-01-05')).toEqual({ from: '2026-12-01', to: '2026-12-31' });
    expect(periodRange(preset('lastQuarter'), '2027-02-28')).toEqual({ from: '2026-10-01', to: '2026-12-31' });
    expect(periodRange(preset('thisQuarter'), '2027-01-01')).toEqual({ from: '2027-01-01', to: '2027-03-31' });
  });

  it('knows the end of February, in a leap year and not', () => {
    expect(periodRange({ kind: 'month', year: 2028, month: 2 }, '2026-12-13').to).toBe('2028-02-29');
    expect(periodRange({ kind: 'month', year: 2027, month: 2 }, '2026-12-13').to).toBe('2027-02-28');
    expect(periodRange(preset('lastMonth'), '2028-03-31')).toEqual({ from: '2028-02-01', to: '2028-02-29' });
  });

  it('gives the days of a named month and quarter', () => {
    expect(periodRange({ kind: 'month', year: 2026, month: 3 }, '2026-12-13')).toEqual({ from: '2026-03-01', to: '2026-03-31' });
    expect(periodRange({ kind: 'quarter', year: 2026, quarter: 1 }, '2026-12-13')).toEqual({ from: '2026-01-01', to: '2026-03-31' });
    expect(periodRange({ kind: 'quarter', year: 2026, quarter: 4 }, '2026-01-01')).toEqual({ from: '2026-10-01', to: '2026-12-31' });
  });

  it('keeps an open end open', () => {
    expect(periodRange(PERIOD_ALL, '2026-12-13')).toEqual({});
    expect(periodRange({ kind: 'custom' }, '2026-12-13')).toEqual({});
    expect(periodRange({ kind: 'custom', from: '2026-03-01' }, '2026-12-13')).toEqual({ from: '2026-03-01' });
    expect(periodRange({ kind: 'custom', to: '2026-03-15' }, '2026-12-13')).toEqual({ to: '2026-03-15' });
  });

  it('knows which periods narrow a list and which are equal', () => {
    expect(periodNarrows(PERIOD_ALL)).toBe(false);
    expect(periodNarrows({ kind: 'custom' })).toBe(false);
    expect(periodNarrows({ kind: 'custom', to: '2026-03-15' })).toBe(true);
    expect(periodsEqual({ kind: 'month', year: 2026, month: 3 }, { kind: 'month', year: 2026, month: 3 })).toBe(true);
    expect(periodsEqual({ kind: 'month', year: 2026, month: 3 }, { kind: 'quarter', year: 2026, quarter: 1 })).toBe(false);
    expect(periodsEqual({ kind: 'custom', from: '2026-03-01' }, { kind: 'custom' })).toBe(false);
  });

  it('accepts real calendar days only', () => {
    expect(isIsoDate('2026-02-28')).toBe(true);
    expect(isIsoDate('2026-02-29')).toBe(false);
    expect(isIsoDate('2026-13-01')).toBe(false);
    expect(isIsoDate('2026-3-1')).toBe(false);
    expect(isIsoDate(20260301)).toBe(false);
  });
});

describe('the words of a period', () => {
  const german = createTranslator('de-AT');
  const english = createTranslator('en');
  it('names months, quarters, presets and custom spans', () => {
    expect(periodLabel({ kind: 'month', year: 2026, month: 3 }, german)).toBe('März 2026');
    expect(periodLabel({ kind: 'month', year: 2026, month: 1 }, german)).toBe('Jänner 2026');
    expect(periodLabel({ kind: 'quarter', year: 2026, quarter: 1 }, german)).toBe('Q1 2026');
    expect(periodLabel(preset('thisYear'), german)).toBe('Dieses Jahr');
    expect(periodLabel(PERIOD_ALL, german)).toBe('Alle Zeiträume');
    expect(periodLabel({ kind: 'custom', from: '2026-03-01', to: '2026-03-15' }, german)).toBe('01.03.2026 bis 15.03.2026');
    expect(periodLabel({ kind: 'custom', from: '2026-03-01' }, german)).toBe('ab 01.03.2026');
    expect(periodLabel({ kind: 'custom', to: '2026-03-15' }, german)).toBe('bis 15.03.2026');
    expect(periodLabel({ kind: 'custom', from: '2026-03-01', to: '2026-03-15' }, english)).toContain(' to ');
    expect(periodLabel(preset('lastQuarter'), english)).toBe('Last quarter');
  });
});

describe('instants of days', () => {
  it('starts at the from-day and ends at the start of the day after the to-day, in the browser zone', () => {
    const range = instantRangeOf({ from: '2026-03-01', to: '2026-03-31' });
    expect(range.from).toBe(new Date(2026, 2, 1).toISOString());
    expect(range.to).toBe(new Date(2026, 3, 1).toISOString());
    expect(instantRangeOf({})).toEqual({});
    expect(instantRangeOf({ to: '2026-12-31' })).toEqual({ to: new Date(2027, 0, 1).toISOString() });
  });
});
