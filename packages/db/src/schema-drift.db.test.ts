/**
 * Compares the TypeScript Kysely schema (`packages/db/src/schema.ts`) against
 * `information_schema` of a freshly migrated PostgreSQL database so that any
 * added, removed, renamed, or mistyped table/column fails a test immediately.
 */
import { readFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDatabase, databaseTestsEnabled, type TestDatabase } from './testing.js';

interface ParsedSchema {
  readonly tables: ReadonlyMap<string, ReadonlyMap<string, string>>;
}

function stripComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
}

function parseSchemaFile(source: string): ParsedSchema {
  const clean = stripComments(source);
  const interfaces = new Map<string, Map<string, string>>();
  for (const match of clean.matchAll(/export\s+interface\s+(\w+)\s*\{([\s\S]*?)\n\}/g)) {
    const name = match[1] as string;
    const body = match[2] as string;
    const members = new Map<string, string>();
    for (const rawLine of body.split('\n')) {
      const line = rawLine.trim();
      if (line === '') continue;
      const member = /^(\w+)\s*:\s*(.+?);$/.exec(line);
      if (member === null) throw new Error(`Could not parse schema.ts member in ${name}: ${line}`);
      members.set(member[1] as string, (member[2] as string).trim());
    }
    interfaces.set(name, members);
  }
  const database = interfaces.get('Database');
  if (database === undefined) throw new Error('Database interface not found in schema.ts');
  const tables = new Map<string, ReadonlyMap<string, string>>();
  for (const [tableName, interfaceName] of database) {
    const cols = interfaces.get(interfaceName);
    if (cols === undefined) throw new Error(`Table interface ${interfaceName} for ${tableName} not found in schema.ts`);
    tables.set(tableName, cols);
  }
  return { tables };
}

/** Extracts the SELECT-side TypeScript type from Kysely wrappers (`Generated`, `Derived`, `ColumnType`, `Created`). */
function unwrapSelectType(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed === 'Created') return 'Date';
  for (const wrapper of ['Generated', 'Derived']) {
    if (trimmed.startsWith(`${wrapper}<`) && trimmed.endsWith('>')) {
      return unwrapSelectType(trimmed.slice(wrapper.length + 1, -1));
    }
  }
  if (trimmed.startsWith('ColumnType<') && trimmed.endsWith('>')) {
    const inner = trimmed.slice('ColumnType<'.length, -1);
    let depth = 0;
    let firstComma = -1;
    for (let i = 0; i < inner.length; i += 1) {
      const ch = inner[i];
      if (ch === '<' || ch === '(' || ch === '{') depth += 1;
      else if (ch === '>' || ch === ')' || ch === '}') depth -= 1;
      else if (ch === ',' && depth === 0) {
        firstComma = i;
        break;
      }
    }
    if (firstComma !== -1) return unwrapSelectType(inner.slice(0, firstComma));
  }
  return trimmed;
}

function splitUnion(tsType: string): string[] {
  return tsType
    .split('|')
    .map((part) => part.trim())
    .filter((part) => part !== '');
}

function expectedKindForPgUdt(udt: string): 'string' | 'number' | 'boolean' | 'Date' | 'Buffer' | 'string[]' | 'jsonb' {
  switch (udt) {
    case 'uuid':
    case 'text':
    case 'bpchar':
    case 'varchar':
    case 'date':
    case 'numeric':
      return 'string';
    case 'int2':
    case 'int4':
    case 'int8':
    case 'float4':
    case 'float8':
      return 'number';
    case 'bool':
      return 'boolean';
    case 'timestamptz':
    case 'timestamp':
      return 'Date';
    case 'bytea':
      return 'Buffer';
    case '_text':
    case '_uuid':
      return 'string[]';
    case 'jsonb':
    case 'json':
      return 'jsonb';
    default:
      throw new Error(`Unhandled PostgreSQL udt_name in schema drift check: ${udt}`);
  }
}

function tsPartsMatchKind(nonNullParts: readonly string[], kind: ReturnType<typeof expectedKindForPgUdt>): boolean {
  if (kind === 'jsonb') return nonNullParts.length === 1 && nonNullParts[0] === 'unknown';
  if (kind === 'string') return nonNullParts.length > 0 && nonNullParts.every((p) => p === 'string' || /^'[^']*'$/.test(p));
  return nonNullParts.length === 1 && nonNullParts[0] === kind;
}

const here = dirname(fileURLToPath(import.meta.url));
const SCHEMA_TS_PATH = resolve(here, '..', 'src', 'schema.ts');

describe.skipIf(!databaseTestsEnabled)('schema.ts matches migrated PostgreSQL information_schema', () => {
  let t: TestDatabase;

  beforeAll(async () => {
    t = await createTestDatabase();
  });
  afterAll(async () => {
    await t.drop();
  });

  it('has the exact same public base tables, column names, nullability, and column types', async () => {
    const parsed = parseSchemaFile(await readFile(SCHEMA_TS_PATH, 'utf8'));

    const tableRows = (
      await t.admin.query<{ table_name: string }>(
        `SELECT table_name FROM information_schema.tables
         WHERE table_schema = 'public' AND table_type = 'BASE TABLE'
         ORDER BY table_name`,
      )
    ).rows;
    const dbTableNames = tableRows.map((row) => row.table_name);
    const schemaTableNames = [...parsed.tables.keys()].sort();
    expect(schemaTableNames).toEqual(dbTableNames);

    const columnRows = (
      await t.admin.query<{
        table_name: string;
        column_name: string;
        udt_name: string;
        is_nullable: 'YES' | 'NO';
        is_generated: 'ALWAYS' | 'NEVER';
      }>(
        `SELECT table_name, column_name, udt_name, is_nullable, is_generated
         FROM information_schema.columns
         WHERE table_schema = 'public'
         ORDER BY table_name, ordinal_position`,
      )
    ).rows;

    const dbColumnsByTable = new Map<string, typeof columnRows>();
    for (const row of columnRows) {
      const list = dbColumnsByTable.get(row.table_name) ?? [];
      list.push(row);
      dbColumnsByTable.set(row.table_name, list);
    }

    const drift: string[] = [];
    for (const tableName of dbTableNames) {
      const dbCols = dbColumnsByTable.get(tableName) ?? [];
      const schemaCols = parsed.tables.get(tableName);
      if (schemaCols === undefined) continue;

      const dbNames = dbCols.map((col) => col.column_name).sort();
      const schemaNames = [...schemaCols.keys()].sort();
      if (JSON.stringify(schemaNames) !== JSON.stringify(dbNames)) {
        drift.push(`table ${tableName}: columns differ (schema=[${schemaNames.join(', ')}] vs db=[${dbNames.join(', ')}])`);
        continue;
      }

      for (const dbCol of dbCols) {
        const rawTs = schemaCols.get(dbCol.column_name) as string;
        const selectTs = unwrapSelectType(rawTs);
        const parts = splitUnion(selectTs);
        const isTsNullable = parts.includes('null') || parts.includes('unknown');
        const nonNullParts = parts.filter((part) => part !== 'null');
        const expectedKind = expectedKindForPgUdt(dbCol.udt_name);

        if (!tsPartsMatchKind(nonNullParts, expectedKind)) {
          drift.push(`${tableName}.${dbCol.column_name}: type mismatch (schema="${rawTs}" -> "${selectTs}", db udt="${dbCol.udt_name}")`);
        }

        // PostgreSQL marks GENERATED ALWAYS expression columns as is_nullable='YES' without an explicit NOT NULL constraint
        // (e.g. audit_event.command/actor_type/actor_id, which triggers guarantee non-null); jsonb `unknown` also covers null.
        const dbNullable = dbCol.is_nullable === 'YES';
        if (expectedKind !== 'jsonb' && dbCol.is_generated === 'NEVER' && isTsNullable !== dbNullable) {
          drift.push(`${tableName}.${dbCol.column_name}: nullability mismatch (schema="${rawTs}", db is_nullable=${dbCol.is_nullable})`);
        }
      }
    }

    expect(drift).toEqual([]);
  });
});
