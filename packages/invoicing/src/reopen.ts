/**
 * Whether an issued invoice may be reopened (ADR-0019), as one pure function the commands, the screens' `reopen` field
 * and the tests all use. The database enforces the same rules by trigger (migration 0013); this gives the reason in words
 * before a statement is tried.
 *
 * Limits that hold under every policy: no payment on the invoice (posted or draft), not cancelled, not a cancellation
 * document. Then the policy: `strict` never; `until_released` while the revision has not left MARIE; `with_warning` always,
 * with a warning and a mandatory reason once the revision has left MARIE.
 */
import type { DocumentKind, DocumentOrigin, DocumentStatus, DocumentType, InvoicePolicy } from './repository.js';
import { InvoicingError, type InvoicingErrorCode } from './errors.js';

export type ReopenReasonCode =
  | 'ok'
  | 'policy_strict'
  | 'left_marie'
  | 'has_payments'
  | 'cancelled'
  | 'is_cancellation'
  | 'not_invoice'
  | 'not_issued'
  | 'already_reopened'
  | 'imported'
  | 'settled'
  | 'deducted';

export interface ReopenDecisionInput {
  readonly policy: InvoicePolicy;
  readonly type: DocumentType;
  /** An invoice issued in another system is never reopened: MARIE did not render it and cannot print a new version. Absent: MARIE's own. */
  readonly origin?: DocumentOrigin | undefined;
  readonly status: DocumentStatus;
  /** A final invoice that its deductions pay in full is `paid` and has no payment of its own: it can be reopened (ADR-0023). Absent: regular. */
  readonly kind?: DocumentKind | undefined;
  /** An invoice whose deductions pay it in full is `paid` and has no payment of its own: it can be reopened too (ADR-0047, section 6). */
  readonly hasDeductions?: boolean | undefined;
  /** An advance invoice that issued, not cancelled invoices deduct from: it is not reopened while they do (ADR-0047, section 6). */
  readonly deductedByOthers?: boolean | undefined;
  /** A payment that is not reversed exists: posted or still a draft entry. */
  readonly hasOpenPayments: boolean;
  /** The revision's file was downloaded, exported, sent or fetched by an agent. */
  readonly leftMarie: boolean;
}

export interface ReopenDecision {
  readonly allowed: boolean;
  readonly reasonCode: ReopenReasonCode;
  /** A reason must be given: the revision has left MARIE and the policy allows it with a warning. */
  readonly requiresReason: boolean;
  /** Shown before the person confirms; by locale. Null when there is nothing to warn about. */
  readonly warning: Readonly<Record<string, string>> | null;
}

/** MARIE's wording, a proposal like every text printed or shown for legal matters; no tax advisor has read it. */
export const LEFT_MARIE_WARNING: Readonly<Record<string, string>> = {
  'de-AT':
    'Diese Rechnung hat MARIE bereits verlassen (heruntergeladen, exportiert, gesendet oder von einem Agenten abgerufen). ' +
    'Der Empfänger kann eine andere Fassung besitzen. MARIE bewahrt beide Fassungen auf und vermerkt auf der neuen, dass sie die frühere ersetzt; ' +
    'dafür sorgen, dass der Empfänger die berichtigte Rechnung erhält, müssen Sie selbst. Ein Grund ist verpflichtend.',
  en:
    'This invoice has already left MARIE (downloaded, exported, sent, or fetched by an agent). ' +
    'The recipient may hold another version. MARIE keeps both versions and states on the new one that it replaces the earlier one; ' +
    'making sure the recipient gets the corrected invoice is up to you. A reason is mandatory.',
};

const decided = (reasonCode: ReopenReasonCode): ReopenDecision => ({ allowed: false, reasonCode, requiresReason: false, warning: null });

export function decideReopen(input: ReopenDecisionInput): ReopenDecision {
  if (input.type === 'cancellation') return decided('is_cancellation');
  if (input.type !== 'invoice') return decided('not_invoice');
  if (input.origin === 'import') return decided('imported');
  if (input.status === 'cancelled') return decided('cancelled');
  if (input.status === 'settled') return decided('settled');
  if (input.status === 'reopened') return decided('already_reopened');
  if (input.status === 'draft') return decided('not_issued');
  if (input.deductedByOthers === true) return decided('deducted');
  if (input.hasOpenPayments || input.status === 'partly_paid' || (input.status === 'paid' && input.kind !== 'final' && input.hasDeductions !== true)) return decided('has_payments');
  if (input.policy === 'strict') return decided('policy_strict');
  if (input.leftMarie && input.policy === 'until_released') return decided('left_marie');
  return {
    allowed: true,
    reasonCode: 'ok',
    requiresReason: input.leftMarie && input.policy === 'with_warning',
    warning: input.leftMarie ? { ...LEFT_MARIE_WARNING } : null,
  };
}

const REFUSALS: Readonly<Record<Exclude<ReopenReasonCode, 'ok'>, readonly [InvoicingErrorCode, string]>> = {
  policy_strict: ['policy_strict', 'The invoice policy of this organization is strict: an issued invoice is corrected by a cancellation (invoice.cancel) and a new invoice.'],
  left_marie: ['left_marie', 'The invoice has left MARIE (it was downloaded, exported, sent or fetched by an agent), and the policy until_released does not reopen such an invoice. Correct it by a cancellation and a new invoice, or change the policy to with_warning.'],
  has_payments: ['has_payments', 'Payments are recorded on this invoice. Reverse the posted payment entries (journal.reverse) or discard the draft ones (journal.draft.discard) first; then reopen the invoice.'],
  cancelled: ['already_cancelled', 'The invoice is cancelled; a cancelled invoice is final.'],
  is_cancellation: ['wrong_status', 'A cancellation document cannot be reopened.'],
  not_invoice: ['wrong_status', 'Only an invoice can be reopened.'],
  not_issued: ['wrong_status', 'The invoice is a draft; it can be edited as it is.'],
  imported: ['imported_document', 'This invoice was issued in another system and MARIE holds its original PDF: it cannot print a new version of a document it did not render. Correct it by a cancellation (invoice.cancel) and a new invoice.'],
  deducted: ['advance_deducted', 'Invoices deduct from this advance invoice: correct them first (cancel them, or reopen them and change their deductions).'],
  settled: ['settled_by_final_invoice', 'This advance invoice is settled by a final invoice: correct the final invoice first (cancel it, or reopen it and change its list).'],
  already_reopened: ['already_reopened', 'The invoice is reopened already: edit it and issue it again, or restore it with invoice.reopen.cancel.'],
};

/** Throws the typed error that belongs to a refusal. */
export function assertReopenAllowed(decision: ReopenDecision): void {
  if (decision.allowed) return;
  const [code, message] = REFUSALS[decision.reasonCode as Exclude<ReopenReasonCode, 'ok'>];
  throw new InvoicingError(code, message);
}
