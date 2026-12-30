/**
 * The clear proposals booked by themselves (ADR-0020, amendment of 2026-12-20). When the organization has switched it on (`bank_settings.set`),
 * every open transaction whose proposal is `clear` (see `clear-proposal.ts`) is matched with its document and the entry is posted, in the
 * same unit of work as the import or fetch that stored the transaction. Both or nothing: a refused posting undoes the match and the movement
 * stays open; the refusal is reported, never thrown. The link is marked `automatic`.
 *
 * Never for an agent: a booking made by an agent needs a person's approval, and a rule that runs inside the import of an agent would make
 * none. The explicit command `bank_transaction.book_clear_proposals` is different: an agent's call of it waits for a person (risk irreversible).
 * Only kinds the actor holds the scopes for are looked at; the others are skipped silently.
 * The clear transfers between own accounts (ADR-0076, a switch of their own) run first, in the import and the fetch only.
 */
import { DomainError, defineCommand, type CommandRegistry, type DocumentAvailableHook, type CountryRegistry, type HandlerContext } from '@marie/core';
import { LEDGER_STORE } from '@marie/ledger';
import { z } from 'zod';
import { BANK_SETTING_STORE } from './bank-setting.js';
import { matchTransaction } from './matching.js';
import { autoRefusalOutput, bookTransfers, refusalOf, transferBookingOutput, type AutoRefusal, type TransferBooking } from './transfer-commands.js';
import { BankError } from './repository.js';
import { SAVEPOINTS } from './savepoint.js';
import { computeStrongProposals } from './strong-proposals.js';
import { repo } from './transactions.js';

const id = z.uuid();

export const autoBookingOutput = z.object({
  transactionId: id,
  entryId: id,
  documentKind: z.enum(['invoice', 'receipt']),
  documentId: id,
  documentNumber: z.string().nullable(),
});

/** What an import or a fetch adds to its output: counts and the bookings (the audit log keeps them, so each booking made by the rule shows there). */
export const autoBookFields = {
  autoBooked: z.int().describe('Transactions booked by themselves by the rule of clear proposals (ADR-0020), 0 unless the organization switched it on.'),
  autoRefused: z.int().describe('Clear proposals and transfers whose booking was refused (a filed period, a closed year); the movement stays open.'),
  autoBookings: z.array(autoBookingOutput),
  autoTransfers: z.int().describe('Transfers between own bank accounts booked by themselves (ADR-0076), 0 unless the organization switched it on.'),
  autoTransferBookings: z.array(transferBookingOutput),
};

export type AutoBooking = z.output<typeof autoBookingOutput>;
export interface AutoBookResult {
  readonly booked: AutoBooking[];
  readonly refused: AutoRefusal[];
}
export type AutoBookFields = { autoBooked: number; autoRefused: number; autoBookings: AutoBooking[]; autoTransfers: number; autoTransferBookings: TransferBooking[] };

export const NO_AUTO: AutoBookFields = { autoBooked: 0, autoRefused: 0, autoBookings: [], autoTransfers: 0, autoTransferBookings: [] };
const MAX_PER_RUN = 200;
/** A run for one document looks at more open movements (its text filter keeps the work small). */
const MAX_FOR_ONE = 1000;

/** Whether the organization switched the rule on. */
export async function autoBookingOn(context: HandlerContext): Promise<boolean> {
  return (await context.tx.tryGet?.(BANK_SETTING_STORE)?.current())?.autoBookClear === true;
}

/**
 * The run itself. `explicit`: called by the command (a person or an approved agent), not by the import or the fetch; then an agent actor is no reason to stop.
 * Returns what was booked and what was refused; throws only for something that is no business of one item (the caller of an implicit run catches it).
 */
export async function runAutoBook(context: HandlerContext, countries: CountryRegistry, options: { readonly bankAccountId?: string | undefined; readonly explicit: boolean; readonly only?: { readonly kind: 'receipt' | 'invoice'; readonly id: string } | undefined }): Promise<AutoBookResult> {
  const result: AutoBookResult = { booked: [], refused: [] };
  if (!(await autoBookingOn(context))) return result;
  const actor = context.actor;
  if (!options.explicit && actor.type === 'agent') return result;
  const scopes = actor.scopes;
  if (!scopes.has('bank:write') || !scopes.has('ledger:post') || !scopes.has('ledger:write')) return result;
  const receipts = scopes.has('receipts:write');
  // Everything is looked at, whatever the scopes: a rival the actor may not book still keeps a proposal from being clear.
  const { proposals } = await computeStrongProposals(context, countries, { bankAccountId: options.bankAccountId, limit: options.only === undefined ? MAX_PER_RUN : MAX_FOR_ONE, invoices: true, receipts: true, ledger: true, only: options.only });
  const savepoints = context.tx.tryGet?.(SAVEPOINTS);
  for (const proposal of proposals) {
    if (proposal.kind !== 'document' || !proposal.clear) continue;
    const suggestion = proposal.suggestion;
    if (options.only !== undefined && (suggestion.kind !== options.only.kind || suggestion.id !== options.only.id)) continue;
    if (suggestion.kind === 'receipt' && !receipts) continue;
    const target = suggestion.kind === 'invoice' ? { invoiceId: suggestion.id } : { receiptId: suggestion.id };
    let entryId: string | undefined;
    const work = async (): Promise<string> => {
      const made = await matchTransaction(context, countries, { id: proposal.transactionId, target }, true);
      entryId = made.entry.id;
      if (made.entry.status !== 'posted') await context.tx.get(LEDGER_STORE).postEntry(made.entry.id);
      return made.entry.id;
    };
    try {
      const done = await (savepoints === undefined ? work() : savepoints.attempt(work));
      result.booked.push({ transactionId: proposal.transactionId, entryId: done, documentKind: suggestion.kind, documentId: suggestion.id, documentNumber: suggestion.number });
    } catch (error) {
      // Without savepoints (the in-memory stores) the match is undone by hand: the link and the draft it made.
      if (savepoints === undefined && entryId !== undefined) {
        await repo(context).deleteMatch(proposal.transactionId, entryId);
        await context.tx.get(LEDGER_STORE).discardDraft(entryId);
      }
      result.refused.push(refusalOf(proposal.transactionId, error));
    }
  }
  return result;
}

/** The clear transfers of one bank account, when switched on; same actor rules as `runAutoBook`. */
async function runAutoTransfers(context: HandlerContext, countries: CountryRegistry, bankAccountId: string): Promise<{ booked: TransferBooking[]; refused: AutoRefusal[] }> {
  const nothing = { booked: [], refused: [] };
  if ((await context.tx.tryGet?.(BANK_SETTING_STORE)?.current())?.autoBookTransfers !== true) return nothing;
  const { type, scopes } = context.actor;
  if (type === 'agent' || !scopes.has('bank:write') || !scopes.has('ledger:post') || !scopes.has('ledger:write')) return nothing;
  return bookTransfers(context, countries, { bankAccountId }, true);
}

/** One step of the rule in a savepoint of its own; undefined when it failed. */
async function attempted<T>(context: HandlerContext, step: () => Promise<T>): Promise<T | undefined> {
  try {
    const savepoints = context.tx.tryGet?.(SAVEPOINTS);
    return await (savepoints === undefined ? step() : savepoints.attempt(step));
  } catch (error) {
    console.error(`[bank-auto-book] the rule failed and was skipped (${error instanceof DomainError ? error.code : 'unexpected error'})`);
    return undefined;
  }
}

/**
 * The step of `bank_statement.import` and `bank_connection.fetch`: runs the rules for the bank account, transfers before documents, and says what
 * they did. Never throws: a failure of a rule must not fail the import or the fetch, so the transactions stay as they are and its count is 0.
 */
export async function autoBookAfter(context: HandlerContext, countries: CountryRegistry, bankAccountId: string): Promise<AutoBookFields> {
  const transfers = (await attempted(context, () => runAutoTransfers(context, countries, bankAccountId))) ?? { booked: [], refused: [] };
  const documents = (await attempted(context, () => runAutoBook(context, countries, { bankAccountId, explicit: false }))) ?? { booked: [], refused: [] };
  return {
    autoBooked: documents.booked.length,
    autoRefused: documents.refused.length + transfers.refused.length,
    autoBookings: documents.booked,
    autoTransfers: transfers.booked.length,
    autoTransferBookings: transfers.booked,
  };
}

export function registerBankAutoBookCommands(registry: CommandRegistry, countries: CountryRegistry): void {
  registry.register(
    defineCommand({
      name: 'bank_transaction.book_clear_proposals',
      description:
        'Book the clear proposals now (ADR-0020, amendment of 2026-12-20), the very run that follows an import or a fetch when the organization switched on bank_settings autoBookClear. ' +
        'Refused with auto_booking_off while it is off. A proposal is clear when the number of a ready receipt or an issued invoice stands in the text of the movement, the amount equals what is open, ' +
        'no other candidate was found at all and no entry that is very likely this payment, movement and document are in the currency of the books and the movement was never linked (bank_transaction.strong_proposals shows `clear`). ' +
        'For each, matches it as bank_transaction.match {invoiceId | receiptId} does and POSTS the entry, both or nothing: a refused posting (a filed VAT period, a closed year) undoes the match, leaves the movement open and is reported in `refused`. ' +
        'The links are marked `automatic`. Needs ledger:write and ledger:post beside bank:write (receipts:write for receipts, which are skipped without it). For an agent it waits for a person to confirm. Optionally of one bank account.',
      input: z.object({ bankAccountId: id.optional() }),
      output: z.object({ booked: z.array(autoBookingOutput), refused: z.array(autoRefusalOutput) }),
      scope: 'bank:write',
      risk: 'irreversible',
      handler: async (input, context) => {
        if (!(await autoBookingOn(context))) {
          throw new BankError('auto_booking_off', 'The organization has not switched on the automatic booking of clear proposals (bank_settings.set).');
        }
        const result = await runAutoBook(context, countries, { bankAccountId: input.bankAccountId, explicit: true });
        return { booked: result.booked, refused: result.refused };
      },
    }),
  );
}

/**
 * The hook of `receipt.mark_ready` and `invoice.issue` (ADR-0020, "when a document becomes available"): the same rule, for the one document that became available,
 * so a payment that was on the account before the document was ready is booked now. Never throws: a failure of the rule must not fail the command.
 */
export function documentAvailableHook(countries: CountryRegistry): DocumentAvailableHook {
  return {
    async documentAvailable(context, document) {
      try {
        const savepoints = context.tx.tryGet?.(SAVEPOINTS);
        const run = (): Promise<AutoBookResult> => runAutoBook(context, countries, { explicit: false, only: document });
        const result = await (savepoints === undefined ? run() : savepoints.attempt(run));
        return { followed: result.booked.map((booking) => ({ transactionId: booking.transactionId, entryId: booking.entryId })), refused: result.refused.length };
      } catch (error) {
        console.error(`[bank-auto-book] the rule failed for a new document and was skipped (${error instanceof DomainError ? error.code : 'unexpected error'})`);
        return { followed: [], refused: 0 };
      }
    },
  };
}
