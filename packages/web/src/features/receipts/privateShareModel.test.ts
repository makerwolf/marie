import { describe, expect, it } from 'vitest';
import { applyBasisPoints, splitShare } from './privateShareModel';

describe('the split of a line by its private share', () => {
  it('splits 120,00 gross at 20 % private into 80,00 net and 16,00 tax for the business and 24,00 private', () => {
    expect(splitShare(10_000, 2_000, 2_000)).toEqual({ businessNet: 8_000, businessTax: 1_600, privateGross: 2_400 });
  });

  it('rounds the business net and the business tax each half up and leaves the rest to the private part', () => {
    // 33 % private of net 1,05 and tax 0,21: business 67 %: 0,7035 -> 0,70 and 0,1407 -> 0,14; private 1,26 - 0,84
    expect(splitShare(105, 21, 3_300)).toEqual({ businessNet: 70, businessTax: 14, privateGross: 42 });
    // 0,5 rounds up
    expect(applyBasisPoints(1, 5_000)).toBe(1);
    expect(applyBasisPoints(3, 5_000)).toBe(2);
  });

  it('rounds half away from zero for a credit note', () => {
    expect(applyBasisPoints(-1, 5_000)).toBe(-1);
    expect(splitShare(-10_000, -2_000, 2_000)).toEqual({ businessNet: -8_000, businessTax: -1_600, privateGross: -2_400 });
  });

  it('puts everything on the private part at 100 %', () => {
    expect(splitShare(10_000, 2_000, 10_000)).toEqual({ businessNet: 0, businessTax: 0, privateGross: 12_000 });
  });
});
