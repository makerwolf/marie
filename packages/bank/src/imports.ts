/**
 * The bank side of an import from another system (ADR-0022, section 5): the link between a transaction of the old system
 * and an entry the import made. Country-neutral.
 *
 * Scope `import:write`, risk `irreversible` as every import command: an agent needs a person to confirm, a person's
 * import run does not. The ordinary `bank_transaction.match` is not used because it refuses what an import needs: a
 * transaction before the start date of its bank account (the old years are stored, not open). The database rules of
 * migration 0019 still apply in full (direction, amounts, the entry counts and is no reversal).
 */
import { defineCommand, type CommandRegistry } from '@marie/core';
import { LEDGER_STORE } from '@marie/ledger';
import { z } from 'zod';
import { BankError } from './repository.js';
import { SEVDESK_REFERENCE_PREFIX } from './sevdesk.js';
import { linksOf, repo, requireBankAccount } from './transactions.js';

const id = z.uuid();

export function registerBankImportCommands(registry: CommandRegistry): void {
  registry.register(
    defineCommand({
      name: 'import.find_bank_transaction',
      description:
        'Find a bank transaction of an old system by its key sevdesk:<id> on the bank account (what a statement of the format sevdesk stored). ' +
        'Read only: it returns the id of the transaction in MARIE, or null when it is not stored (after the seam, unreadable). ' +
        'The transaction is then matched with the ordinary bank_transaction.match.',
      input: z.object({
        bankAccountId: id,
        transactionKey: z.string().regex(new RegExp(`^${SEVDESK_REFERENCE_PREFIX}[A-Za-z0-9._-]{1,100}$`), `${SEVDESK_REFERENCE_PREFIX} and the id of the transaction`),
      }),
      output: z.object({ transactionId: id.nullable() }),
      scope: 'bank:read',
      risk: 'read',
      handler: async (input, context) => {
        await requireBankAccount(context, input.bankAccountId);
        const transaction = await repo(context).findTransactionByKey(input.bankAccountId, input.transactionKey);
        return { transactionId: transaction?.id ?? null };
      },
    }),
  );

  registry.register(
    defineCommand({
      name: 'import.bank_match',
      description:
        'Link a bank transaction of an old system (found by its key sevdesk:<id> on the bank account) to an entry the import made (source type import), with the amount of the link: ' +
        'signed like the transaction, money in positive. Works for entries of closed years and for transactions before the start date of the bank account. ' +
        'Asking again for the same pair changes nothing (result existing). A transaction that was not stored (after the seam, unreadable) is result transaction_missing and nothing is written. ' +
        'The database refuses a link in the wrong direction, a link that covers more than the transaction or more than the entry moves on the bank account, and an entry that does not count.',
      input: z.object({
        bankAccountId: id,
        transactionKey: z.string().regex(new RegExp(`^${SEVDESK_REFERENCE_PREFIX}[A-Za-z0-9._-]{1,100}$`), `${SEVDESK_REFERENCE_PREFIX} and the id of the transaction`),
        entryId: id,
        amount: z.int().refine((amount) => amount !== 0, 'A link cannot be zero.'),
      }),
      output: z.object({ result: z.enum(['created', 'existing', 'transaction_missing']) }),
      scope: 'import:write',
      risk: 'irreversible',
      handler: async (input, context) => {
        await requireBankAccount(context, input.bankAccountId);
        const transaction = await repo(context).findTransactionByKey(input.bankAccountId, input.transactionKey);
        if (transaction === undefined) return { result: 'transaction_missing' as const };
        if ((await linksOf(context, transaction.id)).some((link) => link.entryId === input.entryId)) return { result: 'existing' as const };
        const entry = await context.tx.get(LEDGER_STORE).getEntry(input.entryId);
        if (entry === undefined) throw new BankError('unknown_entry', `There is no journal entry ${input.entryId}.`);
        if (entry.sourceType !== 'import') throw new BankError('entry_not_linkable', 'Only an entry made by an import is linked by this command; use bank_transaction.match for the others.');
        await repo(context).insertMatch({ transactionId: transaction.id, entryId: entry.id, amount: input.amount });
        return { result: 'created' as const };
      },
    }),
  );
}
