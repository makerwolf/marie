import { callCommand, type CommandOutput } from '../../api/client';
import { settleRequestParts } from './settleModel';

/** One very likely proposal of `bank_transaction.strong_proposals` (ADR-0020 "As built (2026-12-20): very likely matches in the list"). */
export type StrongRow = CommandOutput<'bank_transaction.strong_proposals'>['proposals'][number];

/** The entry a match or a settlement made, as far as the sequence needs it. */
interface MadeEntry {
  readonly entry: { readonly id: string; readonly status: 'draft' | 'posted' };
}

type ProposalTarget = { invoiceId: string; charges?: { amount: number } } | { receiptId: string; charges?: { amount: number } } | { entryId: string };

/** The three calls of the sequence; a test hands in its own. */
export interface ProposalCalls {
  readonly match: (transactionId: string, target: ProposalTarget) => Promise<MadeEntry>;
  readonly settle: (transactionId: string, parts: Array<{ invoiceId: string } | { receiptId: string }>) => Promise<MadeEntry>;
  readonly post: (entryId: string) => Promise<unknown>;
}

export const proposalCalls: ProposalCalls = {
  match: (id, target) => callCommand('bank_transaction.match', { id, target }),
  settle: (id, parts) => callCommand('bank_transaction.settle', { id, parts }),
  post: (id) => callCommand('journal.post', { id }),
};

/** The booking was made as a draft and the posting was refused: the draft stays, the person finds it on the transaction. */
export class DraftKeptError extends Error {
  constructor(
    readonly entryId: string,
    override readonly cause: unknown,
  ) {
    super('The entry was made as a draft and not posted.');
    this.name = 'DraftKeptError';
  }
}

/** The error a person is shown: that of the refused posting when the draft was made. */
export const errorOf = (error: unknown): unknown => (error instanceof DraftKeptError ? error.cause : error);

/** What one click does, in the words of the button: an entry that is posted already is only linked. */
export const buttonKindOf = (row: StrongRow): 'assign' | 'link' => (row.kind === 'entry' && row.entry.status === 'posted' ? 'link' : 'assign');

/** The bank's charges a row books beside its document (`bank_transaction.match {…, charges}`). */
export function chargesOfRow(row: StrongRow): number | undefined {
  return row.kind === 'document' && typeof row.suggestion.charges === 'number' ? row.suggestion.charges : undefined;
}

/** The target of the match of a document or an entry; a settlement has parts instead. */
export function matchTargetOf(row: Exclude<StrongRow, { kind: 'settlement' }>): ProposalTarget {
  if (row.kind === 'entry') return { entryId: row.entry.entryId };
  const charges = chargesOfRow(row);
  const extra = charges === undefined ? {} : { charges: { amount: charges } };
  return row.suggestion.kind === 'invoice' ? { invoiceId: row.suggestion.id, ...extra } : { receiptId: row.suggestion.id, ...extra };
}

/**
 * Does what the card of the transaction does (the match with the document, the settlement with its documents as parts, the link to the
 * entry) and then posts the draft entry that results. Throws the error of the match or settlement (nothing was made), or a
 * `DraftKeptError` when only the posting was refused. Never with a part amount.
 */
export async function bookProposal(row: StrongRow, calls: ProposalCalls = proposalCalls): Promise<{ entryId: string; posted: boolean }> {
  const made = row.kind === 'settlement' ? await calls.settle(row.transactionId, settleRequestParts(row.settlement)) : await calls.match(row.transactionId, matchTargetOf(row));
  if (made.entry.status === 'posted') return { entryId: made.entry.id, posted: false };
  try {
    await calls.post(made.entry.id);
  } catch (error) {
    throw new DraftKeptError(made.entry.id, error);
  }
  return { entryId: made.entry.id, posted: true };
}

export type ProposalOutcome = { readonly status: 'booked'; readonly transactionId: string } | { readonly status: 'refused'; readonly transactionId: string; readonly error: unknown; readonly draftKept: boolean };

/** The chosen proposals one after the other (each may move a document another one would take, so never at once); a refusal does not stop the rest. */
export async function bookProposals(rows: readonly StrongRow[], calls: ProposalCalls = proposalCalls, onDone?: (outcome: ProposalOutcome) => void): Promise<ProposalOutcome[]> {
  const outcomes: ProposalOutcome[] = [];
  for (const row of rows) {
    let outcome: ProposalOutcome;
    try {
      await bookProposal(row, calls);
      outcome = { status: 'booked', transactionId: row.transactionId };
    } catch (error) {
      outcome = { status: 'refused', transactionId: row.transactionId, error: errorOf(error), draftKept: error instanceof DraftKeptError };
    }
    outcomes.push(outcome);
    onDone?.(outcome);
  }
  return outcomes;
}
