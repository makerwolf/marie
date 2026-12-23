import { isoToInput } from '../../lib/dateInput';
import { minorToInput } from '../../lib/moneyInput';
import type { Locale } from '../../i18n';
import { blankRow, discountFieldOf, restoreRows, type Doc, type DiscountMode, type Kind, type Row } from './model';

export type SaveState = 'saved' | 'dirty' | 'saving' | 'error' | 'invalid';

/** One advance invoice an ordinary invoice deducts: the amount as typed (gross); empty means all that is left. */
export interface DeductionChoice {
  advanceInvoiceId: string;
  amountText: string;
}

export interface Header {
  kind: Kind;
  /** Advance invoices: "no time of supply agreed" (then the service dates mean nothing and are not shown). */
  noSupply: boolean;
  /** Final invoices: the advance invoices this invoice settles. */
  advanceIds: string[];
  /** Ordinary invoices (ADR-0047): the advance invoices this invoice deducts in parts; an empty amount text is all that is left. */
  advanceDeductions: DeductionChoice[];
  contactId: string;
  /** The contact person (ADR-0071), an entry of `contactId`; empty: none. */
  contactPersonId: string;
  /** "Ihre Referenz"; empty: none. */
  buyerReference: string;
  issueDate: string;
  serviceFrom: string;
  serviceTo: string;
  dueDate: string;
  /** `date`: the person set the due date (or the number of days, which is one way to set it): it goes to the server as it is. */
  dueSource: 'date' | 'stored';
  language: 'de-AT' | 'en';
  priceMode: 'net' | 'gross';
  /** The title (ADR-0068): one line; empty is none. */
  title: string;
  headerText: string;
  footerText: string;
  paymentTerms: string;
  /** The discount on the whole document (ADR-0037): the unit and the text; an empty text is none. */
  discountMode: DiscountMode;
  discountText: string;
  /** The payment code "Zahlen mit Code" (ADR-0039): the draft's own choice; null follows the organization's setting. */
  scanToPay: boolean | null;
  /** The layout of the draft (ADR-0050 slice 5): null the standard, `marie_standard` or a layout id. */
  layoutRef: string | null;
}

/** An advance invoice whose time of supply is not stated (yet) or not agreed has no service dates to show: its stored dates mean nothing. */
export const hasServiceDates = (doc: Doc): boolean => doc.kind !== 'advance' || doc.expectedSupply === 'dated';

export function headerOf(doc: Doc, locale: Locale): Header {
  return {
    ...discountFieldOf(doc, locale),
    kind: doc.kind,
    noSupply: doc.kind === 'advance' && doc.expectedSupply === 'none_agreed',
    advanceIds: [...doc.advanceInvoiceIds],
    advanceDeductions: doc.advanceDeductions.map((entry) => ({ advanceInvoiceId: entry.advanceInvoiceId, amountText: entry.amount === null ? '' : minorToInput(entry.amount, locale) })),
    contactId: doc.contactId ?? '',
    contactPersonId: doc.contactPersonId ?? '',
    buyerReference: doc.buyerReference ?? '',
    issueDate: isoToInput(doc.issueDate),
    serviceFrom: hasServiceDates(doc) ? isoToInput(doc.serviceFrom) : '',
    serviceTo: !hasServiceDates(doc) || doc.serviceTo === doc.serviceFrom ? '' : isoToInput(doc.serviceTo),
    dueDate: doc.dueDate === null ? '' : isoToInput(doc.dueDate),
    dueSource: 'stored',
    language: doc.language,
    priceMode: doc.priceMode,
    title: doc.title ?? '',
    headerText: doc.headerText ?? '',
    footerText: doc.footerText ?? '',
    paymentTerms: doc.paymentTerms ?? '',
    scanToPay: doc.scanToPay,
    layoutRef: doc.layoutRef ?? null,
  };
}

export const PREVIEW_KEY = 'marie.invoice.preview';
const rowsKey = (invoiceId: string): string => `marie.invoice.rows.${invoiceId}`;

export function readSessionRows(invoiceId: string): Row[] {
  try {
    return restoreRows(JSON.parse(globalThis.sessionStorage.getItem(rowsKey(invoiceId)) ?? '[]'));
  } catch {
    return [];
  }
}

export function writeSessionRows(invoiceId: string, rows: readonly Row[]): void {
  try {
    if (rows.length === 0) globalThis.sessionStorage.removeItem(rowsKey(invoiceId));
    else globalThis.sessionStorage.setItem(rowsKey(invoiceId), JSON.stringify(rows));
  } catch {
    // Session storage can be missing or full: the rows are then only on the screen, as before.
  }
}

export const orNull = (text: string): string | null => (text.trim() === '' ? null : text.trim());
