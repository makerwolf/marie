/**
 * The recurring vouchers of the old system (docs/spikes/0017-import-sevdesk-notes.md, "Recurring vouchers"). A voucher of type `RV` is a template, not a
 * booking: it never has a payment. It carries the interval, the start and the end, the supplier, a text and the contract as a file. The vouchers that
 * the old system made from it are ordinary vouchers whose `origin` points at the template. MARIE imports a template as a receipt series
 * (`receipt_series.import`) and links the receipts that were made from it (`receipt_series.import_link`).
 *
 * Holds the names and texts of the export: never printed.
 */
import { periodAt } from '@marie/receipts';
import { calendarDate, cleanText, idOf, scalarText } from './decimal.js';
import { Problems, type ReasonCode } from './reasons.js';

type Row = Record<string, unknown>;

/** One position of a template, as the old system holds it: what the account mapping of the open years needs to find its category and tax code. */
export interface SeriesTemplateLine {
  readonly description: string;
  readonly accountingTypeId: string;
  readonly taxType: string;
  readonly taxSetId: string | null;
  readonly rateBp: number;
  readonly net: number;
  readonly tax: number;
  /** The position is marked as an asset: never a template line (the person capitalises). */
  readonly asset: boolean;
}

/** What a template says about the receipts it makes, before the account mapping decides category and tax code. Only for a template in the base currency. */
export interface SeriesTemplateSource {
  readonly supplierName: string | null;
  readonly supplierVatId: string | null;
  readonly iban: string | null;
  readonly currency: string;
  readonly lines: readonly SeriesTemplateLine[];
}

/** A template the old system still ran at the cut-over (decision of 2026-12-08): it keeps recurring in MARIE. */
export interface SeriesRunning {
  /** `standing` when the template has a usable file (one document for all periods), else `per_period`. */
  readonly kind: 'standing' | 'per_period';
  /** The first period MARIE makes a receipt for: on or after the cut-over. */
  readonly firstPeriod: string;
}

/** A template of recurring vouchers as a series of MARIE. */
export interface PlannedReceiptSeries {
  /** The id of the template voucher (type `RV`); the source id of the reference. */
  readonly sourceId: string;
  readonly name: string;
  readonly supplierName: string | null;
  readonly description: string | null;
  readonly intervalMonths: number;
  readonly startDate: string;
  readonly endDate: string | null;
  /** The file of the template (a contract), when it is usable and no other record has the same bytes. */
  readonly fileName: string | null;
  /** The latest date of the series and of the vouchers made from it (for the retention period of the file). */
  readonly relatesTo: string;
  /** Not `null`: the template was running at the cut-over (see `runningOf`); the series then comes in with kind and first period, and with a template when the account mapping gives every position a target. */
  readonly running: SeriesRunning | null;
  /** The positions and supplier of a running template (`null`: not running, or in a foreign currency or without a readable position). */
  readonly templateSource: SeriesTemplateSource | null;
}

/** A voucher that the old system made from a template: the receipt of the voucher joins the series of the template. */
export interface ReceiptSeriesLink {
  readonly seriesSourceId: string;
  readonly voucherSourceId: string;
}

const clip = (text: string | null, max: number): string | null => (text === null ? null : [...text].slice(0, max).join(''));

/**
 * The months of an ISO 8601 duration made of years and months only (`P0Y1M`, `P1Y`, `P3M`, `P1Y6M`). `null` for anything else: weeks and days
 * (a month is not a fixed number of days), fractions, a duration of zero, or text that is no duration.
 */
export function parseIntervalMonths(value: unknown): number | null {
  const text = scalarText(value);
  if (text === null) return null;
  const match = /^P(?:(\d{1,3})Y)?(?:(\d{1,4})M)?$/.exec(text.trim().toUpperCase());
  if (match === null || (match[1] === undefined && match[2] === undefined)) return null;
  const months = Number(match[1] ?? 0) * 12 + Number(match[2] ?? 0);
  return months > 0 && months <= 1200 ? months : null;
}

/**
 * The template a voucher was made from: its `origin` names a voucher (`objectName` `Voucher`) that is one of `templates`. `null`: the voucher has no origin
 * (the ordinary case); `'unknown'`: it has one that is not a template of the export (another type of object, or a voucher that is not there).
 */
export function templateOriginOf(row: Row | undefined, templates: ReadonlyMap<string, Row>): string | 'unknown' | null {
  const origin = row === undefined ? null : row['origin'];
  const reference = typeof origin === 'object' && origin !== null && !Array.isArray(origin) ? (origin as Row) : null;
  if (reference === null) return null;
  const originId = reference['objectName'] === 'Voucher' ? idOf(reference) : null;
  return originId === null || !templates.has(originId) ? 'unknown' : originId;
}

/** The name of a series as MARIE shows it: the supplier and the text of the template (cut to what MARIE stores). */
export function receiptSeriesName(row: Row): string {
  const supplierName = clip(cleanText(row['supplierName']), 300);
  const description = clip(cleanText(row['description']), 2000);
  return clip(supplierName !== null && description !== null && description !== supplierName ? `${supplierName} – ${description}` : (supplierName ?? description ?? 'Recurring receipt'), 300) as string;
}

export interface ReceiptSeriesInput {
  /** The vouchers of type `RV`, by id. */
  readonly templates: ReadonlyMap<string, Row>;
  /** Every voucher of the export, by id (the generated vouchers are looked up here). */
  readonly vouchers: ReadonlyMap<string, Row>;
  /** The vouchers the plan keeps as a receipt, an open-year candidate or a draft (in the order of the plan), with the date each relates to. */
  readonly kept: ReadonlyMap<string, string>;
  /** The file of a voucher: its name when usable, else why not (also marks the bytes as taken). */
  readonly fileOf: (id: string, row: Row) => { readonly fileName: string | null; readonly problem: ReasonCode | null };
  readonly plausible: (date: string) => boolean;
  readonly problems: Problems;
  /** The cut-over date (`--until`): the first day that is MARIE's own time. */
  readonly cutover: string;
  /** The positions and supplier of a template, `null` when they cannot be read or the currency is not the base currency. Asked for running templates only. */
  readonly sourceOf: (id: string, row: Row) => SeriesTemplateSource | null;
}

/**
 * Whether a template was still running when the old system was cut off, and from which period MARIE takes it over (decisions of 2026-12-08):
 * no end date, or one on or after the cut-over, and the latest voucher made from it (`latest`, dated before the cut-over) is not older than two
 * intervals before the cut-over. The first period is the date of that voucher plus the interval, repeated until it is on or after the cut-over
 * (the day of the month is kept, clamped to a short month, as `periodAt` of the receipts package does). A first period after the end date is no
 * running template.
 */
export function runningOf(input: { readonly intervalMonths: number; readonly endDate: string | null; readonly latest: string | null; readonly cutover: string; readonly hasFile: boolean }): SeriesRunning | null {
  const { intervalMonths, endDate, latest, cutover } = input;
  if (latest === null || latest >= cutover) return null;
  if (endDate !== null && endDate < cutover) return null;
  if (latest < periodAt(cutover, intervalMonths, -2)) return null;
  let firstPeriod = latest;
  for (let step = 1; step <= 5 && firstPeriod < cutover; step += 1) firstPeriod = periodAt(latest, intervalMonths, step);
  if (firstPeriod < cutover) return null;
  if (endDate !== null && endDate < firstPeriod) return null;
  return { kind: input.hasFile ? 'standing' : 'per_period', firstPeriod };
}

/**
 * One series per template that has at least one generated voucher the plan keeps; a link per such voucher. A voucher made from something that is not a
 * template of the export gets no link (`receipt_series_origin_unknown`); a template whose interval or start cannot be read is left out
 * (`receipt_series_unreadable`) and so are the links to it.
 */
export function planReceiptSeries(input: ReceiptSeriesInput): { readonly series: readonly PlannedReceiptSeries[]; readonly links: readonly ReceiptSeriesLink[] } {
  const { problems } = input;
  /** The kept vouchers made from each template, in the order of the plan. */
  const made = new Map<string, string[]>();
  for (const voucherId of input.kept.keys()) {
    const found = templateOriginOf(input.vouchers.get(voucherId), input.templates);
    // a voucher without an origin was not made from anything (the ordinary case)
    if (found === null) continue;
    if (found === 'unknown') {
      problems.add('receipt_series_origin_unknown', 'voucher');
      continue;
    }
    const originId = found;
    made.set(originId, [...(made.get(originId) ?? []), voucherId]);
  }

  /** The latest date of any voucher of the export made from each template, before the cut-over (kept by the plan or not). */
  const latestMade = new Map<string, string>();
  for (const row of input.vouchers.values()) {
    const found = templateOriginOf(row, input.templates);
    if (found === null || found === 'unknown') continue;
    const date = calendarDate(row['voucherDate']);
    if (date === null || date >= input.cutover) continue;
    const earlier = latestMade.get(found);
    if (earlier === undefined || date > earlier) latestMade.set(found, date);
  }

  const series: PlannedReceiptSeries[] = [];
  const links: ReceiptSeriesLink[] = [];
  for (const [templateId, voucherIds] of [...made].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
    const row = input.templates.get(templateId) as Row;
    const intervalMonths = parseIntervalMonths(row['recurringInterval']);
    const startDate = calendarDate(row['recurringStartDate']);
    if (intervalMonths === null || startDate === null || !input.plausible(startDate)) {
      problems.add('receipt_series_unreadable', 'voucher');
      continue;
    }
    const rawEnd = calendarDate(row['recurringEndDate']);
    // an end before the start says nothing usable: the series has none
    const endDate = rawEnd !== null && rawEnd >= startDate ? rawEnd : null;
    const supplierName = clip(cleanText(row['supplierName']), 300);
    const description = clip(cleanText(row['description']), 2000);
    const name = receiptSeriesName(row);
    const file = input.fileOf(templateId, row);
    if (file.problem !== null) problems.add(file.problem, 'file');
    const relatesTo = [startDate, ...(endDate === null ? [] : [endDate]), ...voucherIds.map((id) => input.kept.get(id) as string)].reduce((a, b) => (a > b ? a : b));
    const running = runningOf({ intervalMonths, endDate, latest: latestMade.get(templateId) ?? null, cutover: input.cutover, hasFile: file.fileName !== null });
    if (running === null) problems.add('receipt_series_not_running', 'voucher');
    series.push({ sourceId: templateId, name, supplierName, description, intervalMonths, startDate, endDate, fileName: file.fileName, relatesTo, running, templateSource: running === null ? null : input.sourceOf(templateId, row) });
    for (const voucherSourceId of voucherIds) links.push({ seriesSourceId: templateId, voucherSourceId });
  }
  return { series, links };
}
