/**
 * The run from the import draft on the real stack (ADR-0024, step 2c): PostgreSQL (a throw-away database), the real unit of work, the
 * Austrian module, a synthetic export in a temp folder and the job that the server process owns. The walk goes from the source and the
 * years through the mappings and the decisions to `import_draft.start_run`, waits for the job to finish and looks at what is in the
 * database; a second run creates nothing new. Needs MARIE_TEST_DATABASE_URL (pnpm test:db); skipped otherwise. The data is invented.
 */
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CommandExecutor, type Actor, type CommandContext } from '@marie/core';
import { PgUnitOfWork, createOrganization } from '@marie/db';
import { createTestDatabase, databaseTestsEnabled, type TestDatabase } from '@marie/db/testing';
import { FILE_STORE, InMemoryFileStore } from '@marie/files';
import { FIXTURE_SECRETS, openYearExport, writeExport } from '@marie/import-sevdesk/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createCommandRegistry } from './commands.js';
import { ImportDraftService } from './import-draft-service.js';
import { ImportRunJob } from './import-run-job.js';

interface Org {
  readonly id: string;
  readonly user: string;
}

describe.skipIf(!databaseTestsEnabled)('the run from the import draft on PostgreSQL', () => {
  let t: TestDatabase;
  let work: string;
  let org: Org;
  let executor: CommandExecutor;
  let scopes: ReadonlySet<string>;
  let job: ImportRunJob;
  const jobLog: string[] = [];
  let reviewKey: { sourceKind: string; sourceId: string } | undefined;

  const ctx = (): CommandContext => ({ actor: { type: 'user', id: org.user, scopes } satisfies Actor, channel: 'ui', organizationId: org.id, now: new Date() });
  const attempt = (name: string, input: unknown = {}) => executor.execute(name, input, ctx());
  const run = async (name: string, input: unknown = {}): Promise<Record<string, any>> => {
    const result = await attempt(name, input);
    if (result.status !== 'executed') throw new Error(`${name}: ${JSON.stringify(result)}`);
    return result.output as Record<string, any>;
  };
  const rows = async (sql: string, params: unknown[] = []) => (await t.admin.query(sql, params)).rows;
  const count = async (sql: string, params: unknown[] = []): Promise<number> => Number((await rows(sql, params))[0]?.n);
  const tally = async () => ({
    receipts: await count(`SELECT count(*) AS n FROM receipt WHERE organization_id = $1`, [org.id]),
    entries: await count(`SELECT count(*) AS n FROM journal_entry WHERE organization_id = $1`, [org.id]),
    references: await count(`SELECT count(*) AS n FROM external_reference WHERE organization_id = $1`, [org.id]),
    transactions: await count(`SELECT count(*) AS n FROM bank_transaction WHERE organization_id = $1`, [org.id]),
    matches: await count(`SELECT count(*) AS n FROM bank_match WHERE organization_id = $1`, [org.id]),
    files: await count(`SELECT count(*) AS n FROM file WHERE organization_id = $1`, [org.id]),
  });
  const finish = async (): Promise<Record<string, any>> => {
    for (let i = 0; i < 600; i += 1) {
      const status = await run('import_draft.run_status');
      if (status['state'] === 'finished' || status['state'] === 'failed') return status;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    throw new Error('the run did not finish');
  };

  beforeAll(async () => {
    t = await createTestDatabase();
    work = await mkdtemp(join(tmpdir(), 'marie-import-run-db-'));
    const service = new ImportDraftService({ root: work, today: () => '2026-11-29' });
    job = new ImportRunJob({ importDraft: service, log: (line) => jobLog.push(line) });
    const { registry } = createCommandRegistry({ importDraft: service, importRun: job });
    scopes = new Set(registry.list().map((command) => command.scope));
    executor = new CommandExecutor({ registry, unitOfWork: new PgUnitOfWork(t.db, [[FILE_STORE, new InMemoryFileStore()]]) });
    job.attach(executor);
    const created = await createOrganization(t.db, { name: 'Run Org', country: 'AT', baseCurrency: 'EUR', ownerEmail: 'run@example.test', ownerName: 'Run' });
    org = { id: created.organizationId, user: created.ownerUserId };
    await writeExport(join(work, org.id, 'open-year'), openYearExport());
    await run('chart.install_country_template', { vatScheme: 'AT:standard', on: '2026-03-15' });
    await run('tax_profile.set', { validFrom: '2026-01-01', vatScheme: 'AT:standard', vatBasis: 'cash', vatFilingFrequency: 'monthly', profitVatTreatment: 'net' });
  });
  afterAll(async () => {
    await rm(work, { recursive: true, force: true });
    await t?.drop();
  });

  it('walks from the source to the decisions, and the run is refused until every document is decided', async () => {
    await run('import_draft.set_source', { exportName: 'open-year' });
    await run('import_draft.set_scope', { cutoverDate: '2026-11-30', closedThroughYear: 2025, assumeBaseCurrency: false });
    const bank = (await run('import_draft.bank_mapping'))['mapping'];
    bank.checkAccounts[0].target = 'bank_account';
    bank.checkAccounts[1].target = 'cash';
    expect(await run('import_draft.set_bank_mapping', { mapping: bank })).toMatchObject({ state: 'ok' });
    const form = await run('import_draft.account_mapping');
    const combinations = form['rows'].map((entry: any) => ({ ...entry['row'], category: entry['categories'][0].key, taxCodeKey: entry['taxCodes'][0]?.key ?? null }));
    expect(await run('import_draft.set_account_mapping', { mapping: { version: 2, until: form['until'], closedThrough: form['closedThroughYear'], combinations } })).toMatchObject({ state: 'ok' });
    expect(await run('import_draft.set_invoice_mapping', { mapping: { version: 1, until: '2026-11-30', closedThrough: 2025, combinations: [] } })).toMatchObject({ state: 'ok' });

    const result = await attempt('import_draft.start_run', { confirmClosedThroughYear: 2025 });
    expect(result).toMatchObject({ status: 'rejected', code: 'import_run_undecided' });
    expect(job.status(org.id)).toBeUndefined();
    expect(await count(`SELECT count(*) AS n FROM import_run WHERE organization_id = $1`, [org.id])).toBe(0);

    // one document comes in as a receipt for review; every other is left out
    const listed = await run('import_draft.list_exceptions', { limit: 500 });
    const reviewable = (listed['items'] as any[]).find((item) => item.choices.includes('as_receipt_for_review'));
    expect(reviewable, 'the export has a voucher that may come in as a receipt for review').toBeDefined();
    reviewKey = { sourceKind: reviewable.sourceKind, sourceId: reviewable.sourceId };
    await run('import_draft.decide', { decisions: [{ ...reviewKey, reason: reviewable.reason, choice: 'as_receipt_for_review' }] });
    for (const group of listed['groups'] as Array<{ reason: string; waiting: { total: number } }>) {
      await run('import_draft.decide', { reason: group.reason, choice: 'leave_out' });
      if (group.waiting.total > 0) await run('import_draft.decide', { reason: group.reason, choice: 'leave_out', waiting: true });
    }
    expect((await run('import_draft.get'))['undecided']).toBe(0);
    expect((await run('import_draft.run_status'))['state']).toBe('idle');
  });

  it('runs through the job: the answer is immediate, the work finishes, and the run is completed', async () => {
    expect(await run('import_draft.start_run', { confirmClosedThroughYear: 2025 })).toEqual({ started: true });
    const done = await finish();
    expect(done).toMatchObject({ state: 'finished', origin: 'memory', failure: null, report: { mode: 'applied', closedThroughYear: 2025, applied: { status: 'completed' } } });
    expect(done['progress'].length).toBeGreaterThan(0);
    expect(done['run']).toMatchObject({ status: 'completed', closedThroughYear: 2025 });
    const runs = await rows(`SELECT status, counts FROM import_run WHERE organization_id = $1`, [org.id]);
    expect(runs).toHaveLength(1);
    expect(runs[0]?.status).toBe('completed');
    // counts of the decisions by choice are on the run, nothing of the source
    expect(runs[0]?.counts.decisions).toMatchObject({ leave_out: expect.any(Number), as_receipt_for_review: 1 });
    expect(await rows(`SELECT actor_type, actor_id FROM audit_event WHERE organization_id = $1 AND command = 'import.start_run'`, [org.id])).toEqual([{ actor_type: 'user', actor_id: org.user }]);
    expect(await rows(`SELECT DISTINCT entry ->> 'channel' AS channel FROM audit_event WHERE organization_id = $1 AND command = 'receipt.import_open'`, [org.id])).toEqual([{ channel: 'job' }]);
  });

  it('has made the receipts and entries, and the document decided as a receipt for review is a receipt in review', async () => {
    const t0 = await tally();
    expect(t0.receipts).toBeGreaterThan(0);
    expect(t0.entries).toBeGreaterThan(0);
    const ref = (await rows(`SELECT target_id FROM external_reference WHERE organization_id = $1 AND source_system = 'sevdesk' AND source_kind = $2 AND source_id = $3`, [org.id, reviewKey?.sourceKind, reviewKey?.sourceId]))[0];
    expect(ref).toBeDefined();
    const receipt = await run('receipt.get', { id: ref?.target_id });
    expect(receipt['status']).toBe('needs_review');
    expect(await run('audit.verify')).toMatchObject({ intact: true });
  });

  it('creates nothing new when started again, and the commands of the draft, the run, the counts and the job log hold nothing of the source', async () => {
    const before = await tally();
    expect(await run('import_draft.start_run', { confirmClosedThroughYear: 2025 })).toEqual({ started: true });
    expect(await finish()).toMatchObject({ state: 'finished' });
    expect(await tally()).toEqual(before);
    expect(await count(`SELECT count(*) AS n FROM import_run WHERE organization_id = $1 AND status = 'completed'`, [org.id])).toBe(2);
    const audit = JSON.stringify(await rows(`SELECT command, entry -> 'input' AS input, entry -> 'output' AS output FROM audit_event WHERE organization_id = $1 AND (command LIKE 'import_draft.%' OR command IN ('import.start_run', 'import.finish_run'))`, [org.id]));
    const text = audit + jobLog.join('\n') + JSON.stringify(await rows(`SELECT counts FROM import_run WHERE organization_id = $1`, [org.id]));
    for (const secret of FIXTURE_SECRETS) expect(text, secret).not.toContain(secret);
    expect(text).not.toContain('RN-70');
    expect(jobLog.some((line) => line.startsWith('[import] run finished'))).toBe(true);
  });
});
