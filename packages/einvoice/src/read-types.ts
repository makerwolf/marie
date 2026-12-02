/**
 * The result of reading a structured e-invoice (ADR-0029, section 1). Every
 * field is JSON-serialisable; a value the file does not carry is `null`, never
 * `undefined`. Amounts are integer minor units, rates basis points; quantities
 * and unit prices stay decimal strings.
 */
import type { IsoDate } from './model.js';

export type ReadSyntax = 'cii' | 'ubl' | 'ebinterface';

export interface ReadProblem {
  readonly code: string;
  readonly message: string;
}

export interface ReadAddress {
  readonly line1: string | null;
  readonly line2: string | null;
  readonly postCode: string | null;
  readonly city: string | null;
  readonly countryCode: string | null;
}

export interface ReadSeller {
  readonly name: string | null;
  readonly vatId: string | null;
  readonly taxNumber: string | null;
  readonly email: string | null;
  readonly address: ReadAddress | null;
}

export interface ReadBuyer {
  readonly name: string | null;
  readonly vatId: string | null;
}

export interface ReadLine {
  readonly id: string | null;
  readonly name: string | null;
  readonly description: string | null;
  /** Decimal string, e.g. `1.5`. */
  readonly quantity: string | null;
  readonly unitCode: string | null;
  /** Decimal string; may have more than two places. */
  readonly unitPrice: string | null;
  /** Minor units. */
  readonly net: number | null;
  /** UNCL 5305 code (`S`, `E`, ...); null where the syntax does not carry one. */
  readonly vatCategory: string | null;
  readonly vatRateBp: number | null;
}

export interface ReadVatBreakdown {
  readonly category: string | null;
  readonly rateBp: number | null;
  readonly basis: number | null;
  readonly tax: number | null;
  readonly exemptionReason: string | null;
}

export interface ReadTotals {
  readonly lineTotal: number | null;
  readonly allowances: number | null;
  readonly charges: number | null;
  readonly net: number | null;
  readonly tax: number | null;
  readonly gross: number | null;
  readonly prepaid: number | null;
  readonly rounding: number | null;
  readonly payable: number | null;
}

export interface ReadInvoice {
  readonly syntax: ReadSyntax;
  /** BT-24 for `cii` and `ubl`; the ebInterface version such as `6p1`. */
  readonly specification: string | null;
  readonly container: 'xml' | 'pdf';
  /** The name of the embedded file when the container is a PDF. */
  readonly attachmentName: string | null;
  /** UNTDID 1001 for `cii` and `ubl`; the `DocumentType` attribute for `ebinterface`. */
  readonly typeCode: string | null;
  readonly creditNote: boolean;
  readonly number: string | null;
  readonly issueDate: IsoDate | null;
  readonly currency: string | null;
  readonly seller: ReadSeller;
  readonly buyer: ReadBuyer;
  readonly deliveryDate: IsoDate | null;
  readonly servicePeriod: { readonly from: IsoDate; readonly to: IsoDate } | null;
  readonly dueDate: IsoDate | null;
  readonly payment: { readonly iban: string | null; readonly reference: string | null; readonly terms: string | null };
  readonly buyerReference: string | null;
  readonly notes: readonly string[];
  readonly lines: readonly ReadLine[];
  readonly vatBreakdown: readonly ReadVatBreakdown[];
  readonly totals: ReadTotals;
  readonly problems: readonly ReadProblem[];
}

export type ReadEInvoiceResult = { readonly found: false } | { readonly found: true; readonly invoice: ReadInvoice };
