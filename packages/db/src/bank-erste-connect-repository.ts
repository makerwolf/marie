import type { ErsteConnectRecord, ErsteConnectRepository, NewErsteConnect } from '@marie/bank';
import { sql, type Kysely, type Selectable } from 'kysely';
import { translateDbError } from './errors.js';
import type { BankErsteConnectTable, Database } from './schema.js';

type Row = Selectable<BankErsteConnectTable>;

const toRecord = (row: Row): ErsteConnectRecord => ({
  environment: row.environment,
  clientId: row.client_id,
  certificateUntil: row.certificate_until,
  secretSealed: new Uint8Array(row.secret_sealed),
  setAt: row.set_at.toISOString(),
  setBy: { type: row.set_by_actor_type, id: row.set_by_actor_id },
});

/** The Erste Connect credentials of one organization inside one transaction (migration 0125). Row-level security scopes every query to the tenant. */
export class PgErsteConnectRepository implements ErsteConnectRepository {
  readonly #db: Kysely<Database>;
  readonly #organizationId: string;

  constructor(db: Kysely<Database>, organizationId: string) {
    this.#db = db;
    this.#organizationId = organizationId;
  }

  async current(): Promise<ErsteConnectRecord | undefined> {
    const row = await this.#db.selectFrom('bank_erste_connect').selectAll().where('organization_id', '=', this.#organizationId).executeTakeFirst();
    return row === undefined ? undefined : toRecord(row);
  }

  async save(input: NewErsteConnect): Promise<ErsteConnectRecord> {
    try {
      const values = { environment: input.environment, client_id: input.clientId, certificate_until: input.certificateUntil, secret_sealed: Buffer.from(input.secretSealed) };
      const row = await this.#db
        .insertInto('bank_erste_connect')
        .values({ organization_id: this.#organizationId, ...values })
        .onConflict((conflict) => conflict.column('organization_id').doUpdateSet(values))
        .returningAll()
        .executeTakeFirstOrThrow();
      return toRecord(row);
    } catch (error) {
      throw translateDbError(error);
    }
  }

  async remove(): Promise<boolean> {
    const result = await this.#db.deleteFrom('bank_erste_connect').where('organization_id', '=', this.#organizationId).executeTakeFirst();
    return result.numDeletedRows > 0n;
  }
}

/**
 * All sealed credentials across organizations, for the operator command `pnpm secrets:reseal` (`bank_erste_connect_secrets`). The application role
 * may not run it (migration 0125): pass a database of the owner role.
 */
export async function listErsteConnectSecrets(db: Kysely<Database>): Promise<Array<{ readonly organizationId: string; readonly secretSealed: Buffer }>> {
  const rows = (await sql<{ organization_id: string; secret_sealed: Buffer }>`SELECT * FROM bank_erste_connect_secrets()`.execute(db)).rows;
  return rows.map((row) => ({ organizationId: row.organization_id, secretSealed: row.secret_sealed }));
}

/** Replaces a sealed value in place only while it still equals `oldSealed` (`bank_erste_connect_reseal`, owner role). */
export async function resealErsteConnect(db: Kysely<Database>, organizationId: string, oldSealed: Buffer, newSealed: Buffer): Promise<void> {
  await sql`SELECT bank_erste_connect_reseal(${organizationId}, ${oldSealed}, ${newSealed})`.execute(db);
}
