import { describe, expect, it } from 'vitest';
import { ESSENTIAL_RESOURCES, type ExportData } from './export-reader.js';
import { buildPlan, PlanOptionsError, refKey, type ImportPlan, type PlanOptions, type PlannedEntry } from './plan.js';
import { REASONS, type ReasonCode } from './reasons.js';
import { ExportBuilder, fileChecksOf, syntheticExport, toExportData, type SyntheticExport } from './testing.js';

const OPTIONS: PlanOptions = { cutover: '2026-01-01', closedThroughYear: 2025, today: '2026-11-26' };
const open = (cutover: string, closedThroughYear: number | null): Partial<PlanOptions> => ({ cutover, closedThroughYear });

function planOf(exported: SyntheticExport, options: Partial<PlanOptions> = {}, patch: (data: ExportData) => ExportData = (data) => data): ImportPlan {
  return buildPlan(patch(toExportData(exported)), fileChecksOf(exported), { ...OPTIONS, ...options });
}
const count = (plan: ImportPlan, reason: ReasonCode, kind?: string): number =>
  plan.problems.filter((problem) => problem.reason === reason && (kind === undefined || problem.kind === kind)).reduce((sum, problem) => sum + problem.count, 0);
const entriesOf = (plan: ImportPlan, receipt: string): PlannedEntry[] => plan.entries.filter((entry) => entry.receiptSourceId === receipt);
const sum = (numbers: number[]): number => numbers.reduce((a, b) => a + b, 0);

/** A small export with one account and one bank account, for the single-rule tests. */
function small(build: (b: ExportBuilder) => void): SyntheticExport {
  const b = new ExportBuilder();
  b.accountingType(101, 'Zzyzx Papier', '6000').accountingType(102, 'Quux Beratung', '4000');
  b.checkAccount(201, 'Fixture Bank Alpha').transaction(301, 201, '2024-03-10');
  build(b);
  return b.build();
}
const pdf = new TextEncoder().encode('%PDF-1.7 small');

describe('the synthetic export, as a whole', () => {
  const plan = planOf(syntheticExport());

  it('every entry balances, per entry, in the base currency, with no zero line', () => {
    expect(plan.entries.length).toBeGreaterThan(0);
    for (const entry of plan.entries) {
      expect(sum(entry.lines.map((line) => line.amount)), entry.sourceId).toBe(0);
      expect(entry.lines.length).toBeGreaterThanOrEqual(2);
      for (const line of entry.lines) expect(line.amount).not.toBe(0);
    }
  });

  it('plans the receipts, entries, accounts and years the rules lead to', () => {
    expect(plan.receipts).toHaveLength(12);
    expect(plan.receipts.filter((receipt) => receipt.fileName !== null)).toHaveLength(8);
    expect(plan.entries).toHaveLength(14);
    const later = { documentsLater: 0, paymentsLater: 0 };
    expect(plan.years).toEqual([
      { year: 2023, mode: 'closed', receipts: 1, receiptsWithFile: 1, entries: 1, ...later },
      { year: 2024, mode: 'closed', receipts: 4, receiptsWithFile: 4, entries: 5, ...later },
      { year: 2025, mode: 'closed', receipts: 7, receiptsWithFile: 3, entries: 8, ...later },
    ]);
    expect(plan.openYears).toEqual([]);
    expect(plan.closedThroughYear).toBe(2025);
    expect(plan.closeYears).toEqual([2023, 2024, 2025]);
    const kinds = (kind: string) => plan.accounts.filter((account) => account.ref.kind === kind).length;
    expect([kinds('booking_account'), kinds('check_account'), kinds('technical_account')]).toEqual([4, 2, 3]);
    expect(plan.blockingResources).toEqual([]);
  });

  it('keeps the original name and number of every account; technical accounts are named by us', () => {
    const byKey = new Map(plan.accounts.map((account) => [refKey(account.ref), account]));
    expect(byKey.get('booking_account:101:expense')).toMatchObject({ name: 'Zzyzx Papier', accountKind: 'expense', sourceNumber: '6000', key: 'sevdesk:ba:101:e' });
    expect(byKey.get('booking_account:102:income')).toMatchObject({ name: 'Quux Beratung', accountKind: 'income', sourceNumber: '4000' });
    expect(byKey.get('check_account:201')).toMatchObject({ name: 'Fixture Bank Alpha', accountKind: 'asset' });
    expect(byKey.get('technical_account:vat_input')).toMatchObject({ accountKind: 'asset' });
    expect(byKey.get('technical_account:vat_output')).toMatchObject({ accountKind: 'liability' });
    expect(byKey.get('booking_account:invoice:default:2000')).toMatchObject({ accountKind: 'income', sourceNumber: null });
    for (const account of plan.accounts) expect(account.key).toMatch(/^[a-z0-9][a-z0-9_.:-]{0,63}$/);
  });

  it('rule: one entry per payment, at the booking date, positions net on their accounts, tax on the technical account, check account against', () => {
    const [entry] = entriesOf(plan, '5001');
    expect(entry).toMatchObject({ sourceKind: 'payment_link', entryDate: '2024-03-10', documentKind: 'voucher', receiptSourceId: '5001' });
    expect(entry?.lines).toEqual([
      { accountRef: { kind: 'booking_account', id: '101:expense' }, amount: 10000, tax: { rateBp: 2000, baseAmount: 10000, amount: 2000 } },
      { accountRef: { kind: 'technical_account', id: 'vat_input' }, amount: 2000 },
      { accountRef: { kind: 'check_account', id: '201' }, amount: -12000 },
    ]);
  });

  it('rule: a revenue voucher credits the revenue account and the output tax and debits the check account', () => {
    const [entry] = entriesOf(plan, '5007');
    expect(entry?.entryDate).toBe('2025-02-01');
    expect(entry?.lines).toEqual([
      { accountRef: { kind: 'booking_account', id: '102:income' }, amount: -50000, tax: { rateBp: 2000, baseAmount: 50000, amount: 10000 } },
      { accountRef: { kind: 'technical_account', id: 'vat_output' }, amount: -10000 },
      { accountRef: { kind: 'check_account', id: '202' }, amount: 60000 },
    ]);
  });

  it('rule: partial payments take the positions proportionally, remainders by the largest fraction, and add up to the voucher', () => {
    const entries = entriesOf(plan, '5002');
    expect(entries.map((entry) => [entry.entryDate, entry.sourceId])).toEqual([
      ['2024-05-10', '9003'],
      ['2024-06-12', '9004'],
    ]);
    expect(entries[0]?.lines).toEqual([
      { accountRef: { kind: 'booking_account', id: '101:expense' }, amount: 1374, tax: { rateBp: 2000, baseAmount: 1374, amount: 275 } },
      { accountRef: { kind: 'booking_account', id: '103:expense' }, amount: 1319, tax: { rateBp: 1000, baseAmount: 1319, amount: 132 } },
      { accountRef: { kind: 'technical_account', id: 'vat_input' }, amount: 407 },
      { accountRef: { kind: 'check_account', id: '201' }, amount: -3100 },
    ]);
    // the parts of both payments are the voucher, position by position
    const totalOf = (account: string) => sum(entries.flatMap((entry) => entry.lines.filter((line) => line.accountRef.id === account).map((line) => line.amount)));
    expect(totalOf('101:expense')).toBe(4167);
    expect(totalOf('103:expense')).toBe(4000);
    expect(totalOf('vat_input')).toBe(833 + 400);
    expect(totalOf('201')).toBe(-9400);
  });

  it('rule: two positions with different rates keep their own rate on their own line', () => {
    const [entry] = entriesOf(plan, '5003');
    expect(entry?.lines.filter((line) => line.tax !== undefined).map((line) => line.tax?.rateBp)).toEqual([2000, 1300]);
  });

  it('rule: paid without a link uses the pay date and the "payment account unknown" account, and says so', () => {
    const [entry] = entriesOf(plan, '5004');
    expect(entry).toMatchObject({ sourceKind: 'unlinked_payment', entryDate: '2024-07-03', sourceId: 'voucher:5004' });
    expect(entry?.lines.at(-1)).toEqual({ accountRef: { kind: 'technical_account', id: 'payment_unknown' }, amount: -11880 });
    expect(count(plan, 'payment_without_link', 'payment')).toBe(1);
  });

  it('rule: an invoice payment books the invoiced revenue per tax type and rate, not a voucher receipt', () => {
    const entry = plan.entries.find((candidate) => candidate.documentKind === 'invoice');
    expect(entry).toMatchObject({ entryDate: '2025-03-20', receiptSourceId: null, sourceKind: 'payment_link' });
    expect(entry?.lines).toEqual([
      { accountRef: { kind: 'booking_account', id: 'invoice:default:2000' }, amount: -100000, tax: { rateBp: 2000, baseAmount: 100000, amount: 20000 } },
      { accountRef: { kind: 'technical_account', id: 'vat_output' }, amount: -20000 },
      { accountRef: { kind: 'check_account', id: '201' }, amount: 120000 },
    ]);
    expect(count(plan, 'invoice_document_not_stored', 'invoice')).toBe(1);
  });

  it('rule: an unpaid document dated in a closed year is not imported at all (open at the boundary); a draft is skipped for its own reason', () => {
    expect(entriesOf(plan, '5005')).toEqual([]);
    expect(plan.receipts.find((receipt) => receipt.sourceId === '5005')).toBeUndefined();
    expect(plan.receipts.find((receipt) => receipt.sourceId === '5006')).toBeUndefined();
    // 5005 unpaid, 5013 paid after the cut-over (5017 is overpaid and comes in, see below)
    expect(count(plan, 'document_open_at_boundary', 'voucher')).toBe(2);
    expect(count(plan, 'document_open_at_boundary', 'invoice')).toBe(1);
    expect(count(plan, 'document_draft', 'voucher')).toBe(0);
    expect(count(plan, 'open_receipt_draft', 'voucher')).toBe(1);
    expect(plan.draftVouchers.map((draft) => draft.sourceId)).toEqual(['5006']);
    expect(count(plan, 'document_draft', 'invoice')).toBe(1);
  });

  it('rule: a draft voucher with dates outside the plausible years comes in without them (ADR-0042)', () => {
    const patched = planOf(syntheticExport(), {}, (data) => ({
      ...data,
      rows: { ...data.rows, vouchers: data.rows.vouchers.map((row) => ((row as { id?: unknown }).id == '5006' ? { ...(row as object), voucherDate: '0202-03-01T00:00:00+01:00', paymentDeadline: '9999-01-01', create: '1899-12-30T00:00:00+01:00' } : row)) },
    }));
    expect(patched.draftVouchers.find((draft) => draft.sourceId === '5006')).toMatchObject({ issueDate: null, dueDate: null, relatesTo: OPTIONS.today });
  });

  it('rule: a document paid only after the cut-over is not imported; the payment of a partly paid one is left out and the document flagged', () => {
    expect(entriesOf(plan, '5013')).toEqual([]);
    expect(plan.receipts.find((receipt) => receipt.sourceId === '5013')).toBeUndefined();
    // 5013 is skipped as a whole, so only the second payment of 5020 is counted on its own
    expect(count(plan, 'payment_after_cutover', 'payment')).toBe(1);
    expect(entriesOf(plan, '5020').map((entry) => entry.entryDate)).toEqual(['2025-09-10']);
    expect(plan.receipts.find((receipt) => receipt.sourceId === '5020')?.relatesTo).toBe('2025-09-10');
    expect(count(plan, 'document_partly_paid_at_boundary', 'voucher')).toBe(1);
    // and a voucher dated after the cut-over without any payment before it is not imported at all
    expect(plan.receipts.find((receipt) => receipt.sourceId === '5012')).toBeUndefined();
    expect(count(plan, 'document_after_cutover', 'voucher')).toBe(1);
  });

  it('rule: what cannot be mapped is skipped with a code, never guessed', () => {
    expect(count(plan, 'currency_foreign', 'voucher')).toBe(1);
    expect(count(plan, 'currency_missing', 'voucher')).toBe(1);
    expect(count(plan, 'document_without_positions', 'voucher')).toBe(1);
    expect(count(plan, 'position_parent_missing', 'position')).toBe(1);
    expect(count(plan, 'date_implausible', 'voucher')).toBe(1);
    expect(count(plan, 'payment_exceeds_document', 'payment')).toBe(1);
    expect(count(plan, 'payment_link_document_missing', 'payment')).toBe(1);
    expect(count(plan, 'payment_link_unsupported_object', 'payment')).toBe(1);
    expect(count(plan, 'row_duplicate_merged', 'voucher')).toBe(1);
    for (const id of ['5008', '5010', '5011', '5016']) expect(plan.receipts.find((receipt) => receipt.sourceId === id), id).toBeUndefined();
    // the overpaid voucher is imported with its payment up to the open amount: one entry of the voucher's gross, the excess is not booked
    expect(plan.receipts.find((receipt) => receipt.sourceId === '5017')).toBeDefined();
    const overpaid = entriesOf(plan, '5017');
    expect(overpaid).toHaveLength(1);
    expect(overpaid[0]?.lines.find((line) => line.accountRef.kind === 'check_account')?.amount).toBe(-1200);
  });

  it('rule: files — none, not in the export, not a document, the same bytes twice', () => {
    const file = (id: string) => plan.receipts.find((receipt) => receipt.sourceId === id)?.fileName;
    expect(file('5001')).toBe('voucher-5001.pdf');
    expect(file('5014')).toBeNull();
    expect(file('5015')).toBeNull();
    expect(file('5018')).toBeNull();
    expect(file('5019')).toBeNull();
    expect(count(plan, 'file_no_document_reference', 'file')).toBe(1);
    expect(count(plan, 'file_not_in_export', 'file')).toBe(1);
    expect(count(plan, 'file_content_shared', 'file')).toBe(1);
    expect(count(plan, 'file_type_unsupported', 'file')).toBe(1);
  });

  it('is deterministic', () => {
    expect(JSON.stringify(planOf(syntheticExport()))).toBe(JSON.stringify(plan));
  });

  it('shows the voucher as booked: header, every position, the rate of each line', () => {
    const receipt = plan.receipts.find((candidate) => candidate.sourceId === '5002');
    expect(receipt).toMatchObject({ kind: 'invoice', issueDate: '2024-05-02', currency: 'EUR', netTotal: 8167, taxTotal: 1233, grossTotal: 9400, supplierName: 'Zzyzx Papier', supplierVatId: 'ATU99887766', documentNumber: 'RN-5002' });
    expect(receipt?.lines.map((line) => [line.net, line.tax, line.rateBp])).toEqual([
      [4167, 833, 2000],
      [4000, 400, 1000],
    ]);
    expect(receipt?.relatesTo).toBe('2024-06-12');
    expect(plan.receipts.find((candidate) => candidate.sourceId === '5007')?.kind).toBe('other');
  });
});

describe('the rules one by one', () => {
  it('takes any calendar date as the cut-over, and refuses what is not one', () => {
    expect(() => planOf(small(() => undefined), open('2026-07-01', 2025))).not.toThrow();
    expect(() => planOf(small(() => undefined), { cutover: 'x' })).toThrow(PlanOptionsError);
    expect(() => planOf(small(() => undefined), { cutover: '2026-02-30' })).toThrow(PlanOptionsError);
    expect(() => planOf(small(() => undefined), { cutover: '2026-1-1' })).toThrow(PlanOptionsError);
  });

  it('refuses a last closed year whose 31 December is not before the cut-over', () => {
    expect(() => planOf(small(() => undefined), open('2026-01-01', 2026))).toThrow(PlanOptionsError);
    expect(() => planOf(small(() => undefined), open('2026-07-01', 2026))).toThrow(PlanOptionsError);
    expect(() => planOf(small(() => undefined), open('2026-12-31', 2026))).toThrow(PlanOptionsError);
    expect(() => planOf(small(() => undefined), open('2027-01-01', 2026))).not.toThrow();
    expect(() => planOf(small(() => undefined), open('2026-01-01', 1999))).toThrow(PlanOptionsError);
    expect(() => planOf(small(() => undefined), open('2026-01-01', 2025.5))).toThrow(PlanOptionsError);
  });

  it('reads the date as printed, in the offset of the value', () => {
    const plan = planOf(small((b) => b.voucher({ id: 1, date: '2025-12-31', positions: [{ account: 101, rate: 20, net: 1000 }], payDate: '2024-02-01' })));
    expect(plan.receipts[0]?.issueDate).toBe('2025-12-31');
  });

  it('skips a position amount that is not a number, an inconsistent one and an unreadable rate', () => {
    const exp = small((b) => {
      for (const id of [1, 2, 3, 4]) b.voucher({ id, date: '2024-01-10', positions: [{ account: 101, rate: 20, net: 1000 }], payDate: '2024-02-01', file: pdf });
    });
    const position = (voucher: string) => exp.resources.voucherPositions.find((row) => (row as any).voucher.id === voucher) as Record<string, unknown>;
    position('1')['sumNet'] = 'abc';
    position('2')['sumGross'] = '9.99';
    position('3')['taxRate'] = 'about twenty';
    delete position('4')['accountingType'];
    const plan = planOf(exp);
    expect(plan.receipts).toEqual([]);
    expect(count(plan, 'position_amount_unreadable')).toBe(1);
    expect(count(plan, 'position_amount_inconsistent')).toBe(1);
    expect(count(plan, 'position_rate_unreadable')).toBe(1);
    expect(count(plan, 'position_account_missing')).toBe(1);
  });

  it('skips a voucher whose totals differ from its positions, and one that is neither expense nor revenue', () => {
    const exp = small((b) => {
      b.voucher({ id: 1, date: '2024-01-10', positions: [{ account: 101, rate: 20, net: 1000 }], payDate: '2024-02-01' });
      b.voucher({ id: 2, date: '2024-01-10', positions: [{ account: 101, rate: 20, net: 1000 }], payDate: '2024-02-01', extra: { creditDebit: 'X' } });
    });
    (exp.resources.vouchers[0] as Record<string, unknown>)['sumGross'] = '99.00';
    const plan = planOf(exp);
    expect(plan.receipts).toEqual([]);
    expect(count(plan, 'sums_mismatch', 'voucher')).toBe(1);
    expect(count(plan, 'document_direction_unknown', 'voucher')).toBe(1);
  });

  it('takes a missing currency for the base currency only when told to, and says so', () => {
    const exp = small((b) => b.voucher({ id: 1, date: '2024-01-10', currency: null, positions: [{ account: 101, rate: 20, net: 1000 }], payDate: '2024-02-01' }));
    expect(planOf(exp).receipts).toHaveLength(0);
    const assumed = planOf(exp, { assumeBaseCurrencyWhenMissing: true });
    expect(assumed.receipts).toHaveLength(1);
    expect(assumed.receipts[0]?.currency).toBe('EUR');
    expect(count(assumed, 'currency_assumed_base_currency', 'voucher')).toBe(1);
  });

  it('skips dates that are missing or implausible, for documents and for payments', () => {
    const exp = small((b) => {
      b.voucher({ id: 1, date: null, positions: [{ account: 101, rate: 20, net: 1000 }], payDate: '2024-02-01' });
      b.voucher({ id: 2, date: '2030-02-01', positions: [{ account: 101, rate: 20, net: 1000 }], payDate: '2024-02-01' });
      b.voucher({ id: 3, date: '2024-01-10', positions: [{ account: 101, rate: 20, net: 1000 }] });
      b.link({ object: 'Voucher', documentId: 3, transaction: 301, amount: 1200, date: null });
      b.voucher({ id: 4, date: '2024-01-10', positions: [{ account: 101, rate: 20, net: 1000 }] });
      b.link({ object: 'Voucher', documentId: 4, transaction: 301, amount: 1200, date: '1970-01-01' });
    });
    const plan = planOf(exp);
    expect(count(plan, 'date_missing', 'voucher')).toBe(1);
    expect(count(plan, 'date_implausible', 'voucher')).toBe(1);
    // the booking date is missing on the link, so the date of the bank transaction (2024-03-10) is used instead
    expect(plan.entries.map((entry) => [entry.receiptSourceId, entry.entryDate])).toEqual([['3', '2024-03-10']]);
    expect(count(plan, 'date_implausible', 'payment')).toBe(1);
  });

  it('refuses payments with a wrong sign, no amount, or that cannot be split', () => {
    const exp = small((b) => {
      b.voucher({ id: 1, date: '2024-01-10', positions: [{ account: 101, rate: 20, net: 1000 }] });
      b.link({ object: 'Voucher', documentId: 1, transaction: 301, amount: 1200, raw: true, date: '2024-02-01' });
      b.link({ object: 'Voucher', documentId: 1, transaction: 301, amount: '', date: '2024-02-02' });
      b.link({ object: 'Voucher', documentId: 1, transaction: 301, amount: '0.00', date: '2024-02-03' });
      b.voucher({ id: 2, date: '2024-01-10', positions: [{ account: 101, rate: 20, net: 1000 }, { account: 101, rate: 20, net: -100 }] });
      b.link({ object: 'Voucher', documentId: 2, transaction: 301, amount: 500, date: '2024-02-01' });
    });
    const plan = planOf(exp);
    expect(plan.entries).toEqual([]);
    expect(count(plan, 'payment_amount_invalid', 'payment')).toBe(2);
    expect(count(plan, 'payment_opposite_direction', 'payment')).toBe(1);
    expect(count(plan, 'payment_mixed_sign_partial', 'payment')).toBe(1);
  });

  it('merges payment links that repeat the same transaction, document, amount and date', () => {
    const exp = small((b) => {
      b.voucher({ id: 1, date: '2024-01-10', positions: [{ account: 101, rate: 20, net: 1000 }] });
      b.link({ object: 'Voucher', documentId: 1, transaction: 301, amount: 1200, date: '2024-02-01' });
      b.link({ object: 'Voucher', documentId: 1, transaction: 301, amount: 1200, date: '2024-02-01' });
    });
    const plan = planOf(exp);
    expect(plan.entries).toHaveLength(1);
    expect(count(plan, 'payment_link_duplicate_merged', 'payment')).toBe(1);
  });

  it('uses the "payment account unknown" account when the transaction or its check account is not in the export', () => {
    const exp = small((b) => {
      b.voucher({ id: 1, date: '2024-01-10', positions: [{ account: 101, rate: 20, net: 1000 }] });
      b.link({ object: 'Voucher', documentId: 1, transaction: null, amount: 600, date: '2024-02-01' });
      b.link({ object: 'Voucher', documentId: 1, transaction: 999, amount: 600, date: '2024-02-02' });
    });
    const plan = planOf(exp);
    expect(plan.entries.map((entry) => entry.lines.at(-1)?.accountRef.id)).toEqual(['payment_unknown', 'payment_unknown']);
    expect(count(plan, 'payment_transaction_unresolved', 'payment')).toBe(2);
  });

  it('flags a document that says more was paid than its links add up to', () => {
    const exp = small((b) => {
      b.voucher({ id: 1, date: '2024-01-10', positions: [{ account: 101, rate: 20, net: 1000 }], paidAmount: 1200, status: '750' });
      b.link({ object: 'Voucher', documentId: 1, transaction: 301, amount: 500, date: '2024-02-01' });
    });
    const plan = planOf(exp);
    expect(plan.entries).toHaveLength(1);
    expect(count(plan, 'paid_amount_not_linked', 'voucher')).toBe(1);
  });

  it('imports a partial payment without a link by its paid amount', () => {
    const exp = small((b) => b.voucher({ id: 1, date: '2024-01-10', status: '750', paidAmount: 600, payDate: '2024-02-01', positions: [{ account: 101, rate: 20, net: 1000 }] }));
    const [entry] = planOf(exp).entries;
    expect(entry?.lines.at(-1)?.amount).toBe(-600);
  });

  it('says so when the total is zero, and leaves out positions that are all zero', () => {
    const exp = small((b) => {
      b.voucher({ id: 1, date: '2024-01-10', positions: [{ account: 101, rate: 20, net: 0 }] });
      b.voucher({ id: 2, date: '2024-01-10', payDate: '2024-02-01', positions: [{ account: 101, rate: 20, net: 1000 }, { account: 101, rate: 20, net: 0 }] });
    });
    const plan = planOf(exp);
    expect(count(plan, 'document_total_zero', 'voucher')).toBe(1);
    expect(count(plan, 'position_empty', 'position')).toBe(2);
    expect(plan.receipts.find((receipt) => receipt.sourceId === '2')?.lines).toHaveLength(1);
  });

  it('imports a negative voucher (a credit) paid without a link with the signs turned', () => {
    const exp = small((b) => b.voucher({ id: 1, date: '2024-01-10', payDate: '2024-02-01', positions: [{ account: 101, rate: 20, net: -1000 }] }));
    const [entry] = planOf(exp).entries;
    expect(entry?.lines).toEqual([
      { accountRef: { kind: 'booking_account', id: '101:expense' }, amount: -1000, tax: { rateBp: 2000, baseAmount: -1000, amount: -200 } },
      { accountRef: { kind: 'technical_account', id: 'vat_input' }, amount: -200 },
      { accountRef: { kind: 'technical_account', id: 'payment_unknown' }, amount: 1200 },
    ]);
  });

  it('reads the bank sign of a payment link: out pays an expense, in pays a revenue document or an invoice; the opposite is a refund', () => {
    const exp = small((b) => {
      b.voucher({ id: 1, date: '2024-01-10', positions: [{ account: 101, rate: 20, net: 1000 }] }); // expense
      b.link({ object: 'Voucher', documentId: 1, transaction: 301, amount: 1200, date: '2024-02-01' }); // written -12.00
      b.voucher({ id: 2, date: '2024-01-10', direction: 'D', positions: [{ account: 102, rate: 20, net: 1000 }] });
      b.link({ object: 'Voucher', documentId: 2, transaction: 301, amount: 1200, date: '2024-02-01' }); // +12.00
      b.invoice({ id: 3, date: '2024-01-10', positions: [{ rate: 20, net: 1000 }] });
      b.link({ object: 'Invoice', documentId: 3, transaction: 301, amount: 1200, date: '2024-02-01' }); // +12.00
      // refunds: money in for an expense, money out for a revenue voucher, money out for an invoice
      b.voucher({ id: 4, date: '2024-01-10', positions: [{ account: 101, rate: 20, net: 1000 }] });
      b.link({ object: 'Voucher', documentId: 4, transaction: 301, amount: 1200, raw: true, date: '2024-02-01' });
      b.voucher({ id: 5, date: '2024-01-10', direction: 'D', positions: [{ account: 102, rate: 20, net: 1000 }] });
      b.link({ object: 'Voucher', documentId: 5, transaction: 301, amount: -1200, raw: true, date: '2024-02-01' });
      b.invoice({ id: 6, date: '2024-01-10', positions: [{ rate: 20, net: 1000 }] });
      b.link({ object: 'Invoice', documentId: 6, transaction: 301, amount: -1200, raw: true, date: '2024-02-01' });
    });
    const amounts = (plan: ImportPlan) => plan.entries.map((entry) => [entry.documentKind, entry.lines.at(-1)?.amount]);
    const plan = planOf(exp);
    expect(amounts(plan)).toEqual([['voucher', -1200], ['voucher', 1200], ['invoice', 1200]]);
    expect(count(plan, 'payment_opposite_direction', 'payment')).toBe(3);
    expect(count(plan, 'payment_amount_invalid')).toBe(0);
  });

  it('does not decide the bank sign for a document with a negative total: its links are skipped with a code', () => {
    const exp = small((b) => {
      b.voucher({ id: 1, date: '2024-01-10', positions: [{ account: 101, rate: 20, net: -1000 }] });
      b.link({ object: 'Voucher', documentId: 1, transaction: 301, amount: 1200, raw: true, date: '2024-02-01' });
      b.link({ object: 'Voucher', documentId: 1, transaction: 301, amount: -1200, raw: true, date: '2024-02-02' });
    });
    const plan = planOf(exp);
    expect(plan.entries).toEqual([]);
    expect(count(plan, 'payment_negative_total', 'payment')).toBe(2);
    // no payment can be imported, so the voucher is open at the boundary
    expect(plan.receipts).toHaveLength(0);
    expect(count(plan, 'document_open_at_boundary', 'voucher')).toBe(1);
  });

  it('reads a payment as a JSON number or a numeric string, without float errors, and refuses what loses more than rounding', () => {
    const exp = small((b) => {
      for (const id of [1, 2, 3, 4, 5]) b.voucher({ id, date: '2024-01-10', positions: [{ account: 101, rate: 0, net: 1230 }] });
      for (const id of [1, 2, 3, 4, 5]) b.link({ object: 'Voucher', documentId: id, transaction: 301, amount: 1230, date: '2024-02-01' });
    });
    // what JSON gives: a number, a numeric string, float noise, a third decimal that is real, a tiny excess
    const written: unknown[] = [-12.3, '-12.30', -12.299999999999999, -12.305, -12.3000001];
    written.forEach((value, index) => {
      (exp.resources.transactionLog[index] as Record<string, unknown>)['amountPaid'] = value;
    });
    const plan = planOf(exp);
    expect(plan.entries.map((entry) => [entry.receiptSourceId, entry.lines.at(-1)?.amount])).toEqual([['1', -1230], ['2', -1230], ['3', -1230]]);
    expect(count(plan, 'payment_amount_invalid', 'payment')).toBe(2);
  });

  it('counts payment links by the status after the link, and imports them all', () => {
    const exp = small((b) => {
      b.voucher({ id: 1, date: '2024-01-10', positions: [{ account: 101, rate: 20, net: 1000 }] });
      b.link({ object: 'Voucher', documentId: 1, transaction: 301, amount: 600, date: '2024-02-01', toStatus: '200' });
      b.link({ object: 'Voucher', documentId: 1, transaction: 301, amount: 600, date: '2024-02-02' });
      b.voucher({ id: 2, date: '2024-01-10', positions: [{ account: 101, rate: 20, net: 1000 }] });
      b.link({ object: 'Voucher', documentId: 2, transaction: 301, amount: 1200, date: '2024-02-02', toStatus: '300' });
    });
    const plan = planOf(exp);
    expect(plan.entries).toHaveLength(3);
    expect(count(plan, 'payment_link_status_200', 'payment')).toBe(1);
    expect(count(plan, 'payment_link_status_other', 'payment')).toBe(1);
  });

  it('cuts texts that are longer than MARIE stores, and says so', () => {
    const exp = small((b) => b.voucher({ id: 1, date: '2024-01-10', payDate: '2024-02-01', supplier: 'S'.repeat(400), positions: [{ account: 101, rate: 20, net: 1000 }] }));
    const plan = planOf(exp);
    expect([...(plan.receipts[0]?.supplierName ?? '')]).toHaveLength(300);
    expect(count(plan, 'field_truncated', 'voucher')).toBe(1);
  });

  it('names accounts the export does not know or that have no name, and says so', () => {
    const exp = small((b) => {
      b.transaction(302, 202, '2024-03-11');
      b.voucher({ id: 1, date: '2024-01-10', positions: [{ account: 555, rate: 20, net: 1000 }] });
      b.link({ object: 'Voucher', documentId: 1, transaction: 302, amount: 1200, date: '2024-03-11' });
      b.voucher({ id: 2, date: '2024-01-10', payDate: '2024-02-01', positions: [{ account: 556, rate: 20, net: 1000 }] });
    });
    (exp.resources.accountingTypes as Array<Record<string, unknown>>).push({ id: '556', name: '' });
    exp.resources.checkAccounts.push({ id: '202' });
    const plan = planOf(exp);
    expect(count(plan, 'account_unresolved', 'account')).toBe(1);
    expect(count(plan, 'account_name_missing', 'account')).toBe(2); // the booking account without a name, the check account without a name
    expect(plan.accounts.find((account) => account.ref.id.startsWith('555'))?.name).toBe('Booking account 555');
    expect(plan.accounts.find((account) => account.ref.id === '202')?.name).toBe('Check account 202');
  });

  it('plans an account of a private or income tax type as an equity account with its kind (ADR-0040)', () => {
    const exp = small((b) => {
      b.accountingType(601, 'Entnahme', '9610', 'ACCOUNTING_TYPE_PERSONAL_DRAWINGS').accountingType(602, 'ESt', '9630', 'ACCOUNTING_TYPE_INCOME_TAX').accountingType(603, 'Normal', '6100', 'ACCOUNTING_TYPE_OFFICE');
      b.voucher({ id: 1, date: '2024-01-10', positions: [{ account: 601, rate: 0, net: 1000 }, { account: 602, rate: 0, net: 500 }, { account: 603, rate: 20, net: 100 }] });
      b.link({ object: 'Voucher', documentId: 1, transaction: 301, amount: 1620, date: '2024-03-10' });
    });
    const plan = planOf(exp);
    const of = (id: string) => plan.accounts.find((account) => account.ref.id === id);
    expect(of('601:expense')).toMatchObject({ accountKind: 'equity', privateKind: 'private' });
    expect(of('602:expense')).toMatchObject({ accountKind: 'equity', privateKind: 'income_tax' });
    expect(of('603:expense')).toMatchObject({ accountKind: 'expense' });
    expect(of('603:expense')?.privateKind).toBeUndefined();
    expect(count(plan, 'account_private', 'account')).toBe(1);
    expect(count(plan, 'account_income_tax', 'account')).toBe(1);
  });

  it('flags asset positions and imports the voucher as booked', () => {
    const exp = small((b) => b.voucher({ id: 1, date: '2024-01-10', payDate: '2024-02-01', positions: [{ account: 101, rate: 20, net: 1000 }] }));
    (exp.resources.voucherPositions[0] as Record<string, unknown>)['isAsset'] = '1';
    const plan = planOf(exp);
    expect(plan.receipts).toHaveLength(1);
    expect(count(plan, 'voucher_recurring', 'voucher')).toBe(0);
    expect(count(plan, 'position_asset', 'position')).toBe(1);
    // the flag stays on the receipt line, for the proposals of taken-over assets (ADR-0028 slice 4)
    expect(plan.receipts[0]?.lines.map((line) => line.asset)).toEqual([true]);
  });

  it('leaves a voucher without a file when the file cannot be used, with the reason', () => {
    const exp = small((b) => {
      for (const id of [1, 2, 3, 4]) b.voucher({ id, date: '2024-01-10', payDate: '2024-02-01', positions: [{ account: 101, rate: 20, net: 1000 }], file: pdf });
    });
    const checks = fileChecksOf(exp);
    checks.set('1', { ok: false, reason: 'file_empty' });
    checks.set('2', { ok: false, reason: 'file_too_large' });
    checks.set('3', { ok: false, reason: 'file_unreadable' });
    checks.delete('4');
    const plan = buildPlan(toExportData(exp), checks, OPTIONS);
    expect(plan.receipts.map((receipt) => receipt.fileName)).toEqual([null, null, null, null]);
    for (const reason of ['file_empty', 'file_too_large'] as const) expect(count(plan, reason, 'file'), reason).toBe(1);
    // a file that cannot be read, and one the reader never looked at
    expect(count(plan, 'file_unreadable', 'file')).toBe(2);
  });

  it('survives rows that are not records, and drops conflicting duplicates', () => {
    const exp = small((b) => b.voucher({ id: 1, date: '2024-01-10', payDate: '2024-02-01', positions: [{ account: 101, rate: 20, net: 1000 }] }));
    exp.resources.vouchers.push(null, 'text', 7, [], { objectName: 'Voucher' }, { id: '1', voucherDate: '2024-01-11T00:00:00+01:00' });
    exp.resources.voucherPositions.push(null, 'x', { voucher: null });
    exp.resources.transactionLog.push(null, { id: '1' });
    const plan = planOf(exp);
    expect(plan.receipts).toEqual([]);
    expect(count(plan, 'row_unreadable', 'voucher')).toBe(5);
    expect(count(plan, 'row_conflicting_duplicate', 'voucher')).toBe(2);
    expect(count(plan, 'row_unreadable', 'position')).toBe(2);
    expect(count(plan, 'position_parent_missing', 'position')).toBeGreaterThanOrEqual(1);
  });

  it('drops conflicting duplicate positions and reports the conflict on the document instead of doubling the line', () => {
    // Voucher with two positions: one clean, one duplicated with conflicting amounts (and header totals omitted so sums_mismatch cannot mask it).
    const exp = small((b) =>
      b
        .transaction(301, 201, '2024-02-01', { amount: -3600 })
        .voucher({
          id: 1,
          date: '2024-01-10',
          payDate: '2024-02-01',
          positions: [
            { account: 101, rate: 20, net: 1000 },
            { account: 101, rate: 20, net: 2000 },
          ],
          extra: { sumNet: null, sumTax: null, sumGross: null },
        })
        .link({ object: 'Voucher', documentId: 1, transaction: 301, amount: 3600, date: '2024-02-01' }),
    );
    const pos = exp.resources.voucherPositions[0] as Record<string, unknown>;
    exp.resources.voucherPositions.push({ ...pos, sumNet: '15.00', sumTax: '3.00', sumGross: '18.00' });

    const plan = planOf(exp);
    expect(plan.receipts).toEqual([]);
    expect(plan.entries).toEqual([]);
    expect(count(plan, 'row_conflicting_duplicate', 'position')).toBe(2);
    expect(count(plan, 'row_conflicting_duplicate', 'voucher')).toBe(1);
    expect(plan.exceptions).toEqual([expect.objectContaining({ sourceKind: 'voucher', sourceId: '1', reason: 'row_conflicting_duplicate' })]);

    // Identical duplicate position still merges and imports once.
    const identical = small((b) =>
      b
        .transaction(301, 201, '2024-02-01', { amount: -1200 })
        .voucher({ id: 2, date: '2024-01-10', payDate: '2024-02-01', positions: [{ account: 101, rate: 20, net: 1000 }] })
        .link({ object: 'Voucher', documentId: 2, transaction: 301, amount: 1200, date: '2024-02-01' }),
    );
    identical.resources.voucherPositions.push({ ...(identical.resources.voucherPositions[0] as Record<string, unknown>) });
    const mergedPlan = planOf(identical);
    expect(mergedPlan.receipts).toHaveLength(1);
    expect(mergedPlan.receipts[0]?.lines).toHaveLength(1);
    expect(count(mergedPlan, 'row_duplicate_merged', 'position')).toBe(1);

    // Conflicting duplicate invoice position is also reported on the invoice.
    const invExp = small((b) =>
      b.contact({ id: 33 }).invoice({
        id: 10,
        date: '2024-01-15',
        status: '200',
        positions: [{ rate: 20, net: 1000 }],
        extra: { sumNet: null, sumTax: null, sumGross: null },
      }),
    );
    const invPos = invExp.resources.invoicePositions[0] as Record<string, unknown>;
    invExp.resources.invoicePositions.push({ ...invPos, sumNet: '20.00', sumTax: '4.00', sumGross: '24.00' });
    const invPlan = planOf(invExp);
    expect(count(invPlan, 'row_conflicting_duplicate', 'position')).toBe(2);
    expect(count(invPlan, 'row_conflicting_duplicate', 'invoice')).toBe(1);
    expect(invPlan.exceptions).toEqual([expect.objectContaining({ sourceKind: 'invoice', sourceId: '10', reason: 'row_conflicting_duplicate' })]);
  });

  it('reports missing and unreadable resources; essential ones block applying the plan', () => {
    const exp = small((b) => b.voucher({ id: 1, date: '2024-01-10', payDate: '2024-02-01', positions: [{ account: 101, rate: 20, net: 1000 }] }));
    const plan = planOf(exp, {}, (data) => ({ ...data, missing: ['transactionLog'], unreadable: ['accountingTypes'] }));
    expect(plan.missingResources).toEqual(['transactionLog', 'accountingTypes']);
    expect(plan.blockingResources).toEqual(['transactionLog']);
    expect(count(plan, 'resource_missing', 'resource')).toBe(1);
    expect(count(plan, 'resource_unreadable', 'resource')).toBe(1);
    expect(ESSENTIAL_RESOURCES).not.toContain('accountingTypes');
  });

  it('closes no year when nothing was imported, and none from the cut-over on', () => {
    expect(planOf(small(() => undefined)).closeYears).toEqual([]);
    const exp = small((b) => b.voucher({ id: 1, date: '2026-03-01', positions: [{ account: 101, rate: 20, net: 1000 }] }));
    exp.resources.transactionLog.push({ id: '1', object: { id: '1', objectName: 'Voucher' }, checkAccountTransaction: { id: '301' }, amountPaid: -12, bookingDate: '2025-12-31T00:00:00+01:00' });
    const plan = planOf(exp);
    // a payment before the cut-over for a voucher after it: imported, but only the years before the cut-over close
    expect(plan.entries).toHaveLength(1);
    expect(plan.closeYears).toEqual([2025]);
  });

  it('knows a reason text for every code it can produce', () => {
    const everything = planOf(syntheticExport());
    for (const problem of everything.problems) expect(Object.keys(REASONS), problem.reason).toContain(problem.reason);
  });
});

describe('vouchers in a foreign currency (ADR-0041)', () => {
  const usd = { perEuro: 1.1 };

  it('closed year: the receipt keeps the amounts of the document, the entries the Euro amounts of the old system, no rate is stored', () => {
    const exp = small((b) => {
      b.voucher({ id: 1, date: '2024-01-10', currency: 'USD', foreignAmounts: usd, positions: [{ account: 101, rate: 0, net: 5000 }, { account: 101, rate: 0, net: 2000 }] });
      b.link({ object: 'Voucher', documentId: 1, transaction: 301, amount: 7000, date: '2024-02-01' });
    });
    const plan = planOf(exp);
    expect(count(plan, 'currency_foreign')).toBe(0);
    expect(count(plan, 'currency_foreign_closed', 'voucher')).toBe(1);
    const receipt = plan.receipts.find((candidate) => candidate.sourceId === '1');
    expect(receipt).toMatchObject({ currency: 'USD', netTotal: 7700, taxTotal: 0, grossTotal: 7700 });
    expect(receipt?.lines.map((line) => [line.net, line.tax])).toEqual([[5500, 0], [2200, 0]]);
    const entries = entriesOf(plan, '1');
    expect(entries).toHaveLength(1);
    // Euro: the bank account moves what the old system paid
    expect(entries[0]?.lines.map((line) => line.amount).sort((a, b) => a - b)).toEqual([-7000, 2000, 5000]);
  });

  it('skips what it cannot read: no amounts in the currency, a revenue voucher without them, a currency without an ISO code, totals that do not match', () => {
    const exp = small((b) => {
      b.voucher({ id: 1, date: '2024-01-10', currency: 'USD', positions: [{ account: 101, rate: 0, net: 1000 }], payDate: '2024-02-01' });
      b.voucher({ id: 2, date: '2024-01-10', currency: 'USD', direction: 'D', positions: [{ account: 102, rate: 0, net: 1000 }], payDate: '2024-02-01' });
      b.voucher({ id: 3, date: '2024-01-10', currency: 'Dollar', foreignAmounts: usd, positions: [{ account: 101, rate: 0, net: 1000 }], payDate: '2024-02-01' });
      b.voucher({ id: 4, date: '2024-01-10', currency: 'USD', foreignAmounts: usd, positions: [{ account: 101, rate: 0, net: 1000 }], payDate: '2024-02-01', extra: { sumGrossForeignCurrency: '99.00', sumNetForeignCurrency: '99.00' } });
    });
    const plan = planOf(exp);
    expect(count(plan, 'currency_foreign', 'voucher')).toBe(3);
    expect(count(plan, 'sums_mismatch', 'voucher')).toBe(1);
    expect(plan.receipts).toHaveLength(0);
  });

  it('closed year: a revenue voucher is planned as booked, with the Euro amounts in the entries and the amounts of the document in the receipt', () => {
    const exp = small((b) => {
      b.voucher({ id: 1, date: '2024-01-10', currency: 'USD', direction: 'D', foreignAmounts: usd, positions: [{ account: 102, rate: 0, net: 7000 }] });
      b.link({ object: 'Voucher', documentId: 1, transaction: 301, amount: 7000, date: '2024-02-01' });
    });
    const plan = planOf(exp);
    expect(count(plan, 'currency_foreign')).toBe(0);
    expect(count(plan, 'currency_foreign_closed', 'voucher')).toBe(1);
    const receipt = plan.receipts.find((candidate) => candidate.sourceId === '1');
    expect(receipt).toMatchObject({ currency: 'USD', kind: 'other', netTotal: 7700, grossTotal: 7700 });
    const entries = entriesOf(plan, '1');
    expect(entries).toHaveLength(1);
    expect(entries[0]?.lines.map((line) => line.amount).sort((a, b) => a - b)).toEqual([-7000, 7000]);
  });

  it('open year: a revenue voucher that would come in as an income receipt needs the choice like an expense voucher, and keeps its foreign amounts (ADR-0045 slice 4)', () => {
    const exp = small((b) => {
      b.voucher({ id: 1, date: '2026-03-10', currency: 'USD', direction: 'D', foreignAmounts: usd, positions: [{ account: 102, rate: 0, net: 5000 }] });
      b.link({ object: 'Voucher', documentId: 1, transaction: 301, amount: 5000, date: '2026-03-12' });
    });
    const missing = planOf(exp, { cutover: '2026-06-01', closedThroughYear: 2025 });
    expect(count(missing, 'currency_foreign')).toBe(0);
    expect(count(missing, 'currency_foreign_choice_missing')).toBe(1);
    expect(missing.exceptions.find((item) => item.sourceId === '1')?.reason).toBe('currency_foreign_choice_missing');
    expect(missing.openCandidates).toHaveLength(0);
    const plan = planOf(exp, { cutover: '2026-06-01', closedThroughYear: 2025, foreignCurrencyOpenYears: 'marie' });
    expect(count(plan, 'currency_foreign_choice_missing')).toBe(0);
    expect(plan.receipts).toHaveLength(0);
    expect(plan.openCandidates).toHaveLength(1);
    expect(plan.openCandidates[0]).toMatchObject({ direction: 'D', vatPaymentOnly: false, currency: 'USD', foreign: expect.objectContaining({ grossTotal: expect.any(Number) }) });
    expect(plan.exceptions.find((item) => item.sourceId === '1')?.reason).toBe('document_in_open_year');
  });

  it('open year: a revenue voucher in Euro waits for the mapping like an expense voucher', () => {
    const exp = small((b) => {
      b.voucher({ id: 1, date: '2026-03-10', direction: 'D', positions: [{ account: 102, rate: 20, net: 5000 }] });
      b.link({ object: 'Voucher', documentId: 1, transaction: 301, amount: 6000, date: '2026-03-12' });
    });
    const plan = planOf(exp, { cutover: '2026-06-01', closedThroughYear: 2025 });
    expect(plan.exceptions.find((item) => item.sourceId === '1')?.reason).toBe('document_in_open_year');
    expect(plan.openCandidates.map((candidate) => [candidate.sourceId, candidate.direction, candidate.vatPaymentOnly])).toEqual([['1', 'D', false]]);
    expect(plan.years.find((year) => year.year === 2026)?.documentsLater).toBe(1);
  });

  describe('in an open year', () => {
    const exp = () =>
      small((b) => {
        b.voucher({ id: 1, date: '2026-03-10', currency: 'USD', foreignAmounts: usd, positions: [{ account: 101, rate: 0, net: 5000 }] });
        b.link({ object: 'Voucher', documentId: 1, transaction: 301, amount: 5000, date: '2026-03-12' });
      });
    const OPEN = { cutover: '2026-06-01', closedThroughYear: 2025 };

    it('is not planned without the choice, said with its own reason', () => {
      const plan = planOf(exp(), OPEN);
      expect(count(plan, 'currency_foreign_choice_missing', 'voucher')).toBe(1);
      expect(plan.openCandidates).toHaveLength(0);
      expect(plan.foreignCurrencyOpenYears).toBeNull();
      expect(plan.exceptions.find((item) => item.sourceId === '1')?.reason).toBe('currency_foreign_choice_missing');
    });

    it('is a candidate with the amounts of the document and the rate the totals imply, with either choice', () => {
      for (const choice of ['as_booked', 'marie'] as const) {
        const plan = planOf(exp(), { ...OPEN, foreignCurrencyOpenYears: choice });
        expect(count(plan, 'currency_foreign_choice_missing')).toBe(0);
        const candidate = plan.openCandidates.find((item) => item.sourceId === '1');
        expect(candidate).toMatchObject({ currency: 'USD', netTotal: 5000, grossTotal: 5000 });
        expect(candidate?.foreign).toEqual({ netTotal: 5500, taxTotal: 0, grossTotal: 5500, lines: [{ net: 5500, tax: 0 }], impliedRate: '1.10000000', serviceDateFrom: null, serviceDateTo: null });
        expect(candidate?.payments.map((payment) => payment.amount)).toEqual([5000]);
      }
    });

    it('a voucher of a closed year does not need the choice', () => {
      const plan = planOf(exp(), { cutover: '2027-01-01', closedThroughYear: 2026 });
      expect(count(plan, 'currency_foreign_choice_missing')).toBe(0);
      expect(count(plan, 'currency_foreign_closed', 'voucher')).toBe(1);
    });
  });
});
