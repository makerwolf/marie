/**
 * Reconciliation totals: sums of the planned entries per calendar year (the payment date), so the owner can compare the
 * reconstruction with what he filed. UNLIKE EVERYTHING ELSE this import prints, this holds amounts of the real account.
 * It is written only to a git-ignored file, never to the console and never to the report (see the command line).
 *
 * All amounts are computed from integer minor units and shown in major units with two decimals. The sums are
 * bookings reconstructed per payment date (cash basis), not figures of a filed return.
 */
import type { InvoiceNumberFormat } from './open-invoices.js';
import { refKey, type ImportPlan } from './plan.js';
import { REASONS } from './reasons.js';

export const TOTALS_NOTE = 'Sums of bookings reconstructed per payment date (cash basis) from the export; not figures of a filed return.';

type Direction = 'revenue' | 'expense';

export interface TotalsHeader {
  readonly sourceSystem: string;
  readonly cutover: string;
  /** The last year imported as closed, or null. */
  readonly closedThroughYear: number | null;
  readonly missingCurrencyAssumedAsBase: boolean;
  /** ISO date and time of the run. */
  readonly runAt: string;
  readonly note: string;
}

export interface YearTotals {
  readonly year: number;
  readonly revenueNet: string;
  readonly expensesNet: string;
  readonly outputTax: string;
  readonly inputTax: string;
  readonly entries: number;
}

export interface RateTotals {
  readonly year: number;
  readonly direction: Direction;
  readonly ratePercent: string;
  readonly net: string;
  readonly tax: string;
  readonly lines: number;
}

export interface AccountTotals {
  readonly year: number;
  readonly accountNumber: string;
  readonly accountName: string;
  readonly direction: Direction;
  readonly net: string;
  readonly tax: string;
  readonly lines: number;
}

export interface NotInSums {
  /** `null`: the year is not known. */
  readonly year: number | null;
  readonly reason: string;
  readonly kind: string;
  readonly count: number;
  /** Empty where an amount cannot be determined for every record of the row. */
  readonly amount: string;
}

/** The planned receipts of an open year (only with an account mapping). */
export interface OpenReceiptYearTotals {
  readonly year: number;
  readonly unpaid: number;
  readonly paid: number;
  readonly net: string;
  readonly tax: string;
}

export interface OpenReceiptCodeTotals {
  readonly year: number;
  readonly categoryKey: string;
  readonly taxCodeKey: string;
  readonly net: string;
  readonly tax: string;
  readonly lines: number;
}

/** The planned issued invoices of an open year (only with an invoice mapping). */
export interface OpenInvoiceYearTotals {
  readonly year: number;
  readonly unpaid: number;
  readonly partlyPaid: number;
  readonly paid: number;
  /** Invoices that a cancellation invoice cancels: counted here, with their gross, and in no other column (not open, not paid). */
  readonly cancelled: number;
  readonly cancelledGross: string;
  /** Net, tax and gross are those of the planned invoices that are not cancelled. */
  readonly net: string;
  readonly tax: string;
  readonly gross: string;
  /** What the payments before `--until` cover. */
  readonly paidBeforeUntil: string;
  /** The gross total less what was paid before `--until`: the amount still open at the cut-over. */
  readonly stillOpen: string;
}

export interface OpenInvoiceCodeTotals {
  readonly year: number;
  readonly categoryKey: string;
  readonly taxCodeKey: string;
  readonly net: string;
  readonly tax: string;
  readonly lines: number;
}

/** A number format of the issued invoices: the numbers themselves are in this file (it is never printed or committed), the highest ones tell where MARIE's series continues. */
export interface InvoiceNumberTotals {
  readonly prefix: string;
  readonly suffix: string;
  readonly width: number;
  readonly invoicesInExport: number;
  readonly highestInExport: string;
  readonly invoicesPlanned: number;
  readonly highestPlanned: string;
}

export interface Totals {
  readonly header: TotalsHeader;
  readonly years: readonly YearTotals[];
  readonly byRate: readonly RateTotals[];
  readonly byAccount: readonly AccountTotals[];
  readonly notInSums: readonly NotInSums[];
  /** Only with an account mapping. These receipts are planned, not applied: they are in no other block. */
  readonly openReceipts?: { readonly years: readonly OpenReceiptYearTotals[]; readonly byCode: readonly OpenReceiptCodeTotals[] };
  /** Only with an invoice mapping. These invoices are planned, not applied: they are in no other block. */
  readonly openInvoices?: { readonly years: readonly OpenInvoiceYearTotals[]; readonly byCode: readonly OpenInvoiceCodeTotals[]; readonly numbers: readonly InvoiceNumberTotals[]; readonly cancellationNumbers: readonly InvoiceNumberTotals[] };
}

const numberTotals = (format: InvoiceNumberFormat): InvoiceNumberTotals => ({ prefix: format.prefix, suffix: format.suffix, width: format.width, invoicesInExport: format.all, highestInExport: format.highestAll, invoicesPlanned: format.planned, highestPlanned: format.highestPlanned ?? '' });

/** Minor units as major units with two decimals, `.` as the separator. */
export function formatMajor(minor: number): string {
  const sign = minor < 0 ? '-' : '';
  const abs = Math.abs(minor);
  return `${sign}${Math.floor(abs / 100)}.${String(abs % 100).padStart(2, '0')}`;
}

interface Sums {
  net: number;
  tax: number;
  lines: number;
}
const empty = (): Sums => ({ net: 0, tax: 0, lines: 0 });

export function buildTotals(plan: ImportPlan, runAt: Date): Totals {
  const accounts = new Map(plan.accounts.map((account) => [refKey(account.ref), account]));
  const years = new Map<number, { revenue: number; expenses: number; output: number; input: number; entries: number }>();
  const byRate = new Map<string, { year: number; direction: Direction; rateBp: number; sums: Sums }>();
  const byAccount = new Map<string, { year: number; direction: Direction; key: string; sums: Sums }>();

  for (const entry of plan.entries) {
    const year = Number(entry.entryDate.slice(0, 4));
    const total = years.get(year) ?? { revenue: 0, expenses: 0, output: 0, input: 0, entries: 0 };
    years.set(year, total);
    total.entries += 1;
    for (const line of entry.lines) {
      const ref = line.accountRef;
      if (ref.kind === 'technical_account' && ref.id === 'vat_output') total.output += -line.amount;
      else if (ref.kind === 'technical_account' && ref.id === 'vat_input') total.input += line.amount;
      if (line.tax === undefined) continue;
      // a position line: the net is the line (debit for expenses, credit for revenue), the tax is the one of the source
      const net = entry.direction === 'revenue' ? -line.amount : line.amount;
      if (entry.direction === 'revenue') total.revenue += net;
      else total.expenses += net;
      const rateKey = `${year}|${entry.direction}|${line.tax.rateBp}`;
      const rate = byRate.get(rateKey) ?? { year, direction: entry.direction, rateBp: line.tax.rateBp, sums: empty() };
      byRate.set(rateKey, rate);
      const accountKey = `${year}|${entry.direction}|${refKey(ref)}`;
      const account = byAccount.get(accountKey) ?? { year, direction: entry.direction, key: refKey(ref), sums: empty() };
      byAccount.set(accountKey, account);
      for (const sums of [rate.sums, account.sums]) {
        sums.net += net;
        sums.tax += line.tax.amount;
        sums.lines += 1;
      }
    }
  }

  const excluded = new Map<string, { year: number | null; reason: string; kind: string; count: number; amount: number; allKnown: boolean }>();
  for (const item of plan.excluded) {
    const key = `${item.year ?? ''}|${item.reason}|${item.kind}`;
    const row = excluded.get(key) ?? { year: item.year, reason: item.reason, kind: item.kind, count: 0, amount: 0, allKnown: true };
    excluded.set(key, row);
    row.count += 1;
    if (item.amount === null) row.allKnown = false;
    else row.amount += item.amount;
  }
  const notInSums: NotInSums[] = [...excluded.values()]
    .filter((row) => (REASONS as Record<string, { disposition: string }>)[row.reason]?.disposition === 'skipped')
    .sort((a, b) => (a.year ?? 1e9) - (b.year ?? 1e9) || (a.reason < b.reason ? -1 : a.reason > b.reason ? 1 : a.kind < b.kind ? -1 : 1))
    .map((row) => ({ year: row.year, reason: row.reason, kind: row.kind, count: row.count, amount: row.allKnown ? formatMajor(row.amount) : '' }));

  const openYears = new Map<number, { unpaid: number; paid: number; net: number; tax: number }>();
  const openCodes = new Map<string, { year: number; categoryKey: string; taxCodeKey: string; sums: Sums }>();
  for (const receipt of plan.openReceipts) {
    const row = openYears.get(receipt.planYear) ?? { unpaid: 0, paid: 0, net: 0, tax: 0 };
    openYears.set(receipt.planYear, row);
    row[receipt.state] += 1;
    for (const line of receipt.lines) {
      row.net += line.net;
      row.tax += line.tax;
      const [categoryKey, taxCodeKey] = [line.categoryKey ?? '(none)', line.taxCodeKey ?? '(none)'];
      const key = `${receipt.planYear}|${categoryKey}|${taxCodeKey}`;
      const code = openCodes.get(key) ?? { year: receipt.planYear, categoryKey, taxCodeKey, sums: empty() };
      openCodes.set(key, code);
      code.sums.net += line.net;
      code.sums.tax += line.tax;
      code.sums.lines += 1;
    }
  }

  const invoiceYears = new Map<number, { unpaid: number; partlyPaid: number; paid: number; cancelled: number; cancelledGross: number; net: number; tax: number; gross: number; paidTotal: number }>();
  const invoiceCodes = new Map<string, { year: number; categoryKey: string; taxCodeKey: string; sums: Sums }>();
  for (const invoice of plan.openInvoices) {
    const row = invoiceYears.get(invoice.planYear) ?? { unpaid: 0, partlyPaid: 0, paid: 0, cancelled: 0, cancelledGross: 0, net: 0, tax: 0, gross: 0, paidTotal: 0 };
    invoiceYears.set(invoice.planYear, row);
    if (invoice.state === 'partly_paid') row.partlyPaid += 1;
    else row[invoice.state] += 1;
    // a cancelled invoice is not open and not paid, and its revenue is taken back by the cancellation: it is in no sum
    if (invoice.state === 'cancelled') {
      row.cancelledGross += invoice.grossTotal;
      continue;
    }
    row.net += invoice.netTotal;
    row.tax += invoice.taxTotal;
    row.gross += invoice.grossTotal;
    row.paidTotal += invoice.paidTotal;
    for (const line of invoice.lines) {
      const key = `${invoice.planYear}|${line.categoryKey}|${line.taxCodeKey}`;
      const code = invoiceCodes.get(key) ?? { year: invoice.planYear, categoryKey: line.categoryKey, taxCodeKey: line.taxCodeKey, sums: empty() };
      invoiceCodes.set(key, code);
      code.sums.net += line.net;
      code.sums.tax += line.tax;
      code.sums.lines += 1;
    }
  }

  return {
    header: {
      sourceSystem: plan.sourceSystem,
      cutover: plan.cutover,
      closedThroughYear: plan.closedThroughYear,
      missingCurrencyAssumedAsBase: plan.assumedBaseCurrency,
      runAt: runAt.toISOString(),
      note: TOTALS_NOTE,
    },
    years: [...years.entries()]
      .sort(([a], [b]) => a - b)
      .map(([year, t]) => ({ year, revenueNet: formatMajor(t.revenue), expensesNet: formatMajor(t.expenses), outputTax: formatMajor(t.output), inputTax: formatMajor(t.input), entries: t.entries })),
    byRate: [...byRate.values()]
      .sort((a, b) => a.year - b.year || (a.direction < b.direction ? -1 : a.direction > b.direction ? 1 : a.rateBp - b.rateBp))
      .map((row) => ({ year: row.year, direction: row.direction, ratePercent: formatMajor(row.rateBp), net: formatMajor(row.sums.net), tax: formatMajor(row.sums.tax), lines: row.sums.lines })),
    byAccount: [...byAccount.values()]
      .sort((a, b) => a.year - b.year || (a.direction < b.direction ? -1 : a.direction > b.direction ? 1 : a.key < b.key ? -1 : a.key > b.key ? 1 : 0))
      .map((row) => {
        const account = accounts.get(row.key);
        return { year: row.year, accountNumber: account?.sourceNumber ?? '', accountName: account?.name ?? '', direction: row.direction, net: formatMajor(row.sums.net), tax: formatMajor(row.sums.tax), lines: row.sums.lines };
      }),
    notInSums,
    ...(plan.invoiceMapping && {
      openInvoices: {
        years: [...invoiceYears.entries()]
          .sort(([a], [b]) => a - b)
          .map(([year, row]) => ({ year, unpaid: row.unpaid, partlyPaid: row.partlyPaid, paid: row.paid, cancelled: row.cancelled, cancelledGross: formatMajor(row.cancelledGross), net: formatMajor(row.net), tax: formatMajor(row.tax), gross: formatMajor(row.gross), paidBeforeUntil: formatMajor(row.paidTotal), stillOpen: formatMajor(row.gross - row.paidTotal) })),
        byCode: [...invoiceCodes.values()]
          .sort((a, b) => a.year - b.year || (a.categoryKey < b.categoryKey ? -1 : a.categoryKey > b.categoryKey ? 1 : a.taxCodeKey < b.taxCodeKey ? -1 : a.taxCodeKey > b.taxCodeKey ? 1 : 0))
          .map((row) => ({ year: row.year, categoryKey: row.categoryKey, taxCodeKey: row.taxCodeKey, net: formatMajor(row.sums.net), tax: formatMajor(row.sums.tax), lines: row.sums.lines })),
        numbers: plan.invoiceNumberFormats.map(numberTotals),
        cancellationNumbers: plan.cancellationNumberFormats.map(numberTotals),
      },
    }),
    ...(plan.accountMapping && {
      openReceipts: {
        years: [...openYears.entries()].sort(([a], [b]) => a - b).map(([year, row]) => ({ year, unpaid: row.unpaid, paid: row.paid, net: formatMajor(row.net), tax: formatMajor(row.tax) })),
        byCode: [...openCodes.values()]
          .sort((a, b) => a.year - b.year || (a.categoryKey < b.categoryKey ? -1 : a.categoryKey > b.categoryKey ? 1 : a.taxCodeKey < b.taxCodeKey ? -1 : a.taxCodeKey > b.taxCodeKey ? 1 : 0))
          .map((row) => ({ year: row.year, categoryKey: row.categoryKey, taxCodeKey: row.taxCodeKey, net: formatMajor(row.sums.net), tax: formatMajor(row.sums.tax), lines: row.sums.lines })),
      },
    }),
  };
}

/** A cell for a spreadsheet: quoted when needed, and text that would be read as a formula is made harmless. */
function cell(value: string | number | null): string {
  if (value === null) return '';
  let text = String(value);
  if (/^(?:[ \t\r\n]*[=+\-@]|[\t\r\n])/.test(text) && !/^-?\d+([.,]\d+)?$/.test(text)) text = `'${text}`;
  return /[;"\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}
const amount = (text: string): string => text.replace('.', ',');

/** Semicolon-separated, decimal comma, UTF-8 with a byte order mark, blocks separated by an empty line. */
export function totalsToCsv(totals: Totals): string {
  const rows: string[] = [];
  const block = (title: string, header: string[], data: Array<Array<string | number | null>>): void => {
    if (rows.length > 0) rows.push('');
    rows.push(`# ${title}`, header.join(';'), ...data.map((row) => row.map(cell).join(';')));
  };
  const h = totals.header;
  block('header', ['key', 'value'], [
    ['source_system', h.sourceSystem],
    ['cutover', h.cutover],
    ['closed_through_year', h.closedThroughYear === null ? 'none' : h.closedThroughYear],
    ['missing_currency_assumed_as_base_currency', h.missingCurrencyAssumedAsBase ? 'yes' : 'no'],
    ['run_at', h.runAt],
    ['note', h.note],
  ]);
  block('years', ['year', 'revenue_net', 'expenses_net', 'output_tax', 'input_tax', 'entries'], totals.years.map((y) => [y.year, amount(y.revenueNet), amount(y.expensesNet), amount(y.outputTax), amount(y.inputTax), y.entries]));
  block('by_rate', ['year', 'direction', 'rate_percent', 'net', 'tax', 'lines'], totals.byRate.map((r) => [r.year, r.direction, amount(r.ratePercent), amount(r.net), amount(r.tax), r.lines]));
  block('by_account', ['year', 'account_number', 'account_name', 'direction', 'net', 'tax', 'lines'], totals.byAccount.map((a) => [a.year, a.accountNumber, a.accountName, a.direction, amount(a.net), amount(a.tax), a.lines]));
  block('not_in_sums', ['year', 'reason', 'record_kind', 'count', 'amount'], totals.notInSums.map((n) => [n.year, n.reason, n.kind, n.count, amount(n.amount)]));
  if (totals.openReceipts !== undefined) {
    block('open_receipts_planned_not_applied', ['year', 'unpaid', 'paid', 'net', 'tax'], totals.openReceipts.years.map((y) => [y.year, y.unpaid, y.paid, amount(y.net), amount(y.tax)]));
    block('open_receipts_by_code', ['year', 'category_key', 'tax_code_key', 'net', 'tax', 'lines'], totals.openReceipts.byCode.map((c) => [c.year, c.categoryKey, c.taxCodeKey, amount(c.net), amount(c.tax), c.lines]));
  }
  if (totals.openInvoices !== undefined) {
    block('open_invoices_planned_not_applied', ['year', 'unpaid', 'partly_paid', 'paid', 'cancelled', 'cancelled_gross', 'net', 'tax', 'gross', 'paid_before_until', 'still_open'], totals.openInvoices.years.map((y) => [y.year, y.unpaid, y.partlyPaid, y.paid, y.cancelled, amount(y.cancelledGross), amount(y.net), amount(y.tax), amount(y.gross), amount(y.paidBeforeUntil), amount(y.stillOpen)]));
    block('open_invoices_by_code', ['year', 'category_key', 'tax_code_key', 'net', 'tax', 'lines'], totals.openInvoices.byCode.map((c) => [c.year, c.categoryKey, c.taxCodeKey, amount(c.net), amount(c.tax), c.lines]));
    block('invoice_number_formats', ['prefix', 'suffix', 'width', 'invoices_in_export', 'highest_in_export', 'invoices_planned', 'highest_planned'], totals.openInvoices.numbers.map((n) => [n.prefix, n.suffix, n.width, n.invoicesInExport, n.highestInExport, n.invoicesPlanned, n.highestPlanned]));
    block('cancellation_number_formats', ['prefix', 'suffix', 'width', 'cancellations_in_export', 'highest_in_export', 'cancellations_planned', 'highest_planned'], totals.openInvoices.cancellationNumbers.map((n) => [n.prefix, n.suffix, n.width, n.invoicesInExport, n.highestInExport, n.invoicesPlanned, n.highestPlanned]));
  }
  return `﻿${rows.join('\r\n')}\r\n`;
}

export function totalsToJson(totals: Totals): string {
  return `${JSON.stringify(totals, null, 2)}\n`;
}

/** Rows of data in all blocks (what the console may say about the file). */
export function totalsRowCount(totals: Totals): number {
  return totals.years.length + totals.byRate.length + totals.byAccount.length + totals.notInSums.length + (totals.openReceipts?.years.length ?? 0) + (totals.openReceipts?.byCode.length ?? 0) + (totals.openInvoices?.years.length ?? 0) + (totals.openInvoices?.byCode.length ?? 0) + (totals.openInvoices?.numbers.length ?? 0) + (totals.openInvoices?.cancellationNumbers.length ?? 0);
}
