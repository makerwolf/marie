/**
 * Gives the end-to-end run an id that its test databases carry in their name, and drops them once, after the last test.
 * Each spec file has its own server and database; with several workers a DROP DATABASE in every file's afterAll would
 * make the other files wait for a checkpoint of the whole cluster (packages/db/src/testing.ts). A run stopped by hand
 * leaves its `marie_t_<run>_*` databases behind.
 */
import { randomBytes } from 'node:crypto';
import { TEST_RUN_ENV, databaseTestsEnabled, dropTestDatabasesOfRun } from '@marie/db/testing';

export default function globalSetup(): () => Promise<void> {
  const run = randomBytes(4).toString('hex');
  // Workers start after the global setup and inherit its environment.
  process.env[TEST_RUN_ENV] = run;
  return async () => {
    if (databaseTestsEnabled) await dropTestDatabasesOfRun(run);
  };
}
