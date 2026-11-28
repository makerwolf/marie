/**
 * The persistence port of bank statements and the transactions they added (ADR-0020, sections 2, 3 and 6). Country-neutral
 * and free of storage: the PostgreSQL adapter lives in `@marie/db`, an in-memory one in `memory.ts`.
 */
import { DomainError, storeKey } from '@marie/core';
import type { ParsedEntryDetail, StatementFormat } from './types.js';

export type BankErrorCode =
  | 'file_not_supported'
  | 'unknown_bank_account'
  | 'bank_account_inactive'
  | 'iban_mismatch'
  | 'currency_mismatch'
  | 'balance_mismatch'
  | 'csv_mapping_needed'
  | 'unknown_statement'
  | 'statement_discarded'
  | 'statement_in_use'
  | 'unknown_transaction'
  | 'already_ignored'
  | 'not_ignored';

/** A business rule of the bank statements refused the command. Parse errors of a file are `BankParseError`. */
export class BankError extends DomainError<BankErrorCode> {
  constructor(code: BankErrorCode, message: string) {
    super(code, message);
    this.name = 'BankError';
  }
}

export type StatementStatus = 'imported' | 'discarded';

export interface StatementWarning {
  readonly code: 'statement_gap' | 'nothing_new';
  readonly message: string;
}

export interface ActorRef {
  readonly type: string;
  readonly id: string;
}

export interface BankStatementRecord {
  readonly id: string;
  readonly bankAccountId: string;
  /** The stored upload the statement was read from. */
  readonly fileId: string;
  readonly format: StatementFormat;
  readonly periodFrom: string | null;
  readonly periodTo: string | null;
  /** Signed minor units; null where the file states none (CSV). */
  readonly openingBalance: number | null;
  readonly closingBalance: number | null;
  /** Booked entries of the statement in the file (zero-amount ones, duplicates and added ones). */
  readonly entryCount: number;
  readonly addedCount: number;
  readonly duplicateCount: number;
  readonly skippedPending: number;
  readonly status: StatementStatus;
  readonly warnings: readonly StatementWarning[];
  readonly createdAt: string;
  readonly createdBy: ActorRef;
}

export type NewBankStatement = Omit<BankStatementRecord, 'id' | 'status' | 'createdAt' | 'createdBy'>;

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
  /** The parts of a batch the bank booked as one entry; empty otherwise. */
  readonly details: readonly ParsedEntryDetail[];
  readonly ignoredReason: string | null;
  readonly ignoredAt: string | null;
  readonly ignoredBy: ActorRef | null;
  readonly createdAt: string;
}

export type NewBankTransaction = Omit<BankTransactionRecord, 'id' | 'ignoredReason' | 'ignoredAt' | 'ignoredBy' | 'createdAt'>;

export type TransactionState = 'open' | 'ignored' | 'before_start';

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
  readonly limit: number;
  /** Continue after this transaction in the order of `order`. */
  readonly afterId?: string | undefined;
  readonly order: 'oldest' | 'newest';
}

export interface BankAccountCoverage {
  readonly bankAccountId: string;
  readonly openCredits: { readonly count: number; readonly sum: number };
  readonly openDebits: { readonly count: number; readonly sum: number };
  /** First and last booking date of all stored transactions of the account; null without any. */
  readonly firstBookingDate: string | null;
  readonly lastBookingDate: string | null;
}

export interface BankStatementFilter {
  readonly bankAccountId?: string | undefined;
}

/** Transaction-scoped; implicitly scoped to the organization of the unit of work. */
export interface BankStatementRepository {
  insertStatement(input: NewBankStatement): Promise<BankStatementRecord>;
  getStatement(id: string): Promise<BankStatementRecord | undefined>;
  /** Newest first (by creation). Discarded ones included. */
  listStatements(filter: BankStatementFilter): Promise<readonly BankStatementRecord[]>;
  /**
   * The imported statement of the bank account with the latest period end that is not after `periodFrom` and has a closing
   * balance; among equals the one imported last. Undefined if there is none.
   */
  latestClosingBefore(bankAccountId: string, periodFrom: string): Promise<BankStatementRecord | undefined>;
  /** Marks the statement discarded and deletes the transactions it added. Returns how many were deleted. */
  discardStatement(id: string): Promise<{ readonly statement: BankStatementRecord; readonly deleted: number }>;

  /** Which of these dedupe keys the bank account has stored already. */
  existingKeys(bankAccountId: string, keys: readonly string[]): Promise<ReadonlySet<string>>;
  insertTransactions(inputs: readonly NewBankTransaction[]): Promise<readonly BankTransactionRecord[]>;
  getTransaction(id: string): Promise<BankTransactionRecord | undefined>;
  listTransactions(filter: BankTransactionFilter): Promise<readonly BankTransactionRecord[]>;
  /** Count, sums and covered dates per bank account (those of `bankAccountIds`). */
  coverage(bankAccountIds: readonly string[], startDates: ReadonlyMap<string, string>): Promise<readonly BankAccountCoverage[]>;
  /** How many transactions of a statement are ignored (they stop a discard). */
  ignoredOfStatement(statementId: string): Promise<number>;
  /** Sets (a mark given) or clears (null) the ignored mark; nothing else of a transaction can change. */
  setIgnored(id: string, mark: { readonly reason: string; readonly at: Date; readonly by: ActorRef } | null): Promise<BankTransactionRecord>;
}

export const BANK_STATEMENT_STORE = storeKey<BankStatementRepository>('bank-statement');
