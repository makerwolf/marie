/**
 * The documents that fall out of the import, one by one (ADR-0024, section 4), and what a person decided about them
 * (section 5). The plan keeps counts of problems as before (`plan.problems`); this list is beside them and holds what a person
 * needs to recognise a document: number, contact name, amount. It is served to a signed-in person of the organization and to
 * nothing else: `report.ts` never reads it, and neither the console, the log nor the counts of a run may hold a value of it.
 */
import type { ReasonCode } from './reasons.js';

/**
 * The template of recurring vouchers a voucher was made from (docs/spikes/0017, "Recurring vouchers"): the voucher never has a file of its own, the
 * template may carry one. `intervalMonths` is `null` where the template's interval cannot be read. Names of the export: never printed.
 */
export interface VoucherTemplate {
  /** The id of the template voucher (the key of its original file). */
  readonly voucherId: string;
  readonly name: string;
  readonly intervalMonths: number | null;
  /** The export has a usable original file for the template. */
  readonly hasFile: boolean;
}

/** `leave_out`: the document is not imported. `as_receipt_for_review`: a voucher comes in as a receipt in review, not booked, not matched, with no payment. */
export type DecisionChoice = 'leave_out' | 'as_receipt_for_review';

export interface PlanException {
  readonly sourceKind: 'voucher' | 'invoice';
  readonly sourceId: string;
  readonly reason: ReasonCode;
  /** The year of the document date; `null` where the date is missing or not a calendar date. */
  readonly year: number | null;
  readonly date: string | null;
  /** The document number (voucher: its description, as the receipt takes it; invoice: the invoice number). */
  readonly number: string | null;
  /** The supplier name of a voucher, the name of the contact of an invoice, as far as the export gives it. */
  readonly contactName: string | null;
  /** Minor units, signed as the export has it. */
  readonly gross: number | null;
  /** The currency the export names for the document (the amount is in it); `null` where it names none. */
  readonly currency: string | null;
  readonly direction: 'expense' | 'income' | null;
  /** The export has a usable file for it. */
  readonly hasFile: boolean;
  /** The template the voucher was made from; `null` for an invoice and a voucher that was made from nothing. */
  readonly template: VoucherTemplate | null;
  readonly choices: readonly DecisionChoice[];
  readonly decision: DecisionChoice | null;
}

export interface ImportDecision {
  readonly sourceKind: 'voucher' | 'invoice';
  readonly sourceId: string;
  /** The reason the person answered: a decision counts only while the document still has this reason. */
  readonly reason: ReasonCode;
  readonly choice: DecisionChoice;
}

/**
 * Reasons for which a voucher can come in by the strict path of a decision (`receiptByDecision`): the hold is about the payment (ADR-0024, section 5).
 * With an applied account mapping that has a target for every line, such a voucher comes in as the receipt of an unpaid voucher, with its categories and tax codes.
 */
export const REVIEW_REASONS: ReadonlySet<ReasonCode> = new Set<ReasonCode>(['open_receipt_part_payments', 'open_receipt_payment_unresolved']);

/**
 * Reasons of a voucher for which `as_receipt_for_review` is NOT offered, although every other voucher offers it (the lenient path of ADR-0042 serves them):
 * - `document_in_open_year`, `currency_foreign_choice_missing`: the document only waits for an input of the person (a mapping, the foreign-currency choice) and
 *   comes along or gets its exact reason once that is given;
 * - `row_conflicting_duplicate`: two different rows claim the id, nothing of them can be trusted;
 * - `open_receipt_revenue_voucher`: a payment of the tax office, a private deposit or a refund of income tax, mapped as an expense row: the person maps the
 *   account, then it is booked through its bank transaction;
 * and every reason of `NO_REVIEW_PREFIXES` (the tax office, private money and income tax: payments, not receipts).
 */
export const NO_REVIEW_REASONS: ReadonlySet<ReasonCode> = new Set<ReasonCode>(['document_in_open_year', 'currency_foreign_choice_missing', 'row_conflicting_duplicate', 'open_receipt_revenue_voucher']);
export const NO_REVIEW_PREFIXES: readonly string[] = ['open_tax_office_', 'open_private_', 'open_income_tax_', 'open_split_'];

/**
 * Reasons of an issued INVOICE for which `as_receipt_for_review` is NOT offered (the invoice would come in as an income receipt in review, never as an invoice of MARIE):
 * - `document_draft`: a draft is no issued document;
 * - `document_in_open_year`, `currency_foreign_choice_missing`: the document only waits for an input of the person (the invoice mapping, the foreign-currency
 *   choice) and comes along or gets its exact reason once that is given;
 * - `row_conflicting_duplicate`: two different rows claim the id, nothing of them can be trusted;
 * - `open_invoice_zero_total`, `open_invoice_negative`: nothing to receive, or a credit: no income receipt is made of it;
 * and every reason of `NO_REVIEW_INVOICE_PREFIXES` (cancelled invoices and cancellation invoices: the pair cancels out, a receipt of one half would mislead).
 * An invoice without a fallback in the plan (a negative gross total) offers no choice either, whatever its reason.
 */
export const NO_REVIEW_INVOICE_REASONS: ReadonlySet<ReasonCode> = new Set<ReasonCode>([
  'document_draft',
  'document_in_open_year',
  'currency_foreign_choice_missing',
  'row_conflicting_duplicate',
  'open_invoice_zero_total',
  'open_invoice_negative',
]);
export const NO_REVIEW_INVOICE_PREFIXES: readonly string[] = ['open_invoice_cancel'];

/** Whether a document with this reason offers to come in as a receipt for review (for an invoice: if the plan holds a fallback for it, see `choicesFor`). */
export const reviewOffered = (sourceKind: 'voucher' | 'invoice', reason: ReasonCode): boolean =>
  sourceKind === 'voucher'
    ? !NO_REVIEW_REASONS.has(reason) && !NO_REVIEW_PREFIXES.some((prefix) => (reason as string).startsWith(prefix))
    : !NO_REVIEW_INVOICE_REASONS.has(reason) && !NO_REVIEW_INVOICE_PREFIXES.some((prefix) => (reason as string).startsWith(prefix));

/**
 * What a person may choose. `leave_out` always. `as_receipt_for_review` for a document of nearly every reason (`reviewOffered`): a voucher comes in as a receipt in review
 * with its original file and whatever reads from the export, never booked, never matched, no payment (the fallback the plan holds, ADR-0042 reading rules); an
 * issued invoice comes in the same way as an INCOME receipt in review (not an invoice of MARIE), where the plan holds a fallback for it (`hasFallback`; none for a negative gross total).
 */
export function choicesFor(sourceKind: 'voucher' | 'invoice', reason: ReasonCode, hasFallback = true): readonly DecisionChoice[] {
  return hasFallback && reviewOffered(sourceKind, reason) ? ['leave_out', 'as_receipt_for_review'] : ['leave_out'];
}

/** The ids of the invoices that have a review fallback in the plan (what `refineExceptions` needs for an invoice whose reason changes). */
export const invoiceFallbackIds = (plan: { readonly reviewFallbacks: ReadonlyArray<{ readonly sourceId: string; readonly fromInvoice?: true }> }): ReadonlySet<string> =>
  new Set(plan.reviewFallbacks.filter((fallback) => fallback.fromInvoice === true).map((fallback) => fallback.sourceId));

export const exceptionKey = (sourceKind: 'voucher' | 'invoice', sourceId: string): string => `${sourceKind}:${sourceId}`;

const compareText = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/** Year, date (undated last), source kind, source id: the same plan always has the same order. */
export function sortExceptions(list: readonly PlanException[]): PlanException[] {
  return [...list].sort(
    (a, b) =>
      (a.year ?? Number.MAX_SAFE_INTEGER) - (b.year ?? Number.MAX_SAFE_INTEGER) ||
      compareText(a.date ?? '￿', b.date ?? '￿') ||
      compareText(a.sourceKind, b.sourceKind) ||
      compareText(a.sourceId, b.sourceId),
  );
}

/**
 * A mapping looked at the candidates of an open year (`invoiceFallbacks`: the ids of the invoices the plan has a review fallback for, see `invoiceFallbackIds`; left out: all have one): `null` for a document that is planned now (it leaves the list), a reason for
 * one that is not (it gets the specific one, and the choices that reason offers). A document that has no entry is not added: it is imported (or out of scope).
 */
export function refineExceptions(list: readonly PlanException[], outcomes: ReadonlyMap<string, ReasonCode | null>, invoiceFallbacks?: ReadonlySet<string>): PlanException[] {
  const refined: PlanException[] = [];
  for (const exception of list) {
    const outcome = outcomes.get(exceptionKey(exception.sourceKind, exception.sourceId));
    if (outcome === undefined) refined.push(exception);
    else if (outcome !== null) {
      refined.push({ ...exception, reason: outcome, choices: choicesFor(exception.sourceKind, outcome, exception.sourceKind === 'voucher' || invoiceFallbacks === undefined || invoiceFallbacks.has(exception.sourceId)), decision: null });
    }
  }
  return sortExceptions(refined);
}

/** How many documents of the list have no decision yet. A real run needs none (ADR-0024, section 5). */
export const undecidedExceptions = (plan: { readonly exceptions: readonly PlanException[] }): number => plan.exceptions.filter((exception) => exception.decision === null).length;
