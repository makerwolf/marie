/**
 * Foreign-currency revenue vouchers on the real stack (ADR-0041 "Revenue vouchers", ADR-0045 slice 4): PostgreSQL (a throw-away database), the disk file
 * store in a temp directory, the Austrian country module and the command line. One run with a dollar income voucher of an open year (`as_booked`, paid on
 * a stored bank transaction), a dollar payment from the tax office and a dollar private deposit (both booked in Euro), and a dollar income voucher of a
 * closed year paid on a stored transaction. Needs MARIE_TEST_DATABASE_URL (pnpm test:db); skipped otherwise. The data is invented.
 */
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CommandExecutor, type Actor, type CommandContext } from '@marie/core';
import { PgUnitOfWork, createOrganization } from '@marie/db';
import { createTestDatabase, databaseTestsEnabled, type TestDatabase } from '@marie/db/testing';
import { FILE_STORE } from '@marie/files';
import { samplePdf } from '@marie/files/testing';
import { BANK_IBAN, openYearExport, writeExport } from '@marie/import-sevdesk/testing';
import { DiskFileStore } from '@marie/storage-disk';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createCommandRegistry } from './commands.js';
import { runImportCli } from './import-sevdesk.js';

interface Org {
  readonly id: string;
  readonly user: string;
}

const PROFILE = { legalName: 'Muster Fotografie e.U.', addressLine1: 'Beispielgasse 1', postalCode: '5020', city: 'Salzburg', country: 'AT', vatId: 'ATU12345678', taxNumber: '91 123/4567', email: 'office@muster.example', iban: 'AT611904300234573201', bic: 'BKAUATWW', defaultPaymentDays: 14 };

describe.skipIf(!databaseTestsEnabled)('foreign-currency revenue vouchers on PostgreSQL', () => {
  const FROM = '2026-11-30';
  let t: TestDatabase;
  let work: string;
  let dir: string;
  let org: Org;
  let bankMappingFile: string;
  let accountMappingFile: string;
  let invoiceMappingFile: string;
  const { registry } = createCommandRegistry();
  const scopes = new Set(registry.list().map((command) => command.scope));
  const ctx = (target: Org): CommandContext => ({ actor: { type: 'user', id: target.user, scopes } satisfies Actor, channel: 'job', organizationId: target.id, now: new Date('2026-12-06T09:00:00Z') });
  const run = async (target: Org, name: string, input: unknown = {}): Promise<Record<string, any>> => {
    const executor = new CommandExecutor({ registry, unitOfWork: new PgUnitOfWork(t.db, [[FILE_STORE, new DiskFileStore({ root: join(work, 'files') })]]) });
    const result = await executor.execute(name, input, ctx(target));
    if (result.status !== 'executed') throw new Error(`${name}: ${JSON.stringify(result)}`);
    return result.output as Record<string, any>;
  };
  const rows = async (sql: string, params: unknown[] = []) => (await t.admin.query(sql, params)).rows;
  const cli = async (target: Org | null, extra: string[] = []) => {
    let out = '';
    let err = '';
    const args = ['--export-dir', dir, '--until', FROM, '--closed-through', '2025', '--bank-mapping', bankMappingFile, '--account-mapping', accountMappingFile, '--invoice-mapping', invoiceMappingFile, '--foreign-currency-open-years', 'as_booked', ...extra];
    if (target !== null) args.push('--leave-out-undecided', '--database-url', t.appUrl, '--file-dir', join(work, 'files'), '--organization-id', target.id, '--user-id', target.user);
    const code = await runImportCli(args, { env: {}, out: (text) => (out += text), err: (text) => (err += text), today: () => '2026-11-29' });
    return { code, out, err };
  };
  const receiptOf = async (number: string) => run(org, 'receipt.get', { id: (await rows(`SELECT id FROM receipt WHERE organization_id = $1 AND document_number = $2`, [org.id, number]))[0]?.id });
  const transaction = async (key: string) => (await rows(`SELECT id, amount::int AS amount FROM bank_transaction WHERE organization_id = $1 AND dedupe_key = $2`, [org.id, key]))[0] as { id: string; amount: number };
  const matches = async (transactionId: string) => (await rows(`SELECT amount::int AS amount FROM bank_match WHERE organization_id = $1 AND transaction_id = $2`, [org.id, transactionId])).map((row) => row.amount as number);
  const tally = async () => ({
    receipts: Number((await rows(`SELECT count(*) AS n FROM receipt WHERE organization_id = $1`, [org.id]))[0]?.n),
    entries: Number((await rows(`SELECT count(*) AS n FROM journal_entry WHERE organization_id = $1`, [org.id]))[0]?.n),
    matches: Number((await rows(`SELECT count(*) AS n FROM bank_match WHERE organization_id = $1`, [org.id]))[0]?.n),
    payments: Number((await rows(`SELECT count(*) AS n FROM document_payment WHERE organization_id = $1`, [org.id]))[0]?.n),
  });

  beforeAll(async () => {
    t = await createTestDatabase();
    work = await mkdtemp(join(tmpdir(), 'marie-foreign-income-db-'));
    dir = join(work, 'export');
    await writeExport(
      dir,
      openYearExport((b) => {
        b.accountingType(104, 'Bezahlte Umsatzsteuer', '3500');
        b.accountingType(105, 'Privateinlagen', '9130');
        // 7701: an income voucher of 110.00 net in dollars (100.00 Euro), 132.00 gross in dollars, paid on a bank transaction of 120.00 Euro
        b.transaction(701, 201, '2026-06-20', { amount: 12000 });
        b.voucher({ id: 7701, date: '2026-06-18', direction: 'D', status: '1000', currency: 'USD', foreignAmounts: { perEuro: 1.1 }, positions: [{ account: 102, rate: 20, net: 10000 }], file: samplePdf('f7701') });
        b.link({ object: 'Voucher', documentId: 7701, transaction: 701, amount: 12000, date: '2026-06-20' });
        // 7702: a payment from the tax office in dollars, 7703: a private deposit in dollars: both booked in Euro on the transaction
        b.transaction(702, 201, '2026-06-22', { amount: 30000, payee: 'Finanzamt Zzyzx' });
        b.voucher({ id: 7702, date: '2026-06-22', direction: 'D', currency: 'USD', foreignAmounts: { perEuro: 1.1 }, positions: [{ account: 104, rate: 0, net: 30000 }], file: null });
        b.link({ object: 'Voucher', documentId: 7702, transaction: 702, amount: 30000, date: '2026-06-22' });
        b.transaction(703, 201, '2026-06-23', { amount: 15000, payee: 'Wolfgang' });
        b.voucher({ id: 7703, date: '2026-06-23', direction: 'D', currency: 'USD', foreignAmounts: { perEuro: 1.1 }, positions: [{ account: 105, rate: 0, net: 15000 }], file: null });
        b.link({ object: 'Voucher', documentId: 7703, transaction: 703, amount: 15000, date: '2026-06-23' });
        // 7704: an income voucher in dollars of a closed year, paid on a transaction of the closed year
        b.transaction(704, 201, '2024-03-11', { amount: 7000 });
        b.voucher({ id: 7704, date: '2024-02-11', direction: 'D', currency: 'USD', foreignAmounts: { perEuro: 1.1 }, positions: [{ account: 102, rate: 0, net: 7000 }], file: null });
        b.link({ object: 'Voucher', documentId: 7704, transaction: 704, amount: 7000, date: '2024-03-11' });
      }),
    );
    const dry = async (extra: string[]) => {
      let err = '';
      const code = await runImportCli(['--export-dir', dir, '--until', FROM, '--closed-through', '2025', '--dry-run', ...extra], { env: {}, out: () => undefined, err: (text) => (err += text), today: () => '2026-11-29' });
      expect({ code, err }).toEqual({ code: 0, err: '' });
    };
    const bankTemplate = join(work, 'bank-template.json');
    await dry(['--write-bank-mapping', bankTemplate]);
    const bank = JSON.parse(await readFile(bankTemplate, 'utf8')) as { checkAccounts: Array<Record<string, any>> };
    for (const account of bank.checkAccounts) {
      account['target'] = account['id'] === '201' ? 'bank_account' : 'cash';
      if (account['id'] === '201') account['bankAccount'] = { name: 'Plover Girokonto', iban: BANK_IBAN };
    }
    bankMappingFile = join(work, 'bank-filled.json');
    await writeFile(bankMappingFile, JSON.stringify(bank));
    const accountTemplate = join(work, 'accounts-template.json');
    await dry(['--bank-mapping', bankMappingFile, '--write-account-mapping', accountTemplate]);
    const accounts = JSON.parse(await readFile(accountTemplate, 'utf8')) as { combinations: Array<Record<string, unknown>> };
    for (const row of accounts.combinations) {
      const income = row['direction'] === 'income';
      const target = ({ '104': 'tax_office_vat', '105': 'private' } as Record<string, string>)[String(row['accountId'])];
      if (target !== undefined) {
        row['target'] = target;
        row['category'] = null;
        row['taxCodeKey'] = null;
        continue;
      }
      row['category'] = income ? 'AT:ea.revenue_services' : 'AT:ea.office_supplies';
      row['taxCodeKey'] = income ? 'AT:vat.standard' : row['accountId'] === '102' ? 'AT:vat.reverse_charge.foreign_service' : row['ratePercent'] === 20 ? 'AT:vat.standard' : row['ratePercent'] === 10 ? 'AT:vat.reduced_10' : 'AT:vat.input.none';
    }
    accountMappingFile = join(work, 'accounts-filled.json');
    await writeFile(accountMappingFile, JSON.stringify(accounts));
    const invoiceTemplate = join(work, 'invoices-template.json');
    await dry(['--bank-mapping', bankMappingFile, '--write-invoice-mapping', invoiceTemplate]);
    const invoices = JSON.parse(await readFile(invoiceTemplate, 'utf8')) as { combinations: Array<Record<string, unknown>> };
    for (const row of invoices.combinations) {
      row['category'] = 'AT:ea.revenue_services';
      row['taxCodeKey'] = row['ratePercent'] === 20 ? 'AT:vat.standard' : 'AT:vat.reduced_10';
    }
    invoiceMappingFile = join(work, 'invoices-filled.json');
    await writeFile(invoiceMappingFile, JSON.stringify(invoices));

    const created = await createOrganization(t.db, { name: 'Foreign Income Org', country: 'AT', baseCurrency: 'EUR', ownerEmail: 'foreignincome@example.test', ownerName: 'Foreign Income' });
    org = { id: created.organizationId, user: created.ownerUserId };
    await run(org, 'chart.install_country_template', { vatScheme: 'AT:standard', on: '2026-03-15' });
    await run(org, 'tax_profile.set', { validFrom: '2026-01-01', vatScheme: 'AT:standard', vatBasis: 'cash', vatFilingFrequency: 'monthly', profitVatTreatment: 'net' });
    await run(org, 'organization_profile.set', PROFILE);
    await run(org, 'number_sequence.set', { scope: 'invoice', pattern: 'RE-{YYYY}-{seq:4}', reset: 'yearly', nextValue: 1 });
    const first = await cli(org);
    expect({ code: first.code, err: first.err }).toEqual({ code: 0, err: '' });
  });
  afterAll(async () => {
    await t.drop();
    await rm(work, { recursive: true, force: true });
  });

  it('books a dollar income voucher of an open year as an income receipt in dollars, matched with the paid Euro amount on its stored bank transaction at the rate of the old system', async () => {
    const receipt = await receiptOf('RN-7701');
    expect(receipt).toMatchObject({ direction: 'income', status: 'booked', origin: 'import', currency: 'USD', netTotal: 11000, taxTotal: 2200, grossTotal: 13200, fx: { vatRate: '1.10000000', vatRateSource: 'import', paidBase: 12000 } });
    const stored = await transaction('sevdesk:701');
    expect(stored.amount).toBe(12000);
    // one transaction, one match of what was paid, not a second transaction for the receipt
    expect(await matches(stored.id)).toEqual([12000]);
    expect(await rows(`SELECT 1 FROM bank_transaction WHERE organization_id = $1 AND dedupe_key = 'sevdesk:701'`, [org.id])).toHaveLength(1);
    const entry = await run(org, 'journal.get', { id: receipt['journalEntryId'] });
    expect(entry).toMatchObject({ sourceType: 'receipt', status: 'posted', entryDate: '2026-06-20' });
    const bank = (await rows(`SELECT ledger_account_id FROM bank_account WHERE organization_id = $1`, [org.id]))[0]?.ledger_account_id as string;
    expect(entry['lines'].filter((line: any) => line.accountId === bank).map((line: any) => line.amount)).toEqual([12000]);
    expect(entry['lines'].reduce((sum: number, line: any) => sum + line.amount, 0)).toBe(0);
  });

  it('books a dollar payment of the tax office and a dollar private deposit in Euro on their stored transactions, with no receipt', async () => {
    for (const number of ['RN-7702', 'RN-7703']) expect(await rows(`SELECT 1 FROM receipt WHERE organization_id = $1 AND document_number = $2`, [org.id, number])).toHaveLength(0);
    const bank = (await rows(`SELECT ledger_account_id FROM bank_account WHERE organization_id = $1`, [org.id]))[0]?.ledger_account_id as string;
    const role = async (systemRole: string) => (await rows(`SELECT id FROM account WHERE organization_id = $1 AND system_role = $2`, [org.id, systemRole]))[0]?.id as string;
    for (const [key, amount, other] of [['sevdesk:702', 30000, await role('vat_payable')], ['sevdesk:703', 15000, await role('private')]] as const) {
      const stored = await transaction(key);
      expect(stored.amount, key).toBe(amount);
      expect(await matches(stored.id), key).toEqual([amount]);
      const link = (await rows(`SELECT journal_entry_id FROM bank_match WHERE organization_id = $1 AND transaction_id = $2`, [org.id, stored.id]))[0];
      const entry = await run(org, 'journal.get', { id: link?.journal_entry_id });
      expect(entry['status'], key).toBe('posted');
      expect(entry['lines'].find((line: any) => line.accountId === bank), key).toMatchObject({ amount });
      expect(entry['lines'].find((line: any) => line.accountId === other), key).toMatchObject({ amount: -amount });
    }
  });

  it('imports a dollar income voucher of a closed year in its currency, with the Euro entries of the old system, and stores its bank transaction', async () => {
    expect(await receiptOf('RN-7704')).toMatchObject({ direction: 'income', status: 'imported', currency: 'USD', netTotal: 7700, grossTotal: 7700 });
    const stored = await transaction('sevdesk:704');
    expect(stored.amount).toBe(7000);
    // the payment of the closed year is matched with its Euro amount on the stored transaction
    expect(await matches(stored.id)).toEqual([7000]);
  });

  it('changes nothing when it runs again', async () => {
    const before = await tally();
    const again = await cli(org);
    expect({ code: again.code, err: again.err }).toEqual({ code: 0, err: '' });
    expect(await tally()).toEqual(before);
  });
});
