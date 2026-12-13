/** The model of the page "Privat" (ADR-0040, section 5): what `private.list` returns, grouped for the table, the monthly totals and the CSV. */
import type { CommandOutput } from '../../api/client';
import { PERIOD_THIS_YEAR, type ListFilterOptions } from '../filters';

/** "Privat" opens at this year; it is narrowed by the entry date, deposit or withdrawal, and the amount (ADR-0053). */
export const PRIVATE_FILTER_OPTIONS: ListFilterOptions = { defaultPeriod: PERIOD_THIS_YEAR, directions: ['deposit', 'withdrawal'], amount: true };

export type PrivateList = CommandOutput<'private.list'>;
export type PrivateRow = PrivateList['rows'][number];
export type PrivateKind = PrivateRow['kind'];
type Purpose = 'income_tax' | 'income_tax_charges';

export const COLUMNS = ['withdrawal', 'deposit', 'income_tax', 'paid_receipt', 'private_share'] as const satisfies readonly PrivateKind[];

/**
 * The amount as the page shows it. The ledger's sign is debit positive (went to the owner). Deposits and what the owner paid for the
 * business are shown as positive amounts (they came in); income tax keeps its sign, so a refund is negative. The private share of an
 * expense went to the owner (the business paid it for him): it keeps the ledger's sign like a withdrawal.
 */
export function shown(kind: PrivateKind, amount: number): number {
  return kind === 'deposit' || kind === 'paid_receipt' ? -amount : amount;
}

/** One line of the table. Income tax and its ancillary charges of one entry are one line with parts. */
export interface DisplayRow {
  readonly key: string;
  readonly entryId: string;
  readonly entryDate: string;
  readonly description: string;
  readonly kind: PrivateKind;
  readonly currency: string;
  /** As shown (see `shown`). */
  readonly amount: number;
  /** The ancillary charges inside an income tax line; 0 for the other kinds. */
  readonly charges: number;
  readonly receiptId: string | null;
  readonly documentId: string | null;
}

export function displayRows(rows: readonly PrivateRow[]): DisplayRow[] {
  const result: DisplayRow[] = [];
  const taxByEntry = new Map<string, number>();
  rows.forEach((row, index) => {
    if (row.kind === 'income_tax') {
      const key = `${row.entryId}|${row.currency}`;
      const at = taxByEntry.get(key);
      const charges = row.purpose === 'income_tax_charges' ? row.amount : 0;
      const known = at === undefined ? undefined : result[at];
      if (at !== undefined && known !== undefined) {
        result[at] = { ...known, amount: known.amount + row.amount, charges: known.charges + charges };
        return;
      }
      taxByEntry.set(key, result.length);
      result.push({ key, entryId: row.entryId, entryDate: row.entryDate, description: row.description, kind: row.kind, currency: row.currency, amount: row.amount, charges, receiptId: null, documentId: null });
      return;
    }
    result.push({
      key: `${row.entryId}|${index}`,
      entryId: row.entryId,
      entryDate: row.entryDate,
      description: row.description,
      kind: row.kind,
      currency: row.currency,
      amount: shown(row.kind, row.amount),
      charges: 0,
      receiptId: row.receiptId,
      documentId: row.documentId,
    });
  });
  return result;
}

/** Amounts per currency. */
export type PerCurrency = ReadonlyMap<string, number>;

export interface MonthTotals {
  readonly year: number;
  readonly month: number;
  readonly byKind: Readonly<Record<PrivateKind, PerCurrency>>;
}

function emptyKinds(): Record<PrivateKind, Map<string, number>> {
  return { withdrawal: new Map(), deposit: new Map(), income_tax: new Map(), paid_receipt: new Map(), private_share: new Map() };
}

/** Totals per month (a period can span several years, so a month is a year and a month) and over all rows shown. */
export function monthTotals(list: PrivateList): { months: MonthTotals[]; year: Readonly<Record<PrivateKind, PerCurrency>> } {
  const months = new Map<string, { year: number; month: number; kinds: Record<PrivateKind, Map<string, number>> }>();
  const year = emptyKinds();
  for (const entry of list.byMonth) {
    const key = `${entry.year}-${String(entry.month).padStart(2, '0')}`;
    const known = months.get(key) ?? { year: entry.year, month: entry.month, kinds: emptyKinds() };
    months.set(key, known);
    const value = shown(entry.kind, entry.amount);
    known.kinds[entry.kind].set(entry.currency, (known.kinds[entry.kind].get(entry.currency) ?? 0) + value);
    year[entry.kind].set(entry.currency, (year[entry.kind].get(entry.currency) ?? 0) + value);
  }
  return { months: [...months].sort(([a], [b]) => (a < b ? -1 : 1)).map(([, month]) => ({ year: month.year, month: month.month, byKind: month.kinds })), year };
}

/** The file name of the CSV follows the period: `privat-2026.csv` for a calendar year, else the days (`privat-2026-03-01_2026-03-31.csv`, `privat-alle.csv`). */
export function privateFileName(range: { from?: string; to?: string }): string {
  const { from, to } = range;
  if (from !== undefined && to !== undefined && from.slice(0, 4) === to.slice(0, 4) && from.slice(5) === '01-01' && to.slice(5) === '12-31') return `privat-${from.slice(0, 4)}.csv`;
  if (from !== undefined && to !== undefined) return `privat-${from}_${to}.csv`;
  if (from !== undefined) return `privat-ab-${from}.csv`;
  if (to !== undefined) return `privat-bis-${to}.csv`;
  return 'privat-alle.csv';
}

function plain(minor: number, locale: 'de' | 'en'): string {
  const abs = Math.abs(minor);
  return `${minor < 0 ? '-' : ''}${Math.trunc(abs / 100)}${locale === 'de' ? ',' : '.'}${String(abs % 100).padStart(2, '0')}`;
}

/** A text of a person or an import as a CSV field: quoted when needed, and a leading formula character gets an apostrophe. */
function textField(value: string): string {
  const safe = /^(?:[ \t\r\n]*[=+\-@]|[\t\r\n])/u.test(value) ? `'${value}` : value;
  return /[;"\r\n]/u.test(safe) ? `"${safe.replace(/"/gu, '""')}"` : safe;
}

/**
 * The rows as CSV (semicolon, BOM, CRLF, like the asset register): one line per ledger line, so the ancillary charges of income tax keep
 * their own line with the purpose. Amounts are as the page shows them.
 */
export function privateCsv(
  list: PrivateList,
  input: { locale: 'de' | 'en'; header: readonly string[]; kind: (kind: PrivateKind) => string; purpose: (purpose: Purpose) => string },
): string {
  const lines = [
    input.header.join(';'),
    ...list.rows.map((row) =>
      [row.entryDate, input.kind(row.kind), row.purpose === null ? '' : input.purpose(row.purpose), textField(row.description), plain(shown(row.kind, row.amount), input.locale), row.currency].join(';'),
    ),
  ];
  return `﻿${lines.join('\r\n')}\r\n`;
}
