import { describe, expect, it } from 'vitest';
import type { ImportPlan } from './plan.js';
import { bookingYearsOf, taxProfileGapMessage, taxProfileGapsOf, yearsWithoutTaxProfile } from './tax-profile-coverage.js';

const open = (year: number, paid: number) => ({ year, insideKnowledge: true, unpaid: 0, paid, notPlanned: {} });
const openInvoice = (year: number, paid: number, partlyPaid: number) => ({ year, insideKnowledge: true, unpaid: 0, partlyPaid, paid });
const planOf = (receipts: ReturnType<typeof open>[], invoices: ReturnType<typeof openInvoice>[]) => ({ openYearPlans: receipts, openInvoiceYearPlans: invoices }) as unknown as ImportPlan;

describe('the years a run books into', () => {
  it('are the open years with a paid receipt or a paid or partly paid invoice', () => {
    const plan = planOf([open(2026, 1), open(2027, 0)], [openInvoice(2025, 0, 1), openInvoice(2026, 2, 0), openInvoice(2028, 0, 0)]);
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
