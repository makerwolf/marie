/**
 * What the receipt commands need from persistence. The database package
 * implements these interfaces inside a transaction; `memory.ts` implements
 * them for fast tests. Amounts are integer minor units.
 */
import type { RecordNotes } from '@marie/core';
import type { DuplicateCandidate, DuplicateSubject } from './duplicates.js';
import { DomainError, storeKey } from '@marie/core';
import type { AssetChoice } from '@marie/ledger';
import type { SupplierHistoryReceipt, SupplierKey } from './supplier-history.js';

export const RECEIPT_STATUSES = ['inbox', 'needs_review', 'ready', 'booked', 'duplicate', 'rejected', 'imported'] as const;
export type ReceiptStatus = (typeof RECEIPT_STATUSES)[number];

export const RECEIPT_KINDS = ['invoice', 'till_receipt', 'credit_note', 'other', 'self_billing'] as const;
export type ReceiptKind = (typeof RECEIPT_KINDS)[number];

/** What the document is about (ADR-0045): money paid out (`expense`, every receipt before) or money received (`income`). */
export const RECEIPT_DIRECTIONS = ['expense', 'income'] as const;
export type ReceiptDirection = (typeof RECEIPT_DIRECTIONS)[number];

/**
 * The kinds each direction offers. `self_billing` is the credit note an income receipt can be (a customer's credit note in place of an
 * invoice; ADR-0045 section 4): booked with the sign of income, unlike `credit_note`, which corrects an expense.
 */
export const KINDS_BY_DIRECTION: Readonly<Record<ReceiptDirection, readonly ReceiptKind[]>> = {
  expense: ['invoice', 'till_receipt', 'credit_note', 'other'],
  income: ['self_billing', 'other'],
};

export function kindFitsDirection(direction: ReceiptDirection, kind: ReceiptKind): boolean {
  return KINDS_BY_DIRECTION[direction].includes(kind);
}

/** The default kind of a receipt captured in this direction. */
export function defaultKindOf(direction: ReceiptDirection): ReceiptKind {
  return direction === 'income' ? 'other' : 'invoice';
}

export const FILE_SOURCES = ['upload', 'mail', 'camera', 'watched_folder', 'mcp', 'generated', 'import'] as const;
export type FileSource = (typeof FILE_SOURCES)[number];

export interface ActorRef {
  readonly type: string;
  readonly id: string;
}

/** A stored file (`file` table). Write-once; only `retainUntil` moves, and only later. */
export interface FileRecord {
  readonly id: string;
  readonly sha256: string;
  readonly size: number;
  readonly mimeType: string;
  readonly originalName: string;
  /** Where the store keeps the bytes. Internal: never part of a command output. */
  readonly storageKey: string;
  readonly source: FileSource;
  readonly retainUntil: string;
  readonly createdAt: string;
  readonly createdBy: ActorRef;
}

/** What a file is for on its receipt (ADR-0065): a `page` is part of the document and is read with the others, an `attachment` is only kept. */
export const RECEIPT_FILE_ROLES = ['page', 'attachment'] as const;
export type ReceiptFileRole = (typeof RECEIPT_FILE_ROLES)[number];

/** The most files a receipt holds (ADR-0065). */
export const MAX_RECEIPT_FILES = 20;

/** A stored file as one receipt holds it: its role, and when it came after the booking (`addedLate`, set by the database, with the time in `addedAt`; null for a file stored before 0107). */
export interface ReceiptFileRecord extends FileRecord {
  readonly role: ReceiptFileRole;
  readonly addedLate: boolean;
  readonly addedAt: string | null;
  /** The pages of the file that belong to this receipt (1-based, inclusive, a PDF only; ADR-0066); both null: the whole file. */
  readonly pageFrom: number | null;
  readonly pageTo: number | null;
}

/** A range of pages of a file, 1-based and inclusive (ADR-0066). */
export interface PageRange {
  readonly pageFrom: number;
  readonly pageTo: number;
}

export interface PaymentHints {
  readonly iban?: string | undefined;
  readonly reference?: string | undefined;
  /** The document says it was paid already (card, cash). */
  readonly alreadyPaid?: boolean | undefined;
  readonly note?: string | undefined;
}

export interface ReceiptLineRecord {
  readonly position: number;
  readonly description: string;
  /** The category (expense account). Null until a human or agent chooses it. */
  readonly accountId: string | null;
  readonly taxCodeKey: string | null;
  /** As on the document. For a credit note, the amount credited (positive). */
  readonly net: number;
  readonly tax: number;
  /** The rate the booking applied, in basis points; null until the receipt is booked. */
  readonly rateBpSnapshot: number | null;
  /** Set: the cost of the line is capitalised as an asset when the receipt is booked (ADR-0028) instead of going to its category. */
  readonly asset: AssetChoice | null;
  /** The old system marked the position as an asset (an import): a hint only, nothing is capitalised by it. */
  readonly importedAsset: boolean;
  /** The private part of the line, in basis points (ADR-0051): 0 = all business, 10000 = all private. Applied when the receipt is booked. */
  readonly privateShareBp: number;
  /** How the share was found ("geschätzt"); null without a note. */
  readonly privateShareNote: string | null;
  /**
   * The line is not part of the document: it is the amount the payment differs from the document's gross total (positive: more was paid;
   * negative: less). Booked like any line; the sums of the document leave it out.
   */
  readonly paymentDifference: boolean;
}

/** What `receiptPaidTotal` needs of a line. */
export type DifferenceLine = Pick<ReceiptLineRecord, 'net' | 'paymentDifference'>;

/** What the payment of the receipt moves: the gross total of the document plus its payment-difference line. Null without a gross total. */
export function receiptPaidTotal(receipt: { readonly grossTotal: number | null; readonly lines: readonly DifferenceLine[] }): number | null {
  if (receipt.grossTotal === null) return null;
  return receipt.lines.reduce((total, line) => (line.paymentDifference ? total + line.net : total), receipt.grossTotal);
}

/** The lines that are part of the document: all but the payment difference. */
export function documentLines<T extends { readonly paymentDifference: boolean }>(lines: readonly T[]): T[] {
  return lines.filter((line) => !line.paymentDifference);
}

/** An entry that carries the receipt on its lines: the booking, and a reversal of it. */
export interface ReceiptEntryRef {
  readonly id: string;
  readonly entryDate: string;
  readonly status: 'draft' | 'posted';
  readonly sequenceNo: number | null;
  readonly reversesEntryId: string | null;
  /** The entry of the tax of the unpaid purchase (ADR-0070) or its reversal. */
  readonly owedTax: boolean;
}

/**
 * How a receipt in a foreign currency was converted when it was booked (ADR-0026): the rate that turned the tax base into the base
 * currency, the day it is of and where it came from, and the amount of the base currency that moved for the whole document.
 * Written with the link to the entry, cleared with it.
 */
export interface ReceiptFxSnapshot {
  /** Units of the receipt's currency for 1 unit of the base currency, decimal string. */
  readonly vatRate: string;
  readonly vatRateDate: string;
  readonly vatRateSource: 'ecb' | 'manual' | 'import';
  /** Positive minor units of the base currency. */
  readonly paidBase: number;
}

/** Where a receipt comes from: captured by a person or an agent, imported as booked from another system, or made from the template of a receipt series (ADR-0044). */
export const RECEIPT_ORIGINS = ['capture', 'import', 'series'] as const;
export type ReceiptOrigin = (typeof RECEIPT_ORIGINS)[number];

/** The receipt series a receipt belongs to (the recurring bill of another system it was made from), as a receipt names it. */
export interface ReceiptSeriesRef {
  readonly id: string;
  readonly name: string;
}

export interface ReceiptRecord {
  readonly id: string;
  readonly status: ReceiptStatus;
  /** An imported receipt has status `imported` and is frozen from the start; its entries carry it on their lines. */
  readonly origin: ReceiptOrigin;
  readonly kind: ReceiptKind;
  /** `expense`: a document about money paid out; `income`: about money received (ADR-0045). Booked as `expense_paid` or `income_received`. */
  readonly direction: ReceiptDirection;
  /** Free text until contacts exist. */
  readonly supplierName: string | null;
  readonly supplierVatId: string | null;
  readonly documentNumber: string | null;
  readonly issueDate: string | null;
  readonly serviceDateFrom: string | null;
  readonly serviceDateTo: string | null;
  readonly dueDate: string | null;
  readonly currency: string | null;
  readonly netTotal: number | null;
  readonly taxTotal: number | null;
  readonly grossTotal: number | null;
  /**
   * The tax the document states in the base currency (ADR-0045 slice 3), minor units; only for a receipt whose currency is not the base
   * currency. Booking an income receipt compares it with the tax its own conversion gives; an expense receipt ignores it.
   */
  readonly statedTaxBase: number | null;
  /** What the person says the document is, for the assigning step of the model reading (at most 200 characters); never booked, never a line text. Null: nothing said. */
  readonly extractionHint: string | null;
  readonly paymentHints: PaymentHints;
  readonly rejectedReason: string | null;
  readonly reviewedAt: string | null;
  readonly reviewedBy: ActorRef | null;
  readonly createdAt: string;
  readonly createdBy: ActorRef;
  /** The entry made by `receipt.book`: a draft while the receipt is `ready`, posted when it is `booked`. Null otherwise. */
  readonly journalEntryId: string | null;
  /** The posted entry of the tax the recipient owes, booked before the payment (ADR-0070); null otherwise. The receipt is frozen while it is set. */
  readonly owedTaxEntryId: string | null;
  /** The conversion of a foreign-currency receipt that has a booking (draft or posted); null otherwise. */
  readonly fx: ReceiptFxSnapshot | null;
  /** The series the receipt belongs to (migration 0068); null for a receipt that is none of a recurring bill. */
  readonly series: ReceiptSeriesRef | null;
  /** The period of the series the receipt was made or assigned for; null or absent for a receipt of no series or one that joined it without a period. */
  readonly seriesPeriod?: string | null;
  /** `grossTotal` plus the payment-difference line (`receiptPaidTotal`); null without a gross total. */
  readonly paidTotal: number | null;
}

/** How a series is documented (ADR-0044): one document per period, or one document for all periods (a contract, a prescription). */
export const SERIES_KINDS = ['per_period', 'standing'] as const;
export type SeriesKind = (typeof SERIES_KINDS)[number];

/**
 * The template of a recurring bill: what a receipt of each period is made from. Brought in from another system (`import`, no kind and no
 * template until a person gives them) or made in MARIE (`manual`, always with a kind, a first period and a template).
 */
export interface ReceiptSeriesRecord {
  readonly id: string;
  readonly name: string;
  readonly supplierName: string | null;
  readonly description: string | null;
  readonly intervalMonths: number;
  readonly startDate: string;
  readonly endDate: string | null;
  readonly origin: 'import' | 'manual';
  /** Null: no template yet; the series makes nothing. */
  readonly kind: SeriesKind | null;
  /** The first period the series makes receipts for; null with no kind. */
  readonly firstPeriod: string | null;
  readonly createdAt: string;
  /** How many receipts name the series. */
  readonly receiptCount: number;
  /** How many template versions the series has; none: it makes nothing. */
  readonly versionCount: number;
}

/** A receipt of a series, as the series lists it. */
export interface ReceiptSeriesReceipt {
  readonly id: string;
  readonly issueDate: string | null;
  readonly grossTotal: number | null;
  readonly currency: string | null;
  readonly status: ReceiptStatus;
  /** The period the receipt was made for; null for a receipt that joined the series (an imported one). */
  readonly seriesPeriod: string | null;
  /** Where the receipt came from (`series`: made by the series itself). */
  readonly origin: ReceiptOrigin;
  /** The receipt has a document. */
  readonly hasFile: boolean;
  /** The receipt has a booking draft or a booking (an entry is linked). */
  readonly hasEntry: boolean;
}

/** A receipt with a period of a series, as the hints read it (ADR-0044 slice 3). Any status, rejected ones too. */
export interface SeriesPeriodReceipt {
  readonly id: string;
  readonly seriesId: string;
  readonly period: string;
  readonly dueDate: string | null;
  readonly grossTotal: number | null;
  readonly currency: string | null;
  readonly status: ReceiptStatus;
  readonly hasFile: boolean;
}

export interface SeriesVersionLine {
  readonly position: number;
  readonly description: string;
  readonly accountId: string | null;
  readonly taxCodeKey: string | null;
  readonly net: number;
  readonly tax: number;
}

/** The template of a series from a date on. */
export interface ReceiptSeriesVersionRecord {
  readonly id: string;
  readonly validFrom: string;
  readonly supplierName: string | null;
  readonly supplierVatId: string | null;
  readonly currency: string;
  readonly paymentHints: PaymentHints;
  /** The due date of a receipt is its period plus this many days. */
  readonly dueDays: number;
  readonly lines: readonly SeriesVersionLine[];
  /** The document of this version (a contract, a prescription), when it has one. */
  readonly file: FileRecord | null;
  readonly createdAt: string;
  readonly createdBy: ActorRef;
  /** How many receipts were made from this version. */
  readonly receiptCount: number;
}

export interface ReceiptSeriesDetail extends ReceiptSeriesRecord {
  /** The document of the template of an imported series (a contract), when it has one. */
  readonly file: FileRecord | null;
  /** Oldest valid-from first. */
  readonly versions: readonly ReceiptSeriesVersionRecord[];
  /** Oldest issue date first. */
  readonly receipts: readonly ReceiptSeriesReceipt[];
}

/** A series as another system had it. */
export interface NewImportedSeries {
  readonly name: string;
  readonly supplierName: string | null;
  readonly description: string | null;
  readonly intervalMonths: number;
  readonly startDate: string;
  readonly endDate: string | null;
  /** The document of the template; absent when the source had none (or the same bytes belong to another record already). */
  readonly file?: NewFileRecord | undefined;
  /** Kind and first period, when the series comes in running (both or none; its first template version follows with `addSeriesVersion` in the same unit of work). */
  readonly kind?: SeriesKind | undefined;
  readonly firstPeriod?: string | undefined;
}

/** A series made in MARIE; its first version follows with `addSeriesVersion` in the same unit of work. */
export interface NewSeries {
  readonly name: string;
  readonly description: string | null;
  readonly supplierName: string | null;
  readonly kind: SeriesKind;
  readonly intervalMonths: number;
  readonly startDate: string;
  readonly firstPeriod: string;
  readonly endDate: string | null;
}

export interface SeriesPatch {
  readonly name?: string | undefined;
  readonly description?: string | null | undefined;
  readonly supplierName?: string | null | undefined;
  readonly endDate?: string | null | undefined;
  readonly kind?: SeriesKind | undefined;
  readonly firstPeriod?: string | undefined;
}

export interface NewSeriesVersion {
  readonly validFrom: string;
  readonly supplierName: string | null;
  readonly supplierVatId: string | null;
  readonly currency: string;
  readonly paymentHints: PaymentHints;
  readonly dueDays: number;
  readonly lines: readonly Omit<SeriesVersionLine, 'position'>[];
  readonly file?: NewFileRecord | undefined;
}

/** What a receipt of a period is made of (the values of the version of that period). */
export interface NewSeriesReceipt {
  readonly seriesId: string;
  readonly versionId: string;
  readonly period: string;
  readonly supplierName: string | null;
  readonly supplierVatId: string | null;
  readonly currency: string;
  readonly paymentHints: PaymentHints;
  readonly issueDate: string;
  readonly dueDate: string;
  readonly netTotal: number;
  readonly taxTotal: number;
  readonly grossTotal: number;
  readonly lines: readonly Omit<SeriesVersionLine, 'position'>[];
}

/** The fields of a receipt a run can propose (ADR-0030 section 5). Named as the receipt names them, not as an extractor does. */
export const EXTRACTION_FIELD_NAMES = [
  'kind',
  'supplierName',
  'supplierVatId',
  'documentNumber',
  'issueDate',
  'servicePeriod',
  'dueDate',
  'currency',
  'netTotal',
  'taxTotal',
  'grossTotal',
  'iban',
  'paymentReference',
  'lines',
  'lineCategories',
  'lineTaxCodes',
] as const;
export type ExtractionFieldName = (typeof EXTRACTION_FIELD_NAMES)[number];

/** What a model run did: its values went into the receipt, were kept apart because the receipt had changed meanwhile, or the run failed. */
export const EXTRACTION_OUTCOMES = ['applied', 'not_applied', 'failed'] as const;
export type ExtractionOutcome = (typeof EXTRACTION_OUTCOMES)[number];

/** One value a model run proposed, as stored. The value is document content: only the receipt layer reads it, no output carries it. */
export interface StoredExtractionField {
  readonly name: ExtractionFieldName;
  readonly value: unknown;
  /** A rule value from 0 to 1 (not a probability), or null when the extractor gave none. */
  readonly confidence: number | null;
  /** Codes only. */
  readonly reasons: readonly string[];
}

/** A supplier name and VAT id as an earlier receipt holds them (ADR-0060 section 5). */
export interface SupplierNameRecord {
  readonly supplierName: string;
  readonly supplierVatId: string | null;
}

export interface StructuredExtractionSummary {
  readonly method: 'structured';
  readonly syntax: 'cii' | 'ubl' | 'ebinterface';
  readonly specification: string | null;
  readonly container: 'xml' | 'pdf';
  readonly problems: readonly { readonly code: string; readonly message: string }[];
  /** The files the run read: the first file only. */
  readonly fileIds: readonly string[];
  readonly createdAt: string;
}

/** What a provider reported for one run (ADR-0063 point 6); each count null when it did not say. */
export interface RunTokens {
  readonly prompt: number | null;
  readonly cached: number | null;
  readonly completion: number | null;
  readonly reasoning: number | null;
}

export interface ModelExtractionSummary {
  readonly method: 'model';
  readonly outcome: ExtractionOutcome;
  readonly provider: string;
  readonly model: string;
  readonly modelDigest: string | null;
  /** The host that answered (a public or private OpenAI-compatible provider); null for a run before ADR-0063 and for Ollama. */
  readonly providerHost: string | null;
  /** The token counts the provider reported; null when it gave none. */
  readonly tokens: RunTokens | null;
  /** The version string of the extractor (prompt, schema, post-processing). */
  readonly pipelineVersion: string;
  readonly durationMs: number;
  readonly problems: readonly { readonly code: string; readonly message: string }[];
  readonly fields: readonly StoredExtractionField[];
  /** The files the run read, the first file first (ADR-0065). */
  readonly fileIds: readonly string[];
  readonly createdAt: string;
}

/** A run of the rules that read the text layer of a PDF (ADR-0060): no provider and no model; `pipelineVersion` is the version of the rules. */
export interface RulesExtractionSummary {
  readonly method: 'rules';
  readonly outcome: ExtractionOutcome;
  /** The version string of the rules (`TEXT_RULES_VERSION`). */
  readonly pipelineVersion: string;
  readonly durationMs: number;
  readonly problems: readonly { readonly code: string; readonly message: string }[];
  readonly fields: readonly StoredExtractionField[];
  /** The files the run read, the first file first (ADR-0065). */
  readonly fileIds: readonly string[];
  /** The documents the rules found in the file (at least two, in order), as a proposal that was not applied (ADR-0066 section 4); absent when none. */
  readonly documentRanges?: readonly PageRange[];
  readonly createdAt: string;
}

/** The summary of the latest extraction run of a receipt (ADR-0029, ADR-0030, ADR-0060). The parsed document itself is never part of it. */
export type ExtractionSummary = StructuredExtractionSummary | ModelExtractionSummary | RulesExtractionSummary;

/** A run of a model to store for a receipt that exists (ADR-0030 section 5): the run and one row per proposed field, written once. */
export interface NewModelRun {
  readonly method?: 'model';
  readonly receiptId: string;
  readonly fileId: string;
  /** The page files after the first that the run read (ADR-0065). */
  readonly furtherFileIds?: readonly string[] | undefined;
  readonly outcome: ExtractionOutcome;
  readonly provider: string;
  readonly model: string;
  readonly modelDigest: string | null;
  /** The host that answered; absent or null for Ollama. */
  readonly providerHost?: string | null;
  readonly tokens?: RunTokens | null;
  readonly pipelineVersion: string;
  readonly durationMs: number;
  readonly problems: readonly { readonly code: string; readonly message: string }[];
  readonly fields: readonly StoredExtractionField[];
}

/** A run of the rules over the text layer of a PDF (ADR-0060): the same fields as a model run, no provider and no model. */
export interface NewRulesRun {
  readonly method: 'rules';
  readonly receiptId: string;
  readonly fileId: string;
  /** The page files after the first that the run read (ADR-0065). */
  readonly furtherFileIds?: readonly string[] | undefined;
  /** What a model that was asked first and failed was billed for: the host and the token counts; counted in the usage of the month, not part of the run's summary. */
  readonly providerHost?: string | null;
  readonly tokens?: RunTokens | null;
  readonly outcome: ExtractionOutcome;
  readonly pipelineVersion: string;
  readonly durationMs: number;
  readonly problems: readonly { readonly code: string; readonly message: string }[];
  readonly fields: readonly StoredExtractionField[];
  /** At least two documents found in the file (ADR-0066 section 4): stored with the run; the run then has no fields and the outcome `not_applied`. */
  readonly documentRanges?: readonly PageRange[] | undefined;
}

/** A run to store with a new receipt: the summary fields plus the whole parsed result (JSON-serialisable). */
export interface NewExtractionRun {
  readonly method: 'structured';
  readonly syntax: 'cii' | 'ubl' | 'ebinterface';
  readonly specification: string | null;
  readonly container: 'xml' | 'pdf';
  readonly result: unknown;
  readonly problems: readonly { readonly code: string; readonly message: string }[];
}

/** Values a reader found, given to a new receipt: the header, the lines, and the status `needs_review` that follows. */
export interface ReceiptProposal {
  readonly patch: ReceiptPatch;
  readonly lines: readonly NewReceiptLine[];
}

export interface ReceiptDetail extends ReceiptRecord {
  /** In order, the original first (a page). */
  readonly files: readonly ReceiptFileRecord[];
  /** The receipt that took the files of this one (a merge, ADR-0065); only a rejected receipt has one. */
  readonly mergedIntoId: string | null;
  readonly lines: readonly ReceiptLineRecord[];
  /** Every entry whose lines carry this receipt, oldest first: the booking and its reversal. */
  readonly entries: readonly ReceiptEntryRef[];
  /** The latest extraction run; null when nothing was read from the file. */
  readonly extraction: ExtractionSummary | null;
}

/** Header fields a human or agent can set. `null` clears a field; absent leaves it. */
export interface ReceiptPatch {
  readonly kind?: ReceiptKind | undefined;
  /** Changes together with `kind` in one write (the pair is checked by the database). */
  readonly direction?: ReceiptDirection | undefined;
  readonly supplierName?: string | null | undefined;
  readonly supplierVatId?: string | null | undefined;
  readonly documentNumber?: string | null | undefined;
  readonly issueDate?: string | null | undefined;
  readonly serviceDateFrom?: string | null | undefined;
  readonly serviceDateTo?: string | null | undefined;
  readonly dueDate?: string | null | undefined;
  readonly currency?: string | null | undefined;
  readonly netTotal?: number | null | undefined;
  readonly taxTotal?: number | null | undefined;
  readonly grossTotal?: number | null | undefined;
  readonly statedTaxBase?: number | null | undefined;
  readonly extractionHint?: string | null | undefined;
  readonly paymentHints?: PaymentHints | undefined;
}

export interface NewReceiptLine {
  readonly description: string;
  readonly accountId: string | null;
  readonly taxCodeKey: string | null;
  readonly net: number;
  readonly tax: number;
  readonly asset: AssetChoice | null;
  /** Default 0. Expense receipts only. */
  readonly privateShareBp?: number | undefined;
  readonly privateShareNote?: string | null | undefined;
  /** Default false: see `ReceiptLineRecord.paymentDifference`. */
  readonly paymentDifference?: boolean | undefined;
}

export interface NewFileRecord {
  readonly sha256: string;
  readonly size: number;
  readonly mimeType: string;
  readonly originalName: string;
  readonly storageKey: string;
  readonly source: FileSource;
  readonly retainUntil: string;
}

/** A receipt as another system booked it. Everything is given at once; nothing of it changes afterwards. */
export interface NewImportedReceipt {
  readonly kind: ReceiptKind;
  /** Default `expense`. A revenue voucher of a closed year is `income` (ADR-0045 slice 1). */
  readonly direction?: ReceiptDirection | undefined;
  readonly supplierName: string | null;
  readonly supplierVatId: string | null;
  readonly documentNumber: string | null;
  readonly issueDate: string | null;
  readonly dueDate: string | null;
  readonly serviceDateFrom?: string | null | undefined;
  readonly serviceDateTo?: string | null | undefined;
  readonly currency: string | null;
  readonly netTotal: number | null;
  readonly taxTotal: number | null;
  readonly grossTotal: number | null;
  readonly paymentHints: PaymentHints;
  readonly lines: readonly NewImportedReceiptLine[];
  /** The original file; absent when the source had none (or the same bytes belong to another receipt already). */
  readonly file?: NewFileRecord | undefined;
  /**
   * `true` (the default): the receipt ends as `imported`, frozen for good (a receipt of a closed year). `false`: it ends in
   * `needs_review` and is an ordinary receipt from then on (a receipt of an open year); its lines then carry a tax code and no rate snapshot.
   */
  readonly frozen?: boolean | undefined;
}

export interface NewImportedReceiptLine {
  readonly description: string;
  /** The imported account the line was booked on. */
  readonly accountId: string | null;
  readonly net: number;
  readonly tax: number;
  /** The rate of the source, in basis points. Null for a line of an ordinary receipt: the rate is recorded when it is booked. */
  readonly rateBp: number | null;
  /** Only for an ordinary receipt (`frozen: false`): the tax code of the line. */
  readonly taxCodeKey?: string | null | undefined;
  /** The old system marked the position as an asset (ADR-0028 slice 4: kept for the proposals of taken-over assets). A frozen receipt, or an ordinary imported one (`receipt.import_open`: the person sees the hint). */
  readonly importedAsset?: boolean | undefined;
}

export interface ReceiptFilter {
  readonly status?: ReceiptStatus | undefined;
  readonly direction?: ReceiptDirection | undefined;
  /** A booking draft waits: status ready and an entry that is not posted (true), or every other receipt (false). */
  readonly bookingDraft?: boolean | undefined;
  /**
   * Free text (ADR-0067 section 5): every word must occur in the supplier name, the document number or the description of a line,
   * without regard to case and accents; a word that reads as an amount (`searchAmountOf`) also matches the gross total without its sign.
   */
  readonly search?: string | undefined;
  /** Only these receipts (at most 500; the filter "with an open inquiry"). */
  readonly ids?: readonly string[] | undefined;
  readonly limit: number;
  /** Keyset cursor: only receipts after this one in the chosen order. */
  readonly afterId?: string | undefined;
  /** `oldest` (default) or `newest` first; the cursor pages in the same direction. */
  readonly order?: 'oldest' | 'newest' | undefined;
  /**
   * What the list sorts by. `date` (default): by `dateField`. `name` (supplier, folded), `number` (document number, lower case) and `amount` (signed gross
   * total, own currency): `oldest` means ascending and `newest` descending; a receipt without the value comes last in both directions, ties by id in the direction.
   */
  readonly sort?: 'date' | 'name' | 'number' | 'amount' | undefined;
  /**
   * The date the list sorts by and the period filters on (ADR-0053). Left out, the list pages by id alone (callers inside the server).
   * Ties on the date are broken by id in the same direction; a receipt without the date comes first when `newest`, last when `oldest`.
   */
  readonly dateField?: ReceiptDateField | undefined;
  /** The period, calendar days, both inclusive; needs `dateField`. A receipt without the date drops out. */
  readonly from?: string | undefined;
  readonly to?: string | undefined;
  /** Gross total without its sign, minor units, both inclusive. A receipt without a gross total drops out. */
  readonly amountFrom?: number | undefined;
  readonly amountTo?: number | undefined;
  /** Instead of the normal result: the receipts that lack the date (`date`, the period is not applied) or the amount (`amount`, the amount filter is not applied). */
  readonly missing?: 'date' | 'amount' | undefined;
}

/** `issue`: the document date; `payment`: the date of the entry the receipt is booked with; `supply`: the supply date as booking takes it. */
export type ReceiptDateField = 'issue' | 'payment' | 'supply';

/** How many receipts pass every other filter but lack the date (`withoutDate`, with a period) or the amount (`withoutAmount`, with an amount filter). */
export interface ReceiptFilterCounts {
  readonly withoutDate: number;
  readonly withoutAmount: number;
}

export type ReceiptErrorCode =
  | 'not_found'
  | 'file_not_found'
  | 'wrong_status'
  | 'frozen'
  | 'not_ready'
  | 'already_booked'
  | 'unknown_account'
  | 'inactive_account'
  | 'invalid_input'
  | 'payment_date_unknown_to_country'
  | 'file_changed'
  | 'no_provider'
  | 'extraction_address_not_allowed'
  | 'extraction_unreachable'
  | 'extraction_timeout'
  | 'extraction_provider_error'
  | 'extraction_no_vision_model'
  | 'extraction_busy'
  | 'extraction_model_unavailable'
  | 'extraction_trust_needed'
  | 'extraction_consent_needed'
  | 'extraction_token_unavailable'
  | 'extraction_not_set_up'
  | 'structured_run'
  | 'job_running'
  | 'job_only'
  | 'period_not_on_grid'
  | 'period_in_future'
  | 'no_template'
  | 'template_in_use'
  | 'series_started'
  | 'duplicate_file'
  | 'has_file'
  | 'too_many_files'
  | 'last_file'
  | 'merged_receipt'
  | 'file_pages_taken'
  | 'page_range_invalid'
  | 'page_count_unavailable'
  | 'file_ranges_apart'
  | 'period_taken'
  | 'kind_not_for_direction'
  | 'asset_on_income_receipt'
  | 'private_share_on_income'
  | 'private_share_on_asset'
  | 'payment_difference_repeated'
  | 'payment_difference_not_expense'
  | 'payment_difference_foreign_currency'
  | 'payment_difference_tax'
  | 'payment_difference_tax_code'
  | 'payment_difference_asset'
  | 'payment_difference_private_share'
  | 'payment_difference_zero'
  | 'direction_not_for_series'
  | 'replace_required'
  | 'series_receipt';

/** A business rule refused the command. The unit of work rolls back and the executor reports a `domain_error`. */
export class ReceiptError extends DomainError<ReceiptErrorCode> {
  constructor(code: ReceiptErrorCode, message: string) {
    super(code, message);
    this.name = 'ReceiptError';
  }
}

/** Transaction-scoped repository; every call is implicitly scoped to the organization of the unit of work. */
/** The turnover of income receipts for one month, by tax code and account (ADR-0051, slice 4). */
export interface IncomeReceiptTurnoverRow {
  readonly year: number;
  readonly month: number;
  /** Null for a line that has no category yet. */
  readonly accountId: string | null;
  readonly taxCodeKey: string | null;
  readonly net: number;
  readonly gross: number;
}

export interface IncomeReceiptTurnover {
  readonly rows: readonly IncomeReceiptTurnoverRow[];
  /** Income receipts in another currency than the one asked for; they are not in `rows`. */
  readonly foreignCurrencyDocuments: number;
}

/** A receipt in the inbox with the file a model could read. */
export interface WaitingReceipt {
  readonly receiptId: string;
  readonly fileId: string;
  readonly storageKey: string;
  readonly mimeType: string;
  /** The pages of the first file that belong to the receipt; null: all (ADR-0066). */
  readonly pageFrom: number | null;
  readonly pageTo: number | null;
  /** The page files after the first with a readable type, in order (ADR-0065). */
  readonly furtherPages: readonly { readonly fileId: string; readonly storageKey: string; readonly mimeType: string; readonly pageFrom: number | null; readonly pageTo: number | null }[];
}

export interface ReceiptRepository {
  /** The notes of receipts (ADR-0075). */
  readonly notes: RecordNotes;
  /** Keeps the posted entry of the tax of the unpaid purchase on a ready receipt without a booking (ADR-0070). */
  setOwedTaxEntry(id: string, entryId: string): Promise<void>;
  /** Expense receipts in needs_review or ready without any booking that have a line with one of these tax codes. */
  listOwedTaxCandidates(taxCodeKeys: readonly string[]): Promise<readonly string[]>;
  /**
   * Receipts that may be the same document as `receipt` (same document in another file): same direction, not `rejected` or `duplicate`, not the receipt itself,
   * and the document number equal (without white space and case) or issue date, gross total and currency equal. Light rows, newest first, at most
   * `DUPLICATE_CANDIDATE_LIMIT`. The pure `findDuplicates` decides the reason and drops what is no match.
   */
  duplicateCandidates(receipt: DuplicateSubject): Promise<readonly DuplicateCandidate[]>;
  /** The receipt a file with these bytes belongs to (the oldest one when several hold pages of it, ADR-0066), with that file; undefined if the bytes are new to the organization. */
  findByContent(sha256: string): Promise<ReceiptDetail | undefined>;
  /** Every receipt that holds the file with these bytes (a file with several documents is held by several), oldest first; empty if the bytes are new to the organization. */
  findAllByContent(sha256: string): Promise<readonly ReceiptDetail[]>;
  /**
   * Stores the file record, a receipt in `inbox` and the link between them, or,
   * when the bytes exist already (also when another transaction stored them an
   * instant ago), changes nothing and returns the existing receipt. With a proposal the receipt gets its values and lines and ends in
   * `needs_review`; with a run the run is stored for the file (the proposal is optional on its own: a run alone leaves the receipt in `inbox`).
   */
  createFromFile(input: {
    readonly file: NewFileRecord;
    readonly kind: ReceiptKind;
    /** Default `expense`. */
    readonly direction?: ReceiptDirection | undefined;
    readonly proposal?: ReceiptProposal | undefined;
    readonly extraction?: NewExtractionRun | undefined;
  }): Promise<{ readonly receipt: ReceiptDetail; readonly duplicate: boolean }>;
  /**
   * Stores an imported receipt: the header, the lines and (if given) the file, then marks it `imported` (or, with `frozen: false`,
   * `needs_review`), all at once.
   * When the file bytes exist already (they belong to another receipt: a file belongs to one receipt) the receipt is
   * stored without a file and `fileShared` is true. Does not create entries.
   */
  createImported(input: NewImportedReceipt): Promise<{ readonly receipt: ReceiptDetail; readonly fileShared: boolean }>;
  get(id: string): Promise<ReceiptDetail | undefined>;
  /**
   * The lines of income receipts that are ready, booked or imported (not a draft in the inbox, not rejected) by month of the supply (the last service day, else the
   * document date; a receipt without either is left out), per account and tax code, in `currency` (a receipt without a currency counts as in it). One aggregate query.
   */
  incomeTurnoverByMonth(range: { readonly from: string; readonly to: string }, currency: string): Promise<IncomeReceiptTurnover>;
  /**
   * The receipts in the inbox whose original file has one of `mimeTypes` and that have no extraction run yet (neither a structured nor a model
   * run), oldest first: what "read the receipts that wait" would read (ADR-0056). `total` counts all of them, `items` holds at most `limit`.
   */
  listWaitingForModel(mimeTypes: readonly string[], limit: number): Promise<{ readonly total: number; readonly items: readonly WaitingReceipt[] }>;
  /**
   * The earlier receipts of the same supplier that count for proposals (ADR-0057 section 4): status booked or imported, the given direction, not
   * `excludeReceiptId`; same supplier by `sameSupplier` (a cheap prefilter in the database, the exact comparison in TypeScript); the newest
   * `HISTORY_RECEIPTS` by document date, then creation, newest first, each with its lines.
   */
  supplierHistory(input: { readonly direction: ReceiptDirection; readonly excludeReceiptId: string; readonly supplier: SupplierKey }): Promise<readonly SupplierHistoryReceipt[]>;
  /** The stored parsed result of the receipt's latest extraction run when that run is `structured` (ADR-0029), else null. JSON as stored: check its shape. */
  structuredResult(receiptId: string): Promise<unknown | null>;
  /**
   * The distinct hints of the person for the reading (`extractionHint`) of the organization's receipts, grouped by exact text: most used first,
   * ties by the newest receipt (creation), then by text; at most `limit`. A hint no receipt holds any more is not listed.
   */
  extractionHints(limit: number): Promise<readonly ExtractionHintUse[]>;
  /** How many receipts are in each status (a status without receipts is absent). One aggregate query. */
  countByStatus(): Promise<Readonly<Partial<Record<ReceiptStatus, number>>>>;
  /** The ready receipts with a booking draft (part of the `ready` of `countByStatus`). */
  countBookingDrafts(): Promise<number>;
  /**
   * How many receipts were added to MARIE between two days (the day in the time zone of the organization, both inclusive; a bound that is left out is
   * open), whatever became of them, and how many of those came over from an old system.
   */
  countAdded(range: { readonly from?: string | undefined; readonly to?: string | undefined }): Promise<{ readonly total: number; readonly imported: number }>;
  /** Without lines and entries, oldest first unless the filter says otherwise. */
  list(filter: ReceiptFilter): Promise<readonly ReceiptRecord[]>;
  /** The counts that go with a period and an amount filter (`from`, `to`, `amountFrom`, `amountTo`, `dateField` of the filter; paging and `missing` are ignored). */
  countFiltered(filter: ReceiptFilter): Promise<ReceiptFilterCounts>;
  /** Changes header fields of a receipt that is not frozen (booked or with a booking draft). */
  updateHeader(id: string, patch: ReceiptPatch): Promise<void>;
  /** Replaces all lines of a receipt that is not frozen. */
  replaceLines(id: string, lines: readonly NewReceiptLine[]): Promise<void>;
  /** Review state: `reviewedBy` and `rejectedReason` are stored with the status; pass null to clear. */
  setStatus(
    id: string,
    change: { readonly status: Extract<ReceiptStatus, 'inbox' | 'needs_review' | 'ready' | 'rejected'>; readonly reviewedBy: ActorRef | null; readonly rejectedReason: string | null },
  ): Promise<void>;
  /** Records the rate each line was booked with (positions from 1), before the receipt is linked to its entry. */
  snapshotRates(id: string, rates: readonly number[]): Promise<void>;
  /**
   * Links the receipt to the draft entry `receipt.book` made, together with the conversion snapshot of a foreign-currency receipt.
   * From then on the receipt is frozen.
   */
  linkEntry(id: string, entryId: string, fx?: ReceiptFxSnapshot): Promise<void>;
  /** The file of a receipt (default: the original) with the key the store needs. */
  getFile(receiptId: string, fileId?: string): Promise<FileRecord | undefined>;
  /** A file by its own id, with a receipt it belongs to (the oldest one when several hold pages of it, ADR-0066). */
  getFileById(fileId: string): Promise<{ readonly file: FileRecord; readonly receiptId: string } | undefined>;
  /** Takes the row lock of the receipt until the end of the transaction, so that a change by a person and a write of a job do not interleave. */
  lockForUpdate(id: string): Promise<void>;
  /** Stores a run of a model or of the rules for the file of a receipt, with one row per proposed field. Never changed afterwards. */
  addModelRun(run: NewModelRun | NewRulesRun): Promise<void>;
  /**
   * The runs of a model that named a provider host (ADR-0063 point 6) created at or after `since`, and the token counts they reported (a count a provider did not report adds nothing).
   * The in-memory store holds the latest run of each receipt only.
   */
  modelUsageSince(since: Date): Promise<{ readonly runs: number; readonly prompt: number; readonly cached: number; readonly completion: number; readonly reasoning: number }>;
  /**
   * The supplier names the books know for the supplier name resolution of a rules run (ADR-0060 section 5): the names and VAT ids of the booked and imported
   * receipts of this direction (not `excludeReceiptId`), one row per pair of name and VAT id, the newest first (document date, then creation), at most `limit`.
   */
  supplierNames(input: { readonly direction: ReceiptDirection; readonly excludeReceiptId: string; readonly limit: number }): Promise<readonly SupplierNameRecord[]>;
  /** Moves `retain_until` of the receipt's files later; never earlier. */
  extendRetention(receiptId: string, retainUntil: string): Promise<void>;
  /**
   * Stores a receipt series of an import and, if given, the file of its template. A file belongs to one receipt or one series: bytes that
   * exist already stay where they are, the series has no file and `fileShared` is true.
   */
  createImportedSeries(input: NewImportedSeries): Promise<{ readonly series: ReceiptSeriesRecord; readonly fileShared: boolean }>;
  /** Stores a series made in MARIE (origin `manual`); add its first version in the same unit of work. */
  createSeries(input: NewSeries): Promise<ReceiptSeriesRecord>;
  /** Changes what a series lets change (name, description, supplier, end, kind, first period); `series_started` when kind or first period change after a receipt of a period exists. */
  updateSeries(id: string, patch: SeriesPatch): Promise<void>;
  /**
   * Adds a version of the template. A file belongs to one receipt, one series or one version: bytes that exist already stay where they are,
   * the version has no file and `fileShared` is true. `invalid_input` when the series has a version valid from the same date.
   */
  addSeriesVersion(seriesId: string, input: NewSeriesVersion): Promise<{ readonly version: ReceiptSeriesVersionRecord; readonly fileShared: boolean }>;
  /** Removes a version that no receipt names (`template_in_use` otherwise, `not_found` when the series has no such version). */
  removeSeriesVersion(seriesId: string, versionId: string): Promise<void>;
  /** A series with its file record, its versions and its receipts (oldest issue date first); undefined when there is none. */
  getSeries(id: string): Promise<ReceiptSeriesDetail | undefined>;
  /** Oldest first, keyset-paged by `afterId`. */
  listSeries(filter: { readonly limit: number; readonly afterId?: string | undefined }): Promise<readonly ReceiptSeriesRecord[]>;
  /** Takes the row lock of the series until the end of the transaction, so that two makers of a receipt for one period do not interleave. */
  lockSeries(id: string): Promise<void>;
  /**
   * Makes the receipt a member of the series, whatever its status (a frozen or booked one too): `joined`, or `already` when it is a member of this
   * very series. Refused (`ReceiptError`): no such receipt or series (`not_found`), a receipt of another series (`invalid_input`).
   */
  joinSeries(receiptId: string, seriesId: string): Promise<'joined' | 'already'>;
  /**
   * The receipt that holds a period (any status), when there is one. A period can have two: a rejected one and one that is not (a captured receipt
   * took the period of an empty one, migration 0070); the one that is not rejected is returned then.
   */
  getSeriesReceiptForPeriod(seriesId: string, period: string): Promise<ReceiptDetail | undefined>;
  /**
   * Stores a receipt of a period: origin `series`, no file, the lines of the version, in `needs_review`. Refused with `invalid_input` when the
   * period is taken (the caller looks first).
   */
  createSeriesReceipt(input: NewSeriesReceipt): Promise<ReceiptDetail>;
  /**
   * Adds the first document to a receipt that has none: the file record and the link, written like the file of a captured receipt. `duplicate_file`
   * when the bytes are stored already (a file belongs to one owner). The caller has checked the receipt (no file, not frozen).
   */
  attachFile(receiptId: string, file: NewFileRecord, role?: ReceiptFileRole): Promise<void>;
  /**
   * Gives the files of a receipt their order and roles: `files` is the complete list (each file once), positions become 1..n. Refused (`frozen`) for a
   * booked or imported receipt or one with a booking draft; `invalid_input` when the list is not the files of the receipt.
   */
  arrangeFiles(receiptId: string, files: readonly { readonly fileId: string; readonly role: ReceiptFileRole }[]): Promise<void>;
  /**
   * Moves files from one receipt to the end of another, in the order given, with the role given; the files left in the source are numbered from 1 again.
   * The source must not be frozen. A target that is frozen takes them at its end and marks them `addedLate`. `invalid_input` for a file the source does not hold.
   */
  moveFiles(input: {
    readonly fromReceiptId: string;
    readonly toReceiptId: string;
    /**
     * `joinInto`: the target holds a link of the same file already (touching ranges, ADR-0066): the link of the source is dropped and the link of the target takes this range
     * (`null`: the whole file again). `invalid_input` when the target holds no link of the file.
     */
    readonly files: readonly { readonly fileId: string; readonly role: ReceiptFileRole; readonly joinInto?: PageRange | null | undefined }[];
  }): Promise<void>;
  /** Sets the pages of the link of a file on an open receipt (`null`: the whole file). `file_pages_taken` when another receipt holds some of these pages. */
  setFileRange(receiptId: string, fileId: string, range: PageRange | null): Promise<void>;
  /** Links a file that is stored already to a receipt, with the pages that belong to it, at the end of its files (the parts of a split, ADR-0066). `file_pages_taken` when the pages are held. */
  linkFile(receiptId: string, fileId: string, range: PageRange, role?: ReceiptFileRole): Promise<void>;
  /** Makes a receipt in the inbox without a file (the target of a split); its id. */
  createEmptyReceipt(input: { readonly kind: ReceiptKind; readonly direction: ReceiptDirection }): Promise<string>;
  /**
   * Marks the receipt as merged into another: it becomes `rejected` with the reason (a receipt that is rejected already keeps its reason) and names the other
   * (`mergedIntoId`); never taken back. `frozen` when it is booked or imported.
   */
  markMerged(receiptId: string, intoReceiptId: string, reason: string): Promise<void>;
  /**
   * A receipt that has no series takes a period of a series with the template version of that period, once (migration 0070). A receipt of the
   * period that is rejected may exist; one that is not rejected makes `period_taken`.
   */
  assignToSeries(input: { readonly receiptId: string; readonly seriesId: string; readonly period: string; readonly versionId: string }): Promise<void>;
  /** Every receipt that has a period of a series (any status), by series and period; the source of the hints. */
  listSeriesPeriodReceipts(): Promise<readonly SeriesPeriodReceipt[]>;
  /** The document of a series: of the version `versionId` when given, else of the series itself (an import), else of its newest version that has one. With the key the store needs. */
  getSeriesFile(seriesId: string, versionId?: string): Promise<FileRecord | undefined>;
  /** Moves `retain_until` of the documents of the series and of its versions later; never earlier. */
  extendSeriesRetention(seriesId: string, retainUntil: string): Promise<void>;
}

export const RECEIPT_STORE = storeKey<ReceiptRepository>('receipt');

/** A hint of the person for the reading and how many receipts hold exactly this text. */
export interface ExtractionHintUse {
  readonly text: string;
  readonly count: number;
}
