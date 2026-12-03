/**
 * Does the database have the schema this code expects? Compares the migrations
 * the code ships (the files, as the runner sees them) with what the database
 * records as applied. Read-only; the application role may run it (it has
 * SELECT on `schema_migration`, granted by the migration runner).
 */
import { sql, type Kysely } from 'kysely';
import { MIGRATIONS_DIRECTORY, migrationChecksumMatches, readMigrationFiles } from './migrate.js';
import type { Database } from './schema.js';

export type SchemaCheck =
  | { readonly status: 'up_to_date'; readonly applied: readonly string[] }
  /** Shipped migrations the database has not applied yet: run `pnpm db:migrate`. */
  | { readonly status: 'pending'; readonly pending: readonly string[] }
  /** Applied in the database but not shipped by this code: the code is older than the database. */
  | { readonly status: 'unknown_in_database'; readonly unknown: readonly string[] }
  /** A shipped file differs from what was applied (it was edited afterwards). */
  | { readonly status: 'checksum_mismatch'; readonly mismatched: readonly string[] };

export class SchemaCheckError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = 'SchemaCheckError';
  }
}

export interface SchemaCheckOptions {
  /** Default: the migrations of this package. */
  readonly directory?: string;
}

/** If several problems exist, the most serious is reported: checksum mismatch, then unknown, then pending. */
export async function checkSchemaVersion(db: Kysely<Database>, options: SchemaCheckOptions = {}): Promise<SchemaCheck> {
  const files = await readMigrationFiles(options.directory ?? MIGRATIONS_DIRECTORY);
  let rows: Array<{ name: string; checksum: string }>;
  try {
    rows = (await sql<{ name: string; checksum: string }>`SELECT name, checksum FROM schema_migration ORDER BY name`.execute(db)).rows;
  } catch (error) {
    const code = (error as { code?: unknown } | null)?.code;
    if (code === '42P01') return { status: 'pending', pending: files.map((file) => file.name) }; // never migrated
    if (code === '42501') {
      throw new SchemaCheckError(
        'The application role may not read schema_migration. Run the migrations once with the owner role: pnpm db:migrate',
        { cause: error },
      );
    }
    throw error;
  }
  const recorded = new Map(rows.map((row) => [row.name, row.checksum.trim()]));
  const shipped = new Set(files.map((file) => file.name));

  const mismatched = files.filter((file) => {
    const known = recorded.get(file.name);
    return known !== undefined && !migrationChecksumMatches(file, known);
  });
  if (mismatched.length > 0) return { status: 'checksum_mismatch', mismatched: mismatched.map((file) => file.name) };
  const unknown = [...recorded.keys()].filter((name) => !shipped.has(name));
  if (unknown.length > 0) return { status: 'unknown_in_database', unknown };
  const pending = files.filter((file) => !recorded.has(file.name)).map((file) => file.name);
  if (pending.length > 0) return { status: 'pending', pending };
  return { status: 'up_to_date', applied: files.map((file) => file.name) };
}

/** A sentence for the operator; `undefined` when the schema is up to date. */
export function describeSchemaCheck(check: SchemaCheck): string | undefined {
  switch (check.status) {
    case 'up_to_date':
      return undefined;
    case 'pending':
      return `The database schema is behind this code. Pending migrations: ${check.pending.join(', ')}. Run: pnpm db:migrate`;
    case 'unknown_in_database':
      return `The database has migrations this code does not ship (the code is older than the database): ${check.unknown.join(', ')}. Update the code; do not start it against this database.`;
    case 'checksum_mismatch':
      return `Migration files changed after they were applied (checksum mismatch): ${check.mismatched.join(', ')}. Restore the files; applied migrations are never edited.`;
  }
}
