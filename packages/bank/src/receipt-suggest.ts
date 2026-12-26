/**
 * `bank_transaction.suggest_for_receipt`: the bank movement that paid a receipt (the mirror of `bank_transaction.suggest`, which looks from a
 * movement to the documents). The dialog "Beleg buchen" asks it before the person picks how the receipt was paid. The ranking is that of
 * `suggest.ts` (`receipt-suggest-rank.ts`), and "very likely" holds only when the forward direction agrees, so the bank page and the receipt
 * page never name different pairs. Nothing is matched or booked.
 */
import { defineCommand, type CommandRegistry, type CountryRegistry } from '@marie/core';
import { RECEIPT_STORE } from '@marie/receipts';
import { z } from 'zod';
import { chargesOf } from './charges.js';
import { forwardSuggestion, loadCandidatePool, receiptIsCredit, receiptToCandidate, requireScopes, reasonOutput, settleProposalDocumentOutput, settleProposalView, settlementProposals, type CandidatePool } from './matching.js';
import { transferProposalOf } from './transfer-proposals.js';
import { isStrongForReceipt, rankMovementsForReceipt, type MovementForRanking } from './receipt-suggest-rank.js';
import { BankError, type BankTransactionRecord } from './repository.js';
import { deriveState } from './state.js';
import { THIRD_PARTY, startDatesOf, repo } from './transactions.js';
import { candidateDayDistance, findNumber, nameCloseness } from './suggest.js';

const id = z.uuid();
const isoDate = z.iso.date();
const minor = z.int();

/** Pages of 200 open movements read at most (newest first); an answer from more says `cut`. */
export const MAX_MOVEMENT_PAGES = 10;
/** Movements looked at for a payment of several documents, nearest by date first. */
export const MAX_COLLECTIVE_MOVEMENTS = 10;
export const MAX_COLLECTIVE = 3;

const movementOutput = z.object({
  id,
  bankAccountId: id,
  bookingDate: isoDate,
  /** Signed like the transaction. */
  amount: minor,
  /** What no link covers yet, signed like the amount. */
  openAmount: minor,
  currency: z.string(),
  counterpartyName: z.string().nullable(),
  counterpartyIban: z.string().nullable(),
  remittance: z.string().nullable(),
  /** What the bank's text names as its charges, positive; null when none or partly linked. */
  charges: minor.nullable(),
});

const output = z.object({
  suggestions: z.array(
    z.object({
      transaction: movementOutput,
      /** 1 (number found, amount equal) to 5 (amount equal); lower comes first. */
      step: z.int().min(1).max(6),
      reasons: z.array(reasonOutput),
      /** A hint: very likely the payment of this receipt. At most the first suggestion; never together with a strong collective payment. */
      strong: z.boolean(),
    }),
  ),
  collective: z.array(
    z.object({
      transaction: movementOutput,
      rule: z.enum(['numbers', 'customer']),
      documents: z.array(settleProposalDocumentOutput),
      sum: minor,
      ambiguous: z.boolean(),
      strong: z.boolean(),
      reasons: z.array(reasonOutput),
    }),
  ),
  /** The active bank accounts and the last booking date stored for each (null without any): where the movements of a day are imported already. */
  accounts: z.array(z.object({ bankAccountId: id, lastBookingDate: isoDate.nullable() })),
  /** More open movements exist than were read; the search is not complete. */
  cut: z.boolean(),
});

type Answer = z.output<typeof output>;
type Movement = MovementForRanking & { readonly record: BankTransactionRecord; readonly openAmount: number };

const viewOfMovement = (movement: Movement) => ({
  id: movement.record.id,
  bankAccountId: movement.record.bankAccountId,
  bookingDate: movement.record.bookingDate,
  amount: movement.record.amount,
  openAmount: movement.openAmount,
  currency: movement.record.currency,
  counterpartyName: movement.record.counterpartyName,
  counterpartyIban: movement.record.counterpartyIban,
  remittance: movement.record.remittance,
  charges: movement.charges ?? null,
});

export function registerBankReceiptSuggestCommands(registry: CommandRegistry, countries: CountryRegistry): void {
  registry.register(
    defineCommand({
      name: 'bank_transaction.suggest_for_receipt',
      description:
        'The open bank movements that may have paid a ready, not yet booked receipt: the other direction of bank_transaction.suggest, with the same rules, steps and reasons (1: its number is in the remittance and the amount is equal; 2: number, amount differs; 3: amount equal and IBAN known; 4: amount equal and name close; 5: amount equal; 6: amount nearly equal, for an expense receipt that is no credit note: it differs by 1 to 10 minor units and the IBAN, the name or the date speaks for it, reason amount_near; never strong, and no rival of the other steps). ' +
        'The amount compared is paidTotal of the receipt (grossTotal plus a payment-difference line). A movement whose text names charges of the bank ("SPESEN: 2,30") also counts as equal when the receipt and the charges add up to it (reason amount_equal_with_charges; on money received the receipt less the charges): then pass `charges` of the movement to bank_transaction.match, which books both in one entry. For a step 6 movement enter the difference on the receipt first (receipt.update, a line with paymentDifference). ' +
        'Movements are the open ones of all active bank accounts, in the direction of the receipt (an expense receipt: money paid out; an income receipt or credit note: money received), newest first, at most 2000 read (cut says more exist). Order: step, then how close the dates are, then the newer booking first. ' +
        'A receipt in a foreign currency is found by its number, and counts as an equal amount too when the text of the movement names its amount with its currency code ("50,00 USD"; reason foreign_amount_in_remittance): then pass `charges` of the movement to bank_transaction.match, which takes what is left less the charges as the amount of the receipt by default. A receipt in review is looked at as if it were ready (the review page shows its payment before it is marked ready); anything but a ready or reviewed, unbooked receipt with a positive gross amount and a currency returns no suggestions (an unknown receipt is refused). ' +
        'The date distance is the shorter of the days to the receipt date and to its service period (date_distance with basis service). `strong` is a hint, at most the first suggestion: very likely the payment. It holds only when bank_transaction.suggest for that very movement also marks this receipt strong, and no other movement is a rival (step 1: no second movement at step 1; step 3 or 4: no other movement of step 3 or 4 at the same date distance; step 5: no other movement at the same date distance). ' +
        '`collective` lists payments that cover several documents with this receipt among them (the proposals of bank_transaction.suggest_settlement with difference 0 that contain it; only movements that name its number, its IBAN or an equal or contained name, and are larger than the receipt; at most the 10 nearest by date), at most 3, strong first; ' +
        'confirm one with bank_transaction.settle. A strong collective payment replaces the strong single suggestion. accounts: the active bank accounts with the last booking date stored for each. ' +
        'Use bank_transaction.match with {receiptId} on the chosen movement. Needs receipts:read beside bank:read. ' + THIRD_PARTY,
      input: z.object({ receiptId: id, limit: z.int().min(1).max(20).default(5) }),
      output,
      scope: 'bank:read',
      risk: 'read',
      handler: async (input, context): Promise<Answer> => {
        requireScopes(context, ['receipts:read'], 'looking for the bank movement of a receipt');
        const receipt = await context.tx.get(RECEIPT_STORE).get(input.receiptId);
        if (receipt === undefined) throw new BankError('unknown_receipt', `There is no receipt ${input.receiptId}. List them with receipt.list.`);

        const { accounts, startDates } = await startDatesOf(context);
        const active = accounts.filter((account) => account.active);
        const store = repo(context);
        const coverage = await store.coverage(active.map((account) => account.id), startDates);
        const accountsOut = active.map((account) => ({ bankAccountId: account.id, lastBookingDate: coverage.find((entry) => entry.bankAccountId === account.id)?.lastBookingDate ?? null }));
        const empty: Answer = { suggestions: [], collective: [], accounts: accountsOut, cut: false };
        if ((receipt.status !== 'ready' && receipt.status !== 'needs_review') || receipt.journalEntryId !== null || receipt.paidTotal === null || receipt.paidTotal <= 0 || receipt.currency === null || active.length === 0) return empty;

        const credit = receiptIsCredit(receipt);
        const activeIds = new Set(active.map((account) => account.id));
        const movements: Movement[] = [];
        let cut = false;
        let afterId: string | undefined;
        for (let page = 0; page < MAX_MOVEMENT_PAGES; page += 1) {
          const batch = await store.listTransactions({ state: 'open', startDates, direction: credit ? 'in' : 'out', limit: 200, afterId, order: 'newest' });
          const links = await store.matchesOf(batch.map((transaction) => transaction.id));
          for (const record of batch) {
            if (!activeIds.has(record.bankAccountId)) continue;
            const derived = deriveState(record, startDates, links.get(record.id) ?? []);
            if (derived.state !== 'open' || derived.openAmount === 0 || Math.sign(derived.openAmount) !== (credit ? 1 : -1)) continue;
            movements.push({
              id: record.id,
              bookingDate: record.bookingDate,
              remaining: Math.abs(derived.openAmount),
              counterpartyName: record.counterpartyName,
              counterpartyIban: record.counterpartyIban,
              remittances: [record.remittance, ...record.details.map((detail) => detail.remittance)].filter((text): text is string => text !== null),
              currency: record.currency,
              charges: chargesOf(record, derived.openAmount),
              credit,
              record,
              openAmount: derived.openAmount,
            });
          }
          if (batch.length < 200) break;
          afterId = batch.at(-1)?.id;
          if (page === MAX_MOVEMENT_PAGES - 1) cut = true;
        }

        const candidate = receiptToCandidate(receipt);
        const ranked = rankMovementsForReceipt(candidate, receipt.currency, movements);

        // The forward direction of the first movement, over all its candidates: the documents are read once, and only when there is a first movement.
        // Open invoices are only loaded when the caller holds `invoices:read` (matching `bank_transaction.suggest_settlement`).
        let pool: CandidatePool | undefined;
        // A receipt in review is not among the ready receipts of the pool: it joins it here, so that `strong` and the payments of several documents are what they would be once it is ready.
        const poolOf = async (): Promise<CandidatePool> => {
          if (pool !== undefined) return pool;
          const loaded = await loadCandidatePool(context, { invoices: credit && context.actor.scopes.has('invoices:read'), receipts: true });
          pool = receipt.status === 'ready' ? loaded : { ...loaded, receipts: [...loaded.receipts, { credit, currency: receipt.currency as string, candidate }] };
          return pool;
        };
        let strong = false;
        const first = ranked[0];
        if (first !== undefined) {
          const forward = await forwardSuggestion(context, countries, first.movement.record, first.movement.openAmount, await poolOf());
          const agrees = forward.strongIndex === 0 && forward.ranked[0]?.candidate.kind === 'receipt' && forward.ranked[0].candidate.id === receipt.id;
          strong = isStrongForReceipt(ranked, agrees);
        }

        // Payments of several documents: only movements that name the receipt and are larger than it.
        const collective: Answer['collective'] = [];
        {
          const named = movements
            .filter((movement) => {
              if (movement.currency !== receipt.currency || movement.remaining <= (receipt.paidTotal as number)) return false;
              if (findNumber(candidate.numbers, movement.remittances) !== undefined) return true;
              if (movement.counterpartyIban !== null && candidate.ibans.includes(movement.counterpartyIban.replace(/\s+/g, '').toUpperCase())) return true;
              const how = movement.counterpartyName !== null && receipt.supplierName !== null ? nameCloseness(movement.counterpartyName, receipt.supplierName) : null;
              return how === 'equal' || how === 'contains';
            })
            .sort((a, b) => candidateDayDistance(a.bookingDate, candidate).days - candidateDayDistance(b.bookingDate, candidate).days || b.bookingDate.localeCompare(a.bookingDate))
            .slice(0, MAX_COLLECTIVE_MOVEMENTS);
          if (named.length > 0) {
            const settlePool = await poolOf();
            for (const movement of named) {
              const result = await settlementProposals(context, movement.record, movement.openAmount, settlePool);
              const transfer = (await transferProposalOf(context, movement.record)) !== null;
              for (const proposal of result.proposals) {
                if (proposal.difference !== 0 || !proposal.documents.some((document) => document.kind === 'receipt' && document.id === receipt.id)) continue;
                const view = settleProposalView(proposal);
                collective.push({ transaction: viewOfMovement(movement), rule: view.rule, documents: view.documents, sum: view.sum, ambiguous: view.ambiguous, strong: view.strong && !transfer, reasons: view.reasons });
              }
            }
            collective.sort((a, b) => Number(b.strong) - Number(a.strong));
            collective.splice(MAX_COLLECTIVE);
          }
        }
        const collectiveStrong = collective.some((entry) => entry.strong);
        return {
          suggestions: ranked.slice(0, input.limit).map((entry, index) => ({
            transaction: viewOfMovement(entry.movement),
            step: entry.step,
            reasons: entry.reasons.map((reason) => ({ ...reason })),
            strong: index === 0 && strong && !collectiveStrong,
          })),
          collective,
          accounts: accountsOut,
          cut,
        };
      },
    }),
  );
}
