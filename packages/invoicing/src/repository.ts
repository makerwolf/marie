/**
 * What the invoicing commands need from persistence. The database package implements these interfaces inside a
 * transaction (migration 0011); `memory.ts` implements them for fast tests. Amounts are integer minor units.
 */
import { storeKey } from '@marie/core';
import type { InvoiceNote, IsoDate, LocalizedText, TaxCategory } from '@marie/country-api';
import type { PriceMode, RateTotal } from './totals.js';
import type { SequenceReset } from './numbering.js';

export const DOCUMENT_TYPES = ['estimate', 'invoice', 'deposit_invoice', 'final_invoice', 'credit_note', 'cancellation'] as const;
export type DocumentType = (typeof DOCUMENT_TYPES)[number];
/** Types this slice can create and issue; the others exist in the schema for later. */
export type IssuableType = Extract<DocumentType, 'invoice' | 'cancellation'>;

export const DOCUMENT_STATUSES = ['draft', 'issued', 'partly_paid', 'paid', 'cancelled'] as const;
export type DocumentStatus = (typeof DOCUMENT_STATUSES)[number];

export const UNITS = ['piece', 'hour', 'day', 'month', 'flat', 'km', 'set'] as const;
export type Unit = (typeof UNITS)[number];
/** UN/ECE Recommendation 20 codes of the units, for the e-invoice. */
export const UNIT_CODES: Readonly<Record<Unit, string>> = { piece: 'C62', hour: 'HUR', day: 'DAY', month: 'MON', flat: 'LS', km: 'KMT', set: 'SET' };

export const LANGUAGES = ['de-AT', 'en'] as const;
export type Language = (typeof LANGUAGES)[number];

export interface ActorRef {
  readonly type: string;
  readonly id: string;
}

// --- organization profile ----------------------------------------------------------------------------------------

export interface OrganizationProfileFields {
  readonly legalName: string;
  readonly addressLine1: string;
  readonly addressLine2: string | null;
  readonly postalCode: string;
  readonly city: string;
  /** ISO 3166-1 alpha-2. */
  readonly country: string;
  readonly vatId: string | null;
  readonly taxNumber: string | null;
  readonly email: string | null;
  readonly phone: string | null;
  readonly web: string | null;
  readonly bankAccountHolder: string | null;
  readonly iban: string | null;
  readonly bic: string | null;
  readonly companyRegisterNumber: string | null;
  readonly invoiceFooterText: string | null;
  /** Days from issue to due date when neither the contact nor the document says otherwise. */
  readonly defaultPaymentDays: number | null;
  /** Income account new invoice lines are booked on unless the country module's default or the user says otherwise. */
  readonly defaultIncomeAccountId: string | null;
}

export interface OrganizationProfile extends OrganizationProfileFields {
  readonly id: string;
  readonly validFrom: string;
  readonly createdBy: ActorRef;
}

export interface OrganizationProfileRepository {
  /** The current profile, or undefined when none was set. */
  current(): Promise<OrganizationProfile | undefined>;
  /** Makes the given fields the current profile; the previous one is kept as history. */
  replace(fields: OrganizationProfileFields): Promise<OrganizationProfile>;
  /** All profiles, newest first. */
  history(): Promise<readonly OrganizationProfile[]>;
}

// --- contacts ----------------------------------------------------------------------------------------------------

export interface ContactFields {
  readonly kind: 'company' | 'person';
  /** Acts as a business (decides the tax rules); independent of the kind. */
  readonly isBusiness: boolean;
  readonly name: string;
  readonly addressLine1: string | null;
  readonly addressLine2: string | null;
  readonly postalCode: string | null;
  readonly city: string | null;
  readonly country: string | null;
  readonly email: string | null;
  readonly phone: string | null;
  readonly vatId: string | null;
  readonly isCustomer: boolean;
  readonly isSupplier: boolean;
  readonly defaultPaymentDays: number | null;
  readonly defaultLanguage: Language | null;
  /** The recipient agreed to receive electronic invoices (and since when). */
  readonly eInvoiceConsent: boolean;
  readonly eInvoiceConsentDate: IsoDate | null;
  readonly notes: string | null;
}

export interface ContactRecord extends ContactFields {
  readonly id: string;
  readonly archivedAt: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface ContactFilter {
  /** Matches the name or the VAT ID, case-insensitively, anywhere. */
  readonly search?: string | undefined;
  readonly isCustomer?: boolean | undefined;
  readonly isSupplier?: boolean | undefined;
  readonly includeArchived: boolean;
  readonly limit: number;
  /** Keyset cursor on (name, id). */
  readonly after?: { readonly name: string; readonly id: string } | undefined;
}

export interface ContactRepository {
  create(fields: ContactFields): Promise<ContactRecord>;
  update(id: string, fields: ContactFields): Promise<ContactRecord>;
  get(id: string): Promise<ContactRecord | undefined>;
  setArchived(id: string, archived: boolean): Promise<ContactRecord>;
  list(filter: ContactFilter): Promise<readonly ContactRecord[]>;
}

// --- documents ---------------------------------------------------------------------------------------------------

export interface DocumentLineRecord {
  readonly position: number;
  readonly description: string;
  readonly quantityMilli: number;
  readonly unit: Unit;
  /** As entered, net or gross according to the document's price mode. */
  readonly unitPrice: number;
  readonly discountBp: number | null;
  readonly discountAmount: number | null;
  readonly accountId: string;
  readonly taxCodeKey: string;
  /** The rate of the code on the date of supply, in basis points. */
  readonly rateBp: number;
  readonly unitPriceNet: number;
  readonly discountNet: number;
  readonly net: number;
  readonly tax: number;
  readonly gross: number;
}

export type NewDocumentLine = DocumentLineRecord;

export interface SnapshotParty {
  readonly name: string;
  readonly addressLines: readonly string[];
  readonly line1: string;
  readonly line2: string | null;
  readonly postalCode: string;
  readonly city: string;
  readonly country: string;
  readonly vatId: string | null;
  readonly taxNumber: string | null;
  readonly isBusiness: boolean;
}

/** Everything the printed invoice needs about the organization, as it was on the day of issue. */
export interface OrganizationSnapshot extends OrganizationProfileFields {
  readonly profileId: string;
}

export interface ContactSnapshot {
  readonly contactId: string;
  readonly kind: 'company' | 'person';
  /** Absent on snapshots made before the flag existed: then the kind decides. */
  readonly isBusiness?: boolean | undefined;
  readonly name: string;
  readonly addressLine1: string | null;
  readonly addressLine2: string | null;
  readonly postalCode: string | null;
  readonly city: string | null;
  readonly country: string | null;
  readonly vatId: string | null;
  readonly eInvoiceConsent: boolean;
}

export interface TaxProfileSnapshot {
  readonly scheme: string;
  readonly vatBasis: string;
}

export interface LegalNoteSnapshot {
  readonly key: string;
  readonly texts: LocalizedText;
  readonly wordingNeedsReview: boolean;
}

export interface DocumentTotals {
  readonly net: number;
  readonly tax: number;
  readonly gross: number;
  readonly byRate: readonly RateTotal[];
}

export interface RenderingSummary {
  /** The EN 16931 XML is inside the PDF. */
  readonly embeddedXml: boolean;
  /** Why it is not, when it is not. */
  readonly xmlSkippedReason: string | null;
}

export interface DocumentRecord {
  readonly id: string;
  readonly type: DocumentType;
  readonly status: DocumentStatus;
  readonly number: string | null;
  readonly contactId: string;
  readonly issueDate: IsoDate;
  readonly serviceFrom: IsoDate;
  readonly serviceTo: IsoDate;
  readonly dueDate: IsoDate | null;
  readonly currency: string;
  readonly language: Language;
  readonly priceMode: PriceMode;
  readonly headerText: string | null;
  readonly footerText: string | null;
  readonly paymentTerms: string | null;
  /** The tax code the user or the resolver chose for new lines is not stored; each line carries its own. */
  readonly netTotal: number;
  readonly taxTotal: number;
  readonly grossTotal: number;
  readonly totals: DocumentTotals;
  // Frozen at issue; null on a draft.
  readonly organizationSnapshot: OrganizationSnapshot | null;
  readonly contactSnapshot: ContactSnapshot | null;
  readonly taxProfileSnapshot: TaxProfileSnapshot | null;
  readonly legalNotes: readonly LegalNoteSnapshot[] | null;
  readonly rendering: RenderingSummary | null;
  readonly acknowledgedWarnings: readonly string[] | null;
  readonly renderedPdfFileId: string | null;
  readonly contentHash: string | null;
  readonly issuedAt: string | null;
  readonly issuedBy: ActorRef | null;
  readonly createdAt: string;
  readonly createdBy: ActorRef;
}

export type PaymentState = 'draft' | 'posted' | 'reversed';

/** What one payment takes of one line of the document. `net + tax = gross`. */
export interface PaymentAllocationLine {
  readonly position: number;
  readonly net: number;
  readonly tax: number;
  readonly gross: number;
}

export interface DocumentPayment {
  readonly id: string;
  readonly documentId: string;
  readonly journalEntryId: string;
  readonly paymentDate: IsoDate;
  readonly amount: number;
  readonly role: 'bank' | 'cash';
  /** `draft` while the entry is a draft, `posted` once it is, `reversed` after its reversal. Only posted payments count as paid. */
  readonly state: PaymentState;
  readonly allocation: readonly PaymentAllocationLine[];
  readonly createdAt: string;
}

export type DocumentRelation = 'cancels' | 'converted_to' | 'corrects' | 'deposit_for' | 'final_for';

export interface DocumentLink {
  readonly fromDocumentId: string;
  readonly toDocumentId: string;
  readonly relation: DocumentRelation;
  /** Numbers of both ends, for display. */
  readonly fromNumber: string | null;
  readonly toNumber: string | null;
}

export interface DocumentDetail extends DocumentRecord {
  readonly lines: readonly DocumentLineRecord[];
  readonly payments: readonly DocumentPayment[];
  readonly links: readonly DocumentLink[];
}

export interface DocumentSummary extends DocumentRecord {
  /** Sum of the posted payments. */
  readonly paidAmount: number;
}

export interface NewDraft {
  readonly type: IssuableType;
  readonly contactId: string;
  readonly issueDate: IsoDate;
  readonly serviceFrom: IsoDate;
  readonly serviceTo: IsoDate;
  readonly dueDate: IsoDate | null;
  readonly currency: string;
  readonly language: Language;
  readonly priceMode: PriceMode;
  readonly headerText: string | null;
  readonly footerText: string | null;
  readonly paymentTerms: string | null;
  readonly totals: DocumentTotals;
  readonly lines: readonly NewDocumentLine[];
}

export type DraftPatch = Omit<NewDraft, 'type' | 'lines'> & { readonly lines?: readonly NewDocumentLine[] | undefined };

export interface DocumentFilter {
  readonly status?: DocumentStatus | undefined;
  readonly type?: DocumentType | undefined;
  readonly contactId?: string | undefined;
  /** Only unpaid or partly paid documents whose due date is before this day. */
  readonly overdueOn?: IsoDate | undefined;
  /** Issue date range, both inclusive. */
  readonly from?: IsoDate | undefined;
  readonly to?: IsoDate | undefined;
  readonly limit: number;
  /** Keyset cursor: only documents older than this one (newest first). */
  readonly afterId?: string | undefined;
}

export interface NumberSequence {
  readonly id: string;
  readonly scope: IssuableType;
  readonly pattern: string;
  readonly nextValue: number;
  readonly reset: SequenceReset;
  /** The year of the last number given out (for a yearly restart). */
  readonly lastYear: number | null;
}

export interface AllocatedNumber {
  readonly sequenceId: string;
  readonly number: string;
  readonly value: number;
  readonly year: number;
}

export interface NewStoredFile {
  readonly sha256: string;
  readonly size: number;
  readonly mimeType: string;
  readonly originalName: string;
  readonly storageKey: string;
  readonly retainUntil: IsoDate;
}

export interface FreezeInput {
  readonly allocation: AllocatedNumber;
  readonly organization: OrganizationSnapshot;
  readonly contact: ContactSnapshot;
  readonly taxProfile: TaxProfileSnapshot;
  readonly legalNotes: readonly LegalNoteSnapshot[];
  readonly rendering: RenderingSummary;
  readonly acknowledgedWarnings: readonly string[];
  /** The rendered artefact, stored write-once with source `generated`. */
  readonly pdf: NewStoredFile;
}

export interface NewPayment {
  readonly documentId: string;
  readonly journalEntryId: string;
  readonly paymentDate: IsoDate;
  readonly amount: number;
  readonly role: 'bank' | 'cash';
  readonly allocation: readonly PaymentAllocationLine[];
}

export interface DocumentRepository {
  createDraft(input: NewDraft): Promise<DocumentDetail>;
  /** Replaces the header fields (and the lines, when given) of a draft. */
  updateDraft(id: string, patch: DraftPatch): Promise<DocumentDetail>;
  /** Deletes a draft. An issued document can never be deleted. */
  discardDraft(id: string): Promise<void>;
  get(id: string, options?: { readonly forUpdate?: boolean }): Promise<DocumentDetail | undefined>;
  list(filter: DocumentFilter): Promise<readonly DocumentSummary[]>;

  /** The sequence of a scope, created with the given defaults when the organization has none yet. */
  ensureSequence(scope: IssuableType, defaults: { readonly pattern: string; readonly reset: SequenceReset }): Promise<NumberSequence>;
  sequences(): Promise<readonly NumberSequence[]>;
  setSequence(scope: IssuableType, change: { readonly pattern: string; readonly reset: SequenceReset; readonly nextValue: number }): Promise<NumberSequence>;
  /** The number the next issue in this scope would get, without taking it. */
  peekNumber(scope: IssuableType, issueDate: IsoDate): Promise<AllocatedNumber | undefined>;
  /**
   * Takes the next number of the scope's sequence for the date: locks the sequence row until the unit of work ends,
   * so concurrent issues queue up and neither skip nor repeat a number. Rolled back with the unit of work: a failed
   * issue consumes no number.
   */
  allocateNumber(scope: IssuableType, issueDate: IsoDate): Promise<AllocatedNumber>;

  /** Draft to issued: stores the snapshots, the number and the rendered file, and freezes the row. */
  freeze(id: string, input: FreezeInput): Promise<DocumentDetail>;
  /** Links an issued cancellation to the invoice it cancels, which becomes `cancelled`. */
  linkCancellation(cancellationId: string, invoiceId: string): Promise<void>;

  addPayment(input: NewPayment): Promise<DocumentPayment>;
  /** The file of an issued document (its PDF), with the key the store needs. */
  getFile(documentId: string): Promise<{ readonly id: string; readonly sha256: string; readonly size: number; readonly mimeType: string; readonly originalName: string; readonly storageKey: string } | undefined>;
  /** True if a draft or issued document uses the contact (an archived contact keeps its documents). */
  contactInUse(contactId: string): Promise<boolean>;
}

export const ORGANIZATION_PROFILE_STORE = storeKey<OrganizationProfileRepository>('organization-profile');
export const CONTACT_STORE = storeKey<ContactRepository>('contact');
export const DOCUMENT_STORE = storeKey<DocumentRepository>('document');

/** For the country rules: what a snapshot says about the lines' categories. */
export type LineCategory = TaxCategory;

export interface RenderInput {
  /** What the page shows. */
  readonly printable: import('@marie/einvoice').PrintableInvoice;
  /** The EN 16931 model, when the document can be written as one. */
  readonly en16931?: import('@marie/einvoice').Invoice | undefined;
  readonly createdAt: Date;
}

/** Turns a snapshot into a PDF (with the XML embedded when given). The composition root supplies the real one. */
export interface InvoiceRenderer {
  render(input: RenderInput): Promise<Uint8Array>;
}

export type { InvoiceNote };
