/**
 * The invoice mapping on the real stack (ADR-0022, section 3): a dry run with `--invoice-mapping` plans the issued invoices
 * of the open year and their contacts, says so in codes and counts, and changes nothing in the database; a real run applies them
 * (the full story is in import-sevdesk.invoices.db.test.ts). PostgreSQL (a throw-away database), the disk file store in a temp directory, the Austrian country module and the command
 * line. Needs MARIE_TEST_DATABASE_URL (pnpm test:db); skipped otherwise. The data is invented.
 */
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CommandExecutor, type Actor, type CommandContext } from '@marie/core';
import { PgUnitOfWork, createOrganization } from '@marie/db';
import { createTestDatabase, databaseTestsEnabled, type TestDatabase } from '@marie/db/testing';
import { FILE_STORE } from '@marie/files';
import { BANK_IBAN, FIXTURE_SECRETS, openYearExport, writeExport } from '@marie/import-sevdesk/testing';
import { DiskFileStore } from '@marie/storage-disk';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createCommandRegistry } from './commands.js';
import { runImportCli } from './import-sevdesk.js';

interface Org {
  readonly id: string;
  readonly user: string;
}

describe.skipIf(!databaseTestsEnabled)('the invoice mapping on PostgreSQL', () => {
  const FROM = '2026-11-30';
  let t: TestDatabase;
  let work: string;
  let dir: string;
  let bankMappingFile: string;
  let invoiceMappingFile: string;
  const { registry } = createCommandRegistry();
  const scopes = new Set(registry.list().map((command) => command.scope));
  const ctx = (org: Org): CommandContext => ({ actor: { type: 'user', id: org.user, scopes } satisfies Actor, channel: 'job', organizationId: org.id, now: new Date() });
  const run = async (org: Org, name: string, input: unknown = {}): Promise<Record<string, any>> => {
    const result = await new CommandExecutor({ registry, unitOfWork: new PgUnitOfWork(t.db, [[FILE_STORE, new DiskFileStore({ root: join(work, 'files') })]]) }).execute(name, input, ctx(org));
    if (result.status !== 'executed') throw new Error(`${name}: ${JSON.stringify(result)}`);
    return result.output as Record<string, any>;
  };
  const rows = async (sql: string, params: unknown[] = []) => (await t.admin.query(sql, params)).rows;
  const count = async (sql: string, params: unknown[] = []): Promise<number> => Number((await rows(sql, params))[0]?.n);
  const prepare = async (name: string): Promise<Org> => {
    const created = await createOrganization(t.db, { name, country: 'AT', baseCurrency: 'EUR', ownerEmail: `${name.toLowerCase().replace(/\W/g, '')}@example.test`, ownerName: name });
    const org = { id: created.organizationId, user: created.ownerUserId };
    await run(org, 'chart.install_country_template', { vatScheme: 'AT:standard', on: '2026-03-15' });
    await run(org, 'tax_profile.set', { validFrom: '2026-01-01', vatScheme: 'AT:standard', vatBasis: 'cash', vatFilingFrequency: 'monthly', profitVatTreatment: 'net' });
    return org;
  };
  const cli = async (org: Org, extra: string[]) => {
    let out = '';
    let err = '';
    const code = await runImportCli(
      ['--export-dir', dir, '--until', FROM, '--closed-through', '2025', '--bank-mapping', bankMappingFile, ...extra, '--leave-out-undecided', '--database-url', t.appUrl, '--file-dir', join(work, 'files'), '--organization-id', org.id, '--user-id', org.user],
      { env: {}, out: (text) => (out += text), err: (text) => (err += text), today: () => '2026-11-29' },
    );
    return { code, out, err };
  };
  /** What the run left in the database, table by table (counts and states only). */
  const tally = async (org: Org) => {
    const tables = [
      'account',
      'journal_entry',
      'journal_line',
      'receipt',
      'receipt_line',
      'external_reference',
      'bank_account',
      'bank_statement',
      'bank_transaction',
      'bank_match',
      'file',
      'contact',
      'document',
      'document_line',
      'document_payment',
      'number_sequence',
      'organization_profile',
      'fiscal_period',
    ];
    const counts: Record<string, number> = {};
    for (const table of tables) counts[table] = await count(`SELECT count(*) AS n FROM ${table} WHERE organization_id = $1`, [org.id]);
    return { counts, statuses: (await rows(`SELECT status, count(*)::int AS n FROM receipt WHERE organization_id = $1 GROUP BY status ORDER BY status`, [org.id])).map((row) => `${row.status}:${row.n}`) };
  };

  beforeAll(async () => {
    t = await createTestDatabase();
    work = await mkdtemp(join(tmpdir(), 'marie-invmap-db-'));
    dir = join(work, 'export');
    await writeExport(
      dir,
      openYearExport((b) => {
        // a voucher of the closed year 2025, paid in 2025
        b.transaction(401, 201, '2025-03-10', { amount: -12000 });
        b.voucher({ id: 7100, date: '2025-03-01', positions: [{ account: 101, rate: 20, net: 10000 }], file: new TextEncoder().encode('%PDF-1.7 closed') });
        b.link({ object: 'Voucher', documentId: 7100, transaction: 401, amount: 12000, date: '2025-03-10' });
        // the issued invoices of the open year: unpaid, paid in full through the bank account, partly paid, and a cancellation with its original
        b.contact({ id: 33, email: 'kunde@example.test' });
        b.transaction(501, 201, '2026-04-10', { amount: 12000 }).transaction(502, 201, '2026-05-10', { amount: 4000 });
        b.invoice({ id: 8001, date: '2026-03-01', status: '200', number: 'RE-2026-0001', positions: [{ rate: 20, net: 10000 }] });
        b.invoice({ id: 8002, date: '2026-03-02', number: 'RE-2026-0002', positions: [{ rate: 20, net: 10000 }] });
        b.link({ object: 'Invoice', documentId: 8002, transaction: 501, amount: 12000, date: '2026-04-10' });
        b.invoice({ id: 8003, date: '2026-03-03', status: '750', number: 'RE-2026-0003', positions: [{ rate: 10, net: 10000 }] });
        b.link({ object: 'Invoice', documentId: 8003, transaction: 502, amount: 4000, date: '2026-05-10' });
        b.invoice({ id: 8004, date: '2026-03-04', status: '200', number: 'RE-2026-0004', positions: [{ rate: 20, net: 10000 }] });
        b.invoice({ id: 8005, date: '2026-03-05', status: '200', number: 'ST-2026-0001', type: 'SR', origin: 8004, positions: [{ rate: 20, net: -10000 }] });
      }),
    );
    const bankTemplate = join(work, 'bank-template.json');
    let out = '';
    expect(await runImportCli(['--export-dir', dir, '--until', FROM, '--closed-through', '2025', '--dry-run', '--write-bank-mapping', bankTemplate], { env: {}, out: (text) => (out += text), err: () => undefined, today: () => '2026-11-29' })).toBe(0);
    const bank = JSON.parse(await readFile(bankTemplate, 'utf8')) as { checkAccounts: Array<Record<string, any>> };
    for (const account of bank.checkAccounts) {
      account['target'] = account['id'] === '201' ? 'bank_account' : 'none';
      if (account['id'] === '201') account['bankAccount'] = { name: 'Plover Girokonto', iban: BANK_IBAN };
    }
    bankMappingFile = join(work, 'bank-filled.json');
    await writeFile(bankMappingFile, JSON.stringify(bank));
    const template = join(work, 'invoices-template.json');
    const written = await runImportCli(['--export-dir', dir, '--until', FROM, '--closed-through', '2025', '--dry-run', '--bank-mapping', bankMappingFile, '--write-invoice-mapping', template], { env: {}, out: (text) => (out += text), err: () => undefined, today: () => '2026-11-29' });
    expect(written).toBe(0);
    const mapping = JSON.parse(await readFile(template, 'utf8')) as { combinations: Array<Record<string, unknown>> };
    for (const row of mapping.combinations) {
      row['category'] = 'AT:ea.revenue_services';
      row['taxCodeKey'] = row['ratePercent'] === 20 ? 'AT:vat.standard' : 'AT:vat.reduced_10';
    }
    invoiceMappingFile = join(work, 'invoices-filled.json');
    await writeFile(invoiceMappingFile, JSON.stringify(mapping));
  });
  afterAll(async () => {
    await t.drop();
    await rm(work, { recursive: true, force: true });
  });

  it('plans the invoices and the contacts, says so in codes and counts, and a DRY run with the mapping changes nothing in the database compared with one without it', async () => {
    const without = await prepare('Without Invoice Mapping Org');
    const withMapping = await prepare('With Invoice Mapping Org');
    const plain = await cli(without, ['--dry-run']);
    const planned = await cli(withMapping, ['--dry-run', '--invoice-mapping', invoiceMappingFile, '--report', join(work, 'report.json')]);
    expect(plain).toMatchObject({ code: 0, err: '' });
    expect(planned).toMatchObject({ code: 0, err: '' });
    expect(planned.out).toContain('plan for open invoices (planned, nothing is written):');
    expect(planned.out).toMatch(/^ {4}2026: 4 invoices planned \(1 unpaid, 1 partly paid, 1 paid, 1 cancelled; 0 advance invoices among them\), 1 contacts; not planned: none$/m);
    expect(plain.out).not.toContain('plan for open invoices');

    // a dry run writes nothing: the same records, table by table, and no document, contact or number series
    const [a, b] = [await tally(without), await tally(withMapping)];
    expect(b).toEqual(a);
    expect(b.counts['document']).toBe(0);
    expect(b.counts['contact']).toBe(0);
    expect(b.counts['number_sequence']).toBe(0);
    // a real run applies them (import-sevdesk.invoices.db.test.ts): the issued invoices and the cancellation of the pair are there, with their numbers
    expect(await cli(withMapping, ['--invoice-mapping', invoiceMappingFile])).toMatchObject({ code: 0, err: '' });
    expect(await tally(withMapping)).toMatchObject({ counts: { document: 5, contact: 1 } });
    expect(await rows(`SELECT number FROM document WHERE organization_id = $1 ORDER BY number`, [withMapping.id])).toEqual([{ number: 'RE-2026-0001' }, { number: 'RE-2026-0002' }, { number: 'RE-2026-0003' }, { number: 'RE-2026-0004' }, { number: 'ST-2026-0001' }]);
    expect(await run(withMapping, 'audit.verify')).toMatchObject({ intact: true });
    // the open year is not closed, the closed year is as always
    expect(await rows(`SELECT year, status, imported FROM fiscal_period WHERE organization_id = $1 ORDER BY year`, [withMapping.id])).toEqual([{ year: 2025, status: 'closed', imported: true }]);
  });

  it('keeps the report, the console and the run record to codes and counts: no name, number, address, contact, text, category or tax code', async () => {
    const org = await prepare('Privacy Invoice Mapping Org');
    const reportPath = join(work, 'report-privacy.json');
    const result = await cli(org, ['--invoice-mapping', invoiceMappingFile, '--report', reportPath]);
    expect(result).toMatchObject({ code: 0, err: '' });
    const report = await readFile(reportPath, 'utf8');
    expect(JSON.parse(report).planned.openInvoiceYearPlans).toEqual([
      { year: 2026, insideKnowledge: true, unpaid: 1, partlyPaid: 1, paid: 1, cancelled: 1, advance: 0, contacts: 1, notPlanned: {} },
    ]);
    const secrets = [...FIXTURE_SECRETS, 'Plover Girokonto', BANK_IBAN, 'AT:ea.revenue_services', 'AT:vat.standard', 'AT:vat.reduced_10', 'RE-2026-0001', 'ST-2026-0001', 'kunde@example.test', 'invoice-8001.pdf'];
    for (const secret of secrets) {
      expect(result.out, secret).not.toContain(secret);
      expect(report, secret).not.toContain(secret);
    }
    for (const row of await rows(`SELECT counts::text AS counts FROM import_run WHERE organization_id = $1`, [org.id])) for (const secret of secrets) expect(row.counts, secret).not.toContain(secret);
  });

  it('changes nothing when it runs again', async () => {
    const org = await prepare('Invoice Mapping Again Org');
    expect(await cli(org, ['--invoice-mapping', invoiceMappingFile])).toMatchObject({ code: 0, err: '' });
    const before = await tally(org);
    expect(await cli(org, ['--invoice-mapping', invoiceMappingFile])).toMatchObject({ code: 0, err: '' });
    expect(await tally(org)).toEqual(before);
  });
});
