import { Kysely, PostgresDialect, sql } from 'kysely';
import pg from 'pg';
import type { Database } from './schema.js';

const INT8 = 20;
const DATE = 1082;
const SAFE_INT_PATTERN = /^-?\d+$/;
const MIN_SAFE_BIGINT = BigInt(Number.MIN_SAFE_INTEGER);
const MAX_SAFE_BIGINT = BigInt(Number.MAX_SAFE_INTEGER);

/**
 * Converts a PostgreSQL `bigint` or `numeric` integer aggregate (e.g. `SUM(bigint)`)
 * into a safe JS integer. Throws `RangeError` when the value is not an integer or
 * lies outside `Number.MIN_SAFE_INTEGER..Number.MAX_SAFE_INTEGER` (money must never
 * lose digits). `null` and `undefined` (an empty SQL `SUM()`) return `0`.
 */
export function parseSafeInteger(value: string | number | null | undefined): number {
  if (value === null || value === undefined) return 0;
  if (typeof value === 'number') {
    if (!Number.isSafeInteger(value)) throw new RangeError(`numeric ${String(value)} does not fit a safe integer`);
    return value === 0 ? 0 : value;
  }
  const trimmed = value.trim();
  if (!SAFE_INT_PATTERN.test(trimmed)) {
    throw new RangeError(`numeric ${JSON.stringify(value)} is not a safe integer`);
  }
  const big = BigInt(trimmed);
  if (big < MIN_SAFE_BIGINT || big > MAX_SAFE_BIGINT) {
    throw new RangeError(`numeric ${trimmed} does not fit a safe integer`);
  }
  const number = Number(big);
  return number === 0 ? 0 : number;
}

/**
 * Type parsing shared by every MARIE connection: bigint as a safe JS integer
 * (an unsafe value throws instead of rounding: money must never lose digits),
 * and `date` as its `YYYY-MM-DD` text (business dates have no time zone).
 */
function parse(oid: number, format?: 'text' | 'binary'): (value: string) => unknown {
  if (oid === INT8) return parseSafeInteger;
  if (oid === DATE) return (value) => value;
  return pg.types.getTypeParser(oid, format) as (value: string) => unknown;
}

export interface PoolOptions {
  /** Maximum connections; the default suits one small instance. */
  readonly max?: number;
  readonly applicationName?: string;
}

export function createPool(connectionString: string, options: PoolOptions = {}): pg.Pool {
  const pool = new pg.Pool({
    connectionString,
    max: options.max ?? 10,
    application_name: options.applicationName ?? 'marie',
    types: { getTypeParser: parse as never },
  });
  // An idle client that errors (server restart) must not crash the process.
  pool.on('error', () => undefined);
  return pool;
}

export function createDatabase(pool: pg.Pool): Kysely<Database> {
  return new Kysely<Database>({ dialect: new PostgresDialect({ pool }) });
}

/**
 * Refuses a connection that is not the application role: a superuser, a role
 * with BYPASSRLS, or a table-owning role (`marie_owner`) would silently weaken
 * or bypass tenant isolation. The product connects as `marie_app`
 * (packages/db/bootstrap/roles.sql).
 */
export async function assertApplicationRole(db: Kysely<Database>): Promise<void> {
  const row = (
    await sql<{ name: string; super: boolean; bypass: boolean; owns_tables: boolean; is_owner_role: boolean }>`
      SELECT current_user::text AS name,
             rolsuper AS super,
             rolbypassrls AS bypass,
             EXISTS (
               SELECT 1 FROM pg_tables
               WHERE schemaname = 'public' AND pg_has_role(current_user, tableowner, 'MEMBER')
             ) AS owns_tables,
             EXISTS (
               SELECT 1 FROM pg_roles
               WHERE rolname = 'marie_owner' AND pg_has_role(current_user, 'marie_owner', 'MEMBER')
             ) AS is_owner_role
      FROM pg_roles WHERE rolname = current_user`.execute(db)
  ).rows[0];
  if (row === undefined || row.super || row.bypass || row.owns_tables || row.is_owner_role) {
    throw new Error(
      `The database role "${row?.name ?? 'unknown'}" is a superuser, bypasses row-level security, or owns tables. Connect as marie_app.`,
    );
  }
}
