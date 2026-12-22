/**
 * The invoice archive of the plan (ADR-0067, section 2): what the export says about an issued invoice of a closed year, read leniently, so that it can be
 * found and opened in MARIE. Nothing here is booked. Which invoices the archive takes is decided in `buildPlan`; which of them the run leaves out because
 * they are documents of MARIE is decided by the runner.
 */
import { plainTextFromHtml } from '@marie/richtext/html';
import { calendarDate, cleanText, parseBasisPoints, parseMinorUnits, scalarText } from './decimal.js';
import type { PlannedDraftVoucher, PlannedEntry } from './plan.js';
import { addressBlockOf, multilineText } from './open-invoices.js';
import { titleOf } from './titles.js';

type Row = Readonly<Record<string, unknown>>;

export interface PlannedArchivedLine {
  readonly description: string;
  readonly net: number | null;
  readonly tax: number | null;
  readonly rateBp: number | null;
}

export interface PlannedArchivedInvoice {
  readonly sourceId: string;
  readonly number: string | null;
  /** `invoiceType` of the export (RE, AR, TR, ER, SR, ...). */
  readonly sourceType: string;
  readonly contactSourceId: string | null;
  readonly customerName: string | null;
  readonly buyerAddress: string | null;
  readonly issueDate: string;
  readonly serviceFrom: string | null;
  readonly serviceTo: string | null;
  readonly dueDate: string | null;
  readonly currency: string | null;
  readonly netTotal: number | null;
  readonly taxTotal: number | null;
  readonly grossTotal: number | null;
  readonly headerText: string | null;
  readonly footerText: string | null;
  readonly title: string | null;
  readonly lines: readonly PlannedArchivedLine[];
  /** The payment entries of this invoice in the closed years. */
  readonly entries: readonly Pick<PlannedEntry, 'sourceKind' | 'sourceId'>[];
  /** For the retention of the PDF: the latest of the invoice date and its payments. */
  readonly relatesTo: string;
  /** Name of its PDF under `files/`, when the export has a usable one that no other record has. */
  readonly fileName: string | null;
}

const MAX_LINES = 500;

/** At most `max` UTF-16 units (what the command counts), never half a character; null for nothing left. */
const clip = (text: string | null, max: number): string | null => {
  if (text === null) return null;
  const cut = text.length <= max ? text : text.slice(0, max).replace(/[\uD800-\uDBFF]$/u, '');
  return cut.trim() === '' ? null : cut.trim();
};

const plainOf = (value: unknown): string | null => {
  const text = scalarText(value);
  if (text === null) return null;
  return multilineText(/<\/?[a-zA-Z!?]/.test(text) ? plainTextFromHtml(text) : text);
};

/** Every position of the export with what reads of it; a value that does not read is null, a position is never a reason to leave the invoice out. */
function linesOf(positions: readonly Row[], foreign: boolean): PlannedArchivedLine[] {
  return positions.slice(0, MAX_LINES).map((position, index) => {
    const amount = (name: 'sumNet' | 'sumTax'): number | null =>
      parseMinorUnits(foreign ? position[`${name}ForeignCurrency`] : (position[name] ?? position[`${name}Accounting`]));
    const rate = parseBasisPoints(position['taxRate']);
    const texts = [...new Set([plainOf(position['name']), plainOf(position['text']), plainOf(position['comment'])].filter((text): text is string => text !== null))];
    return {
      description: clip(texts.join('\n'), 1000) ?? `Position ${index + 1}`,
      net: amount('sumNet'),
      tax: amount('sumTax'),
      rateBp: rate !== null && rate >= 0 && rate <= 100_000 ? rate : null,
    };
  });
}

export interface ArchiveInput {
  readonly sourceId: string;
  readonly row: Row;
  readonly positions: readonly Row[];
  /** The row as `draftOf` reads it (header values, foreign amounts included). */
  readonly header: Omit<PlannedDraftVoucher, 'fileName'>;
  readonly issueDate: string;
  readonly contactSourceId: string | null;
  readonly contactName: string | null;
  readonly entries: readonly PlannedEntry[];
  readonly baseCurrency: string;
  readonly assumeBaseCurrency: boolean;
  readonly plausible: (date: string) => boolean;
}

export function archivedInvoiceOf(input: ArchiveInput): Omit<PlannedArchivedInvoice, 'fileName'> {
  const { row, header, issueDate } = input;
  const date = (value: unknown): string | null => {
    const read = calendarDate(value);
    return read !== null && input.plausible(read) ? read : null;
  };
  const serviceFrom = date(row['deliveryDate']);
  const buyerAddress = clip(addressBlockOf(row), 1000);
  const currency = header.currency ?? (cleanText(row['currency']) === null && input.assumeBaseCurrency ? input.baseCurrency : null);
  return {
    sourceId: input.sourceId,
    number: clip(cleanText(row['invoiceNumber']), 100),
    sourceType: clip(scalarText(row['invoiceType']), 20) ?? 'unknown',
    contactSourceId: input.contactSourceId,
    customerName: clip(input.contactName ?? cleanText(row['addressName']) ?? buyerAddress?.split('\n')[0] ?? null, 300),
    buyerAddress,
    issueDate,
    serviceFrom,
    serviceTo: date(row['deliveryDateUntil']) ?? serviceFrom,
    dueDate: header.dueDate,
    currency,
    netTotal: header.netTotal,
    taxTotal: header.taxTotal,
    grossTotal: header.grossTotal,
    headerText: clip(multilineText(row['headText']), 2000),
    footerText: clip(multilineText(row['footText']), 2000),
    title: titleOf(row['header'], cleanText(row['invoiceNumber'])),
    lines: linesOf(input.positions, currency !== null && currency !== input.baseCurrency),
    entries: input.entries.map((entry) => ({ sourceKind: entry.sourceKind, sourceId: entry.sourceId })),
    relatesTo: input.entries.reduce((latest, entry) => (entry.entryDate > latest ? entry.entryDate : latest), issueDate),
  };
}
