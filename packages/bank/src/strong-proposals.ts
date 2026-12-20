/**
 * `bank_transaction.strong_proposals`: the open bank transactions that have ONE very likely proposal (a single document, a collective
 * payment of several documents, or an entry that is booked already), each with that proposal, so the list of the bank page can offer it
 * in the row (ADR-0020 "As built (2026-12-20): very likely matches in the list"). The rules of what is strong are those of
 * `bank_transaction.suggest`, `bank_transaction.suggest_settlement` and `bank_transaction.suggest_entries`; which of the three is shown
 * is `strongWinner`. Nothing is matched or booked.
 */
import { defineCommand, type CommandRegistry, type CountryRegistry } from '@marie/core';
import { z } from 'zod';
import { entryOutput, entrySuggestionsOf } from './entry-suggest.js';
import { forwardSuggestion, loadCandidatePool, settleProposalOutput, settleProposalView, settlementProposals, suggestionOutput } from './matching.js';
import { seriesProposalFor } from './series-proposals-core.js';
import { deriveState } from './state.js';
import { strongWinner } from './strong-winner.js';
import { THIRD_PARTY, linksOf, repo, startDatesOf } from './transactions.js';

const id = z.uuid();
const isoDate = z.iso.date();
const minor = z.int();

const settlementOutput = settleProposalOutput.shape.proposals.element;

const common = {
  transactionId: id,
  bankAccountId: id,
  bookingDate: isoDate,
  /** What no link covers yet, signed like the transaction. */
  openAmount: minor,
  currency: z.string(),
  /** As the list shows it: the name, else the IBAN, else null. */
  counterpartyName: z.string().nullable(),
};

const proposalOutput = z.discriminatedUnion('kind', [
  z.object({ ...common, kind: z.literal('document'), suggestion: suggestionOutput }),
  z.object({ ...common, kind: z.literal('settlement'), settlement: settlementOutput }),
  z.object({ ...common, kind: z.literal('entry'), entry: entryOutput }),
]);

export function registerBankStrongProposalCommands(registry: CommandRegistry, countries: CountryRegistry): void {
  registry.register(
    defineCommand({
      name: 'bank_transaction.strong_proposals',
      description:
        'The open bank transactions that have ONE very likely proposal, each with it (ADR-0020): `kind` document (the `strong` suggestion of bank_transaction.suggest: `suggestion`), ' +
        'settlement (the `strong` proposal of bank_transaction.suggest_settlement, a collective payment: `settlement`) or entry (the `strong` entry of bank_transaction.suggest_entries, booked already: `entry`). ' +
        'The same rules as those three commands; the entry beats the others when it fits at least as well, then the collective payment beats the single document. ' +
        'Left out: a transaction with a `taxOffice`, `privateProposal` or `seriesProposal` (they have their own commands), and every transaction whose document or entry is also the proposal of another transaction (ambiguous). ' +
        'A kind of proposal is left out silently when the caller lacks its scope: invoices need invoices:read, receipts receipts:read, entries ledger:read. ' +
        'Nothing is matched or booked: confirm with bank_transaction.match {invoiceId | receiptId | entryId} or bank_transaction.settle, then post the draft with journal.post. ' +
        'Optionally of one bank account; looks at most `limit` open transactions, newest first (as the list shows them); `capped` says there were more. ' + THIRD_PARTY,
      input: z.object({ bankAccountId: id.optional(), limit: z.int().min(1).max(200).default(200) }),
      output: z.object({ proposals: z.array(proposalOutput), capped: z.boolean() }),
      scope: 'bank:read',
      risk: 'read',
      handler: async (input, context): Promise<{ proposals: z.output<typeof proposalOutput>[]; capped: boolean }> => {
        const scopes = context.actor.scopes;
        const invoices = scopes.has('invoices:read');
        const receipts = scopes.has('receipts:read');
        const ledger = scopes.has('ledger:read');
        const documentKinds = [...(invoices ? (['invoice'] as const) : []), ...(receipts ? (['receipt'] as const) : [])];
        const { startDates } = await startDatesOf(context);
        const found = await repo(context).listTransactions({ bankAccountId: input.bankAccountId, state: 'open', startDates, limit: input.limit + 1, order: 'newest' });
        const capped = found.length > input.limit;
        const transactions = found.slice(0, input.limit);
        if (transactions.length === 0 || (!invoices && !receipts && !ledger)) return { proposals: [], capped };
        const pool = await loadCandidatePool(context, { invoices, receipts });

        const proposals: z.output<typeof proposalOutput>[] = [];
        // The things each proposal would take: a document or an entry that two transactions both propose is proposed for neither.
        const takes: string[][] = [];
        for (const transaction of transactions) {
          const derived = deriveState(transaction, startDates, await linksOf(context, transaction.id));
          if (derived.state !== 'open' || derived.openAmount === 0) continue;
          const openAmount = derived.openAmount;
          const forward = await forwardSuggestion(context, countries, transaction, openAmount, pool);
          if (forward.taxOffice !== null || forward.privateProposal !== null || (await seriesProposalFor(context, transaction)) !== null) continue;

          const first = forward.strongIndex === null ? undefined : forward.ranked[forward.strongIndex];
          const credit = openAmount > 0;
          const group = (credit ? invoices : receipts) ? (await settlementProposals(context, transaction, openAmount, pool)).proposals.find((proposal) => proposal.strong) : undefined;
          const entry = ledger ? (await entrySuggestionsOf(context, countries, transaction, openAmount, documentKinds, '')).entries.find((candidate) => candidate.strong) : undefined;
          const winner = strongWinner({ entry, group: group !== undefined, single: first });
          if (winner === null) continue;

          const base = {
            transactionId: transaction.id,
            bankAccountId: transaction.bankAccountId,
            bookingDate: transaction.bookingDate,
            openAmount,
            currency: transaction.currency,
            counterpartyName: transaction.counterpartyName !== null && transaction.counterpartyName !== '' ? transaction.counterpartyName : transaction.counterpartyIban,
          };
          if (winner === 'entry' && entry !== undefined) {
            proposals.push({ ...base, kind: 'entry', entry });
            takes.push([`entry:${entry.entryId}`]);
          } else if (winner === 'settlement' && group !== undefined) {
            proposals.push({ ...base, kind: 'settlement', settlement: settleProposalView(group) });
            takes.push(group.documents.map((document) => `${document.kind}:${document.id}`));
          } else if (first !== undefined) {
            const { candidate, step, reasons } = first;
            proposals.push({
              ...base,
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
                strong: true,
              },
            });
            takes.push([`${candidate.kind}:${candidate.id}`]);
          }
        }

        const count = new Map<string, number>();
        for (const keys of takes) for (const key of new Set(keys)) count.set(key, (count.get(key) ?? 0) + 1);
        return { proposals: proposals.filter((_, index) => (takes[index] ?? []).every((key) => count.get(key) === 1)), capped };
      },
    }),
  );
}
