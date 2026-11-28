import { randomUUID } from 'node:crypto';
import {
  BankError,
  type ActorRef,
  type BankAccountCoverage,
  type BankStatementFilter,
  type BankStatementRecord,
  type BankStatementRepository,
  type BankTransactionFilter,
  type BankTransactionRecord,
  type NewBankFile,
  type NewBankStatement,
  type StatementImportResult,
  type NewBankTransaction,
  type TransactionState,
} from './repository.js';

type Mutable<T> = { -readonly [K in keyof T]: T[K] };

/** The state of a transaction, derived: ignored, before the start date of its bank account, else open. */
export function stateOf(transaction: Pick<BankTransactionRecord, 'ignoredReason' | 'bookingDate' | 'bankAccountId'>, startDates: ReadonlyMap<string, string>): TransactionState {
  if (transaction.ignoredReason !== null) return 'ignored';
  const start = startDates.get(transaction.bankAccountId);
  return start !== undefined && transaction.bookingDate < start ? 'before_start' : 'open';
}

/** Bank statements over plain arrays for fast unit tests and demos. Applies the rules of the database; no tenants, no transactions. */
export class InMemoryBankStatementRepository implements BankStatementRepository {
  readonly #statements: Mutable<BankStatementRecord>[] = [];
  readonly #transactions: Mutable<BankTransactionRecord>[] = [];
  readonly #files = new Map<string, NewBankFile & { id: string }>();
  /** Who created what; tests set it. The database takes it from the transaction. */
  actor: ActorRef = { type: 'user', id: 'in-memory-user' };

  async findFileBySha256(sha256: string): Promise<{ id: string; storageKey: string } | undefined> {
    const found = [...this.#files.values()].find((file) => file.sha256 === sha256);
    return found === undefined ? undefined : { id: found.id, storageKey: found.storageKey };
  }

  async insertFile(file: NewBankFile): Promise<{ id: string }> {
    const id = randomUUID();
    this.#files.set(id, { ...file, id });
    return { id };
  }

  /** What a file locator needs for the files this store holds: the statement is their owner. */
  locateFile(fileId: string): { id: string; sha256: string; size: number; mimeType: string; originalName: string; storageKey: string; owner: { kind: 'bank_statement'; id: string } } | undefined {
    const file = this.#files.get(fileId);
    const statement = [...this.#statements].reverse().find((candidate) => candidate.fileId === fileId);
    if (file === undefined || statement === undefined) return undefined;
    return { id: file.id, sha256: file.sha256, size: file.size, mimeType: file.mimeType, originalName: file.originalName, storageKey: file.storageKey, owner: { kind: 'bank_statement', id: statement.id } };
  }

  async findStatementByFile(bankAccountId: string, fileId: string): Promise<BankStatementRecord | undefined> {
    const found = this.#statements.find((statement) => statement.bankAccountId === bankAccountId && statement.fileId === fileId && statement.status !== 'discarded');
    return found === undefined ? undefined : { ...found };
  }

  async insertStatement(input: NewBankStatement): Promise<BankStatementRecord> {
    const file = this.#files.get(input.fileId);
    const record: Mutable<BankStatementRecord> = {
      ...input,
      fileName: file?.originalName ?? 'file',
      entryCount: null,
      addedCount: null,
      duplicateCount: null,
      skippedPending: null,
      warnings: [],
      id: randomUUID(),
      status: 'uploaded',
      createdAt: new Date().toISOString(),
      createdBy: this.actor,
    };
    this.#statements.push(record);
    return { ...record };
  }

  async markImported(id: string, result: StatementImportResult): Promise<BankStatementRecord> {
    const statement = this.#statements.find((candidate) => candidate.id === id);
    if (statement === undefined) throw new BankError('unknown_statement', `There is no bank statement ${id}.`);
    if (statement.status !== 'uploaded') throw new Error('Only an uploaded statement can be imported.');
    Object.assign(statement, result, { status: 'imported' as const });
    return { ...statement };
  }

  async getStatement(id: string): Promise<BankStatementRecord | undefined> {
    const found = this.#statements.find((statement) => statement.id === id);
    return found === undefined ? undefined : { ...found };
  }

  async listStatements(filter: BankStatementFilter): Promise<readonly BankStatementRecord[]> {
    return this.#statements
      .filter((statement) => filter.bankAccountId === undefined || statement.bankAccountId === filter.bankAccountId)
      .map((statement) => ({ ...statement }))
      .reverse();
  }

  async latestClosingBefore(bankAccountId: string, periodFrom: string): Promise<BankStatementRecord | undefined> {
    const candidates = this.#statements
      .map((statement, index) => ({ statement, index }))
      .filter(({ statement }) => statement.bankAccountId === bankAccountId && statement.status === 'imported' && statement.closingBalance !== null && statement.periodTo !== null && statement.periodTo <= periodFrom);
    candidates.sort((a, b) => ((a.statement.periodTo as string) === (b.statement.periodTo as string) ? b.index - a.index : (b.statement.periodTo as string) < (a.statement.periodTo as string) ? -1 : 1));
    const best = candidates[0];
    return best === undefined ? undefined : { ...best.statement };
  }

  async discardStatement(id: string): Promise<{ statement: BankStatementRecord; deleted: number }> {
    const statement = this.#statements.find((candidate) => candidate.id === id);
    if (statement === undefined) throw new BankError('unknown_statement', `There is no bank statement ${id}.`);
    statement.status = 'discarded';
    const before = this.#transactions.length;
    for (let i = this.#transactions.length - 1; i >= 0; i -= 1) {
      if (this.#transactions[i]?.statementId === id) this.#transactions.splice(i, 1);
    }
    return { statement: { ...statement }, deleted: before - this.#transactions.length };
  }

  async existingKeys(bankAccountId: string, keys: readonly string[]): Promise<ReadonlySet<string>> {
    const wanted = new Set(keys);
    return new Set(this.#transactions.filter((transaction) => transaction.bankAccountId === bankAccountId && wanted.has(transaction.dedupeKey)).map((transaction) => transaction.dedupeKey));
  }

  async insertTransactions(inputs: readonly NewBankTransaction[]): Promise<readonly BankTransactionRecord[]> {
    const created: BankTransactionRecord[] = [];
    for (const input of inputs) {
      if (input.amount === 0) throw new Error('A bank transaction has an amount other than 0.');
      if (this.#transactions.some((transaction) => transaction.bankAccountId === input.bankAccountId && transaction.dedupeKey === input.dedupeKey)) {
        throw new Error('The bank account has a transaction with this dedupe key already.');
      }
      const record: Mutable<BankTransactionRecord> = {
        ...input,
        id: randomUUID(),
        details: structuredClone(input.details),
        ignoredReason: null,
        ignoredAt: null,
        ignoredBy: null,
        createdAt: new Date().toISOString(),
      };
      this.#transactions.push(record);
      created.push({ ...record });
    }
    return created;
  }

  async getTransaction(id: string): Promise<BankTransactionRecord | undefined> {
    const found = this.#transactions.find((transaction) => transaction.id === id);
    return found === undefined ? undefined : { ...found };
  }

  async listTransactions(filter: BankTransactionFilter): Promise<readonly BankTransactionRecord[]> {
    const text = filter.text?.trim().toLowerCase();
    const ibanText = filter.text?.replace(/\s+/g, '').toLowerCase();
    const matching = this.#transactions
      .map((transaction, index) => ({ transaction, index }))
      .filter(({ transaction: t }) => {
        if (filter.bankAccountId !== undefined && t.bankAccountId !== filter.bankAccountId) return false;
        if (filter.state !== undefined && stateOf(t, filter.startDates) !== filter.state) return false;
        if (filter.from !== undefined && t.bookingDate < filter.from) return false;
        if (filter.to !== undefined && t.bookingDate > filter.to) return false;
        if (text !== undefined && text !== '') {
          const hit =
            (t.counterpartyName ?? '').toLowerCase().includes(text) ||
            (t.remittance ?? '').toLowerCase().includes(text) ||
            ((t.counterpartyIban ?? '').toLowerCase().includes(ibanText ?? text));
          if (!hit) return false;
        }
        return true;
      });
    const direction = filter.order === 'oldest' ? 1 : -1;
    matching.sort((a, b) => direction * (a.transaction.bookingDate === b.transaction.bookingDate ? a.index - b.index : a.transaction.bookingDate < b.transaction.bookingDate ? -1 : 1));
    let start = 0;
    if (filter.afterId !== undefined) {
      const at = matching.findIndex(({ transaction }) => transaction.id === filter.afterId);
      start = at < 0 ? matching.length : at + 1;
    }
    return matching.slice(start, start + filter.limit).map(({ transaction }) => ({ ...transaction }));
  }

  async coverage(bankAccountIds: readonly string[], startDates: ReadonlyMap<string, string>): Promise<readonly BankAccountCoverage[]> {
    return bankAccountIds.map((bankAccountId) => {
      const own = this.#transactions.filter((transaction) => transaction.bankAccountId === bankAccountId);
      const open = own.filter((transaction) => stateOf(transaction, startDates) === 'open');
      const sum = (rows: readonly BankTransactionRecord[]) => ({ count: rows.length, sum: rows.reduce((total, row) => total + row.amount, 0) });
      const dates = own.map((transaction) => transaction.bookingDate).sort();
      return {
        bankAccountId,
        openCredits: sum(open.filter((transaction) => transaction.amount > 0)),
        openDebits: sum(open.filter((transaction) => transaction.amount < 0)),
        firstBookingDate: dates[0] ?? null,
        lastBookingDate: dates.at(-1) ?? null,
      };
    });
  }

  async ignoredOfStatement(statementId: string): Promise<number> {
    return this.#transactions.filter((transaction) => transaction.statementId === statementId && transaction.ignoredReason !== null).length;
  }

  async setIgnored(id: string, mark: { readonly reason: string; readonly at: Date; readonly by: ActorRef } | null): Promise<BankTransactionRecord> {
    const found = this.#transactions.find((transaction) => transaction.id === id);
    if (found === undefined) throw new BankError('unknown_transaction', `There is no bank transaction ${id}.`);
    found.ignoredReason = mark === null ? null : mark.reason;
    found.ignoredAt = mark === null ? null : mark.at.toISOString();
    found.ignoredBy = mark === null ? null : mark.by;
    return { ...found };
  }
}
