import { BankError, type BankConnectionRecord, type BankConnectionRepository, type BankFetchRecord, type BankRenewal, type NewBankConnection } from '@marie/bank';
import { sql, type Kysely, type Selectable } from 'kysely';
import { translateDbError } from './errors.js';
import type { BankConnectionTable, Database } from './schema.js';

type Row = Selectable<BankConnectionTable>;

const toRecord = (row: Row): BankConnectionRecord => ({
  id: row.id,
  bankAccountId: row.bank_account_id,
  provider: row.provider,
  providerBankId: row.provider_bank_id,
  bankName: row.bank_name,
  iban: row.iban,
  currency: row.currency.trim(),
  connectionSealed: row.connection_sealed === null ? null : new Uint8Array(row.connection_sealed),
  status: row.status,
  fetchedFrom: row.fetched_from,
  consentUntil: row.consent_until,
  lastDay: row.last_day,
  lastFetchAt: row.last_fetch_at === null ? null : row.last_fetch_at.toISOString(),
  lastFetchResult: row.last_fetch_result,
  lastBookingDate: row.last_booking_date,
  createdAt: row.created_at.toISOString(),
  createdBy: { type: row.created_by_actor_type, id: row.created_by_actor_id },
  updatedAt: row.updated_at.toISOString(),
  endedAt: row.ended_at === null ? null : row.ended_at.toISOString(),
  endedBy: row.ended_by_actor_type === null || row.ended_by_actor_id === null ? null : { type: row.ended_by_actor_type, id: row.ended_by_actor_id },
});

/** Bank connections inside one transaction. Row-level security scopes every query to the tenant. */
export class PgBankConnectionRepository implements BankConnectionRepository {
  readonly #db: Kysely<Database>;
  readonly #organizationId: string;

  constructor(db: Kysely<Database>, organizationId: string) {
    this.#db = db;
    this.#organizationId = organizationId;
  }

  async list(): Promise<readonly BankConnectionRecord[]> {
    return (await this.#db.selectFrom('bank_connection').selectAll().orderBy('created_at', 'desc').orderBy('id', 'desc').execute()).map(toRecord);
  }

  async findOpen(bankAccountId: string): Promise<BankConnectionRecord | undefined> {
    const row = await this.#db.selectFrom('bank_connection').selectAll().where('bank_account_id', '=', bankAccountId).where('status', '<>', 'ended').executeTakeFirst();
    return row === undefined ? undefined : toRecord(row);
  }

  async insert(input: NewBankConnection): Promise<BankConnectionRecord> {
    try {
      const row = await this.#db
        .insertInto('bank_connection')
        .values({
          organization_id: this.#organizationId,
          bank_account_id: input.bankAccountId,
          provider: input.provider,
          provider_bank_id: input.providerBankId,
          bank_name: input.bankName,
          iban: input.iban,
          currency: input.currency,
          connection_sealed: Buffer.from(input.connectionSealed),
          status: 'active',
          fetched_from: input.fetchedFrom,
          consent_until: input.consentUntil,
        })
        .returningAll()
        .executeTakeFirstOrThrow();
      return toRecord(row);
    } catch (error) {
      throw translateDbError(error);
    }
  }

  async recordFetch(id: string, fetch: BankFetchRecord): Promise<BankConnectionRecord> {
    try {
      const row = await this.#db
        .updateTable('bank_connection')
        .set({
          last_fetch_at: fetch.at,
          last_fetch_result: fetch.result,
          ...(fetch.connectionSealed !== undefined && { connection_sealed: Buffer.from(fetch.connectionSealed) }),
          ...(fetch.status !== undefined && { status: fetch.status }),
          // forward only: a fetch never moves the newest booking date back
          ...(fetch.lastBookingDate !== undefined && { last_booking_date: sql<string>`greatest(last_booking_date, ${fetch.lastBookingDate}::date)` }),
        })
        .where('id', '=', id)
        .where('status', '<>', 'ended')
        .returningAll()
        .executeTakeFirst();
      if (row === undefined) throw new BankError('unknown_bank_connection', 'There is no open connection.');
      return toRecord(row);
    } catch (error) {
      throw translateDbError(error);
    }
  }

  async renew(id: string, renewal: BankRenewal): Promise<BankConnectionRecord> {
    try {
      const row = await this.#db
        .updateTable('bank_connection')
        .set({ connection_sealed: Buffer.from(renewal.connectionSealed), status: 'active', consent_until: renewal.consentUntil, last_fetch_at: renewal.at, last_fetch_result: 'renewed' })
        .where('id', '=', id)
        .where('status', '<>', 'ended')
        .returningAll()
        .executeTakeFirst();
      if (row === undefined) throw new BankError('unknown_bank_connection', 'There is no open connection.');
      return toRecord(row);
    } catch (error) {
      throw translateDbError(error);
    }
  }

  async replaceData(id: string, expected: Uint8Array, connectionSealed: Uint8Array): Promise<void> {
    try {
      await this.#db
        .updateTable('bank_connection')
        .set({ connection_sealed: Buffer.from(connectionSealed) })
        .where('id', '=', id)
        .where('status', '<>', 'ended')
        .where('connection_sealed', '=', Buffer.from(expected))
        .execute();
    } catch (error) {
      throw translateDbError(error);
    }
  }

  async setLastBookingDate(id: string, date: string | null): Promise<BankConnectionRecord> {
    try {
      const row = await this.#db.updateTable('bank_connection').set({ last_booking_date: date }).where('id', '=', id).where('status', '<>', 'ended').returningAll().executeTakeFirst();
      if (row === undefined) throw new BankError('unknown_bank_connection', 'There is no open connection.');
      return toRecord(row);
    } catch (error) {
      throw translateDbError(error);
    }
  }

  async end(id: string, lastDay: string): Promise<BankConnectionRecord> {
    try {
      const row = await this.#db
        .updateTable('bank_connection')
        .set({ status: 'ended', last_day: lastDay, connection_sealed: null })
        .where('id', '=', id)
        .where('status', '<>', 'ended')
        .returningAll()
        .executeTakeFirst();
      if (row === undefined) throw new BankError('unknown_bank_connection', 'There is no open connection to end.');
      return toRecord(row);
    } catch (error) {
      throw translateDbError(error);
    }
  }
}

/**
 * All sealed connection data across organizations, for the operator command `pnpm secrets:reseal` (`bank_connection_secrets`). The
 * application role may not run it (migration 0048): pass a database of the owner role.
 */
export async function listBankConnectionSecrets(db: Kysely<Database>): Promise<Array<{ readonly organizationId: string; readonly bankAccountId: string; readonly connectionSealed: Buffer }>> {
  const rows = (await sql<{ organization_id: string; bank_account_id: string; connection_sealed: Buffer }>`SELECT * FROM bank_connection_secrets()`.execute(db)).rows;
  return rows.map((row) => ({ organizationId: row.organization_id, bankAccountId: row.bank_account_id, connectionSealed: row.connection_sealed }));
}

/** Replaces sealed connection data in place only while it still equals `oldSealed` (`bank_connection_reseal`, owner role). */
export async function resealBankConnection(db: Kysely<Database>, organizationId: string, bankAccountId: string, oldSealed: Buffer, newSealed: Buffer): Promise<void> {
  await sql`SELECT bank_connection_reseal(${organizationId}, ${bankAccountId}, ${oldSealed}, ${newSealed})`.execute(db);
}

/** A connection the schedule looks at: no secret, no IBAN. */
export interface BankFetchScheduleEntry {
  readonly organizationId: string;
  readonly bankAccountId: string;
  /** The first booking day of the fetch (ISO date). */
  readonly fetchedFrom: string;
  /** ISO time of the last fetch that was recorded, or null before the first. */
  readonly lastFetchAt: string | null;
  /** A short code: `fetched`, `nothing_new`, `renewed` or the reason a fetch failed. */
  readonly lastFetchResult: string | null;
}

/**
 * The active connections of all organizations with when their last fetch ended (`bank_connection_schedule`, migration 0050): what the scheduled
 * fetch of the server decides on. The application role may run it; it returns no connection data and no IBAN.
 */
export async function listBankFetchSchedule(db: Kysely<Database>): Promise<BankFetchScheduleEntry[]> {
  const rows = (
    await sql<{ organization_id: string; bank_account_id: string; fetched_from: string | Date; last_fetch_at: Date | null; last_fetch_result: string | null }>`SELECT * FROM bank_connection_schedule()`.execute(db)
  ).rows;
  return rows.map((row) => ({
    organizationId: row.organization_id,
    bankAccountId: row.bank_account_id,
    fetchedFrom: typeof row.fetched_from === 'string' ? row.fetched_from : row.fetched_from.toISOString().slice(0, 10),
    lastFetchAt: row.last_fetch_at === null ? null : row.last_fetch_at.toISOString(),
    lastFetchResult: row.last_fetch_result,
  }));
}
