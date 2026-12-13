import type { ExtractionSettingInput, ExtractionSettingRecord, ExtractionSettingRepository } from '@marie/receipts';
import type { Kysely, Selectable } from 'kysely';
import { translateDbError } from './errors.js';
import type { Database, ExtractionSettingTable } from './schema.js';

type Row = Selectable<ExtractionSettingTable>;

const toRecord = (row: Row): ExtractionSettingRecord => ({
  state: row.state,
  url: row.url,
  model: row.model,
  trustedNetwork: row.trusted_network,
  updatedAt: row.updated_at.toISOString(),
  updatedBy: { type: row.updated_by_actor_type, id: row.updated_by_actor_id },
});

/** How one organization reads documents with a model, inside one transaction (migration 0091, ADR-0056). Row-level security scopes every query to the tenant. */
export class PgExtractionSettingRepository implements ExtractionSettingRepository {
  readonly #db: Kysely<Database>;
  readonly #organizationId: string;

  constructor(db: Kysely<Database>, organizationId: string) {
    this.#db = db;
    this.#organizationId = organizationId;
  }

  async current(): Promise<ExtractionSettingRecord | undefined> {
    const row = await this.#db.selectFrom('extraction_setting').selectAll().where('organization_id', '=', this.#organizationId).executeTakeFirst();
    return row === undefined ? undefined : toRecord(row);
  }

  async save(input: ExtractionSettingInput): Promise<ExtractionSettingRecord> {
    try {
      const values = { state: input.state, url: input.url, model: input.model, trusted_network: input.trustedNetwork };
      const row = await this.#db
        .insertInto('extraction_setting')
        .values({ organization_id: this.#organizationId, ...values })
        .onConflict((conflict) => conflict.column('organization_id').doUpdateSet(values))
        .returningAll()
        .executeTakeFirstOrThrow();
      return toRecord(row);
    } catch (error) {
      throw translateDbError(error);
    }
  }
}
