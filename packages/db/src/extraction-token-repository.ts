import type { ExtractionTokenRecord, ExtractionTokenRepository } from '@marie/receipts';
import { sql, type Kysely, type Selectable } from 'kysely';
import { translateDbError } from './errors.js';
import type { Database, ExtractionTokenTable } from './schema.js';

type Row = Selectable<ExtractionTokenTable>;

const toRecord = (row: Row): ExtractionTokenRecord => ({
  sealed: new Uint8Array(row.token_sealed),
  setAt: row.set_at.toISOString(),
  setBy: { type: row.set_by_actor_type, id: row.set_by_actor_id },
});

/** The token of one organization's provider account inside one transaction (migration 0103). Row-level security scopes every query to the tenant. */
export class PgExtractionTokenRepository implements ExtractionTokenRepository {
  readonly #db: Kysely<Database>;
  readonly #organizationId: string;

  constructor(db: Kysely<Database>, organizationId: string) {
    this.#db = db;
    this.#organizationId = organizationId;
  }

  async current(): Promise<ExtractionTokenRecord | undefined> {
    const row = await this.#db.selectFrom('extraction_token').selectAll().where('organization_id', '=', this.#organizationId).executeTakeFirst();
    return row === undefined ? undefined : toRecord(row);
  }

  async save(sealed: Uint8Array): Promise<ExtractionTokenRecord> {
    try {
      const bytes = Buffer.from(sealed);
      const row = await this.#db
        .insertInto('extraction_token')
        .values({ organization_id: this.#organizationId, token_sealed: bytes })
        .onConflict((conflict) => conflict.column('organization_id').doUpdateSet({ token_sealed: bytes }))
        .returningAll()
        .executeTakeFirstOrThrow();
      return toRecord(row);
    } catch (error) {
      throw translateDbError(error);
    }
  }

  async remove(): Promise<boolean> {
    const result = await this.#db.deleteFrom('extraction_token').where('organization_id', '=', this.#organizationId).executeTakeFirst();
    return result.numDeletedRows > 0n;
  }
}

/**
 * All sealed tokens across organizations, for the operator command `pnpm secrets:reseal` (`extraction_token_secrets`). The application role may not
 * call it; only the owner role.
 */
export async function listExtractionTokenSecrets(db: Kysely<Database>): Promise<Array<{ readonly organizationId: string; readonly tokenSealed: Buffer }>> {
  const rows = (await sql<{ organization_id: string; token_sealed: Buffer }>`SELECT * FROM extraction_token_secrets()`.execute(db)).rows;
  return rows.map((row) => ({ organizationId: row.organization_id, tokenSealed: row.token_sealed }));
}

/** Replaces a sealed token in place only while it still equals `oldSealed` (`extraction_token_reseal`, owner role). */
export async function resealExtractionToken(db: Kysely<Database>, organizationId: string, oldSealed: Buffer, newSealed: Buffer): Promise<void> {
  await sql`SELECT extraction_token_reseal(${organizationId}, ${oldSealed}, ${newSealed})`.execute(db);
}
