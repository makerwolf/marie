import { describe, expect, it } from 'vitest';
import { addDaysIso, daysBetweenIso } from './dates';

describe('calendar days', () => {
  it('counts and adds days across month ends and leap days', () => {
    expect(daysBetweenIso('2026-11-26', '2026-12-26')).toBe(30);
    expect(daysBetweenIso('2026-01-31', '2026-03-01')).toBe(29);
    expect(daysBetweenIso('2028-02-28', '2028-03-01')).toBe(2);
    expect(daysBetweenIso('2026-05-10', '2026-05-01')).toBe(-9);
    expect(addDaysIso('2026-11-26', 14)).toBe('2026-12-10');
    expect(addDaysIso('2026-12-20', 30)).toBe('2027-01-19');
    expect(addDaysIso('2026-03-31', 0)).toBe('2026-03-31');
  });
});
