import type { AccountAssignment, AccountUse, AdvisorChart, AdvisorChartAccount, BookingFileRun, BookingFileStore } from '@marie/core';
import { sql, type Kysely } from 'kysely';
import { translateDbError } from './errors.js';
import type { Database } from './schema.js';

/** The advisor's chart, the assignments and the downloads of booking files (ADR-0080) inside one transaction. Row-level security scopes every query to the tenant. */
export class PgBookingFileRepository implements BookingFileStore {
  readonly #db: Kysely<Database>;
  readonly #org: string;

  constructor(db: Kysely<Database>, organizationId: string) {
    this.#db = db;
    this.#org = organizationId;
  }

  async chart(): Promise<AdvisorChart | undefined> {
    const row = (
      await sql<{ program: string; file_name: string | null; uploaded_at: Date; uploaded_by: string | null; accounts: number }>`
        SELECT c.program, c.file_name, c.uploaded_at, u.display_name AS uploaded_by,
               (SELECT count(*)::int FROM advisor_chart_account a WHERE a.organization_id = c.organization_id) AS accounts
        FROM advisor_chart c LEFT JOIN app_user u ON c.uploaded_by_actor_type = 'user' AND u.id::text = c.uploaded_by_actor_id
        WHERE c.organization_id = ${this.#org}`.execute(this.#db)
    ).rows[0];
    return row === undefined ? undefined : { program: row.program, fileName: row.file_name, uploadedAt: row.uploaded_at.toISOString(), uploadedBy: row.uploaded_by, accountCount: row.accounts };
  }

  async chartAccounts(): Promise<readonly AdvisorChartAccount[]> {
    return this.#db.selectFrom('advisor_chart_account').select(['number', 'name']).where('organization_id', '=', this.#org).orderBy('number').execute();
  }

  /** Both writers delete and insert: two of them at once would each insert what the other has not committed yet. */
  async #oneAtATime(): Promise<void> {
    await sql`SELECT pg_advisory_xact_lock(hashtextextended(${`booking-file:${this.#org}`}, 0))`.execute(this.#db);
  }

  async replaceChart(chart: { readonly program: string; readonly fileName: string | null; readonly accounts: readonly AdvisorChartAccount[] }): Promise<void> {
    try {
      await this.#oneAtATime();
      // The accounts of the old chart go with it (ON DELETE CASCADE).
      await this.#db.deleteFrom('advisor_chart').where('organization_id', '=', this.#org).execute();
      await this.#db.insertInto('advisor_chart').values({ organization_id: this.#org, program: chart.program, file_name: chart.fileName }).execute();
      for (let start = 0; start < chart.accounts.length; start += 1000) {
        await this.#db
          .insertInto('advisor_chart_account')
          .values(chart.accounts.slice(start, start + 1000).map(({ number, name }) => ({ organization_id: this.#org, number, name })))
          .execute();
      }
    } catch (error) {
      throw translateDbError(error);
    }
  }

  async assignments(): Promise<readonly AccountAssignment[]> {
    const rows = await this.#db.selectFrom('advisor_account_assignment').select(['account_id', 'tax_code', 'number']).where('organization_id', '=', this.#org).orderBy('account_id').orderBy('tax_code').execute();
    return rows.map((row) => ({ accountId: row.account_id, taxCode: row.tax_code, number: row.number }));
  }

  async assign(accountId: string, taxCode: string | null, number: number | null): Promise<void> {
    try {
      await this.#oneAtATime();
      await this.#db
        .deleteFrom('advisor_account_assignment')
        .where('organization_id', '=', this.#org)
        .where('account_id', '=', accountId)
        .where('tax_code', taxCode === null ? 'is' : '=', taxCode)
        .execute();
      if (number !== null) await this.#db.insertInto('advisor_account_assignment').values({ organization_id: this.#org, account_id: accountId, tax_code: taxCode, number }).execute();
    } catch (error) {
      throw translateDbError(error);
    }
  }

  async uses(): Promise<readonly AccountUse[]> {
    const rows = (
      await sql<{ account_id: string; tax_code: string | null; lines: number }>`
        SELECT l.account_id, l.tax_code, count(*)::int AS lines
        FROM journal_line l JOIN journal_entry e ON e.organization_id = l.organization_id AND e.id = l.entry_id
        WHERE l.organization_id = ${this.#org} AND e.status = 'posted' AND e.source_type <> 'opening'
        GROUP BY l.account_id, l.tax_code`.execute(this.#db)
    ).rows;
    return rows.map((row) => ({ accountId: row.account_id, taxCode: row.tax_code, lines: row.lines }));
  }

  async lastEntryNumber(): Promise<number> {
    const row = (await sql<{ last: number }>`SELECT COALESCE(MAX(sequence_no), 0)::bigint AS last FROM journal_entry WHERE organization_id = ${this.#org} AND status = 'posted'`.execute(this.#db)).rows[0];
    return row?.last ?? 0;
  }

  async runs(): Promise<readonly BookingFileRun[]> {
    const rows = (
      await sql<{ period_from: string; period_to: string; with_assets: boolean; last_entry_number: number; created_at: Date; created_by: string | null }>`
        SELECT r.period_from, r.period_to, r.with_assets, r.last_entry_number, r.created_at, u.display_name AS created_by
        FROM booking_file_run r LEFT JOIN app_user u ON r.created_by_actor_type = 'user' AND u.id::text = r.created_by_actor_id
        WHERE r.organization_id = ${this.#org} ORDER BY r.created_at DESC, r.id DESC`.execute(this.#db)
    ).rows;
    return rows.map((row) => ({ from: row.period_from, to: row.period_to, withAssets: row.with_assets, lastEntryNumber: row.last_entry_number, createdAt: row.created_at.toISOString(), createdBy: row.created_by }));
  }

  async recordRun(run: Pick<BookingFileRun, 'from' | 'to' | 'withAssets' | 'lastEntryNumber'>): Promise<void> {
    await this.#db
      .insertInto('booking_file_run')
      .values({ organization_id: this.#org, period_from: run.from, period_to: run.to, with_assets: run.withAssets, last_entry_number: run.lastEntryNumber })
      .execute();
  }
}
