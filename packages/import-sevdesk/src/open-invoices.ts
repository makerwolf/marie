/**
 * What the plan needs to know about the issued invoices of open years and their contacts (ADR-0022, section 3; spike notes
 * 0017, rules 39 to 50), read from the export alone: no mapping, no country module. The candidates are built by `buildPlan`;
 * `applyInvoiceMapping` (invoice-mapping.ts) turns them into `openInvoices` once the person has decided on category and tax code.
 *
 * Everything here is tolerant: an unreadable detail is flagged and replaced by what the amounts alone say, never guessed.
 * Names of fields of the export that are assumed (not verified against a real account) are listed in the spike notes.
 * Nothing here holds a statement of law.
 */
import type { Amounts } from './allocate.js';
import { calendarDate, cleanText, compareIds, flag, idOf, parseBasisPoints, parseMinorUnits, scalarText } from './decimal.js';
import type { PlannedOpenPayment } from './plan.js';
import type { ReasonCode } from './reasons.js';

type Row = Record<string, unknown>;

/** The units of MARIE's documents. */
export type OpenInvoiceUnit = 'piece' | 'hour' | 'day' | 'month' | 'flat' | 'km' | 'set';

/** UN/ECE recommendation 20 codes of the unit of a position to the units of MARIE. */
const UNIT_OF_CODE: Readonly<Record<string, OpenInvoiceUnit>> = { C62: 'piece', H87: 'piece', HUR: 'hour', DAY: 'day', MON: 'month', LS: 'flat', KMT: 'km', SET: 'set' };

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
  | 'open_invoice_partly_paid_before_boundary'
  | 'open_invoice_payment_opposite'
  | 'open_invoice_payment_unresolved'
>;

export interface OpenInvoiceLine {
  readonly description: string;
  /** Thousandths: 1500 is 1.5. */
  readonly quantityMilli: number;
  readonly unit: OpenInvoiceUnit;
  /** Net, minor units per unit. */
  readonly unitPrice: number;
  /** At most one of the two. */
  readonly discountBp: number | null;
  readonly discountAmount: number | null;
  readonly net: number;
  readonly tax: number;
  /** The rate of the source, in basis points. */
  readonly rateBp: number;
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
  /** The contact in the export (found, with a name); `null`: none. */
  readonly contactSourceId: string | null;
  /** The address as printed on the invoice, lines separated by `\n`. */
  readonly addressBlock: string | null;
  readonly headerText: string | null;
  readonly footerText: string | null;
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
  /** A unit was not in the export or is not one of MARIE: flagged if the invoice is planned. */
  readonly unitAssumed: boolean;
  /** The valid payments in open years, in date order. */
  readonly payments: readonly PlannedOpenPayment[];
  readonly hold: OpenInvoiceHold | null;
}

/** A contact of the export that a planned invoice refers to (fields of MARIE's contact model, as far as the export has them). */
export interface OpenContact {
  /** The contact id in the export. */
  readonly sourceId: string;
  readonly kind: 'company' | 'person';
  readonly name: string;
  readonly customerNumber: string | null;
  readonly vatId: string | null;
  readonly email: string | null;
  readonly addressLine1: string | null;
  readonly postalCode: string | null;
  readonly city: string | null;
  /** The country is a reference to a table the export does not hold: it is carried, not resolved. */
  readonly countrySourceId: string | null;
  readonly defaultPaymentDays: number | null;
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
export function buildInvoiceLines(positions: readonly InvoiceLineInput[], unitOf: (row: Row) => OpenInvoiceUnit | null): { readonly lines: OpenInvoiceLine[]; readonly differ: number; readonly unitAssumed: boolean; readonly negative: boolean; readonly truncated: boolean } {
  const ordered = [...positions];
  const numbers = ordered.map((position) => scalarText(position.row['positionNumber']));
  if (numbers.every((number) => number !== null && /^\d+$/.test(number))) ordered.sort((a, b) => compareIds(scalarText(a.row['positionNumber']) as string, scalarText(b.row['positionNumber']) as string));
  let differ = 0;
  let unitAssumed = false;
  let negative = false;
  let truncated = false;
  const lines = ordered.map((position, index): OpenInvoiceLine => {
    const { row, amounts } = position;
    const head = multilineText(row['name']);
    const body = multilineText(row['text']);
    const whole = [head, body].filter((part) => part !== null).join('\n');
    if ([...whole].length > 2000) truncated = true;
    const description = clipText(whole === '' ? null : whole, 2000) ?? `Position ${index + 1}`;
    const unit = unitOf(row);
    if (unit === null) unitAssumed = true;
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
        return { description, quantityMilli, unit: unit ?? 'piece', unitPrice, discountBp, discountAmount, net: amounts.net, tax: amounts.tax, rateBp: position.rateBp };
      }
    }
    differ += 1;
    return { description, quantityMilli: 1000, unit: unit ?? 'piece', unitPrice: amounts.net, discountBp: null, discountAmount: null, net: amounts.net, tax: amounts.tax, rateBp: position.rateBp };
  });
  return { lines, differ, unitAssumed, negative, truncated };
}

/** The unit of a position through the units of the export (`undocumented_Unity.json`, by their UN/ECE code). */
export function unitResolver(unitRows: readonly unknown[]): (row: Row) => OpenInvoiceUnit | null {
  const byId = new Map<string, OpenInvoiceUnit>();
  for (const raw of unitRows) {
    const row = typeof raw === 'object' && raw !== null && !Array.isArray(raw) ? (raw as Row) : null;
    const id = row === null ? null : idOf(row['id']);
    const code = row === null ? null : scalarText(row['uneceTradeUnitCode'])?.toUpperCase() ?? null;
    const unit = code === null ? undefined : UNIT_OF_CODE[code];
    if (id !== null && unit !== undefined) byId.set(id, unit);
  }
  return (row) => {
    const id = idOf(row['unity']);
    return id === null ? null : (byId.get(id) ?? null);
  };
}

/** The contacts of the export, found by id. A contact without a usable name is not found. */
export function contactIndex(rows: { readonly contacts: readonly unknown[]; readonly contactAddresses: readonly unknown[]; readonly communicationWays: readonly unknown[] }): (id: string) => OpenContact | null {
  const asRow = (value: unknown): Row | null => (typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Row) : null);
  const contacts = new Map<string, Row>();
  for (const raw of rows.contacts) {
    const row = asRow(raw);
    const id = row === null ? null : idOf(row['id']);
    if (row !== null && id !== null && !contacts.has(id)) contacts.set(id, row);
  }
  const firstBy = (list: readonly unknown[], pick: (row: Row) => boolean): Map<string, Row> => {
    const found = new Map<string, Row>();
    for (const raw of [...list].sort((a, b) => compareIds(idOf(asRow(a)?.['id']) ?? '', idOf(asRow(b)?.['id']) ?? ''))) {
      const row = asRow(raw);
      const contact = row === null ? null : idOf(row['contact']);
      if (row !== null && contact !== null && pick(row) && !found.has(contact)) found.set(contact, row);
    }
    return found;
  };
  const addresses = firstBy(rows.contactAddresses, () => true);
  const mainEmail = firstBy(rows.communicationWays, (row) => scalarText(row['type'])?.toUpperCase() === 'EMAIL' && flag(row['main']));
  const anyEmail = firstBy(rows.communicationWays, (row) => scalarText(row['type'])?.toUpperCase() === 'EMAIL');
  return (id) => {
    const row = contacts.get(id);
    if (row === undefined) return null;
    const organisation = cleanText(row['name']);
    const person = [cleanText(row['surename']), cleanText(row['familyname'])].filter((part) => part !== null).join(' ');
    const name = clipText(organisation ?? (person === '' ? null : person), 200);
    if (name === null) return null;
    const address = addresses.get(id);
    const email = clipText(cleanText((mainEmail.get(id) ?? anyEmail.get(id))?.['value']), 200);
    const days = scalarText(row['defaultTimeToPay']);
    return {
      sourceId: id,
      kind: organisation !== null ? 'company' : 'person',
      name,
      customerNumber: clipText(cleanText(row['customerNumber']), 50),
      vatId: clipText(cleanText(row['vatNumber']), 30),
      email,
      addressLine1: clipText(cleanText(address?.['street']), 200),
      postalCode: clipText(cleanText(address?.['zip']), 20),
      city: clipText(cleanText(address?.['city']), 100),
      countrySourceId: idOf(address?.['country']),
      defaultPaymentDays: days !== null && /^\d{1,3}$/.test(days) && Number(days) <= 365 ? Number(days) : null,
    };
  };
}
