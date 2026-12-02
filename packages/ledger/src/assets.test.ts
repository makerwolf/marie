import type { AssetRules } from '@marie/country-api';
import { describe, expect, it } from 'vitest';
import { LedgerError } from './repository.js';
import { assetPlan, checkAssetChoice, depreciationPlan, disposalYearDepreciation, fullFirstYear, planAt } from './assets.js';

const halfYear = { fullYearUpToMonth: 6, fullYearUpToDay: 30 };
const rules = { halfYear };
const sum = (plan: ReadonlyArray<{ amount: number }>) => plan.reduce((total, year) => total + year.amount, 0);

describe('depreciationPlan', () => {
  it('gives the full amount in the first year when put into service on 30 June, half from 1 July', () => {
    expect(fullFirstYear('2026-06-30', halfYear)).toBe(true);
    expect(fullFirstYear('2026-07-01', halfYear)).toBe(false);
    expect(fullFirstYear('2026-01-01', halfYear)).toBe(true);
    expect(fullFirstYear('2026-12-31', halfYear)).toBe(false);

    const early = depreciationPlan({ cost: 3_000_00, inServiceDate: '2026-06-30', usefulLifeYears: 3 }, rules);
    expect(early.map((year) => [year.year, year.amount, year.remainingValue])).toEqual([
      [2026, 1_000_00, 2_000_00],
      [2027, 1_000_00, 1_000_00],
      [2028, 1_000_00, 0],
    ]);
    const late = depreciationPlan({ cost: 3_000_00, inServiceDate: '2026-07-01', usefulLifeYears: 3 }, rules);
    expect(late.map((year) => [year.year, year.amount, year.remainingValue])).toEqual([
      [2026, 500_00, 2_500_00],
      [2027, 1_000_00, 1_500_00],
      [2028, 1_000_00, 500_00],
      [2029, 500_00, 0],
    ]);
  });

  it('spreads a life of one year over the year, or over two halves', () => {
    expect(depreciationPlan({ cost: 1_500_00, inServiceDate: '2026-02-01', usefulLifeYears: 1 }, rules)).toEqual([{ year: 2026, amount: 1_500_00, remainingValue: 0 }]);
    expect(depreciationPlan({ cost: 1_500_00, inServiceDate: '2026-09-01', usefulLifeYears: 1 }, rules)).toEqual([
      { year: 2026, amount: 750_00, remainingValue: 750_00 },
      { year: 2027, amount: 750_00, remainingValue: 0 },
    ]);
  });

  it('works in cents: the last year takes the remainder, the sum is the cost, no amount is negative', () => {
    // 1 000,00 over 3 years: 333,33 a year, 1 cent left for the last
    const plan = depreciationPlan({ cost: 1_000_00, inServiceDate: '2026-03-01', usefulLifeYears: 3 }, rules);
    expect(plan.map((year) => year.amount)).toEqual([333_33, 333_33, 333_34]);
    expect(plan.at(-1)?.remainingValue).toBe(0);

    // odd cents with a half first year: 1 000,01 over 4 years
    const odd = depreciationPlan({ cost: 1_000_01, inServiceDate: '2026-10-01', usefulLifeYears: 4 }, rules);
    expect(sum(odd)).toBe(1_000_01);
    expect(odd).toHaveLength(5);
    expect(odd[0]?.amount).toBe(125_00);
    expect(odd.every((year) => year.amount >= 0)).toBe(true);

    for (const [cost, life, date] of [[1, 5, '2026-01-01'], [2, 7, '2026-08-01'], [999_99, 7, '2026-06-30'], [123_456_789, 13, '2026-07-01'], [100_001, 2, '2026-12-31']] as const) {
      const plan = depreciationPlan({ cost, inServiceDate: date, usefulLifeYears: life }, rules);
      expect(sum(plan)).toBe(cost);
      expect(plan.at(-1)?.remainingValue).toBe(0);
      expect(plan.every((year) => year.amount >= 0 && Number.isInteger(year.amount))).toBe(true);
      expect(plan.map((year) => year.year)).toEqual(plan.map((_year, index) => Number(date.slice(0, 4)) + index));
    }
  });

  it('takes the half-year rule from the data it is given', () => {
    // a rule that grants the full year up to 30 September
    const plan = depreciationPlan({ cost: 1_200_00, inServiceDate: '2026-09-30', usefulLifeYears: 2 }, { halfYear: { fullYearUpToMonth: 9, fullYearUpToDay: 30 } });
    expect(plan.map((year) => year.amount)).toEqual([600_00, 600_00]);
  });

  it('refuses a cost or life that is not a positive whole number', () => {
    expect(() => depreciationPlan({ cost: 0, inServiceDate: '2026-01-01', usefulLifeYears: 3 }, rules)).toThrow(RangeError);
    expect(() => depreciationPlan({ cost: 100.5, inServiceDate: '2026-01-01', usefulLifeYears: 3 }, rules)).toThrow(RangeError);
    expect(() => depreciationPlan({ cost: 100, inServiceDate: '2026-01-01', usefulLifeYears: 0 }, rules)).toThrow(RangeError);
    expect(() => depreciationPlan({ cost: 100, inServiceDate: '2026-1-1', usefulLifeYears: 1 }, rules)).toThrow(RangeError);
  });

  it('reads one year off the plan: before the first year the whole cost is left, after the last nothing', () => {
    const plan = depreciationPlan({ cost: 3_000_00, inServiceDate: '2026-03-01', usefulLifeYears: 3 }, rules);
    expect(planAt(plan, 3_000_00, 2025)).toEqual({ depreciation: 0, remainingValue: 3_000_00 });
    expect(planAt(plan, 3_000_00, 2027)).toEqual({ depreciation: 1_000_00, remainingValue: 1_000_00 });
    expect(planAt(plan, 3_000_00, 2031)).toEqual({ depreciation: 0, remainingValue: 0 });
  });
});

describe('disposalYearDepreciation [uncertain: Q-62 a]', () => {
  const old = { cost: 3_000_00, inServiceDate: '2025-03-01', usefulLifeYears: 3 };

  it('gives half before 1 July and the full yearly amount from 1 July for an asset in service since an earlier year', () => {
    expect(disposalYearDepreciation(old, '2026-06-30', 2_000_00, rules)).toBe(500_00);
    expect(disposalYearDepreciation(old, '2026-07-01', 2_000_00, rules)).toBe(1_000_00);
    expect(disposalYearDepreciation(old, '2026-12-31', 2_000_00, rules)).toBe(1_000_00);
    expect(disposalYearDepreciation(old, '2026-01-01', 2_000_00, rules)).toBe(500_00);
  });

  it('counts the months from the in-service date for an asset put into service in the same year', () => {
    const same = { cost: 3_000_00, inServiceDate: '2026-02-10', usefulLifeYears: 3 };
    // in service 10 February: until 9 August less than six months have passed
    expect(disposalYearDepreciation(same, '2026-08-09', 3_000_00, rules)).toBe(500_00);
    expect(disposalYearDepreciation(same, '2026-08-10', 3_000_00, rules)).toBe(1_000_00);
    const january = { cost: 3_000_00, inServiceDate: '2026-01-01', usefulLifeYears: 3 };
    expect(disposalYearDepreciation(january, '2026-06-30', 3_000_00, rules)).toBe(500_00);
    expect(disposalYearDepreciation(january, '2026-07-01', 3_000_00, rules)).toBe(1_000_00);
    // the same day: nothing used yet beyond the day itself, half
    expect(disposalYearDepreciation(same, '2026-02-10', 3_000_00, rules)).toBe(500_00);
  });

  it('is capped at what is left, and nothing is due when nothing is left or the date is before the in-service date', () => {
    expect(disposalYearDepreciation(old, '2026-12-31', 300_00, rules)).toBe(300_00);
    expect(disposalYearDepreciation(old, '2026-12-31', 0, rules)).toBe(0);
    expect(disposalYearDepreciation(old, '2025-02-28', 3_000_00, rules)).toBe(0);
  });

  it('ends the plan of a disposed asset with the disposal year, which leaves nothing', () => {
    const plan = assetPlan({ ...old, disposal: { date: '2026-09-30' } }, rules);
    expect(plan.map((row) => [row.year, row.amount, row.remainingValue])).toEqual([
      [2025, 1_000_00, 2_000_00],
      [2026, 1_000_00, 0],
    ]);
    expect(assetPlan({ ...old, disposal: null }, rules)).toEqual(depreciationPlan(old, rules));
  });
});

describe('checkAssetChoice', () => {
  const asset: AssetRules = {
    lowValueLimit: 100_000,
    lowValueSource: { citation: 'x', url: 'https://example.test', checkedOn: '2026-12-01', reviewedByTaxAdvisor: false },
    lowValueCategoryKey: 'XX:low',
    depreciationCategoryKey: 'XX:depreciation',
    bookValueDisposedCategoryKey: 'XX:book_value',
    saleProceedsCategoryKey: 'XX:proceeds',
    classes: [
      { key: 'XX:car', labels: { en: 'Car' }, proposedLifeYears: 8, minLifeYears: 8, source: { citation: 'car rule', url: 'https://example.test', checkedOn: '2026-12-01', reviewedByTaxAdvisor: false } },
      { key: 'XX:other', labels: { en: 'Other' }, proposedLifeYears: 5 },
    ],
    halfYear: { ...halfYear, source: { citation: 'half', url: 'https://example.test', checkedOn: '2026-12-01', reviewedByTaxAdvisor: false } },
    suggestCapitalise: (cost, deductible) => ({ suggestion: cost > 100_000 ? 'capitalise' : 'choice', limit: 100_000, basis: deductible ? 'net' : 'gross' }),
  };
  const choice = (assetClass: string, usefulLifeYears: number) => ({ designation: 'Thing', assetClass, inServiceDate: '2026-05-01', usefulLifeYears });

  it('accepts a life at or above the minimum and any life for a class without one', () => {
    expect(checkAssetChoice(asset, choice('XX:car', 8), 'Line 1').key).toBe('XX:car');
    expect(checkAssetChoice(asset, choice('XX:car', 12), 'Line 1').key).toBe('XX:car');
    expect(checkAssetChoice(asset, choice('XX:other', 1), 'Line 1').key).toBe('XX:other');
  });

  it('refuses a life below the minimum and an unknown class with stable codes', () => {
    expect(() => checkAssetChoice(asset, choice('XX:car', 7), 'Line 2')).toThrow(expect.objectContaining({ code: 'asset_life_too_short' }));
    expect(() => checkAssetChoice(asset, choice('XX:boat', 7), 'Line 2')).toThrow(expect.objectContaining({ code: 'unknown_asset_class' }));
    expect(() => checkAssetChoice(asset, choice('XX:car', 7), 'Line 2')).toThrow(LedgerError);
  });
});
