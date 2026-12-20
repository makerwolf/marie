/**
 * The clear proposals booked by themselves on PostgreSQL (ADR-0020, amendment of 2026-12-20; migration 0108): the setting per organization (off
 * without a row, row-level security), the booking at the end of an import with its link marked `automatic` and found by the list filter, and an item
 * that is refused (a submitted VAT period) inside its savepoint: it leaves the movement open and does not stop the import or the next item.
 */
import { documentAvailableHook, registerBankAutoBookCommands, registerBankMatchingCommands, registerBankSettingsCommands, registerBankStatementCommands, registerBankStrongProposalCommands } from '@marie/bank';
import { DOCUMENT_AVAILABLE_HOOK, CommandExecutor, CommandRegistry, CountryRegistry, type Actor, type CommandContext } from '@marie/core';
import { austria } from '@marie/country-at';
import { FILE_STORE, InMemoryFileStore, encodeBase64 } from '@marie/files';
import { samplePdf } from '@marie/files/testing';
import { registerBankAccountCommands, registerBookingCommands, registerLedgerCommands, registerTaxProfileCommands, registerVatReturnCommands } from '@marie/ledger';
import { registerReceiptCommands } from '@marie/receipts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createOrganization } from './bootstrap.js';
import { createTestDatabase, databaseTestsEnabled, type TestDatabase } from './testing.js';
import { PgUnitOfWork } from './unit-of-work.js';

const SCOPES = new Set(['ledger:read', 'ledger:write', 'ledger:post', 'receipts:read', 'receipts:write', 'contacts:read', 'contacts:write', 'invoices:read', 'invoices:write', 'invoices:issue', 'bank:read', 'bank:write', 'files:read', 'filings:write', 'filings:read']);
const user = (id: string): Actor => ({ type: 'user', id, scopes: SCOPES });
const enc = (text: string): Uint8Array => new TextEncoder().encode(text);

type Org = { id: string; user: string };
const money = (minor: number): string => `${Math.floor(Math.abs(minor) / 100)}.${String(Math.abs(minor) % 100).padStart(2, '0')}`;
const ntry = (ref: string, amount: number, date: string, text: string): string =>
  `<Ntry><AcctSvcrRef>${ref}</AcctSvcrRef><Amt Ccy="EUR">${money(amount)}</Amt><CdtDbtInd>DBIT</CdtDbtInd><Sts>BOOK</Sts><BookgDt><Dt>${date}</Dt></BookgDt><ValDt><Dt>${date}</Dt></ValDt>` +
  `<NtryDtls><TxDtls><RltdPties><Cdtr><Nm>Papier Müller GmbH</Nm></Cdtr></RltdPties><RmtInf><Ustrd>${text}</Ustrd></RmtInf></TxDtls></NtryDtls></Ntry>`;
const camt = (rows: Array<[string, number, string, string]>): string => {
  const closing = rows.reduce((sum, row) => sum + row[1], 0);
  return (
    `<?xml version="1.0" encoding="UTF-8"?><Document xmlns="urn:iso:std:iso:20022:tech:xsd:camt.053.001.02"><BkToCstmrStmt><GrpHdr><MsgId>M1</MsgId><CreDtTm>2026-07-01T00:00:00</CreDtTm></GrpHdr>` +
    `<Stmt><Id>S1</Id><FrToDt><FrDtTm>2026-01-01T00:00:00</FrDtTm><ToDtTm>2026-12-31T23:59:59</ToDtTm></FrToDt><Acct><Id><IBAN>AT611904300234573201</IBAN></Id><Ccy>EUR</Ccy></Acct>` +
    `<Bal><Tp><CdOrPrtry><Cd>OPBD</Cd></CdOrPrtry></Tp><Amt Ccy="EUR">0.00</Amt><CdtDbtInd>CRDT</CdtDbtInd><Dt><Dt>2026-01-01</Dt></Dt></Bal>` +
    `<Bal><Tp><CdOrPrtry><Cd>CLBD</Cd></CdOrPrtry></Tp><Amt Ccy="EUR">${money(closing)}</Amt><CdtDbtInd>${closing >= 0 ? 'CRDT' : 'DBIT'}</CdtDbtInd><Dt><Dt>2026-12-31</Dt></Dt></Bal>${rows.map((row) => ntry(...row)).join('')}</Stmt></BkToCstmrStmt></Document>`
  );
};

describe.skipIf(!databaseTestsEnabled)('clear proposals booked by themselves on PostgreSQL', () => {
  let t: TestDatabase;
  let executor: CommandExecutor;
  let org: Org;
  let other: Org;
  let bank: { id: string };
  let expenseId: string;
  let counter = 0;

  const ctx = (who: Org): CommandContext => ({ actor: user(who.user), channel: 'api', organizationId: who.id, now: new Date('2026-07-20T09:00:00Z') });
  const runIn = async (who: Org, name: string, input: unknown) => {
    const result = await executor.execute(name, input, ctx(who));
    if (result.status !== 'executed') throw new Error(`${name}: ${JSON.stringify(result)}`);
    return result.output as Record<string, any>;
  };
  const run = (name: string, input: unknown) => runIn(org, name, input);
  async function receiptNotReady(documentNumber: string, issueDate: string, net = 100_00): Promise<string> {
    const captured = await run('receipt.capture', { fileName: 'scan.pdf', contentBase64: encodeBase64(samplePdf(`r${(counter += 1)}`)) });
    const id = captured['receipt'].id as string;
    await run('receipt.update', {
      id,
      kind: 'invoice',
      supplierName: 'Papier Müller GmbH',
      documentNumber,
      issueDate,
      currency: 'EUR',
      netTotal: net,
      taxTotal: net / 5,
      grossTotal: net + net / 5,
      lines: [{ description: 'Papier', accountId: expenseId, taxCodeKey: 'AT:vat.standard', net, tax: net / 5 }],
    });
    return id;
  }
  async function readyReceipt(documentNumber: string, issueDate: string, net = 100_00): Promise<string> {
    const id = await receiptNotReady(documentNumber, issueDate, net);
    await run('receipt.mark_ready', { id });
    return id;
  }
  async function importRows(rows: Array<[string, number, string, string]>) {
    const uploaded = await run('bank_statement.upload', { fileName: 'statement.xml', contentBase64: encodeBase64(enc(camt(rows))), bankAccountId: bank.id });
    return run('bank_statement.import', { id: uploaded['statement'].id });
  }

  beforeAll(async () => {
    t = await createTestDatabase();
    const countries = new CountryRegistry();
    countries.register(austria);
    const registry = new CommandRegistry();
    registerLedgerCommands(registry);
    registerTaxProfileCommands(registry, countries);
    registerVatReturnCommands(registry, countries);
    registerBankAccountCommands(registry);
    registerBookingCommands(registry, countries);
    registerReceiptCommands(registry, countries);
    registerBankStatementCommands(registry, countries);
    registerBankMatchingCommands(registry, countries);
    registerBankStrongProposalCommands(registry, countries);
    registerBankAutoBookCommands(registry, countries);
    registerBankSettingsCommands(registry);
    expect(registry.problems()).toEqual([]);
    executor = new CommandExecutor({ registry, unitOfWork: new PgUnitOfWork(t.db, [[FILE_STORE, new InMemoryFileStore()], [DOCUMENT_AVAILABLE_HOOK, documentAvailableHook(countries)]]) });
    const created = await createOrganization(t.db, { name: 'main', country: 'AT', baseCurrency: 'EUR', ownerEmail: 'main@example.test', ownerName: 'main' });
    org = { id: created.organizationId, user: created.ownerUserId };
    const second = await createOrganization(t.db, { name: 'other', country: 'AT', baseCurrency: 'EUR', ownerEmail: 'other@example.test', ownerName: 'other' });
    other = { id: second.organizationId, user: second.ownerUserId };
    await run('chart.install_template', { locale: 'de-AT', accounts: austria.chart.template('AT:standard', '2026-03-15'), systemAccounts: austria.chart.systemAccounts('AT:standard') });
    await run('tax_profile.set', { validFrom: '2026-01-01', vatScheme: 'AT:standard', vatBasis: 'cash', vatFilingFrequency: 'monthly', profitVatTreatment: 'net' });
    bank = (await run('bank_account.create', { name: 'Girokonto', startDate: '2026-01-01' }))['bankAccount'];
    expenseId = ((await t.admin.query(`SELECT id FROM account WHERE organization_id = $1 AND template_key = 'AT:ea.bank_fees'`, [org.id])).rows[0] as { id: string }).id;
  });
  afterAll(async () => {
    await t.drop();
  });

  it('is off without a row, per organization, and the change stays with its own organization', async () => {
    expect(await run('bank_settings.get', {})).toMatchObject({ autoBookClear: false, changedAt: null });
    expect(await runIn(other, 'bank_settings.get', {})).toMatchObject({ autoBookClear: false });
    expect(await run('bank_settings.set', { autoBookClear: true })).toMatchObject({ autoBookClear: true, previous: false, changedBy: { type: 'user', id: org.user } });
    expect(await runIn(other, 'bank_settings.get', {})).toMatchObject({ autoBookClear: false, changedAt: null });
    expect(await run('bank_settings.set', { autoBookClear: false })).toMatchObject({ autoBookClear: false, previous: true });
    await run('bank_settings.set', { autoBookClear: true });
  });

  it('books a clear proposal at the end of the import, marks the link and finds it by the filter; a refused item stays open and stops nothing', async () => {
    const good = await readyReceipt('ER-2026-77', '2026-05-03');
    await readyReceipt('ER-2026-90', '2026-06-03', 200_00);
    await run('vat_return.record_external', { period: { kind: 'month', year: 2026, month: 6 }, submittedOn: '2026-07-10', reference: 'FON-1' });
    const out = await importRows([['R1', -120_00, '2026-05-13', 'Zahlung ER-2026-77'], ['R2', -240_00, '2026-06-12', 'Zahlung ER-2026-90']]);
    expect(out).toMatchObject({ autoBooked: 1, autoRefused: 1, counts: { added: 2 }, autoBookings: [{ documentKind: 'receipt', documentId: good }] });
    const transactions = (await run('bank_transaction.list', { bankAccountId: bank.id, order: 'oldest', limit: 50 }))['transactions'] as Array<Record<string, any>>;
    expect(transactions.map((x) => [x['bookingDate'], x['state'], x['automatic']])).toEqual([['2026-05-13', 'matched', true], ['2026-06-12', 'open', false]]);
    expect(transactions[0]?.['links'][0]).toMatchObject({ entryStatus: 'posted', automatic: true, receiptId: good });
    expect(((await run('bank_transaction.list', { bankAccountId: bank.id, automatic: true }))['transactions'] as Array<Record<string, any>>).map((x) => x['id'])).toEqual([transactions[0]?.['id']]);
    expect(await run('receipt.get', { id: good })).toMatchObject({ status: 'booked' });
    const drafts = await t.admin.query(`SELECT count(*)::int AS n FROM journal_entry WHERE organization_id = $1 AND status = 'draft'`, [org.id]);
    expect((drafts.rows[0] as { n: number }).n).toBe(0);
    const stored = await t.admin.query(`SELECT count(*)::int AS n FROM bank_match WHERE organization_id = $1 AND automatic`, [org.id]);
    expect((stored.rows[0] as { n: number }).n).toBe(1);
  });

  it('books the payment that was on the account first when the receipt is marked ready afterwards', async () => {
    await importRows([['R3', -60_00, '2026-05-20', 'Zahlung ER-2026-91']]);
    const late = await receiptNotReady('ER-2026-91', '2026-05-18', 50_00);
    const out = await run('receipt.mark_ready', { id: late });
    expect(out).toMatchObject({ status: 'booked', autoBooked: { booked: [{}], refused: 0 } });
    const rows = (await run('bank_transaction.list', { bankAccountId: bank.id, automatic: true, order: 'oldest', limit: 50 }))['transactions'] as Array<Record<string, any>>;
    expect(rows.map((x) => x['id'])).toContain(out['autoBooked'].booked[0].transactionId);
    expect(rows.find((x) => x['id'] === out['autoBooked'].booked[0].transactionId)?.['links'][0]).toMatchObject({ entryStatus: 'posted', automatic: true, receiptId: late });
  });
});
