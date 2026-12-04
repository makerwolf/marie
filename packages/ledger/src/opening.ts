/**
 * Opening balances (ADR-0027, section 2): what a bank account or the cash box holds on the first day of the first year MARIE
 * keeps. Each balance is one posted entry of `source_type = 'opening'` between the account taken over and the hidden system
 * account `opening_balance` (equity, no tax code, no report line). It touches no income or expense account and carries no tax
 * line, so no profit figure, no report line of a tax form and no VAT return picks it up, and no filing lock applies to it.
 * The entry points to its source record (`source_id`): the bank account, or the ledger account of the cash box. A change is a
 * reversal and a new entry in one transaction (ADR-0010).
 *
 * VAT carried over (ADR-0027, section 3): `opening.set_vat_carry_over` puts what a return filed in the old system left open on
 * `vat_payable` against `opening_balance`, one entry per period of the old time (`source_id` = the row of `vat_carry_over` that names
 * the calendar month or quarter), dated on the carry-over date. The period is not a filing: the country module has no return form
 * for the old years, so nothing links it to `vat_return.record_external`. It has no tax code either, so no VAT return and no period lock sees it.
 *
 * Scopes: `bank:read`, `bank:write`; `opening.set_vat_carry_over` needs `filings:write` (it belongs to the VAT, like
 * the filing commands, not to a bank account).
 */
import { defineCommand, storeKey, type CommandRegistry, type CountryRegistry, type HandlerContext } from '@marie/core';
import { returnPeriodDates } from '@marie/country-api';
import { z } from 'zod';
import { entryOutput } from './commands.js';
import { FILING_STORE, type Filing } from './filing-repository.js';
import { periodInput } from './vat-return-figures.js';
import { IMPORT_STORE } from './imports.js';
import {
  BANK_ACCOUNT_STORE,
  LEDGER_STORE,
  LedgerError,
  TAX_PROFILE_STORE,
  type Account,
  type JournalEntry,
  type JournalEntrySummary,
  type LedgerRepository,
} from './repository.js';
import { ensureSystemAccount } from './system-account.js';
import { organizationOf } from './tax-profile.js';

const id = z.uuid();
const isoDate = z.iso.date();
const OPENING_ROLE = 'opening_balance';

/** What the carry-over date is derived from: one import run and the first year it brought entries for. */
export interface CarryOverFacts {
  /** Records dated before this day were imported. */
  readonly cutoverDate: string;
  /** The last year the run imported as closed, or null when it closed none. */
  readonly closedThroughYear: number | null;
  /** Year of the earliest imported entry, or null when none is known. */
  readonly firstImportedYear: number | null;
}

/**
 * The first day of the first year whose books MARIE keeps (ADR-0027, section 1). Open years among the imported ones: the first
 * of them starts it (1 January of the year after the last closed one, or of the first imported year when none is closed).
 * Every imported year closed: the cut-over date. Pure.
 */
export function carryOverDate(facts: CarryOverFacts): string {
  const lastImportedYear = new Date(Date.parse(`${facts.cutoverDate}T00:00:00Z`) - 86_400_000).getUTCFullYear();
  if (facts.closedThroughYear !== null) {
    return facts.closedThroughYear >= lastImportedYear ? facts.cutoverDate : `${facts.closedThroughYear + 1}-01-01`;
  }
  return facts.firstImportedYear === null ? facts.cutoverDate : `${facts.firstImportedYear}-01-01`;
}

/** The carry-over date of the organization, from its latest completed import run; null without one. */
export async function carryOverDateOf(context: HandlerContext): Promise<string | null> {
  let runs;
  try {
    runs = await context.tx.get(IMPORT_STORE).listRuns({ limit: 50 });
  } catch (error) {
    // A unit of work without import support has no runs.
    if (error instanceof Error && error.message.includes('is not available in this unit of work')) return null;
    throw error;
  }
  const run = runs.find((candidate) => candidate.status === 'completed');
  if (run === undefined) return null;
  const first = await context.tx.get(LEDGER_STORE).earliestPostedEntryDate('import');
  return carryOverDate({ cutoverDate: run.cutoverDate, closedThroughYear: run.closedThroughYear, firstImportedYear: first === null ? null : Number(first.slice(0, 4)) });
}

/**
 * The account `opening_balance` of the organization. Organizations that installed the chart before it existed do not have it
 * yet: it is created here, from the template of the country module (same key and template key as a later template install,
 * which then finds it), the first time it is needed.
 */
async function openingAccount(context: HandlerContext, countries: CountryRegistry, on: string): Promise<Account> {
  return ensureSystemAccount(context, countries, OPENING_ROLE, on, 'opening_account_missing');
}

/** A target of an opening entry: a bank account or the cash box. */
interface Target {
  readonly kind: 'bank_account' | 'cash';
  readonly bankAccountId: string | null;
  readonly name: string;
  readonly active: boolean;
  /** The ledger account the balance sits on. */
  readonly ledgerAccountId: string;
  /** The record the opening entries point to: the bank account, or the ledger account of the cash box. */
  readonly sourceId: string;
}

async function cashTarget(context: HandlerContext): Promise<Target | undefined> {
  const cash = (await context.tx.get(LEDGER_STORE).listAccounts({ activeOnly: false })).find((account) => account.systemRole === 'cash');
  return cash === undefined ? undefined : { kind: 'cash', bankAccountId: null, name: cash.name, active: cash.active, ledgerAccountId: cash.id, sourceId: cash.id };
}

/** The opening entries that are in force: posted, not a reversal, not reversed. Keyed by `sourceId`. */
async function currentOpeningEntries(ledger: LedgerRepository): Promise<ReadonlyMap<string, JournalEntrySummary>> {
  const all: JournalEntrySummary[] = [];
  let afterId: string | undefined;
  for (;;) {
    const page = await ledger.listEntries({ status: 'posted', sourceType: 'opening', limit: 200, ...(afterId !== undefined && { afterId }) });
    all.push(...page);
    if (page.length < 200) break;
    afterId = page.at(-1)?.id;
  }
  const reversed = new Set(all.flatMap((entry) => (entry.reversesEntryId === null ? [] : [entry.reversesEntryId])));
  const current = new Map<string, JournalEntrySummary>();
  for (const entry of all) {
    if (entry.reversesEntryId === null && !reversed.has(entry.id) && entry.sourceId !== undefined) current.set(entry.sourceId, entry);
  }
  return current;
}

/** The amount the opening entry put on a ledger account (signed: debit positive). */
async function openingAmountOn(ledger: LedgerRepository, entry: JournalEntrySummary, accountId: string): Promise<number> {
  const full = await ledger.getEntry(entry.id);
  return full?.lines.filter((line) => line.accountId === accountId).reduce((sum, line) => sum + line.amount, 0) ?? 0;
}

const openingAmount = (ledger: LedgerRepository, entry: JournalEntrySummary, target: Target): Promise<number> => openingAmountOn(ledger, entry, target.ledgerAccountId);

/**
 * The change of an opening entry, the same for every kind of opening entry: the entry in force is reversed and a new one is
 * posted (none for amount 0), in the one transaction of the command. `amount` is what lands on `accountId` (signed, debit
 * positive); `opening_balance` takes the other side.
 */
async function replaceOpeningEntry(
  context: HandlerContext,
  countries: CountryRegistry,
  change: {
    readonly current: JournalEntrySummary | undefined;
    readonly sourceId: string;
    readonly date: string;
    readonly description: string;
    readonly reversalDescription: string;
    readonly accountId: string;
    readonly amount: number;
    readonly currency: string;
  },
): Promise<{ posted: JournalEntry | undefined; reversedEntryId: string | null }> {
  const ledger = context.tx.get(LEDGER_STORE);
  let reversedEntryId: string | null = null;
  if (change.current !== undefined) {
    reversedEntryId = change.current.id;
    await ledger.reverseEntry(change.current.id, { description: change.reversalDescription });
  }
  let posted: JournalEntry | undefined;
  if (change.amount !== 0) {
    const counter = await openingAccount(context, countries, change.date);
    const draft = await ledger.createDraft({
      entryDate: change.date,
      description: change.description,
      sourceType: 'opening',
      sourceId: change.sourceId,
      lines: [
        { accountId: change.accountId, amount: change.amount, currency: change.currency },
        { accountId: counter.id, amount: -change.amount, currency: change.currency },
      ],
    });
    posted = await ledger.postEntry(draft.id);
  }
  return { posted, reversedEntryId };
}

function today(context: HandlerContext): string {
  return context.now.toISOString().slice(0, 10);
}

/** The balance of a ledger account by all posted entries up to today, in the base currency. */
async function balanceOf(ledger: LedgerRepository, accountId: string, currency: string, context: HandlerContext): Promise<number> {
  const movements = await ledger.accountMovements({ to: today(context) });
  return movements.filter((m) => m.accountId === accountId && m.currency === currency).reduce((sum, m) => sum + m.balance, 0);
}

const targetOutput = z.object({
  kind: z.enum(['bank_account', 'cash']),
  bankAccountId: id.nullable(),
  name: z.string(),
  active: z.boolean(),
  /** The opening amount in force, or null when none was set (or it was set to 0). */
  openingAmount: z.int().nullable(),
  entryId: id.nullable(),
  /** The date of the opening entry in force. */
  entryDate: isoDate.nullable(),
  /** The date a new opening entry of this target would get: the start date of the bank account, the carry-over date for the cash box (null without one). */
  date: isoDate.nullable(),
  /** The balance of the ledger account of this target by all posted entries up to today, to compare with a statement or a cash count. */
  ledgerBalance: z.int(),
});

const VAT_PAYABLE_ROLE = 'vat_payable';

/** A period of the old time whose VAT is carried over (ADR-0027, section 3). A row is kept for good; the amount is its opening entry. */
export interface VatCarryOverPeriod {
  readonly id: string;
  readonly kind: 'month' | 'quarter';
  /** Both inclusive. */
  readonly from: string;
  readonly to: string;
}

/** Transaction-scoped repository of the carry-over periods of the organization of the unit of work. */
export interface VatCarryOverRepository {
  /** All periods, oldest first. */
  list(): Promise<readonly VatCarryOverPeriod[]>;
  /** The period of this kind starting on this day, if it has a row. */
  find(kind: 'month' | 'quarter', from: string): Promise<VatCarryOverPeriod | undefined>;
  create(period: Omit<VatCarryOverPeriod, 'id'>): Promise<VatCarryOverPeriod>;
}

export const VAT_CARRY_OVER_STORE = storeKey<VatCarryOverRepository>('vatCarryOver');

/** Repository over an array, for fast tests. */
export class InMemoryVatCarryOverRepository implements VatCarryOverRepository {
  readonly #periods: VatCarryOverPeriod[] = [];

  async list(): Promise<readonly VatCarryOverPeriod[]> {
    return [...this.#periods].sort((a, b) => (a.from < b.from ? -1 : a.from > b.from ? 1 : 0));
  }

  async find(kind: 'month' | 'quarter', from: string): Promise<VatCarryOverPeriod | undefined> {
    return this.#periods.find((period) => period.kind === kind && period.from === from);
  }

  async create(period: Omit<VatCarryOverPeriod, 'id'>): Promise<VatCarryOverPeriod> {
    const created = { id: crypto.randomUUID(), ...period };
    this.#periods.push(created);
    return created;
  }
}

async function vatPayableAccount(ledger: LedgerRepository): Promise<Account> {
  const account = (await ledger.listAccounts({ activeOnly: false })).find((candidate) => candidate.systemRole === VAT_PAYABLE_ROLE);
  if (account === undefined) throw new LedgerError('opening_account_missing', `The chart has no account with the system role "${VAT_PAYABLE_ROLE}" yet. Install the chart of accounts first.`);
  return account;
}

/** Periods filed elsewhere (record in force, not withdrawn) that end before the carry-over date, oldest first. */
async function externalPeriodsBefore(context: HandlerContext, carryOver: string): Promise<readonly Filing[]> {
  const repository = context.tx.get(FILING_STORE);
  const found: Filing[] = [];
  let afterId: string | undefined;
  for (;;) {
    const page = await repository.list({ status: 'submitted', limit: 200, ...(afterId !== undefined && { afterId }) });
    found.push(...page);
    if (page.length < 200) break;
    afterId = page.at(-1)?.id;
  }
  return found.filter((filing) => filing.origin === 'external' && filing.periodEnd < carryOver).sort((a, b) => (a.periodStart < b.periodStart ? -1 : a.periodStart > b.periodStart ? 1 : 0));
}

const vatPeriodOutput = z.object({
  period: z.object({ kind: z.enum(['month', 'quarter']), from: isoDate, to: isoDate }),
  /**
   * The amount carried over, as in the filed return: positive = owed to the tax office, negative = a credit. 0 = the person stated that
   * nothing was open (the period has a row but no entry in force); null = nothing was stated yet (the period is listed because it was filed elsewhere).
   */
  openingAmount: z.int().nullable(),
  entryId: id.nullable(),
  /** The record of this period as filed in another system (vat_return.record_external), if there is one that stands. */
  filedElsewhere: z.object({ filingId: id, note: z.string().nullable() }).nullable(),
});

/** The opening entry the person saw (`entryId` of `opening.overview`; null: none was in force). Stale: refused with `opening_changed`. Left out: not checked. */
const expectedEntryId = z
  .uuid()
  .nullable()
  .optional()
  .describe('The entryId of this target as opening.overview showed it (null: no opening entry was in force). If another entry is in force now, the command is refused with opening_changed and nothing changes. Leave it out to skip the check.');

const setVatCarryOverInput = z.object({
  period: periodInput.describe('The calendar month (kind "month", year, month) or quarter (kind "quarter", year, quarter) of the old time whose VAT is carried over; it must end before the carry-over date.'),
  amount: z.int().describe('Signed minor units of the base currency, as in the filed return: positive = owed to the tax office, negative = a credit. 0 states that nothing was open: it removes the amount in force, or, for a period that has none yet, records the 0 (no entry is posted). 0 cannot be taken back to "not stated", only replaced by an amount.'),
  expectedEntryId: expectedEntryId.describe('The entryId of this period as opening.overview showed it in vatPeriods (null: no opening entry was in force). If another entry is in force now, the command is refused with opening_changed and nothing changes. Leave it out to skip the check.'),
});

const setVatCarryOverOutput = z.object({
  period: vatPeriodOutput,
  /** False when nothing changed: the amount in force is the same already (or 0 was stated for a period that already had a row). True when a 0 was stated for a period without a row. */
  changed: z.boolean(),
  entry: entryOutput.nullable(),
  reversedEntryId: id.nullable(),
});

const overlaps = (a: { readonly from: string; readonly to: string }, b: { readonly from: string; readonly to: string }): boolean => a.from <= b.to && b.from <= a.to;

const setBalanceInput = z.discriminatedUnion('target', [
  z.object({
    target: z.literal('bank_account'),
    bankAccountId: id,
    /** Signed minor units of the base currency: what the account held on its start date (may be 0 or negative). */
    amount: z.int(),
    expectedEntryId: expectedEntryId,
  }),
  z.object({
    target: z.literal('cash'),
    amount: z.int(),
    expectedEntryId: expectedEntryId,
    /** Only needed while the organization has no carry-over date (no import); must be a 1 January. With a carry-over date it must be that date or left out. */
    date: isoDate.optional(),
  }),
]);

const setBalanceOutput = z.object({
  target: targetOutput,
  /** False when nothing was booked: the amount and the date are the ones in force already (or there was nothing to remove). */
  changed: z.boolean(),
  /** The new opening entry; null when none was posted (no change, or the amount is 0). */
  entry: entryOutput.nullable(),
  /** The opening entry that was reversed, if any. */
  reversedEntryId: id.nullable(),
});

export function registerOpeningCommands(registry: CommandRegistry, countries: CountryRegistry): void {
  registry.register(
    defineCommand({
      name: 'opening.set_balance',
      description:
        'Set what a bank account or the cash box held on the first day MARIE keeps its books (ADR-0027): the balance of the statement or the cash count, in the base currency (may be 0 or negative). ' +
        'It posts one entry of source type opening between the account and the hidden account "opening_balance" (equity); it touches no income or expense and no tax line, so no profit figure, report line or VAT return changes. ' +
        'Target bank_account (bankAccountId): the entry is dated on the start date of the bank account. Target cash: dated on the carry-over date (derived from the import, see opening.overview); without an import give date, which must be a 1 January. ' +
        'Setting it again reverses the entry in force and posts a new one in one step; the same amount on the same date changes nothing; amount 0 only removes the opening entry. ' +
        'Optional expectedEntryId (the entryId read from opening.overview, null for none): refused with opening_changed when another entry is in force now. ' +
        'Refused when the year of the date is closed (period_closed).',
      input: setBalanceInput,
      output: setBalanceOutput,
      scope: 'bank:write',
      risk: 'book',
      inverse: 'opening.set_balance',
      handler: async (input, context) => {
        const ledger = context.tx.get(LEDGER_STORE);
        await ledger.lockLedger();
        const organization = await organizationOf(context);
        let target: Target;
        let date: string;
        if (input.target === 'bank_account') {
          const account = await context.tx.get(BANK_ACCOUNT_STORE).get(input.bankAccountId);
          if (account === undefined) throw new LedgerError('unknown_bank_account', `There is no bank account ${input.bankAccountId}. List the bank accounts with bank_account.list.`);
          if (!account.active) throw new LedgerError('bank_account_inactive', `The bank account "${account.name}" is deactivated. Activate it again with bank_account.update first.`);
          target = { kind: 'bank_account', bankAccountId: account.id, name: account.name, active: account.active, ledgerAccountId: account.ledgerAccountId, sourceId: account.id };
          date = account.startDate;
        } else {
          const cash = await cashTarget(context);
          if (cash === undefined) throw new LedgerError('opening_account_missing', 'The chart has no account with the system role "cash" yet. Install the chart of accounts first.');
          target = cash;
          const derived = await carryOverDateOf(context);
          if (derived !== null) {
            if (input.date !== undefined && input.date !== derived) {
              throw new LedgerError('opening_date_conflict', `The carry-over date of this organization is ${derived} (from its import); the cash box starts on that day. Leave date out or give ${derived}.`);
            }
            date = derived;
          } else {
            if (input.date === undefined) {
              throw new LedgerError('opening_date_required', 'There is no import, so there is no carry-over date. Give the date the cash box starts on: the first day of the year MARIE keeps (a 1 January).');
            }
            if (!input.date.endsWith('-01-01')) throw new LedgerError('opening_date_invalid', `${input.date} is not the first day of a year. An opening balance belongs on a 1 January.`);
            date = input.date;
          }
        }

        const current = (await currentOpeningEntries(ledger)).get(target.sourceId);
        if (input.expectedEntryId !== undefined && input.expectedEntryId !== (current?.id ?? null)) {
          throw new LedgerError('opening_changed', `The opening balance of "${target.name}" was changed by someone else since it was read. Read opening.overview again and decide anew.`);
        }
        const currentAmount = current === undefined ? 0 : await openingAmount(ledger, current, target);
        const unchanged = current === undefined ? input.amount === 0 : current.entryDate === date && currentAmount === input.amount;
        const view = async (entry: { readonly id: string; readonly entryDate: string } | undefined, amount: number | null) => ({
          kind: target.kind,
          bankAccountId: target.bankAccountId,
          name: target.name,
          active: target.active,
          openingAmount: entry === undefined ? null : amount,
          entryId: entry?.id ?? null,
          entryDate: entry?.entryDate ?? null,
          date,
          ledgerBalance: await balanceOf(ledger, target.ledgerAccountId, organization.baseCurrency, context),
        });
        if (unchanged) return { target: await view(current, currentAmount), changed: false, entry: null, reversedEntryId: null };

        // The reversal and the new entry belong to one transaction: the unit of work of the command.
        const { posted, reversedEntryId } = await replaceOpeningEntry(context, countries, {
          current,
          sourceId: target.sourceId,
          date,
          description: `Opening balance ${target.name}`,
          reversalDescription: `Reversal: opening balance ${target.name}`,
          accountId: target.ledgerAccountId,
          amount: input.amount,
          currency: organization.baseCurrency,
        });
        return { target: await view(posted, input.amount), changed: true, entry: posted === undefined ? null : entryOutput.parse(posted), reversedEntryId };
      },
    }),
  );

  registry.register(
    defineCommand({
      name: 'opening.set_vat_carry_over',
      description:
        'Carry over the VAT a period of the old time left open (ADR-0027, section 3): a calendar month or quarter that ends before the carry-over date, and the amount of the return filed for it in the old system, ' +
        'positive = owed to the tax office, negative = a credit, in the base currency; the amount is typed from the return, MARIE does not know it. The period is named by itself: it needs no return form and no record of a filing. ' +
        'It posts one entry of source type opening dated on the carry-over date (see opening.overview): VAT payable credited by the amount (debited for a credit) against the hidden account "opening_balance". ' +
        'No tax code, so no VAT return and no profit figure changes; the VAT position of the overview counts it, and a payment to the tax office in the new year (matched as kind tax_office) clears it. ' +
        'Setting it again reverses the entry in force and posts a new one in one step; the same amount changes nothing; amount 0 only removes it. ' +
        'Amount 0 also says "nothing was open": for a period that has not been stated yet it records the 0 (changed true, entry null, nothing is posted, so the year of the carry-over date need not be open); opening.overview then shows openingAmount 0 for the period instead of null. A stated 0 cannot be taken back to "not stated", only replaced by an amount. ' +
        'Refused when the organization has no carry-over date (carry_over_date_missing), when the period does not end before the carry-over date (period_not_before_carry_over), ' +
        'when an amount other than 0 overlaps a period of the other kind (month against quarter) that has an amount in force (vat_carry_over_overlap), and when an entry has to be posted or reversed and the year of the carry-over date is closed (period_closed). ' +
        'Optional expectedEntryId (the entryId of the period read from opening.overview, null for none): refused with opening_changed when another entry is in force now.',
      input: setVatCarryOverInput,
      output: setVatCarryOverOutput,
      scope: 'filings:write',
      risk: 'book',
      inverse: 'opening.set_vat_carry_over',
      handler: async (input, context) => {
        const ledger = context.tx.get(LEDGER_STORE);
        await ledger.lockLedger();
        const periods = context.tx.get(VAT_CARRY_OVER_STORE);
        const organization = await organizationOf(context);
        const carryOver = await carryOverDateOf(context);
        if (carryOver === null) {
          throw new LedgerError('carry_over_date_missing', 'The organization has no carry-over date: it comes from a completed import run. Without an import there is nothing to carry over.');
        }
        const dates = returnPeriodDates(input.period);
        const wanted = { kind: input.period.kind, from: dates.from, to: dates.to };
        if (dates.to >= carryOver) {
          throw new LedgerError('period_not_before_carry_over', `The period ${dates.from} to ${dates.to} does not end before the carry-over date ${carryOver}: MARIE keeps its books from that day, so only earlier periods are carried over.`);
        }
        const payable = await vatPayableAccount(ledger);
        const entries = await currentOpeningEntries(ledger);
        const existing = await periods.find(wanted.kind, wanted.from);
        const current = existing === undefined ? undefined : entries.get(existing.id);
        // VAT owed is a credit on `vat_payable` (negative); the amount of the return is positive when owed.
        const currentAmount = current === undefined ? 0 : -(await openingAmountOn(ledger, current, payable.id));
        const filed = (await externalPeriodsBefore(context, carryOver)).find((filing) => filing.periodKind === wanted.kind && filing.periodStart === wanted.from);
        // A period row without an entry in force means the person stated 0 (nothing was open).
        const view = (entry: { readonly id: string } | undefined, amount: number) => ({
          period: wanted,
          openingAmount: entry === undefined ? 0 : amount,
          entryId: entry?.id ?? null,
          filedElsewhere: filed === undefined ? null : { filingId: filed.id, note: filed.note },
        });
        if (input.expectedEntryId !== undefined && input.expectedEntryId !== (current?.id ?? null)) {
          throw new LedgerError('opening_changed', `The VAT carried over for ${wanted.from} to ${wanted.to} was changed by someone else since it was read. Read opening.overview again and decide anew.`);
        }
        if (existing === undefined && input.amount === 0) {
          await periods.create(wanted);
          return { period: view(undefined, 0), changed: true, entry: null, reversedEntryId: null };
        }
        const unchanged = current === undefined ? input.amount === 0 : current.entryDate === carryOver && currentAmount === input.amount;
        if (unchanged) return { period: view(current, currentAmount), changed: false, entry: null, reversedEntryId: null };

        if (input.amount !== 0) {
          for (const other of await periods.list()) {
            if (other.kind === wanted.kind || !overlaps(other, wanted)) continue;
            if (entries.has(other.id)) {
              throw new LedgerError('vat_carry_over_overlap', `The ${other.kind} ${other.from} to ${other.to} has VAT carried over and overlaps ${wanted.from} to ${wanted.to}. Set that one to 0 first, so no day is counted twice.`);
            }
          }
        }
        const row = existing ?? (await periods.create(wanted));
        const { posted, reversedEntryId } = await replaceOpeningEntry(context, countries, {
          current,
          sourceId: row.id,
          date: carryOver,
          description: `VAT carried over ${wanted.from} to ${wanted.to}`,
          reversalDescription: `Reversal: VAT carried over ${wanted.from} to ${wanted.to}`,
          accountId: payable.id,
          amount: -input.amount,
          currency: organization.baseCurrency,
        });
        return { period: view(posted, input.amount), changed: true, entry: posted === undefined ? null : entryOutput.parse(posted), reversedEntryId };
      },
    }),
  );

  registry.register(
    defineCommand({
      name: 'opening.overview',
      description:
        'The opening balances (ADR-0027): the carry-over date of the organization (derived from its latest completed import run: 1 January of the first open imported year, or the cut-over date when every imported year is closed; null without an import), ' +
        'and for every bank account and the cash box the opening amount in force (or none), its entry and date, the date a new one would get, and the balance of the ledger account by all posted entries up to today, so it can be compared with a statement. ' +
        'vatPeriods: every period that has a VAT carry-over row, and every period recorded as filed elsewhere (not withdrawn) that ends before the carry-over date, oldest first, with the VAT carried over in force (positive = owed; 0 = stated as nothing open; null = not stated yet), its entry, and the record filed elsewhere (id and note) if there is one; empty without a carry-over date. Read only.',
      input: z.object({}),
      output: z.object({ carryOverDate: isoDate.nullable(), currency: z.string(), cash: targetOutput.nullable(), bankAccounts: z.array(targetOutput), vatPeriods: z.array(vatPeriodOutput) }),
      scope: 'bank:read',
      risk: 'read',
      handler: async (_input, context) => {
        const ledger = context.tx.get(LEDGER_STORE);
        const organization = await organizationOf(context);
        const carryOver = await carryOverDateOf(context);
        const currentByTarget = await currentOpeningEntries(ledger);
        const movements = await ledger.accountMovements({ to: today(context) });
        const balance = (accountId: string) => movements.filter((m) => m.accountId === accountId && m.currency === organization.baseCurrency).reduce((sum, m) => sum + m.balance, 0);
        const describe = async (target: Target, date: string | null) => {
          const entry = currentByTarget.get(target.sourceId);
          return {
            kind: target.kind,
            bankAccountId: target.bankAccountId,
            name: target.name,
            active: target.active,
            openingAmount: entry === undefined ? null : await openingAmount(ledger, entry, target),
            entryId: entry?.id ?? null,
            entryDate: entry?.entryDate ?? null,
            date,
            ledgerBalance: balance(target.ledgerAccountId),
          };
        };
        const cash = await cashTarget(context);
        const bankAccounts = await context.tx.get(BANK_ACCOUNT_STORE).list();
        const vatPeriods = [];
        if (carryOver !== null) {
          const payableId = (await ledger.listAccounts({ activeOnly: false })).find((account) => account.systemRole === VAT_PAYABLE_ROLE)?.id;
          const rows = await context.tx.get(VAT_CARRY_OVER_STORE).list();
          const filings = await externalPeriodsBefore(context, carryOver);
          const key = (kind: string, from: string) => `${kind}:${from}`;
          const periods = new Map<string, { kind: 'month' | 'quarter'; from: string; to: string; rowId: string | null; filing: Filing | null }>();
          for (const filing of filings) periods.set(key(filing.periodKind, filing.periodStart), { kind: filing.periodKind, from: filing.periodStart, to: filing.periodEnd, rowId: null, filing });
          for (const row of rows) {
            const known = periods.get(key(row.kind, row.from));
            periods.set(key(row.kind, row.from), { kind: row.kind, from: row.from, to: row.to, rowId: row.id, filing: known?.filing ?? null });
          }
          for (const found of [...periods.values()].sort((a, b) => (a.from < b.from ? -1 : a.from > b.from ? 1 : a.kind < b.kind ? -1 : 1))) {
            const entry = found.rowId === null ? undefined : currentByTarget.get(found.rowId);
            vatPeriods.push({
              period: { kind: found.kind, from: found.from, to: found.to },
              // A row without an entry in force: the person stated 0. No row: not stated yet.
              openingAmount: found.rowId === null ? null : entry === undefined || payableId === undefined ? 0 : -(await openingAmountOn(ledger, entry, payableId)),
              entryId: entry?.id ?? null,
              filedElsewhere: found.filing === null ? null : { filingId: found.filing.id, note: found.filing.note },
            });
          }
        }
        return {
          carryOverDate: carryOver,
          vatPeriods,
          currency: organization.baseCurrency,
          cash: cash === undefined ? null : await describe(cash, carryOver),
          bankAccounts: await Promise.all(
            bankAccounts.map((account) =>
              describe({ kind: 'bank_account', bankAccountId: account.id, name: account.name, active: account.active, ledgerAccountId: account.ledgerAccountId, sourceId: account.id }, account.startDate),
            ),
          ),
        };
      },
    }),
  );
}
