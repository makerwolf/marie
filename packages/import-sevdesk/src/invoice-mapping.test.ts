/**
 * The plan for the issued invoices of open years (ADR-0022, section 3, part 1): the candidates, the template of the invoice
 * mapping and its strict reading, each state and each reason on single-rule exports, the contacts, the numbers, the knowledge range
 * of the country, the report and the totals. A toy country stands in for a real one: this package knows none.
 */
import { describe, expect, it } from 'vitest';
import { applyAccountMapping, accountCombinations, parseAccountMapping, type OpenYearCountry, type OpenYearTaxCode } from './account-mapping.js';
import {
  InvoiceMappingError,
  applyInvoiceMapping,
  buildInvoiceMappingTemplate,
  invoiceCombinationKey,
  invoiceCombinations,
  parseInvoiceMapping,
  type InvoiceMapping,
  type InvoiceMappingFile,
} from './invoice-mapping.js';
import { parseInvoiceNumber, summarizeNumbers, withPlannedNumbers } from './open-invoices.js';
import { buildPlan, type ImportPlan, type PlanOptions } from './plan.js';
import { buildReport, formatReport } from './report.js';
import { buildTotals, totalsRowCount, totalsToCsv, totalsToJson } from './totals.js';
import { samplePdf } from '@marie/files/testing';
import { BANK_IBAN, ExportBuilder, FIXTURE_SECRETS, fileChecksOf, openYearExport, toExportData, type SyntheticExport } from './testing.js';

const OPTIONS: PlanOptions = { cutover: '2026-11-30', closedThroughYear: 2025, today: '2026-11-29' };

const code = (key: string, over: Partial<OpenYearTaxCode> = {}): OpenYearTaxCode => ({ key, direction: 'output', rateBp: 2000, reverseCharge: false, inputDeductible: true, validFrom: '2026-01-01', validUntil: null, label: null, ...over });
/** A country that is not any real one: it answers for 2026 (and for 2027 with `until`). */
function toy(over: { from?: string; until?: string } = {}): OpenYearCountry {
  const codes = [
    code('XX:out'),
    code('XX:outred', { rateBp: 1000 }),
    code('XX:outzero', { rateBp: 0 }),
    code('XX:both', { direction: 'both' }),
    code('XX:in', { direction: 'input' }),
    code('XX:norate', { rateBp: null }),
    code('XX:rc', { reverseCharge: true }),
    code('XX:late', { validFrom: '2026-06-01' }),
    code('XX:early', { validUntil: '2026-03-31' }),
  ];
  return {
    knowledgeFrom: over.from ?? '2026-01-01',
    knowledgeUntil: over.until ?? '2026-12-31',
    taxCodes: (on) => codes.filter((c) => c.validFrom <= on && (c.validUntil === null || on <= c.validUntil)),
    expenseCategories: () => [{ key: 'XX:office', label: 'Office' }],
    incomeCategories: () => [
      { key: 'XX:sales', label: 'Sales' },
      { key: 'XX:other', label: 'Other income' },
    ],
    rateDate: (input) => input.supplyDate ?? input.paymentDate,
  };
}

const planOf = (exported: SyntheticExport, options: Partial<PlanOptions> = {}): ImportPlan => buildPlan(toExportData(exported), fileChecksOf(exported), { ...OPTIONS, ...options });
const withBank = (plan: ImportPlan, ids: readonly string[] = ['201']): ImportPlan => ({
  ...plan,
  bankMapping: true,
  bankAccounts: ids.map((checkAccountId) => ({ checkAccountId, name: 'Mapped', iban: null, seamDate: '2026-11-01', startDate: '2026-01-01' })),
});
const count = (plan: ImportPlan, reason: string, kind?: string): number =>
  plan.problems.filter((problem) => problem.reason === reason && (kind === undefined || problem.kind === kind)).reduce((sum, problem) => sum + problem.count, 0);

type Row = Record<string, unknown>;
type Filled = Omit<InvoiceMappingFile, 'combinations'> & { combinations: Row[] };
const codeOfRate = (rate: unknown): string => (rate === 20 ? 'XX:out' : rate === 10 ? 'XX:outred' : 'XX:outzero');
/** The template as a plain object, every combination decided by `decide` (default: sales, the output code of the rate). */
function filled(plan: ImportPlan, country: OpenYearCountry, decide?: (row: Row) => void): Filled {
  const template = JSON.parse(JSON.stringify(buildInvoiceMappingTemplate(plan, country))) as Filled;
  for (const row of template.combinations) {
    row['category'] = 'XX:sales';
    row['taxCodeKey'] = codeOfRate(row['ratePercent']);
    decide?.(row);
  }
  return template;
}
const apply = (plan: ImportPlan, country: OpenYearCountry, file: unknown): ImportPlan => {
  const mapping = parseInvoiceMapping(file, invoiceCombinations(plan, country), country, { until: plan.cutover, closedThroughYear: plan.closedThroughYear });
  return applyInvoiceMapping(plan, mapping, country);
};
const refusal = (plan: ImportPlan, country: OpenYearCountry, file: unknown, options: { until?: string; closedThroughYear?: number | null } = {}): Record<string, number> => {
  try {
    parseInvoiceMapping(file, invoiceCombinations(plan, country), country, { until: options.until ?? plan.cutover, closedThroughYear: options.closedThroughYear === undefined ? plan.closedThroughYear : options.closedThroughYear });
  } catch (error) {
    expect(error).toBeInstanceOf(InvoiceMappingError);
    return Object.fromEntries((error as InvoiceMappingError).problems.map((problem) => [problem.code, problem.count]));
  }
  throw new Error('the mapping was not refused');
};

const ONE = { rate: 20, net: 10000 };

/** An export with one open year (2026) and the bank account 201; `build` adds the invoices. Transactions 401 to 409 are money in on 201, 410 on 202. */
function single(build: (b: ExportBuilder) => void, options: Partial<PlanOptions> = {}): ImportPlan {
  const b = new ExportBuilder();
  b.accountingType(101, 'Zzyzx Papier', '6000').checkAccount(201, 'Fixture Bank Alpha').checkAccount(202, 'Fixture Cash Desk');
  for (let id = 401; id <= 409; id += 1) b.transaction(id, 201, '2026-03-10', { amount: 12000 });
  b.transaction(410, 202, '2026-03-10', { amount: 12000 }).transaction(411, 201, '2026-12-10', { amount: 12000 });
  b.contact({ id: 33 });
  build(b);
  return withBank(planOf(b.build(), options));
}
/** Single-rule results: what is planned (id:state) and what is left, by reason. */
const only = (plan: ImportPlan) => ({ planned: plan.openInvoices.map((invoice) => `${invoice.sourceId}:${invoice.state}`), left: plan.openInvoiceYearPlans[0]?.notPlanned ?? {} });
const applied = (plan: ImportPlan, country = toy()): ImportPlan => apply(plan, country, filled(plan, country));

/** The export of the whole story: see the comments for what each invoice is for. */
function story(extend?: (b: ExportBuilder) => void): SyntheticExport {
  return openYearExport((b) => {
    b.contact({ id: 33, email: 'Garply Kundenmail' }).contact({ id: 34, person: true, customerNumber: 'KD-4712', vatNumber: '' });
    b.unit(1, 'C62').unit(2, 'HUR');
    b.transaction(401, 201, '2026-03-20', { amount: 4000 }).transaction(402, 201, '2026-04-10', { amount: 5000 }).transaction(403, 201, '2026-04-20', { amount: 7000 });
    b.transaction(404, 202, '2026-05-03', { amount: 12000 }).transaction(405, 201, '2026-06-02', { amount: -12000 });
    b.transaction(410, 201, '2025-06-05', { amount: 12000 }).transaction(411, 201, '2025-07-10', { amount: 6000 }).transaction(412, 201, '2026-12-10', { amount: 12000 });
    // 8001 unpaid; 8002 partly paid; 8003 paid by two transactions (a person as the contact)
    b.invoice({ id: 8001, date: '2026-02-10', status: '200', number: 'RE-2026-0001', positions: [ONE] });
    b.invoice({ id: 8002, date: '2026-03-01', status: '200', number: 'RE-2026-0002', positions: [ONE] });
    b.link({ object: 'Invoice', documentId: 8002, transaction: 401, amount: 4000, date: '2026-03-20' });
    b.invoice({ id: 8003, date: '2026-04-01', number: 'RE-2026-0003', contact: 34, positions: [ONE] });
    b.link({ object: 'Invoice', documentId: 8003, transaction: 402, amount: 5000, date: '2026-04-10' });
    b.link({ object: 'Invoice', documentId: 8003, transaction: 403, amount: 7000, date: '2026-04-20' });
    // 8004 is cancelled by 8005 (a cancellation invoice); 8006 is an advance invoice
    b.invoice({ id: 8004, date: '2026-05-01', status: '200', number: 'RE-2026-0004', positions: [ONE] });
    b.invoice({ id: 8005, date: '2026-05-02', status: '200', number: 'ST-2026-0001', type: 'SR', origin: 8004, positions: [{ rate: 20, net: -10000 }] });
    b.invoice({ id: 8006, date: '2026-05-03', status: '200', number: 'RE-2026-0006', type: 'AR', positions: [ONE] });
    // 8007 has no PDF; 8008 no contact; 8009 a contact that is not in the export
    b.invoice({ id: 8007, date: '2026-05-04', status: '200', number: 'RE-2026-0007', file: null, positions: [ONE] });
    b.invoice({ id: 8008, date: '2026-05-05', status: '200', number: 'RE-2026-0008', contact: null, positions: [ONE] });
    b.invoice({ id: 8009, date: '2026-05-06', status: '200', number: 'RE-2026-0009', contact: 99, positions: [ONE] });
    // 8010: a position with a quantity, a unit and a discount, one that is plain, one whose figures do not add up; two rates
    b.invoice({
      id: 8010,
      date: '2026-05-07',
      status: '200',
      number: 'RE-2026-0010',
      positions: [
        { rate: 10, net: 13500, quantity: '1.5', price: 10000, discount: '10', isPercentage: true, unit: 2, text: 'Waldo Leistung Marke Fred' },
        { rate: 20, net: 5000, quantity: '2', price: 2500, unit: 1 },
        { rate: 20, net: 2500, quantity: '3', price: 1000 },
      ],
    });
    // not planned for a reason: a payment without a link, on a check account that is not mapped, with the sign of a refund
    b.invoice({ id: 8011, date: '2026-05-08', number: 'RE-2026-0011', positions: [ONE], payDate: '2026-06-10' });
    b.invoice({ id: 8012, date: '2026-05-09', number: 'RE-2026-0012', positions: [ONE] });
    b.link({ object: 'Invoice', documentId: 8012, transaction: 404, amount: 12000, date: '2026-05-10' });
    b.invoice({ id: 8013, date: '2026-05-10', number: 'RE-2026-0013', positions: [ONE] });
    b.link({ object: 'Invoice', documentId: 8013, transaction: 405, amount: -12000, date: '2026-06-02', raw: true });
    // a number twice, no number, a credit, a total of zero
    b.invoice({ id: 8014, date: '2026-05-11', status: '200', number: 'RE-2026-0014', positions: [ONE] });
    b.invoice({ id: 8015, date: '2026-05-12', status: '200', number: 'RE-2026-0014', positions: [ONE] });
    b.invoice({ id: 8016, date: '2026-05-13', status: '200', number: null, positions: [ONE] });
    b.invoice({ id: 8017, date: '2026-05-14', status: '200', number: 'RE-2026-0017', positions: [{ rate: 20, net: -5000 }] });
    b.invoice({ id: 8018, date: '2026-05-15', status: '200', number: 'RE-2026-0018', positions: [{ rate: 20, net: 0 }] });
    // dated in the closed year and unpaid; paid in full in the closed year; paid partly in the closed year; paid only after the cut-over
    b.invoice({ id: 8019, date: '2025-12-20', status: '200', number: 'RE-2025-0301', positions: [ONE] });
    b.invoice({ id: 8020, date: '2025-06-01', number: 'RE-2025-0300', positions: [ONE] });
    b.link({ object: 'Invoice', documentId: 8020, transaction: 410, amount: 12000, date: '2025-06-05' });
    b.invoice({ id: 8021, date: '2025-07-01', status: '750', number: 'RE-2025-0299', positions: [ONE] });
    b.link({ object: 'Invoice', documentId: 8021, transaction: 411, amount: 6000, date: '2025-07-10' });
    b.invoice({ id: 8022, date: '2026-07-01', number: 'RE-2026-0022', positions: [ONE] });
    b.link({ object: 'Invoice', documentId: 8022, transaction: 412, amount: 12000, date: '2026-12-10' });
    // the existing skip rules: a draft, a foreign currency, dated after the cut-over
    b.invoice({ id: 8023, date: '2026-06-01', status: '100', number: 'RE-2026-0023', positions: [ONE] });
    b.invoice({ id: 8024, date: '2026-06-02', status: '200', number: 'RE-2026-0024', positions: [ONE], extra: { currency: 'USD' } });
    b.invoice({ id: 8025, date: '2026-12-05', status: '200', number: 'RE-2026-0025', positions: [ONE] });
    extend?.(b);
  });
}

describe('the candidates, before any mapping', () => {
  const plan = withBank(planOf(story()));

  it('are the issued invoices in scope for the open year; the plan without a mapping is as it was', () => {
    const ids = plan.openInvoiceCandidates.map((candidate) => candidate.sourceId);
    // not: 8020 (paid in full in the closed year), 8023 (a draft), 8024 (USD), 8025 (after the cut-over)
    expect(ids).toEqual(['8001', '8002', '8003', '8004', '8005', '8006', '8007', '8008', '8009', '8010', '8011', '8012', '8013', '8014', '8015', '8016', '8017', '8018', '8019', '8021', '8022']);
    expect(plan.invoiceMapping).toBe(false);
    expect(plan.openInvoices).toEqual([]);
    expect(plan.openInvoiceYearPlans).toEqual([]);
    // today's reasons stay, nothing new is said
    expect(count(plan, 'document_in_open_year', 'invoice')).toBe(19);
    expect(count(plan, 'document_open_at_boundary', 'invoice')).toBe(1);
    expect(plan.problems.filter((problem) => problem.reason.startsWith('open_invoice'))).toEqual([]);
  });

  it('carry what part 2 needs: number, dates, the contact, the address block as printed, the texts, the lines, the PDF and the payments', () => {
    const paid = plan.openInvoiceCandidates.find((c) => c.sourceId === '8003');
    expect(paid).toMatchObject({
      number: 'RE-2026-0003',
      invoiceDate: '2026-04-01',
      deliveryDate: '2026-04-01',
      deliveryDateUntil: null,
      dueDate: '2026-04-15',
      contactSourceId: '34',
      addressBlock: 'Corge Kunde GmbH\nGrault Strasse 7\n1010 Wien',
      headerText: 'Waldo Leistung Marke Fred',
      footerText: 'Garply Kundenmail',
      currency: 'EUR',
      invoiceType: 'RE',
      taxType: 'default',
      netTotal: 10000,
      taxTotal: 2000,
      grossTotal: 12000,
      planYear: 2026,
      relatesTo: '2026-04-20',
      fileName: 'invoice-8003.pdf',
      fileProblem: null,
      hold: null,
      payments: [
        { date: '2026-04-10', amount: 5000, transactionId: '402', checkAccountId: '201' },
        { date: '2026-04-20', amount: 7000, transactionId: '403', checkAccountId: '201' },
      ],
    });
    expect(paid?.lines).toEqual([{ name: 'Quux Beratung', description: null, quantityMilli: 1000, unit: 'piece', unitPrice: 10000, discountBp: null, discountAmount: null, net: 10000, tax: 2000, rateBp: 2000, partSourceId: null }]);
    // a document dated before the boundary and unpaid belongs to the first open year
    expect(plan.openInvoiceCandidates.find((c) => c.sourceId === '8019')).toMatchObject({ planYear: 2026, invoiceDate: '2025-12-20', hold: null });
  });

  it('read quantity, unit, unit price and discount of a position when they give its net, and plan the position as quantity 1 at its net when they do not', () => {
    const lines = plan.openInvoiceCandidates.find((c) => c.sourceId === '8010')?.lines;
    expect(lines).toEqual([
      { name: 'Quux Beratung', description: { blocks: [{ type: 'paragraph', runs: [{ text: 'Waldo Leistung Marke Fred' }] }] }, quantityMilli: 1500, unit: 'hour', unitPrice: 10000, discountBp: 1000, discountAmount: null, net: 13500, tax: 1350, rateBp: 1000, partSourceId: null },
      { name: 'Quux Beratung', description: null, quantityMilli: 2000, unit: 'piece', unitPrice: 2500, discountBp: null, discountAmount: null, net: 5000, tax: 1000, rateBp: 2000, partSourceId: null },
      { name: 'Quux Beratung', description: null, quantityMilli: 1000, unit: 'piece', unitPrice: 2500, discountBp: null, discountAmount: null, net: 2500, tax: 500, rateBp: 2000, partSourceId: null },
    ]);
    const candidate = plan.openInvoiceCandidates.find((c) => c.sourceId === '8010');
    expect(candidate).toMatchObject({ detailsDiffer: 1, unitAssumed: true });
  });

  it('say why an invoice cannot be planned, whatever the mapping says', () => {
    const holds = Object.fromEntries(plan.openInvoiceCandidates.map((c) => [c.sourceId, c.hold]));
    expect(holds).toMatchObject({
      '8004': 'open_invoice_cancelled',
      '8005': 'open_invoice_cancellation',
      '8011': 'open_invoice_payment_unresolved',
      '8013': 'open_invoice_payment_opposite',
      '8016': 'open_invoice_number_missing',
      '8017': 'open_invoice_negative',
      '8018': 'open_invoice_zero_total',
      '8021': 'open_invoice_partly_paid_before_boundary',
    });
    // 8012 is held by its bank account only when the mapping is applied; the others have nothing against them
    for (const id of ['8001', '8002', '8003', '8006', '8007', '8008', '8009', '8010', '8012', '8014', '8015', '8019', '8022']) expect(holds[id], id).toBeNull();
  });

  it('are not made for what is imported as closed (a document paid in full in a closed year), a draft, a foreign currency or a document after the cut-over', () => {
    for (const id of ['8020', '8023', '8024', '8025']) expect(plan.openInvoiceCandidates.map((c) => c.sourceId)).not.toContain(id);
    expect(count(plan, 'document_draft', 'invoice')).toBe(1);
    expect(count(plan, 'currency_foreign', 'invoice')).toBe(1);
    expect(count(plan, 'document_after_cutover', 'invoice')).toBe(1);
  });

  it('are none for an export without an open year', () => {
    const plain = planOf(story(), { cutover: '2026-01-01', closedThroughYear: 2025 });
    expect(plain.openYears).toEqual([]);
    expect(plain.openInvoiceCandidates).toEqual([]);
  });
});

describe('each state and each reason, on single-rule exports', () => {
  it('unpaid: no payment at all, or a payment only on or after the cut-over', () => {
    const plan = applied(
      single((b) => {
        b.invoice({ id: 1, date: '2026-02-01', status: '200', positions: [ONE] });
        b.invoice({ id: 2, date: '2026-03-01', positions: [ONE] });
        b.link({ object: 'Invoice', documentId: 2, transaction: 411, amount: 12000, date: '2026-12-10' });
      }),
    );
    expect(only(plan)).toEqual({ planned: ['1:unpaid', '2:unpaid'], left: {} });
    expect(plan.openInvoices.every((invoice) => invoice.payments.length === 0 && invoice.paidTotal === 0)).toBe(true);
  });

  it('paid: payments that cover the whole invoice; several payments are fine, each one is kept', () => {
    const plan = applied(
      single((b) => {
        b.invoice({ id: 1, date: '2026-02-01', positions: [ONE] });
        b.link({ object: 'Invoice', documentId: 1, transaction: 401, amount: 12000, date: '2026-03-10' });
        b.invoice({ id: 2, date: '2026-02-02', positions: [ONE] });
        b.link({ object: 'Invoice', documentId: 2, transaction: 402, amount: 5000, date: '2026-03-10' });
        b.link({ object: 'Invoice', documentId: 2, transaction: 403, amount: 7000, date: '2026-03-12' });
      }),
    );
    expect(only(plan).planned).toEqual(['1:paid', '2:paid']);
    expect(plan.openInvoices[1]?.payments).toEqual([
      { date: '2026-03-10', amount: 5000, transactionId: '402', checkAccountId: '201' },
      { date: '2026-03-12', amount: 7000, transactionId: '403', checkAccountId: '201' },
    ]);
    expect(plan.openInvoices[1]?.paidTotal).toBe(12000);
    expect(plan.openInvoiceYearPlans[0]).toMatchObject({ unpaid: 0, partlyPaid: 0, paid: 2 });
  });

  it('partly_paid: payments that do not cover it, also when the rest comes after the cut-over', () => {
    const plan = applied(
      single((b) => {
        b.invoice({ id: 1, date: '2026-02-01', status: '750', positions: [ONE] });
        b.link({ object: 'Invoice', documentId: 1, transaction: 401, amount: 4000, date: '2026-03-10' });
        b.invoice({ id: 2, date: '2026-02-02', status: '750', positions: [ONE] });
        b.link({ object: 'Invoice', documentId: 2, transaction: 402, amount: 6000, date: '2026-03-10' });
        b.link({ object: 'Invoice', documentId: 2, transaction: 411, amount: 6000, date: '2026-12-10' });
      }),
    );
    expect(only(plan)).toEqual({ planned: ['1:partly_paid', '2:partly_paid'], left: {} });
    expect(plan.openInvoices.map((invoice) => invoice.paidTotal)).toEqual([4000, 6000]);
    expect(plan.openInvoiceYearPlans[0]).toMatchObject({ partlyPaid: 2 });
  });

  it('a pair that the old system marks paid without a payment (status 1000, no link, paid amount 0, no pay date) is planned; with a pay date it is not', () => {
    const plan = applied(
      single((b) => {
        b.invoice({ id: 1, date: '2026-02-01', status: '1000', positions: [ONE] });
        b.invoice({ id: 2, date: '2026-03-02', status: '1000', type: 'SR', origin: 1, positions: [{ rate: 20, net: -10000 }] });
      }),
    );
    expect(only(plan)).toEqual({ planned: ['1:cancelled'], left: {} });
    expect(plan.openInvoices[0]).toMatchObject({ payments: [], paidTotal: 0 });
    // an ordinary invoice with the paid status and no link is still a payment without a link
    const ordinary = applied(single((b) => b.invoice({ id: 1, date: '2026-02-01', status: '1000', positions: [ONE] })));
    expect(only(ordinary).planned).toEqual([]);
  });

  it('a cancellation invoice (SR) and the invoice it cancels are planned as one pair; a draft cancellation does not cancel', () => {
    const plan = applied(
      single((b) => {
        b.invoice({ id: 1, date: '2026-02-01', status: '200', positions: [ONE] });
        b.invoice({ id: 2, date: '2026-02-02', status: '200', type: 'SR', origin: 1, positions: [{ rate: 20, net: -10000 }] });
        b.invoice({ id: 3, date: '2026-02-03', status: '200', positions: [ONE] });
      }),
    );
    expect(only(plan)).toEqual({ planned: ['1:cancelled', '3:unpaid'], left: {} });
    const draft = applied(
      single((b) => {
        b.invoice({ id: 1, date: '2026-02-01', status: '200', positions: [ONE] });
        b.invoice({ id: 2, date: '2026-02-02', status: '100', type: 'SR', origin: 1, positions: [{ rate: 20, net: -10000 }] });
      }),
    );
    expect(only(draft).planned).toEqual(['1:unpaid']);
  });

  it('an advance invoice (AR) is planned like a regular one and flagged; partial and final invoices, and any other type or none, are not planned', () => {
    const plan = applied(
      single((b) => {
        b.invoice({ id: 1, date: '2026-02-01', status: '200', type: 'AR', positions: [ONE] });
        for (const [id, type] of [[2, 'TR'], [3, 'ER']] as const) b.invoice({ id, date: '2026-02-01', status: '200', type, positions: [ONE] });
        b.invoice({ id: 4, date: '2026-02-01', status: '200', type: 'WKR', positions: [ONE] });
        b.invoice({ id: 5, date: '2026-02-01', status: '200', positions: [ONE], extra: { invoiceType: undefined } });
      }),
    );
    expect(only(plan)).toEqual({ planned: ['1:unpaid'], left: { open_invoice_advance_or_final: 2, open_invoice_type_unsupported: 2 } });
    expect(plan.openInvoices[0]).toMatchObject({ sourceType: 'advance', cancellation: null });
    expect(plan.openInvoiceYearPlans[0]).toMatchObject({ advance: 1, unpaid: 1 });
    expect(count(plan, 'open_invoice_advance', 'invoice')).toBe(1);
  });

  it('a negative total or a negative position, and a total of zero', () => {
    const plan = applied(
      single((b) => {
        b.invoice({ id: 1, date: '2026-02-01', status: '200', positions: [{ rate: 20, net: -10000 }] });
        b.invoice({ id: 2, date: '2026-02-02', status: '200', positions: [ONE, { rate: 20, net: -2000 }] });
        b.invoice({ id: 3, date: '2026-02-03', status: '200', positions: [{ rate: 20, net: 0 }] });
        b.invoice({ id: 4, date: '2026-02-04', status: '200', positions: [{ rate: 20, net: -10000 }], payDate: '2026-03-01' });
      }),
    );
    expect(only(plan)).toEqual({ planned: [], left: { open_invoice_negative: 3, open_invoice_zero_total: 1 } });
  });

  it('an invoice without a number, and numbers that two invoices that would be planned share', () => {
    const plan = applied(
      single((b) => {
        b.invoice({ id: 1, date: '2026-02-01', status: '200', number: null, positions: [ONE] });
        b.invoice({ id: 2, date: '2026-02-02', status: '200', number: 'RE-1', positions: [ONE] });
        b.invoice({ id: 3, date: '2026-02-03', status: '200', number: 'RE-1', positions: [ONE] });
        b.invoice({ id: 4, date: '2026-02-04', status: '200', number: 'RE-2', positions: [ONE] });
        // the twin of a number that is held back for another reason does not make a duplicate
        b.invoice({ id: 5, date: '2026-02-05', status: '200', number: 'RE-3', positions: [ONE] });
        b.invoice({ id: 6, date: '2026-02-06', status: '200', number: 'RE-3', type: 'TR', positions: [ONE] });
      }),
    );
    expect(only(plan)).toEqual({ planned: ['4:unpaid', '5:unpaid'], left: { open_invoice_advance_or_final: 1, open_invoice_number_duplicate: 2, open_invoice_number_missing: 1 } });
  });

  it('a payment with the sign of a refund: open_invoice_payment_opposite', () => {
    const plan = applied(
      single((b) => {
        b.invoice({ id: 1, date: '2026-02-01', positions: [ONE] });
        b.link({ object: 'Invoice', documentId: 1, transaction: 401, amount: -12000, date: '2026-03-10', raw: true });
      }),
    );
    expect(only(plan)).toEqual({ planned: [], left: { open_invoice_payment_opposite: 1 } });
  });

  it('a payment that cannot be used: no link, a transaction that is not in the export, an unreadable amount, an implausible date, a check account that is not mapped, a payment larger than the invoice', () => {
    const plan = applied(
      single((b) => {
        b.invoice({ id: 1, date: '2026-02-01', positions: [ONE], payDate: '2026-03-12' });
        b.invoice({ id: 2, date: '2026-02-02', positions: [ONE] });
        b.link({ object: 'Invoice', documentId: 2, transaction: 999, amount: 12000, date: '2026-03-10' });
        b.invoice({ id: 3, date: '2026-02-03', positions: [ONE] });
        b.link({ object: 'Invoice', documentId: 3, transaction: 401, amount: 'x', date: '2026-03-10' });
        b.invoice({ id: 4, date: '2026-02-04', positions: [ONE] });
        b.link({ object: 'Invoice', documentId: 4, transaction: 401, amount: 12000, date: '1899-01-01' });
        b.invoice({ id: 5, date: '2026-02-05', positions: [ONE] });
        b.link({ object: 'Invoice', documentId: 5, transaction: 410, amount: 12000, date: '2026-03-10' });
      }),
    );
    expect(only(plan)).toEqual({ planned: [], left: { open_invoice_payment_unresolved: 5 } });
  });

  it('a payment larger than the invoice: planned as paid with the open amount, the excess is reported', () => {
    const plan = applied(
      single((b) => {
        b.invoice({ id: 1, date: '2026-02-01', positions: [ONE] });
        b.link({ object: 'Invoice', documentId: 1, transaction: 401, amount: 17000, date: '2026-03-10' });
      }),
    );
    expect(only(plan)).toEqual({ planned: ['1:paid'], left: {} });
    expect(plan.openInvoices[0]?.payments).toEqual([{ date: '2026-03-10', amount: 12000, transactionId: '401', checkAccountId: '201', excess: 5000 }]);
    expect(plan.openInvoices[0]?.paidTotal).toBe(12000);
    expect(count(plan, 'payment_exceeds_document', 'payment')).toBe(1);
    expect(count(plan, 'open_invoice_overpaid', 'invoice')).toBe(1);
  });

  it('a payment after the invoice is paid in full does not hold the invoice; a part payment and an overpaying second one are capped to the rest', () => {
    const plan = applied(
      single((b) => {
        b.invoice({ id: 1, date: '2026-02-01', positions: [ONE] });
        b.link({ object: 'Invoice', documentId: 1, transaction: 401, amount: 12000, date: '2026-03-10' });
        b.link({ object: 'Invoice', documentId: 1, transaction: 402, amount: 3000, date: '2026-03-11' });
        b.invoice({ id: 2, date: '2026-02-02', status: '750', positions: [ONE] });
        b.link({ object: 'Invoice', documentId: 2, transaction: 403, amount: 5000, date: '2026-03-10' });
        b.link({ object: 'Invoice', documentId: 2, transaction: 404, amount: 9000, date: '2026-03-11' });
      }),
    );
    expect(only(plan)).toEqual({ planned: ['1:paid', '2:paid'], left: {} });
    expect(plan.openInvoices[0]?.payments).toEqual([{ date: '2026-03-10', amount: 12000, transactionId: '401', checkAccountId: '201' }]);
    expect(plan.openInvoices[1]?.payments.map((payment) => [payment.amount, payment.excess])).toEqual([[5000, undefined], [7000, 2000]]);
    expect(count(plan, 'payment_document_already_paid', 'payment')).toBe(1);
    expect(count(plan, 'open_invoice_overpaid', 'invoice')).toBe(1);
  });

  it('without a bank mapping an unpaid invoice is planned and a paid one is not', () => {
    const plan = single((b) => {
      b.invoice({ id: 1, date: '2026-02-01', positions: [ONE] });
      b.link({ object: 'Invoice', documentId: 1, transaction: 401, amount: 12000, date: '2026-03-10' });
      b.invoice({ id: 2, date: '2026-02-02', status: '200', positions: [ONE] });
    });
    const result = applied({ ...plan, bankMapping: false, bankAccounts: [] });
    expect(only(result)).toEqual({ planned: ['2:unpaid'], left: { open_invoice_payment_unresolved: 1 } });
  });

  it('an invoice partly paid in a closed year is not planned, and its payments of the closed year stay as they were', () => {
    const plan = single((b) => {
      b.transaction(450, 201, '2025-07-10', { amount: 6000 });
      b.invoice({ id: 1, date: '2025-07-01', status: '750', positions: [ONE] });
      b.link({ object: 'Invoice', documentId: 1, transaction: 450, amount: 6000, date: '2025-07-10' });
    });
    const result = applied(plan);
    expect(only(result)).toEqual({ planned: [], left: { open_invoice_partly_paid_before_boundary: 1 } });
    expect(result.entries).toEqual(plan.entries);
    expect(count(result, 'document_partly_paid_at_boundary', 'invoice')).toBe(0);
  });

  it('keeps the existing skip rules: a draft, a foreign currency, no positions, a position that cannot be read, sums that differ', () => {
    const plan = applied(
      single((b) => {
        b.invoice({ id: 1, date: '2026-02-01', status: '100', positions: [ONE] });
        b.invoice({ id: 2, date: '2026-02-02', status: '200', positions: [ONE], extra: { currency: 'USD' } });
        b.invoice({ id: 3, date: '2026-02-03', status: '200', positions: [] });
        b.invoice({ id: 4, date: '2026-02-04', status: '200', positions: [ONE], extra: { sumGross: '1.00' } });
        b.invoice({ id: 5, date: '2026-02-05', status: '200', positions: [ONE] });
      }),
    );
    expect(only(plan)).toEqual({ planned: ['5:unpaid'], left: {} });
    expect(count(plan, 'document_draft', 'invoice')).toBe(1);
    expect(count(plan, 'currency_foreign', 'invoice')).toBe(1);
    expect(count(plan, 'document_without_positions', 'invoice')).toBe(1);
    expect(count(plan, 'sums_mismatch', 'invoice')).toBe(1);
  });

  it('flags what is wrong with a planned invoice and plans it all the same: no PDF, a PDF that is not one, the same PDF twice, no contact, an unknown unit, no counter in the number', () => {
    const shared = samplePdf('shared');
    const plan = applied(
      single((b) => {
        b.invoice({ id: 1, date: '2026-02-01', status: '200', file: null, positions: [ONE] });
        b.invoice({ id: 2, date: '2026-02-02', status: '200', file: new TextEncoder().encode('<html>not a document</html>'), positions: [ONE] });
        b.invoice({ id: 3, date: '2026-02-03', status: '200', file: shared, positions: [ONE] });
        b.invoice({ id: 4, date: '2026-02-04', status: '200', file: shared, positions: [ONE] });
        b.invoice({ id: 5, date: '2026-02-05', status: '200', contact: null, number: 'NODIGITS', positions: [ONE] });
        b.invoice({ id: 6, date: '2026-02-06', status: '200', file: new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]), positions: [ONE] });
      }),
    );
    expect(only(plan).planned).toHaveLength(6);
    expect(plan.openInvoices.map((invoice) => [invoice.sourceId, invoice.fileName])).toEqual([
      ['1', null],
      ['2', null],
      ['3', 'invoice-3.pdf'],
      ['4', null],
      ['5', 'invoice-5.pdf'],
      ['6', null],
    ]);
    expect(count(plan, 'file_not_in_export', 'file')).toBe(1);
    expect(count(plan, 'file_type_unsupported', 'file')).toBe(2);
    expect(count(plan, 'file_content_shared', 'file')).toBe(1);
    expect(count(plan, 'open_invoice_contact_missing', 'invoice')).toBe(1);
    expect(count(plan, 'open_invoice_unit_assumed', 'invoice')).toBe(6);
    expect(count(plan, 'open_invoice_number_unparsable', 'invoice')).toBe(1);
    // the flags are raised for planned invoices only
    const held = applied(single((b) => b.invoice({ id: 1, date: '2026-02-01', status: '200', file: null, type: 'TR', contact: null, positions: [ONE] })));
    for (const reason of ['file_not_in_export', 'open_invoice_contact_missing', 'open_invoice_unit_assumed']) expect(count(held, reason), reason).toBe(0);
  });

  it('texts that are longer than MARIE stores are cut and flagged', () => {
    const plan = applied(single((b) => b.invoice({ id: 1, date: '2026-02-01', status: '200', positions: [ONE], extra: { headText: 'x'.repeat(2500) } })));
    expect(plan.openInvoices[0]?.headerText).toHaveLength(2000);
    expect(count(plan, 'field_truncated', 'invoice')).toBe(1);
  });
});

describe('cancellation pairs: a cancellation invoice (SR) and the invoice it cancels', () => {
  /** A cancellation invoice that names `origin` and, by default, negates the invoice ONE. */
  const sr = (b: ExportBuilder, id: number, origin: number | undefined, over: { date?: string; number?: string | null; net?: number; status?: string; file?: null; extra?: Record<string, unknown> } = {}): void => {
    b.invoice({
      id,
      date: over.date ?? '2026-03-01',
      status: over.status ?? '200',
      type: 'SR',
      number: over.number === undefined ? `ST-2026-${String(id).padStart(4, '0')}` : over.number,
      ...(origin !== undefined && { origin }),
      positions: [{ rate: 20, net: over.net ?? -10000 }],
      ...(over.file === null && { file: null }),
      ...(over.extra !== undefined && { extra: over.extra }),
    });
  };
  const invoice = (b: ExportBuilder, id: number, over: { date?: string; number?: string | null; status?: string; type?: string } = {}): void => {
    b.invoice({ id, date: over.date ?? '2026-02-01', status: over.status ?? '200', number: over.number === undefined ? `RE-2026-${String(id).padStart(4, '0')}` : over.number, ...(over.type !== undefined && { type: over.type }), positions: [ONE] });
  };
  /** A country that knows the closed year before the open one, with output codes that are valid there. */
  const wide = { ...toy({ from: '2025-01-01' }), taxCodes: () => toy().taxCodes('2026-06-30') };
  const NOT_PLANNED = { open_invoice_cancellation: 1, open_invoice_cancelled: 1 };

  it('are planned as the cancelled invoice in the state cancelled, with the cancellation (number, date, PDF) and no payments; the cancellation invoice is not an invoice of its own and not left for later', () => {
    // 2 has the status of the real export (paid), no payment link and no paid amount
    const plan = applied(
      single((b) => {
        invoice(b, 1);
        sr(b, 2, 1, { status: '1000', number: 'ST-0007', date: '2026-02-10' });
        invoice(b, 3, { date: '2026-02-11' });
      }),
    );
    expect(only(plan)).toEqual({ planned: ['1:cancelled', '3:unpaid'], left: {} });
    expect(plan.openInvoices[0]).toMatchObject({
      sourceId: '1',
      state: 'cancelled',
      sourceType: 'regular',
      cancellation: { sourceId: '2', number: 'ST-0007', date: '2026-02-10', fileName: 'invoice-2.pdf' },
      payments: [],
      paidTotal: 0,
      grossTotal: 12000,
      relatesTo: '2026-02-10',
    });
    expect(plan.openInvoices[1]).toMatchObject({ state: 'unpaid', cancellation: null });
    expect(plan.openInvoiceYearPlans[0]).toMatchObject({ unpaid: 1, cancelled: 1, partlyPaid: 0, paid: 0, advance: 0 });
    // the cancellation invoice has no lines of its own in the plan: its position is no combination
    expect(invoiceCombinations(plan, toy())).toEqual([expect.objectContaining({ rateBp: 2000, positions: 2 })]);
    expect(plan.problems.filter((problem) => problem.reason.startsWith('open_invoice_cancel'))).toEqual([]);
    // numbers of the planned cancellations: their own formats, the formats of the invoices are not changed
    expect(plan.cancellationNumberFormats).toEqual([{ prefix: 'ST-', suffix: '', width: 4, all: 1, highestAll: 'ST-0007', highestAllCounter: 7, planned: 1, highestPlanned: 'ST-0007', highestPlannedCounter: 7 }]);
    expect(plan.invoiceNumberFormats.map((format) => [format.prefix, format.all, format.planned])).toEqual([['RE-2026-', 2, 2], ['ST-', 1, 0]]);
  });

  it('flag a PDF of the cancellation invoice that is missing and plan the pair without its file; a cancellation number without a counter is flagged, too', () => {
    const plan = applied(
      single((b) => {
        invoice(b, 1);
        sr(b, 2, 1, { file: null, number: 'STORNO' });
      }),
    );
    expect(only(plan).planned).toEqual(['1:cancelled']);
    expect(plan.openInvoices[0]?.cancellation).toMatchObject({ sourceId: '2', number: 'STORNO', fileName: null });
    expect(count(plan, 'file_not_in_export', 'file')).toBe(1);
    expect(count(plan, 'open_invoice_number_unparsable', 'invoice')).toBe(1);
    expect(plan.cancellationNumberFormats).toEqual([]);
  });

  it('across the boundary: an invoice of the closed year that is still unpaid, cancelled in the open year, is planned; where the country knows nothing of that year it is not', () => {
    const build = (b: ExportBuilder): void => {
      invoice(b, 1, { date: '2025-12-20', number: 'RE-2025-0301' });
      sr(b, 2, 1, { date: '2026-01-15' });
    };
    const plan = single(build);
    const result = applied(plan, wide);
    expect(only(result)).toEqual({ planned: ['1:cancelled'], left: {} });
    expect(result.openInvoices[0]).toMatchObject({ invoiceDate: '2025-12-20', planYear: 2026, cancellation: { date: '2026-01-15' } });
    // the invoice of 2025 is outside what the country knows: the pair is not planned
    expect(only(applied(plan))).toEqual({ planned: [], left: { ...NOT_PLANNED, open_invoice_cancellation_origin_unusable: 1 } });
  });

  it('wholly in a closed year (the cancellation dated there): nothing to carry over, neither is planned, the cancellation says why', () => {
    const plan = applied(
      single((b) => {
        invoice(b, 1, { date: '2025-06-01' });
        sr(b, 2, 1, { date: '2025-07-01' });
      }),
      wide,
    );
    expect(only(plan)).toEqual({ planned: [], left: { ...NOT_PLANNED, open_invoice_cancellation_in_closed_year: 1 } });
    expect(count(plan, 'open_invoice_cancellation_in_closed_year', 'invoice')).toBe(1);
  });

  it('with a payment on either document, in any year (a link in an open year, a link after the cut-over, a paid amount), are not planned: open_invoice_cancellation_with_payments', () => {
    const paid = applied(
      single((b) => {
        invoice(b, 1, { status: '1000' });
        b.link({ object: 'Invoice', documentId: 1, transaction: 401, amount: 12000, date: '2026-03-10' });
        sr(b, 2, 1);
      }),
    );
    expect(only(paid)).toEqual({ planned: [], left: { ...NOT_PLANNED, open_invoice_cancellation_with_payments: 1 } });
    const later = applied(
      single((b) => {
        invoice(b, 1, { status: '1000' });
        b.link({ object: 'Invoice', documentId: 1, transaction: 411, amount: 12000, date: '2026-12-10' });
        sr(b, 2, 1);
      }),
    );
    expect(only(later)).toEqual({ planned: [], left: { ...NOT_PLANNED, open_invoice_cancellation_with_payments: 1 } });
    const amount = applied(
      single((b) => {
        invoice(b, 1);
        sr(b, 2, 1, { extra: { paidAmount: '-120.00' } });
      }),
    );
    expect(only(amount)).toEqual({ planned: [], left: { ...NOT_PLANNED, open_invoice_cancellation_with_payments: 1 } });
  });

  it('that do not negate each other exactly, are dated before the invoice, or are two for one invoice, are not planned: open_invoice_cancellation_differs', () => {
    const sums = applied(
      single((b) => {
        invoice(b, 1);
        sr(b, 2, 1, { net: -9000 });
      }),
    );
    expect(only(sums)).toEqual({ planned: [], left: { ...NOT_PLANNED, open_invoice_cancellation_differs: 1 } });
    const before = applied(
      single((b) => {
        invoice(b, 1, { date: '2026-03-01' });
        sr(b, 2, 1, { date: '2026-02-01' });
      }),
    );
    expect(only(before)).toEqual({ planned: [], left: { ...NOT_PLANNED, open_invoice_cancellation_differs: 1 } });
    // the same day is fine
    const same = applied(
      single((b) => {
        invoice(b, 1, { date: '2026-03-01' });
        sr(b, 2, 1, { date: '2026-03-01' });
      }),
    );
    expect(only(same).planned).toEqual(['1:cancelled']);
    const twice = applied(
      single((b) => {
        invoice(b, 1);
        sr(b, 2, 1);
        sr(b, 3, 1);
      }),
    );
    expect(only(twice)).toEqual({ planned: [], left: { open_invoice_cancellation: 2, open_invoice_cancelled: 1, open_invoice_cancellation_differs: 2 } });
    // a draft cancellation does not count as a second one
    const draft = applied(
      single((b) => {
        invoice(b, 1);
        sr(b, 2, 1);
        sr(b, 3, 1, { status: '100' });
      }),
    );
    expect(only(draft).planned).toEqual(['1:cancelled']);
  });

  it('that name no invoice, one that is not in the export, one that is not a regular invoice, a draft, or one that is held for another reason, are not planned: open_invoice_cancellation_origin_unusable', () => {
    const none = applied(single((b) => sr(b, 2, undefined)));
    expect(only(none)).toEqual({ planned: [], left: { open_invoice_cancellation: 1, open_invoice_cancellation_origin_unusable: 1 } });
    const missing = applied(single((b) => sr(b, 2, 999)));
    expect(only(missing)).toEqual({ planned: [], left: { open_invoice_cancellation: 1, open_invoice_cancellation_origin_unusable: 1 } });
    const advance = applied(
      single((b) => {
        invoice(b, 1, { type: 'AR' });
        sr(b, 2, 1);
      }),
    );
    expect(only(advance)).toEqual({ planned: [], left: { ...NOT_PLANNED, open_invoice_cancellation_origin_unusable: 1 } });
    const draft = applied(
      single((b) => {
        invoice(b, 1, { status: '100' });
        sr(b, 2, 1);
      }),
    );
    expect(only(draft)).toEqual({ planned: [], left: { open_invoice_cancellation: 1, open_invoice_cancellation_origin_unusable: 1 } });
    const held = applied(
      single((b) => {
        invoice(b, 1, { number: null });
        sr(b, 2, 1);
      }),
    );
    expect(only(held)).toEqual({ planned: [], left: { ...NOT_PLANNED, open_invoice_cancellation_origin_unusable: 1 } });
  });

  it('are not planned when the cancellation has no number, or is dated on or after the cut-over (then it is nothing of the plan, the invoice keeps open_invoice_cancelled)', () => {
    const number = applied(
      single((b) => {
        invoice(b, 1);
        sr(b, 2, 1, { number: null });
      }),
    );
    expect(only(number)).toEqual({ planned: [], left: { ...NOT_PLANNED, open_invoice_number_missing: 1 } });
    const after = applied(
      single((b) => {
        invoice(b, 1);
        sr(b, 2, 1, { date: '2026-12-05' });
      }),
    );
    expect(only(after)).toEqual({ planned: [], left: { open_invoice_cancelled: 1 } });
  });

  it('with a number that two cancellations share: none of those pairs is planned (open_invoice_cancellation_number_duplicate); a twin that is not planned does not count', () => {
    const plan = applied(
      single((b) => {
        invoice(b, 1);
        sr(b, 2, 1, { number: 'ST-1' });
        invoice(b, 3);
        sr(b, 4, 3, { number: 'ST-1' });
        invoice(b, 5);
        sr(b, 6, 5, { number: 'ST-2' });
        // a twin of ST-2 that is not planned for its own reason (its sums differ)
        invoice(b, 7);
        sr(b, 8, 7, { number: 'ST-2', net: -1000 });
      }),
    );
    expect(only(plan)).toEqual({ planned: ['5:cancelled'], left: { open_invoice_cancellation: 3, open_invoice_cancelled: 3, open_invoice_cancellation_number_duplicate: 2, open_invoice_cancellation_differs: 1 } });
    expect(plan.cancellationNumberFormats.map((format) => [format.prefix, format.all, format.planned, format.highestPlanned])).toEqual([['ST-', 4, 1, 'ST-2']]);
  });

  it('whose invoice shares its number with another invoice that would be planned: neither invoice is planned, the cancellation says the invoice is unusable', () => {
    const plan = applied(
      single((b) => {
        invoice(b, 1, { number: 'RE-9' });
        sr(b, 2, 1);
        invoice(b, 3, { number: 'RE-9' });
      }),
    );
    expect(only(plan)).toEqual({ planned: [], left: { open_invoice_cancellation: 1, open_invoice_number_duplicate: 2, open_invoice_cancellation_origin_unusable: 1 } });
  });

  it('are not planned, and say nothing, when no invoice mapping is applied', () => {
    const plan = single((b) => {
      invoice(b, 1);
      sr(b, 2, 1);
    });
    expect(plan.openInvoices).toEqual([]);
    expect(plan.openInvoiceCandidates.map((candidate) => [candidate.sourceId, candidate.hold, candidate.cancelledByCount])).toEqual([
      ['1', 'open_invoice_cancelled', 1],
      ['2', 'open_invoice_cancellation', 0],
    ]);
    expect(plan.problems.filter((problem) => problem.reason.startsWith('open_invoice'))).toEqual([]);
  });
});

describe('the contacts', () => {
  const country = toy();
  const plan = applied(withBank(planOf(story())), country);

  it('are planned apart from the invoices (every contact of the export), with the fields of MARIE that the export has; the invoices point at them by source id', () => {
    expect(plan.contacts.find((contact) => contact.sourceId === '33')).toMatchObject({
      sourceId: '33',
      kind: 'company',
      name: 'Corge Kunde GmbH',
      customerNumber: 'KD-4711',
      vatId: 'ATU11223344',
      email: 'Garply Kundenmail',
      phone: null,
      addressLine1: 'Grault Strasse 7',
      addressLine2: null,
      postalCode: '1010',
      city: 'Wien',
      countrySourceId: '1',
      defaultPaymentDays: null,
    });
    expect(plan.contacts.find((contact) => contact.sourceId === '34')).toMatchObject({ kind: 'person', name: 'Waldo Fred', customerNumber: 'KD-4712', vatId: null, email: null });
    const used = new Set(plan.openInvoices.map((invoice) => invoice.contactSourceId));
    for (const id of used) if (id !== null) expect(plan.contacts.map((contact) => contact.sourceId)).toContain(id);
  });

  it('an invoice whose contact is not in the export (or has no name) is planned without a reference; contacts do not depend on which invoices are planned', () => {
    const planned = plan.openInvoices.map((invoice) => [invoice.sourceId, invoice.contactSourceId]);
    expect(planned).toContainEqual(['8008', null]);
    expect(planned).toContainEqual(['8009', null]);
    expect(planned).toContainEqual(['8003', '34']);
    expect(count(plan, 'open_invoice_contact_missing', 'invoice')).toBe(2);
    const alone = applied(
      single((b) => {
        b.contact({ id: 40, name: 'Zzyzx Papier' });
        b.invoice({ id: 1, date: '2026-02-01', status: '200', type: 'TR', contact: 40, positions: [ONE] });
        b.invoice({ id: 2, date: '2026-02-02', status: '200', contact: 33, positions: [ONE] });
      }),
    );
    expect(alone.openInvoices.map((invoice) => invoice.contactSourceId)).toEqual(['33']);
    // the contact of the invoice that is not planned is a contact all the same
    expect(alone.contacts.map((contact) => contact.sourceId)).toEqual(['33', '40']);
  });

  it('a contact without a name counts as missing; the payment term of the contact is read', () => {
    const result = applied(
      single((b) => {
        b.contact({ id: 41, name: null, person: false });
        b.contact({ id: 42, timeToPay: 30 });
        b.invoice({ id: 1, date: '2026-02-01', status: '200', contact: 41, positions: [ONE] });
        b.invoice({ id: 2, date: '2026-02-02', status: '200', contact: 42, positions: [ONE] });
      }),
    );
    expect(result.openInvoices.map((invoice) => invoice.contactSourceId)).toEqual([null, '42']);
    expect(result.contacts.find((contact) => contact.sourceId === '42')?.defaultPaymentDays).toBe(30);
  });
});

describe('the numbers', () => {
  it('splits a number into a prefix, the counter and a suffix, and finds none in a number without digits', () => {
    expect(parseInvoiceNumber('RE-2026-0042')).toEqual({ prefix: 'RE-2026-', counter: 42, width: 4, suffix: '' });
    expect(parseInvoiceNumber('2026/17/A')).toEqual({ prefix: '2026/', counter: 17, width: 2, suffix: '/A' });
    expect(parseInvoiceNumber('NODIGITS')).toBeNull();
    expect(parseInvoiceNumber('X-1234567890123456')).toBeNull();
  });

  it('reports per format the highest number among all invoices of the export and among the planned ones', () => {
    const plan = applied(withBank(planOf(story())));
    const format = (prefix: string) => plan.invoiceNumberFormats.find((f) => f.prefix === prefix);
    // all: every invoice with a number, whatever became of it (a draft, a foreign currency and a document after the cut-over, too);
    // planned: 8001, 8002, 8003, 8004 (cancelled), 8006 (advance), 8007, 8008, 8009, 8010 and 8022 (8012 is on an unmapped account, 8014 and 8015 share a number, 8019 is dated before what the country knows)
    expect(format('RE-2026-')).toMatchObject({ suffix: '', width: 4, all: 20, highestAll: 'RE-2026-0025', highestAllCounter: 25, planned: 10, highestPlanned: 'RE-2026-0022', highestPlannedCounter: 22 });
    expect(format('RE-2025-')).toMatchObject({ all: 3, highestAll: 'RE-2025-0301', highestAllCounter: 301, planned: 0, highestPlanned: null });
    expect(format('ST-2026-')).toMatchObject({ all: 1, highestAll: 'ST-2026-0001', planned: 0, highestPlanned: null, highestPlannedCounter: null });
    // the cancellation numbers have their own formats; the cancellation 8005 is planned with 8004
    expect(plan.cancellationNumberFormats).toEqual([{ prefix: 'ST-2026-', suffix: '', width: 4, all: 1, highestAll: 'ST-2026-0001', highestAllCounter: 1, planned: 1, highestPlanned: 'ST-2026-0001', highestPlannedCounter: 1 }]);
    expect(withBank(planOf(story())).cancellationNumberFormats[0]).toMatchObject({ all: 1, planned: 0, highestPlanned: null });
  });

  it('plans the invoices of a number without a counter, flagged, and leaves them out of the formats', () => {
    const plan = applied(single((b) => b.invoice({ id: 1, date: '2026-02-01', status: '200', number: 'NODIGITS', positions: [ONE] })));
    expect(plan.openInvoices).toHaveLength(1);
    expect(plan.invoiceNumberFormats).toEqual([]);
    expect(count(plan, 'open_invoice_number_unparsable', 'invoice')).toBe(1);
  });

  it('counts the planned numbers into the formats of all of them; a format of its own for another suffix', () => {
    const formats = summarizeNumbers(['A-1', 'A-2', 'A-2x', 'B', 'A-10']);
    expect(formats.map((f) => [f.prefix, f.suffix, f.all, f.highestAll])).toEqual([
      ['A-', '', 3, 'A-10'],
      ['A-', 'x', 1, 'A-2x'],
    ]);
    expect(withPlannedNumbers(formats, ['A-2', 'A-1', 'Z-9']).map((f) => [f.planned, f.highestPlanned])).toEqual([
      [2, 'A-2'],
      [0, null],
    ]);
  });
});

describe('the template', () => {
  const plan = withBank(planOf(story()));
  const country = toy();
  const template = buildInvoiceMappingTemplate(plan, country);

  it('lists one row per combination that the invoices which can be planned use, with what is known and nothing decided', () => {
    expect(template).toMatchObject({ version: 2, until: '2026-11-30', closedThrough: 2025 });
    expect(template.combinations).toEqual([
      // 8010 has a position at 10 %; 8001, 8002, 8003 and so on are at 20 %; the ones held back for a reason of their own add none
      { taxType: 'default', taxSetId: null, smallSettlement: false, ratePercent: 10, positions: 1, firstDate: '2026-05-07', lastDate: '2026-05-07', category: null, taxCodeKey: null },
      { taxType: 'default', taxSetId: null, smallSettlement: false, ratePercent: 20, positions: 12, firstDate: '2026-02-10', lastDate: '2026-07-01', category: null, taxCodeKey: null },
    ].map((row) => ({ ...row, origin: 'person', reason: null, confirmed: true })));
  });

  it('adds a help block from the country: the output tax codes (no input-only code), the income categories (no expense category), the open years and the range', () => {
    expect(template.help.knowledge).toEqual({ from: '2026-01-01', until: '2026-12-31' });
    expect(template.help.openYears).toEqual([{ year: 2026, inside: true }]);
    expect(template.help.taxCodes.map((c) => c.key)).toEqual(['XX:both', 'XX:early', 'XX:late', 'XX:norate', 'XX:out', 'XX:outred', 'XX:outzero', 'XX:rc']);
    expect(template.help.taxCodes.find((c) => c.key === 'XX:norate')?.ratePercent).toBeNull();
    expect(template.help.taxCodes.filter((c) => c.reverseCharge).map((c) => c.key)).toEqual(['XX:rc']);
    expect(template.help.incomeCategories).toEqual([
      { key: 'XX:other', label: 'Other income' },
      { key: 'XX:sales', label: 'Sales' },
    ]);
  });

  it('does not change with the bank mapping or with the account mapping', () => {
    expect(buildInvoiceMappingTemplate(planOf(story()), country)).toEqual(template);
    const accounts = buildAccountMappingFilled(planOf(story()), country);
    expect(buildInvoiceMappingTemplate(accounts, country)).toEqual(template);
  });

  it('keeps the tax set and the small-settlement flag of an invoice in the combination, and the key apart per tax set', () => {
    const result = planOf(
      story((b) => {
        b.invoice({ id: 9001, date: '2026-08-01', status: '200', number: 'RE-2026-0101', taxType: 'custom', positions: [ONE], extra: { taxSet: { id: '55', objectName: 'TaxSet' } } });
        b.invoice({ id: 9002, date: '2026-08-02', status: '200', number: 'RE-2026-0102', positions: [{ rate: 0, net: 10000 }], extra: { smallSettlement: '1' } });
        b.invoice({ id: 9003, date: '2026-08-03', status: '200', number: 'RE-2026-0103', positions: [{ rate: 0, net: 10000 }] });
      }),
    );
    const rows = buildInvoiceMappingTemplate(result, country).combinations.map((row) => [row.taxType, row.taxSetId, row.smallSettlement, row.ratePercent]);
    expect(rows).toEqual([
      ['custom', '55', false, 20],
      ['default', null, false, 0],
      ['default', null, false, 10],
      ['default', null, false, 20],
      ['default', null, true, 0],
    ]);
    expect(invoiceCombinationKey('custom', '55', false, 1000)).not.toBe(invoiceCombinationKey('custom', null, false, 1000));
    expect(invoiceCombinationKey('default', null, true, 0)).not.toBe(invoiceCombinationKey('default', null, false, 0));
  });
});

/** The plan with an account mapping applied (the receipts of the story are decided with input codes of the toy country). */
function buildAccountMappingFilled(plan: ImportPlan, country: OpenYearCountry): ImportPlan {
  const input: OpenYearCountry = { ...country, taxCodes: (on) => [...country.taxCodes(on), code('XX:in10', { direction: 'input', rateBp: 1000 }), code('XX:in0', { direction: 'input', rateBp: 0 })] };
  const combinations = accountCombinations(plan, input);
  const file = {
    version: 1,
    until: plan.cutover,
    closedThrough: plan.closedThroughYear,
    combinations: combinations.map((c) => ({ ...(c.direction === 'income' && { direction: 'income' }), accountId: c.accountId, taxType: c.taxType, taxSetId: c.taxSetId, ratePercent: c.rateBp / 100, category: c.direction === 'income' ? 'XX:sales' : 'XX:office', taxCodeKey: c.direction === 'income' ? 'XX:out' : c.rateBp === 2000 ? 'XX:in' : c.rateBp === 1000 ? 'XX:in10' : 'XX:in0' })),
  };
  return applyAccountMapping(plan, parseAccountMapping(file, combinations, input, { until: plan.cutover, closedThroughYear: plan.closedThroughYear }), input);
}

describe('the strict reading', () => {
  const plan = withBank(planOf(story()));
  const country = toy();

  it('takes a complete file and applies it: the plan gets its invoices, the lines the keys of the mapping, the source figures stay', () => {
    const result = apply(plan, country, filled(plan, country, (row) => (row['ratePercent'] === 10 ? (row['category'] = 'XX:other') : undefined)));
    expect(result.invoiceMapping).toBe(true);
    expect(result.openInvoices.map((invoice) => `${invoice.sourceId}:${invoice.state}`)).toEqual([
      '8001:unpaid',
      '8002:partly_paid',
      '8003:paid',
      '8004:cancelled',
      '8006:unpaid',
      '8007:unpaid',
      '8008:unpaid',
      '8009:unpaid',
      '8010:unpaid',
      '8022:unpaid',
    ]);
    const mixed = result.openInvoices.find((invoice) => invoice.sourceId === '8010');
    expect(mixed?.lines.map((line) => [line.categoryKey, line.taxCodeKey, line.net, line.tax, line.rateBp])).toEqual([
      ['XX:other', 'XX:outred', 13500, 1350, 1000],
      ['XX:sales', 'XX:out', 5000, 1000, 2000],
      ['XX:sales', 'XX:out', 2500, 500, 2000],
    ]);
    expect(mixed).toMatchObject({ number: 'RE-2026-0010', netTotal: 21000, taxTotal: 2850, grossTotal: 23850, state: 'unpaid', planYear: 2026, fileName: 'invoice-8010.pdf', paidTotal: 0 });
    expect(result.openInvoices.find((invoice) => invoice.sourceId === '8002')).toMatchObject({ state: 'partly_paid', paidTotal: 4000, relatesTo: '2026-03-20' });
    // 8004 is cancelled by 8005 (planned with it: no invoice of its own); 8006 is an advance invoice
    expect(result.openInvoices.find((invoice) => invoice.sourceId === '8004')).toMatchObject({
      state: 'cancelled',
      sourceType: 'regular',
      cancellation: { sourceId: '8005', number: 'ST-2026-0001', date: '2026-05-02', fileName: 'invoice-8005.pdf' },
      paidTotal: 0,
      payments: [],
      relatesTo: '2026-05-02',
      grossTotal: 12000,
    });
    expect(result.openInvoices.find((invoice) => invoice.sourceId === '8006')).toMatchObject({ state: 'unpaid', sourceType: 'advance', cancellation: null });
    expect(result.openInvoices.some((invoice) => invoice.sourceId === '8005')).toBe(false);
    // nothing of the closed years, the receipts or the candidates changes
    for (const key of ['receipts', 'entries', 'accounts', 'years', 'excluded', 'closeYears', 'bankAccounts', 'openCandidates', 'openReceipts', 'openYearPlans', 'accountMapping'] as const) expect(result[key], key).toEqual(plan[key]);
  });

  it('refuses a file that is not JSON of the shape, a wrong until or closed-through, an unknown field', () => {
    const good = filled(plan, country);
    expect(refusal(plan, country, null)).toEqual({ invoice_mapping_unreadable: 1 });
    expect(refusal(plan, country, { ...good, version: 3 })).toEqual({ invoice_mapping_unreadable: 1 });
    expect(refusal(plan, country, { ...good, until: '2026-12-01' })).toEqual({ invoice_mapping_wrong_until: 1 });
    expect(refusal(plan, country, { ...good, closedThrough: 2024 })).toEqual({ invoice_mapping_wrong_closed_through: 1 });
    expect(refusal(plan, country, { ...good, closedThrough: null })).toEqual({ invoice_mapping_wrong_closed_through: 1 });
    expect(refusal(plan, country, { ...good, extra: 1 })).toEqual({ invoice_mapping_unknown_field: 1 });
    expect(refusal(plan, country, filled(plan, country, (row) => Object.assign(row, { taxCode: 'XX:out' })))).toEqual({ invoice_mapping_unknown_field: 2 });
    const wrongRow = filled(plan, country);
    wrongRow.combinations.push('nonsense' as unknown as Row);
    expect(refusal(plan, country, wrongRow)).toEqual({ invoice_mapping_unreadable: 1 });
    // the account mapping is another file: its fields are no fields of this one
    expect(refusal(plan, country, filled(plan, country, (row) => Object.assign(row, { accountId: '101' })))).toEqual({ invoice_mapping_unknown_field: 2 });
  });

  it('refuses an unknown or a duplicate combination, and one in use that has no target or is not listed', () => {
    const good = filled(plan, country);
    const unknown = filled(plan, country);
    unknown.combinations.push({ ...(unknown.combinations[0] as Row), taxType: 'eu' });
    expect(refusal(plan, country, unknown)).toEqual({ invoice_mapping_unknown_combination: 1 });
    const unknownRate = filled(plan, country, (row) => (row['ratePercent'] === 10 ? (row['ratePercent'] = 13) : undefined));
    expect(refusal(plan, country, unknownRate)).toEqual({ invoice_mapping_unknown_combination: 1, invoice_mapping_undecided: 1 });
    expect(refusal(plan, country, { ...good, combinations: [...good.combinations, { ...(good.combinations[0] as Row) }] })).toEqual({ invoice_mapping_duplicate_combination: 1 });
    expect(refusal(plan, country, buildInvoiceMappingTemplate(plan, country))).toEqual({ invoice_mapping_undecided: 2 });
    expect(refusal(plan, country, filled(plan, country, (row) => (row['ratePercent'] === 10 ? (row['taxCodeKey'] = null) : undefined)))).toEqual({ invoice_mapping_undecided: 1 });
    expect(refusal(plan, country, filled(plan, country, (row) => (row['ratePercent'] === 10 ? (row['category'] = null) : undefined)))).toEqual({ invoice_mapping_undecided: 1 });
    expect(refusal(plan, country, { ...good, combinations: good.combinations.slice(1) })).toEqual({ invoice_mapping_undecided: 1 });
    expect(refusal(plan, country, filled(plan, country, (row) => (row['ratePercent'] === 10 ? (row['category'] = 5) : undefined)))).toEqual({ invoice_mapping_target_invalid: 1 });
  });

  it('refuses a category that is not an income category of the template: unknown, an expense category, a typo', () => {
    expect(refusal(plan, country, filled(plan, country, (row) => (row['ratePercent'] === 10 ? (row['category'] = 'XX:nothing') : undefined)))).toEqual({ invoice_mapping_category_unknown: 1 });
    expect(refusal(plan, country, filled(plan, country, (row) => (row['category'] = 'XX:office')))).toEqual({ invoice_mapping_category_unknown: 2 });
  });

  it('refuses a tax code the country does not list as valid for output tax on a date of use: unknown, input only, not yet valid, no longer valid', () => {
    const only20 = (taxCodeKey: string) => filled(plan, country, (row) => (row['ratePercent'] === 20 ? (row['taxCodeKey'] = taxCodeKey) : undefined));
    expect(refusal(plan, country, only20('XX:missing'))).toEqual({ invoice_mapping_tax_code_invalid: 1 });
    expect(refusal(plan, country, only20('XX:in'))).toEqual({ invoice_mapping_tax_code_invalid: 1 });
    // used from 2026-02-10 to 2026-05-15
    expect(refusal(plan, country, only20('XX:late'))).toEqual({ invoice_mapping_tax_code_invalid: 1 });
    expect(refusal(plan, country, only20('XX:early'))).toEqual({ invoice_mapping_tax_code_invalid: 1 });
    // a code for both directions is fine
    expect(() => apply(plan, country, only20('XX:both'))).not.toThrow();
  });

  it('refuses a tax code whose rate is not the source rate; a code without a rate needs a source whose tax is 0', () => {
    expect(refusal(plan, country, filled(plan, country, (row) => (row['ratePercent'] === 20 ? (row['taxCodeKey'] = 'XX:outred') : undefined)))).toEqual({ invoice_mapping_tax_code_rate_mismatch: 1 });
    expect(refusal(plan, country, filled(plan, country, (row) => (row['ratePercent'] === 20 ? (row['taxCodeKey'] = 'XX:norate') : undefined)))).toEqual({ invoice_mapping_tax_code_rate_mismatch: 1 });
    // a 0 % position with a tax of 0 may take the code without a rate, and a code that computes the tax itself
    const zero = planOf(story((b) => b.invoice({ id: 9003, date: '2026-08-03', status: '200', number: 'RE-2026-0103', positions: [{ rate: 0, net: 10000 }] })));
    const decide = (key: string) => filled(zero, country, (row) => (row['ratePercent'] === 0 ? (row['taxCodeKey'] = key) : undefined));
    expect(() => apply(zero, country, decide('XX:norate'))).not.toThrow();
    expect(() => apply(zero, country, decide('XX:rc'))).not.toThrow();
    expect(refusal(zero, country, decide('XX:out'))).toEqual({ invoice_mapping_tax_code_rate_mismatch: 1 });
  });

  it('counts a refusal by code only: the message of the error holds no value of the file', () => {
    try {
      parseInvoiceMapping(filled(plan, country, (row) => (row['category'] = 'Leaked Category Name')), invoiceCombinations(plan, country), country, { until: plan.cutover, closedThroughYear: 2025 });
      throw new Error('not refused');
    } catch (error) {
      const text = JSON.stringify(error) + String((error as Error).message);
      expect(text).not.toContain('Leaked Category Name');
      expect(text).not.toContain('Corge');
    }
  });
});

describe('the knowledge range of the country', () => {
  const base = withBank(planOf(story()));

  it('plans nothing of an open year the country does not answer for; the year is flagged once, the documents keep their reasons; the run is not refused', () => {
    const country = toy({ from: '2027-01-01', until: '2027-12-31' });
    const result = apply(base, country, { version: 1, until: '2026-11-30', closedThrough: 2025, combinations: [] });
    expect(result.openInvoices).toEqual([]);
    expect(result.openInvoiceYearPlans).toEqual([{ year: 2026, insideKnowledge: false, unpaid: 0, partlyPaid: 0, paid: 0, cancelled: 0, advance: 0, contacts: 0, notPlanned: { open_year_outside_knowledge: base.openInvoiceCandidates.length } }]);
    expect(count(result, 'open_year_outside_knowledge', 'year')).toBe(1);
    expect(count(result, 'open_year_outside_knowledge', 'invoice')).toBe(0);
    expect(invoiceCombinations(base, country)).toEqual([]);
    for (const reason of ['document_in_open_year', 'document_open_at_boundary', 'payment_in_open_year']) expect(count(result, reason), reason).toBe(count(base, reason));
  });

  it('does not flag the year twice when the receipts did: the year is flagged by whoever comes first', () => {
    const country = toy({ from: '2027-01-01', until: '2027-12-31' });
    const receipts = applyAccountMapping(base, parseAccountMapping({ version: 1, until: '2026-11-30', closedThrough: 2025, combinations: [] }, [], country, { until: '2026-11-30', closedThroughYear: 2025 }), country);
    expect(count(receipts, 'open_year_outside_knowledge', 'year')).toBe(1);
    const both = apply(receipts, country, { version: 1, until: '2026-11-30', closedThrough: 2025, combinations: [] });
    expect(count(both, 'open_year_outside_knowledge', 'year')).toBe(1);
    expect(both.openInvoiceYearPlans[0]).toMatchObject({ insideKnowledge: false });
  });

  it('a year half inside is outside; a year that is inside is planned and an invoice dated before the range is flagged on its own', () => {
    expect(apply(base, toy({ from: '2026-07-01' }), { version: 1, until: '2026-11-30', closedThrough: 2025, combinations: [] }).openInvoiceYearPlans[0]).toMatchObject({ year: 2026, insideKnowledge: false });
    const country = toy();
    const result = apply(base, country, filled(base, country));
    expect(result.openInvoiceYearPlans[0]).toMatchObject({ year: 2026, insideKnowledge: true, unpaid: 7, partlyPaid: 1, paid: 1, cancelled: 1, advance: 1 });
    // 8019 is dated 2025-12-20, before what the country knows
    expect(result.openInvoiceYearPlans[0]?.notPlanned).toEqual({
      open_document_before_knowledge_unpaid: 1,
      open_invoice_negative: 1,
      open_invoice_number_duplicate: 2,
      open_invoice_number_missing: 1,
      open_invoice_partly_paid_before_boundary: 1,
      open_invoice_payment_opposite: 1,
      open_invoice_payment_unresolved: 2,
      open_invoice_zero_total: 1,
    });
    // dated before the range and not paid: the reason of the document, not the one of a year
    expect(count(result, 'open_document_before_knowledge_unpaid', 'invoice')).toBe(1);
    expect(count(result, 'open_year_outside_knowledge')).toBe(0);
  });

  it('flags every open year the country does not answer for, also when the range covers one of two', () => {
    const plan = single(
      (b) => {
        b.invoice({ id: 1, date: '2025-05-01', status: '200', positions: [ONE] });
        b.invoice({ id: 2, date: '2026-05-01', status: '200', positions: [ONE] });
      },
      { closedThroughYear: 2024 },
    );
    expect(plan.openYears).toEqual([2025, 2026]);
    const country = toy();
    const result = apply(plan, country, filled(plan, country));
    expect(result.openInvoiceYearPlans.map((year) => [year.year, year.insideKnowledge, year.unpaid, year.notPlanned])).toEqual([
      [2025, false, 0, { open_year_outside_knowledge: 1 }],
      [2026, true, 1, {}],
    ]);
    expect(count(result, 'open_year_outside_knowledge', 'year')).toBe(1);
  });
});

describe('an invoice dated before the range, paid in an open year (ADR-0022, section 3)', () => {
  const paidOld = (b: ExportBuilder): void => {
    b.invoice({ id: 1, date: '2025-12-20', positions: [ONE] });
    b.link({ object: 'Invoice', documentId: 1, transaction: 401, amount: 12000, date: '2026-03-10' });
  };
  /** A mapping made by hand: the same code for every combination. */
  const mappingWith = (plan: ImportPlan, taxCodeKey: string, country = toy()): InvoiceMapping => ({
    targets: new Map(invoiceCombinations(plan, country).map((c) => [invoiceCombinationKey(c.taxType, c.taxSetId, c.smallSettlement, c.rateBp), { category: 'XX:sales', taxCodeKey }])),
  });

  it('is planned in the year of its payment, marked and flagged; its combination is looked at on the payment date', () => {
    const plan = single(paidOld);
    expect(invoiceCombinations(plan, toy())).toMatchObject([{ firstDate: '2026-03-10', lastDate: '2026-03-10' }]);
    const result = applied(plan);
    expect(result.openInvoices).toHaveLength(1);
    expect(result.openInvoices[0]).toMatchObject({ sourceId: '1', state: 'paid', invoiceDate: '2025-12-20', rateFromSource: true });
    expect(count(result, 'open_document_before_knowledge', 'invoice')).toBe(1);
    expect(result.openInvoiceYearPlans[0]).toMatchObject({ paid: 1, notPlanned: {} });
    // a code that is not valid on the payment date is refused by the mapping
    const country = toy();
    expect(refusal(plan, country, filled(plan, country, (row) => (row['taxCodeKey'] = 'XX:late')))).toEqual({ invoice_mapping_tax_code_invalid: 1 });
    // an invoice inside the range is not marked
    expect(applied(single((b) => b.invoice({ id: 2, date: '2026-02-10', status: '200', positions: [ONE] }))).openInvoices[0]?.rateFromSource).toBeUndefined();
  });

  it('is not planned unpaid, partly paid, or paid on or after the cut-over (reason of the document); an advance invoice keeps the reason of the range', () => {
    const unpaid = applied(single((b) => b.invoice({ id: 1, date: '2025-12-20', status: '200', positions: [ONE] })));
    expect(only(unpaid)).toEqual({ planned: [], left: { open_document_before_knowledge_unpaid: 1 } });
    const part = applied(
      single((b) => {
        b.invoice({ id: 1, date: '2025-12-20', positions: [ONE] });
        b.link({ object: 'Invoice', documentId: 1, transaction: 401, amount: 6000, date: '2026-03-10' });
      }),
    );
    expect(only(part)).toEqual({ planned: [], left: { open_document_before_knowledge_payment_unusable: 1 } });
    const later = applied(
      single((b) => {
        b.invoice({ id: 1, date: '2025-12-20', positions: [ONE] });
        b.link({ object: 'Invoice', documentId: 1, transaction: 411, amount: 12000, date: '2026-12-10' });
      }),
    );
    expect(only(later)).toEqual({ planned: [], left: { open_document_before_knowledge_unpaid: 1 } });
    expect(count(later, 'open_document_before_knowledge_unpaid', 'invoice')).toBe(1);
    const advance = applied(
      single((b) => {
        b.invoice({ id: 1, date: '2025-12-20', type: 'AR', positions: [ONE] });
        b.link({ object: 'Invoice', documentId: 1, transaction: 401, amount: 12000, date: '2026-03-10' });
      }),
    );
    expect(only(advance)).toEqual({ planned: [], left: { open_year_outside_knowledge: 1 } });
  });

  it('is not planned when the code is not valid on the payment date, does not fit the rate, or is missing from the mapping', () => {
    const plan = single(paidOld);
    const country = toy();
    expect(only(applyInvoiceMapping(plan, mappingWith(plan, 'XX:late'), country))).toEqual({ planned: [], left: { open_document_before_knowledge_code_unfit: 1 } });
    expect(only(applyInvoiceMapping(plan, mappingWith(plan, 'XX:outred'), country))).toEqual({ planned: [], left: { open_document_before_knowledge_code_unfit: 1 } });
    expect(only(applyInvoiceMapping(plan, mappingWith(plan, 'XX:in'), country)).left).toEqual({ open_document_before_knowledge_code_unfit: 1 });
    expect(only(applyInvoiceMapping(plan, { targets: new Map() }, country)).left).toEqual({ open_document_before_knowledge_code_unfit: 1 });
  });

  it('is not planned with a reverse-charge code: the tax arose in the month of the supply', () => {
    const plan = single(paidOld);
    const result = applyInvoiceMapping(plan, mappingWith(plan, 'XX:rc'), toy());
    expect(only(result)).toEqual({ planned: [], left: { open_document_before_knowledge_tax_at_supply: 1 } });
    expect(count(result, 'open_document_before_knowledge_tax_at_supply', 'invoice')).toBe(1);
    expect(count(result, 'open_document_before_knowledge')).toBe(0);
  });
});

describe('the report and the totals', () => {
  const plan0 = withBank(planOf(story()));
  const country = toy();
  const plan = apply(plan0, country, filled(plan0, country));

  it('says per open year what is planned and what is left, and that a dry run only plans it', () => {
    const report = buildReport(plan, 'dry_run');
    expect(report.planned.openInvoiceYearPlans).toEqual(plan.openInvoiceYearPlans);
    expect(report.planned.openInvoiceTotals).toEqual({ contacts: 2, numberFormats: plan.invoiceNumberFormats.length, cancellationNumberFormats: 1 });
    const text = formatReport(report);
    expect(text).toContain('plan for open invoices (planned, nothing is written):');
    expect(text).toMatch(/^ {4}2026: 10 invoices planned \(7 unpaid, 1 partly paid, 1 paid, 1 cancelled; 1 advance invoices among them\), 2 contacts; not planned: open_document_before_knowledge_unpaid 1, open_invoice_negative 1, /m);
    // the cancellation invoice 8005 is planned with 8004: it is not left for later
    expect(text).not.toContain('open_invoice_cancellation [flagged]');
    expect(text).toContain('open_invoice_advance [flagged] invoice: 1');
    expect(text).toContain('contacts of the planned invoices: 2; number formats recognised: 3; cancellation number formats: 1');
    // a real run applies them (runner-invoices.test.ts): the plan is no longer said to be not applied
    expect(formatReport(buildReport(plan, 'applied'))).toContain('plan for open invoices:');
    expect(formatReport(buildReport(plan, 'applied'))).not.toContain('not applied yet');
    // without a mapping nothing of this is said
    const without = buildReport(plan0, 'dry_run');
    expect(without.planned).not.toHaveProperty('openInvoiceYearPlans');
    expect(formatReport(without)).not.toContain('plan for open invoices');
  });

  it('holds nothing of the account in the report or on the console: no name, number, address, contact, text, category or tax code', () => {
    const visible = JSON.stringify(buildReport(plan, 'dry_run')) + formatReport(buildReport(plan, 'dry_run')) + JSON.stringify(buildReport(plan, 'applied')) + formatReport(buildReport(plan, 'applied'));
    for (const secret of [...FIXTURE_SECRETS, 'Plover Girokonto', BANK_IBAN, 'XX:sales', 'XX:out', 'XX:outred', 'RE-2026-0010', 'ST-2026-0001', 'RE-2025-0301', 'KD-4712', 'Waldo Fred', 'invoice-8003.pdf']) {
      expect(visible, secret).not.toContain(secret);
    }
  });

  it('adds blocks of the planned open invoices per year, per category and tax code, and the number formats; leaves them out without a mapping', () => {
    const totals = buildTotals(plan, new Date('2026-11-29T10:00:00Z'));
    expect(totals.openInvoices?.years).toEqual([{ year: 2026, unpaid: 7, partlyPaid: 1, paid: 1, cancelled: 1, cancelledGross: '120.00', net: '1010.00', tax: '188.50', gross: '1198.50', paidBeforeUntil: '160.00', stillOpen: '1038.50' }]);
    expect(totals.openInvoices?.byCode).toEqual([
      { year: 2026, categoryKey: 'XX:sales', taxCodeKey: 'XX:out', net: '875.00', tax: '175.00', lines: 10 },
      { year: 2026, categoryKey: 'XX:sales', taxCodeKey: 'XX:outred', net: '135.00', tax: '13.50', lines: 1 },
    ]);
    expect(totals.openInvoices?.numbers.map((n) => [n.prefix, n.invoicesInExport, n.highestInExport, n.invoicesPlanned, n.highestPlanned])).toEqual([
      ['RE-2025-', 3, 'RE-2025-0301', 0, ''],
      ['RE-2026-', 20, 'RE-2026-0025', 10, 'RE-2026-0022'],
      ['ST-2026-', 1, 'ST-2026-0001', 0, ''],
    ]);
    expect(totals.openInvoices?.cancellationNumbers).toEqual([{ prefix: 'ST-2026-', suffix: '', width: 4, invoicesInExport: 1, highestInExport: 'ST-2026-0001', invoicesPlanned: 1, highestPlanned: 'ST-2026-0001' }]);
    // a cancelled invoice is counted and in no sum: not open, not paid, not in the lines by category
    expect(totals.openInvoices?.years[0]).toMatchObject({ cancelled: 1, stillOpen: '1038.50' });
    const csv = totalsToCsv(totals);
    for (const block of ['# open_invoices_planned_not_applied', '# open_invoices_by_code', '# invoice_number_formats', '# cancellation_number_formats']) expect(csv).toContain(block);
    expect(totalsToJson(totals)).toContain('"openInvoices"');
    expect(totalsRowCount(totals)).toBeGreaterThan(totalsRowCount(buildTotals(plan0, new Date())));
    const without = buildTotals(plan0, new Date());
    expect(without.openInvoices).toBeUndefined();
    expect(totalsToCsv(without)).not.toContain('open_invoices');
  });
});

describe('the closed years', () => {
  it('are planned as before with an invoice mapping on an export that has no open year', () => {
    const exported = story();
    const plain = buildPlan(toExportData(exported), fileChecksOf(exported), { cutover: '2026-01-01', closedThroughYear: 2025, today: '2026-11-26' });
    const country = toy();
    const mapped = apply(plain, country, { version: 1, until: '2026-01-01', closedThrough: 2025, combinations: [] });
    expect(mapped.openInvoices).toEqual([]);
    expect(mapped.openInvoiceYearPlans).toEqual([]);
    for (const key of ['receipts', 'entries', 'accounts', 'years', 'problems'] as const) expect(mapped[key], key).toEqual(plain[key]);
  });

  it('are not changed by a plan of invoices: receipts, entries and the reasons of today are the same with and without the mapping', () => {
    const plan = withBank(planOf(story()));
    const country = toy();
    const result = apply(plan, country, filled(plan, country));
    for (const key of ['receipts', 'entries', 'accounts', 'years', 'excluded', 'closeYears'] as const) expect(result[key], key).toEqual(plan[key]);
    const today = (p: ImportPlan) => p.problems.filter((problem) => !problem.reason.startsWith('open_') && !problem.reason.startsWith('file_') && problem.reason !== 'field_truncated');
    expect(today(result)).toEqual(today(plan));
  });
});
