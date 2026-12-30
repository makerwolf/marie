/**
 * `overview.money_flow`: what came in and went out over a period, cut into days, weeks, months or years for the chart of the
 * overview, with the same days a year before to compare with. It lives beside `overview.get` because it reads the ledger and the
 * receipts. Read-only.
 *
 * Money is what posted entries moved on the bank accounts and the cash box: a transfer between two of them counts for nothing, an
 * opening balance is no income, and a reversal is taken off the side of the entry it takes back.
 */
import { defineCommand, type CommandRegistry, type HandlerContext } from '@marie/core';
import { BANK_ACCOUNT_STORE, LEDGER_STORE, LedgerError, ORGANIZATION_STORE, privateAccountIds, type MoneyFlowDay } from '@marie/ledger';
import { RECEIPT_STORE } from '@marie/receipts';
import { z } from 'zod';

const isoDate = z.iso.date();
/** The days a caller can ask for: the calendar arithmetic below needs a year before and a day after, and a column per year. */
const askedDate = isoDate.refine((day) => day >= '1900-01-01' && day <= '2100-12-31', { message: 'The date must lie between 1900-01-01 and 2100-12-31.' });
const minor = z.int();

export const FLOW_INTERVALS = ['day', 'week', 'month', 'year'] as const;
export type FlowInterval = (typeof FLOW_INTERVALS)[number];
export type FlowBucket = { from: string; to: string; moneyIn: number; moneyOut: number };

const DAY_MS = 86_400_000;
const at = (iso: string): Date => new Date(`${iso}T00:00:00Z`);
const isoOf = (date: Date): string => date.toISOString().slice(0, 10);
export const addDays = (iso: string, days: number): string => isoOf(new Date(at(iso).getTime() + days * DAY_MS));
const daysIn = (from: string, to: string): number => Math.round((at(to).getTime() - at(from).getTime()) / DAY_MS) + 1;
const monthEnd = (iso: string): string => isoOf(new Date(Date.UTC(Number(iso.slice(0, 4)), Number(iso.slice(5, 7)), 0)));

/** The step that gives a readable number of columns: a month in days, a quarter in weeks, up to three years in months, more in years. */
export function intervalOf(from: string, to: string): FlowInterval {
  const days = daysIn(from, to);
  if (days <= 31) return 'day';
  if (days <= 93) return 'week';
  if (days <= 3 * 366) return 'month';
  return 'year';
}

/** The last day of the calendar step a day lies in; a week ends on Sunday. */
function stepEnd(day: string, interval: FlowInterval): string {
  switch (interval) {
    case 'day':
      return day;
    case 'week':
      return addDays(day, (7 - at(day).getUTCDay()) % 7);
    case 'month':
      return monthEnd(day);
    case 'year':
      return `${day.slice(0, 4)}-12-31`;
  }
}

/** Every step from `from` to `to`, also the empty ones; the first and the last are cut to the range. `days` is sorted by date. */
export function bucketsOf(days: readonly MoneyFlowDay[], from: string, to: string, interval: FlowInterval): FlowBucket[] {
  const buckets: FlowBucket[] = [];
  let next = 0;
  for (let start = from; start <= to; ) {
    const end = stepEnd(start, interval);
    const bucket = { from: start, to: end < to ? end : to, moneyIn: 0, moneyOut: 0 };
    for (let day = days[next]; day !== undefined && day.date <= bucket.to; day = days[++next]) {
      bucket.moneyIn += day.moneyIn;
      bucket.moneyOut += day.moneyOut;
    }
    buckets.push(bucket);
    // The day after the last one may not exist (9999-12-31).
    if (bucket.to >= to) break;
    start = addDays(bucket.to, 1);
  }
  return buckets;
}

/** The same day a year before. The last day of a month stays the last day of it, so February compares with the whole February. */
export function yearBefore(iso: string): string {
  const first = `${String(Number(iso.slice(0, 4)) - 1).padStart(4, '0')}${iso.slice(4, 7)}-01`;
  const last = monthEnd(first);
  const same = `${first.slice(0, 8)}${iso.slice(8)}`;
  return iso === monthEnd(iso) || same > last ? last : same;
}

const totalOf = (days: readonly MoneyFlowDay[]): { moneyIn: number; moneyOut: number } =>
  days.reduce((sum, day) => ({ moneyIn: sum.moneyIn + day.moneyIn, moneyOut: sum.moneyOut + day.moneyOut }), { moneyIn: 0, moneyOut: 0 });

const moneyFlowOutput = z.object({
  currency: z.string(),
  /** The days the columns cover; null when no bound was given and nothing is booked. */
  from: isoDate.nullable(),
  to: isoDate.nullable(),
  interval: z.enum(FLOW_INTERVALS),
  buckets: z.array(z.object({ from: isoDate, to: isoDate, moneyIn: minor, moneyOut: minor })),
  moneyIn: minor,
  moneyOut: minor,
  /** The same days a year before, up to today at most; null when the period has no start, lies in the future or nothing moved then. */
  previous: z.object({ from: isoDate, to: isoDate, moneyIn: minor, moneyOut: minor }).nullable(),
  /** The receipts added in the period by the day they reached MARIE; null without `receipts:read`. */
  receipts: z.object({ added: z.int(), fromOldSystem: z.int() }).nullable(),
  /** The accounts to choose from: the bank accounts and the cash box. `id` is the ledger account. */
  accounts: z.array(z.object({ id: z.uuid(), name: z.string() })),
});

/** The accounts that hold money, by their own names: bank accounts first, then the general bank account and the cash box of the chart. */
async function moneyAccounts(context: HandlerContext): Promise<{ id: string; name: string }[]> {
  const found = new Map((await context.tx.get(BANK_ACCOUNT_STORE).list()).map((account) => [account.ledgerAccountId, account.name]));
  for (const account of await context.tx.get(LEDGER_STORE).listAccounts({ activeOnly: false })) {
    if ((account.systemRole === 'bank' || account.systemRole === 'cash') && !found.has(account.id)) found.set(account.id, account.name);
  }
  return [...found].map(([id, name]) => ({ id, name }));
}

export function registerMoneyFlowCommand(registry: CommandRegistry): void {
  registry.register(
    defineCommand({
      name: 'overview.money_flow',
      description:
        'What came in and went out over a period (from/to, entry dates, inclusive; a bound left out: from the first booking, up to today), cut into days (up to 31 days), weeks (up to 93), months (up to three years) or years. ' +
        'Money is what posted entries moved on the bank accounts and the cash box, VAT included: a transfer between two of them counts for nothing, opening balances are left out, and a reversal is taken off the side of the entry it reverses (a value can be negative). ' +
        'It is not the profit: private money, tax payments and assets count too. accountId (from accounts of the answer) narrows to one account, where transfers to the other accounts count; withoutPrivate takes the private part out. ' +
        'previous holds the same days a year before, up to today at most (null when nothing moved then). receipts counts the receipts added to MARIE in the period, by the day they were added, not by their date (null without receipts:read). ' +
        'Amounts are minor units of the currency of the organization; movements in another currency are left out. Read-only.',
      input: z
        .object({
          from: askedDate.optional(),
          to: askedDate.optional(),
          accountId: z.uuid().optional().describe('The ledger account of one bank account or the cash box, from accounts of the answer.'),
          withoutPrivate: z.boolean().default(false).describe('Leaves out what went to or came from the owner (the private account and the accounts below it).'),
        })
        .refine((value) => value.from === undefined || value.to === undefined || value.from <= value.to, { message: 'from must not be after to.' }),
      output: moneyFlowOutput,
      scope: 'ledger:read',
      risk: 'read',
      handler: async (input, context) => {
        const organization = await context.tx.get(ORGANIZATION_STORE).get();
        if (organization === undefined) throw new Error('The organization does not exist.');
        const currency = organization.baseCurrency;
        const ledger = context.tx.get(LEDGER_STORE);
        const accounts = await moneyAccounts(context);
        if (input.accountId !== undefined && !accounts.some((account) => account.id === input.accountId)) {
          throw new LedgerError('unknown_account', 'This account is neither a bank account nor the cash box.');
        }
        const withoutIds = input.withoutPrivate ? privateAccountIds(await ledger.listAccounts({ activeOnly: false })) : [];
        const read = (range: { from?: string | undefined; to?: string | undefined }) =>
          ledger.moneyFlowByDay({
            ...range,
            currency,
            moneyAccountIds: input.accountId === undefined ? accounts.map((account) => account.id) : [input.accountId],
            withoutAccountIds: withoutIds,
          });
        const today = context.now.toISOString().slice(0, 10);

        const days = await read({ from: input.from, to: input.to });
        const [first, last] = [days[0]?.date, days.at(-1)?.date];
        // An open end is today, or the last booking when that lies later.
        const to = input.to ?? (last !== undefined && last > today ? last : today);
        let from = input.from ?? first;
        if (from !== undefined && from > to) from = undefined;
        const interval = from === undefined ? 'month' : intervalOf(from, to);
        let end = to;
        if (interval === 'year' && from !== undefined) {
          // A span of many years shows the years with bookings, not the empty ones before and after.
          if (first !== undefined && first > from) from = first;
          const latest = last !== undefined && last > today ? last : today;
          if (latest >= from && latest < end) end = latest;
        }

        let previous: z.output<typeof moneyFlowOutput>['previous'] = null;
        if (input.from !== undefined && input.from <= today) {
          const range = { from: yearBefore(input.from), to: yearBefore(to < today ? to : today) };
          const before = await read(range);
          if (before.length > 0) previous = { ...range, ...totalOf(before) };
        }

        let receipts: z.output<typeof moneyFlowOutput>['receipts'] = null;
        if (context.actor.scopes.has('receipts:read')) {
          const added = await context.tx.get(RECEIPT_STORE).countAdded({ from: input.from, to: input.to });
          receipts = { added: added.total, fromOldSystem: added.imported };
        }

        return {
          currency,
          from: from ?? null,
          to: from === undefined ? null : end,
          interval,
          buckets: from === undefined ? [] : bucketsOf(days, from, end, interval),
          ...totalOf(days),
          previous,
          receipts,
          accounts,
        };
      },
    }),
  );
}
