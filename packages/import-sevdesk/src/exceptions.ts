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

/** `leave_out`: the document is not imported. `as_receipt_for_review`: an expense voucher comes in as a receipt in review, not booked. */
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

/** Reasons for which a voucher may come in as a receipt for review: the hold is about the payment (ADR-0024, section 5). */
export const REVIEW_REASONS: ReadonlySet<ReasonCode> = new Set<ReasonCode>(['open_receipt_part_payments', 'open_receipt_payment_unresolved']);

/**
 * What a person may choose. `as_receipt_for_review` is offered only where it can work: after an account mapping is applied, for a voucher
 * held for its payment whose lines all have a target in that mapping (`receiptPossible`). Before a mapping, and by default, it is not.
 */
export function choicesFor(sourceKind: 'voucher' | 'invoice', reason: ReasonCode, receiptPossible = false): readonly DecisionChoice[] {
  return receiptPossible && sourceKind === 'voucher' && REVIEW_REASONS.has(reason) ? ['leave_out', 'as_receipt_for_review'] : ['leave_out'];
}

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
 * A mapping looked at the candidates of an open year: `null` for a document that is planned now (it leaves the list), a reason for
 * one that is not (it gets the specific one). `receiptPossible`: the keys of the vouchers that can come in as a receipt for review. A document that has no entry is not added: it is imported (or out of scope).
 */
export function refineExceptions(list: readonly PlanException[], outcomes: ReadonlyMap<string, ReasonCode | null>, receiptPossible: ReadonlySet<string> = new Set()): PlanException[] {
  const refined: PlanException[] = [];
  for (const exception of list) {
    const outcome = outcomes.get(exceptionKey(exception.sourceKind, exception.sourceId));
    if (outcome === undefined) refined.push(exception);
    else if (outcome !== null) {
      const key = exceptionKey(exception.sourceKind, exception.sourceId);
      refined.push({ ...exception, reason: outcome, choices: choicesFor(exception.sourceKind, outcome, receiptPossible.has(key)), decision: null });
    }
  }
  return sortExceptions(refined);
}

/** How many documents of the list have no decision yet. A real run needs none (ADR-0024, section 5). */
export const undecidedExceptions = (plan: { readonly exceptions: readonly PlanException[] }): number => plan.exceptions.filter((exception) => exception.decision === null).length;
