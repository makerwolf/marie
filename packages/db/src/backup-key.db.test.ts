/**
 * The backup key of the installation on PostgreSQL (migration 0053, ADR-0034): the owner of the installation, the sealed keys with their
 * functions, the record of finished backups. Needs MARIE_TEST_DATABASE_URL (pnpm test:db).
 */
import { randomBytes, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PgBackupKeyStore, NotInstallationOwnerError, backupSettingKeepDays, backupSettingNightlyIncludeImport, databaseBytes, listBackupKeysSealed, recordBackupRun, resealBackupKey } from './backup-key-store.js';
import { PgUpdateSettingStore } from './update-setting-store.js';
import { createOrganization } from './bootstrap.js';
import { createDatabase } from './connection.js';
import { SetupClosedError, runSetup } from './setup.js';
import { createTestDatabase, databaseTestsEnabled, type TestDatabase } from './testing.js';

const TABLES = ['installation', 'backup_key', 'backup_run', 'backup_setting', 'update_setting'];
const APP_FUNCTIONS = ['installation_owner_set_initial', 'installation_owner', 'backup_status', 'backup_key_add', 'backup_key_list_for_owner', 'backup_setting_get', 'backup_setting_set', 'backup_keep_days_get', 'backup_keep_days_set', 'update_setting_get', 'update_setting_set'];
const OWNER_FUNCTIONS = ['backup_key_sealed_list', 'backup_key_reseal', 'backup_run_record'];
const T0 = new Date('2026-12-05T10:00:00Z');

/** A value with the layout of a sealed value (0x01, key id, nonce, ciphertext, tag); the database checks the layout only. */
const sealed = (marker: string): Buffer => Buffer.concat([Buffer.of(1), randomBytes(4), randomBytes(12), Buffer.from(marker), randomBytes(16)]);
const fingerprint = (): string => randomBytes(4).toString('hex');

describe.skipIf(!databaseTestsEnabled)('the backup key of the installation on PostgreSQL', () => {
  let t: TestDatabase;
  let store: PgBackupKeyStore;
  let ownerDb: ReturnType<typeof createDatabase>;
  let alice: { organizationId: string; ownerUserId: string };
  let bob: { organizationId: string; ownerUserId: string };

  beforeAll(async () => {
    t = await createTestDatabase();
    store = new PgBackupKeyStore(t.db);
    ownerDb = createDatabase(t.ownerPool());
  });
  afterAll(async () => {
    await t.drop();
  });

  it('has no owner on an empty installation, and a status without a key', async () => {
    expect(await store.owner()).toBeUndefined();
    expect(await store.status()).toEqual({ keyCount: 0, keySetAt: null, keyFingerprint: null, lastBackup: null });
  });

  it('is reachable through its functions only: the application role has no privilege on the tables, and the owner functions are not its own', async () => {
    for (const table of TABLES) {
      for (const statement of [`SELECT * FROM ${table}`, `DELETE FROM ${table}`, `INSERT INTO ${table} DEFAULT VALUES`]) {
        await expect(t.app.query(statement), `${table}: ${statement}`).rejects.toThrow(/permission denied/);
      }
      const flags = (await t.admin.query(`SELECT relrowsecurity, relforcerowsecurity FROM pg_class WHERE relname = $1`, [table])).rows[0];
      expect(flags, table).toEqual({ relrowsecurity: true, relforcerowsecurity: true });
      const roles = await t.admin.query<{ polroles: string[] }>(`SELECT polroles::regrole[]::text[] AS polroles FROM pg_policy WHERE polrelid = $1::regclass`, [table]);
      expect(roles.rows.map((row) => row.polroles), table).toEqual([['marie_owner']]);
    }
    const functions = await t.admin.query<{ proname: string; owner: string; prosecdef: boolean; proconfig: string[] | null }>(
      `SELECT p.proname, pg_get_userbyid(p.proowner) AS owner, p.prosecdef, p.proconfig FROM pg_proc p
       WHERE p.pronamespace = 'public'::regnamespace AND p.proname = ANY ($1)`,
      [[...APP_FUNCTIONS, ...OWNER_FUNCTIONS]],
    );
    expect(functions.rows.map((row) => row.proname).sort()).toEqual([...APP_FUNCTIONS, ...OWNER_FUNCTIONS].sort());
    for (const fn of functions.rows) {
      expect([fn.owner, fn.prosecdef], fn.proname).toEqual(['marie_owner', true]);
      expect(fn.proconfig?.some((entry) => entry.startsWith('search_path=')), fn.proname).toBe(true);
    }
    for (const name of OWNER_FUNCTIONS) {
      const args = name === 'backup_key_sealed_list' ? '' : name === 'backup_key_reseal' ? 'gen_random_uuid(), $1::bytea, $1::bytea' : `'x', true, NULL, now()`;
      await expect(t.app.query(`SELECT * FROM ${name}(${args})`, args.includes('$1') ? [Buffer.alloc(40)] : []), name).rejects.toThrow(/permission denied/);
    }
  });

  it('has the setting for the nightly backup off by default', async () => {
    expect(await store.nightlyIncludeImport()).toBe(false);
    expect(await backupSettingNightlyIncludeImport(ownerDb)).toBe(false);
  });

  describe('after the first-run setup', () => {
    let setup: { userId: string; organizationId: string };

    beforeAll(async () => {
      setup = await runSetup(t.db, {
        email: 'owner@example.test',
        displayName: 'Owner',
        organizationName: 'Owner GmbH',
        country: 'AT',
        baseCurrency: 'EUR',
        passwordHash: '$argon2id$stored',
        pendingSecret: randomBytes(20),
        now: T0,
      });
      // a second person in another organization: not the owner of the installation
      bob = await createOrganization(t.db, { name: 'Bob KG', country: 'AT', baseCurrency: 'EUR', ownerEmail: 'bob@example.test', ownerName: 'Bob' });
      alice = { organizationId: setup.organizationId, ownerUserId: setup.userId };
    });

    it('enters the person the setup created as the owner, once', async () => {
      expect(await store.owner()).toBe(alice.ownerUserId);
      // a repeated setup (abandoned attempt) and a later call change nothing
      await runSetup(t.db, { email: 'owner@example.test', displayName: 'Owner', organizationName: 'Owner GmbH', country: 'AT', baseCurrency: 'EUR', passwordHash: 'x', pendingSecret: randomBytes(20), now: T0 }).catch(
        (error: unknown) => expect(error).toBeInstanceOf(SetupClosedError),
      );
      const second = await t.app.query<{ ok: boolean }>(`SELECT installation_owner_set_initial($1) AS ok`, [bob.ownerUserId]);
      expect(second.rows[0]?.ok).toBe(false);
      expect(await store.owner()).toBe(alice.ownerUserId);
      await expect(t.admin.query(`UPDATE installation SET owner_user_id = $1`, [bob.ownerUserId])).rejects.toThrow(/installation_owner_kept/);
      await expect(t.admin.query(`DELETE FROM installation`)).rejects.toThrow(/installation_owner_kept/);
    });

    it('keeps the days after which old backups go beside the other setting; only the owner sets them', async () => {
      expect(await store.keepDays()).toBeNull();
      await expect(store.setKeepDays(bob.ownerUserId, 7, T0)).rejects.toBeInstanceOf(NotInstallationOwnerError);
      await store.setKeepDays(alice.ownerUserId, 7, T0);
      expect([await store.keepDays(), await backupSettingKeepDays(ownerDb), await store.nightlyIncludeImport()]).toEqual([7, 7, false]);
      await store.setNightlyIncludeImport(alice.ownerUserId, true, T0);
      expect([await store.keepDays(), await store.nightlyIncludeImport()]).toEqual([7, true]);
      await store.setKeepDays(alice.ownerUserId, 0, T0);
      expect([await store.keepDays(), await store.nightlyIncludeImport()]).toEqual([0, true]);
      for (const bad of [-1, 3651]) await expect(store.setKeepDays(alice.ownerUserId, bad, T0), String(bad)).rejects.toThrow(/keep_days/);
      await store.setNightlyIncludeImport(alice.ownerUserId, false, T0);
    });

    it('says how large the database is, to the application role too', async () => {
      expect(await databaseBytes(t.db)).toBeGreaterThan(1_000_000);
    });

    it('refuses to add or read keys for anybody but the owner', async () => {
      const key = { id: randomUUID(), keySealed: sealed('x'), fingerprint: fingerprint() };
      await expect(store.addKey(bob.ownerUserId, key, T0)).rejects.toBeInstanceOf(NotInstallationOwnerError);
      await expect(store.addKey(randomUUID(), key, T0)).rejects.toBeInstanceOf(NotInstallationOwnerError);
      await expect(store.keysForOwner(bob.ownerUserId)).rejects.toBeInstanceOf(NotInstallationOwnerError);
      expect((await store.status()).keyCount).toBe(0);
    });

    it('stores keys, newest first, and reports the status without any secret', async () => {
      const first = { id: randomUUID(), keySealed: sealed('first'), fingerprint: fingerprint() };
      const second = { id: randomUUID(), keySealed: sealed('second'), fingerprint: fingerprint() };
      await store.addKey(alice.ownerUserId, first, T0);
      await store.addKey(alice.ownerUserId, second, new Date(T0.getTime() + 1000));
      const keys = await store.keysForOwner(alice.ownerUserId);
      expect(keys.map((key) => key.id)).toEqual([second.id, first.id]);
      expect(keys[0]?.keySealed.equals(second.keySealed)).toBe(true);
      expect(await store.status()).toEqual({ keyCount: 2, keySetAt: new Date(T0.getTime() + 1000), keyFingerprint: second.fingerprint, lastBackup: null });
      expect(JSON.stringify(await store.status())).not.toContain(second.keySealed.toString('base64'));
    });

    it('rejects a value that is not sealed and a malformed fingerprint', async () => {
      await expect(store.addKey(alice.ownerUserId, { id: randomUUID(), keySealed: Buffer.from('plain key bytes, not sealed at all....'), fingerprint: fingerprint() }, T0)).rejects.toThrow();
      await expect(store.addKey(alice.ownerUserId, { id: randomUUID(), keySealed: sealed('y'), fingerprint: 'XYZ' }, T0)).rejects.toThrow();
    });

    it('is append-only: no delete, no truncate, no change except the sealed value', async () => {
      await expect(t.admin.query(`DELETE FROM backup_key`)).rejects.toThrow(/backup_append_only/);
      await expect(t.admin.query(`TRUNCATE backup_key`)).rejects.toThrow(/backup_append_only/);
      await expect(t.admin.query(`UPDATE backup_key SET fingerprint = '00000000'`)).rejects.toThrow(/backup_append_only/);
      await expect(t.admin.query(`UPDATE backup_key SET created_by_user = $1`, [bob.ownerUserId])).rejects.toThrow(/backup_append_only/);
    });

    it('re-seals a key by compare and set, and leaves everything else as it was', async () => {
      const [current] = await listBackupKeysSealed(ownerDb);
      if (current === undefined) throw new Error('no key');
      const replacement = sealed('resealed');
      expect(await resealBackupKey(ownerDb, current.id, sealed('stale'), replacement)).toBe(false);
      expect(await resealBackupKey(ownerDb, current.id, current.keySealed, replacement)).toBe(true);
      const after = await listBackupKeysSealed(ownerDb);
      expect(after[0]).toEqual({ ...current, keySealed: replacement });
      expect(after).toHaveLength(2);
      // the old value is gone: the same compare-and-set does not apply twice
      expect(await resealBackupKey(ownerDb, current.id, current.keySealed, sealed('again'))).toBe(false);
    });

    it('lets only the owner of the installation set the nightly backup setting', async () => {
      await expect(store.setNightlyIncludeImport(bob.ownerUserId, true, T0)).rejects.toBeInstanceOf(NotInstallationOwnerError);
      await expect(store.setNightlyIncludeImport(randomUUID(), true, T0)).rejects.toBeInstanceOf(NotInstallationOwnerError);
      expect(await store.nightlyIncludeImport()).toBe(false);
      await store.setNightlyIncludeImport(alice.ownerUserId, true, T0);
      expect(await store.nightlyIncludeImport()).toBe(true);
      expect(await backupSettingNightlyIncludeImport(ownerDb)).toBe(true);
      await store.setNightlyIncludeImport(alice.ownerUserId, false, new Date(T0.getTime() + 1000));
      expect(await store.nightlyIncludeImport()).toBe(false);
      expect((await t.admin.query(`SELECT count(*)::int AS n FROM backup_setting`)).rows[0]).toEqual({ n: 1 });
    });

    it('lets only the owner of the installation set the update check, which is on by default', async () => {
      const updates = new PgUpdateSettingStore(t.db);
      expect(await updates.checkEnabled()).toBe(true);
      await expect(updates.setCheckEnabled(bob.ownerUserId, false, T0)).rejects.toBeInstanceOf(NotInstallationOwnerError);
      expect(await updates.checkEnabled()).toBe(true);
      await updates.setCheckEnabled(alice.ownerUserId, false, T0);
      expect(await updates.checkEnabled()).toBe(false);
      await updates.setCheckEnabled(alice.ownerUserId, true, new Date(T0.getTime() + 1000));
      expect(await updates.checkEnabled()).toBe(true);
      expect((await t.admin.query(`SELECT count(*)::int AS n FROM update_setting`)).rows[0]).toEqual({ n: 1 });
    });

    it('records finished backups and shows the last one in the status', async () => {
      await recordBackupRun(ownerDb, { archiveName: 'marie-2026-12-05.tar.enc', encrypted: true, keyFingerprint: 'abcdef12' }, new Date('2026-12-05T11:00:00Z'));
      expect((await store.status()).lastBackup).toEqual({ finishedAt: new Date('2026-12-05T11:00:00Z'), encrypted: true });
      await recordBackupRun(ownerDb, { archiveName: 'marie-2026-12-06.tar', encrypted: false, keyFingerprint: null }, new Date('2026-12-06T11:00:00Z'));
      expect((await store.status()).lastBackup).toEqual({ finishedAt: new Date('2026-12-06T11:00:00Z'), encrypted: false });
      await expect(t.admin.query(`DELETE FROM backup_run`)).rejects.toThrow(/backup_append_only/);
      await expect(t.admin.query(`UPDATE backup_run SET encrypted = false`)).rejects.toThrow(/backup_append_only/);
      await expect(recordBackupRun(ownerDb, { archiveName: 'x', encrypted: true, keyFingerprint: null })).rejects.toThrow();
      await expect(recordBackupRun(ownerDb, { archiveName: 'x', encrypted: false, keyFingerprint: 'abcdef12' })).rejects.toThrow();
    });
  });
});

describe.skipIf(!databaseTestsEnabled)('the migration for an installation that has users already', () => {
  it('enters the oldest user as the owner', async () => {
    const before = await createTestDatabase({ migrations: false });
    try {
      const { migrate } = await import('./migrate.js');
      const { readdir } = await import('node:fs/promises');
      const { MIGRATIONS_DIRECTORY } = await import('./migrate.js');
      const names = (await readdir(MIGRATIONS_DIRECTORY)).filter((name) => name.endsWith('.sql')).sort();
      expect(names.at(-1) ?? '').toBeTruthy();
      // everything before 0053, then two users, then 0053
      const { mkdtemp, copyFile, rm } = await import('node:fs/promises');
      const { tmpdir } = await import('node:os');
      const { join } = await import('node:path');
      const early = await mkdtemp(join(tmpdir(), 'marie-mig-'));
      try {
        for (const name of names.filter((n) => n < '0053')) await copyFile(join(MIGRATIONS_DIRECTORY, name), join(early, name));
        await migrate({ connectionString: before.ownerUrl, directory: early });
        const older = randomUUID();
        const newer = randomUUID();
        await before.admin.query(`INSERT INTO app_user (id, email, display_name, created_at) VALUES ($1, 'newer@example.test', 'Newer', '2026-02-01'), ($2, 'older@example.test', 'Older', '2026-01-01')`, [newer, older]);
        await migrate({ connectionString: before.ownerUrl });
        const owner = await before.admin.query<{ owner_user_id: string }>(`SELECT owner_user_id FROM installation`);
        expect(owner.rows).toEqual([{ owner_user_id: older }]);
      } finally {
        await rm(early, { recursive: true, force: true });
      }
    } finally {
      await before.drop();
    }
  });
});
