/**
 * The recurring vouchers of the old system (docs/spikes/0017-import-sevdesk-notes.md, "Recurring vouchers"). A voucher of type `RV` is a template, not a
 * booking: it never has a payment. It carries the interval, the start and the end, the supplier, a text and the contract as a file. The vouchers that
 * the old system made from it are ordinary vouchers whose `origin` points at the template. MARIE imports a template as a receipt series
 * (`receipt_series.import`) and links the receipts that were made from it (`receipt_series.import_link`).
 *
 * Holds the names and texts of the export: never printed.
 */
import { calendarDate, cleanText, idOf, scalarText } from './decimal.js';
import { Problems, type ReasonCode } from './reasons.js';

type Row = Record<string, unknown>;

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
    series.push({ sourceId: templateId, name, supplierName, description, intervalMonths, startDate, endDate, fileName: file.fileName, relatesTo });
    for (const voucherSourceId of voucherIds) links.push({ seriesSourceId: templateId, voucherSourceId });
  }
  return { series, links };
}
