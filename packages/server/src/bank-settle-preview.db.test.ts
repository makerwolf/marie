/**
 * The settlement preview, the documents of a settlement link and `journal.documents` on PostgreSQL (a throw-away database): the preview stores
 * nothing and plans as `bank_transaction.settle` does, the link of a settlement lists every document of its entry, and `journal.documents`
 * tells settlements from plain payments. Needs MARIE_TEST_DATABASE_URL (pnpm test:db); skipped otherwise.
 */
import { CommandExecutor, type Actor, type CommandContext } from '@marie/core';
import { PgUnitOfWork, createOrganization } from '@marie/db';
import { createTestDatabase, databaseTestsEnabled, type TestDatabase } from '@marie/db/testing';
import { austria } from '@marie/country-at';
import { FILE_STORE, InMemoryFileStore, encodeBase64 } from '@marie/files';
import { samplePdf } from '@marie/files/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createCommandRegistry } from './commands.js';

const PROFILE = { legalName: 'Muster Fotografie e.U.', addressLine1: 'Beispielgasse 1', postalCode: '5020', city: 'Salzburg', country: 'AT', vatId: 'ATU12345678', taxNumber: '91 123/4567', email: 'office@muster.example', iban: 'AT611904300234573201', bic: 'BKAUATWW', defaultPaymentDays: 14 };

const money = (minor: number): string => `${Math.floor(Math.abs(minor) / 100)}.${String(Math.abs(minor) % 100).padStart(2, '0')}`;
const camt = (reference: string, amount: number, date: string): string => {
  const credit = amount > 0;
  const party = credit ? 'Dbtr' : 'Cdtr';
  return (
    `<?xml version="1.0" encoding="UTF-8"?><Document xmlns="urn:iso:std:iso:20022:tech:xsd:camt.053.001.02"><BkToCstmrStmt><GrpHdr><MsgId>M1</MsgId><CreDtTm>2026-07-01T00:00:00</CreDtTm></GrpHdr>` +
    `<Stmt><Id>S1</Id><FrToDt><FrDtTm>2026-01-01T00:00:00</FrDtTm><ToDtTm>2026-12-31T23:59:59</ToDtTm></FrToDt><Acct><Id><IBAN>AT611904300234573201</IBAN></Id><Ccy>EUR</Ccy></Acct>` +
    `<Bal><Tp><CdOrPrtry><Cd>OPBD</Cd></CdOrPrtry></Tp><Amt Ccy="EUR">0.00</Amt><CdtDbtInd>CRDT</CdtDbtInd><Dt><Dt>2026-01-01</Dt></Dt></Bal>` +
    `<Bal><Tp><CdOrPrtry><Cd>CLBD</Cd></CdOrPrtry></Tp><Amt Ccy="EUR">${money(amount)}</Amt><CdtDbtInd>${credit ? 'CRDT' : 'DBIT'}</CdtDbtInd><Dt><Dt>2026-12-31</Dt></Dt></Bal>` +
    `<Ntry><AcctSvcrRef>${reference}</AcctSvcrRef><Amt Ccy="EUR">${money(amount)}</Amt><CdtDbtInd>${credit ? 'CRDT' : 'DBIT'}</CdtDbtInd><Sts>BOOK</Sts><BookgDt><Dt>${date}</Dt></BookgDt><ValDt><Dt>${date}</Dt></ValDt>` +
    `<NtryDtls><TxDtls><RltdPties><${party}><Nm>Gegenpartei</Nm></${party}></RltdPties><RmtInf><Ustrd>Zahlung</Ustrd></RmtInf></TxDtls></NtryDtls></Ntry></Stmt></BkToCstmrStmt></Document>`
  );
};

type Out = Record<string, any>;

describe.skipIf(!databaseTestsEnabled)('settlement preview and documents on PostgreSQL', () => {
  let t: TestDatabase;
  let executor: CommandExecutor;
  let org: { id: string; user: string };
  let contact: string;
  let bank: { id: string; ledgerAccountId: string };
  let fees: string;
  let counter = 0;
  const now = new Date('2026-07-20T09:00:00Z');
  const { registry } = createCommandRegistry();
  const scopes = new Set(registry.list().map((command) => command.scope));
  const ctx = (actor?: Actor): CommandContext => ({ actor: actor ?? ({ type: 'user', id: org.user, scopes } as Actor), channel: 'api', organizationId: org.id, now });
  const run = async (name: string, input: unknown, actor?: Actor): Promise<Out> => {
    const result = await executor.execute(name, input, ctx(actor));
    if (result.status !== 'executed') throw new Error(`${name}: ${JSON.stringify(result)}`);
    return result.output as Out;
  };
  const refused = async (name: string, input: unknown): Promise<{ code: string }> => {
    const result = await executor.execute(name, input, ctx());
    if (result.status !== 'rejected') throw new Error(`${name} was not rejected: ${JSON.stringify(result)}`);
    return result as unknown as { code: string };
  };
  async function importRow(amount: number, date = '2026-05-20'): Promise<string> {
    const reference = `P${(counter += 1)}`;
    const uploaded = await run('bank_statement.upload', { fileName: 'statement.xml', contentBase64: encodeBase64(new TextEncoder().encode(camt(reference, amount, date))), bankAccountId: bank.id });
    await run('bank_statement.import', { id: uploaded['statement'].id });
    const listed = (await run('bank_transaction.list', { bankAccountId: bank.id, order: 'oldest', limit: 200 }))['transactions'] as Array<{ id: string; bankReference: string }>;
    return (listed.find((x) => x.bankReference === reference) as { id: string }).id;
  }
  async function issued(net: number) {
    const draft = await run('invoice.draft.create', { contactId: contact, issueDate: '2026-05-10', serviceFrom: '2026-05-02', serviceTo: '2026-05-02', lines: [{ description: 'Fotoshooting', unitPrice: net }] });
    return run('invoice.issue', { id: draft['id'] });
  }
  async function readyReceipt(net: number, documentNumber: string): Promise<string> {
    const salt = `preview-${(counter += 1)}`;
    const id = (await run('receipt.capture', { fileName: 'scan.pdf', contentBase64: encodeBase64(samplePdf(salt)) }))['receipt'].id as string;
    const tax = Math.round(net / 5);
    await run('receipt.update', { id, supplierName: 'Papier Müller', documentNumber, issueDate: '2026-05-03', currency: 'EUR', netTotal: net, taxTotal: tax, grossTotal: net + tax, lines: [{ description: 'Papier', accountId: fees, taxCodeKey: 'AT:vat.standard', net, tax }] });
    await run('receipt.mark_ready', { id });
    return id;
  }
  const fee = (gross: number) => {
    const tax = Math.round(gross / 6);
    return { kind: 'category', lines: [{ accountId: fees, taxCodeKey: 'AT:vat.standard', net: gross - tax, tax }], description: 'Provision' };
  };
  const entryCount = async () => (await t.admin.query('SELECT count(*)::int AS n FROM journal_entry WHERE organization_id = $1', [org.id])).rows[0].n as number;

  beforeAll(async () => {
    t = await createTestDatabase();
    executor = new CommandExecutor({ registry, unitOfWork: new PgUnitOfWork(t.db, [[FILE_STORE, new InMemoryFileStore()]]) });
    const created = await createOrganization(t.db, { name: 'preview', country: 'AT', baseCurrency: 'EUR', ownerEmail: 'preview@example.test', ownerName: 'preview' });
    org = { id: created.organizationId, user: created.ownerUserId };
    await run('chart.install_template', { locale: 'de-AT', accounts: austria.chart.template('AT:standard', '2026-03-15'), systemAccounts: austria.chart.systemAccounts('AT:standard') });
    await run('tax_profile.set', { validFrom: '2026-01-01', vatScheme: 'AT:standard', vatBasis: 'cash', vatFilingFrequency: 'monthly', profitVatTreatment: 'net' });
    await run('organization_profile.set', PROFILE);
    bank = (await run('bank_account.create', { name: 'Girokonto', startDate: '2026-01-01' }))['bankAccount'];
    contact = (await run('contact.create', { name: 'Beispiel Handels GmbH', addressLine1: 'Musterstraße 12', postalCode: '1010', city: 'Wien', country: 'AT', vatId: 'ATU87654321' }))['contact'].id;
    for (const account of (await run('account.list', { activeOnly: false }))['accounts'] as Array<{ id: string; templateKey: string | null }>) if (account.templateKey === 'AT:ea.bank_fees') fees = account.id;
  });
  afterAll(async () => {
    await t.drop();
  });

  it('the preview stores nothing and plans as settle does; the link then lists every document; journal.documents tells the settlement', async () => {
    const invoice = await issued(250_00); // 300.00
    const receiptId = await readyReceipt(10_00, 'ER-PG-1'); // 12.00
    const tx = await importRow(282_00);
    const parts = [{ invoiceId: invoice['id'] }, { receiptId }, { booking: fee(6_00), amount: -6_00 }];

    const before = await entryCount();
    const out = await run('bank_transaction.settle_preview', { id: tx, parts });
    expect(out).toMatchObject({ explained: 282_00, transactionOpen: 282_00, left: 0, problems: [], canSettle: true });
    expect(out['parts'].map((part: Out) => part['bankAmount'])).toEqual([300_00, -12_00, -6_00]);
    expect(await entryCount()).toBe(before);
    expect((await run('bank_transaction.get', { id: tx }))['transaction']).toMatchObject({ state: 'open', links: [] });
    expect((await t.admin.query('SELECT journal_entry_id FROM receipt WHERE id = $1', [receiptId])).rows[0].journal_entry_id).toBeNull();

    const failing = await run('bank_transaction.settle_preview', { id: tx, parts: [{ invoiceId: crypto.randomUUID() }, ...parts.slice(0, 1)] });
    expect(failing).toMatchObject({ canSettle: false, lines: null });
    expect(failing['parts'][0]).toMatchObject({ bankAmount: null, problem: { code: 'unknown_invoice' } });
    // the transaction is usable after a failed part (no aborted database transaction)
    expect((await run('bank_transaction.settle_preview', { id: tx, parts }))['canSettle']).toBe(true);

    const settled = await run('bank_transaction.settle', { id: tx, parts });
    const entryId = settled['entry'].id as string;
    expect((settled['entry'].lines as unknown[]).length).toBe((out['lines'] as unknown[]).length);

    const link = ((await run('bank_transaction.get', { id: tx }))['transaction'] as Out)['links'][0];
    expect(link).toMatchObject({ invoice: { id: invoice['id'], number: invoice['number'] }, receiptId: null });
    expect(link['documents']).toEqual([
      { kind: 'invoice', id: invoice['id'], number: invoice['number'] },
      { kind: 'receipt', id: receiptId, documentNumber: 'ER-PG-1', supplierName: 'Papier Müller' },
    ]);
    // the list rows carry the same
    const listed = (await run('bank_transaction.list', { bankAccountId: bank.id, limit: 200 }))['transactions'] as Out[];
    expect(listed.find((row) => row['id'] === tx)?.['links'][0]['documents']).toHaveLength(2);

    const docs = await run('journal.documents', { id: entryId });
    expect(docs).toMatchObject({
      entryId,
      settlement: true,
      invoices: [{ id: invoice['id'], number: invoice['number'], contactName: 'Beispiel Handels GmbH', kind: 'payment', amount: 300_00 }],
      receipts: [{ id: receiptId, documentNumber: 'ER-PG-1', supplierName: 'Papier Müller', grossTotal: 12_00, direction: 'expense' }],
      bankTransactions: [{ id: tx, bankAccountId: bank.id, amount: 282_00, linkedAmount: 282_00 }],
    });
    const movements = docs['movements'] as Array<{ accountId: string; amount: number }>;
    expect(movements.some((movement) => movement.accountId === bank.ledgerAccountId)).toBe(false);
    expect(movements.reduce((sum, movement) => sum + movement.amount, 0)).toBe(6_00);

    await run('journal.post', { id: entryId });
    expect((await run('journal.documents', { id: entryId }))['settlement']).toBe(true);
    expect((await refused('journal.documents', { id: crypto.randomUUID() })).code).toBe('not_found');
  });

  it('a plain payment on its own is no settlement; two invoices in one sum are', async () => {
    const a = await issued(100_00);
    const payment = await run('invoice.record_payment', { id: a['id'], paymentDate: '2026-06-03', amount: 120_00, account: 'bank' });
    expect(await run('journal.documents', { id: payment['entry'].id })).toMatchObject({ settlement: false, invoices: [{ id: a['id'], kind: 'payment', amount: 120_00 }], receipts: [], movements: [] });

    const b = await issued(500_00);
    const c = await issued(500_00);
    const tx = await importRow(1200_00, '2026-05-21');
    const settled = await run('bank_transaction.settle', { id: tx, parts: [{ invoiceId: b['id'] }, { invoiceId: c['id'] }] });
    expect(await run('journal.documents', { id: settled['entry'].id })).toMatchObject({ settlement: true, movements: [] });
    expect((((await run('bank_transaction.get', { id: tx }))['transaction'] as Out)['links'][0]['documents'] as unknown[]).length).toBe(2);
  });

  it('a preview that has to create the asset account on its way leaves no account behind; the command then creates it', async () => {
    const count = async () => (await t.admin.query(`SELECT count(*)::int AS n FROM account WHERE organization_id = $1 AND system_role = 'fixed_assets'`, [org.id])).rows[0].n as number;
    // an organization whose chart predates the account
    await t.admin.query(`DELETE FROM account WHERE organization_id = $1 AND system_role = 'fixed_assets'`, [org.id]);
    expect(await count()).toBe(0);
    const invoice = await issued(250_00); // 300.00
    const salt = `asset-${(counter += 1)}`;
    const receiptId = (await run('receipt.capture', { fileName: 'scan.pdf', contentBase64: encodeBase64(samplePdf(salt)) }))['receipt'].id as string;
    const line = { description: 'Kamera', accountId: null, taxCodeKey: 'AT:vat.standard', net: 100_00, tax: 20_00, asset: { designation: 'Kamera', assetClass: 'AT:asset.camera', inServiceDate: '2026-05-03', usefulLifeYears: 4 } };
    await run('receipt.update', { id: receiptId, supplierName: 'Foto Handel', documentNumber: 'ER-PG-A', issueDate: '2026-05-03', currency: 'EUR', netTotal: 100_00, taxTotal: 20_00, grossTotal: 120_00, lines: [line] });
    await run('receipt.mark_ready', { id: receiptId });
    const tx = await importRow(180_00, '2026-05-22');
    const parts = [{ invoiceId: invoice['id'] }, { receiptId }];

    const out = await run('bank_transaction.settle_preview', { id: tx, parts });
    expect(out).toMatchObject({ canSettle: true, explained: 180_00 });
    expect(await count()).toBe(0);
    // and the transaction is still usable afterwards
    await run('bank_transaction.settle', { id: tx, parts });
    expect(await count()).toBe(1);
  });
});
