/**
 * The annual report as a file (ADR-0051, slice 1): a table model built from what `annual_report.get` gives, a CSV writer and a hand-over to
 * the PDF renderer of the server, in the manner of the asset register (`asset-register-export.ts`). The figures are for typing into the
 * tax authority's online form; nothing is transmitted.
 */
import { csvField, csvText, groupedAmount, plainAmount, type RegisterLocale, type RegisterPdfDocument } from './asset-register-export.js';

export type ReportLocale = RegisterLocale;

/** The part of an `annual_report.get` result the export needs. */
export interface ReportData {
  readonly year: number;
  readonly currency: string;
  readonly form: { readonly key: string; readonly version: string; readonly status: 'published' | 'assumed'; readonly assumedFrom: string | null; readonly filingPortal: string | null; readonly vatPaid: { readonly lineKey: string; readonly citation: string } | null } | null;
  readonly profitVatTreatment: 'gross' | 'net';
  readonly lines: readonly {
    readonly lineKey: string;
    readonly section: 'income' | 'expense' | 'correction' | 'allowance';
    readonly labels: Readonly<Record<string, string>>;
    readonly kept: boolean;
    readonly amount: number;
    readonly previousAmount: number;
  }[];
  readonly unassigned: readonly { readonly name: string; readonly kind: 'income' | 'expense'; readonly amount: number; readonly previousAmount: number }[];
  readonly totals: Readonly<Record<'income' | 'expenses' | 'result' | 'corrections' | 'resultAfterCorrections', { readonly amount: number; readonly previousAmount: number }>>;
  readonly plannedDepreciation: { readonly amount: number; readonly assets: number };
  readonly allowanceProposal: { readonly lineKey: string; readonly amount: number } | null;
  readonly notes: readonly string[];
}

const TEXTS = {
  de: {
    title: 'Gewinnermittlung',
    created: 'Erstellt am',
    page: 'Seite',
    line: 'Kennzahl',
    label: 'Bezeichnung',
    amount: 'Betrag',
    previous: 'Vorjahr',
    income: 'Betriebseinnahmen',
    expense: 'Betriebsausgaben',
    correction: 'Korrekturen',
    unassigned: 'Keiner Zeile zugeordnet (zählt im Gewinn mit)',
    unassignedIncome: 'Einnahme',
    unassignedExpense: 'Ausgabe',
    sumIncome: 'Summe Betriebseinnahmen',
    sumExpense: 'Summe Betriebsausgaben',
    resultBefore: 'Gewinn/Verlust vor Korrekturen',
    sumCorrections: 'Summe Korrekturen',
    resultAfter: 'Gewinn/Verlust nach Korrekturen',
    planned: 'Geplante, noch nicht gebuchte Abschreibung (nicht im Gewinn)',
    allowance: 'Vorschlag Grundfreibetrag (steht einmal pro Person zu; nicht im Gewinn)',
    notKept: 'Nicht in MARIE geführt',
    notKeptCell: 'nicht in MARIE geführt',
    notes: {
      figures: (portal: string | null) => `Zahlen zum Eintragen${portal === null ? '' : ` in ${portal}`}; es wird nichts übermittelt. Nicht von einer Steuerberatung geprüft.`,
      form_assumed: (from: string) => `Das Formular dieses Jahres ist noch nicht veröffentlicht; die Zeilen von ${from} werden übernommen.`,
      no_form_for_year: 'Für dieses Jahr kennt MARIE kein Formular; es werden nur Konten, Summen und der Gewinn gezeigt.',
      planned_depreciation: 'Die geplante Abschreibung des Jahres ist noch nicht gebucht und fehlt im Gewinn.',
      non_deductible_input_tax_in_vat_paid: (line: string, citation: string) =>
        `Nicht abzugsfähige Vorsteuer aus Ausgaben steht bei der Gewinnermittlung nach der Bruttomethode in der Zeile der gezahlten Umsatzsteuer (${line}), nicht in der Zeile der Ausgabe (Quelle: ${citation}); nicht von einer Steuerberatung geprüft.`,
      unassigned_accounts: 'Konten ohne Zeile zählen im Gewinn mit; ordnen Sie ihnen eine Kategorie zu.',
      previous_year_without_form: 'Für das Vorjahr kennt MARIE kein Formular; die Vorjahreswerte der Zeilen fehlen.',
      non_deductible_without_correction_line: 'Für einen teilweise abzugsfähigen Aufwand gibt das Formular keine Korrekturzeile; der nicht abzugsfähige Teil ist nicht korrigiert.',
    },
  },
  en: {
    title: 'Profit calculation',
    created: 'Created on',
    page: 'Page',
    line: 'Line',
    label: 'Description',
    amount: 'Amount',
    previous: 'Previous year',
    income: 'Operating income',
    expense: 'Operating expenses',
    correction: 'Corrections',
    unassigned: 'Not assigned to a line (counted in the profit)',
    unassignedIncome: 'income',
    unassignedExpense: 'expense',
    sumIncome: 'Total operating income',
    sumExpense: 'Total operating expenses',
    resultBefore: 'Profit/loss before corrections',
    sumCorrections: 'Total corrections',
    resultAfter: 'Profit/loss after corrections',
    planned: 'Planned depreciation not posted yet (not in the profit)',
    allowance: 'Proposal for the basic allowance (granted once per person; not in the profit)',
    notKept: 'Not kept in MARIE',
    notKeptCell: 'not kept in MARIE',
    notes: {
      figures: (portal: string | null) => `Figures for typing into ${portal ?? 'the online tax form'}; nothing is transmitted. Not reviewed by a tax advisor.`,
      form_assumed: (from: string) => `The form of this year is not published yet; the lines of ${from} are used.`,
      no_form_for_year: 'MARIE has no form for this year; only accounts, totals and the profit are shown.',
      planned_depreciation: 'The planned depreciation of the year is not posted yet and is missing from the profit.',
      non_deductible_input_tax_in_vat_paid: (line: string, citation: string) =>
        `Under the gross method input tax of expenses that is not deductible is shown in the line of VAT paid (${line}), not in the line of the expense (source: ${citation}); not reviewed by a tax advisor.`,
      unassigned_accounts: 'Accounts without a line count in the profit; give them a category.',
      previous_year_without_form: 'MARIE has no form for the previous year; the previous-year values of the lines are missing.',
      non_deductible_without_correction_line: 'The form has no correction line for a partly deductible expense; the non-deductible part is not corrected.',
    },
  },
} as const;

/** The wording of a label in a locale: the exact locale, one that starts with it (`de-AT` for `de`), then English, then any. */
export function pickLabel(labels: Readonly<Record<string, string>>, locale: string): string {
  const exact = labels[locale] ?? Object.entries(labels).find(([key]) => key.startsWith(`${locale}-`))?.[1];
  return exact ?? labels['en'] ?? Object.values(labels)[0] ?? '';
}

/** The sentence of a note code in a locale; undefined for a code the export does not word. */
export function noteText(code: string, locale: ReportLocale, data: ReportData): string | undefined {
  const notes = TEXTS[locale].notes;
  switch (code) {
    case 'figures_for_typing':
      return notes.figures(data.form?.filingPortal ?? null);
    case 'form_assumed':
      return notes.form_assumed(data.form?.assumedFrom ?? '');
    case 'non_deductible_input_tax_in_vat_paid':
      return data.form?.vatPaid == null ? undefined : notes.non_deductible_input_tax_in_vat_paid(data.form.vatPaid.lineKey, data.form.vatPaid.citation);
    case 'no_form_for_year':
    case 'planned_depreciation':
    case 'unassigned_accounts':
    case 'previous_year_without_form':
    case 'non_deductible_without_correction_line':
      return notes[code];
    default:
      return undefined;
  }
}

export function reportFileName(formKey: string | null, year: number, format: 'pdf' | 'csv'): string {
  const base = formKey === null ? 'annual-report' : formKey.slice(formKey.indexOf(':') + 1).toLowerCase().replace(/[^a-z0-9]+/g, '-');
  return `${base}-${year}.${format}`;
}

type Cell = string;
interface Row {
  readonly cells: readonly [line: Cell, label: Cell, amount: Cell, previous: Cell];
}

/** The rows of the report as they stand in the file: a block header has only a label. */
function rowsOf(data: ReportData, locale: ReportLocale, money: (minor: number) => string, text: (value: string) => string): { rows: Row[]; result: Row } {
  const t = TEXTS[locale];
  const rows: Row[] = [];
  const row = (line: string, label: string, amount: string, previous: string): void => void rows.push({ cells: [line, label, amount, previous] });
  const header = (label: string): void => row('', label, '', '');
  const lineRows = (section: ReportData['lines'][number]['section']): void => {
    for (const line of data.lines) {
      if (line.section === section && line.kept) row(line.lineKey, text(pickLabel(line.labels, locale)), money(line.amount), money(line.previousAmount));
    }
  };
  const sum = (label: string, key: 'income' | 'expenses' | 'result' | 'corrections' | 'resultAfterCorrections'): void =>
    row('', label, money(data.totals[key].amount), money(data.totals[key].previousAmount));

  header(t.income);
  lineRows('income');
  sum(t.sumIncome, 'income');
  header(t.expense);
  lineRows('expense');
  sum(t.sumExpense, 'expenses');
  if (data.unassigned.length > 0) {
    header(t.unassigned);
    for (const account of data.unassigned) {
      row('', `${text(account.name)} (${account.kind === 'income' ? t.unassignedIncome : t.unassignedExpense})`, money(account.amount), money(account.previousAmount));
    }
  }
  sum(t.resultBefore, 'result');
  if (data.lines.some((line) => line.section === 'correction' && line.kept)) {
    header(t.correction);
    lineRows('correction');
    sum(t.sumCorrections, 'corrections');
  }
  const result: Row = { cells: ['', t.resultAfter, money(data.totals.resultAfterCorrections.amount), money(data.totals.resultAfterCorrections.previousAmount)] };
  rows.push(result);
  if (data.plannedDepreciation.amount > 0) row('', t.planned, money(data.plannedDepreciation.amount), '');
  if (data.allowanceProposal !== null) row(data.allowanceProposal.lineKey, t.allowance, money(data.allowanceProposal.amount), '');
  const notKept = data.lines.filter((line) => !line.kept);
  if (notKept.length > 0) {
    header(t.notKept);
    for (const line of notKept) row(line.lineKey, text(pickLabel(line.labels, locale)), t.notKeptCell, '');
  }
  return { rows, result };
}

function footnotes(data: ReportData, locale: ReportLocale): string[] {
  return data.notes.map((code) => noteText(code, locale, data)).filter((sentence): sentence is string => sentence !== undefined);
}

export function reportCsv(data: ReportData, locale: ReportLocale): string {
  const t = TEXTS[locale];
  const { rows } = rowsOf(data, locale, (minor) => plainAmount(minor, locale), csvText);
  const lines: string[][] = [[t.line, t.label, t.amount, t.previous], ...rows.map((row) => [...row.cells]), ...footnotes(data, locale).map((sentence) => ['', sentence, '', ''])];
  // BOM so that a spreadsheet reads the umlauts as UTF-8; CRLF as the usual line end of CSV.
  return `﻿${lines.map((fields) => fields.map(csvField).join(';')).join('\r\n')}\r\n`;
}

export function reportPdfDocument(data: ReportData, input: { readonly locale: ReportLocale; readonly organizationName: string; readonly createdAt: Date }): RegisterPdfDocument {
  const { locale } = input;
  const t = TEXTS[locale];
  const { rows, result } = rowsOf(data, locale, (minor) => groupedAmount(minor, locale), (value) => value);
  const created = locale === 'de' ? input.createdAt.toISOString().slice(0, 10).split('-').reverse().join('.') : input.createdAt.toISOString().slice(0, 10);
  const form = data.form === null ? '' : `${data.form.key.slice(data.form.key.indexOf(':') + 1)} ${data.form.version}`;
  return {
    language: locale,
    title: `${t.title} ${data.year}${form === '' ? '' : ` (${form})`}`,
    subtitle: [input.organizationName, `${t.created} ${created}`].filter((part) => part !== '').join(' · '),
    pageLabel: t.page,
    columns: [
      { header: t.line, align: 'left', weight: 7 },
      { header: t.label, align: 'left', weight: 60 },
      { header: t.amount, align: 'right', weight: 16 },
      { header: t.previous, align: 'right', weight: 16 },
    ],
    rows: rows.filter((row) => row !== result).map((row) => [...row.cells]),
    totals: [...result.cells],
    footnotes: footnotes(data, locale),
    createdAt: input.createdAt,
    author: input.organizationName,
  };
}
