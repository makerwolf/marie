/**
 * The operator side of the backup key (ADR-0034): what `deploy/marie backup` and `deploy/marie restore` call through the commands of
 * `admin-main.ts`. They need the database owner role and MARIE_SECRET_KEY (to open the sealed keys) and never print a key: the archive goes
 * through stdin and stdout, the fingerprint of the key used goes to stderr. The format of the archive is the one of `backup-crypto.ts`.
 */
import type { Readable, Writable } from 'node:stream';
import { backupSettingKeepDays, backupSettingNightlyIncludeImport, createDatabase, listBackupKeysSealed, recordBackupRun, type createPool } from '@marie/db';
import { BackupCryptoError, decryptBackupStream, encryptBackupStream } from '../backup-crypto.js';
import { KEEP_DAYS_MAX } from '../backup-retention.js';
import { backupKeyAad } from './keys.js';
import type { SecretBox } from './secret-box.js';

type Pool = ReturnType<typeof createPool>;

export interface OpenedBackupKey {
  readonly key: Buffer;
  readonly fingerprint: string;
}

/** The keys that are stored, opened, newest (current) first. Throws `SecretBoxError` if one does not open with the configured secret key. */
export async function openStoredBackupKeys(pool: Pool, box: SecretBox): Promise<OpenedBackupKey[]> {
  const rows = await listBackupKeysSealed(createDatabase(pool));
  return rows.map((row) => ({ key: box.open(row.keySealed, backupKeyAad(row.id)), fingerprint: row.fingerprint }));
}

/** Whether a backup key is stored. */
export async function backupKeyExists(pool: Pool): Promise<boolean> {
  return (await listBackupKeysSealed(createDatabase(pool))).length > 0;
}

/** Whether the nightly backup takes the exports of the old system along (the setting of the web app, migration 0105; false until switched on). */
export async function nightlyBackupIncludesImport(pool: Pool): Promise<boolean> {
  return await backupSettingNightlyIncludeImport(createDatabase(pool));
}

/**
 * After how many days the script of the host removes its archives (0 = never): the setting of the web app (migration 0131) or, while nobody chose,
 * `fallback` (MARIE_BACKUP_KEEP_DAYS of the env file, default 30). Throws if that is no number of days: then nothing may be removed.
 */
export async function backupKeepDays(pool: Pool, fallback: string): Promise<number> {
  const chosen = await backupSettingKeepDays(createDatabase(pool));
  if (chosen !== null) return chosen;
  if (!/^\d{1,4}$/u.test(fallback) || Number(fallback) > KEEP_DAYS_MAX) throw new Error(`MARIE_BACKUP_KEEP_DAYS must be a whole number from 0 (never) to ${KEEP_DAYS_MAX}.`);
  return Number(fallback);
}

/** Encrypts `input` to `output` with the current key; the fingerprint of that key, or undefined (nothing was read or written) if no key is stored. */
export async function encryptWithStoredKey(pool: Pool, box: SecretBox, input: Readable, output: Writable): Promise<string | undefined> {
  const [current] = await openStoredBackupKeys(pool, box);
  if (current === undefined) return undefined;
  await encryptBackupStream(input, output, current.key);
  return current.fingerprint;
}

/**
 * Decrypts `input` to `output`, trying every stored key. Returns undefined if no key is stored; throws `BackupCryptoError` if none opens the archive
 * (before anything is written to `output`).
 */
export async function decryptWithStoredKeys(pool: Pool, box: SecretBox, input: Readable, output: Writable): Promise<'done' | 'no_key'> {
  const stored = await openStoredBackupKeys(pool, box);
  if (stored.length === 0) return 'no_key';
  await decryptBackupStream(input, output, stored.map((entry) => entry.key));
  return 'done';
}

const FINGERPRINT = /^[0-9a-f]{8}$/u;

/** Records a finished backup. `archiveName` is a file name; an encrypted archive names the fingerprint of the key that encrypted it. */
export async function recordFinishedBackup(
  pool: Pool,
  run: { readonly archiveName: string; readonly encrypted: boolean; readonly keyFingerprint?: string | undefined },
  now: Date = new Date(),
): Promise<void> {
  const archiveName = run.archiveName.trim();
  if (archiveName === '' || archiveName.length > 255 || /[/\\\0\n\r]/u.test(archiveName)) throw new BackupCryptoError('The archive name must be a file name of 1 to 255 characters.');
  if (run.encrypted && (run.keyFingerprint === undefined || !FINGERPRINT.test(run.keyFingerprint))) {
    throw new BackupCryptoError('An encrypted backup needs the fingerprint of its key (8 hex characters).');
  }
  if (!run.encrypted && run.keyFingerprint !== undefined) throw new BackupCryptoError('An unencrypted backup has no key fingerprint.');
  await recordBackupRun(createDatabase(pool), { archiveName, encrypted: run.encrypted, keyFingerprint: run.encrypted ? (run.keyFingerprint ?? null) : null }, now);
}
