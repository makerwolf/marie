import type { BankSettingRecord, BankSettingRepository, BankSettingValues } from '@marie/bank';
import type { Kysely, Selectable } from 'kysely';
import { translateDbError } from './errors.js';
import type { BankSettingTable, Database } from './schema.js';

const toRecord = (row: Selectable<BankSettingTable>): BankSettingRecord => ({
  autoBookClear: row.auto_book_clear,
  autoBookTransfers: row.auto_book_transfers,
  updatedAt: row.updated_at.toISOString(),
  updatedBy: { type: row.updated_by_actor_type, id: row.updated_by_actor_id },
});

/** The settings of the bank page of one organization inside one transaction (migrations 0108 and 0124). Row-level security scopes every query to the tenant. */
export class PgBankSettingRepository implements BankSettingRepository {
  readonly #db: Kysely<Database>;
  readonly #organizationId: string;

  constructor(db: Kysely<Database>, organizationId: string) {
    this.#db = db;
    this.#organizationId = organizationId;
  }

  async current(): Promise<BankSettingRecord | undefined> {
    const row = await this.#db.selectFrom('bank_setting').selectAll().where('organization_id', '=', this.#organizationId).executeTakeFirst();
    return row === undefined ? undefined : toRecord(row);
  }

  async save(values: BankSettingValues): Promise<BankSettingRecord> {
    const columns = { auto_book_clear: values.autoBookClear, auto_book_transfers: values.autoBookTransfers };
    try {
      const row = await this.#db
        .insertInto('bank_setting')
        .values({ organization_id: this.#organizationId, ...columns })
        .onConflict((conflict) => conflict.column('organization_id').doUpdateSet(columns))
        .returningAll()
        .executeTakeFirstOrThrow();
      return toRecord(row);
    } catch (error) {
      throw translateDbError(error);
    }
  }
}
