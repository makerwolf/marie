/**
 * What the printed invoice shows, fed only from the frozen snapshot of an issued document (or, for a preview, from a
 * draft). The renderer reads nothing else: no database, no country knowledge. All words arrive resolved in `labels`
 * and `notes`; all addresses arrive as lines.
 */
import type { RichText } from '@marie/richtext';
import type { DocumentKind } from './layout.js';
import type { IsoDate } from './model.js';

/** The fixed words of the page, by key (see `InvoiceLabelKey` in the country interface). A missing key prints as the key itself. */
export type PrintLabels = Readonly<Record<string, string>>;

export interface PrintableParty {
  readonly name: string;
  /** Address lines in postal order, the country last when it differs from the sender's. */
  readonly addressLines: readonly string[];
  readonly vatId?: string | undefined;
  /** The contact person or department (ADR-0071): the line "z. Hd. …" below the name in the address block, unless the layout says otherwise. */
  readonly attention?: string | undefined;
}

export interface PrintableSeller extends PrintableParty {
  readonly taxNumber?: string | undefined;
  readonly email?: string | undefined;
  readonly phone?: string | undefined;
  readonly web?: string | undefined;
  readonly companyRegister?: string | undefined;
  readonly bank?: { readonly accountHolder?: string | undefined; readonly iban: string; readonly bic?: string | undefined } | undefined;
}

export interface PrintableLine {
  readonly position: number;
  /**
   * The text of the line as the renderer draws it today, through its plain path: a legacy line (stored before ADR-0054) its one text, any other the name and, below it, the
   * plain text of its description.
   */
  readonly description: string;
  /** ADR-0054: the name of a line of the new model, absent on a legacy line (its text is `description`). */
  readonly name?: string | undefined;
  /** ADR-0054: the formatted description of a line of the new model (null: none); the PDF will draw it with its marks. Absent on a legacy line. */
  readonly richDescription?: RichText | null | undefined;
  readonly quantityMilli: number;
  /** The printed unit, already in the document's language. */
  readonly unitLabel: string;
  /** Minor units, as entered (net or gross according to the document's price mode). */
  readonly unitPrice: number;
  /** A discount as text, e.g. `-10 %` or `-5,00 €`; printed under the description. */
  readonly discountText?: string | undefined;
  readonly rateBp: number;
  /** The line amount in minor units; net, or gross when the document's prices are gross. */
  readonly amount: number;
}

export interface PrintableRateTotal {
  readonly rateBp: number;
  readonly net: number;
  readonly tax: number;
}

/**
 * What an advance invoice and a final invoice say beyond an ordinary invoice (ADR-0023). Everything the layout needs is here as numbers and dates; the words
 * are in `labels`. Amounts are minor units.
 */
export interface PrintableAdvanceFinal {
  /** `regular`: an ordinary invoice that deducts advance invoices in parts (ADR-0047); it prints the block of a final invoice. */
  readonly kind: 'advance' | 'final' | 'regular';
  /** Advance invoice: `dated` (the service period is what is expected) or `none_agreed` (no time of supply is agreed). */
  readonly expectedSupply?: 'dated' | 'none_agreed' | undefined;
  /** Final invoice: one entry per advance invoice named, in the order of the list; `byRate` is empty when nothing was received on it. */
  readonly deductions: readonly PrintableDeduction[];
  readonly deductedNet: number;
  readonly deductedTax: number;
  readonly deductedGross: number;
  /** The gross total less the deductions: what the recipient still owes, before payments of the final invoice itself. */
  readonly amountDue: number;
}

export interface PrintableDeduction {
  readonly number: string;
  readonly issueDate: IsoDate;
  readonly byRate: readonly PrintableRateTotal[];
  readonly net: number;
  readonly tax: number;
  readonly gross: number;
}

export interface PrintableDocumentDiscount {
  /** The net of the lines, before the discount. */
  readonly linesNet: number;
  /** The discount, net, positive (negative on a cancellation document). */
  readonly discountNet: number;
  /** Set when the discount was a percentage, in basis points. */
  readonly percentBp?: number | undefined;
}

export interface PrintableInvoice {
  /** Resolved heading, e.g. `Rechnung`. */
  readonly title: string;
  /** On a draft preview: the number the invoice would get if issued now. */
  readonly number?: string | undefined;
  readonly isDraft: boolean;
  /** `de-AT` or `en`: decides number and date formats. */
  readonly locale: string;
  readonly currency: string;
  readonly labels: PrintLabels;
  readonly issueDate: IsoDate;
  readonly serviceFrom: IsoDate;
  readonly serviceTo: IsoDate;
  readonly dueDate?: IsoDate | undefined;
  /** `estimate`: the page says estimate number and date, the validity, no date of supply, no due date and no payment reference. Absent: an invoice. */
  readonly kind?: 'estimate' | undefined;
  /** `cancellation`: a cancellation document (Storno); tells the renderer which deviation of a layout applies (ADR-0050 slice 5). Absent on every other document. */
  readonly documentKind?: 'cancellation' | undefined;
  /** An estimate's last day of validity. */
  readonly validUntil?: IsoDate | undefined;
  /** The date of supply is not printed (an advance invoice with no agreed time of supply). */
  readonly hideServiceDate?: boolean | undefined;
  /** Advance and final invoices (ADR-0023); absent on every other document. */
  readonly advanceFinal?: PrintableAdvanceFinal | undefined;
  readonly seller: PrintableSeller;
  readonly buyer: PrintableParty;
  /** The reference the customer wants on the document (ADR-0071): printed as "Ihre Referenz" in the information block, unless the layout says otherwise. */
  readonly buyerReference?: string | undefined;
  /** The title of the document (ADR-0068): a line below the heading. Absent: the page is as without it. */
  readonly subject?: string | undefined;
  /** E.g. `Storno zu Rechnung 2026-0001 vom 10.05.2026`. */
  readonly reference?: string | undefined;
  /** A line under the title, e.g. `Preise netto`. */
  readonly priceModeText?: string | undefined;
  readonly headerText?: string | undefined;
  readonly lines: readonly PrintableLine[];
  readonly byRate: readonly PrintableRateTotal[];
  readonly netTotal: number;
  readonly taxTotal: number;
  readonly grossTotal: number;
  /** A discount on the whole document (ADR-0037): shown below the lines, before the tax. `netTotal` and `byRate` are after it. Amounts are net, as the totals are. */
  readonly documentDiscount?: PrintableDocumentDiscount | undefined;
  /** Legal notes (exemption, recipient liability), printed below the totals. */
  readonly notes: readonly string[];
  /** The closing text of the document: below the totals and the legal notes, above the payment details; it may go on over several pages. Absent: the page is as without it. */
  readonly closingText?: string | undefined;
  readonly paymentTerms?: string | undefined;
  /** The footer text of the business (its profile), in the footer of the page. Not the closing text of the document. */
  readonly footerText?: string | undefined;
  /**
   * Print the ScanToPay code (ADR-0039): the value frozen at the issue. Absent or false: no code. The renderer prints it only on an issued
   * document with a number, a bank account, the currency EUR and an amount to pay above 0 (the final amount due of a final invoice).
   */
  readonly scanToPay?: boolean | undefined;
}

/** The kind of document a printable is, for the deviations of a layout (ADR-0050 slice 5). An ordinary invoice that deducts advance invoices is an invoice. */
export function documentKindOf(printable: PrintableInvoice): DocumentKind {
  if (printable.kind === 'estimate') return 'estimate';
  if (printable.documentKind === 'cancellation') return 'cancellation';
  if (printable.advanceFinal?.kind === 'advance') return 'advance';
  if (printable.advanceFinal?.kind === 'final') return 'final';
  return 'invoice';
}
