/**
 * Human sign-in: password, second factor, sessions, the first-run setup. Everything here is a decision about who may
 * do what; the transport (cookies, headers, status codes) is the router's. Time and randomness that matter for tests
 * come in as options.
 *
 * What an attacker learns: nothing about which e-mail addresses exist (an unknown address and a wrong password give the
 * same answer after the same work, including a full password hash for a dummy), and a pending token is worth nothing
 * without a second factor. Guessing is slowed per account and per client address with exponential back-off held in
 * PostgreSQL (limits below).
 */
import type { CountryRegistry } from '@marie/core';
import { randomUUID } from 'node:crypto';
import { InvitationConflictError, InvitationSignInRequiredError, PgAuthStore, SetupClosedError, runSetup, type MembershipRecord, type ThrottlePolicy, type createDatabase } from '@marie/db';

type Db = ReturnType<typeof createDatabase>;
import { HttpError } from './http.js';
import { totpAad } from './keys.js';
import { SecretBox } from './secret-box.js';
import {
  DEFAULT_PASSWORD_PARAMETERS,
  checkPasswordRules,
  hashPassword,
  needsRehash,
  verifyPassword,
  type PasswordParameters,
} from './password.js';
import { generateTotpSecret, matchTotp, otpauthUri, timeStep } from './totp.js';
import {
  RECOVERY_CODE_COUNT,
  hashRecoveryCode,
  hashToken,
  newRecoveryCode,
  newToken,
  sha256Hex,
} from './tokens.js';

export interface AuthConfig {
  /** A session ends after this long without a request. Default 4 hours. */
  readonly idleSeconds: number;
  /** A session ends this long after sign-in whatever happens. Default 7 days. */
  readonly absoluteSeconds: number;
  /** A session made with "stay signed in" lives this long; its idle limit is the same, so it has none in effect. Default 30 days. */
  readonly rememberSeconds: number;
  /** How long the pending token between the password and the second factor lives. Default 5 minutes. */
  readonly pendingSeconds: number;
  /** Wrong second-factor attempts a pending token survives. Default 5. */
  readonly pendingMaxAttempts: number;
  /** `last_seen_at` moves at most this often. Default 60 s. */
  readonly touchSeconds: number;
  readonly passwordParameters: PasswordParameters;
  /** Shown by authenticator apps next to the account. */
  readonly issuer: string;
}

export const DEFAULT_AUTH_CONFIG: AuthConfig = {
  idleSeconds: 4 * 3600,
  absoluteSeconds: 7 * 24 * 3600,
  rememberSeconds: 30 * 24 * 3600,
  pendingSeconds: 300,
  pendingMaxAttempts: 5,
  touchSeconds: 60,
  passwordParameters: DEFAULT_PASSWORD_PARAMETERS,
  issuer: 'MARIE',
};

/**
 * Throttling. Per account (key: SHA-256 of the e-mail, or of the user id for second-factor guesses): the first 5 wrong
 * answers cost nothing, then the account waits 30 s, 60 s, 120 s ... up to 15 minutes. Per client address: the first 20
 * wrong answers are free, then the same doubling. A key quiet for an hour starts again. A successful sign-in resets the
 * account's counter, never the address's (otherwise one's own account would wash the address clean).
 * Waiting out the limit is the only effect: no account is ever locked for good, so an attacker who knows an e-mail can
 * delay its owner by at most 15 minutes at a time.
 */
export const ACCOUNT_THROTTLE: ThrottlePolicy = { free: 5, baseSeconds: 30, capSeconds: 900, decaySeconds: 3600 };
export const ADDRESS_THROTTLE: ThrottlePolicy = { free: 20, baseSeconds: 30, capSeconds: 900, decaySeconds: 3600 };

export interface Organization {
  readonly id: string;
  readonly name: string;
  readonly country: string;
  readonly baseCurrency: string;
  readonly role: string;
  readonly agentsAllowed: boolean;
}

export interface SignedInContext {
  readonly sessionId: string;
  readonly userId: string;
  readonly email: string;
  readonly displayName: string;
  /** The organization the session acts in; null only for a user without any membership (cannot happen after sign-in). */
  readonly organization: MembershipRecord | undefined;
  readonly memberships: readonly MembershipRecord[];
  readonly expiresAt: Date;
  /** The idle limit of this session. */
  readonly idleSeconds: number;
  /** Made with "stay signed in". */
  readonly remembered: boolean;
  /** Days a new remembered session of this person lives (their choice, capped by the installation's maximum). */
  readonly rememberDays: number;
  /** The most days an installation allows (MARIE_SESSION_REMEMBER_DAYS). */
  readonly rememberMaxDays: number;
  readonly tokenHash: Buffer;
}

const EMAIL = /^[^\s@]{1,64}@[^\s@]{1,255}\.[^\s@]{2,63}$/u;

export function normaliseEmail(email: string): string {
  const clean = email.trim().toLowerCase();
  if (clean.length > 254 || !EMAIL.test(clean)) throw new HttpError(400, 'invalid_input', 'The e-mail address is not valid.');
  return clean;
}

const TOTP_CODE = /^\d{3}\s?\d{3}$/u;

export interface AuthServiceOptions {
  readonly db: Db;
  readonly countries: CountryRegistry;
  /** Seals TOTP secrets before they are stored and opens them for verification. */
  readonly secrets: SecretBox;
  readonly config?: Partial<AuthConfig>;
  readonly clock?: () => Date;
}

export class AuthService {
  readonly store: PgAuthStore;
  readonly config: AuthConfig;
  readonly #db: Db;
  readonly #secrets: SecretBox;
  readonly #countries: CountryRegistry;
  readonly #clock: () => Date;
  /** A hash of a password nobody has, verified for unknown e-mail addresses so they cost the same time as known ones. */
  #dummyHash: Promise<string> | undefined;

  constructor(options: AuthServiceOptions) {
    this.#db = options.db;
    this.store = new PgAuthStore(options.db);
    this.#countries = options.countries;
    this.#secrets = options.secrets;
    this.config = { ...DEFAULT_AUTH_CONFIG, ...options.config };
    this.#clock = options.clock ?? (() => new Date());
  }

  /** A TOTP secret as stored: sealed and bound to the user it belongs to. */
  sealTotpSecret(userId: string, secret: Buffer): Buffer {
    return this.#secrets.seal(secret, totpAad(userId));
  }

  #openTotp(userId: string, sealed: Buffer): Buffer {
    return this.#secrets.open(sealed, totpAad(userId));
  }

  now(): Date {
    return this.#clock();
  }

  #dummy(): Promise<string> {
    this.#dummyHash ??= hashPassword(newToken(), this.config.passwordParameters);
    return this.#dummyHash;
  }

  // --- throttling -------------------------------------------------------------------------------

  async #guard(keys: readonly string[]): Promise<void> {
    const now = this.now();
    const until = await this.store.blockedUntil(keys, now);
    if (until !== undefined) {
      const seconds = Math.max(1, Math.ceil((until.getTime() - now.getTime()) / 1000));
      throw new HttpError(429, 'too_many_attempts', `Too many attempts. Try again in ${seconds} seconds.`, {
        headers: { 'Retry-After': String(seconds) },
        extra: { retryAfterSeconds: seconds },
      });
    }
  }

  async #fail(keys: readonly string[]): Promise<void> {
    const now = this.now();
    for (const key of keys) await this.store.recordFailure(key, now, key.startsWith('c:') ? ADDRESS_THROTTLE : ACCOUNT_THROTTLE);
  }

  // --- sign-in -------------------------------------------------------------------------------------

  /** Step 1. Always the same answer for an unknown e-mail and a wrong password. Returns a pending token, never a session. */
  async signIn(input: { email: string; password: string; address: string }): Promise<{ pendingToken: string; expiresInSeconds: number }> {
    const email = input.email.trim().toLowerCase();
    const keys = [`a:${sha256Hex(email)}`, `c:${input.address}`];
    await this.#guard(keys);

    const record = email.length <= 254 ? await this.store.loginLookup(email) : undefined;
    // Unknown e-mail, abandoned setup (no confirmed second factor): verify against the dummy so the work is the same.
    const known = record !== undefined && record.totpConfirmed;
    const ok = await verifyPassword(input.password.slice(0, 1024), known ? record.passwordHash : await this.#dummy());
    if (!known || !ok) {
      await this.#fail(keys);
      throw new HttpError(401, 'invalid_credentials', 'The e-mail address or the password is wrong.');
    }

    // The password is right. The counter for this account starts from zero; the second factor has its own (per user).
    await this.store.resetThrottle(keys[0] as string);
    if (needsRehash(record.passwordHash, this.config.passwordParameters)) {
      await this.store.setPassword(record.userId, await hashPassword(input.password, this.config.passwordParameters), this.now());
    }
    const pendingToken = newToken();
    await this.store.createPending(hashToken(pendingToken), record.userId, this.now(), this.config.pendingSeconds);
    return { pendingToken, expiresInSeconds: this.config.pendingSeconds };
  }

  /**
   * A TOTP code or a recovery code, checked against what is stored; true at most once per code. TOTP: the code must
   * belong to a time step higher than any accepted before (replay). Recovery code: the stored hash is marked used.
   */
  async #verifySecondFactor(userId: string, code: string): Promise<boolean> {
    const clean = code.trim();
    if (clean === '' || clean.length > 64) return false;
    if (!TOTP_CODE.test(clean)) return this.store.useRecoveryCode(userId, hashRecoveryCode(clean), this.now());
    const record = await this.store.totp(userId);
    if (record?.secret === null || record === undefined) return false;
    const step = matchTotp(this.#openTotp(userId, record.secret), clean, this.now());
    return step !== undefined && (await this.store.acceptTotpStep(userId, step));
  }

  /** Step 2: the pending token and a TOTP or recovery code give a session. The session id is new (rotation). */
  async secondFactor(input: {
    pendingToken: string;
    code: string;
    address: string;
    userAgent: string | null;
    /** "Stay signed in": a session of `rememberSeconds` without an idle limit of its own. Default false. */
    remember?: boolean;
  }): Promise<{ token: string; context: SignedInContext; lifetimeSeconds: number }> {
    const pendingHash = hashToken(input.pendingToken);
    const userId = await this.store.pendingUser(pendingHash, this.now());
    if (userId === undefined) {
      await this.#fail([`c:${input.address}`]);
      throw new HttpError(401, 'invalid_pending_token', 'The sign-in step expired. Start again with your password.');
    }
    const keys = [`u:${userId}`, `c:${input.address}`];
    await this.#guard(keys);

    if (!(await this.#verifySecondFactor(userId, input.code))) {
      await this.#fail(keys);
      const left = await this.store.failPending(pendingHash, this.config.pendingMaxAttempts);
      throw new HttpError(
        401,
        'invalid_code',
        left > 0 ? 'The code is wrong or was used already.' : 'The code is wrong. Start again with your password.',
        { extra: { attemptsLeft: left } },
      );
    }
    await this.store.deletePending(pendingHash);
    await this.store.resetThrottle(keys[0] as string);

    const memberships = await this.store.memberships(userId, this.now());
    const first = memberships[0];
    if (first === undefined) {
      throw new HttpError(403, 'no_organization', 'This account belongs to no organization.');
    }
    const token = newToken();
    const lifetimeSeconds =
      input.remember === true ? this.#rememberSecondsOf(await this.store.rememberDays(userId)) : this.config.absoluteSeconds;
    await this.store.createSession({
      tokenHash: hashToken(token),
      userId,
      organizationId: first.organizationId,
      now: this.now(),
      absoluteSeconds: lifetimeSeconds,
      ...(input.remember === true && { idleSeconds: lifetimeSeconds }),
      clientAddress: input.address,
      userAgent: input.userAgent?.slice(0, 300) ?? null,
    });
    const context = await this.resolve(token);
    if (context === undefined) throw new Error('A session that was just created does not resolve.');
    return { token, context, lifetimeSeconds };
  }

  get #rememberMaxDays(): number {
    return Math.floor(this.config.rememberSeconds / 86_400);
  }

  /** The lifetime of a new remembered session: the person's choice (or the installation's default), never above the installation's maximum. */
  #rememberSecondsOf(chosen: number | null): number {
    return chosen === null ? this.config.rememberSeconds : Math.min(chosen * 86_400, this.config.rememberSeconds);
  }

  #rememberDaysOf(chosen: number | null): number {
    return Math.floor(this.#rememberSecondsOf(chosen) / 86_400);
  }

  /** Sets how many days a later "stay signed in" session lives. Only sessions made afterwards are affected. */
  async setRememberDays(context: SignedInContext, days: number): Promise<{ rememberDays: number; rememberMaxDays: number }> {
    if (!Number.isInteger(days) || days < 1 || days > this.#rememberMaxDays) {
      throw new HttpError(400, 'invalid_input', `"days" must be a whole number from 1 to ${this.#rememberMaxDays}.`);
    }
    await this.store.setRememberDays(context.userId, days);
    return { rememberDays: days, rememberMaxDays: this.#rememberMaxDays };
  }

  /** The session behind a cookie value, with the user's memberships; undefined when it is unknown, ended or expired. */
  async resolve(token: string): Promise<SignedInContext | undefined> {
    const tokenHash = hashToken(token);
    const session = await this.store.resolveSession(tokenHash, this.now(), this.config.idleSeconds, this.config.touchSeconds);
    if (session === undefined) return undefined;
    const memberships = await this.store.memberships(session.userId, this.now());
    // A membership that was removed takes effect at once: the session then acts in another organization or none.
    const organization = memberships.find((m) => m.organizationId === session.organizationId) ?? memberships[0];
    return {
      sessionId: session.sessionId,
      userId: session.userId,
      email: session.email,
      displayName: session.displayName,
      organization,
      memberships,
      expiresAt: session.expiresAt,
      idleSeconds: session.idleSeconds,
      remembered: session.remembered,
      rememberDays: this.#rememberDaysOf(session.rememberDays),
      rememberMaxDays: this.#rememberMaxDays,
      tokenHash,
    };
  }

  async signOut(context: SignedInContext): Promise<void> {
    await this.store.endSession(context.userId, context.sessionId, this.now());
  }

  async switchOrganization(context: SignedInContext, organizationId: string): Promise<void> {
    if (!(await this.store.setSessionOrganization(context.userId, context.sessionId, organizationId, this.now()))) {
      throw new HttpError(403, 'not_a_member', 'You are not a member of this organization.');
    }
  }

  async listSessions(context: SignedInContext): Promise<
    Array<{ id: string; current: boolean; createdAt: string; lastSeenAt: string; expiresAt: string; clientAddress: string | null; userAgent: string | null; remembered: boolean }>
  > {
    const rows = await this.store.listSessions(context.userId, this.now(), this.config.idleSeconds);
    return rows.map((row) => ({
      id: row.sessionId,
      current: row.sessionId === context.sessionId,
      createdAt: row.createdAt.toISOString(),
      lastSeenAt: row.lastSeenAt.toISOString(),
      expiresAt: row.expiresAt.toISOString(),
      clientAddress: row.clientAddress,
      userAgent: row.userAgent,
      remembered: row.remembered,
    }));
  }

  async endSession(context: SignedInContext, sessionId: string): Promise<void> {
    if (!(await this.store.endSession(context.userId, sessionId, this.now()))) {
      throw new HttpError(404, 'unknown_session', 'No such session.');
    }
  }

  /** Ends all sessions but the current one; returns how many. */
  async endOtherSessions(context: SignedInContext): Promise<number> {
    return this.store.endAllSessions(context.userId, context.sessionId, this.now());
  }

  // --- credentials -----------------------------------------------------------------------------------

  /** Password and a fresh second factor, for the steps that change credentials. Failures count like failed sign-ins. */
  async #reauthenticate(context: SignedInContext, input: { currentPassword: string; code: string; address: string }): Promise<void> {
    const keys = [`u:${context.userId}`, `c:${input.address}`];
    await this.#guard(keys);
    const record = await this.store.totp(context.userId);
    const passwordOk = record !== undefined && (await verifyPassword(input.currentPassword.slice(0, 1024), record.passwordHash));
    // The second factor is checked even when the password is wrong, so the answer does not say which part failed.
    const codeOk = await this.#verifySecondFactor(context.userId, input.code);
    if (!passwordOk || !codeOk) {
      await this.#fail(keys);
      throw new HttpError(403, 'reauthentication_failed', 'The current password or the code is wrong.');
    }
  }

  /** The fresh confirmation for steps that need one (password and a second-factor code); throws 403 `reauthentication_failed`, throttled like a sign-in. */
  async reauthenticate(context: SignedInContext, input: { currentPassword: string; code: string; address: string }): Promise<void> {
    await this.#reauthenticate(context, input);
  }

  /** New password; every other session ends, the current one stays. */
  async changePassword(
    context: SignedInContext,
    input: { currentPassword: string; newPassword: string; code: string; address: string },
  ): Promise<{ endedSessions: number }> {
    const problem = checkPasswordRules(input.newPassword, context.email);
    if (problem !== undefined) throw passwordProblem(problem);
    await this.#reauthenticate(context, input);
    await this.store.setPassword(context.userId, await hashPassword(input.newPassword, this.config.passwordParameters), this.now());
    return { endedSessions: await this.store.endAllSessions(context.userId, context.sessionId, this.now()) };
  }

  /** Starts a re-enrolment: a new secret that becomes active only once a code from it is confirmed. The old one keeps working until then. */
  async beginTotpEnrolment(
    context: SignedInContext,
    input: { currentPassword: string; code: string; address: string },
  ): Promise<{ secret: string; otpauthUri: string }> {
    await this.#reauthenticate(context, input);
    const secret = generateTotpSecret();
    await this.store.setPendingTotp(context.userId, this.sealTotpSecret(context.userId, secret));
    return this.#enrolmentOf(secret, context.email);
  }

  #enrolmentOf(secret: Buffer, email: string): { secret: string; otpauthUri: string } {
    const uri = otpauthUri({ secret, account: email, issuer: this.config.issuer });
    return { secret: new URL(uri).searchParams.get('secret') as string, otpauthUri: uri };
  }

  /** Confirms the pending secret with a code from it. New recovery codes (shown once), and every other session ends. */
  async confirmTotpEnrolment(context: SignedInContext, input: { code: string; address: string }): Promise<{ recoveryCodes: string[] }> {
    const keys = [`u:${context.userId}`, `c:${input.address}`];
    await this.#guard(keys);
    const record = await this.store.totp(context.userId);
    const step = record?.pendingSecret === null || record === undefined ? undefined : matchTotp(this.#openTotp(context.userId, record.pendingSecret), input.code, this.now());
    if (step === undefined || !(await this.store.confirmPendingTotp(context.userId, step, this.now()))) {
      await this.#fail(keys);
      throw new HttpError(400, 'invalid_code', 'The code does not match the new secret.');
    }
    await this.store.endAllSessions(context.userId, context.sessionId, this.now());
    return { recoveryCodes: await this.#newRecoveryCodes(context.userId) };
  }

  async regenerateRecoveryCodes(
    context: SignedInContext,
    input: { currentPassword: string; code: string; address: string },
  ): Promise<{ recoveryCodes: string[] }> {
    await this.#reauthenticate(context, input);
    return { recoveryCodes: await this.#newRecoveryCodes(context.userId) };
  }

  async #newRecoveryCodes(userId: string): Promise<string[]> {
    const codes = Array.from({ length: RECOVERY_CODE_COUNT }, newRecoveryCode);
    await this.store.replaceRecoveryCodes(userId, codes.map(hashRecoveryCode));
    return codes;
  }

  async recoveryCodesLeft(userId: string): Promise<number> {
    return this.store.remainingRecoveryCodes(userId);
  }

  // --- first-run setup -------------------------------------------------------------------------------

  async setupStage(): Promise<'none' | 'enrolment_pending' | 'complete'> {
    const state = await this.store.setupState();
    return state === 'pending' ? 'enrolment_pending' : state;
  }

  /**
   * Creates a fresh setup token (the old one stops working), valid until the first user is confirmed. Returns it so the
   * server can print it once; only its hash is stored. Returns undefined when setup is not possible (a user exists).
   */
  async issueSetupToken(): Promise<string | undefined> {
    const token = newToken();
    return (await this.store.setSetupToken(hashToken(token), this.now())) ? token : undefined;
  }

  /**
   * 403 `invalid_setup_token` unless the token is the current one and setup is not complete; throttled by client address like a sign-in. Public for the
   * routes of a restore during setup, which have to check it before anything else.
   */
  async checkSetupToken(token: string, address: string): Promise<void> {
    const keys = [`c:${address}`];
    await this.#guard(keys);
    if (!(await this.store.checkSetupToken(hashToken(token)))) {
      await this.#fail(keys);
      throw new HttpError(403, 'invalid_setup_token', 'The setup token is wrong, or setup is already done.');
    }
  }

  /**
   * Creates the user, the organization and an owner membership, with the password and a pending TOTP secret. The account
   * cannot sign in until `confirmSetup` has proven the second factor; calling this again before that replaces the
   * abandoned attempt (same user and organization, new values and a new secret).
   */
  async setup(input: {
    setupToken: string;
    email: string;
    displayName: string;
    password: string;
    organizationName: string;
    country: string;
    address: string;
  }): Promise<{ userId: string; organizationId: string; totp: { secret: string; otpauthUri: string }; baseCurrency: string }> {
    await this.checkSetupToken(input.setupToken, input.address);
    const email = normaliseEmail(input.email);
    const displayName = input.displayName.trim();
    const organizationName = input.organizationName.trim();
    if (displayName === '' || displayName.length > 200) throw new HttpError(400, 'invalid_input', 'The name must have 1 to 200 characters.');
    if (organizationName === '' || organizationName.length > 200) {
      throw new HttpError(400, 'invalid_input', 'The organization name must have 1 to 200 characters.');
    }
    const problem = checkPasswordRules(input.password, email);
    if (problem !== undefined) throw passwordProblem(problem);
    if (!this.#countries.codes().includes(input.country)) {
      throw new HttpError(400, 'unsupported_country', `No country module for "${input.country}". Available: ${this.#countries.codes().join(', ')}.`);
    }
    const baseCurrency = this.#countries.get(input.country).meta.defaultCurrency;

    const secret = generateTotpSecret();
    try {
      const created = await runSetup(this.#db, {
        email,
        displayName,
        organizationName,
        country: input.country,
        baseCurrency,
        passwordHash: await hashPassword(input.password, this.config.passwordParameters),
        pendingSecret: (userId) => this.sealTotpSecret(userId, secret),
        now: this.now(),
      });
      return { userId: created.userId, organizationId: created.organizationId, totp: this.#enrolmentOf(secret, email), baseCurrency };
    } catch (error) {
      if (error instanceof SetupClosedError) throw new HttpError(409, 'setup_closed', 'The setup is already done.');
      throw error;
    }
  }

  /** Proves the authenticator app works. Setup is over: the token is deleted and the recovery codes are returned (once). */
  async confirmSetup(input: { setupToken: string; code: string; address: string }): Promise<{ recoveryCodes: string[] }> {
    await this.checkSetupToken(input.setupToken, input.address);
    const pending = await this.store.pendingSetup();
    if (pending === undefined) throw new HttpError(409, 'setup_not_started', 'Start the setup first.');
    const record = await this.store.totp(pending.userId);
    const step = record?.pendingSecret === null || record === undefined ? undefined : matchTotp(this.#openTotp(pending.userId, record.pendingSecret), input.code, this.now());
    if (step === undefined || !(await this.store.confirmPendingTotp(pending.userId, step, this.now()))) {
      await this.#fail([`c:${input.address}`]);
      throw new HttpError(400, 'invalid_code', 'The code does not match. Check the clock of your device and try the next code.');
    }
    const recoveryCodes = await this.#newRecoveryCodes(pending.userId);
    await this.store.clearSetupToken();
    return { recoveryCodes };
  }

  // --- invitations (ADR-0048): acceptance by token, without a session -----------------------------------

  /** One and the same 404 for an unknown, expired, used and revoked token. */
  #noInvitation(): HttpError {
    return new HttpError(404, 'not_found', 'No such invitation.');
  }

  async #openInvitation(token: string, address: string) {
    const keys = [`c:${address}`];
    await this.#guard(keys);
    const invitation = token.length > 200 ? undefined : await this.store.findInvitation(hashToken(token), this.now());
    if (invitation === undefined) {
      await this.#fail(keys);
      throw this.#noInvitation();
    }
    return invitation;
  }

  /** What the page of the link shows. */
  async invitationView(input: { token: string; address: string }): Promise<{
    organizationName: string;
    email: string;
    displayName: string;
    role: string;
    expiresAt: string;
    hasLogin: boolean;
  }> {
    const invitation = await this.#openInvitation(input.token, input.address);
    return {
      organizationName: invitation.organizationName,
      email: invitation.email,
      displayName: invitation.displayName,
      role: invitation.role,
      expiresAt: invitation.expiresAt.toISOString(),
      hasLogin: invitation.hasLogin,
    };
  }

  /** A new person chooses a password and starts the second-factor enrolment; calling it again replaces the earlier attempt. */
  async invitationBegin(input: { token: string; password: string; address: string }): Promise<{ totp: { secret: string; otpauthUri: string }; email: string; next: string }> {
    const invitation = await this.#openInvitation(input.token, input.address);
    if (invitation.hasLogin) throw new HttpError(409, 'sign_in_required', 'This address has a sign-in already. Sign in, then accept the invitation.');
    const problem = checkPasswordRules(input.password, invitation.email);
    if (problem !== undefined) throw passwordProblem(problem);
    const userId = invitation.userId ?? randomUUID();
    const secret = generateTotpSecret();
    const stored = await this.store.enrolInvitee(
      hashToken(input.token),
      this.now(),
      userId,
      await hashPassword(input.password, this.config.passwordParameters),
      this.sealTotpSecret(userId, secret),
    );
    if (!stored) throw this.#noInvitation();
    return { totp: this.#enrolmentOf(secret, invitation.email), email: invitation.email, next: 'POST /api/invitations/<token>/confirm' };
  }

  /** The code of the authenticator app proves the enrolment: user, sign-in and membership are made in one transaction. */
  async invitationConfirm(input: { token: string; code: string; address: string }): Promise<{ recoveryCodes: string[]; organizationName: string }> {
    const invitation = await this.#openInvitation(input.token, input.address);
    if (invitation.hasLogin) throw new HttpError(409, 'sign_in_required', 'This address has a sign-in already. Sign in, then accept the invitation.');
    const tokenHash = hashToken(input.token);
    const keys = [`i:${sha256Hex(input.token)}`, `c:${input.address}`];
    await this.#guard(keys);
    const enrolment = await this.store.inviteeEnrolment(tokenHash, this.now());
    if (enrolment === undefined) throw new HttpError(409, 'enrolment_not_started', 'Choose a password first.');
    const step = matchTotp(this.#openTotp(enrolment.userId, enrolment.pendingSecret), input.code, this.now());
    if (step === undefined) {
      await this.#fail(keys);
      throw new HttpError(400, 'invalid_code', 'The code does not match. Check the clock of your device and try the next code.');
    }
    const recoveryCodes = Array.from({ length: RECOVERY_CODE_COUNT }, newRecoveryCode);
    // An existing user row of this address (no confirmed sign-in) wins over the id the enrolment was begun with. The secret was sealed for the
    // enrolment's id: open it and seal it again with the current key for the user that gets it.
    const userId = invitation.userId ?? enrolment.userId;
    const pendingSecret = this.sealTotpSecret(userId, this.#openTotp(enrolment.userId, enrolment.pendingSecret));
    try {
      const accepted = await this.store.acceptAsNewPerson({
        tokenHash,
        now: this.now(),
        userId,
        userExists: invitation.userId !== null,
        passwordHash: enrolment.passwordHash,
        pendingSecret,
        step,
        recoveryHashes: recoveryCodes.map(hashRecoveryCode),
      });
      if (accepted === undefined) throw this.#noInvitation();
    } catch (error) {
      if (error instanceof InvitationConflictError) throw new HttpError(409, 'invitation_conflict', 'This address already belongs to the owner of the organization.');
      if (error instanceof InvitationSignInRequiredError) throw new HttpError(409, 'sign_in_required', 'This address has a sign-in already. Sign in, then accept the invitation.');
      throw error;
    }
    return { recoveryCodes, organizationName: invitation.organizationName };
  }

  /** A person who can sign in accepts with their session; the session's e-mail address must be the invitation's. */
  async invitationAcceptExisting(context: SignedInContext, input: { token: string; address: string }): Promise<{ organizationId: string; organizationName: string; role: string }> {
    const invitation = await this.#openInvitation(input.token, input.address);
    if (invitation.email !== context.email.toLowerCase()) {
      throw new HttpError(403, 'wrong_account', 'This invitation is for another e-mail address. Sign in with that address.');
    }
    try {
      const accepted = await this.store.acceptAsMember({ tokenHash: hashToken(input.token), now: this.now(), userId: context.userId, email: context.email });
      if (accepted === undefined) throw this.#noInvitation();
    } catch (error) {
      if (error instanceof InvitationConflictError) throw new HttpError(409, 'invitation_conflict', 'You own this organization already.');
      throw error;
    }
    return { organizationId: invitation.organizationId, organizationName: invitation.organizationName, role: invitation.role };
  }

  /** The current TOTP step, exposed for tests. */
  currentStep(): number {
    return timeStep(this.now());
  }
}

function passwordProblem(problem: NonNullable<ReturnType<typeof checkPasswordRules>>): HttpError {
  const message =
    problem === 'too_short'
      ? 'The password must have at least 12 characters.'
      : problem === 'too_long'
        ? 'The password must have at most 256 characters.'
        : 'The password must not be your e-mail address.';
  return new HttpError(400, 'invalid_password', message, { code: problem });
}

export const organizationView = (membership: MembershipRecord): Organization => ({
  id: membership.organizationId,
  name: membership.organizationName,
  country: membership.country,
  baseCurrency: membership.baseCurrency,
  role: membership.role,
  agentsAllowed: membership.agentsAllowed,
});
