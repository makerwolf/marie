import { describe, expect, it } from 'vitest';
import { assetChoice, limitHint, type AssetChoiceInput, type CostBasis } from './assetChoice';
import { emptyLine } from './reviewForm';

const STANDARD: NonNullable<CostBasis['code']> = { category: 'taxable', rateBp: 2000, inputDeductible: true };
const NO_DEDUCTION: NonNullable<CostBasis['code']> = { category: 'taxable', rateBp: 0, inputDeductible: false };
const REVERSE: NonNullable<CostBasis['code']> = { category: 'reverse_charge', rateBp: 2000, inputDeductible: true };
const LIMIT = 100_000;

describe('limitHint', () => {
  it('without a tax code: above net is above either way, within gross is within either way, in between it depends', () => {
    expect(limitHint(LIMIT, 100_001, 120_001)).toBe('above');
    expect(limitHint(LIMIT, 80_000, 96_000)).toBe('within');
    expect(limitHint(LIMIT, 100_000, 100_000)).toBe('within');
    expect(limitHint(LIMIT, 90_000, 108_000)).toBe('depends');
    expect(limitHint(LIMIT, null, null)).toBeUndefined();
    expect(limitHint(LIMIT, 0, 0)).toBeUndefined();
  });

  it('with a tax code and a scheme that deducts: the net decides (1 100 gross at 20 % is within)', () => {
    expect(limitHint(LIMIT, 91_667, 110_000, { mayDeductInputVat: true, code: STANDARD })).toBe('within');
    expect(limitHint(LIMIT, 100_001, 120_001, { mayDeductInputVat: true, code: STANDARD })).toBe('above');
  });

  it('a small business (no deduction) compares the gross, and so does a code without deduction', () => {
    expect(limitHint(LIMIT, 91_667, 110_000, { mayDeductInputVat: false, code: STANDARD })).toBe('above');
    expect(limitHint(LIMIT, 91_667, 110_000, { mayDeductInputVat: true, code: { ...STANDARD, inputDeductible: false } })).toBe('above');
    expect(limitHint(LIMIT, 80_000, 96_000, { mayDeductInputVat: false, code: STANDARD })).toBe('within');
  });

  it('a code that does not say whether it deducts counts as deductible, as the booking does', () => {
    expect(limitHint(LIMIT, 91_667, 110_000, { mayDeductInputVat: true, code: { ...STANDARD, inputDeductible: undefined as unknown as boolean } })).toBe('within');
  });

  it('tax owed by the recipient is part of the cost where it is not deducted: net 900 and no deduction is above', () => {
    expect(limitHint(LIMIT, 90_000, 90_000, { mayDeductInputVat: false, code: REVERSE })).toBe('above');
    expect(limitHint(LIMIT, 90_000, 90_000, { mayDeductInputVat: true, code: REVERSE })).toBe('within');
    expect(limitHint(LIMIT, 70_000, 70_000, { mayDeductInputVat: false, code: REVERSE })).toBe('within');
    expect(limitHint(LIMIT, 90_000, 90_000, { mayDeductInputVat: false, code: { ...REVERSE, category: 'intra_community' } })).toBe('above');
  });

  it('knows no deduction yet: the owed tax widens the range', () => {
    expect(limitHint(LIMIT, 90_000, 90_000, { mayDeductInputVat: null, code: REVERSE })).toBe('depends');
    expect(limitHint(LIMIT, 90_000, 108_000, { mayDeductInputVat: null, code: STANDARD })).toBe('depends');
  });

  it('a code with no deduction and no rate is the gross', () => {
    expect(limitHint(LIMIT, 100_001, 100_001, { mayDeductInputVat: true, code: NO_DEDUCTION })).toBe('above');
    expect(limitHint(LIMIT, 100_000, 100_000, { mayDeductInputVat: true, code: NO_DEDUCTION })).toBe('within');
  });
});

const base = (change: Partial<AssetChoiceInput> = {}): AssetChoiceInput => ({
  rules: { lowValueLimit: LIMIT, lowValueCategoryKey: 'AT:ea.low_value_assets', neverAssetCategoryKeys: ['AT:ea.rent_leasing'], mayDeductInputVat: true },
  line: emptyLine(),
  categoryKey: 'AT:ea.office_supplies',
  code: STANDARD,
  net: 50_000,
  gross: 60_000,
  sameCurrency: true,
  creditNote: false,
  disabled: false,
  ...change,
});
const asset = { designation: 'X', assetClass: null, inServiceDate: '01.03.2026', life: '', supplierAddress: '' };
const visibility = (change?: Partial<AssetChoiceInput>) => assetChoice(base(change)).visibility;

describe('assetChoice', () => {
  it('a. an asset that is on, or one marked by the old system, is shown whatever else holds', () => {
    expect(visibility({ line: emptyLine({ asset }), disabled: true })).toBe('shown');
    expect(visibility({ line: emptyLine({ asset }), creditNote: true })).toBe('shown');
    expect(visibility({ line: emptyLine({ asset }), categoryKey: 'AT:ea.rent_leasing', net: null, gross: null })).toBe('shown');
    expect(visibility({ line: emptyLine({ importedAsset: true }), net: null, gross: null })).toBe('shown');
    expect(visibility({ line: emptyLine({ importedAsset: true }), categoryKey: 'AT:ea.rent_leasing' })).toBe('shown');
    expect(visibility({ line: emptyLine({ importedAsset: true }), disabled: true })).toBe('hidden');
  });

  it('b. a receipt that cannot be edited and a credit note have no choice', () => {
    expect(visibility({ disabled: true })).toBe('hidden');
    expect(visibility({ creditNote: true, net: 200_000, gross: 240_000 })).toBe('hidden');
  });

  it('c. a category that buys no asset hides it, even above the limit', () => {
    expect(visibility({ categoryKey: 'AT:ea.rent_leasing', net: 200_000, gross: 240_000 })).toBe('hidden');
  });

  it('d. no amount yet: hidden', () => {
    expect(visibility({ net: null, gross: null })).toBe('hidden');
    expect(visibility({ net: 0, gross: 0 })).toBe('hidden');
  });

  it('e. another currency: shown, with no hint', () => {
    expect(assetChoice(base({ sameCurrency: false }))).toMatchObject({ visibility: 'shown', hint: undefined });
    expect(visibility({ sameCurrency: false, net: null, gross: null })).toBe('hidden');
  });

  it('f. above the limit: shown, also on the low-value category', () => {
    expect(assetChoice(base({ net: 150_000, gross: 180_000 }))).toMatchObject({ visibility: 'shown', hint: 'above' });
    expect(visibility({ net: 150_000, gross: 180_000, categoryKey: 'AT:ea.low_value_assets' })).toBe('shown');
  });

  it('g. within the limit: folded; hidden on the low-value category or with a private share', () => {
    expect(assetChoice(base())).toMatchObject({ visibility: 'folded', hint: 'within', foldable: true });
    expect(visibility({ categoryKey: 'AT:ea.low_value_assets' })).toBe('hidden');
    expect(visibility({ line: emptyLine({ privateShare: { percent: '20', note: '' } }) })).toBe('hidden');
    expect(visibility({ categoryKey: null })).toBe('folded');
  });

  it('h. it depends: shown', () => {
    expect(assetChoice(base({ rules: { ...base().rules, mayDeductInputVat: null }, net: 91_667, gross: 110_000 }))).toMatchObject({ visibility: 'shown', hint: 'depends' });
  });

  it('knows the scheme: 1 100 gross at 20 % with deduction is folded, a small business is shown above the limit', () => {
    expect(visibility({ net: 91_667, gross: 110_000 })).toBe('folded');
    expect(visibility({ net: 91_667, gross: 110_000, rules: { ...base().rules, mayDeductInputVat: false } })).toBe('shown');
  });

  it('reverse charge with net 900 and no deduction is above the limit', () => {
    expect(assetChoice(base({ net: 90_000, gross: 90_000, code: REVERSE, rules: { ...base().rules, mayDeductInputVat: false } }))).toMatchObject({ visibility: 'shown', hint: 'above' });
  });

  it('a line that is on inside the fold stays foldable, so the block keeps its shape', () => {
    expect(assetChoice(base({ line: emptyLine({ asset }) }))).toMatchObject({ visibility: 'shown', foldable: true });
    expect(assetChoice(base({ line: emptyLine({ asset }), net: 150_000, gross: 180_000 }))).toMatchObject({ visibility: 'shown', foldable: false });
  });
});
