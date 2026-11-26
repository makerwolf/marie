import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pg from 'pg';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { MIGRATIONS_DIRECTORY, MigrationError, migrate } from './migrate.js';
import { createTestDatabase, databaseTestsEnabled, type TestDatabase } from './testing.js';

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
});
