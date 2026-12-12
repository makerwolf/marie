import { copyFile, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pg from 'pg';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { LEGACY_MIGRATION_CHECKSUMS, MIGRATIONS_DIRECTORY, MigrationError, migrate } from './migrate.js';
import { checkSchemaVersion } from './schema-version.js';
import { createTestDatabase, databaseTestsEnabled, seedOrganization, type TestDatabase } from './testing.js';

describe.skipIf(!databaseTestsEnabled)('migration runner', () => {
  // Every test gets a blank database and an empty migrations folder of its own.
  let t: TestDatabase;
  let directory: string;

  beforeEach(async () => {
    t = await createTestDatabase({ migrations: false });
    directory = await mkdtemp(join(tmpdir(), 'marie-migrations-'));
  });
  afterEach(async () => {
    await rm(directory, { recursive: true, force: true });
    await t.drop();
  });

  const write = (name: string, sql: string) => writeFile(join(directory, name), sql);
  const run = () => migrate({ connectionString: t.ownerUrl, directory });
  const tables = async () =>
    (await t.admin.query<{ tablename: string }>(`SELECT tablename FROM pg_tables WHERE schemaname = 'public' ORDER BY 1`)).rows.map((r) => r.tablename);

  it('applies files in order, records checksums and is idempotent', async () => {
    {
      await write('0001_first.sql', 'CREATE TABLE one (id int);');
      await write('0002_second.sql', 'CREATE TABLE two (id int);\nINSERT INTO two VALUES (1);');
      expect(await run()).toEqual({ applied: ['0001_first.sql', '0002_second.sql'], alreadyApplied: [] });
      expect(await run()).toEqual({ applied: [], alreadyApplied: ['0001_first.sql', '0002_second.sql'] });
      const recorded = await t.admin.query(`SELECT name, length(checksum) AS len FROM schema_migration ORDER BY name`);
      expect(recorded.rows).toEqual([{ name: '0001_first.sql', len: 64 }, { name: '0002_second.sql', len: 64 }]);
      expect(await tables()).toEqual(['one', 'schema_migration', 'two']);

      // a new file is picked up on the next run
      await write('0003_third.sql', 'CREATE TABLE three (id int);');
      expect((await run()).applied).toEqual(['0003_third.sql']);

      // a changed file that was applied is an error
      await write('0001_first.sql', 'CREATE TABLE one (id int, extra int);');
      await expect(run()).rejects.toThrow(/checksum mismatch/);
      await write('0001_first.sql', 'CREATE TABLE one (id int);');
      expect((await run()).applied).toEqual([]);

      // so are a vanished file and a file that sorts before applied ones
      await rm(join(directory, '0002_second.sql'));
      await expect(run()).rejects.toThrow(/file is missing/);
      await write('0002_second.sql', 'CREATE TABLE two (id int);\nINSERT INTO two VALUES (1);');
      await write('0002_early.sql', 'CREATE TABLE early (id int);');
      await expect(run()).rejects.toThrow(/sorts before/);
      await rm(join(directory, '0002_early.sql'));
      await write('notes.sql', 'SELECT 1');
      await expect(run()).rejects.toBeInstanceOf(MigrationError);
      await rm(join(directory, 'notes.sql'));
    }
  });

  it('rolls a failing file back completely and records nothing', async () => {
    {
      await write('0001_broken.sql', 'CREATE TABLE half (id int);\nSELECT 1/0;');
      await expect(run()).rejects.toThrow(/0001_broken.sql" failed: division by zero/);
      expect(await tables()).not.toContain('half');
      expect((await t.admin.query(`SELECT 1 FROM schema_migration WHERE name = '0001_broken.sql'`)).rowCount).toBe(0);
    }
  });

  it('lets concurrent runners wait for each other and apply every file once', async () => {
    {
      await write('0001_slow.sql', 'CREATE TABLE slow (id int);\nSELECT pg_sleep(0.5);');
      await write('0002_more.sql', 'CREATE TABLE more (id int);');
      const results = await Promise.all(Array.from({ length: 5 }, () => run()));
      expect(results.flatMap((r) => r.applied).sort()).toEqual(['0001_slow.sql', '0002_more.sql']);
      expect(results.filter((r) => r.applied.length === 0)).toHaveLength(4);
      expect(await tables()).toEqual(expect.arrayContaining(['slow', 'more']));
    }
  });

  it('applies the real migrations of this package to a blank database', async () => {
    const fresh = await createTestDatabase({ migrations: false });
    try {
      const first = await migrate({ connectionString: fresh.ownerUrl });
      expect(first.applied.length).toBeGreaterThanOrEqual(4);
      expect((await migrate({ connectionString: fresh.ownerUrl })).applied).toEqual([]);
      expect(MIGRATIONS_DIRECTORY).toMatch(/packages\/db\/migrations$/);
    } finally {
      await fresh.drop();
    }
  });

  it('refuses to run the migrations as the application role', async () => {
    const fresh = await createTestDatabase({ migrations: false });
    try {
      await expect(migrate({ connectionString: fresh.appUrl })).rejects.toThrow();
      const client = new pg.Client({ connectionString: fresh.appUrl });
      await client.connect();
      await expect(client.query('CREATE TABLE sneaky (id int)')).rejects.toThrow(/permission denied/);
      await client.end();
    } finally {
      await fresh.drop();
    }
  });

  it('backfills existing contact rows across 0012 under FORCE ROW LEVEL SECURITY and keeps RLS forced', async () => {
    const fresh = await createTestDatabase({ migrations: false });
    const stageDir = await mkdtemp(join(tmpdir(), 'marie-migrations-pre0012-'));
    try {
      const pre0012 = (await readdir(MIGRATIONS_DIRECTORY)).filter((name) => /^\d{4}_/.test(name) && name < '0012_').sort();
      for (const name of pre0012) await copyFile(join(MIGRATIONS_DIRECTORY, name), join(stageDir, name));
      await migrate({ connectionString: fresh.ownerUrl, directory: stageDir });

      const orgId = await seedOrganization(fresh.admin, 'Pre-0012');
      await fresh.admin.query(
        `INSERT INTO contact (organization_id, kind, name, address_line1, postal_code, city, country)
         VALUES ($1, 'company', 'Firma GmbH', 'Weg 1', '1010', 'Wien', 'AT'),
                ($1, 'person', 'Max Muster', 'Weg 2', '1010', 'Wien', 'AT')`,
        [orgId],
      );

      await migrate({ connectionString: fresh.ownerUrl });
      const rows = (await fresh.admin.query<{ name: string; is_business: boolean }>(`SELECT name, is_business FROM contact WHERE organization_id = $1 ORDER BY name`, [orgId])).rows;
      expect(rows).toEqual([
        { name: 'Firma GmbH', is_business: true },
        { name: 'Max Muster', is_business: false },
      ]);
      const rls = (
        await fresh.admin.query<{ relrowsecurity: boolean; relforcerowsecurity: boolean }>(
          `SELECT relrowsecurity, relforcerowsecurity FROM pg_class WHERE relnamespace = 'public'::regnamespace AND relname = 'contact'`,
        )
      ).rows[0];
      expect(rls).toEqual({ relrowsecurity: true, relforcerowsecurity: true });
    } finally {
      await rm(stageDir, { recursive: true, force: true });
      await fresh.drop();
    }
  });

  it('marks the files that profiles and layouts name as logos across 0085 and leaves other files unmarked', async () => {
    const fresh = await createTestDatabase({ migrations: false });
    const stageDir = await mkdtemp(join(tmpdir(), 'marie-migrations-pre0085-'));
    try {
      const before = (await readdir(MIGRATIONS_DIRECTORY)).filter((name) => /^\d{4}_/.test(name) && name < '0085_').sort();
      for (const name of before) await copyFile(join(MIGRATIONS_DIRECTORY, name), join(stageDir, name));
      await migrate({ connectionString: fresh.ownerUrl, directory: stageDir });

      const orgId = await seedOrganization(fresh.admin, 'Pre-0085');
      const file = async (digit: string): Promise<string> => {
        const sha = digit.repeat(64);
        return (
          await fresh.admin.query<{ id: string }>(
            `INSERT INTO file (organization_id, sha256, size_bytes, mime_type, original_name, storage_key, source, retain_until, created_by_actor_type, created_by_actor_id)
             VALUES ($1, $2, 10, 'image/png', 'x.png', $3, 'upload', '2040-01-01', 'user', 'u') RETURNING id`,
            [orgId, sha, `${sha.slice(0, 2)}/${sha}`],
          )
        ).rows[0]!.id;
      };
      const profileLogo = await file('a');
      const layoutLogo = await file('b');
      const receipt = await file('c');
      await fresh.admin.query(
        `INSERT INTO organization_profile (organization_id, legal_name, address_line1, postal_code, city, country, logo_file_id, created_by_actor_type, created_by_actor_id)
         VALUES ($1, 'Muster', 'Weg 1', '1010', 'Wien', 'AT', $2, 'user', 'u')`,
        [orgId, profileLogo],
      );
      const layoutId = (
        await fresh.admin.query<{ id: string }>(`INSERT INTO document_layout (organization_id, name, created_by_actor_type, created_by_actor_id) VALUES ($1, 'L', 'user', 'u') RETURNING id`, [orgId])
      ).rows[0]!.id;
      await fresh.admin.query(
        `INSERT INTO document_layout_version (organization_id, layout_id, version_no, layout, logo_file_id, created_by_actor_type, created_by_actor_id) VALUES ($1, $2, 1, '{}'::jsonb, $3, 'user', 'u')`,
        [orgId, layoutId, layoutLogo],
      );

      await migrate({ connectionString: fresh.ownerUrl });
      const marked = (await fresh.admin.query<{ file_id: string }>(`SELECT file_id FROM organization_logo_file WHERE organization_id = $1`, [orgId])).rows.map((row) => row.file_id);
      expect(marked.sort()).toEqual([profileLogo, layoutLogo].sort());
      expect(marked).not.toContain(receipt);
      const rls = (
        await fresh.admin.query<{ relname: string; relforcerowsecurity: boolean }>(
          `SELECT relname, relforcerowsecurity FROM pg_class WHERE relnamespace = 'public'::regnamespace AND relname IN ('organization_logo_file', 'organization_profile', 'document_layout_version') ORDER BY relname`,
        )
      ).rows;
      expect(rls).toEqual([
        { relname: 'document_layout_version', relforcerowsecurity: true },
        { relname: 'organization_logo_file', relforcerowsecurity: true },
        { relname: 'organization_profile', relforcerowsecurity: true },
      ]);
    } finally {
      await rm(stageDir, { recursive: true, force: true });
      await fresh.drop();
    }
  });

  it('accepts the legacy 0012 checksum on already-migrated databases while rejecting forged checksums', async () => {
    const fresh = await createTestDatabase();
    try {
      const legacy = [...(LEGACY_MIGRATION_CHECKSUMS.get('0012_contact_business.sql') ?? [])][0] as string;
      await fresh.admin.query(`UPDATE schema_migration SET checksum = $1 WHERE name = '0012_contact_business.sql'`, [legacy]);
      expect((await migrate({ connectionString: fresh.ownerUrl })).applied).toEqual([]);
      expect((await checkSchemaVersion(fresh.db)).status).toBe('up_to_date');

      await fresh.admin.query(`UPDATE schema_migration SET checksum = $1 WHERE name = '0012_contact_business.sql'`, ['0'.repeat(64)]);
      await expect(migrate({ connectionString: fresh.ownerUrl })).rejects.toThrow(/checksum mismatch/);
      expect(await checkSchemaVersion(fresh.db)).toEqual({ status: 'checksum_mismatch', mismatched: ['0012_contact_business.sql'] });
    } finally {
      await fresh.drop();
    }
  });
});
