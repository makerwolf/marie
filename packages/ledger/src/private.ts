/**
 * The evaluation of private money (ADR-0040, section 5): every posted line on a private account in one year, by entry date.
 * A private account is the system account `private` or an account below it (the imported accounts of closed years).
 *
 * Signs are those of the ledger: a positive amount is a debit on the private account (money or value went to the owner: a
 * withdrawal, income tax paid), a negative amount a credit (money came in from the owner). The rows of a year add up to the
 * movement of the private account in that year.
 *
 * Kinds, from what is stored:
 *  - `income_tax`: the line carries the purpose `income_tax` or `income_tax_charges` (kept in `purpose`); a refund is negative;
 *  - `paid_receipt`: the entry comes from a receipt or an invoice payment (source type `receipt` or `document`): a cost or a
 *    payment made from the owner's pocket; `receiptId` or `documentId` points to the document;
 *  - `private_share`: the line carries the purpose `private_share`: the private part of a receipt line, booked with the receipt
 *    (ADR-0051); `receiptId` points to the receipt. A receipt paid from the private account and with a private share gives both
 *    a `paid_receipt` and a `private_share` row;
 *  - `withdrawal` / `deposit`: any other line, by the sign.
 */
import { defineCommand, type CommandRegistry, type HandlerContext } from '@marie/core';
import { z } from 'zod';
import { LEDGER_STORE, type Account, type AccountLine } from './repository.js';

export const PRIVATE_KINDS = ['withdrawal', 'deposit', 'income_tax', 'paid_receipt', 'private_share'] as const;
export type PrivateKind = (typeof PRIVATE_KINDS)[number];

export interface PrivateRow {
  readonly entryId: string;
  readonly entryDate: string;
  readonly description: string;
  readonly amount: number;
  readonly currency: string;
  readonly kind: PrivateKind;
  readonly purpose: 'income_tax' | 'income_tax_charges' | null;
  readonly receiptId: string | null;
  readonly documentId: string | null;
}

/** The ids of the system account `private` and of every account below it. */
export function privateAccountIds(accounts: readonly Account[]): string[] {
  const root = accounts.find((account) => account.systemRole === 'private');
  if (root === undefined) return [];
  const ids = new Set([root.id]);
  for (let grew = true; grew; ) {
    grew = false;
    for (const account of accounts) {
      if (account.parentId !== null && ids.has(account.parentId) && !ids.has(account.id)) {
        ids.add(account.id);
        grew = true;
      }
    }
  }
  return [...ids];
}

export function privateRowOf(line: AccountLine): PrivateRow {
  const share = line.purpose === 'private_share';
  const taxPurpose = line.purpose === 'income_tax' || line.purpose === 'income_tax_charges' ? line.purpose : null;
  const kind: PrivateKind =
    share
      ? 'private_share'
      : taxPurpose !== null
        ? 'income_tax'
        : line.sourceType === 'receipt' || line.sourceType === 'document'
          ? 'paid_receipt'
          : line.amount > 0
            ? 'withdrawal'
            : 'deposit';
  return {
    entryId: line.entryId,
    entryDate: line.entryDate,
    description: line.description,
    amount: line.amount,
    currency: line.currency,
    kind,
    purpose: taxPurpose,
    receiptId: kind === 'paid_receipt' || kind === 'private_share' ? (line.receiptId ?? (line.sourceType === 'receipt' ? line.sourceId : null)) : null,
    documentId: kind === 'paid_receipt' || kind === 'private_share' ? (line.documentId ?? (line.sourceType === 'document' ? line.sourceId : null)) : null,
  };
}

const kindOutput = z.enum(PRIVATE_KINDS);
const currency = z.string().length(3);
const rowOutput = z.object({
  entryId: z.uuid(),
  entryDate: z.iso.date(),
  description: z.string(),
  amount: z.int().describe('Signed minor units, debit positive: positive = went to the owner, negative = came from the owner.'),
  currency,
  kind: kindOutput,
  purpose: z.enum(['income_tax', 'income_tax_charges']).nullable().describe('For kind income_tax: the tax itself or its ancillary charges.'),
  receiptId: z.uuid().nullable(),
  documentId: z.uuid().nullable(),
});

export function registerPrivateCommands(registry: CommandRegistry): void {
  registry.register(
    defineCommand({
      name: 'private.list',
      description:
        'The private money of a calendar year (year) or a span (from/to, entry dates, inclusive; neither: every row): every posted line on the private account or an account below it, with its kind ' +
        '(withdrawal, deposit, income_tax with its purpose, or paid_receipt for a receipt or invoice payment paid privately, with a link ' +
        'to the document, or private_share for the private part of a receipt line, booked with the receipt, also with a link), plus totals per month and per kind. Amounts are signed as in the ledger (positive: went to the owner, ' +
        'negative: came from the owner; a refund of income tax is negative); the rows add up to the movement of the private account. direction (deposit | withdrawal) and amountFrom/amountTo (minor units, inclusive, without sign) narrow the rows; byKind and byMonth (with the year of each month) are the totals of the rows returned. year together with from or to is refused (invalid_input).',
      input: z.object({
        year: z.int().min(1900).max(2999).optional().describe('A calendar year; not together with from or to. Without year, from and to every row is returned.'),
        from: z.iso.date().optional().describe('First entry date, inclusive.'),
        to: z.iso.date().optional().describe('Last entry date, inclusive.'),
        direction: z.enum(['deposit', 'withdrawal']).optional().describe('deposit: the row came from the owner (negative amount); withdrawal: it went to the owner (positive amount, income tax included).'),
        amountFrom: z.int().min(0).optional().describe('Minor units, inclusive, compared with the amount of the row without its sign (own currency).'),
        amountTo: z.int().min(0).optional().describe('Minor units, inclusive, compared with the amount of the row without its sign (own currency).'),
      }).refine((value) => value.year === undefined || (value.from === undefined && value.to === undefined), { message: 'Give either year or from/to, not both.' }),
      output: z.object({
        year: z.int().nullable(),
        from: z.iso.date().nullable(),
        to: z.iso.date().nullable(),
        rows: z.array(rowOutput),
        byKind: z.array(z.object({ kind: kindOutput, currency, amount: z.int() })),
        byMonth: z.array(z.object({ year: z.int(), month: z.int().min(1).max(12), kind: kindOutput, currency, amount: z.int() })),
      }),
      scope: 'ledger:read',
      risk: 'read',
      handler: async (input, context: HandlerContext) => {
        const from = input.year !== undefined ? `${input.year}-01-01` : (input.from ?? null);
        const to = input.year !== undefined ? `${input.year}-12-31` : (input.to ?? null);
        const repository = context.tx.get(LEDGER_STORE);
        const ids = privateAccountIds(await repository.listAccounts({ activeOnly: false }));
        const lines = await repository.accountLines(ids, { from: from ?? '0001-01-01', to: to ?? '9999-12-31' });
        const rows = lines
          .map(privateRowOf)
          .filter((row) => input.direction === undefined || (input.direction === 'deposit' ? row.amount < 0 : row.amount > 0))
          .filter((row) => input.amountFrom === undefined || Math.abs(row.amount) >= input.amountFrom)
          .filter((row) => input.amountTo === undefined || Math.abs(row.amount) <= input.amountTo);
        const kindTotals = new Map<string, { kind: PrivateKind; currency: string; amount: number }>();
        const monthTotals = new Map<string, { year: number; month: number; kind: PrivateKind; currency: string; amount: number }>();
        for (const row of rows) {
          const kindKey = `${row.kind}|${row.currency}`;
          const known = kindTotals.get(kindKey);
          kindTotals.set(kindKey, { kind: row.kind, currency: row.currency, amount: (known?.amount ?? 0) + row.amount });
          const rowYear = Number(row.entryDate.slice(0, 4));
          const month = Number(row.entryDate.slice(5, 7));
          const monthKey = `${rowYear}|${month}|${kindKey}`;
          const knownMonth = monthTotals.get(monthKey);
          monthTotals.set(monthKey, { year: rowYear, month, kind: row.kind, currency: row.currency, amount: (knownMonth?.amount ?? 0) + row.amount });
        }
        return {
          year: input.year ?? null,
          from,
          to,
          rows,
          byKind: [...kindTotals.values()],
          byMonth: [...monthTotals.values()].sort((a, b) => a.year - b.year || a.month - b.month),
        };
      },
    }),
  );
}
