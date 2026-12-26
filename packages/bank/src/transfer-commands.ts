/**
 * `bank_transaction.transfer_proposals` and `bank_transaction.book_transfer_proposals` (ADR-0076), and the run that books the clear ones after an
 * import or a fetch. Each proposal is booked and posted by itself, after the lock of the organization and recomputed there.
 */
import { DomainError, defineCommand, type CommandRegistry, type CountryRegistry, type HandlerContext } from '@marie/core';
import { LEDGER_STORE } from '@marie/ledger';
import { z } from 'zod';
import { assertActive, bookOnTransaction, matchTransaction, openTransactionOf, requireScopes } from './matching.js';
import { BankError } from './repository.js';
import { SAVEPOINTS } from './savepoint.js';
import { THIRD_PARTY, repo } from './transactions.js';
import { transferBasisOf, transferProposalOf, transferProposalOutput, type TransferBasis, type TransferProposal } from './transfer-proposals.js';

const id = z.uuid();
const isoDate = z.iso.date();
/** Open movements looked at by one run, the newest. */
const MAX_SCANNED = 1000;

export const autoRefusalOutput = z.object({ transactionId: id, code: z.string(), message: z.string() });
export type AutoRefusal = z.output<typeof autoRefusalOutput>;

export function refusalOf(transactionId: string, error: unknown): AutoRefusal {
  if (error instanceof DomainError) return { transactionId, code: error.code, message: error.message };
  return { transactionId, code: 'auto_book_failed', message: 'The booking failed for a reason that is not a rule of the books; the movement stays open.' };
}

export const transferBookingOutput = z.object({
  transactionId: id,
  entryId: id,
  otherBankAccountId: id,
  otherTransactionId: id.nullable(),
  /** False: the movement was linked to an entry that is a draft and stays one. */
  posted: z.boolean(),
});
export type TransferBooking = z.output<typeof transferBookingOutput>;

/** The open movements of one bank account or of all, newest first. */
async function openMovements(context: HandlerContext, basis: TransferBasis, bankAccountId: string | undefined) {
  return repo(context).listTransactions({ bankAccountId, state: 'open', startDates: basis.startDates, limit: MAX_SCANNED, order: 'newest' });
}

/**
 * Books and posts the proposal of each transaction, both or nothing. `clearOnly`: the run by itself, which skips what has no clear proposal and
 * marks the links `automatic`. A transaction that is covered because its pair was booked in the same run is left out without a word.
 */
export async function bookTransfers(context: HandlerContext, countries: CountryRegistry, ids: readonly string[] | { readonly bankAccountId: string }, clearOnly: boolean): Promise<{ booked: TransferBooking[]; refused: AutoRefusal[] }> {
  await repo(context).lockTransfers();
  const basis = await transferBasisOf(context);
  // oldest first, so that of several transfers the earlier pair up first
  const transactionIds = 'bankAccountId' in ids ? (await openMovements(context, basis, ids.bankAccountId)).map((transaction) => transaction.id).reverse() : ids;
  const booked: TransferBooking[] = [];
  const refused: AutoRefusal[] = [];
  const covered = new Set<string>();
  const ledger = context.tx.get(LEDGER_STORE);
  const savepoints = context.tx.tryGet?.(SAVEPOINTS);

  for (const transactionId of transactionIds) {
    if (covered.has(transactionId)) continue;
    let proposal: TransferProposal | null = null;
    /** What to take back without savepoints (the in-memory stores). */
    let made: { entryId: string; isNew: boolean } | undefined;
    const work = async (): Promise<{ entryId: string; posted: boolean } | undefined> => {
      const record = await repo(context).getTransaction(transactionId);
      proposal = record === undefined ? null : await transferProposalOf(context, record, basis);
      if (clearOnly && (proposal === null || !proposal.clear)) return undefined;
      const open = await openTransactionOf(context, transactionId);
      if (proposal === null) throw new BankError('transaction_not_transfer', `Transaction ${transactionId} is not recognised as a transfer between own bank accounts.`);
      assertActive(open.bankAccount);
      if (proposal.entryId !== null) {
        const matched = await matchTransaction(context, countries, { id: transactionId, target: { entryId: proposal.entryId } }, clearOnly);
        made = { entryId: matched.entry.id, isNew: false };
        // a draft stays a draft: who prepared it, or the approval that waits for it, posts it
        return { entryId: matched.entry.id, posted: matched.entry.status === 'posted' };
      }
      const to = proposal.otherTransactionId !== null ? { transactionId: proposal.otherTransactionId } : { bankAccountId: proposal.otherBankAccountId };
      const { entry } = await bookOnTransaction(context, countries, open, { kind: 'transfer', to }, open.transaction.bookingDate, clearOnly);
      made = { entryId: entry.id, isNew: true };
      await ledger.postEntry(entry.id);
      return { entryId: entry.id, posted: true };
    };
    try {
      const result = await (savepoints === undefined ? work() : savepoints.attempt(work));
      if (result === undefined) continue;
      const done = proposal as unknown as TransferProposal;
      covered.add(transactionId);
      if (done.otherTransactionId !== null) covered.add(done.otherTransactionId);
      booked.push({ transactionId, ...result, otherBankAccountId: done.otherBankAccountId, otherTransactionId: done.otherTransactionId });
    } catch (error) {
      if (savepoints === undefined && made !== undefined) {
        await repo(context).deleteMatch(transactionId, made.entryId);
        const other = (proposal as TransferProposal | null)?.otherTransactionId;
        if (other !== undefined && other !== null) await repo(context).deleteMatch(other, made.entryId);
        if (made.isNew) await ledger.discardDraft(made.entryId);
      }
      refused.push(refusalOf(transactionId, error));
    }
  }
  return { booked, refused };
}

const listedOutput = transferProposalOutput.extend({ transactionId: id, bankAccountId: id, bookingDate: isoDate, openAmount: z.int(), currency: z.string() });

export function registerBankTransferCommands(registry: CommandRegistry, countries: CountryRegistry): void {
  registry.register(
    defineCommand({
      name: 'bank_transaction.transfer_proposals',
      description:
        'The open bank transactions that are recognised as a transfer between two bank accounts of the organization (ADR-0076), each with the proposal; a pair of movements appears once. ' +
        'A movement that was never linked is one when its counterparty IBAN is that of exactly one other active bank account in the same currency and it is not dated before that account\'s start date. ' +
        '`kind` entry: an entry between the two accounts is there (`entryId`), the movement is only linked to it; transaction: the other account has the open movement of the opposite amount (`otherTransactionId`), one entry is linked to both; ' +
        'account: one entry against the other account, whose movement is linked when it arrives. Entries and movements count within 7 days. A movement without a counterparty IBAN gets kind entry only. ' +
        '`clear` marks what may be booked without a click: not without an IBAN, not with more than one entry or movement that fits, not a draft entry, not kind account when within 30 days something would fit or the money may be booked already, not in a foreign currency. ' +
        'Nothing is booked: confirm with bank_transaction.book_transfer_proposals. Optionally of one bank account; at most `limit` proposals, newest first, among the newest 1000 open transactions. Needs ledger:read beside bank:read. ' + THIRD_PARTY,
      input: z.object({ bankAccountId: id.optional(), limit: z.int().min(1).max(200).default(200) }),
      output: z.object({ proposals: z.array(listedOutput) }),
      scope: 'bank:read',
      risk: 'read',
      handler: async (input, context) => {
        requireScopes(context, ['ledger:read'], 'looking for transfers between own bank accounts');
        const basis = await transferBasisOf(context);
        const proposals: z.output<typeof listedOutput>[] = [];
        const covered = new Set<string>();
        for (const transaction of await openMovements(context, basis, input.bankAccountId)) {
          if (proposals.length === input.limit) break;
          if (covered.has(transaction.id)) continue;
          const proposal = await transferProposalOf(context, transaction, basis);
          if (proposal === null || (proposal.otherTransactionId !== null && covered.has(proposal.otherTransactionId))) continue;
          covered.add(transaction.id);
          if (proposal.otherTransactionId !== null) covered.add(proposal.otherTransactionId);
          proposals.push({ ...proposal, transactionId: transaction.id, bankAccountId: transaction.bankAccountId, bookingDate: transaction.bookingDate, openAmount: transaction.amount, currency: transaction.currency });
        }
        return { proposals };
      },
    }),
  );

  registry.register(
    defineCommand({
      name: 'bank_transaction.book_transfer_proposals',
      description:
        'Book several transfer proposals at once and POST the entries (ADR-0076): for each transaction id what bank_transaction.transfer_proposals proposes, computed again at the moment of booking: an existing entry is linked (a draft stays a draft, `posted` false: post it with journal.post), ' +
        'or one entry is made for both movements, or one against the other bank account. Each by itself, both or nothing: a refused one (a filed VAT period, a closed year, no transfer any more: transaction_not_transfer) stays open and is reported in `refused`. ' +
        'An id whose pair was booked in the same call is left out of both lists. Needs ledger:write and ledger:post beside bank:write. For an agent it waits for a person to confirm. ' + THIRD_PARTY,
      input: z.object({ ids: z.array(id).min(1).max(200) }),
      output: z.object({ booked: z.array(transferBookingOutput), refused: z.array(autoRefusalOutput) }),
      scope: 'bank:write',
      risk: 'irreversible',
      handler: async (input, context) => {
        requireScopes(context, ['ledger:write', 'ledger:post'], 'booking transfers');
        return bookTransfers(context, countries, input.ids, false);
      },
    }),
  );
}
