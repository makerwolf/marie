import {
  calculationChanged, type CalculationConsent, type CalculationFields, type CalculationKind, type CalculationLine, type CalculationQuestion, type CalculationRecord, type CalculationRepository, type CalculationRun,
  type CalculationRunEnd, type CalculationRunStart, type CalculationSettingFields, type CalculationSettingRecord, type RemovedLine,
} from '@marie/invoicing';
import { sql, type Kysely, type Selectable } from 'kysely';
import type { CalculationRunTable, CalculationSettingTable, CalculationTable, Database } from './schema.js';

const settingOf = (row: Selectable<CalculationSettingTable>): CalculationSettingRecord => ({
  state: row.state,
  provider: row.provider,
  url: row.url,
  trustedNetwork: row.trusted_network,
  model: row.model,
  reasoningEffort: row.reasoning_effort,
  send: row.send as CalculationKind[],
  sendHost: row.send_host,
  consent: row.consent === null || row.consent_at === null || row.consent_by === null ? null : { ...(row.consent as CalculationConsent), givenAt: row.consent_at.toISOString(), givenBy: row.consent_by },
  surchargeBp: row.surcharge_bp,
  reserveBp: row.reserve_bp,
  rules: row.rules,
});

const recordOf = (row: Selectable<CalculationTable>): CalculationRecord => ({
  id: row.id,
  title: row.title,
  text: row.told,
  version: row.version,
  lines: row.lines as CalculationLine[],
  removed: row.removed as RemovedLine[],
  leftOut: row.left_out,
  questions: row.questions as CalculationQuestion[],
  toldTotal: row.told_total,
  surchargeBp: row.surcharge_bp,
  reserveBp: row.reserve_bp,
  estimateId: row.estimate_id,
  createdAt: row.created_at.toISOString(),
  updatedAt: row.updated_at.toISOString(),
});

const runOf = (row: Selectable<CalculationRunTable>): CalculationRun => ({
  id: row.id,
  calculationId: row.calculation_id,
  state: row.state,
  requestedBy: row.requested_by,
  starts: row.starts,
  failure: row.failure,
  provider: row.provider,
  host: row.host,
  model: row.model,
  promptVersion: row.prompt_version,
  sent: row.sent as CalculationKind[],
  itemsSent: row.items_sent,
  itemsTotal: row.items_total,
  tokensIn: row.tokens_in,
  tokensOut: row.tokens_out,
  durationMs: row.duration_ms,
  createdAt: row.created_at.toISOString(),
  finishedAt: row.finished_at?.toISOString() ?? null,
});

/** The calculator's setting, calculations and runs inside one transaction (migration 0130). Row-level security scopes every query to the tenant. */
export class PgCalculationRepository implements CalculationRepository {
  readonly #db: Kysely<Database>;
  readonly #org: string;

  constructor(db: Kysely<Database>, organizationId: string) {
    this.#db = db;
    this.#org = organizationId;
  }

  async setting(): Promise<CalculationSettingRecord | undefined> {
    const row = await this.#db.selectFrom('calculation_setting').selectAll().where('organization_id', '=', this.#org).executeTakeFirst();
    return row === undefined ? undefined : settingOf(row);
  }

  async saveSetting(fields: CalculationSettingFields): Promise<CalculationSettingRecord> {
    const values = {
      state: fields.state,
      provider: fields.provider,
      url: fields.url,
      trusted_network: fields.trustedNetwork,
      model: fields.model,
      reasoning_effort: fields.reasoningEffort,
      send: [...fields.send],
      send_host: fields.sendHost,
      surcharge_bp: fields.surchargeBp,
      reserve_bp: fields.reserveBp,
      rules: [...fields.rules],
    };
    return settingOf(
      await this.#db
        .insertInto('calculation_setting')
        .values({ organization_id: this.#org, ...values })
        .onConflict((conflict) => conflict.column('organization_id').doUpdateSet(values))
        .returningAll()
        .executeTakeFirstOrThrow(),
    );
  }

  async saveConsent(consent: CalculationConsent | null): Promise<CalculationSettingRecord> {
    const values = consent === null ? { consent: null, consent_at: null, consent_by: null } : { consent: JSON.stringify(consent), consent_at: sql<Date>`now()`, consent_by: sql<string>`app_actor_id()` };
    return settingOf(
      await this.#db
        .insertInto('calculation_setting')
        .values({ organization_id: this.#org, state: 'off', ...values })
        .onConflict((conflict) => conflict.column('organization_id').doUpdateSet(values))
        .returningAll()
        .executeTakeFirstOrThrow(),
    );
  }

  async create(fields: Pick<CalculationFields, 'title' | 'text' | 'surchargeBp' | 'reserveBp'>): Promise<CalculationRecord> {
    const values = { organization_id: this.#org, title: fields.title, told: fields.text, surcharge_bp: fields.surchargeBp, reserve_bp: fields.reserveBp };
    return recordOf(await this.#db.insertInto('calculation').values(values).returningAll().executeTakeFirstOrThrow());
  }

  async get(id: string, lock = false): Promise<CalculationRecord | undefined> {
    const query = this.#db.selectFrom('calculation').selectAll().where('organization_id', '=', this.#org).where('id', '=', id);
    const row = await (lock ? query.forUpdate() : query).executeTakeFirst();
    return row === undefined ? undefined : recordOf(row);
  }

  async list(filter: { readonly search?: string | undefined; readonly limit: number; readonly afterId?: string | undefined }): Promise<readonly CalculationRecord[]> {
    let query = this.#db.selectFrom('calculation').selectAll().where('organization_id', '=', this.#org);
    // Ids are UUIDv7: their order is that of creation.
    if (filter.afterId !== undefined) query = query.where('id', '<', filter.afterId);
    if (filter.search !== undefined) {
      const pattern = `%${filter.search.replace(/[\\%_]/gu, '\\$&')}%`;
      query = query.where((is) => is.or([is('title', 'ilike', pattern), is('told', 'ilike', pattern)]));
    }
    return (await query.orderBy('id', 'desc').limit(filter.limit).execute()).map(recordOf);
  }

  async save(id: string, expectedVersion: number, fields: Partial<CalculationFields>): Promise<CalculationRecord> {
    const row = await this.#db
      .updateTable('calculation')
      .set({
        ...(fields.title !== undefined && { title: fields.title }),
        ...(fields.text !== undefined && { told: fields.text }),
        ...(fields.lines !== undefined && { lines: JSON.stringify(fields.lines) }),
        ...(fields.removed !== undefined && { removed: JSON.stringify(fields.removed) }),
        ...(fields.leftOut !== undefined && { left_out: [...fields.leftOut] }),
        ...(fields.questions !== undefined && { questions: JSON.stringify(fields.questions) }),
        ...(fields.toldTotal !== undefined && { told_total: fields.toldTotal }),
        ...(fields.surchargeBp !== undefined && { surcharge_bp: fields.surchargeBp }),
        ...(fields.reserveBp !== undefined && { reserve_bp: fields.reserveBp }),
        ...(fields.estimateId !== undefined && { estimate_id: fields.estimateId }),
        version: expectedVersion + 1,
        updated_at: sql<Date>`now()`,
      })
      .where('organization_id', '=', this.#org)
      .where('id', '=', id)
      .where('version', '=', expectedVersion)
      .returningAll()
      .executeTakeFirst();
    if (row === undefined) throw calculationChanged();
    return recordOf(row);
  }

  async delete(id: string): Promise<void> {
    await this.#db.deleteFrom('calculation').where('organization_id', '=', this.#org).where('id', '=', id).execute();
  }

  async addRun(calculationId: string, requestedBy: string): Promise<CalculationRun> {
    return runOf(await this.#db.insertInto('calculation_run').values({ organization_id: this.#org, calculation_id: calculationId, requested_by: requestedBy }).returningAll().executeTakeFirstOrThrow());
  }

  async getRun(id: string, lock = false): Promise<CalculationRun | undefined> {
    const query = this.#db.selectFrom('calculation_run').selectAll().where('organization_id', '=', this.#org).where('id', '=', id);
    const row = await (lock ? query.forUpdate() : query).executeTakeFirst();
    return row === undefined ? undefined : runOf(row);
  }

  async latestRuns(calculationIds: readonly string[]): Promise<ReadonlyMap<string, CalculationRun>> {
    if (calculationIds.length === 0) return new Map();
    const rows = await this.#db
      .selectFrom('calculation_run')
      .selectAll()
      .distinctOn('calculation_id')
      .where('organization_id', '=', this.#org)
      .where('calculation_id', 'in', [...calculationIds])
      .orderBy('calculation_id')
      .orderBy('id', 'desc')
      .execute();
    return new Map(rows.map((row) => [row.calculation_id as string, runOf(row)]));
  }

  async beginRun(id: string, start: CalculationRunStart): Promise<void> {
    await this.#db
      .updateTable('calculation_run')
      .set((is) => ({
        state: 'working',
        starts: is('starts', '+', 1),
        provider: start.provider,
        host: start.host,
        model: start.model,
        prompt_version: start.promptVersion,
        sent: [...start.sent],
        items_sent: start.itemsSent,
        items_total: start.itemsTotal,
      }))
      .where('organization_id', '=', this.#org)
      .where('id', '=', id)
      .execute();
  }

  async endRun(id: string, end: CalculationRunEnd): Promise<void> {
    await this.#db
      .updateTable('calculation_run')
      .set({ state: end.failure === null ? 'done' : 'failed', failure: end.failure, tokens_in: end.tokensIn, tokens_out: end.tokensOut, duration_ms: end.durationMs, finished_at: sql<Date>`now()` })
      .where('organization_id', '=', this.#org)
      .where('id', '=', id)
      .execute();
  }

  async usageSince(from: Date): Promise<{ readonly runs: number; readonly tokensIn: number; readonly tokensOut: number }> {
    const row = await this.#db
      .selectFrom('calculation_run')
      .select((is) => [is.fn.countAll<string>().as('runs'), is.fn.sum<string | null>('tokens_in').as('tokens_in'), is.fn.sum<string | null>('tokens_out').as('tokens_out')])
      .where('organization_id', '=', this.#org)
      .where('created_at', '>=', from)
      .where('starts', '>', 0)
      .executeTakeFirstOrThrow();
    return { runs: Number(row.runs), tokensIn: Number(row.tokens_in ?? 0), tokensOut: Number(row.tokens_out ?? 0) };
  }
}

/** The questions that wait for a model, over all organizations (`calculation_open_runs`, migration 0130): ids only. */
export async function listOpenCalculationRuns(db: Kysely<Database>): Promise<readonly { readonly organizationId: string; readonly runId: string; readonly requestedBy: string }[]> {
  const rows = (await sql<{ organization_id: string; run_id: string; requested_by: string }>`SELECT * FROM calculation_open_runs()`.execute(db)).rows;
  return rows.map((row) => ({ organizationId: row.organization_id, runId: row.run_id, requestedBy: row.requested_by }));
}
