/**
 * Years imported as closed or left open (ADR-0022, section 1): the boundary after the last closed year, the reasons that
 * come with it, and the summary per year. Open years are recognised and counted here, not imported.
 */
import { describe, expect, it } from 'vitest';
import { buildPlan, PlanOptionsError, type ImportPlan, type PlanOptions } from './plan.js';
import { REASONS, type ReasonCode } from './reasons.js';
import { ExportBuilder, fileChecksOf, syntheticExport, toExportData, type SyntheticExport } from './testing.js';

const TODAY = '2026-11-26';
const options = (cutover: string, closedThroughYear: number | null): PlanOptions => ({ cutover, closedThroughYear, today: TODAY });
const planOf = (exported: SyntheticExport, opts: PlanOptions): ImportPlan => buildPlan(toExportData(exported), fileChecksOf(exported), opts);
const count = (plan: ImportPlan, reason: ReasonCode, kind?: string): number =>
  plan.problems.filter((problem) => problem.reason === reason && (kind === undefined || problem.kind === kind)).reduce((sum, problem) => sum + problem.count, 0);

function small(build: (b: ExportBuilder) => void): SyntheticExport {
  const b = new ExportBuilder();
  b.accountingType(101, 'Zzyzx Papier', '6000');
  b.checkAccount(201, 'Fixture Bank Alpha').transaction(301, 201, '2024-03-10');
  build(b);
  return b.build();
}
const empty = small(() => undefined);

/** A voucher (net 10.00, gross 12.00) with its payments as `[cents, date]`; with none it is unpaid. */
const voucher = (b: ExportBuilder, id: number, date: string, payments: Array<[number, string]> = [], net = 1000): void => {
  b.voucher({ id, date, status: payments.length === 0 ? '100' : '1000', positions: [{ account: 101, rate: 20, net }] });
  for (const [amount, on] of payments) b.link({ object: 'Voucher', documentId: id, transaction: 301, amount, date: on });
};

// closed through 2024, the old system was used up to 2026-01-01: 2025 is the one open year
const THROUGH_2024 = options('2026-01-01', 2024);

describe('the choice and the boundary', () => {
  it('takes any calendar date as the cut-over, and refuses what is not one', () => {
    expect(() => planOf(empty, options('2026-07-01', 2025))).not.toThrow();
    for (const bad of ['x', '2026-02-30', '2026-1-1', '2026-13-01', '']) expect(() => planOf(empty, options(bad, 2025)), bad).toThrow(PlanOptionsError);
  });

  it('refuses a last closed year whose 31 December is not before the cut-over', () => {
    expect(() => planOf(empty, options('2026-01-01', 2026))).toThrow(PlanOptionsError);
    expect(() => planOf(empty, options('2026-07-01', 2026))).toThrow(PlanOptionsError);
    expect(() => planOf(empty, options('2026-12-31', 2026))).toThrow(PlanOptionsError);
    expect(() => planOf(empty, options('2027-01-01', 2026))).not.toThrow();
    expect(() => planOf(empty, options('2026-01-01', 1999))).toThrow(PlanOptionsError);
    expect(() => planOf(empty, options('2026-01-01', 2025.5))).toThrow(PlanOptionsError);
  });

  it('lists the open years: after the last closed year up to the year of the last day before the cut-over', () => {
    const plan = planOf(empty, options('2026-07-01', 2023));
    expect(plan).toMatchObject({ closedThroughYear: 2023, openYears: [2024, 2025, 2026] });
    expect(plan.years.map((year) => [year.year, year.mode])).toEqual([[2024, 'open'], [2025, 'open'], [2026, 'open']]);
    expect(planOf(empty, options('2026-01-01', 2023)).openYears).toEqual([2024, 2025]);
    expect(planOf(empty, options('2026-01-02', 2025)).openYears).toEqual([2026]);
    expect(planOf(empty, options('2026-01-01', 2025)).openYears).toEqual([]);
  });

  it('closes only the years up to the last closed year, from the earliest imported one', () => {
    const exp = small((b) => {
      voucher(b, 1, '2023-05-01', [[1200, '2023-06-01']]);
      voucher(b, 2, '2024-05-01', [[1200, '2024-06-01']]);
    });
    expect(planOf(exp, options('2026-01-01', 2024)).closeYears).toEqual([2023, 2024]);
    expect(planOf(exp, options('2026-01-01', 2023)).closeYears).toEqual([2023]);
    // years between the earliest record and the last closed year close too, as before
    expect(planOf(exp, options('2027-01-01', 2025)).closeYears).toEqual([2023, 2024, 2025]);
    const none = planOf(exp, options('2026-01-01', null));
    expect(none.closeYears).toEqual([]);
    expect(none.entries).toEqual([]);
    expect(none.receipts).toEqual([]);
  });

  it('with no closed year everything is left for open years, which start at the first year with anything in scope', () => {
    const exp = small((b) => {
      voucher(b, 1, '2023-05-01', [[1200, '2023-06-01']]);
      voucher(b, 2, '2025-05-01');
    });
    const plan = planOf(exp, options('2026-01-01', null));
    expect(plan.closedThroughYear).toBeNull();
    expect(plan.openYears).toEqual([2023, 2024, 2025]);
    expect(plan.years.map((year) => [year.year, year.mode, year.documentsLater, year.paymentsLater])).toEqual([
      [2023, 'open', 1, 1],
      [2024, 'open', 0, 0],
      [2025, 'open', 1, 0],
    ]);
    expect(planOf(empty, options('2026-01-01', null)).openYears).toEqual([]);
  });

  it('with a mid-year cut-over the year it lies in is open, and the day itself is out of scope', () => {
    const exp = small((b) => {
      voucher(b, 1, '2025-05-01', [[1200, '2025-06-01']]);
      voucher(b, 2, '2026-03-01', [[1200, '2026-03-10']]); // in the open year
      voucher(b, 3, '2026-06-30', [[1200, '2026-06-30']]); // on the cut-over: not in scope
      voucher(b, 4, '2026-06-29', [[1200, '2026-06-29']]); // the last day before it: in the open year
    });
    const plan = planOf(exp, options('2026-06-30', 2025));
    expect(plan.openYears).toEqual([2026]);
    expect(plan.receipts.map((receipt) => receipt.sourceId)).toEqual(['1']);
    expect(count(plan, 'payment_in_open_year', 'payment')).toBe(2);
    // the payment on the cut-over belongs to a document that is out of scope as a whole: only the document is counted, as before
    expect(count(plan, 'payment_after_cutover', 'payment')).toBe(0);
    expect(count(plan, 'document_after_cutover', 'voucher')).toBe(1);
    expect(count(plan, 'document_in_open_year', 'voucher')).toBe(2);
    expect(plan.years.find((year) => year.year === 2026)).toMatchObject({ mode: 'open', documentsLater: 2, paymentsLater: 2 });
  });
});

describe('the reasons at the boundary, one rule at a time', () => {
  it('payment_in_open_year: a payment dated from the boundary up to before the cut-over is not imported', () => {
    const plan = planOf(small((b) => voucher(b, 1, '2024-05-01', [[600, '2024-06-01'], [600, '2025-03-01']])), THROUGH_2024);
    expect(plan.entries.map((entry) => entry.entryDate)).toEqual(['2024-06-01']);
    expect(count(plan, 'payment_in_open_year', 'payment')).toBe(1);
    expect(count(plan, 'payment_after_cutover')).toBe(0);
    expect(plan.excluded).toContainEqual({ reason: 'payment_in_open_year', kind: 'payment', year: 2025, amount: 600 });
    expect(plan.years.find((year) => year.year === 2025)).toMatchObject({ mode: 'open', paymentsLater: 1, documentsLater: 0 });
  });

  it('payment_after_cutover keeps its meaning: the day before the cut-over is in the open year, the day itself is not', () => {
    const plan = planOf(small((b) => voucher(b, 1, '2024-05-01', [[400, '2024-06-01'], [400, '2025-12-31'], [400, '2026-01-01']])), THROUGH_2024);
    expect(count(plan, 'payment_in_open_year', 'payment')).toBe(1);
    expect(count(plan, 'payment_after_cutover', 'payment')).toBe(1);
  });

  it('document_in_open_year: a document dated in an open year with no payment before the boundary is not imported', () => {
    const exp = small((b) => {
      voucher(b, 1, '2025-03-01'); // unpaid
      voucher(b, 2, '2025-03-02', [[1200, '2025-04-01']]); // paid in the open year
      b.invoice({ id: 3, date: '2025-05-01', positions: [{ rate: 20, net: 1000 }], status: '200' });
    });
    const plan = planOf(exp, THROUGH_2024);
    expect(plan.receipts).toEqual([]);
    expect(plan.entries).toEqual([]);
    expect(count(plan, 'document_in_open_year', 'voucher')).toBe(2);
    expect(count(plan, 'document_in_open_year', 'invoice')).toBe(1);
    expect(count(plan, 'payment_in_open_year', 'payment')).toBe(1); // the payment of a skipped document is still counted
    expect(count(plan, 'document_open_at_boundary')).toBe(0);
    expect(plan.years).toEqual([{ year: 2025, mode: 'open', receipts: 0, receiptsWithFile: 0, entries: 0, documentsLater: 3, paymentsLater: 1 }]);
    expect(plan.closeYears).toEqual([]);
  });

  it('a document dated in an open year but paid before it is imported like any other', () => {
    const plan = planOf(small((b) => voucher(b, 1, '2025-02-01', [[1200, '2024-12-20']])), THROUGH_2024);
    expect(plan.receipts.map((receipt) => receipt.sourceId)).toEqual(['1']);
    expect(plan.entries.map((entry) => entry.entryDate)).toEqual(['2024-12-20']);
    expect(plan.years.find((year) => year.year === 2025)).toMatchObject({ mode: 'open', receipts: 1, documentsLater: 0 });
    expect(plan.closeYears).toEqual([2024]);
  });

  it('document_open_at_boundary: a document dated before the boundary with no payment before it is not imported', () => {
    const exp = small((b) => {
      voucher(b, 1, '2024-05-01'); // unpaid
      voucher(b, 2, '2024-05-02', [[1200, '2025-03-01']]); // paid in the open year
      voucher(b, 3, '2024-05-03', [[1200, '2026-02-01']]); // paid after the cut-over
      b.invoice({ id: 4, date: '2024-05-04', positions: [{ rate: 20, net: 1000 }], status: '200' });
    });
    const plan = planOf(exp, THROUGH_2024);
    expect(plan.receipts).toEqual([]);
    expect(plan.entries).toEqual([]);
    expect(count(plan, 'document_open_at_boundary', 'voucher')).toBe(3);
    expect(count(plan, 'document_open_at_boundary', 'invoice')).toBe(1);
    expect(plan.excluded).toContainEqual({ reason: 'document_open_at_boundary', kind: 'voucher', year: 2024, amount: 1200 });
    // the payment in the open year of an old document is what the open year needs: it is counted there
    expect(plan.years.find((year) => year.year === 2025)).toMatchObject({ mode: 'open', paymentsLater: 1 });
    expect(count(plan, 'document_in_open_year')).toBe(0);
  });

  it('document_unpaid is gone: a document without a payment is skipped by its date, never flagged', () => {
    expect(Object.keys(REASONS)).not.toContain('document_unpaid');
    const plan = planOf(
      small((b) => {
        voucher(b, 1, '2024-05-01');
        voucher(b, 2, '2025-05-01');
        voucher(b, 3, '2026-05-01');
      }),
      THROUGH_2024,
    );
    const documentReasons = plan.problems.filter((problem) => problem.reason.startsWith('document_')).map((problem) => problem.reason);
    expect(documentReasons.sort()).toEqual(['document_after_cutover', 'document_in_open_year', 'document_open_at_boundary']);
  });

  it('document_partly_paid_at_boundary: paid partly before the boundary and partly after it, imported with the early payments and flagged', () => {
    const exp = small((b) => {
      voucher(b, 1, '2024-05-01', [[500, '2024-06-01'], [700, '2025-02-01']]); // the later part in the open year
      voucher(b, 2, '2024-05-02', [[500, '2024-06-02'], [700, '2026-02-01']]); // the later part after the cut-over
      voucher(b, 3, '2024-05-03', [[1200, '2024-06-03']]); // paid in full: no flag
      voucher(b, 4, '2024-05-04', [[500, '2024-06-04']]); // partly paid, nothing later is known: no flag
    });
    const plan = planOf(exp, THROUGH_2024);
    expect(plan.receipts.map((receipt) => receipt.sourceId)).toEqual(['1', '2', '3', '4']);
    expect(plan.entries).toHaveLength(4);
    expect(count(plan, 'document_partly_paid_at_boundary', 'voucher')).toBe(2);
    expect(REASONS.document_partly_paid_at_boundary.disposition).toBe('flagged');
  });

  it('a document with nothing to pay is imported before the boundary and left for the open year after it', () => {
    const exp = small((b) => {
      b.voucher({ id: 1, date: '2024-05-01', positions: [{ account: 101, rate: 20, net: 0 }] });
      b.voucher({ id: 2, date: '2025-05-01', positions: [{ account: 101, rate: 20, net: 0 }] });
    });
    const plan = planOf(exp, THROUGH_2024);
    expect(plan.receipts.map((receipt) => receipt.sourceId)).toEqual(['1']);
    expect(count(plan, 'document_in_open_year', 'voucher')).toBe(1);
  });

  it('refusals of payments stay visible when their document is not imported', () => {
    const exp = small((b) => {
      voucher(b, 1, '2024-05-01', [[-1000, '2024-06-01']]); // the sign of a refund
      voucher(b, 2, '2025-05-01', [[-1000, '2025-06-01']]);
    });
    const plan = planOf(exp, THROUGH_2024);
    expect(count(plan, 'payment_opposite_direction', 'payment')).toBe(2);
    expect(count(plan, 'document_open_at_boundary', 'voucher')).toBe(1);
    expect(count(plan, 'document_in_open_year', 'voucher')).toBe(1);
  });

  it('a payment larger than the voucher is imported up to the open amount in a closed year; the excess is reported and not booked', () => {
    const exp = small((b) => {
      voucher(b, 1, '2024-05-01', [[5000, '2024-06-01']]); // more than the voucher (12.00)
      voucher(b, 2, '2024-05-02', [[1200, '2024-06-01'], [800, '2024-06-02']]); // paid in full, then once more
      voucher(b, 3, '2025-05-01', [[5000, '2025-06-01']]);
    });
    const plan = planOf(exp, THROUGH_2024);
    expect(plan.receipts.map((receipt) => receipt.sourceId)).toEqual(['1', '2']);
    expect(plan.entries.map((entry) => [entry.receiptSourceId, entry.lines.find((line) => line.accountRef.kind === 'check_account')?.amount])).toEqual([['1', -1200], ['2', -1200]]);
    expect(count(plan, 'payment_exceeds_document', 'payment')).toBe(2); // voucher 1 and the open-year voucher 3
    expect(count(plan, 'payment_document_already_paid', 'payment')).toBe(1);
    expect(count(plan, 'document_in_open_year', 'voucher')).toBe(1);
  });

  it('the new reasons have the dispositions the notes say', () => {
    expect(REASONS.payment_in_open_year.disposition).toBe('skipped');
    expect(REASONS.document_in_open_year.disposition).toBe('skipped');
    expect(REASONS.document_open_at_boundary.disposition).toBe('skipped');
  });
});

describe('closed through 2025, cut-over on 1 January 2026: what it was before', () => {
  it('has no open year, closes 2023 to 2025 and imports the payment of every document dated before the cut-over', () => {
    const exp = syntheticExport();
    const plan = planOf(exp, options('2026-01-01', 2025));
    expect(plan.openYears).toEqual([]);
    expect(plan.closeYears).toEqual([2023, 2024, 2025]);
    expect(plan.years.every((year) => year.mode === 'closed' && year.documentsLater === 0 && year.paymentsLater === 0)).toBe(true);
    for (const reason of ['payment_in_open_year', 'document_in_open_year'] as const) expect(count(plan, reason), reason).toBe(0);
    expect(plan.entries.every((entry) => entry.entryDate < '2026-01-01')).toBe(true);
    // the entries are those of a plan whose cut-over lies a year later, less what that plan takes from 2026
    const wider = planOf(exp, options('2027-01-01', 2025));
    expect(wider.entries.filter((entry) => entry.entryDate < '2026-01-01')).toEqual(plan.entries);
  });
});
