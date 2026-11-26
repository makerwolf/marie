/**
 * Filings on PostgreSQL: the triggers (immutability, transitions, no delete,
 * tenant isolation), the lock of a filed period on posting and reversing, the
 * concurrency of marking and posting, the flow with the real Austrian module
 * and the migration on top of 0005. See docs/spikes/0015-filings-notes.md.
 */
import { spawnSync } from 'node:child_process';
import { cp, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { existsSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CommandExecutor, CommandRegistry, CountryRegistry, type Actor, type CommandContext } from '@marie/core';
import { austria } from '@marie/country-at';
import { registerBookingCommands, registerLedgerCommands, registerTaxProfileCommands, registerVatReturnCommands } from '@marie/ledger';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createOrganization } from './bootstrap.js';
import { PgFilingRepository } from './filing-repository.js';
import { PgLedgerRepository } from './ledger-repository.js';
import { MIGRATIONS_DIRECTORY, migrate } from './migrate.js';
import { createTestDatabase, databaseTestsEnabled, inOrganization, seedOrganization, type TestDatabase } from './testing.js';
import { bindTransaction, PgUnitOfWork } from './unit-of-work.js';

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const deferred = () => {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
};

describe.skipIf(!databaseTestsEnabled)('filing triggers and the period lock (plain SQL)', () => {
  let t: TestDatabase;
  let orgA: string;
  let orgB: string;
  let bankA: string;
  let salesA: string;
  let bankB: string;
  let salesB: string;
  let owner: pg.Pool;

  beforeAll(async () => {
    t = await createTestDatabase();
    owner = t.ownerPool();
    orgA = await seedOrganization(t.admin, 'A');
    orgB = await seedOrganization(t.admin, 'B');
    const account = async (org: string, key: string, kind: string) =>
      (await t.admin.query<{ id: string }>(`INSERT INTO account (organization_id, key, name, kind) VALUES ($1, $2, $2, $3) RETURNING id`, [org, key, kind])).rows[0]?.id as string;
    [bankA, salesA, bankB, salesB] = [await account(orgA, 'bank', 'asset'), await account(orgA, 'sales', 'income'), await account(orgB, 'bank', 'asset'), await account(orgB, 'sales', 'income')];
  });
  afterAll(async () => {
    await t.drop();
  });

  const inA = <T>(work: (client: pg.PoolClient) => Promise<T>) => inOrganization(t.app, orgA, work);
  const inB = <T>(work: (client: pg.PoolClient) => Promise<T>) => inOrganization(t.app, orgB, work);
  const one = async (sql: string, params: unknown[] = []) => (await t.admin.query(sql, params)).rows[0];

  /** Writes a draft with a tax line (income 100 + 10 tax) and optionally posts it. Returns entry and tax line ids. */
  async function entry(
    client: pg.PoolClient,
    org: string,
    options: { date: string; pointDate?: string | null; taxed?: boolean; post?: boolean; amount?: number } = { date: '2026-07-10' },
  ): Promise<{ entryId: string; taxLineId: string }> {
    const [bank, sales] = org === orgA ? [bankA, salesA] : [bankB, salesB];
    const amount = options.amount ?? 100;
    const e = await client.query<{ id: string }>(`INSERT INTO journal_entry (organization_id, entry_date, description) VALUES ($1, $2, 'test') RETURNING id`, [org, options.date]);
    const entryId = e.rows[0]?.id as string;
    await client.query(`INSERT INTO journal_line (organization_id, entry_id, position, account_id, amount, currency) VALUES ($1, $2, 1, $3, $4, 'EUR')`, [org, entryId, bank, amount]);
    const taxed = options.taxed ?? true;
    const line = await client.query<{ id: string }>(
      `INSERT INTO journal_line (organization_id, entry_id, position, account_id, amount, currency, tax_code, tax_rate_bp, tax_base_amount, tax_amount, tax_point_date)
       VALUES ($1, $2, 2, $3, $4, 'EUR', $5, $6, $7, $8, $9) RETURNING id`,
      [org, entryId, sales, -amount, taxed ? 'X:std' : null, taxed ? 1000 : null, taxed ? amount : null, taxed ? 0 : null, taxed ? (options.pointDate === undefined ? options.date : options.pointDate) : null],
    );
    if (options.post === true) await client.query(`UPDATE journal_entry SET status = 'posted' WHERE id = $1`, [entryId]);
    return { entryId, taxLineId: line.rows[0]?.id as string };
  }

  async function newFiling(org: string, period: { start: string; end: string; kind?: string; form?: string }, extra: { corrects?: string } = {}): Promise<string> {
    return inOrganization(t.app, org, async (client) => {
      const row = await client.query<{ id: string }>(
        `INSERT INTO filing (organization_id, form_key, form_version, period_kind, period_start, period_end, prepared_by_actor_type, prepared_by_actor_id, corrects_filing_id, summary)
         VALUES ($1, $2, '1', $3, $4, $5, 'user', 'test-user', $6, '[]'::jsonb) RETURNING id`,
        [org, period.form ?? 'X:RET', period.kind ?? 'month', period.start, period.end, extra.corrects ?? null],
      );
      return row.rows[0]?.id as string;
    });
  }
  const JULY = { start: '2026-07-01', end: '2026-07-31' };
  const submit = (org: string, id: string) =>
    inOrganization(t.app, org, (client) =>
      client.query(`UPDATE filing SET status = 'submitted', submitted_on = '2026-08-10', marked_submitted_by_actor_type = 'user', marked_submitted_by_actor_id = 'test-user' WHERE id = $1`, [id]),
    );
  const setStatus = (org: string, id: string, status: string, pool: pg.Pool = t.app) => inOrganization(pool, org, (client) => client.query(`UPDATE filing SET status = $2 WHERE id = $1`, [id, status]));

  it('stores a filing as prepared, by the actor of the transaction, with lines and the journal lines behind them', async () => {
    const posted = await inA((client) => entry(client, orgA, { date: '2026-06-10', post: true }));
    const id = await newFiling(orgA, { start: '2026-06-01', end: '2026-06-30' });
    await inA(async (client) => {
      const line = await client.query<{ id: string }>(
        `INSERT INTO filing_line (organization_id, filing_id, position, line_key, label, amount, origin) VALUES ($1, $2, 1, '022', 'Line', 100, 'ledger') RETURNING id`,
        [orgA, id],
      );
      await client.query(
        `INSERT INTO filing_line_source (organization_id, filing_line_id, ordinal, journal_line_id, side, amount_type, amount) VALUES ($1, $2, 1, $3, 'output', 'base', 100)`,
        [orgA, line.rows[0]?.id, posted.taxLineId],
      );
    });
    expect(await one(`SELECT status, prepared_by_actor_type AS t, prepared_by_actor_id AS i, submitted_on, marked_submitted_at FROM filing WHERE id = $1`, [id])).toEqual({
      status: 'prepared',
      t: 'user',
      i: 'test-user',
      submitted_on: null,
      marked_submitted_at: null,
    });
    // A filing is prepared as the actor of the transaction, and starts as prepared.
    await expect(
      inOrganization(t.app, orgA, (client) =>
        client.query(`INSERT INTO filing (organization_id, form_key, form_version, period_kind, period_start, period_end, prepared_by_actor_type, prepared_by_actor_id, summary) VALUES ($1, 'X:RET', '1', 'month', '2026-01-01', '2026-01-31', 'user', 'someone-else', '[]')`, [orgA]),
      ),
    ).rejects.toThrow(/marie:actor_missing/);
    await expect(
      inA((client) =>
        client.query(`INSERT INTO filing (organization_id, form_key, form_version, period_kind, period_start, period_end, status, prepared_by_actor_type, prepared_by_actor_id, submitted_on, marked_submitted_at, marked_submitted_by_actor_type, marked_submitted_by_actor_id, summary) VALUES ($1, 'X:RET', '1', 'month', '2026-01-01', '2026-01-31', 'submitted', 'user', 'test-user', '2026-02-01', now(), 'user', 'test-user', '[]')`, [orgA]),
      ),
    ).rejects.toThrow(/marie:filing_transition/);
  });

  it('allows one prepared or submitted filing per form and period, and any number of historical ones', async () => {
    const period = { start: '2026-01-01', end: '2026-01-31' };
    const first = await newFiling(orgA, period);
    await expect(newFiling(orgA, period)).rejects.toMatchObject({ code: '23505', constraint: 'filing_one_live_per_period' });
    // Another form and another organization are no conflict.
    await newFiling(orgA, { ...period, form: 'X:OTHER' });
    await newFiling(orgB, period);
    await setStatus(orgA, first, 'discarded');
    const second = await newFiling(orgA, period);
    await setStatus(orgA, second, 'discarded');
    await newFiling(orgA, period);
    expect((await one(`SELECT count(*)::int AS n FROM filing WHERE organization_id = $1 AND period_start = '2026-01-01' AND form_key = 'X:RET'`, [orgA])).n).toBe(3);
  });

  it('allows only prepared -> submitted | discarded and submitted -> superseded, and records who and when', async () => {
    const period = (month: string) => ({ start: `2026-${month}-01`, end: `2026-${month}-28` });
    const toSubmitted = await newFiling(orgA, period('02'));
    const toDiscarded = await newFiling(orgA, period('03'));
    await submit(orgA, toSubmitted);
    expect(await one(`SELECT status, submitted_on::text AS d, marked_submitted_at IS NOT NULL AS stamped, marked_submitted_by_actor_id AS who FROM filing WHERE id = $1`, [toSubmitted])).toEqual({
      status: 'submitted',
      d: '2026-08-10',
      stamped: true,
      who: 'test-user',
    });
    await setStatus(orgA, toDiscarded, 'discarded');
    await setStatus(orgA, toSubmitted, 'superseded');
    expect(await one(`SELECT status, superseded_at IS NOT NULL AS s FROM filing WHERE id = $1`, [toSubmitted])).toEqual({ status: 'superseded', s: true });
    expect(await one(`SELECT discarded_at IS NOT NULL AS d FROM filing WHERE id = $1`, [toDiscarded])).toEqual({ d: true });

    // Everything else is refused, also for the owner and a superuser.
    const prepared = await newFiling(orgA, period('04'));
    const submitted = await newFiling(orgA, period('05'));
    await submit(orgA, submitted);
    const cases: Array<[string, string, string]> = [
      [prepared, 'superseded', 'prepared -> superseded'],
      [submitted, 'prepared', 'submitted -> prepared'],
      [submitted, 'discarded', 'submitted -> discarded'],
      [toDiscarded, 'prepared', 'discarded -> prepared'],
      [toDiscarded, 'submitted', 'discarded -> submitted'],
      [toSubmitted, 'submitted', 'superseded -> submitted'],
      [toSubmitted, 'prepared', 'superseded -> prepared'],
    ];
    for (const [id, status, label] of cases) {
      await expect(setStatus(orgA, id, status), label).rejects.toThrow(/marie:filing_transition|filing_status_fields/);
      await expect(setStatus(orgA, id, status, owner), label).rejects.toThrow(/marie:filing_transition|filing_status_fields/);
      await expect(t.admin.query(`UPDATE filing SET status = $2 WHERE id = $1`, [id, status]), label).rejects.toThrow(/marie:filing_transition|filing_status_fields/);
    }
    // Submitting needs the date, and the actor of the transaction.
    await expect(inA((client) => client.query(`UPDATE filing SET status = 'submitted' WHERE id = $1`, [prepared]))).rejects.toThrow(/filing_status_fields|actor_missing/);
    await expect(
      inA((client) => client.query(`UPDATE filing SET status = 'submitted', submitted_on = '2026-08-10', marked_submitted_by_actor_type = 'user', marked_submitted_by_actor_id = 'x' WHERE id = $1`, [prepared])),
    ).rejects.toThrow(/marie:actor_missing/);
  });

  it('freezes the snapshot of a filing: its columns, its lines and its sources, also against the owner and a superuser', async () => {
    const posted = await inA((client) => entry(client, orgA, { date: '2026-09-10', post: true }));
    const id = await newFiling(orgA, { start: '2026-09-01', end: '2026-09-30' });
    const lineId = await inA(async (client) => {
      const line = await client.query<{ id: string }>(
        `INSERT INTO filing_line (organization_id, filing_id, position, line_key, amount, origin) VALUES ($1, $2, 1, '022', 100, 'ledger') RETURNING id`,
        [orgA, id],
      );
      await client.query(
        `INSERT INTO filing_line_source (organization_id, filing_line_id, ordinal, journal_line_id, side, amount_type, amount) VALUES ($1, $2, 1, $3, 'output', 'base', 100)`,
        [orgA, line.rows[0]?.id, posted.taxLineId],
      );
      return line.rows[0]?.id as string;
    });
    const attempts = [
      `UPDATE filing SET summary = '[1]' WHERE id = '${id}'`,
      `UPDATE filing SET period_end = '2026-09-29' WHERE id = '${id}'`,
      `UPDATE filing SET form_version = '2' WHERE id = '${id}'`,
      `UPDATE filing SET diagnostics = '{"a":1}' WHERE id = '${id}'`,
      `UPDATE filing SET prepared_by_actor_id = 'x' WHERE id = '${id}'`,
      `UPDATE filing SET submission_reference = 'x' WHERE id = '${id}'`,
      `DELETE FROM filing WHERE id = '${id}'`,
      `UPDATE filing_line SET amount = 1 WHERE id = '${lineId}'`,
      `DELETE FROM filing_line WHERE id = '${lineId}'`,
      `UPDATE filing_line_source SET amount = 1 WHERE filing_line_id = '${lineId}'`,
      `DELETE FROM filing_line_source WHERE filing_line_id = '${lineId}'`,
    ];
    for (const sql of attempts) {
      await expect(inA((client) => client.query(sql)), sql).rejects.toThrow(/marie:filing_|permission denied/);
      await expect(inOrganization(owner, orgA, (client) => client.query(sql)), sql).rejects.toThrow(/marie:filing_|filing_status_fields/);
      await expect(t.admin.query(sql), sql).rejects.toThrow(/marie:filing_|filing_status_fields/);
    }
    for (const table of ['filing', 'filing_line', 'filing_line_source']) {
      await expect(t.admin.query(`TRUNCATE ${table} CASCADE`), table).rejects.toThrow(/marie:filing_kept/);
      await expect(inOrganization(owner, orgA, (client) => client.query(`TRUNCATE ${table} CASCADE`)), table).rejects.toThrow(/marie:filing_kept/);
    }
    // The application role has no DELETE and no TRUNCATE privilege to begin with.
    const privileges = await one(`SELECT has_table_privilege('marie_app', 'filing', 'DELETE') AS del, has_table_privilege('marie_app', 'filing_line', 'UPDATE') AS upd, has_table_privilege('marie_app', 'filing_line_source', 'DELETE') AS sdel`);
    expect(privileges).toEqual({ del: false, upd: false, sdel: false });

    // Lines only join a filing that is still prepared.
    await submit(orgA, id);
    await expect(
      inA((client) => client.query(`INSERT INTO filing_line (organization_id, filing_id, position, line_key, amount, origin) VALUES ($1, $2, 2, '060', 5, 'ledger')`, [orgA, id])),
    ).rejects.toThrow(/marie:filing_frozen/);
    await expect(
      inA((client) =>
        client.query(`INSERT INTO filing_line_source (organization_id, filing_line_id, ordinal, journal_line_id, side, amount_type, amount) VALUES ($1, $2, 2, $3, 'output', 'tax', 5)`, [orgA, lineId, posted.taxLineId]),
      ),
    ).rejects.toThrow(/marie:filing_frozen/);
    // The status can still move on, and the snapshot stays what it was.
    await setStatus(orgA, id, 'superseded');
    expect(await one(`SELECT count(*)::int AS lines, (SELECT count(*)::int FROM filing_line_source WHERE filing_line_id = $2) AS sources FROM filing_line WHERE filing_id = $1`, [id, lineId])).toEqual({ lines: 1, sources: 1 });
  });

  it('only points a correction at a superseded filing of the same form and period', async () => {
    const period = { start: '2026-10-01', end: '2026-10-31' };
    const first = await newFiling(orgA, period);
    await expect(newFiling(orgA, { start: '2026-10-01', end: '2026-10-31', form: 'X:OTHER' }, { corrects: first })).rejects.toThrow(/marie:filing_correction/);
    await submit(orgA, first);
    await setStatus(orgA, first, 'superseded');
    await expect(newFiling(orgA, { start: '2026-11-01', end: '2026-11-30' }, { corrects: first })).rejects.toThrow(/marie:filing_correction/);
    const corrected = await newFiling(orgA, period, { corrects: first });
    expect(await one(`SELECT corrects_filing_id FROM filing WHERE id = $1`, [corrected])).toEqual({ corrects_filing_id: first });
    // Another tenant's filing is not even visible.
    await expect(inB((client) => client.query(`INSERT INTO filing (organization_id, form_key, form_version, period_kind, period_start, period_end, prepared_by_actor_type, prepared_by_actor_id, corrects_filing_id, summary) VALUES ($1, 'X:RET', '1', 'month', '2026-10-01', '2026-10-31', 'user', 'test-user', $2, '[]')`, [orgB, first]))).rejects.toThrow();
  });

  it('refuses to submit a filing while another submitted filing of the form overlaps its period', async () => {
    const month = await newFiling(orgA, { start: '2025-07-01', end: '2025-07-31', kind: 'month' });
    const quarter = await newFiling(orgA, { start: '2025-07-01', end: '2025-09-30', kind: 'quarter' });
    await submit(orgA, month);
    await expect(submit(orgA, quarter)).rejects.toThrow(/marie:filing_overlap/);
    await setStatus(orgA, month, 'superseded');
    await submit(orgA, quarter);
  });

  it('keeps tenants apart: another organization sees no filing, line or source and can write none for this one', async () => {
    const id = await newFiling(orgA, { start: '2026-12-01', end: '2026-12-31' });
    for (const table of ['filing', 'filing_line', 'filing_line_source']) {
      expect((await inB((client) => client.query(`SELECT count(*)::int AS n FROM ${table} WHERE organization_id = $1`, [orgA]))).rows[0]?.n, table).toBe(0);
    }
    await expect(inB((client) => client.query(`UPDATE filing SET status = 'discarded' WHERE id = $1`, [id]))).resolves.toMatchObject({ rowCount: 0 });
    await expect(
      inB((client) => client.query(`INSERT INTO filing (organization_id, form_key, form_version, period_kind, period_start, period_end, prepared_by_actor_type, prepared_by_actor_id, summary) VALUES ($1, 'X:RET', '1', 'month', '2026-12-01', '2026-12-31', 'user', 'test-user', '[]')`, [orgA])),
    ).rejects.toThrow(/row-level security/);
    // A source cannot point at the journal line of another tenant.
    const foreign = await inB((client) => entry(client, orgB, { date: '2026-12-05', post: true }));
    await expect(
      inA(async (client) => {
        const line = await client.query<{ id: string }>(`INSERT INTO filing_line (organization_id, filing_id, position, line_key, amount, origin) VALUES ($1, $2, 1, '022', 1, 'ledger') RETURNING id`, [orgA, id]);
        await client.query(`INSERT INTO filing_line_source (organization_id, filing_line_id, ordinal, journal_line_id, side, amount_type, amount) VALUES ($1, $2, 1, $3, 'output', 'base', 1)`, [orgA, line.rows[0]?.id, foreign.taxLineId]);
      }),
    ).rejects.toMatchObject({ code: '23503' });
    expect((await one(`SELECT count(*)::int AS n FROM filing_line WHERE filing_id = $1`, [id])).n).toBe(0);
  });

  describe('the lock', () => {
    // A quarter nobody else uses, so the earlier tests do not interfere.
    const lockPeriod = { start: '2024-04-01', end: '2024-06-30', kind: 'quarter' };
    let filingId: string;
    let filedEntry: { entryId: string; taxLineId: string };

    it('lets entries into the period while the filing is only prepared', async () => {
      filedEntry = await inA((client) => entry(client, orgA, { date: '2024-05-10', post: true }));
      filingId = await newFiling(orgA, lockPeriod);
      await inA((client) => entry(client, orgA, { date: '2024-05-11', post: true }));
    });

    it('refuses to post a tax line whose tax point lies in a submitted filing\'s period, and only that', async () => {
      const drafts = await inA(async (client) => ({
        inside: await entry(client, orgA, { date: '2024-05-20' }),
        firstDay: await entry(client, orgA, { date: '2024-07-05', pointDate: '2024-04-01' }),
        lastDay: await entry(client, orgA, { date: '2024-07-05', pointDate: '2024-06-30' }),
        enteredLaterPointedInside: await entry(client, orgA, { date: '2024-08-01', pointDate: '2024-06-15' }),
        enteredInsidePointedOutside: await entry(client, orgA, { date: '2024-05-20', pointDate: '2024-07-01' }),
        beforeTheDay: await entry(client, orgA, { date: '2024-03-31' }),
        afterTheDay: await entry(client, orgA, { date: '2024-07-01' }),
        noPointInside: await entry(client, orgA, { date: '2024-05-21', pointDate: null }),
        noPointOutside: await entry(client, orgA, { date: '2024-07-21', pointDate: null }),
        untaxed: await entry(client, orgA, { date: '2024-05-22', taxed: false }),
      }));
      await submit(orgA, filingId);
      const post = (id: string) => inA((client) => client.query(`UPDATE journal_entry SET status = 'posted' WHERE id = $1`, [id]));

      for (const refusedKey of ['inside', 'firstDay', 'lastDay', 'enteredLaterPointedInside', 'noPointInside'] as const) {
        await expect(post(drafts[refusedKey].entryId), refusedKey).rejects.toThrow(/marie:period_filed/);
        expect((await one(`SELECT status, sequence_no FROM journal_entry WHERE id = $1`, [drafts[refusedKey].entryId])), refusedKey).toEqual({ status: 'draft', sequence_no: null });
      }
      for (const allowedKey of ['enteredInsidePointedOutside', 'beforeTheDay', 'afterTheDay', 'noPointOutside', 'untaxed'] as const) {
        await post(drafts[allowedKey].entryId);
      }
      // Another organization's period is not locked by this filing.
      await inB((client) => entry(client, orgB, { date: '2024-05-10', post: true }));
      // The refusals left no gap in the sequence numbers.
      const numbers = (await one(`SELECT array_agg(sequence_no::int ORDER BY sequence_no) AS n FROM journal_entry WHERE organization_id = $1 AND status = 'posted'`, [orgA])).n as number[];
      expect(numbers).toEqual(numbers.map((_, index) => index + 1));
    });

    it('refuses a reversal of an entry of the period, whatever its date, and unlocks after the filing is superseded', async () => {
      const reverse = (date: string) =>
        inA(async (client) => {
          const rev = await client.query<{ id: string }>(
            `INSERT INTO journal_entry (organization_id, entry_date, description, reverses_entry_id) VALUES ($1, $2, 'rev', $3) RETURNING id`,
            [orgA, date, filedEntry.entryId],
          );
          await client.query(`INSERT INTO journal_line (organization_id, entry_id, position, account_id, amount, currency) VALUES ($1, $2, 1, $3, -100, 'EUR')`, [orgA, rev.rows[0]?.id, bankA]);
          await client.query(
            `INSERT INTO journal_line (organization_id, entry_id, position, account_id, amount, currency, tax_code, tax_rate_bp, tax_base_amount, tax_amount, tax_point_date)
             VALUES ($1, $2, 2, $3, 100, 'EUR', 'X:std', 1000, -100, 0, '2024-05-10')`,
            [orgA, rev.rows[0]?.id, salesA],
          );
          await client.query(`UPDATE journal_entry SET status = 'posted' WHERE id = $1`, [rev.rows[0]?.id]);
        });
      await expect(reverse('2024-05-10')).rejects.toThrow(/marie:period_filed/);
      await expect(reverse('2024-09-01')).rejects.toThrow(/marie:period_filed/);
      await setStatus(orgA, filingId, 'superseded');
      await reverse('2024-09-01');
    });
  });
});

describe.skipIf(!databaseTestsEnabled)('filings on PostgreSQL with the Austrian module', () => {
  const SCOPES = new Set(['ledger:read', 'ledger:write', 'ledger:post', 'filings:write', 'audit:read']);
  const user = (id: string): Actor => ({ type: 'user', id, scopes: SCOPES });
  const std = 'AT:vat.standard';
  const root = join(import.meta.dirname, '..', '..', '..');
  const XSD = join(root, '.tools', 'finanzonline', 'BMF_ERKLAERUNGS_UEBERMITTLUNG_U30_07_2026.xsd');
  const XMLLINT = '/usr/bin/xmllint';
  const canValidate = existsSync(XSD) && existsSync(XMLLINT);
  const scratch = mkdtempSync(join(tmpdir(), 'marie-filing-'));

  type Org = { id: string; user: string };
  let t: TestDatabase;
  let executor: CommandExecutor;
  let org: Org;
  let other: Org;

  const ctx = (o: Org): CommandContext => ({ actor: user(o.user), channel: 'api', organizationId: o.id, now: new Date('2026-11-26T09:00:00Z') });
  const run = async (o: Org, name: string, input: unknown) => {
    const result = await executor.execute(name, input, ctx(o));
    if (result.status !== 'executed') throw new Error(`${name}: ${JSON.stringify(result)}`);
    return result.output as Record<string, any>;
  };
  const refused = async (o: Org, name: string, input: unknown) => {
    const result = await executor.execute(name, input, ctx(o));
    if (result.status !== 'rejected') throw new Error(`${name} was not rejected: ${JSON.stringify(result)}`);
    return result;
  };
  const rows = async (sql: string, params: unknown[] = []) => (await t.admin.query(sql, params)).rows;
  const accountId = async (o: Org, templateKey: string) => (await rows(`SELECT id FROM account WHERE organization_id = $1 AND template_key = $2`, [o.id, templateKey]))[0]?.id as string;
  const month = (m: number) => ({ kind: 'month', year: 2026, month: m });
  const amounts = (result: Record<string, any>) => Object.fromEntries((result['lines'] as Array<{ lineKey: string; amount: number }>).map((l) => [l.lineKey, l.amount]));

  async function setUp(o: Org) {
    await run(o, 'chart.install_template', { locale: 'de-AT', accounts: austria.chart.template('AT:standard', '2026-03-15'), systemAccounts: austria.chart.systemAccounts('AT:standard') });
    await run(o, 'tax_profile.set', { validFrom: '2026-01-01', vatScheme: 'AT:standard', vatBasis: 'cash', vatFilingFrequency: 'monthly', profitVatTreatment: 'net' });
  }
  /** A booking as draft or posted. */
  async function book(o: Org, kind: 'expense' | 'income', template: string, net: number, tax: number, paymentDate: string, post = true) {
    const booked = await run(o, kind === 'expense' ? 'booking.record_expense' : 'booking.record_income', {
      paymentDate,
      paymentAccount: 'bank',
      description: `${kind} ${net}`,
      lines: [{ accountId: await accountId(o, template), taxCodeKey: std, net, tax }],
    });
    return post ? run(o, 'journal.post', { id: booked['entry'].id }) : booked['entry'];
  }

  beforeAll(async () => {
    t = await createTestDatabase();
    const make = async (name: string): Promise<Org> => {
      const created = await createOrganization(t.db, { name, country: 'AT', baseCurrency: 'EUR', ownerEmail: `${name}@example.test`, ownerName: name });
      return { id: created.organizationId, user: created.ownerUserId };
    };
    org = await make('flow');
    other = await make('other');
    const countries = new CountryRegistry();
    countries.register(austria);
    const registry = new CommandRegistry();
    registerLedgerCommands(registry);
    registerTaxProfileCommands(registry, countries);
    registerBookingCommands(registry, countries);
    registerVatReturnCommands(registry, countries);
    expect(registry.problems()).toEqual([]);
    executor = new CommandExecutor({ registry, unitOfWork: new PgUnitOfWork(t.db) });
    await setUp(org);
    await setUp(other);
  });
  afterAll(async () => {
    await t.drop();
  });

  describe('the whole flow', () => {
    let officeEntry: string;
    let first: Record<string, any>;
    let corrected: Record<string, any>;

    it('books and posts July 2026, prepares the return and stores the journal lines behind every figure', async () => {
      await book(org, 'income', 'AT:ea.revenue_services', 1000_00, 200_00, '2026-07-03');
      officeEntry = (await book(org, 'expense', 'AT:ea.office_supplies', 300_00, 60_00, '2026-07-08'))['id'];
      await book(org, 'income', 'AT:ea.revenue_services', 500_00, 100_00, '2026-08-05');

      first = await run(org, 'vat_return.prepare', { period: month(7) });
      expect(first).toMatchObject({ status: 'prepared', formKey: 'AT:U30', formVersion: '2026', period: { kind: 'month', from: '2026-07-01', to: '2026-07-31' }, correctsFilingId: null, preparedBy: { type: 'user', id: org.user } });
      expect(amounts(first)).toEqual({ '000': 1000_00, '022': 1000_00, '060': 60_00 });
      expect(first['summary']).toContainEqual(expect.objectContaining({ key: 'payable', amount: 140_00, estimate: true }));

      // The link to the ledger is real: rows referencing journal_line, and get returns the same figures from them.
      const sources = await rows(
        `SELECT fl.line_key, s.side, s.amount_type, s.amount::int AS amount, jl.tax_code FROM filing_line_source s
           JOIN filing_line fl ON fl.id = s.filing_line_id JOIN journal_line jl ON jl.id = s.journal_line_id
          WHERE fl.filing_id = $1 ORDER BY fl.line_key, s.ordinal`,
        [first['id']],
      );
      expect(sources).toEqual([
        { line_key: '000', side: 'output', amount_type: 'base', amount: 1000_00, tax_code: std },
        { line_key: '022', side: 'output', amount_type: 'base', amount: 1000_00, tax_code: std },
        { line_key: '060', side: 'input', amount_type: 'tax', amount: 60_00, tax_code: std },
      ]);
      const stored = await run(org, 'vat_return.get', { filingId: first['id'] });
      expect(stored['lines']).toEqual(first['lines']);
      expect(stored['summary']).toEqual(first['summary']);
      expect((await run(org, 'vat_return.compute', { period: month(7) }))['filing']).toMatchObject({ active: { id: first['id'], status: 'prepared' }, differsFromActive: false });
    });

    it('marks it as submitted; the period is locked: a late reversal and a late booking are refused', async () => {
      const submitted = await run(org, 'vat_return.mark_submitted', { filingId: first['id'], submittedOn: '2026-08-10', reference: 'FON-1' });
      expect(submitted).toMatchObject({ status: 'submitted', submittedOn: '2026-08-10', submissionReference: 'FON-1', markedSubmittedBy: { type: 'user', id: org.user } });

      const before = await rows(`SELECT count(*)::int AS n, max(sequence_no)::int AS last FROM journal_entry WHERE organization_id = $1`, [org.id]);
      const reversal = await refused(org, 'journal.reverse', { id: officeEntry, entryDate: '2026-08-20' });
      expect(reversal).toMatchObject({ reason: 'domain_error', code: 'period_filed' });
      expect(reversal.details).toContain('2026-07-01 to 2026-07-31');
      const late = await book(org, 'expense', 'AT:ea.office_supplies', 50_00, 10_00, '2026-07-25', false);
      expect(await refused(org, 'journal.post', { id: late['id'] })).toMatchObject({ code: 'period_filed' });
      expect(await rows(`SELECT count(*)::int AS n, max(sequence_no)::int AS last FROM journal_entry WHERE organization_id = $1`, [org.id])).toEqual([{ ...before[0], n: before[0].n + 1 }]);

      // The figures of July did not move; August and other tenants are unaffected.
      expect((await run(org, 'vat_return.compute', { period: month(7) }))['filing']).toMatchObject({ active: { status: 'submitted' }, differsFromActive: false });
      await book(org, 'income', 'AT:ea.revenue_services', 10_00, 2_00, '2026-08-20');
      await book(other, 'income', 'AT:ea.revenue_services', 10_00, 2_00, '2026-07-20');
      expect(await refused(org, 'vat_return.prepare', { period: month(7) })).toMatchObject({ code: 'period_already_filed' });
      expect(await refused(org, 'vat_return.prepare', { period: { kind: 'quarter', year: 2026, quarter: 3 } })).toMatchObject({ code: 'period_already_filed' });
      expect(await refused(org, 'vat_return.discard', { filingId: first['id'] })).toMatchObject({ code: 'filing_wrong_status' });
      await run(org, 'journal.draft.discard', { id: late['id'] });
    });

    it('starts a correction, reverses, prepares again and links the new filing to the corrected one', async () => {
      expect(await run(org, 'vat_return.start_correction', { filingId: first['id'] })).toMatchObject({ status: 'superseded' });
      const reversal = await run(org, 'journal.reverse', { id: officeEntry, entryDate: '2026-08-20' });
      expect(reversal).toMatchObject({ status: 'posted', reversesEntryId: officeEntry });

      corrected = await run(org, 'vat_return.prepare', { period: month(7) });
      expect(corrected).toMatchObject({ status: 'prepared', correctsFilingId: first['id'] });
      expect(amounts(corrected)).toEqual({ '000': 1000_00, '022': 1000_00, '060': 0 });
      expect(corrected['summary']).toContainEqual(expect.objectContaining({ key: 'payable', amount: 200_00 }));
      // The reversal shows as a negative contribution next to the original.
      const line060 = corrected['lines'].find((l: { lineKey: string }) => l.lineKey === '060');
      expect(line060.contributions.map((c: { amount: number }) => c.amount)).toEqual([60_00, -60_00]);
      // The superseded filing still has what was filed.
      expect(amounts(await run(org, 'vat_return.get', { filingId: first['id'] }))).toEqual({ '000': 1000_00, '022': 1000_00, '060': 60_00 });
      expect(await rows(`SELECT corrects_filing_id FROM filing WHERE id = $1`, [corrected['id']])).toEqual([{ corrects_filing_id: first['id'] }]);
    });

    it('exports the stored figures, valid against the BMF XSD, even after the ledger moved on', async () => {
      await run(org, 'vat_return.mark_submitted', { filingId: corrected['id'], submittedOn: '2026-09-15' });
      const file = await run(org, 'vat_return.export', { filingId: corrected['id'], taxNumber: '123456789' });
      expect(file).toMatchObject({ fileName: 'U30-2026-07.xml', mediaType: 'application/xml' });
      expect(file['content']).toContain('<KZ022 type="kz">1000.00</KZ022>');
      expect(file['content']).not.toContain('KZ060');
      // The superseded filing exports what was filed back then.
      const old = await run(org, 'vat_return.export', { filingId: first['id'], taxNumber: '123456789' });
      expect(old['content']).toContain('<KZ060 type="kz">60.00</KZ060>');
      // Without a filing the file is built from the ledger, as before.
      expect((await run(org, 'vat_return.export', { period: month(7), taxNumber: '123456789' }))['content']).toBe(file['content']);
      if (canValidate) {
        for (const [name, content] of [['stored', file['content']], ['old', old['content']]] as const) {
          const path = join(scratch, `${name}.xml`);
          await writeFile(path, content, 'latin1');
          const lint = spawnSync(XMLLINT, ['--schema', XSD, '--noout', path], { encoding: 'utf8' });
          expect(`${lint.stdout}${lint.stderr}`, name).toContain('validates');
        }
      } else {
        console.warn('[filing] xmllint or the BMF XSD is missing: XSD validation skipped.');
      }
    });

    it('keeps tenants apart and the audit chain intact', async () => {
      expect((await run(other, 'vat_return.list', {}))['filings']).toEqual([]);
      expect(await refused(other, 'vat_return.get', { filingId: first['id'] })).toMatchObject({ code: 'filing_not_found' });
      expect(await refused(other, 'vat_return.mark_submitted', { filingId: corrected['id'], submittedOn: '2026-09-16' })).toMatchObject({ code: 'filing_not_found' });
      expect(await refused(other, 'vat_return.export', { filingId: first['id'], taxNumber: '123456789' })).toMatchObject({ code: 'filing_not_found' });
      expect(await run(org, 'audit.verify', {})).toMatchObject({ intact: true, firstBrokenSeq: null });
      const audited = await rows(`SELECT entry->>'command' AS command FROM audit_event WHERE organization_id = $1 AND entry->>'command' LIKE 'vat_return.%' ORDER BY seq`, [org.id]);
      expect(audited.map((r) => r.command)).toEqual(expect.arrayContaining(['vat_return.prepare', 'vat_return.mark_submitted', 'vat_return.start_correction']));
    });
  });

  describe('concurrency', () => {
    it('queues a posting behind marking as submitted, which then refuses it', async () => {
      const o = await createOrganization(t.db, { name: 'race-a', country: 'AT', baseCurrency: 'EUR', ownerEmail: 'race-a@example.test', ownerName: 'a' });
      const c: Org = { id: o.organizationId, user: o.ownerUserId };
      await setUp(c);
      await book(c, 'income', 'AT:ea.revenue_services', 100_00, 20_00, '2026-03-03');
      const filing = await run(c, 'vat_return.prepare', { period: month(3) });
      const late = await book(c, 'income', 'AT:ea.revenue_services', 50_00, 10_00, '2026-03-20', false);

      // A transaction that marks the filing and keeps the lock until told to commit.
      const actor = user(c.user);
      const started = deferred();
      const release = deferred();
      const marker = t.db.transaction().execute(async (trx) => {
        await bindTransaction(trx, c.id, actor);
        const filings = new PgFilingRepository(trx, c.id);
        await filings.lockLedger();
        started.resolve();
        await release.promise;
        await filings.markSubmitted(filing['id'], { submittedOn: '2026-04-10', actor: { type: actor.type, id: actor.id } });
      });
      await started.promise;
      let postSettled = false;
      const poster = t.db.transaction().execute(async (trx) => {
        await bindTransaction(trx, c.id, actor);
        return new PgLedgerRepository(trx, c.id).postEntry(late['id']);
      });
      void poster.then(() => (postSettled = true), () => (postSettled = true));
      await sleep(400);
      expect(postSettled).toBe(false);
      release.resolve();
      await marker;
      await expect(poster).rejects.toMatchObject({ code: 'period_filed' });
      expect(await rows(`SELECT status FROM journal_entry WHERE id = $1`, [late['id']])).toEqual([{ status: 'draft' }]);
    });

    it('queues marking as submitted behind a posting, recomputes, and refuses because the figures changed', async () => {
      const o = await createOrganization(t.db, { name: 'race-b', country: 'AT', baseCurrency: 'EUR', ownerEmail: 'race-b@example.test', ownerName: 'b' });
      const c: Org = { id: o.organizationId, user: o.ownerUserId };
      await setUp(c);
      await book(c, 'income', 'AT:ea.revenue_services', 100_00, 20_00, '2026-03-03');
      const filing = await run(c, 'vat_return.prepare', { period: month(3) });
      const late = await book(c, 'income', 'AT:ea.revenue_services', 50_00, 10_00, '2026-03-20', false);

      const actor = user(c.user);
      const started = deferred();
      const release = deferred();
      const poster = t.db.transaction().execute(async (trx) => {
        await bindTransaction(trx, c.id, actor);
        await new PgLedgerRepository(trx, c.id).postEntry(late['id']);
        started.resolve();
        await release.promise;
      });
      await started.promise;
      let markSettled = false;
      const marker = executor.execute('vat_return.mark_submitted', { filingId: filing['id'], submittedOn: '2026-04-10' }, ctx(c));
      void marker.then(() => (markSettled = true), () => (markSettled = true));
      await sleep(400);
      expect(markSettled).toBe(false);
      release.resolve();
      await poster;
      expect(await marker).toMatchObject({ status: 'rejected', code: 'changed_since_prepared' });
      expect(await rows(`SELECT status FROM filing WHERE id = $1`, [filing['id']])).toEqual([{ status: 'prepared' }]);
      expect(await rows(`SELECT status FROM journal_entry WHERE id = $1`, [late['id']])).toEqual([{ status: 'posted' }]);
    });

    it('never lets both succeed when marking and posting race: either the posting or the marking is refused', async () => {
      const o = await createOrganization(t.db, { name: 'race-c', country: 'AT', baseCurrency: 'EUR', ownerEmail: 'race-c@example.test', ownerName: 'c' });
      const c: Org = { id: o.organizationId, user: o.ownerUserId };
      await setUp(c);
      const outcomes: Array<'posted-first' | 'marked-first'> = [];
      for (let m = 1; m <= 9; m += 1) {
        const day = `2026-${String(m).padStart(2, '0')}-10`;
        await book(c, 'income', 'AT:ea.revenue_services', 100_00, 20_00, day);
        const filing = await run(c, 'vat_return.prepare', { period: month(m) });
        const late = await book(c, 'income', 'AT:ea.revenue_services', 50_00, 10_00, `2026-${String(m).padStart(2, '0')}-20`, false);
        const [marked, posted] = await Promise.all([
          executor.execute('vat_return.mark_submitted', { filingId: filing['id'], submittedOn: '2026-11-20' }, ctx(c)),
          executor.execute('journal.post', { id: late['id'] }, ctx(c)),
        ]);
        // Exactly one of them wins, and the loser says why.
        expect([marked.status, posted.status].sort(), `month ${m}`).toEqual(['executed', 'rejected']);
        if (marked.status === 'executed') {
          expect(posted).toMatchObject({ status: 'rejected', code: 'period_filed' });
          outcomes.push('marked-first');
        } else {
          expect(marked).toMatchObject({ status: 'rejected', code: 'changed_since_prepared' });
          outcomes.push('posted-first');
        }
        // Whatever won, the stored figures are exactly what the ledger gives for a submitted period.
        const state = (await run(c, 'vat_return.compute', { period: month(m) }))['filing'];
        if (marked.status === 'executed') expect(state).toMatchObject({ active: { status: 'submitted' }, differsFromActive: false });
        else expect(state).toMatchObject({ active: { status: 'prepared' }, differsFromActive: true });
      }
      expect(outcomes).toHaveLength(9);
    });
  });
});

describe.skipIf(!databaseTestsEnabled)('migration 0006', () => {
  it('applies on top of 0001 to 0005 and creates the filing tables with row-level security', async () => {
    const fresh = await createTestDatabase({ migrations: false });
    const directory = await mkdtemp(join(tmpdir(), 'marie-migrations-0005-'));
    try {
      const files = (await readdir(MIGRATIONS_DIRECTORY)).filter((name) => name.endsWith('.sql'));
      for (const name of files.filter((file) => file < '0006')) await cp(join(MIGRATIONS_DIRECTORY, name), join(directory, name));
      const before = await migrate({ connectionString: fresh.ownerUrl, directory });
      expect(before.applied.at(-1)).toBe('0005_account_template.sql');

      // Some data from before the filings exist.
      const org = await seedOrganization(fresh.admin, 'old');
      await fresh.admin.query(`INSERT INTO account (organization_id, key, name, kind) VALUES ($1, 'bank', 'Bank', 'asset')`, [org]);

      const result = await migrate({ connectionString: fresh.ownerUrl });
      expect(result.alreadyApplied).toEqual(before.applied);
      expect(result.applied).toEqual(files.filter((file) => file >= '0006'));
      expect(result.applied[0]).toBe('0006_filing.sql');

      const tables = await fresh.admin.query<{ relname: string; relrowsecurity: boolean; relforcerowsecurity: boolean }>(
        `SELECT relname, relrowsecurity, relforcerowsecurity FROM pg_class WHERE relname IN ('filing', 'filing_line', 'filing_line_source') ORDER BY relname`,
      );
      expect(tables.rows).toEqual([
        { relname: 'filing', relrowsecurity: true, relforcerowsecurity: true },
        { relname: 'filing_line', relrowsecurity: true, relforcerowsecurity: true },
        { relname: 'filing_line_source', relrowsecurity: true, relforcerowsecurity: true },
      ]);
      expect((await fresh.admin.query(`SELECT count(*)::int AS n FROM account`)).rows[0]).toEqual({ n: 1 });
      expect((await migrate({ connectionString: fresh.ownerUrl })).applied).toEqual([]);
    } finally {
      await rm(directory, { recursive: true, force: true });
      await fresh.drop();
    }
  });
});
