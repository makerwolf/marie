import type { BankFetchKeyRecord, BankFetchKeyRepository } from '@marie/bank';
import { sql, type Kysely, type Selectable } from 'kysely';
import { translateDbError } from './errors.js';
import type { BankFetchKeyTable, Database } from './schema.js';

type Row = Selectable<BankFetchKeyTable>;

const toRecord = (row: Row): BankFetchKeyRecord => ({
  provider: row.provider,
  keyId: row.key_id,
  secretSealed: new Uint8Array(row.secret_sealed),
  setAt: row.set_at.toISOString(),
  setBy: { type: row.set_by_actor_type, id: row.set_by_actor_id },
});

/** The key of the YAXI account of one organization inside one transaction (migration 0051). Row-level security scopes every query to the tenant. */
export class PgBankFetchKeyRepository implements BankFetchKeyRepository {
  readonly #db: Kysely<Database>;
  readonly #organizationId: string;

  constructor(db: Kysely<Database>, organizationId: string) {
    this.#db = db;
    this.#organizationId = organizationId;
  }

  async current(): Promise<BankFetchKeyRecord | undefined> {
    const row = await this.#db.selectFrom('bank_fetch_key').selectAll().where('organization_id', '=', this.#organizationId).executeTakeFirst();
    return row === undefined ? undefined : toRecord(row);
  }

  async save(keyId: string, secretSealed: Uint8Array): Promise<BankFetchKeyRecord> {
    try {
      const sealed = Buffer.from(secretSealed);
      const row = await this.#db
        .insertInto('bank_fetch_key')
        .values({ organization_id: this.#organizationId, provider: 'yaxi', key_id: keyId, secret_sealed: sealed })
        .onConflict((conflict) => conflict.column('organization_id').doUpdateSet({ provider: 'yaxi', key_id: keyId, secret_sealed: sealed }))
        .returningAll()
        .executeTakeFirstOrThrow();
      return toRecord(row);
    } catch (error) {
      throw translateDbError(error);
    }
  }

  async remove(): Promise<boolean> {
    const result = await this.#db.deleteFrom('bank_fetch_key').where('organization_id', '=', this.#organizationId).executeTakeFirst();
    return result.numDeletedRows > 0n;
  }
}

/**
 * All sealed secrets of the keys across organizations, for the operator command `pnpm secrets:reseal` (`bank_fetch_key_secrets`). The application
 * role may not run it (migration 0051): pass a database of the owner role.
 */
export async function listBankFetchKeySecrets(db: Kysely<Database>): Promise<Array<{ readonly organizationId: string; readonly secretSealed: Buffer }>> {
  const rows = (await sql<{ organization_id: string; secret_sealed: Buffer }>`SELECT * FROM bank_fetch_key_secrets()`.execute(db)).rows;
  return rows.map((row) => ({ organizationId: row.organization_id, secretSealed: row.secret_sealed }));
}

/** Replaces a sealed secret in place only while it still equals `oldSealed` (`bank_fetch_key_reseal`, owner role). */
export async function resealBankFetchKey(db: Kysely<Database>, organizationId: string, oldSealed: Buffer, newSealed: Buffer): Promise<void> {
  await sql`SELECT bank_fetch_key_reseal(${organizationId}, ${oldSealed}, ${newSealed})`.execute(db);
}
