import { sql, type Kysely, type Transaction } from 'kysely';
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
  /** Fixed ids instead of generated ones (the development server needs to find its organization again). */
  readonly ids?: { readonly organizationId: string; readonly ownerUserId: string };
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
  return db.transaction().execute((trx) => insertOrganizationWithOwner(trx, input));
}

/** The body of `createOrganization`, for callers that need more in the same transaction (the first-run setup). */
export async function insertOrganizationWithOwner(trx: Transaction<Database>, input: NewOrganization): Promise<CreatedOrganization> {
  {
    const ids = (await sql<{ organization_id: string; user_id: string; membership_id: string }>`
      SELECT uuidv7()::text AS organization_id, uuidv7()::text AS user_id, uuidv7()::text AS membership_id`.execute(trx))
      .rows[0];
    if (ids === undefined) throw new Error('uuidv7() returned nothing.');
    if (input.ids !== undefined) {
      ids.organization_id = input.ids.organizationId;
      ids.user_id = input.ids.ownerUserId;
    }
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
  }
}

/** Whether the organization exists. Row-level security hides every other organization, so the id has to be known. */
export async function organizationExists(db: Kysely<Database>, organizationId: string): Promise<boolean> {
  const row = await db.transaction().execute(async (trx) => {
    await sql`SELECT set_config('app.organization_id', ${organizationId}, true)`.execute(trx);
    return trx.selectFrom('organization').select('id').where('id', '=', organizationId).executeTakeFirst();
  });
  return row !== undefined;
}

/**
 * Like `createOrganization` with fixed ids, but does nothing when the
 * organization already exists. Row-level security hides every organization
 * but the one the transaction is bound to, so the id has to be known: the
 * application role cannot search for it.
 */
export async function ensureOrganization(
  db: Kysely<Database>,
  input: NewOrganization & { readonly ids: NonNullable<NewOrganization['ids']> },
): Promise<CreatedOrganization & { readonly created: boolean }> {
  const { organizationId, ownerUserId } = input.ids;
  const existing = await db.transaction().execute(async (trx) => {
    await sql`SELECT set_config('app.organization_id', ${organizationId}, true)`.execute(trx);
    return trx.selectFrom('organization').select('id').where('id', '=', organizationId).executeTakeFirst();
  });
  if (existing !== undefined) return { organizationId, ownerUserId, created: false };
  return { ...(await createOrganization(db, input)), created: true };
}
