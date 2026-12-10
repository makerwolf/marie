/**
 * The issued invoices of open years on the real stack (ADR-0022, section 3, part 2): PostgreSQL (a throw-away database), the disk file
 * store in a temp directory, the Austrian country module and the command line, with a 2026 open year and, in ONE run, the contacts, the
 * receipts of the open year and the issued invoices. Needs MARIE_TEST_DATABASE_URL (pnpm test:db); skipped otherwise. The data is invented.
 */
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CommandExecutor, type Actor, type CommandContext } from '@marie/core';
import { PgUnitOfWork, createOrganization } from '@marie/db';
import { createTestDatabase, databaseTestsEnabled, type TestDatabase } from '@marie/db/testing';
import { FILE_STORE } from '@marie/files';
import { samplePdf } from '@marie/files/testing';
import { BANK_IBAN, FIXTURE_SECRETS, openYearExport, writeExport } from '@marie/import-sevdesk/testing';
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

const PROFILE = { legalName: 'Muster Fotografie e.U.', addressLine1: 'Beispielgasse 1', postalCode: '5020', city: 'Salzburg', country: 'AT', vatId: 'ATU12345678', taxNumber: '91 123/4567', email: 'office@muster.example', iban: 'AT611904300234573201', bic: 'BKAUATWW', defaultPaymentDays: 14 };

const camt = (entries: Array<{ ref: string; date: string; amount: number; text: string }>): string =>
  `<?xml version="1.0" encoding="UTF-8"?><Document xmlns="urn:iso:std:iso:20022:tech:xsd:camt.053.001.02"><BkToCstmrStmt><GrpHdr><MsgId>M1</MsgId><CreDtTm>2026-12-05T00:00:00</CreDtTm></GrpHdr>` +
  `<Stmt><Id>S1</Id><FrToDt><FrDtTm>2026-12-01T00:00:00</FrDtTm><ToDtTm>2026-12-31T23:59:59</ToDtTm></FrToDt><Acct><Id><IBAN>${BANK_IBAN}</IBAN></Id><Ccy>EUR</Ccy></Acct>` +
  entries
    .map(
      (row) =>
        `<Ntry><AcctSvcrRef>${row.ref}</AcctSvcrRef><Amt Ccy="EUR">${(Math.abs(row.amount) / 100).toFixed(2)}</Amt><CdtDbtInd>${row.amount > 0 ? 'CRDT' : 'DBIT'}</CdtDbtInd><Sts>BOOK</Sts><BookgDt><Dt>${row.date}</Dt></BookgDt><ValDt><Dt>${row.date}</Dt></ValDt>` +
        `<NtryDtls><TxDtls><RltdPties><Dbtr><Nm>Kunde</Nm></Dbtr></RltdPties><RmtInf><Ustrd>${row.text}</Ustrd></RmtInf></TxDtls></NtryDtls></Ntry>`,
    )
    .join('') +
  `</Stmt></BkToCstmrStmt></Document>`;

describe.skipIf(!databaseTestsEnabled)('the issued invoices of open years on PostgreSQL, with the Austrian module and a 2026 open year', () => {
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
  const refused = async (org: Org, name: string, input: unknown) => {
    const result = await executor().execute(name, input, ctx(org));
    if (result.status !== 'rejected') throw new Error(`${name} was not rejected: ${JSON.stringify(result)}`);
    return result;
  };
  const rows = async (sql: string, params: unknown[] = []) => (await t.admin.query(sql, params)).rows;
  const count = async (sql: string, params: unknown[] = []): Promise<number> => Number((await rows(sql, params))[0]?.n);
  const prepare = async (name: string, sequence: { pattern: string; nextValue: number } | null = { pattern: 'RE-{YYYY}-{seq:4}', nextValue: 1 }): Promise<Org> => {
    const created = await createOrganization(t.db, { name, country: 'AT', baseCurrency: 'EUR', ownerEmail: `${name.toLowerCase().replace(/\W/g, '')}@example.test`, ownerName: name });
    const org = { id: created.organizationId, user: created.ownerUserId };
    await run(org, 'chart.install_country_template', { vatScheme: 'AT:standard', on: '2026-03-15' });
    await run(org, 'tax_profile.set', { validFrom: '2026-01-01', vatScheme: 'AT:standard', vatBasis: 'cash', vatFilingFrequency: 'monthly', profitVatTreatment: 'net' });
    await run(org, 'organization_profile.set', PROFILE);
    if (sequence !== null) await run(org, 'number_sequence.set', { scope: 'invoice', pattern: sequence.pattern, reset: 'yearly', nextValue: sequence.nextValue });
    return org;
  };
  const cli = async (org: Org | null, extra: string[] = [], overrides: { dir?: string } = {}): Promise<Cli> => {
    let out = '';
    let err = '';
    const args = ['--export-dir', overrides.dir ?? dir, '--until', FROM, '--closed-through', '2025', '--bank-mapping', bankMappingFile, '--account-mapping', accountMappingFile, '--invoice-mapping', invoiceMappingFile, ...extra];
    if (org !== null) args.push('--leave-out-undecided', '--database-url', t.appUrl, '--file-dir', join(work, 'files'), '--organization-id', org.id, '--user-id', org.user);
    const code = await runImportCli(args, { env: {}, out: (text) => (out += text), err: (text) => (err += text), today: () => '2026-11-29' });
    return { code, out, err };
  };
  const tally = async (org: Org) => {
    const tables = ['account', 'journal_entry', 'journal_line', 'receipt', 'external_reference', 'bank_account', 'bank_statement', 'bank_transaction', 'bank_match', 'file', 'contact', 'document', 'document_line', 'item', 'document_payment', 'document_revision', 'number_sequence'];
    const counts: Record<string, number> = {};
    for (const table of tables) counts[table] = await count(`SELECT count(*) AS n FROM ${table} WHERE organization_id = $1`, [org.id]);
    return {
      counts,
      documents: await rows(`SELECT number, status, origin FROM document WHERE organization_id = $1 ORDER BY number`, [org.id]),
      sequence: await rows(`SELECT scope, pattern, next_value::int AS next_value, last_year FROM number_sequence WHERE organization_id = $1 ORDER BY scope`, [org.id]),
    };
  };
  const invoiceOf = async (org: Org, number: string): Promise<Record<string, any>> => {
    const found = (await rows(`SELECT id FROM document WHERE organization_id = $1 AND number = $2`, [org.id, number]))[0];
    return (await run(org, 'invoice.get', { id: found?.id }))['document'];
  };
  const pdfOf = (id: number): Buffer => Buffer.from(samplePdf(`invoice-${id}`));

  let org: Org;
  let first: Cli;
  let reportPath: string;

  beforeAll(async () => {
    t = await createTestDatabase();
    work = await mkdtemp(join(tmpdir(), 'marie-invoices-db-'));
    dir = join(work, 'export');
    await writeExport(
      dir,
      openYearExport((b) => {
        // the closed year 2025: a voucher and an invoice that were paid in 2025 (imported as before: entries of the closed year, no document)
        b.transaction(401, 201, '2025-03-10', { amount: -12000 });
        b.voucher({ id: 7100, date: '2025-03-01', positions: [{ account: 101, rate: 20, net: 10000 }], file: new TextEncoder().encode('%PDF-1.7 closed') });
        b.link({ object: 'Voucher', documentId: 7100, transaction: 401, amount: 12000, date: '2025-03-10' });
        b.transaction(402, 201, '2025-06-05', { amount: 12000 });
        b.invoice({ id: 8100, date: '2025-06-01', number: 'RE-2025-0300', positions: [{ rate: 20, net: 10000 }] });
        b.link({ object: 'Invoice', documentId: 8100, transaction: 402, amount: 12000, date: '2025-06-05' });
        // the contacts, and the issued invoices of the open year
        b.contact({ id: 33, name: 'Corge Kunde GmbH', customerNumber: 'KD-33', vatNumber: '' }).contact({ id: 34, person: true, surename: 'Erika', familyname: 'Mustermann', customerNumber: 'KD-34', vatNumber: '' });
        b.unit(1, 'C62').unit(2, 'HUR');
        // the parts of the old system: 21 is active (hours), 22 is archived and keeps a stock, 23 has no name (left out); invoice positions point at them
        b.part({ id: 21, number: 'ZORK-1', name: 'Zork Dienstleistung', unit: 2, price: 4000 });
        b.part({ id: 22, number: 'ZORK-2', name: 'Zork Altartikel', status: '50', stock: true, price: 2500 });
        b.part({ id: 23, name: null });
        b.transaction(501, 201, '2026-04-10', { amount: 12000 }).transaction(502, 201, '2026-05-10', { amount: 4000 });
        b.transaction(503, 201, '2026-05-20', { amount: 5000 }).transaction(504, 201, '2026-05-25', { amount: 6500 });
        // 8001 unpaid; 8002 paid in full on 501; 8003 partly paid on 502; 8004 paid on two transactions (a person as the contact, two rates)
        b.invoice({ id: 8001, date: '2026-03-01', status: '200', number: 'RE-2026-0001', positions: [{ rate: 20, net: 10000, part: 21 }] });
        b.invoice({ id: 8002, date: '2026-03-02', number: 'RE-2026-0002', positions: [{ rate: 20, net: 10000 }] });
        b.link({ object: 'Invoice', documentId: 8002, transaction: 501, amount: 12000, date: '2026-04-10' });
        b.invoice({ id: 8003, date: '2026-03-03', status: '750', number: 'RE-2026-0003', positions: [{ rate: 10, net: 10000 }] });
        b.link({ object: 'Invoice', documentId: 8003, transaction: 502, amount: 4000, date: '2026-05-10' });
        b.invoice({
          id: 8004,
          date: '2026-03-04',
          number: 'RE-2026-0004',
          contact: 34,
          positions: [
            { rate: 20, net: 5000, quantity: '2', price: 2500, unit: 1, part: 22 },
            { rate: 10, net: 5000, quantity: '1.25', price: 4000, unit: 2, part: 23 },
          ],
        });
        b.link({ object: 'Invoice', documentId: 8004, transaction: 503, amount: 5000, date: '2026-05-20' });
        b.link({ object: 'Invoice', documentId: 8004, transaction: 504, amount: 6500, date: '2026-05-25' });
        // 8005 has no PDF and no contact; a cancellation with the invoice it cancels (a pair: the invoice, then the cancellation document with its PDF)
        b.invoice({ id: 8005, date: '2026-03-05', status: '200', number: 'RE-2026-0005', contact: null, file: null, positions: [{ rate: 20, net: 10000 }] });
        b.invoice({ id: 8006, date: '2026-03-06', status: '200', number: 'RE-2026-0006', positions: [{ rate: 20, net: 10000 }] });
        b.invoice({ id: 8007, date: '2026-03-07', status: '200', number: 'ST-2026-0001', type: 'SR', origin: 8006, positions: [{ rate: 20, net: -10000 }] });
        // an advance invoice of the old system, paid in June
        b.transaction(505, 201, '2026-06-10', { amount: 12000 });
        b.invoice({ id: 8008, date: '2026-03-08', number: 'AR-2026-0001', type: 'AR', positions: [{ rate: 20, net: 10000 }] });
        b.link({ object: 'Invoice', documentId: 8008, transaction: 505, amount: 12000, date: '2026-06-10' });
        // a purchase paid in July (the reverse-charge case of the receipts part): receipts, contacts and invoices in one run
        b.transaction(350, 201, '2026-07-06', { amount: -5000 });
        b.voucher({ id: 7050, date: '2026-07-02', positions: [{ account: 102, rate: 0, net: 5000 }], file: new TextEncoder().encode('%PDF-1.7 reverse') });
        b.link({ object: 'Voucher', documentId: 7050, transaction: 350, amount: 5000, date: '2026-07-06' });
      }),
    );
    const bankTemplate = join(work, 'bank-template.json');
    const dry = (extra: string[]) => {
      let out = '';
      return runImportCli(['--export-dir', dir, '--until', FROM, '--closed-through', '2025', '--dry-run', ...extra], { env: {}, out: (text) => (out += text), err: () => undefined, today: () => '2026-11-29' });
    };
    expect(await dry(['--write-bank-mapping', bankTemplate])).toBe(0);
    const bank = JSON.parse(await readFile(bankTemplate, 'utf8')) as { checkAccounts: Array<Record<string, any>> };
    for (const account of bank.checkAccounts) {
      account['target'] = account['id'] === '201' ? 'bank_account' : 'none';
      if (account['id'] === '201') account['bankAccount'] = { name: 'Plover Girokonto', iban: BANK_IBAN };
    }
    bankMappingFile = join(work, 'bank-filled.json');
    await writeFile(bankMappingFile, JSON.stringify(bank));
    const accountTemplate = join(work, 'accounts-template.json');
    expect(await dry(['--bank-mapping', bankMappingFile, '--write-account-mapping', accountTemplate])).toBe(0);
    const accounts = JSON.parse(await readFile(accountTemplate, 'utf8')) as { combinations: Array<Record<string, unknown>> };
    for (const row of accounts.combinations) {
      const income = row['direction'] === 'income';
      row['category'] = income ? 'AT:ea.revenue_services' : 'AT:ea.office_supplies';
      row['taxCodeKey'] = income ? 'AT:vat.standard' : row['accountId'] === '102' ? 'AT:vat.reverse_charge.foreign_service' : row['ratePercent'] === 20 ? 'AT:vat.standard' : row['ratePercent'] === 10 ? 'AT:vat.reduced_10' : 'AT:vat.input.none';
    }
    accountMappingFile = join(work, 'accounts-filled.json');
    await writeFile(accountMappingFile, JSON.stringify(accounts));
    const invoiceTemplate = join(work, 'invoices-template.json');
    expect(await dry(['--bank-mapping', bankMappingFile, '--write-invoice-mapping', invoiceTemplate])).toBe(0);
    const invoices = JSON.parse(await readFile(invoiceTemplate, 'utf8')) as { combinations: Array<Record<string, unknown>> };
    for (const row of invoices.combinations) {
      row['category'] = 'AT:ea.revenue_services';
      row['taxCodeKey'] = row['ratePercent'] === 20 ? 'AT:vat.standard' : 'AT:vat.reduced_10';
    }
    invoiceMappingFile = join(work, 'invoices-filled.json');
    await writeFile(invoiceMappingFile, JSON.stringify(invoices));
    org = await prepare('Open Invoices Org');
    reportPath = join(work, 'report.json');
    first = await cli(org, ['--report', reportPath]);
  });
  afterAll(async () => {
    await t.drop();
    await rm(work, { recursive: true, force: true });
  });

  it('finishes with the contacts, the receipts and the invoices of the open year in one run, and says in codes and counts what it did', async () => {
    expect(first).toMatchObject({ code: 0, err: '' });
    expect(first.out).toContain('contacts: 2 created, 0 already there');
    expect(first.out).toContain('open years:');
    expect(first.out).toContain('open invoices:');
    expect(first.out).toContain('2026: 7 invoices created, 0 already there; now 2 unpaid, 1 partly paid, 3 paid, 1 cancelled; cancelled pairs: 1 created, 0 already there, 0 cancellations without a file; 5 payments booked, 1 without a file;');
    expect(first.out).toContain('number series: moved; cancellation number series: moved');
    expect(first.out).not.toContain('NOT applied');
    expect(first.out).not.toContain('not applied yet');
    const report = JSON.parse(await readFile(reportPath, 'utf8'));
    expect(report.applied.openInvoices).toMatchObject({ stopped: false, sequence: 'moved', cancellationSequence: 'moved' });
    expect(report.applied.openInvoices.years).toEqual([{ year: 2026, invoices: { created: 7, existing: 0 }, cancellations: { created: 1, existing: 0 }, unpaid: 2, partlyPaid: 1, paid: 3, cancelled: 1, other: 0, paymentsBooked: 5, withoutFile: 1, cancellationsWithoutFile: 0, refused: {} }]);
  });

  it('issues the invoices with the numbers of the old system and the original PDF, byte for byte, linked to the imported contact', async () => {
    expect(await rows(`SELECT number, status, origin FROM document WHERE organization_id = $1 ORDER BY number COLLATE "C"`, [org.id])).toEqual([
      { number: 'AR-2026-0001', status: 'paid', origin: 'import' },
      { number: 'RE-2026-0001', status: 'issued', origin: 'import' },
      { number: 'RE-2026-0002', status: 'paid', origin: 'import' },
      { number: 'RE-2026-0003', status: 'partly_paid', origin: 'import' },
      { number: 'RE-2026-0004', status: 'paid', origin: 'import' },
      { number: 'RE-2026-0005', status: 'issued', origin: 'import' },
      { number: 'RE-2026-0006', status: 'cancelled', origin: 'import' },
      { number: 'ST-2026-0001', status: 'issued', origin: 'import' },
    ]);
    const one = await invoiceOf(org, 'RE-2026-0001');
    const file = await run(org, 'invoice.get_file', { id: one['id'] });
    expect(Buffer.from(file['contentBase64'], 'base64').equals(pdfOf(8001))).toBe(true);
    expect(file).toMatchObject({ mimeType: 'application/pdf', name: 'invoice-RE-2026-0001.pdf' });
    // not rendered and no e-invoice data: no snapshot of MARIE, the file is the one of the old system; the record says so
    expect(one).toMatchObject({ origin: 'import', status: 'issued', organizationSnapshot: null, contactSnapshot: null, taxProfileSnapshot: null, legalNotes: null, embeddedXml: null, issueDate: '2026-03-01' });
    expect(one['buyerAddress']).toBe('Corge Kunde GmbH\nGrault Strasse 7\n1010 Wien');
    const contact = (await rows(`SELECT id FROM contact WHERE organization_id = $1 AND name = 'Corge Kunde GmbH'`, [org.id]))[0];
    expect(one['contactId']).toBe(contact?.id);
    expect(await count(`SELECT count(*) AS n FROM external_reference WHERE organization_id = $1 AND target_type = 'document'`, [org.id])).toBe(8);
    const file8004 = await run(org, 'invoice.get_file', { id: (await invoiceOf(org, 'RE-2026-0004'))['id'] });
    expect(Buffer.from(file8004['contentBase64'], 'base64').equals(pdfOf(8004))).toBe(true);
    const person = (await rows(`SELECT id FROM contact WHERE organization_id = $1 AND name = 'Erika Mustermann'`, [org.id]))[0];
    expect((await invoiceOf(org, 'RE-2026-0004'))['contactId']).toBe(person?.id);
    // the lines as the old system had them, in the income category and the output tax code of the mapping
    const lines = (await invoiceOf(org, 'RE-2026-0004'))['lines'] as Array<Record<string, any>>;
    expect(lines.map((line) => [line['quantity'], line['unit'], line['unitPrice'], line['net'], line['tax'], line['taxCodeKey']])).toEqual([
      ['2', 'piece', 2500, 5000, 1000, 'AT:vat.standard'],
      ['1.25', 'hour', 4000, 5000, 500, 'AT:vat.reduced_10'],
    ]);
    expect((await rows(`SELECT a.template_key FROM document_line l JOIN account a ON a.id = l.account_id WHERE l.organization_id = $1 GROUP BY a.template_key`, [org.id])).map((row) => row.template_key)).toEqual(['AT:ea.revenue_services']);
    // retention as for an issued invoice, source import
    expect((await rows(`SELECT f.source, f.mime_type FROM file f JOIN document d ON d.rendered_pdf_file_id = f.id WHERE d.organization_id = $1 GROUP BY f.source, f.mime_type`, [org.id]))).toEqual([{ source: 'import', mime_type: 'application/pdf' }]);
  });

  it('imports the parts as items and links the lines of the invoices to them; the stock and what is left out are counted, not named', async () => {
    expect(first.out).toContain('items: 2 created, 0 already there');
    expect(first.out).toContain('items: 2; parts with stock keeping: 1');
    const items = await rows(`SELECT number, name, unit, unit_price_net::int AS price, archived_at IS NOT NULL AS archived, account_id, tax_code_key FROM item WHERE organization_id = $1 ORDER BY number`, [org.id]);
    expect(items).toEqual([
      { number: 'ZORK-1', name: 'Zork Dienstleistung', unit: 'hour', price: 4000, archived: false, account_id: null, tax_code_key: null },
      { number: 'ZORK-2', name: 'Zork Altartikel', unit: 'piece', price: 2500, archived: true, account_id: null, tax_code_key: null },
    ]);
    // one reference per item, kind part, the part number as its number; the part without a name has none
    expect(await rows(`SELECT source_kind, source_id, source_number FROM external_reference WHERE organization_id = $1 AND target_type = 'item' ORDER BY source_id`, [org.id])).toEqual([
      { source_kind: 'part', source_id: '21', source_number: 'ZORK-1' },
      { source_kind: 'part', source_id: '22', source_number: 'ZORK-2' },
    ]);
    const id = async (number: string) => (await rows(`SELECT id FROM item WHERE organization_id = $1 AND number = $2`, [org.id, number]))[0]?.id;
    expect(((await invoiceOf(org, 'RE-2026-0001'))['lines'] as Array<Record<string, any>>).map((line) => line['itemId'])).toEqual([await id('ZORK-1')]);
    // the position of the part that was left out has no item; the archived item is linked all the same
    expect(((await invoiceOf(org, 'RE-2026-0004'))['lines'] as Array<Record<string, any>>).map((line) => line['itemId'])).toEqual([await id('ZORK-2'), null]);
    expect(await count(`SELECT count(*) AS n FROM document_line WHERE organization_id = $1 AND item_id IS NOT NULL`, [org.id])).toBe(2);
    // the item is used: it is archived rather than deleted
    expect(await refused(org, 'item.delete', { id: await id('ZORK-1') })).toMatchObject({ code: 'item_in_use' });
    const report = JSON.parse(await readFile(reportPath, 'utf8'));
    expect(report.planned).toMatchObject({ items: 2, partsWithStock: 1 });
    expect(report.applied.items).toEqual({ created: 2, existing: 0 });
    expect(report.problems).toEqual(expect.arrayContaining([expect.objectContaining({ reason: 'item_name_missing', kind: 'item', count: 1 }), expect.objectContaining({ reason: 'item_stock_not_taken_over', kind: 'item', count: 1 })]));
  });

  it('books the payments the ordinary way: posted entries on the bank account, the stored transactions are matched, the status follows', async () => {
    const paid = await invoiceOf(org, 'RE-2026-0004');
    expect(paid).toMatchObject({ status: 'paid', paidAmount: 11500, openAmount: 0 });
    expect((paid['payments'] as Array<Record<string, any>>).map((payment) => [payment.paymentDate, payment.amount, payment.state])).toEqual([['2026-05-20', 5000, 'posted'], ['2026-05-25', 6500, 'posted']]);
    expect(await invoiceOf(org, 'RE-2026-0003')).toMatchObject({ status: 'partly_paid', paidAmount: 4000, openAmount: 7000 });
    const entry = await run(org, 'journal.get', { id: (await invoiceOf(org, 'RE-2026-0002'))['payments'][0].journalEntryId });
    expect(entry).toMatchObject({ sourceType: 'document', status: 'posted', entryDate: '2026-04-10' });
    const bank = (await rows(`SELECT id, ledger_account_id FROM bank_account WHERE organization_id = $1`, [org.id]))[0] as Record<string, any>;
    expect(entry['lines'].find((line: any) => line.accountId === bank['ledger_account_id'])).toMatchObject({ amount: 12000 });
    const transactions = (await run(org, 'bank_transaction.list', { bankAccountId: bank['id'], limit: 200, order: 'oldest' }))['transactions'] as Array<Record<string, any>>;
    const state = (key: string) => (transactions.find((transaction) => transaction['bankReference'] === key) as Record<string, any>)['state'];
    expect(['sevdesk:501', 'sevdesk:502', 'sevdesk:503', 'sevdesk:504'].map(state)).toEqual(['matched', 'matched', 'matched', 'matched']);
    // the invoice of the closed year is not a document: its payment is an entry of the closed year, as before
    expect(await count(`SELECT count(*) AS n FROM document WHERE organization_id = $1 AND number = 'RE-2025-0300'`, [org.id])).toBe(0);
  });

  it('counts in the VAT return of the period of the payment: an ordinary entry of an ordinary invoice', async () => {
    const lines = async (month: number) => ((await run(org, 'vat_return.compute', { period: { kind: 'month', year: 2026, month } }))['lines'] as Array<Record<string, any>>).filter((line) => line['amount'] !== 0);
    const amounts = (found: Array<Record<string, any>>) => Object.fromEntries(found.map((line) => [line['lineKey'], line['amount']]));
    // 100.00 net at 20 %, paid in full on 10 April: the base of the supply and of the standard rate, with the entry of the invoice as the contribution
    const april = await lines(4);
    expect(amounts(april)).toEqual({ '000': 10000, '022': 10000 });
    expect(april[0]?.['contributions']).toEqual([expect.objectContaining({ entryDescription: 'RE-2026-0002', taxCode: 'AT:vat.standard', taxPointDate: '2026-04-10', side: 'output' })]);
    // May: 40.00 of 110.00 at the reduced rate (the share of the base: 36.36), and the two payments of the invoice with two rates (50.00 and 65.00 of 115.00)
    expect(amounts(await lines(5))).toEqual({ '000': 13636, '022': 5000, '029': 8636 });
    // the tax point of a payment is its date, not the date of the invoice: in March, when the invoices are dated, there is only the input tax of a receipt
    expect((await lines(3)).map((line) => [line['lineKey'], line['amount']])).toEqual([['060', 2000]]);
  });

  it('brings in a cancelled pair: the invoice is cancelled, the cancellation document is imported with the original bytes, and nothing is booked for either', async () => {
    const invoice = await invoiceOf(org, 'RE-2026-0006');
    const cancellation = await invoiceOf(org, 'ST-2026-0001');
    expect(invoice).toMatchObject({ status: 'cancelled', origin: 'import', openAmount: 0 });
    expect(cancellation).toMatchObject({ type: 'cancellation', origin: 'import', status: 'issued', issueDate: '2026-03-07', organizationSnapshot: null, embeddedXml: null, contactId: invoice['contactId'] });
    expect(cancellation['totals']).toMatchObject({ net: -10000, tax: -2000, gross: -12000 });
    expect(cancellation['links']).toEqual([expect.objectContaining({ relation: 'cancels', fromNumber: 'ST-2026-0001', toNumber: 'RE-2026-0006' })]);
    const file = await run(org, 'invoice.get_file', { id: cancellation['id'] });
    expect(Buffer.from(file['contentBase64'], 'base64').equals(pdfOf(8007))).toBe(true);
    expect(await count(`SELECT count(*) AS n FROM journal_line WHERE organization_id = $1 AND document_id = ANY($2::uuid[])`, [org.id, [invoice['id'], cancellation['id']]])).toBe(0);
    expect(await count(`SELECT count(*) AS n FROM document_payment WHERE organization_id = $1 AND document_id = ANY($2::uuid[])`, [org.id, [invoice['id'], cancellation['id']]])).toBe(0);
    expect(await count(`SELECT count(*) AS n FROM external_reference WHERE organization_id = $1 AND source_kind = 'invoice' AND source_id IN ('8006', '8007')`, [org.id])).toBe(2);
    // the pair is in March and unpaid: the VAT return of March holds only the input tax of a receipt, as without the pair
    const march = ((await run(org, 'vat_return.compute', { period: { kind: 'month', year: 2026, month: 3 } }))['lines'] as Array<Record<string, any>>).filter((line) => line['amount'] !== 0);
    expect(march.map((line) => [line['lineKey'], line['amount']])).toEqual([['060', 2000]]);
  });

  it('brings in an advance invoice marked as such; its payment is booked like any invoice payment and counts in the VAT return of its month', async () => {
    const advance = await invoiceOf(org, 'AR-2026-0001');
    expect(advance).toMatchObject({ status: 'paid', origin: 'import', kind: 'advance', paidAmount: 12000 });
    expect((await invoiceOf(org, 'RE-2026-0001'))['kind']).toBe('regular');
    expect(await rows(`SELECT kind FROM document WHERE organization_id = $1 AND kind <> 'regular'`, [org.id])).toEqual([{ kind: 'advance' }]);
    expect((advance['payments'] as Array<Record<string, any>>).map((payment) => [payment.paymentDate, payment.amount, payment.state])).toEqual([['2026-06-10', 12000, 'posted']]);
    const june = ((await run(org, 'vat_return.compute', { period: { kind: 'month', year: 2026, month: 6 } }))['lines'] as Array<Record<string, any>>).filter((line) => line['amount'] !== 0);
    expect(Object.fromEntries(june.map((line) => [line['lineKey'], line['amount']]))).toEqual({ '000': 10000, '022': 10000 });
    expect(june[0]?.['contributions']).toEqual([expect.objectContaining({ entryDescription: 'AR-2026-0001', taxPointDate: '2026-06-10', side: 'output' })]);
  });

  it('suggests an unpaid invoice for a transaction of a bank file after the seam, and matches and posts it the ordinary way', async () => {
    const bank = (await rows(`SELECT id FROM bank_account WHERE organization_id = $1`, [org.id]))[0];
    const uploaded = await run(org, 'bank_statement.upload', { fileName: 'dezember.xml', contentBase64: Buffer.from(camt([{ ref: 'DEC-1', date: '2026-12-03', amount: 12000, text: 'Rechnung RE-2026-0001' }])).toString('base64'), bankAccountId: bank?.id });
    await run(org, 'bank_statement.import', { id: uploaded['statement'].id });
    const transaction = ((await run(org, 'bank_transaction.list', { bankAccountId: bank?.id, state: 'open', from: '2026-12-01', limit: 10, order: 'oldest' }))['transactions'] as Array<Record<string, any>>)[0] as Record<string, any>;
    const unpaid = await invoiceOf(org, 'RE-2026-0001');
    const suggestions = (await run(org, 'bank_transaction.suggest', { id: transaction['id'] }))['suggestions'] as Array<Record<string, any>>;
    expect(suggestions[0]).toMatchObject({ kind: 'invoice', id: unpaid['id'], number: 'RE-2026-0001', openAmount: 12000 });
    const matched = await run(org, 'bank_transaction.match', { id: transaction['id'], target: { invoiceId: unpaid['id'] } });
    expect(matched['entry']).toMatchObject({ status: 'draft', entryDate: '2026-12-03' });
    await run(org, 'journal.post', { id: matched['entry'].id });
    expect(await invoiceOf(org, 'RE-2026-0001')).toMatchObject({ status: 'paid' });
    expect((await run(org, 'bank_transaction.get', { id: transaction['id'] }))['transaction']).toMatchObject({ state: 'matched' });
    const december = (await run(org, 'vat_return.compute', { period: { kind: 'month', year: 2026, month: 12 } }))['lines'] as Array<Record<string, any>>;
    expect(Object.fromEntries(december.filter((line) => line['amount'] !== 0).map((line) => [line['lineKey'], line['amount']]))).toEqual({ '000': 10000, '022': 10000 });
  });

  it('gives the next invoice MARIE issues a number after the old ones, and it can be issued like any other', async () => {
    expect((await rows(`SELECT next_value::int AS next_value FROM number_sequence WHERE organization_id = $1 AND scope = 'invoice'`, [org.id]))[0]?.next_value).toBeGreaterThanOrEqual(7);
    const customer = (await run(org, 'contact.create', { name: 'Neukunde GmbH', addressLine1: 'Musterstraße 12', postalCode: '1010', city: 'Wien', country: 'AT', vatId: 'ATU87654321' }))['contact'];
    const draft = await run(org, 'invoice.draft.create', { contactId: customer['id'], issueDate: '2026-12-07', serviceFrom: '2026-12-05', serviceTo: '2026-12-05', lines: [{ description: 'Fotoshooting', unitPrice: 50000 }] });
    const validation = await run(org, 'invoice.validate', { id: draft['id'] });
    const issued = await run(org, 'invoice.issue', { id: draft['id'], acknowledgedWarnings: (validation['issues'] as Array<{ id: string; severity: string }>).filter((issue) => issue.severity === 'warning').map((issue) => issue.id) });
    expect(issued['number']).toBe('RE-2026-0007');
    expect(issued).toMatchObject({ origin: 'marie', status: 'issued' });
  });

  it('refuses to reopen an imported invoice, and cancels one: MARIE issues its own cancellation document with its own number', async () => {
    const unpaidThenPaid = await invoiceOf(org, 'RE-2026-0003');
    expect((await refused(org, 'invoice.reopen', { id: unpaidThenPaid['id'] })).code).toBe('imported_document');
    expect(unpaidThenPaid['id']).toBeDefined();
    // a payment is in the way of a cancellation, as for every invoice; an imported invoice that has none is cancelled
    expect((await refused(org, 'invoice.cancel', { id: unpaidThenPaid['id'] })).code).toBe('has_payments');
    const extra = await run(org, 'invoice.import_issued', {
      sourceSystem: 'sevdesk',
      sourceKind: 'invoice',
      sourceId: '9901',
      number: 'RE-2026-0099',
      contactId: (await invoiceOf(org, 'RE-2026-0001'))['contactId'],
      buyerAddress: null,
      issueDate: '2026-12-01',
      serviceFrom: '2026-12-01',
      serviceTo: '2026-12-01',
      dueDate: null,
      currency: 'EUR',
      headerText: null,
      footerText: null,
      lines: [{ description: 'x', quantityMilli: 1000, unit: 'piece', unitPrice: 1000, discountBp: null, discountAmount: null, accountId: (await rows(`SELECT id FROM account WHERE organization_id = $1 AND template_key = 'AT:ea.revenue_services'`, [org.id]))[0]?.id, taxCodeKey: 'AT:vat.standard', rateBp: 2000, net: 1000, tax: 200 }],
      totals: { net: 1000, tax: 200, gross: 1200 },
      relatesTo: '2026-12-01',
    });
    const cancelled = await run(org, 'invoice.cancel', { id: extra['id'], reason: 'Test' });
    expect(cancelled['original']).toMatchObject({ number: 'RE-2026-0099', status: 'cancelled' });
    expect(cancelled['cancellation']['number']).toMatch(/^ST-2026-\d{4}$/);
    expect(cancelled['cancellation']['number']).not.toBe('RE-2026-0099');
    const file = await run(org, 'invoice.get_file', { id: cancelled['cancellation']['id'] });
    expect(file['mimeType']).toBe('application/pdf');
  });

  it('leaves the closed year as it was and the open year open; the audit chain is intact and the commands of the part are in it', async () => {
    expect(await rows(`SELECT year, status, imported FROM fiscal_period WHERE organization_id = $1 ORDER BY year`, [org.id])).toEqual([{ year: 2025, status: 'closed', imported: true }]);
    expect(await run(org, 'audit.verify')).toMatchObject({ intact: true, firstBrokenSeq: null });
    const commands = new Set((await rows(`SELECT DISTINCT command FROM audit_event WHERE organization_id = $1 AND actor_id = $2`, [org.id, org.user])).map((row) => row.command));
    for (const name of ['invoice.import_issued', 'invoice.import_cancellation', 'contact.import', 'receipt.import_open', 'bank_transaction.match', 'journal.post', 'number_sequence.set']) expect(commands.has(name), name).toBe(true);
    // no PDF bytes and no names in the audit trail of the import
    const imported = await rows(`SELECT entry::text AS entry FROM audit_event WHERE organization_id = $1 AND command = 'invoice.import_issued' AND jsonb_typeof(entry -> 'input' -> 'pdf') = 'object' LIMIT 1`, [org.id]);
    expect(imported[0]?.entry).not.toContain('%PDF');
    expect(imported[0]?.entry).toContain('"sha256"');
  });

  it('keeps the report, the console and the run record to codes and counts: no name, number, address, text, category or tax code', async () => {
    const report = await readFile(reportPath, 'utf8');
    const secrets = [...FIXTURE_SECRETS, 'Plover Girokonto', BANK_IBAN, 'AT:ea.revenue_services', 'AT:ea.office_supplies', 'AT:vat.standard', 'AT:vat.reduced_10', 'RE-2026', 'RE-2025', 'ST-2026', 'AR-2026', 'Corge', 'Grault', 'Mustermann', 'Zork Dienstleistung', 'Zork Altartikel', 'ZORK-1', 'ZORK-2', 'KD-33', 'Waldo', 'Garply', 'invoice-8001.pdf', '%PDF'];
    for (const secret of secrets) {
      expect(first.out, secret).not.toContain(secret);
      expect(report, secret).not.toContain(secret);
    }
    for (const row of await rows(`SELECT counts::text AS counts FROM import_run WHERE organization_id = $1`, [org.id])) for (const secret of secrets) expect(row.counts, secret).not.toContain(secret);
  });

  it('changes nothing when it runs again', async () => {
    const fresh = await prepare('Open Invoices Again Org');
    expect(await cli(fresh)).toMatchObject({ code: 0, err: '' });
    const before = await tally(fresh);
    expect(before.counts['document']).toBe(8);
    expect(before.counts['item']).toBe(2);
    expect(before.counts['document_payment']).toBe(5);
    const again = await cli(fresh);
    expect(again).toMatchObject({ code: 0, err: '' });
    expect(again.out).toContain('2026: 0 invoices created, 7 already there; now 2 unpaid, 1 partly paid, 3 paid, 1 cancelled; cancelled pairs: 0 created, 1 already there, 0 cancellations without a file;');
    expect(again.out).toContain('number series: already_beyond; cancellation number series: already_beyond');
    expect(await tally(fresh)).toEqual(before);
    expect(await run(fresh, 'audit.verify')).toMatchObject({ intact: true });
  });

  it('stops the part, with codes, when a number belongs to an invoice that exists; the contacts and the receipts are applied; exit code 3', async () => {
    const other = await prepare('Number Collision Org');
    await run(other, 'invoice.import_issued', {
      sourceSystem: 'another_system',
      sourceKind: 'invoice',
      sourceId: 'x1',
      number: 'RE-2026-0002',
      contactId: null,
      buyerAddress: 'Wer auch immer',
      issueDate: '2026-01-05',
      serviceFrom: '2026-01-05',
      serviceTo: '2026-01-05',
      dueDate: null,
      currency: 'EUR',
      headerText: null,
      footerText: null,
      lines: [{ description: 'x', quantityMilli: 1000, unit: 'piece', unitPrice: 1000, discountBp: null, discountAmount: null, accountId: (await rows(`SELECT id FROM account WHERE organization_id = $1 AND template_key = 'AT:ea.revenue_services'`, [other.id]))[0]?.id, taxCodeKey: 'AT:vat.standard', rateBp: 2000, net: 1000, tax: 200 }],
      totals: { net: 1000, tax: 200, gross: 1200 },
      relatesTo: '2026-01-05',
    });
    const stopped = await cli(other);
    expect(stopped.code).toBe(3);
    expect(stopped.out).toContain('open_invoice_number_collision [flagged] invoice: 1');
    expect(stopped.out).toContain('open_invoice_part_not_applied [flagged] year: 1');
    expect(stopped.out).toContain('NOT applied');
    expect(await count(`SELECT count(*) AS n FROM document WHERE organization_id = $1`, [other.id])).toBe(1);
    expect(await count(`SELECT count(*) AS n FROM contact WHERE organization_id = $1`, [other.id])).toBe(2);
    expect(await count(`SELECT count(*) AS n FROM receipt WHERE organization_id = $1`, [other.id])).toBeGreaterThan(1);
    // the sequence was not touched
    expect((await rows(`SELECT next_value::int AS n FROM number_sequence WHERE organization_id = $1 AND scope = 'invoice'`, [other.id]))[0]?.n).toBe(1);
  });

  it('stops the part, with codes, when the number of a cancellation belongs to a cancellation that was not imported from this record', async () => {
    const other = await prepare('Cancellation Collision Org');
    const category = (await rows(`SELECT id FROM account WHERE organization_id = $1 AND template_key = 'AT:ea.revenue_services'`, [other.id]))[0];
    const made = await run(other, 'invoice.import_issued', {
      sourceSystem: 'another_system', sourceKind: 'invoice', sourceId: 'x1', number: 'XY-0001', contactId: null, buyerAddress: 'Wer auch immer', issueDate: '2026-01-05', serviceFrom: '2026-01-05', serviceTo: '2026-01-05', dueDate: null, currency: 'EUR', headerText: null, footerText: null,
      lines: [{ description: 'x', quantityMilli: 1000, unit: 'piece', unitPrice: 1000, discountBp: null, discountAmount: null, accountId: category?.id, taxCodeKey: 'AT:vat.standard', rateBp: 2000, net: 1000, tax: 200 }],
      totals: { net: 1000, tax: 200, gross: 1200 }, relatesTo: '2026-01-05',
    });
    await run(other, 'invoice.import_cancellation', { sourceSystem: 'another_system', sourceKind: 'invoice', sourceId: 'x2', invoiceId: made['id'], number: 'ST-2026-0001', issueDate: '2026-01-06' });
    const stopped = await cli(other);
    expect(stopped.code).toBe(3);
    expect(stopped.out).toContain('open_invoice_number_collision [flagged] invoice: 1');
    expect(stopped.out).toContain('open_invoice_part_not_applied [flagged] year: 1');
    expect(await count(`SELECT count(*) AS n FROM document WHERE organization_id = $1`, [other.id])).toBe(2);
  });

  it('keeps the invoice and goes on when a person recorded a payment in MARIE before the cancellation was brought in (has_payments)', async () => {
    const other = await prepare('Payment Meanwhile Org');
    // the invoice of the pair exists as an earlier run made it (same source record), and a person recorded a payment on it
    const category = (await rows(`SELECT id FROM account WHERE organization_id = $1 AND template_key = 'AT:ea.revenue_services'`, [other.id]))[0];
    const made = await run(other, 'invoice.import_issued', {
      sourceSystem: 'sevdesk', sourceKind: 'invoice', sourceId: '8006', number: 'RE-2026-0006', contactId: null, buyerAddress: null, issueDate: '2026-03-06', serviceFrom: '2026-03-06', serviceTo: '2026-03-06', dueDate: null, currency: 'EUR', headerText: null, footerText: null,
      lines: [{ description: 'x', quantityMilli: 1000, unit: 'piece', unitPrice: 10000, discountBp: null, discountAmount: null, accountId: category?.id, taxCodeKey: 'AT:vat.standard', rateBp: 2000, net: 10000, tax: 2000 }],
      totals: { net: 10000, tax: 2000, gross: 12000 }, relatesTo: '2026-03-06',
    });
    const payment = await run(other, 'invoice.record_payment', { id: made['id'], paymentDate: '2026-12-02', amount: 12000, account: 'bank' });
    await run(other, 'journal.post', { id: payment['entry'].id });
    const result = await cli(other);
    expect(result.code).toBe(3);
    expect(result.out).toContain('rejected:has_payments [skipped] invoice: 1');
    expect(result.out).toContain('open_invoice_cancellation_not_applied [flagged] invoice: 1');
    expect(await count(`SELECT count(*) AS n FROM document WHERE organization_id = $1 AND type = 'cancellation'`, [other.id])).toBe(0);
    expect((await invoiceOf(other, 'RE-2026-0006'))['status']).toBe('paid');
    // the rest of the run went on
    expect(await count(`SELECT count(*) AS n FROM document WHERE organization_id = $1`, [other.id])).toBe(7);
    expect(await run(other, 'audit.verify')).toMatchObject({ intact: true });
  });

  it('stops the part when the income category of the mapping is archived, and applies it on the next run', async () => {
    const archived = await prepare('Archived Income Org');
    const category = (await rows(`SELECT id FROM account WHERE organization_id = $1 AND template_key = 'AT:ea.revenue_services'`, [archived.id]))[0];
    await run(archived, 'account.set_active', { id: category?.id, active: false });
    const stopped = await cli(archived);
    expect(stopped.code).toBe(3);
    expect(stopped.out).toContain('open_invoice_category_archived [flagged] account: 1');
    expect(await count(`SELECT count(*) AS n FROM document WHERE organization_id = $1`, [archived.id])).toBe(0);
    await run(archived, 'account.set_active', { id: category?.id, active: true });
    expect(await cli(archived)).toMatchObject({ code: 0, err: '' });
    expect(await count(`SELECT count(*) AS n FROM document WHERE organization_id = $1`, [archived.id])).toBe(8);
  });

  it('leaves a series with another format alone and says so with a flagged reason; the invoices are applied all the same', async () => {
    const other = await prepare('Other Format Org', null);
    const result = await cli(other);
    expect(result.code).toBe(0);
    expect(result.out).toContain('number series: format_differs');
    expect(result.out).toContain('open_invoice_sequence_format_differs [flagged] invoice: 1');
    expect(await count(`SELECT count(*) AS n FROM document WHERE organization_id = $1`, [other.id])).toBe(8);
    // only the cancellation series was moved (its default has the format of the old cancellation numbers); the invoice series does not exist
    expect(await rows(`SELECT scope FROM number_sequence WHERE organization_id = $1`, [other.id])).toEqual([{ scope: 'cancellation' }]);
    // the person sets it; MARIE's next number then follows the old ones
    await run(other, 'number_sequence.set', { scope: 'invoice', pattern: 'RE-{YYYY}-{seq:4}', reset: 'yearly', nextValue: 7 });
    expect(((await run(other, 'number_sequence.list'))['sequences'] as Array<Record<string, any>>).find((sequence) => sequence['scope'] === 'invoice')).toMatchObject({ example: expect.stringMatching(/^RE-\d{4}-0007$/) });
  });

  it('a dry run with all three mappings plans everything and writes nothing', async () => {
    const dryOrg = await prepare('Dry Invoices Org');
    const result = await cli(dryOrg, ['--dry-run']);
    expect(result).toMatchObject({ code: 0, err: '' });
    expect(result.out).toContain('plan for open invoices (planned, nothing is written):');
    expect(result.out).not.toContain('Applied');
    expect((await tally(dryOrg)).counts).toMatchObject({ document: 0, contact: 0, receipt: 0 });
  });
});
