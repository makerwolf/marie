/**
 * The persistence port of bank statements and the transactions they added (ADR-0020, sections 2, 3 and 6). Country-neutral
 * and free of storage: the PostgreSQL adapter lives in `@marie/db`, an in-memory one in `memory.ts`.
 */
import type { RecordNotes } from '@marie/core';
import { DomainError, storeKey } from '@marie/core';
import type { ParsedEntryDetail, StatementFormat } from './types.js';

export type BankErrorCode =
  | 'file_not_supported'
  | 'no_series_proposal'
  | 'series_amount_differs'
  | 'series_waits_for_document'
  | 'unknown_bank_account'
  | 'bank_account_inactive'
  | 'iban_mismatch'
  | 'currency_mismatch'
  | 'balance_mismatch'
  | 'csv_mapping_needed'
  | 'unknown_statement'
  | 'statement_discarded'
  | 'statement_imported'
  | 'statement_in_use'
  | 'unknown_transaction'
  | 'already_ignored'
  | 'not_ignored'
  | 'missing_scope'
  | 'transaction_ignored'
  | 'transaction_before_start'
  | 'transaction_covered'
  | 'transaction_linked'
  | 'wrong_direction'
  | 'amount_exceeds_remaining'
  | 'amount_exceeds_entry'
  | 'amount_mismatch'
  | 'charges_account_missing'
  | 'tax_parts_invalid'
  | 'unknown_entry'
  | 'unknown_invoice'
  | 'unknown_receipt'
  | 'entry_not_linkable'
  | 'already_linked'
  | 'link_not_found'
  | 'transfer_invalid'
  | 'transaction_not_private'
  | 'transaction_not_transfer'
  | 'duplicate_transaction'
  | 'duplicate_document'
  | 'settlement_dates_differ'
  | 'missing_system_account'
  | 'seam_needed'
  | 'transaction_seam'
  | 'statement_option_mismatch'
  | 'not_supported_yet'
  | 'bank_fetch_off'
  | 'bank_fetch_key_refused'
  | 'bank_erste_connect_refused'
  | 'erste_connect_unreachable'
  | 'erste_connect_certificate_unreadable'
  | 'erste_connect_certificate_mismatch'
  | 'erste_connect_certificate_expired'
  | 'bank_connection_exists'
  | 'unknown_bank_connection'
  | 'bank_account_iban_missing'
  | 'bank_connection_needs_person'
  | 'bank_fetch_running'
  | 'bank_statement_fetch_followed'
  | 'auto_booking_off'
  | 'auto_book_failed';

/** A business rule of the bank statements refused the command. Parse errors of a file are `BankParseError`. */
export class BankError extends DomainError<BankErrorCode> {
  constructor(code: BankErrorCode, message: string) {
    super(code, message);
    this.name = 'BankError';
  }
}

/** uploaded: the file is stored and was read; imported: its entries are stored as transactions; discarded: undone. */
export type StatementStatus = 'uploaded' | 'imported' | 'discarded';

export interface StatementWarning {
  readonly code: 'statement_gap' | 'nothing_new' | 'covered_by_fetch' | 'possible_duplicate' | 'balance_differs';
  readonly message: string;
}

export interface ActorRef {
  readonly type: string;
  readonly id: string;
}

export interface BankStatementRecord {
  readonly id: string;
  readonly bankAccountId: string;
  /** The stored upload; the statement owns it (the access log names the statement). */
  readonly fileId: string;
  /** The name the file was uploaded under (metadata only). */
  readonly fileName: string;
  readonly format: StatementFormat;
  /** A camt file with several statements is one record: the earliest start to the latest end. Null for a CSV until it is imported. */
  readonly periodFrom: string | null;
  readonly periodTo: string | null;
  /** Signed minor units: of the first statement of the file, and of the last. Null where the file states none (CSV). */
  readonly openingBalance: number | null;
  readonly closingBalance: number | null;
  /** Null while the statement is only uploaded. Else: booked entries in the file (added, duplicates and entries of amount 0). */
  readonly entryCount: number | null;
  readonly addedCount: number | null;
  readonly duplicateCount: number | null;
  readonly skippedPending: number | null;
  /** Entries of a bank file dated on or before the seam of the bank account (not stored); null while only uploaded. */
  readonly skippedBeforeSeam: number | null;
  /** Rows of an old system dated after the seam (not stored); null while only uploaded. */
  readonly skippedAfterSeam: number | null;
  /** Format `sevdesk`: the id of the check account of the old system whose rows this statement reads; null for the other formats. */
  readonly sourceAccountRef: string | null;
  readonly status: StatementStatus;
  readonly warnings: readonly StatementWarning[];
  readonly createdAt: string;
  readonly createdBy: ActorRef;
}

/** A statement as it is when its file was uploaded and read. */
export interface NewBankStatement {
  readonly bankAccountId: string;
  readonly fileId: string;
  readonly format: StatementFormat;
  readonly periodFrom: string | null;
  readonly periodTo: string | null;
  readonly openingBalance: number | null;
  readonly closingBalance: number | null;
  /** Format `sevdesk` only: the check account whose rows are read. */
  readonly sourceAccountRef?: string | null;
}

/** What the import found; the statement becomes `imported` with it. */
export interface StatementImportResult {
  readonly periodFrom: string | null;
  readonly periodTo: string | null;
  readonly openingBalance: number | null;
  readonly closingBalance: number | null;
  readonly entryCount: number;
  readonly addedCount: number;
  readonly duplicateCount: number;
  readonly skippedPending: number;
  readonly skippedBeforeSeam: number;
  readonly skippedAfterSeam: number;
  readonly warnings: readonly StatementWarning[];
}

/** A file as the store has it; the same bytes are one record (the hash is the key). */
export interface NewBankFile {
  readonly sha256: string;
  readonly size: number;
  readonly mimeType: string;
  readonly originalName: string;
  readonly storageKey: string;
  readonly source: 'upload' | 'mail' | 'mcp';
  readonly retainUntil: string;
}

export interface BankTransactionRecord {
  readonly id: string;
  readonly bankAccountId: string;
  /** The statement that added it. */
  readonly statementId: string;
  readonly dedupeKey: string;
  readonly bookingDate: string;
  readonly valueDate: string | null;
  /** Signed minor units, never 0. */
  readonly amount: number;
  readonly currency: string;
  readonly counterpartyName: string | null;
  readonly counterpartyIban: string | null;
  readonly remittance: string | null;
  readonly endToEndId: string | null;
  readonly bankReference: string | null;
  /** The provider's reference of a fetched entry (ADR-0032); null for the transactions of a file. */
  readonly entryReference: string | null;
  /** The parts of a batch the bank booked as one entry; empty otherwise. */
  readonly details: readonly ParsedEntryDetail[];
  readonly ignoredReason: string | null;
  readonly ignoredAt: string | null;
  readonly ignoredBy: ActorRef | null;
  readonly createdAt: string;
}

export type NewBankTransaction = Omit<BankTransactionRecord, 'id' | 'ignoredReason' | 'ignoredAt' | 'ignoredBy' | 'createdAt' | 'entryReference'> & { readonly entryReference?: string | null };

/**
 * open: nothing counted is linked, or the counted links do not add up to the amount yet; drafted: they add up and an entry is
 * still a draft; matched: they add up and every entry is posted; ignored and before_start as set by the person or the date.
 */
export type TransactionState = 'open' | 'drafted' | 'matched' | 'ignored' | 'before_start';

/** Where the entry of a link stands: a draft, posted, or posted and reversed (a reversed entry does not count). */
export type LinkEntryStatus = 'draft' | 'posted' | 'reversed';

/** What an entry belongs to: an invoice (its lines carry the document), a receipt, or nothing (a plain or manual entry). */
export type LinkOrigin = { readonly kind: 'invoice'; readonly id: string; readonly number: string | null } | { readonly kind: 'receipt'; readonly id: string };

/** A document an entry belongs to (a settlement has several): its lines carry the invoice or the receipt. */
export type LinkDocument =
  | { readonly kind: 'invoice'; readonly id: string; readonly number: string | null }
  | { readonly kind: 'receipt'; readonly id: string; readonly documentNumber: string | null; readonly supplierName: string | null };

/** What `origin` is for the documents of an entry: the first invoice, else the first receipt, else nothing (documents are in line order). */
export function originOfDocuments(documents: readonly LinkDocument[]): LinkOrigin | null {
  const invoice = documents.find((document) => document.kind === 'invoice');
  if (invoice !== undefined) return { kind: 'invoice', id: invoice.id, number: invoice.number };
  const receipt = documents.find((document) => document.kind === 'receipt');
  return receipt === undefined ? null : { kind: 'receipt', id: receipt.id };
}

/** A document an entry carries, with what the search for an entry to link compares (`linkableEntries`). */
export type LinkableDocument =
  | { readonly kind: 'invoice'; readonly id: string; readonly number: string | null; readonly name: string | null }
  | {
      readonly kind: 'receipt';
      readonly id: string;
      readonly documentNumber: string | null;
      readonly supplierName: string | null;
      /** From the payment hints of the receipt. */
      readonly paymentReference: string | null;
      readonly iban: string | null;
    };

/** An entry a transaction of the bank account could be linked to (the rules of `bank_transaction.match {entryId}`). */
export interface LinkableEntry {
  readonly entryId: string;
  readonly sequenceNo: number | null;
  readonly entryDate: string;
  readonly status: 'draft' | 'posted';
  readonly description: string;
  readonly sourceType: string;
  /** What the entry moves on the ledger account of the bank account, signed (money in positive); never 0, in the direction asked for. */
  readonly moved: number;
  /** What the links of the entry on this bank account leave: `moved` less the links, same sign, never 0. */
  readonly free: number;
  readonly documents: readonly LinkableDocument[];
}

export interface LinkableEntriesQuery {
  /** Entries already linked to this transaction are left out. */
  readonly transactionId: string;
  readonly bankAccountId: string;
  readonly ledgerAccountId: string;
  /** 1: the entry moves money in (a credit), -1: money out. */
  readonly sign: 1 | -1;
  /** The nearest entry date comes first. */
  readonly nearDate: string;
  /** Only entries dated at most this many days from `nearDate`. */
  readonly withinDays?: number | undefined;
  /**
   * Every term must hit: the description, the sequence number, a document number, the name of the party or the payment reference of
   * a receipt contains the text (accents and case ignored), or the amount (without sign) equals what the entry moves or has free.
   */
  readonly terms?: readonly { readonly text: string; readonly amount?: number | undefined }[] | undefined;
  /**
   * The kinds of document the caller may learn about (`invoices:read`, `receipts:read`). A kind that is not listed is neither returned in `documents` nor searched:
   * the text of a term is not compared with the number, name or payment reference of a document the caller may not read.
   */
  readonly documentKinds: readonly ('invoice' | 'receipt')[];
  readonly limit: number;
}

export interface BankMatchRecord {
  readonly id: string;
  readonly transactionId: string;
  readonly entryId: string;
  /** Signed like the transaction; never 0. */
  readonly amount: number;
  /** Made by the rule of clear proposals (ADR-0020, amendment of 2026-12-20), not by a person. */
  readonly automatic: boolean;
  readonly createdAt: string;
  readonly createdBy: ActorRef;
}

/** A link with what the commands show of its entry. */
export interface BankMatchView extends BankMatchRecord {
  readonly entryStatus: LinkEntryStatus;
  /** The first document of the entry (an invoice before a receipt), kept for the single-document links; `documents` has all of them. */
  readonly origin: LinkOrigin | null;
  /** Every invoice and receipt the lines of the entry carry, each once, in the order of the lines. Several for a settlement (ADR-0025). */
  readonly documents: readonly LinkDocument[];
}

export interface NewBankMatch {
  readonly transactionId: string;
  readonly entryId: string;
  readonly amount: number;
  /** Default false. */
  readonly automatic?: boolean | undefined;
}

export interface BankTransactionFilter {
  readonly bankAccountId?: string | undefined;
  /** The state is derived; the start date of each bank account is needed for `open` and `before_start`. */
  readonly state?: TransactionState | undefined;
  /** Start date per bank account id. */
  readonly startDates: ReadonlyMap<string, string>;
  /** Booking date, inclusive. */
  readonly from?: string | undefined;
  readonly to?: string | undefined;
  /** Case-insensitive; matches counterparty name, remittance and counterparty IBAN (spaces in the text do not matter for the IBAN). */
  readonly text?: string | undefined;
  /** `in`: amount above 0, `out`: below 0. */
  readonly direction?: 'in' | 'out' | undefined;
  /** The amount without its sign, minor units, both inclusive. */
  readonly amountFrom?: number | undefined;
  readonly amountTo?: number | undefined;
  /** Only these transactions (at most 500; the filter "with an open inquiry"). */
  readonly ids?: readonly string[] | undefined;
  /** `true`: only transactions with a link that counts (a reversed entry does not) made by the rule of clear proposals. */
  readonly automatic?: boolean | undefined;
  readonly limit: number;
  /** Continue after this transaction in the order of `order`. */
  readonly afterId?: string | undefined;
  readonly order: 'oldest' | 'newest';
  /**
   * What `order` applies to (absent: the booking date). `name` is the counterparty name, else the counterparty IBAN, without
   * case and accents; `amount` is signed. For these two `oldest` is ascending, `newest` descending, and a transaction without
   * name and IBAN comes last in both directions.
   */
  readonly sort?: 'date' | 'name' | 'amount' | undefined;
}

export interface BankAccountCoverage {
  readonly bankAccountId: string;
  /** Open transactions; the sum is what is still open of them (the amount less the counted links). */
  readonly openCredits: { readonly count: number; readonly sum: number };
  readonly openDebits: { readonly count: number; readonly sum: number };
  /** Drafted transactions (covered, an entry is still a draft), with their amounts. */
  readonly draftedCredits: { readonly count: number; readonly sum: number };
  readonly draftedDebits: { readonly count: number; readonly sum: number };
  /** First and last booking date of all stored transactions of the account; null without any. */
  readonly firstBookingDate: string | null;
  readonly lastBookingDate: string | null;
}

export interface BankStatementFilter {
  readonly bankAccountId?: string | undefined;
}

/** Transaction-scoped; implicitly scoped to the organization of the unit of work. */
export interface BankStatementRepository {
  /** The notes of bank transactions (ADR-0075). */
  readonly notes: RecordNotes;
  /** The stored file with these bytes (any owner), if there is one. */
  findFileBySha256(sha256: string): Promise<{ readonly id: string; readonly storageKey: string; readonly isStatementFile: boolean } | undefined>;
  /** Records a file whose bytes are in the store. Never called for bytes that `findFileBySha256` knows. */
  insertFile(file: NewBankFile): Promise<{ readonly id: string }>;
  /** The statement of this bank account that holds this file and is not discarded. */
  findStatementByFile(bankAccountId: string, fileId: string): Promise<BankStatementRecord | undefined>;
  /** A new statement, `uploaded`. */
  insertStatement(input: NewBankStatement): Promise<BankStatementRecord>;
  /** uploaded -> imported, with what the import found. Call before the transactions are inserted. */
  markImported(id: string, result: StatementImportResult): Promise<BankStatementRecord>;
  getStatement(id: string): Promise<BankStatementRecord | undefined>;
  /** Newest first (by creation). Discarded ones included. */
  listStatements(filter: BankStatementFilter): Promise<readonly BankStatementRecord[]>;
  /**
   * The imported statement of the bank account with the latest period end that is not after `periodFrom` and has a closing
   * balance; among equals the one imported last. Undefined if there is none.
   */
  latestClosingBefore(bankAccountId: string, periodFrom: string): Promise<BankStatementRecord | undefined>;
  /** Marks the statement (uploaded or imported) discarded and deletes the transactions it added. Returns how many were deleted. */
  discardStatement(id: string): Promise<{ readonly statement: BankStatementRecord; readonly deleted: number }>;

  /** What a seam would break on a bank account (see `SeamConflicts` of the ledger); the database adapter answers for `bank_account.update`. */
  seamConflicts(bankAccountId: string, seam: string | null): Promise<{ readonly oldSystemAfter: number; readonly fileOnOrBefore: number; readonly oldSystemStatements: number }>;
  /** Which of these dedupe keys the bank account has stored already. */
  existingKeys(bankAccountId: string, keys: readonly string[]): Promise<ReadonlySet<string>>;
  insertTransactions(inputs: readonly NewBankTransaction[]): Promise<readonly BankTransactionRecord[]>;
  /** Transactions of the bank account booked from `from` to `to` (inclusive), in no particular order. */
  transactionsBooked(bankAccountId: string, from: string, to: string): Promise<readonly BankTransactionRecord[]>;
  /** What the stored transactions of the bank account booked after `date` add up to (signed minor units; 0 without any). */
  sumBookedAfter(bankAccountId: string, date: string): Promise<number>;
  /** The transaction of the bank account stored under this dedupe key (the old system's `sevdesk:<id>`), if there is one. */
  findTransactionByKey(bankAccountId: string, key: string): Promise<BankTransactionRecord | undefined>;
  getTransaction(id: string): Promise<BankTransactionRecord | undefined>;
  listTransactions(filter: BankTransactionFilter): Promise<readonly BankTransactionRecord[]>;
  /** Count, sums and covered dates per bank account (those of `bankAccountIds`). */
  coverage(bankAccountIds: readonly string[], startDates: ReadonlyMap<string, string>): Promise<readonly BankAccountCoverage[]>;
  /** How many transactions of a statement are ignored (they stop a discard). */
  ignoredOfStatement(statementId: string): Promise<number>;
  /** How many transactions of a statement have a link of any kind, also one to a reversed entry (they stop a discard). */
  linkedOfStatement(statementId: string): Promise<number>;
  /** Sets (a mark given) or clears (null) the ignored mark; nothing else of a transaction can change. */
  setIgnored(id: string, mark: { readonly reason: string; readonly at: Date; readonly by: ActorRef } | null): Promise<BankTransactionRecord>;

  // --- links between transactions and journal entries (migration 0019) ---

  /**
   * Links a transaction to an entry. The database refuses what the guards forbid (the sign, more than the transaction, more
   * than the entry moves on the bank account, an entry that does not count, an ignored transaction, the same pair twice) and
   * the in-memory twin does the same: those come back as `BankError`s (`wrong_direction`, `amount_exceeds_remaining`,
   * `amount_exceeds_entry`, `entry_not_linkable`, `transaction_ignored`, `already_linked`).
   */
  insertMatch(input: NewBankMatch): Promise<BankMatchRecord>;
  /** Removes the link between a transaction and an entry; false when there is none. */
  deleteMatch(transactionId: string, entryId: string): Promise<boolean>;
  /** The links of these transactions, oldest first, with the status and origin of their entries. A transaction without links is absent. */
  matchesOf(transactionIds: readonly string[]): Promise<ReadonlyMap<string, readonly BankMatchView[]>>;
  /** The transactions linked to the entry, with the amount each link covers, oldest link first (read-only: `journal.reverse_preview`). */
  transactionsLinkedToEntry(entryId: string): Promise<readonly { readonly transaction: BankTransactionRecord; readonly amount: number }[]>;
  /** Where the entry stands, or `gone` for an entry that does not exist (a discarded draft). */
  entryStatus(entryId: string): Promise<LinkEntryStatus | 'gone'>;
  /** What the links of the entry add up to on this bank account's transactions (signed like them). */
  linkedAmountOfEntry(entryId: string, bankAccountId: string): Promise<number>;
  /**
   * The entries `match {entryId}` would accept for a transaction of this bank account, nearest by entry date first: draft or posted,
   * not reversed, not a reversal, not an opening entry, not linked to the transaction, moving the ledger account in the asked
   * direction with something not linked yet. One query, at most `limit`.
   */
  linkableEntries(query: LinkableEntriesQuery): Promise<readonly LinkableEntry[]>;
  /**
   * The contacts of the invoices that were paid by a transaction with this counterparty IBAN: a counted link to a posted
   * entry whose lines carry an invoice. Derived by a query, nothing is stored.
   */
  contactsPaidFromIban(counterpartyIban: string): Promise<ReadonlySet<string>>;
  /** Waits until no other transaction of the organization books transfers, and holds the others off until this one ends (ADR-0076). */
  lockTransfers(): Promise<void>;
}

export const BANK_STATEMENT_STORE = storeKey<BankStatementRepository>('bank-statement');