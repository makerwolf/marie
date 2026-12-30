/**
 * What the invoicing commands need from persistence. The database package implements these interfaces inside a
 * transaction (migration 0011); `memory.ts` implements them for fast tests. Amounts are integer minor units.
 */
import type { EInvoiceAddressScheme } from './schemas.js';
import { storeKey, type RecordNotes } from '@marie/core';
import type { RichText } from '@marie/richtext';
import type { InvoiceNote, IsoDate, LocalizedText, TaxCategory } from '@marie/country-api';
import type { DocumentDiscountInput, PriceMode, RateTotal } from './totals.js';
import type { SequenceReset } from './numbering.js';
import type { DocumentDeliveryRecord, NewDocumentDelivery } from './mail.js';

export const DOCUMENT_TYPES = ['estimate', 'invoice', 'deposit_invoice', 'final_invoice', 'credit_note', 'cancellation'] as const;
export type DocumentType = (typeof DOCUMENT_TYPES)[number];
/** Types this slice can create and issue; the others exist in the schema for later. */
export type IssuableType = Extract<DocumentType, 'estimate' | 'invoice' | 'cancellation'>;

/** Who issued a document: MARIE, or another system whose invoice was imported (ADR-0022, section 3). It never changes. */
export const DOCUMENT_ORIGINS = ['marie', 'import'] as const;
export type DocumentOrigin = (typeof DOCUMENT_ORIGINS)[number];

/**
 * The kind of an invoice (ADR-0023): `regular`, an `advance` invoice (bills a payment before the supply) or a `final` invoice (bills the whole supply and takes off
 * what was received on the advance invoices it names). Chosen in the draft, frozen once the document has a number. Only invoices have a kind other than `regular`.
 */
export const DOCUMENT_KINDS = ['regular', 'advance', 'final'] as const;
export type DocumentKind = (typeof DOCUMENT_KINDS)[number];

/** What an advance invoice says about the time of supply: `dated` (the service period is the expected period) or `none_agreed` (the service dates are the issue date and mean nothing). */
export const EXPECTED_SUPPLY = ['dated', 'none_agreed'] as const;
export type ExpectedSupply = (typeof EXPECTED_SUPPLY)[number];

/** `settled`: an advance invoice that an issued final invoice names; nothing is open on it and nothing can be done to it until the final invoice releases it. */
export const DOCUMENT_STATUSES = ['draft', 'issued', 'partly_paid', 'paid', 'cancelled', 'reopened', 'accepted', 'declined', 'settled'] as const;
export type DocumentStatus = (typeof DOCUMENT_STATUSES)[number];

/** `own` is a unit the person names ("Nacht", "Palette"): its name stands in `unitName`, and only there. */
export const UNITS = ['piece', 'hour', 'day', 'month', 'flat', 'km', 'set', 'minute', 'week', 'year', 'm', 'lfm', 'm2', 'm3', 'g', 'kg', 't', 'l', 'own'] as const;
export type Unit = (typeof UNITS)[number];
/** The most characters the name of a unit of one's own has. */
export const UNIT_NAME_MAX = 20;
/** UN/ECE Recommendation 20 codes of the units, for the e-invoice. An own unit has none: it is counted ("one"), and its name goes along as a property of the line. */
export const UNIT_CODES: Readonly<Record<Unit, string>> = {
  piece: 'C62', hour: 'HUR', day: 'DAY', month: 'MON', flat: 'LS', km: 'KMT', set: 'SET', minute: 'MIN', week: 'WEE', year: 'ANN',
  m: 'MTR', lfm: 'LM', m2: 'MTK', m3: 'MTQ', g: 'GRM', kg: 'KGM', t: 'TNE', l: 'LTR', own: 'C62',
};

export const LANGUAGES = ['de-AT', 'en'] as const;
export type Language = (typeof LANGUAGES)[number];

/** How strict MARIE is about changing an issued invoice (ADR-0019). */
export const INVOICE_POLICIES = ['strict', 'until_released', 'with_warning'] as const;
export type InvoicePolicy = (typeof INVOICE_POLICIES)[number];
/** What an organization has until it changes the policy. */
export const DEFAULT_INVOICE_POLICY: InvoicePolicy = 'until_released';

export interface ActorRef {
  readonly type: string;
  readonly id: string;
  /** A person's display name where the repository can look it up (revisions, reopen episodes, policy changes); for display only. */
  readonly name?: string | undefined;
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
  /** A stored PNG or JPEG printed top left on documents issued under this version; null: no logo. */
  readonly logoFileId: string | null;
  /** Who the buyer asks about an invoice (BT-41, ADR-0071); null: the organization's name. Absent on snapshots made before: they carry no seller contact. */
  readonly invoiceContactName?: string | null | undefined;
  /** Print the payment code "Zahlen mit Code" on issued invoices (ADR-0039); can be on only with an IBAN. Absent on a snapshot from before the switch: off. */
  readonly scanToPay?: boolean | undefined;
  /** The owner's private IBANs, normalised (ADR-0040). Not copied into an invoice snapshot. Absent: none. */
  readonly privateIbans?: readonly string[] | undefined;
}

/** A stored image a profile can name as its logo. */
export interface LogoFile {
  readonly id: string;
  readonly sha256: string;
  readonly size: number;
  readonly mimeType: string;
  readonly storageKey: string;
}

export interface NewLogoFile {
  readonly sha256: string;
  readonly size: number;
  readonly mimeType: string;
  readonly originalName: string;
  readonly storageKey: string;
  readonly retainUntil: IsoDate;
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
  /** Records the stored bytes of a logo as a file (source `upload`); the same bytes give the same file. Returns the file id. */
  registerLogoFile(file: NewLogoFile): Promise<string>;
  /** The file with this id of the organization, whatever it is. */
  logoFile(fileId: string): Promise<LogoFile | undefined>;
  /** True if some version of the profile, current or old, names the file as its logo. */
  isLogo(fileId: string): Promise<boolean>;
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
  /** ADR-0050 section 6: null, `marie_standard` or a layout id; checked when set, not a foreign key. */
  readonly defaultLayoutRef: string | null;
  /** The recipient agreed to receive electronic invoices (and since when). */
  readonly eInvoiceConsent: boolean;
  readonly eInvoiceConsentDate: IsoDate | null;
  readonly notes: string | null;
  /** Where the customer wants e-invoices (ADR-0071), with its EN 16931 scheme (`E_INVOICE_ADDRESS_SCHEMES`); both or neither. */
  readonly eInvoiceAddress: string | null;
  readonly eInvoiceAddressScheme: EInvoiceAddressScheme | null;
  /** The reference the customer wants on every invoice (BT-10). */
  readonly buyerReference: string | null;
}

/** A contact person of a contact (ADR-0071): a name, a department, or both; never a contact of its own. */
export interface ContactPersonFields {
  readonly name: string | null;
  readonly department: string | null;
  readonly function: string | null;
  readonly email: string | null;
  readonly phone: string | null;
  readonly forInvoices: boolean;
  readonly forEstimates: boolean;
  readonly notes: string | null;
}

export interface ContactPersonRecord extends ContactPersonFields {
  readonly id: string;
  readonly contactId: string;
  readonly archivedAt: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface ContactRecord extends ContactFields {
  readonly id: string;
  readonly archivedAt: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface ContactFilter {
  /** Matches the name or the VAT ID, or the name, department or e-mail address of a contact person that is not archived, case-insensitively, anywhere. */
  readonly search?: string | undefined;
  readonly isCustomer?: boolean | undefined;
  readonly isSupplier?: boolean | undefined;
  readonly includeArchived: boolean;
  readonly limit: number;
  /** Keyset cursor: the last contact of the page before; only the id counts. An unknown id gives an empty page. */
  readonly after?: { readonly name: string; readonly id: string } | undefined;
  /** Default `name`, `oldest` (ascending). `place` is the city. */
  readonly sort?: 'name' | 'vatId' | 'place' | undefined;
  readonly order?: 'oldest' | 'newest' | undefined;
}

export interface ContactRepository {
  create(fields: ContactFields): Promise<ContactRecord>;
  update(id: string, fields: ContactFields): Promise<ContactRecord>;
  get(id: string): Promise<ContactRecord | undefined>;
  setArchived(id: string, archived: boolean): Promise<ContactRecord>;
  list(filter: ContactFilter): Promise<readonly ContactRecord[]>;
  /** The contact persons of one contact, by name (or department). */
  persons(contactId: string, includeArchived: boolean): Promise<readonly ContactPersonRecord[]>;
  getPerson(id: string): Promise<ContactPersonRecord | undefined>;
  createPerson(contactId: string, fields: ContactPersonFields): Promise<ContactPersonRecord>;
  updatePerson(id: string, fields: ContactPersonFields): Promise<ContactPersonRecord>;
  setPersonArchived(id: string, archived: boolean): Promise<ContactPersonRecord>;
  deletePerson(id: string): Promise<void>;
}

// --- items -------------------------------------------------------------------------------------------------------

export interface ItemFields {
  /** The person's own number or article code; unique within the organization when set. */
  readonly number: string | null;
  readonly name: string;
  /** The formatted description (ADR-0054); null: none. */
  readonly description: RichText | null;
  readonly unit: Unit;
  /** The name of the unit `own`; null with every other unit. */
  readonly unitName: string | null;
  /** Net price per unit in minor units of the base currency. */
  readonly unitPriceNet: number;
  readonly accountId: string | null;
  /** The tax code used for a line when the resolver offers it for that line. */
  readonly taxCodeKey: string | null;
}

export interface ItemRecord extends ItemFields {
  readonly id: string;
  readonly archivedAt: string | null;
  /** Starts at 1; every change adds one. */
  readonly version: number;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface ItemFilter {
  /** Matches the number, the name or the description, case- and accent-insensitively, anywhere. */
  readonly search?: string | undefined;
  readonly includeArchived: boolean;
  readonly limit: number;
  /** Keyset cursor on (name, id). */
  readonly after?: { readonly name: string; readonly id: string } | undefined;
}

export interface ItemRepository {
  create(fields: ItemFields): Promise<ItemRecord>;
  /** Replaces the fields when the stored version is `expectedVersion`; `item_version_conflict` otherwise. */
  update(id: string, fields: ItemFields, expectedVersion: number): Promise<ItemRecord>;
  get(id: string): Promise<ItemRecord | undefined>;
  setArchived(id: string, archived: boolean): Promise<ItemRecord>;
  /** Deletes an item no line uses; `item_in_use` when a line (of a draft or an issued document) names it. */
  delete(id: string): Promise<void>;
  /** Whether any document line names the item. */
  inUse(id: string): Promise<boolean>;
  list(filter: ItemFilter): Promise<readonly ItemRecord[]>;
}

// --- documents ---------------------------------------------------------------------------------------------------

export interface DocumentLineRecord {
  readonly position: number;
  /** One line, at most 300 characters (a legacy line: the first line of its text, whatever its length). */
  readonly name: string;
  /** The formatted description (ADR-0054); null: none. A legacy line: the rest of its text as unformatted paragraphs. */
  readonly description: RichText | null;
  /**
   * Only on a LEGACY line (issued, or a draft stored, before migration 0090): the one text it was stored with. `name` and `description` are its split at the
   * first line break; the text itself is what the PDF draws and the e-invoice splits, exactly as before. A line the person or an agent edits has none.
   */
  readonly legacyText?: string | null | undefined;
  readonly quantityMilli: number;
  readonly unit: Unit;
  /** The name of the unit `own`; absent or null with every other unit. */
  readonly unitName?: string | null | undefined;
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
  /** The share of the line in the discount on the whole document, net (ADR-0037); absent or 0 without one. `net` is after it. */
  readonly documentDiscountNet?: number | undefined;
  readonly net: number;
  readonly tax: number;
  readonly gross: number;
  /** The catalogue item the line was started from (ADR-0036); never changes an amount. Absent or null: none. */
  readonly itemId?: string | null;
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
  /** The contact person the document names (ADR-0071), as it was at the issue. The key is absent without one (and on documents issued before). */
  readonly contactPerson?: ContactPersonSnapshot | undefined;
  /** Where the buyer receives invoices electronically (BT-49): the contact's address for e-invoices, else its e-mail address. Absent without one. */
  readonly electronicAddress?: { readonly address: string; readonly scheme: string } | undefined;
}

export interface ContactPersonSnapshot {
  readonly id: string;
  readonly name: string | null;
  readonly department: string | null;
  readonly email: string | null;
  readonly phone: string | null;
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
  /** After the discount on the whole document (ADR-0037). */
  readonly net: number;
  readonly tax: number;
  readonly gross: number;
  readonly byRate: readonly RateTotal[];
  /** The discount on the whole document, net, positive (negative on a cancellation document, which mirrors its invoice); absent or 0 without one. */
  readonly discountNet?: number | undefined;
}

export interface RenderingSummary {
  /** The EN 16931 XML is inside the PDF. */
  readonly embeddedXml: boolean;
  /** Why it is not, when it is not. */
  readonly xmlSkippedReason: string | null;
  /** The page carries the payment code "Zahlen mit Code", as frozen at the issue (ADR-0039). Absent on documents issued before: no code. */
  readonly scanToPay?: boolean | undefined;
  /** The layout the page was drawn with and the logo of that day (ADR-0050), frozen at the first issue. Absent on documents issued before layouts: they are drawn the way they always were. */
  readonly layout?: import('./layouts.js').FrozenLayout | undefined;
  /** The title printed on the page at this issue (ADR-0068). Absent: none was printed. */
  readonly title?: string | undefined;
  /** The page carries the closing text of the document. Absent: it has none, or it was issued when MARIE did not print it yet (until 2026-12-30, ADR-0050). */
  readonly closingText?: boolean | undefined;
  /** Advance and final invoices: what the page was fed beyond an ordinary invoice, as frozen at the issue (ADR-0023). Absent on every other document. */
  readonly advanceFinal?: import('@marie/einvoice').PrintableAdvanceFinal | undefined;
}

export interface DocumentRecord {
  readonly id: string;
  readonly type: DocumentType;
  readonly status: DocumentStatus;
  readonly number: string | null;
  /** Who issued it. An imported document has no snapshot of the seller, the buyer or the tax profile: MARIE did not print it. */
  readonly origin: DocumentOrigin;
  readonly kind: DocumentKind;
  /** Advance invoices only: what the document says about the time of supply; null while nothing is said (a draft) and on every other document, an imported advance invoice included. */
  readonly expectedSupply: ExpectedSupply | null;
  /** Final invoices: the advance invoices the draft names (the list at the last issue once issued); empty on every other document. */
  readonly advanceInvoiceIds: readonly string[];
  /** Advance invoices: the issued final invoice that names it and so settles it; null otherwise (also after that final invoice was cancelled). */
  readonly settledBy: { readonly documentId: string; readonly number: string | null } | null;
  /** Final invoices and regular invoices that deduct: what was deducted when it was issued, per advance invoice and rate; empty before the issue and on every other document. */
  readonly deductions: readonly DocumentDeduction[];
  /** Regular invoices (ADR-0047, section 6): the advance invoices a draft or reopened invoice deducts, each with the gross amount to take (absent: all that is left), sorted by advance invoice id. Empty on every other document; after the issue it holds what was deducted. */
  readonly advanceDeductions: readonly AdvanceDeductionInput[];
  /** Advance invoices: what issued, not cancelled invoices (regular and final) have deducted from it, per invoice, tax code and rate. Empty on every other document. */
  readonly deductedBy: readonly DeductedByRow[];
  /** Null only for an imported invoice whose contact is not known (then `buyerAddress` is all there is). */
  readonly contactId: string | null;
  /** The contact person (ADR-0071), an entry of `contactId`; absent or null: none. */
  readonly contactPersonId?: string | null | undefined;
  /** The reference the customer wants on the document (BT-10); invoices only. */
  readonly buyerReference?: string | null | undefined;
  /** Imported documents only: the address of the buyer as it was printed on the invoice of the other system, lines separated by a line feed. */
  readonly buyerAddress: string | null;
  readonly issueDate: IsoDate;
  readonly serviceFrom: IsoDate;
  readonly serviceTo: IsoDate;
  readonly dueDate: IsoDate | null;
  /** Estimates only: the last day the estimate holds; null for no limit and for every other type. */
  readonly validUntil: IsoDate | null;
  readonly currency: string;
  readonly language: Language;
  readonly priceMode: PriceMode;
  readonly headerText: string | null;
  readonly footerText: string | null;
  readonly paymentTerms: string | null;
  /** The title (ADR-0068): one line to find the document by, changeable in every state; null without one. */
  readonly title: string | null;
  /** The discount on the whole document (ADR-0037): a percentage in basis points or an amount in minor units in the price mode, one of them or neither; `discountNet` is what it comes to, net. */
  readonly discountBp: number | null;
  readonly discountAmount: number | null;
  readonly discountNet: number;
  /** The draft's own choice of the payment code (ADR-0039): null follows the organization's setting. */
  readonly scanToPay: boolean | null;
  /** The draft's choice of layout (ADR-0050 slice 5): null follows the standard (a reopened document: the layout of its snapshot), `marie_standard` or the id of a layout. */
  readonly layoutRef: string | null;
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
  /** The current revision: 0 for a draft, 1 once issued, +1 for every re-issue. */
  readonly revision: number;
  readonly createdAt: string;
  readonly createdBy: ActorRef;
}

/** The first time a file of a revision was read in a way that takes it out of MARIE. */
export interface LeftMarie {
  readonly at: string;
  /** `download`, `export`, `send` or `agent`. */
  readonly kind: string;
}

/** One version of an issued invoice. Revisions are write-once; only the supersession mark is added, once. */
export interface RevisionRecord {
  readonly revision: number;
  readonly number: string;
  readonly issueDate: IsoDate;
  readonly grossTotal: number;
  readonly pdfFileId: string;
  readonly structuredFileId: string | null;
  readonly contentHash: string;
  readonly issuedAt: string;
  readonly issuedBy: ActorRef;
  readonly isCurrent: boolean;
  readonly supersededAt: string | null;
  readonly supersededBy: ActorRef | null;
  readonly supersededByRevision: number | null;
  readonly supersedeReason: string | null;
  /** The policy in force when the revision was reopened. */
  readonly supersedePolicy: InvoicePolicy | null;
  /** For the current revision: live from the access log. For a superseded one: as it was when it was reopened. */
  readonly leftMarie: LeftMarie | null;
}

/** One reopening of an issued invoice, from the decision to its end. */
export interface ReopenEpisode {
  readonly id: string;
  readonly documentId: string;
  /** The revision that was reopened. */
  readonly revision: number;
  readonly reopenedAt: string;
  readonly reopenedBy: ActorRef;
  readonly reason: string | null;
  readonly policy: InvoicePolicy;
  readonly leftMarie: LeftMarie | null;
  readonly state: 'open' | 'cancelled' | 'reissued';
  readonly closedAt: string | null;
  readonly closedBy: ActorRef | null;
}

/** One audited event of a document: who did what, when, and the few facts the screens show with it. */
export interface DocumentEvent {
  readonly seq: number;
  readonly occurredAt: string;
  readonly command: string;
  readonly channel: string;
  readonly actor: { readonly type: string; readonly id: string; readonly name: string | null };
  readonly confirmedByUserId: string | null;
  /** The revision the event produced or concerned, where it has one. */
  readonly revision: number | null;
  readonly reason: string | null;
  readonly policy: string | null;
}

export interface PolicyChange {
  readonly policy: InvoicePolicy;
  readonly previousPolicy: InvoicePolicy;
  readonly changedAt: string;
  readonly changedBy: ActorRef;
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
  /** The bank account the money went to; null: the account with the system role `bank` (or the role is `cash`). */
  readonly bankAccountId: string | null;
  /** `draft` while the entry is a draft, `posted` once it is, `reversed` after its reversal. Only posted payments count as paid. */
  readonly state: PaymentState;
  readonly allocation: readonly PaymentAllocationLine[];
  readonly createdAt: string;
}

/** What a final invoice takes off: what was received on one advance invoice at one tax rate, frozen when the final invoice was issued. */
export interface DocumentDeduction {
  readonly advanceDocumentId: string;
  readonly advanceNumber: string | null;
  readonly advanceIssueDate: IsoDate;
  readonly taxCodeKey: string;
  readonly rateBp: number;
  readonly net: number;
  readonly tax: number;
  /** The share of each line of the final invoice (only lines with a share), frozen with the issue. */
  readonly allocation: readonly DeductionAllocationLine[];
}

/** One advance invoice a regular invoice deducts, with the gross amount to take; no amount means all that is left. */
export interface AdvanceDeductionInput {
  readonly advanceInvoiceId: string;
  readonly amount?: number | undefined;
}

/** What an issued, not cancelled invoice has deducted from an advance invoice at one tax code and rate. */
export interface DeductedByRow {
  readonly documentId: string;
  readonly number: string | null;
  readonly taxCodeKey: string;
  readonly rateBp: number;
  readonly net: number;
  readonly tax: number;
}

export interface DeductionAllocationLine {
  readonly position: number;
  readonly net: number;
  readonly tax: number;
}

export type NewDeduction = Omit<DocumentDeduction, 'advanceNumber' | 'advanceIssueDate'>;

/**
 * What issuing a final invoice, or a regular invoice that deducts, writes besides the document: the link to each advance invoice it names and the deductions.
 * A final invoice links with `final_for`, a regular one with `deducts_from` (and the advance invoice stays what it is); a regular one also freezes what it deducted
 * as `advanceDeductions` of the document (an amount for each advance invoice).
 */
export interface FinalFreeze {
  readonly advanceIds: readonly string[];
  readonly deductions: readonly NewDeduction[];
  readonly relation?: 'final_for' | 'deducts_from' | undefined;
  readonly advanceDeductions?: readonly AdvanceDeductionInput[] | undefined;
}

export type DocumentRelation = 'cancels' | 'converted_to' | 'corrects' | 'deposit_for' | 'final_for' | 'deducts_from';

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
  /** Absent in a patch: unchanged. */
  readonly contactPersonId?: string | null | undefined;
  /** Absent in a patch: unchanged. */
  readonly buyerReference?: string | null | undefined;
  readonly issueDate: IsoDate;
  readonly serviceFrom: IsoDate;
  readonly serviceTo: IsoDate;
  readonly dueDate: IsoDate | null;
  /** Estimates only; null otherwise. */
  readonly validUntil: IsoDate | null;
  readonly currency: string;
  readonly language: Language;
  readonly priceMode: PriceMode;
  readonly headerText: string | null;
  readonly footerText: string | null;
  readonly paymentTerms: string | null;
  readonly totals: DocumentTotals;
  /** The discount on the whole document (ADR-0037); `null`: none. Absent in a patch: unchanged. What it comes to is `totals.discountNet`. */
  readonly discount?: DocumentDiscountInput | null | undefined;
  readonly lines: readonly NewDocumentLine[];
  /** Invoices: `regular` unless chosen otherwise; every other type: `regular`. */
  readonly kind: DocumentKind;
  readonly expectedSupply: ExpectedSupply | null;
  readonly advanceInvoiceIds: readonly string[];
  /** Regular invoices: the advance invoices to deduct, with an optional amount each (ADR-0047, section 6). Absent: none. */
  readonly advanceDeductions?: readonly AdvanceDeductionInput[] | undefined;
  /** The draft's choice of the payment code (ADR-0039); `null`: follow the organization's setting. Absent in a patch: unchanged. */
  readonly scanToPay?: boolean | null | undefined;
  /** The draft's choice of layout (ADR-0050 slice 5): `null` follows the standard. Absent in a patch: unchanged; absent in a new draft: `null`. */
  readonly layoutRef?: string | null | undefined;
  /** The title (ADR-0068). Absent in a patch: unchanged; absent in a new draft: none. */
  readonly title?: string | null | undefined;
}

export type DraftPatch = Omit<NewDraft, 'type' | 'lines'> & { readonly lines?: readonly NewDocumentLine[] | undefined };

export interface DocumentFilter {
  readonly status?: DocumentStatus | undefined;
  readonly type?: DocumentType | undefined;
  readonly kind?: DocumentKind | undefined;
  /** Any of these statuses (used with or instead of `status`: both must match). */
  readonly statuses?: readonly DocumentStatus[] | undefined;
  /** Any of these types (used with or instead of `type`: both must match). */
  readonly types?: readonly DocumentType[] | undefined;
  /** Only issued estimates whose validity ended before this day. */
  readonly expiredOn?: IsoDate | undefined;
  readonly contactId?: string | undefined;
  /** Only unpaid or partly paid documents whose due date is before this day. */
  readonly overdueOn?: IsoDate | undefined;
  /** Date range, both inclusive, on the day `dateField` names (default: the issue date). */
  readonly from?: IsoDate | undefined;
  readonly to?: IsoDate | undefined;
  /**
   * Which date `from`, `to` and the order use (ADR-0053): `issue` (default), `supply` (the end of the supply period) or `payment` (the date of the posted
   * payments: with a period the document shows when one falls in it and sorts by the latest inside it; without a period it sorts by its latest payment
   * and an unpaid document has no date and comes first).
   */
  readonly dateField?: 'issue' | 'payment' | 'supply' | undefined;
  /** Gross total without sign, in minor units of the document's own currency, both inclusive. */
  readonly amountFrom?: number | undefined;
  readonly amountTo?: number | undefined;
  /** Words separated by blanks; every word must be found, case-insensitively, in the number, the contact name or the description of any line. */
  readonly search?: string | undefined;
  /** Only these documents (at most 500; the filter "with an open inquiry"). */
  readonly ids?: readonly string[] | undefined;
  readonly limit: number;
  /** Keyset cursor: only documents after this one in the order of `sort` and `order`. An unknown id gives an empty page. */
  readonly afterId?: string | undefined;
  /**
   * Default `date` (the date of `dateField`), `newest` (descending; documents without a date first). `oldest` is ascending. In every other order, also date
   * ascending, a document without the value comes last and ties go by id in the direction of the order. `number` sorts naturally, `name` is the contact name
   * a row shows, `due` the due date, `validUntil` of an estimate, `amount` the signed gross total, `open` the open amount (none for a draft, a paid, a
   * settled and a cancelled document).
   */
  readonly sort?: 'date' | 'number' | 'name' | 'due' | 'validUntil' | 'amount' | 'open' | undefined;
  readonly order?: 'oldest' | 'newest' | undefined;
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
  /** The number taken from the sequence; `null` when a reopened invoice is issued again (its number never changes). */
  readonly allocation: AllocatedNumber | null;
  readonly organization: OrganizationSnapshot;
  readonly contact: ContactSnapshot;
  readonly taxProfile: TaxProfileSnapshot;
  readonly legalNotes: readonly LegalNoteSnapshot[];
  readonly rendering: RenderingSummary;
  readonly acknowledgedWarnings: readonly string[];
  /** The rendered artefact, stored write-once with source `generated`. */
  readonly pdf: NewStoredFile;
  /** A final invoice: the links to the advance invoices it settles and the deductions, written with the issue (and taken anew when a reopened one is issued again). */
  readonly final?: FinalFreeze | undefined;
}

/**
 * An invoice, or a cancellation document, issued in another system, as it comes in: its own number, its own file, no snapshot taken by MARIE.
 * A cancellation is linked to its invoice afterwards (`linkCancellation`) in the same unit of work.
 */
export interface ImportedInvoiceInput {
  readonly type: 'invoice' | 'cancellation' | 'estimate';
  /** Invoices only: `advance` for an invoice the other system issued as an advance invoice. */
  readonly kind: 'regular' | 'advance';
  readonly number: string;
  readonly contactId: string | null;
  readonly buyerAddress: string | null;
  readonly issueDate: IsoDate;
  readonly serviceFrom: IsoDate;
  readonly serviceTo: IsoDate;
  readonly dueDate: IsoDate | null;
  readonly currency: string;
  readonly language: Language;
  readonly headerText: string | null;
  readonly footerText: string | null;
  readonly totals: DocumentTotals;
  /** The discount on the whole document (ADR-0037), when the other system had one. */
  readonly discount?: DocumentDiscountInput | null | undefined;
  readonly lines: readonly NewDocumentLine[];
  /** The original file of the other system, stored write-once; none if the export had none. */
  readonly pdf: NewStoredFile | null;
  /** The title the other system had (ADR-0068). */
  readonly title?: string | null | undefined;
}

/** An invoice that has this number, for the check of a number before it is imported. */
export interface InvoiceNumberHit {
  readonly id: string;
  readonly number: string;
  readonly origin: DocumentOrigin;
}

export interface NewPayment {
  readonly documentId: string;
  readonly journalEntryId: string;
  readonly paymentDate: IsoDate;
  readonly amount: number;
  readonly role: 'bank' | 'cash';
  /** Only with the role `bank`. */
  readonly bankAccountId: string | null;
  readonly allocation: readonly PaymentAllocationLine[];
}

/** What is still owed on the issued and partly paid invoices of one currency, as of a day. */
export interface OpenInvoiceTotals {
  readonly currency: string;
  readonly openCount: number;
  /** Gross total less the posted payments, summed. */
  readonly openAmount: number;
  /** Of these, the ones whose due date is before the day. */
  readonly overdueCount: number;
  readonly overdueAmount: number;
}

/** The turnover of one month by tax code and income account, as the issued documents state it (ADR-0051, slice 4). */
export interface DocumentTurnoverRow {
  readonly year: number;
  readonly month: number;
  readonly accountId: string;
  readonly taxCodeKey: string;
  readonly net: number;
  readonly gross: number;
}

export interface DocumentTurnover {
  readonly rows: readonly DocumentTurnoverRow[];
  /** Counted documents in another currency than the one asked for; they are not in `rows`. */
  readonly foreignCurrencyDocuments: number;
}

/**
 * One tax code of one issued document, as the recapitulative statement needs it (ADR-0051 slice 5): the document's dates, the customer's VAT ID
 * (the snapshot of the issue, else the contact's current one) and the cancellation document that cancelled it, if any.
 */
export interface RecapitulativeDocumentRow {
  readonly documentId: string;
  readonly number: string | null;
  readonly type: 'invoice' | 'credit_note';
  readonly kind: DocumentKind;
  /** `cancelled` for an invoice that a cancellation document cancelled. */
  readonly status: DocumentStatus;
  readonly issueDate: IsoDate;
  /** The last service day. */
  readonly serviceTo: IsoDate;
  readonly currency: string;
  readonly taxCodeKey: string;
  /** Net of the lines with this tax code, after the discount on the whole document, less the share that deductions of advance invoices hold (as `turnoverByMonth`). */
  readonly net: number;
  readonly vatId: string | null;
  readonly customerName: string | null;
  /** The issued cancellation document of an invoice; null for a document that is not cancelled. */
  readonly cancelledBy: { readonly documentId: string; readonly number: string | null; readonly issueDate: IsoDate } | null;
}

export interface DocumentRepository {
  createDraft(input: NewDraft): Promise<DocumentDetail>;
  /** Replaces the header fields (and the lines, when given) of a draft. */
  updateDraft(id: string, patch: DraftPatch): Promise<DocumentDetail>;
  /** Deletes a draft, and the conversion link that points at it. An issued document can never be deleted. */
  discardDraft(id: string): Promise<void>;
  get(id: string, options?: { readonly forUpdate?: boolean }): Promise<DocumentDetail | undefined>;
  /**
   * Per currency: the issued and partly paid invoices (not estimates, cancellations or reopened invoices) with what is still
   * open on them, and how many of those are overdue on `on` (due date before it). One aggregate query.
   */
  openTotals(on: IsoDate): Promise<readonly OpenInvoiceTotals[]>;
  /**
   * The turnover of the issued invoices (and credit notes) by month of the supply, per tax code and income account, in `currency`: the last service day (an advance
   * invoice: the issue date). Not drafts, no estimates; a cancelled invoice and its cancellation document count for nothing. A final invoice, or a regular one that
   * deducts, counts what it adds: its lines less the share the deductions of advance invoices hold. Amounts are the lines' net and gross (after the discount on the
   * whole document). One aggregate query.
   */
  turnoverByMonth(range: { readonly from: IsoDate; readonly to: IsoDate }, currency: string): Promise<DocumentTurnover>;
  /**
   * The issued invoices and credit notes (not drafts; cancelled invoices included, with their cancellation document) that have a line with one of `taxCodes`
   * and whose issue date or last service day lies in the range, or whose cancellation document was issued in it: one row per document and tax code, any currency.
   * One aggregate query.
   */
  recapitulativeRows(input: { readonly taxCodes: readonly string[]; readonly from: IsoDate; readonly to: IsoDate }): Promise<readonly RecapitulativeDocumentRow[]>;
  list(filter: DocumentFilter): Promise<readonly DocumentSummary[]>;
  /**
   * Sets or removes (null) the title of a document in any state (ADR-0068). With `onlyIfNone` nothing is written when the document has a title or had
   * one removed. Returns whether it was written.
   */
  setTitle(documentId: string, title: string | null, options?: { readonly onlyIfNone?: boolean }): Promise<boolean>;
  /** The notes of invoices (ADR-0075). */
  readonly notes: RecordNotes;
  /** Those of `ids` that have a title or had one removed: the import leaves them alone. */
  titledIds(ids: readonly string[]): Promise<ReadonlySet<string>>;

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
  /**
   * Makes an issued invoice or cancellation document of origin `import` in one step: the number as given (nothing is taken from a sequence), the lines, the file,
   * no snapshots. The caller writes the external reference in the same unit of work (the database refuses to commit without it).
   */
  importIssued(input: ImportedInvoiceInput): Promise<DocumentDetail>;
  /** The invoices (not cancellations) that carry one of these numbers. */
  invoicesByNumber(numbers: readonly string[]): Promise<readonly InvoiceNumberHit[]>;
  /** The cancellation documents, of whatever origin, that carry one of these numbers. */
  cancellationsByNumber(numbers: readonly string[]): Promise<readonly InvoiceNumberHit[]>;
  /** The estimates, of whatever origin, that carry one of these numbers. */
  estimatesByNumber(numbers: readonly string[]): Promise<readonly InvoiceNumberHit[]>;
  // --- policy, revisions, reopening (ADR-0019) ---
  currentPolicy(): Promise<InvoicePolicy>;
  /** Records the change with the policy it replaces. */
  setPolicy(policy: InvoicePolicy): Promise<PolicyChange>;
  policyHistory(limit: number): Promise<readonly PolicyChange[]>;
  /**
   * The audited events that concern one document (created, issued, reopened, re-issued, payments, cancelled, and the edits made
   * while it was reopened), newest first, keyset-paged by `beforeSeq`. Reads are not in the audit log (see the file access log).
   */
  history(documentId: string, options: { readonly limit: number; readonly beforeSeq?: number | undefined }): Promise<readonly DocumentEvent[]>;
  /** Every revision of a document, oldest first; the left-MARIE state of the current one comes live from the access log. */
  revisions(documentId: string): Promise<readonly RevisionRecord[]>;
  /** Every reopen episode of a document, oldest first. */
  episodes(documentId: string): Promise<readonly ReopenEpisode[]>;
  /**
   * Reopens the current revision of an issued invoice: records the episode (the database fills in the policy in force and
   * whether the revision left MARIE, and refuses what the policy forbids) and moves the document to `reopened`.
   */
  reopen(documentId: string, input: { readonly reason: string | null }): Promise<ReopenEpisode>;
  /** Puts a reopened invoice back as the revision it was reopened from, unchanged; no new revision. */
  cancelReopen(documentId: string): Promise<DocumentDetail>;
  /** Links an issued cancellation to the invoice it cancels, which becomes `cancelled`. */
  linkCancellation(cancellationId: string, invoiceId: string): Promise<void>;
  /** Switches an issued estimate among issued, accepted and declined; nothing else on it changes. */
  setEstimateStatus(estimateId: string, status: 'issued' | 'accepted' | 'declined'): Promise<DocumentDetail>;
  /** Links an issued or accepted estimate to the invoice draft made from it (`converted_to`). The link goes when the draft is discarded. */
  linkConversion(estimateId: string, invoiceDraftId: string): Promise<void>;

  addPayment(input: NewPayment): Promise<DocumentPayment>;
  /** True when the header and the lines of a reopened invoice are exactly those of the revision it was reopened from. */
  sameAsCurrentRevision(documentId: string): Promise<boolean>;
  /** The file of an issued document (its PDF; of a given revision when `revision` is given), with the key the store needs. */
  getFile(documentId: string, revision?: number): Promise<{ readonly id: string; readonly sha256: string; readonly size: number; readonly mimeType: string; readonly originalName: string; readonly storageKey: string } | undefined>;
  /** Whether a draft or an issued document (any revision) names this contact person. */
  contactPersonInUse(personId: string): Promise<boolean>;
  /** True if a draft or issued document uses the contact (an archived contact keeps its documents). */
  contactInUse(contactId: string): Promise<boolean>;
  /** Records an e-mail sent with the document (append-only; the database stamps the time and the actor). */
  addDelivery(input: NewDocumentDelivery): Promise<DocumentDeliveryRecord>;
  /** The e-mails sent with a document, newest first. */
  deliveries(documentId: string): Promise<readonly DocumentDeliveryRecord[]>;
}

export const ORGANIZATION_PROFILE_STORE = storeKey<OrganizationProfileRepository>('organization-profile');
export const CONTACT_STORE = storeKey<ContactRepository>('contact');
export const ITEM_STORE = storeKey<ItemRepository>('item');
export const DOCUMENT_STORE = storeKey<DocumentRepository>('document');

/** For the country rules: what a snapshot says about the lines' categories. */
export type LineCategory = TaxCategory;

export interface RenderInput {
  /** What the page shows. */
  readonly printable: import('@marie/einvoice').PrintableInvoice;
  /** The EN 16931 model, when the document can be written as one. */
  readonly en16931?: import('@marie/einvoice').Invoice | undefined;
  readonly createdAt: Date;
  /** The company logo (a PNG or JPEG), when the profile in force has one. */
  readonly logo?: { readonly bytes: Uint8Array; readonly mimeType: string } | undefined;
  /** The letter paper of the layout (ADR-0050 slice 6): a full-page background image of the first page; it replaces logo, contact block and footer. */
  readonly letterPaper?: { readonly bytes: Uint8Array; readonly mimeType: string } | undefined;
  /** The own image of the pages after the first (layout `letterPaper.followingPages` `own`). */
  readonly letterPaperFollowing?: { readonly bytes: Uint8Array; readonly mimeType: string } | undefined;
  /** The image files of the layout's image extras (ADR-0050 slice 6), by the extra's id. */
  readonly extraImages?: Readonly<Record<string, { readonly bytes: Uint8Array; readonly mimeType: string }>> | undefined;
  /** The layout to draw with (ADR-0050). Absent: the page as it was drawn before layouts. */
  readonly layout?: import('@marie/einvoice').DocumentLayout | undefined;
  /** The files of the own fonts the layout names (`own:<id>`), as bytes (ADR-0050 slice 6); the renderer reads no storage. */
  readonly ownFonts?: import('@marie/einvoice').OwnFontFiles | undefined;
  /** Receives where each element was drawn (layout.preview); the bytes do not change. */
  readonly report?: import('@marie/einvoice').LayoutFrameReport | undefined;
}

/** Turns a snapshot into a PDF (with the XML embedded when given). The composition root supplies the real one. */
export interface InvoiceRenderer {
  render(input: RenderInput): Promise<Uint8Array>;
  /**
   * The same page as a draw list instead of a PDF (the fast preview of the layout editor, `layout.preview` with `output: drawing`): the layout code is the one of `render`.
   * Optional: a renderer that only makes PDFs (a test spy) leaves it out, and that preview is then refused.
   */
  draw?(input: RenderInput & { readonly knownImages?: readonly string[] }): Promise<import('@marie/einvoice').Drawing>;
}

export type { InvoiceNote };
