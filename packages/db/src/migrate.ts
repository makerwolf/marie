/**
 * The migration runner: plain SQL files, applied in name order, one
 * transaction per file. Applied files are recorded with their SHA-256; a file
 * that changed after it was applied is an error, as is an applied file that
 * disappeared or a new file that sorts before an applied one. A session-level
 * advisory lock makes concurrent runners wait for each other. There are no
 * "down" migrations: a mistake is fixed by a new migration.
 */
import { createHash } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import pg from 'pg';

/** Where the checked-in migrations of this package live. */
export const MIGRATIONS_DIRECTORY = fileURLToPath(new URL('../migrations', import.meta.url));

/**
 * Checksums of earlier revisions of a migration that could only have succeeded when the patched bug did not trigger
 * (`0012_contact_business.sql` lacked `NO FORCE ROW LEVEL SECURITY` around its backfill `UPDATE`, so it only succeeded
 * on databases with zero `contact` rows and produced an identical schema). Accepting the legacy checksum keeps
 * already-migrated databases working while fixing upgrades from `0011` with existing contacts.
 */
export const LEGACY_MIGRATION_CHECKSUMS: ReadonlyMap<string, ReadonlySet<string>> = new Map([
  ['0012_contact_business.sql', new Set(['5214137b8ce73f2b3c26864e248774d1cebbe06504b5831f21b113a969fa949d'])],
]);

export function migrationChecksumMatches(file: MigrationFile, recordedChecksum: string): boolean {
  return recordedChecksum === file.checksum || (LEGACY_MIGRATION_CHECKSUMS.get(file.name)?.has(recordedChecksum) ?? false);
}

/** Arbitrary constant that identifies MARIE's migration lock among advisory locks. */
const ADVISORY_LOCK_KEY = 7_340_011_220n;

const FILE_NAME = /^\d{4}_[a-z0-9_]+\.sql$/;

export class MigrationError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = 'MigrationError';
  }
}

export interface MigrateOptions {
  /** A connection string of the table-owning role (never the application role). */
  readonly connectionString: string;
  readonly directory?: string;
  readonly log?: (message: string) => void;
}

export interface MigrateResult {
  readonly applied: readonly string[];
  readonly alreadyApplied: readonly string[];
}

export interface MigrationFile {
  readonly name: string;
  readonly sql: string;
  readonly checksum: string;
}

/** The migrations the code ships: names and SHA-256 checksums, in the order the runner applies them. */
export async function readMigrationFiles(directory: string): Promise<MigrationFile[]> {
  const names = (await readdir(directory)).filter((name) => name.endsWith('.sql')).sort();
  const files: MigrationFile[] = [];
  for (const name of names) {
    if (!FILE_NAME.test(name)) throw new MigrationError(`Migration file "${name}" must be named NNNN_description.sql.`);
    const sql = await readFile(`${directory}/${name}`, 'utf8');
    files.push({ name, sql, checksum: createHash('sha256').update(sql).digest('hex') });
  }
  return files;
}

export async function migrate(options: MigrateOptions): Promise<MigrateResult> {
  const log = options.log ?? (() => undefined);
  const files = await readMigrationFiles(options.directory ?? MIGRATIONS_DIRECTORY);
  const client = new pg.Client({ connectionString: options.connectionString, application_name: 'marie-migrate' });
  await client.connect();
  try {
    // Blocks while another runner holds the lock; released by unlock or when the session ends.
    await client.query('SELECT pg_advisory_lock($1)', [ADVISORY_LOCK_KEY.toString()]);
    try {
      return await applyAll(client, files, log);
    } finally {
      await client.query('SELECT pg_advisory_unlock($1)', [ADVISORY_LOCK_KEY.toString()]);
    }
  } finally {
    await client.end();
  }
}

async function applyAll(client: pg.Client, files: readonly MigrationFile[], log: (message: string) => void): Promise<MigrateResult> {
  await client.query(`
    CREATE TABLE IF NOT EXISTS schema_migration (
      name       text PRIMARY KEY,
      checksum   char(64) NOT NULL,
      applied_at timestamptz NOT NULL DEFAULT now()
    )`);
  // The application role reads this table at start-up (checkSchemaVersion): its only privilege on it.
  // Not a migration: the table itself is created here, outside the migration files. Idempotent;
  // skipped where the role does not exist.
  await client.query(`
    DO $$
    BEGIN
      IF EXISTS (SELECT FROM pg_roles WHERE rolname = 'marie_app') THEN
        GRANT SELECT ON schema_migration TO marie_app;
      END IF;
    END
    $$`);
  const recorded = await client.query<{ name: string; checksum: string }>(
    'SELECT name, checksum FROM schema_migration ORDER BY name',
  );
  const appliedByName = new Map(recorded.rows.map((row) => [row.name, row.checksum.trim()]));
  const fileNames = new Set(files.map((file) => file.name));

  for (const name of appliedByName.keys()) {
    if (!fileNames.has(name)) throw new MigrationError(`Migration "${name}" was applied but its file is missing.`);
  }
  const lastApplied = [...appliedByName.keys()].at(-1);
  const applied: string[] = [];
  const alreadyApplied: string[] = [];
  for (const file of files) {
    const known = appliedByName.get(file.name);
    if (known !== undefined) {
      if (!migrationChecksumMatches(file, known)) {
        throw new MigrationError(`Migration "${file.name}" was changed after it was applied (checksum mismatch).`);
      }
      alreadyApplied.push(file.name);
      continue;
    }
    if (lastApplied !== undefined && file.name < lastApplied) {
      throw new MigrationError(`Migration "${file.name}" sorts before the already applied "${lastApplied}".`);
    }
    try {
      await client.query('BEGIN');
      await client.query(file.sql);
      await client.query('INSERT INTO schema_migration (name, checksum) VALUES ($1, $2)', [file.name, file.checksum]);
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw new MigrationError(`Migration "${file.name}" failed: ${error instanceof Error ? error.message : String(error)}`, {
        cause: error,
      });
    }
    log(`applied ${file.name}`);
    applied.push(file.name);
  }
  return { applied, alreadyApplied };
}
