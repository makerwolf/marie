/**
 * Helpers for the integration tests (`*.db.test.ts`). Not part of the public API.
 *
 * The tests need a real PostgreSQL: `MARIE_TEST_DATABASE_URL` is the URL of a
 * superuser (the dev compose file: see .env.example). Every test file creates
 * its own database, runs the migrations as the owner role, connects as the
 * application role, and drops the database afterwards, so files can run in
 * parallel and leave nothing behind.
 *
 * Under vitest the databases are dropped once at the end of the run, not by each
 * file (`test-run.ts`): every DROP DATABASE makes PostgreSQL wait for an immediate
 * checkpoint of the whole cluster, and some fifty of them during the run queued up
 * for seconds and slowed every other file (hook and test timeouts on a busy
 * machine, 2026-12-01). The end-to-end run does the same through `MARIE_TEST_RUN`
 * (packages/web/e2e/global-setup.ts). Elsewhere `drop()` drops at once.
 */
import { randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import type { Kysely } from 'kysely';
import pg from 'pg';
import { createDatabase, createPool } from './connection.js';
import { migrate } from './migrate.js';
import type { Database } from './schema.js';

export const testDatabaseUrl = process.env['MARIE_TEST_DATABASE_URL'] ?? '';
export const databaseTestsEnabled = testDatabaseUrl !== '';

if (!databaseTestsEnabled) {
  console.warn(
    '[marie/db] MARIE_TEST_DATABASE_URL is not set: PostgreSQL integration tests are SKIPPED. ' +
      'Start the dev database (pnpm db:up) and run pnpm test:db.',
  );
}

/**
 * Password of the roles in test databases: the one in the superuser URL. Roles are
 * cluster-wide, so on the dev container this is the dev password and the tests do
 * not lock the developer out of the dev database.
 */
const ROLE_PASSWORD = decodeURIComponent(new URL(testDatabaseUrl === '' ? 'postgres://x:x@x/x' : testDatabaseUrl).password);
const ROLE_LOCK = 7_340_011_221n;

/** Prefix of every test database. With a run id (set by the vitest global setup) the run's own databases share it. */
export const TEST_DATABASE_PREFIX = 'marie_t_';
const RUN_ID_PATTERN = /^[0-9a-f]{8}$/u;

declare module 'vitest' {
  export interface ProvidedContext {
    marieTestRun: string;
  }
}

/** Environment variable through which a runner that is not vitest (the end-to-end run) names its run. */
export const TEST_RUN_ENV = 'MARIE_TEST_RUN';

/** The run id the global setup of the run provides (vitest: injected, Playwright: the environment), or null outside such a run. */
async function testRunId(): Promise<string | null> {
  let run = process.env[TEST_RUN_ENV] ?? '';
  if (process.env['VITEST'] !== undefined) {
    const { inject } = await import('vitest');
    run = inject('marieTestRun') ?? '';
  }
  return RUN_ID_PATTERN.test(run) ? run : null;
}

/** Drops every test database of a run: once, after its last test (see the note at the top of this file). */
export async function dropTestDatabasesOfRun(run: string): Promise<void> {
  if (!RUN_ID_PATTERN.test(run)) throw new Error('Not a test run id.');
  const client = new pg.Client({ connectionString: testDatabaseUrl });
  await client.connect();
  try {
    const { rows } = await client.query<{ datname: string }>(`SELECT datname FROM pg_database WHERE starts_with(datname, $1)`, [`${TEST_DATABASE_PREFIX}${run}_`]);
    for (const { datname } of rows) await client.query(`DROP DATABASE IF EXISTS ${pg.escapeIdentifier(datname)} WITH (FORCE)`);
  } finally {
    await client.end();
  }
}

export interface TestDatabase {
  readonly name: string;
  /** Superuser connection to this database: bypasses row-level security; used to seed and to tamper. */
  readonly admin: pg.Pool;
  /** Application role: what the product connects as. */
  readonly app: pg.Pool;
  readonly db: Kysely<Database>;
  readonly ownerUrl: string;
  readonly appUrl: string;
  /** A new connection pool as the table owner (RLS is forced for it as well). */
  ownerPool(): pg.Pool;
  drop(): Promise<void>;
}

function withUser(url: string, user: string, password: string, database: string): string {
  const copy = new URL(url);
  copy.username = user;
  copy.password = password;
  copy.pathname = `/${database}`;
  return copy.toString();
}

export async function createTestDatabase(options: { migrations?: boolean } = {}): Promise<TestDatabase> {
  const run = await testRunId();
  const name = `${TEST_DATABASE_PREFIX}${run === null ? '' : `${run}_`}${randomBytes(6).toString('hex')}`;
  const server = new pg.Client({ connectionString: testDatabaseUrl });
  await server.connect();
  try {
    // Roles are cluster-wide: create them once, serialised across parallel test files.
    await server.query('SELECT pg_advisory_lock($1)', [ROLE_LOCK.toString()]);
    await server.query(await readFile(new URL('../bootstrap/roles.sql', import.meta.url), 'utf8'));
    for (const role of ['marie_owner', 'marie_app']) {
      await server.query(`ALTER ROLE ${role} PASSWORD ${pg.escapeLiteral(ROLE_PASSWORD)}`);
    }
    await server.query('SELECT pg_advisory_unlock($1)', [ROLE_LOCK.toString()]);
    await server.query(`CREATE DATABASE ${pg.escapeIdentifier(name)} OWNER marie_owner`);
  } finally {
    await server.end();
  }

  const adminUrl = new URL(testDatabaseUrl);
  adminUrl.pathname = `/${name}`;
  const ownerUrl = withUser(testDatabaseUrl, 'marie_owner', ROLE_PASSWORD, name);
  const appUrl = withUser(testDatabaseUrl, 'marie_app', ROLE_PASSWORD, name);
  if (options.migrations !== false) await migrate({ connectionString: ownerUrl });

  const admin = createPool(adminUrl.toString(), { max: 5, applicationName: 'marie-test-admin' });
  const app = createPool(appUrl, { max: 40, applicationName: 'marie-test-app' });
  const extraPools: pg.Pool[] = [];
  return {
    name,
    admin,
    app,
    db: createDatabase(app),
    ownerUrl,
    appUrl,
    ownerPool() {
      const pool = createPool(ownerUrl, { max: 5, applicationName: 'marie-test-owner' });
      extraPools.push(pool);
      return pool;
    },
    async drop() {
      await Promise.all([app.end(), admin.end(), ...extraPools.map((pool) => pool.end())]);
      // In a vitest or end-to-end run the global teardown drops it with the others, after the last test.
      if (run !== null) return;
      const cleanup = new pg.Client({ connectionString: testDatabaseUrl });
      await cleanup.connect();
      try {
        await cleanup.query(`DROP DATABASE IF EXISTS ${pg.escapeIdentifier(name)} WITH (FORCE)`);
      } finally {
        await cleanup.end();
      }
    },
  };
}

/** Inserts an organization as superuser (bypassing RLS) and returns its id. The head rows come from triggers. */
export async function seedOrganization(admin: pg.Pool, name = 'Test Org'): Promise<string> {
  const result = await admin.query<{ id: string }>(
    `INSERT INTO organization (name, country, base_currency) VALUES ($1, 'XX', 'EUR') RETURNING id`,
    [name],
  );
  return (result.rows[0] as { id: string }).id;
}

export interface TestActor {
  readonly type: string;
  readonly id: string;
}
export const TEST_ACTOR: TestActor = { type: 'user', id: 'test-user' };

/** Runs `work` in a transaction bound to an organization and an actor, like the unit of work does. */
export async function inOrganization<T>(
  pool: pg.Pool,
  organizationId: string | null,
  work: (client: pg.PoolClient) => Promise<T>,
  actor: TestActor | null = TEST_ACTOR,
): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    if (organizationId !== null) await client.query(`SELECT set_config('app.organization_id', $1, true)`, [organizationId]);
    if (actor !== null) {
      await client.query(`SELECT set_config('app.actor_type', $1, true), set_config('app.actor_id', $2, true)`, [
        actor.type,
        actor.id,
      ]);
    }
    const result = await work(client);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}
