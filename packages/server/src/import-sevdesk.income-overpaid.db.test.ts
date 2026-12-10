/**
 * Income receipts and overpaid documents of an open year on the real stack (ADR-0045 slices 1 and 4, ADR-0047 slice 1): PostgreSQL (a throw-away
 * database), the disk file store in a temp directory, the Austrian country module and the command line. One run with a revenue voucher paid from
 * the cash box, a receipt and an invoice that were paid more than they are worth, and a revenue draft voucher. Needs MARIE_TEST_DATABASE_URL
 * (pnpm test:db); skipped otherwise. The data is invented.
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

describe.skipIf(!databaseTestsEnabled)('income receipts and overpaid documents of an open year on PostgreSQL', () => {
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
    const args = ['--export-dir', dir, '--until', FROM, '--closed-through', '2025', '--bank-mapping', bankMappingFile, '--account-mapping', accountMappingFile, '--invoice-mapping', invoiceMappingFile, ...extra];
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
    work = await mkdtemp(join(tmpdir(), 'marie-income-overpaid-db-'));
    dir = join(work, 'export');
    await writeExport(
      dir,
      openYearExport((b) => {
        b.contact({ id: 33, name: 'Corge Kunde GmbH', customerNumber: 'KD-33', vatNumber: '' });
        // 7601: a revenue voucher (a payout) paid in cash, an income receipt
        b.transaction(601, 202, '2026-06-03', { amount: 12000 });
        b.voucher({ id: 7601, date: '2026-06-02', direction: 'D', status: '1000', positions: [{ account: 102, rate: 20, net: 10000 }], file: samplePdf('i7601') });
        b.link({ object: 'Voucher', documentId: 7601, transaction: 601, amount: 12000, date: '2026-06-03' });
        // 7611: a receipt of 120.00 paid with 150.00; 8080: an invoice of 120.00 paid with 150.00
        b.transaction(602, 201, '2026-06-20', { amount: -15000 });
        b.voucher({ id: 7611, date: '2026-06-18', positions: [{ account: 101, rate: 20, net: 10000 }], file: samplePdf('i7611') });
        b.link({ object: 'Voucher', documentId: 7611, transaction: 602, amount: 15000, date: '2026-06-20' });
        b.transaction(603, 201, '2026-06-10', { amount: 15000 });
        b.invoice({ id: 8080, date: '2026-06-01', number: 'RE-2026-0080', positions: [{ rate: 20, net: 10000 }] });
        b.link({ object: 'Invoice', documentId: 8080, transaction: 603, amount: 15000, date: '2026-06-10' });
        // 7621: a draft voucher of the revenue direction
        b.voucher({ id: 7621, date: '2026-09-10', status: '50', direction: 'D', positions: [{ account: 102, rate: 20, net: 10000 }], file: samplePdf('i7621') });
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

    const created = await createOrganization(t.db, { name: 'Income Overpaid Org', country: 'AT', baseCurrency: 'EUR', ownerEmail: 'incomeoverpaid@example.test', ownerName: 'Income Overpaid' });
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

  it('stores a revenue voucher paid from the cash box as an income receipt, booked as income received on the cash account on the payment date', async () => {
    const receipt = await receiptOf('RN-7601');
    expect(receipt).toMatchObject({ direction: 'income', kind: 'other', status: 'booked', origin: 'import', grossTotal: 12000 });
    expect((await rows(`SELECT direction FROM receipt WHERE id = $1`, [receipt['id']]))[0]).toEqual({ direction: 'income' });
    const entry = await run(org, 'journal.get', { id: receipt['journalEntryId'] });
    expect(entry).toMatchObject({ sourceType: 'receipt', status: 'posted', entryDate: '2026-06-03' });
    const cash = (await rows(`SELECT id FROM account WHERE organization_id = $1 AND system_role = 'cash'`, [org.id]))[0]?.id as string;
    expect(entry['lines'].filter((line: any) => line.accountId === cash).map((line: any) => line.amount)).toEqual([12000]);
    // the cash desk stores no bank transaction
    expect(await rows(`SELECT 1 FROM bank_transaction WHERE organization_id = $1 AND dedupe_key = 'sevdesk:601'`, [org.id])).toHaveLength(0);
  });

  it('brings a revenue draft voucher in as an income receipt in review, never booked', async () => {
    expect(await receiptOf('RN-7621')).toMatchObject({ direction: 'income', status: 'needs_review', origin: 'import', journalEntryId: null, entries: [] });
  });

  it('books an overpaid receipt at its own gross: the match covers 120.00 of the 150.00, the rest of the transaction stays open', async () => {
    expect(await receiptOf('RN-7611')).toMatchObject({ status: 'booked', grossTotal: 12000 });
    const stored = await transaction('sevdesk:602');
    expect(stored.amount).toBe(-15000);
    expect(await matches(stored.id)).toEqual([-12000]);
  });

  it('pays an overpaid invoice up to what is open: paid, one payment of 120.00, a match of 120.00, the rest of the transaction stays open', async () => {
    const found = (await rows(`SELECT id FROM document WHERE organization_id = $1 AND number = 'RE-2026-0080'`, [org.id]))[0];
    const invoice = (await run(org, 'invoice.get', { id: found?.id }))['document'];
    expect(invoice).toMatchObject({ status: 'paid', payments: [expect.objectContaining({ paymentDate: '2026-06-10', amount: 12000, state: 'posted' })] });
    const stored = await transaction('sevdesk:603');
    expect(stored.amount).toBe(15000);
    expect(await matches(stored.id)).toEqual([12000]);
  });

  it('changes nothing when it runs again', async () => {
    const before = await tally();
    const again = await cli(org);
    expect({ code: again.code, err: again.err }).toEqual({ code: 0, err: '' });
    expect(await tally()).toEqual(before);
  });
});
