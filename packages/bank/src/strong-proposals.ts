/**
 * `bank_transaction.strong_proposals`: the open bank transactions that have ONE very likely proposal (a single document, a collective
 * payment of several documents, or an entry that is booked already), each with that proposal, so the list of the bank page can offer it
 * in the row (ADR-0020 "As built (2026-12-20): very likely matches in the list"). The rules of what is strong are those of
 * `bank_transaction.suggest`, `bank_transaction.suggest_settlement` and `bank_transaction.suggest_entries`; which of the three is shown
 * is `strongWinner`. Nothing is matched or booked.
 */
import { defineCommand, type CommandRegistry, type CountryRegistry, type HandlerContext } from '@marie/core';
import { organizationOf } from '@marie/ledger';
import { z } from 'zod';
import { chargesOf } from './charges.js';
import { isClearProposal } from './clear-proposal.js';
import { entryOutput, entrySuggestionsOf } from './entry-suggest.js';
import { forwardSuggestion, loadCandidatePool, remittancesOf, settleProposalOutput, settleProposalView, settlementProposals, suggestionCharges, suggestionOutput } from './matching.js';
import type { BankTransactionRecord } from './repository.js';
import { findNumber, type SuggestCandidate } from './suggest.js';
import { seriesProposalFor } from './series-proposals-core.js';
import { deriveState } from './state.js';
import { strongWinner } from './strong-winner.js';
import { THIRD_PARTY, linksOf, repo, startDatesOf } from './transactions.js';

const id = z.uuid();
const isoDate = z.iso.date();
const minor = z.int();

/** Open movements looked at for a second one that proposes the same document, the newest. */
const MAX_RIVALS = 2000;

const settlementOutput = settleProposalOutput.shape.proposals.element;

const common = {
  transactionId: id,
  bankAccountId: id,
  bookingDate: isoDate,
  /** What no link covers yet, signed like the transaction. */
  openAmount: minor,
  currency: z.string(),
  /** The movement as the bank wrote it, as bank_transaction.get gives it. */
  amount: minor,
  valueDate: isoDate.nullable(),
  counterpartyIban: z.string().nullable(),
  remittance: z.string().nullable(),
  endToEndId: z.string().nullable(),
  bankReference: z.string().nullable(),
  /** As the list shows it: the name, else the IBAN, else null. */
  counterpartyName: z.string().nullable(),
  /** The rule of clear proposals holds (ADR-0020, amendment of 2026-12-20): a document found by its number and amount, alone, in the base currency, the movement untouched. Only a `document` can be clear. */
  clear: z.boolean(),
};

const proposalOutput = z.discriminatedUnion('kind', [
  z.object({ ...common, kind: z.literal('document'), suggestion: suggestionOutput }),
  z.object({ ...common, kind: z.literal('settlement'), settlement: settlementOutput }),
  z.object({ ...common, kind: z.literal('entry'), entry: entryOutput }),
]);

type StrongProposal = z.output<typeof proposalOutput>;

/** Which kinds of proposal a run looks for: the caller decides from its scopes. */
export interface StrongKinds {
  readonly invoices: boolean;
  readonly receipts: boolean;
  readonly ledger: boolean;
}

/**
 * The proposals of `bank_transaction.strong_proposals`, shared with the automatic run (`auto-book.ts`): the open transactions (newest first, at most `limit`) with ONE very
 * likely proposal each, as the list shows them, every one with its `clear` flag. Nothing is matched or booked.
 */
export async function computeStrongProposals(
  context: HandlerContext,
  countries: CountryRegistry,
  input: StrongKinds & { readonly bankAccountId?: string | undefined; readonly limit: number; readonly only?: { readonly kind: 'receipt' | 'invoice'; readonly id: string } | undefined },
): Promise<{ proposals: z.output<typeof proposalOutput>[]; capped: boolean }> {
  const { invoices, receipts, ledger } = input;
  const documentKinds = [...(invoices ? (['invoice'] as const) : []), ...(receipts ? (['receipt'] as const) : [])];
  const { startDates } = await startDatesOf(context);
  const found = await repo(context).listTransactions({ bankAccountId: input.bankAccountId, state: 'open', startDates, limit: input.limit + 1, order: 'newest' });
  const capped = found.length > input.limit;
  let transactions = found.slice(0, input.limit);
  if (transactions.length === 0 || (!invoices && !receipts && !ledger)) return { proposals: [], capped };
  const pool = await loadCandidatePool(context, { invoices, receipts });
  if (input.only !== undefined) {
    // One document became available: only movements whose text holds one of its numbers can be clear for it, so the per-movement work is done for those alone.
    // The ranking still sees the whole pool (a rival document makes a proposal not clear).
    const { kind, id: documentId } = input.only;
    const pooled = (kind === 'invoice' ? pool.invoices : pool.receipts).find((entry) => entry.candidate.id === documentId);
    if (pooled === undefined) return { proposals: [], capped };
    transactions = transactions.filter((transaction) => findNumber(pooled.candidate.numbers, remittancesOf(transaction)) !== undefined);
    if (transactions.length === 0) return { proposals: [], capped };
  }
  const baseCurrency = (await organizationOf(context)).baseCurrency;

  /** The one very likely proposal of a movement and the things it would take (documents, or an entry). */
  const proposalOf = async (transaction: BankTransactionRecord): Promise<{ proposal: StrongProposal; takes: string[] } | null> => {
    const links = await linksOf(context, transaction.id);
    const derived = deriveState(transaction, startDates, links);
    if (derived.state !== 'open' || derived.openAmount === 0) return null;
    const openAmount = derived.openAmount;
    const forward = await forwardSuggestion(context, countries, transaction, openAmount, pool);
    if (forward.taxOffice !== null || forward.privateProposal !== null || forward.transferProposal !== null || (await seriesProposalFor(context, transaction)) !== null) return null;

    const first = forward.strongIndex === null ? undefined : forward.ranked[forward.strongIndex];
    const credit = openAmount > 0;
    const group = (credit ? invoices : receipts) ? (await settlementProposals(context, transaction, openAmount, pool)).proposals.find((proposal) => proposal.strong) : undefined;
    const entry = ledger ? (await entrySuggestionsOf(context, countries, transaction, openAmount, documentKinds, '')).entries.find((candidate) => candidate.strong) : undefined;
    const winner = strongWinner({ entry, group: group !== undefined, single: first });
    if (winner === null) return null;

    const base = {
      transactionId: transaction.id,
      bankAccountId: transaction.bankAccountId,
      bookingDate: transaction.bookingDate,
      openAmount,
      currency: transaction.currency,
      amount: transaction.amount,
      valueDate: transaction.valueDate,
      counterpartyIban: transaction.counterpartyIban,
      remittance: transaction.remittance,
      endToEndId: transaction.endToEndId,
      bankReference: transaction.bankReference,
      counterpartyName: transaction.counterpartyName !== null && transaction.counterpartyName !== '' ? transaction.counterpartyName : transaction.counterpartyIban,
    };
    if (winner === 'entry' && entry !== undefined) {
      return { proposal: { ...base, clear: false, kind: 'entry', entry }, takes: [`entry:${entry.entryId}`] };
    }
    if (winner === 'settlement' && group !== undefined) {
      return { proposal: { ...base, clear: false, kind: 'settlement', settlement: settleProposalView(group) }, takes: group.documents.map((document) => `${document.kind}:${document.id}`) };
    }
    if (first === undefined) return null;
    const { candidate, step, reasons } = first;
    return {
      proposal: {
        ...base,
        clear: isClearProposal({
          winner,
          step,
          documentNumberInText: candidate.number !== null && findNumber([candidate.number], remittancesOf(transaction)) !== undefined,
          candidateCount: forward.ranked.filter((entry) => entry.step !== 6).length,
          transactionCurrency: transaction.currency,
          documentCurrency: candidate.currency,
          baseCurrency,
          linkCount: links.length,
          hasStrongEntry: entry !== undefined,
          needsCharges: reasons.some((reason) => reason.code === 'amount_equal_with_charges'),
        }),
        kind: 'document',
        suggestion: {
          kind: candidate.kind,
          id: candidate.id,
          number: candidate.number,
          name: candidate.name,
          openAmount: candidate.openAmount,
          currency: candidate.currency ?? transaction.currency,
          date: candidate.date,
          ...(candidate.receiptDirection !== undefined && { receiptDirection: candidate.receiptDirection }),
          step,
          reasons: reasons.map((reason) => ({ ...reason })),
          charges: suggestionCharges(candidate, reasons, forward.charges),
          strong: true,
        },
      },
      takes: [`${candidate.kind}:${candidate.id}`],
    };
  };

  const made: { proposal: StrongProposal; takes: string[] }[] = [];
  for (const transaction of transactions) {
    const one = await proposalOf(transaction);
    if (one !== null) made.push(one);
  }

  // A document or an entry that two movements both propose is proposed for neither, also when the other movement is not among those looked at here:
  // on another bank account, beyond the limit, or without the number of the one document asked for.
  const count = new Map<string, number>();
  const take = (keys: readonly string[]): void => {
    for (const key of new Set(keys)) count.set(key, (count.get(key) ?? 0) + 1);
  };
  for (const { takes } of made) take(takes);
  const looked = new Set(transactions.map((transaction) => transaction.id));
  const documents = [...pool.invoices.map((entry) => ({ ...entry, credit: true })), ...pool.receipts].filter((entry) => count.has(`${entry.candidate.kind}:${entry.candidate.id}`));
  if (documents.length > 0) {
    const others = (await repo(context).listTransactions({ state: 'open', startDates, limit: MAX_RIVALS, order: 'newest' })).filter((transaction) => !looked.has(transaction.id));
    const links = await repo(context).matchesOf(others.map((transaction) => transaction.id));
    for (const transaction of others) {
      const { openAmount } = deriveState(transaction, startDates, links.get(transaction.id) ?? []);
      if (documents.some((entry) => mayPay(transaction, openAmount, entry))) take((await proposalOf(transaction))?.takes ?? []);
    }
  }
  const only = input.only;
  const proposals = made
    .filter(({ takes }) => takes.every((key) => count.get(key) === 1))
    .map(({ proposal }) => proposal)
    .filter((proposal) => only === undefined || (proposal.kind === 'document' && proposal.suggestion.kind === only.kind && proposal.suggestion.id === only.id));
  return { proposals, capped };
}

/**
 * Whether a movement could have this document in a very likely proposal: its number stands in the text (every document of a collective payment that is very
 * likely is named), or the amounts may fit. Only a sieve before the whole rule, which reads much more per movement.
 */
function mayPay(transaction: BankTransactionRecord, openAmount: number, { credit, currency, candidate }: { readonly credit: boolean; readonly currency: string; readonly candidate: SuggestCandidate }): boolean {
  if (openAmount === 0 || openAmount > 0 !== credit) return false;
  const texts = remittancesOf(transaction);
  // an amount in another currency fits only when the text names it with its code
  if (currency !== transaction.currency ? texts.some((text) => text.toUpperCase().includes(currency)) : Math.abs(openAmount) === candidate.openAmount || chargesOf(transaction, openAmount) !== null) return true;
  return findNumber(candidate.numbers, texts) !== undefined;
}

export function registerBankStrongProposalCommands(registry: CommandRegistry, countries: CountryRegistry): void {
  registry.register(
    defineCommand({
      name: 'bank_transaction.strong_proposals',
      description:
        'The open bank transactions that have ONE very likely proposal, each with it (ADR-0020): `kind` document (the `strong` suggestion of bank_transaction.suggest: `suggestion`), ' +
        'settlement (the `strong` proposal of bank_transaction.suggest_settlement, a collective payment: `settlement`) or entry (the `strong` entry of bank_transaction.suggest_entries, booked already: `entry`). ' +
        'Each proposal also holds the movement: `bookingDate`, `valueDate`, `amount`, `openAmount`, `currency`, `counterpartyName`, `counterpartyIban`, `remittance`, `endToEndId`, `bankReference`. ' +
        'The same rules as those three commands; the entry beats the others when it fits at least as well, then the collective payment beats the single document. ' +
        'Left out: a transaction with a `taxOffice`, `privateProposal`, `transferProposal` or `seriesProposal` (they have their own commands), and every transaction whose document or entry is also the proposal of another transaction, on any bank account (ambiguous). ' +
        'A kind of proposal is left out silently when the caller lacks its scope: invoices need invoices:read, receipts receipts:read, entries ledger:read. ' +
        'A suggestion with `charges` (the bank\'s own, named in the text) is confirmed with bank_transaction.match {…, charges: {amount}}, and is never clear. ' +
        'The `clear` flag marks the clearest case (a document whose number stands in the text of the movement, the same amount, no other candidate, no entry that is very likely this payment, base currency, the movement untouched): an organization may let those be booked by themselves (bank_settings.set). Nothing is matched or booked here: confirm with bank_transaction.match {invoiceId | receiptId | entryId} or bank_transaction.settle, then post the draft with journal.post. ' +
        'Optionally of one bank account; looks at most `limit` open transactions, newest first (as the list shows them); `capped` says there were more. ' + THIRD_PARTY,
      input: z.object({ bankAccountId: id.optional(), limit: z.int().min(1).max(200).default(200) }),
      output: z.object({ proposals: z.array(proposalOutput), capped: z.boolean() }),
      scope: 'bank:read',
      risk: 'read',
      handler: async (input, context): Promise<{ proposals: z.output<typeof proposalOutput>[]; capped: boolean }> => {
        const scopes = context.actor.scopes;
        return computeStrongProposals(context, countries, { bankAccountId: input.bankAccountId, limit: input.limit, invoices: scopes.has('invoices:read'), receipts: scopes.has('receipts:read'), ledger: scopes.has('ledger:read') });
      },
    }),
  );
}
