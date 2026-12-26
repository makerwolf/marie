/**
 * Secrets at rest. At start-up the server handles the signing keys of the authorization server (generated once, stored
 * sealed, rotated on a schedule); it opens them with the configured key first, so a wrong or missing key stops it here,
 * before it serves anything. The TOTP secrets and mail passwords of all users and organizations are sealed (if they are
 * still plain text) and re-sealed after a key change by the operator command `pnpm secrets:reseal` (`reseal` in
 * admin-main.ts) over the owner role: the long-lived application role cannot read them in bulk (migration 0047).
 */
import { PgAuthStore, PgSigningKeyStore, listBackupKeysSealed, resealBackupKey, listBankConnectionSecrets, listBankFetchKeySecrets, listErsteConnectSecrets, resealErsteConnect, listExtractionTokenSecrets, resealExtractionToken, listMailSettingsSecrets, resealBankConnection, resealBankFetchKey, resealMailSettingsPassword } from '@marie/db';
import { calculateJwkThumbprint, exportJWK, generateKeyPair, type JWK } from 'jose';
import type { createDatabase } from '@marie/db';
import { SecretBox } from './secret-box.js';

type Db = ReturnType<typeof createDatabase>;

/** A new signing key is created once the newest is this old (days). */
export const KEY_ROTATION_DAYS = 90;
/** A key that a newer one has replaced stays published this long (days) so that tokens it signed can still be verified. */
export const KEY_RETIRE_AFTER_DAYS = 7;
const SIGNING_ALG = 'ES256';
const DAY_MS = 86_400_000;

export const signingKeyAad = (kid: string): string => `oauth_signing_key:${kid}`;
export const totpAad = (userId: string): string => `user_credential:totp:${userId}`;
export const mailSettingsAad = (organizationId: string): string => `mail_settings:${organizationId}`;
export const bankFetchKeyAad = (organizationId: string): string => `bank_fetch_key:${organizationId}`;
/** The additional data of the sealed credentials of Erste Connect (ADR-0077). */
export const ersteConnectAad = (organizationId: string): string => `bank_erste_connect:${organizationId}`;
/** The additional data of a sealed provider token (ADR-0063): the value opens for its organization only. */
export const extractionTokenAad = (organizationId: string): string => `extraction_token:${organizationId}`;
export const backupKeyAad = (id: string): string => `backup_key:${id}`;
export const bankConnectionAad = (organizationId: string, bankAccountId: string): string => `bank_connection:${organizationId}:${bankAccountId}`;

export interface SigningKeys {
  /** Private JWKs, newest first: the first one signs, all of them verify. */
  readonly privateKeys: readonly JWK[];
  /** True if this call created a key. */
  readonly created: boolean;
}

/**
 * Loads the signing keys, creating the first one at the first start and a new one when the newest is older than the
 * rotation interval; retires keys that a newer key replaced long enough ago; re-seals keys sealed with an older data key.
 * Throws `SecretBoxError` if a stored key does not open with the configured data key.
 */
export async function ensureSigningKeys(db: Db, box: SecretBox, now: Date, options: { rotationDays?: number } = {}): Promise<SigningKeys> {
  const store = new PgSigningKeyStore(db);
  const rotationMs = (options.rotationDays ?? KEY_ROTATION_DAYS) * DAY_MS;
  let stored = await store.list();
  let created = false;
  // Open them all first: a wrong data key must fail here, also when a rotation is due.
  for (const key of stored) box.open(key.sealedPrivateJwk, signingKeyAad(key.kid));

  const newest = stored.at(-1);
  if (newest === undefined || now.getTime() - newest.createdAt.getTime() > rotationMs) {
    const { privateKey } = await generateKeyPair(SIGNING_ALG, { extractable: true });
    const jwk = await exportJWK(privateKey);
    const kid = await calculateJwkThumbprint(jwk);
    const privateJwk = { ...jwk, kid, use: 'sig', alg: SIGNING_ALG };
    const { d: _d, ...publicJwk } = privateJwk;
    await store.add({ kid, sealedPrivateJwk: box.seal(Buffer.from(JSON.stringify(privateJwk)), signingKeyAad(kid)), publicJwk, createdAt: now });
    created = true;
    stored = await store.list();
  }

  const latest = stored.at(-1);
  for (const key of stored) {
    if (latest !== undefined && key.kid !== latest.kid && now.getTime() - latest.createdAt.getTime() > KEY_RETIRE_AFTER_DAYS * DAY_MS) {
      await store.retire(key.kid, now);
    } else if (!box.isCurrent(key.sealedPrivateJwk)) {
      const plain = box.open(key.sealedPrivateJwk, signingKeyAad(key.kid));
      await store.reseal(key.kid, key.sealedPrivateJwk, box.seal(plain, signingKeyAad(key.kid)));
    }
  }
  const active = (await store.list()).map((key) => JSON.parse(box.open(key.sealedPrivateJwk, signingKeyAad(key.kid)).toString('utf8')) as JWK);
  return { privateKeys: active.reverse(), created };
}

/**
 * Needs an owner connection. Opens every signing key of the authorization server (the active ones: `oauth_keys_list` leaves retired keys out, and nothing
 * opens those again) with the configured key(s) and re-seals any sealed with an older key under the current key. Throws `SecretBoxError` if one does not open.
 * Without this a restored database with signing keys of another MARIE_SECRET_KEY would keep the server from starting (`ensureSigningKeys`).
 */
export async function resealSigningKeys(db: Db, box: SecretBox): Promise<{ readonly resealed: number }> {
  const store = new PgSigningKeyStore(db);
  let resealed = 0;
  for (const key of await store.list()) {
    const aad = signingKeyAad(key.kid);
    const plain = box.open(key.sealedPrivateJwk, aad);
    if (box.isCurrent(key.sealedPrivateJwk)) continue;
    if (await store.reseal(key.kid, key.sealedPrivateJwk, box.seal(plain, aad))) resealed += 1;
  }
  return { resealed };
}

export interface SealReport {
  /** Values that were plain text and are sealed now. */
  readonly sealed: number;
  /** Values that were sealed with another configured key and are sealed with the current one now. */
  readonly resealed: number;
}

/**
 * Needs an owner connection (`PgAuthStore` over the owner pool). Seals TOTP secrets that are still plain text (20 bytes: what the first version of the sign-in stored) and re-seals
 * those of an older key, in place. Idempotent; a value is replaced only while it still is what was read (compare and set),
 * so two runs at once cannot clash. A value sealed with a key that is not configured throws `SecretBoxError`.
 */
export async function sealTotpSecrets(store: PgAuthStore, box: SecretBox): Promise<SealReport> {
  let sealed = 0;
  let resealed = 0;
  for (const row of await store.totpSecrets()) {
    const aad = totpAad(row.userId);
    const next = (value: Buffer | null): Buffer | null => {
      if (value === null) return null;
      if (!SecretBox.isSealed(value)) {
        sealed += 1;
        return box.seal(value, aad);
      }
      const plain = box.open(value, aad); // throws if this key cannot open it
      if (box.isCurrent(value)) return value;
      resealed += 1;
      return box.seal(plain, aad);
    };
    const secret = next(row.secret);
    const pending = next(row.pendingSecret);
    if (secret !== row.secret || pending !== row.pendingSecret) await store.resealTotp(row.userId, row.secret, secret, row.pendingSecret, pending);
  }
  return { sealed, resealed };
}

/**
 * Needs an owner connection (`PgAuthStore` over the owner pool). Verifies the pending second-factor secret of every open invitation enrolment
 * (sealed for the user id the enrolment names) and re-seals any value sealed with an older key under the current key. Throws `SecretBoxError`
 * if a value does not open.
 */
export async function resealInvitationEnrolments(store: PgAuthStore, box: SecretBox): Promise<{ readonly resealed: number }> {
  let resealed = 0;
  for (const row of await store.inviteeEnrolmentSecrets()) {
    const aad = totpAad(row.userId);
    const plain = box.open(row.pendingSecret, aad);
    if (box.isCurrent(row.pendingSecret)) continue;
    if (await store.resealInviteeEnrolment(row.invitationId, row.pendingSecret, box.seal(plain, aad))) resealed += 1;
  }
  return { resealed };
}

/**
 * Needs an owner connection. Verifies every stored `mail_settings.password_sealed` against the configured key(s) and re-seals any value
 * sealed with an older key under the current key. Throws `SecretBoxError` if a value does not open.
 */
export async function resealMailSettings(db: Db, box: SecretBox): Promise<{ readonly resealed: number }> {
  let resealed = 0;
  for (const row of await listMailSettingsSecrets(db)) {
    const aad = mailSettingsAad(row.organizationId);
    const plain = box.open(row.passwordSealed, aad);
    if (box.isCurrent(row.passwordSealed)) continue;
    await resealMailSettingsPassword(db, row.organizationId, row.passwordSealed, box.seal(plain, aad));
    resealed += 1;
  }
  return { resealed };
}

/**
 * Needs an owner connection. Verifies every stored `bank_connection.connection_sealed` against the configured key(s) and re-seals any
 * value sealed with an older key under the current key (ADR-0032). Throws `SecretBoxError` if a value does not open.
 */
export async function resealBankConnections(db: Db, box: SecretBox): Promise<{ readonly resealed: number }> {
  let resealed = 0;
  for (const row of await listBankConnectionSecrets(db)) {
    const aad = bankConnectionAad(row.organizationId, row.bankAccountId);
    const plain = box.open(row.connectionSealed, aad);
    if (box.isCurrent(row.connectionSealed)) continue;
    await resealBankConnection(db, row.organizationId, row.bankAccountId, row.connectionSealed, box.seal(plain, aad));
    resealed += 1;
  }
  return { resealed };
}

/**
 * Needs an owner connection. Verifies every stored `bank_fetch_key.secret_sealed` against the configured key(s) and re-seals any value sealed with an
 * older key under the current key (ADR-0032). Throws `SecretBoxError` if a value does not open.
 */
export async function resealBankFetchKeys(db: Db, box: SecretBox): Promise<{ readonly resealed: number }> {
  let resealed = 0;
  for (const row of await listBankFetchKeySecrets(db)) {
    const aad = bankFetchKeyAad(row.organizationId);
    const plain = box.open(row.secretSealed, aad);
    if (box.isCurrent(row.secretSealed)) continue;
    await resealBankFetchKey(db, row.organizationId, row.secretSealed, box.seal(plain, aad));
    resealed += 1;
  }
  return { resealed };
}

/**
 * Needs an owner connection. Verifies every stored `bank_erste_connect.secret_sealed` against the configured key(s) and re-seals any value sealed with
 * an older key under the current key (ADR-0077). Throws `SecretBoxError` if a value does not open.
 */
export async function resealErsteConnects(db: Db, box: SecretBox): Promise<{ readonly resealed: number }> {
  let resealed = 0;
  for (const row of await listErsteConnectSecrets(db)) {
    const aad = ersteConnectAad(row.organizationId);
    const plain = box.open(row.secretSealed, aad);
    if (box.isCurrent(row.secretSealed)) continue;
    await resealErsteConnect(db, row.organizationId, row.secretSealed, box.seal(plain, aad));
    resealed += 1;
  }
  return { resealed };
}

/**
 * Needs an owner connection. Verifies every stored `extraction_token.token_sealed` against the configured key(s) and re-seals any value sealed with an
 * older key under the current key (ADR-0063). Throws `SecretBoxError` if a value does not open.
 */
export async function resealExtractionTokens(db: Db, box: SecretBox): Promise<{ readonly resealed: number }> {
  let resealed = 0;
  for (const row of await listExtractionTokenSecrets(db)) {
    const aad = extractionTokenAad(row.organizationId);
    const plain = box.open(row.tokenSealed, aad);
    if (box.isCurrent(row.tokenSealed)) continue;
    await resealExtractionToken(db, row.organizationId, row.tokenSealed, box.seal(plain, aad));
    resealed += 1;
  }
  return { resealed };
}

/**
 * Needs an owner connection. Verifies every stored backup key against the configured key(s) and re-seals any value sealed with an older key under
 * the current key (ADR-0034). Older backup keys are never removed. Throws `SecretBoxError` if a value does not open.
 */
export async function resealBackupKeys(db: Db, box: SecretBox): Promise<{ readonly resealed: number }> {
  let resealed = 0;
  for (const row of await listBackupKeysSealed(db)) {
    const aad = backupKeyAad(row.id);
    const plain = box.open(row.keySealed, aad);
    if (box.isCurrent(row.keySealed)) continue;
    if (await resealBackupKey(db, row.id, row.keySealed, box.seal(plain, aad))) resealed += 1;
  }
  return { resealed };
}
