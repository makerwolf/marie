import type { ExternalConsent, ExtractionSettingInput, ExtractionSettingRecord, ExtractionSettingRepository } from '@marie/receipts';
import { sql, type Kysely, type Selectable } from 'kysely';
import { translateDbError } from './errors.js';
import type { Database, ExtractionSettingTable } from './schema.js';

type Row = Selectable<ExtractionSettingTable>;

const toRecord = (row: Row): ExtractionSettingRecord => ({
  state: row.state,
  url: row.url,
  model: row.model,
  trustedNetwork: row.trusted_network,
  reasoningEffort: row.reasoning_effort,
  externalConsent:
    row.external_consent === null || row.external_consent_at === null || row.external_consent_by === null
      ? null
      : { ...(row.external_consent as ExternalConsent), givenAt: row.external_consent_at.toISOString(), givenBy: row.external_consent_by },
  updatedAt: row.updated_at.toISOString(),
  updatedBy: { type: row.updated_by_actor_type, id: row.updated_by_actor_id },
});

const hostOfUrl = (url: string | null): string | null => {
  try {
    return url === null ? null : new URL(url).hostname.toLowerCase();
  } catch {
    return null;
  }
};

/** How one organization reads documents with a model, inside one transaction (migrations 0091 and 0103, ADR-0056 and ADR-0063). Row-level security scopes every query to the tenant. */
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
      // The consent columns are not in the update: a consent stays while the setting points elsewhere.
      const values = { state: input.state, url: input.url, model: input.model, trusted_network: input.trustedNetwork, reasoning_effort: input.reasoningEffort ?? null };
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

  async giveConsent(consent: ExternalConsent): Promise<ExtractionSettingRecord> {
    try {
      const values = { external_consent: JSON.stringify(consent), external_consent_at: sql<Date>`now()`, external_consent_by: sql<string>`app_actor_id()` };
      const row = await this.#db
        .insertInto('extraction_setting')
        .values({ organization_id: this.#organizationId, state: 'off', url: null, model: null, ...values })
        .onConflict((conflict) => conflict.column('organization_id').doUpdateSet(values))
        .returningAll()
        .executeTakeFirstOrThrow();
      return toRecord(row);
    } catch (error) {
      throw translateDbError(error);
    }
  }

  async withdrawConsent(): Promise<ExtractionSettingRecord | undefined> {
    try {
      // Locked: a setting saved at the same time would point at the provider again after the consent is gone.
      const found = await this.#db.selectFrom('extraction_setting').selectAll().where('organization_id', '=', this.#organizationId).forUpdate().executeTakeFirst();
      if (found === undefined) return undefined;
      const before = toRecord(found);
      const pointsThere = before.externalConsent !== null && before.state === 'openai_compatible' && hostOfUrl(before.url) === before.externalConsent.host;
      const cleared = { external_consent: null, external_consent_at: null, external_consent_by: null };
      const row = await this.#db
        .updateTable('extraction_setting')
        .set(pointsThere ? { ...cleared, state: 'off', url: null, model: null, trusted_network: false, reasoning_effort: null } : cleared)
        .where('organization_id', '=', this.#organizationId)
        .returningAll()
        .executeTakeFirstOrThrow();
      return toRecord(row);
    } catch (error) {
      throw translateDbError(error);
    }
  }
}
