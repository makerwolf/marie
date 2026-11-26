import { sql, type Kysely } from 'kysely';
import type { Database } from './schema.js';

export interface NewOrganization {
  readonly name: string;
  /** Selects the country module, e.g. a two-letter code. */
  readonly country: string;
  readonly baseCurrency: string;
  readonly legalForm?: string;
  readonly locale?: string;
  readonly timeZone?: string;
  readonly ownerEmail: string;
  readonly ownerName: string;
}

export interface CreatedOrganization {
  readonly organizationId: string;
  readonly ownerUserId: string;
}

/**
 * Creates an organization with its first owner. A bootstrap function for the
 * setup flow, not a command: no agent can reach it. Runs as the application
 * role: the new organization id is bound first, so row-level security accepts
 * exactly the rows of this tenant. The audit and journal heads are created by
 * database triggers.
 */
export async function createOrganization(db: Kysely<Database>, input: NewOrganization): Promise<CreatedOrganization> {
  return db.transaction().execute(async (trx) => {
    const ids = (await sql<{ organization_id: string; user_id: string; membership_id: string }>`
      SELECT uuidv7()::text AS organization_id, uuidv7()::text AS user_id, uuidv7()::text AS membership_id`.execute(trx))
      .rows[0];
    if (ids === undefined) throw new Error('uuidv7() returned nothing.');
    await sql`SELECT set_config('app.organization_id', ${ids.organization_id}, true)`.execute(trx);
    await trx
      .insertInto('organization')
      .values({
        id: ids.organization_id,
        name: input.name,
        legal_form: input.legalForm ?? null,
        country: input.country,
        base_currency: input.baseCurrency,
        ...(input.locale !== undefined && { locale: input.locale }),
        ...(input.timeZone !== undefined && { time_zone: input.timeZone }),
      })
      .execute();
    await trx
      .insertInto('app_user')
      .values({ id: ids.user_id, email: input.ownerEmail.toLowerCase(), display_name: input.ownerName })
      .execute();
    await trx
      .insertInto('membership')
      .values({ id: ids.membership_id, organization_id: ids.organization_id, user_id: ids.user_id, role: 'owner' })
      .execute();
    return { organizationId: ids.organization_id, ownerUserId: ids.user_id };
  });
}
