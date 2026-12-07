import { describe, expect, it } from 'vitest';
import type { ImportPlan } from './plan.js';
import { bookingYearsOf, startDateProposalOf, taxProfileGapMessage, taxProfileGapsOf, yearsWithoutTaxProfile } from './tax-profile-coverage.js';

const openReceipt = (opts: { state: 'paid' | 'unpaid'; planYear: number; paymentDates?: readonly string[]; hasAsset?: boolean; settlement?: string }) => ({
  state: opts.state,
  planYear: opts.planYear,
  ...(opts.hasAsset !== undefined && { hasAsset: opts.hasAsset }),
  payments: (opts.paymentDates ?? []).map((date) => ({ date, amount: 100, transactionId: null, checkAccountId: null, ...(opts.settlement !== undefined && { settlement: opts.settlement }) })),
});
const openInvoice = (opts: { state: 'paid' | 'partly_paid' | 'unpaid' | 'cancelled'; planYear: number; paymentDates?: readonly string[]; settlement?: string }) => ({
  state: opts.state,
  planYear: opts.planYear,
  payments: (opts.paymentDates ?? []).map((date) => ({ date, amount: 100, transactionId: null, checkAccountId: null, ...(opts.settlement !== undefined && { settlement: opts.settlement }) })),
});
const settlement = (status: 'planned' | 'part_not_planned' | 'dates_differ', paymentDate: string | null) => ({ status, paymentDate });

const planOf = (
  openReceipts: ReturnType<typeof openReceipt>[],
  openInvoices: ReturnType<typeof openInvoice>[],
  settlements: ReturnType<typeof settlement>[] = [],
  taxOfficePayments: Array<{ date: string; kind?: string }> = [],
) => ({ openReceipts, openInvoices, settlements, taxOfficePayments }) as unknown as ImportPlan;

describe('the years a run books into', () => {
  it('uses payment dates of paid receipts, paid or partly paid invoices, and planned settlements', () => {
    const plan = planOf(
      [
        openReceipt({ state: 'paid', planYear: 2025, paymentDates: ['2026-01-10'] }), // document year 2025, booked in 2026
        openReceipt({ state: 'unpaid', planYear: 2027, paymentDates: [] }),
        openReceipt({ state: 'paid', planYear: 2024, paymentDates: ['2024-05-01'], hasAsset: true }), // asset receipts are left in review, never booked
        openReceipt({ state: 'paid', planYear: 2023, paymentDates: ['2023-08-01'], settlement: 'tx-ignore' }), // booked via settlement, not standalone
      ],
      [
        openInvoice({ state: 'partly_paid', planYear: 2024, paymentDates: ['2025-12-20', '2026-01-15'] }),
        openInvoice({ state: 'paid', planYear: 2025, paymentDates: ['2026-02-01'] }),
        openInvoice({ state: 'unpaid', planYear: 2028, paymentDates: [] }),
        openInvoice({ state: 'cancelled', planYear: 2029, paymentDates: [] }),
      ],
      [
        settlement('planned', '2026-03-15'),
        settlement('part_not_planned', '2022-04-01'),
        settlement('dates_differ', null),
      ],
    );
    expect(bookingYearsOf(plan)).toEqual([2025, 2026]);
  });

  it('counts the payments to and from the tax office, which are booked on their payment date', () => {
    expect(bookingYearsOf(planOf([], [], [], [{ date: '2027-02-10', kind: 'vat' }, { date: '2026-05-01', kind: 'vat' }, { date: '2024-01-01', kind: 'private' }, { date: '2023-01-01', kind: 'income_tax' }]))).toEqual([2026, 2027]);
  });
});

describe('the start date proposed from the export', () => {
  const withYears = (years: Array<{ year: number; mode: 'open' | 'closed' }>, cutover: string, base: ImportPlan) => ({ ...base, cutover, years }) as unknown as ImportPlan;

  it('proposes 1 January of the earliest open year, and allows 1 January of the earliest year with a booked payment', () => {
    const base = planOf([openReceipt({ state: 'paid', planYear: 2025, paymentDates: ['2026-02-10'] })], []);
    const plan = withYears([{ year: 2024, mode: 'closed' }, { year: 2025, mode: 'open' }, { year: 2026, mode: 'open' }], '2026-12-01', base);
    expect(startDateProposalOf(plan)).toEqual({ proposed: '2025-01-01', latest: '2026-01-01' });
  });

  it('never proposes a date after the latest one', () => {
    const base = planOf([openReceipt({ state: 'paid', planYear: 2024, paymentDates: ['2025-03-01'] })], []);
    const plan = withYears([{ year: 2026, mode: 'open' }], '2026-12-01', base);
    expect(startDateProposalOf(plan)).toEqual({ proposed: '2025-01-01', latest: '2025-01-01' });
  });

  it('falls back to the cut-over date without open years or booked payments', () => {
    const plan = withYears([{ year: 2025, mode: 'closed' }], '2026-01-01', planOf([], []));
    expect(startDateProposalOf(plan)).toEqual({ proposed: '2026-01-01', latest: '2026-01-01' });
  });

  it('takes the latest from the cut-over date when open years exist but nothing is booked', () => {
    const plan = withYears([{ year: 2026, mode: 'open' }], '2026-12-01', planOf([], []));
    expect(startDateProposalOf(plan)).toEqual({ proposed: '2026-01-01', latest: '2026-12-01' });
  });
});

describe('tax profile coverage', () => {
  it('needs a period that covers the whole year', () => {
    expect(yearsWithoutTaxProfile([2026], [])).toEqual([2026]);
    expect(yearsWithoutTaxProfile([2026], [{ validFrom: '2026-01-01', validTo: null }])).toEqual([]);
    expect(yearsWithoutTaxProfile([2025, 2026], [{ validFrom: '2026-01-01', validTo: null }])).toEqual([2025]);
    expect(yearsWithoutTaxProfile([2026], [{ validFrom: '2026-03-01', validTo: null }])).toEqual([2026]);
    expect(yearsWithoutTaxProfile([2026], [{ validFrom: '2020-01-01', validTo: '2026-03-01' }])).toEqual([2026]);
  });

  it('accepts periods that follow each other, and finds a gap between them', () => {
    expect(yearsWithoutTaxProfile([2026], [{ validFrom: '2025-06-01', validTo: '2026-07-01' }, { validFrom: '2026-07-01', validTo: null }])).toEqual([]);
    expect(yearsWithoutTaxProfile([2026], [{ validFrom: '2025-06-01', validTo: '2026-07-01' }, { validFrom: '2026-08-01', validTo: null }])).toEqual([2026]);
  });

  it('is empty for a plan with nothing booked', () => {
    expect(taxProfileGapsOf(planOf([], []), [])).toEqual([]);
  });

  it('names the years, and says what can be done only where a way exists', () => {
    expect(taxProfileGapMessage([2025, 2026], [])).toContain('1 January 2025');
    expect(taxProfileGapMessage([2025], [{ validFrom: '2026-01-01', validTo: null }])).toContain('no way to fix this yet');
  });
});
