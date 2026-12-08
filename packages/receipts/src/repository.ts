/**
 * What the receipt commands need from persistence. The database package
 * implements these interfaces inside a transaction; `memory.ts` implements
 * them for fast tests. Amounts are integer minor units.
 */
import { DomainError, storeKey } from '@marie/core';
import type { AssetChoice } from '@marie/ledger';

export const RECEIPT_STATUSES = ['inbox', 'needs_review', 'ready', 'booked', 'duplicate', 'rejected', 'imported'] as const;
export type ReceiptStatus = (typeof RECEIPT_STATUSES)[number];

export const RECEIPT_KINDS = ['invoice', 'till_receipt', 'credit_note', 'other'] as const;
export type ReceiptKind = (typeof RECEIPT_KINDS)[number];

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
}

/** An entry that carries the receipt on its lines: the booking, and a reversal of it. */
export interface ReceiptEntryRef {
  readonly id: string;
  readonly entryDate: string;
  readonly status: 'draft' | 'posted';
  readonly sequenceNo: number | null;
  readonly reversesEntryId: string | null;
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

/** Where a receipt comes from: captured by a person or an agent, or imported as booked from another system. */
export const RECEIPT_ORIGINS = ['capture', 'import'] as const;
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
  readonly paymentHints: PaymentHints;
  readonly rejectedReason: string | null;
  readonly reviewedAt: string | null;
  readonly reviewedBy: ActorRef | null;
  readonly createdAt: string;
  readonly createdBy: ActorRef;
  /** The entry made by `receipt.book`: a draft while the receipt is `ready`, posted when it is `booked`. Null otherwise. */
  readonly journalEntryId: string | null;
  /** The conversion of a foreign-currency receipt that has a booking (draft or posted); null otherwise. */
  readonly fx: ReceiptFxSnapshot | null;
  /** The series the receipt belongs to (migration 0068); null for a receipt that is none of a recurring bill. */
  readonly series: ReceiptSeriesRef | null;
}

/** The template of a recurring bill: what the old system kept to make a receipt from each time. Origin import only for now. */
export interface ReceiptSeriesRecord {
  readonly id: string;
  readonly name: string;
  readonly supplierName: string | null;
  readonly description: string | null;
  readonly intervalMonths: number;
  readonly startDate: string;
  readonly endDate: string | null;
  readonly origin: 'import';
  readonly createdAt: string;
  /** How many receipts name the series. */
  readonly receiptCount: number;
}

/** A receipt of a series, as the series lists it. */
export interface ReceiptSeriesReceipt {
  readonly id: string;
  readonly issueDate: string | null;
  readonly grossTotal: number | null;
  readonly currency: string | null;
  readonly status: ReceiptStatus;
}

export interface ReceiptSeriesDetail extends ReceiptSeriesRecord {
  /** The document of the template (a contract), when it has one. */
  readonly file: FileRecord | null;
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

export interface StructuredExtractionSummary {
  readonly method: 'structured';
  readonly syntax: 'cii' | 'ubl' | 'ebinterface';
  readonly specification: string | null;
  readonly container: 'xml' | 'pdf';
  readonly problems: readonly { readonly code: string; readonly message: string }[];
  readonly createdAt: string;
}

export interface ModelExtractionSummary {
  readonly method: 'model';
  readonly outcome: ExtractionOutcome;
  readonly provider: string;
  readonly model: string;
  readonly modelDigest: string | null;
  /** The version string of the extractor (prompt, schema, post-processing). */
  readonly pipelineVersion: string;
  readonly durationMs: number;
  readonly problems: readonly { readonly code: string; readonly message: string }[];
  readonly fields: readonly StoredExtractionField[];
  readonly createdAt: string;
}

/** The summary of the latest extraction run of a receipt (ADR-0029, ADR-0030). The parsed document itself is never part of it. */
export type ExtractionSummary = StructuredExtractionSummary | ModelExtractionSummary;

/** A run of a model to store for a receipt that exists (ADR-0030 section 5): the run and one row per proposed field, written once. */
export interface NewModelRun {
  readonly receiptId: string;
  readonly fileId: string;
  readonly outcome: ExtractionOutcome;
  readonly provider: string;
  readonly model: string;
  readonly modelDigest: string | null;
  readonly pipelineVersion: string;
  readonly durationMs: number;
  readonly problems: readonly { readonly code: string; readonly message: string }[];
  readonly fields: readonly StoredExtractionField[];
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
  /** Original first. */
  readonly files: readonly FileRecord[];
  readonly lines: readonly ReceiptLineRecord[];
  /** Every entry whose lines carry this receipt, oldest first: the booking and its reversal. */
  readonly entries: readonly ReceiptEntryRef[];
  /** The latest extraction run; null when nothing was read from the file. */
  readonly extraction: ExtractionSummary | null;
}

/** Header fields a human or agent can set. `null` clears a field; absent leaves it. */
export interface ReceiptPatch {
  readonly kind?: ReceiptKind | undefined;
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
  readonly paymentHints?: PaymentHints | undefined;
}

export interface NewReceiptLine {
  readonly description: string;
  readonly accountId: string | null;
  readonly taxCodeKey: string | null;
  readonly net: number;
  readonly tax: number;
  readonly asset: AssetChoice | null;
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
  readonly limit: number;
  /** Keyset cursor: only receipts after this one in the chosen order. */
  readonly afterId?: string | undefined;
  /** `oldest` (default) or `newest` first; the cursor pages in the same direction. */
  readonly order?: 'oldest' | 'newest' | undefined;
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
  | 'file_changed'
  | 'no_provider'
  | 'structured_run'
  | 'job_running'
  | 'job_only';

/** A business rule refused the command. The unit of work rolls back and the executor reports a `domain_error`. */
export class ReceiptError extends DomainError<ReceiptErrorCode> {
  constructor(code: ReceiptErrorCode, message: string) {
    super(code, message);
    this.name = 'ReceiptError';
  }
}

/** Transaction-scoped repository; every call is implicitly scoped to the organization of the unit of work. */
export interface ReceiptRepository {
  /** The receipt a file with these bytes belongs to, with that file; undefined if the bytes are new to the organization. */
  findByContent(sha256: string): Promise<ReceiptDetail | undefined>;
  /**
   * Stores the file record, a receipt in `inbox` and the link between them, or,
   * when the bytes exist already (also when another transaction stored them an
   * instant ago), changes nothing and returns the existing receipt. With a proposal the receipt gets its values and lines and ends in
   * `needs_review`; with a run the run is stored for the file (the proposal is optional on its own: a run alone leaves the receipt in `inbox`).
   */
  createFromFile(input: {
    readonly file: NewFileRecord;
    readonly kind: ReceiptKind;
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
  /** How many receipts are in each status (a status without receipts is absent). One aggregate query. */
  countByStatus(): Promise<Readonly<Partial<Record<ReceiptStatus, number>>>>;
  /** Without lines and entries, oldest first unless the filter says otherwise. */
  list(filter: ReceiptFilter): Promise<readonly ReceiptRecord[]>;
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
  /** A file by its own id, with the receipt it belongs to (a file belongs to one receipt). */
  getFileById(fileId: string): Promise<{ readonly file: FileRecord; readonly receiptId: string } | undefined>;
  /** Takes the row lock of the receipt until the end of the transaction, so that a change by a person and a write of a job do not interleave. */
  lockForUpdate(id: string): Promise<void>;
  /** Stores a run of a model for the file of a receipt, with one row per proposed field. Never changed afterwards. */
  addModelRun(run: NewModelRun): Promise<void>;
  /** Moves `retain_until` of the receipt's files later; never earlier. */
  extendRetention(receiptId: string, retainUntil: string): Promise<void>;
  /**
   * Stores a receipt series of an import and, if given, the file of its template. A file belongs to one receipt or one series: bytes that
   * exist already stay where they are, the series has no file and `fileShared` is true.
   */
  createImportedSeries(input: NewImportedSeries): Promise<{ readonly series: ReceiptSeriesRecord; readonly fileShared: boolean }>;
  /** A series with its file record and its receipts (oldest issue date first); undefined when there is none. */
  getSeries(id: string): Promise<ReceiptSeriesDetail | undefined>;
  /** Oldest first, keyset-paged by `afterId`. */
  listSeries(filter: { readonly limit: number; readonly afterId?: string | undefined }): Promise<readonly ReceiptSeriesRecord[]>;
  /**
   * Makes the receipt a member of the series, whatever its status (a frozen or booked one too): `joined`, or `already` when it is a member of this
   * very series. Refused (`ReceiptError`): no such receipt or series (`not_found`), a receipt of another series or one that no import made (`invalid_input`).
   */
  joinSeries(receiptId: string, seriesId: string): Promise<'joined' | 'already'>;
  /** The document of a series' template, with the key the store needs. */
  getSeriesFile(seriesId: string): Promise<FileRecord | undefined>;
}

export const RECEIPT_STORE = storeKey<ReceiptRepository>('receipt');
