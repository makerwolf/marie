/**
 * The recognition of a transfer between two bank accounts of the organization (ADR-0076): a movement whose counterparty IBAN is that of another own
 * account, or one an entry between two own accounts waits for. Only reads; booking is in `transfer-commands.ts`.
 */
import type { HandlerContext } from '@marie/core';
import { LEDGER_STORE, organizationOf, type BankAccount, type JournalEntry } from '@marie/ledger';
import { z } from 'zod';
import type { BankTransactionRecord, LinkableEntry } from './repository.js';
import { counts, deriveState } from './state.js';
import { linksOf, repo, startDatesOf } from './transactions.js';

const id = z.uuid();

/** Entries and movements count within this many days of the booking date. */
export const TRANSFER_WINDOW_DAYS = 7;
/** Within this many days anything that would fit keeps a new entry from being clear. */
export const TRANSFER_UNCLEAR_DAYS = 30;
/** Entries or movements read per question; more make a proposal not clear. */
const POOL = 100;

export const transferProposalOutput = z.object({
  /** entry: an entry that is there is linked; transaction: one entry for both movements; account: one entry against the other account. */
  kind: z.enum(['entry', 'transaction', 'account']),
  otherBankAccountId: id,
  otherBankAccountName: z.string(),
  entryId: id.nullable(),
  otherTransactionId: id.nullable(),
  /** May be booked without a click. */
  clear: z.boolean(),
});
export type TransferProposal = z.output<typeof transferProposalOutput>;

export interface TransferBasis {
  readonly accounts: readonly BankAccount[];
  readonly startDates: ReadonlyMap<string, string>;
}

export async function transferBasisOf(context: HandlerContext): Promise<TransferBasis> {
  return startDatesOf(context);
}

const normalised = (iban: string | null): string | null => (iban === null || iban.trim() === '' ? null : iban.replace(/\s+/gu, '').toUpperCase());

const DAY = 86_400_000;
const daysBetween = (a: string, b: string): number => Math.abs(Math.round((Date.parse(`${a}T00:00:00Z`) - Date.parse(`${b}T00:00:00Z`)) / DAY));
const shifted = (date: string, days: number): string => new Date(Date.parse(`${date}T00:00:00Z`) + days * DAY).toISOString().slice(0, 10);

interface Fit {
  readonly entry: LinkableEntry;
  readonly other: BankAccount;
}

/**
 * The entries that move `mine` by `amount`, not linked there yet, one of `others` by the opposite, and nothing else; the nearest first.
 */
async function entriesBetween(context: HandlerContext, transactionId: string, mine: BankAccount, others: readonly BankAccount[], amount: number, date: string, withinDays: number): Promise<Fit[]> {
  const pool = await repo(context).linkableEntries({
    transactionId,
    bankAccountId: mine.id,
    ledgerAccountId: mine.ledgerAccountId,
    sign: amount > 0 ? 1 : -1,
    nearDate: date,
    withinDays,
    documentKinds: [],
    limit: POOL,
  });
  const fits: Fit[] = [];
  for (const entry of pool) {
    if (entry.free !== amount || entry.moved !== amount) continue;
    const lines: JournalEntry['lines'] = (await context.tx.get(LEDGER_STORE).getEntry(entry.entryId))?.lines ?? [];
    const other = others.find((account) => {
      const there = lines.filter((line) => line.accountId === account.ledgerAccountId).reduce((sum, line) => sum + line.amount, 0);
      return there === -amount && lines.every((line) => line.accountId === account.ledgerAccountId || line.accountId === mine.ledgerAccountId);
    });
    if (other !== undefined) fits.push({ entry, other });
  }
  return fits;
}

interface Movement {
  readonly record: BankTransactionRecord;
  readonly days: number;
  readonly state: string;
  readonly linkCount: number;
  readonly entryIds: readonly string[];
}

/** The movements of `account` over `amount` within `days` of `date`, nearest first; `capped` when there were more than are read. */
async function movementsOf(context: HandlerContext, basis: TransferBasis, account: BankAccount, amount: number, date: string, days: number): Promise<{ movements: Movement[]; capped: boolean }> {
  const found = await repo(context).listTransactions({
    bankAccountId: account.id,
    startDates: basis.startDates,
    from: shifted(date, -days),
    to: shifted(date, days),
    amountFrom: Math.abs(amount),
    amountTo: Math.abs(amount),
    direction: amount > 0 ? 'in' : 'out',
    limit: POOL,
    order: 'newest',
  });
  const links = await repo(context).matchesOf(found.map((record) => record.id));
  const movements = found.map((record) => {
    const own = links.get(record.id) ?? [];
    return {
      record,
      days: daysBetween(record.bookingDate, date),
      state: deriveState(record, basis.startDates, own).state,
      linkCount: own.length,
      entryIds: own.filter(counts).map((link) => link.entryId),
    };
  });
  movements.sort((a, b) => a.days - b.days || a.record.bookingDate.localeCompare(b.record.bookingDate) || a.record.id.localeCompare(b.record.id));
  return { movements, capped: found.length >= POOL };
}

/** A movement that names an IBAN is the other side only when it names the one of `account`. */
const mayName = (record: BankTransactionRecord, account: BankAccount): boolean => {
  const iban = normalised(record.counterpartyIban);
  return iban === null || iban === normalised(account.iban);
};

/** Whether the entry is a transfer of `amount` between the two accounts and nothing else, with the side of `mine` linked in full already. */
async function isOtherTransfer(context: HandlerContext, entryId: string, mine: BankAccount, other: BankAccount, amount: number): Promise<boolean> {
  const lines: JournalEntry['lines'] = (await context.tx.get(LEDGER_STORE).getEntry(entryId))?.lines ?? [];
  const sumOf = (account: BankAccount): number => lines.filter((line) => line.accountId === account.ledgerAccountId).reduce((sum, line) => sum + line.amount, 0);
  if (sumOf(mine) !== amount || sumOf(other) !== -amount) return false;
  if (!lines.every((line) => line.accountId === mine.ledgerAccountId || line.accountId === other.ledgerAccountId)) return false;
  return (await repo(context).linkedAmountOfEntry(entryId, mine.id)) === amount;
}

/**
 * The proposal of a transfer for one transaction, or null: it was linked before, is ignored, or nothing speaks for a transfer. A movement whose
 * counterparty IBAN is no own account's costs no query beyond the basis.
 */
export async function transferProposalOf(context: HandlerContext, transaction: BankTransactionRecord, basis?: TransferBasis): Promise<TransferProposal | null> {
  const { accounts, startDates } = basis ?? (await transferBasisOf(context));
  const mine = accounts.find((account) => account.id === transaction.bankAccountId);
  const date = transaction.bookingDate;
  const amount = transaction.amount;
  if (mine === undefined || !mine.active || mine.currency !== transaction.currency || date < mine.startDate || transaction.ignoredReason !== null) return null;
  let others = accounts.filter((account) => account.id !== mine.id && account.active && account.currency === transaction.currency && account.ledgerAccountId !== mine.ledgerAccountId);
  const iban = normalised(transaction.counterpartyIban);
  if (iban !== null) {
    others = others.filter((account) => normalised(account.iban) === iban);
    if (others.length !== 1) return null;
  }
  others = others.filter((account) => date >= account.startDate);
  if (others.length === 0 || (await linksOf(context, transaction.id)).length > 0) return null;

  const baseCurrency = async (): Promise<boolean> => (await organizationOf(context)).baseCurrency === transaction.currency;
  const entries = await entriesBetween(context, transaction.id, mine, others, amount, date, iban === null ? TRANSFER_WINDOW_DAYS : TRANSFER_UNCLEAR_DAYS);
  const near = entries.filter((fit) => daysBetween(fit.entry.entryDate, date) <= TRANSFER_WINDOW_DAYS);
  const first = near[0];
  if (first !== undefined) {
    return {
      kind: 'entry',
      otherBankAccountId: first.other.id,
      otherBankAccountName: first.other.name,
      entryId: first.entry.entryId,
      otherTransactionId: null,
      clear: iban !== null && near.length === 1 && first.entry.status === 'posted' && (await baseCurrency()),
    };
  }
  const other = others[0];
  if (iban === null || other === undefined) return null;

  const around = await movementsOf(context, { accounts, startDates }, other, -amount, date, TRANSFER_UNCLEAR_DAYS);
  const counterparts: Movement[] = [];
  for (const movement of around.movements) {
    const { record } = movement;
    if (movement.days > TRANSFER_WINDOW_DAYS || movement.state !== 'open' || movement.linkCount > 0 || record.bookingDate < mine.startDate || !mayName(record, mine)) continue;
    // one with an entry of its own to wait for is the other side of that one
    if ((await entriesBetween(context, record.id, other, [mine], -amount, record.bookingDate, TRANSFER_WINDOW_DAYS)).length > 0) continue;
    counterparts.push(movement);
    if (counterparts.length === 2) break;
  }
  const counterpart = counterparts[0];
  const found = { otherBankAccountId: other.id, otherBankAccountName: other.name, entryId: null };
  if (counterpart !== undefined) {
    // seen from the other side, this movement must be the only one too
    const back = await movementsOf(context, { accounts, startDates }, mine, amount, counterpart.record.bookingDate, TRANSFER_WINDOW_DAYS);
    const siblings = back.movements.filter((movement) => movement.state === 'open' && movement.linkCount === 0 && movement.record.bookingDate >= other.startDate && mayName(movement.record, other));
    // an entry further away than the window may be this very transfer, booked by hand: a person decides
    const alone = entries.length === 0 && counterparts.length === 1 && siblings.length === 1 && !around.capped && !back.capped;
    return { ...found, kind: 'transaction', otherTransactionId: counterpart.record.id, clear: alone && (await baseCurrency()) };
  }

  let booked = entries.length > 0 || around.capped;
  for (const movement of around.movements) {
    if (booked) break;
    if (!mayName(movement.record, mine)) continue;
    // a movement before the start date of either account is in an opening balance: the transfer would count twice there
    if (movement.state === 'ignored' || movement.state === 'open' || movement.state === 'before_start') booked = true;
    else {
      // Linked already: that may be this very transfer (with the bank's charges in the entry, for example), unless its entry moves nothing but the two
      // accounts and is linked in full to another movement here.
      for (const entryId of movement.entryIds) if (!(await isOtherTransfer(context, entryId, mine, other, amount))) booked = true;
    }
  }
  return { ...found, kind: 'account', otherTransactionId: null, clear: !booked && (await baseCurrency()) };
}
