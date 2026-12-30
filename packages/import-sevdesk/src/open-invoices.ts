/**
 * What the plan needs to know about the issued invoices of open years and their contacts (ADR-0022, section 3; spike notes
 * 0017, rules 39 to 50), read from the export alone: no mapping, no country module. The candidates are built by `buildPlan`;
 * `applyInvoiceMapping` (invoice-mapping.ts) turns them into `openInvoices` once the person has decided on category and tax code.
 *
 * Everything here is tolerant: an unreadable detail is flagged and replaced by what the amounts alone say, never guessed.
 * Names of fields of the export that are assumed (not verified against a real account) are listed in the spike notes.
 * Nothing here holds a statement of law.
 */
import { clipLineName, normalizeRichText, richTextFromPlain, type Block, type ListItem, type RichText, type Run } from '@marie/richtext';
import { clipRichText, plainTextFromHtml, richTextFromHtml } from '@marie/richtext/html';
import type { Amounts } from './allocate.js';
import { calendarDate, cleanText, compareIds, flag, idOf, parseBasisPoints, parseMinorUnits, scalarText } from './decimal.js';
import type { PlannedOpenPayment } from './plan.js';
import type { ReasonCode } from './reasons.js';

type Row = Record<string, unknown>;

/** The units of MARIE's documents. */
export type OpenInvoiceUnit = 'piece' | 'hour' | 'day' | 'month' | 'flat' | 'km' | 'set' | 'minute' | 'week' | 'year' | 'm' | 'lfm' | 'm2' | 'm3' | 'g' | 'kg' | 't' | 'l' | 'own';
/** A unit as MARIE takes it: `unitName` only with `own`, a unit of the old system that MARIE does not have. */
export interface PlannedUnit {
  readonly unit: OpenInvoiceUnit;
  readonly unitName?: string;
}
/** As many characters as MARIE takes for the name of a unit. */
const UNIT_NAME_MAX = 20;

/** UN/ECE recommendation 20 codes of the unit of a position to the units of MARIE. */
const UNIT_OF_CODE: Readonly<Record<string, OpenInvoiceUnit>> = { C62: 'piece', H87: 'piece', HUR: 'hour', DAY: 'day', MON: 'month', LS: 'flat', KMT: 'km', SET: 'set', MIN: 'minute', WEE: 'week', ANN: 'year', MTR: 'm', LM: 'lfm', MTK: 'm2', MTQ: 'm3', GRM: 'g', KGM: 'kg', TNE: 't', LTR: 'l' };

/**
 * Why an issued invoice of an open year cannot be planned whatever the mapping says, from the export alone. All flagged: the
 * document keeps its reason of today (`document_in_open_year`, `document_open_at_boundary`).
 */
export type OpenInvoiceHold = Extract<
  ReasonCode,
  | 'open_invoice_cancellation'
  | 'open_invoice_cancelled'
  | 'open_invoice_advance_or_final'
  | 'open_invoice_type_unsupported'
  | 'open_invoice_number_missing'
  | 'open_invoice_negative'
  | 'open_invoice_zero_total'
  | 'open_invoice_advance_discount'
  | 'open_invoice_partly_paid_before_boundary'
  | 'open_invoice_payment_opposite'
  | 'open_invoice_payment_unresolved'
>;

export interface OpenInvoiceLine {
  /** One line, at most 300 characters (ADR-0054); what did not fit starts the description. */
  readonly name: string;
  /** The formatted description (ADR-0054): the HTML of the old system translated into MARIE's structure, at most 4000 characters; null: none. */
  readonly description: RichText | null;
  /** Thousandths: 1500 is 1.5. */
  readonly quantityMilli: number;
  readonly unit: OpenInvoiceUnit;
  /** The name of the unit `own`; absent with every other unit. */
  readonly unitName?: string;
  /** Net, minor units per unit. */
  readonly unitPrice: number;
  /** At most one of the two. */
  readonly discountBp: number | null;
  readonly discountAmount: number | null;
  readonly net: number;
  readonly tax: number;
  /** The rate of the source, in basis points. */
  readonly rateBp: number;
  /** The part of the position (`part.id`): the item of MARIE that the line points at once that part is imported; `null`: the position has none. */
  readonly partSourceId: string | null;
}

/**
 * An issued invoice that is in scope for an open year: dated in an open year, or dated before the boundary and not paid at all
 * before it (or paid partly there: then it is held back). Built from the export alone. Holds names and amounts of the account:
 * it is never printed.
 */
export interface OpenInvoiceCandidate {
  readonly sourceId: string;
  readonly number: string | null;
  readonly invoiceDate: string;
  readonly deliveryDate: string | null;
  /** The end of the service period, where the export has one. */
  readonly deliveryDateUntil: string | null;
  readonly dueDate: string | null;
  /** The contact in the export (planned: found, with a usable name); `null`: none. */
  readonly contactSourceId: string | null;
  /** The address as printed on the invoice, lines separated by `\n`. */
  readonly addressBlock: string | null;
  readonly headerText: string | null;
  readonly footerText: string | null;
  /** The title, from the heading of the old document (`titleOf`); null without one. */
  readonly title: string | null;
  readonly currency: string;
  readonly invoiceType: string | null;
  /** Together with the rate of a position: what decides the tax treatment of a line (see `invoiceCombinations`). */
  readonly taxType: string;
  readonly taxSetId: string | null;
  readonly smallSettlement: boolean;
  readonly lines: readonly OpenInvoiceLine[];
  readonly netTotal: number;
  readonly taxTotal: number;
  readonly grossTotal: number;
  /** The discount on the whole document (`sumDiscounts`), net, when the positions less it give the header sums (ADR-0037); the lines are before it and the totals after it; `null`: none. */
  readonly discount: number | null;
  /** The open year it belongs to: the year of its date, or the first open year for a document dated before the boundary. */
  readonly planYear: number;
  /** The latest of its date and its payments. */
  readonly relatesTo: string;
  readonly fileName: string | null;
  /** The finding about its PDF, flagged if the invoice is planned. */
  readonly fileProblem: ReasonCode | null;
  readonly truncated: boolean;
  /** Positions whose quantity, price or discount do not give their net: flagged if the invoice is planned. */
  readonly detailsDiffer: number;
  /** Positions whose text held HTML that MARIE's structure cannot keep (links, images, tables, fonts, ...): counted as `position_text_formatting_dropped` if the invoice is planned. */
  readonly textDropped: number;
  /** A unit was not in the export or is not one of MARIE: flagged if the invoice is planned. */
  readonly unitAssumed: boolean;
  /** The valid payments in open years, in date order. */
  readonly payments: readonly PlannedOpenPayment[];
  /** Why it is not planned, whatever the mapping says. An invoice that a cancellation invoice names is held (`open_invoice_cancelled`); see `holdIfNotCancelled`. */
  readonly hold: OpenInvoiceHold | null;
  /** The hold it would have if no cancellation invoice named it (for a cancellation invoice: its own hold, `open_invoice_cancellation`). */
  readonly holdIfNotCancelled: OpenInvoiceHold | null;
  /** How many cancellation invoices of the export (type `SR`, not drafts, in any year) name this invoice as their `origin`. */
  readonly cancelledByCount: number;
  /** A payment link of the document in the export (in any year, any sign), or a paid amount other than zero. */
  readonly paymentMarked: boolean;
  /** Cancellation invoice only: the invoice it names as `origin`, whether the export has it and its type; `null`: it names none. */
  readonly origin: { readonly sourceId: string; readonly inExport: boolean; readonly type: string | null } | null;
}

/** One number format of the issued invoices: what comes before and after the counter, and the highest counter. */
export interface InvoiceNumberFormat {
  readonly prefix: string;
  readonly suffix: string;
  /** The longest counter seen, in digits. */
  readonly width: number;
  /** Invoices of the export with a number of this format, whatever became of them. */
  readonly all: number;
  readonly highestAll: string;
  readonly highestAllCounter: number;
  /** Planned invoices with a number of this format (zero until an invoice mapping is applied). */
  readonly planned: number;
  readonly highestPlanned: string | null;
  readonly highestPlannedCounter: number | null;
}

/** A number as a prefix, a counter and a suffix: the last run of digits is the counter. `null` when there is none (or too large). */
export function parseInvoiceNumber(number: string): { readonly prefix: string; readonly counter: number; readonly width: number; readonly suffix: string } | null {
  const match = /^(.*?)(\d+)(\D*)$/su.exec(number);
  if (match === null) return null;
  const [, prefix = '', digits = '', suffix = ''] = match;
  if (digits.length > 15) return null;
  return { prefix, counter: Number(digits), width: digits.length, suffix };
}

const keyOfFormat = (prefix: string, suffix: string): string => `${prefix}\u0000${suffix}`;
const byPrefix = (a: InvoiceNumberFormat, b: InvoiceNumberFormat): number => (a.prefix < b.prefix ? -1 : a.prefix > b.prefix ? 1 : a.suffix < b.suffix ? -1 : a.suffix > b.suffix ? 1 : 0);

/** The formats of a list of numbers: per format how many there are and the highest counter. Numbers without a counter are left out. */
export function summarizeNumbers(all: readonly string[]): InvoiceNumberFormat[] {
  const formats = new Map<string, { -readonly [K in keyof InvoiceNumberFormat]: InvoiceNumberFormat[K] }>();
  for (const number of all) {
    const parsed = parseInvoiceNumber(number);
    if (parsed === null) continue;
    const found = formats.get(keyOfFormat(parsed.prefix, parsed.suffix));
    if (found === undefined) {
      formats.set(keyOfFormat(parsed.prefix, parsed.suffix), { prefix: parsed.prefix, suffix: parsed.suffix, width: parsed.width, all: 1, highestAll: number, highestAllCounter: parsed.counter, planned: 0, highestPlanned: null, highestPlannedCounter: null });
      continue;
    }
    found.all += 1;
    found.width = Math.max(found.width, parsed.width);
    if (parsed.counter > found.highestAllCounter) [found.highestAll, found.highestAllCounter] = [number, parsed.counter];
  }
  return [...formats.values()].sort(byPrefix);
}

/** The same formats with the planned numbers counted in (a number of a format that is not there is left out). */
export function withPlannedNumbers(formats: readonly InvoiceNumberFormat[], planned: readonly string[]): InvoiceNumberFormat[] {
  const copy = new Map(formats.map((format) => [keyOfFormat(format.prefix, format.suffix), { ...format, planned: 0, highestPlanned: null as string | null, highestPlannedCounter: null as number | null }]));
  for (const number of planned) {
    const parsed = parseInvoiceNumber(number);
    const found = parsed === null ? undefined : copy.get(keyOfFormat(parsed.prefix, parsed.suffix));
    if (parsed === null || found === undefined) continue;
    found.planned += 1;
    if (found.highestPlannedCounter === null || parsed.counter > found.highestPlannedCounter) [found.highestPlanned, found.highestPlannedCounter] = [number, parsed.counter];
  }
  return [...copy.values()].sort(byPrefix);
}

/** Text with its line breaks kept: every line trimmed, empty lines dropped; `null` if nothing is left. */
export function multilineText(value: unknown): string | null {
  const text = scalarText(value);
  if (text === null) return null;
  const lines = text
    .split(/\r\n|\r|\n/u)
    .map((line) => line.replace(/[ \t]+/gu, ' ').trim())
    .filter((line) => line !== '');
  return lines.length === 0 ? null : lines.join('\n');
}

/** The longest description of a line or an item (ADR-0054). */
export const DESCRIPTION_MAX = 4000;

const hasTags = (text: string): boolean => /<\/?[a-zA-Z!?]/.test(text);

/** Lines trimmed, empty lines dropped, as `multilineText`. */
const linesOf = (text: string): string[] =>
  text
    .split(/\r\n|\r|\n/u)
    .map((line) => line.replace(/[ \t]+/gu, ' ').trim())
    .filter((line) => line !== '');

/** The runs without their first `count` characters. */
function dropPrefix(runs: readonly Run[], count: number): Run[] {
  const out: Run[] = [];
  let left = count;
  for (const run of runs) {
    if (left >= run.text.length) {
      left -= run.text.length;
      continue;
    }
    out.push(left === 0 ? run : { ...run, text: run.text.slice(left) });
    left = 0;
  }
  return out;
}

/** The first line of a text and the text without it (a paragraph, or the first entry of a list, up to its first soft line break). */
function takeFirstLine(text: RichText): { readonly first: string; readonly rest: readonly Block[] } {
  const [head, ...others] = text.blocks;
  if (head === undefined) return { first: '', rest: [] };
  const split = (runs: readonly Run[]): { first: string; remaining: Run[] } => {
    const whole = runs.map((run) => run.text).join('');
    const newline = whole.indexOf('\n');
    return newline === -1 ? { first: whole, remaining: [] } : { first: whole.slice(0, newline), remaining: dropPrefix(runs, newline + 1) };
  };
  if (head.type === 'paragraph') {
    const { first, remaining } = split(head.runs);
    return { first, rest: [...(remaining.length > 0 ? [{ type: 'paragraph' as const, runs: remaining }] : []), ...others] };
  }
  const [item, ...items] = head.items;
  if (item === undefined) return { first: '', rest: others };
  const { first, remaining } = split(item.runs);
  const left: ListItem[] = [...(remaining.length > 0 ? [{ runs: remaining }] : []), ...items];
  return { first, rest: [...(left.length > 0 ? [{ type: head.type, items: left }] : []), ...others] };
}

export interface LineTexts {
  readonly name: string;
  readonly description: RichText | null;
  /** Something of the name or the description was cut at the limits (300 characters, 4000 characters, 200 blocks). */
  readonly truncated: boolean;
  /** The kinds of things of the old text's HTML that MARIE's structure cannot hold (`link`, `image`, `table`, ...); empty when nothing was lost. */
  readonly dropped: readonly string[];
}

/**
 * What the old system calls name and text as MARIE's name and description (ADR-0054, section 8 and 9). The name is the first line of `head` (plain: tags in
 * it are stripped to their text); a first line above 300 characters is cut at a word end and the rest goes to the start of the description, followed by the
 * other lines of `head` and by `body`. `body` may be HTML: it is translated into the structure (`richTextFromHtml`), never kept as markup. A position
 * with a text only takes the first line of the text as its name. A description above 4000 characters is cut and `truncated` says so.
 */
export function lineTextsOf(head: string | null, body: string | null, fallbackName: string): LineTexts {
  const bodyText = body === null ? null : richTextFromHtml(body);
  let first = '';
  let restOfHead: string[] = [];
  let bodyBlocks: readonly Block[] = bodyText?.text.blocks ?? [];
  if (head !== null) {
    [first = '', ...restOfHead] = linesOf(hasTags(head) ? plainTextFromHtml(head) : head);
  } else if (bodyText !== null) {
    // a position with a text only: the text's first line is the name
    const taken = takeFirstLine(bodyText.text);
    first = taken.first.trim();
    bodyBlocks = taken.rest;
    restOfHead = [];
  }
  const { name, overflow } = clipLineName(first);
  const prefix = [overflow, ...restOfHead].filter((part) => part !== '').join('\n');
  const blocks = [...(prefix === '' ? [] : richTextFromPlain(prefix).blocks), ...bodyBlocks];
  const clipped = clipRichText(normalizeRichText({ blocks }), DESCRIPTION_MAX);
  return {
    name: name === '' ? fallbackName : name,
    description: clipped.text.blocks.length === 0 ? null : clipped.text,
    truncated: clipped.cut || (bodyText?.truncated ?? false),
    dropped: bodyText?.dropped ?? [],
  };
}

export const clipText = (text: string | null, max: number): string | null => (text === null ? null : [...text].slice(0, max).join(''));

/** The address block as printed on the invoice: the block text of the export, else its parts. */
export function addressBlockOf(row: Row): string | null {
  const block = multilineText(row['address']);
  if (block !== null) return block;
  const city = [cleanText(row['addressZip']), cleanText(row['addressCity'])].filter((part) => part !== null).join(' ');
  const parts = [cleanText(row['addressName']), cleanText(row['addressStreet']), city === '' ? null : city].filter((part) => part !== null);
  return parts.length === 0 ? null : parts.join('\n');
}

/** The due date: a deadline of its own, else the invoice date plus the days to pay. */
export function dueDateOf(row: Row, invoiceDate: string): string | null {
  const deadline = calendarDate(row['paymentDeadline']);
  if (deadline !== null) return deadline;
  const days = scalarText(row['timeToPay']);
  if (days === null || !/^\d{1,3}$/.test(days)) return null;
  const [year, month, day] = invoiceDate.split('-').map(Number) as [number, number, number];
  return new Date(Date.UTC(year, month - 1, day + Number(days))).toISOString().slice(0, 10);
}

/** A quantity as thousandths; `null` unless it is a positive decimal with at most three decimals. */
function parseMilli(value: unknown): number | null {
  const text = scalarText(value);
  const match = text === null ? null : /^(\d{1,12})(?:\.(\d{1,3}))?$/.exec(text);
  if (match === null || match[1] === undefined) return null;
  const milli = Number(match[1]) * 1000 + Number((match[2] ?? '').padEnd(3, '0'));
  return milli > 0 ? milli : null;
}

/** `quantity x price / 1000`, rounded half away from zero (integers only). */
function lineBase(quantityMilli: number, unitPrice: number): number {
  const product = BigInt(quantityMilli) * BigInt(unitPrice);
  const sign = product < 0n ? -1n : 1n;
  const abs = product * sign;
  return Number(sign * ((2n * abs + 1000n) / 2000n));
}

export interface InvoiceLineInput {
  readonly amounts: Amounts;
  readonly rateBp: number;
  readonly row: Row;
}

/**
 * The lines of an issued invoice. Quantity, unit price and discount are taken from the position when they give exactly its
 * net amount; else the line is planned as quantity 1 at its net amount, and counted in `differ`. A negative net on a line is
 * `negative` (MARIE's unit price cannot be negative).
 */
export function buildInvoiceLines(positions: readonly InvoiceLineInput[], unitOf: (row: Row) => PlannedUnit | null): { readonly lines: OpenInvoiceLine[]; readonly differ: number; readonly unitAssumed: boolean; readonly negative: boolean; readonly truncated: boolean; readonly textDropped: number } {
  const ordered = [...positions];
  const numbers = ordered.map((position) => scalarText(position.row['positionNumber']));
  if (numbers.every((number) => number !== null && /^\d+$/.test(number))) ordered.sort((a, b) => compareIds(scalarText(a.row['positionNumber']) as string, scalarText(b.row['positionNumber']) as string));
  let differ = 0;
  let unitAssumed = false;
  let negative = false;
  let truncated = false;
  let textDropped = 0;
  const lines = ordered.map((position, index): OpenInvoiceLine => {
    const { row, amounts } = position;
    const texts = lineTextsOf(multilineText(row['name']), multilineText(row['text']), `Position ${index + 1}`);
    if (texts.truncated) truncated = true;
    if (texts.dropped.length > 0) textDropped += 1;
    const { name, description } = texts;
    const unit = unitOf(row);
    if (unit === null) unitAssumed = true;
    const partSourceId = idOf(row['part']);
    if (amounts.net < 0) negative = true;

    const quantityMilli = parseMilli(row['quantity']);
    const unitPrice = parseMinorUnits(row['priceNet'] ?? row['price']);
    const discountText = scalarText(row['discount']);
    let discountBp: number | null = null;
    let discountAmount: number | null = null;
    let discountOk = true;
    if (discountText !== null && Number(discountText) !== 0) {
      if (flag(row['isPercentage'])) {
        const bp = parseBasisPoints(discountText);
        discountOk = bp !== null && bp >= 1 && bp <= 10_000;
        discountBp = discountOk ? bp : null;
      } else {
        const amount = parseMinorUnits(discountText);
        discountOk = amount !== null && amount >= 1;
        discountAmount = discountOk ? amount : null;
      }
    }
    if (quantityMilli !== null && unitPrice !== null && unitPrice >= 0 && discountOk) {
      const base = lineBase(quantityMilli, unitPrice);
      const discount = discountBp !== null ? Math.round((base * discountBp) / 10_000) : (discountAmount ?? 0);
      if (base - discount === amounts.net) {
        return { name, description, quantityMilli, ...(unit ?? { unit: 'piece' as const }), unitPrice, discountBp, discountAmount, net: amounts.net, tax: amounts.tax, rateBp: position.rateBp, partSourceId };
      }
    }
    differ += 1;
    return { name, description, quantityMilli: 1000, ...(unit ?? { unit: 'piece' as const }), unitPrice: amounts.net, discountBp: null, discountAmount: null, net: amounts.net, tax: amounts.tax, rateBp: position.rateBp, partSourceId };
  });
  return { lines, differ, unitAssumed, negative, truncated, textDropped };
}

/**
 * The unit of a position through the units of the export (`undocumented_Unity.json`): by their UN/ECE code, and a unit whose code MARIE does not have keeps its
 * name as an own unit. A unit with neither, or with a name that is too long, is not known (null).
 */
export function unitResolver(unitRows: readonly unknown[]): (row: Row) => PlannedUnit | null {
  const byId = new Map<string, PlannedUnit>();
  for (const raw of unitRows) {
    const row = typeof raw === 'object' && raw !== null && !Array.isArray(raw) ? (raw as Row) : null;
    const id = row === null ? null : idOf(row['id']);
    const code = row === null ? null : scalarText(row['uneceTradeUnitCode'])?.toUpperCase() ?? null;
    const unit = code === null ? undefined : UNIT_OF_CODE[code];
    if (id === null) continue;
    const name = cleanText(row?.['name']);
    if (unit !== undefined) byId.set(id, { unit });
    else if (name !== null && name.length <= UNIT_NAME_MAX) byId.set(id, { unit: 'own', unitName: name });
  }
  return (row) => {
    const id = idOf(row['unity']);
    return id === null ? null : (byId.get(id) ?? null);
  };
}
