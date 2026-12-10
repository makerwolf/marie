import {
  LedgerError,
  type Filing,
  type FilingActor,
  type FilingContribution,
  type FilingDetail,
  type FilingDiagnostics,
  type FilingFilter,
  type FilingLineData,
  type FilingRepository,
  type FilingSummaryItem,
  type NewExternalFiling,
  type NewFiling,
} from '@marie/ledger';
import { sql, type Kysely, type Selectable, type Updateable } from 'kysely';
import { translateDbError } from './errors.js';
import type { Database, FilingTable } from './schema.js';

type FilingRow = Selectable<FilingTable>;

function toFiling(row: FilingRow): Filing {
  return {
    id: row.id,
    formKey: row.form_key,
    formVersion: row.form_version,
    periodKind: row.period_kind,
    periodStart: row.period_start,
    periodEnd: row.period_end,
    status: row.status,
    origin: row.origin,
    preparedAt: row.prepared_at.toISOString(),
    preparedBy: { type: row.prepared_by_actor_type, id: row.prepared_by_actor_id },
    submittedOn: row.submitted_on,
    markedSubmittedAt: row.marked_submitted_at === null ? null : row.marked_submitted_at.toISOString(),
    markedSubmittedBy:
      row.marked_submitted_by_actor_type === null || row.marked_submitted_by_actor_id === null
        ? null
        : { type: row.marked_submitted_by_actor_type, id: row.marked_submitted_by_actor_id },
    submissionReference: row.submission_reference,
    supersededAt: row.superseded_at === null ? null : row.superseded_at.toISOString(),
    discardedAt: row.discarded_at === null ? null : row.discarded_at.toISOString(),
    correctsFilingId: row.corrects_filing_id,
    note: row.external_note,
    withdrawnReason: row.withdrawn_reason,
    parameters: (row.diagnostics as FilingDiagnostics | null)?.parameters ?? {},
  };
}

const CHUNK = 500;

/**
 * Filings inside one transaction. The tenant comes from the transaction's
 * `app.organization_id`; `organizationId` is only what the rows are stamped
 * with. The drill-down of a stored line (entry number, description, account)
 * is read from the posted journal, which never changes, so only the link
 * (journal line, side, amount type, amount) is stored.
 */
export class PgFilingRepository implements FilingRepository {
  readonly #db: Kysely<Database>;
  readonly #organizationId: string;

  constructor(db: Kysely<Database>, organizationId: string) {
    this.#db = db;
    this.#organizationId = organizationId;
  }

  async lockLedger(): Promise<void> {
    await sql`SELECT ledger_lock()`.execute(this.#db);
  }

  async create(input: NewFiling): Promise<FilingDetail> {
    try {
      const filing = await this.#db
        .insertInto('filing')
        .values({
          organization_id: this.#organizationId,
          form_key: input.formKey,
          form_version: input.formVersion,
          period_kind: input.periodKind,
          period_start: input.periodStart,
          period_end: input.periodEnd,
          prepared_by_actor_type: input.actor.type,
          prepared_by_actor_id: input.actor.id,
          submitted_on: null,
          marked_submitted_by_actor_type: null,
          marked_submitted_by_actor_id: null,
          submission_reference: null,
          corrects_filing_id: input.correctsFilingId,
          summary: JSON.stringify(input.summary),
          diagnostics: JSON.stringify(input.diagnostics),
        })
        .returningAll()
        .executeTakeFirstOrThrow();

      const lineRows = await this.#db
        .insertInto('filing_line')
        .values(
          input.lines.map((line, index) => ({
            organization_id: this.#organizationId,
            filing_id: filing.id,
            position: index + 1,
            line_key: line.lineKey,
            label: line.label ?? null,
            amount: line.amount,
            origin: line.origin,
          })),
        )
        .returning(['id', 'line_key'])
        .execute();
      const lineIds = new Map(lineRows.map((row) => [row.line_key, row.id]));
      const sources = input.lines.flatMap((line) =>
        line.contributions.map((contribution, index) => ({
          organization_id: this.#organizationId,
          filing_line_id: lineIds.get(line.lineKey) as string,
          ordinal: index + 1,
          journal_line_id: contribution.journalLineId,
          side: contribution.side,
          amount_type: contribution.amountType,
          amount: contribution.amount,
        })),
      );
      for (let start = 0; start < sources.length; start += CHUNK) {
        await this.#db.insertInto('filing_line_source').values(sources.slice(start, start + CHUNK)).execute();
      }
      return { ...toFiling(filing), lines: input.lines, summary: input.summary, diagnostics: input.diagnostics };
    } catch (error) {
      throw translateDbError(error);
    }
  }

  async createExternal(input: NewExternalFiling): Promise<Filing> {
    try {
      const row = await this.#db
        .insertInto('filing')
        .values({
          organization_id: this.#organizationId,
          origin: 'external',
          status: 'submitted',
          form_key: input.formKey,
          form_version: input.formVersion,
          period_kind: input.periodKind,
          period_start: input.periodStart,
          period_end: input.periodEnd,
          prepared_by_actor_type: input.actor.type,
          prepared_by_actor_id: input.actor.id,
          submitted_on: input.submittedOn,
          marked_submitted_by_actor_type: input.actor.type,
          marked_submitted_by_actor_id: input.actor.id,
          submission_reference: input.reference ?? null,
          external_note: input.note ?? null,
          corrects_filing_id: null,
          summary: '[]',
          diagnostics: JSON.stringify({ problems: [], warnings: [] }),
        })
        .returningAll()
        .executeTakeFirstOrThrow();
      return toFiling(row);
    } catch (error) {
      throw translateDbError(error);
    }
  }

  async get(id: string, options: { readonly forUpdate?: boolean } = {}): Promise<FilingDetail | undefined> {
    let query = this.#db.selectFrom('filing').selectAll().where('id', '=', id);
    if (options.forUpdate === true) query = query.forUpdate();
    const row = await query.executeTakeFirst();
    if (row === undefined) return undefined;

    const lines = await this.#db.selectFrom('filing_line').selectAll().where('filing_id', '=', id).orderBy('position').execute();
    const sources = await this.#db
      .selectFrom('filing_line_source as s')
      .innerJoin('filing_line as fl', 'fl.id', 's.filing_line_id')
      .innerJoin('journal_line as jl', 'jl.id', 's.journal_line_id')
      .innerJoin('journal_entry as e', 'e.id', 'jl.entry_id')
      .innerJoin('account as a', 'a.id', 'jl.account_id')
      .select([
        's.filing_line_id',
        's.ordinal',
        's.journal_line_id',
        's.side',
        's.amount_type',
        's.amount',
        'jl.entry_id',
        'jl.position',
        'jl.account_id',
        'jl.tax_code',
        'jl.tax_point_date',
        'e.sequence_no',
        'e.entry_date',
        'e.description as entry_description',
        'a.key as account_key',
      ])
      .where('fl.filing_id', '=', id)
      .orderBy('s.filing_line_id')
      .orderBy('s.ordinal')
      .execute();

    const byLine = new Map<string, FilingContribution[]>();
    for (const source of sources) {
      const list = byLine.get(source.filing_line_id) ?? [];
      list.push({
        entryId: source.entry_id,
        sequenceNo: source.sequence_no ?? 0,
        entryDate: source.entry_date,
        entryDescription: source.entry_description,
        journalLineId: source.journal_line_id,
        position: source.position,
        accountId: source.account_id,
        accountKey: source.account_key,
        taxCode: source.tax_code ?? '',
        // A line without a tax point is a problem the computation refuses to store; the entry date stands in.
        taxPointDate: source.tax_point_date ?? source.entry_date,
        side: source.side,
        amountType: source.amount_type,
        amount: source.amount,
      });
      byLine.set(source.filing_line_id, list);
    }
    const lineData: FilingLineData[] = lines.map((line) => ({
      lineKey: line.line_key,
      ...(line.label !== null && { label: line.label }),
      amount: line.amount,
      origin: line.origin,
      contributions: byLine.get(line.id) ?? [],
    }));
    // Sorted by line key, like a computation.
    lineData.sort((a, b) => (a.lineKey < b.lineKey ? -1 : a.lineKey > b.lineKey ? 1 : 0));
    return {
      ...toFiling(row),
      lines: lineData,
      summary: row.summary as FilingSummaryItem[],
      diagnostics: row.diagnostics as FilingDiagnostics,
    };
  }

  async list(filter: FilingFilter): Promise<readonly Filing[]> {
    let query = this.#db.selectFrom('filing').selectAll().orderBy('id').limit(filter.limit);
    if (filter.status !== undefined) query = query.where('status', '=', filter.status);
    if (filter.formKey !== undefined) query = query.where('form_key', '=', filter.formKey);
    if (filter.from !== undefined) query = query.where('period_end', '>=', filter.from);
    if (filter.to !== undefined) query = query.where('period_start', '<=', filter.to);
    if (filter.afterId !== undefined) query = query.where('id', '>', filter.afterId);
    return (await query.execute()).map(toFiling);
  }

  async overlapping(formKey: string, from: string, to: string): Promise<readonly Filing[]> {
    const rows = await this.#db
      .selectFrom('filing')
      .selectAll()
      .where('form_key', '=', formKey)
      .where('period_start', '<=', to)
      .where('period_end', '>=', from)
      .orderBy('prepared_at')
      .orderBy('id')
      .execute();
    return rows.map(toFiling);
  }

  async discard(id: string): Promise<Filing> {
    return this.#transition(id, 'prepared', { status: 'discarded' });
  }

  async markSubmitted(id: string, input: { submittedOn: string; reference?: string | undefined; actor: FilingActor }): Promise<Filing> {
    return this.#transition(id, 'prepared', {
      status: 'submitted',
      submitted_on: input.submittedOn,
      submission_reference: input.reference ?? null,
      marked_submitted_by_actor_type: input.actor.type,
      marked_submitted_by_actor_id: input.actor.id,
    });
  }

  async supersede(id: string): Promise<Filing> {
    return this.#transition(id, 'submitted', { status: 'superseded' });
  }

  async withdrawExternal(id: string, reason: string): Promise<Filing> {
    try {
      const row = await this.#db
        .updateTable('filing')
        .set({ status: 'discarded', withdrawn_reason: reason })
        .where('id', '=', id)
        .where('status', '=', 'submitted')
        .where('origin', '=', 'external')
        .returningAll()
        .executeTakeFirst();
      if (row !== undefined) return toFiling(row);
    } catch (error) {
      throw translateDbError(error);
    }
    const existing = await this.#db.selectFrom('filing').select(['status', 'origin']).where('id', '=', id).executeTakeFirst();
    if (existing === undefined) throw new LedgerError('not_found', `No filing ${id}.`);
    throw new LedgerError('filing_wrong_status', `The filing is ${existing.origin === 'external' ? existing.status : 'one of MARIE'}, not a submitted record of a period filed in another system.`);
  }

  async #transition(id: string, from: FilingRow['status'], set: Updateable<FilingTable>): Promise<Filing> {
    try {
      const row = await this.#db.updateTable('filing').set(set).where('id', '=', id).where('status', '=', from).returningAll().executeTakeFirst();
      if (row !== undefined) return toFiling(row);
    } catch (error) {
      throw translateDbError(error);
    }
    const existing = await this.#db.selectFrom('filing').select('status').where('id', '=', id).executeTakeFirst();
    if (existing === undefined) throw new LedgerError('not_found', `No filing ${id}.`);
    throw new LedgerError('filing_wrong_status', `The filing is ${existing.status}, not ${from}.`);
  }
}
