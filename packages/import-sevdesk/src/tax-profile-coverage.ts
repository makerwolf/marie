/**
 * The check before the first write: every open year the run books payments into needs a tax profile in force for the whole year, or the
 * bookings fail one by one with `no_tax_profile` (posting by payment date). Pure: the periods come from the caller (`tax_profile.list`).
 */
import type { ImportPlan } from './plan.js';

/** The part of a tax profile period the check needs. `validTo` is exclusive; null: open-ended. */
export interface TaxProfileSpan {
  readonly validFrom: string;
  readonly validTo: string | null;
}

/** The code of the refusal, in the runner, the command line and the import draft. */
export const TAX_PROFILE_MISSING = 'import_tax_profile_missing';

const yearOf = (isoDate: string): number => Number(isoDate.slice(0, 4));

/** The open years of the plan that the run books into, by payment date (paid receipts, paid or partly paid invoices, planned settlements). */
export function bookingYearsOf(plan: ImportPlan): number[] {
  const years = new Set<number>();
  for (const receipt of plan.openReceipts) {
    if (receipt.state !== 'paid' || receipt.hasAsset === true) continue;
    for (const payment of receipt.payments) {
      if (payment.settlement === undefined) years.add(yearOf(payment.date));
    }
  }
  for (const invoice of plan.openInvoices) {
    if (invoice.state !== 'paid' && invoice.state !== 'partly_paid') continue;
    for (const payment of invoice.payments) {
      if (payment.settlement === undefined) years.add(yearOf(payment.date));
    }
  }
  for (const payment of plan.taxOfficePayments) if (payment.kind === 'vat' || payment.kind === 'parts') years.add(yearOf(payment.date));
  for (const settlement of plan.settlements) {
    if (settlement.status === 'planned' && settlement.paymentDate !== null) years.add(yearOf(settlement.paymentDate));
  }
  return [...years].sort((a, b) => a - b);
}

export interface StartDateProposal {
  /** The proposed start date of the organization (ISO date): 1 January of the earliest open year of the plan, else the cut-over date. */
  readonly proposed: string;
  /** The latest start date the import accepts (ISO date): 1 January of the earliest year it books payments into, else the cut-over date. Never before `proposed`. */
  readonly latest: string;
}

/**
 * The start date of the organization as the export suggests it (ADR-0033, section 1). The import refuses a run unless tax profiles cover each year
 * it books into in full (`import_tax_profile_missing`), and a period cannot be started before an existing one, so a start after `latest`
 * could never be repaired. `proposed` is never after `latest`.
 */
export function startDateProposalOf(plan: ImportPlan): StartDateProposal {
  const openYears = plan.years.filter((year) => year.mode === 'open').map((year) => year.year);
  const bookingYears = bookingYearsOf(plan);
  const latest = bookingYears[0] === undefined ? plan.cutover : `${bookingYears[0]}-01-01`;
  const earliestOpen = openYears.length === 0 ? undefined : Math.min(...openYears);
  const proposed = earliestOpen === undefined ? plan.cutover : `${earliestOpen}-01-01`;
  return { proposed: proposed > latest ? latest : proposed, latest };
}

/** True when the periods cover every day of the year, without a gap. */
function covers(periods: readonly TaxProfileSpan[], year: number): boolean {
  const end = `${year + 1}-01-01`;
  let reached = `${year}-01-01`;
  for (const period of [...periods].sort((a, b) => (a.validFrom < b.validFrom ? -1 : a.validFrom > b.validFrom ? 1 : 0))) {
    if (period.validFrom > reached) return false;
    if (period.validTo === null) return true;
    if (period.validTo > reached) reached = period.validTo;
    if (reached >= end) return true;
  }
  return reached >= end;
}

/** The years (ascending) among `years` that no tax profile covers in full. */
export function yearsWithoutTaxProfile(years: readonly number[], periods: readonly TaxProfileSpan[]): number[] {
  return years.filter((year) => !covers(periods, year));
}

/** The years the run books into that have no tax profile in force; empty when the run may start. */
export function taxProfileGapsOf(plan: ImportPlan, periods: readonly TaxProfileSpan[]): number[] {
  return yearsWithoutTaxProfile(bookingYearsOf(plan), periods);
}

/**
 * What a person can do today: `tax_profile.set` only appends after the start of the latest period, so a period can be set only while the
 * organization has none yet (then from 1 January of the first year); with one that starts too late there is no way yet.
 */
export function taxProfileGapMessage(years: readonly number[], periods: readonly TaxProfileSpan[]): string {
  const base = `No tax profile covers the open year(s) ${years.join(', ')}; bookings into them would fail.`;
  return periods.length === 0
    ? `${base} Set a tax profile that starts on 1 January ${years[0]} (tax_profile.set) and run the import again.`
    : `${base} The existing tax profile starts too late and a period cannot be started before an existing one, so there is no way to fix this yet.`;
}
