/**
 * Migration 0102 (`restore_run`, `restore_last`) and the staging database of a restore as the backup worker uses it, on PostgreSQL. Needs
 * MARIE_TEST_DATABASE_URL (pnpm test:db). The restored database here is the throw-away test database itself.
 */
import { randomBytes, randomUUID } from 'node:crypto';
import { PgBackupKeyStore, createOrganization } from '@marie/db';
import { createTestDatabase, databaseTestsEnabled, type TestDatabase } from '@marie/db/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { openStagingDatabase, shippedMigrationNames, urlForDatabase } from './backup-restore-staging.js';
import { backupKeyAad } from './web/keys.js';
import { SecretBox } from './web/secret-box.js';

describe.skipIf(!databaseTestsEnabled)('restore_run and the staging database of a restore', () => {
  let t: TestDatabase;
  let userId: string;
  const box = new SecretBox(randomBytes(32));

  beforeAll(async () => {
    t = await createTestDatabase();
    userId = (await createOrganization(t.db, { name: 'Alice GmbH', country: 'AT', baseCurrency: 'EUR', ownerEmail: 'alice@example.test', ownerName: 'Alice' })).ownerUserId;
  });
  afterAll(async () => {
    await t.drop();
  });

  it('keeps the table out of the application role\'s reach, append-only, with the newest row through restore_last()', async () => {
    const store = new PgBackupKeyStore(t.db);
    expect(await store.lastRestore()).toBeNull();
    await expect(t.app.query('SELECT * FROM restore_run')).rejects.toThrow(/permission denied/);
    await expect(t.app.query(`SELECT restore_run_record('x', NULL, now())`)).rejects.toThrow(/permission denied/);
    const flags = (await t.admin.query(`SELECT relrowsecurity, relforcerowsecurity FROM pg_class WHERE relname = 'restore_run'`)).rows[0];
    expect(flags).toEqual({ relrowsecurity: true, relforcerowsecurity: true });

    const staging = openStagingDatabase(t.ownerUrl, t.name, box);
    try {
      await staging.recordRestore({ archiveName: 'marie-backup-20261218T100000Z-aaaaaaaa.tar.enc', requestedBy: userId, now: new Date('2026-12-19T09:00:00Z') });
      await staging.recordRestore({ archiveName: 'marie-upload-20261219T100000Z-bbbbbbbb.tar.enc', requestedBy: null, now: new Date('2026-12-19T10:00:00Z') });
    } finally {
      await staging.close();
    }
    expect(await store.lastRestore()).toEqual({ finishedAt: new Date('2026-12-19T10:00:00Z'), archiveName: 'marie-upload-20261219T100000Z-bbbbbbbb.tar.enc' });
    await expect(t.admin.query('DELETE FROM restore_run')).rejects.toThrow(/backup_append_only/);
    await expect(t.admin.query(`UPDATE restore_run SET archive_name = 'y'`)).rejects.toThrow(/backup_append_only/);
  });

  it('reads its migrations, applies none again, ends every session and opens its sealed values only with the right key', async () => {
    const staging = openStagingDatabase(t.ownerUrl, t.name, box);
    try {
      const names = await staging.schemaMigrations();
      expect(names).toContain('0102_restore_run.sql');
      expect(new Set(await shippedMigrationNames())).toEqual(new Set(names));
      await staging.migrate();

      const now = new Date('2026-12-19T10:00:00Z');
      await t.admin.query(
        `INSERT INTO user_session (user_id, token_hash, created_at, last_seen_at, expires_at) VALUES ($1, $2, $3, $3, $4), ($1, $5, $3, $3, $4)`,
        [userId, randomBytes(32), now, new Date('2027-01-01T00:00:00Z'), randomBytes(32)],
      );
      await staging.endSessions();
      expect((await t.admin.query('SELECT count(*)::int AS n FROM user_session WHERE ended_at IS NULL')).rows[0]).toEqual({ n: 0 });

      expect(await staging.reseal()).toBe('done');
      const id = randomUUID();
      await t.admin.query(`INSERT INTO installation (owner_user_id) VALUES ($1) ON CONFLICT DO NOTHING`, [userId]);
      await t.admin.query(`INSERT INTO backup_key (id, key_sealed, fingerprint, created_by_user) VALUES ($1, $2, 'abcd1234', $3)`, [id, box.seal(randomBytes(32), backupKeyAad(id)), userId]);
      expect(await staging.reseal()).toBe('done');
      const other = openStagingDatabase(t.ownerUrl, t.name, new SecretBox(randomBytes(32)));
      try {
        expect(await other.reseal()).toBe('mismatch');
      } finally {
        await other.close();
      }
    } finally {
      await staging.close();
    }
  });

  it('builds the URL of another database on the same cluster', () => {
    expect(urlForDatabase('postgres://marie_owner:p%40ss@postgres:5432/marie', 'marie_restore_staging')).toBe('postgres://marie_owner:p%40ss@postgres:5432/marie_restore_staging');
  });
});
