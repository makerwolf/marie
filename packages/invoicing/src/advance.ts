/**
 * Advance and final invoices (ADR-0023): which advance invoices a final invoice may name, what was received on each, and the deductions the final invoice would
 * freeze if it were issued now. Reads the store; writes nothing. The arithmetic is in `deductions.ts`.
 */
import type { HandlerContext } from '@marie/core';
import { InvoicingError } from './errors.js';
import { deductedGross, leftByRate, receivedByRate, spreadDeductions, takeDeductions, type DeductionRow, type RateAmount } from './deductions.js';
import { DOCUMENT_STORE, type DocumentDetail } from './repository.js';
import type { AdvanceFinalView } from './snapshot.js';

/** An advance invoice a final invoice or a regular invoice may name, with what was received on it and what is left of it. */
export interface AdvanceInfo {
  readonly document: DocumentDetail;
  readonly receivedByRate: readonly RateAmount[];
  readonly receivedNet: number;
  readonly receivedTax: number;
  readonly receivedGross: number;
  /** What is left to deduct per tax code and rate: what was received less what issued, not cancelled invoices have deducted (ADR-0047, section 6). */
  readonly leftByRate: readonly RateAmount[];
  readonly leftNet: number;
  readonly leftTax: number;
  readonly leftGross: number;
  /** A payment of it is still a draft entry: the final invoice cannot be issued until it is posted or discarded. */
  readonly hasDraftPayment: boolean;
}

export function advanceInfoOf(document: DocumentDetail): AdvanceInfo {
  const received = receivedByRate(document.lines, document.payments);
  const receivedNet = received.reduce((sum, row) => sum + row.net, 0);
  const receivedTax = received.reduce((sum, row) => sum + row.tax, 0);
  const left = leftByRate(received, document.deductedBy);
  const leftNet = left.reduce((sum, row) => sum + row.net, 0);
  const leftTax = left.reduce((sum, row) => sum + row.tax, 0);
  return {
    document,
    receivedByRate: received,
    receivedNet,
    receivedTax,
    receivedGross: receivedNet + receivedTax,
    leftByRate: left,
    leftNet,
    leftTax,
    leftGross: leftNet + leftTax,
    hasDraftPayment: document.payments.some((payment) => payment.state === 'draft'),
  };
}

/** Why an invoice cannot be named by the final invoice `finalId` for this contact and currency; null when it can. */
export function advanceRefusal(document: DocumentDetail, args: { readonly finalId?: string | undefined; readonly contactId: string; readonly currency: string }): string | null {
  const label = document.number ?? document.id;
  if (document.type !== 'invoice' || document.kind !== 'advance') return `${label} is not an advance invoice.`;
  if (document.status === 'settled') {
    return document.settledBy !== null && document.settledBy.documentId === args.finalId ? null : `${label} is settled by another final invoice${document.settledBy?.number == null ? '' : ` (${document.settledBy.number})`}. Cancel that final invoice first.`;
  }
  if (document.status === 'cancelled') return `${label} is cancelled.`;
  if (document.status === 'reopened') return `${label} is reopened: issue it again or restore it first.`;
  if (document.status !== 'issued' && document.status !== 'partly_paid' && document.status !== 'paid') return `${label} is ${document.status}; only an issued advance invoice can be named.`;
  if (document.contactId === null || document.contactId !== args.contactId) return `${label} was issued to another contact.`;
  if (document.currency !== args.currency) return `${label} is in ${document.currency}, the final invoice in ${args.currency}.`;
  return null;
}

/** The advance invoices a final invoice names, checked. Refuses with `advance_invoice_invalid` and says which one and why. */
export async function loadAdvances(context: HandlerContext, ids: readonly string[], args: { readonly finalId?: string | undefined; readonly contactId: string; readonly currency: string }): Promise<AdvanceInfo[]> {
  const infos: AdvanceInfo[] = [];
  for (const advanceId of ids) {
    const document = await context.tx.get(DOCUMENT_STORE).get(advanceId);
    if (document === undefined) throw new InvoicingError('advance_invoice_invalid', `No invoice ${advanceId}.`);
    const refusal = advanceRefusal(document, args);
    if (refusal !== null) throw new InvoicingError('advance_invoice_invalid', refusal);
    infos.push(advanceInfoOf(document));
  }
  return infos;
}

export interface PlanProblem {
  readonly code: 'deduction_rate_not_in_lines' | 'deduction_exceeds_lines' | 'advance_has_draft_payment' | 'final_needs_advance_invoice' | 'deduction_amount_too_large' | 'advance_nothing_left';
  readonly message: string;
  /** What the message is about, for a screen that words it itself: the advance invoice (number, id), the rate in basis points, amounts in minor units. */
  readonly params: PlanProblemParams;
}

export interface PlanProblemParams {
  readonly advanceInvoiceId?: string;
  readonly advanceNumber?: string | null;
  readonly taxCodeKey?: string;
  readonly rateBp?: number;
  readonly net?: number;
  readonly tax?: number;
  readonly netLeft?: number;
  readonly taxLeft?: number;
}

/** The deductions a final invoice would freeze if it were issued now. */
export interface AdvancePlan {
  readonly advances: readonly AdvanceInfo[];
  readonly rows: readonly DeductionRow[];
  readonly problems: readonly PlanProblem[];
  readonly deductedNet: number;
  readonly deductedTax: number;
  readonly deductedGross: number;
  readonly amountDue: number;
}

/** The plan for a final invoice (a draft or a reopened invoice): its named advance invoices, loaded and checked, and what is left of each spread over its lines. */
export async function planFinal(context: HandlerContext, final: DocumentDetail): Promise<AdvancePlan> {
  if (final.contactId === null) throw new InvoicingError('imported_without_contact', 'A final invoice has a contact.');
  const advances = await loadAdvances(context, final.advanceInvoiceIds, { finalId: final.id, contactId: final.contactId, currency: final.currency });
  return planDeductions(final, advances);
}

/** The plan for a regular invoice that names advance invoices with an optional amount each (ADR-0047, section 6); `undefined` when it names none. */
export async function planRegular(context: HandlerContext, invoice: DocumentDetail): Promise<AdvancePlan | undefined> {
  if (invoice.kind !== 'regular' || invoice.advanceDeductions.length === 0) return undefined;
  if (invoice.contactId === null) throw new InvoicingError('imported_without_contact', 'An invoice that deducts advance invoices has a contact.');
  const advances = await loadAdvances(context, invoice.advanceDeductions.map((entry) => entry.advanceInvoiceId), { finalId: invoice.id, contactId: invoice.contactId, currency: invoice.currency });
  return planDeductions(invoice, advances, { amounts: new Map(invoice.advanceDeductions.flatMap((entry) => (entry.amount === undefined ? [] : [[entry.advanceInvoiceId, entry.amount] as const]))), kind: 'regular' });
}

/** The plan of an invoice draft (or reopened invoice) that deducts, whatever its kind; `undefined` when it deducts nothing. */
export async function planOf(context: HandlerContext, invoice: DocumentDetail): Promise<AdvancePlan | undefined> {
  if (invoice.kind === 'final') return planFinal(context, invoice);
  return planRegular(context, invoice);
}

export function planDeductions(
  final: Pick<DocumentDetail, 'lines' | 'grossTotal'>,
  advances: readonly AdvanceInfo[],
  options: { readonly amounts?: ReadonlyMap<string, number>; readonly kind?: 'final' | 'regular' } = {},
): AdvancePlan {
  const regular = options.kind === 'regular';
  const problems: PlanProblem[] = [];
  if (advances.length === 0 && !regular) problems.push({ code: 'final_needs_advance_invoice', message: 'A final invoice names at least one advance invoice.', params: {} });
  for (const advance of advances) {
    if (advance.hasDraftPayment) {
      problems.push({ code: 'advance_has_draft_payment', message: `A payment of advance invoice ${advance.document.number ?? advance.document.id} is still a draft entry; post it (journal.post) or discard it (journal.draft.discard) first.`, params: { advanceInvoiceId: advance.document.id, advanceNumber: advance.document.number } });
    }
  }
  const taken = takeDeductions(final.lines, advances.map((advance) => ({ advanceDocumentId: advance.document.id, left: advance.leftByRate, amount: options.amounts?.get(advance.document.id) })), { refuseNothingLeft: regular });
  const spread = spreadDeductions(final.lines, taken.rows);
  for (const problem of [...taken.problems, ...spread.problems]) {
    const advance = advances.find((candidate) => candidate.document.id === problem.advanceDocumentId);
    problems.push({
      code: problem.code,
      message: `Advance invoice ${advance?.document.number ?? problem.advanceDocumentId}: ${problem.message}`,
      params: {
        advanceInvoiceId: problem.advanceDocumentId,
        advanceNumber: advance?.document.number ?? null,
        ...(problem.taxCodeKey !== '' && { taxCodeKey: problem.taxCodeKey, rateBp: problem.rateBp }),
        ...problem.amounts,
      },
    });
  }
  const deductedNet = spread.rows.reduce((sum, row) => sum + row.net, 0);
  const deductedTax = spread.rows.reduce((sum, row) => sum + row.tax, 0);
  return { advances, rows: spread.rows, problems, deductedNet, deductedTax, deductedGross: deductedGross(spread.rows), amountDue: final.grossTotal - deductedNet - deductedTax };
}

/** What the page and the rules read of a plan. */
export function advanceFinalViewOf(plan: AdvancePlan): AdvanceFinalView {
  return {
    advances: plan.advances.map((advance) => ({
      documentId: advance.document.id,
      number: advance.document.number ?? advance.document.id,
      issueDate: advance.document.issueDate,
      byRate: plan.rows.filter((row) => row.advanceDocumentId === advance.document.id).map((row) => ({ rateBp: row.rateBp, net: row.net, tax: row.tax })),
      receivedGross: advance.receivedGross,
    })),
    deductedNet: plan.deductedNet,
    deductedTax: plan.deductedTax,
    deductedGross: plan.deductedGross,
    amountDue: plan.amountDue,
    problems: plan.problems.map((problem) => ({ ...problem })),
  };
}
