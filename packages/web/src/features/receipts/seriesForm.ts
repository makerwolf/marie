/**
 * The form of a receipt series (ADR-0044) as the person edits it, and its translation to what the commands take. Like the
 * review form it does no arithmetic of its own: net and tax of every template line come from `receipt.derive_amounts`.
 */
import type { CommandInput } from '../../api/client';
import { isoToInput, parseDateText } from '../../lib/dateInput';
import type { ReceiptDetail } from './receiptModel';
import { emptyLine, formFromReceipt, toDeriveInput, type Derived, type DeriveInput, type Formatter, type LineForm, type ReviewForm } from './reviewForm';
import type { SeriesDetail } from './seriesModel';

export type SeriesKind = 'per_period' | 'standing';
export type CreateInput = CommandInput<'receipt_series.create'>;
export type SetTemplateInput = CommandInput<'receipt_series.set_template'>;
export type Version = SeriesDetail['versions'][number];

/** The usual intervals; `custom` takes a number of months. */
export const INTERVAL_CHOICES = ['1', '3', '6', '12', 'custom'] as const;
export type IntervalChoice = (typeof INTERVAL_CHOICES)[number];

export interface PickedFile {
  readonly name: string;
  readonly contentBase64: string;
  readonly size: number;
}

export interface TemplateForm {
  readonly supplierName: string;
  readonly supplierVatId: string;
  /** Three letters as typed; empty until the person or the receipt gives one. */
  readonly currency: string;
  readonly iban: string;
  readonly paymentReference: string;
  /** Days from the period to the due date, as typed. */
  readonly dueDays: string;
  readonly lines: readonly LineForm[];
  readonly file: PickedFile | null;
}

export interface SeriesForm {
  readonly name: string;
  readonly description: string;
  readonly kind: SeriesKind | null;
  readonly interval: IntervalChoice;
  readonly customMonths: string;
  /** The first period as typed. */
  readonly firstPeriod: string;
  readonly endDate: string;
  readonly template: TemplateForm;
  /** "The document shows the VAT and the invoice particulars" ticked. */
  readonly confirmed: boolean;
}

export function emptyTemplate(currency: string): TemplateForm {
  return { supplierName: '', supplierVatId: '', currency, iban: '', paymentReference: '', dueDays: '0', lines: [emptyLine()], file: null };
}

export function emptySeries(today: string, currency: string): SeriesForm {
  return { name: '', description: '', kind: null, interval: '1', customMonths: '', firstPeriod: isoToInput(today), endDate: '', template: emptyTemplate(currency), confirmed: false };
}

// --- dates ------------------------------------------------------------------------------------------------------------

const pad = (value: number): string => String(value).padStart(2, '0');
const daysInMonth = (year: number, month: number): number => new Date(Date.UTC(year, month, 0)).getUTCDate();

/** A date plus whole months, keeping `anchorDay` (default: its own) and clamping to the end of a short month, as the server's grid does. */
export function addMonths(iso: string, months: number, anchorDay?: number): string {
  const [year, month, day] = iso.split('-').map(Number) as [number, number, number];
  const index = year * 12 + (month - 1) + months;
  const nextYear = Math.floor(index / 12);
  const nextMonth = (index % 12) + 1;
  return `${nextYear}-${pad(nextMonth)}-${pad(Math.min(anchorDay ?? day, daysInMonth(nextYear, nextMonth)))}`;
}

/** The first period of a series made from a receipt: the next one after the receipt's issue date. */
export function nextPeriodAfter(issueDate: string, intervalMonths: number): string {
  return addMonths(issueDate, intervalMonths);
}

export function daysBetween(from: string, to: string): number {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);
}

/** The interval in whole months, or undefined while the custom number is no whole number from 1 to 1200 (the server's limit). */
export function intervalMonthsOf(form: Pick<SeriesForm, 'interval' | 'customMonths'>): number | undefined {
  if (form.interval !== 'custom') return Number(form.interval);
  const text = form.customMonths.trim();
  if (!/^\d+$/u.test(text)) return undefined;
  const months = Number(text);
  return months >= 1 && months <= 1200 ? months : undefined;
}

export function intervalChoiceOf(months: number): { interval: IntervalChoice; customMonths: string } {
  return [1, 3, 6, 12].includes(months) ? { interval: String(months) as IntervalChoice, customMonths: '' } : { interval: 'custom', customMonths: String(months) };
}

// --- the rules ------------------------------------------------------------------------------------------------------------

/** A series of one document for all periods that has a line with tax: the person confirms what the document must show (ADR-0044, UStR Rz 1557, Rz 1524a). */
export function needsConfirmation(kind: SeriesKind | null, lines: readonly { readonly tax: number }[]): boolean {
  return kind === 'standing' && lines.some((line) => line.tax > 0);
}

/** The tax of every line as the server calculated it (a line it could not calculate counts as none). */
export const taxesOf = (derived: Derived | undefined): { tax: number }[] => (derived?.lines ?? []).map((line) => ({ tax: line.tax ?? 0 }));

/** The totals of the lines of a version, per line: what changes a new prescription would be needed for. */
const amountsOf = (lines: readonly { net: number; tax: number }[]): string => lines.map((line) => `${line.net}:${line.tax}`).join(',');

/** A new version of a standing series that changes amount or tax but brings no new document: saved anyway, with a hint. */
export function newVersionNeedsDocumentHint(kind: SeriesKind | null, previous: Pick<Version, 'lines'> | undefined, next: readonly { net: number; tax: number }[], hasNewFile: boolean): boolean {
  if (kind !== 'standing' || hasNewFile || previous === undefined) return false;
  return amountsOf(previous.lines) !== amountsOf(next);
}

// --- prefill --------------------------------------------------------------------------------------------------------------

/** The template as a stored receipt gives it (supplier, VAT id, currency, payment hint, lines, due days). */
export function templateFromReceipt(receipt: ReceiptDetail, baseCurrency: string, format: Formatter): TemplateForm {
  const form: ReviewForm = formFromReceipt(receipt, format);
  const due = receipt.issueDate !== null && receipt.dueDate !== null ? Math.max(0, daysBetween(receipt.issueDate, receipt.dueDate)) : 0;
  return {
    supplierName: form.header.supplierName,
    supplierVatId: form.header.supplierVatId,
    currency: receipt.currency ?? baseCurrency,
    iban: form.header.iban,
    paymentReference: form.header.paymentReference,
    dueDays: String(due),
    lines: receipt.lines.length === 0 ? [emptyLine()] : form.lines,
    file: null,
  };
}

/** The template as a stored version gives it, to start the next version from. */
export function templateFromVersion(version: Version, format: Formatter): TemplateForm {
  return {
    supplierName: version.supplierName ?? '',
    supplierVatId: version.supplierVatId ?? '',
    currency: version.currency,
    iban: version.paymentHints.iban ?? '',
    paymentReference: version.paymentHints.reference ?? '',
    dueDays: String(version.dueDays),
    lines:
      version.lines.length === 0
        ? [emptyLine()]
        : version.lines.map((line) =>
            emptyLine({ accountId: line.accountId, taxCodeKey: line.taxCodeKey, description: line.description, amount: format.amount(line.net + line.tax), mode: 'gross', tax: format.amount(line.tax), taxTyped: true }),
          ),
    file: null,
  };
}

/** The form of a series made from a receipt: the template from the receipt, the first period the next one after its issue date. */
export function seriesFromReceipt(receipt: ReceiptDetail, today: string, baseCurrency: string, format: Formatter): SeriesForm {
  const base = emptySeries(today, baseCurrency);
  const template = templateFromReceipt(receipt, baseCurrency, format);
  const months = 1;
  const first = receipt.issueDate === null ? today : nextPeriodAfter(receipt.issueDate, months);
  return { ...base, name: receipt.supplierName ?? '', kind: 'per_period', firstPeriod: isoToInput(first), template };
}

/** Moving the interval of a form made from a receipt moves the first period with it. */
export function firstPeriodForInterval(issueDate: string | null, intervalMonths: number, fallback: string): string {
  return issueDate === null ? fallback : nextPeriodAfter(issueDate, intervalMonths);
}

// --- to the commands -----------------------------------------------------------------------------------------------------

export function deriveInputOf(lines: readonly LineForm[], on: string, currency: string): DeriveInput {
  const form: ReviewForm = {
    header: { kind: 'invoice', supplierName: '', supplierVatId: '', documentNumber: '', issueDate: '', serviceFrom: '', serviceTo: '', dueDate: '', iban: '', paymentReference: '', statedTax: '', extractionHint: '' },
    lines,
    override: { open: false, net: '', tax: '', gross: '' },
    difference: null,
  };
  return toDeriveInput(form, on, currency);
}

export type Problems = Record<string, string>;
const orNull = (text: string): string | null => (text.trim() === '' ? null : text.trim());

interface BuiltTemplate {
  readonly supplierName: string | null;
  readonly supplierVatId: string | null;
  readonly currency: string;
  readonly paymentHints: { iban?: string; reference?: string };
  readonly dueDays: number;
  readonly lines: NonNullable<NonNullable<CreateInput['template']>['lines']>;
  readonly file?: { fileName: string; contentBase64: string };
}

/**
 * The template as the commands take it, or the problems by field (keys of messages the screen translates). A line needs a category and
 * a tax code (a receipt made from the template cannot be booked without them) and an amount the server could calculate.
 */
export function buildTemplate(
  form: TemplateForm,
  derived: Derived | undefined,
  options: { accountName: (id: string) => string | undefined; needsFile: boolean; pending: boolean },
): { template: BuiltTemplate; totals: readonly { net: number; tax: number }[] } | { problems: Problems } {
  const problems: Problems = {};
  const currency = form.currency.trim().toUpperCase();
  if (!/^[A-Z]{3}$/u.test(currency)) problems['currency'] = 'review.currency.error';
  const days = form.dueDays.trim() === '' ? 0 : /^\d+$/u.test(form.dueDays.trim()) ? Number(form.dueDays.trim()) : -1;
  if (days < 0 || days > 3650) problems['dueDays'] = 'series.form.dueDays.error';
  const lines: BuiltTemplate['lines'] = [];
  form.lines.forEach((line, index) => {
    const result = derived?.lines[index];
    if (result === undefined) {
      if (line.amount.trim() !== '' || line.rate.trim() !== '' || line.tax.trim() !== '') problems[`line.${index}.amount`] = options.pending ? 'amounts.error.pending' : 'amounts.error.incomplete';
      else problems[`line.${index}.amount`] = 'form.required';
      return;
    }
    if (result.blank) {
      problems[`line.${index}.amount`] = 'form.required';
      return;
    }
    if (!result.complete || result.net === null || result.tax === null) {
      problems[`line.${index}.amount`] = result.errors.amount ?? result.errors.rate ?? result.errors.tax ?? 'amounts.error.incomplete';
      return;
    }
    if (line.accountId === null) problems[`line.${index}.account`] = 'form.required';
    if (line.taxCodeKey === null) problems[`line.${index}.taxCode`] = 'form.required';
    const description = line.description.trim() !== '' ? line.description.trim() : ((line.accountId === null ? undefined : options.accountName(line.accountId)) ?? '');
    if (description === '') problems[`line.${index}.description`] = 'form.required';
    lines.push({ description, accountId: line.accountId, taxCodeKey: line.taxCodeKey, net: result.net, tax: result.tax });
  });
  if (options.needsFile && form.file === null) problems['file'] = 'series.form.file.required';
  if (Object.keys(problems).length > 0) return { problems };
  const iban = orNull(form.iban);
  const reference = orNull(form.paymentReference);
  return {
    template: {
      supplierName: orNull(form.supplierName),
      supplierVatId: orNull(form.supplierVatId),
      currency,
      paymentHints: { ...(iban !== null && { iban }), ...(reference !== null && { reference }) },
      dueDays: days,
      lines,
      ...(form.file !== null && { file: { fileName: form.file.name, contentBase64: form.file.contentBase64 } }),
    },
    totals: lines.map((line) => ({ net: line.net, tax: line.tax ?? 0 })),
  };
}

/** The whole series as `receipt_series.create` takes it, or the problems by field. */
export function buildCreate(
  form: SeriesForm,
  derived: Derived | undefined,
  options: { accountName: (id: string) => string | undefined; pending: boolean; fromReceiptId?: string | undefined },
): { input: CreateInput } | { problems: Problems } {
  const problems: Problems = {};
  if (form.name.trim() === '') problems['name'] = 'form.required';
  if (form.kind === null) problems['kind'] = 'series.form.kind.required';
  const months = intervalMonthsOf(form);
  if (months === undefined) problems['interval'] = 'series.form.interval.error';
  const first = parseDateText(form.firstPeriod);
  if (!first.ok) problems['firstPeriod'] = first.code === 'empty' ? 'form.required' : first.code === 'impossible' ? 'date.error.impossible' : 'date.error.invalid';
  let end: string | null = null;
  if (form.endDate.trim() !== '') {
    const parsed = parseDateText(form.endDate);
    if (!parsed.ok) problems['endDate'] = parsed.code === 'impossible' ? 'date.error.impossible' : 'date.error.invalid';
    else if (first.ok && parsed.iso < first.iso) problems['endDate'] = 'series.form.endDate.beforeFirst';
    else end = parsed.iso;
  }
  const built = buildTemplate(form.template, derived, { accountName: options.accountName, needsFile: form.kind === 'standing', pending: options.pending });
  if ('problems' in built) Object.assign(problems, built.problems);
  if (needsConfirmation(form.kind, taxesOf(derived)) && !form.confirmed) problems['confirmed'] = 'series.form.confirm.required';
  if (Object.keys(problems).length > 0 || 'problems' in built || form.kind === null || months === undefined || !first.ok) return { problems };
  return {
    input: {
      name: form.name.trim(),
      description: orNull(form.description),
      kind: form.kind,
      intervalMonths: months,
      firstPeriod: first.iso,
      endDate: end,
      template: built.template,
      ...(options.fromReceiptId !== undefined && { fromReceiptId: options.fromReceiptId }),
    },
  };
}

/** A new version of the template, valid from a date. */
export function buildVersion(
  seriesId: string,
  kind: SeriesKind | null,
  validFromText: string,
  form: TemplateForm,
  derived: Derived | undefined,
  options: { accountName: (id: string) => string | undefined; needsFile: boolean; pending: boolean; confirmed: boolean; earliest?: string | undefined },
): { input: SetTemplateInput; totals: readonly { net: number; tax: number }[] } | { problems: Problems } {
  const problems: Problems = {};
  const from = parseDateText(validFromText);
  if (!from.ok) problems['validFrom'] = from.code === 'empty' ? 'form.required' : from.code === 'impossible' ? 'date.error.impossible' : 'date.error.invalid';
  const built = buildTemplate(form, derived, options);
  if ('problems' in built) Object.assign(problems, built.problems);
  if (needsConfirmation(kind, taxesOf(derived)) && !options.confirmed) problems['confirmed'] = 'series.form.confirm.required';
  if (Object.keys(problems).length > 0 || 'problems' in built || !from.ok) return { problems };
  return { input: { seriesId, validFrom: from.iso, ...built.template }, totals: built.totals };
}

/** Reads a chosen file as base64 (a document is sent inside the command). */
export async function readPickedFile(file: File): Promise<PickedFile> {
  const buffer = new Uint8Array(await file.arrayBuffer());
  let binary = '';
  const chunk = 0x8000;
  for (let index = 0; index < buffer.length; index += chunk) binary += String.fromCharCode(...buffer.subarray(index, index + chunk));
  return { name: file.name, contentBase64: btoa(binary), size: file.size };
}

/**
 * What a series is, in a word for the overview: running, ended, or without a template (an imported one). A series whose end is today or
 * earlier counts as ended: ending it "today" is what the person asked for, though the server still lets the end day itself count.
 */
export type RunState = 'running' | 'ended' | 'no_template';
export function runStateOf(series: { running: boolean; kind: SeriesKind | null; versionCount: number; endDate: string | null }, today: string): RunState {
  if (series.kind === null || series.versionCount === 0) return 'no_template';
  return series.running && (series.endDate === null || series.endDate > today) ? 'running' : 'ended';
}
