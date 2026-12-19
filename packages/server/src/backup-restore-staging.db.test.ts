/**
 * Migration 0102 (`restore_run`, `restore_last`) and the staging database of a restore as the backup worker uses it, on PostgreSQL. Needs
 * MARIE_TEST_DATABASE_URL (pnpm test:db). The restored database here is the throw-away test database itself.
 */
import { randomBytes, randomUUID } from 'node:crypto';
import { PgBackupKeyStore, createDatabase, createOrganization, listBackupKeysSealed } from '@marie/db';
import { createTestDatabase, databaseTestsEnabled, type TestDatabase } from '@marie/db/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { openStagingDatabase, shippedMigrationNames, urlForDatabase } from './backup-restore-staging.js';
import { backupKeyAad, ensureSigningKeys } from './web/keys.js';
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
      await staging.recordRestore({ archiveName: 'marie-backup-20261218T100000Z-aaaaaaaa.tar.enc', requestedBy: userId, now: new Date('2026-12-19T09:00:00Z'), secretKeyChanged: false });
      await staging.recordRestore({ archiveName: 'marie-upload-20261219T100000Z-bbbbbbbb.tar.enc', requestedBy: null, now: new Date('2026-12-19T10:00:00Z'), secretKeyChanged: true });
    } finally {
      await staging.close();
    }
    expect(await store.lastRestore()).toEqual({ finishedAt: new Date('2026-12-19T10:00:00Z'), archiveName: 'marie-upload-20261219T100000Z-bbbbbbbb.tar.enc', secretKeyChangedAt: new Date('2026-12-19T10:00:00Z') });
    // A later ordinary restore does not hide that the secret key was changed.
    const later = openStagingDatabase(t.ownerUrl, t.name, box);
    try {
      await later.recordRestore({ archiveName: 'marie-backup-20261220T100000Z-cccccccc.tar.enc', requestedBy: userId, now: new Date('2026-12-20T10:00:00Z'), secretKeyChanged: false });
    } finally {
      await later.close();
    }
    expect(await store.lastRestore()).toEqual({ finishedAt: new Date('2026-12-20T10:00:00Z'), archiveName: 'marie-backup-20261220T100000Z-cccccccc.tar.enc', secretKeyChangedAt: new Date('2026-12-19T10:00:00Z') });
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

describe.skipIf(!databaseTestsEnabled)('the staging database of a restore from another installation (another MARIE_SECRET_KEY)', () => {
  let t: TestDatabase;
  let userId: string;
  const oldKey = randomBytes(32);
  const oldBox = new SecretBox(oldKey);
  const newBox = new SecretBox(randomBytes(32));
  const backupKeyId = randomUUID();
  const backupKey = randomBytes(32);
  const now = new Date('2026-12-19T10:00:00Z');

  beforeAll(async () => {
    t = await createTestDatabase();
    userId = (await createOrganization(t.db, { name: 'Alice GmbH', country: 'AT', baseCurrency: 'EUR', ownerEmail: 'alice@example.test', ownerName: 'Alice' })).ownerUserId;
    // What the old installation stored: its signing key (made at its first start) and its backup key, sealed with ITS secret key.
    await ensureSigningKeys(t.db, oldBox, now);
    await t.admin.query(`INSERT INTO installation (owner_user_id) VALUES ($1) ON CONFLICT DO NOTHING`, [userId]);
    await t.admin.query(`INSERT INTO backup_key (id, key_sealed, fingerprint, created_by_user) VALUES ($1, $2, 'abcd1234', $3)`, [backupKeyId, oldBox.seal(backupKey, backupKeyAad(backupKeyId)), userId]);
  });
  afterAll(async () => {
    await t.drop();
  });

  it('does not open with the new key alone, nor with a wrong old key; the signing keys alone are enough to say so', async () => {
    // Only the signing key and the backup key exist here: the first call below cannot be about anything else than them.
    for (const staging of [openStagingDatabase(t.ownerUrl, t.name, newBox), openStagingDatabase(t.ownerUrl, t.name, newBox, randomBytes(32))]) {
      try {
        expect(await staging.reseal()).toBe('mismatch');
      } finally {
        await staging.close();
      }
    }
    // The server would not start either.
    await expect(ensureSigningKeys(t.db, newBox, now)).rejects.toThrow(/sealed with a key that is not configured/);
  });

  it('re-seals everything from the old key to the configured one, signing keys included, and opens with the configured key alone afterwards', async () => {
    const staging = openStagingDatabase(t.ownerUrl, t.name, newBox, oldKey);
    try {
      expect(await staging.reseal()).toBe('done');
      // idempotent
      expect(await staging.reseal()).toBe('done');
    } finally {
      await staging.close();
    }
    // a box with the configured key alone, as the restarted server has it
    const alone = new SecretBox(Buffer.from(newBox.currentKeyForRecoverySheet(), 'base64'));
    const signing = await ensureSigningKeys(t.db, alone, now);
    expect(signing.created).toBe(false);
    expect(signing.privateKeys).toHaveLength(1);
    const owner = t.ownerPool();
    const stored = await listBackupKeysSealed(createDatabase(owner));
    expect(alone.open(stored[0]?.keySealed as Buffer, backupKeyAad(backupKeyId)).equals(backupKey)).toBe(true);
    // and the old key does not open them any more
    expect(() => oldBox.open(stored[0]?.keySealed as Buffer, backupKeyAad(backupKeyId))).toThrow();
  });
});

