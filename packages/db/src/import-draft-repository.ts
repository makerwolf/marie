import {
  LedgerError,
  type ImportDecisionKey,
  type ImportDraft,
  type ImportDraftPatch,
  type ImportDraftRepository,
  type NewImportDecision,
  type StoredImportDecision,
} from '@marie/ledger';
import { sql, type Kysely, type Selectable } from 'kysely';
import type { Database, ImportDecisionTable, ImportDraftTable } from './schema.js';

type DraftRow = Selectable<ImportDraftTable>;
type DecisionRow = Selectable<ImportDecisionTable>;

/** Rows per statement: thousands of decisions are a handful of statements, never one per row. */
const CHUNK = 2000;

function toDraft(row: DraftRow): ImportDraft {
  return {
    id: row.id,
    sourceSystem: row.source_system,
    exportName: row.export_name,
    manifestSha256: row.manifest_sha256,
    cutoverDate: row.cutover_date,
    closedThroughYear: row.closed_through_year,
    closedThroughChosen: row.closed_through_chosen,
    assumeBaseCurrency: row.assume_base_currency,
    foreignCurrencyOpenYears: row.foreign_currency_open_years,
    bankMapping: row.bank_mapping ?? null,
    accountMapping: row.account_mapping ?? null,
    invoiceMapping: row.invoice_mapping ?? null,
    version: row.version,
    updatedAt: row.updated_at.toISOString(),
  };
}

function toDecision(row: DecisionRow): StoredImportDecision {
  return {
    sourceKind: row.source_kind,
    sourceId: row.source_id,
    reason: row.reason,
    choice: row.choice,
    decidedBy: { type: row.decided_by_actor_type, id: row.decided_by_actor_id },
    decidedAt: row.decided_at.toISOString(),
  };
}

const json = (value: unknown): string | null => (value === null || value === undefined ? null : JSON.stringify(value));

/** The columns a patch writes: only the fields that are present (`undefined` leaves a field alone, `null` clears it). */
interface PatchColumns {
  export_name?: string | null;
  manifest_sha256?: string | null;
  cutover_date?: string | null;
  closed_through_year?: number | null;
  closed_through_chosen?: boolean;
  assume_base_currency?: boolean;
  foreign_currency_open_years?: 'as_booked' | 'marie' | null;
  bank_mapping?: string | null;
  account_mapping?: string | null;
  invoice_mapping?: string | null;
}

function patchColumns(patch: ImportDraftPatch): PatchColumns {
  const columns: PatchColumns = {};
  if (patch.exportName !== undefined) columns.export_name = patch.exportName;
  if (patch.manifestSha256 !== undefined) columns.manifest_sha256 = patch.manifestSha256;
  if (patch.cutoverDate !== undefined) columns.cutover_date = patch.cutoverDate;
  if (patch.closedThroughYear !== undefined) columns.closed_through_year = patch.closedThroughYear;
  if (patch.closedThroughChosen !== undefined) columns.closed_through_chosen = patch.closedThroughChosen;
  if (patch.assumeBaseCurrency !== undefined) columns.assume_base_currency = patch.assumeBaseCurrency;
  if (patch.foreignCurrencyOpenYears !== undefined) columns.foreign_currency_open_years = patch.foreignCurrencyOpenYears;
  if (patch.bankMapping !== undefined) columns.bank_mapping = json(patch.bankMapping);
  if (patch.accountMapping !== undefined) columns.account_mapping = json(patch.accountMapping);
  if (patch.invoiceMapping !== undefined) columns.invoice_mapping = json(patch.invoiceMapping);
  return columns;
}

/**
 * The import draft and its decisions inside one transaction (0031_import_draft.sql). The tenant comes from the transaction's
 * `app.organization_id`; `organizationId` is only what the rows are stamped with.
 */
export class PgImportDraftRepository implements ImportDraftRepository {
  readonly #db: Kysely<Database>;
  readonly #organizationId: string;

  constructor(db: Kysely<Database>, organizationId: string) {
    this.#db = db;
    this.#organizationId = organizationId;
  }

  async find(sourceSystem: string): Promise<ImportDraft | undefined> {
    const row = await this.#db.selectFrom('import_draft').selectAll().where('source_system', '=', sourceSystem).executeTakeFirst();
    return row === undefined ? undefined : toDraft(row);
  }

  async save(sourceSystem: string, patch: ImportDraftPatch): Promise<ImportDraft> {
    const columns = patchColumns(patch);
    const row = await this.#db
        .insertInto('import_draft')
        .values({ organization_id: this.#organizationId, source_system: sourceSystem, ...columns })
        .onConflict((conflict) =>
          conflict.columns(['organization_id', 'source_system']).doUpdateSet({
            ...columns,
            version: sql<number>`import_draft.version + 1`,
            updated_at: sql<Date>`now()`,
            updated_by_actor_type: sql<string>`app_actor_type()`,
            updated_by_actor_id: sql<string>`app_actor_id()`,
          }),
        )
        .returningAll()
        .executeTakeFirstOrThrow();
    return toDraft(row);
  }

  async listDecisions(draftId: string): Promise<readonly StoredImportDecision[]> {
    const rows = await this.#db
      .selectFrom('import_decision')
      .selectAll()
      .where('draft_id', '=', draftId)
      .orderBy('source_kind')
      .orderBy('source_id')
      .execute();
    return rows.map(toDecision);
  }

  async putDecisions(draftId: string, decisions: readonly NewImportDecision[]): Promise<void> {
    await this.#assertDraft(draftId);
    // the last one wins when a document appears twice (one statement cannot change a row twice)
    const byKey = new Map<string, NewImportDecision>();
    for (const decision of decisions) byKey.set(`${decision.sourceKind}\u0000${decision.sourceId}`, decision);
    const unique = [...byKey.values()];
    for (let start = 0; start < unique.length; start += CHUNK) {
      const chunk = unique.slice(start, start + CHUNK);
      await sql`
          INSERT INTO import_decision (organization_id, draft_id, source_kind, source_id, reason, choice)
          SELECT ${this.#organizationId}::uuid, ${draftId}::uuid, d.source_kind, d.source_id, d.reason, d.choice
          FROM unnest(${chunk.map((d) => d.sourceKind)}::text[], ${chunk.map((d) => d.sourceId)}::text[], ${chunk.map((d) => d.reason)}::text[], ${chunk.map((d) => d.choice)}::text[])
            AS d(source_kind, source_id, reason, choice)
          ON CONFLICT (organization_id, draft_id, source_kind, source_id) DO UPDATE SET
            reason = EXCLUDED.reason,
            choice = EXCLUDED.choice,
            decided_by_actor_type = app_actor_type(),
            decided_by_actor_id = app_actor_id(),
            decided_at = now()`.execute(this.#db);
    }
    await this.#bump(draftId);
  }

  async removeDecisions(draftId: string, keys: readonly ImportDecisionKey[]): Promise<void> {
    await this.#assertDraft(draftId);
    for (let start = 0; start < keys.length; start += CHUNK) {
      const chunk = keys.slice(start, start + CHUNK);
      await sql`
        DELETE FROM import_decision AS x
        USING unnest(${chunk.map((k) => k.sourceKind)}::text[], ${chunk.map((k) => k.sourceId)}::text[]) AS k(source_kind, source_id)
        WHERE x.draft_id = ${draftId}::uuid AND x.source_kind = k.source_kind AND x.source_id = k.source_id`.execute(this.#db);
    }
    await this.#bump(draftId);
  }

  async #assertDraft(draftId: string): Promise<void> {
    const found = await this.#db.selectFrom('import_draft').select('id').where('id', '=', draftId).forUpdate().executeTakeFirst();
    if (found === undefined) throw new LedgerError('unknown_import_draft', `No import draft ${draftId}.`);
  }

  async #bump(draftId: string): Promise<void> {
    await this.#db
      .updateTable('import_draft')
      .set({
        version: sql<number>`version + 1`,
        updated_at: sql<Date>`now()`,
        updated_by_actor_type: sql<string>`app_actor_type()`,
        updated_by_actor_id: sql<string>`app_actor_id()`,
      })
      .where('id', '=', draftId)
      .execute();
  }
}
