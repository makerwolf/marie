import { describe, expect, it } from 'vitest';
import { addDays, isOnGrid, nextPeriodAfter, periodAt, periodNumber, periodsUpTo, seriesPeriodList, versionFor } from './series-periods.js';

const monthly = (firstPeriod: string, endDate: string | null = null) => ({ firstPeriod, intervalMonths: 1, endDate });

describe('periodAt', () => {
  it('keeps the day of the month', () => {
    expect([0, 1, 2, 11, 12].map((n) => periodAt('2026-01-15', 1, n))).toEqual(['2026-01-15', '2026-02-15', '2026-03-15', '2026-12-15', '2027-01-15']);
  });

  it('clamps to the end of a short month and comes back to the 31st (every period from the first, not from the one before)', () => {
    expect([0, 1, 2, 3, 4].map((n) => periodAt('2026-01-31', 1, n))).toEqual(['2026-01-31', '2026-02-28', '2026-03-31', '2026-04-30', '2026-05-31']);
  });

  it('knows the leap day', () => {
    expect(periodAt('2027-12-31', 2, 1)).toBe('2028-02-29');
    expect(periodAt('2028-02-29', 12, 1)).toBe('2029-02-28');
    expect(periodAt('2028-02-29', 12, 4)).toBe('2032-02-29');
    expect(periodAt('2028-01-30', 1, 1)).toBe('2028-02-29');
  });

  it('steps by the interval: quarterly, half-yearly, yearly', () => {
    expect([0, 1, 2, 3, 4].map((n) => periodAt('2026-11-30', 3, n))).toEqual(['2026-11-30', '2027-02-28', '2027-05-30', '2027-08-30', '2027-11-30']);
    expect([0, 1, 2].map((n) => periodAt('2026-03-01', 6, n))).toEqual(['2026-03-01', '2026-09-01', '2027-03-01']);
    expect([0, 1, 2].map((n) => periodAt('2026-07-01', 12, n))).toEqual(['2026-07-01', '2027-07-01', '2028-07-01']);
  });
});

describe('periodsUpTo', () => {
  it('lists every period up to and including today, oldest first', () => {
    expect(periodsUpTo(monthly('2026-09-15'), '2026-12-15')).toEqual(['2026-09-15', '2026-10-15', '2026-11-15', '2026-12-15']);
    expect(periodsUpTo(monthly('2026-09-15'), '2026-12-14')).toEqual(['2026-09-15', '2026-10-15', '2026-11-15']);
  });

  it('is empty before the first period', () => {
    expect(periodsUpTo(monthly('2027-01-01'), '2026-12-31')).toEqual([]);
  });

  it('has no period after the end date, the end date itself included', () => {
    expect(periodsUpTo(monthly('2026-09-15', '2026-11-15'), '2027-06-01')).toEqual(['2026-09-15', '2026-10-15', '2026-11-15']);
    expect(periodsUpTo(monthly('2026-09-15', '2026-11-14'), '2027-06-01')).toEqual(['2026-09-15', '2026-10-15']);
  });

  it('takes the oldest ones when limited', () => {
    expect(periodsUpTo(monthly('2026-01-01'), '2026-12-01', 3)).toEqual(['2026-01-01', '2026-02-01', '2026-03-01']);
  });

  it('works for a yearly series', () => {
    expect(periodsUpTo({ firstPeriod: '2024-02-29', intervalMonths: 12, endDate: null }, '2026-12-08')).toEqual(['2024-02-29', '2025-02-28', '2026-02-28']);
  });
});

describe('nextPeriodAfter', () => {
  it('is the first period after today', () => {
    expect(nextPeriodAfter(monthly('2026-09-15'), '2026-12-15')).toBe('2027-01-15');
    expect(nextPeriodAfter(monthly('2026-09-15'), '2026-12-14')).toBe('2026-12-15');
    expect(nextPeriodAfter(monthly('2027-03-01'), '2026-12-14')).toBe('2027-03-01');
    expect(nextPeriodAfter({ firstPeriod: '2020-01-31', intervalMonths: 1, endDate: null }, '2026-02-27')).toBe('2026-02-28');
  });

  it('is null when the series ends before it', () => {
    expect(nextPeriodAfter(monthly('2026-09-15', '2026-12-31'), '2026-12-15')).toBeNull();
    expect(nextPeriodAfter(monthly('2026-09-15', '2027-01-15'), '2026-12-15')).toBe('2027-01-15');
  });
});

describe('periodNumber and isOnGrid', () => {
  const grid = monthly('2026-01-31', '2026-06-30');

  it('numbers the periods of the grid', () => {
    expect(periodNumber(grid, '2026-01-31')).toBe(0);
    expect(periodNumber(grid, '2026-02-28')).toBe(1);
    expect(periodNumber(grid, '2026-03-31')).toBe(2);
    expect(periodNumber(grid, '2026-06-30')).toBe(5);
  });

  it('refuses a date off the grid, before the first period and after the end', () => {
    expect(isOnGrid(grid, '2026-02-27')).toBe(false);
    expect(isOnGrid(grid, '2026-03-30')).toBe(false);
    expect(isOnGrid(grid, '2025-12-31')).toBe(false);
    expect(isOnGrid(grid, '2026-07-31')).toBe(false);
  });

  it('respects the interval', () => {
    const quarterly = { firstPeriod: '2026-01-10', intervalMonths: 3, endDate: null };
    expect(isOnGrid(quarterly, '2026-04-10')).toBe(true);
    expect(isOnGrid(quarterly, '2026-02-10')).toBe(false);
    expect(isOnGrid(quarterly, '2027-01-10')).toBe(true);
  });
});

describe('versionFor', () => {
  const versions = [{ validFrom: '2026-01-01', n: 1 }, { validFrom: '2027-01-01', n: 3 }, { validFrom: '2026-07-01', n: 2 }];

  it('takes the latest version that is valid on or before the period, whatever the order', () => {
    expect(versionFor(versions, '2026-01-01')?.n).toBe(1);
    expect(versionFor(versions, '2026-06-30')?.n).toBe(1);
    expect(versionFor(versions, '2026-07-01')?.n).toBe(2);
    expect(versionFor(versions, '2027-01-01')?.n).toBe(3);
    expect(versionFor(versions, '2030-01-01')?.n).toBe(3);
  });

  it('finds none before the first version', () => {
    expect(versionFor(versions, '2025-12-31')).toBeUndefined();
    expect(versionFor([], '2026-01-01')).toBeUndefined();
  });
});

describe('seriesPeriodList', () => {
  const versions = [{ validFrom: '2026-10-01' }];

  it('names taken, open, no-template and the next upcoming period', () => {
    const taken = new Map([['2026-11-15', { id: 'r1' }]]);
    const list = seriesPeriodList(monthly('2026-09-15'), '2026-12-15', versions, taken);
    expect(list.map((entry) => [entry.period, entry.state])).toEqual([
      ['2026-09-15', 'no_template'],
      ['2026-10-15', 'open'],
      ['2026-11-15', 'receipt'],
      ['2026-12-15', 'open'],
      ['2027-01-15', 'upcoming'],
    ]);
    expect(list[2]?.receipt).toEqual({ id: 'r1' });
  });

  it('has no upcoming period once the series has ended, and nothing before the first period', () => {
    expect(seriesPeriodList(monthly('2026-09-15', '2026-12-31'), '2026-12-15', versions, new Map()).map((entry) => entry.state)).toEqual(['no_template', 'open', 'open', 'open']);
    expect(seriesPeriodList(monthly('2027-03-01'), '2026-12-15', versions, new Map())).toEqual([{ period: '2027-03-01', state: 'upcoming' }]);
  });

  it('marks the upcoming period without a template as no_template', () => {
    expect(seriesPeriodList(monthly('2026-12-20'), '2026-12-15', [{ validFrom: '2027-06-01' }], new Map()).map((entry) => entry.state)).toEqual(['no_template']);
  });
});

describe('addDays', () => {
  it('adds calendar days across month ends and the leap day', () => {
    expect(addDays('2026-01-31', 0)).toBe('2026-01-31');
    expect(addDays('2026-01-31', 14)).toBe('2026-02-14');
    expect(addDays('2028-02-28', 1)).toBe('2028-02-29');
    expect(addDays('2026-12-20', 30)).toBe('2027-01-19');
  });
});
