import type { BankSettingRecord, BankSettingRepository } from '@marie/bank';
import type { Kysely, Selectable } from 'kysely';
import { translateDbError } from './errors.js';
import type { BankSettingTable, Database } from './schema.js';

const toRecord = (row: Selectable<BankSettingTable>): BankSettingRecord => ({
  autoBookClear: row.auto_book_clear,
  updatedAt: row.updated_at.toISOString(),
  updatedBy: { type: row.updated_by_actor_type, id: row.updated_by_actor_id },
});

/** The settings of the bank page of one organization inside one transaction (migration 0108). Row-level security scopes every query to the tenant. */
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

  async save(autoBookClear: boolean): Promise<BankSettingRecord> {
    try {
      const row = await this.#db
        .insertInto('bank_setting')
        .values({ organization_id: this.#organizationId, auto_book_clear: autoBookClear })
        .onConflict((conflict) => conflict.column('organization_id').doUpdateSet({ auto_book_clear: autoBookClear }))
        .returningAll()
        .executeTakeFirstOrThrow();
      return toRecord(row);
    } catch (error) {
      throw translateDbError(error);
    }
  }
}
