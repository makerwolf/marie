/**
 * The bank proposes for the receipts of a series (ADR-0044, slice 2). A series made in MARIE has a receipt for every due period, made by the job
 * of the server and waiting (`needs_review`, no booking). An open outgoing transaction whose counterparty IBAN is the payment hint of such a
 * receipt, in the same currency, is proposed for it; confirming books the receipt as paid by the transaction through the very path
 * `bank_transaction.match` uses for a receipt (`bookReceiptOnTransaction`), and links the transaction. Nothing here books by itself.
 */
import { DomainError, defineCommand, type CommandRegistry, type CountryRegistry } from '@marie/core';
import { entryOutput } from '@marie/ledger';
import { RECEIPT_STORE, markReceiptReady } from '@marie/receipts';
import { z } from 'zod';
import { assertActive, bookReceiptOnTransaction, linkAndShow, openTransactionOf, requireScopes } from './matching.js';
import { BankError } from './repository.js';
import { SAVEPOINTS } from './savepoint.js';
import { listedSeriesProposalOutput, proposalsOf, seriesProposalFor } from './series-proposals-core.js';
import { THIRD_PARTY, requireTransaction, transactionOutput } from './transactions.js';

const id = z.uuid();

const bookedItem = z.object({ transactionId: id, receiptId: id, status: z.literal('booked'), transaction: transactionOutput, entry: entryOutput });
const refusedItem = z.object({ transactionId: id, receiptId: id.nullable(), status: z.literal('refused'), code: z.string(), message: z.string() });

/** The refusal of one item in words and a code: a domain error of any module (the knowledge range of the country comes as one too). */
function refusalOf(error: unknown): { code: string; message: string } {
  if (error instanceof DomainError) return { code: error.code, message: error.message };
  throw error;
}

export function registerBankSeriesProposalCommands(registry: CommandRegistry, countries: CountryRegistry): void {
  registry.register(
    defineCommand({
      name: 'bank_transaction.series_proposals',
      description:
        'The open outgoing bank transactions whose counterparty IBAN is the payment hint (IBAN) of an unbooked receipt a receipt series made for a period (ADR-0044), in the currency of the transaction, each with the receipt proposed for it. ' +
        'Transactions are taken oldest first; a receipt is proposed for one transaction only and a transaction gets one proposal. Among the receipts with the IBAN, one whose gross amount equals what is left of the transaction is preferred (oldest period first), else the oldest period is proposed with the difference. ' +
        'state: exact (equal amount; confirm with bank_transaction.book_series_proposals), differs (the amount differs, `difference` is the transaction minus the receipt; never confirmed through the proposal: open the receipt), ' +
        'waits_for_document (the series wants a document per period and the receipt has none yet). Nothing is booked. Optionally of one bank account; at most `limit`, oldest first. ' + THIRD_PARTY,
      input: z.object({ bankAccountId: id.optional(), limit: z.int().min(1).max(200).default(200) }),
      output: z.object({ proposals: z.array(listedSeriesProposalOutput) }),
      scope: 'bank:read',
      risk: 'read',
      handler: async (input, context) => {
        const proposals = (await proposalsOf(context, { bankAccountId: input.bankAccountId })).slice(0, input.limit);
        return {
          proposals: proposals.map(({ transaction, openAmount, proposal }) => ({
            ...proposal,
            transactionId: transaction.id,
            bankAccountId: transaction.bankAccountId,
            bookingDate: transaction.bookingDate,
            counterpartyName: transaction.counterpartyName,
            openAmount,
          })),
        };
      },
    }),
  );

  registry.register(
    defineCommand({
      name: 'bank_transaction.book_series_proposals',
      description:
        'Confirm the proposals of bank_transaction.series_proposals of the given transactions (ADR-0044): for each whose proposal is exact (recomputed now), the receipt is marked reviewed by the caller (receipt.mark_ready), ' +
        'booked as paid by the transaction on its booking date as bank_transaction.match {receiptId} does, a DRAFT entry that journal.post posts, and linked to the transaction. ' +
        'Each item is done on its own: one that no longer qualifies (no proposal, the amount differs, a document is missing, the transaction is covered or ignored) or whose booking is refused (tax code, closed period, ...) is reported with its code and does not stop the others, and leaves nothing behind. ' +
        'Needs ledger:write and receipts:write beside bank:write. For an agent it waits for a person to confirm. ' + THIRD_PARTY,
      input: z.object({ ids: z.array(id).min(1).max(200).describe('Transaction ids.') }),
      output: z.object({ results: z.array(z.union([bookedItem, refusedItem])) }),
      scope: 'bank:write',
      risk: 'irreversible',
      handler: async (input, context) => {
        requireScopes(context, ['ledger:write', 'receipts:write'], 'booking the receipts of a series');
        if (new Set(input.ids).size !== input.ids.length) throw new BankError('duplicate_transaction', 'A transaction id is given twice.');
        const savepoints = context.tx.tryGet?.(SAVEPOINTS);
        const results: Array<z.output<typeof bookedItem> | z.output<typeof refusedItem>> = [];
        for (const transactionId of input.ids) {
          let receiptId: string | null = null;
          // Without savepoints (the in-memory stores) a failed item is undone by hand: the status it had.
          let before: { status: 'needs_review' | 'ready'; reviewedBy: { type: string; id: string } | null } | undefined;
          const work = async () => {
            const transaction = await requireTransaction(context, transactionId);
            const proposal = await seriesProposalFor(context, transaction);
            if (proposal === null) throw new BankError('no_series_proposal', 'No receipt of a series is proposed for this transaction (any more).');
            receiptId = proposal.receiptId;
            if (proposal.state === 'differs') throw new BankError('series_amount_differs', 'The amount of the transaction differs from the receipt of the series. Open the receipt and book it from there.');
            if (proposal.state === 'waits_for_document') throw new BankError('series_waits_for_document', 'The receipt of this period still waits for its document. Add the file to the receipt first.');
            const open = await openTransactionOf(context, transactionId);
            assertActive(open.bankAccount);
            const receipts = context.tx.get(RECEIPT_STORE);
            const current = await receipts.get(proposal.receiptId);
            if (current !== undefined && (current.status === 'needs_review' || current.status === 'ready')) before = { status: current.status, reviewedBy: current.reviewedBy };
            await markReceiptReady(context, proposal.receiptId);
            const booked = await bookReceiptOnTransaction(context, countries, open, { receiptId: proposal.receiptId }, open.transaction.bookingDate);
            return { transaction: await linkAndShow(context, open.transaction, booked.entry.id, booked.moved), entry: booked.entry, receiptId: proposal.receiptId };
          };
          try {
            const done = await (savepoints === undefined ? work() : savepoints.attempt(work));
            results.push({ transactionId, receiptId: done.receiptId, status: 'booked', transaction: done.transaction, entry: done.entry });
          } catch (error) {
            const refusal = refusalOf(error);
            if (savepoints === undefined && before !== undefined && receiptId !== null) {
              await context.tx.get(RECEIPT_STORE).setStatus(receiptId, { status: before.status, reviewedBy: before.reviewedBy, rejectedReason: null });
            }
            results.push({ transactionId, receiptId, status: 'refused', ...refusal });
          }
        }
        return { results };
      },
    }),
  );
}
