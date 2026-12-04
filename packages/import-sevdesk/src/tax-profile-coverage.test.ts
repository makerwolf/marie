import { describe, expect, it } from 'vitest';
import type { ImportPlan } from './plan.js';
import { bookingYearsOf, taxProfileGapMessage, taxProfileGapsOf, yearsWithoutTaxProfile } from './tax-profile-coverage.js';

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
) => ({ openReceipts, openInvoices, settlements }) as unknown as ImportPlan;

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
