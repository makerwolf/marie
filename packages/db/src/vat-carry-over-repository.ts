import type { VatCarryOverPeriod, VatCarryOverRepository } from '@marie/ledger';
import { type Kysely, type Selectable } from 'kysely';
import { translateDbError } from './errors.js';
import type { Database, VatCarryOverTable } from './schema.js';

function toPeriod(row: Selectable<VatCarryOverTable>): VatCarryOverPeriod {
  return { id: row.id, kind: row.period_kind, from: row.period_start, to: row.period_end };
}

/**
 * The periods whose VAT is carried over (ADR-0027, section 3) inside one transaction. The tenant comes from the transaction's
 * `app.organization_id`; `organizationId` is only what the rows are stamped with.
 */
export class PgVatCarryOverRepository implements VatCarryOverRepository {
  readonly #db: Kysely<Database>;
  readonly #organizationId: string;

  constructor(db: Kysely<Database>, organizationId: string) {
    this.#db = db;
    this.#organizationId = organizationId;
  }

  async list(): Promise<readonly VatCarryOverPeriod[]> {
    const rows = await this.#db.selectFrom('vat_carry_over').selectAll().orderBy('period_start').orderBy('period_kind').execute();
    return rows.map(toPeriod);
  }

  async find(kind: 'month' | 'quarter', from: string): Promise<VatCarryOverPeriod | undefined> {
    const row = await this.#db.selectFrom('vat_carry_over').selectAll().where('period_kind', '=', kind).where('period_start', '=', from).executeTakeFirst();
    return row === undefined ? undefined : toPeriod(row);
  }

  async create(period: Omit<VatCarryOverPeriod, 'id'>): Promise<VatCarryOverPeriod> {
    try {
      const row = await this.#db
        .insertInto('vat_carry_over')
        .values({ organization_id: this.#organizationId, period_kind: period.kind, period_start: period.from, period_end: period.to })
        .returningAll()
        .executeTakeFirstOrThrow();
      return toPeriod(row);
    } catch (error) {
      throw translateDbError(error);
    }
  }
}
