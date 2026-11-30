/**
 * Periods filed in another system on PostgreSQL (migration 0026, ADR-0022 section 4): the rules of the database for
 * an external filing (starts submitted, no lines, corrects nothing, only withdrawn), the period lock for it, tenant
 * isolation, the commands with the Austrian module, the warning for periods before the cut-over of an import, and the
 * migration on top of a database that already holds filings. See docs/spikes/0015-filings-notes.md.
 */
import { cp, mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CommandExecutor, CommandRegistry, CountryRegistry, type Actor, type CommandContext } from '@marie/core';
import { austria } from '@marie/country-at';
import { registerBookingCommands, registerImportCommands, registerLedgerCommands, registerTaxProfileCommands, registerVatReturnCommands } from '@marie/ledger';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createOrganization } from './bootstrap.js';
import { MIGRATIONS_DIRECTORY, migrate } from './migrate.js';
import { createTestDatabase, databaseTestsEnabled, inOrganization, seedOrganization, type TestDatabase } from './testing.js';
import { PgUnitOfWork } from './unit-of-work.js';

describe.skipIf(!databaseTestsEnabled)('external filings: the rules of the database (plain SQL)', () => {
  let t: TestDatabase;
  let orgA: string;
  let orgB: string;
  let bankA: string;
  let salesA: string;
  let owner: pg.Pool;

  beforeAll(async () => {
    t = await createTestDatabase();
    owner = t.ownerPool();
    orgA = await seedOrganization(t.admin, 'A');
    orgB = await seedOrganization(t.admin, 'B');
    const account = async (org: string, key: string, kind: string) =>
      (await t.admin.query<{ id: string }>(`INSERT INTO account (organization_id, key, name, kind) VALUES ($1, $2, $2, $3) RETURNING id`, [org, key, kind])).rows[0]?.id as string;
    [bankA, salesA] = [await account(orgA, 'bank', 'asset'), await account(orgA, 'sales', 'income')];
  });
  afterAll(async () => {
    await t.drop();
  });

  const inA = <T>(work: (client: pg.PoolClient) => Promise<T>) => inOrganization(t.app, orgA, work);
  const one = async (sql: string, params: unknown[] = []) => (await t.admin.query(sql, params)).rows[0];

  async function external(org: string, period: { start: string; end: string }, extra: { status?: string; corrects?: string; kind?: string; actor?: string } = {}): Promise<string> {
    return inOrganization(t.app, org, async (client) => {
      const row = await client.query<{ id: string }>(
        `INSERT INTO filing (organization_id, origin, status, form_key, form_version, period_kind, period_start, period_end, prepared_by_actor_type, prepared_by_actor_id,
                             submitted_on, marked_submitted_by_actor_type, marked_submitted_by_actor_id, external_note, corrects_filing_id, summary)
         VALUES ($1, 'external', $2, 'X:RET', '1', $3, $4, $5, 'user', 'test-user', '2026-08-12', 'user', $6, 'from the old system', $7, '[]'::jsonb) RETURNING id`,
        [org, extra.status ?? 'submitted', extra.kind ?? 'month', period.start, period.end, extra.actor ?? 'test-user', extra.corrects ?? null],
      );
      return row.rows[0]?.id as string;
    });
  }
  async function draft(date: string, pointDate = date): Promise<string> {
    return inA(async (client) => {
      const e = await client.query<{ id: string }>(`INSERT INTO journal_entry (organization_id, entry_date, description) VALUES ($1, $2, 'test') RETURNING id`, [orgA, date]);
      const id = e.rows[0]?.id as string;
      await client.query(`INSERT INTO journal_line (organization_id, entry_id, position, account_id, amount, currency) VALUES ($1, $2, 1, $3, 100, 'EUR')`, [orgA, id, bankA]);
      await client.query(
        `INSERT INTO journal_line (organization_id, entry_id, position, account_id, amount, currency, tax_code, tax_rate_bp, tax_base_amount, tax_amount, tax_point_date)
         VALUES ($1, $2, 2, $3, -100, 'EUR', 'X:std', 1000, 100, 0, $4)`,
        [orgA, id, salesA, pointDate],
      );
      return id;
    });
  }
  const post = (id: string) => inA((client) => client.query(`UPDATE journal_entry SET status = 'posted' WHERE id = $1`, [id]));
  const withdraw = (org: string, id: string, reason: string | null, pool: pg.Pool = t.app) =>
    inOrganization(pool, org, (client) => client.query(`UPDATE filing SET status = 'discarded', withdrawn_reason = $2 WHERE id = $1`, [id, reason]));

  it('stores an external filing as submitted, by the actor of the transaction, with the time MARIE was told', async () => {
    const id = await external(orgA, { start: '2026-01-01', end: '2026-01-31' });
    expect(await one(`SELECT origin, status, submitted_on::text AS d, marked_submitted_at IS NOT NULL AS stamped, prepared_by_actor_id AS p, marked_submitted_by_actor_id AS m, external_note AS note FROM filing WHERE id = $1`, [id])).toEqual({
      origin: 'external',
      status: 'submitted',
      d: '2026-08-12',
      stamped: true,
      p: 'test-user',
      m: 'test-user',
      note: 'from the old system',
    });
    // Not by someone else than the actor of the transaction.
    await expect(external(orgA, { start: '2026-02-01', end: '2026-02-28' }, { actor: 'somebody-else' })).rejects.toThrow(/marie:actor_missing/);
  });

  it('refuses an external filing that starts prepared, corrects something, has lines, or lacks the submission', async () => {
    await expect(external(orgA, { start: '2026-03-01', end: '2026-03-31' }, { status: 'prepared' })).rejects.toThrow(/marie:filing_transition/);
    await expect(external(orgA, { start: '2026-03-01', end: '2026-03-31' }, { status: 'superseded' })).rejects.toThrow(/marie:filing_transition/);
    const base = await external(orgA, { start: '2026-04-01', end: '2026-04-30' });
    await withdraw(orgA, base, 'wrong month');
    // Correcting needs a superseded filing of MARIE and no external filing may correct anything (check constraint, whatever the trigger says).
    await expect(external(orgA, { start: '2026-04-01', end: '2026-04-30' }, { corrects: base })).rejects.toThrow(/filing_status_fields|filing_correction|filing_transition/);
    // The submission is part of it: without the date the row does not exist.
    await expect(
      inA((client) =>
        client.query(
          `INSERT INTO filing (organization_id, origin, status, form_key, form_version, period_kind, period_start, period_end, prepared_by_actor_type, prepared_by_actor_id,
                               marked_submitted_by_actor_type, marked_submitted_by_actor_id, summary)
           VALUES ($1, 'external', 'submitted', 'X:RET', '1', 'month', '2026-05-01', '2026-05-31', 'user', 'test-user', 'user', 'test-user', '[]'::jsonb)`,
          [orgA],
        ),
      ),
    ).rejects.toThrow(/filing_status_fields/);
    // No lines and no sources, ever, also for the owner of the schema.
    const id = await external(orgA, { start: '2026-05-01', end: '2026-05-31' });
    for (const pool of [t.app, owner, t.admin]) {
      await expect(
        inOrganization(pool, orgA, (client) => client.query(`INSERT INTO filing_line (organization_id, filing_id, position, line_key, amount, origin) VALUES ($1, $2, 1, '022', 100, 'ledger')`, [orgA, id])),
      ).rejects.toThrow(/marie:filing_frozen/);
    }
    expect(await one(`SELECT count(*)::int AS n FROM filing_line WHERE filing_id = $1`, [id])).toEqual({ n: 0 });
  });

  it('allows one live filing per form and period, and no overlap of submitted ones', async () => {
    await external(orgA, { start: '2026-06-01', end: '2026-06-30' });
    await expect(external(orgA, { start: '2026-06-01', end: '2026-06-30' })).rejects.toThrow(/marie:filing_overlap|filing_one_live_per_period/);
    await expect(external(orgA, { start: '2026-04-01', end: '2026-06-30' }, { kind: 'quarter' })).rejects.toThrow(/marie:filing_overlap/);
  });

  it('can only be withdrawn, with a reason; the record, its submission and the time stay', async () => {
    const id = await external(orgA, { start: '2026-07-01', end: '2026-07-31' });
    const submittedAt = (await one(`SELECT marked_submitted_at::text AS at FROM filing WHERE id = $1`, [id])).at;
    // Never superseded, never prepared, never back; no withdrawal without a reason.
    await expect(inOrganization(t.app, orgA, (client) => client.query(`UPDATE filing SET status = 'superseded' WHERE id = $1`, [id]))).rejects.toThrow(/marie:filing_transition/);
    await expect(inOrganization(t.app, orgA, (client) => client.query(`UPDATE filing SET status = 'prepared' WHERE id = $1`, [id]))).rejects.toThrow(/marie:filing_transition/);
    await expect(withdraw(orgA, id, null)).rejects.toThrow(/filing_status_fields/);
    await expect(withdraw(orgA, id, '')).rejects.toThrow(/withdrawn_reason_check|filing_status_fields/);
    // The record cannot be changed in place.
    await expect(inOrganization(t.app, orgA, (client) => client.query(`UPDATE filing SET external_note = 'other' WHERE id = $1`, [id]))).rejects.toThrow(/marie:filing_frozen/);
    await expect(inOrganization(t.app, orgA, (client) => client.query(`UPDATE filing SET origin = 'marie' WHERE id = $1`, [id]))).rejects.toThrow(/marie:filing_frozen/);
    await expect(inOrganization(t.app, orgA, (client) => client.query(`UPDATE filing SET submitted_on = '2026-09-01' WHERE id = $1`, [id]))).rejects.toThrow(/marie:filing_frozen|marie:filing_transition/);

    await withdraw(orgA, id, 'Recorded for the wrong month');
    expect(await one(`SELECT status, withdrawn_reason AS reason, discarded_at IS NOT NULL AS stamped, submitted_on::text AS d, marked_submitted_at::text AS at FROM filing WHERE id = $1`, [id])).toEqual({
      status: 'discarded',
      reason: 'Recorded for the wrong month',
      stamped: true,
      d: '2026-08-12',
      at: submittedAt,
    });
    // Discarded for good, and never deleted.
    await expect(inOrganization(t.app, orgA, (client) => client.query(`UPDATE filing SET status = 'submitted' WHERE id = $1`, [id]))).rejects.toThrow(/marie:filing_transition/);
    await expect(inOrganization(owner, orgA, (client) => client.query(`DELETE FROM filing WHERE id = $1`, [id]))).rejects.toThrow(/marie:filing_kept/);
    // The period is free for a new record.
    await external(orgA, { start: '2026-07-01', end: '2026-07-31' });
  });

  it('keeps a filing of MARIE from carrying the fields of an external one', async () => {
    await expect(
      inA((client) =>
        client.query(
          `INSERT INTO filing (organization_id, form_key, form_version, period_kind, period_start, period_end, prepared_by_actor_type, prepared_by_actor_id, external_note, summary)
           VALUES ($1, 'X:RET', '1', 'month', '2026-10-01', '2026-10-31', 'user', 'test-user', 'note', '[]'::jsonb)`,
          [orgA],
        ),
      ),
    ).rejects.toThrow(/filing_status_fields/);
    // A filing of MARIE is prepared and submitted as before, and cannot be withdrawn as one that was filed elsewhere.
    const id = await inA(async (client) => (await client.query<{ id: string }>(
      `INSERT INTO filing (organization_id, form_key, form_version, period_kind, period_start, period_end, prepared_by_actor_type, prepared_by_actor_id, summary)
       VALUES ($1, 'X:RET', '1', 'month', '2026-10-01', '2026-10-31', 'user', 'test-user', '[]'::jsonb) RETURNING id`, [orgA])).rows[0]?.id as string);
    await expect(inA((client) => client.query(`UPDATE filing SET status = 'discarded', withdrawn_reason = 'x' WHERE id = $1`, [id]))).rejects.toThrow(/filing_status_fields/);
    await inA((client) => client.query(`UPDATE filing SET status = 'submitted', submitted_on = '2026-11-10', marked_submitted_by_actor_type = 'user', marked_submitted_by_actor_id = 'test-user' WHERE id = $1`, [id]));
    await expect(inA((client) => client.query(`UPDATE filing SET status = 'superseded' WHERE id = $1`, [id]))).resolves.toBeDefined();
  });

  it('locks its period like a submitted filing, says it was filed in another system, and unlocks when withdrawn', async () => {
    const period = { start: '2025-04-01', end: '2025-06-30' };
    const inside = await draft('2025-05-20');
    const pointedInside = await draft('2025-08-01', '2025-06-15');
    const outside = await draft('2025-07-01');
    const id = await external(orgA, period, { kind: 'quarter' });
    for (const entry of [inside, pointedInside]) {
      const failure = await post(entry).then(() => undefined, (error: Error) => error);
      expect(failure?.message).toMatch(/marie:period_filed/);
      expect(failure?.message).toContain('filed in another system on 2026-08-12');
      expect(failure?.message).not.toMatch(/correction/);
      expect(await one(`SELECT status, sequence_no FROM journal_entry WHERE id = $1`, [entry])).toEqual({ status: 'draft', sequence_no: null });
    }
    await post(outside);
    await withdraw(orgA, id, 'Not filed after all');
    await post(inside);
    await post(pointedInside);
  });

  it('keeps tenants apart', async () => {
    const id = await external(orgA, { start: '2025-10-01', end: '2025-10-31' });
    expect(await inOrganization(t.app, orgB, (client) => client.query(`SELECT id FROM filing WHERE id = $1`, [id]))).toMatchObject({ rowCount: 0 });
    expect(await inOrganization(t.app, orgB, (client) => client.query(`UPDATE filing SET status = 'discarded', withdrawn_reason = 'x' WHERE id = $1`, [id]))).toMatchObject({ rowCount: 0 });
    await expect(external(orgB, { start: '2025-10-01', end: '2025-10-31' }, { actor: 'test-user' })).resolves.toBeDefined();
    expect(await one(`SELECT status FROM filing WHERE id = $1`, [id])).toEqual({ status: 'submitted' });
    // The row of another organization cannot be written for this one.
    await expect(
      inOrganization(t.app, orgB, (client) =>
        client.query(
          `INSERT INTO filing (organization_id, origin, status, form_key, form_version, period_kind, period_start, period_end, prepared_by_actor_type, prepared_by_actor_id,
                               submitted_on, marked_submitted_by_actor_type, marked_submitted_by_actor_id, summary)
           VALUES ($1, 'external', 'submitted', 'X:RET', '1', 'month', '2025-11-01', '2025-11-30', 'user', 'test-user', '2026-08-12', 'user', 'test-user', '[]'::jsonb)`,
          [orgA],
        ),
      ),
    ).rejects.toThrow();
  });
});

describe.skipIf(!databaseTestsEnabled)('external filings with the Austrian module (commands on PostgreSQL)', () => {
  const SCOPES = new Set(['ledger:read', 'ledger:write', 'ledger:post', 'filings:write', 'import:write']);
  const user = (id: string): Actor => ({ type: 'user', id, scopes: SCOPES });
  const std = 'AT:vat.standard';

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

  async function setUp(o: Org) {
    await run(o, 'chart.install_template', { locale: 'de-AT', accounts: austria.chart.template('AT:standard', '2026-03-15'), systemAccounts: austria.chart.systemAccounts('AT:standard') });
    await run(o, 'tax_profile.set', { validFrom: '2026-01-01', vatScheme: 'AT:standard', vatBasis: 'cash', vatFilingFrequency: 'monthly', profitVatTreatment: 'net' });
  }
  async function book(o: Org, net: number, tax: number, paymentDate: string, post = true) {
    const booked = await run(o, 'booking.record_income', {
      paymentDate,
      paymentAccount: 'bank',
      description: `income ${net}`,
      lines: [{ accountId: await accountId(o, 'AT:ea.revenue_services'), taxCodeKey: std, net, tax }],
    });
    return post ? run(o, 'journal.post', { id: booked['entry'].id }) : booked['entry'];
  }

  beforeAll(async () => {
    t = await createTestDatabase();
    const make = async (name: string): Promise<Org> => {
      const created = await createOrganization(t.db, { name, country: 'AT', baseCurrency: 'EUR', ownerEmail: `${name}@example.test`, ownerName: name });
      return { id: created.organizationId, user: created.ownerUserId };
    };
    org = await make('elsewhere');
    other = await make('other');
    const countries = new CountryRegistry();
    countries.register(austria);
    const registry = new CommandRegistry();
    registerLedgerCommands(registry);
    registerTaxProfileCommands(registry, countries);
    registerBookingCommands(registry, countries);
    registerVatReturnCommands(registry, countries);
    registerImportCommands(registry);
    expect(registry.problems()).toEqual([]);
    executor = new CommandExecutor({ registry, unitOfWork: new PgUnitOfWork(t.db) });
    await setUp(org);
    await setUp(other);
  });
  afterAll(async () => {
    await t.drop();
  });

  let july: Record<string, any>;
  let julyEntry: Record<string, any>;

  it('records July 2026 as filed elsewhere with the form of the country module, and lists it', async () => {
    julyEntry = await book(org, 1000_00, 200_00, '2026-07-03');
    july = await run(org, 'vat_return.record_external', { period: month(7), submittedOn: '2026-08-12', reference: 'FON-OLD', note: 'sevdesk' });
    expect(july).toMatchObject({
      origin: 'external',
      status: 'submitted',
      formKey: 'AT:U30',
      formVersion: '2026',
      period: { kind: 'month', from: '2026-07-01', to: '2026-07-31' },
      submittedOn: '2026-08-12',
      submissionReference: 'FON-OLD',
      note: 'sevdesk',
      markedSubmittedBy: { type: 'user', id: org.user },
    });
    expect(await run(org, 'vat_return.get', { filingId: july['id'] })).toMatchObject({ origin: 'external', lines: [], summary: [] });
    expect((await run(org, 'vat_return.list', { status: 'submitted' }))['filings']).toHaveLength(1);
    expect(await rows(`SELECT count(*)::int AS n FROM filing_line WHERE filing_id = $1`, [july['id']])).toEqual([{ n: 0 }]);
    // Audited like any command.
    expect((await rows(`SELECT count(*)::int AS n FROM audit_event WHERE organization_id = $1 AND command = 'vat_return.record_external'`, [org.id]))[0].n).toBe(1);
  });

  it('refuses a second record, a date in the future, a period outside the knowledge of the module', async () => {
    expect(await refused(org, 'vat_return.record_external', { period: month(7), submittedOn: '2026-08-13' })).toMatchObject({ code: 'period_already_filed' });
    expect(await refused(org, 'vat_return.record_external', { period: { kind: 'quarter', year: 2026, quarter: 3 }, submittedOn: '2026-11-01' })).toMatchObject({ code: 'period_already_filed' });
    expect(await refused(org, 'vat_return.record_external', { period: month(8), submittedOn: '2026-12-31' })).toMatchObject({ code: 'invalid_submission_date' });
    expect(await refused(org, 'vat_return.record_external', { period: month(8), submittedOn: '2026-08-31' })).toMatchObject({ code: 'invalid_submission_date' });
    expect(await refused(org, 'vat_return.record_external', { period: { kind: 'month', year: 2019, month: 3 }, submittedOn: '2019-04-15' })).toMatchObject({ code: 'outside_knowledge' });
    const prepared = await run(org, 'vat_return.prepare', { period: month(9) });
    expect(await refused(org, 'vat_return.record_external', { period: month(9), submittedOn: '2026-10-15' })).toMatchObject({ code: 'period_already_filed' });
    await run(org, 'vat_return.discard', { filingId: prepared['id'] });
  });

  it('locks the period: a late booking and a reversal are refused, and the message says it was filed in another system', async () => {
    const late = await book(org, 50_00, 10_00, '2026-07-25', false);
    const post = await refused(org, 'journal.post', { id: late['id'] });
    expect(post).toMatchObject({ reason: 'domain_error', code: 'period_filed' });
    expect(JSON.stringify(post)).toContain('filed in another system on 2026-08-12');
    expect(await refused(org, 'journal.reverse', { id: julyEntry['id'], entryDate: '2026-08-20' })).toMatchObject({ code: 'period_filed' });
    await run(org, 'journal.draft.discard', { id: late['id'] });
    // Another month and another organization are not affected.
    await book(org, 10_00, 2_00, '2026-08-20');
    await book(other, 10_00, 2_00, '2026-07-20');
  });

  it('computes, prepares and exports nothing for it, and starts no correction', async () => {
    for (const refusal of [
      await refused(org, 'vat_return.compute', { period: month(7) }),
      await refused(org, 'vat_return.prepare', { period: month(7) }),
      await refused(org, 'vat_return.export', { period: month(7), taxNumber: '123456789' }),
      await refused(org, 'vat_return.export', { filingId: july['id'], taxNumber: '123456789' }),
    ]) {
      expect(refusal).toMatchObject({ reason: 'domain_error', code: 'filed_elsewhere' });
      expect(JSON.stringify(refusal)).toContain('filed in another system on 2026-08-12');
    }
    expect(await refused(org, 'vat_return.start_correction', { filingId: july['id'] })).toMatchObject({ code: 'correction_of_external_not_supported' });
    const periods = (await run(org, 'vat_return.periods', { year: 2026, kind: 'month' }))['periods'] as Array<Record<string, any>>;
    expect(periods[6]).toMatchObject({ state: 'external', payable: null, hasFigures: false, filing: { origin: 'external', submittedOn: '2026-08-12' } });
    expect(periods[7]?.['state']).toBe('figures');
  });

  it('does not touch another organization', async () => {
    expect(await refused(other, 'vat_return.get', { filingId: july['id'] })).toMatchObject({ code: 'filing_not_found' });
    expect(await refused(other, 'vat_return.withdraw_external', { filingId: july['id'], reason: 'not mine' })).toMatchObject({ code: 'filing_not_found' });
    expect(await run(other, 'vat_return.compute', { period: month(7) })).toMatchObject({ filing: { active: null } });
  });

  it('withdraws the record with a reason; afterwards the period is ordinary again', async () => {
    const withdrawn = await run(org, 'vat_return.withdraw_external', { filingId: july['id'], reason: 'Filed in another month' });
    expect(withdrawn).toMatchObject({ status: 'discarded', origin: 'external', withdrawnReason: 'Filed in another month', submittedOn: '2026-08-12' });
    expect(await refused(org, 'vat_return.withdraw_external', { filingId: july['id'], reason: 'again' })).toMatchObject({ code: 'filing_wrong_status' });
    expect(await rows(`SELECT status, withdrawn_reason FROM filing WHERE id = $1`, [july['id']])).toEqual([{ status: 'discarded', withdrawn_reason: 'Filed in another month' }]);
    const late = await book(org, 50_00, 10_00, '2026-07-25');
    expect(late['status']).toBe('posted');
    const prepared = await run(org, 'vat_return.prepare', { period: month(7) });
    expect(prepared).toMatchObject({ origin: 'marie', status: 'prepared' });
    // A filing of MARIE is never withdrawn this way.
    expect(await refused(org, 'vat_return.withdraw_external', { filingId: prepared['id'], reason: 'x' })).toMatchObject({ code: 'filing_wrong_status' });
    await run(org, 'vat_return.discard', { filingId: prepared['id'] });
  });

  describe('the warning for periods before the cut-over of an import run', () => {
    const codes = (result: Record<string, any>) => (result['warnings'] as Array<{ code: string }>).map((w) => w.code);

    it('is absent without a completed run', async () => {
      expect(codes(await run(org, 'vat_return.compute', { period: month(8) }))).not.toContain('period_before_cutover');
      const started = await run(org, 'import.start_run', { sourceSystem: 'sevdesk', cutoverDate: '2026-09-01', closedThroughYear: null });
      // A run that has not finished says nothing yet.
      expect(codes(await run(org, 'vat_return.compute', { period: month(8) }))).not.toContain('period_before_cutover');
      await run(org, 'import.finish_run', { id: started['id'], status: 'completed', counts: {} });
    });

    it('is a warning for compute and prepare of a period before the cut-over in an open year, and for no other period', async () => {
      const computed = await run(org, 'vat_return.compute', { period: month(8) });
      expect(codes(computed)).toContain('period_before_cutover');
      expect(JSON.stringify(computed['warnings'])).toContain('2026-09-01');
      expect(codes(await run(org, 'vat_return.compute', { period: month(9) }))).not.toContain('period_before_cutover');
      expect(codes(await run(org, 'vat_return.prepare', { period: month(8) }))).toContain('period_before_cutover');
      // Another organization has no run.
      expect(codes(await run(other, 'vat_return.compute', { period: month(8) }))).not.toContain('period_before_cutover');
    });

    it('is absent for a year the run closed', async () => {
      const closed = await run(other, 'import.start_run', { sourceSystem: 'sevdesk', cutoverDate: '2026-09-01', closedThroughYear: 2026 });
      await run(other, 'import.finish_run', { id: closed['id'], status: 'completed', counts: {} });
      // The year is only marked in the run here; the figures of a year that is not marked as imported are still computed.
      expect(codes(await run(other, 'vat_return.compute', { period: month(8) }))).not.toContain('period_before_cutover');
    });
  });
});

describe.skipIf(!databaseTestsEnabled)('migration 0026', () => {
  it('applies on a database that holds filings of every status and keeps them as filings of MARIE', async () => {
    const fresh = await createTestDatabase({ migrations: false });
    const directory = await mkdtemp(join(tmpdir(), 'marie-migrations-0025-'));
    try {
      const files = (await readdir(MIGRATIONS_DIRECTORY)).filter((name) => name.endsWith('.sql'));
      for (const name of files.filter((file) => file < '0026')) await cp(join(MIGRATIONS_DIRECTORY, name), join(directory, name));
      const before = await migrate({ connectionString: fresh.ownerUrl, directory });
      expect(before.applied.at(-1)).toMatch(/^0025_/);

      const org = await seedOrganization(fresh.admin, 'old');
      const actor = async (work: (client: pg.PoolClient) => Promise<void>) => inOrganization(fresh.app, org, work);
      const insert = (client: pg.PoolClient, start: string, end: string) =>
        client.query<{ id: string }>(
          `INSERT INTO filing (organization_id, form_key, form_version, period_kind, period_start, period_end, prepared_by_actor_type, prepared_by_actor_id, summary)
           VALUES ($1, 'X:RET', '1', 'month', $2, $3, 'user', 'test-user', '[]'::jsonb) RETURNING id`,
          [org, start, end],
        );
      const submit = (client: pg.PoolClient, id: string) =>
        client.query(`UPDATE filing SET status = 'submitted', submitted_on = '2026-08-10', marked_submitted_by_actor_type = 'user', marked_submitted_by_actor_id = 'test-user' WHERE id = $1`, [id]);
      await actor(async (client) => {
        await insert(client, '2026-01-01', '2026-01-31'); // prepared
        const discarded = (await insert(client, '2026-02-01', '2026-02-28')).rows[0]?.id;
        await client.query(`UPDATE filing SET status = 'discarded' WHERE id = $1`, [discarded]);
        const submitted = (await insert(client, '2026-03-01', '2026-03-31')).rows[0]?.id;
        await submit(client, submitted as string);
        const superseded = (await insert(client, '2026-04-01', '2026-04-30')).rows[0]?.id;
        await submit(client, superseded as string);
        await client.query(`UPDATE filing SET status = 'superseded' WHERE id = $1`, [superseded]);
      });

      const result = await migrate({ connectionString: fresh.ownerUrl });
      expect(result.applied.slice(0, 1)).toEqual(['0026_filing_external.sql']);
      expect((await fresh.admin.query(`SELECT status, origin, external_note, withdrawn_reason FROM filing ORDER BY period_start`)).rows).toEqual([
        { status: 'prepared', origin: 'marie', external_note: null, withdrawn_reason: null },
        { status: 'discarded', origin: 'marie', external_note: null, withdrawn_reason: null },
        { status: 'submitted', origin: 'marie', external_note: null, withdrawn_reason: null },
        { status: 'superseded', origin: 'marie', external_note: null, withdrawn_reason: null },
      ]);

      // The old rules still hold for them, and the new kind works.
      await actor(async (client) => {
        const id = (await insert(client, '2026-05-01', '2026-05-31')).rows[0]?.id as string;
        await submit(client, id);
        await client.query(`UPDATE filing SET status = 'superseded' WHERE id = $1`, [id]);
      });
      await expect(
        actor(async (client) => {
          await client.query(`UPDATE filing SET status = 'prepared' WHERE period_start = '2026-03-01'`);
        }),
      ).rejects.toThrow(/marie:filing_transition/);
      await actor(async (client) => {
        await client.query(
          `INSERT INTO filing (organization_id, origin, status, form_key, form_version, period_kind, period_start, period_end, prepared_by_actor_type, prepared_by_actor_id,
                               submitted_on, marked_submitted_by_actor_type, marked_submitted_by_actor_id, summary)
           VALUES ($1, 'external', 'submitted', 'X:RET', '1', 'month', '2026-06-01', '2026-06-30', 'user', 'test-user', '2026-07-10', 'user', 'test-user', '[]'::jsonb)`,
          [org],
        );
      });
      expect((await migrate({ connectionString: fresh.ownerUrl })).applied).toEqual([]);
    } finally {
      await rm(directory, { recursive: true, force: true });
      await fresh.drop();
    }
  });
});
