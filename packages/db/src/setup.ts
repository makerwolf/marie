import { sql, type Kysely } from 'kysely';
import { insertOrganizationWithOwner } from './bootstrap.js';
import type { Database } from './schema.js';

export interface SetupAccountInput {
  readonly email: string;
  readonly displayName: string;
  readonly organizationName: string;
  readonly country: string;
  readonly baseCurrency: string;
  readonly passwordHash: string;
  /** A new, still unconfirmed TOTP secret; a function gets the user's id (the new one is generated here) so it can bind the secret to it when sealing. */
  readonly pendingSecret: Buffer | ((userId: string) => Buffer);
  readonly now: Date;
}

export interface SetupAccountResult {
  readonly userId: string;
  readonly organizationId: string;
  /** True when an abandoned setup was reused instead of a new account being created. */
  readonly repeated: boolean;
}

/** Setup is over: a user exists (or something other than an abandoned setup does). */
export class SetupClosedError extends Error {
  constructor() {
    super('The first-run setup is already done.');
    this.name = 'SetupClosedError';
  }
}

/** Arbitrary constant: serialises setups across processes (the in-process queue alone would not). */
const secretFor = (input: SetupAccountInput, userId: string): Buffer =>
  typeof input.pendingSecret === 'function' ? input.pendingSecret(userId) : input.pendingSecret;

const SETUP_LOCK = 7_340_011_222n;

/**
 * The first-run setup in one transaction: the user, the organization with its owner membership and the credential
 * (password hash and a pending TOTP secret) all exist, or none does. If an earlier setup was abandoned before the
 * second factor was confirmed, its user and organization are reused with the new values (so setup can be repeated
 * as often as needed, and never leaves a second account behind). Refuses with `SetupClosedError` once a real user exists.
 */
export async function runSetup(db: Kysely<Database>, input: SetupAccountInput): Promise<SetupAccountResult> {
  return db.transaction().execute(async (trx) => {
    await sql`SELECT pg_advisory_xact_lock(${SETUP_LOCK.toString()}::bigint)`.execute(trx);
    const state = (await sql<{ s: string }>`SELECT auth_setup_state() AS s`.execute(trx)).rows[0]?.s;
    if (state === 'complete') throw new SetupClosedError();

    if (state === 'pending') {
      const existing = (await sql<{ user_id: string; organization_id: string }>`SELECT * FROM auth_setup_pending()`.execute(trx)).rows[0];
      if (existing === undefined) throw new SetupClosedError();
      await sql`SELECT set_config('app.organization_id', ${existing.organization_id}, true)`.execute(trx);
      await trx
        .updateTable('organization')
        .set({ name: input.organizationName, country: input.country, base_currency: input.baseCurrency })
        .where('id', '=', existing.organization_id)
        .execute();
      await trx
        .updateTable('app_user')
        .set({ email: input.email.toLowerCase(), display_name: input.displayName })
        .where('id', '=', existing.user_id)
        .execute();
      await sql`SELECT auth_credential_replace(${existing.user_id}, ${input.passwordHash}, ${secretFor(input, existing.user_id)}, ${input.now})`.execute(trx);
      return { userId: existing.user_id, organizationId: existing.organization_id, repeated: true };
    }

    const created = await insertOrganizationWithOwner(trx, {
      name: input.organizationName,
      country: input.country,
      baseCurrency: input.baseCurrency,
      ownerEmail: input.email,
      ownerName: input.displayName,
    });
    await sql`SELECT auth_credential_replace(${created.ownerUserId}, ${input.passwordHash}, ${secretFor(input, created.ownerUserId)}, ${input.now})`.execute(trx);
    // The person who sets the installation up owns it (migration 0053); no effect if an owner is entered already.
    await sql`SELECT installation_owner_set_initial(${created.ownerUserId})`.execute(trx);
    return { userId: created.ownerUserId, organizationId: created.organizationId, repeated: false };
  });
}
