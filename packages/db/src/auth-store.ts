/**
 * Access to the sign-in tables of migration 0009. The application role has no privilege on those tables: every call
 * here is one of the narrow SECURITY DEFINER functions (`auth_*`). This class knows nothing about passwords, TOTP or
 * cookies: it moves opaque values (hashes, secrets as bytes, token hashes) in and out. Time is always passed in.
 */
import { sql, type Kysely, type Transaction } from 'kysely';
import type { Database } from './schema.js';

export type SetupState = 'none' | 'pending' | 'complete';
export type MembershipRole = 'owner' | 'member' | 'advisor_reads' | 'advisor_books';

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
  /** False: the person may not connect an agent in this organization (and an agent of theirs stops working). */
  readonly agentsAllowed: boolean;
}

/** An open invitation as the page of its link shows it, and as the acceptance needs it. */
export interface InvitationView {
  readonly invitationId: string;
  readonly organizationId: string;
  readonly organizationName: string;
  readonly email: string;
  readonly displayName: string;
  readonly role: 'member' | 'advisor_reads' | 'advisor_books';
  readonly agentsAllowed: boolean;
  readonly membershipExpiresAt: Date | null;
  readonly expiresAt: Date;
  /** An app_user with this e-mail address exists (it may still have no sign-in). */
  readonly userId: string | null;
  /** That person can sign in (a confirmed second factor). */
  readonly hasLogin: boolean;
}

/** The address has a confirmed sign-in already, or belongs to another user row: the credentials are not written and nothing is used up. */
export class InvitationSignInRequiredError extends Error {
  constructor() {
    super('This address has a sign-in already.');
    this.name = 'InvitationSignInRequiredError';
  }
}

/** The invitation would change an owner's membership: it is refused and nothing is used up. */
export class InvitationConflictError extends Error {
  constructor() {
    super('The invitation would change the membership of an owner.');
    this.name = 'InvitationConflictError';
  }
}

export interface StoredTheme {
  readonly id: string;
  readonly name: string;
  /** The parsed theme file as it was stored. */
  readonly theme: unknown;
  readonly createdAt: Date;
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

  /** The organizations a person is a member of at `now`: ended and expired memberships do not count. */
  async memberships(userId: string, now: Date): Promise<MembershipRecord[]> {
    const rows = await this.#rows(
      sql<{ organization_id: string; organization_name: string; country: string; base_currency: string; role: MembershipRole; agents_allowed: boolean }>`
        SELECT * FROM auth_memberships(${userId}, ${now})`,
    );
    return rows.map((row) => ({
      organizationId: row.organization_id,
      organizationName: row.organization_name,
      country: row.country.trim(),
      baseCurrency: row.base_currency.trim(),
      role: row.role,
      agentsAllowed: row.agents_allowed,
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

  // --- themes of a person (ADR-0061) -----------------------------------------------------------

  async listThemes(userId: string): Promise<StoredTheme[]> {
    const rows = await this.#rows(sql<{ id: string; name: string; theme: unknown; created_at: Date }>`SELECT * FROM auth_theme_list(${userId})`);
    return rows.map((row) => ({ id: row.id, name: row.name, theme: row.theme, createdAt: row.created_at }));
  }

  /** The id of the new theme, or null when the person already has `limit` themes. */
  async createTheme(userId: string, name: string, theme: unknown, limit: number): Promise<string | null> {
    const [row] = await this.#rows(sql<{ id: string | null }>`SELECT auth_theme_create(${userId}, ${name}, ${JSON.stringify(theme)}::jsonb, ${limit}) AS id`);
    return row?.id ?? null;
  }

  /** False when the person has no such theme. */
  async renameTheme(userId: string, themeId: string, name: string): Promise<boolean> {
    const [row] = await this.#rows(sql<{ ok: boolean }>`SELECT auth_theme_rename(${userId}, ${themeId}, ${name}) AS ok`);
    return row?.ok === true;
  }

  /** Deletes an own theme; when it was the chosen one, nothing is chosen afterwards. False when the person has no such theme. */
  async deleteTheme(userId: string, themeId: string): Promise<boolean> {
    const [row] = await this.#rows(sql<{ ok: boolean }>`SELECT auth_theme_delete(${userId}, ${themeId}) AS ok`);
    return row?.ok === true;
  }

  /** `builtin:<key>` or the id of an own theme, null for nothing chosen. */
  async themeChoice(userId: string): Promise<string | null> {
    const [row] = await this.#rows(sql<{ choice: string | null }>`SELECT auth_theme_choice_get(${userId}) AS choice`);
    return row?.choice ?? null;
  }

  /** False when the choice names an own theme the person does not have (a built-in key is checked by the caller). */
  async setThemeChoice(userId: string, choice: string | null): Promise<boolean> {
    const [row] = await this.#rows(sql<{ ok: boolean }>`SELECT auth_theme_choice_set(${userId}, ${choice}) AS ok`);
    return row?.ok === true;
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

  /** Pending second-factor secrets of open invitation enrolments (`auth_invitation_enrolment_secrets`, owner role only), for the key rotation. */
  async inviteeEnrolmentSecrets(): Promise<Array<{ invitationId: string; userId: string; pendingSecret: Buffer }>> {
    const rows = await this.#rows(sql<{ invitation_id: string; user_id: string; pending_secret: Buffer }>`SELECT * FROM auth_invitation_enrolment_secrets()`);
    return rows.map((row) => ({ invitationId: row.invitation_id, userId: row.user_id, pendingSecret: row.pending_secret }));
  }

  /** Replaces a pending secret only while it still is `oldSecret` (`auth_invitation_enrolment_reseal`, owner role only). False if it changed meanwhile. */
  async resealInviteeEnrolment(invitationId: string, oldSecret: Buffer, newSecret: Buffer): Promise<boolean> {
    const [row] = await this.#rows(sql<{ ok: boolean }>`SELECT auth_invitation_enrolment_reseal(${invitationId}, ${oldSecret}, ${newSecret}) AS ok`);
    return row?.ok === true;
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

  async setSessionOrganization(userId: string, sessionId: string, organizationId: string, now: Date): Promise<boolean> {
    const [row] = await this.#rows(
      sql<{ ok: boolean }>`SELECT auth_session_set_organization(${userId}, ${sessionId}, ${organizationId}, ${now}) AS ok`,
    );
    return row?.ok === true;
  }

  // --- invitations (acceptance by token, no session) -----------------------------------------------

  /** The open invitation behind a token; undefined for an unknown, expired, used or revoked one (all alike). */
  async findInvitation(tokenHash: Buffer, now: Date): Promise<InvitationView | undefined> {
    const [row] = await this.#rows(
      sql<{
        invitation_id: string;
        organization_id: string;
        organization_name: string;
        email: string;
        display_name: string;
        role: InvitationView['role'];
        agents_allowed: boolean;
        membership_expires_at: Date | null;
        expires_at: Date;
        user_id: string | null;
        has_login: boolean;
      }>`SELECT * FROM auth_invitation_find(${tokenHash}, ${now})`,
    );
    return row === undefined
      ? undefined
      : {
          invitationId: row.invitation_id,
          organizationId: row.organization_id,
          organizationName: row.organization_name,
          email: row.email,
          displayName: row.display_name,
          role: row.role,
          agentsAllowed: row.agents_allowed,
          membershipExpiresAt: row.membership_expires_at,
          expiresAt: row.expires_at,
          userId: row.user_id,
          hasLogin: row.has_login,
        };
  }

  /** The password and the pending (sealed) second-factor secret of a new person; false when the invitation is not open or the person can sign in already. */
  async enrolInvitee(tokenHash: Buffer, now: Date, userId: string, passwordHash: string, pendingSecret: Buffer): Promise<boolean> {
    const [row] = await this.#rows(
      sql<{ ok: boolean }>`SELECT auth_invitation_enrol(${tokenHash}, ${now}, ${userId}, ${passwordHash}, ${pendingSecret}) AS ok`,
    );
    return row?.ok === true;
  }

  async inviteeEnrolment(tokenHash: Buffer, now: Date): Promise<{ userId: string; passwordHash: string; pendingSecret: Buffer } | undefined> {
    const [row] = await this.#rows(
      sql<{ user_id: string; password_hash: string; pending_secret: Buffer }>`SELECT * FROM auth_invitation_enrolment(${tokenHash}, ${now})`,
    );
    return row === undefined ? undefined : { userId: row.user_id, passwordHash: row.password_hash, pendingSecret: row.pending_secret };
  }

  /**
   * A new person's acceptance in one transaction: the invitation is used up, the user (unless `userExists`), the credential with its
   * confirmed second factor, the recovery codes and the membership are made. Undefined when the invitation is no longer open.
   * Throws `InvitationConflictError` (nothing changes) when the address belongs to an owner of the organization, and
   * `InvitationSignInRequiredError` (nothing changes) when the address has a confirmed sign-in or a user row other than `userId`.
   */
  async acceptAsNewPerson(input: {
    tokenHash: Buffer;
    now: Date;
    userId: string;
    userExists: boolean;
    passwordHash: string;
    pendingSecret: Buffer;
    step: number;
    recoveryHashes: readonly string[];
  }): Promise<{ organizationId: string; role: MembershipRole } | undefined> {
    return this.#db.transaction().execute(async (trx) => {
      const invitation = await consumeInvitation(trx, input.tokenHash, input.now, input.userId, null);
      if (invitation === undefined) return undefined;
      await sql`
        SELECT set_config('app.organization_id', ${invitation.organization_id}, true), set_config('app.actor_type', 'user', true),
               set_config('app.actor_id', ${input.userId}, true)`.execute(trx);
      // The invitation is locked by now. A user row of this address made meanwhile (a second organization's confirm) wins the unique index.
      if (!input.userExists) {
        try {
          await sql`INSERT INTO app_user (id, email, display_name) VALUES (${input.userId}, ${invitation.email}, ${invitation.display_name})`.execute(trx);
        } catch (error) {
          if ((error as { code?: string }).code === '23505') throw new InvitationSignInRequiredError();
          throw error;
        }
      }
      const allowed = (await sql<{ ok: boolean }>`SELECT auth_invitation_confirm_guard(${invitation.email}, ${input.userId}) AS ok`.execute(trx)).rows[0]?.ok;
      if (allowed !== true) throw new InvitationSignInRequiredError();
      await upsertMembership(trx, invitation, input.userId);
      await sql`SELECT auth_credential_replace(${input.userId}, ${input.passwordHash}, ${input.pendingSecret}, ${input.now})`.execute(trx);
      await sql`SELECT auth_totp_confirm(${input.userId}, ${input.step}, ${input.now})`.execute(trx);
      await sql`SELECT auth_recovery_replace(${input.userId}, ${sql.val([...input.recoveryHashes])}::text[])`.execute(trx);
      return { organizationId: invitation.organization_id, role: invitation.role as MembershipRole };
    });
  }

  /**
   * A person who can sign in accepts: the membership is made, or an ended or expired one is made current again with the invited role.
   * The session's e-mail address must be the invitation's. Undefined when the invitation is not open for this address.
   */
  async acceptAsMember(input: { tokenHash: Buffer; now: Date; userId: string; email: string }): Promise<{ organizationId: string; role: MembershipRole } | undefined> {
    return this.#db.transaction().execute(async (trx) => {
      const invitation = await consumeInvitation(trx, input.tokenHash, input.now, input.userId, input.email);
      if (invitation === undefined) return undefined;
      await sql`
        SELECT set_config('app.organization_id', ${invitation.organization_id}, true), set_config('app.actor_type', 'user', true),
               set_config('app.actor_id', ${input.userId}, true)`.execute(trx);
      await upsertMembership(trx, invitation, input.userId);
      return { organizationId: invitation.organization_id, role: invitation.role as MembershipRole };
    });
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

interface ConsumedInvitation {
  readonly invitation_id: string;
  readonly organization_id: string;
  readonly display_name: string;
  readonly email: string;
  readonly role: string;
  readonly agents_allowed: boolean;
  readonly membership_expires_at: Date | null;
}

async function consumeInvitation(trx: Transaction<Database>, tokenHash: Buffer, now: Date, userId: string, email: string | null): Promise<ConsumedInvitation | undefined> {
  return (await sql<ConsumedInvitation>`SELECT * FROM auth_invitation_consume(${tokenHash}, ${now}, ${userId}, ${email})`.execute(trx)).rows[0];
}

async function upsertMembership(trx: Transaction<Database>, invitation: ConsumedInvitation, userId: string): Promise<void> {
  const row = (
    await sql<{ id: string }>`
      INSERT INTO membership (organization_id, user_id, role, agents_allowed, expires_at)
      VALUES (${invitation.organization_id}, ${userId}, ${invitation.role}, ${invitation.agents_allowed}, ${invitation.membership_expires_at})
      ON CONFLICT (organization_id, user_id) DO UPDATE
        SET role = EXCLUDED.role, agents_allowed = EXCLUDED.agents_allowed, expires_at = EXCLUDED.expires_at, ended_at = NULL
        WHERE membership.role <> 'owner'
      RETURNING id`.execute(trx)
  ).rows[0];
  if (row === undefined) throw new InvitationConflictError();
}
