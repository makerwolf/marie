import { describe, expect, it } from 'vitest';
import { disposalPreview } from './assetModel';

const halfYear = { fullYearUpToMonth: 6, fullYearUpToDay: 30 };
const asset = (posted2026: { amount: number } | null) => ({
  cost: 300_000,
  inServiceDate: '2025-03-20',
  usefulLifeYears: 5,
  plan: [
    { year: 2025, amount: 30_000, remainingValue: 270_000, posted: { amount: 30_000 } },
    { year: 2026, amount: 60_000, remainingValue: 210_000, posted: posted2026 },
    { year: 2027, amount: 60_000, remainingValue: 150_000, posted: null },
  ],
});

describe('disposalPreview', () => {
  it('for a disposal year whose depreciation is already posted: no further depreciation, the book value is the remaining value of that year', () => {
    expect(disposalPreview(asset({ amount: 60_000 }), '2026-09-01', halfYear)).toEqual({ depreciation: 0, depreciationPosted: true, bookValue: 210_000 });
  });

  it('for a disposal year that is not posted: the depreciation is part of the preview', () => {
    // in service since an earlier year, disposal after 30 June: the full yearly amount
    expect(disposalPreview(asset(null), '2026-09-01', halfYear)).toEqual({ depreciation: 60_000, depreciationPosted: false, bookValue: 210_000 });
  });

  it('is null for a date before the asset was put into service', () => {
    expect(disposalPreview(asset(null), '2025-03-19', halfYear)).toBeNull();
  });
});
