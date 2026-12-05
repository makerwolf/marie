/**
 * The proposal of a booking of kind `tax_office` for a bank transaction that was recognised as a tax-office movement (the country module
 * recognises it and reads the remittance). Pure and country-neutral: it knows the four parts of the tax account (`tax-account.ts`) and
 * what the country module's codes mean for them. Fixed rules, no model; nothing is booked: the proposal only prefills what a person (or an
 * agent) then confirms with `bank_transaction.book`.
 *
 *   U  (kind vat)                 -> part `vat`
 *   E  (kind income_tax)          -> part `income_tax`
 *   ZI (kind income_tax_charges)  -> part `income_tax_charges`
 *   ST, SZA, SZB, SZC (charges)   -> no part: a surcharge may belong to the VAT (a business expense) or to the income tax (private), so
 *                                    the person chooses; `vat_charges` is never proposed on its own
 *   several parts                 -> one entry per part, amounts left for the person
 *   unknown code or none          -> a tax-office movement without parts
 * A stored VAT return of the period (the parsed one, else any submitted return) whose payable amount equals the transaction adds the part
 * `vat` with that amount.
 */
import type { TaxPart } from './tax-account.js';

export interface TaxSegment {
  readonly code: string;
  readonly kind: 'vat' | 'income_tax' | 'income_tax_charges' | 'charges' | 'other';
  readonly period: { readonly kind: 'month' | 'quarter' | 'year'; readonly year: number; readonly month?: number; readonly quarter?: number } | null;
}

/** A submitted return with what it says is payable (positive) or refundable (negative), in minor units. */
export interface FilingPayable {
  readonly id: string;
  readonly from: string;
  readonly to: string;
  readonly payable: number;
}

export type TaxOfficeReason =
  | { readonly code: 'tax_office_name'; readonly text: string }
  | { readonly code: 'tax_office_iban'; readonly iban: string; readonly basis: 'iban' | 'iban_other_period' | 'iban_form'; readonly text: string }
  | { readonly code: 'remittance_code'; readonly settlementCode: string; readonly period: string | null; readonly text: string }
  | { readonly code: 'charges_choose_tax'; readonly settlementCode: string; readonly text: string }
  | { readonly code: 'unknown_code'; readonly settlementCode: string; readonly text: string }
  | { readonly code: 'no_code'; readonly text: string }
  | { readonly code: 'several_parts'; readonly text: string }
  | { readonly code: 'vat_filing_payable_equal'; readonly filingId: string; readonly from: string; readonly to: string; readonly amount: number; readonly text: string }
  | { readonly code: 'amount_to_choose'; readonly text: string };

export interface TaxOfficeProposal {
  readonly basis: 'name' | 'iban' | 'iban_other_period' | 'iban_form';
  /** Empty: a tax-office movement without a part. `part` null: the person chooses the tax. `amount` is filled only when there is one entry. */
  readonly parts: ReadonlyArray<{ readonly part: TaxPart | null; readonly amount: number | null; readonly code: string | null }>;
  readonly reasons: readonly TaxOfficeReason[];
}

const PART_OF: Readonly<Record<string, TaxPart | null>> = { vat: 'vat', income_tax: 'income_tax', income_tax_charges: 'income_tax_charges', charges: null };

export function describePeriod(period: NonNullable<TaxSegment['period']>): string {
  if (period.kind === 'month') return `${String(period.month).padStart(2, '0')}/${period.year}`;
  if (period.kind === 'quarter') return `Q${period.quarter}/${period.year}`;
  return String(period.year);
}

/** The first and last day of a parsed period, to find a return that overlaps it. */
function rangeOf(period: NonNullable<TaxSegment['period']>): [string, string] {
  const pad = (value: number) => String(value).padStart(2, '0');
  if (period.kind === 'year') return [`${period.year}-01-01`, `${period.year}-12-31`];
  if (period.kind === 'quarter') {
    const first = ((period.quarter ?? 1) - 1) * 3 + 1;
    return [`${period.year}-${pad(first)}-01`, `${period.year}-${pad(first + 2)}-31`];
  }
  return [`${period.year}-${pad(period.month ?? 1)}-01`, `${period.year}-${pad(period.month ?? 1)}-31`];
}

export function proposeTaxOffice(input: {
  readonly basis: TaxOfficeProposal['basis'];
  readonly iban: string | null;
  /** Positive: what is still open of the transaction. */
  readonly remaining: number;
  /** A credit (refund) or a debit (payment). */
  readonly credit: boolean;
  readonly bookingDate: string;
  readonly segments: readonly TaxSegment[];
  readonly filings: readonly FilingPayable[];
}): TaxOfficeProposal {
  const reasons: TaxOfficeReason[] = [];
  if (input.basis === 'name') reasons.push({ code: 'tax_office_name', text: 'The counterparty name contains "Finanzamt".' });
  else reasons.push({ code: 'tax_office_iban', iban: input.iban ?? '', basis: input.basis, text: input.basis === 'iban' ? 'The counterparty account is on the list of the tax offices (Federal Ministry of Finance).' : input.basis === 'iban_other_period' ? 'The counterparty account is on the ministry\'s list of another period (the numbers change at the turn of a year).' : 'The counterparty account has the form of the tax offices\' numbers (bank code 01000, account 05..) but is not on the ministry\'s list.' });

  type Entry = { part: TaxPart | null; code: string | null; amount: number | null };
  const entries: Entry[] = [];
  const add = (part: TaxPart | null, code: string): void => {
    // two codes of one tax (two VAT months) are one part
    if (part !== null && entries.some((entry) => entry.part === part)) return;
    entries.push({ part, code, amount: null });
  };
  for (const segment of input.segments) {
    const period = segment.period === null ? null : describePeriod(segment.period);
    if (segment.kind === 'other') {
      reasons.push({ code: 'unknown_code', settlementCode: segment.code, text: `The code "${segment.code}" of the remittance is not known; no part is proposed for it.` });
      continue;
    }
    reasons.push({ code: 'remittance_code', settlementCode: segment.code, period, text: `The remittance names the code ${segment.code}${period === null ? '' : ` for ${period}`}.` });
    if (segment.kind === 'charges') reasons.push({ code: 'charges_choose_tax', settlementCode: segment.code, text: 'Surcharges and interest: choose the tax they belong to (VAT is a business expense, income tax is private).' });
    add(PART_OF[segment.kind] ?? null, segment.code);
  }
  if (input.segments.length === 0) reasons.push({ code: 'no_code', text: 'The remittance carries no settlement instruction; the tax-office movement is shown without parts.' });

  // a submitted return of the parsed period (else any) whose payable amount is the amount of the transaction
  const parsed = input.segments.find((segment) => segment.kind === 'vat' && segment.period !== null)?.period ?? null;
  const wanted = input.credit ? -input.remaining : input.remaining;
  const equal = input.filings.filter((filing) => filing.payable === wanted && filing.to < input.bookingDate && (parsed === null || (filing.to >= rangeOf(parsed)[0] && filing.from <= rangeOf(parsed)[1])));
  const filing = equal.sort((a, b) => (a.to < b.to ? 1 : -1))[0];
  const settled = entries.length === 0 || (entries.length === 1 && entries[0]?.part === 'vat');
  if (filing !== undefined && settled) {
    reasons.push({ code: 'vat_filing_payable_equal', filingId: filing.id, from: filing.from, to: filing.to, amount: input.remaining, text: `A submitted VAT return for ${filing.from} to ${filing.to} shows exactly this amount as ${input.credit ? 'refundable' : 'payable'}.` });
    if (entries.length === 0) entries.push({ part: 'vat', code: null, amount: null });
  }

  if (entries.length === 1) {
    const only = entries[0] as Entry;
    only.amount = input.remaining;
  } else if (entries.length > 1) {
    reasons.push({ code: 'several_parts', text: 'The remittance names several taxes: the amount of each is left for the person.' });
    reasons.push({ code: 'amount_to_choose', text: 'The parts must add up to the amount of the transaction.' });
  }
  return { basis: input.basis, parts: entries, reasons };
}
