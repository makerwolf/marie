import type { FxRateFilter, FxRateRecord, FxRateRepository } from '@marie/ledger';
import { sql, type Kysely, type Selectable } from 'kysely';
import { translateDbError } from './errors.js';
import type { Database, FxRateTable } from './schema.js';

function toRecord(row: Selectable<FxRateTable>): FxRateRecord {
  return { currency: row.currency.trim(), date: row.rate_date, source: row.source, rate: row.rate };
}

/**
 * Exchange rates inside one transaction (ADR-0026). The tenant comes from the transaction's `app.organization_id`;
 * `organizationId` is only what the rows are stamped with.
 */
export class PgFxRateRepository implements FxRateRepository {
  readonly #db: Kysely<Database>;
  readonly #organizationId: string;

  constructor(db: Kysely<Database>, organizationId: string) {
    this.#db = db;
    this.#organizationId = organizationId;
  }

  async upsert(record: FxRateRecord): Promise<FxRateRecord> {
    try {
      const row = await this.#db
        .insertInto('fx_rate')
        .values({ organization_id: this.#organizationId, currency: record.currency, rate_date: record.date, source: record.source, rate: record.rate })
        .onConflict((conflict) => conflict.columns(['organization_id', 'currency', 'rate_date', 'source']).doUpdateSet({ rate: record.rate }))
        .returningAll()
        .executeTakeFirstOrThrow();
      return toRecord(row);
    } catch (error) {
      throw translateDbError(error);
    }
  }

  async list(filter: FxRateFilter): Promise<readonly FxRateRecord[]> {
    let query = this.#db.selectFrom('fx_rate').selectAll();
    if (filter.currency !== undefined) query = query.where('currency', '=', filter.currency);
    if (filter.from !== undefined) query = query.where('rate_date', '>=', filter.from);
    if (filter.to !== undefined) query = query.where('rate_date', '<=', filter.to);
    const rows = await query
      .orderBy('rate_date', 'desc')
      // manual before ecb on one day
      .orderBy(sql`(source = 'manual')`, 'desc')
      .limit(filter.limit)
      .execute();
    return rows.map(toRecord);
  }

  async latest(currency: string, notBefore: string, onOrBefore: string): Promise<FxRateRecord | undefined> {
    return (await this.list({ currency, from: notBefore, to: onOrBefore, limit: 1 }))[0];
  }
}
