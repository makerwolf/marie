/**
 * Opening balances (ADR-0027, section 2): what a bank account or the cash box holds on the first day of the first year MARIE
 * keeps. Each balance is one posted entry of `source_type = 'opening'` between the account taken over and the hidden system
 * account `opening_balance` (equity, no tax code, no report line). It touches no income or expense account and carries no tax
 * line, so no profit figure, no report line of a tax form and no VAT return picks it up, and no filing lock applies to it.
 * The entry points to its source record (`source_id`): the bank account, or the ledger account of the cash box. A change is a
 * reversal and a new entry in one transaction (ADR-0010).
 *
 * Scopes: `bank:read`, `bank:write`.
 */
import { defineCommand, type CommandRegistry, type CountryRegistry, type HandlerContext } from '@marie/core';
import { z } from 'zod';
import { entryOutput } from './commands.js';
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
  const ledger = context.tx.get(LEDGER_STORE);
  const accounts = await ledger.listAccounts({ activeOnly: false });
  const found = accounts.find((account) => account.systemRole === OPENING_ROLE);
  if (found !== undefined) return found;
  const organization = await organizationOf(context);
  const profiles = context.tx.get(TAX_PROFILE_STORE);
  const profile = (await profiles.at(on)) ?? (await profiles.list()).at(-1);
  if (profile === undefined) throw new LedgerError('tax_profile_missing', 'The organization has no tax profile yet; the chart of accounts comes from it. Set the tax profile first.');
  const module = countries.get(organization.country);
  const spec = module.chart.template(profile.vatScheme, on).find((account) => account.systemRole === OPENING_ROLE);
  if (spec === undefined) throw new LedgerError('opening_account_missing', `The chart template of the country module has no account with the system role "${OPENING_ROLE}".`);
  const locale = module.meta.locales.find((candidate) => spec.labels[candidate] !== undefined) ?? Object.keys(spec.labels)[0];
  const name = locale === undefined ? undefined : spec.labels[locale];
  if (name === undefined) throw new LedgerError('opening_account_missing', 'The template account for the opening balances has no label.');
  if (accounts.some((account) => account.templateKey === spec.key)) {
    throw new LedgerError('opening_account_missing', `The account "${spec.key}" is installed but does not have the system role "${OPENING_ROLE}".`);
  }
  return ledger.createAccount({ key: spec.key.toLowerCase(), name, kind: 'equity', templateKey: spec.key, systemRole: OPENING_ROLE, visibleInSimpleMode: false });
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

/** The amount the opening entry put on the account of the target. */
async function openingAmount(ledger: LedgerRepository, entry: JournalEntrySummary, target: Target): Promise<number> {
  const full = await ledger.getEntry(entry.id);
  return full?.lines.filter((line) => line.accountId === target.ledgerAccountId).reduce((sum, line) => sum + line.amount, 0) ?? 0;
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

const setBalanceInput = z.discriminatedUnion('target', [
  z.object({
    target: z.literal('bank_account'),
    bankAccountId: id,
    /** Signed minor units of the base currency: what the account held on its start date (may be 0 or negative). */
    amount: z.int(),
  }),
  z.object({
    target: z.literal('cash'),
    amount: z.int(),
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
        'Refused when the year of the date is closed (period_closed).',
      input: setBalanceInput,
      output: setBalanceOutput,
      scope: 'bank:write',
      risk: 'book',
      inverse: 'opening.set_balance',
      handler: async (input, context) => {
        const ledger = context.tx.get(LEDGER_STORE);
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
        let reversedEntryId: string | null = null;
        if (current !== undefined) {
          reversedEntryId = current.id;
          await ledger.reverseEntry(current.id, { description: `Reversal: opening balance ${target.name}` });
        }
        let posted: JournalEntry | undefined;
        if (input.amount !== 0) {
          const counter = await openingAccount(context, countries, date);
          const draft = await ledger.createDraft({
            entryDate: date,
            description: `Opening balance ${target.name}`,
            sourceType: 'opening',
            sourceId: target.sourceId,
            lines: [
              { accountId: target.ledgerAccountId, amount: input.amount, currency: organization.baseCurrency },
              { accountId: counter.id, amount: -input.amount, currency: organization.baseCurrency },
            ],
          });
          posted = await ledger.postEntry(draft.id);
        }
        return { target: await view(posted, input.amount), changed: true, entry: posted === undefined ? null : entryOutput.parse(posted), reversedEntryId };
      },
    }),
  );

  registry.register(
    defineCommand({
      name: 'opening.overview',
      description:
        'The opening balances (ADR-0027): the carry-over date of the organization (derived from its latest completed import run: 1 January of the first open imported year, or the cut-over date when every imported year is closed; null without an import), ' +
        'and for every bank account and the cash box the opening amount in force (or none), its entry and date, the date a new one would get, and the balance of the ledger account by all posted entries up to today, so it can be compared with a statement. Read only.',
      input: z.object({}),
      output: z.object({ carryOverDate: isoDate.nullable(), currency: z.string(), cash: targetOutput.nullable(), bankAccounts: z.array(targetOutput) }),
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
        return {
          carryOverDate: carryOver,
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
