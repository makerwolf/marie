/**
 * The cash-basis posting policy against the real Austrian module. Lives in the
 * db package because it is the one that may depend on a country module; no
 * database is needed.
 */
import { austria } from '@marie/country-at';
import { PostingError, postCashBasis, type Account, type BookingEvent, type BookingLine, type PostingErrorCode } from '@marie/ledger';
import { describe, expect, it } from 'vitest';

const STANDARD = 'AT:standard';
const SMALL = 'AT:small_business';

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

const ACCOUNTS = {
  office: 'AT:ea.office_supplies',
  software: 'AT:ea.software_subscriptions',
  revenue: 'AT:ea.revenue_services',
  bank: 'AT:sys.bank',
  cash: 'AT:sys.cash',
  private: 'AT:sys.private',
  vatInput: 'AT:sys.vat_input',
  vatPayable: 'AT:sys.vat_payable',
} as const;

const STD = 'AT:vat.standard';
const RC = 'AT:vat.reverse_charge.foreign_service';
const IC = 'AT:vat.intra_community_acquisition';
const NON_DEDUCTIBLE = 'AT:vat.input.non_deductible';
const NO_INPUT_TAX = 'AT:vat.input.none';
const SMALL_CODE = 'AT:vat.exempt.small_business';
const OUT_OF_SCOPE = 'AT:vat.out_of_scope.eu_b2b_service';

function post(schemeKey: string, event: Partial<BookingEvent> & { lines: readonly BookingLine[] }, options: { without?: readonly string[]; on?: string } = {}) {
  const on = options.on ?? '2026-03-15';
  const scheme = austria.taxProfile.schemes().find((s) => s.key === schemeKey);
  if (scheme === undefined) throw new Error('scheme');
  return postCashBasis(
    { kind: 'expense_paid', paymentDate: on, invoiceDate: on, paymentRole: 'bank', currency: 'EUR', description: 'test', ...event },
    {
      baseCurrency: 'EUR',
      accounts: chart(schemeKey, options.without),
      scheme,
      vatBasis: 'cash',
      taxCodes: austria.tax.codes(on),
      taxPointDate: (input) => austria.tax.taxPointDate(input),
    },
  );
}

const line = (accountId: string, taxCodeKey: string, net: number, tax: number): BookingLine => ({ accountId, taxCodeKey, net, tax });
/** Lines as [account, amount] pairs, so a test reads like the posting table. */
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

describe('cash_basis posting, AT:standard: expenses', () => {
  it('deductible input VAT: category net, Vorsteuer, bank gross', () => {
    const result = post(STANDARD, { lines: [line(ACCOUNTS.office, STD, 100_00, 20_00)] });
    expect(shape(result)).toEqual([
      [ACCOUNTS.office, 100_00],
      [ACCOUNTS.vatInput, 20_00],
      [ACCOUNTS.bank, -120_00],
    ]);
    expect(result.lines[0]?.tax).toEqual({ code: STD, rateBp: 2000, baseAmount: 100_00, amount: 20_00, pointDate: '2026-03-15' });
    expect(result.lines[1]?.tax).toBeUndefined();
    expect(result.warnings).toEqual([]);
    expect(sum(result)).toBe(0);
  });

  it('input VAT that may not be deducted is part of the cost; the tax fields still say so', () => {
    const result = post(STANDARD, { lines: [line(ACCOUNTS.office, NON_DEDUCTIBLE, 100_00, 20_00)] });
    expect(shape(result)).toEqual([
      [ACCOUNTS.office, 120_00],
      [ACCOUNTS.bank, -120_00],
    ]);
    expect(result.lines[0]?.tax).toMatchObject({ code: NON_DEDUCTIBLE, rateBp: 2000, baseAmount: 100_00, amount: 20_00 });
  });

  it('a purchase without input tax (AT:vat.input.none): the amount alone, no VAT line, no U 30 line', () => {
    const result = post(STANDARD, { lines: [line(ACCOUNTS.office, NO_INPUT_TAX, 100_00, 0)] });
    expect(shape(result)).toEqual([
      [ACCOUNTS.office, 100_00],
      [ACCOUNTS.bank, -100_00],
    ]);
    expect(result.warnings).toEqual([]);
    expect(austria.tax.codes('2026-03-15').find((code) => code.key === NO_INPUT_TAX)?.reportLines ?? []).toEqual([]);
  });

  it('a tax amount on AT:vat.input.none is refused', () => {
    expect(errorOf(() => post(STANDARD, { lines: [line(ACCOUNTS.office, NO_INPUT_TAX, 100_00, 20_00)] }))).toBe('tax_not_allowed');
  });

  it('reverse charge: the supplier is paid net, the tax is computed and owed and deducted', () => {
    const result = post(STANDARD, { supplyDate: '2026-02-10', paymentDate: '2026-03-15', lines: [line(ACCOUNTS.software, RC, 100_00, 0)] });
    expect(shape(result)).toEqual([
      [ACCOUNTS.software, 100_00],
      [ACCOUNTS.vatInput, 20_00],
      [ACCOUNTS.vatPayable, -20_00],
      [ACCOUNTS.bank, -100_00],
    ]);
    expect(result.lines[0]?.tax).toEqual({ code: RC, rateBp: 2000, baseAmount: 100_00, amount: 20_00, pointDate: '2026-02-28' });
    expect(result.warnings).toEqual([]);
  });

  it('reverse charge without a supply date: payment date as tax point, with a warning', () => {
    const result = post(STANDARD, { lines: [line(ACCOUNTS.software, RC, 100_00, 0)] });
    expect(result.lines[0]?.tax?.pointDate).toBe('2026-03-15');
    expect(result.warnings).toEqual([expect.objectContaining({ code: 'tax_point_assumed', lineIndex: 0 })]);
  });

  it('intra-community acquisition posts like reverse charge; tax point the invoice date, at the latest the 15th of the next month', () => {
    const result = post(STANDARD, { supplyDate: '2026-03-01', invoiceDate: '2026-04-20', lines: [line(ACCOUNTS.office, IC, 500_00, 0)] });
    expect(shape(result)).toEqual([
      [ACCOUNTS.office, 500_00],
      [ACCOUNTS.vatInput, 100_00],
      [ACCOUNTS.vatPayable, -100_00],
      [ACCOUNTS.bank, -500_00],
    ]);
    expect(result.warnings).toEqual([]);
    expect(result.lines[0]?.tax?.pointDate).toBe('2026-04-15');
  });

  it('several lines with different rates are summed into one VAT line and one payment', () => {
    const result = post(
      STANDARD,
      { paymentRole: 'cash', lines: [line(ACCOUNTS.office, STD, 100_00, 20_00), line(ACCOUNTS.software, 'AT:vat.reduced_10', 50_00, 5_00), line(ACCOUNTS.office, NON_DEDUCTIBLE, 10_00, 2_00)] },
    );
    expect(shape(result)).toEqual([
      [ACCOUNTS.office, 100_00],
      [ACCOUNTS.software, 50_00],
      [ACCOUNTS.office, 12_00],
      [ACCOUNTS.vatInput, 25_00],
      [ACCOUNTS.cash, -187_00],
    ]);
  });

  it('pays from the private account when asked to', () => {
    const result = post(STANDARD, { paymentRole: 'private', lines: [line(ACCOUNTS.office, STD, 100_00, 20_00)] });
    expect(result.lines.at(-1)).toMatchObject({ accountId: ACCOUNTS.private, amount: -120_00 });
  });

  it('a credit note (negative amounts) mirrors the posting', () => {
    const result = post(STANDARD, { lines: [line(ACCOUNTS.office, STD, -100_00, -20_00)] });
    expect(shape(result)).toEqual([
      [ACCOUNTS.office, -100_00],
      [ACCOUNTS.vatInput, -20_00],
      [ACCOUNTS.bank, 120_00],
    ]);
    expect(result.lines[0]?.tax).toMatchObject({ baseAmount: -100_00, amount: -20_00 });
  });

  it('a line with a 4.9 % code uses that rate from its start date', () => {
    const result = post(STANDARD, { paymentDate: '2026-08-01', lines: [line(ACCOUNTS.office, 'AT:vat.reduced_4_9', 1021, 50)] }, { on: '2026-08-01' });
    expect(result.warnings).toEqual([]);
    expect(result.lines[0]?.tax?.rateBp).toBe(490);
  });
});

describe('cash_basis posting, AT:standard: income', () => {
  const income = { kind: 'income_received' } as const;

  it('taxable income: bank gross, category net, VAT owed', () => {
    const result = post(STANDARD, { ...income, lines: [line(ACCOUNTS.revenue, STD, 100_00, 20_00)] });
    expect(shape(result)).toEqual([
      [ACCOUNTS.revenue, -100_00],
      [ACCOUNTS.vatPayable, -20_00],
      [ACCOUNTS.bank, 120_00],
    ]);
    expect(result.lines[0]?.tax).toEqual({ code: STD, rateBp: 2000, baseAmount: 100_00, amount: 20_00, pointDate: '2026-03-15' });
  });

  it('income outside the scope: no VAT line', () => {
    const result = post(STANDARD, { ...income, lines: [line(ACCOUNTS.revenue, OUT_OF_SCOPE, 100_00, 0)] });
    expect(shape(result)).toEqual([
      [ACCOUNTS.revenue, -100_00],
      [ACCOUNTS.bank, 100_00],
    ]);
    expect(result.lines[0]?.tax).toMatchObject({ code: OUT_OF_SCOPE, rateBp: 0, amount: 0 });
  });

  it('a credit note on income mirrors the posting', () => {
    const result = post(STANDARD, { ...income, lines: [line(ACCOUNTS.revenue, STD, -100_00, -20_00)] });
    expect(shape(result)).toEqual([
      [ACCOUNTS.revenue, 100_00],
      [ACCOUNTS.vatPayable, 20_00],
      [ACCOUNTS.bank, -120_00],
    ]);
  });
});

describe('cash_basis posting, AT:small_business', () => {
  it('income with the small-business code has no VAT line', () => {
    const result = post(SMALL, { kind: 'income_received', lines: [line(ACCOUNTS.revenue, SMALL_CODE, 100_00, 0)] });
    expect(shape(result)).toEqual([
      [ACCOUNTS.revenue, -100_00],
      [ACCOUNTS.bank, 100_00],
    ]);
    expect(result.lines[0]?.tax).toMatchObject({ code: SMALL_CODE, rateBp: 0, baseAmount: 100_00, amount: 0 });
  });

  it('rejects a taxable output code', () => {
    expect(errorOf(() => post(SMALL, { kind: 'income_received', lines: [line(ACCOUNTS.revenue, STD, 100_00, 20_00)] }))).toBe('scheme_does_not_charge_vat');
  });

  it('input VAT on an expense is not deducted: it is part of the cost (and the chart has no input VAT account)', () => {
    const result = post(SMALL, { lines: [line(ACCOUNTS.office, STD, 100_00, 20_00)] });
    expect(shape(result)).toEqual([
      [ACCOUNTS.office, 120_00],
      [ACCOUNTS.bank, -120_00],
    ]);
  });

  it('reverse charge: tax is owed but not deducted, so it is part of the cost', () => {
    const result = post(SMALL, { supplyDate: '2026-02-10', lines: [line(ACCOUNTS.software, RC, 100_00, 0)] });
    expect(shape(result)).toEqual([
      [ACCOUNTS.software, 120_00],
      [ACCOUNTS.vatPayable, -20_00],
      [ACCOUNTS.bank, -100_00],
    ]);
    expect(result.lines[0]?.tax).toMatchObject({ baseAmount: 100_00, amount: 20_00, pointDate: '2026-02-28' });
  });
});

describe('cash_basis posting: rounding and warnings', () => {
  it('rounds half away from zero and tolerates one minor unit', () => {
    // 13 % of 50 is 6.5: the policy expects 7; 6 and 7 pass, 5 warns.
    const at = (tax: number) => post(STANDARD, { lines: [line(ACCOUNTS.office, 'AT:vat.reduced_13', 50, tax)] }).warnings.map((w) => w.code);
    expect(at(7)).toEqual([]);
    expect(at(6)).toEqual([]);
    expect(at(5)).toEqual(['tax_differs_from_rate']);
    expect(at(8)).toEqual([]);
    expect(at(9)).toEqual(['tax_differs_from_rate']);
  });

  it('warns but never blocks: the document tax is booked as it stands', () => {
    const result = post(STANDARD, { lines: [line(ACCOUNTS.office, STD, 100_00, 19_00)] });
    expect(result.warnings).toEqual([expect.objectContaining({ code: 'tax_differs_from_rate', lineIndex: 0 })]);
    expect(shape(result)).toEqual([
      [ACCOUNTS.office, 100_00],
      [ACCOUNTS.vatInput, 19_00],
      [ACCOUNTS.bank, -119_00],
    ]);
  });

  it('warns per line with its index', () => {
    const result = post(STANDARD, { lines: [line(ACCOUNTS.office, STD, 100_00, 20_00), line(ACCOUNTS.office, STD, 100_00, 25_00)] });
    expect(result.warnings.map((w) => w.lineIndex)).toEqual([1]);
  });

  it('reverse charge: a tax the document does show is ignored and compared with the computed one', () => {
    const result = post(STANDARD, { supplyDate: '2026-02-10', lines: [line(ACCOUNTS.software, RC, 100_00, 5_00)] });
    expect(result.warnings.map((w) => w.code)).toEqual(['tax_differs_from_rate']);
    expect(result.lines[1]).toMatchObject({ accountId: ACCOUNTS.vatInput, amount: 20_00 });
  });
});

describe('cash_basis posting: a document in a foreign currency (ADR-0026)', () => {
  const usd = (lines: readonly BookingLine[], fx: BookingEvent['fx'] = { vatRate: '1.0850', paidBase: 92_00 }, scheme = STANDARD) =>
    post(scheme, { currency: 'USD', supplyDate: '2026-02-10', paymentDate: '2026-03-15', fx, lines });

  it('reverse charge, deductible: tax base converted for VAT, the amount that moved on the money side', () => {
    const result = usd([line(ACCOUNTS.software, RC, 100_00, 0)]);
    // 100.00 USD / 1.0850 = 92.17 EUR of tax base, 18.43 of tax; 92.00 EUR moved
    expect(shape(result)).toEqual([
      [ACCOUNTS.software, 92_00],
      [ACCOUNTS.vatInput, 18_43],
      [ACCOUNTS.vatPayable, -18_43],
      [ACCOUNTS.bank, -92_00],
    ]);
    expect(result.lines[0]?.tax).toEqual({ code: RC, rateBp: 2000, baseAmount: 92_17, amount: 18_43, pointDate: '2026-02-28' });
    expect(result.lines[0]?.original).toEqual({ amount: 100_00, currency: 'USD' });
    expect(result.lines[1]?.original).toBeUndefined();
    expect(result.lines.every((l) => l.currency === 'EUR')).toBe(true);
    expect(sum(result)).toBe(0);
  });

  it('reverse charge, not deductible: the tax is part of the cost', () => {
    const result = usd([line(ACCOUNTS.software, RC, 100_00, 0)], undefined, SMALL);
    expect(shape(result)).toEqual([
      [ACCOUNTS.software, 92_00 + 18_43],
      [ACCOUNTS.vatPayable, -18_43],
      [ACCOUNTS.bank, -92_00],
    ]);
    expect(sum(result)).toBe(0);
  });

  it('two lines: what moved is split in proportion to the net, exactly', () => {
    const result = usd([line(ACCOUNTS.software, RC, 100_00, 0), line(ACCOUNTS.office, RC, 50_00, 0)], { vatRate: '1.0850', paidBase: 138_01 });
    const categories = result.lines.slice(0, 2).map((l) => l.amount);
    expect(categories).toEqual([92_01, 46_00]);
    expect(result.lines.at(-1)).toMatchObject({ accountId: ACCOUNTS.bank, amount: -138_01 });
    expect(result.lines[0]?.tax?.baseAmount).toBe(92_17);
    expect(result.lines[1]?.tax?.baseAmount).toBe(46_08);
    expect(sum(result)).toBe(0);
  });

  it('a credit note: negative lines, money received', () => {
    const result = usd([line(ACCOUNTS.software, RC, -100_00, 0)]);
    expect(shape(result)).toEqual([
      [ACCOUNTS.software, -92_00],
      [ACCOUNTS.vatInput, -18_43],
      [ACCOUNTS.vatPayable, 18_43],
      [ACCOUNTS.bank, 92_00],
    ]);
    expect(result.lines[0]?.tax).toMatchObject({ baseAmount: -92_17, amount: -18_43 });
    expect(result.lines[0]?.original).toEqual({ amount: -100_00, currency: 'USD' });
    expect(sum(result)).toBe(0);
  });

  it('a code without tax: only the money side', () => {
    const result = usd([line(ACCOUNTS.software, NO_INPUT_TAX, 100_00, 0)]);
    expect(shape(result)).toEqual([
      [ACCOUNTS.software, 92_00],
      [ACCOUNTS.bank, -92_00],
    ]);
    expect(result.lines[0]?.original).toEqual({ amount: 100_00, currency: 'USD' });
  });

  it.each<[string, () => unknown, PostingErrorCode]>([
    ['tax on the document', () => usd([line(ACCOUNTS.office, STD, 100_00, 20_00)]), 'foreign_currency_tax_on_document'],
    ['a taxable code without the tax shown', () => usd([line(ACCOUNTS.office, STD, 100_00, 0)]), 'foreign_currency_tax_on_document'],
    ['tax shown on a reverse-charge line', () => usd([line(ACCOUNTS.software, RC, 100_00, 5_00)]), 'foreign_currency_tax_on_document'],
    ['no conversion data', () => post(STANDARD, { currency: 'USD', lines: [line(ACCOUNTS.software, RC, 100_00, 0)] }), 'foreign_currency_unsupported'],
    ['income without conversion data', () => post(STANDARD, { kind: 'income_received', currency: 'USD', lines: [line(ACCOUNTS.revenue, OUT_OF_SCOPE, 100_00, 0)] }), 'foreign_currency_unsupported'],
    ['a zero amount that moved', () => usd([line(ACCOUNTS.software, RC, 100_00, 0)], { vatRate: '1.0850', paidBase: 0 }), 'invalid_amount'],
    ['a malformed rate', () => usd([line(ACCOUNTS.software, RC, 100_00, 0)], { vatRate: '1,085', paidBase: 92_00 }), 'invalid_amount'],
    ['lines with different signs', () => usd([line(ACCOUNTS.software, RC, 100_00, 0), line(ACCOUNTS.office, RC, -10_00, 0)]), 'inconsistent_signs'],
    ['a line too small for a share', () => usd([line(ACCOUNTS.software, RC, 100_000_00, 0), line(ACCOUNTS.office, RC, 1, 0)], { vatRate: '1.0850', paidBase: 10 }), 'invalid_amount'],
    ['conversion data for a document in Euro', () => post(STANDARD, { fx: { vatRate: '1.085', paidBase: 100_00 }, lines: [line(ACCOUNTS.office, STD, 100_00, 20_00)] }), 'invalid_amount'],
  ])('refuses: %s', (_name, run, code) => {
    expect(errorOf(run)).toBe(code);
  });
});

describe('cash_basis posting: typed errors', () => {
  const ok = [line(ACCOUNTS.office, STD, 100_00, 20_00)];

  it.each<[string, () => unknown, PostingErrorCode]>([
    ['foreign currency without conversion data', () => post(STANDARD, { currency: 'USD', lines: ok }), 'foreign_currency_unsupported'],
    ['no lines', () => post(STANDARD, { lines: [] }), 'no_lines'],
    ['zero net', () => post(STANDARD, { lines: [line(ACCOUNTS.office, STD, 0, 0)] }), 'invalid_amount'],
    ['fractional amount', () => post(STANDARD, { lines: [line(ACCOUNTS.office, STD, 100.5, 20)] }), 'invalid_amount'],
    ['net and tax with different signs', () => post(STANDARD, { lines: [line(ACCOUNTS.office, STD, 100_00, -20_00)] }), 'inconsistent_signs'],
    ['unknown category', () => post(STANDARD, { lines: [line('nope', STD, 100_00, 20_00)] }), 'unknown_account'],
    ['income category for an expense', () => post(STANDARD, { lines: [line(ACCOUNTS.revenue, STD, 100_00, 20_00)] }), 'wrong_category_kind'],
    ['expense category for income', () => post(STANDARD, { kind: 'income_received', lines: [line(ACCOUNTS.office, STD, 100_00, 20_00)] }), 'wrong_category_kind'],
    ['a system account as category', () => post(STANDARD, { lines: [line(ACCOUNTS.bank, STD, 100_00, 20_00)] }), 'wrong_category_kind'],
    ['unknown tax code', () => post(STANDARD, { lines: [line(ACCOUNTS.office, 'AT:vat.nope', 100_00, 20_00)] }), 'tax_code_not_valid'],
    ['4.9 % before it exists', () => post(STANDARD, { lines: [line(ACCOUNTS.office, 'AT:vat.reduced_4_9', 100_00, 4_90)] }), 'tax_code_not_valid'],
    ['output-only code on an expense', () => post(STANDARD, { lines: [line(ACCOUNTS.office, SMALL_CODE, 100_00, 0)] }), 'wrong_direction'],
    ['input-only code on income', () => post(STANDARD, { kind: 'income_received', lines: [line(ACCOUNTS.revenue, NON_DEDUCTIBLE, 100_00, 20_00)] }), 'wrong_direction'],
    ['tax on a code without tax', () => post(STANDARD, { kind: 'income_received', lines: [line(ACCOUNTS.revenue, OUT_OF_SCOPE, 100_00, 20_00)] }), 'tax_not_allowed'],
    ['reverse charge on income', () => post(STANDARD, { kind: 'income_received', lines: [line(ACCOUNTS.revenue, RC, 100_00, 0)] }), 'reverse_charge_on_income'],
    ['no input VAT account', () => post(STANDARD, { lines: ok }, { without: ['vat_input'] }), 'missing_system_account'],
    ['no bank account', () => post(STANDARD, { lines: ok }, { without: ['bank'] }), 'missing_system_account'],
    ['no VAT payable account', () => post(STANDARD, { kind: 'income_received', lines: [line(ACCOUNTS.revenue, STD, 100_00, 20_00)] }, { without: ['vat_payable'] }), 'missing_system_account'],
  ])('%s', (_name, run, code) => {
    expect(errorOf(run)).toBe(code);
  });

  it('no accrual basis yet: the module refuses and the policy lets that through', () => {
    const scheme = austria.taxProfile.schemes()[0];
    if (scheme === undefined) throw new Error('scheme');
    expect(() =>
      postCashBasis(
        { kind: 'expense_paid', paymentDate: '2026-03-15', paymentRole: 'bank', currency: 'EUR', description: 'x', lines: ok },
        { baseCurrency: 'EUR', accounts: chart(STANDARD), scheme, vatBasis: 'accrual', taxCodes: austria.tax.codes('2026-03-15'), taxPointDate: (input) => austria.tax.taxPointDate(input) },
      ),
    ).toThrow(/not supported yet/);
  });
});

describe('rate date with the Austrian module', () => {
  const reduced = 'AT:vat.reduced_4_9';

  it('selects the codes of the supply date: 4.9 % is not offered for a supply of 2026-06-30 paid on 2026-07-05', () => {
    const early = austria.tax.rateDate({ paymentDate: '2026-07-05', supplyDate: '2026-06-30' });
    expect(early).toMatchObject({ date: '2026-06-30', assumed: false });
    expect(austria.tax.codes(early.date).some((c) => c.key === reduced)).toBe(false);
    const late = austria.tax.rateDate({ paymentDate: '2026-06-20', supplyDate: '2026-07-01' });
    expect(austria.tax.codes(late.date).find((c) => c.key === reduced)?.rate).toBe(490);
  });

  it('falls back to the payment date and flags it as assumed', () => {
    expect(austria.tax.rateDate({ paymentDate: '2026-07-05' })).toMatchObject({ date: '2026-07-05', assumed: true });
  });

  it('throws OutsideKnowledgeError for a supply in December 2024 paid in January 2025', () => {
    expect(() => austria.tax.rateDate({ paymentDate: '2025-01-10', supplyDate: '2024-12-20' })).toThrow(expect.objectContaining({ name: 'OutsideKnowledgeError' }));
  });
});

describe('cash_basis posting: income in a foreign currency (ADR-0045, slice 3)', () => {
  const income = (lines: readonly BookingLine[], fx: BookingEvent['fx'] = { vatRate: '1.0850', paidBase: 92_00 }) =>
    post(STANDARD, { kind: 'income_received', currency: 'USD', paymentDate: '2026-03-15', supplyDate: '2026-02-10', fx, lines });

  it('without tax: the amount that arrived goes to the category, the tax base is converted', () => {
    const result = income([line(ACCOUNTS.revenue, OUT_OF_SCOPE, 100_00, 0)]);
    expect(shape(result)).toEqual([
      [ACCOUNTS.revenue, -92_00],
      [ACCOUNTS.bank, 92_00],
    ]);
    expect(result.lines[0]?.tax).toMatchObject({ code: OUT_OF_SCOPE, baseAmount: 92_17, amount: 0 });
    expect(result.lines[0]?.original).toEqual({ amount: 100_00, currency: 'USD' });
    expect(result.lines.every((l) => l.currency === 'EUR')).toBe(true);
    expect(sum(result)).toBe(0);
  });

  it('with 20 % tax and two lines: tax converted per line, the rest shared by net', () => {
    // 100.00 + 50.00 USD net, 20.00 + 10.00 USD tax; 1 EUR = 1.0850 USD; 165.90 EUR arrived for 180.00 USD
    const result = income([line(ACCOUNTS.revenue, STD, 100_00, 20_00), line(ACCOUNTS.revenue, STD, 50_00, 10_00)], { vatRate: '1.0850', paidBase: 165_90 });
    // tax 20.00 / 1.0850 = 18.43, 10.00 / 1.0850 = 9.22 -> 27.65; rest 138.25 split 2:1
    expect(shape(result)).toEqual([
      [ACCOUNTS.revenue, -92_17],
      [ACCOUNTS.revenue, -46_08],
      [ACCOUNTS.vatPayable, -27_65],
      [ACCOUNTS.bank, 165_90],
    ]);
    expect(result.lines[0]?.tax).toEqual({ code: STD, rateBp: 2000, baseAmount: 92_17, amount: 18_43, pointDate: '2026-03-15' });
    expect(result.lines[1]?.tax).toMatchObject({ baseAmount: 46_08, amount: 9_22 });
    expect(result.warnings).toEqual([]);
    expect(sum(result)).toBe(0);
  });

  it('the shares add up to exactly what arrived, whatever the rounding', () => {
    const lines = [line(ACCOUNTS.revenue, STD, 33_33, 6_67), line(ACCOUNTS.revenue, STD, 33_33, 6_67), line(ACCOUNTS.revenue, STD, 33_34, 6_67)];
    const result = income(lines, { vatRate: '1.0850', paidBase: 99_99 });
    expect(sum(result)).toBe(0);
    expect(result.lines.at(-1)?.amount).toBe(99_99);
    const taxes = result.lines.slice(0, 3).map((l) => l.tax?.amount ?? 0);
    const money = result.lines.slice(0, 3).map((l) => -l.amount);
    const vat = result.lines.find((l) => l.accountId === ACCOUNTS.vatPayable);
    expect(taxes.reduce((a, b) => a + b, 0)).toBe(-(vat?.amount ?? 0));
    expect(money.reduce((a, b) => a + b, 0) + taxes.reduce((a, b) => a + b, 0)).toBe(99_99);
  });

  it('warns when the tax shown is not the rate of the net (compared in the document currency)', () => {
    const result = income([line(ACCOUNTS.revenue, STD, 100_00, 15_00)], { vatRate: '1.0850', paidBase: 106_00 });
    expect(result.warnings).toMatchObject([{ code: 'tax_differs_from_rate', lineIndex: 0 }]);
    expect(sum(result)).toBe(0);
  });

  it.each<[string, () => unknown, PostingErrorCode]>([
    ['the tax is all of what arrived', () => income([line(ACCOUNTS.revenue, STD, 100_00, 20_00)], { vatRate: '1.0850', paidBase: 18_43 }), 'invalid_amount'],
    ['the tax is more than what arrived', () => income([line(ACCOUNTS.revenue, STD, 100_00, 20_00)], { vatRate: '1.0850', paidBase: 10_00 }), 'invalid_amount'],
    ['a line too small for a share', () => income([line(ACCOUNTS.revenue, OUT_OF_SCOPE, 100_000_00, 0), line(ACCOUNTS.revenue, OUT_OF_SCOPE, 1, 0)], { vatRate: '1.0850', paidBase: 10 }), 'invalid_amount'],
    ['a zero amount that arrived', () => income([line(ACCOUNTS.revenue, OUT_OF_SCOPE, 100_00, 0)], { vatRate: '1.0850', paidBase: 0 }), 'invalid_amount'],
    ['reverse charge on income', () => income([line(ACCOUNTS.revenue, RC, 100_00, 0)]), 'reverse_charge_on_income'],
    ['tax on a code without tax', () => income([line(ACCOUNTS.revenue, OUT_OF_SCOPE, 100_00, 5_00)]), 'tax_not_allowed'],
  ])('refuses: %s', (_name, run, code) => {
    expect(errorOf(run)).toBe(code);
  });
});
