import type { AssetRules } from '@marie/country-api';
import { describe, expect, it } from 'vitest';
import { LedgerError } from './repository.js';
import { assetPlan, checkAssetChoice, computedRemainingValue, depreciationPlan, disposalYearDepreciation, fullFirstYear, planAt, planOf, remainingLifeYears, takenOverPlan, takenOverYearlyAmounts } from './assets.js';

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
    neverAssetCategoryKeys: [],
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

describe('takenOverPlan (ADR-0027 section 4, ADR-0028 slice 4)', () => {
  const rows = (plan: ReadonlyArray<{ year: number; amount: number; remainingValue: number }>) => plan.map((year) => [year.year, year.amount, year.remainingValue]);

  it('derives the remaining life from the own plan of the cost, from the carry-over year on, and spreads the value over it', () => {
    const asset = { cost: 3_000_00, inServiceDate: '2024-03-01', usefulLifeYears: 5, carriedOver: { on: '2026-01-01', value: 1_800_00 } };
    expect(remainingLifeYears(asset, rules)).toEqual([2026, 2027, 2028].map((year) => ({ year, halfYears: 2 })));
    expect(rows(takenOverPlan(asset, rules))).toEqual([[2026, 600_00, 1_200_00], [2027, 600_00, 600_00], [2028, 600_00, 0]]);
    expect(computedRemainingValue(asset, rules)).toBe(1_800_00);
  });

  it('counts the half years of an asset that started late: a half year gets half of a yearly amount, the last year takes the rest', () => {
    // in service 1 September 2024: the own plan has half, four full years, half (2024 to 2029)
    const asset = { cost: 3_000_00, inServiceDate: '2024-09-01', usefulLifeYears: 5, carriedOver: { on: '2026-01-01', value: 1_500_00 } };
    expect(remainingLifeYears(asset, rules).map((year) => year.halfYears)).toEqual([2, 2, 2, 1]);
    const plan = takenOverPlan(asset, rules);
    expect(rows(plan)).toEqual([[2026, 428_57, 1_071_43], [2027, 428_57, 642_86], [2028, 428_57, 214_29], [2029, 214_29, 0]]);
    expect(sum(plan)).toBe(1_500_00);
    expect(computedRemainingValue(asset, rules)).toBe(3_000_00 - 300_00 - 600_00);
  });

  it('lets the typed remaining life override the derived one (full years, then a half year)', () => {
    const asset = { cost: 3_000_00, inServiceDate: '2024-03-01', usefulLifeYears: 5, carriedOver: { on: '2026-01-01', value: 1_000_00, remainingLifeHalfYears: 5 } };
    expect(rows(takenOverPlan(asset, rules))).toEqual([[2026, 400_00, 600_00], [2027, 400_00, 200_00], [2028, 200_00, 0]]);
  });

  it('has no plan for a remaining value of 0 (fully depreciated, still used) and none where nothing of the own plan is left and nothing was typed', () => {
    const zero = { cost: 3_000_00, inServiceDate: '2024-03-01', usefulLifeYears: 5, carriedOver: { on: '2026-01-01', value: 0 } };
    expect(takenOverPlan(zero, rules)).toEqual([]);
    const over = { cost: 3_000_00, inServiceDate: '2016-03-01', usefulLifeYears: 5, carriedOver: { on: '2026-01-01', value: 500_00 } };
    expect(remainingLifeYears(over, rules)).toEqual([]);
    expect(takenOverPlan(over, rules)).toEqual([]);
    expect(rows(takenOverPlan({ ...over, carriedOver: { ...over.carriedOver, remainingLifeHalfYears: 2 } }, rules))).toEqual([[2026, 500_00, 0]]);
  });

  it('starts nothing before the carry-over year and is what planOf and assetPlan return for a taken-over asset', () => {
    const asset = { cost: 3_000_00, inServiceDate: '2024-03-01', usefulLifeYears: 5, carriedOver: { on: '2026-01-01', value: 1_800_00 } };
    expect(planOf(asset, rules)[0]?.year).toBe(2026);
    expect(planOf({ cost: asset.cost, inServiceDate: asset.inServiceDate, usefulLifeYears: 5 }, rules)[0]?.year).toBe(2024);
    expect(planAt(planOf(asset, rules), 1_800_00, 2025).remainingValue).toBe(1_800_00);
    expect(planAt(planOf(asset, rules), 1_800_00, 2030).remainingValue).toBe(0);
    // disposed on 1 September 2027: the disposal year takes a full yearly amount of the remaining plan (from 1 July), nothing is left
    const disposed = assetPlan({ ...asset, disposal: { date: '2027-09-01' } }, rules);
    expect(rows(disposed)).toEqual([[2026, 600_00, 1_200_00], [2027, 600_00, 0]]);
    expect(takenOverYearlyAmounts(asset, rules)).toEqual({ full: 600_00, half: 300_00 });
    // disposed on 1 March 2027: half a yearly amount of the remaining plan
    expect(rows(assetPlan({ ...asset, disposal: { date: '2027-03-01' } }, rules))).toEqual([[2026, 600_00, 1_200_00], [2027, 300_00, 0]]);
  });

  it('keeps remainingValue at 0 in intermediate years when a fully-depreciated asset is disposed years later', () => {
    const ordinary = assetPlan({ cost: 300_000, inServiceDate: '2021-01-10', usefulLifeYears: 3, disposal: { date: '2026-05-01' } }, rules);
    expect(planAt(ordinary, 300_000, 2020)).toEqual({ depreciation: 0, remainingValue: 300_000 });
    expect(planAt(ordinary, 300_000, 2023)).toEqual({ depreciation: 100_000, remainingValue: 0 });
    expect(planAt(ordinary, 300_000, 2024)).toEqual({ depreciation: 0, remainingValue: 0 });
    expect(planAt(ordinary, 300_000, 2025)).toEqual({ depreciation: 0, remainingValue: 0 });
    expect(planAt(ordinary, 300_000, 2026)).toEqual({ depreciation: 0, remainingValue: 0 });
    expect(planAt(ordinary, 300_000, 2027)).toEqual({ depreciation: 0, remainingValue: 0 });

    const takenOver = assetPlan(
      { cost: 200_000, inServiceDate: '2020-01-10', usefulLifeYears: 5, carriedOver: { on: '2024-01-01', value: 50_000, remainingLifeHalfYears: 2 }, disposal: { date: '2027-03-01' } },
      rules,
    );
    expect(planAt(takenOver, 50_000, 2024)).toEqual({ depreciation: 50_000, remainingValue: 0 });
    expect(planAt(takenOver, 50_000, 2025)).toEqual({ depreciation: 0, remainingValue: 0 });
    expect(planAt(takenOver, 50_000, 2026)).toEqual({ depreciation: 0, remainingValue: 0 });
    expect(planAt(takenOver, 50_000, 2027)).toEqual({ depreciation: 0, remainingValue: 0 });
  });

  it('rounds large safe-integer costs without float64 precision loss (old float vs exact BigInt)', () => {
    // cost = 9_007_199_254_740_976 (= 3 * 3_002_399_751_580_325 + 1), life = 3:
    // true yearly share is 3_002_399_751_580_325.333..., rounded half-up = 3_002_399_751_580_325.
    // The previous float formula Math.floor((2 * a + b) / (2 * b)) lost precision in 2 * a + b > MAX_SAFE_INTEGER
    // and returned 3_002_399_751_580_326 instead.
    const cost = 9_007_199_254_740_976;
    const oldFloatYearly = Math.floor((2 * cost + 3) / 6);
    expect(oldFloatYearly).toBe(3_002_399_751_580_326);
    const plan = depreciationPlan({ cost, inServiceDate: '2026-01-10', usefulLifeYears: 3 }, rules);
    expect(plan.map((row) => row.amount)).toEqual([3_002_399_751_580_325, 3_002_399_751_580_325, 3_002_399_751_580_326]);
    expect(sum(plan)).toBe(cost);

    // Taken-over asset: value = 9_007_199_254_740_971, remainingLifeHalfYears = 3 (total = 3):
    // true full-year share 2 * value / 3 = 6_004_799_503_160_647.333..., rounded half-up = 6_004_799_503_160_647.
    // The previous float formula roundDiv(2 * value, 3) returned 6_004_799_503_160_648.
    const carriedValue = 9_007_199_254_740_971;
    const oldFloatTakenOverFull = Math.floor((2 * (2 * carriedValue) + 3) / 6);
    expect(oldFloatTakenOverFull).toBe(6_004_799_503_160_648);
    const taken = takenOverYearlyAmounts(
      { cost: carriedValue, inServiceDate: '2024-01-10', usefulLifeYears: 3, carriedOver: { on: '2026-01-01', value: carriedValue, remainingLifeHalfYears: 3 } },
      rules,
    );
    expect(taken.full).toBe(6_004_799_503_160_647);
  });
});
