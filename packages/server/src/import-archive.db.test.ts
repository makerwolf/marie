/**
 * `import_draft.archive_invoices` on the real stack (ADR-0067, section 3): an import that was run without the invoice archive, then the archive only.
 * Needs MARIE_TEST_DATABASE_URL (pnpm test:db); skipped otherwise. The data is invented.
 */
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CommandExecutor, type Actor, type CommandContext } from '@marie/core';
import { PgUnitOfWork, createOrganization } from '@marie/db';
import { createTestDatabase, databaseTestsEnabled, type TestDatabase } from '@marie/db/testing';
import { FILE_STORE, InMemoryFileStore } from '@marie/files';
import { openYearExport, writeExport, writeManifestFor } from '@marie/import-sevdesk/testing';
import { applyPlan } from '@marie/import-sevdesk';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createCommandRegistry } from './commands.js';
import { ImportDraftService } from './import-draft-service.js';
import { ImportRunJob } from './import-run-job.js';

interface Org {
  readonly id: string;
  readonly user: string;
}

describe.skipIf(!databaseTestsEnabled)('the invoice archive written after a finished import, on PostgreSQL', () => {
  let t: TestDatabase;
  let work: string;
  let org: Org;
  let executor: CommandExecutor;
  let scopes: ReadonlySet<string>;
  let job: ImportRunJob;
  const jobLog: string[] = [];

  const ctx = (): CommandContext => ({ actor: { type: 'user', id: org.user, scopes } satisfies Actor, channel: 'ui', organizationId: org.id, now: new Date() });
  const attempt = (name: string, input: unknown = {}) => executor.execute(name, input, ctx());
  const run = async (name: string, input: unknown = {}): Promise<Record<string, any>> => {
    const result = await attempt(name, input);
    if (result.status !== 'executed') throw new Error(`${name}: ${JSON.stringify(result)}`);
    return result.output as Record<string, any>;
  };
  const rows = async (sql: string, params: unknown[] = []) => (await t.admin.query(sql, params)).rows;
  const count = async (sql: string, params: unknown[] = []): Promise<number> => Number((await rows(sql, params))[0]?.n);
  const tally = async () => {
    const of = (table: string) => count(`SELECT count(*) AS n FROM ${table} WHERE organization_id = $1`, [org.id]);
    return {
      entries: await of('journal_entry'),
      accounts: await of('account'),
      contacts: await of('contact'),
      receipts: await of('receipt'),
      runs: await of('import_run'),
      years: await rows(`SELECT year, status FROM fiscal_period WHERE organization_id = $1 ORDER BY year`, [org.id]),
    };
  };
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
    job = new ImportRunJob({ importDraft: service, log: (line) => jobLog.push(line), apply: (plan, ports, options) => applyPlan({ ...plan, archivedInvoices: [] }, ports, options) });
    const { registry } = createCommandRegistry({ importDraft: service, importRun: job });
    scopes = new Set(registry.list().map((command) => command.scope));
    executor = new CommandExecutor({ registry, unitOfWork: new PgUnitOfWork(t.db, [[FILE_STORE, new InMemoryFileStore()]]) });
    job.attach(executor);
    const created = await createOrganization(t.db, { name: 'Run Org', country: 'AT', baseCurrency: 'EUR', ownerEmail: 'run@example.test', ownerName: 'Run' });
    org = { id: created.organizationId, user: created.ownerUserId };
    const exported = openYearExport((b) => {
        // a paid voucher of a closed year with a position the old system marked as an asset
        b.voucher({ id: 9500, date: '2024-06-01', positions: [{ account: 101, rate: 20, net: 100000 }] });
        b.transaction(9501, 201, '2024-06-05', { amount: -120000 }).link({ object: 'Voucher', documentId: 9500, transaction: 9501, amount: 120000, date: '2024-06-05' });
        b.invoice({ id: 9001, date: '2025-03-01', status: '200', positions: [{ rate: 20, net: 10000 }], extra: { header: 'Sommerfest' } });
        b.transaction(9101, 201, '2025-03-10', { amount: 12000 }).link({ object: 'Invoice', documentId: 9001, transaction: 9101, amount: 12000, date: '2025-03-10' });
        b.invoice({ id: 9002, date: '2024-04-01', status: '200', positions: [{ rate: 20, net: 2000 }] });
    });
    const marked = exported.resources.voucherPositions.find((row) => (row as { voucher: { id: string } }).voucher.id === '9500') as { id: string; isAsset: string };
    marked.isAsset = '1';
    await writeExport(join(work, org.id, 'open-year'), exported);
    await writeFile(
      join(work, org.id, 'open-year', 'undocumented_Asset.json'),
      JSON.stringify({ total: 1, objects: [{ id: '1', name: 'Zzyzx Gerät', acquisitionDate: '2024-06-01T00:00:00+02:00', purchasePrice: '1000.00', usefulLife: '5', voucherPos: { id: marked.id, objectName: 'VoucherPos' } }] }),
    );
    // sealed again, with the file added
    await writeManifestFor(join(work, org.id, 'open-year'));
    await run('chart.install_country_template', { vatScheme: 'AT:standard', on: '2026-03-15' });
    await run('tax_profile.set', { validFrom: '2026-01-01', vatScheme: 'AT:standard', vatBasis: 'cash', vatFilingFrequency: 'monthly', profitVatTreatment: 'net' });
  });
  afterAll(async () => {
    await rm(work, { recursive: true, force: true });
    await t?.drop();
  });

  const prepare = async (closedThroughYear: number) => {
    await run('import_draft.set_scope', { cutoverDate: '2026-11-30', closedThroughYear, assumeBaseCurrency: false });
  };

  it('is refused before an import was completed', async () => {
    await run('import_draft.set_source', { exportName: 'open-year' });
    await prepare(2025);
    expect(await attempt('import_draft.archive_invoices', {})).toMatchObject({ status: 'rejected', code: 'import_archive_needs_run' });
    expect((await run('import_draft.get'))['invoiceArchive']).toMatchObject({ archived: 0, available: false });
  });

  it('adds only archive rows after an import, and nothing the second time', async () => {
    const listed = await run('import_draft.list_exceptions', { limit: 500 });
    for (const group of listed['groups'] as Array<{ reason: string; waiting: { total: number } }>) {
      await run('import_draft.decide', { reason: group.reason, choice: 'leave_out' });
      if (group.waiting.total > 0) await run('import_draft.decide', { reason: group.reason, choice: 'leave_out', waiting: true });
    }
    await run('import_draft.start_run', { confirmClosedThroughYear: 2025 });
    expect(await finish()).toMatchObject({ state: 'finished', task: 'import' });
    const before = await tally();
    expect(before.entries).toBeGreaterThan(0);
    const state = (await run('import_draft.get'))['invoiceArchive'];
    expect(state).toMatchObject({ archived: 0, available: true });
    expect(state.planned).toBeGreaterThanOrEqual(2);

    // another last closed year than the run had
    await prepare(2024);
    expect(await attempt('import_draft.archive_invoices', {})).toMatchObject({ status: 'rejected', code: 'import_archive_scope_differs' });
    await prepare(2025);

    expect(await run('import_draft.archive_invoices')).toEqual({ started: true });
    const done = await finish();
    expect(done).toMatchObject({ state: 'finished', task: 'invoice_archive', failure: null, report: { applied: { invoiceArchive: { created: state.planned, refused: {} } } } });
    expect(await tally()).toEqual(before);
    expect((await run('import_draft.get'))['invoiceArchive']).toMatchObject({ planned: state.planned, archived: state.planned });
    const found = await run('archived_invoice.list', { search: 'RE-9001' });
    expect(found['total']).toBe(1);
    const invoice = await run('archived_invoice.get', { id: found['invoices'][0].id });
    expect(invoice['invoice'].fileId).not.toBeNull();
    expect(invoice['entries']).toHaveLength(1);

    const rowCount = () => count(`SELECT count(*) AS n FROM archived_invoice WHERE organization_id = $1`, [org.id]);
    const written = await rowCount();
    await run('import_draft.archive_invoices');
    expect(await finish()).toMatchObject({ state: 'finished', report: { applied: { invoiceArchive: { created: 0, existing: state.planned } } } });
    expect(await rowCount()).toBe(written);
    // a record imported before titles existed (ADR-0068): counted as missing, and filled by the same command
    expect((await run('import_draft.get'))['invoiceArchive']).toMatchObject({ titlesMissing: 0 });
    await rows(`DELETE FROM document_title WHERE organization_id = $1`, [org.id]);
    const missing = (await run('import_draft.get'))['invoiceArchive'].titlesMissing;
    expect(missing).toBeGreaterThan(0);
    await run('import_draft.archive_invoices');
    expect(await finish()).toMatchObject({ state: 'finished', report: { applied: { titles: { added: missing } } } });
    expect((await run('import_draft.get'))['invoiceArchive']).toMatchObject({ titlesMissing: 0 });
    // the details of the old asset register: stored by the run, and by the same command for a receipt imported before them
    const oldSystem = async () => ((await run('asset.take_over_candidates'))['candidates'] as Array<Record<string, any>>)[0]?.['oldSystem'];
    expect(await oldSystem()).toMatchObject({ designation: 'Zzyzx Gerät', cost: 100000, usefulLifeYears: 5, remainingValue: 100000 });
    expect((await run('import_draft.get'))['invoiceArchive']).toMatchObject({ assetDetailsMissing: 0 });
    await rows(`DELETE FROM asset_candidate_detail WHERE organization_id = $1`, [org.id]);
    expect((await run('import_draft.get'))['invoiceArchive']).toMatchObject({ assetDetailsMissing: 1 });
    await run('import_draft.archive_invoices');
    expect(await finish()).toMatchObject({ state: 'finished', report: { applied: { assetDetails: { added: 1 } } } });
    expect(await oldSystem()).toMatchObject({ designation: 'Zzyzx Gerät' });
    expect(await run('audit.verify')).toMatchObject({ intact: true });
  });
});
