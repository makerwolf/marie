import type { HandlerContext } from './commands.js';
import { storeKey } from './unit-of-work.js';

/** What followed a document becoming available: bookings the system made by itself because of it. Core knows nothing of what they are. */
export interface DocumentAvailableResult {
  readonly followed: ReadonlyArray<{ readonly transactionId: string; readonly entryId: string }>;
  /** How many follow-ups were refused by a rule of the books (a filed period, a closed year); they stay for a person. */
  readonly refused: number;
}

/**
 * A port other packages fill in: called when a receipt was marked ready or an invoice was issued, so a package that depends on both (the bank) can follow
 * up without the receipts or invoicing package knowing it. The implementation never throws; without one in the unit of work nothing follows.
 */
export interface DocumentAvailableHook {
  documentAvailable(context: HandlerContext, document: { readonly kind: 'receipt' | 'invoice'; readonly id: string }): Promise<DocumentAvailableResult>;
}

export const DOCUMENT_AVAILABLE_HOOK = storeKey<DocumentAvailableHook>('documentAvailableHook');

/** The output field of `receipt.mark_ready` and `invoice.issue` for what followed (absent when nothing did). */
export async function followDocument(context: HandlerContext, document: { readonly kind: 'receipt' | 'invoice'; readonly id: string }): Promise<DocumentAvailableResult | undefined> {
  const hook = context.tx.tryGet?.(DOCUMENT_AVAILABLE_HOOK);
  if (hook === undefined) return undefined;
  const result = await hook.documentAvailable(context, document);
  return result.followed.length === 0 && result.refused === 0 ? undefined : result;
}
