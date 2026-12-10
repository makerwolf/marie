/**
 * The settlements of open years on the real stack (ADR-0025, section 5): PostgreSQL (a throw-away database), the disk file store in a temp
 * directory, the Austrian country module and the command line. An issued invoice set off against an expense voucher on one bank transaction
 * is applied with one `bank_transaction.settle` (one entry, one link, the rules of the database for shared entries), a second run finds it
 * already there, and a settlement of which a document is not planned is left unbooked. Needs MARIE_TEST_DATABASE_URL (pnpm test:db); skipped
 * otherwise. The data is invented.
 */
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CommandExecutor, type Actor, type CommandContext } from '@marie/core';
import { PgUnitOfWork, createOrganization } from '@marie/db';
import { createTestDatabase, databaseTestsEnabled, type TestDatabase } from '@marie/db/testing';
import { FILE_STORE } from '@marie/files';
import { BANK_IBAN, FIXTURE_SECRETS, addSettlements, openYearExport, writeExport } from '@marie/import-sevdesk/testing';
import { DiskFileStore } from '@marie/storage-disk';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createCommandRegistry } from './commands.js';
import { runImportCli } from './import-sevdesk.js';

interface Org {
  readonly id: string;
  readonly user: string;
}

const PROFILE = { legalName: 'Muster Fotografie e.U.', addressLine1: 'Beispielgasse 1', postalCode: '5020', city: 'Salzburg', country: 'AT', vatId: 'ATU12345678', taxNumber: '91 123/4567', email: 'office@muster.example', iban: 'AT611904300234573201', bic: 'BKAUATWW', defaultPaymentDays: 14 };

describe.skipIf(!databaseTestsEnabled)('the settlements of open years on PostgreSQL, with the Austrian module', () => {
  const FROM = '2026-11-30';
  let t: TestDatabase;
  let work: string;
  let dir: string;
  let bankMappingFile: string;
  let accountMappingFile: string;
  let invoiceMappingFile: string;
  const { registry } = createCommandRegistry();
  const scopes = new Set(registry.list().map((command) => command.scope));
  const ctx = (org: Org): CommandContext => ({ actor: { type: 'user', id: org.user, scopes } satisfies Actor, channel: 'job', organizationId: org.id, now: new Date('2026-12-06T09:00:00Z') });
  const executor = () => new CommandExecutor({ registry, unitOfWork: new PgUnitOfWork(t.db, [[FILE_STORE, new DiskFileStore({ root: join(work, 'files') })]]) });
  const run = async (org: Org, name: string, input: unknown = {}): Promise<Record<string, any>> => {
    const result = await executor().execute(name, input, ctx(org));
    if (result.status !== 'executed') throw new Error(`${name}: ${JSON.stringify(result)}`);
    return result.output as Record<string, any>;
  };
  const rows = async (sql: string, params: unknown[] = []) => (await t.admin.query(sql, params)).rows;
  const prepare = async (name: string): Promise<Org> => {
    const created = await createOrganization(t.db, { name, country: 'AT', baseCurrency: 'EUR', ownerEmail: `${name.toLowerCase().replace(/\W/g, '')}@example.test`, ownerName: name });
    const org = { id: created.organizationId, user: created.ownerUserId };
    await run(org, 'chart.install_country_template', { vatScheme: 'AT:standard', on: '2026-03-15' });
    await run(org, 'tax_profile.set', { validFrom: '2026-01-01', vatScheme: 'AT:standard', vatBasis: 'cash', vatFilingFrequency: 'monthly', profitVatTreatment: 'net' });
    await run(org, 'organization_profile.set', PROFILE);
    await run(org, 'number_sequence.set', { scope: 'invoice', pattern: 'RE-{YYYY}-{seq:4}', reset: 'yearly', nextValue: 1 });
    return org;
  };
  const cli = async (org: Org, extra: string[] = []): Promise<{ code: number; out: string; err: string }> => {
    let out = '';
    let err = '';
    const args = ['--export-dir', dir, '--until', FROM, '--closed-through', '2025', '--bank-mapping', bankMappingFile, '--account-mapping', accountMappingFile, '--invoice-mapping', invoiceMappingFile, '--leave-out-undecided', '--database-url', t.appUrl, '--file-dir', join(work, 'files'), '--organization-id', org.id, '--user-id', org.user, ...extra];
    const code = await runImportCli(args, { env: {}, out: (text) => (out += text), err: (text) => (err += text), today: () => '2026-11-29' });
    return { code, out, err };
  };
  const tally = async (org: Org) => {
    const counts: Record<string, number> = {};
    for (const table of ['journal_entry', 'journal_line', 'receipt', 'external_reference', 'bank_transaction', 'bank_match', 'document', 'document_payment']) {
      counts[table] = Number((await rows(`SELECT count(*) AS n FROM ${table} WHERE organization_id = $1`, [org.id]))[0]?.n);
    }
    return counts;
  };
  const invoiceOf = async (org: Org, number: string): Promise<Record<string, any>> => {
    const found = (await rows(`SELECT id FROM document WHERE organization_id = $1 AND number = $2`, [org.id, number]))[0];
    return (await run(org, 'invoice.get', { id: found?.id }))['document'];
  };

  beforeAll(async () => {
    t = await createTestDatabase();
    work = await mkdtemp(join(tmpdir(), 'marie-settlements-db-'));
    dir = join(work, 'export');
    await writeExport(
      dir,
      openYearExport((b) => {
        b.contact({ id: 33, name: 'Corge Kunde GmbH', customerNumber: 'KD-33', vatNumber: '' });
        addSettlements(b);
      }),
    );
    const dry = (extra: string[]) => {
      let out = '';
      return runImportCli(['--export-dir', dir, '--until', FROM, '--closed-through', '2025', '--dry-run', ...extra], { env: {}, out: (text) => (out += text), err: () => undefined, today: () => '2026-11-29' }).then((code) => ({ code, out }));
    };
    const bankTemplate = join(work, 'bank-template.json');
    expect((await dry(['--write-bank-mapping', bankTemplate])).code).toBe(0);
    const bank = JSON.parse(await readFile(bankTemplate, 'utf8')) as { checkAccounts: Array<Record<string, any>> };
    for (const account of bank.checkAccounts) {
      account['target'] = account['id'] === '201' ? 'bank_account' : 'none';
      if (account['id'] === '201') account['bankAccount'] = { name: 'Plover Girokonto', iban: BANK_IBAN };
    }
    bankMappingFile = join(work, 'bank-filled.json');
    await writeFile(bankMappingFile, JSON.stringify(bank));
    const accountTemplate = join(work, 'accounts-template.json');
    expect((await dry(['--bank-mapping', bankMappingFile, '--write-account-mapping', accountTemplate])).code).toBe(0);
    const accounts = JSON.parse(await readFile(accountTemplate, 'utf8')) as { combinations: Array<Record<string, unknown>> };
    for (const row of accounts.combinations) {
      const income = row['direction'] === 'income';
      row['category'] = income ? 'AT:ea.revenue_services' : 'AT:ea.office_supplies';
      row['taxCodeKey'] = income ? 'AT:vat.standard' : row['ratePercent'] === 20 ? 'AT:vat.standard' : row['ratePercent'] === 10 ? 'AT:vat.reduced_10' : 'AT:vat.input.none';
    }
    accountMappingFile = join(work, 'accounts-filled.json');
    await writeFile(accountMappingFile, JSON.stringify(accounts));
    const invoiceTemplate = join(work, 'invoices-template.json');
    expect((await dry(['--bank-mapping', bankMappingFile, '--write-invoice-mapping', invoiceTemplate])).code).toBe(0);
    const invoices = JSON.parse(await readFile(invoiceTemplate, 'utf8')) as { combinations: Array<Record<string, unknown>> };
    for (const row of invoices.combinations) {
      row['category'] = 'AT:ea.revenue_services';
      row['taxCodeKey'] = row['ratePercent'] === 20 ? 'AT:vat.standard' : 'AT:vat.reduced_10';
    }
    invoiceMappingFile = join(work, 'invoices-filled.json');
    await writeFile(invoiceMappingFile, JSON.stringify(invoices));
  });
  afterAll(async () => {
    await t.drop();
    await rm(work, { recursive: true, force: true });
  });

  it('plans the settlements in a dry run and says so in counts only', async () => {
    let out = '';
    const code = await runImportCli(['--export-dir', dir, '--until', FROM, '--closed-through', '2025', '--dry-run', '--bank-mapping', bankMappingFile, '--account-mapping', accountMappingFile, '--invoice-mapping', invoiceMappingFile], { env: {}, out: (text) => (out += text), err: () => undefined, today: () => '2026-11-29' });
    expect(code).toBe(0);
    expect(out).toContain('2026: 1 planned, 1 not applied because a document is not planned, 0 not applied because the payments are dated on several days');
    expect(out).toContain('open_settlement_part_not_planned [flagged] payment: 2');
  });

  it('applies the settlement with one entry and one link, leaves the other one unbooked, and finds it already there in a second run', async () => {
    const org = await prepare('Settlement Org');
    const first = await cli(org);
    expect(first).toMatchObject({ code: 0, err: '' });
    expect(first.out).toContain('2026: 1 applied, 0 already there, 0 skipped; refused: none');

    const invoice = await invoiceOf(org, 'RE-2026-0101');
    expect(invoice).toMatchObject({ status: 'paid', paidAmount: 12000, openAmount: 0 });
    const entryId = invoice['payments'][0].journalEntryId as string;
    expect(await run(org, 'journal.get', { id: entryId })).toMatchObject({ status: 'posted', entryDate: '2026-08-12' });
    // the receipt and the payment share the entry; the transaction has one link, of what the entry moves on the bank account
    expect(await rows(`SELECT count(*)::int AS n FROM receipt WHERE organization_id = $1 AND journal_entry_id = $2`, [org.id, entryId])).toEqual([{ n: 1 }]);
    expect(await rows(`SELECT count(*)::int AS n FROM document_payment WHERE organization_id = $1 AND journal_entry_id = $2`, [org.id, entryId])).toEqual([{ n: 1 }]);
    const bank = (await rows(`SELECT id FROM bank_account WHERE organization_id = $1`, [org.id]))[0] as Record<string, any>;
    const transactions = (await run(org, 'bank_transaction.list', { bankAccountId: bank['id'], limit: 200, order: 'oldest' }))['transactions'] as Array<Record<string, any>>;
    const transaction = (key: string) => transactions.find((candidate) => candidate['bankReference'] === key) as Record<string, any>;
    expect(transaction('sevdesk:501')).toMatchObject({ state: 'matched', links: [expect.objectContaining({ amount: 2400, entryId, entryStatus: 'posted' })] });
    // the settlement of which a document is not planned: nothing of it is booked
    expect(await invoiceOf(org, 'RE-2026-0102')).toMatchObject({ status: 'issued', payments: [] });
    expect(transaction('sevdesk:502')).toMatchObject({ state: 'open', links: [] });

    for (const secret of [...FIXTURE_SECRETS, 'Plover Girokonto', BANK_IBAN, 'RE-2026']) expect(first.out, secret).not.toContain(secret);

    const before = await tally(org);
    const again = await cli(org);
    expect(again).toMatchObject({ code: 0, err: '' });
    expect(again.out).toContain('2026: 0 applied, 1 already there, 0 skipped; refused: none');
    expect(await tally(org)).toEqual(before);
    expect(await run(org, 'audit.verify')).toMatchObject({ intact: true });
  });

  it('applies a settlement with an income receipt (a revenue voucher): one entry, the income received and the invoice payment share the bank transaction', async () => {
    const own = join(work, 'export-income');
    await writeExport(
      own,
      openYearExport((b) => {
        b.contact({ id: 33, name: 'Corge Kunde GmbH', customerNumber: 'KD-33', vatNumber: '' });
        // +120.00 invoice, +60.00 revenue voucher (a payout statement), -96.00 expense voucher: the bank moves +84.00
        b.transaction(601, 201, '2026-09-12', { amount: 8400 });
        b.invoice({ id: 8201, date: '2026-09-01', number: 'RE-2026-0201', positions: [{ rate: 20, net: 10000 }] });
        b.voucher({ id: 7201, date: '2026-09-02', direction: 'D', positions: [{ account: 102, rate: 20, net: 5000 }], file: new TextEncoder().encode('%PDF-1.7 payout') });
        b.voucher({ id: 7202, date: '2026-09-03', positions: [{ account: 101, rate: 20, net: 8000 }], file: new TextEncoder().encode('%PDF-1.7 buy') });
        b.link({ object: 'Invoice', documentId: 8201, transaction: 601, amount: 12000, date: '2026-09-12' });
        b.link({ object: 'Voucher', documentId: 7201, transaction: 601, amount: 6000, date: '2026-09-12' });
        b.link({ object: 'Voucher', documentId: 7202, transaction: 601, amount: 9600, date: '2026-09-12' });
      }),
    );
    const keep = { dir, accountMappingFile, bankMappingFile };
    dir = own;
    try {
      let out = '';
      const dry = (extra: string[]) => runImportCli(['--export-dir', own, '--until', FROM, '--closed-through', '2025', '--dry-run', ...extra], { env: {}, out: (text) => (out += text), err: () => undefined, today: () => '2026-11-29' });
      // the bank mapping of this export (the seam of the bank account lies after its last transaction)
      const bankTemplate = join(work, 'income-bank-template.json');
      expect(await dry(['--write-bank-mapping', bankTemplate])).toBe(0);
      const bankFile = JSON.parse(await readFile(bankTemplate, 'utf8')) as { checkAccounts: Array<Record<string, any>> };
      for (const account of bankFile.checkAccounts) {
        account['target'] = account['id'] === '201' ? 'bank_account' : 'none';
        if (account['id'] === '201') account['bankAccount'] = { name: 'Plover Girokonto', iban: BANK_IBAN };
      }
      bankMappingFile = join(work, 'income-bank-filled.json');
      await writeFile(bankMappingFile, JSON.stringify(bankFile));
      const template = join(work, 'income-accounts-template.json');
      expect(await dry(['--bank-mapping', bankMappingFile, '--write-account-mapping', template])).toBe(0);
      const accounts = JSON.parse(await readFile(template, 'utf8')) as { combinations: Array<Record<string, unknown>> };
      for (const row of accounts.combinations) {
        const income = row['direction'] === 'income';
        row['category'] = income ? 'AT:ea.revenue_services' : 'AT:ea.office_supplies';
        row['taxCodeKey'] = row['ratePercent'] === 20 ? 'AT:vat.standard' : row['ratePercent'] === 10 ? 'AT:vat.reduced_10' : 'AT:vat.input.none';
      }
      accountMappingFile = join(work, 'income-accounts-filled.json');
      await writeFile(accountMappingFile, JSON.stringify(accounts));
      const org = await prepare('Income Settlement Org');
      const first = await cli(org);
      expect(first).toMatchObject({ code: 0, err: '' });
      expect(first.out).toMatch(/2026: [1-9]\d* applied, 0 already there/);
      const invoice = await invoiceOf(org, 'RE-2026-0201');
      expect(invoice).toMatchObject({ status: 'paid', paidAmount: 12000 });
      const entryId = invoice['payments'][0].journalEntryId as string;
      const entry = await run(org, 'journal.get', { id: entryId });
      expect(entry).toMatchObject({ status: 'posted', entryDate: '2026-09-12' });
      const bank = (await rows(`SELECT id, ledger_account_id FROM bank_account WHERE organization_id = $1`, [org.id]))[0] as Record<string, any>;
      expect(entry['lines'].filter((line: any) => line.accountId === bank['ledger_account_id']).reduce((sum: number, line: any) => sum + line.amount, 0)).toBe(8400);
      expect(await rows(`SELECT direction, status FROM receipt WHERE organization_id = $1 AND journal_entry_id = $2 AND direction = 'income'`, [org.id, entryId])).toEqual([{ direction: 'income', status: 'booked' }]);
      const before = await tally(org);
      const again = await cli(org);
      expect(again).toMatchObject({ code: 0, err: '' });
      expect(await tally(org)).toEqual(before);
    } finally {
      dir = keep.dir;
      accountMappingFile = keep.accountMappingFile;
      bankMappingFile = keep.bankMappingFile;
    }
  });
});
