/**
 * What the handover package of a period needs from persistence (ADR-0048 section 7): flat rows over the books, the receipts, the issued invoices,
 * the bank statement files and the inquiries, selected by one period. The reader is read-only and implemented by the database package in the
 * transaction of the unit of work; the package itself (CSV files, README, the ZIP) is built by the server.
 *
 * Amounts are signed or positive minor units as the column says; dates are `YYYY-MM-DD`, instants ISO 8601.
 */
import { storeKey } from './unit-of-work.js';

export interface HandoverRange {
  readonly from: string;
  readonly to: string;
}

export interface HandoverOrganization {
  readonly name: string;
  readonly country: string;
  readonly baseCurrency: string;
  readonly locale: string;
  readonly timeZone: string;
}

/** A stored file that belongs to a thing of the package. */
export interface HandoverFile {
  readonly fileId: string;
  readonly name: string;
  readonly size: number;
  readonly sha256: string;
  readonly mimeType: string;
  /** `pdf` (the issued document), `structured` (its e-invoice), `file` (a receipt's file or a bank statement). */
  readonly role: 'pdf' | 'structured' | 'file';
  /** The revision of an issued document the file belongs to. */
  readonly revision: number | null;
  /** A receipt that holds some pages of a PDF only (ADR-0066): the first and the last page, 1-based. Absent or null: the whole file. */
  readonly pages?: { readonly from: number; readonly to: number } | null;
}

export interface HandoverEntryLine {
  readonly position: number;
  readonly accountId: string;
  /** Signed: debit positive, credit negative. */
  readonly amount: number;
  readonly currency: string;
  readonly taxCode: string | null;
  readonly taxAmount: number | null;
  /** The tax base, signed as on the document; null without a tax code. */
  readonly taxBase: number | null;
  readonly taxPointDate: string | null;
  readonly originalAmount: number | null;
  readonly originalCurrency: string | null;
  readonly receiptId: string | null;
  readonly documentId: string | null;
}

export interface HandoverEntry {
  readonly id: string;
  readonly sequenceNo: number;
  readonly entryDate: string;
  readonly description: string;
  readonly sourceType: string;
  readonly sourceId: string | null;
  readonly postedAt: string;
  /** The person's name; for an agent or the system the kind of actor. */
  readonly postedBy: string;
  readonly reversesSequenceNo: number | null;
  readonly reversedBySequenceNo: number | null;
  readonly lines: readonly HandoverEntryLine[];
}

export interface HandoverAccountTotal {
  readonly accountId: string;
  readonly currency: string;
  /** Signed sum of the lines of posted entries dated before the period. */
  readonly before: number;
  /** Sum of the debit lines in the period (positive). */
  readonly debit: number;
  /** Sum of the credit lines in the period (positive). */
  readonly credit: number;
}

export interface HandoverReceipt {
  readonly id: string;
  readonly number: string | null;
  readonly issueDate: string | null;
  readonly supplierName: string | null;
  readonly kind: string;
  readonly direction: 'expense' | 'income';
  readonly status: string;
  readonly currency: string | null;
  readonly net: number | null;
  readonly tax: number | null;
  readonly gross: number | null;
  /** What moved in the base currency for a receipt in a foreign currency (null for one in the base currency or not booked). */
  readonly paidBase: number | null;
  /** The date of the entry that booked it, while that entry stands. */
  readonly paidOn: string | null;
  readonly entryNumbers: readonly number[];
  readonly files: readonly HandoverFile[];
}

export interface HandoverInvoice {
  readonly id: string;
  readonly number: string;
  readonly type: string;
  readonly status: string;
  readonly issueDate: string;
  readonly contactName: string | null;
  /** The VAT ID the contact has now. */
  readonly contactVatId: string | null;
  readonly currency: string;
  readonly net: number;
  readonly tax: number;
  readonly gross: number;
  /** The sum of the posted payments dated up to the end of the period. */
  readonly paid: number;
  /** The date of the newest posted payment up to the end of the period. */
  readonly paidOn: string | null;
  /** What advance invoices took off (document_deduction); it counts like a payment and is not part of `paid`. */
  readonly deducted: number;
  readonly entryNumbers: readonly number[];
  readonly files: readonly HandoverFile[];
}

export interface HandoverOpenReceipt {
  readonly id: string;
  readonly number: string | null;
  readonly issueDate: string | null;
  readonly dueDate: string | null;
  readonly supplierName: string | null;
  readonly direction: 'expense' | 'income';
  readonly status: string;
  readonly currency: string | null;
  readonly gross: number | null;
}

export interface HandoverOpenInvoice {
  readonly id: string;
  readonly number: string;
  readonly type: string;
  readonly status: string;
  readonly issueDate: string;
  readonly dueDate: string | null;
  readonly contactName: string | null;
  readonly currency: string;
  readonly gross: number;
  readonly paid: number;
  /** What advance invoices took off (document_deduction); it counts like a payment. */
  readonly deducted: number;
}

export interface HandoverStatement extends HandoverFile {
  readonly statementId: string;
  readonly bankAccountName: string;
  readonly periodFrom: string | null;
  readonly periodTo: string | null;
  /** The transactions of the statement dated in the period. */
  readonly transactionCount: number;
}

export interface HandoverInquiryPost {
  readonly inquiryId: string;
  readonly subjectKind: string | null;
  readonly subjectLabel: string | null;
  readonly state: 'open' | 'answered' | 'done';
  readonly authorName: string;
  readonly side: 'organization' | 'advisor';
  readonly sentAt: string;
  readonly text: string;
}

export interface HandoverReader {
  organization(): Promise<HandoverOrganization>;
  /** A person's display name, or null for an id that is no person of the installation. */
  userName(userId: string): Promise<string | null>;
  /** Posted entries dated in the range, by sequence number, with their lines. */
  entries(range: HandoverRange): Promise<readonly HandoverEntry[]>;
  accountTotals(range: HandoverRange): Promise<readonly HandoverAccountTotal[]>;
  /** The receipts of the package: an entry in the range, or a document date in the range (a rejected one or a duplicate is not part of it). */
  receipts(range: HandoverRange): Promise<readonly HandoverReceipt[]>;
  /** The issued invoices (with cancellations and credit notes) of the package: an entry in the range, or a date of issue in the range. */
  invoices(range: HandoverRange): Promise<readonly HandoverInvoice[]>;
  /** Receipts not booked at the end of the period (still in review, ready, or booked after it). */
  openReceipts(to: string): Promise<readonly HandoverOpenReceipt[]>;
  /** Issued invoices dated up to `to` that were not fully paid by then. */
  openInvoices(to: string): Promise<readonly HandoverOpenInvoice[]>;
  /** The imported bank statements with a transaction dated in the range. */
  statements(range: HandoverRange): Promise<readonly HandoverStatement[]>;
  /** How many entries still wait as drafts with an entry date in the range. */
  draftEntryCount(range: HandoverRange): Promise<number>;
  /** One row per sent post of the inquiries about a thing of the package and of the general ones created in the range. */
  inquiryPosts(range: HandoverRange): Promise<readonly HandoverInquiryPost[]>;
}

export const HANDOVER_READER = storeKey<HandoverReader>('handover-reader');
