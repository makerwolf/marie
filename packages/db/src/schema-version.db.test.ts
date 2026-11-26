import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { migrate } from './migrate.js';
import { checkSchemaVersion } from './schema-version.js';
import { createTestDatabase, databaseTestsEnabled, type TestDatabase } from './testing.js';

describe.skipIf(!databaseTestsEnabled)('schema version check (as the application role)', () => {
  let t: TestDatabase;
  let directory: string;

  beforeEach(async () => {
    t = await createTestDatabase({ migrations: false });
    directory = await mkdtemp(join(tmpdir(), 'marie-schema-check-'));
    await writeFile(join(directory, '0001_first.sql'), 'CREATE TABLE one (id int);');
    await writeFile(join(directory, '0002_second.sql'), 'CREATE TABLE two (id int);');
  });
  afterEach(async () => {
    await rm(directory, { recursive: true, force: true });
    await t.drop();
  });

  const run = () => migrate({ connectionString: t.ownerUrl, directory });
  const check = () => checkSchemaVersion(t.db, { directory });

  it('reports every file as pending on a database that was never migrated', async () => {
    expect(await check()).toEqual({ status: 'pending', pending: ['0001_first.sql', '0002_second.sql'] });
  });

  it('reports up to date, then the pending migrations, once a file is added', async () => {
    await run();
    expect(await check()).toEqual({ status: 'up_to_date', applied: ['0001_first.sql', '0002_second.sql'] });
    await writeFile(join(directory, '0003_third.sql'), 'CREATE TABLE three (id int);');
    expect(await check()).toEqual({ status: 'pending', pending: ['0003_third.sql'] });
    await run();
    expect((await check()).status).toBe('up_to_date');
  });

  it('reports migrations the code does not ship (the code is older than the database)', async () => {
    await run();
    await writeFile(join(directory, '0003_third.sql'), 'CREATE TABLE three (id int);');
    await run();
    await rm(join(directory, '0003_third.sql'));
    expect(await check()).toEqual({ status: 'unknown_in_database', unknown: ['0003_third.sql'] });
  });

  it('reports a file that was changed after it was applied', async () => {
    await run();
    await writeFile(join(directory, '0001_first.sql'), 'CREATE TABLE one (id int, extra int);');
    expect(await check()).toEqual({ status: 'checksum_mismatch', mismatched: ['0001_first.sql'] });
  });

  it('tells the operator to run the migrations when the application role may not read the bookkeeping yet', async () => {
    await run();
    await t.admin.query('REVOKE SELECT ON schema_migration FROM marie_app');
    await expect(check()).rejects.toThrow(/may not read schema_migration.*pnpm db:migrate/);
    await run(); // the runner grants the read again
    expect((await check()).status).toBe('up_to_date');
  });

  it('checks the real migrations of this package; the application role can read the bookkeeping but not change it', async () => {
    const real = await createTestDatabase();
    try {
      expect((await checkSchemaVersion(real.db)).status).toBe('up_to_date');
      await expect(real.app.query(`DELETE FROM schema_migration`)).rejects.toThrow(/permission denied/);
      await expect(real.app.query(`INSERT INTO schema_migration (name, checksum) VALUES ('x', 'y')`)).rejects.toThrow(/permission denied/);
      await real.admin.query(`DELETE FROM schema_migration WHERE name = '0006_filing.sql'`);
      expect(await checkSchemaVersion(real.db)).toEqual({ status: 'pending', pending: ['0006_filing.sql'] });
    } finally {
      await real.drop();
    }
  });
});
