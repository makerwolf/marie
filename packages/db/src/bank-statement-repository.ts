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
  type StatementWarning,
} from '@marie/bank';
import type { ParsedEntryDetail } from '@marie/bank';
import { sql, type Kysely, type Selectable } from 'kysely';
import { translateDbError } from './errors.js';
import type { BankStatementTable, BankTransactionTable, Database } from './schema.js';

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
    details: row.details as ParsedEntryDetail[],
    ignoredReason: row.ignored_reason,
    ignoredAt: row.ignored_at === null ? null : row.ignored_at.toISOString(),
    ignoredBy: row.ignored_by_actor_type === null || row.ignored_by_actor_id === null ? null : { type: row.ignored_by_actor_type, id: row.ignored_by_actor_id },
    createdAt: row.created_at.toISOString(),
  };
}

/** `%`, `_` and `\` of a user's text are literal characters in a LIKE pattern. */
const likePattern = (text: string): string => `%${text.replace(/[\\%_]/g, (char) => `\\${char}`)}%`;

const CHUNK = 500;

/** Bank statements and their transactions inside one transaction. Row-level security scopes every query to the tenant. */
export class PgBankStatementRepository implements BankStatementRepository {
  readonly #db: Kysely<Database>;
  readonly #organizationId: string;

  constructor(db: Kysely<Database>, organizationId: string) {
    this.#db = db;
    this.#organizationId = organizationId;
  }

  /** The statement rows with the name of their file. */
  #statements() {
    return this.#db
      .selectFrom('bank_statement')
      .innerJoin('file', (join) => join.onRef('file.id', '=', 'bank_statement.file_id').onRef('file.organization_id', '=', 'bank_statement.organization_id'))
      .selectAll('bank_statement')
      .select('file.original_name as file_name');
  }

  async findFileBySha256(sha256: string): Promise<{ id: string; storageKey: string } | undefined> {
    const row = await this.#db.selectFrom('file').select(['id', 'storage_key']).where('sha256', '=', sha256).executeTakeFirst();
    return row === undefined ? undefined : { id: row.id, storageKey: row.storage_key };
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

  async getTransaction(id: string): Promise<BankTransactionRecord | undefined> {
    const row = await this.#db.selectFrom('bank_transaction').selectAll().where('id', '=', id).executeTakeFirst();
    return row === undefined ? undefined : toTransaction(row);
  }

  async listTransactions(filter: BankTransactionFilter): Promise<readonly BankTransactionRecord[]> {
    const newest = filter.order === 'newest';
    let cursor: { bookingDate: string; id: string } | undefined;
    if (filter.afterId !== undefined) {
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
        if (filter.state === 'open' || filter.state === 'before_start') {
          conditions.push(eb('ignored_reason', 'is', null));
          const compare = filter.state === 'open' ? '>=' : '<';
          conditions.push(eb.or(starts.map(([bankAccountId, startDate]) => eb.and([eb('bank_account_id', '=', bankAccountId), eb('booking_date', compare, startDate)]))));
        }
        if (filter.from !== undefined) conditions.push(eb('booking_date', '>=', filter.from));
        if (filter.to !== undefined) conditions.push(eb('booking_date', '<=', filter.to));
        if (filter.text !== undefined && filter.text.trim() !== '') {
          const text = filter.text.trim();
          conditions.push(
            eb.or([
              eb('counterparty_name', 'ilike', likePattern(text)),
              eb('remittance', 'ilike', likePattern(text)),
              eb('counterparty_iban', 'ilike', likePattern(text.replace(/\s+/g, ''))),
            ]),
          );
        }
        if (cursor !== undefined) {
          conditions.push(
            eb.or([
              eb('booking_date', newest ? '<' : '>', cursor.bookingDate),
              eb.and([eb('booking_date', '=', cursor.bookingDate), eb('id', newest ? '<' : '>', cursor.id)]),
            ]),
          );
        }
        return eb.and(conditions);
      })
      .orderBy('booking_date', newest ? 'desc' : 'asc')
      .orderBy('id', newest ? 'desc' : 'asc')
      .limit(filter.limit);
    return (await query.execute()).map(toTransaction);
  }

  async coverage(bankAccountIds: readonly string[], startDates: ReadonlyMap<string, string>): Promise<readonly BankAccountCoverage[]> {
    const result: BankAccountCoverage[] = [];
    for (const bankAccountId of bankAccountIds) {
      const start = startDates.get(bankAccountId) ?? '0001-01-01';
      const row = (
        await sql<{ credit_count: number; credit_sum: number; debit_count: number; debit_sum: number; first_date: string | null; last_date: string | null }>`
          SELECT count(*) FILTER (WHERE ignored_reason IS NULL AND booking_date >= ${start}::date AND amount > 0)::int AS credit_count,
                 COALESCE(sum(amount) FILTER (WHERE ignored_reason IS NULL AND booking_date >= ${start}::date AND amount > 0), 0)::bigint AS credit_sum,
                 count(*) FILTER (WHERE ignored_reason IS NULL AND booking_date >= ${start}::date AND amount < 0)::int AS debit_count,
                 COALESCE(sum(amount) FILTER (WHERE ignored_reason IS NULL AND booking_date >= ${start}::date AND amount < 0), 0)::bigint AS debit_sum,
                 min(booking_date)::text AS first_date,
                 max(booking_date)::text AS last_date
          FROM bank_transaction WHERE bank_account_id = ${bankAccountId}::uuid`.execute(this.#db)
      ).rows[0];
      result.push({
        bankAccountId,
        openCredits: { count: row?.credit_count ?? 0, sum: Number(row?.credit_sum ?? 0) },
        openDebits: { count: row?.debit_count ?? 0, sum: Number(row?.debit_sum ?? 0) },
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
}
