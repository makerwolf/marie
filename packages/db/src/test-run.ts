/**
 * Global setup of the vitest run (vitest.config.ts): gives the run an id that the test databases carry in their name
 * (`testing.ts`), and drops the run's databases once, after the last test file.
 *
 * Why not each file in its afterAll: DROP DATABASE requests an immediate checkpoint of the whole cluster and waits for it.
 * Some fifty of them while the other files still write queued up behind each other (median 0.8 s, up to 4 s on an idle
 * machine, up to 12 s under load) and made every write slower through the full-page images after each checkpoint. Here
 * they run with nothing else going on. The first checkpoint still writes out what the whole run wrote: about 8 s on the
 * development container, hence the longer `teardownTimeout` in vitest.config.ts.
 */
import { randomBytes } from 'node:crypto';
import pg from 'pg';
import type { TestProject } from 'vitest/node';
import { TEST_DATABASE_PREFIX, databaseTestsEnabled, testDatabaseUrl } from './testing.js';

export function setup(project: TestProject): () => Promise<void> {
  const run = randomBytes(4).toString('hex');
  project.provide('marieTestRun', run);
  return async () => {
    if (!databaseTestsEnabled) return;
    const client = new pg.Client({ connectionString: testDatabaseUrl });
    await client.connect();
    try {
      const { rows } = await client.query<{ datname: string }>(`SELECT datname FROM pg_database WHERE starts_with(datname, $1)`, [`${TEST_DATABASE_PREFIX}${run}_`]);
      for (const { datname } of rows) await client.query(`DROP DATABASE IF EXISTS ${pg.escapeIdentifier(datname)} WITH (FORCE)`);
    } finally {
      await client.end();
    }
  };
}
