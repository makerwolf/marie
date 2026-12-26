import {
  BankError,
  originOfDocuments,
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
  type LinkableEntriesQuery,
  type LinkableEntry,
  type LinkableDocument,
  type NewBankFile,
  type NewBankMatch,
  type NewBankStatement,
  type StatementImportResult,
  type NewBankTransaction,
  type StatementWarning,
} from '@marie/bank';
import { bankSearchTerms, type ParsedEntryDetail } from '@marie/bank';
import { sql, type Kysely, type Selectable, type RawBuilder } from 'kysely';
import { noteMatches, PgRecordNotes } from './record-note.js';
import { parseSafeInteger } from './connection.js';
import { translateDbError } from './errors.js';
import { seamConflictsOf } from './seam.js';
import type { BankMatchTable, BankStatementTable, BankTransactionTable, Database } from './schema.js';

type StatementRow = Selectable<BankStatementTable> & { file_name: string };

function toStatement(row: StatementRow): BankStatementRecord {
  return {
    id: row.id,
    bankAccountId: row.bank_account_id,
    fileId: row.file_id,
    fileName: row.file_name,
    format: row.format,
    periodFrom: row.period_from,
    periodTo: row.period_to,
    openingBalance: row.opening_balance,
    closingBalance: row.closing_balance,
    entryCount: row.entry_count,
    addedCount: row.added_count,
    duplicateCount: row.duplicate_count,
    skippedPending: row.skipped_pending,
    skippedBeforeSeam: row.skipped_before_seam,
    skippedAfterSeam: row.skipped_after_seam,
    sourceAccountRef: row.source_account_ref,
    status: row.status,
    warnings: row.warnings as StatementWarning[],
    createdAt: row.created_at.toISOString(),
    createdBy: { type: row.created_by_actor_type, id: row.created_by_actor_id },
  };
}

function toTransaction(row: Selectable<BankTransactionTable>): BankTransactionRecord {
  return {
    id: row.id,
    bankAccountId: row.bank_account_id,
    statementId: row.statement_id,
    dedupeKey: row.dedupe_key,
    bookingDate: row.booking_date,
    valueDate: row.value_date,
    amount: row.amount,
    currency: row.currency.trim(),
    counterpartyName: row.counterparty_name,
    counterpartyIban: row.counterparty_iban,
    remittance: row.remittance,
    endToEndId: row.end_to_end_id,
    bankReference: row.bank_reference,
    entryReference: row.entry_reference,
    details: row.details as ParsedEntryDetail[],
    ignoredReason: row.ignored_reason,
    ignoredAt: row.ignored_at === null ? null : row.ignored_at.toISOString(),
    ignoredBy: row.ignored_by_actor_type === null || row.ignored_by_actor_id === null ? null : { type: row.ignored_by_actor_type, id: row.ignored_by_actor_id },
    createdAt: row.created_at.toISOString(),
  };
}

function toMatch(row: Selectable<BankMatchTable>): BankMatchRecord {
  return {
    id: row.id,
    transactionId: row.transaction_id,
    entryId: row.journal_entry_id,
    amount: Number(row.amount),
    automatic: row.automatic,
    createdAt: row.created_at.toISOString(),
    createdBy: { type: row.created_by_actor_type, id: row.created_by_actor_id },
  };
}

/** `%`, `_` and `\` of a user's text are literal characters in a LIKE pattern. */
const likePattern = (text: string): string => `%${text.replace(/[\\%_]/g, (char) => `\\${char}`)}%`;

const CHUNK = 500;

/** Bank statements and their transactions inside one transaction. Row-level security scopes every query to the tenant. */
export class PgBankStatementRepository implements BankStatementRepository {
  readonly notes: PgRecordNotes;
  readonly #db: Kysely<Database>;
  readonly #organizationId: string;

  constructor(db: Kysely<Database>, organizationId: string) {
    this.#db = db;
    this.#organizationId = organizationId;
    this.notes = new PgRecordNotes(db, organizationId, 'bank_transaction_id');
  }

  /** The statement rows with the name of their file. */
  #statements() {
    return this.#db
      .selectFrom('bank_statement')
      .innerJoin('file', (join) => join.onRef('file.id', '=', 'bank_statement.file_id').onRef('file.organization_id', '=', 'bank_statement.organization_id'))
      .selectAll('bank_statement')
      .select('file.original_name as file_name');
  }

  async findFileBySha256(sha256: string): Promise<{ id: string; storageKey: string; isStatementFile: boolean } | undefined> {
    const row = await this.#db.selectFrom('file').select(['id', 'storage_key']).where('sha256', '=', sha256).executeTakeFirst();
    if (row === undefined) return undefined;
    // A file has one owner: bytes that exist but that no statement (not even a discarded one) holds belong to a receipt or a document.
    const owner = await this.#db.selectFrom('bank_statement').select('id').where('file_id', '=', row.id).limit(1).executeTakeFirst();
    return { id: row.id, storageKey: row.storage_key, isStatementFile: owner !== undefined };
  }

  async insertFile(file: NewBankFile): Promise<{ id: string }> {
    try {
      const row = await this.#db
        .insertInto('file')
        .values({
          organization_id: this.#organizationId,
          sha256: file.sha256,
          size_bytes: file.size,
          mime_type: file.mimeType,
          original_name: file.originalName,
          storage_key: file.storageKey,
          source: file.source,
          retain_until: file.retainUntil,
        })
        .returning('id')
        .executeTakeFirstOrThrow();
      return { id: row.id };
    } catch (error) {
      throw translateDbError(error);
    }
  }

  async findStatementByFile(bankAccountId: string, fileId: string): Promise<BankStatementRecord | undefined> {
    const row = await this.#statements().where('bank_statement.bank_account_id', '=', bankAccountId).where('bank_statement.file_id', '=', fileId).where('bank_statement.status', '<>', 'discarded').executeTakeFirst();
    return row === undefined ? undefined : toStatement(row);
  }

  async insertStatement(input: NewBankStatement): Promise<BankStatementRecord> {
    try {
      const row = await this.#db
        .insertInto('bank_statement')
        .values({
          organization_id: this.#organizationId,
          bank_account_id: input.bankAccountId,
          file_id: input.fileId,
          format: input.format,
          period_from: input.periodFrom,
          period_to: input.periodTo,
          opening_balance: input.openingBalance,
          closing_balance: input.closingBalance,
          entry_count: null,
          added_count: null,
          duplicate_count: null,
          skipped_pending: null,
          skipped_before_seam: null,
          skipped_after_seam: null,
          source_account_ref: input.sourceAccountRef ?? null,
        })
        .returning('id')
        .executeTakeFirstOrThrow();
      return (await this.getStatement(row.id)) as BankStatementRecord;
    } catch (error) {
      throw translateDbError(error);
    }
  }

  async markImported(id: string, result: StatementImportResult): Promise<BankStatementRecord> {
    try {
      const row = await this.#db
        .updateTable('bank_statement')
        .set({
          status: 'imported',
          period_from: result.periodFrom,
          period_to: result.periodTo,
          opening_balance: result.openingBalance,
          closing_balance: result.closingBalance,
          entry_count: result.entryCount,
          added_count: result.addedCount,
          duplicate_count: result.duplicateCount,
          skipped_pending: result.skippedPending,
          skipped_before_seam: result.skippedBeforeSeam,
          skipped_after_seam: result.skippedAfterSeam,
          warnings: JSON.stringify(result.warnings),
        })
        .where('id', '=', id)
        .returning('id')
        .executeTakeFirst();
      if (row === undefined) throw new BankError('unknown_statement', `There is no bank statement ${id}.`);
      return (await this.getStatement(id)) as BankStatementRecord;
    } catch (error) {
      throw translateDbError(error);
    }
  }

  async getStatement(id: string): Promise<BankStatementRecord | undefined> {
    const row = await this.#statements().where('bank_statement.id', '=', id).executeTakeFirst();
    return row === undefined ? undefined : toStatement(row);
  }

  async listStatements(filter: BankStatementFilter): Promise<readonly BankStatementRecord[]> {
    let query = this.#statements();
    if (filter.bankAccountId !== undefined) query = query.where('bank_statement.bank_account_id', '=', filter.bankAccountId);
    return (await query.orderBy('bank_statement.id', 'desc').execute()).map(toStatement);
  }

  async latestClosingBefore(bankAccountId: string, periodFrom: string): Promise<BankStatementRecord | undefined> {
    const row = await this.#statements()
      .where('bank_statement.bank_account_id', '=', bankAccountId)
      .where('bank_statement.status', '=', 'imported')
      .where('bank_statement.closing_balance', 'is not', null)
      .where('bank_statement.period_to', '<=', periodFrom)
      .orderBy('bank_statement.period_to', 'desc')
      .orderBy('bank_statement.id', 'desc')
      .limit(1)
      .executeTakeFirst();
    return row === undefined ? undefined : toStatement(row);
  }

  async discardStatement(id: string): Promise<{ statement: BankStatementRecord; deleted: number }> {
    try {
      // The statement first: the guard lets a transaction go only once its statement is discarded.
      const row = await this.#db.updateTable('bank_statement').set({ status: 'discarded' }).where('id', '=', id).returning('id').executeTakeFirst();
      if (row === undefined) throw new BankError('unknown_statement', `There is no bank statement ${id}.`);
      const deleted = await this.#db.deleteFrom('bank_transaction').where('statement_id', '=', id).executeTakeFirst();
      return { statement: (await this.getStatement(id)) as BankStatementRecord, deleted: Number(deleted.numDeletedRows) };
    } catch (error) {
      throw translateDbError(error);
    }
  }

  async seamConflicts(bankAccountId: string, seam: string | null): Promise<{ oldSystemAfter: number; fileOnOrBefore: number; oldSystemStatements: number }> {
    return seamConflictsOf(this.#db, bankAccountId, seam);
  }

  async existingKeys(bankAccountId: string, keys: readonly string[]): Promise<ReadonlySet<string>> {
    const found = new Set<string>();
    for (let i = 0; i < keys.length; i += CHUNK) {
      const rows = await this.#db
        .selectFrom('bank_transaction')
        .select('dedupe_key')
        .where('bank_account_id', '=', bankAccountId)
        .where('dedupe_key', 'in', keys.slice(i, i + CHUNK))
        .execute();
      for (const row of rows) found.add(row.dedupe_key);
    }
    return found;
  }

  async insertTransactions(inputs: readonly NewBankTransaction[]): Promise<readonly BankTransactionRecord[]> {
    const created: BankTransactionRecord[] = [];
    try {
      for (let i = 0; i < inputs.length; i += CHUNK) {
        const rows = await this.#db
          .insertInto('bank_transaction')
          .values(
            inputs.slice(i, i + CHUNK).map((input) => ({
              organization_id: this.#organizationId,
              bank_account_id: input.bankAccountId,
              statement_id: input.statementId,
              dedupe_key: input.dedupeKey,
              booking_date: input.bookingDate,
              value_date: input.valueDate,
              amount: input.amount,
              currency: input.currency,
              counterparty_name: input.counterpartyName,
              counterparty_iban: input.counterpartyIban,
              remittance: input.remittance,
              end_to_end_id: input.endToEndId,
              bank_reference: input.bankReference,
              entry_reference: input.entryReference ?? null,
              details: JSON.stringify(input.details),
              ignored_reason: null,
              ignored_at: null,
              ignored_by_actor_type: null,
              ignored_by_actor_id: null,
            })),
          )
          .returningAll()
          .execute();
        created.push(...rows.map(toTransaction));
      }
    } catch (error) {
      throw translateDbError(error);
    }
    return created;
  }

  async transactionsBooked(bankAccountId: string, from: string, to: string): Promise<readonly BankTransactionRecord[]> {
    const rows = await this.#db.selectFrom('bank_transaction').selectAll().where('bank_account_id', '=', bankAccountId).where('booking_date', '>=', from).where('booking_date', '<=', to).execute();
    return rows.map(toTransaction);
  }

  async sumBookedAfter(bankAccountId: string, date: string): Promise<number> {
    const row = await sql<{ total: string }>`SELECT coalesce(sum(amount), 0)::text AS total FROM bank_transaction WHERE bank_account_id = ${bankAccountId} AND booking_date > ${date}`.execute(this.#db);
    return parseSafeInteger(row.rows[0]?.total ?? '0');
  }

  async findTransactionByKey(bankAccountId: string, key: string): Promise<BankTransactionRecord | undefined> {
    const row = await this.#db.selectFrom('bank_transaction').selectAll().where('bank_account_id', '=', bankAccountId).where('dedupe_key', '=', key).executeTakeFirst();
    return row === undefined ? undefined : toTransaction(row);
  }

  async getTransaction(id: string): Promise<BankTransactionRecord | undefined> {
    const row = await this.#db.selectFrom('bank_transaction').selectAll().where('id', '=', id).executeTakeFirst();
    return row === undefined ? undefined : toTransaction(row);
  }

  async listTransactions(filter: BankTransactionFilter): Promise<readonly BankTransactionRecord[]> {
    const newest = filter.order === 'newest';
    const sort = filter.sort ?? 'date';
    // Sorted by name or amount (null: neither name nor IBAN): text folded (lower case, without accents, ß as ss), compared bytewise.
    const key: RawBuilder<string | number | null> | undefined =
      sort === 'date'
        ? undefined
        : sort === 'amount'
          ? sql`bank_transaction.amount::bigint`
          : sql`(replace(lower(unaccent(COALESCE(NULLIF(btrim(bank_transaction.counterparty_name), ''), NULLIF(btrim(bank_transaction.counterparty_iban), '')))), 'ß', 'ss') COLLATE "C")`;
    // The cursor row is looked up by id alone: one that has left the filter (booked meanwhile) still says where to go on.
    let after: RawBuilder<boolean> | undefined;
    if (key !== undefined && filter.afterId !== undefined) {
      const row = await this.#db.selectFrom('bank_transaction').select(sql<string | null>`${key}::text`.as('key')).where('id', '=', filter.afterId).executeTakeFirst();
      if (row === undefined) return [];
      const cursorKey = sort === 'amount' ? sql`${row.key}::bigint` : sql`${row.key}::text COLLATE "C"`;
      after =
        row.key === null
          ? sql<boolean>`(${key} IS NULL AND bank_transaction.id ${newest ? sql`<` : sql`>`} ${filter.afterId}::uuid)`
          : newest
            ? sql<boolean>`(${key} < ${cursorKey} OR (${key} = ${cursorKey} AND bank_transaction.id < ${filter.afterId}::uuid) OR ${key} IS NULL)`
            : sql<boolean>`(${key} > ${cursorKey} OR (${key} = ${cursorKey} AND bank_transaction.id > ${filter.afterId}::uuid) OR ${key} IS NULL)`;
    }
    let cursor: { bookingDate: string; id: string } | undefined;
    if (key === undefined && filter.afterId !== undefined) {
      const row = await this.#db.selectFrom('bank_transaction').select(['booking_date', 'id']).where('id', '=', filter.afterId).executeTakeFirst();
      if (row === undefined) return [];
      cursor = { bookingDate: row.booking_date, id: row.id };
    }
    const starts = [...filter.startDates.entries()];
    const query = this.#db
      .selectFrom('bank_transaction')
      .selectAll()
      .where((eb) => {
        const conditions = [];
        if (filter.bankAccountId !== undefined) conditions.push(eb('bank_account_id', '=', filter.bankAccountId));
        if (filter.state === 'ignored') conditions.push(eb('ignored_reason', 'is not', null));
        if (filter.state !== undefined && filter.state !== 'ignored') {
          conditions.push(eb('ignored_reason', 'is', null));
          const compare = filter.state === 'before_start' ? '<' : '>=';
          conditions.push(eb.or(starts.map(([bankAccountId, startDate]) => eb.and([eb('bank_account_id', '=', bankAccountId), eb('booking_date', compare, startDate)]))));
          // covered: what the links that count add up to (0019); drafted and matched are the covered ones, told apart by a draft entry
          if (filter.state === 'open') conditions.push(sql<boolean>`bank_transaction_covered(bank_transaction.organization_id, bank_transaction.id) <> bank_transaction.amount`);
          if (filter.state === 'drafted' || filter.state === 'matched') {
            conditions.push(sql<boolean>`bank_transaction_covered(bank_transaction.organization_id, bank_transaction.id) = bank_transaction.amount`);
            conditions.push(sql<boolean>`${filter.state === 'drafted' ? sql`` : sql`NOT `}bank_transaction_has_draft(bank_transaction.organization_id, bank_transaction.id)`);
          }
        }
        if (filter.automatic === true) conditions.push(sql<boolean>`EXISTS (SELECT FROM bank_match am WHERE am.organization_id = bank_transaction.organization_id AND am.transaction_id = bank_transaction.id AND am.automatic AND bank_match_entry_counts(am.organization_id, am.journal_entry_id))`);
        if (filter.ids !== undefined) conditions.push(filter.ids.length === 0 ? sql<boolean>`false` : eb('id', 'in', [...filter.ids]));
        if (filter.from !== undefined) conditions.push(eb('booking_date', '>=', filter.from));
        if (filter.to !== undefined) conditions.push(eb('booking_date', '<=', filter.to));
        if (filter.direction === 'in') conditions.push(eb('amount', '>', 0));
        if (filter.direction === 'out') conditions.push(eb('amount', '<', 0));
        if (filter.amountFrom !== undefined) conditions.push(sql<boolean>`abs(amount) >= ${filter.amountFrom}`);
        if (filter.amountTo !== undefined) conditions.push(sql<boolean>`abs(amount) <= ${filter.amountTo}`);
        for (const term of bankSearchTerms(filter.text)) {
          const hits = [
            sql<boolean>`unaccent(counterparty_name) ILIKE unaccent(${likePattern(term.text)})`,
            sql<boolean>`unaccent(remittance) ILIKE unaccent(${likePattern(term.text)})`,
            sql<boolean>`unaccent(counterparty_iban) ILIKE unaccent(${likePattern(term.text.replace(/\s+/g, ''))})`,
          ];
          hits.push(noteMatches('bank_transaction_id', 'bank_transaction.organization_id', 'bank_transaction.id', likePattern(term.text)));
          if (term.amount !== undefined) hits.push(sql<boolean>`abs(amount) = ${term.amount}`);
          conditions.push(eb.or(hits));
        }
        if (cursor !== undefined) {
          conditions.push(
            eb.or([
              eb('booking_date', newest ? '<' : '>', cursor.bookingDate),
              eb.and([eb('booking_date', '=', cursor.bookingDate), eb('id', newest ? '<' : '>', cursor.id)]),
            ]),
          );
        }
        if (after !== undefined) conditions.push(after);
        return eb.and(conditions);
      })
      .$if(key === undefined, (qb) => qb.orderBy('booking_date', newest ? 'desc' : 'asc'))
      .$if(key !== undefined, (qb) => qb.orderBy(key!, (ob) => (newest ? ob.desc() : ob.asc()).nullsLast()))
      .orderBy('id', newest ? 'desc' : 'asc')
      .limit(filter.limit);
    return (await query.execute()).map(toTransaction);
  }

  async coverage(bankAccountIds: readonly string[], startDates: ReadonlyMap<string, string>): Promise<readonly BankAccountCoverage[]> {
    const result: BankAccountCoverage[] = [];
    for (const bankAccountId of bankAccountIds) {
      const start = startDates.get(bankAccountId) ?? '0001-01-01';
      const row = (
        await sql<{
          credit_count: number;
          credit_sum: number;
          debit_count: number;
          debit_sum: number;
          drafted_credit_count: number;
          drafted_credit_sum: number;
          drafted_debit_count: number;
          drafted_debit_sum: number;
          first_date: string | null;
          last_date: string | null;
        }>`
          WITH t AS (
            SELECT amount, booking_date, ignored_reason,
                   bank_transaction_covered(organization_id, id) AS covered,
                   bank_transaction_has_draft(organization_id, id) AS has_draft
            FROM bank_transaction WHERE bank_account_id = ${bankAccountId}::uuid
          )
          SELECT count(*) FILTER (WHERE ignored_reason IS NULL AND booking_date >= ${start}::date AND covered <> amount AND amount > 0)::int AS credit_count,
                 COALESCE(sum(amount - covered) FILTER (WHERE ignored_reason IS NULL AND booking_date >= ${start}::date AND covered <> amount AND amount > 0), 0)::bigint AS credit_sum,
                 count(*) FILTER (WHERE ignored_reason IS NULL AND booking_date >= ${start}::date AND covered <> amount AND amount < 0)::int AS debit_count,
                 COALESCE(sum(amount - covered) FILTER (WHERE ignored_reason IS NULL AND booking_date >= ${start}::date AND covered <> amount AND amount < 0), 0)::bigint AS debit_sum,
                 count(*) FILTER (WHERE ignored_reason IS NULL AND booking_date >= ${start}::date AND covered = amount AND has_draft AND amount > 0)::int AS drafted_credit_count,
                 COALESCE(sum(amount) FILTER (WHERE ignored_reason IS NULL AND booking_date >= ${start}::date AND covered = amount AND has_draft AND amount > 0), 0)::bigint AS drafted_credit_sum,
                 count(*) FILTER (WHERE ignored_reason IS NULL AND booking_date >= ${start}::date AND covered = amount AND has_draft AND amount < 0)::int AS drafted_debit_count,
                 COALESCE(sum(amount) FILTER (WHERE ignored_reason IS NULL AND booking_date >= ${start}::date AND covered = amount AND has_draft AND amount < 0), 0)::bigint AS drafted_debit_sum,
                 min(booking_date)::text AS first_date,
                 max(booking_date)::text AS last_date
          FROM t`.execute(this.#db)
      ).rows[0];
      result.push({
        bankAccountId,
        openCredits: { count: row?.credit_count ?? 0, sum: parseSafeInteger(row?.credit_sum) },
        openDebits: { count: row?.debit_count ?? 0, sum: parseSafeInteger(row?.debit_sum) },
        draftedCredits: { count: row?.drafted_credit_count ?? 0, sum: parseSafeInteger(row?.drafted_credit_sum) },
        draftedDebits: { count: row?.drafted_debit_count ?? 0, sum: parseSafeInteger(row?.drafted_debit_sum) },
        firstBookingDate: row?.first_date ?? null,
        lastBookingDate: row?.last_date ?? null,
      });
    }
    return result;
  }

  async ignoredOfStatement(statementId: string): Promise<number> {
    const row = await this.#db
      .selectFrom('bank_transaction')
      .select((eb) => eb.fn.countAll<number>().as('n'))
      .where('statement_id', '=', statementId)
      .where('ignored_reason', 'is not', null)
      .executeTakeFirstOrThrow();
    return Number(row.n);
  }

  async setIgnored(id: string, mark: { readonly reason: string; readonly at: Date; readonly by: ActorRef } | null): Promise<BankTransactionRecord> {
    try {
      const row = await this.#db
        .updateTable('bank_transaction')
        .set(
          mark === null
            ? { ignored_reason: null, ignored_at: null, ignored_by_actor_type: null, ignored_by_actor_id: null }
            : { ignored_reason: mark.reason, ignored_at: mark.at, ignored_by_actor_type: mark.by.type, ignored_by_actor_id: mark.by.id },
        )
        .where('id', '=', id)
        .returningAll()
        .executeTakeFirst();
      if (row === undefined) throw new BankError('unknown_transaction', `There is no bank transaction ${id}.`);
      return toTransaction(row);
    } catch (error) {
      throw translateDbError(error);
    }
  }

  async linkedOfStatement(statementId: string): Promise<number> {
    const row = (
      await sql<{ n: number }>`
        SELECT count(DISTINCT m.transaction_id)::int AS n FROM bank_match m
        JOIN bank_transaction t ON t.organization_id = m.organization_id AND t.id = m.transaction_id
        WHERE t.statement_id = ${statementId}::uuid`.execute(this.#db)
    ).rows[0];
    return Number(row?.n ?? 0);
  }

  async insertMatch(input: NewBankMatch): Promise<BankMatchRecord> {
    try {
      const row = await this.#db
        .insertInto('bank_match')
        .values({ organization_id: this.#organizationId, transaction_id: input.transactionId, journal_entry_id: input.entryId, amount: input.amount, automatic: input.automatic === true })
        .returningAll()
        .executeTakeFirstOrThrow();
      return toMatch(row);
    } catch (error) {
      throw translateDbError(error);
    }
  }

  async deleteMatch(transactionId: string, entryId: string): Promise<boolean> {
    try {
      const deleted = await this.#db.deleteFrom('bank_match').where('transaction_id', '=', transactionId).where('journal_entry_id', '=', entryId).executeTakeFirst();
      return Number(deleted.numDeletedRows) > 0;
    } catch (error) {
      throw translateDbError(error);
    }
  }

  async matchesOf(transactionIds: readonly string[]): Promise<ReadonlyMap<string, readonly BankMatchView[]>> {
    const result = new Map<string, BankMatchView[]>();
    for (let i = 0; i < transactionIds.length; i += CHUNK) {
      const ids = transactionIds.slice(i, i + CHUNK);
      if (ids.length === 0) continue;
      const rows = (
        await sql<{
          id: string;
          transaction_id: string;
          journal_entry_id: string;
          amount: string | number;
          automatic: boolean;
          created_at: Date;
          created_by_actor_type: string;
          created_by_actor_id: string;
          entry_status: LinkEntryStatus;
          documents: Array<{ kind: 'invoice'; id: string; number: string | null } | { kind: 'receipt'; id: string; documentNumber: string | null; supplierName: string | null }>;
        }>`
          SELECT m.id, m.transaction_id, m.journal_entry_id, m.amount, m.automatic, m.created_at, m.created_by_actor_type, m.created_by_actor_id,
                 CASE WHEN e.status = 'draft' THEN 'draft'
                      WHEN EXISTS (SELECT FROM journal_entry r WHERE r.organization_id = e.organization_id AND r.reverses_entry_id = e.id AND r.status = 'posted') THEN 'reversed'
                      ELSE 'posted' END AS entry_status,
                 o.documents
          FROM bank_match m
          JOIN journal_entry e ON e.organization_id = m.organization_id AND e.id = m.journal_entry_id
          LEFT JOIN LATERAL (
            -- every document of the entry once, in the order of its first line (a settlement has several)
            SELECT COALESCE(jsonb_agg(x.doc ORDER BY x.first_position, x.id), '[]'::jsonb) AS documents
            FROM (
              SELECT l.document_id AS id, min(l.position) AS first_position,
                     jsonb_build_object('kind', 'invoice', 'id', l.document_id, 'number', d.number) AS doc
              FROM journal_line l
              JOIN document d ON d.organization_id = l.organization_id AND d.id = l.document_id
              WHERE l.organization_id = m.organization_id AND l.entry_id = m.journal_entry_id AND l.document_id IS NOT NULL
              GROUP BY l.document_id, d.number
              UNION ALL
              SELECT l.receipt_id AS id, min(l.position) AS first_position,
                     jsonb_build_object('kind', 'receipt', 'id', l.receipt_id, 'documentNumber', r.document_number, 'supplierName', r.supplier_name) AS doc
              FROM journal_line l
              JOIN receipt r ON r.organization_id = l.organization_id AND r.id = l.receipt_id
              WHERE l.organization_id = m.organization_id AND l.entry_id = m.journal_entry_id AND l.receipt_id IS NOT NULL
              GROUP BY l.receipt_id, r.document_number, r.supplier_name
            ) x
          ) o ON true
          WHERE m.transaction_id = ANY(${ids}::uuid[])
          ORDER BY m.id`.execute(this.#db)
      ).rows;
      for (const row of rows) {
        const documents = row.documents;
        const view: BankMatchView = {
          id: row.id,
          transactionId: row.transaction_id,
          entryId: row.journal_entry_id,
          amount: Number(row.amount),
          automatic: row.automatic,
          createdAt: row.created_at.toISOString(),
          createdBy: { type: row.created_by_actor_type, id: row.created_by_actor_id },
          entryStatus: row.entry_status,
          origin: originOfDocuments(documents),
          documents,
        };
        result.set(row.transaction_id, [...(result.get(row.transaction_id) ?? []), view]);
      }
    }
    return result;
  }

  async transactionsLinkedToEntry(entryId: string): Promise<readonly { readonly transaction: BankTransactionRecord; readonly amount: number }[]> {
    const rows = await this.#db
      .selectFrom('bank_match as m')
      .innerJoin('bank_transaction as t', (join) => join.onRef('t.organization_id', '=', 'm.organization_id').onRef('t.id', '=', 'm.transaction_id'))
      .selectAll('t')
      .select(['m.amount as match_amount', 'm.id as match_id'])
      .where('m.journal_entry_id', '=', entryId)
      .orderBy('m.id')
      .execute();
    return rows.map((row) => ({ transaction: toTransaction(row), amount: Number(row.match_amount) }));
  }

  async entryStatus(entryId: string): Promise<LinkEntryStatus | 'gone'> {
    const row = (
      await sql<{ status: LinkEntryStatus }>`
        SELECT CASE WHEN e.status = 'draft' THEN 'draft'
                    WHEN EXISTS (SELECT FROM journal_entry r WHERE r.organization_id = e.organization_id AND r.reverses_entry_id = e.id AND r.status = 'posted') THEN 'reversed'
                    ELSE 'posted' END AS status
        FROM journal_entry e WHERE e.id = ${entryId}::uuid`.execute(this.#db)
    ).rows[0];
    return row?.status ?? 'gone';
  }

  async linkedAmountOfEntry(entryId: string, bankAccountId: string): Promise<number> {
    const row = (
      await sql<{ total: string | number }>`
        SELECT COALESCE(sum(m.amount), 0)::bigint AS total FROM bank_match m
        JOIN bank_transaction t ON t.organization_id = m.organization_id AND t.id = m.transaction_id
        WHERE m.journal_entry_id = ${entryId}::uuid AND t.bank_account_id = ${bankAccountId}::uuid`.execute(this.#db)
    ).rows[0];
    return parseSafeInteger(row?.total);
  }

  async linkableEntries(query: LinkableEntriesQuery): Promise<readonly LinkableEntry[]> {
    const org = this.#organizationId;
    const window =
      query.withinDays === undefined ? sql`` : sql`AND e.entry_date BETWEEN (${query.nearDate}::date - ${query.withinDays}::int) AND (${query.nearDate}::date + ${query.withinDays}::int)`;
    const termChecks = (query.terms ?? []).map((term) => {
      const pattern = likePattern(term.text);
      const amount = term.amount === undefined ? sql`` : sql` OR abs(d.moved) = ${term.amount} OR abs(d.moved - d.linked) = ${term.amount}`;
      return sql`(unaccent(d.description) ILIKE unaccent(${pattern}) OR COALESCE(d.sequence_no::text, '') ILIKE ${pattern} OR unaccent(d.haystack) ILIKE unaccent(${pattern})${amount})`;
    });
    const termFilter = termChecks.length === 0 ? sql`` : sql`WHERE ${sql.join(termChecks, sql` AND `)}`;
    const rows = (
      await sql<{
        entry_id: string;
        sequence_no: number | null;
        entry_date: string;
        status: 'draft' | 'posted';
        description: string;
        source_type: string;
        moved: string | number;
        linked: string | number;
        documents: LinkableDocument[];
      }>`
        WITH g AS (
          SELECT e.id AS entry_id, e.sequence_no, e.entry_date::text AS entry_date, e.status, e.description, e.source_type,
                 sum(l.amount)::bigint AS moved,
                 COALESCE((SELECT sum(m.amount) FROM bank_match m
                           JOIN bank_transaction t ON t.organization_id = m.organization_id AND t.id = m.transaction_id
                           WHERE m.organization_id = e.organization_id AND m.journal_entry_id = e.id AND t.bank_account_id = ${query.bankAccountId}::uuid), 0)::bigint AS linked,
                 abs(e.entry_date - ${query.nearDate}::date) AS distance
          FROM journal_entry e
          JOIN journal_line l ON l.organization_id = e.organization_id AND l.entry_id = e.id AND l.account_id = ${query.ledgerAccountId}::uuid
          WHERE e.organization_id = ${org}::uuid
            AND e.source_type <> 'opening'
            AND e.reverses_entry_id IS NULL
            AND NOT EXISTS (SELECT FROM journal_entry r WHERE r.organization_id = e.organization_id AND r.reverses_entry_id = e.id AND r.status = 'posted')
            AND NOT EXISTS (SELECT FROM bank_match own WHERE own.organization_id = e.organization_id AND own.journal_entry_id = e.id AND own.transaction_id = ${query.transactionId}::uuid)
            ${window}
          GROUP BY e.id
          HAVING sum(l.amount) * ${query.sign} > 0
        ), c AS (
          SELECT * FROM g WHERE (moved - linked) * ${query.sign} > 0
        ), d AS (
          SELECT c.*, o.documents, o.haystack
          FROM c
          LEFT JOIN LATERAL (
            -- every document of the entry once, in the order of its first line
            SELECT COALESCE(jsonb_agg(x.doc ORDER BY x.first_position, x.id), '[]'::jsonb) AS documents,
                   COALESCE(string_agg(x.text, ' '), '') AS haystack
            FROM (
              SELECT l.document_id AS id, min(l.position) AS first_position,
                     jsonb_build_object('kind', 'invoice', 'id', l.document_id, 'number', d.number, 'name', k.name) AS doc,
                     concat_ws(' ', d.number, k.name) AS text
              FROM journal_line l
              JOIN document d ON d.organization_id = l.organization_id AND d.id = l.document_id
              LEFT JOIN contact k ON k.organization_id = d.organization_id AND k.id = d.contact_id
              WHERE l.organization_id = ${org}::uuid AND l.entry_id = c.entry_id AND l.document_id IS NOT NULL AND ${query.documentKinds.includes('invoice')}::boolean
              GROUP BY l.document_id, d.number, k.name
              UNION ALL
              SELECT l.receipt_id AS id, min(l.position) AS first_position,
                     jsonb_build_object('kind', 'receipt', 'id', l.receipt_id, 'documentNumber', r.document_number, 'supplierName', r.supplier_name,
                                        'paymentReference', r.payment_hints->>'reference', 'iban', r.payment_hints->>'iban') AS doc,
                     concat_ws(' ', r.document_number, r.supplier_name, r.payment_hints->>'reference') AS text
              FROM journal_line l
              JOIN receipt r ON r.organization_id = l.organization_id AND r.id = l.receipt_id
              WHERE l.organization_id = ${org}::uuid AND l.entry_id = c.entry_id AND l.receipt_id IS NOT NULL AND ${query.documentKinds.includes('receipt')}::boolean
              GROUP BY l.receipt_id, r.document_number, r.supplier_name, r.payment_hints
            ) x
          ) o ON true
        )
        SELECT d.* FROM d
        ${termFilter}
        ORDER BY d.distance, d.entry_id
        LIMIT ${query.limit}`.execute(this.#db)
    ).rows;
    return rows
      .map((row) => {
        const moved = parseSafeInteger(row.moved);
        return {
          entryId: row.entry_id,
          sequenceNo: row.sequence_no,
          entryDate: row.entry_date,
          status: row.status,
          description: row.description,
          sourceType: row.source_type,
          moved,
          free: moved - parseSafeInteger(row.linked),
          documents: row.documents,
        };
      })
      .filter((entry) => entry.free * query.sign > 0);
  }

  async lockTransfers(): Promise<void> {
    await sql`SELECT pg_advisory_xact_lock(hashtextextended(${`bank-transfers:${this.#organizationId}`}, 0))`.execute(this.#db);
  }

  async contactsPaidFromIban(counterpartyIban: string): Promise<ReadonlySet<string>> {
    const rows = (
      await sql<{ contact_id: string }>`
        SELECT DISTINCT d.contact_id FROM bank_transaction t
        JOIN bank_match m ON m.organization_id = t.organization_id AND m.transaction_id = t.id
        JOIN journal_entry e ON e.organization_id = m.organization_id AND e.id = m.journal_entry_id AND e.status = 'posted'
          AND NOT EXISTS (SELECT FROM journal_entry r WHERE r.organization_id = e.organization_id AND r.reverses_entry_id = e.id AND r.status = 'posted')
        JOIN journal_line l ON l.organization_id = e.organization_id AND l.entry_id = e.id AND l.document_id IS NOT NULL
        JOIN document d ON d.organization_id = l.organization_id AND d.id = l.document_id AND d.type = 'invoice'
        WHERE t.counterparty_iban = ${counterpartyIban}`.execute(this.#db)
    ).rows;
    return new Set(rows.map((row) => row.contact_id));
  }
}
