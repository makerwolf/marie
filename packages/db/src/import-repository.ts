import {
  LedgerError,
  type ExternalReference,
  type ImportRepository,
  type ImportRun,
  type NewExternalReference,
} from '@marie/ledger';
import { sql, type Kysely, type Selectable } from 'kysely';
import type { Database, ExternalReferenceTable, ImportRunTable } from './schema.js';

type RunRow = Selectable<ImportRunTable>;
type ReferenceRow = Selectable<ExternalReferenceTable>;

interface PgError extends Error {
  code?: string;
  constraint?: string;
}

function toRun(row: RunRow): ImportRun {
  return {
    id: row.id,
    sourceSystem: row.source_system,
    cutoverDate: row.cutover_date,
    status: row.status,
    startedAt: row.started_at.toISOString(),
    startedBy: { type: row.started_by_actor_type, id: row.started_by_actor_id },
    finishedAt: row.finished_at === null ? null : row.finished_at.toISOString(),
    counts: (row.counts ?? {}) as Record<string, unknown>,
    manifestSha256: row.manifest_sha256,
    closedThroughYear: row.closed_through_year,
  };
}

function toReference(row: ReferenceRow): ExternalReference {
  return {
    id: row.id,
    sourceSystem: row.source_system,
    sourceKind: row.source_kind,
    sourceId: row.source_id,
    sourceNumber: row.source_number,
    sourceFingerprint: row.source_fingerprint,
    targetType: row.target_type,
    targetId: row.target_id,
  };
}

/**
 * Import runs and external references inside one transaction. The tenant comes from the transaction's
 * `app.organization_id`; `organizationId` is only what the rows are stamped with (row-level security rejects any
 * other value). The uniqueness of references is the database's: a second reference for the same source record, or for
 * the same MARIE record, is refused by the unique indexes of 0008_import.sql.
 */
export class PgImportRepository implements ImportRepository {
  readonly #db: Kysely<Database>;
  readonly #organizationId: string;

  constructor(db: Kysely<Database>, organizationId: string) {
    this.#db = db;
    this.#organizationId = organizationId;
  }

  async startRun(input: { sourceSystem: string; cutoverDate: string; manifestSha256?: string | undefined; closedThroughYear?: number | null | undefined }): Promise<ImportRun> {
    await this.#db
      .updateTable('import_run')
      .set({ status: 'abandoned', finished_at: sql<Date>`now()` })
      .where('source_system', '=', input.sourceSystem)
      .where('status', '=', 'running')
      .execute();
    const row = await this.#db
      .insertInto('import_run')
      .values({ organization_id: this.#organizationId, source_system: input.sourceSystem, cutover_date: input.cutoverDate, counts: '{}', manifest_sha256: input.manifestSha256 ?? null, closed_through_year: input.closedThroughYear ?? null })
      .returningAll()
      .executeTakeFirstOrThrow();
    return toRun(row);
  }

  async finishRun(id: string, input: { status: 'completed' | 'failed'; counts: Readonly<Record<string, unknown>> }): Promise<ImportRun> {
    const existing = await this.#db.selectFrom('import_run').select('status').where('id', '=', id).forUpdate().executeTakeFirst();
    if (existing === undefined) throw new LedgerError('unknown_import_run', `No import run ${id}.`);
    if (existing.status !== 'running') throw new LedgerError('import_conflict', 'A finished import run cannot be changed.');
    const row = await this.#db
      .updateTable('import_run')
      .set({ status: input.status, counts: JSON.stringify(input.counts), finished_at: sql<Date>`now()` })
      .where('id', '=', id)
      .returningAll()
      .executeTakeFirstOrThrow();
    return toRun(row);
  }

  async listRuns(filter: { sourceSystem?: string | undefined; limit: number }): Promise<readonly ImportRun[]> {
    let query = this.#db.selectFrom('import_run').selectAll().orderBy('id', 'desc').limit(filter.limit);
    if (filter.sourceSystem !== undefined) query = query.where('source_system', '=', filter.sourceSystem);
    return (await query.execute()).map(toRun);
  }

  async findReference(ref: { sourceSystem: string; sourceKind: string; sourceId: string }): Promise<ExternalReference | undefined> {
    const row = await this.#db
      .selectFrom('external_reference')
      .selectAll()
      .where('source_system', '=', ref.sourceSystem)
      .where('source_kind', '=', ref.sourceKind)
      .where('source_id', '=', ref.sourceId)
      .executeTakeFirst();
    return row === undefined ? undefined : toReference(row);
  }

  async findReferenceByTarget(target: { targetType: ExternalReference['targetType']; targetId: string }): Promise<ExternalReference | undefined> {
    const row = await this.#db.selectFrom('external_reference').selectAll().where('target_type', '=', target.targetType).where('target_id', '=', target.targetId).executeTakeFirst();
    return row === undefined ? undefined : toReference(row);
  }

  async addReference(input: NewExternalReference): Promise<ExternalReference> {
    try {
      const row = await this.#db
        .insertInto('external_reference')
        .values({
          organization_id: this.#organizationId,
          source_system: input.sourceSystem,
          source_kind: input.sourceKind,
          source_id: input.sourceId,
          source_number: input.sourceNumber ?? null,
          source_fingerprint: input.sourceFingerprint ?? null,
          target_type: input.targetType,
          target_id: input.targetId,
          import_run_id: input.importRunId ?? null,
        })
        .returningAll()
        .executeTakeFirstOrThrow();
      return toReference(row);
    } catch (error) {
      const pgError = error as PgError;
      if (pgError.code === '23505') {
        throw new LedgerError('import_conflict', 'This source record, or the record made from it, has an external reference already.');
      }
      if (pgError.code === '23503') throw new LedgerError('unknown_import_run', 'The import run does not exist.');
      throw error;
    }
  }

  async listReferences(filter: { sourceSystem: string; sourceKind?: string | undefined; afterId?: string | undefined; limit: number }): Promise<readonly ExternalReference[]> {
    let query = this.#db.selectFrom('external_reference').selectAll().where('source_system', '=', filter.sourceSystem).orderBy('id').limit(filter.limit);
    if (filter.sourceKind !== undefined) query = query.where('source_kind', '=', filter.sourceKind);
    if (filter.afterId !== undefined) query = query.where('id', '>', filter.afterId);
    return (await query.execute()).map(toReference);
  }
}
