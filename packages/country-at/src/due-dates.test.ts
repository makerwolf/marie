import { describe, expect, it } from 'vitest';
import { austria } from './index.js';
import { easterSunday } from './due-dates.js';

const due = (period: Parameters<typeof austria.forms.dueDate>[1]) => austria.forms.dueDate('AT:U30', period)?.date;
const month = (year: number, m: number) => ({ kind: 'month', year, month: m }) as const;
const quarter = (year: number, q: number) => ({ kind: 'quarter', year, quarter: q }) as const;

describe('forms.dueDate for the U 30', () => {
  it('is the 15th of the second month after the month', () => {
    expect(due(month(2026, 11))).toBe('2027-01-15'); // Friday
    expect(due(month(2026, 12))).toBe('2027-02-15'); // Monday
    expect(due(month(2026, 10))).toBe('2026-12-15'); // Tuesday
  });

  it('is the 15th of the second month after the quarter', () => {
    expect(due(quarter(2026, 4))).toBe('2027-02-15'); // Monday
    expect(due(quarter(2026, 3))).toBe('2026-11-16'); // 15 Nov 2026 is a Sunday
    expect(due(quarter(2026, 1))).toBe('2026-05-15'); // Friday
  });

  it('moves a Saturday and a Sunday to the Monday', () => {
    expect(due(month(2025, 9))).toBe('2025-11-17'); // 15 Nov 2025 is a Saturday
    expect(due(month(2026, 1))).toBe('2026-03-16'); // 15 Mar 2026 is a Sunday
  });

  it('moves 15 August (holiday) on', () => {
    expect(due(month(2025, 6))).toBe('2025-08-18'); // Friday and holiday, then the weekend
    expect(due(month(2026, 6))).toBe('2026-08-17'); // Saturday and holiday
  });

  it('moves Good Friday and movable holidays on', () => {
    expect(due(month(2022, 2))).toBe('2022-04-19'); // 15 Apr 2022: Good Friday, weekend, Easter Monday (18 Apr)
    expect(due(month(2047, 2))).toBe('2047-04-16'); // 15 Apr 2047: Easter Monday
    expect(due(month(2042, 3))).toBe('2042-05-16'); // 15 May 2042: Ascension
    expect(due(month(2027, 3))).toBe('2027-05-18'); // Saturday 15 May, Whit Monday 17 May 2027
    expect(due(month(2028, 4))).toBe('2028-06-16'); // 15 Jun 2028: Corpus Christi
  });

  it('computes Easter', () => {
    expect(easterSunday(2025).toISOString().slice(0, 10)).toBe('2025-04-20');
    expect(easterSunday(2027).toISOString().slice(0, 10)).toBe('2027-03-28');
  });

  it('has no rule for another form', () => {
    expect(austria.forms.dueDate('AT:E1a', month(2026, 1))).toBeUndefined();
  });

  it('names its sources and says it was not reviewed by a tax advisor', () => {
    const result = austria.forms.dueDate('AT:U30', month(2026, 1));
    expect(result?.source.reviewedByTaxAdvisor).toBe(false);
    expect(result?.source.url).toContain('10004873');
  });
});
