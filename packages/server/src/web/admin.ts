/**
 * Operator tools that need the database owner role. There is no e-mail yet, so a person who lost both their password
 * and their recovery codes (or their authenticator) cannot reset anything themselves: the operator does it here, on the
 * machine that runs the database. Not reachable over HTTP, and the application role cannot run it (it has no access to
 * the tables; see migration 0009).
 */
import { randomBytes } from 'node:crypto';
import { PgAuthStore, createDatabase, type createPool } from '@marie/db';
import { resealBackupKeys, resealInvitationEnrolments, resealBankConnections, resealBankFetchKeys, resealErsteConnects, resealExtractionTokens, resealMailSettings, resealSigningKeys, sealTotpSecrets } from './keys.js';
import { DEFAULT_PASSWORD_PARAMETERS, hashPassword } from './password.js';
import type { SecretBox } from './secret-box.js';
import { base32Encode, generateTotpSecret, otpauthUri, timeStep } from './totp.js';
import { RECOVERY_CODE_COUNT, hashRecoveryCode, newRecoveryCode } from './tokens.js';

export interface CredentialReset {
  readonly email: string;
  readonly password: string;
  readonly totpSecret: string;
  readonly otpauthUri: string;
  readonly recoveryCodes: readonly string[];
}

export class UnknownUserError extends Error {
  constructor(email: string) {
    super(`No user with the e-mail address ${email}.`);
    this.name = 'UnknownUserError';
  }
}

/**
 * Gives an existing user a new generated password, a new TOTP secret (already confirmed: the operator hands these to
 * the person) and ten new recovery codes; ends all their sessions and clears the sign-in throttling. Works for a user
 * that never had credentials too. The new password is meant to be changed at once. `pool` must be a connection of the
 * owner role.
 */
export async function resetCredentials(
  pool: ReturnType<typeof createPool>,
  email: string,
  options: { readonly box: SecretBox; readonly now?: Date; readonly issuer?: string },
): Promise<CredentialReset> {
  const now = options.now ?? new Date();
  const clean = email.trim().toLowerCase();
  const password = randomBytes(18).toString('base64url');
  const secret = generateTotpSecret();
  const codes = Array.from({ length: RECOVERY_CODE_COUNT }, newRecoveryCode);
  const passwordHash = await hashPassword(password, DEFAULT_PASSWORD_PARAMETERS);

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const user = await client.query<{ id: string }>('SELECT id FROM app_user WHERE email = $1', [clean]);
    const id = user.rows[0]?.id;
    if (id === undefined) throw new UnknownUserError(clean);
    await client.query('SELECT auth_credential_replace($1, $2, $3, $4)', [id, passwordHash, options.box.seal(secret, `user_credential:totp:${id}`), now]);
    await client.query('SELECT auth_totp_confirm($1, $2, $3)', [id, timeStep(now), now]);
    await client.query('SELECT auth_recovery_replace($1, $2::text[])', [id, codes.map(hashRecoveryCode)]);
    await client.query('SELECT auth_session_end_all($1, NULL, $2)', [id, now]);
    await client.query('DELETE FROM pending_sign_in WHERE user_id = $1', [id]);
    // Throttling is per key and the keys are hashes: the operator clears all of it.
    await client.query('DELETE FROM sign_in_throttle');
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
  return {
    email: clean,
    password,
    totpSecret: base32Encode(secret),
    otpauthUri: otpauthUri({ secret, account: clean, issuer: options.issuer ?? 'MARIE' }),
    recoveryCodes: codes,
  };
}

export interface ResealReport {
  /** TOTP secrets that were plain text and are sealed now. */
  readonly totpSealed: number;
  /** TOTP secrets sealed with another configured key and sealed with the current one now. */
  readonly totpResealed: number;
  /** Mail passwords sealed with another configured key and sealed with the current one now. */
  readonly mailResealed: number;
  /** Bank connection data sealed with another configured key and sealed with the current one now. */
  readonly bankConnectionsResealed: number;
  /** Secrets of the YAXI keys sealed with another configured key and sealed with the current one now. */
  readonly bankFetchKeysResealed: number;
  /** Credentials of Erste Connect sealed with another configured key and sealed with the current one now. */
  readonly ersteConnectResealed: number;
  /** Provider tokens of the Belegerkennung sealed with another configured key and sealed with the current one now. */
  readonly extractionTokensResealed: number;
  /** Backup keys sealed with another configured key and sealed with the current one now. */
  readonly backupKeysResealed: number;
  /** Signing keys of the authorization server sealed with another configured key and sealed with the current one now. */
  readonly signingKeysResealed: number;
  /** Pending authenticator secrets of invitations (people who are not users yet) sealed with another configured key and sealed with the current one now. */
  readonly invitationEnrolmentsResealed: number;
}

/**
 * Opens every stored TOTP secret and mail password with the configured key(s), seals plain-text TOTP secrets and
 * re-seals values of an older key with the current one. Idempotent. Throws `SecretBoxError` if a value cannot be opened
 * (wrong or missing key). `pool` must be a connection of the owner role: the application role may not run the
 * cross-organization functions (migration 0047). Counts only, never values.
 */
export async function resealSecrets(pool: ReturnType<typeof createPool>, box: SecretBox): Promise<ResealReport> {
  const db = createDatabase(pool);
  const authStore = new PgAuthStore(db);
  const totp = await sealTotpSecrets(authStore, box);
  const enrolments = await resealInvitationEnrolments(authStore, box);
  const mail = await resealMailSettings(db, box);
  const bank = await resealBankConnections(db, box);
  const fetchKeys = await resealBankFetchKeys(db, box);
  const ersteConnect = await resealErsteConnects(db, box);
  const extractionTokens = await resealExtractionTokens(db, box);
  const backupKeys = await resealBackupKeys(db, box);
  const signingKeys = await resealSigningKeys(db, box);
  return { totpSealed: totp.sealed, totpResealed: totp.resealed, mailResealed: mail.resealed, bankConnectionsResealed: bank.resealed, bankFetchKeysResealed: fetchKeys.resealed, ersteConnectResealed: ersteConnect.resealed, extractionTokensResealed: extractionTokens.resealed, backupKeysResealed: backupKeys.resealed, signingKeysResealed: signingKeys.resealed, invitationEnrolmentsResealed: enrolments.resealed };
}
