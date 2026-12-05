import type { OrganizationSetup, OrganizationSetupRepository, SetupOrigin } from '@marie/ledger';
import type { Kysely, Selectable } from 'kysely';
import { translateDbError } from './errors.js';
import type { Database, OrganizationSetupTable } from './schema.js';

type Row = Selectable<OrganizationSetupTable>;

const toSetup = (row: Row): OrganizationSetup => ({ origin: row.origin, listDismissed: row.list_dismissed });

/** The set-up state of one organization inside one transaction (migration 0052). Row-level security scopes every query to the tenant. */
export class PgOrganizationSetupRepository implements OrganizationSetupRepository {
  readonly #db: Kysely<Database>;
  readonly #organizationId: string;

  constructor(db: Kysely<Database>, organizationId: string) {
    this.#db = db;
    this.#organizationId = organizationId;
  }

  async get(): Promise<OrganizationSetup> {
    const row = await this.#db.selectFrom('organization_setup').selectAll().where('organization_id', '=', this.#organizationId).executeTakeFirst();
    return row === undefined ? { origin: null, listDismissed: false } : toSetup(row);
  }

  async setOrigin(origin: SetupOrigin): Promise<OrganizationSetup> {
    try {
      const row = await this.#db
        .insertInto('organization_setup')
        .values({ organization_id: this.#organizationId, origin })
        .onConflict((conflict) => conflict.column('organization_id').doUpdateSet({ origin }))
        .returningAll()
        .executeTakeFirstOrThrow();
      return toSetup(row);
    } catch (error) {
      throw translateDbError(error);
    }
  }

  async setListDismissed(dismissed: boolean): Promise<OrganizationSetup> {
    try {
      const row = await this.#db
        .insertInto('organization_setup')
        .values({ organization_id: this.#organizationId, list_dismissed: dismissed })
        .onConflict((conflict) => conflict.column('organization_id').doUpdateSet({ list_dismissed: dismissed }))
        .returningAll()
        .executeTakeFirstOrThrow();
      return toSetup(row);
    } catch (error) {
      throw translateDbError(error);
    }
  }
}
