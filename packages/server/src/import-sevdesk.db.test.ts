/**
 * The sevdesk import on the real stack: PostgreSQL (a throw-away database), the disk file store in a temp directory,
 * the Austrian country module and the command line. Needs MARIE_TEST_DATABASE_URL (pnpm test:db); skipped otherwise.
 * The data is invented (`@marie/import-sevdesk/testing`).
 */
import { createHash } from 'node:crypto';
import { cp, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CommandExecutor, type Actor, type CommandContext, type ExecutionResult } from '@marie/core';
import { austria } from '@marie/country-at';
import { MIGRATIONS_DIRECTORY, PgLedgerRepository, PgUnitOfWork, bindTransaction, createOrganization, migrate } from '@marie/db';
import { createTestDatabase, databaseTestsEnabled, inOrganization, seedOrganization, type TestDatabase } from '@marie/db/testing';
import { FILE_STORE } from '@marie/files';
import { applyPlan, planFromDirectory } from '@marie/import-sevdesk';
import { BANK_IBAN, ExportBuilder, FIXTURE_SECRETS, openYearExport, syntheticExport, writeExport } from '@marie/import-sevdesk/testing';
import { DiskFileStore } from '@marie/storage-disk';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createCommandRegistry } from './commands.js';
import { runImportCli } from './import-sevdesk.js';

interface Org {
  readonly id: string;
  readonly user: string;
}
interface Cli {
  readonly code: number;
  readonly out: string;
  readonly err: string;
}

describe.skipIf(!databaseTestsEnabled)('sevdesk import on PostgreSQL', () => {
  let t: TestDatabase;
  let work: string;
  let exportDir: string;
  const { registry } = createCommandRegistry();
  const scopes = new Set(registry.list().map((command) => command.scope));
  const user = (org: Org): Actor => ({ type: 'user', id: org.user, scopes });
  const ctx = (org: Org): CommandContext => ({ actor: user(org), channel: 'job', organizationId: org.id, now: new Date() });
  const store = () => new DiskFileStore({ root: join(work, 'files') });

  const newOrg = async (name: string): Promise<Org> => {
    const created = await createOrganization(t.db, { name, country: 'AT', baseCurrency: 'EUR', ownerEmail: `${name.toLowerCase().replace(/\W/g, '')}@example.test`, ownerName: name });
    return { id: created.organizationId, user: created.ownerUserId };
  };
  const executor = () => new CommandExecutor({ registry, unitOfWork: new PgUnitOfWork(t.db, [[FILE_STORE, store()]]) });
  const run = async (org: Org, name: string, input: unknown = {}): Promise<Record<string, any>> => {
    const result = await executor().execute(name, input, ctx(org));
    if (result.status !== 'executed') throw new Error(`${name}: ${JSON.stringify(result)}`);
    return result.output as Record<string, any>;
  };
  const refused = async (org: Org, name: string, input: unknown) => {
    const result = await executor().execute(name, input, ctx(org));
    if (result.status !== 'rejected') throw new Error(`${name} was not rejected: ${JSON.stringify(result)}`);
    return result;
  };
  const rows = async (sql: string, params: unknown[] = []) => (await t.admin.query(sql, params)).rows;
  const count = async (sql: string, params: unknown[] = []): Promise<number> => Number((await rows(sql, params))[0]?.n);

  const cli = async (org: Org | null, extra: string[] = [], options: { dir?: string; until?: string; closedThrough?: string; database?: TestDatabase } = {}): Promise<Cli> => {
    let out = '';
    let err = '';
    const args = ['--export-dir', options.dir ?? exportDir, '--until', options.until ?? '2026-01-01', '--closed-through', options.closedThrough ?? '2025', ...extra];
    if (org !== null) args.push('--leave-out-undecided', '--database-url', (options.database ?? t).appUrl, '--file-dir', join(work, 'files'), '--organization-id', org.id, '--user-id', org.user);
    const code = await runImportCli(args, { env: {}, out: (text) => (out += text), err: (text) => (err += text), today: () => '2026-11-26' });
    return { code, out, err };
  };
  /** The entries of an organization as a comparable shape: date and the amounts of the lines. */
  const shapeOf = async (org: Org) =>
    (
      await rows(
        `SELECT e.entry_date::text AS date, array_agg(l.amount ORDER BY l.position) AS amounts
         FROM journal_entry e JOIN journal_line l ON l.entry_id = e.id WHERE e.organization_id = $1 GROUP BY e.id`,
        [org.id],
      )
    )
      .map((row) => `${row.date}:${row.amounts.join(',')}`)
      .sort();

  beforeAll(async () => {
    t = await createTestDatabase();
    work = await mkdtemp(join(tmpdir(), 'marie-import-'));
    exportDir = join(work, 'export');
    await writeExport(exportDir, syntheticExport());
  });
  afterAll(async () => {
    await t.drop();
    await rm(work, { recursive: true, force: true });
  });

  describe('a complete import', () => {
    let org: Org;
    let first: Cli;

    beforeAll(async () => {
      org = await newOrg('Importing Org');
      first = await cli(org, ['--report', join(work, 'report-first.json')]);
    });

    it('finishes and reports codes and counts only: nothing of the source on the console or in the report file', async () => {
      expect(first.err).toBe('');
      expect(first.code).toBe(0);
      expect(first.out).toContain('Applied (completed)');
      const report = await readFile(join(work, 'report-first.json'), 'utf8');
      for (const secret of FIXTURE_SECRETS) {
        expect(first.out, secret).not.toContain(secret);
        expect(report, secret).not.toContain(secret);
      }
      expect(JSON.parse(report)).toMatchObject({ mode: 'applied', applied: { status: 'completed', accounts: { created: 9 }, receipts: { created: 12 }, entries: { created: 14 } } });
    });

    it('imports the entries as posted, balanced, from the import, with the tax information of the source and no tax code of a module', async () => {
      const entries = await rows(`SELECT id, status, source_type, sequence_no, posted_by_actor_type FROM journal_entry WHERE organization_id = $1`, [org.id]);
      expect(entries).toHaveLength(14);
      for (const entry of entries) expect(entry).toMatchObject({ status: 'posted', source_type: 'import', posted_by_actor_type: 'user' });
      expect(entries.map((entry) => Number(entry.sequence_no)).sort((a, b) => a - b)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14]);
      expect(await count(`SELECT count(*) AS n FROM (SELECT entry_id FROM journal_line WHERE organization_id = $1 GROUP BY entry_id, currency HAVING sum(amount) <> 0) x`, [org.id])).toBe(0);
      expect((await rows(`SELECT DISTINCT tax_code FROM journal_line WHERE organization_id = $1 AND tax_code IS NOT NULL`, [org.id])).map((row) => row.tax_code)).toEqual(['imported']);
      // rate, base and tax stay on the lines
      const line = (await rows(`SELECT tax_rate_bp, tax_base_amount, tax_amount, amount FROM journal_line l JOIN journal_entry e ON e.id = l.entry_id WHERE l.organization_id = $1 AND e.entry_date = '2024-03-10' AND l.tax_code IS NOT NULL`, [org.id]))[0];
      expect(line).toMatchObject({ tax_rate_bp: 2000, tax_base_amount: 10000, tax_amount: 2000, amount: 10000 });
    });

    it('imports the accounts under their original names, imported, archived and hidden, with the original number as external reference', async () => {
      const accounts = await rows(`SELECT name, origin, active, visible_in_simple_mode FROM account WHERE organization_id = $1 ORDER BY key`, [org.id]);
      expect(accounts).toHaveLength(9);
      for (const account of accounts) expect(account).toMatchObject({ origin: 'import', active: false, visible_in_simple_mode: false });
      expect(accounts.map((account) => account.name)).toEqual(expect.arrayContaining(['Zzyzx Papier', 'Quux Beratung', 'Plugh Reisen', 'Fixture Bank Alpha', 'Fixture Cash Desk']));
      expect((await rows(`SELECT source_number FROM external_reference WHERE organization_id = $1 AND source_kind = 'booking_account' AND source_id = '101:expense'`, [org.id]))[0]?.source_number).toBe('6000');
    });

    it('imports every voucher as a receipt with its original file, frozen, linked to its entries (several, or none)', async () => {
      const receipts = await rows(`SELECT id, status, origin, journal_entry_id, document_number FROM receipt WHERE organization_id = $1`, [org.id]);
      // the eleven vouchers, and the draft voucher of 2024 (a closed year, ADR-0042): a receipt in review with its file, nothing booked
      expect(receipts).toHaveLength(13);
      const draft = receipts.filter((receipt) => receipt.status === 'needs_review');
      expect(draft).toHaveLength(1);
      expect(draft[0]).toMatchObject({ origin: 'import', journal_entry_id: null, document_number: 'RN-5006' });
      for (const receipt of receipts.filter((receipt) => receipt.status !== 'needs_review')) expect(receipt).toMatchObject({ status: 'imported', origin: 'import', journal_entry_id: null });
      expect(await count(`SELECT count(*) AS n FROM receipt_file WHERE organization_id = $1`, [org.id])).toBe(9);
      expect(await count(`SELECT count(*) AS n FROM file WHERE organization_id = $1 AND source = 'import'`, [org.id])).toBe(11); // and two PDFs of the invoice archive
      const twoStep = receipts.find((receipt) => receipt.document_number === 'RN-5002');
      const detail = await run(org, 'receipt.get', { id: twoStep.id });
      expect(detail['entries']).toHaveLength(2);
      expect(detail['lines']).toHaveLength(2);
      // paid half before the cut-over: one entry; an unpaid voucher is not a receipt at all
      const partly = receipts.find((receipt) => receipt.document_number === 'RN-5020');
      expect((await run(org, 'receipt.get', { id: partly.id }))['entries']).toHaveLength(1);
      expect(receipts.find((receipt) => receipt.document_number === 'RN-5005')).toBeUndefined();
      // the bytes are in the store, under the organization, and read back as they were
      const file = await run(org, 'receipt.get_file', { receiptId: twoStep.id });
      expect(Buffer.from(file['contentBase64'], 'base64')).toEqual(await readFile(join(exportDir, 'files', 'voucher-5002.png')));
      expect((await readdir(join(work, 'files', org.id))).length).toBeGreaterThan(0);
      // frozen for the commands too
      expect((await refused(org, 'receipt.update', { id: twoStep.id, supplierName: 'Other' })).code).toBe('frozen');
    });

    it('closes the imported years, refuses posting into them, and refuses to compute a VAT return for them', async () => {
      expect(await rows(`SELECT year, status, imported FROM fiscal_period WHERE organization_id = $1 ORDER BY year`, [org.id])).toEqual([2023, 2024, 2025].map((year) => ({ year, status: 'closed', imported: true })));
      await run(org, 'account.create', { key: 'bank', name: 'Bank', kind: 'asset' });
      await run(org, 'account.create', { key: 'sales', name: 'Sales', kind: 'income' });
      const [bank, sales] = ((await run(org, 'account.list', { activeOnly: true }))['accounts'] as Array<{ id: string }>).map((account) => account.id);
      const lines = [
        { accountId: bank, amount: 100, currency: 'EUR' },
        { accountId: sales, amount: -100, currency: 'EUR' },
      ];
      const late = await run(org, 'journal.draft.create', { entryDate: '2024-06-01', description: 'Late', lines });
      expect((await refused(org, 'journal.post', { id: late['id'] })).code).toBe('period_closed');
      await run(org, 'journal.draft.discard', { id: late['id'] });
      for (const period of [{ kind: 'month', year: 2025, month: 3 }, { kind: 'quarter', year: 2024, quarter: 2 }]) {
        const result = await refused(org, 'vat_return.compute', { period });
        expect(result.code).toBe('imported_year');
        expect(result.details).toMatch(/imported year: no filings are computed/i);
        expect((await refused(org, 'vat_return.prepare', { period })).code).toBe('imported_year');
        expect((await refused(org, 'vat_return.export', { period, taxNumber: '123456789' })).code).toBe('imported_year');
      }
    });

    it('feeds no filing: the tax lines query leaves imported entries out, native entries stay in', async () => {
      const taxLines = (): Promise<{ lines: unknown[]; latest: string | null }> =>
        t.db.transaction().execute(async (trx) => {
          await bindTransaction(trx, org.id, user(org));
          const ledger = new PgLedgerRepository(trx, org.id);
          return { lines: [...(await ledger.listTaxLines({ from: '2000-01-01', to: '2030-12-31' }))], latest: await ledger.latestTaxedPostedEntryDate() };
        });
      expect(await taxLines()).toEqual({ lines: [], latest: null });
      const [bank, sales] = ((await run(org, 'account.list', { activeOnly: true }))['accounts'] as Array<{ id: string; key: string }>).filter((account) => ['bank', 'sales'].includes(account.key)).map((account) => account.id);
      const draft = await run(org, 'journal.draft.create', {
        entryDate: '2026-03-01',
        description: 'Native entry with tax',
        lines: [
          { accountId: bank, amount: 120, currency: 'EUR' },
          { accountId: sales, amount: -120, currency: 'EUR', tax: { code: 'AT:vat.standard', rateBp: 2000, baseAmount: 100, amount: 20, pointDate: '2026-03-01' } },
        ],
      });
      await run(org, 'journal.post', { id: draft['id'] });
      const after = await taxLines();
      expect(after.lines).toHaveLength(1);
      expect(after.latest).toBe('2026-03-01');
    });

    it('keeps the audit chain intact, with every record made by a command of the importing user', async () => {
      expect(await run(org, 'audit.verify')).toMatchObject({ intact: true, firstBrokenSeq: null });
      const commands = await rows(`SELECT command, count(*)::int AS n FROM audit_event WHERE organization_id = $1 AND actor_id = $2 GROUP BY command`, [org.id, org.user]);
      const by = Object.fromEntries(commands.map((row) => [row.command, row.n]));
      expect(by).toMatchObject({ 'import.start_run': 1, 'import.finish_run': 1, 'import.account': 9, 'receipt.import': 12, 'import.entry': 14, 'fiscal_year.close': 3 });
      // the document is in the store, not in the log
      const logged = await rows(`SELECT entry FROM audit_event WHERE organization_id = $1 AND command = 'receipt.import' LIMIT 1`, [org.id]);
      expect(JSON.stringify(logged[0]?.entry)).not.toContain('contentBase64');
    });

    it('records the run with its counts', async () => {
      const [runRow] = await rows(`SELECT source_system, cutover_date::text AS cutover, status, started_by_actor_id, counts FROM import_run WHERE organization_id = $1`, [org.id]);
      expect(runRow).toMatchObject({ source_system: 'sevdesk', cutover: '2026-01-01', status: 'completed', started_by_actor_id: org.user });
      expect((await rows(`SELECT closed_through_year FROM import_run WHERE organization_id = $1`, [org.id]))[0]?.closed_through_year).toBe(2025);
      expect(runRow.counts).toMatchObject({ accounts: { created: 9, existing: 0 }, receipts: { created: 12 }, entries: { created: 14 }, yearsClosed: [2023, 2024, 2025] });
    });

    it('keeps the hash of the manifest on the run, in import.list_runs and in the audit log', async () => {
      const manifestSha256 = createHash('sha256').update(await readFile(join(exportDir, 'manifest.json'))).digest('hex');
      expect(first.out).toMatch(/^Manifest: ok \(\d+ files unchanged since they were fetched\)\./m);
      expect(first.out).not.toContain(manifestSha256);
      expect((await rows(`SELECT manifest_sha256 FROM import_run WHERE organization_id = $1`, [org.id]))[0]?.manifest_sha256).toBe(manifestSha256);
      expect((await run(org, 'import.list_runs', {}))['runs']).toEqual([expect.objectContaining({ status: 'completed', manifestSha256, closedThroughYear: 2025 })]);
      const logged = await rows(`SELECT entry FROM audit_event WHERE organization_id = $1 AND command = 'import.start_run'`, [org.id]);
      expect(JSON.stringify(logged[0]?.entry)).toContain(manifestSha256);
      expect(JSON.stringify(logged[0]?.entry)).toContain('"closedThroughYear":2025');
    });

    it('imports nothing twice on a second run, and writes nothing but its own run record', async () => {
      const before = { entries: await count(`SELECT count(*) AS n FROM journal_entry WHERE organization_id = $1`, [org.id]), receipts: await count(`SELECT count(*) AS n FROM receipt WHERE organization_id = $1`, [org.id]), refs: await count(`SELECT count(*) AS n FROM external_reference WHERE organization_id = $1`, [org.id]), files: await count(`SELECT count(*) AS n FROM file WHERE organization_id = $1`, [org.id]), events: await count(`SELECT count(*) AS n FROM audit_event WHERE organization_id = $1`, [org.id]) };
      const second = await cli(org);
      expect(second).toMatchObject({ code: 0, err: '' });
      expect(second.out).toContain('0 created, 9 already there');
      expect(second.out).toContain('0 created, 12 already there');
      expect(second.out).toContain('0 created, 14 already there');
      expect(await count(`SELECT count(*) AS n FROM journal_entry WHERE organization_id = $1`, [org.id])).toBe(before.entries);
      expect(await count(`SELECT count(*) AS n FROM receipt WHERE organization_id = $1`, [org.id])).toBe(before.receipts);
      expect(await count(`SELECT count(*) AS n FROM external_reference WHERE organization_id = $1`, [org.id])).toBe(before.refs);
      expect(await count(`SELECT count(*) AS n FROM file WHERE organization_id = $1`, [org.id])).toBe(before.files);
      expect(await count(`SELECT count(*) AS n FROM audit_event WHERE organization_id = $1`, [org.id])).toBe(before.events + 2);
      expect(await count(`SELECT count(*) AS n FROM import_run WHERE organization_id = $1 AND status = 'completed'`, [org.id])).toBe(2);
    });

    it('enforces in SQL what the commands rely on', async () => {
      const receipt = (await rows(`SELECT id FROM receipt WHERE organization_id = $1 AND origin = 'import' LIMIT 1`, [org.id]))[0]?.id as string;
      // external references and finished runs never change
      await expect(t.admin.query(`UPDATE external_reference SET source_id = 'x' WHERE organization_id = $1`, [org.id])).rejects.toThrow(/import_kept/);
      await expect(t.admin.query(`DELETE FROM external_reference WHERE organization_id = $1`, [org.id])).rejects.toThrow(/import_kept/);
      await expect(t.admin.query(`UPDATE import_run SET status = 'running', finished_at = NULL WHERE organization_id = $1`, [org.id])).rejects.toThrow(/import_kept/);
      await expect(t.admin.query(`TRUNCATE external_reference`)).rejects.toThrow(/import_kept/);
      // the manifest hash is set when the run starts and never changes: not on a finished run, not on a running one
      await expect(t.admin.query(`UPDATE import_run SET manifest_sha256 = $2 WHERE organization_id = $1`, [org.id, 'f'.repeat(64)])).rejects.toThrow(/import_kept/);
      const open = await rows(
        `INSERT INTO import_run (organization_id, source_system, cutover_date, started_by_actor_type, started_by_actor_id, manifest_sha256)
         VALUES ($1, 'sevdesk', '2026-01-01', 'user', 'u', $2) RETURNING id`,
        [org.id, 'a'.repeat(64)],
      );
      await expect(t.admin.query(`UPDATE import_run SET manifest_sha256 = $2 WHERE id = $1`, [open[0]?.id, 'b'.repeat(64)])).rejects.toThrow(/import_kept/);
      await expect(t.admin.query(`UPDATE import_run SET manifest_sha256 = NULL WHERE id = $1`, [open[0]?.id])).rejects.toThrow(/import_kept/);
      await expect(t.admin.query(`INSERT INTO import_run (organization_id, source_system, cutover_date, started_by_actor_type, started_by_actor_id, manifest_sha256) VALUES ($1, 'sevdesk', '2026-01-01', 'user', 'u', 'ABC')`, [org.id])).rejects.toThrow(/import_run_manifest_sha256_format/);
      // the last closed year is set when the run starts and never changes either; the range is checked
      await expect(t.admin.query(`UPDATE import_run SET closed_through_year = 2024 WHERE organization_id = $1`, [org.id])).rejects.toThrow(/import_kept/);
      const withYear = await rows(
        `INSERT INTO import_run (organization_id, source_system, cutover_date, started_by_actor_type, started_by_actor_id, closed_through_year)
         VALUES ($1, 'sevdesk', '2026-01-01', 'user', 'u', 2024) RETURNING id`,
        [org.id],
      );
      await expect(t.admin.query(`UPDATE import_run SET closed_through_year = 2025 WHERE id = $1`, [withYear[0]?.id])).rejects.toThrow(/import_kept/);
      await expect(t.admin.query(`UPDATE import_run SET closed_through_year = NULL WHERE id = $1`, [withYear[0]?.id])).rejects.toThrow(/import_kept/);
      await expect(t.admin.query(`UPDATE import_run SET closed_through_year = 1999 WHERE id = $1`, [withYear[0]?.id])).rejects.toThrow(/import_run_closed_through_year_range|import_kept/);
      await expect(t.admin.query(`INSERT INTO import_run (organization_id, source_system, cutover_date, started_by_actor_type, started_by_actor_id, closed_through_year) VALUES ($1, 'sevdesk', '2026-01-01', 'user', 'u', 1999)`, [org.id])).rejects.toThrow(/import_run_closed_through_year_range/);
      await expect(t.admin.query(`INSERT INTO import_run (organization_id, source_system, cutover_date, started_by_actor_type, started_by_actor_id, closed_through_year) VALUES ($1, 'sevdesk', '2026-01-01', 'user', 'u', 2101)`, [org.id])).rejects.toThrow(/import_run_closed_through_year_range/);
      await t.admin.query(`UPDATE import_run SET status = 'abandoned', finished_at = now() WHERE id = $1`, [withYear[0]?.id]);
      expect((await rows(`SELECT closed_through_year FROM import_run WHERE id = $1`, [withYear[0]?.id]))[0]?.closed_through_year).toBe(2024);
      // the run that is still open is abandoned by the next start (a status change keeps the hash)
      await t.admin.query(`UPDATE import_run SET status = 'abandoned', finished_at = now() WHERE id = $1`, [open[0]?.id]);
      expect((await rows(`SELECT manifest_sha256 FROM import_run WHERE id = $1`, [open[0]?.id]))[0]?.manifest_sha256).toBe('a'.repeat(64));
      // an imported receipt is frozen: header, lines, files
      await expect(t.admin.query(`UPDATE receipt SET supplier_name = 'x' WHERE id = $1`, [receipt])).rejects.toThrow(/receipt_frozen/);
      await expect(t.admin.query(`UPDATE receipt SET status = 'ready' WHERE id = $1`, [receipt])).rejects.toThrow(/receipt_frozen/);
      await expect(t.admin.query(`INSERT INTO receipt_line (organization_id, receipt_id, position, description, net) VALUES ($1, $2, 99, 'x', 1)`, [org.id, receipt])).rejects.toThrow(/receipt_frozen/);
      await expect(t.admin.query(`DELETE FROM receipt_line WHERE receipt_id = $1`, [receipt])).rejects.toThrow(/receipt_frozen/);
      await expect(t.admin.query(`DELETE FROM receipt WHERE id = $1`, [receipt])).rejects.toThrow(/receipt_kept/);
      // only an imported receipt can become imported, and a captured one can not be made so
      const captured = await run(org, 'receipt.capture', { fileName: 'x.pdf', contentBase64: Buffer.from('%PDF-1.7 something else').toString('base64') });
      const capturedId = (captured['receipt'] as { id: string }).id;
      await expect(t.admin.query(`UPDATE receipt SET status = 'imported' WHERE id = $1`, [capturedId])).rejects.toThrow(/receipt_transition|receipt_origin_status/);
      await expect(t.admin.query(`UPDATE receipt SET origin = 'import' WHERE id = $1`, [capturedId])).rejects.toThrow(/receipt_frozen/);
      await expect(t.admin.query(`INSERT INTO receipt (organization_id, status, origin) VALUES ($1, 'imported', 'import')`, [org.id])).rejects.toThrow(/receipt_transition/);
      await expect(t.admin.query(`INSERT INTO receipt (organization_id, status, origin) VALUES ($1, 'imported', 'capture')`, [org.id])).rejects.toThrow(/receipt_origin_status|receipt_transition/);
      // an imported year never opens again; posted entries stay posted
      await expect(t.admin.query(`UPDATE fiscal_period SET status = 'open' WHERE organization_id = $1 AND year = 2024`, [org.id])).rejects.toThrow(/period_closed/);
      await expect(t.admin.query(`DELETE FROM fiscal_period WHERE organization_id = $1 AND year = 2024`, [org.id])).rejects.toThrow(/period_closed/);
      await expect(t.admin.query(`UPDATE journal_entry SET description = 'x' WHERE organization_id = $1 AND source_type = 'import'`, [org.id])).rejects.toThrow(/journal_immutable/);
    });
  });

  describe('a run that stops half-way', () => {
    it('can be continued, imports nothing twice and ends in the state an uninterrupted run gives', async () => {
      const interrupted = await newOrg('Interrupted Org');
      const clean = await newOrg('Clean Org');
      const plan = await planFromDirectory(exportDir, { cutover: '2026-01-01', closedThroughYear: 2025, today: '2026-11-26' });
      let entries = 0;
      const exec = executor();
      const failing = {
        execute: async (name: string, input: unknown): Promise<ExecutionResult> => {
          if (name === 'import.entry' && (entries += 1) === 5) throw new Error('connection lost');
          return exec.execute(name, input, ctx(interrupted));
        },
        readFile: (name: string) => readFile(join(exportDir, 'files', name)),
      };
      await expect(applyPlan(plan, failing)).rejects.toThrow('connection lost');
      expect(await count(`SELECT count(*) AS n FROM journal_entry WHERE organization_id = $1`, [interrupted.id])).toBe(4);
      expect(await count(`SELECT count(*) AS n FROM fiscal_period WHERE organization_id = $1`, [interrupted.id])).toBe(0);
      expect((await rows(`SELECT status FROM import_run WHERE organization_id = $1`, [interrupted.id])).map((row) => row.status)).toEqual(['failed']);

      const continued = await cli(interrupted);
      expect(continued).toMatchObject({ code: 0, err: '' });
      expect(continued.out).toContain('10 created, 4 already there');
      expect(await count(`SELECT count(*) AS n FROM fiscal_period WHERE organization_id = $1 AND imported`, [interrupted.id])).toBe(3);

      expect((await cli(clean)).code).toBe(0);
      expect(await shapeOf(interrupted)).toEqual(await shapeOf(clean));
      for (const table of ['account', 'receipt', 'receipt_file', 'external_reference']) {
        expect(await count(`SELECT count(*) AS n FROM ${table} WHERE organization_id = $1`, [interrupted.id]), table).toBe(await count(`SELECT count(*) AS n FROM ${table} WHERE organization_id = $1`, [clean.id]));
      }
      expect(await count(`SELECT count(*) AS n FROM import_run WHERE organization_id = $1`, [interrupted.id])).toBe(2);
    });
  });

  describe('the invoice archive alone (ADR-0067)', () => {
    it('needs a completed import with the same dates and adds nothing to one that has its archive', async () => {
      const org = await newOrg('Archive Only CLI');
      const before = await cli(org, ['--only-invoice-archive']);
      expect(before.code).not.toBe(0);
      expect(before.err).toContain('no import of this organization was completed');
      expect((await cli(org)).code).toBe(0);
      const archived = () => count(`SELECT count(*) AS n FROM archived_invoice WHERE organization_id = $1`, [org.id]);
      const written = await archived();
      expect(written).toBeGreaterThan(0);
      expect((await cli(org, ['--only-invoice-archive'])).code).toBe(0);
      expect(await archived()).toBe(written);
      expect((await cli(org, ['--only-invoice-archive'], { closedThrough: '2024' })).err).toContain('differ from the completed import');
    });
  });

  describe('tenants', () => {
    it('keep their external references apart: the same source ids in two organizations do not collide', async () => {
      const a = await newOrg('Tenant A');
      const b = await newOrg('Tenant B');
      expect((await cli(a)).code).toBe(0);
      expect((await cli(b)).code).toBe(0);
      const mine = (org: Org) => inOrganization(t.app, org.id, async (client) => Number((await client.query(`SELECT count(*) AS n FROM external_reference`)).rows[0].n));
      // 34 of the accounts, receipts (the draft voucher included) and entries, the 5 contacts and 2 archived invoices
      expect(await mine(a)).toBe(43);
      expect(await mine(b)).toBe(43);
      // the other tenant's references are not visible, and cannot be written
      await expect(
        inOrganization(t.app, a.id, (client) =>
          client.query(`INSERT INTO external_reference (organization_id, source_system, source_kind, source_id, target_type, target_id) VALUES ($1, 'sevdesk', 'voucher', 'other', 'receipt', uuidv7())`, [b.id]),
        ),
      ).rejects.toThrow(/row-level security/);
      // and the composite unique index is per organization: the same source record twice in one organization is refused
      await expect(
        t.admin.query(`INSERT INTO external_reference (organization_id, source_system, source_kind, source_id, target_type, target_id) SELECT organization_id, source_system, source_kind, source_id, 'receipt', uuidv7() FROM external_reference WHERE organization_id = $1 LIMIT 1`, [a.id]),
      ).rejects.toThrow(/external_reference_source_key/);
      expect(await count(`SELECT count(*) AS n FROM journal_entry WHERE organization_id = $1`, [a.id])).toBe(14);
      expect(await count(`SELECT count(*) AS n FROM journal_entry WHERE organization_id = $1`, [b.id])).toBe(14);
    });
  });

  describe('vouchers in a foreign currency of a closed year (ADR-0041)', () => {
    it('come in as booked, expense and revenue alike: the entries hold the Euro amounts, the receipt the amounts of the document', async () => {
      const org = await newOrg('Foreign Voucher Org');
      const dir = join(work, 'export-foreign-closed');
      const b = new ExportBuilder();
      b.accountingType(101, 'Zzyzx Papier', '6000').accountingType(102, 'Zzyzx Erlöse', '4000').checkAccount(201, 'Fixture Bank Alpha').transaction(301, 201, '2024-03-10').transaction(302, 201, '2024-03-11');
      b.voucher({ id: 1, date: '2024-02-10', currency: 'USD', foreignAmounts: { perEuro: 1.1 }, positions: [{ account: 101, rate: 0, net: 5000 }], file: null });
      b.voucher({ id: 2, date: '2024-02-11', currency: 'USD', direction: 'D', foreignAmounts: { perEuro: 1.1 }, positions: [{ account: 102, rate: 0, net: 7000 }], file: null });
      b.link({ object: 'Voucher', documentId: 1, transaction: 301, amount: 5000, date: '2024-03-10' });
      b.link({ object: 'Voucher', documentId: 2, transaction: 302, amount: 7000, date: '2024-03-11' });
      await writeExport(dir, b.build());
      expect(await cli(org, [], { dir, until: '2026-01-01', closedThrough: '2025' })).toMatchObject({ code: 0, err: '' });
      const receipts = await rows(`SELECT id, status, origin, currency, gross_total FROM receipt WHERE organization_id = $1 ORDER BY gross_total`, [org.id]);
      expect(receipts).toMatchObject([
        { status: 'imported', origin: 'import', currency: 'USD', gross_total: 5500 },
        { status: 'imported', origin: 'import', currency: 'USD', gross_total: 7700 },
      ]);
      const shape = (await shapeOf(org)).filter((line) => line.startsWith('2024-03'));
      expect(shape).toEqual(['2024-03-10:5000,-5000', '2024-03-11:-7000,7000'].map((line) => line).sort());
    });
  });

  describe('a year the country module knows', () => {
    it('is refused for filings all the same once it is imported', async () => {
      const org = await newOrg('Module Knows Org');
      const dir = join(work, 'export-2026');
      const b = new ExportBuilder();
      b.accountingType(101, 'Zzyzx Papier', '6000').checkAccount(201, 'Fixture Bank Alpha').transaction(301, 201, '2026-03-10');
      b.voucher({ id: 1, date: '2026-02-10', positions: [{ account: 101, rate: 20, net: 10000 }], file: new TextEncoder().encode('%PDF-1.7 module') });
      b.link({ object: 'Voucher', documentId: 1, transaction: 301, amount: 12000, date: '2026-03-10' });
      await writeExport(dir, b.build());
      expect(austria.meta.knowledgeFrom <= '2026-03-01' && '2026-03-31' <= austria.meta.knowledgeUntil).toBe(true);
      expect(await cli(org, [], { dir, until: '2027-01-01', closedThrough: '2026' })).toMatchObject({ code: 0, err: '' });
      const result = await refused(org, 'vat_return.compute', { period: { kind: 'month', year: 2026, month: 3 } });
      expect(result.code).toBe('imported_year');
      expect(await rows(`SELECT year, imported FROM fiscal_period WHERE organization_id = $1`, [org.id])).toEqual([{ year: 2026, imported: true }]);
    });
  });

  describe('private and income tax accounts of closed years (ADR-0040)', () => {
    it('are created below the private account, the lines on income tax carry its purpose, and private.list shows them', async () => {
      const org = await newOrg('Private Closed Org');
      await run(org, 'chart.install_country_template', { vatScheme: 'AT:standard', on: '2026-03-15' });
      const dir = join(work, 'export-private');
      const b = new ExportBuilder();
      b.accountingType(101, 'Zzyzx Papier', '6000').accountingType(601, 'Privatentnahme', '9610', 'ACCOUNTING_TYPE_PERSONAL_DRAWINGS').accountingType(602, 'Einkommensteuer', '9630', 'ACCOUNTING_TYPE_INCOME_TAX');
      b.checkAccount(201, 'Fixture Bank Alpha').transaction(301, 201, '2024-03-10', { amount: -12000 }).transaction(302, 201, '2024-04-10', { amount: -50000 }).transaction(303, 201, '2024-05-10', { amount: -30000 });
      b.voucher({ id: 1, date: '2024-03-05', positions: [{ account: 101, rate: 20, net: 10000 }], file: new TextEncoder().encode('%PDF-1.7 private-1') });
      b.link({ object: 'Voucher', documentId: 1, transaction: 301, amount: 12000, date: '2024-03-10' });
      b.voucher({ id: 2, date: '2024-04-05', positions: [{ account: 601, rate: 0, net: 50000 }], file: new TextEncoder().encode('%PDF-1.7 private-2') });
      b.link({ object: 'Voucher', documentId: 2, transaction: 302, amount: 50000, date: '2024-04-10' });
      b.voucher({ id: 3, date: '2024-05-05', positions: [{ account: 602, rate: 0, net: 30000 }], file: new TextEncoder().encode('%PDF-1.7 private-3') });
      b.link({ object: 'Voucher', documentId: 3, transaction: 303, amount: 30000, date: '2024-05-10' });
      await writeExport(dir, b.build());
      const result = await cli(org, ['--report', join(work, 'report-private.json')], { dir, closedThrough: '2025' });
      expect(result).toMatchObject({ code: 0, err: '' });
      const report = JSON.parse(await readFile(join(work, 'report-private.json'), 'utf8'));
      const reasons = JSON.stringify(report.problems);
      expect(reasons).toContain('account_private');
      expect(reasons).toContain('account_income_tax');

      const accounts = await rows(
        `SELECT a.name, a.kind, p.system_role AS parent_role FROM account a LEFT JOIN account p ON p.id = a.parent_id WHERE a.organization_id = $1 AND a.origin = 'import' ORDER BY a.name`,
        [org.id],
      );
      expect(accounts.find((a) => a.name === 'Privatentnahme')).toMatchObject({ kind: 'equity', parent_role: 'private' });
      expect(accounts.find((a) => a.name === 'Einkommensteuer')).toMatchObject({ kind: 'equity', parent_role: 'private' });
      expect(accounts.find((a) => a.name === 'Zzyzx Papier')).toMatchObject({ kind: 'expense', parent_role: null });
      expect(await count(`SELECT count(*) AS n FROM journal_line l JOIN account a ON a.id = l.account_id WHERE a.organization_id = $1 AND a.name = 'Einkommensteuer' AND l.purpose = 'income_tax'`, [org.id])).toBe(1);
      expect(await count(`SELECT count(*) AS n FROM journal_line l JOIN account a ON a.id = l.account_id WHERE a.organization_id = $1 AND a.name <> 'Einkommensteuer' AND l.purpose IS NOT NULL`, [org.id])).toBe(0);

      const listed = await run(org, 'private.list', { year: 2024 });
      expect(listed['rows'].map((row: any) => [row.kind, row.amount, row.purpose])).toEqual(expect.arrayContaining([['withdrawal', 50000, null], ['income_tax', 30000, 'income_tax']]));
      expect(listed['rows']).toHaveLength(2);
    });
  });

  describe('the command line', () => {
    it('a dry run touches neither the database nor the file store, and prints the same report', async () => {
      const org = await newOrg('Dry Org');
      const before = await readdir(join(work, 'files')).catch(() => []);
      const dry = await cli(org, ['--dry-run', '--report', join(work, 'report-dry.json')]);
      expect(dry).toMatchObject({ code: 0, err: '' });
      expect(dry.out).toContain('dry run: nothing was written');
      expect(dry.out).toContain('receipts: 12 (8 with a file)');
      expect(dry.out).toContain('entries: 14');
      for (const table of ['journal_entry', 'receipt', 'account', 'external_reference', 'import_run', 'file', 'fiscal_period']) {
        expect(await count(`SELECT count(*) AS n FROM ${table} WHERE organization_id = $1`, [org.id]), table).toBe(0);
      }
      expect(await readdir(join(work, 'files')).catch(() => [])).toEqual(before);
      const report = await readFile(join(work, 'report-dry.json'), 'utf8');
      for (const secret of FIXTURE_SECRETS) expect(dry.out + report, secret).not.toContain(secret);
      // and it needs no database at all
      expect(await cli(null, ['--dry-run'])).toMatchObject({ code: 0, err: '' });
    });

    it('imports a year that a later run closes: closed through 2024, then through 2025, on the same organization', async () => {
      const org = await newOrg('Two Steps Org');
      const first = await cli(org, [], { closedThrough: '2024' });
      expect(first).toMatchObject({ code: 0, err: '' });
      expect(first.out).toContain('2025 open (not imported yet)');
      expect(await rows(`SELECT year FROM fiscal_period WHERE organization_id = $1 ORDER BY year`, [org.id])).toEqual([{ year: 2023 }, { year: 2024 }]);
      expect(await count(`SELECT count(*) AS n FROM journal_entry WHERE organization_id = $1 AND entry_date >= '2025-01-01'`, [org.id])).toBe(0);
      const second = await cli(org, [], { closedThrough: '2025' });
      expect(second).toMatchObject({ code: 0, err: '' });
      expect(await rows(`SELECT year FROM fiscal_period WHERE organization_id = $1 ORDER BY year`, [org.id])).toEqual([{ year: 2023 }, { year: 2024 }, { year: 2025 }]);
      expect(await count(`SELECT count(*) AS n FROM journal_entry WHERE organization_id = $1`, [org.id])).toBe(14);
      expect((await rows(`SELECT closed_through_year FROM import_run WHERE organization_id = $1 ORDER BY id`, [org.id])).map((row) => row.closed_through_year)).toEqual([2024, 2025]);
      // the same state as one run through 2025
      const once = await newOrg('One Step Org');
      expect((await cli(once)).code).toBe(0);
      expect(await shapeOf(org)).toEqual(await shapeOf(once));
    });

    describe('the receipts of open years, with the Austrian module and a 2026 open year', () => {
      const FROM = '2026-11-30';
      let dir: string;
      let org: Org;
      let first: Cli;
      let reportPath: string;
      let bankMappingFile: string;
      let accountMappingFile: string;
      const receiptOf = async (number: string) => {
        const found = (await rows(`SELECT id FROM receipt WHERE organization_id = $1 AND document_number = $2`, [org.id, number]))[0];
        return run(org, 'receipt.get', { id: found?.id });
      };
      const prepare = async (name: string): Promise<Org> => {
        const created = await newOrg(name);
        await run(created, 'chart.install_country_template', { vatScheme: 'AT:standard', on: '2026-03-15' });
        await run(created, 'tax_profile.set', { validFrom: '2026-01-01', vatScheme: 'AT:standard', vatBasis: 'cash', vatFilingFrequency: 'monthly', profitVatTreatment: 'net' });
        return created;
      };
      const tally = async (target: Org) => ({
        receipts: await count(`SELECT count(*) AS n FROM receipt WHERE organization_id = $1`, [target.id]),
        lines: await count(`SELECT count(*) AS n FROM receipt_line WHERE organization_id = $1`, [target.id]),
        entries: await count(`SELECT count(*) AS n FROM journal_entry WHERE organization_id = $1`, [target.id]),
        journalLines: await count(`SELECT count(*) AS n FROM journal_line WHERE organization_id = $1`, [target.id]),
        references: await count(`SELECT count(*) AS n FROM external_reference WHERE organization_id = $1`, [target.id]),
        matches: await count(`SELECT count(*) AS n FROM bank_match WHERE organization_id = $1`, [target.id]),
        transactions: await count(`SELECT count(*) AS n FROM bank_transaction WHERE organization_id = $1`, [target.id]),
        files: await count(`SELECT count(*) AS n FROM file WHERE organization_id = $1`, [target.id]),
        statuses: (await rows(`SELECT status, count(*)::int AS n FROM receipt WHERE organization_id = $1 GROUP BY status ORDER BY status`, [target.id])).map((row) => `${row.status}:${row.n}`),
      });
      const camt = (entries: Array<{ ref: string; date: string; amount: number; text: string }>): string =>
        `<?xml version="1.0" encoding="UTF-8"?><Document xmlns="urn:iso:std:iso:20022:tech:xsd:camt.053.001.02"><BkToCstmrStmt><GrpHdr><MsgId>M1</MsgId><CreDtTm>2026-12-05T00:00:00</CreDtTm></GrpHdr>` +
        `<Stmt><Id>S1</Id><FrToDt><FrDtTm>2026-12-01T00:00:00</FrDtTm><ToDtTm>2026-12-31T23:59:59</ToDtTm></FrToDt><Acct><Id><IBAN>${BANK_IBAN}</IBAN></Id><Ccy>EUR</Ccy></Acct>` +
        entries
          .map(
            (row) =>
              `<Ntry><AcctSvcrRef>${row.ref}</AcctSvcrRef><Amt Ccy="EUR">${(Math.abs(row.amount) / 100).toFixed(2)}</Amt><CdtDbtInd>${row.amount > 0 ? 'CRDT' : 'DBIT'}</CdtDbtInd><Sts>BOOK</Sts><BookgDt><Dt>${row.date}</Dt></BookgDt><ValDt><Dt>${row.date}</Dt></ValDt>` +
              `<NtryDtls><TxDtls><RltdPties><Cdtr><Nm>Papierhandel</Nm></Cdtr></RltdPties><RmtInf><Ustrd>${row.text}</Ustrd></RmtInf></TxDtls></NtryDtls></Ntry>`,
          )
          .join('') +
        `</Stmt></BkToCstmrStmt></Document>`;

      beforeAll(async () => {
        dir = join(work, 'export-open-year');
        await writeExport(
          dir,
          openYearExport((b) => {
            // a voucher of the closed year 2025, paid in 2025
            b.transaction(401, 201, '2025-03-10', { amount: -12000 });
            b.voucher({ id: 7100, date: '2025-03-01', positions: [{ account: 101, rate: 20, net: 10000 }], file: new TextEncoder().encode('%PDF-1.7 closed') });
            b.link({ object: 'Voucher', documentId: 7100, transaction: 401, amount: 12000, date: '2025-03-10' });
            // a purchase whose document shows no tax, with a code that computes it (reverse charge), paid in July
            b.transaction(350, 201, '2026-07-06', { amount: -5000 });
            b.voucher({ id: 7050, date: '2026-07-02', positions: [{ account: 102, rate: 0, net: 5000 }], file: new TextEncoder().encode('%PDF-1.7 reverse') });
            b.link({ object: 'Voucher', documentId: 7050, transaction: 350, amount: 5000, date: '2026-07-06' });
            // a revenue voucher (a payout statement, ADR-0045 slice 4) paid on a credit in September: an income receipt booked as income received
            b.transaction(351, 201, '2026-09-10', { amount: 48000 });
            b.voucher({ id: 7060, date: '2026-09-05', direction: 'D', status: '1000', positions: [{ account: 102, rate: 20, net: 40000 }], file: new TextEncoder().encode('%PDF-1.7 payout') });
            b.link({ object: 'Voucher', documentId: 7060, transaction: 351, amount: 48000, date: '2026-09-10' });
          }),
        );
        const bankTemplate = join(work, 'open-bank-template.json');
        expect(await cli(null, ['--dry-run', '--write-bank-mapping', bankTemplate], { dir, until: FROM })).toMatchObject({ code: 0, err: '' });
        const bankFile = JSON.parse(await readFile(bankTemplate, 'utf8')) as { checkAccounts: Array<Record<string, any>> };
        for (const account of bankFile.checkAccounts) {
          account['target'] = account['id'] === '201' ? 'bank_account' : 'none';
          if (account['id'] === '201') account['bankAccount'] = { name: 'Plover Girokonto', iban: BANK_IBAN };
        }
        bankMappingFile = join(work, 'open-bank-filled.json');
        await writeFile(bankMappingFile, JSON.stringify(bankFile));
        const template = join(work, 'open-accounts-template.json');
        expect(await cli(null, ['--dry-run', '--bank-mapping', bankMappingFile, '--write-account-mapping', template], { dir, until: FROM })).toMatchObject({ code: 0, err: '' });
        const mapping = JSON.parse(await readFile(template, 'utf8')) as { combinations: Array<Record<string, unknown>> };
        for (const row of mapping.combinations) {
          const income = row['direction'] === 'income';
          row['category'] = income ? 'AT:ea.revenue_services' : 'AT:ea.office_supplies';
          row['taxCodeKey'] = income ? 'AT:vat.standard' : row['accountId'] === '102' ? 'AT:vat.reverse_charge.foreign_service' : row['ratePercent'] === 20 ? 'AT:vat.standard' : row['ratePercent'] === 10 ? 'AT:vat.reduced_10' : 'AT:vat.input.none';
        }
        accountMappingFile = join(work, 'open-accounts-filled.json');
        await writeFile(accountMappingFile, JSON.stringify(mapping));
        org = await prepare('Open Years Org');
        reportPath = join(work, 'report-open.json');
        first = await cli(org, ['--bank-mapping', bankMappingFile, '--account-mapping', accountMappingFile, '--report', reportPath], { dir, until: FROM });
      });

      it('finishes and says, in codes and counts only, what it did with the receipts of the open year', async () => {
        expect(first.err).toBe('');
        expect(first.code).toBe(0);
        expect(first.out).not.toContain('not applied yet');
        expect(first.out).toContain('2026: 10 receipts created, 0 already there; now 6 ready, 0 in review, 4 booked; refused: none');
        const report = await readFile(reportPath, 'utf8');
        for (const secret of [...FIXTURE_SECRETS, 'Plover Girokonto', BANK_IBAN, 'AT:ea.office_supplies', 'AT:vat.standard', 'RN-7002']) {
          expect(first.out, secret).not.toContain(secret);
          expect(report, secret).not.toContain(secret);
        }
        for (const row of await rows(`SELECT counts::text AS counts FROM import_run WHERE organization_id = $1`, [org.id])) for (const secret of [...FIXTURE_SECRETS, 'AT:ea.office_supplies']) expect(row.counts, secret).not.toContain(secret);
        expect(JSON.parse(report)).toMatchObject({ applied: { status: 'completed', open: { stopped: false, years: [{ year: 2026, ready: 6, booked: 4, inReview: 0 }] } } });
      });

      it('leaves the closed year as before: frozen, imported, excluded from the filings; the open year is not closed', async () => {
        expect(await rows(`SELECT year, status, imported FROM fiscal_period WHERE organization_id = $1 ORDER BY year`, [org.id])).toEqual([{ year: 2025, status: 'closed', imported: true }]);
        const frozen = await rows(`SELECT id, status, origin FROM receipt WHERE organization_id = $1 AND status = 'imported'`, [org.id]);
        expect(frozen).toHaveLength(1);
        expect(frozen[0]).toMatchObject({ status: 'imported', origin: 'import' });
        await expect(t.admin.query(`UPDATE receipt SET supplier_name = 'x' WHERE id = $1`, [frozen[0]?.id])).rejects.toThrow(/receipt_frozen/);
        expect((await refused(org, 'receipt.update', { id: frozen[0]?.id, supplierName: 'x' })).code).toBe('frozen');
        expect((await refused(org, 'vat_return.compute', { period: { kind: 'month', year: 2025, month: 3 } })).code).toBe('imported_year');
        expect(await count(`SELECT count(*) AS n FROM journal_entry WHERE organization_id = $1 AND source_type = 'import'`, [org.id])).toBe(1);
      });

      it('makes ordinary receipts: origin import, not frozen, with the category, tax code and file the mapping gave, and the retention of a receipt', async () => {
        const open = await rows(`SELECT r.id, r.status, r.origin, r.reviewed_by_actor_id FROM receipt r WHERE r.organization_id = $1 AND r.status <> 'imported'`, [org.id]);
        expect(open).toHaveLength(10);
        for (const receipt of open) expect(receipt).toMatchObject({ origin: 'import', reviewed_by_actor_id: org.user });
        expect(open.map((receipt) => receipt.status).sort()).toEqual(['booked', 'booked', 'booked', 'booked', 'ready', 'ready', 'ready', 'ready', 'ready', 'ready']);
        const paid = await receiptOf('RN-7002');
        expect(paid).toMatchObject({ status: 'booked', origin: 'import', supplierName: 'Zzyzx Papier', netTotal: 10000, taxTotal: 2000, grossTotal: 12000 });
        expect(paid['lines']).toEqual([expect.objectContaining({ taxCodeKey: 'AT:vat.standard', net: 10000, tax: 2000, rateBpSnapshot: 2000 })]);
        expect((await rows(`SELECT template_key, kind FROM account WHERE id = $1`, [paid['lines'][0].accountId]))[0]).toEqual({ template_key: 'AT:ea.office_supplies', kind: 'expense' });
        expect(paid['files']).toEqual([expect.objectContaining({ source: 'import', mimeType: 'application/pdf', retainUntil: '2033-12-31' })]);
        // nine of the ten have a file (7015 has none)
        expect(await count(`SELECT count(*) AS n FROM receipt_file rf JOIN receipt r ON r.id = rf.receipt_id WHERE rf.organization_id = $1 AND r.status <> 'imported'`, [org.id])).toBe(9);
      });

      it('has booked the paid ones the ordinary way: a posted entry of the receipt on the bank account, and the stored transaction is matched', async () => {
        const bank = (await rows(`SELECT id, ledger_account_id FROM bank_account WHERE organization_id = $1`, [org.id]))[0];
        for (const [number, date, bankAmount] of [['RN-7002', '2026-03-10', -12000], ['RN-7015', '2026-08-01', -12000], ['RN-7050', '2026-07-06', -5000]] as const) {
          const receipt = await receiptOf(number);
          expect(receipt['status'], number).toBe('booked');
          const entry = await run(org, 'journal.get', { id: receipt['entries'][0].id });
          expect(entry, number).toMatchObject({ sourceType: 'receipt', status: 'posted', entryDate: date });
          expect(entry['lines'].filter((line: any) => line.accountId === bank?.ledger_account_id).map((line: any) => line.amount), number).toEqual([bankAmount]);
        }
        const transactions = (await run(org, 'bank_transaction.list', { bankAccountId: bank?.id, limit: 100, order: 'oldest' }))['transactions'] as Array<Record<string, any>>;
        const state = (key: string) => (transactions.find((transaction) => transaction['bankReference'] === key) as Record<string, any>)['state'];
        for (const key of ['sevdesk:301', 'sevdesk:307', 'sevdesk:350', 'sevdesk:351']) expect(state(key), key).toBe('matched');
        // a transaction nobody paid a document with is stored and open
        expect(state('sevdesk:302')).toBe('open');
        // 7001, 7006, 7007, 7012 (dated in December 2025, open at the boundary) and 7013 are ready and unpaid: no entry
        for (const number of ['RN-7001', 'RN-7006', 'RN-7007', 'RN-7012', 'RN-7013']) expect(await receiptOf(number)).toMatchObject({ status: 'ready', journalEntryId: null, entries: [] });
      });

      it('counts in the VAT return of the period: the entry is an ordinary entry, and the reverse-charge receipt has its tax computed', async () => {
        const lines = async (month: number) => ((await run(org, 'vat_return.compute', { period: { kind: 'month', year: 2026, month } }))['lines'] as Array<Record<string, any>>).filter((line) => line['amount'] !== 0);
        expect(await lines(3)).toEqual([expect.objectContaining({ lineKey: '060', amount: 2000 })]);
        // the tax owed (057) and the tax deducted (066) on the net amount of 50.00 at the standard rate
        expect((await lines(7)).map((line) => [line['lineKey'], line['amount']]).sort()).toEqual([['057', 1000], ['066', 1000]]);
        expect(await lines(8)).toEqual([expect.objectContaining({ lineKey: '060', amount: 2000 })]);
        const entry = await run(org, 'journal.get', { id: (await receiptOf('RN-7050'))['entries'][0].id });
        expect(entry['lines'].map((line: any) => line.amount).sort((a: number, b: number) => a - b)).toEqual([-5000, -1000, 1000, 5000]);
      });

      it('books a revenue voucher paid on a credit as an income receipt: income received on the bank account, matched, and in the VAT return', async () => {
        const receipt = await receiptOf('RN-7060');
        expect(receipt).toMatchObject({ status: 'booked', origin: 'import', direction: 'income', kind: 'other', netTotal: 40000, taxTotal: 8000, grossTotal: 48000 });
        expect((await rows(`SELECT template_key, kind FROM account WHERE id = $1`, [receipt['lines'][0].accountId]))[0]).toEqual({ template_key: 'AT:ea.revenue_services', kind: 'income' });
        const entry = await run(org, 'journal.get', { id: receipt['entries'][0].id });
        expect(entry).toMatchObject({ sourceType: 'receipt', status: 'posted', entryDate: '2026-09-10' });
        const bank = (await rows(`SELECT id, ledger_account_id FROM bank_account WHERE organization_id = $1`, [org.id]))[0];
        expect(entry['lines'].filter((line: any) => line.accountId === bank?.ledger_account_id).map((line: any) => line.amount)).toEqual([48000]);
        const transactions = (await run(org, 'bank_transaction.list', { bankAccountId: bank?.id, limit: 100, order: 'oldest' }))['transactions'] as Array<Record<string, any>>;
        expect(transactions.find((transaction) => transaction['bankReference'] === 'sevdesk:351')).toMatchObject({ state: 'matched' });
        // the unpaid revenue voucher 7011 is an income receipt in review (ready), without an entry
        expect(await receiptOf('RN-7011')).toMatchObject({ status: 'ready', direction: 'income', journalEntryId: null, entries: [] });
        // the sales are in the VAT return of September: the total of the supplies (000) and the 20 % line (022), net 400.00
        const september = ((await run(org, 'vat_return.compute', { period: { kind: 'month', year: 2026, month: 9 } }))['lines'] as Array<Record<string, any>>).filter((line) => line['amount'] !== 0);
        expect(september.map((line) => [line['lineKey'], line['amount']])).toEqual([['000', 40000], ['022', 40000]]);
      });

      it('lets the person edit, reject, reopen and book a ready receipt like any other, and refuses to change a booked one', async () => {
        const ready = await receiptOf('RN-7006');
        expect(await run(org, 'receipt.update', { id: ready['id'], supplierName: 'Reisebüro' })).toMatchObject({ status: 'needs_review', origin: 'import', supplierName: 'Reisebüro' });
        expect(await run(org, 'receipt.mark_ready', { id: ready['id'] })).toMatchObject({ status: 'ready' });
        expect(await run(org, 'receipt.reject', { id: ready['id'], reason: 'test' })).toMatchObject({ status: 'rejected' });
        expect(await run(org, 'receipt.reopen', { id: ready['id'] })).toMatchObject({ status: 'needs_review' });
        await run(org, 'receipt.mark_ready', { id: ready['id'] });
        const booked = await run(org, 'receipt.book', { id: ready['id'], paymentDate: '2026-09-15', paymentAccount: 'bank' });
        await run(org, 'journal.post', { id: booked['entry'].id });
        expect(await run(org, 'receipt.get', { id: ready['id'] })).toMatchObject({ status: 'booked' });
        expect((await refused(org, 'receipt.update', { id: ready['id'], supplierName: 'x' })).code).toBe('frozen');
        // released only along with its entry, as any booked receipt
        await run(org, 'journal.reverse', { id: booked['entry'].id });
        expect(await run(org, 'receipt.get', { id: ready['id'] })).toMatchObject({ status: 'ready', origin: 'import' });
      });

      it('suggests an unpaid receipt for a transaction of a bank file after the seam, and matches and posts it the ordinary way', async () => {
        const bank = (await rows(`SELECT id FROM bank_account WHERE organization_id = $1`, [org.id]))[0];
        const uploaded = await run(org, 'bank_statement.upload', { fileName: 'dezember.xml', contentBase64: Buffer.from(camt([{ ref: 'DEC-1', date: '2026-12-03', amount: -12000, text: 'Rechnung RN-7001' }])).toString('base64'), bankAccountId: bank?.id });
        await run(org, 'bank_statement.import', { id: uploaded['statement'].id });
        const transaction = ((await run(org, 'bank_transaction.list', { bankAccountId: bank?.id, state: 'open', from: '2026-12-01', limit: 10, order: 'oldest' }))['transactions'] as Array<Record<string, any>>)[0] as Record<string, any>;
        expect(transaction['bookingDate']).toBe('2026-12-03');
        const unpaid = await receiptOf('RN-7001');
        const suggestions = (await run(org, 'bank_transaction.suggest', { id: transaction['id'] }))['suggestions'] as Array<Record<string, any>>;
        expect(suggestions[0]).toMatchObject({ kind: 'receipt', id: unpaid['id'], openAmount: 12000 });
        const matched = await run(org, 'bank_transaction.match', { id: transaction['id'], target: { receiptId: unpaid['id'] } });
        expect(matched['entry']).toMatchObject({ status: 'draft', entryDate: '2026-12-03' });
        await run(org, 'journal.post', { id: matched['entry'].id });
        expect(await run(org, 'receipt.get', { id: unpaid['id'] })).toMatchObject({ status: 'booked' });
        expect((await run(org, 'bank_transaction.get', { id: transaction['id'] }))['transaction']).toMatchObject({ state: 'matched' });
        const december = (await run(org, 'vat_return.compute', { period: { kind: 'month', year: 2026, month: 12 } }))['lines'] as Array<Record<string, any>>;
        expect(december.filter((line) => line['amount'] !== 0)).toEqual([expect.objectContaining({ lineKey: '060', amount: 2000 })]);
      });

      it('keeps the audit chain intact, and the commands of the open part are in it', async () => {
        expect(await run(org, 'audit.verify')).toMatchObject({ intact: true, firstBrokenSeq: null });
        const commands = new Set((await rows(`SELECT DISTINCT command FROM audit_event WHERE organization_id = $1 AND actor_id = $2`, [org.id, org.user])).map((row) => row.command));
        for (const name of ['receipt.import', 'receipt.import_open', 'bank_transaction.match', 'journal.post']) expect(commands.has(name), name).toBe(true);
      });

      it('changes nothing when it runs again', async () => {
        const fresh = await prepare('Open Years Again Org');
        const args = ['--bank-mapping', bankMappingFile, '--account-mapping', accountMappingFile];
        expect(await cli(fresh, args, { dir, until: FROM })).toMatchObject({ code: 0, err: '' });
        const before = await tally(fresh);
        expect(before.statuses).toEqual(['booked:4', 'imported:1', 'ready:6']);
        const again = await cli(fresh, args, { dir, until: FROM });
        expect(again).toMatchObject({ code: 0, err: '' });
        expect(again.out).toContain('2026: 0 receipts created, 10 already there; now 6 ready, 0 in review, 4 booked; refused: none');
        expect(await tally(fresh)).toEqual(before);
        expect(await run(fresh, 'audit.verify')).toMatchObject({ intact: true });
      });

      it('stops the open part when the account of a category is archived, still applies the closed part, and applies the open part on the next run', async () => {
        const archived = await prepare('Archived Category Org');
        const category = (await rows(`SELECT id FROM account WHERE organization_id = $1 AND template_key = 'AT:ea.office_supplies'`, [archived.id]))[0];
        await run(archived, 'account.set_active', { id: category?.id, active: false });
        const args = ['--bank-mapping', bankMappingFile, '--account-mapping', accountMappingFile];
        const stopped = await cli(archived, args, { dir, until: FROM });
        expect(stopped.code).toBe(3);
        expect(stopped.out).toContain('open_category_archived [flagged] account: 1');
        expect(stopped.out).toContain('open_part_not_applied [flagged] year: 1');
        expect(stopped.out).toContain('NOT applied');
        // the closed part is there, nothing of the open part
        expect(await tally(archived)).toMatchObject({ receipts: 1, entries: 1, statuses: ['imported:1'] });
        await run(archived, 'account.set_active', { id: category?.id, active: true });
        expect(await cli(archived, args, { dir, until: FROM })).toMatchObject({ code: 0, err: '' });
        expect((await tally(archived)).statuses).toEqual(['booked:4', 'imported:1', 'ready:6']);
      });
    });

    describe('a revenue voucher that refunds an expense (ADR-0045, expense refund target)', () => {
      const FROM = '2026-11-30';
      let org: Org;
      let dir: string;
      let bankMappingFile: string;
      let accountMappingFile: string;
      const receiptOf = async (number: string) => {
        const found = (await rows(`SELECT id FROM receipt WHERE organization_id = $1 AND document_number = $2`, [org.id, number]))[0];
        return run(org, 'receipt.get', { id: found?.id });
      };
      const tally = async (target: Org) => ({
        receipts: await count(`SELECT count(*) AS n FROM receipt WHERE organization_id = $1`, [target.id]),
        entries: await count(`SELECT count(*) AS n FROM journal_entry WHERE organization_id = $1`, [target.id]),
        journalLines: await count(`SELECT count(*) AS n FROM journal_line WHERE organization_id = $1`, [target.id]),
        matches: await count(`SELECT count(*) AS n FROM bank_match WHERE organization_id = $1`, [target.id]),
        statuses: (await rows(`SELECT status, count(*)::int AS n FROM receipt WHERE organization_id = $1 GROUP BY status ORDER BY status`, [target.id])).map((row) => `${row.status}:${row.n}`),
      });
      const prepare = async (name: string): Promise<Org> => {
        const created = await newOrg(name);
        await run(created, 'chart.install_country_template', { vatScheme: 'AT:standard', on: '2026-03-15' });
        await run(created, 'tax_profile.set', { validFrom: '2026-01-01', vatScheme: 'AT:standard', vatBasis: 'cash', vatFilingFrequency: 'monthly', profitVatTreatment: 'net' });
        return created;
      };

      beforeAll(async () => {
        dir = join(work, 'export-refund');
        await writeExport(
          dir,
          openYearExport((b) => {
            // goods bought on account 101 and sent back: the supplier's credit note is a revenue voucher on the same expense account, paid on a credit in October
            b.transaction(352, 201, '2026-10-12', { amount: 12000 });
            b.voucher({ id: 7061, date: '2026-10-05', direction: 'D', status: '1000', positions: [{ account: 101, rate: 20, net: 10000 }], file: new TextEncoder().encode('%PDF-1.7 refund') });
            b.link({ object: 'Voucher', documentId: 7061, transaction: 352, amount: 12000, date: '2026-10-12' });
          }),
        );
        const bankTemplate = join(work, 'refund-bank-template.json');
        expect(await cli(null, ['--dry-run', '--write-bank-mapping', bankTemplate], { dir, until: FROM })).toMatchObject({ code: 0, err: '' });
        const bankFile = JSON.parse(await readFile(bankTemplate, 'utf8')) as { checkAccounts: Array<Record<string, any>> };
        for (const account of bankFile.checkAccounts) {
          account['target'] = account['id'] === '201' ? 'bank_account' : 'none';
          if (account['id'] === '201') account['bankAccount'] = { name: 'Plover Girokonto', iban: BANK_IBAN };
        }
        bankMappingFile = join(work, 'refund-bank-filled.json');
        await writeFile(bankMappingFile, JSON.stringify(bankFile));
        const template = join(work, 'refund-accounts-template.json');
        expect(await cli(null, ['--dry-run', '--bank-mapping', bankMappingFile, '--write-account-mapping', template], { dir, until: FROM })).toMatchObject({ code: 0, err: '' });
        const mapping = JSON.parse(await readFile(template, 'utf8')) as { combinations: Array<Record<string, unknown>> };
        for (const row of mapping.combinations) {
          const income = row['direction'] === 'income';
          // the income row of the expense account 101 is the refund; any other income row is income as before
          const refund = income && row['accountId'] === '101';
          if (refund) row['target'] = 'expense_refund';
          row['category'] = income && !refund ? 'AT:ea.revenue_services' : 'AT:ea.office_supplies';
          row['taxCodeKey'] = income ? 'AT:vat.standard' : row['accountId'] === '102' ? 'AT:vat.reverse_charge.foreign_service' : row['ratePercent'] === 20 ? 'AT:vat.standard' : row['ratePercent'] === 10 ? 'AT:vat.reduced_10' : 'AT:vat.input.none';
        }
        accountMappingFile = join(work, 'refund-accounts-filled.json');
        await writeFile(accountMappingFile, JSON.stringify(mapping));
        org = await prepare('Expense Refund Org');
      });

      it('books the credit as a credit note of a supplier: the expense and the input tax go down, the bank account goes up, the transaction is matched', async () => {
        const result = await cli(org, ['--bank-mapping', bankMappingFile, '--account-mapping', accountMappingFile], { dir, until: FROM });
        expect(result).toMatchObject({ code: 0, err: '' });
        const receipt = await receiptOf('RN-7061');
        expect(receipt).toMatchObject({ status: 'booked', origin: 'import', direction: 'expense', kind: 'credit_note', netTotal: 10000, taxTotal: 2000, grossTotal: 12000 });
        expect((await rows(`SELECT template_key, kind FROM account WHERE id = $1`, [receipt['lines'][0].accountId]))[0]).toEqual({ template_key: 'AT:ea.office_supplies', kind: 'expense' });
        const entry = await run(org, 'journal.get', { id: receipt['entries'][0].id });
        expect(entry).toMatchObject({ sourceType: 'receipt', status: 'posted', entryDate: '2026-10-12' });
        const bank = (await rows(`SELECT id, ledger_account_id FROM bank_account WHERE organization_id = $1`, [org.id]))[0];
        expect(entry['lines'].filter((line: any) => line.accountId === bank?.ledger_account_id).map((line: any) => line.amount)).toEqual([12000]);
        // the expense account is credited by the net amount, the input tax by the tax
        expect(entry['lines'].map((line: any) => line.amount).sort((a: number, b: number) => a - b)).toEqual([-10000, -2000, 12000]);
        const transactions = (await run(org, 'bank_transaction.list', { bankAccountId: bank?.id, limit: 100, order: 'oldest' }))['transactions'] as Array<Record<string, any>>;
        expect(transactions.find((transaction) => transaction['bankReference'] === 'sevdesk:352')).toMatchObject({ state: 'matched' });
        // the input tax of October is reduced by the tax of the credit note (the VAT return shows it on its correction line 067 as a positive amount, as for any credit note of a supplier)
        const october = ((await run(org, 'vat_return.compute', { period: { kind: 'month', year: 2026, month: 10 } }))['lines'] as Array<Record<string, any>>).filter((line) => line['amount'] !== 0);
        expect(october.map((line) => [line['lineKey'], line['amount']])).toEqual([['067', 2000]]);
        // the other revenue voucher (account 102) stays an income receipt
        expect(await receiptOf('RN-7011')).toMatchObject({ direction: 'income', kind: 'other' });
      });

      it('changes nothing when it runs again', async () => {
        const before = await tally(org);
        const again = await cli(org, ['--bank-mapping', bankMappingFile, '--account-mapping', accountMappingFile], { dir, until: FROM });
        expect(again).toMatchObject({ code: 0, err: '' });
        expect(await tally(org)).toEqual(before);
        expect(await run(org, 'audit.verify')).toMatchObject({ intact: true });
      });
    });

    it('refuses a database whose schema is not up to date', async () => {
      const old = await createTestDatabase({ migrations: false });
      const directory = await mkdtemp(join(tmpdir(), 'marie-0007-only-'));
      try {
        for (const name of (await readdir(MIGRATIONS_DIRECTORY)).filter((file) => file < '0008')) await cp(join(MIGRATIONS_DIRECTORY, name), join(directory, name));
        await migrate({ connectionString: old.ownerUrl, directory });
        const result = await cli({ id: '00000000-0000-7000-8000-0000000000aa', user: '00000000-0000-7000-8000-0000000000bb' }, [], { database: old });
        expect(result.code).toBe(1);
        expect(result.err).toMatch(/schema is behind this code.*0008_import\.sql/);
        expect(result.out).toMatch(/^Manifest: ok \(\d+ files unchanged since they were fetched\)\.\n(Left out without a decision: \d+ \(.*\)\.\n)?$/);
      } finally {
        await rm(directory, { recursive: true, force: true });
        await old.drop();
      }
    });

    it('refuses an organization that does not exist, a missing option and a closed year that is not over', async () => {
      expect(await cli({ id: '00000000-0000-7000-8000-0000000000aa', user: '00000000-0000-7000-8000-0000000000bb' })).toMatchObject({ code: 1 });
      expect(await runImportCli(['--until', '2026-01-01'], { env: {}, out: () => undefined, err: () => undefined })).toBe(2);
      expect(await cli(null, ['--dry-run'], { until: '2026-07-01', closedThrough: '2026' })).toMatchObject({ code: 2 });
      expect(await runImportCli(['--export-dir', exportDir, '--until', '2026-01-01'], { env: {}, out: () => undefined, err: () => undefined })).toBe(2);
    });
  });

  describe('the seal of the export', () => {
    const copyOfExport = async (name: string): Promise<string> => {
      const directory = join(work, name);
      await cp(exportDir, directory, { recursive: true });
      return directory;
    };
    const runsOf = (org: Org) => count(`SELECT count(*) AS n FROM import_run WHERE organization_id = $1`, [org.id]);

    it('refuses an export whose files changed, before anything is read or written, in a dry run as well', async () => {
      const org = await newOrg('Tampered Org');
      const dir = await copyOfExport('export-tampered');
      await writeFile(join(dir, 'vouchers.json'), `${await readFile(join(dir, 'vouchers.json'), 'utf8')} `);
      await writeFile(join(dir, 'extra.json'), '{}');
      for (const extra of [[], ['--dry-run']]) {
        const result = await cli(org, extra, { dir });
        expect(result.code).toBe(1);
        expect(result.out).toBe('');
        expect(result.err).toContain('manifest_mismatch (file_changed=1, file_unlisted=1)');
        for (const text of ['vouchers', 'extra', '.json']) expect(result.err).not.toContain(text);
      }
      expect(await runsOf(org)).toBe(0);
    });

    it('refuses a manifest that cannot be read', async () => {
      const dir = await copyOfExport('export-broken-manifest');
      await writeFile(join(dir, 'manifest.json'), '{ not json');
      const result = await cli(null, ['--dry-run'], { dir });
      expect(result.code).toBe(1);
      expect(result.err).toContain('manifest_mismatch (manifest_unreadable=1)');
    });

    it('refuses an export without a manifest for a real run, flags it in a dry run, and applies it only with --allow-unsealed', async () => {
      const org = await newOrg('Unsealed Org');
      const dir = await copyOfExport('export-unsealed');
      await rm(join(dir, 'manifest.json'));

      const refusal = await cli(org, [], { dir });
      expect(refusal.code).toBe(1);
      expect(refusal.err).toContain('manifest_missing');
      expect(refusal.out).toBe('');
      expect(await runsOf(org)).toBe(0);

      const dry = await cli(org, ['--dry-run', '--report', join(work, 'report-unsealed-dry.json')], { dir });
      expect(dry).toMatchObject({ code: 0, err: '' });
      expect(dry.out).toMatch(/manifest_missing \[flagged\] resource: 1/);
      expect(JSON.parse(await readFile(join(work, 'report-unsealed-dry.json'), 'utf8')).problems).toContainEqual({ reason: 'manifest_missing', kind: 'resource', count: 1, disposition: 'flagged' });
      expect(await runsOf(org)).toBe(0);

      const allowed = await cli(org, ['--allow-unsealed'], { dir });
      expect(allowed).toMatchObject({ code: 0, err: '' });
      expect(allowed.out).toContain('Applied (completed)');
      expect(allowed.out).toMatch(/manifest_missing \[flagged\] resource: 1/);
      expect(await rows(`SELECT manifest_sha256 FROM import_run WHERE organization_id = $1`, [org.id])).toEqual([{ manifest_sha256: null }]);
      expect((await run(org, 'import.list_runs', {}))['runs']).toEqual([expect.objectContaining({ manifestSha256: null })]);
    });

    it('does not let --allow-unsealed wave through files that do not match their manifest', async () => {
      const dir = await copyOfExport('export-tampered-allowed');
      await writeFile(join(dir, 'extra.json'), '{}');
      expect(await cli(null, ['--dry-run', '--allow-unsealed'], { dir })).toMatchObject({ code: 1 });
    });
  });

  describe('migration 0008', () => {
    it('applies on top of 0007 and keeps what is there', async () => {
      const blank = await createTestDatabase({ migrations: false });
      const directory = await mkdtemp(join(tmpdir(), 'marie-0008-'));
      try {
        for (const name of (await readdir(MIGRATIONS_DIRECTORY)).filter((file) => file < '0008')) await cp(join(MIGRATIONS_DIRECTORY, name), join(directory, name));
        const upToSeven = await migrate({ connectionString: blank.ownerUrl, directory });
        expect(upToSeven.applied.at(-1)).toBe('0007_receipts.sql');
        const org = await seedOrganization(blank.admin);
        await blank.admin.query(`INSERT INTO fiscal_period (organization_id, year, status) VALUES ($1, 2024, 'closed'), ($1, 2026, 'open')`, [org]);
        await blank.admin.query(`INSERT INTO receipt (organization_id, created_by_actor_type, created_by_actor_id) VALUES ($1, 'user', 'u')`, [org]);
        await blank.admin.query(`INSERT INTO account (organization_id, key, name, kind) VALUES ($1, 'a', 'A', 'asset')`, [org]);
        expect((await migrate({ connectionString: blank.ownerUrl })).applied.slice(0, 1)).toEqual(['0008_import.sql']);
        expect((await blank.admin.query(`SELECT year, status, imported FROM fiscal_period ORDER BY year`)).rows).toEqual([
          { year: 2024, status: 'closed', imported: false },
          { year: 2026, status: 'open', imported: false },
        ]);
        expect((await blank.admin.query(`SELECT status, origin FROM receipt`)).rows).toEqual([{ status: 'inbox', origin: 'capture' }]);
        expect((await blank.admin.query(`SELECT origin FROM account`)).rows).toEqual([{ origin: 'native' }]);
        // the old transitions still work, the new tables are tenant tables
        await blank.admin.query(`UPDATE receipt SET status = 'needs_review'`);
        await expect(blank.admin.query(`UPDATE receipt SET status = 'imported'`)).rejects.toThrow(/receipt_transition|receipt_origin_status/);
        for (const table of ['import_run', 'external_reference']) {
          const flags = (await blank.admin.query(`SELECT relrowsecurity, relforcerowsecurity FROM pg_class WHERE relname = $1`, [table])).rows[0];
          expect(flags, table).toEqual({ relrowsecurity: true, relforcerowsecurity: true });
        }
        // a closed year stays closed (migration 0081), a native one as well as an imported one
        await expect(blank.admin.query(`UPDATE fiscal_period SET status = 'open' WHERE year = 2024`)).rejects.toThrow(/period_closed/);
        await blank.admin.query(`UPDATE fiscal_period SET status = 'closed', imported = true WHERE year = 2026`);
        await expect(blank.admin.query(`UPDATE fiscal_period SET status = 'open' WHERE year = 2026`)).rejects.toThrow(/period_closed/);
      } finally {
        await rm(directory, { recursive: true, force: true });
        await blank.drop();
      }
    });
  });

  describe('with a bank mapping', () => {
    const SECRETS = [...FIXTURE_SECRETS, 'Plover Girokonto', BANK_IBAN];
    let dirA: string;
    let dirB: string;

    /** The bank (201) becomes a bank account, the cash desk (202) is left out. The template is made by the command line itself. */
    const mappingFor = async (dir: string, name: string, until = '2026-01-01', change: (alpha: Record<string, any>) => void = () => undefined): Promise<string> => {
      const template = join(work, `${name}-template.json`);
      const written = await cli(null, ['--dry-run', '--write-bank-mapping', template], { dir, until });
      expect(written).toMatchObject({ code: 0, err: '' });
      const file = JSON.parse(await readFile(template, 'utf8')) as { checkAccounts: Array<Record<string, any>> };
      for (const account of file.checkAccounts) {
        account['target'] = account['id'] === '201' ? 'bank_account' : 'none';
        if (account['id'] === '201') {
          account['bankAccount'] = { name: 'Plover Girokonto', iban: BANK_IBAN };
          change(account);
        }
      }
      const filled = join(work, `${name}-filled.json`);
      await writeFile(filled, JSON.stringify(file));
      return filled;
    };
    const bankOrg = async (name: string): Promise<Org> => {
      const org = await newOrg(name);
      await run(org, 'chart.install_country_template', { vatScheme: 'AT:standard', on: austria.meta.knowledgeFrom });
      return org;
    };
    const bankAccountOf = async (org: Org) => (await rows(`SELECT id, name, iban, start_date::text AS start_date, seam_date::text AS seam_date, ledger_account_id, active FROM bank_account WHERE organization_id = $1`, [org.id]))[0];
    const tally = async (org: Org) => ({
      entries: await count(`SELECT count(*) AS n FROM journal_entry WHERE organization_id = $1`, [org.id]),
      matches: await count(`SELECT count(*) AS n FROM bank_match WHERE organization_id = $1`, [org.id]),
      transactions: await count(`SELECT count(*) AS n FROM bank_transaction WHERE organization_id = $1`, [org.id]),
      statements: await count(`SELECT count(*) AS n FROM bank_statement WHERE organization_id = $1`, [org.id]),
      references: await count(`SELECT count(*) AS n FROM external_reference WHERE organization_id = $1`, [org.id]),
    });

    beforeAll(async () => {
      dirA = join(work, 'export-bank-a');
      await writeExport(dirA, syntheticExport());
      dirB = join(work, 'export-bank-b');
      await writeExport(
        dirB,
        syntheticExport((b) => {
          b.transaction(310, 201, '2025-12-01', { amount: -1200 });
          b.voucher({ id: 5021, date: '2025-11-20', positions: [{ account: 101, rate: 20, net: 1000 }] });
          b.link({ object: 'Voucher', documentId: 5021, transaction: 310, amount: 1200, date: '2025-12-01' });
        }),
      );
    });

    describe('one run through 2025', () => {
      let org: Org;
      let first: Cli;
      let report: string;

      beforeAll(async () => {
        org = await bankOrg('Bank Mapping Org');
        const mapping = await mappingFor(dirA, 'one');
        report = join(work, 'report-bank-first.json');
        first = await cli(org, ['--bank-mapping', mapping, '--report', report], { dir: dirA });
      });

      it('finishes, and says only codes and counts: not the names, the IBANs or the texts of the account', async () => {
        expect(first.err).toBe('');
        expect(first.code).toBe(0);
        expect(first.out).toContain('bank transactions: 6 added, 0 duplicates, 1 after the seam, 0 of amount 0, unreadable: bad_amount 1');
        expect(first.out).toContain('bank matches: 11 created, 0 already there');
        const text = await readFile(report, 'utf8');
        for (const secret of SECRETS) {
          expect(first.out, secret).not.toContain(secret);
          expect(text, secret).not.toContain(secret);
        }
        for (const row of await rows(`SELECT counts::text AS counts FROM import_run WHERE organization_id = $1`, [org.id])) for (const secret of SECRETS) expect(row.counts, secret).not.toContain(secret);
        expect(JSON.parse(text)).toMatchObject({ applied: { status: 'completed', accounts: { created: 8 }, entries: { created: 14 }, bank: { accounts: { created: 1 }, matches: { created: 11 } } } });
      });

      it('makes the bank account on the ledger account of the chart, with the seam and a start date after the closed years, and remembers it by a reference', async () => {
        const bank = await bankAccountOf(org);
        expect(bank).toMatchObject({ name: 'Plover Girokonto', iban: BANK_IBAN, start_date: '2026-01-01', seam_date: '2025-09-10', active: true });
        expect(await rows(`SELECT key, origin, active FROM account WHERE organization_id = $1 AND id = $2`, [org.id, bank?.ledger_account_id])).toEqual([{ key: 'at:sys.bank', origin: 'native', active: true }]);
        expect(await rows(`SELECT source_kind, source_id, target_type, target_id FROM external_reference WHERE organization_id = $1 AND source_kind = 'bank_account'`, [org.id])).toEqual([
          { source_kind: 'bank_account', source_id: '201', target_type: 'bank_account', target_id: bank?.id },
        ]);
        // no imported account for the mapped check account
        expect(await count(`SELECT count(*) AS n FROM account WHERE organization_id = $1 AND origin = 'import'`, [org.id])).toBe(8);
        expect(await count(`SELECT count(*) AS n FROM external_reference WHERE organization_id = $1 AND source_kind = 'check_account'`, [org.id])).toBe(1);
      });

      it('stores the transactions of the closed years, none of them open, and counts what it left out', async () => {
        const bank = await bankAccountOf(org);
        expect(await rows(`SELECT format, status, source_account_ref, added_count, skipped_after_seam FROM bank_statement WHERE organization_id = $1`, [org.id])).toEqual([
          { format: 'sevdesk', status: 'imported', source_account_ref: '201', added_count: 6, skipped_after_seam: 1 },
        ]);
        expect((await rows(`SELECT dedupe_key FROM bank_transaction WHERE organization_id = $1 ORDER BY booking_date, dedupe_key`, [org.id])).map((row) => row.dedupe_key)).toEqual([
          'sevdesk:307', 'sevdesk:301', 'sevdesk:304', 'sevdesk:305', 'sevdesk:302', 'sevdesk:308',
        ]);
        const listed = (await run(org, 'bank_transaction.list', { bankAccountId: bank?.id, limit: 100, order: 'oldest' }))['transactions'] as Array<Record<string, any>>;
        expect(listed).toHaveLength(6);
        for (const transaction of listed) expect(transaction['state']).toBe('before_start');
        expect((await run(org, 'bank_transaction.list', { bankAccountId: bank?.id, state: 'open', limit: 100, order: 'oldest' }))['transactions']).toEqual([]);
      });

      it('books the payments on the ledger account of the bank account, as imported entries of closed years, and links them with the amount of the payment', async () => {
        const bank = await bankAccountOf(org);
        const onBank = await rows(
          `SELECT e.id, e.source_type, e.status FROM journal_entry e JOIN journal_line l ON l.entry_id = e.id WHERE e.organization_id = $1 AND l.account_id = $2 GROUP BY e.id`,
          [org.id, bank?.ledger_account_id],
        );
        expect(onBank).toHaveLength(12);
        for (const entry of onBank) expect(entry).toMatchObject({ source_type: 'import', status: 'posted' });
        expect(await count(`SELECT count(*) AS n FROM bank_match WHERE organization_id = $1`, [org.id])).toBe(11);
        // every link has the amount of what the entry moves on the bank account
        expect(
          await count(
            `SELECT count(*) AS n FROM bank_match m JOIN (SELECT entry_id, sum(amount) AS moved FROM journal_line WHERE organization_id = $1 AND account_id = $2 GROUP BY entry_id) l ON l.entry_id = m.journal_entry_id
             WHERE m.organization_id = $1 AND m.amount <> l.moved`,
            [org.id, bank?.ledger_account_id],
          ),
        ).toBe(0);
        expect(await rows(`SELECT year, status, imported FROM fiscal_period WHERE organization_id = $1 ORDER BY year`, [org.id])).toEqual([2023, 2024, 2025].map((year) => ({ year, status: 'closed', imported: true })));
        // the transaction that was paid by two documents is covered by both links
        const listed = (await run(org, 'bank_transaction.list', { bankAccountId: bank?.id, limit: 100, order: 'oldest' }))['transactions'] as Array<Record<string, any>>;
        const two = listed.find((transaction) => transaction['bankReference'] === 'sevdesk:305') as Record<string, any>;
        expect(two).toMatchObject({ matchedAmount: -9830, openAmount: 0 });
      });

      it('keeps the audit chain intact and the filings away from the imported years', async () => {
        expect(await run(org, 'audit.verify')).toMatchObject({ intact: true, firstBrokenSeq: null });
        const commands = new Set((await rows(`SELECT DISTINCT command FROM audit_event WHERE organization_id = $1 AND actor_id = $2`, [org.id, org.user])).map((row) => row.command));
        for (const name of ['import.bank_account', 'bank_account.update', 'bank_statement.upload', 'bank_statement.import', 'import.bank_match', 'import.entry']) expect(commands.has(name), name).toBe(true);
        const result = await refused(org, 'vat_return.compute', { period: { kind: 'month', year: 2025, month: 3 } });
        expect(result.code).toBe('imported_year');
      });

      it('does nothing at all when it runs again with the same export', async () => {
        const mapping = await mappingFor(dirA, 'one-again');
        const before = await tally(org);
        const again = await cli(org, ['--bank-mapping', mapping, '--report', join(work, 'report-bank-again.json')], { dir: dirA });
        expect(again.code).toBe(0);
        expect(JSON.parse(await readFile(join(work, 'report-bank-again.json'), 'utf8')).applied.bank).toEqual({
          accounts: { created: 0, existing: 1 },
          statements: { created: 0, existing: 1 },
          transactions: { added: 0, duplicates: 0, skippedAfterSeam: 0, skippedZero: 0, unreadable: {} },
          matches: { created: 0, existing: 11 },
        });
        expect(await tally(org)).toEqual(before);
      });

      it('refuses to move the seam to before stored transactions: nothing is stored for the account in that run, said with codes, and the data is as it was', async () => {
        const earlier = await mappingFor(dirA, 'one-earlier', '2026-01-01', (alpha) => (alpha['seamDate'] = '2025-03-20'));
        const before = await tally(org);
        const refusedRun = await cli(org, ['--bank-mapping', earlier, '--report', join(work, 'report-bank-seam.json')], { dir: dirA });
        expect(refusedRun.code).toBe(3);
        const applied = JSON.parse(await readFile(join(work, 'report-bank-seam.json'), 'utf8')).applied;
        const reasons = applied.problems.map((problem: { reason: string }) => problem.reason);
        expect(reasons).toContain('rejected:seam_in_use');
        expect(reasons).toContain('bank_transactions_not_stored');
        expect(applied.bank.statements).toEqual({ created: 0, existing: 0 });
        expect((await bankAccountOf(org))?.seam_date).toBe('2025-09-10');
        expect(await tally(org)).toEqual(before);
        for (const secret of SECRETS) expect(refusedRun.out + refusedRun.err, secret).not.toContain(secret);
      });
    });

    it('adds only the new transactions and their links when a newer export comes, and links entries of a year that was closed by that run', async () => {
      const org = await bankOrg('Newer Export Org');
      const one = await cli(org, ['--bank-mapping', await mappingFor(dirA, 'step1')], { dir: dirA, closedThrough: '2024' });
      expect(one).toMatchObject({ code: 0, err: '' });
      expect(await count(`SELECT count(*) AS n FROM bank_match WHERE organization_id = $1`, [org.id])).toBe(5);
      expect((await bankAccountOf(org))?.start_date).toBe('2025-01-01');
      // 2025 is not closed yet: its transactions are stored, and are open to match
      const bank = await bankAccountOf(org);
      expect(((await run(org, 'bank_transaction.list', { bankAccountId: bank?.id, state: 'open', limit: 100, order: 'oldest' }))['transactions'] as unknown[]).length).toBe(2);

      const two = await cli(org, ['--bank-mapping', await mappingFor(dirB, 'step2'), '--report', join(work, 'report-bank-newer.json')], { dir: dirB, closedThrough: '2025' });
      expect(two).toMatchObject({ code: 0, err: '' });
      const applied = JSON.parse(await readFile(join(work, 'report-bank-newer.json'), 'utf8')).applied;
      expect(applied.bank.statements).toEqual({ created: 1, existing: 0 });
      expect(applied.bank.transactions).toEqual({ added: 1, duplicates: 6, skippedAfterSeam: 1, skippedZero: 0, unreadable: { bad_amount: 1 } });
      expect(applied.bank.matches).toEqual({ created: 7, existing: 5 });
      expect((await bankAccountOf(org))?.seam_date).toBe('2025-12-01');
      expect(await count(`SELECT count(*) AS n FROM bank_transaction WHERE organization_id = $1`, [org.id])).toBe(7);
      expect(await count(`SELECT count(*) AS n FROM bank_match WHERE organization_id = $1`, [org.id])).toBe(12);
      expect(await count(`SELECT count(*) AS n FROM bank_statement WHERE organization_id = $1 AND status = 'imported'`, [org.id])).toBe(2);
      expect(await rows(`SELECT year FROM fiscal_period WHERE organization_id = $1 AND status = 'closed' AND imported ORDER BY year`, [org.id])).toEqual([{ year: 2023 }, { year: 2024 }, { year: 2025 }]);
      expect(await run(org, 'audit.verify')).toMatchObject({ intact: true });
    });

    it('finds a bank account that was there before by its IBAN, and leaves its name and start date alone', async () => {
      const org = await bankOrg('Existing Bank Org');
      const mine = (await run(org, 'bank_account.create', { name: 'Mein Girokonto', iban: BANK_IBAN, startDate: '2024-01-01' }))['bankAccount'];
      const result = await cli(org, ['--bank-mapping', await mappingFor(dirA, 'existing')], { dir: dirA });
      expect(result).toMatchObject({ code: 0, err: '' });
      expect(await rows(`SELECT id, name, start_date::text AS start_date, seam_date::text AS seam_date FROM bank_account WHERE organization_id = $1`, [org.id])).toEqual([
        { id: mine['id'], name: 'Mein Girokonto', start_date: '2024-01-01', seam_date: '2025-09-10' },
      ]);
      expect(await count(`SELECT count(*) AS n FROM external_reference WHERE organization_id = $1 AND source_kind = 'bank_account' AND target_id = $2`, [org.id, mine['id']])).toBe(1);
    });

    it('is the former result without a mapping: the check account is an imported, archived account, no bank account and no transaction exists', async () => {
      const org = await bankOrg('No Mapping Org');
      const result = await cli(org, ['--report', join(work, 'report-no-mapping.json')], { dir: dirA });
      expect(result).toMatchObject({ code: 0, err: '' });
      expect(await count(`SELECT count(*) AS n FROM bank_account WHERE organization_id = $1`, [org.id])).toBe(0);
      expect(await count(`SELECT count(*) AS n FROM bank_transaction WHERE organization_id = $1`, [org.id])).toBe(0);
      expect(await count(`SELECT count(*) AS n FROM account WHERE organization_id = $1 AND origin = 'import' AND active = false`, [org.id])).toBe(9);
      expect(JSON.parse(await readFile(join(work, 'report-no-mapping.json'), 'utf8')).problems).toContainEqual({ reason: 'bank_mapping_missing', kind: 'resource', count: 1, disposition: 'flagged' });
    });

    it('refuses a mapping that leaves a check account undecided before anything is written', async () => {
      const org = await bankOrg('Refused Mapping Org');
      const template = join(work, 'refused-template.json');
      expect((await cli(null, ['--dry-run', '--write-bank-mapping', template], { dir: dirA })).code).toBe(0);
      const accountsBefore = await count(`SELECT count(*) AS n FROM account WHERE organization_id = $1`, [org.id]);
      const result = await cli(org, ['--bank-mapping', template], { dir: dirA });
      expect(result.code).toBe(1);
      expect(result.err).toContain('bank_mapping_undecided: 2');
      for (const table of ['journal_entry', 'bank_account', 'import_run']) expect(await count(`SELECT count(*) AS n FROM ${table} WHERE organization_id = $1`, [org.id]), table).toBe(0);
      expect(await count(`SELECT count(*) AS n FROM account WHERE organization_id = $1`, [org.id])).toBe(accountsBefore);
    });
  });
  describe('with the cash box, the Austrian module and a 2026 open year', () => {
    const FROM = '2026-11-30';
    let dir: string;
    let org: Org;
    let first: Cli;
    let reportPath: string;
    let bankMappingFile: string;
    let accountMappingFile: string;
    const cashAccount = async (target: Org) => (await rows(`SELECT id FROM account WHERE organization_id = $1 AND system_role = 'cash'`, [target.id]))[0]?.id as string;
    const receiptOf = async (number: string) => run(org, 'receipt.get', { id: (await rows(`SELECT id FROM receipt WHERE organization_id = $1 AND document_number = $2`, [org.id, number]))[0]?.id });
    const tally = async (target: Org) => ({
      receipts: await count(`SELECT count(*) AS n FROM receipt WHERE organization_id = $1`, [target.id]),
      entries: await count(`SELECT count(*) AS n FROM journal_entry WHERE organization_id = $1`, [target.id]),
      journalLines: await count(`SELECT count(*) AS n FROM journal_line WHERE organization_id = $1`, [target.id]),
      references: await count(`SELECT count(*) AS n FROM external_reference WHERE organization_id = $1`, [target.id]),
      matches: await count(`SELECT count(*) AS n FROM bank_match WHERE organization_id = $1`, [target.id]),
      transactions: await count(`SELECT count(*) AS n FROM bank_transaction WHERE organization_id = $1`, [target.id]),
    });

    beforeAll(async () => {
      dir = join(work, 'export-cash');
      await writeExport(
        dir,
        openYearExport((b) => {
          // a voucher of the closed year 2025, paid in cash (202)
          b.transaction(402, 202, '2025-04-10', { amount: -12000 });
          b.voucher({ id: 7101, date: '2025-04-01', positions: [{ account: 101, rate: 20, net: 10000 }], file: new TextEncoder().encode('%PDF-1.7 closed cash') });
          b.link({ object: 'Voucher', documentId: 7101, transaction: 402, amount: 12000, date: '2025-04-10' });
        }),
      );
      const bankTemplate = join(work, 'cash-bank-template.json');
      expect(await cli(null, ['--dry-run', '--write-bank-mapping', bankTemplate], { dir, until: FROM })).toMatchObject({ code: 0, err: '' });
      const bankFile = JSON.parse(await readFile(bankTemplate, 'utf8')) as { checkAccounts: Array<Record<string, any>> };
      for (const account of bankFile.checkAccounts) {
        account['target'] = account['id'] === '201' ? 'bank_account' : 'cash';
        if (account['id'] === '201') account['bankAccount'] = { name: 'Plover Girokonto', iban: BANK_IBAN };
      }
      bankMappingFile = join(work, 'cash-bank-filled.json');
      await writeFile(bankMappingFile, JSON.stringify(bankFile));
      const template = join(work, 'cash-accounts-template.json');
      expect(await cli(null, ['--dry-run', '--bank-mapping', bankMappingFile, '--write-account-mapping', template], { dir, until: FROM })).toMatchObject({ code: 0, err: '' });
      const mapping = JSON.parse(await readFile(template, 'utf8')) as { combinations: Array<Record<string, unknown>> };
      for (const row of mapping.combinations) {
        const income = row['direction'] === 'income';
        row['category'] = income ? 'AT:ea.revenue_services' : 'AT:ea.office_supplies';
        row['taxCodeKey'] = income ? 'AT:vat.standard' : row['ratePercent'] === 20 ? 'AT:vat.standard' : row['ratePercent'] === 10 ? 'AT:vat.reduced_10' : 'AT:vat.input.none';
      }
      accountMappingFile = join(work, 'cash-accounts-filled.json');
      await writeFile(accountMappingFile, JSON.stringify(mapping));
      org = await newOrg('Cash Box Org');
      await run(org, 'chart.install_country_template', { vatScheme: 'AT:standard', on: '2026-03-15' });
      await run(org, 'tax_profile.set', { validFrom: '2026-01-01', vatScheme: 'AT:standard', vatBasis: 'cash', vatFilingFrequency: 'monthly', profitVatTreatment: 'net' });
      reportPath = join(work, 'report-cash.json');
      first = await cli(org, ['--bank-mapping', bankMappingFile, '--account-mapping', accountMappingFile, '--report', reportPath], { dir, until: FROM });
    });

    it('finishes, with one bank account only: the cash check account makes none and stores no transaction', async () => {
      expect(first.err).toBe('');
      expect(first.code).toBe(0);
      expect(first.out).toContain('cash box: 1 check accounts');
      expect(await count(`SELECT count(*) AS n FROM bank_account WHERE organization_id = $1`, [org.id])).toBe(1);
      expect(await count(`SELECT count(*) AS n FROM external_reference WHERE organization_id = $1 AND source_kind = 'check_account'`, [org.id])).toBe(0);
      expect(await count(`SELECT count(*) AS n FROM bank_transaction WHERE organization_id = $1 AND dedupe_key IN ('sevdesk:304', 'sevdesk:402')`, [org.id])).toBe(0);
      const report = await readFile(reportPath, 'utf8');
      for (const secret of [...FIXTURE_SECRETS, 'Plover Girokonto', BANK_IBAN, 'AT:ea.office_supplies']) {
        expect(first.out, secret).not.toContain(secret);
        expect(report, secret).not.toContain(secret);
      }
    });

    it('books the paid receipt of the open year on the cash account with receipt.book, on the payment date, and posts it', async () => {
      const receipt = await receiptOf('RN-7008');
      expect(receipt).toMatchObject({ status: 'booked', origin: 'import', grossTotal: 12000 });
      const entry = await run(org, 'journal.get', { id: receipt['entries'][0].id });
      expect(entry).toMatchObject({ sourceType: 'receipt', status: 'posted', entryDate: '2026-06-01' });
      expect(entry['lines'].filter((line: any) => line.amount === -12000).map((line: any) => line.accountId)).toEqual([await cashAccount(org)]);
      // the bank-paid ones are booked as before
      expect((await receiptOf('RN-7002'))['status']).toBe('booked');
      const audited = new Set((await rows(`SELECT DISTINCT command FROM audit_event WHERE organization_id = $1 AND actor_id = $2`, [org.id, org.user])).map((row) => row.command));
      expect(audited.has('receipt.book')).toBe(true);
    });

    it('moves the cash account in the closed year, with no imported account for the cash check account', async () => {
      const cash = await cashAccount(org);
      const closed = await rows(`SELECT e.entry_date::text AS date, e.source_type, l.amount FROM journal_entry e JOIN journal_line l ON l.entry_id = e.id WHERE e.organization_id = $1 AND l.account_id = $2 AND e.entry_date < '2026-01-01'`, [org.id, cash]);
      expect(closed).toEqual([{ date: '2025-04-10', source_type: 'import', amount: -12000 }]);
      expect(await count(`SELECT count(*) AS n FROM account WHERE organization_id = $1 AND origin = 'import' AND name LIKE '%Cash Desk%'`, [org.id])).toBe(0);
      expect(await rows(`SELECT year, status, imported FROM fiscal_period WHERE organization_id = $1 ORDER BY year`, [org.id])).toEqual([{ year: 2025, status: 'closed', imported: true }]);
    });

    it('does nothing when it runs again, and keeps the audit chain intact', async () => {
      const before = await tally(org);
      const again = await cli(org, ['--bank-mapping', bankMappingFile, '--account-mapping', accountMappingFile], { dir, until: FROM });
      expect(again).toMatchObject({ code: 0, err: '' });
      expect(await tally(org)).toEqual(before);
      expect(await run(org, 'audit.verify')).toMatchObject({ intact: true });
    });
  });
});
