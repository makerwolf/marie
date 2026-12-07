/**
 * Access to the sign-in tables of migration 0009. The application role has no privilege on those tables: every call
 * here is one of the narrow SECURITY DEFINER functions (`auth_*`). This class knows nothing about passwords, TOTP or
 * cookies: it moves opaque values (hashes, secrets as bytes, token hashes) in and out. Time is always passed in.
 */
import { sql, type Kysely } from 'kysely';
import type { Database } from './schema.js';

export type SetupState = 'none' | 'pending' | 'complete';
export type MembershipRole = 'owner' | 'member' | 'accountant_readonly';

export interface LoginRecord {
  readonly userId: string;
  readonly displayName: string;
  readonly passwordHash: string;
  /** False while the second factor was never confirmed (an abandoned setup): such an account cannot sign in. */
  readonly totpConfirmed: boolean;
}

export interface MembershipRecord {
  readonly organizationId: string;
  readonly organizationName: string;
  readonly country: string;
  readonly baseCurrency: string;
  readonly role: MembershipRole;
}

export interface TotpRecord {
  readonly secret: Buffer | null;
  readonly pendingSecret: Buffer | null;
  readonly lastStep: number | null;
  readonly passwordHash: string;
}

export interface SessionRecord {
  readonly sessionId: string;
  readonly userId: string;
  readonly organizationId: string | null;
  readonly email: string;
  readonly displayName: string;
  readonly createdAt: Date;
  readonly expiresAt: Date;
  /** The idle limit that applies to this session: its own, or the one the caller passed. */
  readonly idleSeconds: number;
  /** True for a session made with "stay signed in" (it carries its own idle limit). */
  readonly remembered: boolean;
  /** The person's own choice for "stay signed in" (days), or null for the installation's default. */
  readonly rememberDays: number | null;
}

export interface SessionListing {
  readonly sessionId: string;
  readonly createdAt: Date;
  readonly lastSeenAt: Date;
  readonly expiresAt: Date;
  readonly clientAddress: string | null;
  readonly userAgent: string | null;
  readonly organizationId: string | null;
  readonly tokenHash: Buffer;
  readonly remembered: boolean;
}

export interface ThrottlePolicy {
  /** Failures that cost nothing. */
  readonly free: number;
  readonly baseSeconds: number;
  readonly capSeconds: number;
  /** A key that was quiet this long starts from zero. */
  readonly decaySeconds: number;
}

export class PgAuthStore {
  readonly #db: Kysely<Database>;

  constructor(db: Kysely<Database>) {
    this.#db = db;
  }

  async #rows<T>(query: ReturnType<typeof sql<T>>): Promise<T[]> {
    return (await query.execute(this.#db)).rows;
  }

  // --- setup -----------------------------------------------------------------------------------

  async setupState(): Promise<SetupState> {
    const [row] = await this.#rows(sql<{ s: SetupState }>`SELECT auth_setup_state() AS s`);
    return row?.s ?? 'complete';
  }

  async pendingSetup(): Promise<{ userId: string; organizationId: string } | undefined> {
    const [row] = await this.#rows(sql<{ user_id: string; organization_id: string }>`SELECT * FROM auth_setup_pending()`);
    return row === undefined ? undefined : { userId: row.user_id, organizationId: row.organization_id };
  }

  /** False when setup is no longer possible (a user exists). */
  async setSetupToken(hash: Buffer, now: Date): Promise<boolean> {
    const [row] = await this.#rows(sql<{ ok: boolean }>`SELECT auth_setup_token_set(${hash}, ${now}) AS ok`);
    return row?.ok === true;
  }

  async checkSetupToken(hash: Buffer): Promise<boolean> {
    const [row] = await this.#rows(sql<{ ok: boolean }>`SELECT auth_setup_token_check(${hash}) AS ok`);
    return row?.ok === true;
  }

  async clearSetupToken(): Promise<void> {
    await sql`SELECT auth_setup_token_clear()`.execute(this.#db);
  }

  // --- credentials -----------------------------------------------------------------------------

  async loginLookup(email: string): Promise<LoginRecord | undefined> {
    const [row] = await this.#rows(
      sql<{ user_id: string; display_name: string; password_hash: string; totp_confirmed: boolean }>`SELECT * FROM auth_login_lookup(${email})`,
    );
    return row === undefined
      ? undefined
      : { userId: row.user_id, displayName: row.display_name, passwordHash: row.password_hash, totpConfirmed: row.totp_confirmed };
  }

  async memberships(userId: string): Promise<MembershipRecord[]> {
    const rows = await this.#rows(
      sql<{ organization_id: string; organization_name: string; country: string; base_currency: string; role: MembershipRole }>`
        SELECT * FROM auth_memberships(${userId})`,
    );
    return rows.map((row) => ({
      organizationId: row.organization_id,
      organizationName: row.organization_name,
      country: row.country.trim(),
      baseCurrency: row.base_currency.trim(),
      role: row.role,
    }));
  }

  /** New password and a new pending TOTP secret; drops the active second factor and every recovery code. */
  async replaceCredential(userId: string, passwordHash: string, pendingSecret: Buffer, now: Date): Promise<void> {
    await sql`SELECT auth_credential_replace(${userId}, ${passwordHash}, ${pendingSecret}, ${now})`.execute(this.#db);
  }

  /** The person's chosen days for "stay signed in", null when none. */
  async rememberDays(userId: string): Promise<number | null> {
    const [row] = await this.#rows(sql<{ days: number | null }>`SELECT auth_remember_days_get(${userId}) AS days`);
    return row?.days ?? null;
  }

  async setRememberDays(userId: string, days: number): Promise<void> {
    await sql`SELECT auth_remember_days_set(${userId}, ${days})`.execute(this.#db);
  }

  async setPassword(userId: string, passwordHash: string, now: Date): Promise<void> {
    await sql`SELECT auth_password_set(${userId}, ${passwordHash}, ${now})`.execute(this.#db);
  }

  async totp(userId: string): Promise<TotpRecord | undefined> {
    const [row] = await this.#rows(
      sql<{ secret: Buffer | null; pending_secret: Buffer | null; last_step: number | null; password_hash: string }>`
        SELECT * FROM auth_totp_get(${userId})`,
    );
    return row === undefined
      ? undefined
      : { secret: row.secret, pendingSecret: row.pending_secret, lastStep: row.last_step, passwordHash: row.password_hash };
  }

  /** True exactly once per time step (and never for a lower one than already accepted). */
  async acceptTotpStep(userId: string, step: number): Promise<boolean> {
    const [row] = await this.#rows(sql<{ ok: boolean }>`SELECT auth_totp_accept(${userId}, ${step}) AS ok`);
    return row?.ok === true;
  }

  async setPendingTotp(userId: string, secret: Buffer): Promise<void> {
    await sql`SELECT auth_totp_set_pending(${userId}, ${secret})`.execute(this.#db);
  }

  async confirmPendingTotp(userId: string, step: number, now: Date): Promise<boolean> {
    const [row] = await this.#rows(sql<{ ok: boolean }>`SELECT auth_totp_confirm(${userId}, ${step}, ${now}) AS ok`);
    return row?.ok === true;
  }

  /** Every stored TOTP secret and pending secret (as stored: sealed, or plain text from before sealing existed). */
  async totpSecrets(): Promise<Array<{ userId: string; secret: Buffer | null; pendingSecret: Buffer | null }>> {
    const rows = await this.#rows(sql<{ user_id: string; secret: Buffer | null; pending_secret: Buffer | null }>`SELECT * FROM auth_totp_secrets()`);
    return rows.map((row) => ({ userId: row.user_id, secret: row.secret, pendingSecret: row.pending_secret }));
  }

  /** Replaces secrets in place, each only while it still is what the caller read. */
  async resealTotp(userId: string, oldSecret: Buffer | null, newSecret: Buffer | null, oldPending: Buffer | null, newPending: Buffer | null): Promise<void> {
    await sql`SELECT auth_totp_reseal(${userId}, ${oldSecret}, ${newSecret}, ${oldPending}, ${newPending})`.execute(this.#db);
  }

  async replaceRecoveryCodes(userId: string, hashes: readonly string[]): Promise<void> {
    await sql`SELECT auth_recovery_replace(${userId}, ${sql.val([...hashes])}::text[])`.execute(this.#db);
  }

  async useRecoveryCode(userId: string, hash: string, now: Date): Promise<boolean> {
    const [row] = await this.#rows(sql<{ ok: boolean }>`SELECT auth_recovery_use(${userId}, ${hash}, ${now}) AS ok`);
    return row?.ok === true;
  }

  async remainingRecoveryCodes(userId: string): Promise<number> {
    const [row] = await this.#rows(sql<{ n: number }>`SELECT auth_recovery_remaining(${userId}) AS n`);
    return row?.n ?? 0;
  }

  // --- pending sign-in tokens --------------------------------------------------------------------

  async createPending(tokenHash: Buffer, userId: string, now: Date, ttlSeconds: number): Promise<void> {
    await sql`SELECT auth_pending_create(${tokenHash}, ${userId}, ${now}, ${ttlSeconds})`.execute(this.#db);
  }

  async pendingUser(tokenHash: Buffer, now: Date): Promise<string | undefined> {
    const [row] = await this.#rows(sql<{ user_id: string }>`SELECT * FROM auth_pending_get(${tokenHash}, ${now})`);
    return row?.user_id;
  }

  /** Counts a failed second factor; returns the attempts left (0: the token is burnt). */
  async failPending(tokenHash: Buffer, maxAttempts: number): Promise<number> {
    const [row] = await this.#rows(sql<{ n: number }>`SELECT auth_pending_fail(${tokenHash}, ${maxAttempts}) AS n`);
    return row?.n ?? 0;
  }

  async deletePending(tokenHash: Buffer): Promise<void> {
    await sql`SELECT auth_pending_delete(${tokenHash})`.execute(this.#db);
  }

  // --- sessions ----------------------------------------------------------------------------------

  async createSession(input: {
    tokenHash: Buffer;
    userId: string;
    organizationId: string | null;
    now: Date;
    absoluteSeconds: number;
    clientAddress: string | null;
    userAgent: string | null;
    /** The session's own idle limit; leave out to use the server's. */
    idleSeconds?: number | null;
  }): Promise<string> {
    const [row] = await this.#rows(
      sql<{ id: string }>`
        SELECT auth_session_create(${input.tokenHash}, ${input.userId}, ${input.organizationId}, ${input.now}, ${input.absoluteSeconds},
                                   ${input.clientAddress}, ${input.userAgent}, ${input.idleSeconds ?? null}) AS id`,
    );
    if (row === undefined) throw new Error('auth_session_create returned nothing.');
    return row.id;
  }

  async resolveSession(tokenHash: Buffer, now: Date, idleSeconds: number, touchSeconds: number): Promise<SessionRecord | undefined> {
    const [row] = await this.#rows(
      sql<{
        session_id: string;
        user_id: string;
        organization_id: string | null;
        email: string;
        display_name: string;
        created_at: Date;
        expires_at: Date;
        idle_seconds: number;
        remembered: boolean;
        remember_days: number | null;
      }>`SELECT * FROM auth_session_resolve(${tokenHash}, ${now}, ${idleSeconds}, ${touchSeconds})`,
    );
    return row === undefined
      ? undefined
      : {
          sessionId: row.session_id,
          userId: row.user_id,
          organizationId: row.organization_id,
          email: row.email,
          displayName: row.display_name,
          createdAt: row.created_at,
          expiresAt: row.expires_at,
          idleSeconds: row.idle_seconds,
          remembered: row.remembered,
          rememberDays: row.remember_days,
        };
  }

  async listSessions(userId: string, now: Date, idleSeconds: number): Promise<SessionListing[]> {
    const rows = await this.#rows(
      sql<{
        session_id: string;
        created_at: Date;
        last_seen_at: Date;
        expires_at: Date;
        client_address: string | null;
        user_agent: string | null;
        organization_id: string | null;
        token_hash: Buffer;
        remembered: boolean;
      }>`SELECT * FROM auth_session_list(${userId}, ${now}, ${idleSeconds})`,
    );
    return rows.map((row) => ({
      sessionId: row.session_id,
      createdAt: row.created_at,
      lastSeenAt: row.last_seen_at,
      expiresAt: row.expires_at,
      clientAddress: row.client_address,
      userAgent: row.user_agent,
      organizationId: row.organization_id,
      tokenHash: row.token_hash,
      remembered: row.remembered,
    }));
  }

  async endSession(userId: string, sessionId: string, now: Date): Promise<boolean> {
    const [row] = await this.#rows(sql<{ ok: boolean }>`SELECT auth_session_end(${userId}, ${sessionId}, ${now}) AS ok`);
    return row?.ok === true;
  }

  /** Ends every session of the user except `keepSessionId`. Returns how many ended. */
  async endAllSessions(userId: string, keepSessionId: string | null, now: Date): Promise<number> {
    const [row] = await this.#rows(sql<{ n: number }>`SELECT auth_session_end_all(${userId}, ${keepSessionId}, ${now}) AS n`);
    return row?.n ?? 0;
  }

  async setSessionOrganization(userId: string, sessionId: string, organizationId: string): Promise<boolean> {
    const [row] = await this.#rows(
      sql<{ ok: boolean }>`SELECT auth_session_set_organization(${userId}, ${sessionId}, ${organizationId}) AS ok`,
    );
    return row?.ok === true;
  }

  // --- throttling --------------------------------------------------------------------------------

  /** The time until which the strictest of the keys is blocked, if any is. */
  async blockedUntil(keys: readonly string[], now: Date): Promise<Date | undefined> {
    const [row] = await this.#rows(
      sql<{ until: Date | null }>`SELECT auth_throttle_check(${sql.val([...keys])}::text[], ${now}) AS until`,
    );
    return row?.until ?? undefined;
  }

  async recordFailure(key: string, now: Date, policy: ThrottlePolicy): Promise<void> {
    await sql`SELECT auth_throttle_fail(${key}, ${now}, ${policy.free}, ${policy.baseSeconds}, ${policy.capSeconds}, ${policy.decaySeconds})`.execute(
      this.#db,
    );
  }

  async resetThrottle(key: string): Promise<void> {
    await sql`SELECT auth_throttle_reset(${key})`.execute(this.#db);
  }
}
