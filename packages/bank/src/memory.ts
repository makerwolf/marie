import { InMemoryRecordNotes } from '@marie/core';
import { randomUUID } from 'node:crypto';
import {
  BankError,
  type ActorRef,
  type BankAccountCoverage,
  type BankMatchRecord,
  type BankMatchView,
  type BankStatementFilter,
  type BankStatementRecord,
  type BankStatementRepository,
  type BankTransactionFilter,
  type BankTransactionRecord,
  type LinkEntryStatus,
  type LinkDocument,
  type LinkableDocument,
  type LinkableEntriesQuery,
  type LinkableEntry,
  type LinkOrigin,
  type NewBankFile,
  type NewBankMatch,
  type NewBankStatement,
  type StatementImportResult,
  type NewBankTransaction,
  type TransactionState,
  originOfDocuments,
} from './repository.js';
import { bankSearchTerms } from './search-terms.js';
import { counts, deriveState } from './state.js';

type Mutable<T> = { -readonly [K in keyof T]: T[K] };

/**
 * What the in-memory repository needs to know about journal entries, which live in another store. Tests wire the in-memory
 * ledger (and the invoice store) in here, the way the in-memory invoicing store is given `entryState`.
 */
// Accent- and case-insensitive text for searches (the database side uses `unaccent`).
// "ß" becomes "ss" as `unaccent` does; it has no decomposition, so NFD leaves it alone.
const fold = (text: string): string => text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/ß/gu, 'ss');
export { fold as foldBankSearch };

export interface BankLinkEnvironment {
  /** Where an entry stands in the journal; `gone` for a discarded draft. */
  entryStatus(entryId: string): Promise<LinkEntryStatus | 'gone'>;
  /** What the entry moves on the ledger account of the bank account, in signed minor units (money in positive). */
  entryMovement(entryId: string, bankAccountId: string): Promise<number>;
  /** What the entry belongs to; for an invoice also its contact. */
  entryOrigin(entryId: string): Promise<(LinkOrigin & { readonly contactId?: string | undefined }) | null>;
  /**
   * Every invoice and receipt the lines of the entry carry, each once, in line order. Without it the one document of `entryOrigin` is
   * the only one (a receipt then has no number and no supplier name).
   */
  entryDocuments?(entryId: string): Promise<readonly LinkDocument[]>;
  /** The entries with a line on this ledger account, with what they move there (for `linkableEntries`; without it none is found). */
  entriesOnAccount?(ledgerAccountId: string): Promise<
    readonly {
      readonly id: string;
      readonly sequenceNo: number | null;
      readonly entryDate: string;
      readonly description: string;
      readonly sourceType: string;
      readonly reversesEntryId: string | null;
      readonly moved: number;
    }[]
  >;
  /** Like `entryDocuments` with the party name and the payment hints of a receipt. */
  linkableDocuments?(entryId: string): Promise<readonly LinkableDocument[]>;
}

const NO_ENVIRONMENT: BankLinkEnvironment = {
  entryStatus: async () => 'gone',
  entryMovement: async () => 0,
  entryOrigin: async () => null,
};

/** Bank statements over plain arrays for fast unit tests and demos. Applies the rules of the database; no tenants, no transactions. */
export class InMemoryBankStatementRepository implements BankStatementRepository {
  readonly #statements: Mutable<BankStatementRecord>[] = [];
  readonly #transactions: Mutable<BankTransactionRecord>[] = [];
  readonly #files = new Map<string, NewBankFile & { id: string }>();
  readonly #matches: Mutable<BankMatchRecord>[] = [];
  readonly #environment: BankLinkEnvironment;
  /** Who created what; tests set it. The database takes it from the transaction. */
  actor: ActorRef = { type: 'user', id: 'in-memory-user' };

  readonly notes = new InMemoryRecordNotes();

  constructor(environment: BankLinkEnvironment = NO_ENVIRONMENT) {
    this.#environment = environment;
  }

  /** A discarded draft takes its links with it (the database does it with a trigger). */
  async #pruneGone(): Promise<void> {
    for (let i = this.#matches.length - 1; i >= 0; i -= 1) {
      if ((await this.#environment.entryStatus((this.#matches[i] as BankMatchRecord).entryId)) === 'gone') this.#matches.splice(i, 1);
    }
  }

  async #views(transactionId: string): Promise<BankMatchView[]> {
    const views: BankMatchView[] = [];
    for (const match of this.#matches.filter((candidate) => candidate.transactionId === transactionId)) {
      let documents: readonly LinkDocument[];
      if (this.#environment.entryDocuments !== undefined) {
        documents = await this.#environment.entryDocuments(match.entryId);
      } else {
        const found = await this.#environment.entryOrigin(match.entryId);
        documents = found === null ? [] : [found.kind === 'invoice' ? { kind: 'invoice', id: found.id, number: found.number } : { kind: 'receipt', id: found.id, documentNumber: null, supplierName: null }];
      }
      views.push({ ...match, entryStatus: (await this.#environment.entryStatus(match.entryId)) as LinkEntryStatus, origin: originOfDocuments(documents), documents });
    }
    return views;
  }

  async #derive(transaction: BankTransactionRecord, startDates: ReadonlyMap<string, string>) {
    return deriveState(transaction, startDates, await this.#views(transaction.id));
  }

  async findFileBySha256(sha256: string): Promise<{ id: string; storageKey: string; isStatementFile: boolean } | undefined> {
    const found = [...this.#files.values()].find((file) => file.sha256 === sha256);
    return found === undefined ? undefined : { id: found.id, storageKey: found.storageKey, isStatementFile: true };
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
      skippedBeforeSeam: null,
      skippedAfterSeam: null,
      sourceAccountRef: input.sourceAccountRef ?? null,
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
      if (this.#transactions[i]?.statementId !== id) continue;
      this.notes.delete((this.#transactions[i] as BankTransactionRecord).id);
      this.#transactions.splice(i, 1);
    }
    return { statement: { ...statement }, deleted: before - this.#transactions.length };
  }

  async seamConflicts(bankAccountId: string, seam: string | null): Promise<{ oldSystemAfter: number; fileOnOrBefore: number; oldSystemStatements: number }> {
    const live = new Map(this.#statements.filter((statement) => statement.bankAccountId === bankAccountId && statement.status !== 'discarded').map((statement) => [statement.id, statement]));
    const own = this.#transactions.filter((transaction) => live.has(transaction.statementId));
    const oldSystem = (transaction: BankTransactionRecord) => live.get(transaction.statementId)?.format === 'sevdesk';
    return {
      oldSystemStatements: [...live.values()].filter((statement) => statement.format === 'sevdesk').length,
      oldSystemAfter: seam === null ? 0 : own.filter((transaction) => oldSystem(transaction) && transaction.bookingDate > seam).length,
      fileOnOrBefore: seam === null ? 0 : own.filter((transaction) => !oldSystem(transaction) && transaction.bookingDate <= seam).length,
    };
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
        entryReference: input.entryReference ?? null,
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

  async transactionsBooked(bankAccountId: string, from: string, to: string): Promise<readonly BankTransactionRecord[]> {
    return this.#transactions.filter((transaction) => transaction.bankAccountId === bankAccountId && transaction.bookingDate >= from && transaction.bookingDate <= to).map((transaction) => ({ ...transaction }));
  }

  async sumBookedAfter(bankAccountId: string, date: string): Promise<number> {
    return this.#transactions.filter((transaction) => transaction.bankAccountId === bankAccountId && transaction.bookingDate > date).reduce((sum, transaction) => sum + transaction.amount, 0);
  }

  async findTransactionByKey(bankAccountId: string, key: string): Promise<BankTransactionRecord | undefined> {
    const found = this.#transactions.find((transaction) => transaction.bankAccountId === bankAccountId && transaction.dedupeKey === key);
    return found === undefined ? undefined : { ...found };
  }

  async getTransaction(id: string): Promise<BankTransactionRecord | undefined> {
    const found = this.#transactions.find((transaction) => transaction.id === id);
    return found === undefined ? undefined : { ...found };
  }

  async listTransactions(filter: BankTransactionFilter): Promise<readonly BankTransactionRecord[]> {
    const terms = bankSearchTerms(filter.text).map((term) => ({ amount: term.amount, text: fold(term.text), ibanText: fold(term.text.replace(/\s+/g, '')) }));
    await this.#pruneGone();
    const states = new Map<string, TransactionState>();
    for (const t of this.#transactions) states.set(t.id, (await this.#derive(t, filter.startDates)).state);
    const automatic = new Set<string>();
    if (filter.automatic === true) {
      for (const t of this.#transactions) if ((await this.#views(t.id)).some((view) => view.automatic && view.entryStatus !== 'reversed')) automatic.add(t.id);
    }
    const matching = this.#transactions
      .map((transaction, index) => ({ transaction, index }))
      .filter(({ transaction: t }) => {
        if (filter.bankAccountId !== undefined && t.bankAccountId !== filter.bankAccountId) return false;
        if (filter.state !== undefined && states.get(t.id) !== filter.state) return false;
        if (filter.from !== undefined && t.bookingDate < filter.from) return false;
        if (filter.to !== undefined && t.bookingDate > filter.to) return false;
        if (filter.ids !== undefined && !filter.ids.includes(t.id)) return false;
        if (filter.automatic === true && !automatic.has(t.id)) return false;
        if (filter.direction === 'in' && t.amount <= 0) return false;
        if (filter.direction === 'out' && t.amount >= 0) return false;
        if (filter.amountFrom !== undefined && Math.abs(t.amount) < filter.amountFrom) return false;
        if (filter.amountTo !== undefined && Math.abs(t.amount) > filter.amountTo) return false;
        for (const term of terms) {
          const hit =
            (term.amount !== undefined && Math.abs(t.amount) === term.amount) ||
            fold(t.counterpartyName ?? '').includes(term.text) ||
            fold(t.remittance ?? '').includes(term.text) ||
            fold(t.counterpartyIban ?? '').includes(term.ibanText) ||
            fold(this.notes.text(t.id) ?? '').includes(term.text);
          if (!hit) return false;
        }
        return true;
      });
    const direction = filter.order === 'oldest' ? 1 : -1;
    const sort = filter.sort ?? 'date';
    if (sort !== 'date') {
      const keyOf = (t: BankTransactionRecord): string | number | null => {
        if (sort === 'amount') return t.amount;
        const name = t.counterpartyName?.trim() || t.counterpartyIban?.trim();
        return name ? fold(name) : null;
      };
      // A transaction without the value comes last in both directions; ties (and the missing ones among themselves) by order of entry.
      const compare = (a: (typeof matching)[number], b: (typeof matching)[number]): number => {
        const ka = keyOf(a.transaction);
        const kb = keyOf(b.transaction);
        if (ka === null && kb !== null) return 1;
        if (ka !== null && kb === null) return -1;
        if (ka !== null && kb !== null && ka !== kb) return (ka < kb ? -1 : 1) * direction;
        return (a.index - b.index) * direction;
      };
      matching.sort(compare);
      let rows = matching;
      if (filter.afterId !== undefined) {
        // The cursor is looked up among all transactions: one that has left the filter still says where to go on.
        const index = this.#transactions.findIndex((transaction) => transaction.id === filter.afterId);
        const cursor = this.#transactions[index];
        rows = cursor === undefined ? [] : matching.filter((row) => compare(row, { transaction: cursor, index }) > 0);
      }
      return rows.slice(0, filter.limit).map(({ transaction }) => ({ ...transaction }));
    }
    matching.sort((a, b) => direction * (a.transaction.bookingDate === b.transaction.bookingDate ? a.index - b.index : a.transaction.bookingDate < b.transaction.bookingDate ? -1 : 1));
    let start = 0;
    if (filter.afterId !== undefined) {
      const at = matching.findIndex(({ transaction }) => transaction.id === filter.afterId);
      start = at < 0 ? matching.length : at + 1;
    }
    return matching.slice(start, start + filter.limit).map(({ transaction }) => ({ ...transaction }));
  }

  async coverage(bankAccountIds: readonly string[], startDates: ReadonlyMap<string, string>): Promise<readonly BankAccountCoverage[]> {
    await this.#pruneGone();
    const result: BankAccountCoverage[] = [];
    for (const bankAccountId of bankAccountIds) {
      const own = this.#transactions.filter((transaction) => transaction.bankAccountId === bankAccountId);
      const derived = await Promise.all(own.map(async (transaction) => ({ transaction, ...(await this.#derive(transaction, startDates)) })));
      const sum = (rows: readonly { amount: number }[]) => ({ count: rows.length, sum: rows.reduce((total, row) => total + row.amount, 0) });
      const open = derived.filter((row) => row.state === 'open').map((row) => ({ amount: row.openAmount, credit: row.transaction.amount > 0 }));
      const drafted = derived.filter((row) => row.state === 'drafted').map((row) => ({ amount: row.transaction.amount, credit: row.transaction.amount > 0 }));
      const dates = own.map((transaction) => transaction.bookingDate).sort();
      result.push({
        bankAccountId,
        openCredits: sum(open.filter((row) => row.credit)),
        openDebits: sum(open.filter((row) => !row.credit)),
        draftedCredits: sum(drafted.filter((row) => row.credit)),
        draftedDebits: sum(drafted.filter((row) => !row.credit)),
        firstBookingDate: dates[0] ?? null,
        lastBookingDate: dates.at(-1) ?? null,
      });
    }
    return result;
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

  async linkedOfStatement(statementId: string): Promise<number> {
    await this.#pruneGone();
    const ids = new Set(this.#transactions.filter((transaction) => transaction.statementId === statementId).map((transaction) => transaction.id));
    return new Set(this.#matches.filter((match) => ids.has(match.transactionId)).map((match) => match.transactionId)).size;
  }

  async insertMatch(input: NewBankMatch): Promise<BankMatchRecord> {
    await this.#pruneGone();
    const transaction = this.#transactions.find((candidate) => candidate.id === input.transactionId);
    if (transaction === undefined) throw new BankError('unknown_transaction', `There is no bank transaction ${input.transactionId}.`);
    if (input.amount === 0) throw new Error('A link has an amount other than 0.');
    if (transaction.ignoredReason !== null) throw new BankError('transaction_ignored', 'An ignored bank transaction cannot be linked.');
    const status = await this.#environment.entryStatus(input.entryId);
    if (status === 'gone') throw new BankError('unknown_entry', `There is no journal entry ${input.entryId}.`);
    if (status === 'reversed') throw new BankError('entry_not_linkable', 'The entry is reversed.');
    if (this.#matches.some((match) => match.transactionId === input.transactionId && match.entryId === input.entryId)) {
      throw new BankError('already_linked', 'This transaction is linked to this entry already.');
    }
    if (Math.sign(input.amount) !== Math.sign(transaction.amount)) {
      throw new BankError('wrong_direction', `The link (${input.amount}) must have the direction of the transaction (${transaction.amount}).`);
    }
    const covered = (await this.#views(transaction.id)).filter(counts).reduce((sum, link) => sum + link.amount, 0);
    if (Math.abs(covered + input.amount) > Math.abs(transaction.amount)) {
      throw new BankError('amount_exceeds_remaining', `The links would cover ${covered + input.amount} of a transaction of ${transaction.amount}.`);
    }
    const moved = await this.#environment.entryMovement(input.entryId, transaction.bankAccountId);
    if (moved === 0 || Math.sign(moved) !== Math.sign(input.amount)) {
      throw new BankError('amount_exceeds_entry', `The entry moves ${moved} on the ledger account of this bank account, not in the direction of the link (${input.amount}).`);
    }
    const linked = await this.linkedAmountOfEntry(input.entryId, transaction.bankAccountId);
    if (Math.abs(linked + input.amount) > Math.abs(moved)) {
      throw new BankError('amount_exceeds_entry', `The links would cover ${linked + input.amount} of the ${moved} the entry moves on this bank account.`);
    }
    const record: Mutable<BankMatchRecord> = { id: randomUUID(), transactionId: input.transactionId, entryId: input.entryId, amount: input.amount, automatic: input.automatic === true, createdAt: new Date().toISOString(), createdBy: this.actor };
    this.#matches.push(record);
    return { ...record };
  }

  async deleteMatch(transactionId: string, entryId: string): Promise<boolean> {
    const index = this.#matches.findIndex((match) => match.transactionId === transactionId && match.entryId === entryId);
    if (index < 0) return false;
    this.#matches.splice(index, 1);
    return true;
  }

  async matchesOf(transactionIds: readonly string[]): Promise<ReadonlyMap<string, readonly BankMatchView[]>> {
    await this.#pruneGone();
    const result = new Map<string, readonly BankMatchView[]>();
    for (const id of transactionIds) {
      const views = await this.#views(id);
      if (views.length > 0) result.set(id, views);
    }
    return result;
  }

  async transactionsLinkedToEntry(entryId: string): Promise<readonly { readonly transaction: BankTransactionRecord; readonly amount: number }[]> {
    await this.#pruneGone();
    const result: { transaction: BankTransactionRecord; amount: number }[] = [];
    for (const match of this.#matches.filter((candidate) => candidate.entryId === entryId)) {
      const transaction = this.#transactions.find((candidate) => candidate.id === match.transactionId);
      if (transaction !== undefined) result.push({ transaction: { ...transaction }, amount: match.amount });
    }
    return result;
  }

  async entryStatus(entryId: string): Promise<LinkEntryStatus | 'gone'> {
    return this.#environment.entryStatus(entryId);
  }

  async linkedAmountOfEntry(entryId: string, bankAccountId: string): Promise<number> {
    const ids = new Set(this.#transactions.filter((transaction) => transaction.bankAccountId === bankAccountId).map((transaction) => transaction.id));
    return this.#matches.filter((match) => match.entryId === entryId && ids.has(match.transactionId)).reduce((sum, match) => sum + match.amount, 0);
  }

  async linkableEntries(query: LinkableEntriesQuery): Promise<readonly LinkableEntry[]> {
    await this.#pruneGone();
    if (this.#environment.entriesOnAccount === undefined) return [];
    const day = 86_400_000;
    const distanceOf = (date: string): number => Math.abs(Math.round((Date.parse(`${date}T00:00:00Z`) - Date.parse(`${query.nearDate}T00:00:00Z`)) / day));
    const bankTransactionIds = new Set(this.#transactions.filter((transaction) => transaction.bankAccountId === query.bankAccountId).map((transaction) => transaction.id));
    const terms = (query.terms ?? []).map((term) => ({ amount: term.amount, text: fold(term.text) }));
    const found: Array<LinkableEntry & { readonly distance: number }> = [];
    for (const entry of await this.#environment.entriesOnAccount(query.ledgerAccountId)) {
      if (entry.sourceType === 'opening' || entry.reversesEntryId !== null) continue;
      if (entry.moved * query.sign <= 0) continue;
      const status = await this.#environment.entryStatus(entry.id);
      if (status !== 'draft' && status !== 'posted') continue;
      if (this.#matches.some((match) => match.entryId === entry.id && match.transactionId === query.transactionId)) continue;
      const linked = this.#matches.filter((match) => match.entryId === entry.id && bankTransactionIds.has(match.transactionId)).reduce((sum, match) => sum + match.amount, 0);
      const free = entry.moved - linked;
      if (free * query.sign <= 0) continue;
      const distance = distanceOf(entry.entryDate);
      if (query.withinDays !== undefined && distance > query.withinDays) continue;
      const documents = ((await this.#environment.linkableDocuments?.(entry.id)) ?? []).filter((document) => query.documentKinds.includes(document.kind));
      const haystack = fold(
        documents
          .flatMap((document) => (document.kind === 'invoice' ? [document.number, document.name] : [document.documentNumber, document.supplierName, document.paymentReference]))
          .filter((text): text is string => text !== null)
          .join(' '),
      );
      const description = fold(entry.description);
      const hit = terms.every(
        (term) =>
          (term.amount !== undefined && (Math.abs(entry.moved) === term.amount || Math.abs(free) === term.amount)) ||
          description.includes(term.text) ||
          String(entry.sequenceNo ?? '').includes(term.text) ||
          haystack.includes(term.text),
      );
      if (!hit) continue;
      found.push({ entryId: entry.id, sequenceNo: entry.sequenceNo, entryDate: entry.entryDate, status, description: entry.description, sourceType: entry.sourceType, moved: entry.moved, free, documents, distance });
    }
    found.sort((a, b) => a.distance - b.distance || a.entryId.localeCompare(b.entryId));
    return found.slice(0, query.limit).map(({ distance: _distance, ...entry }) => entry);
  }

  async lockTransfers(): Promise<void> {
    // In-memory store runs sequentially within a single event-loop turn.
  }

  async contactsPaidFromIban(counterpartyIban: string): Promise<ReadonlySet<string>> {
    await this.#pruneGone();
    const contacts = new Set<string>();
    const wanted = new Set(this.#transactions.filter((transaction) => transaction.counterpartyIban === counterpartyIban).map((transaction) => transaction.id));
    for (const match of this.#matches.filter((candidate) => wanted.has(candidate.transactionId))) {
      if ((await this.#environment.entryStatus(match.entryId)) !== 'posted') continue;
      const origin = await this.#environment.entryOrigin(match.entryId);
      if (origin?.kind === 'invoice' && origin.contactId !== undefined) contacts.add(origin.contactId);
    }
    return contacts;
  }
}
