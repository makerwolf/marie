/**
 * The two keys of a restore into a fresh installation (ADR-0034, amendment of 2026-12-20): the backup key that opens the archive and the
 * MARIE_SECRET_KEY of the installation the archive comes from. They travel from the web server to the backup worker inside the request file only,
 * sealed with the key of this installation and bound to the job id; never in a state file, a log, an error or the audit log.
 */
import type { SecretBox } from './web/secret-box.js';

export interface RestoreKeys {
  /** The backup key of the sheet, 32 bytes. */
  readonly backupKey: Buffer;
  /** The MARIE_SECRET_KEY of the old installation, 32 bytes. */
  readonly secretKey: Buffer;
}

export const restoreKeysAad = (jobId: string): string => `restore_keys:${jobId}`;

/** A key as a person types it from the sheet: base64 of 32 bytes; white space (also inside, from a line break of a print) is ignored. Undefined if it is not one. */
export function parseTypedKey(text: string): Buffer | undefined {
  const compact = text.replace(/\s+/gu, '');
  if (!/^[A-Za-z0-9+/]{43}=?$/u.test(compact)) return undefined;
  const key = Buffer.from(compact, 'base64');
  return key.length === 32 ? key : undefined;
}

export function sealRestoreKeys(box: SecretBox, jobId: string, keys: RestoreKeys): string {
  const plain = Buffer.from(JSON.stringify({ backupKey: keys.backupKey.toString('base64'), secretKey: keys.secretKey.toString('base64') }), 'utf8');
  try {
    return box.seal(plain, restoreKeysAad(jobId)).toString('base64');
  } finally {
    plain.fill(0);
  }
}

/** Throws if the value was not sealed for this job with a key of `box`. */
export function openRestoreKeys(box: SecretBox, jobId: string, sealed: string): RestoreKeys {
  const plain = box.open(Buffer.from(sealed, 'base64'), restoreKeysAad(jobId));
  try {
    const value = JSON.parse(plain.toString('utf8')) as { backupKey?: unknown; secretKey?: unknown };
    if (typeof value.backupKey !== 'string' || typeof value.secretKey !== 'string') throw new Error('malformed');
    const backupKey = Buffer.from(value.backupKey, 'base64');
    const secretKey = Buffer.from(value.secretKey, 'base64');
    if (backupKey.length !== 32 || secretKey.length !== 32) throw new Error('malformed');
    return { backupKey, secretKey };
  } finally {
    plain.fill(0);
  }
}
