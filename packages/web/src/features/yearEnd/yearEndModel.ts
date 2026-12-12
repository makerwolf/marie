/** The model of the page "Jahresabschluss" (ADR-0051, slice 1): what `annual_report.get` returns, ready for the screen. */
import type { CommandOutput } from '../../api/client';

export type Report = CommandOutput<'annual_report.get'>;
export type ReportLine = Report['lines'][number];
export type ReportAccount = ReportLine['accounts'][number];
export type ReportPart = ReportAccount['part'];
export type Unassigned = Report['unassigned'][number];
export type LedgerAccount = CommandOutput<'account.list'>['accounts'][number];
export type LedgerLine = CommandOutput<'annual_report.lines'>['lines'][number];
export type AmountPair = Report['totals']['income'];

/** The year the page opens on: the previous calendar year until 30 June (that is when the return for it is made), else the current one. */
export function defaultReportYear(now: Date): number {
  const month = now.getMonth() + 1;
  return month <= 6 ? now.getFullYear() - 1 : now.getFullYear();
}

/** The lines 9040 and 9050 are mandatory fields of the form: they are shown even when both years are 0. */
export const MANDATORY_LINES: readonly string[] = ['9040', '9050'];

/** The VAT lines of the net presentation: only meaningful under the gross method. */
const VAT_PRESENTATION_LINES: readonly string[] = ['9093', '9233'];

/** The categories of the Austrian chart that take what fits nowhere else (the lines 9090 and 9230); offered first as the usual choice. */
export const RESIDUAL_CATEGORY = { income: 'AT:ea.revenue_other', expense: 'AT:ea.other_expenses' } as const;

export function isEmptyLine(line: Pick<ReportLine, 'amount' | 'previousAmount'>): boolean {
  return line.amount === 0 && line.previousAmount === 0;
}

/** The kept lines of a section that the page shows, in form order. */
export function shownLines(report: Report, section: ReportLine['section']): ReportLine[] {
  return report.lines.filter((line) => {
    if (line.section !== section || !line.kept) return false;
    if (report.profitVatTreatment === 'net' && VAT_PRESENTATION_LINES.includes(line.lineKey) && isEmptyLine(line) && line.accounts.length === 0) return false;
    return true;
  });
}

export function labelOf(line: Pick<ReportLine, 'labels' | 'lineKey'>, locale: string): string {
  return (locale === 'en' ? line.labels['en'] : line.labels['de-AT']) ?? line.labels['en'] ?? line.labels['de-AT'] ?? line.lineKey;
}

/** The report has nothing to show: no amount in any line, no account without a line, no planned depreciation. */
export function isEmptyReport(report: Report): boolean {
  return report.unassigned.length === 0 && report.plannedDepreciation.amount === 0 && report.lines.every((line) => isEmptyLine(line) && line.accounts.length === 0) && report.vat.every((part) => part.amount === 0 && part.previousAmount === 0);
}

/** The categories an account of one kind may count as: those of the installed chart, the usual choice first, the others by name. */
export function categoryChoices(accounts: readonly LedgerAccount[], kind: 'income' | 'expense'): { key: string; name: string; usual: boolean }[] {
  const usualKey = RESIDUAL_CATEGORY[kind];
  return accounts
    .filter((account) => account.templateKey !== null && account.systemRole === null && account.kind === kind && account.active)
    .map((account) => ({ key: account.templateKey as string, name: account.name, usual: account.templateKey === usualKey }))
    .sort((a, b) => (a.usual === b.usual ? a.name.localeCompare(b.name) : a.usual ? -1 : 1));
}

/** The name of the category a template key stands for, among the accounts of the chart. */
export function categoryName(accounts: readonly LedgerAccount[], key: string): string {
  return accounts.find((account) => account.templateKey === key)?.name ?? key;
}
