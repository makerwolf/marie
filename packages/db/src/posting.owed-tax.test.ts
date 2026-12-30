/**
 * Tax owed by the recipient of an unpaid purchase (ADR-0070 section 3) in the posting policy, against the real Austrian module.
 * No database.
 */
import { austria } from '@marie/country-at';
import { PostingError, owedTaxWaiting, postCashBasis, postOwedTax, type Account, type BookingEvent, type BookingLine, type OwedTaxEvent, type PostingContext, type PostingErrorCode } from '@marie/ledger';
import { describe, expect, it } from 'vitest';

const STANDARD = 'AT:standard';
const SMALL = 'AT:small_business';
const TELECOM = 'AT:ea.telecom';
const BANK = 'AT:sys.bank';
const VAT_INPUT = 'AT:sys.vat_input';
const VAT_PAYABLE = 'AT:sys.vat_payable';
const OWED = 'AT:sys.owed_tax';
const RC = 'AT:vat.reverse_charge.foreign_service';
const STD = 'AT:vat.standard';

function chart(schemeKey: string): Account[] {
  return austria.chart.template(schemeKey, '2026-03-15').map((spec) => ({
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
    reportsAs: null,
    defaultPrivateShareBp: null,
    defaultPrivateShareNote: null,
  }));
}

function context(schemeKey: string, codes = austria.tax.codes('2026-03-15')): PostingContext {
  const scheme = austria.taxProfile.schemes().find((s) => s.key === schemeKey);
  if (scheme === undefined) throw new Error('scheme');
  return { baseCurrency: 'EUR', accounts: chart(schemeKey), scheme, vatBasis: 'cash', taxCodes: codes, taxPointDate: (input) => austria.tax.taxPointDate(input) };
}

const line = (net: number, extra: Partial<BookingLine> = {}): BookingLine => ({ accountId: TELECOM, taxCodeKey: RC, net, tax: 0, ...extra });
const event = (lines: readonly BookingLine[], extra: Partial<OwedTaxEvent> = {}): OwedTaxEvent => ({ paymentDate: '2026-03-15', supplyDate: '2026-03-15', invoiceDate: '2026-03-15', currency: 'EUR', description: 'test', lines, ...extra });
const payment = (lines: readonly BookingLine[]): BookingEvent => ({ kind: 'expense_paid', paymentDate: '2026-05-02', supplyDate: '2026-03-15', invoiceDate: '2026-03-15', paymentRole: 'bank', currency: 'EUR', description: 'test', lines });
const shape = (result: { readonly lines: ReadonlyArray<{ accountId: string; amount: number }> }) => result.lines.map((l) => [l.accountId, l.amount]);
const errorOf = (run: () => unknown): PostingErrorCode => {
  try {
    run();
  } catch (error) {
    if (error instanceof PostingError) return error.code;
    throw error;
  }
  throw new Error('expected a PostingError');
};
/** A code without input tax deduction, made up for the test. */
const withoutDeduction = austria.tax.codes('2026-03-15').map((code) => (code.key === RC ? { ...code, inputDeductible: false } : code));

describe('the tax of an unpaid purchase', () => {
  it('books the tax owed with its tax fields and the input tax, at the end of the month of the supply', () => {
    const result = postOwedTax(event([line(100_00)]), context(STANDARD));
    expect(result.entryDate).toBe('2026-03-31');
    expect(shape(result)).toEqual([[VAT_PAYABLE, -20_00], [VAT_INPUT, 20_00]]);
    expect(result.lines[0]?.tax).toEqual({ code: RC, rateBp: 2000, baseAmount: 100_00, amount: 20_00, pointDate: '2026-03-31' });
    expect(result.lines[1]?.tax).toBeUndefined();
  });

  it.each([
    ['a small business', SMALL, undefined],
    ['a code without deduction', STANDARD, withoutDeduction],
  ] as const)('%s: the tax waits for the payment and is no expense yet', (_name, scheme, codes) => {
    const result = postOwedTax(event([line(100_00)]), context(scheme, codes));
    expect(shape(result)).toEqual([[VAT_PAYABLE, -20_00], [OWED, 20_00]]);
  });

  it('a credit note turns the signs', () => {
    const result = postOwedTax(event([line(-100_00)]), context(STANDARD));
    expect(shape(result)).toEqual([[VAT_PAYABLE, 20_00], [VAT_INPUT, -20_00]]);
    expect(result.lines[0]?.tax).toMatchObject({ baseAmount: -100_00, amount: -20_00 });
  });

  it('lines with opposite signs keep a line on the input tax each, also when they add up to 0', () => {
    const result = postOwedTax(event([line(100_00), line(-100_00)]), context(STANDARD));
    expect(shape(result)).toEqual([[VAT_PAYABLE, -20_00], [VAT_INPUT, 20_00], [VAT_PAYABLE, 20_00], [VAT_INPUT, -20_00]]);
  });

  it('what waits is found per line: a rounded tax has none, a deductible line has none, an entry of before has none', () => {
    const codes = [...austria.tax.codes('2026-03-15')];
    const ND = 'AT:vat.reverse_charge.foreign_service_non_deductible';
    const lines = [line(2, { taxCodeKey: ND }), line(100_00, { taxCodeKey: ND }), line(50_00, { taxCodeKey: STD, tax: 10_00 }), line(30_00), line(-40_00, { taxCodeKey: ND })];
    const entry = postOwedTax(event(lines), context(STANDARD, codes)).lines;
    expect(owedTaxWaiting(entry, OWED, lines)).toEqual([0, 20_00, 0, 0, -8_00]);
    const before = [entry[0]!, { accountId: TELECOM, amount: 20_00, currency: 'EUR' }];
    expect(owedTaxWaiting(before, OWED, [line(100_00, { taxCodeKey: ND })])).toEqual([0]);
    const usd = postOwedTax(event([line(110_00, { taxCodeKey: ND })], { currency: 'USD', vatRate: '1.10000000' }), context(STANDARD, codes)).lines;
    expect(owedTaxWaiting(usd, OWED, [line(110_00, { taxCodeKey: ND })])).toEqual([20_00]);
  });

  it('the payment makes the waiting tax an expense, on lines of its own', () => {
    const result = postCashBasis(payment([line(100_00, { owedTaxBooked: true, owedTaxWaiting: 20_00 })]), context(SMALL));
    expect(shape(result)).toEqual([[TELECOM, 100_00], [TELECOM, 20_00], [OWED, -20_00], [BANK, -100_00]]);
    expect(result.lines.every((l) => l.tax === undefined)).toBe(true);
    expect(errorOf(() => postCashBasis(payment([line(100_00, { owedTaxWaiting: 20_00 })]), context(SMALL)))).toBe('invalid_amount');
  });

  it('converts a foreign currency and books only the lines that owe a tax', () => {
    const result = postOwedTax(event([line(110_00), line(50_00, { taxCodeKey: STD, tax: 10_00 })], { currency: 'USD', vatRate: '1.10000000' }), context(STANDARD));
    expect(result.lines[0]).toMatchObject({ amount: -20_00, original: { amount: 110_00, currency: 'USD' }, tax: { baseAmount: 100_00 } });
    expect(result.lines).toHaveLength(2);
  });

  it('refuses where there is nothing to book, and an asset whose tax is part of its cost', () => {
    expect(errorOf(() => postOwedTax(event([line(50_00, { taxCodeKey: STD, tax: 10_00 })]), context(STANDARD)))).toBe('owed_tax_nothing_to_book');
    expect(errorOf(() => postOwedTax(event([line(2)]), context(STANDARD)))).toBe('owed_tax_nothing_to_book');
    expect(errorOf(() => postOwedTax(event([line(100_00, { capitalise: true })]), context(SMALL)))).toBe('owed_tax_on_asset_without_deduction');
  });

  it('the payment afterwards carries the net only, without tax fields, when nothing waits', () => {
    const result = postCashBasis(payment([line(100_00, { owedTaxBooked: true })]), context(SMALL));
    expect(shape(result)).toEqual([[TELECOM, 100_00], [BANK, -100_00]]);
    expect(result.lines.every((l) => l.tax === undefined)).toBe(true);
    expect(result.categories[0]).toMatchObject({ rateBp: 2000, taxPointDate: '2026-03-31', cost: 120_00, inputTaxDeductible: false });
    expect(result.warnings).toEqual([]);
    expect(errorOf(() => postCashBasis(payment([line(50_00, { taxCodeKey: STD, tax: 10_00, owedTaxBooked: true })]), context(STANDARD)))).toBe('owed_tax_not_owed_code');
  });
});
