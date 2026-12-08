/**
 * The bank proposes for the receipts of a receipt series on PostgreSQL (ADR-0044, slice 2): the proposals over the real stores (series, receipts,
 * transactions), the confirmation that books through the match path, and an item that is refused inside its savepoint: it leaves the receipt
 * in review and does not stop the next one.
 */
import { registerBankMatchingCommands, registerBankSeriesProposalCommands, registerBankStatementCommands } from '@marie/bank';
import { CommandExecutor, CommandRegistry, CountryRegistry, type Actor, type CommandContext } from '@marie/core';
import { austria } from '@marie/country-at';
import { FILE_STORE, InMemoryFileStore, encodeBase64 } from '@marie/files';
import { registerBankAccountCommands, registerBookingCommands, registerLedgerCommands, registerTaxProfileCommands } from '@marie/ledger';
import { registerReceiptCommands } from '@marie/receipts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createOrganization } from './bootstrap.js';
import { createTestDatabase, databaseTestsEnabled, inOrganization, type TestDatabase } from './testing.js';
import { PgUnitOfWork } from './unit-of-work.js';

const SCOPES = new Set(['ledger:read', 'ledger:write', 'ledger:post', 'receipts:read', 'receipts:write', 'contacts:read', 'contacts:write', 'invoices:read', 'invoices:write', 'invoices:issue', 'bank:read', 'bank:write', 'files:read']);
const user = (id: string): Actor => ({ type: 'user', id, scopes: SCOPES });
const enc = (text: string): Uint8Array => new TextEncoder().encode(text);

type Org = { id: string; user: string };
const PROFILE = {
  legalName: 'Muster Fotografie e.U.',
  addressLine1: 'Beispielgasse 1',
  postalCode: '5020',
  city: 'Salzburg',
  country: 'AT',
  vatId: 'ATU12345678',
  taxNumber: '91 123/4567',
  email: 'office@muster.example',
  iban: 'AT611904300234573201',
  bic: 'BKAUATWW',
  defaultPaymentDays: 14,
};

interface Row {
  ref: string;
  date: string;
  /** Signed minor units. */
  amount: number;
  name?: string;
  iban?: string;
  text?: string;
}
const money = (minor: number): string => `${Math.floor(Math.abs(minor) / 100)}.${String(Math.abs(minor) % 100).padStart(2, '0')}`;
const ntry = (row: Row): string => {
  const credit = row.amount > 0;
  const party = credit ? 'Dbtr' : 'Cdtr';
  return (
    `<Ntry><AcctSvcrRef>${row.ref}</AcctSvcrRef><Amt Ccy="EUR">${money(row.amount)}</Amt><CdtDbtInd>${credit ? 'CRDT' : 'DBIT'}</CdtDbtInd><Sts>BOOK</Sts><BookgDt><Dt>${row.date}</Dt></BookgDt><ValDt><Dt>${row.date}</Dt></ValDt>` +
    `<NtryDtls><TxDtls><RltdPties><${party}><Nm>${row.name ?? 'Gegenpartei'}</Nm></${party}><${party}Acct><Id><IBAN>${row.iban ?? 'XX11FAKE11111111'}</IBAN></Id></${party}Acct></RltdPties><RmtInf><Ustrd>${row.text ?? 'Zahlung'}</Ustrd></RmtInf></TxDtls></NtryDtls></Ntry>`
  );
};
const camt = (rows: Row[]): string => {
  const closing = rows.reduce((sum, row) => sum + row.amount, 0);
  return (
    `<?xml version="1.0" encoding="UTF-8"?><Document xmlns="urn:iso:std:iso:20022:tech:xsd:camt.053.001.02"><BkToCstmrStmt><GrpHdr><MsgId>M1</MsgId><CreDtTm>2026-07-01T00:00:00</CreDtTm></GrpHdr>` +
    `<Stmt><Id>S1</Id><FrToDt><FrDtTm>2026-01-01T00:00:00</FrDtTm><ToDtTm>2026-12-31T23:59:59</ToDtTm></FrToDt><Acct><Id><IBAN>AT611904300234573201</IBAN></Id><Ccy>EUR</Ccy></Acct>` +
    `<Bal><Tp><CdOrPrtry><Cd>OPBD</Cd></CdOrPrtry></Tp><Amt Ccy="EUR">0.00</Amt><CdtDbtInd>CRDT</CdtDbtInd><Dt><Dt>2026-01-01</Dt></Dt></Bal>` +
    `<Bal><Tp><CdOrPrtry><Cd>CLBD</Cd></CdOrPrtry></Tp><Amt Ccy="EUR">${money(closing)}</Amt><CdtDbtInd>${closing >= 0 ? 'CRDT' : 'DBIT'}</CdtDbtInd><Dt><Dt>2026-12-31</Dt></Dt></Bal>${rows.map(ntry).join('')}</Stmt></BkToCstmrStmt></Document>`
  );
};

describe.skipIf(!databaseTestsEnabled)('series proposals on PostgreSQL', () => {
  let t: TestDatabase;
  let executor: CommandExecutor;
  let org: Org;
  let bank: { id: string; ledgerAccountId: string };
  let expenseId: string;
  let counter = 0;

  const ctx = (): CommandContext => ({ actor: user(org.user), channel: 'api', organizationId: org.id, now: new Date('2026-07-20T09:00:00Z') });
  const run = async (name: string, input: unknown) => {
    const result = await executor.execute(name, input, ctx());
    if (result.status !== 'executed') throw new Error(`${name}: ${JSON.stringify(result)}`);
    return result.output as Record<string, any>;
  };
  async function importRows(data: Array<Omit<Row, 'ref'>>): Promise<string[]> {
    const withRefs = data.map((row) => ({ ...row, ref: `R${(counter += 1)}` }));
    const uploaded = await run('bank_statement.upload', { fileName: 'statement.xml', contentBase64: encodeBase64(enc(camt(withRefs))), bankAccountId: bank.id });
    await run('bank_statement.import', { id: uploaded['statement'].id });
    const listed = (await run('bank_transaction.list', { bankAccountId: bank.id, order: 'oldest', limit: 200 }))['transactions'] as Array<{ id: string; bankReference: string }>;
    return withRefs.map((row) => (listed.find((x) => x.bankReference === row.ref) as { id: string }).id);
  }
  const makeSeries = async (name: string, iban: string, taxCodeKey = 'AT:vat.standard') => {
    const made = await run('receipt_series.create', {
      name,
      kind: 'standing',
      intervalMonths: 1,
      firstPeriod: '2026-05-15',
      template: { currency: 'EUR', dueDays: 0, supplierName: name, paymentHints: { iban }, lines: [{ description: 'Miete', accountId: expenseId, taxCodeKey, net: 100_00, tax: 20_00 }] },
    });
    const id = made['id'] as string;
    const receipts: Record<string, string> = {};
    for (const period of ['2026-05-15', '2026-06-15']) receipts[period] = (await run('receipt_series.create_receipt', { seriesId: id, period }))['receipt'].id;
    return { id, receipts };
  };

  beforeAll(async () => {
    t = await createTestDatabase();
    const countries = new CountryRegistry();
    countries.register(austria);
    const registry = new CommandRegistry();
    registerLedgerCommands(registry);
    registerTaxProfileCommands(registry, countries);
    registerBankAccountCommands(registry);
    registerBookingCommands(registry, countries);
    registerReceiptCommands(registry, countries);
    registerBankStatementCommands(registry, countries);
    registerBankMatchingCommands(registry, countries);
    registerBankSeriesProposalCommands(registry, countries);
    expect(registry.problems()).toEqual([]);
    executor = new CommandExecutor({ registry, unitOfWork: new PgUnitOfWork(t.db, [[FILE_STORE, new InMemoryFileStore()]]) });
    const created = await createOrganization(t.db, { name: 'main', country: 'AT', baseCurrency: 'EUR', ownerEmail: 'main@example.test', ownerName: 'main' });
    org = { id: created.organizationId, user: created.ownerUserId };
    await run('chart.install_template', { locale: 'de-AT', accounts: austria.chart.template('AT:standard', '2026-03-15'), systemAccounts: austria.chart.systemAccounts('AT:standard') });
    await run('tax_profile.set', { validFrom: '2026-01-01', vatScheme: 'AT:standard', vatBasis: 'cash', vatFilingFrequency: 'monthly', profitVatTreatment: 'net' });
    bank = (await run('bank_account.create', { name: 'Girokonto', startDate: '2026-01-01' }))['bankAccount'];
    expenseId = ((await t.admin.query(`SELECT id FROM account WHERE organization_id = $1 AND template_key = 'AT:ea.bank_fees'`, [org.id])).rows[0] as { id: string }).id;
  });
  afterAll(async () => {
    await t.drop();
  });

  it('proposes the oldest period of the series to the oldest payment, books it, and the receipt and the transaction follow', async () => {
    const IBAN = 'DE89370400440532013000';
    const series = await makeSeries('Lagermiete', IBAN);
    const [early, late] = await importRows([
      { date: '2026-05-20', amount: -120_00, name: 'Lagermiete', iban: IBAN },
      { date: '2026-06-20', amount: -125_00, name: 'Lagermiete', iban: IBAN },
    ]);
    const listed = (await run('bank_transaction.series_proposals', { bankAccountId: bank.id }))['proposals'] as Array<Record<string, any>>;
    expect(listed.map((p) => [p['transactionId'], p['receiptId'], p['period'], p['state'], p['difference']])).toEqual([
      [early, series.receipts['2026-05-15'], '2026-05-15', 'exact', null],
      [late, series.receipts['2026-06-15'], '2026-06-15', 'differs', 5_00],
    ]);
    expect((await run('bank_transaction.suggest', { id: late as string }))['seriesProposal']).toMatchObject({ state: 'differs', difference: 5_00 });

    const results = (await run('bank_transaction.book_series_proposals', { ids: [late, early] }))['results'] as Array<Record<string, any>>;
    expect(results.map((r) => [r['transactionId'], r['status'], r['code']])).toEqual([
      [late, 'refused', 'series_amount_differs'],
      [early, 'booked', undefined],
    ]);
    const entryId = results[1]?.['entry'].id as string;
    expect((await run('bank_transaction.get', { id: early as string }))['transaction']).toMatchObject({ state: 'drafted', links: [{ entryId, receiptId: series.receipts['2026-05-15'], amount: -120_00 }] });
    await run('journal.post', { id: entryId });
    expect((await run('receipt.get', { id: series.receipts['2026-05-15'] as string }))['status']).toBe('booked');
    expect((await run('bank_transaction.get', { id: early as string }))['transaction']).toMatchObject({ state: 'matched' });
    expect((await run('receipt.get', { id: series.receipts['2026-06-15'] as string }))['status']).toBe('needs_review');
  });

  it('rolls back an item whose booking is refused, leaves the receipt in review, and books the next one', async () => {
    const BAD_IBAN = 'AT483200000012345864';
    const GOOD_IBAN = 'AT021420020010147558';
    const bad = await makeSeries('Kaputt', BAD_IBAN, 'AT:vat.nonsense');
    const good = await makeSeries('Büro', GOOD_IBAN);
    const [badTx, goodTx] = await importRows([
      { date: '2026-05-21', amount: -120_00, name: 'Kaputt', iban: BAD_IBAN },
      { date: '2026-05-22', amount: -120_00, name: 'Büro', iban: GOOD_IBAN },
    ]);
    const results = (await run('bank_transaction.book_series_proposals', { ids: [badTx, goodTx] }))['results'] as Array<Record<string, any>>;
    expect(results[0]).toMatchObject({ transactionId: badTx, receiptId: bad.receipts['2026-05-15'], status: 'refused' });
    expect(results[1]).toMatchObject({ transactionId: goodTx, receiptId: good.receipts['2026-05-15'], status: 'booked' });
    const badReceipt = await run('receipt.get', { id: bad.receipts['2026-05-15'] as string });
    expect(badReceipt).toMatchObject({ status: 'needs_review', journalEntryId: null });
    expect((await run('bank_transaction.get', { id: badTx as string }))['transaction']).toMatchObject({ state: 'open' });
    expect((await run('bank_transaction.get', { id: goodTx as string }))['transaction']).toMatchObject({ state: 'drafted' });
  });
});
