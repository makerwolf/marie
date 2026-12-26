/** The notes of one kind of record (migrations 0122 and 0123, ADR-0075) inside one transaction; the tenant comes from the transaction. */
import { noteChanged, type RecordNotes, type RecordNoteState } from '@marie/core';
import { sql, type Kysely } from 'kysely';
import type { Database } from './schema.js';

type Target = 'journal_entry_id' | 'receipt_id' | 'bank_transaction_id' | 'document_id' | 'archived_invoice_id';

interface Row {
  readonly target: string;
  readonly body: string | null;
  readonly version: number;
  readonly updated_at: Date;
}

const toState = (row: Row): RecordNoteState => ({ note: row.body === null ? null : { text: row.body, updatedAt: row.updated_at.toISOString() }, noteVersion: row.version });

export class PgRecordNotes implements RecordNotes {
  readonly #db: Kysely<Database>;
  readonly #organizationId: string;
  readonly #target: Target;

  constructor(db: Kysely<Database>, organizationId: string, target: Target) {
    this.#db = db;
    this.#organizationId = organizationId;
    this.#target = target;
  }

  async of(ids: readonly string[]): Promise<ReadonlyMap<string, RecordNoteState>> {
    if (ids.length === 0) return new Map();
    const column = sql.ref(this.#target);
    const rows = (
      await sql<Row>`SELECT ${column} AS target, body, version, updated_at FROM record_note
        WHERE organization_id = ${this.#organizationId} AND ${column} IN (${sql.join(ids.map((id) => sql`${id}::uuid`))})`.execute(this.#db)
    ).rows;
    return new Map(rows.map((row) => [row.target, toState(row)]));
  }

  async write(id: string, text: string | null, expectedVersion: number): Promise<RecordNoteState> {
    const column = sql.ref(this.#target);
    // The version is compared by the write itself: of two writers at once one waits for the other and then matches no row.
    const statement =
      expectedVersion === 0
        ? sql<Row>`INSERT INTO record_note (organization_id, ${column}, body, version) VALUES (${this.#organizationId}, ${id}::uuid, ${text}, 1)
            ON CONFLICT (organization_id, ${column}) DO NOTHING RETURNING ${column} AS target, body, version, updated_at`
        : sql<Row>`UPDATE record_note SET body = ${text}, version = version + 1, updated_at = now(), updated_by_actor_type = app_actor_type(), updated_by_actor_id = app_actor_id()
            WHERE organization_id = ${this.#organizationId} AND ${column} = ${id}::uuid AND version = ${expectedVersion} RETURNING ${column} AS target, body, version, updated_at`;
    const row = (await statement.execute(this.#db)).rows[0];
    if (row === undefined) throw noteChanged();
    return toState(row);
  }
}

/** `unaccent` and `ILIKE` over the note of the row; `organization` and `id` are the columns of the outer row. */
export const noteMatches = (target: Target, organization: string, id: string, pattern: string) =>
  sql<boolean>`EXISTS (SELECT 1 FROM record_note n WHERE n.organization_id = ${sql.ref(organization)} AND n.${sql.ref(target)} = ${sql.ref(id)} AND unaccent(n.body) ILIKE unaccent(${pattern}))`;
