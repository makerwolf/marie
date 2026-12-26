/**
 * The invoice archive (ADR-0067): invoices of the old system that are no documents of MARIE, to be looked up. Written once by the import, never
 * changed; no status, no payments of its own. Where one came from is an external reference of the import.
 */
import { storeKey, type RecordNotes } from '@marie/core';

/** The source kind of the external reference of an archived invoice. */
export const ARCHIVED_INVOICE_SOURCE_KIND = 'archived_invoice';

/** The source kind under which the import keeps the invoices and cancellations that became documents of MARIE. */
export const DOCUMENT_SOURCE_KIND = 'invoice';

export interface ArchivedInvoiceLine {
  readonly description: string;
  readonly net: number | null;
  readonly tax: number | null;
  readonly rateBp: number | null;
}

export interface ArchivedInvoiceFields {
  readonly number: string | null;
  /** The type of the old system, as it said it (RE, AR, SR, ...). */
  readonly sourceType: string;
  readonly contactId: string | null;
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
  readonly lines: readonly ArchivedInvoiceLine[];
}

export interface ArchivedInvoice extends ArchivedInvoiceFields {
  readonly id: string;
  /** The name of the contact today; null without a contact. */
  readonly contactName: string | null;
  readonly fileId: string | null;
  /** The title (ADR-0068), beside the append-only record; null without one. */
  readonly title: string | null;
}

export interface NewArchivedInvoice extends ArchivedInvoiceFields {
  readonly title?: string | null | undefined;
  /** The original PDF as stored in the file store; null without one. */
  readonly pdf: { readonly sha256: string; readonly size: number; readonly mimeType: string; readonly originalName: string; readonly storageKey: string; readonly retainUntil: string } | null;
}

export interface ArchivedInvoiceQuery {
  readonly from?: string | undefined;
  readonly to?: string | undefined;
  readonly contactId?: string | undefined;
  readonly amountFrom?: number | undefined;
  readonly amountTo?: number | undefined;
  readonly search?: string | undefined;
  readonly limit: number;
  readonly afterId?: string | undefined;
  /**
   * Default `date` (issue date), `newest` (descending). `oldest` is ascending; an invoice without the value comes last, ties go by id in the direction of the
   * order. `number` sorts naturally, `name` is the contact name, else the customer name, `amount` the signed gross total.
   */
  readonly sort?: 'date' | 'number' | 'name' | 'amount' | undefined;
  readonly order?: 'oldest' | 'newest' | undefined;
}

export interface ArchivedInvoiceRepository {
  /** The notes of archived invoices (ADR-0075). */
  readonly notes: RecordNotes;
  /** `fileShared`: the bytes belong to another file already (the hash is unique), so the row has none. */
  create(input: NewArchivedInvoice): Promise<{ id: string; fileStored: boolean; fileShared: boolean }>;
  get(id: string): Promise<ArchivedInvoice | undefined>;
  /** As `DocumentRepository.setTitle`. */
  setTitle(id: string, title: string | null, options?: { readonly onlyIfNone?: boolean }): Promise<boolean>;
  /** As `DocumentRepository.titledIds`. */
  titledIds(ids: readonly string[]): Promise<ReadonlySet<string>>;
  /** Links entries of payments; returns how many were not linked before. */
  addEntries(id: string, entryIds: readonly string[]): Promise<number>;
  entryIds(id: string): Promise<readonly string[]>;
  /** The archived invoices an entry is a payment of. */
  byEntry(entryId: string): Promise<readonly ArchivedInvoice[]>;
  /**
   * Newest first by (issue date, id); `total` counts the hits of the filter without the page. A row whose source invoice is also a document of
   * MARIE is hidden.
   */
  list(query: ArchivedInvoiceQuery): Promise<{ rows: readonly ArchivedInvoice[]; total: number }>;
}

export const ARCHIVED_INVOICE_STORE = storeKey<ArchivedInvoiceRepository>('archived_invoice');
