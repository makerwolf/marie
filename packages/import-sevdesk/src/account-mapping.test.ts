/**
 * The plan for open years (ADR-0022, section 3, part 1): the template of the account mapping, its strict reading, the
 * knowledge range of the country, and what the mapping makes of the expense vouchers of an open year. A toy country stands in
 * for a real one: this package knows none.
 */
import { describe, expect, it } from 'vitest';
import {
  AccountMappingError,
  accountCombinations,
  applyAccountMapping,
  buildAccountMappingTemplate,
  combinationKey,
  parseAccountMapping,
  proposedVehicleChoice,
  splitGross,
  taxCodeFits,
  type AccountMapping,
  type AccountMappingFile,
  type OpenYearCountry,
  keyOfCombination,
  type OpenYearTaxCode,
} from './account-mapping.js';
import { buildPlan, type ImportPlan, type PlanOptions, type PlannedOpenReceipt } from './plan.js';
import { buildReport, formatReport } from './report.js';
import { seriesRecurringCounts } from './series-template.js';
import { buildTotals, totalsToCsv, totalsToJson } from './totals.js';
import { BANK_IBAN, ExportBuilder, FIXTURE_SECRETS, fileChecksOf, openYearExport, syntheticExport, toExportData, type SyntheticExport } from './testing.js';

const OPTIONS: PlanOptions = { cutover: '2026-11-30', closedThroughYear: 2025, today: '2026-11-29' };

const code = (key: string, over: Partial<OpenYearTaxCode> = {}): OpenYearTaxCode => ({ key, direction: 'both', rateBp: 2000, reverseCharge: false, inputDeductible: true, validFrom: '2026-01-01', validUntil: null, label: null, ...over });
/** A country that is not any real one: it answers for 2026 (and for 2027 with `until`). */
function toy(over: { from?: string; until?: string; codes?: readonly OpenYearTaxCode[] } = {}): OpenYearCountry {
  const codes = over.codes ?? [
    code('XX:std'),
    code('XX:red', { rateBp: 1000 }),
    code('XX:zero', { rateBp: 0 }),
    code('XX:out', { direction: 'output' }),
    code('XX:norate', { rateBp: null }),
    code('XX:rc', { reverseCharge: true }),
    code('XX:late', { validFrom: '2026-06-01' }),
    code('XX:early', { validUntil: '2026-03-31' }),
  ];
  return {
    knowledgeFrom: over.from ?? '2026-01-01',
    knowledgeUntil: over.until ?? '2026-12-31',
    taxCodes: (on) => codes.filter((c) => c.validFrom <= on && (c.validUntil === null || on <= c.validUntil)),
    expenseCategories: () => [
      { key: 'XX:office', label: 'Office' },
      { key: 'XX:travel', label: 'Travel' },
    ],
    incomeCategories: () => [{ key: 'XX:sales', label: 'Sales' }],
    rateDate: (input) => input.supplyDate ?? input.paymentDate,
  };
}

const planOf = (exported: SyntheticExport, options: Partial<PlanOptions> = {}): ImportPlan => buildPlan(toExportData(exported), fileChecksOf(exported), { ...OPTIONS, ...options });
/** The bank mapping of the check account 201, as if the person had given one. */
const withBank = (plan: ImportPlan, ids: readonly string[] = ['201']): ImportPlan => ({
  ...plan,
  bankMapping: true,
  bankAccounts: ids.map((checkAccountId) => ({ checkAccountId, name: 'Mapped', iban: null, seamDate: '2026-11-01', startDate: '2026-01-01' })),
});
const count = (plan: ImportPlan, reason: string, kind?: string): number =>
  plan.problems.filter((problem) => problem.reason === reason && (kind === undefined || problem.kind === kind)).reduce((sum, problem) => sum + problem.count, 0);

type Row = Record<string, unknown>;
/** The template as a plain object, every combination decided by `decide` (default: office, standard rate for 20 %, reduced for 10 %, zero for 0 %). */
function filled(plan: ImportPlan, country: OpenYearCountry, decide?: (row: Row) => void): Omit<AccountMappingFile, 'combinations'> & { combinations: Row[] } {
  const template = JSON.parse(JSON.stringify(buildAccountMappingTemplate(plan, country))) as Omit<AccountMappingFile, 'combinations'> & { combinations: Row[] };
  for (const row of template.combinations) {
    row['category'] = row['direction'] === 'income' ? 'XX:sales' : 'XX:office';
    row['taxCodeKey'] = row['ratePercent'] === 20 ? 'XX:std' : row['ratePercent'] === 10 ? 'XX:red' : 'XX:zero';
    decide?.(row);
  }
  return template;
}
const apply = (plan: ImportPlan, country: OpenYearCountry, file: unknown): ImportPlan => {
  const mapping = parseAccountMapping(file, accountCombinations(plan, country), country, { until: plan.cutover, closedThroughYear: plan.closedThroughYear });
  return applyAccountMapping(plan, mapping, country);
};
const refusal = (plan: ImportPlan, country: OpenYearCountry, file: unknown, options: { until?: string; closedThroughYear?: number | null } = {}): Record<string, number> => {
  try {
    parseAccountMapping(file, accountCombinations(plan, country), country, { until: options.until ?? plan.cutover, closedThroughYear: options.closedThroughYear === undefined ? plan.closedThroughYear : options.closedThroughYear });
  } catch (error) {
    expect(error).toBeInstanceOf(AccountMappingError);
    return Object.fromEntries((error as AccountMappingError).problems.map((problem) => [problem.code, problem.count]));
  }
  throw new Error('the mapping was not refused');
};

describe('the candidates of an open year', () => {
  const plan = planOf(openYearExport());

  it('are the vouchers in scope for the open year (a revenue voucher too), and none of the others; the plan without a mapping is as it was', () => {
    expect(plan.openYears).toEqual([2026]);
    expect(plan.openCandidates.map((c) => c.sourceId).sort()).toEqual(['7001', '7002', '7003', '7004', '7005', '7006', '7007', '7008', '7009', '7010', '7011', '7012', '7013', '7014', '7015']);
    expect(plan.openReceipts).toEqual([]);
    expect(plan.openYearPlans).toEqual([]);
    expect(plan.accountMapping).toBe(false);
    // today's reasons are all there, with nothing new
    expect(count(plan, 'document_in_open_year', 'voucher')).toBe(14);
    expect(count(plan, 'document_open_at_boundary', 'voucher')).toBe(1);
    for (const reason of ['open_year_outside_knowledge', 'open_receipt_part_payments', 'open_receipt_negative', 'open_receipt_payment_unresolved']) expect(count(plan, reason)).toBe(0);
  });

  it('carry what part 2 needs: header, lines with the source, the file, the payments in open years', () => {
    const paid = plan.openCandidates.find((c) => c.sourceId === '7002');
    expect(paid).toMatchObject({
      kind: 'invoice',
      issueDate: '2026-03-05',
      currency: 'EUR',
      netTotal: 10000,
      taxTotal: 2000,
      grossTotal: 12000,
      planYear: 2026,
      taxType: 'custom',
      taxSetId: null,
      hold: null,
      relatesTo: '2026-03-10',
      payments: [{ date: '2026-03-10', amount: 12000, transactionId: '301', checkAccountId: '201' }],
    });
    expect(paid?.fileName).toBe('voucher-7002.pdf');
    expect(paid?.candidateLines).toEqual([{ description: 'Bürobedarf Marke Foo', accountingTypeId: '101', accountNumber: '6000', accountName: 'Zzyzx Papier', accountTranslationCode: null, accountBuiltIn: true, net: 10000, tax: 2000, rateBp: 2000, asset: false }]);
    expect(plan.openCandidates.find((c) => c.sourceId === '7006')).toMatchObject({ taxSetId: '55', payments: [], hold: null });
    expect(plan.openCandidates.find((c) => c.sourceId === '7015')?.fileName).toBeNull();
    // a document dated before the boundary and unpaid belongs to the first open year
    expect(plan.openCandidates.find((c) => c.sourceId === '7012')).toMatchObject({ planYear: 2026, issueDate: '2025-12-20', hold: null });
  });

  it('say why a voucher cannot be planned, whatever the mapping says', () => {
    const holds = Object.fromEntries(plan.openCandidates.map((c) => [c.sourceId, c.hold]));
    expect(holds).toMatchObject({
      '7003': 'open_receipt_part_payments',
      '7004': 'open_receipt_part_payments',
      '7005': 'open_receipt_negative',
      '7009': 'open_receipt_payment_unresolved',
      '7010': 'open_receipt_payment_opposite',
      '7014': 'open_receipt_zero_total',
    });
    for (const id of ['7001', '7002', '7006', '7007', '7008', '7011', '7012', '7013', '7015']) expect(holds[id], id).toBeNull();
  });

  it('are not made for a document with a payment before the boundary (it is imported) or for a document after the cut-over; a revenue voucher is one', () => {
    const b = new ExportBuilder();
    b.accountingType(101, 'Zzyzx Papier', '6000').checkAccount(201, 'Fixture Bank Alpha').transaction(301, 201, '2025-03-10', { amount: -12000 }).transaction(302, 201, '2026-03-10', { amount: -12000 });
    b.voucher({ id: 1, date: '2025-03-01', positions: [{ account: 101, rate: 20, net: 10000 }] });
    b.link({ object: 'Voucher', documentId: 1, transaction: 301, amount: 12000, date: '2025-03-10' });
    b.voucher({ id: 2, date: '2026-12-15', status: '100', positions: [{ account: 101, rate: 20, net: 10000 }] });
    b.voucher({ id: 3, date: '2026-03-01', direction: 'D', status: '100', positions: [{ account: 101, rate: 20, net: 10000 }] });
    const small = planOf(b.build());
    // the unpaid revenue voucher of the open year is a candidate (an income receipt, ADR-0045 slice 4)
    expect(small.openCandidates.map((c) => [c.sourceId, c.direction])).toEqual([['3', 'D']]);
    expect(small.receipts).toHaveLength(1);
  });
});

describe('each state and each reason, on single-rule exports', () => {
  const one = { account: 101, rate: 20, net: 10000 };
  const single = (build: (b: ExportBuilder) => void, options: Partial<PlanOptions> = {}): ImportPlan => {
    const b = new ExportBuilder();
    b.accountingType(101, 'Zzyzx Papier', '6000').checkAccount(201, 'Fixture Bank Alpha');
    b.transaction(301, 201, '2026-03-10', { amount: -12000 }).transaction(302, 201, '2026-12-10', { amount: -12000 });
    build(b);
    const country = toy();
    const plan = withBank(planOf(b.build(), options));
    return apply(plan, country, filled(plan, country));
  };
  const only = (plan: ImportPlan) => ({ planned: plan.openReceipts.map((r) => `${r.sourceId}:${r.state}`), left: plan.openYearPlans[0]?.notPlanned ?? {} });
  const count = (plan: ImportPlan, reason: string, kind: string): number => plan.problems.filter((problem) => problem.reason === reason && problem.kind === kind).reduce((sum, problem) => sum + problem.count, 0);

  it('unpaid: no payment at all, or a payment only on or after the cut-over', () => {
    const plan = single((b) => {
      b.voucher({ id: 1, date: '2026-02-01', status: '100', positions: [one] });
      b.voucher({ id: 2, date: '2026-03-01', positions: [one] });
      b.link({ object: 'Voucher', documentId: 2, transaction: 302, amount: 12000, date: '2026-12-10' });
    });
    expect(only(plan)).toEqual({ planned: ['1:unpaid', '2:unpaid'], left: {} });
    expect(plan.openReceipts.every((r) => r.payments.length === 0)).toBe(true);
  });

  it('paid: exactly one payment that covers the whole document', () => {
    const plan = single((b) => {
      b.voucher({ id: 1, date: '2026-02-01', positions: [one] });
      b.link({ object: 'Voucher', documentId: 1, transaction: 301, amount: 12000, date: '2026-03-10' });
    });
    expect(only(plan).planned).toEqual(['1:paid']);
    expect(plan.openReceipts[0]?.payments).toEqual([{ date: '2026-03-10', amount: 12000, transactionId: '301', checkAccountId: '201' }]);
    expect(plan.openYearPlans[0]).toMatchObject({ unpaid: 0, paid: 1 });
  });

  it('a part payment, also when the rest comes after the cut-over, and several payments: open_receipt_part_payments', () => {
    const plan = single((b) => {
      b.voucher({ id: 1, date: '2026-02-01', status: '750', positions: [one] });
      b.link({ object: 'Voucher', documentId: 1, transaction: 301, amount: 6000, date: '2026-03-10' });
      b.link({ object: 'Voucher', documentId: 1, transaction: 302, amount: 6000, date: '2026-12-10' });
      b.voucher({ id: 2, date: '2026-02-02', positions: [one] });
      b.link({ object: 'Voucher', documentId: 2, transaction: 301, amount: 6000, date: '2026-03-10' });
      b.link({ object: 'Voucher', documentId: 2, transaction: 301, amount: 6000, date: '2026-03-11' });
    });
    expect(only(plan)).toEqual({ planned: [], left: { open_receipt_part_payments: 2 } });
    expect(count(plan, 'open_receipt_part_payments', 'voucher')).toBe(2);
    // the reasons of today stay
    expect(count(plan, 'document_in_open_year', 'voucher')).toBe(2);
  });

  it('a negative total: open_receipt_negative, also with a payment link (which is refused for its own reason)', () => {
    const plan = single((b) => {
      b.voucher({ id: 1, date: '2026-02-01', positions: [{ account: 101, rate: 20, net: -10000 }] });
      b.link({ object: 'Voucher', documentId: 1, transaction: 301, amount: 12000, date: '2026-03-10' });
    });
    expect(only(plan)).toEqual({ planned: [], left: { open_receipt_negative: 1 } });
  });

  it('a payment with the opposite sign: open_receipt_payment_opposite', () => {
    const plan = single((b) => {
      b.voucher({ id: 1, date: '2026-02-01', positions: [one] });
      b.link({ object: 'Voucher', documentId: 1, transaction: 301, amount: 12000, date: '2026-03-10', raw: true });
    });
    expect(only(plan)).toEqual({ planned: [], left: { open_receipt_payment_opposite: 1 } });
  });

  it('a payment that cannot be used: no link, a transaction that is not in the export, an amount that is no number, a date that is implausible, a check account that is not mapped', () => {
    const plan = single((b) => {
      b.voucher({ id: 1, date: '2026-02-01', positions: [one], payDate: '2026-03-12' });
      b.voucher({ id: 2, date: '2026-02-02', positions: [one] });
      b.link({ object: 'Voucher', documentId: 2, transaction: 999, amount: 12000, date: '2026-03-10' });
      b.voucher({ id: 3, date: '2026-02-03', positions: [one] });
      b.link({ object: 'Voucher', documentId: 3, transaction: 301, amount: 'x', date: '2026-03-10' });
      b.voucher({ id: 4, date: '2026-02-04', positions: [one] });
      b.link({ object: 'Voucher', documentId: 4, transaction: 301, amount: 12000, date: '1899-01-01' });
      b.checkAccount(202, 'Fixture Cash Desk').transaction(303, 202, '2026-03-10', { amount: -12000 });
      b.voucher({ id: 5, date: '2026-02-05', positions: [one] });
      b.link({ object: 'Voucher', documentId: 5, transaction: 303, amount: 12000, date: '2026-03-10' });
    });
    expect(only(plan)).toEqual({ planned: [], left: { open_receipt_payment_unresolved: 5 } });
  });

  it('a payment larger than the document counts up to the open amount: the voucher is planned paid and the excess is reported', () => {
    const plan = single((b) => {
      b.voucher({ id: 1, date: '2026-02-01', positions: [one] });
      b.link({ object: 'Voucher', documentId: 1, transaction: 301, amount: 20000, date: '2026-03-10' });
    });
    expect(only(plan)).toEqual({ planned: ['1:paid'], left: {} });
    expect(plan.openReceipts[0]?.payments).toEqual([{ date: '2026-03-10', amount: 12000, transactionId: '301', checkAccountId: '201', excess: 8000 }]);
    expect(count(plan, 'payment_exceeds_document', 'payment')).toBe(1);
    expect(count(plan, 'open_receipt_overpaid', 'voucher')).toBe(1);
  });

  it('a second payment of a voucher that is paid in full is not imported and does not hold the voucher', () => {
    const plan = single((b) => {
      b.voucher({ id: 1, date: '2026-02-01', positions: [one] });
      b.link({ object: 'Voucher', documentId: 1, transaction: 301, amount: 12000, date: '2026-03-10' });
      b.link({ object: 'Voucher', documentId: 1, transaction: 302, amount: 5000, date: '2026-03-11' });
    });
    expect(only(plan)).toEqual({ planned: ['1:paid'], left: {} });
    expect(plan.openReceipts[0]?.payments).toEqual([{ date: '2026-03-10', amount: 12000, transactionId: '301', checkAccountId: '201' }]);
    expect(count(plan, 'payment_document_already_paid', 'payment')).toBe(1);
    expect(count(plan, 'open_receipt_overpaid', 'voucher')).toBe(0);
  });

  it('a total of zero: open_receipt_zero_total', () => {
    const plan = single((b) => b.voucher({ id: 1, date: '2026-02-01', status: '100', positions: [{ account: 101, rate: 20, net: 0 }] }));
    expect(only(plan)).toEqual({ planned: [], left: { open_receipt_zero_total: 1 } });
  });

  it('without a bank mapping no paid receipt is planned, an unpaid one is', () => {
    const b = new ExportBuilder();
    b.accountingType(101, 'Zzyzx Papier', '6000').checkAccount(201, 'Fixture Bank Alpha').transaction(301, 201, '2026-03-10', { amount: -12000 });
    b.voucher({ id: 1, date: '2026-02-01', positions: [one] });
    b.link({ object: 'Voucher', documentId: 1, transaction: 301, amount: 12000, date: '2026-03-10' });
    b.voucher({ id: 2, date: '2026-02-02', status: '100', positions: [one] });
    const country = toy();
    const plan = planOf(b.build());
    const result = apply(plan, country, filled(plan, country));
    expect(only(result)).toEqual({ planned: ['2:unpaid'], left: { open_receipt_payment_unresolved: 1 } });
  });
});

describe('the template', () => {
  const plan = withBank(planOf(openYearExport()));
  const country = toy();
  const template = buildAccountMappingTemplate(plan, country);

  it('lists one row per combination that the plannable expense vouchers use, with what is known and nothing decided', () => {
    expect(template).toMatchObject({ version: 2, until: '2026-11-30', closedThrough: 2025 });
    expect(template.combinations).toEqual([
      { accountId: '101', accountNumber: '6000', accountName: 'Zzyzx Papier', taxType: 'custom', taxSetId: null, ratePercent: 0, positions: 1, firstDate: '2026-05-21', lastDate: '2026-05-21', target: 'receipt', category: null, taxCodeKey: null },
      { accountId: '101', accountNumber: '6000', accountName: 'Zzyzx Papier', taxType: 'custom', taxSetId: null, ratePercent: 20, positions: 5, firstDate: '2026-02-02', lastDate: '2026-07-20', target: 'receipt', category: null, taxCodeKey: null },
      { accountId: '103', accountNumber: '7000', accountName: 'Plugh Reisen', taxType: 'custom', taxSetId: null, ratePercent: 10, positions: 1, firstDate: '2026-05-20', lastDate: '2026-05-20', target: 'receipt', category: null, taxCodeKey: null },
      // the revenue voucher 7011 (an income receipt): its own row, after the rows of the expense vouchers
      { direction: 'income', accountId: '102', accountNumber: '4000', accountName: 'Quux Beratung', taxType: 'custom', taxSetId: null, ratePercent: 20, positions: 1, firstDate: '2026-06-25', lastDate: '2026-06-25', target: 'receipt', category: null, taxCodeKey: null },
    ].map((row) => ({ ...(row.accountId === '103' ? { ...row, taxSetId: '55' } : row), origin: 'person', reason: null, confirmed: true })));
  });

  it('adds a help block from the country: the input tax codes (no output code), the expense categories, the open years and the range', () => {
    expect(template.help.knowledge).toEqual({ from: '2026-01-01', until: '2026-12-31' });
    expect(template.help.openYears).toEqual([{ year: 2026, inside: true }]);
    expect(template.help.taxCodes.map((c) => c.key)).toEqual(['XX:early', 'XX:late', 'XX:norate', 'XX:rc', 'XX:red', 'XX:std', 'XX:zero']);
    expect(template.help.taxCodes.find((c) => c.key === 'XX:red')).toMatchObject({ direction: 'both', ratePercent: 10, validFrom: '2026-01-01', validUntil: null });
    expect(template.help.taxCodes.find((c) => c.key === 'XX:norate')?.ratePercent).toBeNull();
    // the help says which codes compute the tax themselves (reverse charge and the like)
    expect(template.help.taxCodes.filter((c) => c.reverseCharge).map((c) => c.key)).toEqual(['XX:rc']);
    expect(template.help.expenseCategories).toEqual([
      { key: 'XX:office', label: 'Office' },
      { key: 'XX:travel', label: 'Travel' },
    ]);
  });

  it('does not change with the bank mapping', () => {
    expect(buildAccountMappingTemplate(planOf(openYearExport()), country)).toEqual(template);
  });
});

describe('the strict reading', () => {
  const plan = withBank(planOf(openYearExport()));
  const country = toy();

  it('takes a complete file and applies it: the plan gets its receipts, the lines the keys of the mapping, the source figures stay', () => {
    const result = apply(plan, country, filled(plan, country, (row) => (row['accountId'] === '103' ? ((row['category'] = 'XX:travel'), (row['taxCodeKey'] = 'XX:red')) : undefined)));
    expect(result.accountMapping).toBe(true);
    expect(result.openReceipts.map((r) => `${r.sourceId}:${r.state}`).sort()).toEqual(['7001:unpaid', '7002:paid', '7006:unpaid', '7007:unpaid', '7011:unpaid', '7013:unpaid', '7015:paid']);
    const travel = result.openReceipts.find((r) => r.sourceId === '7006');
    expect(travel?.lines).toEqual([{ description: 'Bürobedarf Marke Foo', categoryKey: 'XX:travel', taxCodeKey: 'XX:red', net: 4000, tax: 400, rateBp: 1000 }]);
    expect(result.openReceipts.find((r) => r.sourceId === '7007')?.lines[0]).toMatchObject({ taxCodeKey: 'XX:zero', tax: 0, rateBp: 0 });
    // the revenue voucher is an income receipt of kind other, on an income category and an output code
    expect(result.openReceipts.find((r) => r.sourceId === '7011')).toMatchObject({ direction: 'income', kind: 'other', state: 'unpaid', lines: [{ categoryKey: 'XX:sales', taxCodeKey: 'XX:std', net: 20000, tax: 4000, rateBp: 2000 }] });
    expect(result.openReceipts.filter((r) => r.direction === 'income')).toHaveLength(1);
    // the receipt carries the header like a closed receipt
    expect(result.openReceipts.find((r) => r.sourceId === '7002')).toMatchObject({ kind: 'invoice', supplierName: 'Zzyzx Papier', documentNumber: 'RN-7002', issueDate: '2026-03-05', grossTotal: 12000, fileName: 'voucher-7002.pdf', planYear: 2026, state: 'paid' });
    // nothing of the closed years changes
    for (const key of ['receipts', 'entries', 'accounts', 'years', 'excluded', 'closeYears', 'bankAccounts'] as const) expect(result[key], key).toEqual(plan[key]);
  });

  it('refuses a file that is not JSON of the shape, a wrong until or closed-through, an unknown field', () => {
    const good = filled(plan, country);
    expect(refusal(plan, country, null)).toEqual({ account_mapping_unreadable: 1 });
    expect(refusal(plan, country, { ...good, version: 3 })).toEqual({ account_mapping_unreadable: 1 });
    expect(refusal(plan, country, { ...good, until: '2026-12-01' })).toEqual({ account_mapping_wrong_until: 1 });
    expect(refusal(plan, country, { ...good, closedThrough: 2024 })).toEqual({ account_mapping_wrong_closed_through: 1 });
    expect(refusal(plan, country, { ...good, closedThrough: null })).toEqual({ account_mapping_wrong_closed_through: 1 });
    expect(refusal(plan, country, { ...good, extra: 1 })).toEqual({ account_mapping_unknown_field: 1 });
    const typo = filled(plan, country, (row) => Object.assign(row, { taxCode: 'XX:std' }));
    expect(refusal(plan, country, typo)).toEqual({ account_mapping_unknown_field: 4 });
    const wrongRow = filled(plan, country);
    wrongRow.combinations.push('nonsense' as unknown as Row);
    expect(refusal(plan, country, wrongRow)).toEqual({ account_mapping_unreadable: 1 });
  });

  it('refuses an unknown or a duplicate combination, and one in use that has no target or is not listed', () => {
    const good = filled(plan, country);
    const unknown = filled(plan, country);
    unknown.combinations.push({ ...(unknown.combinations[0] as Row), accountId: '999' });
    expect(refusal(plan, country, unknown)).toEqual({ account_mapping_unknown_combination: 1 });
    const unknownRate = filled(plan, country, (row) => (row['accountId'] === '103' ? (row['ratePercent'] = 13) : undefined));
    expect(refusal(plan, country, unknownRate)).toEqual({ account_mapping_unknown_combination: 1, account_mapping_undecided: 1 });
    const duplicate = { ...good, combinations: [...good.combinations, { ...(good.combinations[0] as Row) }] };
    expect(refusal(plan, country, duplicate)).toEqual({ account_mapping_duplicate_combination: 1 });
    expect(refusal(plan, country, buildAccountMappingTemplate(plan, country))).toEqual({ account_mapping_undecided: 4 });
    expect(refusal(plan, country, filled(plan, country, (row) => (row['accountId'] === '103' ? (row['taxCodeKey'] = null) : undefined)))).toEqual({ account_mapping_undecided: 1 });
    expect(refusal(plan, country, filled(plan, country, (row) => (row['accountId'] === '103' ? (row['category'] = null) : undefined)))).toEqual({ account_mapping_undecided: 1 });
    expect(refusal(plan, country, { ...good, combinations: good.combinations.slice(1) })).toEqual({ account_mapping_undecided: 1 });
    expect(refusal(plan, country, filled(plan, country, (row) => (row['accountId'] === '103' ? (row['category'] = 5) : undefined)))).toEqual({ account_mapping_target_invalid: 1 });
  });

  it('refuses a category the template does not know (the real chart is checked when the plan is applied)', () => {
    expect(refusal(plan, country, filled(plan, country, (row) => (row['accountId'] === '103' ? (row['category'] = 'XX:nothing') : undefined)))).toEqual({ account_mapping_category_unknown: 1 });
    // an income category or a key of another country is as unknown as a typo
    expect(refusal(plan, country, filled(plan, country, (row) => (row['category'] = 'YY:office')))).toEqual({ account_mapping_category_unknown: 4 });
  });

  it('refuses a tax code the country does not list as valid for input tax on a date of use: unknown, output only, not yet valid, no longer valid', () => {
    const only101 = (taxCodeKey: string) => filled(plan, country, (row) => (row['ratePercent'] === 20 && row['direction'] !== 'income' ? (row['taxCodeKey'] = taxCodeKey) : undefined));
    expect(refusal(plan, country, only101('XX:missing'))).toEqual({ account_mapping_tax_code_invalid: 1 });
    expect(refusal(plan, country, only101('XX:out'))).toEqual({ account_mapping_tax_code_invalid: 1 });
    // used from 2026-02-02 to 2026-07-20: valid from June is too late for the first date, valid until March too early for the last
    expect(refusal(plan, country, only101('XX:late'))).toEqual({ account_mapping_tax_code_invalid: 1 });
    expect(refusal(plan, country, only101('XX:early'))).toEqual({ account_mapping_tax_code_invalid: 1 });
    // a combination used only after June may take the code that is valid from June
    const b = new ExportBuilder();
    b.accountingType(101, 'Zzyzx Papier', '6000');
    b.voucher({ id: 1, date: '2026-07-01', status: '100', positions: [{ account: 101, rate: 20, net: 1000 }] });
    const june = planOf(b.build());
    expect(() => apply(june, country, filled(june, country, (row) => (row['taxCodeKey'] = 'XX:late')))).not.toThrow();
  });

  it('refuses a tax code whose rate is not the source rate; a code without a rate needs a source whose tax is 0', () => {
    expect(refusal(plan, country, filled(plan, country, (row) => (row['ratePercent'] === 20 && row['direction'] !== 'income' ? (row['taxCodeKey'] = 'XX:red') : undefined)))).toEqual({ account_mapping_tax_code_rate_mismatch: 1 });
    expect(refusal(plan, country, filled(plan, country, (row) => (row['ratePercent'] === 0 && row['direction'] !== 'income' ? (row['taxCodeKey'] = 'XX:std') : undefined)))).toEqual({ account_mapping_tax_code_rate_mismatch: 1 });
    // a 0 % position (tax 0) may take the code without a rate; a 20 % one may not
    expect(() => apply(plan, country, filled(plan, country, (row) => (row['ratePercent'] === 0 && row['direction'] !== 'income' ? (row['taxCodeKey'] = 'XX:norate') : undefined)))).not.toThrow();
    expect(refusal(plan, country, filled(plan, country, (row) => (row['ratePercent'] === 20 && row['direction'] !== 'income' ? (row['taxCodeKey'] = 'XX:norate') : undefined)))).toEqual({ account_mapping_tax_code_rate_mismatch: 1 });
  });

  it('lets a code of the reverse-charge kind take a source with rate 0 and tax 0, and nothing else: every other rate check stays', () => {
    // the document shows no tax (0 %, tax 0); the code computes it at its own rate when the receipt is booked
    const taken = apply(plan, country, filled(plan, country, (row) => (row['ratePercent'] === 0 && row['direction'] !== 'income' ? (row['taxCodeKey'] = 'XX:rc') : undefined)));
    expect(taken.openReceipts.find((r) => r.sourceId === '7007')?.lines[0]).toMatchObject({ taxCodeKey: 'XX:rc', tax: 0, rateBp: 0 });
    // a source that has a rate and a tax is not a reverse charge: the rates must be equal as before
    expect(refusal(plan, country, filled(plan, country, (row) => (row['ratePercent'] === 10 && row['direction'] !== 'income' ? (row['taxCodeKey'] = 'XX:rc') : undefined)))).toEqual({ account_mapping_tax_code_rate_mismatch: 1 });
    // a code that is not of that kind still needs the rate of the source
    expect(refusal(plan, country, filled(plan, country, (row) => (row['ratePercent'] === 0 && row['direction'] !== 'income' ? (row['taxCodeKey'] = 'XX:std') : undefined)))).toEqual({ account_mapping_tax_code_rate_mismatch: 1 });
    // the same rate with the tax shown is the ordinary case, also for such a code
    expect(() => apply(plan, country, filled(plan, country, (row) => (row['ratePercent'] === 20 && row['direction'] !== 'income' ? (row['taxCodeKey'] = 'XX:rc') : undefined)))).not.toThrow();
  });

  it('counts a refusal by code only: the message of the error holds no value of the file', () => {
    try {
      parseAccountMapping(filled(plan, country, (row) => (row['category'] = 'Leaked Category Name')), accountCombinations(plan, country), country, { until: plan.cutover, closedThroughYear: 2025 });
      throw new Error('not refused');
    } catch (error) {
      const text = JSON.stringify(error) + String((error as Error).message);
      expect(text).not.toContain('Leaked Category Name');
      expect(text).not.toContain('Zzyzx');
    }
  });

  it('keeps a combination key apart per tax set', () => {
    expect(combinationKey('101', 'custom', '55', 1000)).not.toBe(combinationKey('101', 'custom', null, 1000));
  });
});

describe('the knowledge range of the country', () => {
  const base = withBank(planOf(openYearExport()));

  it('plans nothing of an open year the country does not answer for; the year is flagged and the documents keep their reasons; the run is not refused', () => {
    const country = toy({ from: '2027-01-01', until: '2027-12-31' });
    const result = apply(base, country, { version: 1, until: '2026-11-30', closedThrough: 2025, combinations: [] });
    expect(result.openReceipts).toEqual([]);
    expect(result.openYearPlans).toEqual([{ year: 2026, insideKnowledge: false, unpaid: 0, paid: 0, notPlanned: { open_year_outside_knowledge: 15 } }]);
    expect(count(result, 'open_year_outside_knowledge', 'year')).toBe(1);
    expect(count(result, 'open_year_outside_knowledge', 'voucher')).toBe(0);
    // no combination to decide, and no new reason of a single document
    expect(accountCombinations(base, country)).toEqual([]);
    expect(count(result, 'open_receipt_part_payments')).toBe(0);
    for (const reason of ['document_in_open_year', 'document_open_at_boundary', 'payment_in_open_year']) expect(count(result, reason), reason).toBe(count(base, reason));
  });

  it('a year half inside is outside: nothing is planned in it', () => {
    const country = toy({ from: '2026-07-01' });
    const result = apply(base, country, { version: 1, until: '2026-11-30', closedThrough: 2025, combinations: [] });
    expect(result.openReceipts).toEqual([]);
    expect(result.openYearPlans[0]).toMatchObject({ year: 2026, insideKnowledge: false });
    expect(count(result, 'open_year_outside_knowledge', 'year')).toBe(1);
    // the same when the range ends inside the year
    expect(buildAccountMappingTemplate(base, toy({ until: '2026-11-29' })).help.openYears).toEqual([{ year: 2026, inside: true }]);
    expect(buildAccountMappingTemplate(base, toy({ until: '2026-11-28' })).help.openYears).toEqual([{ year: 2026, inside: false }]);
  });

  it('plans a year that is inside; a document dated before the range is flagged on its own, the others are planned', () => {
    const country = toy();
    const result = apply(base, country, filled(base, country));
    expect(result.openYearPlans[0]).toMatchObject({ year: 2026, insideKnowledge: true, unpaid: 5, paid: 2 });
    // 7012 is dated 2025-12-20, before what the country knows
    expect(result.openYearPlans[0]?.notPlanned).toEqual({
      open_document_before_knowledge_unpaid: 1,
      open_receipt_part_payments: 2,
      open_receipt_negative: 1,
      open_receipt_zero_total: 1,
      open_receipt_payment_opposite: 1,
      open_receipt_payment_unresolved: 2,
    });
    // unpaid: the reason of the document, not the one of a year
    expect(count(result, 'open_document_before_knowledge_unpaid', 'voucher')).toBe(1);
    expect(count(result, 'open_year_outside_knowledge')).toBe(0);
  });

  it('flags every open year the country does not answer for, also when the range covers one of two', () => {
    const b = new ExportBuilder();
    b.accountingType(101, 'Zzyzx Papier', '6000');
    b.voucher({ id: 1, date: '2025-05-01', status: '100', positions: [{ account: 101, rate: 20, net: 1000 }] });
    b.voucher({ id: 2, date: '2026-05-01', status: '100', positions: [{ account: 101, rate: 20, net: 1000 }] });
    const plan = planOf(b.build(), { closedThroughYear: 2024 });
    expect(plan.openYears).toEqual([2025, 2026]);
    const country = toy();
    const result = apply(plan, country, filled(plan, country));
    expect(result.openYearPlans.map((year) => [year.year, year.insideKnowledge, year.unpaid, year.notPlanned])).toEqual([
      [2025, false, 0, { open_year_outside_knowledge: 1 }],
      [2026, true, 1, {}],
    ]);
  });
});

describe('a receipt dated before the range, paid in an open year (ADR-0022, section 3)', () => {
  const one = { account: 101, rate: 20, net: 10000 };
  const planWith = (build: (b: ExportBuilder) => void): ImportPlan => {
    const b = new ExportBuilder();
    b.accountingType(101, 'Zzyzx Papier', '6000').checkAccount(201, 'Fixture Bank Alpha', { iban: BANK_IBAN, type: 'online' });
    b.transaction(301, 201, '2026-03-10', { amount: -12000 }).transaction(302, 201, '2026-04-02', { amount: -6000 }).transaction(303, 201, '2026-12-10', { amount: -12000 });
    build(b);
    return withBank(planOf(b.build()));
  };
  const paidOld = (b: ExportBuilder): void => {
    b.voucher({ id: 1, date: '2025-12-10', positions: [one] });
    b.link({ object: 'Voucher', documentId: 1, transaction: 301, amount: 12000, date: '2026-03-10' });
  };
  const result = (plan: ImportPlan, decide?: (row: Row) => void, country = toy()): ImportPlan => apply(plan, country, filled(plan, country, decide));

  it('is planned in the year of its payment, marked, flagged, and its combination is looked at on the payment date', () => {
    const plan = planWith(paidOld);
    const [combination] = accountCombinations(plan, toy());
    expect(combination).toMatchObject({ firstDate: '2026-03-10', lastDate: '2026-03-10' });
    const planned = result(plan);
    expect(planned.openReceipts).toHaveLength(1);
    expect(planned.openReceipts[0]).toMatchObject({ sourceId: '1', state: 'paid', issueDate: '2025-12-10', rateFromSource: true, payments: [{ date: '2026-03-10' }] });
    expect(count(planned, 'open_document_before_knowledge', 'voucher')).toBe(1);
    expect(planned.openYearPlans[0]).toMatchObject({ unpaid: 0, paid: 1, notPlanned: {} });
    // a document inside the range is not marked
    expect(result(planWith((b) => b.voucher({ id: 2, date: '2026-02-10', status: '100', positions: [one] }))).openReceipts[0]?.rateFromSource).toBeUndefined();
  });

  it('is not planned unpaid or paid outside the open years (reason of the document); a part payment keeps its own reason', () => {
    const unpaid = result(planWith((b) => b.voucher({ id: 1, date: '2025-12-10', status: '100', positions: [one] })));
    expect(unpaid.openReceipts).toEqual([]);
    expect(unpaid.openYearPlans[0]?.notPlanned).toEqual({ open_document_before_knowledge_unpaid: 1 });
    expect(count(unpaid, 'open_document_before_knowledge_unpaid', 'voucher')).toBe(1);
    expect(count(unpaid, 'open_year_outside_knowledge')).toBe(0);
    // the payment lies on or after the cut-over: not a payment of an open year
    const later = result(
      planWith((b) => {
        b.voucher({ id: 1, date: '2025-12-10', positions: [one] });
        b.link({ object: 'Voucher', documentId: 1, transaction: 303, amount: 12000, date: '2026-12-10' });
      }),
    );
    expect(later.openYearPlans[0]?.notPlanned).toEqual({ open_document_before_knowledge_unpaid: 1 });
    const part = result(
      planWith((b) => {
        b.voucher({ id: 1, date: '2025-12-10', positions: [one] });
        b.link({ object: 'Voucher', documentId: 1, transaction: 302, amount: 6000, date: '2026-04-02' });
      }),
    );
    expect(part.openYearPlans[0]?.notPlanned).toEqual({ open_receipt_part_payments: 1 });
  });

  it('is not planned when the code of the mapping is not valid on the payment date or does not fit the rate', () => {
    const plan = planWith(paidOld);
    const country = toy();
    // a code valid from 2026-06-01 is not valid on the payment date: the file is refused
    expect(refusal(plan, country, filled(plan, country, (row) => (row['taxCodeKey'] = 'XX:late')))).toEqual({ account_mapping_tax_code_invalid: 1 });
    // a mapping made by hand, as if the file was edited after the check: a code of another rate
    const byHand = (taxCodeKey: string): AccountMapping => ({
      targets: new Map(accountCombinations(plan, country).map((c) => [combinationKey(c.accountId, c.taxType, c.taxSetId, c.rateBp), { category: 'XX:office', taxCodeKey }])),
      notAnExpense: new Set<string>(),
    });
    const mismatch = applyAccountMapping(plan, byHand('XX:red'), country);
    expect(mismatch.openReceipts).toEqual([]);
    expect(mismatch.openYearPlans[0]?.notPlanned).toEqual({ open_document_before_knowledge_code_unfit: 1 });
    expect(applyAccountMapping(plan, byHand('XX:late'), country).openYearPlans[0]?.notPlanned).toEqual({ open_document_before_knowledge_code_unfit: 1 });
    // no code for it at all
    expect(applyAccountMapping(plan, { targets: new Map(), notAnExpense: new Set() }, country).openYearPlans[0]?.notPlanned).toEqual({ open_document_before_knowledge_code_unfit: 1 });
  });

  it('is not planned with a reverse-charge code: the tax arose in the month of the supply', () => {
    const plan = planWith(paidOld);
    const planned = result(plan, (row) => (row['taxCodeKey'] = 'XX:rc'));
    expect(planned.openReceipts).toEqual([]);
    expect(planned.openYearPlans[0]?.notPlanned).toEqual({ open_document_before_knowledge_tax_at_supply: 1 });
    expect(count(planned, 'open_document_before_knowledge_tax_at_supply', 'voucher')).toBe(1);
    expect(count(planned, 'open_document_before_knowledge')).toBe(0);
  });
});

describe('the report and the totals', () => {
  const plan0 = withBank(planOf(openYearExport()));
  const country = toy();
  const plan = apply(plan0, country, filled(plan0, country));

  it('says per open year what is planned and what is left, and that a dry run only plans it', () => {
    const report = buildReport(plan, 'dry_run');
    expect(report.planned.openYearPlans).toEqual(plan.openYearPlans);
    const text = formatReport(report);
    expect(text).toContain('2026 open (not imported yet; the receipts are only planned):');
    expect(text).toContain('plan for open years (planned, nothing is written):');
    expect(text).toMatch(/^ {4}2026: 7 receipts planned \(5 unpaid, 2 paid\); not planned: open_document_before_knowledge_unpaid 1, open_receipt_negative 1, open_receipt_part_payments 2, /m);
    expect(text).toContain('open_receipt_part_payments [flagged] voucher: 2');
    // without a mapping nothing of this is said, and the year label is as before
    const without = formatReport(buildReport(plan0, 'dry_run'));
    expect(without).toContain('2026 open (not imported yet):');
    expect(without).not.toContain('plan for open years');
    expect(buildReport(plan0, 'dry_run').planned).not.toHaveProperty('openYearPlans');
  });

  it('holds nothing of the account in the report or on the console', () => {
    const visible = JSON.stringify(buildReport(plan, 'dry_run')) + formatReport(buildReport(plan, 'dry_run'));
    for (const secret of [...FIXTURE_SECRETS, 'Plover Girokonto', BANK_IBAN, 'XX:office', 'XX:std', 'XX:red']) expect(visible, secret).not.toContain(secret);
  });

  it('adds a block of the planned open receipts per year and per category and tax code, and leaves it out without a mapping', () => {
    const totals = buildTotals(plan, new Date('2026-11-29T10:00:00Z'));
    expect(totals.openReceipts?.years).toEqual([{ year: 2026, unpaid: 5, paid: 2, net: '670.00', tax: '124.00' }]);
    expect(totals.openReceipts?.byCode).toEqual([
      { year: 2026, categoryKey: 'XX:office', taxCodeKey: 'XX:red', net: '40.00', tax: '4.00', lines: 1 },
      { year: 2026, categoryKey: 'XX:office', taxCodeKey: 'XX:std', net: '400.00', tax: '80.00', lines: 4 },
      { year: 2026, categoryKey: 'XX:office', taxCodeKey: 'XX:zero', net: '30.00', tax: '0.00', lines: 1 },
      { year: 2026, categoryKey: 'XX:sales', taxCodeKey: 'XX:std', net: '200.00', tax: '40.00', lines: 1 },
    ]);
    const csv = totalsToCsv(totals);
    expect(csv).toContain('# open_receipts_planned_not_applied');
    expect(csv).toContain('# open_receipts_by_code');
    expect(totalsToJson(totals)).toContain('"openReceipts"');
    const without = buildTotals(plan0, new Date());
    expect(without.openReceipts).toBeUndefined();
    expect(totalsToCsv(without)).not.toContain('open_receipts');
  });
});

describe('the closed years', () => {
  it('are planned as before with a mapping on an export that has no open year', () => {
    const exported = syntheticExport();
    const plain = buildPlan(toExportData(exported), fileChecksOf(exported), { cutover: '2026-01-01', closedThroughYear: 2025, today: '2026-11-26' });
    const country = toy();
    const mapped = apply(plain, country, { version: 1, until: '2026-01-01', closedThrough: 2025, combinations: [] });
    expect(mapped.openReceipts).toEqual([]);
    expect(mapped.openYearPlans).toEqual([]);
    for (const key of ['receipts', 'entries', 'accounts', 'years', 'problems'] as const) expect(mapped[key], key).toEqual(plain[key]);
  });
});

describe('a combination that is not an expense', () => {
  const plan = withBank(planOf(openYearExport()));
  const country = toy();
  /** Row of the account 103 (vouchers 7006): not an expense. */
  const notExpense = (row: Row): void => {
    if (row['accountId'] === '103') Object.assign(row, { target: 'not_an_expense', category: null, taxCodeKey: null });
  };

  it('is written into the template as the target "receipt" on every row, and the note explains both values', () => {
    const template = buildAccountMappingTemplate(plan, country);
    expect(template.combinations.map((row) => row.target)).toEqual(['receipt', 'receipt', 'receipt', 'receipt']);
    expect(template.help.note).toContain('"target": "not_an_expense"');
    expect(template.help.note).toContain('"target": "receipt"');
  });

  it('counts as decided: no receipt is made for the whole voucher, which keeps its reason of today and gets open_receipt_not_an_expense', () => {
    const result = apply(plan, country, filled(plan, country, notExpense));
    expect(result.openReceipts.map((r) => r.sourceId).sort()).toEqual(['7001', '7002', '7007', '7011', '7013', '7015']);
    expect(result.openYearPlans[0]?.notPlanned).toMatchObject({ open_receipt_not_an_expense: 1 });
    expect(count(result, 'open_receipt_not_an_expense', 'voucher')).toBe(1);
    expect(count(result, 'document_in_open_year', 'voucher')).toBe(count(plan, 'document_in_open_year', 'voucher'));
    // the closed part, the bank accounts and the entries are as they were
    for (const key of ['receipts', 'entries', 'accounts', 'bankAccounts'] as const) expect(result[key], key).toEqual(plan[key]);
  });

  it('takes the whole voucher out, also when its other lines are expenses', () => {
    const b = new ExportBuilder();
    b.accountingType(101, 'Zzyzx Papier', '6000').accountingType(103, 'Plugh Reisen', '7000');
    b.voucher({ id: 1, date: '2026-03-01', status: '100', positions: [{ account: 101, rate: 20, net: 10000 }, { account: 103, rate: 20, net: 5000 }] });
    b.voucher({ id: 2, date: '2026-03-02', status: '100', positions: [{ account: 101, rate: 20, net: 10000 }] });
    const two = planOf(b.build());
    const result = apply(two, country, filled(two, country, (row) => (row['accountId'] === '103' ? Object.assign(row, { target: 'not_an_expense', category: null, taxCodeKey: null }) : undefined)));
    expect(result.openReceipts.map((r) => r.sourceId)).toEqual(['2']);
    expect(count(result, 'open_receipt_not_an_expense', 'voucher')).toBe(1);
  });

  it('is decided before the payment is looked at: a paid voucher with such a line says so, not "payment unresolved"', () => {
    const unmapped = planOf(openYearExport());
    const result = apply(unmapped, country, filled(unmapped, country, (row) => (row['accountId'] === '101' && row['ratePercent'] === 20 ? Object.assign(row, { target: 'not_an_expense', category: null, taxCodeKey: null }) : undefined)));
    expect(count(result, 'open_receipt_not_an_expense', 'voucher')).toBe(5);
    // only the voucher that is held back for its own payment (7009) keeps that reason
    expect(count(result, 'open_receipt_payment_unresolved', 'voucher')).toBe(1);
  });

  it('refuses a "not_an_expense" row that also has a category or a tax code, and a target that is neither value', () => {
    expect(refusal(plan, country, filled(plan, country, (row) => (row['accountId'] === '103' ? Object.assign(row, { target: 'not_an_expense' }) : undefined)))).toEqual({ account_mapping_target_conflict: 1 });
    expect(refusal(plan, country, filled(plan, country, (row) => (row['accountId'] === '103' ? Object.assign(row, { target: 'not_an_expense', category: null }) : undefined)))).toEqual({ account_mapping_target_conflict: 1 });
    expect(refusal(plan, country, filled(plan, country, (row) => (row['accountId'] === '103' ? Object.assign(row, { target: 'privat', category: null, taxCodeKey: null }) : undefined)))).toEqual({ account_mapping_target_invalid: 1 });
    // the two targets of ADR-0040 carry neither category nor tax code, too
    expect(refusal(plan, country, filled(plan, country, (row) => (row['accountId'] === '103' ? Object.assign(row, { target: 'private' }) : undefined)))).toEqual({ account_mapping_target_conflict: 1 });
    expect(refusal(plan, country, filled(plan, country, (row) => (row['accountId'] === '103' ? Object.assign(row, { target: 'income_tax' }) : undefined)))).toEqual({ account_mapping_target_conflict: 1 });
    for (const target of ['private', 'income_tax']) {
      expect(() => apply(plan, country, filled(plan, country, (row) => (row['accountId'] === '103' ? Object.assign(row, { target, category: null, taxCodeKey: null }) : undefined)))).not.toThrow();
    }
    expect(refusal(plan, country, filled(plan, country, (row) => (row['accountId'] === '103' ? Object.assign(row, { target: null }) : undefined)))).toEqual({ account_mapping_target_invalid: 1 });
  });

  it('turns a closed year account of a combination mapped private or income_tax into an equity account of that kind (ADR-0040)', () => {
    const base = planOf(openYearExport());
    const closed = (id: string): ImportPlan => ({ ...base, accounts: [...base.accounts.filter((account) => account.ref.id !== id), { ref: { kind: 'booking_account', id }, key: `sevdesk:ba:${id}`.replace(':expense', ':e'), name: 'Konto', accountKind: 'expense', sourceNumber: null }] });
    for (const [target, kind] of [['private', 'private'], ['income_tax', 'income_tax']] as const) {
      const plan = closed('103:expense');
      const result = apply(plan, country, filled(plan, country, (row) => (row['accountId'] === '103' ? Object.assign(row, { target, category: null, taxCodeKey: null }) : undefined)));
      expect(result.accounts.find((account) => account.ref.id === '103:expense')).toMatchObject({ accountKind: 'equity', privateKind: kind });
      expect(count(result, kind === 'private' ? 'account_private' : 'account_income_tax', 'account')).toBe(1);
      // an account of a combination with another target stays as it was
      expect(result.accounts.find((account) => account.ref.id === '101:expense')?.privateKind).toBeUndefined();
    }
  });

  it('keeps a receipt row with a missing category undecided, as before', () => {
    expect(refusal(plan, country, filled(plan, country, (row) => (row['accountId'] === '103' ? Object.assign(row, { target: 'receipt', category: null }) : undefined)))).toEqual({ account_mapping_undecided: 1 });
  });

  it('accepts a file that was written without the field "target" on its rows', () => {
    const old = filled(plan, country, (row) => void delete row['target']);
    expect(old.combinations.every((row) => !('target' in row))).toBe(true);
    const result = apply(plan, country, old);
    expect(result.openReceipts.map((r) => r.sourceId).sort()).toEqual(['7001', '7002', '7006', '7007', '7011', '7013', '7015']);
    expect(count(result, 'open_receipt_not_an_expense')).toBe(0);
  });
});

describe('a voucher paid on a check account mapped to the cash box', () => {
  const country = toy();
  const withCash = (base: ImportPlan): ImportPlan => ({ ...withBank(base), cashAccounts: ['202'] });

  it('is planned as paid, with its payment on the cash check account; without the mapping it is not usable', () => {
    const plain = withBank(planOf(openYearExport()));
    expect(apply(plain, country, filled(plain, country)).openReceipts.map((r) => r.sourceId)).not.toContain('7008');
    const cash = withCash(planOf(openYearExport()));
    const result = apply(cash, country, filled(cash, country));
    expect(result.openReceipts.find((r) => r.sourceId === '7008')).toMatchObject({ state: 'paid', payments: [{ date: '2026-06-01', amount: 12000, transactionId: '304', checkAccountId: '202' }] });
    expect(count(result, 'open_receipt_payment_unresolved')).toBe(count(apply(plain, country, filled(plain, country)), 'open_receipt_payment_unresolved') - 1);
  });
});

describe('a vehicle account booked at 0 % (taken over as input tax that is not deducted)', () => {
  const nd = code('XX:nd', { direction: 'input', inputDeductible: false });
  const country = toy({ codes: [code('XX:std'), code('XX:zero', { rateBp: 0 }), nd, code('XX:ndzero', { rateBp: 0, inputDeductible: false }), code('XX:ndout', { direction: 'output', inputDeductible: false })] });
  const zeroSource = { rateBp: 0, taxZero: true };

  it('lets a code that is not deducted and has a rate take a source with rate 0 and tax 0, and nothing else', () => {
    expect(taxCodeFits(nd, zeroSource)).toBe(true);
    // a deductible code with a rate stays refused on a 0 % source
    expect(taxCodeFits(code('XX:std'), zeroSource)).toBe(false);
    // a source that shows tax, a rate of 0 on the code or an output code are no reinterpretation
    expect(taxCodeFits(nd, { rateBp: 0, taxZero: false })).toBe(false);
    expect(taxCodeFits(nd, { rateBp: 1000, taxZero: false })).toBe(false);
    expect(taxCodeFits(code('XX:ndzero', { rateBp: 0, inputDeductible: false }), zeroSource)).toBe(true);
    expect(taxCodeFits(code('XX:ndout', { direction: 'output', inputDeductible: false }), zeroSource)).toBe(false);
    // the reverse-charge rule is as it was
    expect(taxCodeFits(code('XX:rc', { reverseCharge: true }), zeroSource)).toBe(true);
    expect(taxCodeFits(code('XX:rc', { reverseCharge: true }), { rateBp: 1000, taxZero: false })).toBe(false);
  });

  it('splits the gross amount, the net rounded half up, and keeps net plus tax equal to the gross', () => {
    expect(splitGross(6000, 2000)).toEqual({ net: 5000, tax: 1000 });
    expect(splitGross(1, 2000)).toEqual({ net: 1, tax: 0 });
    expect(splitGross(2, 2000)).toEqual({ net: 2, tax: 0 });
    expect(splitGross(7, 2000)).toEqual({ net: 6, tax: 1 }); // 5.83 -> 6
    expect(splitGross(1234, 2000)).toEqual({ net: 1028, tax: 206 }); // 1028.33 -> 1028
    expect(splitGross(-6000, 2000)).toEqual({ net: -5000, tax: -1000 });
    for (const gross of [1, 5, 99, 1000, 12_345, 99_999]) expect(splitGross(gross, 2000).net + splitGross(gross, 2000).tax).toBe(gross);
  });

  it('proposes vehicle_costs and the code only for a vehicle account, and only when both are offered', () => {
    const categories = [{ key: 'XX:ea.office_supplies' }, { key: 'XX:ea.vehicle_costs' }];
    const codes = [{ key: 'XX:vat.standard' }, { key: 'XX:vat.input.non_deductible' }];
    expect(proposedVehicleChoice({ accountName: '7320 Benzin', accountNumber: null }, categories, codes)).toEqual({ category: 'XX:ea.vehicle_costs', taxCodeKey: 'XX:vat.input.non_deductible' });
    expect(proposedVehicleChoice({ accountName: 'Büromaterial', accountNumber: '6000' }, categories, codes)).toBeNull();
    expect(proposedVehicleChoice({ accountName: 'Benzin', accountNumber: null }, categories, [{ key: 'XX:vat.standard' }])).toBeNull();
    expect(proposedVehicleChoice({ accountName: 'Benzin', accountNumber: null }, [{ key: 'XX:ea.office_supplies' }], codes)).toBeNull();
    // repair and service are costs, too
    for (const accountName of ['Inspektion/Reparatur', 'Autoservice', 'Kfz-Wartung', 'Inspektion']) expect(proposedVehicleChoice({ accountName, accountNumber: null }, categories, codes), accountName).toMatchObject({ taxCodeKey: 'XX:vat.input.non_deductible' });
  });

  it('proposes vehicle_costs with the code for no input tax for a vehicle insurance, and nothing for a plain insurance or a vehicle tax', () => {
    const categories = [{ key: 'XX:ea.vehicle_costs' }];
    const codes = [{ key: 'XX:vat.input.non_deductible' }, { key: 'XX:vat.input.none' }];
    expect(proposedVehicleChoice({ accountName: 'Kfz-Versicherung', accountNumber: null }, categories, codes)).toEqual({ category: 'XX:ea.vehicle_costs', taxCodeKey: 'XX:vat.input.none' });
    // the code does not fit the combination: no proposal
    expect(proposedVehicleChoice({ accountName: 'Kfz-Versicherung', accountNumber: null }, categories, [codes[0] as { key: string }])).toBeNull();
    expect(proposedVehicleChoice({ accountName: 'Versicherung', accountNumber: null }, categories, codes)).toBeNull();
    expect(proposedVehicleChoice({ accountName: 'Kfz-Steuer', accountNumber: null }, categories, codes)).toBeNull();
  });

  it('is planned with the gross kept, net and tax split per line, the totals moved and the receipt flagged', () => {
    const b = new ExportBuilder();
    b.accountingType(101, 'Benzin', '7320').accountingType(102, 'Zzyzx Papier', '6000');
    b.voucher({ id: 1, date: '2026-03-01', status: '100', positions: [{ account: 101, rate: 0, net: 6000 }, { account: 102, rate: 20, net: 10000 }] });
    const plan = planOf(b.build());
    const result = apply(plan, country, filled(plan, country, (row) => Object.assign(row, row['accountId'] === '101' ? { category: 'XX:travel', taxCodeKey: 'XX:nd' } : { taxCodeKey: 'XX:std' })));
    const receipt = result.openReceipts[0] as PlannedOpenReceipt;
    expect(receipt.lines.map((line) => [line.net, line.tax, line.rateBp])).toEqual([
      [5000, 1000, 2000],
      [10000, 2000, 2000],
    ]);
    expect(receipt).toMatchObject({ zeroRateReinterpreted: true, grossTotal: 18000, netTotal: 15000, taxTotal: 3000 });
    expect(receipt.netTotal + receipt.taxTotal).toBe(receipt.grossTotal);
    expect(count(result, 'open_receipt_zero_rate_reinterpreted', 'voucher')).toBe(1);
  });

  it('leaves an ordinary 0 % receipt alone', () => {
    const b = new ExportBuilder();
    b.accountingType(101, 'Benzin', '7320');
    b.voucher({ id: 1, date: '2026-03-01', status: '100', positions: [{ account: 101, rate: 0, net: 6000 }] });
    const plan = planOf(b.build());
    const result = apply(plan, country, filled(plan, country, (row) => Object.assign(row, { category: 'XX:travel', taxCodeKey: 'XX:zero' })));
    expect(result.openReceipts[0]).toMatchObject({ netTotal: 6000, taxTotal: 0, lines: [{ net: 6000, tax: 0, rateBp: 0 }] });
    expect(result.openReceipts[0]?.zeroRateReinterpreted).toBeUndefined();
  });
});

describe('the templates of recurring vouchers that were still running', () => {
  const country = toy();
  const exported = openYearExport((b) => {
    // a position on an account the open years use (101, 20 %), and one on an account that no expense voucher of an open year uses (102)
    b.recurringVoucher({ id: 9100, interval: 'P0Y1M', start: '2026-01-10', positions: [{ account: 101, rate: 20, net: 1000 }] });
    b.voucher({ id: 9101, date: '2026-11-10', status: '50', positions: [{ account: 101, rate: 20, net: 1000 }], origin: 9100 });
    b.recurringVoucher({ id: 9200, interval: 'P0Y1M', start: '2026-01-10', positions: [{ account: 102, rate: 20, net: 1000 }] });
    b.voucher({ id: 9201, date: '2026-11-10', status: '50', positions: [{ account: 102, rate: 20, net: 1000 }], origin: 9200 });
  });

  it('count as without a template until the mapping gives each position a target, then only those without one', () => {
    const plan = withBank(planOf(exported));
    expect(plan.receiptSeries.map((series) => [series.sourceId, series.running?.firstPeriod])).toEqual([['9100', '2026-12-10'], ['9200', '2026-12-10']]);
    expect(count(plan, 'receipt_series_template_incomplete', 'voucher')).toBe(2);
    expect(count(plan, 'receipt_series_not_running')).toBe(0);
    const applied = apply(plan, country, filled(plan, country));
    // counted again with the targets, not added to the first count
    expect(count(applied, 'receipt_series_template_incomplete', 'voucher')).toBe(1);
    expect(seriesRecurringCounts(applied)).toMatchObject({ planned: 2, running: 2, withTemplate: 1, incomplete: 1, notRunning: 0 });
    // a combination that only a template uses is not added to the mapping
    expect(accountCombinations(plan, country).some((combination) => combination.accountId === '102' && combination.direction === 'expense')).toBe(false);
  });
});

describe('revenue vouchers as income receipts (ADR-0045 slice 4)', () => {
  const country = toy();
  // account 101 is used by expense vouchers and, here, by a revenue voucher too: two rows
  const both = withBank(
    planOf(
      openYearExport((b) => {
        b.voucher({ id: 7201, date: '2026-09-01', direction: 'D', status: '100', positions: [{ account: 101, rate: 20, net: 5000 }] });
        b.voucher({ id: 7202, date: '2026-09-02', direction: 'D', status: '100', positions: [{ account: 102, rate: 0, net: 3000 }] });
      }),
    ),
  );

  it('gives an account used in both directions two rows, the income rows after the expense rows, with the direction in the row and in the key', () => {
    const combinations = accountCombinations(both, country);
    const of101 = combinations.filter((c) => c.accountId === '101');
    expect(of101.map((c) => [c.direction, c.rateBp])).toEqual([['expense', 0], ['expense', 2000], ['income', 2000]]);
    expect(new Set(combinations.map((c) => keyOfCombination(c))).size).toBe(combinations.length);
    const template = buildAccountMappingTemplate(both, country);
    expect(template.combinations.map((row) => row.direction)).toEqual([undefined, undefined, undefined, 'income', 'income', 'income']);
    expect(template.help.incomeCategories).toEqual([{ key: 'XX:sales', label: 'Sales' }]);
    expect(template.help.incomeTaxCodes?.map((c) => c.key)).not.toContain('XX:rc');
  });

  it('takes an income category with an output code, and plans an income receipt of kind other', () => {
    const result = apply(both, country, filled(both, country));
    const receipt = result.openReceipts.find((r) => r.sourceId === '7201');
    expect(receipt).toMatchObject({ direction: 'income', kind: 'other', lines: [{ categoryKey: 'XX:sales', taxCodeKey: 'XX:std' }] });
    expect(result.openReceipts.find((r) => r.sourceId === '7202')?.lines[0]).toMatchObject({ categoryKey: 'XX:sales', taxCodeKey: 'XX:zero' });
    expect(result.openReceipts.find((r) => r.sourceId === '7001')?.direction).toBeUndefined();
  });

  it('refuses an expense category or a reverse-charge code or a wrong rate on an income row, and an income category on an expense row', () => {
    const income20 = (row: Row): boolean => row['direction'] === 'income' && row['ratePercent'] === 20;
    expect(Object.keys(refusal(both, country, filled(both, country, (row) => (income20(row) ? (row['category'] = 'XX:office') : undefined))))).toContain('account_mapping_category_unknown');
    expect(Object.keys(refusal(both, country, filled(both, country, (row) => (income20(row) ? (row['taxCodeKey'] = 'XX:rc') : undefined))))).toContain('account_mapping_tax_code_invalid');
    expect(refusal(both, country, filled(both, country, (row) => (income20(row) ? (row['taxCodeKey'] = 'XX:red') : undefined)))).toMatchObject({ account_mapping_tax_code_rate_mismatch: 2 });
    expect(Object.keys(refusal(both, country, filled(both, country, (row) => (row['direction'] !== 'income' && row['ratePercent'] === 20 ? (row['category'] = 'XX:sales') : undefined))))).toContain('account_mapping_category_unknown');
  });

  it('refuses a vehicle, asset, private or tax-office target on an income row, and accepts not_an_expense', () => {
    for (const target of ['vehicle_costs', 'asset', 'private', 'tax_office_vat']) {
      const problems = refusal(both, country, filled(both, country, (row) => (row['direction'] === 'income' ? Object.assign(row, { target, category: null, taxCodeKey: null }) : undefined)));
      expect(Object.keys(problems), target).toContain('account_mapping_target_invalid');
    }
    const result = apply(both, country, filled(both, country, (row) => (row['direction'] === 'income' ? Object.assign(row, { target: 'not_an_expense', category: null, taxCodeKey: null }) : undefined)));
    expect(result.openReceipts.some((r) => r.direction === 'income')).toBe(false);
    expect(count(result, 'open_receipt_not_an_expense', 'voucher')).toBe(3);
  });

  describe('the target expense_refund (a revenue voucher that refunds an expense)', () => {
    const income20 = (row: Row): boolean => row['direction'] === 'income' && row['ratePercent'] === 20 && row['accountId'] === '101';
    const asRefund = (row: Row): void => void (income20(row) && Object.assign(row, { target: 'expense_refund', category: 'XX:office', taxCodeKey: 'XX:std' }));

    it('plans the voucher as an expense receipt of kind credit_note with the positive amounts, an expense category and an input code', () => {
      const result = apply(both, country, filled(both, country, asRefund));
      const receipt = result.openReceipts.find((r) => r.sourceId === '7201') as PlannedOpenReceipt;
      expect(receipt.direction).toBeUndefined();
      expect(receipt).toMatchObject({ kind: 'credit_note', state: 'unpaid', netTotal: 5000, lines: [{ categoryKey: 'XX:office', taxCodeKey: 'XX:std', net: 5000 }] });
      expect(receipt.netTotal).toBeGreaterThan(0);
      // the other revenue voucher stays an income receipt
      expect(result.openReceipts.find((r) => r.sourceId === '7202')).toMatchObject({ direction: 'income', kind: 'other' });
      expect(result.accountRefunds).toHaveLength(1);
    });

    it('is refused on an expense row, and checked like an expense row: an income category, an output-only code or a wrong rate is refused', () => {
      expect(Object.keys(refusal(both, country, filled(both, country, (row) => (row['direction'] !== 'income' && row['ratePercent'] === 20 ? Object.assign(row, { target: 'expense_refund' }) : undefined))))).toContain('account_mapping_target_invalid');
      expect(Object.keys(refusal(both, country, filled(both, country, (row) => (asRefund(row), income20(row) ? (row['category'] = 'XX:sales') : undefined))))).toContain('account_mapping_category_unknown');
      expect(Object.keys(refusal(both, country, filled(both, country, (row) => (asRefund(row), income20(row) ? (row['taxCodeKey'] = 'XX:out') : undefined))))).toContain('account_mapping_tax_code_invalid');
      expect(refusal(both, country, filled(both, country, (row) => (asRefund(row), income20(row) ? (row['taxCodeKey'] = 'XX:red') : undefined)))).toMatchObject({ account_mapping_tax_code_rate_mismatch: 1 });
      // a row without a category or code is undecided, as a receipt row is
      expect(refusal(both, country, filled(both, country, (row) => (asRefund(row), income20(row) ? (row['taxCodeKey'] = null) : undefined)))).toEqual({ account_mapping_undecided: 1 });
    });

    it('keeps a voucher open whose lines are refund and income rows together', () => {
      const mixed = withBank(
        planOf(
          openYearExport((b) => {
            b.voucher({ id: 7401, date: '2026-09-01', direction: 'D', status: '100', positions: [{ account: 101, rate: 20, net: 5000 }, { account: 102, rate: 20, net: 3000 }] });
          }),
        ),
      );
      const result = apply(mixed, country, filled(mixed, country, (row) => (row['direction'] === 'income' && row['accountId'] === '101' ? Object.assign(row, { target: 'expense_refund', category: 'XX:office', taxCodeKey: 'XX:std' }) : undefined)));
      expect(result.openReceipts.some((r) => r.sourceId === '7401')).toBe(false);
      expect(count(result, 'open_receipt_refund_mixed_lines', 'voucher')).toBe(1);
    });
  });

  it('still accepts a file written before: the rows of the expense vouchers keep their keys; the income rows are asked for', () => {
    const old = filled(both, country);
    old.combinations = old.combinations.filter((row) => row['direction'] !== 'income');
    expect(refusal(both, country, old)).toEqual({ account_mapping_undecided: 3 });
    // a plan with no revenue voucher: the old file is whole, with or without the direction "expense" on its rows
    const plain = withBank(planOf(openYearExport(undefined, { revenue: false })));
    const file = filled(plain, country);
    expect(file.combinations.every((row) => row['direction'] === undefined)).toBe(true);
    expect(() => apply(plain, country, file)).not.toThrow();
    for (const row of file.combinations) row['direction'] = 'expense';
    expect(() => apply(plain, country, file)).not.toThrow();
  });

  it('asks for the choice of a foreign currency like an expense voucher', () => {
    const exp = planOf(
      openYearExport((b) => {
        b.voucher({ id: 7301, date: '2026-09-03', direction: 'D', currency: 'USD', foreignAmounts: { perEuro: 1.1 }, positions: [{ account: 102, rate: 0, net: 4000 }] });
      }),
    );
    expect(count(exp, 'currency_foreign_choice_missing', 'voucher')).toBeGreaterThanOrEqual(1);
  });
});
