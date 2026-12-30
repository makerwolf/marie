/**
 * The backup key of the installation, its owner and the record of finished backups (migration 0053, ADR-0034). The tables
 * belong to the installation and the application role has no privilege on them: every call is one of the narrow SECURITY
 * DEFINER functions. This class knows nothing about sealing: it moves sealed values and plain metadata in and out.
 *
 * Two kinds of caller. `PgBackupKeyStore` runs as the application role (the web server): the status, the owner, adding a
 * key and reading the keys for the recovery sheet (both refused for anybody but the installation owner). The functions
 * `listBackupKeysSealed`, `resealBackupKey` and `recordBackupRun` are for the operator commands and need the owner role.
 */
import { sql, type Kysely } from 'kysely';
import type { Database } from './schema.js';

export interface BackupStatus {
  readonly keyCount: number;
  /** When the current (newest) key was created. */
  readonly keySetAt: Date | null;
  /** First 8 hex characters of the SHA-256 of the current key. */
  readonly keyFingerprint: string | null;
  readonly lastBackup: { readonly finishedAt: Date; readonly encrypted: boolean } | null;
}

export interface SealedBackupKey {
  readonly id: string;
  readonly keySealed: Buffer;
  readonly fingerprint: string;
  readonly createdAt: Date;
}

/** The user is not the owner of the installation. */
export class NotInstallationOwnerError extends Error {
  constructor() {
    super('Only the owner of the installation may do this.');
    this.name = 'NotInstallationOwnerError';
  }
}

const isNotOwner = (error: unknown): boolean => error instanceof Error && error.message.includes('marie:not_installation_owner');

const toSealed = (row: { id: string; key_sealed: Buffer; fingerprint: string; created_at: Date }): SealedBackupKey => ({
  id: row.id,
  keySealed: row.key_sealed,
  fingerprint: row.fingerprint,
  createdAt: row.created_at,
});

export class PgBackupKeyStore {
  readonly #db: Kysely<Database>;

  constructor(db: Kysely<Database>) {
    this.#db = db;
  }

  /** The owner of the installation; undefined while none is set (a database without any user). */
  async owner(): Promise<string | undefined> {
    const row = (await sql<{ user_id: string }>`SELECT user_id FROM installation_owner()`.execute(this.#db)).rows[0];
    return row?.user_id;
  }

  /** What the page shows. No secrets. */
  async status(): Promise<BackupStatus> {
    const row = (
      await sql<{
        key_count: number;
        key_set_at: Date | null;
        key_fingerprint: string | null;
        last_finished_at: Date | null;
        last_encrypted: boolean | null;
      }>`SELECT * FROM backup_status()`.execute(this.#db)
    ).rows[0];
    if (row === undefined) return { keyCount: 0, keySetAt: null, keyFingerprint: null, lastBackup: null };
    return {
      keyCount: row.key_count,
      keySetAt: row.key_set_at,
      keyFingerprint: row.key_fingerprint,
      lastBackup: row.last_finished_at === null ? null : { finishedAt: row.last_finished_at, encrypted: row.last_encrypted === true },
    };
  }

  /** The newest restore made from the web app (migrations 0102, 0104) and when one last changed MARIE_SECRET_KEY; null if none was made. */
  async lastRestore(): Promise<{ readonly finishedAt: Date; readonly archiveName: string; readonly secretKeyChangedAt: Date | null } | null> {
    const row = (await sql<{ finished_at: Date; archive_name: string; secret_key_changed_at: Date | null }>`SELECT * FROM restore_last()`.execute(this.#db)).rows[0];
    return row === undefined ? null : { finishedAt: row.finished_at, archiveName: row.archive_name, secretKeyChangedAt: row.secret_key_changed_at };
  }

  /** Whether the nightly backup takes the exports of the old system along (migration 0105); false until the installation owner switches it on. */
  async nightlyIncludeImport(): Promise<boolean> {
    return await backupSettingNightlyIncludeImport(this.#db);
  }

  /** Sets it. Throws `NotInstallationOwnerError` unless `userId` owns the installation. */
  async setNightlyIncludeImport(userId: string, value: boolean, now: Date): Promise<void> {
    try {
      await sql`SELECT backup_setting_set(${userId}, ${value}, ${now})`.execute(this.#db);
    } catch (error) {
      throw isNotOwner(error) ? new NotInstallationOwnerError() : error;
    }
  }

  /** After how many days old backups are removed (migration 0131): null while nobody chose, 0 = never. */
  async keepDays(): Promise<number | null> {
    return await backupSettingKeepDays(this.#db);
  }

  /** Sets it (0 to 3650). Throws `NotInstallationOwnerError` unless `userId` owns the installation. */
  async setKeepDays(userId: string, value: number, now: Date): Promise<void> {
    try {
      await sql`SELECT backup_keep_days_set(${userId}, ${value}, ${now})`.execute(this.#db);
    } catch (error) {
      throw isNotOwner(error) ? new NotInstallationOwnerError() : error;
    }
  }

  /** Stores a new key as the current one. Throws `NotInstallationOwnerError` unless `userId` owns the installation. */
  async addKey(userId: string, key: { readonly id: string; readonly keySealed: Buffer; readonly fingerprint: string }, now: Date): Promise<void> {
    try {
      await sql`SELECT backup_key_add(${userId}, ${key.id}, ${key.keySealed}, ${key.fingerprint}, ${now})`.execute(this.#db);
    } catch (error) {
      throw isNotOwner(error) ? new NotInstallationOwnerError() : error;
    }
  }

  /** Every sealed key, newest (current) first. Throws `NotInstallationOwnerError` unless `userId` owns the installation. */
  async keysForOwner(userId: string): Promise<SealedBackupKey[]> {
    try {
      const rows = (
        await sql<{ id: string; key_sealed: Buffer; fingerprint: string; created_at: Date }>`SELECT * FROM backup_key_list_for_owner(${userId})`.execute(this.#db)
      ).rows;
      return rows.map(toSealed);
    } catch (error) {
      throw isNotOwner(error) ? new NotInstallationOwnerError() : error;
    }
  }
}

/** Every sealed key, newest (current) first (`backup_key_sealed_list`, owner role only). */
export async function listBackupKeysSealed(db: Kysely<Database>): Promise<SealedBackupKey[]> {
  const rows = (await sql<{ id: string; key_sealed: Buffer; fingerprint: string; created_at: Date }>`SELECT * FROM backup_key_sealed_list()`.execute(db)).rows;
  return rows.map(toSealed);
}

/** Replaces a sealed key only while it still equals `oldSealed` (`backup_key_reseal`, owner role only). False if it changed meanwhile. */
export async function resealBackupKey(db: Kysely<Database>, id: string, oldSealed: Buffer, newSealed: Buffer): Promise<boolean> {
  const row = (await sql<{ ok: boolean }>`SELECT backup_key_reseal(${id}, ${oldSealed}, ${newSealed}) AS ok`.execute(db)).rows[0];
  return row?.ok === true;
}

/** Records a finished backup (`backup_run_record`, owner role only). `keyFingerprint` is null exactly when the archive is not encrypted. */
export async function recordBackupRun(
  db: Kysely<Database>,
  run: { readonly archiveName: string; readonly encrypted: boolean; readonly keyFingerprint: string | null },
  now: Date = new Date(),
): Promise<void> {
  await sql`SELECT backup_run_record(${run.archiveName}, ${run.encrypted}, ${run.keyFingerprint}, ${now})`.execute(db);
}

/**
 * Records a finished restore (`restore_run_record`, owner role only). `requestedBy` is the id of the person in the database the restore ran from (null for a
 * restore into a fresh installation, which had no person yet); `secretKeyChanged` says that the restore re-sealed the values with another MARIE_SECRET_KEY.
 */
export async function recordRestoreRun(
  db: Kysely<Database>,
  run: { readonly archiveName: string; readonly requestedBy: string | null; readonly secretKeyChanged?: boolean },
  now: Date = new Date(),
): Promise<void> {
  await sql`SELECT restore_run_record(${run.archiveName}, ${run.requestedBy}, ${now}, ${run.secretKeyChanged === true})`.execute(db);
}

/** Whether the nightly backup takes the exports of the old system along (`backup_setting_get`; the application role and the owner role may ask). */
export async function backupSettingNightlyIncludeImport(db: Kysely<Database>): Promise<boolean> {
  const row = (await sql<{ value: boolean }>`SELECT backup_setting_get() AS value`.execute(db)).rows[0];
  return row?.value === true;
}

/** After how many days old backups are removed (`backup_keep_days_get`; the application role and the owner role may ask): null while nobody chose, 0 = never. */
export async function backupSettingKeepDays(db: Kysely<Database>): Promise<number | null> {
  const row = (await sql<{ value: number | null }>`SELECT backup_keep_days_get() AS value`.execute(db)).rows[0];
  return row?.value ?? null;
}

/** The size of the database in bytes, as PostgreSQL counts it (tables and indexes; not its write-ahead log). */
export async function databaseBytes(db: Kysely<Database>): Promise<number> {
  const row = (await sql<{ value: string }>`SELECT pg_database_size(current_database())::text AS value`.execute(db)).rows[0];
  return Number(row?.value ?? 0);
}
