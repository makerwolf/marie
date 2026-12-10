/**
 * The documents that fall out of the import, one by one, and the decisions about them (ADR-0024, sections 4 and 5): the list after
 * `buildPlan` and after each mapping, the choices per reason, both decisions, decisions that no longer fit, determinism and what a
 * report may hold. A toy country stands in for a real one: this package knows none.
 */
import { samplePdf } from '@marie/files/testing';
import { describe, expect, it } from 'vitest';
import { accountCombinations, applyAccountMapping, buildAccountMappingTemplate, parseAccountMapping, type OpenYearCountry, type OpenYearTaxCode } from './account-mapping.js';
import { applyDecisions } from './decisions.js';
import { NO_REVIEW_INVOICE_PREFIXES, NO_REVIEW_INVOICE_REASONS, NO_REVIEW_PREFIXES, NO_REVIEW_REASONS, choicesFor, reviewOffered, undecidedExceptions, type ImportDecision, type PlanException } from './exceptions.js';
import type { ReasonCode } from './reasons.js';
import { applyInvoiceMapping, buildInvoiceMappingTemplate, invoiceCombinations, parseInvoiceMapping } from './invoice-mapping.js';
import { buildPlan, type ImportPlan } from './plan.js';
import { buildReport, formatReport } from './report.js';
import { BANK_IBAN, ExportBuilder, FIXTURE_SECRETS, fileChecksOf, openYearExport, toExportData, type SyntheticExport } from './testing.js';

const OPTIONS = { cutover: '2026-11-30', closedThroughYear: 2025, today: '2026-11-29' } as const;
const code = (key: string, over: Partial<OpenYearTaxCode> = {}): OpenYearTaxCode => ({ key, direction: 'both', rateBp: 2000, reverseCharge: false, inputDeductible: true, validFrom: '2026-01-01', validUntil: null, label: null, ...over });
const country: OpenYearCountry = {
  knowledgeFrom: '2026-01-01',
  knowledgeUntil: '2026-12-31',
  taxCodes: () => [code('XX:std'), code('XX:red', { rateBp: 1000 }), code('XX:zero', { rateBp: 0 }), code('XX:out', { direction: 'output' }), code('XX:outred', { direction: 'output', rateBp: 1000 }), code('XX:outzero', { direction: 'output', rateBp: 0 })],
  expenseCategories: () => [{ key: 'XX:office', label: null }],
  incomeCategories: () => [{ key: 'XX:sales', label: null }],
  rateDate: (input) => input.supplyDate ?? input.paymentDate,
};
const ONE = { rate: 20, net: 10000 };
const VOUCHER_ONE = { account: 101, rate: 20, net: 10000 };

/** The vouchers of `openYearExport` (see there for what each one is) and a handful of invoices and vouchers for the cases below. */
function exported(extend?: (b: ExportBuilder) => void): SyntheticExport {
  return openYearExport((b) => {
    b.contact({ id: 33 });
    // vouchers: out of scope by the cut-over date; in a foreign currency; a draft; no file
    b.voucher({ id: 7050, date: '2026-12-05', status: '100', positions: [VOUCHER_ONE], file: null });
    b.voucher({ id: 7051, date: '2026-05-05', status: '100', currency: 'USD', positions: [VOUCHER_ONE], file: null });
    b.voucher({ id: 7052, date: '2026-05-06', status: '50', positions: [VOUCHER_ONE], file: null });
    // invoices: 8001 unpaid and planned; 8002 has no number; 8003 is in a foreign currency; 8004 is a final invoice; 8005 a draft;
    // 8006 a cancellation invoice whose invoice is not in the export; 8007 is out of scope by the cut-over date; 8008 is cancelled by 8009
    b.invoice({ id: 8001, date: '2026-02-10', status: '200', number: 'RE-2026-0001', positions: [ONE] });
    b.invoice({ id: 8002, date: '2026-02-11', status: '200', number: null, positions: [ONE] });
    b.invoice({ id: 8003, date: '2026-02-12', status: '200', number: 'RE-2026-0003', positions: [ONE], extra: { currency: 'USD' } });
    b.invoice({ id: 8004, date: '2026-02-13', status: '200', number: 'RE-2026-0004', type: 'ER', positions: [ONE] });
    b.invoice({ id: 8005, date: '2026-02-14', status: '100', number: 'RE-2026-0005', positions: [ONE] });
    b.invoice({ id: 8006, date: '2026-02-15', status: '200', number: 'ST-2026-0006', type: 'SR', origin: 99, positions: [{ rate: 20, net: -10000 }] });
    b.invoice({ id: 8007, date: '2026-12-06', status: '200', number: 'RE-2026-0007', positions: [ONE] });
    b.invoice({ id: 8008, date: '2026-03-01', status: '200', number: 'RE-2026-0008', positions: [ONE] });
    b.invoice({ id: 8009, date: '2026-03-02', status: '200', number: 'ST-2026-0009', type: 'SR', origin: 8008, positions: [{ rate: 20, net: -10000 }] });
    extend?.(b);
  });
}

const baseOf = (data: SyntheticExport): ImportPlan => buildPlan(toExportData(data), fileChecksOf(data), OPTIONS);
const withBank = (plan: ImportPlan): ImportPlan => ({ ...plan, bankMapping: true, bankAccounts: [{ checkAccountId: '201', name: 'Mapped', iban: null, seamDate: '2026-11-01', startDate: '2026-01-01' }] });
const accountMapped = (plan: ImportPlan): ImportPlan => {
  const template = JSON.parse(JSON.stringify(buildAccountMappingTemplate(plan, country))) as { combinations: Array<Record<string, unknown>> };
  for (const row of template.combinations) {
    row['category'] = row['direction'] === 'income' ? 'XX:sales' : 'XX:office';
    row['taxCodeKey'] = row['ratePercent'] === 20 ? 'XX:std' : row['ratePercent'] === 10 ? 'XX:red' : 'XX:zero';
  }
  return applyAccountMapping(plan, parseAccountMapping(template, accountCombinations(plan, country), country, { until: plan.cutover, closedThroughYear: plan.closedThroughYear }), country);
};
const invoiceMapped = (plan: ImportPlan): ImportPlan => {
  const template = JSON.parse(JSON.stringify(buildInvoiceMappingTemplate(plan, country))) as { combinations: Array<Record<string, unknown>> };
  for (const row of template.combinations) {
    row['category'] = 'XX:sales';
    row['taxCodeKey'] = row['ratePercent'] === 20 ? 'XX:out' : row['ratePercent'] === 10 ? 'XX:outred' : 'XX:outzero';
  }
  return applyInvoiceMapping(plan, parseInvoiceMapping(template, invoiceCombinations(plan, country), country, { until: plan.cutover, closedThroughYear: plan.closedThroughYear }), country);
};

const data = exported();
const base = baseOf(data);
const accounts = accountMapped(withBank(base));
const full = invoiceMapped(accounts);

const keyOf = (exception: PlanException): string => `${exception.sourceKind === 'voucher' ? 'v' : 'i'}${exception.sourceId}`;
const reasons = (plan: ImportPlan): Record<string, string> => Object.fromEntries(plan.exceptions.map((exception) => [keyOf(exception), exception.reason]));
const find = (plan: ImportPlan, key: string): PlanException => plan.exceptions.find((exception) => keyOf(exception) === key) as PlanException;
const count = (plan: ImportPlan, reason: string, kind?: string): number => plan.problems.filter((problem) => problem.reason === reason && (kind === undefined || problem.kind === kind)).reduce((sum, problem) => sum + problem.count, 0);
const decide = (sourceKind: 'voucher' | 'invoice', sourceId: string, reason: ImportDecision['reason'], choice: ImportDecision['choice']): ImportDecision => ({ sourceKind, sourceId, reason, choice });

describe('the list after buildPlan', () => {
  it('has one entry for every voucher and invoice that is not imported, with the reason of today', () => {
    expect(reasons(base)).toEqual({
      v7001: 'document_in_open_year',
      v7002: 'document_in_open_year',
      v7003: 'document_in_open_year',
      v7004: 'document_in_open_year',
      v7005: 'document_in_open_year',
      v7006: 'document_in_open_year',
      v7007: 'document_in_open_year',
      v7008: 'document_in_open_year',
      v7009: 'document_in_open_year',
      v7010: 'document_in_open_year',
      v7011: 'document_in_open_year',
      v7012: 'document_open_at_boundary',
      v7013: 'document_in_open_year',
      v7014: 'document_in_open_year',
      v7015: 'document_in_open_year',
      v7051: 'currency_foreign',
      i8001: 'document_in_open_year',
      i8002: 'document_in_open_year',
      i8003: 'currency_foreign',
      i8004: 'document_in_open_year',
      i8005: 'document_draft',
      i8006: 'document_in_open_year',
      i8008: 'document_in_open_year',
      i8009: 'document_in_open_year',
    });
  });

  it('does not list what is out of scope by the cut-over date, nor what is imported', () => {
    const keys = base.exceptions.map(keyOf);
    expect(keys).not.toContain('v7050');
    expect(keys).not.toContain('i8007');
    expect(base.excluded.some((item) => item.reason === 'document_after_cutover')).toBe(true);
    // a voucher paid in a closed year is imported (and flagged where it is partly paid): not on the list
    const closed = baseOf(
      openYearExport((b) => {
        b.transaction(390, 201, '2025-06-05', { amount: -12000 });
        b.voucher({ id: 7060, date: '2025-06-01', positions: [VOUCHER_ONE], file: null });
        b.link({ object: 'Voucher', documentId: 7060, transaction: 390, amount: 12000, date: '2025-06-05' });
        b.voucher({ id: 7061, date: '2025-06-02', positions: [VOUCHER_ONE], file: null });
        b.link({ object: 'Voucher', documentId: 7061, transaction: 390, amount: 6000, date: '2025-06-05' });
        b.link({ object: 'Voucher', documentId: 7061, transaction: 301, amount: 6000, date: '2026-03-10' });
      }),
    );
    expect(closed.exceptions.map(keyOf)).not.toContain('v7060');
    expect(closed.exceptions.map(keyOf)).not.toContain('v7061');
    expect(closed.receipts.map((receipt) => receipt.sourceId)).toContain('7061');
  });

  it('says what a person needs to recognise a document', () => {
    expect(find(base, 'v7002')).toEqual({
      sourceKind: 'voucher',
      sourceId: '7002',
      reason: 'document_in_open_year',
      year: 2026,
      date: '2026-03-05',
      number: 'RN-7002',
      contactName: 'Zzyzx Papier',
      gross: 12000,
      currency: 'EUR',
      direction: 'expense',
      hasFile: true,
      template: null,
      choices: ['leave_out'],
      decision: null,
    });
    expect(find(base, 'v7011')).toMatchObject({ direction: 'income', gross: 24000 });
    expect(find(base, 'v7005')).toMatchObject({ gross: -6000 });
    expect(find(base, 'v7015')).toMatchObject({ hasFile: false });
    // the currency of the export is carried, also for a document that falls out because of it
    expect(find(base, 'v7051')).toMatchObject({ currency: 'USD' });
    expect(find(base, 'i8003')).toMatchObject({ currency: 'USD' });
    expect(find(base, 'i8001')).toMatchObject({ date: '2026-02-10', number: 'RE-2026-0001', contactName: 'Corge Kunde GmbH', gross: 12000, direction: 'income', hasFile: true, year: 2026 });
    expect(find(base, 'i8002').number).toBeNull();
  });

  it('keeps the counts and the totals as they were', () => {
    // the counts, not the list, say how many; the list adds none
    expect(count(base, 'document_draft', 'voucher')).toBe(0);
    expect(count(base, 'open_receipt_draft', 'voucher')).toBe(1);
    expect(count(base, 'document_after_cutover', 'voucher')).toBe(1);
    expect(count(base, 'document_after_cutover', 'invoice')).toBe(1);
  });

  it('is sorted by year, date, kind and id, and the same input gives the same plan', () => {
    const keys = base.exceptions.map((exception) => [exception.year, exception.date, exception.sourceKind, exception.sourceId] as const);
    const sorted = [...keys].sort((a, b) => (a[0] ?? 0) - (b[0] ?? 0) || String(a[1]).localeCompare(String(b[1])) || a[2].localeCompare(b[2]) || a[3].localeCompare(b[3], 'en', { numeric: true }));
    expect(keys).toEqual(sorted);
    expect(JSON.stringify(baseOf(exported()))).toBe(JSON.stringify(base));
  });
});

describe('the list after the account mapping', () => {
  it('drops the vouchers that are planned and gives the others their specific reason', () => {
    const planned = accounts.openReceipts.map((receipt) => `v${receipt.sourceId}`);
    for (const key of planned) expect(accounts.exceptions.map(keyOf)).not.toContain(key);
    expect(planned.length).toBeGreaterThan(0);
    expect(accounts.exceptions.filter((exception) => exception.sourceKind === 'voucher' && exception.direction === 'expense' && exception.reason === 'document_in_open_year')).toEqual([]);
    expect(reasons(accounts)).toMatchObject({
      v7003: 'open_receipt_part_payments',
      v7004: 'open_receipt_part_payments',
      v7005: 'open_receipt_negative',
      v7008: 'open_receipt_payment_unresolved',
      v7009: 'open_receipt_payment_unresolved',
      v7010: 'open_receipt_payment_opposite',
      v7012: 'open_document_before_knowledge_unpaid',
      v7014: 'open_receipt_zero_total',
      v7051: 'currency_foreign',
    });
  });

  it('has one entry per document and leaves the invoices as they were', () => {
    const keys = accounts.exceptions.map(keyOf);
    expect(new Set(keys).size).toBe(keys.length);
    expect(accounts.exceptions.filter((exception) => exception.sourceKind === 'invoice')).toEqual(base.exceptions.filter((exception) => exception.sourceKind === 'invoice'));
  });

  it('puts the reason of a whole year on each of its documents', () => {
    const narrow: OpenYearCountry = { ...country, knowledgeUntil: '2026-06-30' };
    const template = JSON.parse(JSON.stringify(buildAccountMappingTemplate(withBank(base), narrow))) as { combinations: Array<Record<string, unknown>> };
    const plan = applyAccountMapping(withBank(base), parseAccountMapping(template, accountCombinations(withBank(base), narrow), narrow, { until: base.cutover, closedThroughYear: 2025 }), narrow);
    expect(plan.openReceipts).toEqual([]);
    const outside = plan.exceptions.filter((exception) => exception.reason === 'open_year_outside_knowledge');
    expect(outside.length).toBeGreaterThan(5);
    expect(plan.exceptions.filter((exception) => exception.sourceKind === 'voucher' && exception.direction === 'expense' && exception.reason === 'document_in_open_year')).toEqual([]);
  });

  it('gives a voucher that the mapping marks as not an expense that reason', () => {
    const template = JSON.parse(JSON.stringify(buildAccountMappingTemplate(withBank(base), country))) as { combinations: Array<Record<string, unknown>> };
    for (const row of template.combinations) {
      row['target'] = 'not_an_expense';
      row['category'] = null;
      row['taxCodeKey'] = null;
    }
    const plan = applyAccountMapping(withBank(base), parseAccountMapping(template, accountCombinations(withBank(base), country), country, { until: base.cutover, closedThroughYear: 2025 }), country);
    expect(find(plan, 'v7006').reason).toBe('open_receipt_not_an_expense');
    expect(find(plan, 'v7006').choices).toEqual(['leave_out', 'as_receipt_for_review']);
  });
});

describe('the list after the invoice mapping', () => {
  it('drops the invoices that are planned, with a cancellation pair, and gives the others their specific reason', () => {
    expect(full.openInvoices.map((invoice) => invoice.sourceId).sort()).toEqual(['8001', '8008']);
    expect(reasons(full)).toMatchObject({
      i8002: 'open_invoice_number_missing',
      i8003: 'currency_foreign',
      i8004: 'open_invoice_advance_or_final',
      i8005: 'document_draft',
      i8006: 'open_invoice_cancellation_origin_unusable',
    });
    const keys = full.exceptions.map(keyOf);
    for (const gone of ['i8001', 'i8008', 'i8009']) expect(keys, gone).not.toContain(gone);
    expect(new Set(keys).size).toBe(keys.length);
  });

  it('leaves the vouchers as the account mapping had them', () => {
    expect(full.exceptions.filter((exception) => exception.sourceKind === 'voucher')).toEqual(accounts.exceptions.filter((exception) => exception.sourceKind === 'voucher'));
  });
});

describe('the choices', () => {
  const REVIEW_PAYMENT_REASONS = ['open_receipt_part_payments', 'open_receipt_payment_unresolved'];

  it('are leave_out and as_receipt_for_review for a voucher or an invoice, unless its reason is one that waits, is a payment or (invoice) a draft, a zero or negative total or a cancellation', () => {
    for (const exception of full.exceptions) {
      const review =
        exception.sourceKind === 'voucher'
          ? !NO_REVIEW_REASONS.has(exception.reason) && !NO_REVIEW_PREFIXES.some((prefix) => exception.reason.startsWith(prefix))
          : !NO_REVIEW_INVOICE_REASONS.has(exception.reason) && !NO_REVIEW_INVOICE_PREFIXES.some((prefix) => exception.reason.startsWith(prefix));
      expect(exception.choices, keyOf(exception)).toEqual(review ? ['leave_out', 'as_receipt_for_review'] : ['leave_out']);
    }
    for (const key of ['v7003', 'v7005', 'v7008', 'v7010', 'v7012', 'v7014', 'v7051', 'i8002', 'i8003', 'i8004']) expect(find(full, key).choices, key).toContain('as_receipt_for_review');
    // a draft and a cancellation invoice whose invoice is not usable offer the one choice only
    expect(find(full, 'i8005').choices).toEqual(['leave_out']);
    expect(find(full, 'i8006').choices).toEqual(['leave_out']);
  });

  it('are decided per reason for an invoice by one list, with the exclusions as constants', () => {
    for (const reason of ['document_draft', 'document_in_open_year', 'currency_foreign_choice_missing', 'row_conflicting_duplicate', 'open_invoice_zero_total', 'open_invoice_negative', 'open_invoice_cancelled', 'open_invoice_cancellation', 'open_invoice_cancellation_in_closed_year', 'open_invoice_cancellation_with_payments', 'open_invoice_cancellation_differs', 'open_invoice_cancellation_origin_unusable', 'open_invoice_cancellation_number_duplicate'] as ReasonCode[]) {
      expect(reviewOffered('invoice', reason), reason).toBe(false);
      expect(choicesFor('invoice', reason), reason).toEqual(['leave_out']);
    }
    for (const reason of ['open_invoice_advance_or_final', 'open_invoice_partly_paid_before_boundary', 'open_invoice_number_missing', 'open_invoice_number_duplicate', 'open_invoice_type_unsupported', 'open_invoice_payment_opposite', 'open_invoice_payment_unresolved', 'currency_foreign', 'sums_mismatch', 'open_year_outside_knowledge', 'document_without_positions'] as ReasonCode[]) {
      expect(choicesFor('invoice', reason), reason).toEqual(['leave_out', 'as_receipt_for_review']);
      // an invoice without a fallback (a negative gross total) offers no choice, whatever its reason
      expect(choicesFor('invoice', reason, false), reason).toEqual(['leave_out']);
    }
  });

  it('are decided per reason by one list: the reasons that wait, duplicates and payments to the tax office or private money offer leave_out only', () => {
    const excluded = ['document_in_open_year', 'currency_foreign_choice_missing', 'row_conflicting_duplicate', 'open_receipt_revenue_voucher', 'open_tax_office_mixed_lines', 'open_tax_office_payment_unusable', 'open_private_mixed_lines', 'open_split_not_an_expense', 'open_split_kinds_mixed', 'open_split_several_payments', 'open_split_unpaid', 'open_split_payment_not_bank', 'open_split_amount_differs', 'open_split_receipt_not_booked', 'open_private_payment_unusable', 'open_income_tax_payment_unusable'] as ReasonCode[];
    for (const reason of excluded) {
      expect(reviewOffered('voucher', reason), reason).toBe(false);
      expect(choicesFor('voucher', reason), reason).toEqual(['leave_out']);
    }
    for (const reason of ['open_receipt_negative', 'open_receipt_zero_total', 'open_receipt_payment_opposite', 'open_receipt_not_an_expense', 'open_year_outside_knowledge', 'currency_foreign', 'document_draft', 'document_direction_unknown', 'account_mapping_undecided', ...REVIEW_PAYMENT_REASONS] as ReasonCode[]) {
      expect(choicesFor('voucher', reason), reason).toEqual(['leave_out', 'as_receipt_for_review']);
    }
  });

  it('are the same before and after an account mapping, except for the reasons that wait', () => {
    for (const plan of [base, withBank(base)]) {
      for (const exception of plan.exceptions) {
        const review = exception.reason !== 'document_in_open_year' && exception.reason !== 'document_draft';
        expect(exception.choices, keyOf(exception)).toEqual(review ? ['leave_out', 'as_receipt_for_review'] : ['leave_out']);
      }
    }
    expect(find(base, 'v7051').choices).toContain('as_receipt_for_review');
    expect(find(base, 'v7002').choices).toEqual(['leave_out']);
  });

  it('survive the account mapping under the same rule: a reason that the mapping gives a held voucher still offers the choice, also with no target for its line', () => {
    // 7060 is held for its payments and is the only voucher with this combination (account 103 at 13 %): held vouchers are not among the
    // combinations the mapping answers, so the mapping has no target for its line: the strict path cannot plan it, the lenient one can.
    const lonely = exported((b) => {
      b.voucher({ id: 7060, date: '2026-05-02', positions: [{ account: 103, rate: 13, net: 1000 }], file: samplePdf('o7060') });
      b.link({ object: 'Voucher', documentId: 7060, transaction: 303, amount: 600, date: '2026-05-04' });
      b.link({ object: 'Voucher', documentId: 7060, transaction: 302, amount: 600, date: '2026-05-05' });
    });
    const mapped = accountMapped(withBank(baseOf(lonely)));
    const reason = find(mapped, 'v7060').reason;
    expect(REVIEW_PAYMENT_REASONS).toContain(reason);
    expect(find(mapped, 'v7060').choices).toEqual(['leave_out', 'as_receipt_for_review']);
    const result = applyDecisions(mapped, [decide('voucher', '7060', reason, 'as_receipt_for_review')], country);
    expect(result).toMatchObject({ stale: 0, unknown: 0 });
    expect(result.plan.openReceipts.some((receipt) => receipt.sourceId === '7060')).toBe(false);
    expect(result.plan.draftVouchers.find((draft) => draft.sourceId === '7060')).toMatchObject({ grossTotal: 1130, lines: [{ accountingTypeId: '103', rateBp: 1300 }] });
    // what is offered is what works
    for (const exception of mapped.exceptions) {
      if (!exception.choices.includes('as_receipt_for_review')) continue;
      expect(applyDecisions(mapped, [decide('voucher', exception.sourceId, exception.reason, 'as_receipt_for_review')], country).stale, keyOf(exception)).toBe(0);
    }
  });
});

describe('the receipt in review that a decision brings in without the strict path', () => {
  it('holds a lenient fallback for every voucher and every invoice of the list, an invoice one as an income receipt of its own kind', () => {
    // an invoice with a negative gross total (a credit, a cancellation invoice) has none
    const listed = (kind: string): string[] => base.exceptions.filter((exception) => exception.sourceKind === kind && (kind === 'voucher' || exception.gross === null || exception.gross >= 0)).map((exception) => exception.sourceId);
    expect(base.reviewFallbacks.filter((fallback) => fallback.fromInvoice !== true).map((fallback) => fallback.sourceId).sort()).toEqual([...listed('voucher')].sort());
    expect(base.reviewFallbacks.filter((fallback) => fallback.fromInvoice === true).map((fallback) => fallback.sourceId).sort()).toEqual([...listed('invoice')].sort());
    expect(full.reviewFallbacks).toEqual(base.reviewFallbacks);
    // an income voucher carries its direction, an expense voucher does not
    expect(base.reviewFallbacks.find((fallback) => fallback.sourceId === '7011')).toMatchObject({ direction: 'income' });
    expect(base.reviewFallbacks.find((fallback) => fallback.sourceId === '7002')?.direction).toBeUndefined();
  });

  it('gives the original file of a voucher to its fallback, as a draft would have it, and none to a template voucher', () => {
    expect(base.reviewFallbacks.find((fallback) => fallback.sourceId === '7002')?.fileName).toBe(base.openCandidates.find((candidate) => candidate.sourceId === '7002')?.fileName);
    expect(base.reviewFallbacks.find((fallback) => fallback.sourceId === '7002')?.fileName).not.toBeNull();
    expect(base.reviewFallbacks.find((fallback) => fallback.sourceId === '7015')?.fileName).toBeNull();
  });

  it('plans a voucher that is negative, with no payment taken over, as a draft of the plan and flags it', () => {
    const { plan, stale } = applyDecisions(full, [decide('voucher', '7005', 'open_receipt_negative', 'as_receipt_for_review')], country);
    expect(stale).toBe(0);
    expect(plan.openReceipts).toEqual(full.openReceipts);
    expect(plan.draftVouchers).toHaveLength(full.draftVouchers.length + 1);
    expect(plan.draftVouchers.find((draft) => draft.sourceId === '7005')).toMatchObject({ grossTotal: -6000 });
    expect(find(plan, 'v7005')).toMatchObject({ decision: 'as_receipt_for_review', reason: 'open_receipt_negative' });
    expect(count(plan, 'open_receipt_by_decision', 'voucher')).toBe(1);
    // the year says one less is left, and is not counted as unpaid
    const [yearBefore, yearAfter] = [full, plan].map((candidate) => candidate.openYearPlans.find((year) => year.year === 2026));
    expect(yearAfter?.unpaid).toBe(yearBefore?.unpaid);
    expect(yearAfter?.notPlanned['open_receipt_negative'] ?? 0).toBe((yearBefore?.notPlanned['open_receipt_negative'] ?? 0) - 1);
  });

  it('plans an income voucher with its direction, and a foreign-currency voucher of a closed year too', () => {
    // a revenue voucher with a negative total is held (not planned as an income receipt): it is on the list and comes in as an income receipt in review
    const withIncome = accountMapped(
      withBank(
        baseOf(
          exported((b) => {
            b.voucher({ id: 7070, date: '2026-06-26', direction: 'D', status: '100', positions: [{ account: 102, rate: 20, net: -5000 }], file: samplePdf('o7070') });
          }),
        ),
      ),
    );
    const income = find(withIncome, 'v7070');
    expect(income.choices).toContain('as_receipt_for_review');
    const { plan, stale } = applyDecisions(withIncome, [decide('voucher', '7070', income.reason, 'as_receipt_for_review'), decide('voucher', '7051', 'currency_foreign', 'as_receipt_for_review')], country);
    expect(stale).toBe(0);
    expect(plan.draftVouchers.find((draft) => draft.sourceId === '7070')).toMatchObject({ direction: 'income', grossTotal: -6000 });
    expect(plan.draftVouchers.find((draft) => draft.sourceId === '7051')).toMatchObject({ currency: 'USD' });
    expect(plan.draftVouchers.find((draft) => draft.sourceId === '7051')?.direction).toBeUndefined();
  });

  it('is stale when the plan has no fallback for the voucher, and does not count a reason that is not in the year twice', () => {
    const noFallback: ImportPlan = { ...full, reviewFallbacks: [] };
    expect(applyDecisions(noFallback, [decide('voucher', '7005', 'open_receipt_negative', 'as_receipt_for_review')], country)).toMatchObject({ stale: 1, unknown: 0 });
    // a voucher that is no candidate of an open year (a closed year's foreign voucher): no year plan to count in, and nothing goes below zero
    const { plan } = applyDecisions(full, [decide('voucher', '7051', 'currency_foreign', 'as_receipt_for_review')], country);
    for (const year of plan.openYearPlans) for (const left of Object.values(year.notPlanned)) expect(left).toBeGreaterThan(0);
  });

  it('is the same plan for the same input, and applying twice adds nothing twice', () => {
    const decisions = [decide('voucher', '7005', 'open_receipt_negative', 'as_receipt_for_review'), decide('voucher', '7014', 'open_receipt_zero_total', 'as_receipt_for_review')];
    const once = applyDecisions(full, decisions, country);
    expect(JSON.stringify(applyDecisions(full, decisions, country).plan)).toBe(JSON.stringify(once.plan));
    const twice = applyDecisions(once.plan, decisions, country);
    expect(twice.plan.draftVouchers).toHaveLength(once.plan.draftVouchers.length);
    expect(count(twice.plan, 'open_receipt_by_decision', 'voucher')).toBe(2);
  });
});

describe('applyDecisions', () => {
  it('marks a document as left out and changes nothing else', () => {
    const { plan, stale, unknown } = applyDecisions(full, [decide('voucher', '7005', 'open_receipt_negative', 'leave_out'), decide('invoice', '8002', 'open_invoice_number_missing', 'leave_out')], country);
    expect([stale, unknown]).toEqual([0, 0]);
    expect(find(plan, 'v7005').decision).toBe('leave_out');
    expect(find(plan, 'i8002').decision).toBe('leave_out');
    expect(plan.exceptions.filter((exception) => exception.decision !== null)).toHaveLength(2);
    expect({ ...plan, exceptions: [] }).toEqual({ ...full, exceptions: [] });
    expect(undecidedExceptions(plan)).toBe(undecidedExceptions(full) - 2);
  });

  it('plans a voucher as a receipt for review, with no payments and the flag, and keeps it on the list', () => {
    const before = full.openReceipts.length;
    const { plan, stale } = applyDecisions(full, [decide('voucher', '7004', 'open_receipt_part_payments', 'as_receipt_for_review')], country);
    expect(stale).toBe(0);
    expect(plan.openReceipts).toHaveLength(before + 1);
    const receipt = plan.openReceipts.find((candidate) => candidate.sourceId === '7004');
    expect(receipt).toMatchObject({ state: 'unpaid', payments: [], byDecision: true, planYear: 2026, grossTotal: 12000, relatesTo: '2026-05-01' });
    expect(receipt?.lines).toEqual([{ description: 'Bürobedarf Marke Foo', categoryKey: 'XX:office', taxCodeKey: 'XX:std', net: 10000, tax: 2000, rateBp: 2000 }]);
    expect(plan.openReceipts.filter((candidate) => candidate.byDecision)).toHaveLength(1);
    expect(find(plan, 'v7004')).toMatchObject({ decision: 'as_receipt_for_review', reason: 'open_receipt_part_payments' });
    expect(count(plan, 'open_receipt_by_decision', 'voucher')).toBe(1);
    // the hold stays a fact; the year says one more receipt is planned and one less is left
    expect(count(plan, 'open_receipt_part_payments')).toBe(count(full, 'open_receipt_part_payments'));
    const [yearBefore, yearAfter] = [full, plan].map((candidate) => candidate.openYearPlans.find((year) => year.year === 2026));
    expect(yearAfter?.unpaid).toBe((yearBefore?.unpaid ?? 0) + 1);
    expect(yearAfter?.notPlanned['open_receipt_part_payments']).toBe((yearBefore?.notPlanned['open_receipt_part_payments'] ?? 0) - 1);
  });

  it('plans a voucher whose payment cannot be used, too, and sorts the receipts like the candidates', () => {
    const { plan } = applyDecisions(
      full,
      [decide('voucher', '7009', 'open_receipt_payment_unresolved', 'as_receipt_for_review'), decide('voucher', '7003', 'open_receipt_part_payments', 'as_receipt_for_review')],
      country,
    );
    const order = plan.openReceipts.map((receipt) => receipt.sourceId);
    expect(order).toEqual(plan.openCandidates.map((candidate) => candidate.sourceId).filter((id) => order.includes(id)));
    expect(order).toEqual(expect.arrayContaining(['7003', '7009']));
    const reversed = applyDecisions(full, [decide('voucher', '7003', 'open_receipt_part_payments', 'as_receipt_for_review'), decide('voucher', '7009', 'open_receipt_payment_unresolved', 'as_receipt_for_review')], country);
    expect(JSON.stringify(reversed.plan)).toBe(JSON.stringify(plan));
  });

  it('counts a decision as stale when the reason differs or the choice is not offered, and as unknown when the document is not listed', () => {
    const decisions = [
      decide('voucher', '7005', 'open_receipt_part_payments', 'leave_out'), // another reason
      decide('invoice', '8005', 'document_draft', 'as_receipt_for_review'), // a draft invoice is no receipt
      decide('voucher', '7001', 'document_in_open_year', 'leave_out'), // planned, no longer listed
      decide('voucher', '7050', 'document_after_cutover', 'leave_out'), // out of scope, never listed
      decide('invoice', '8999', 'document_draft', 'leave_out'),
    ];
    const { plan, stale, unknown } = applyDecisions(full, decisions, country);
    expect([stale, unknown]).toEqual([2, 3]);
    expect(plan.exceptions.every((exception) => exception.decision === null)).toBe(true);
    expect(plan.openReceipts).toEqual(full.openReceipts);
    expect(plan.draftVouchers).toEqual(full.draftVouchers);
    // a reason that waits does not offer the choice (7002 is on the list before the mapping)
    expect(applyDecisions(base, [decide('voucher', '7002', 'document_in_open_year', 'as_receipt_for_review')], country)).toMatchObject({ stale: 1, unknown: 0 });
  });

  it('falls back to the lenient receipt where the strict one cannot be planned, and is stale only without a fallback', () => {
    // the country knows nothing of the voucher's date, or the mapping has no target for it: the strict receipt of a held voucher is not possible, the lenient one is
    const narrow: OpenYearCountry = { ...country, knowledgeFrom: '2026-04-01' };
    const held = decide('voucher', '7003', 'open_receipt_part_payments', 'as_receipt_for_review');
    const viaNarrow = applyDecisions(full, [held], narrow);
    expect(viaNarrow.stale).toBe(0);
    expect(viaNarrow.plan.openReceipts).toEqual(full.openReceipts);
    expect(viaNarrow.plan.draftVouchers.map((draft) => draft.sourceId)).toContain('7003');
    const noTargets: ImportPlan = { ...full, accountTargets: {} };
    expect(applyDecisions(noTargets, [held], country)).toMatchObject({ stale: 0 });
    // the strict path is taken where it works
    expect(applyDecisions(full, [held], country).plan.openReceipts.some((receipt) => receipt.sourceId === '7003' && receipt.byDecision)).toBe(true);
    // without a fallback, nothing to bring in
    expect(applyDecisions({ ...noTargets, reviewFallbacks: [] }, [held], country)).toMatchObject({ stale: 1, unknown: 0 });
    // before an account mapping a voucher of a reason that waits is still on the list and does not offer the choice
    const early = applyDecisions(withBank(base), [decide('voucher', '7003', 'document_in_open_year', 'as_receipt_for_review')], country);
    expect(early).toMatchObject({ stale: 1, unknown: 0 });
  });

  it('is the same plan for the same input, and applying twice adds nothing twice', () => {
    const decisions = [decide('voucher', '7004', 'open_receipt_part_payments', 'as_receipt_for_review'), decide('voucher', '7005', 'open_receipt_negative', 'leave_out')];
    const once = applyDecisions(full, decisions, country);
    expect(JSON.stringify(applyDecisions(full, decisions, country).plan)).toBe(JSON.stringify(once.plan));
    const twice = applyDecisions(once.plan, decisions, country);
    expect(JSON.stringify(twice.plan)).toBe(JSON.stringify(once.plan));
  });

  it('says undecided for every document on the list until it has a decision', () => {
    expect(undecidedExceptions(full)).toBe(full.exceptions.length);
    const all = full.exceptions.map((exception) => decide(exception.sourceKind, exception.sourceId, exception.reason, 'leave_out'));
    const { plan, stale, unknown } = applyDecisions(full, all, country);
    expect([stale, unknown, undecidedExceptions(plan)]).toEqual([0, 0, 0]);
  });
});

describe('an issued invoice that falls out, brought in as an income receipt for review', () => {
  const exportWith = (extend: (b: ExportBuilder) => void): ImportPlan => invoiceMapped(accountMapped(withBank(baseOf(exported(extend)))));

  it('is read like a draft voucher: number, customer, dates, totals and lines as far as they read, as income, from the invoice mapping, flagged as from an invoice', () => {
    const fallback = full.reviewFallbacks.find((candidate) => candidate.fromInvoice === true && candidate.sourceId === '8004');
    expect(fallback).toMatchObject({
      fromInvoice: true,
      direction: 'income',
      kind: 'other',
      supplierName: 'Corge Kunde GmbH',
      supplierVatId: null,
      iban: null,
      documentNumber: 'RE-2026-0004',
      issueDate: '2026-02-13',
      dueDate: '2026-02-27',
      currency: 'EUR',
      netTotal: 10000,
      taxTotal: 2000,
      grossTotal: 12000,
    });
    expect(fallback?.lines).toEqual([expect.objectContaining({ net: 10000, tax: 2000, rateBp: 2000, accountingTypeId: null, asset: false, invoiceKey: expect.any(String) })]);
    // the PDF of the invoice, as an invoice of the export has it
    expect(fallback?.fileName).toBe('invoice-8004.pdf');
    // the confirmed targets of the invoice mapping are there to look the combination up; without that mapping there are none
    expect(Object.keys(full.invoiceTargets ?? {})).toContain(fallback?.lines[0]?.invoiceKey);
    expect(accounts.invoiceTargets).toBeUndefined();
  });

  it('keeps the document in a foreign currency with its totals null where the export has no amounts of the document, and has no positions that do not read as a whole', () => {
    const usd = full.reviewFallbacks.find((candidate) => candidate.fromInvoice === true && candidate.sourceId === '8003');
    expect(usd).toMatchObject({ currency: 'USD', netTotal: null, taxTotal: null, grossTotal: null, lines: [] });
    const plan = exportWith((b) => {
      b.invoice({ id: 8040, date: '2026-04-01', status: '200', number: 'RE-2026-0040', positions: [ONE], extra: { currency: 'USD', sumNetForeignCurrency: '100.00', sumTaxForeignCurrency: '20.00', sumGrossForeignCurrency: '120.00' } });
    });
    expect(plan.reviewFallbacks.find((candidate) => candidate.fromInvoice === true && candidate.sourceId === '8040')).toMatchObject({ currency: 'USD', netTotal: 10000, taxTotal: 2000, grossTotal: 12000, lines: [] });
    const unreadable = exportWith((b) => {
      b.invoice({ id: 8041, date: '2026-04-02', status: '200', number: 'RE-2026-0041', positions: [ONE], extra: { sumGross: 'garbage', invoiceDate: 'not a date' } });
    });
    const found = unreadable.reviewFallbacks.find((candidate) => candidate.fromInvoice === true && candidate.sourceId === '8041');
    expect(found).toMatchObject({ issueDate: null, grossTotal: expect.anything() });
  });

  it('is not offered for a negative gross total (no fallback), nor for a draft, a zero or negative invoice or a cancellation', () => {
    const plan = exportWith((b) => {
      b.invoice({ id: 8050, date: '2026-04-03', status: '200', number: 'RE-2026-0050', positions: [{ rate: 20, net: -10000 }] });
      b.invoice({ id: 8051, date: '2026-04-04', status: '200', number: 'RE-2026-0051', type: 'ER', positions: [{ rate: 20, net: -5000 }] });
    });
    // 8050 is held as negative, 8051 (a final invoice) has no fallback because of its sign: its reason would offer the choice otherwise
    expect(find(plan, 'i8050').choices).toEqual(['leave_out']);
    expect(find(plan, 'i8051').reason).toBe('open_invoice_advance_or_final');
    expect(find(plan, 'i8051').choices).toEqual(['leave_out']);
    expect(plan.reviewFallbacks.some((candidate) => candidate.fromInvoice === true && ['8050', '8051'].includes(candidate.sourceId))).toBe(false);
    // the same holds after the invoice mapping changed the reason of the invoice
    expect(applyDecisions(plan, [decide('invoice', '8051', 'open_invoice_advance_or_final', 'as_receipt_for_review')], country)).toMatchObject({ stale: 1, unknown: 0 });
  });

  it('is planned as an income receipt draft, not as an invoice, and a voucher and an invoice of the same id do not meet', () => {
    const plan = exportWith((b) => b.voucher({ id: 8004, date: '2026-05-05', status: '100', positions: [{ account: 101, rate: 20, net: -5000 }], file: null }));
    const voucher = find(plan, 'v8004');
    const { plan: decided, stale } = applyDecisions(plan, [decide('invoice', '8004', 'open_invoice_advance_or_final', 'as_receipt_for_review'), decide('voucher', '8004', voucher.reason, 'leave_out')], country);
    expect(stale).toBe(0);
    expect(decided.openInvoices).toEqual(plan.openInvoices);
    const made = decided.draftVouchers.filter((draft) => draft.sourceId === '8004');
    expect(made).toHaveLength(1);
    expect(made[0]).toMatchObject({ fromInvoice: true, direction: 'income', documentNumber: 'RE-2026-0004' });
    expect(find(decided, 'i8004')).toMatchObject({ decision: 'as_receipt_for_review', reason: 'open_invoice_advance_or_final' });
    expect(count(decided, 'open_invoice_by_decision', 'invoice')).toBe(1);
    expect(count(decided, 'open_receipt_by_decision')).toBe(0);
    // the year of the invoices says one less is not planned for that reason
    const [before, after] = [plan, decided].map((candidate) => candidate.openInvoiceYearPlans.find((year) => year.year === 2026)?.notPlanned['open_invoice_advance_or_final'] ?? 0) as [number, number];
    expect(after).toBe(before - 1);
    // applied again over its own result: nothing twice
    const again = applyDecisions(decided, [decide('invoice', '8004', 'open_invoice_advance_or_final', 'as_receipt_for_review')], country);
    expect(again.plan.draftVouchers).toHaveLength(decided.draftVouchers.length);
    expect(count(again.plan, 'open_invoice_by_decision', 'invoice')).toBe(1);
  });

  it('survives the invoice mapping: the choice stays for an invoice whose reason the mapping refines, and the exclusions stay out', () => {
    for (const exception of full.exceptions.filter((candidate) => candidate.sourceKind === 'invoice')) {
      const result = applyDecisions(full, [decide('invoice', exception.sourceId, exception.reason, 'as_receipt_for_review')], country);
      expect(result.stale, keyOf(exception)).toBe(exception.choices.includes('as_receipt_for_review') ? 0 : 1);
    }
  });
});

describe('what a report may hold', () => {
  it('names none of the values of the list and has no list', () => {
    const { plan } = applyDecisions(full, [decide('voucher', '7004', 'open_receipt_part_payments', 'as_receipt_for_review'), decide('voucher', '7005', 'open_receipt_negative', 'leave_out'), decide('voucher', '7014', 'open_receipt_zero_total', 'as_receipt_for_review')], country);
    expect(plan.exceptions.length).toBeGreaterThan(10);
    expect(plan.reviewFallbacks.length).toBeGreaterThan(5);
    const report = buildReport(plan, 'dry_run');
    const visible = `${JSON.stringify(report)}\n${formatReport(report)}`;
    expect(visible).not.toContain('exceptions');
    const distinctive = [...FIXTURE_SECRETS, 'Plover Girokonto', BANK_IBAN, 'RN-7004', 'RN-7005', 'RE-2026-0003', 'ST-2026-0006', 'Corge Kunde GmbH'];
    for (const secret of distinctive) expect(visible, secret).not.toContain(secret);
    // the count of the reason that a decision adds is there, as a count
    expect(report.problems.find((problem) => problem.reason === 'open_receipt_by_decision')).toMatchObject({ kind: 'voucher', count: 2 });
    expect(visible).not.toContain('reviewFallbacks');
  });

  it('names none of the values of an invoice that was brought in, and counts it', () => {
    const { plan } = applyDecisions(full, [decide('invoice', '8004', 'open_invoice_advance_or_final', 'as_receipt_for_review'), decide('invoice', '8002', 'open_invoice_number_missing', 'as_receipt_for_review')], country);
    const report = buildReport(plan, 'dry_run');
    const visible = `${JSON.stringify(report)}\n${formatReport(report)}`;
    for (const secret of [...FIXTURE_SECRETS, 'RE-2026-0004', 'Corge Kunde GmbH', 'invoice-8004.pdf', 'fromInvoice', 'invoiceTargets']) expect(visible, secret).not.toContain(secret);
    expect(report.problems.find((problem) => problem.reason === 'open_invoice_by_decision')).toMatchObject({ kind: 'invoice', count: 2 });
  });
});
