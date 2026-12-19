/**
 * The restored database before it replaces the live one, as the backup worker works on it with the owner role (step `migrate` of a restore): which
 * migrations it holds, bringing it up to the version of this code, opening and re-sealing its secrets with the configured key(s), ending the
 * sign-in sessions it carries and recording the restore in it. Counts and names only; no value is returned or logged.
 */
import { createDatabase, createPool, migrate, readMigrationFiles, recordRestoreRun, MIGRATIONS_DIRECTORY } from '@marie/db';
import type { StagingDatabase } from './backup-restore.js';
import { resealSecrets } from './web/admin.js';
import { SecretBoxError, type SecretBox } from './web/secret-box.js';

/** The URL of another database on the same cluster, with the same role and password. */
export function urlForDatabase(url: string, database: string): string {
  const parsed = new URL(url);
  parsed.pathname = `/${encodeURIComponent(database)}`;
  return parsed.toString();
}

export const shippedMigrationNames = async (): Promise<string[]> => (await readMigrationFiles(MIGRATIONS_DIRECTORY)).map((file) => file.name);

/**
 * `box` holds the keys this installation is configured with. `oldSecretKey`: the MARIE_SECRET_KEY of the installation the archive comes from (a restore
 * into a fresh installation); the sealed values are opened with it as well and sealed with the current key of `box`, and afterwards a box with
 * the configured keys only opens every one of them (anything that is not found by `resealSecrets` would stop the server at its start).
 */
export function openStagingDatabase(ownerUrl: string, database: string, box: SecretBox, oldSecretKey?: Buffer): StagingDatabase {
  const url = urlForDatabase(ownerUrl, database);
  const pool = createPool(url, { max: 2, applicationName: 'marie-restore' });
  return {
    async schemaMigrations() {
      return (await pool.query<{ name: string }>('SELECT name FROM schema_migration ORDER BY name')).rows.map((row) => row.name);
    },
    async migrate() {
      await migrate({ connectionString: url });
    },
    async reseal() {
      try {
        await resealSecrets(pool, oldSecretKey === undefined ? box : box.withOlderKeys([oldSecretKey]));
        // Nothing may depend on the old key any more: the same pass with the configured keys alone opens everything.
        if (oldSecretKey !== undefined) await resealSecrets(pool, box);
        return 'done';
      } catch (error) {
        if (error instanceof SecretBoxError) return 'mismatch';
        throw error;
      }
    },
    async endSessions() {
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        await client.query('SELECT auth_session_end_all(id, NULL, now()) FROM app_user');
        await client.query('DELETE FROM pending_sign_in');
        await client.query('COMMIT');
      } catch (error) {
        await client.query('ROLLBACK').catch(() => undefined);
        throw error;
      } finally {
        client.release();
      }
    },
    async recordRestore(run) {
      await recordRestoreRun(createDatabase(pool), { archiveName: run.archiveName, requestedBy: run.requestedBy, secretKeyChanged: run.secretKeyChanged }, run.now);
    },
    close: () => pool.end(),
  };
}
