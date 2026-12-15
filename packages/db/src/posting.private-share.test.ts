/**
 * The private share of a receipt line (ADR-0051 slice 3) in the cash-basis posting policy, against the real Austrian module. No database.
 */
import { austria } from '@marie/country-at';
import { PostingError, postCashBasis, type Account, type BookingEvent, type BookingLine, type PostingErrorCode } from '@marie/ledger';
import { describe, expect, it } from 'vitest';

const STANDARD = 'AT:standard';
const SMALL = 'AT:small_business';
const TELECOM = 'AT:ea.telecom';
const BANK = 'AT:sys.bank';
const PRIVATE = 'AT:sys.private';
const VAT_INPUT = 'AT:sys.vat_input';
const STD = 'AT:vat.standard';
const RC = 'AT:vat.reverse_charge.foreign_service';
const NON_DEDUCTIBLE = 'AT:vat.input.non_deductible';
const NO_INPUT_TAX = 'AT:vat.input.none';

function chart(schemeKey: string, without: readonly string[] = []): Account[] {
  return austria.chart
    .template(schemeKey, '2026-03-15')
    .filter((spec) => !without.includes(spec.systemRole ?? ''))
    .map((spec) => ({
      id: spec.key,
      key: spec.key.toLowerCase(),
      name: spec.labels['de-AT'] ?? spec.key,
      kind: spec.kind,
      active: true,
      templateKey: spec.key,
      systemRole: spec.systemRole ?? null,
      defaultTaxCode: spec.defaultTaxCode ?? null,
      deductibleBp: spec.deductibleBasisPoints ?? 10_000,
      visibleInSimpleMode: spec.visibleInSimpleMode,
      parentId: null,
      imported: false,
      reportsAs: null, defaultPrivateShareBp: null, defaultPrivateShareNote: null,
    }));
}

function post(schemeKey: string, event: Partial<BookingEvent> & { lines: readonly BookingLine[] }, without: readonly string[] = []) {
  const on = '2026-03-15';
  const scheme = austria.taxProfile.schemes().find((s) => s.key === schemeKey);
  if (scheme === undefined) throw new Error('scheme');
  return postCashBasis(
    { kind: 'expense_paid', paymentDate: on, invoiceDate: on, paymentRole: 'bank', currency: 'EUR', description: 'test', ...event },
    { baseCurrency: 'EUR', accounts: chart(schemeKey, without), scheme, vatBasis: 'cash', taxCodes: austria.tax.codes(on), taxPointDate: (input) => austria.tax.taxPointDate(input) },
  );
}

const line = (taxCodeKey: string, net: number, tax: number, privateShareBp?: number, accountId: string | null = TELECOM): BookingLine => ({
  accountId: accountId ?? undefined,
  taxCodeKey,
  net,
  tax,
  ...(privateShareBp !== undefined && { privateShareBp }),
});
const shape = (result: ReturnType<typeof post>) => result.lines.map((l) => [l.accountId, l.amount]);
const sum = (result: ReturnType<typeof post>) => result.lines.reduce((total, l) => total + l.amount, 0);
const errorOf = (run: () => unknown): PostingErrorCode => {
  try {
    run();
  } catch (error) {
    if (error instanceof PostingError) return error.code;
    throw error;
  }
  throw new Error('expected a PostingError');
};

describe('private share of a line in the cash-basis posting', () => {
  it('splits net and tax by the share: the business part on the category and the input tax, the rest on the private account', () => {
    const result = post(STANDARD, { lines: [line(STD, 100_00, 20_00, 2000)] });
    expect(shape(result)).toEqual([
      [TELECOM, 80_00],
      [VAT_INPUT, 16_00],
      [PRIVATE, 24_00],
      [BANK, -120_00],
    ]);
    // The tax fields of the category line say what the VAT return and the E 1a see: the business part only.
    expect(result.lines[0]?.tax).toEqual({ code: STD, rateBp: 2000, baseAmount: 80_00, amount: 16_00, pointDate: '2026-03-15' });
    expect(result.lines[2]).toMatchObject({ accountId: PRIVATE, purpose: 'private_share' });
    expect(result.lines[2]?.tax).toBeUndefined();
    expect(result.categories[0]).toMatchObject({ lineIndex: 0, privateLineIndex: 2, inputTaxDeductible: true });
    expect(sum(result)).toBe(0);
  });

  it('a share of 0 posts as before, without a private line', () => {
    const result = post(STANDARD, { lines: [line(STD, 100_00, 20_00, 0)] });
    expect(shape(result)).toEqual([[TELECOM, 100_00], [VAT_INPUT, 20_00], [BANK, -120_00]]);
    expect(result.categories[0]?.privateLineIndex).toBeUndefined();
  });

  it('rounds half away from zero and the three parts always add up to the gross', () => {
    for (const [net, tax, share] of [[10_05, 2_01, 3333], [9_99, 2_00, 5000], [1_01, 20, 9999], [333_33, 66_67, 1], [7, 1, 5000]] as const) {
      const result = post(STANDARD, { lines: [line(STD, net, tax, share)] });
      const category = result.lines.find((l) => l.accountId === TELECOM)?.amount ?? 0;
      const input = result.lines.find((l) => l.accountId === VAT_INPUT)?.amount ?? 0;
      const private_ = result.lines.find((l) => l.accountId === PRIVATE)?.amount ?? 0;
      expect(category + input + private_).toBe(net + tax);
      expect(sum(result)).toBe(0);
    }
    // 5000 of 9_99 = 4.995 -> 5.00 (half away from zero); of 2_00 = 1_00; private 11_99 - 5_00 - 1_00
    const half = post(STANDARD, { lines: [line(STD, 9_99, 2_00, 5000)] });
    expect(shape(half)).toEqual([[TELECOM, 5_00], [VAT_INPUT, 1_00], [PRIVATE, 5_99], [BANK, -11_99]]);
  });

  it('all private (10000): nothing on the category, no input tax, the whole gross on the private account, no category needed', () => {
    const result = post(STANDARD, { lines: [line(STD, 100_00, 20_00, 10_000, null)] });
    expect(shape(result)).toEqual([[PRIVATE, 120_00], [BANK, -120_00]]);
    expect(result.categories[0]).toMatchObject({ lineIndex: undefined, privateLineIndex: 0 });
  });

  it('a line below 10000 still needs its category', () => {
    expect(errorOf(() => post(STANDARD, { lines: [line(STD, 100_00, 20_00, 9000, null)] }))).toBe('unknown_account');
  });

  it('tax that may not be deducted goes to the category in its business part, the private part takes the rest', () => {
    const result = post(STANDARD, { lines: [line(NON_DEDUCTIBLE, 100_00, 20_00, 2500)] });
    expect(shape(result)).toEqual([[TELECOM, 90_00], [PRIVATE, 30_00], [BANK, -120_00]]);
    expect(result.lines[0]?.tax).toMatchObject({ baseAmount: 75_00, amount: 15_00 });
  });

  it('a code without tax: the net splits, no VAT line', () => {
    const result = post(STANDARD, { lines: [line(NO_INPUT_TAX, 100_00, 0, 4000)] });
    expect(shape(result)).toEqual([[TELECOM, 60_00], [PRIVATE, 40_00], [BANK, -100_00]]);
  });

  it('small business: no input tax to deduct, the private part is a share of what was paid', () => {
    const result = post(SMALL, { lines: [line(NO_INPUT_TAX, 100_00, 0, 3000)] });
    expect(shape(result)).toEqual([[TELECOM, 70_00], [PRIVATE, 30_00], [BANK, -100_00]]);
  });

  it('a credit note (negative amounts) is split with the signs kept', () => {
    const result = post(STANDARD, { lines: [line(STD, -100_00, -20_00, 2000)] });
    expect(shape(result)).toEqual([[TELECOM, -80_00], [VAT_INPUT, -16_00], [PRIVATE, -24_00], [BANK, 120_00]]);
    expect(sum(result)).toBe(0);
  });

  it('two lines: one private line per document line, the first line can be all private', () => {
    const result = post(STANDARD, { lines: [line(STD, 50_00, 10_00, 10_000, null), line(STD, 100_00, 20_00, 1000)] });
    expect(shape(result)).toEqual([[TELECOM, 90_00], [VAT_INPUT, 18_00], [PRIVATE, 60_00], [PRIVATE, 12_00], [BANK, -180_00]]);
    expect(result.categories.map((c) => [c.lineIndex, c.privateLineIndex])).toEqual([[undefined, 2], [0, 3]]);
    expect(sum(result)).toBe(0);
  });

  it('a foreign currency: the share applies to the converted base amounts', () => {
    const result = post(STANDARD, {
      currency: 'USD',
      supplyDate: '2026-02-10',
      fx: { vatRate: '1.0850', paidBase: 92_00 },
      lines: [line(NO_INPUT_TAX, 100_00, 0, 2500)],
    });
    expect(shape(result)).toEqual([[TELECOM, 69_00], [PRIVATE, 23_00], [BANK, -92_00]]);
    expect(result.lines[0]?.original).toEqual({ amount: 75_00, currency: 'USD' });
    expect(sum(result)).toBe(0);
  });

  it('a foreign currency: refuses a line whose business part is 0 in the document currency while the base amount is not', () => {
    expect(
      errorOf(() => post(STANDARD, { currency: 'USD', supplyDate: '2026-02-10', fx: { vatRate: '1.0850', paidBase: 3 }, lines: [line(NO_INPUT_TAX, 1, 0, 6000)] })),
    ).toBe('invalid_amount');
  });

  it('refuses tax owed as the recipient: the tax owed is that of the whole supply', () => {
    expect(errorOf(() => post(STANDARD, { lines: [line(RC, 100_00, 0, 2000)] }))).toBe('private_share_not_supported_for_tax_code');
    expect(errorOf(() => post(STANDARD, { lines: [line(RC, 100_00, 0, 10_000, null)] }))).toBe('private_share_not_supported_for_tax_code');
  });

  it('refuses a share on a capitalised line, on income and out of range', () => {
    expect(errorOf(() => post(STANDARD, { lines: [{ ...line(STD, 100_00, 20_00, 2000), capitalise: true }] }))).toBe('private_share_not_supported_for_asset');
    expect(errorOf(() => post(STANDARD, { kind: 'income_received', lines: [line(STD, 100_00, 20_00, 2000, 'AT:ea.revenue_services')] }))).toBe('private_share_on_income');
    expect(errorOf(() => post(STANDARD, { lines: [line(STD, 100_00, 20_00, 10_001)] }))).toBe('invalid_amount');
    expect(errorOf(() => post(STANDARD, { lines: [line(STD, 100_00, 20_00, -1)] }))).toBe('invalid_amount');
  });

  it('without the system account private the booking is refused', () => {
    expect(errorOf(() => post(STANDARD, { lines: [line(STD, 100_00, 20_00, 2000)] }, ['private']))).toBe('missing_system_account');
  });
});
