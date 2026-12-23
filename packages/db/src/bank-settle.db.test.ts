/**
 * A settlement on PostgreSQL (ADR-0025, migration 0032): one bank transaction explained by several parts in one draft entry with
 * one link. The invoice and the receipt follow the entry through posting, reversal and discarding; several payments and several
 * receipts share one entry; the guards still refuse a document that has no line in the entry; the refusals of the command.
 */
import { registerBankMatchingCommands, registerBankStatementCommands } from '@marie/bank';
import { CommandExecutor, CommandRegistry, CountryRegistry, type Actor, type CommandContext } from '@marie/core';
import { austria } from '@marie/country-at';
import { renderIssuedInvoice } from '@marie/einvoice';
import { FILE_STORE, InMemoryFileStore, encodeBase64 } from '@marie/files';
import { samplePdf } from '@marie/files/testing';
import { registerInvoicingCommands } from '@marie/invoicing';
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
  text?: string;
}
const money = (minor: number): string => `${Math.floor(Math.abs(minor) / 100)}.${String(Math.abs(minor) % 100).padStart(2, '0')}`;
const ntry = (row: Row): string => {
  const credit = row.amount > 0;
  const party = credit ? 'Dbtr' : 'Cdtr';
  return (
    `<Ntry><AcctSvcrRef>${row.ref}</AcctSvcrRef><Amt Ccy="EUR">${money(row.amount)}</Amt><CdtDbtInd>${credit ? 'CRDT' : 'DBIT'}</CdtDbtInd><Sts>BOOK</Sts><BookgDt><Dt>${row.date}</Dt></BookgDt><ValDt><Dt>${row.date}</Dt></ValDt>` +
    `<NtryDtls><TxDtls><RltdPties><${party}><Nm>${row.name ?? 'Gegenpartei'}</Nm></${party}><${party}Acct><Id><IBAN>XX11FAKE11111111</IBAN></Id></${party}Acct></RltdPties><RmtInf><Ustrd>${row.text ?? 'Zahlung'}</Ustrd></RmtInf></TxDtls></NtryDtls></Ntry>`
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

describe.skipIf(!databaseTestsEnabled)('a settlement on PostgreSQL', () => {
  let t: TestDatabase;
  let executor: CommandExecutor;
  let org: Org;
  let bank: { id: string; ledgerAccountId: string };
  let contactId: string;
  let counter = 0;
  let fees: string;

  const ctx = (): CommandContext => ({ actor: user(org.user), channel: 'api', organizationId: org.id, now: new Date('2026-07-20T09:00:00Z') });
  const run = async (name: string, input: unknown) => {
    const result = await executor.execute(name, input, ctx());
    if (result.status !== 'executed') throw new Error(`${name}: ${JSON.stringify(result)}`);
    return result.output as Record<string, any>;
  };
  const refused = async (name: string, input: unknown) => {
    const result = await executor.execute(name, input, ctx());
    if (result.status !== 'rejected') throw new Error(`${name} was not rejected: ${JSON.stringify(result)}`);
    return result;
  };
  const rows = async (sql: string, params: unknown[] = []) => (await t.admin.query(sql, params)).rows;
  const asApp = <T>(work: (client: import('pg').PoolClient) => Promise<T>) => inOrganization(t.app, org.id, work, { type: 'user', id: org.user });

  async function importRow(data: Omit<Row, 'ref'>): Promise<string> {
    const row = { ...data, ref: `S${(counter += 1)}` };
    const uploaded = await run('bank_statement.upload', { fileName: 'statement.xml', contentBase64: encodeBase64(enc(camt([row]))), bankAccountId: bank.id });
    await run('bank_statement.import', { id: uploaded['statement'].id });
    const listed = (await run('bank_transaction.list', { bankAccountId: bank.id, order: 'oldest', limit: 200 }))['transactions'] as Array<{ id: string; bankReference: string }>;
    return (listed.find((x) => x.bankReference === row.ref) as { id: string }).id;
  }
  const view = async (id: string) => (await run('bank_transaction.get', { id }))['transaction'] as Record<string, any>;
  /** An issued invoice; the gross is net plus 20 % (1000.00 net: 1200.00). */
  async function issued(net: number) {
    const draft = await run('invoice.draft.create', { contactId, issueDate: '2026-05-10', serviceFrom: '2026-05-02', serviceTo: '2026-05-02', lines: [{ name: 'Fotoshooting', unitPrice: net }] });
    return run('invoice.issue', { id: draft['id'] });
  }
  /** A ready receipt with a gross of net plus 20 %. */
  async function readyReceipt(net: number): Promise<string> {
    const salt = `settle-${(counter += 1)}`;
    const receiptId = (await run('receipt.capture', { fileName: 'scan.pdf', contentBase64: encodeBase64(samplePdf(salt)) }))['receipt'].id as string;
    const tax = Math.round(net / 5);
    await run('receipt.update', {
      id: receiptId,
      supplierName: 'Papier Müller',
      documentNumber: `ER-${salt}`,
      issueDate: '2026-05-03',
      currency: 'EUR',
      netTotal: net,
      taxTotal: tax,
      grossTotal: net + tax,
      lines: [{ description: 'Papier', accountId: fees, taxCodeKey: 'AT:vat.standard', net, tax }],
    });
    await run('receipt.mark_ready', { id: receiptId });
    return receiptId;
  }
  const invoiceState = async (id: string) => (await run('invoice.get', { id }))['document'] as Record<string, any>;
  const receiptRow = async (id: string) => (await rows('SELECT status, journal_entry_id FROM receipt WHERE id = $1', [id]))[0] as { status: string; journal_entry_id: string | null };
  const paymentRows = async (entryId: string) => rows('SELECT document_id, amount::int AS amount, state FROM document_payment WHERE journal_entry_id = $1 ORDER BY amount', [entryId]);
  const linkRows = async (transactionId: string) => rows('SELECT journal_entry_id, amount::int AS amount FROM bank_match WHERE transaction_id = $1', [transactionId]);
  /** A fee of the given gross, 20 % VAT inside. */
  const fee = (gross: number) => {
    const tax = Math.round(gross / 6);
    return { kind: 'category', lines: [{ accountId: fees, taxCodeKey: 'AT:vat.standard', net: gross - tax, tax }], description: 'Provision' };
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
    registerInvoicingCommands(registry, countries, { renderer: { render: (input) => renderIssuedInvoice(input) } });
    registerBankStatementCommands(registry, countries);
    registerBankMatchingCommands(registry, countries);
    expect(registry.problems()).toEqual([]);
    executor = new CommandExecutor({ registry, unitOfWork: new PgUnitOfWork(t.db, [[FILE_STORE, new InMemoryFileStore()]]) });
    const created = await createOrganization(t.db, { name: 'settle', country: 'AT', baseCurrency: 'EUR', ownerEmail: 'settle@example.test', ownerName: 'settle' });
    org = { id: created.organizationId, user: created.ownerUserId };
    await run('chart.install_template', { locale: 'de-AT', accounts: austria.chart.template('AT:standard', '2026-03-15'), systemAccounts: austria.chart.systemAccounts('AT:standard') });
    await run('tax_profile.set', { validFrom: '2026-01-01', vatScheme: 'AT:standard', vatBasis: 'cash', vatFilingFrequency: 'monthly', profitVatTreatment: 'net' });
    await run('organization_profile.set', PROFILE);
    bank = (await run('bank_account.create', { name: 'Girokonto', startDate: '2026-01-01' }))['bankAccount'];
    contactId = (await run('contact.create', { name: 'Beispiel Handels GmbH', addressLine1: 'Musterstraße 12', postalCode: '1010', city: 'Wien', country: 'AT', vatId: 'ATU87654321' }))['contact'].id;
    fees = (await rows(`SELECT id FROM account WHERE organization_id = $1 AND template_key = 'AT:ea.bank_fees'`, [org.id]))[0]?.id as string;
  });
  afterAll(async () => {
    await t.drop();
  });

  it('an invoice and a receipt on one credit: one draft entry, one link; posting, reversing and discarding act on both', async () => {
    const invoice = await issued(833_33); // gross 1000.00
    expect(invoice['totals'].gross).toBe(1000_00);
    const receiptId = await readyReceipt(25_00); // gross 30.00
    const tx = await importRow({ date: '2026-05-20', amount: 970_00, name: 'Beispiel Handels GmbH', text: 'Rechnung abzueglich Spesen' });

    const settled = await run('bank_transaction.settle', { id: tx, parts: [{ invoiceId: invoice['id'] }, { receiptId }] });
    const entryId = settled['entry'].id as string;
    expect(settled['entry']).toMatchObject({ status: 'draft', sourceType: 'manual' });
    expect(settled['transaction']).toMatchObject({ state: 'drafted', matchedAmount: 970_00, openAmount: 0 });
    expect(await linkRows(tx)).toEqual([{ journal_entry_id: entryId, amount: 970_00 }]);
    // the entry moves 1000 in and 30 out on the bank account
    expect(await rows(`SELECT sum(amount)::int AS s FROM journal_line WHERE entry_id = $1 AND account_id = $2`, [entryId, bank.ledgerAccountId])).toEqual([{ s: 970_00 }]);
    expect(await paymentRows(entryId)).toEqual([{ document_id: invoice['id'], amount: 1000_00, state: 'draft' }]);
    expect(await receiptRow(receiptId)).toEqual({ status: 'ready', journal_entry_id: entryId });
    expect((await invoiceState(invoice['id']))['status']).toBe('issued');

    await run('journal.post', { id: entryId });
    expect(await paymentRows(entryId)).toEqual([expect.objectContaining({ state: 'posted' })]);
    expect((await invoiceState(invoice['id']))['status']).toBe('paid');
    expect(await receiptRow(receiptId)).toEqual({ status: 'booked', journal_entry_id: entryId });
    expect(await view(tx)).toMatchObject({ state: 'matched' });

    await run('journal.reverse', { id: entryId });
    expect(await paymentRows(entryId)).toEqual([expect.objectContaining({ state: 'reversed' })]);
    expect((await invoiceState(invoice['id']))['status']).toBe('issued');
    expect(await receiptRow(receiptId)).toEqual({ status: 'ready', journal_entry_id: null });
    expect(await view(tx)).toMatchObject({ state: 'open', openAmount: 970_00 });

    // the same documents can be settled again, and a discarded draft frees both
    const again = await run('bank_transaction.settle', { id: tx, parts: [{ invoiceId: invoice['id'] }, { receiptId }] });
    expect(await receiptRow(receiptId)).toEqual({ status: 'ready', journal_entry_id: again['entry'].id });
    await run('journal.draft.discard', { id: again['entry'].id });
    expect(await paymentRows(again['entry'].id)).toEqual([]);
    expect(await receiptRow(receiptId)).toEqual({ status: 'ready', journal_entry_id: null });
    // only the link to the reversed entry is left, as history
    expect(await linkRows(tx)).toEqual([expect.objectContaining({ journal_entry_id: entryId })]);
    expect((await invoiceState(invoice['id']))['openAmount']).toBe(1000_00);
  });

  it('two invoices paid in one sum, with a partial amount on the second', async () => {
    const a = await issued(500_00); // gross 600.00
    const b = await issued(500_00);
    const tx = await importRow({ date: '2026-05-21', amount: 900_00, name: 'Beispiel Handels GmbH' });
    const settled = await run('bank_transaction.settle', { id: tx, parts: [{ invoiceId: a['id'] }, { invoiceId: b['id'], amount: 300_00 }] });
    const entryId = settled['entry'].id as string;
    expect(await paymentRows(entryId)).toEqual([
      { document_id: b['id'], amount: 300_00, state: 'draft' },
      { document_id: a['id'], amount: 600_00, state: 'draft' },
    ]);
    expect(settled['transaction']).toMatchObject({ state: 'drafted', openAmount: 0 });
    await run('journal.post', { id: entryId });
    expect((await invoiceState(a['id']))['status']).toBe('paid');
    expect((await invoiceState(b['id']))['status']).toBe('partly_paid');
    await run('journal.reverse', { id: entryId });
    expect((await invoiceState(a['id']))['status']).toBe('issued');
    expect((await invoiceState(b['id']))['status']).toBe('issued');
  });

  it('an invoice and a fee without a document', async () => {
    const invoice = await issued(250_00); // gross 300.00
    const tx = await importRow({ date: '2026-05-22', amount: 294_00, name: 'Zahlungsdienst' });
    const settled = await run('bank_transaction.settle', { id: tx, parts: [{ invoiceId: invoice['id'] }, { booking: fee(6_00), amount: -6_00 }] });
    expect(settled['transaction']).toMatchObject({ state: 'drafted', matchedAmount: 294_00, openAmount: 0 });
    expect(await paymentRows(settled['entry'].id)).toHaveLength(1);
    await run('journal.post', { id: settled['entry'].id });
    expect((await invoiceState(invoice['id']))['status']).toBe('paid');
  });

  it('two receipts share one entry on a debit; posting books both, reversing frees both', async () => {
    const r1 = await readyReceipt(100_00); // 120.00
    const r2 = await readyReceipt(50_00); // 60.00
    const tx = await importRow({ date: '2026-05-23', amount: -180_00 });
    const settled = await run('bank_transaction.settle', { id: tx, parts: [{ receiptId: r1 }, { receiptId: r2 }] });
    const entryId = settled['entry'].id as string;
    expect(await receiptRow(r1)).toEqual({ status: 'ready', journal_entry_id: entryId });
    expect(await receiptRow(r2)).toEqual({ status: 'ready', journal_entry_id: entryId });
    await run('journal.post', { id: entryId });
    expect((await receiptRow(r1)).status).toBe('booked');
    expect((await receiptRow(r2)).status).toBe('booked');
    await run('journal.reverse', { id: entryId });
    expect(await receiptRow(r1)).toEqual({ status: 'ready', journal_entry_id: null });
    expect(await receiptRow(r2)).toEqual({ status: 'ready', journal_entry_id: null });
  });

  it('refuses one part, a document twice, the wrong direction and more than is left', async () => {
    const invoice = await issued(100_00); // 120.00
    const receiptId = await readyReceipt(25_00); // 30.00
    const credit = await importRow({ date: '2026-05-24', amount: 90_00 });
    const debit = await importRow({ date: '2026-05-24', amount: -50_00 });
    const small = await importRow({ date: '2026-05-24', amount: 80_00 });
    expect((await refused('bank_transaction.settle', { id: credit, parts: [{ invoiceId: invoice['id'] }] })).reason).toBe('invalid_input');
    expect(await refused('bank_transaction.settle', { id: credit, parts: [{ invoiceId: invoice['id'] }, { invoiceId: invoice['id'], amount: 10_00 }] })).toMatchObject({ code: 'duplicate_document' });
    expect(await refused('bank_transaction.settle', { id: credit, parts: [{ receiptId }, { receiptId }] })).toMatchObject({ code: 'duplicate_document' });
    // 120 in, 30 out = 90 in: against the debit it is the wrong way
    expect(await refused('bank_transaction.settle', { id: debit, parts: [{ invoiceId: invoice['id'] }, { receiptId }] })).toMatchObject({ code: 'wrong_direction' });
    // 90 in, but only 80 are left
    expect(await refused('bank_transaction.settle', { id: small, parts: [{ invoiceId: invoice['id'] }, { receiptId }] })).toMatchObject({ code: 'amount_exceeds_remaining' });
    // 30 in and 30 out: the sum on the bank account is 0
    expect(await refused('bank_transaction.settle', { id: credit, parts: [{ invoiceId: invoice['id'], amount: 30_00 }, { receiptId }] })).toMatchObject({ code: 'wrong_direction' });
    // nothing was written
    expect(await rows('SELECT count(*)::int AS n FROM bank_match WHERE transaction_id = ANY($1)', [[credit, debit, small]])).toEqual([{ n: 0 }]);
    expect(await receiptRow(receiptId)).toEqual({ status: 'ready', journal_entry_id: null });
    expect((await invoiceState(invoice['id']))['openAmount']).toBe(120_00);
  });

  it('the database still refuses a document that has no line in the entry', async () => {
    const a = await readyReceipt(20_00);
    const b = await readyReceipt(20_00);
    const tx = await importRow({ date: '2026-05-25', amount: -48_00 });
    const settled = await run('bank_transaction.settle', { id: tx, parts: [{ receiptId: a }, { booking: fee(24_00), amount: -24_00 }] });
    const entryId = settled['entry'].id as string;
    // b has no line in the entry of the settlement
    await expect(asApp((c) => c.query('UPDATE receipt SET journal_entry_id = $2 WHERE id = $1', [b, entryId]))).rejects.toThrow(/receipt_transition/);
    const invoice = await issued(10_00);
    await expect(
      asApp((c) => c.query(`INSERT INTO document_payment (organization_id, document_id, journal_entry_id, payment_date, amount, role, allocation) VALUES ($1, $2, $3, '2026-05-25', 100, 'bank', '[]')`, [org.id, invoice['id'], entryId])),
    ).rejects.toThrow(/document_transition/);
    await run('journal.draft.discard', { id: entryId });
    expect(await receiptRow(a)).toEqual({ status: 'ready', journal_entry_id: null });
  });

  it('a receipt matched with the charges of the bank: one draft entry and one link over both; discarding frees receipt and movement', async () => {
    const receiptId = await readyReceipt(100_00); // gross 120.00
    const tx = await importRow({ date: '2026-05-26', amount: -122_30, text: 'E-COMM 120,00 SPESEN: 2,30' });
    expect(await view(tx)).toMatchObject({ charges: 2_30 });
    const matched = await run('bank_transaction.match', { id: tx, target: { receiptId, charges: { amount: 2_30 } } });
    const entryId = matched['entry'].id as string;
    expect(matched['transaction']).toMatchObject({ state: 'drafted', openAmount: 0, charges: null });
    expect(await linkRows(tx)).toEqual([{ journal_entry_id: entryId, amount: -122_30 }]);
    expect(await rows(`SELECT sum(amount)::int AS s FROM journal_line WHERE entry_id = $1 AND account_id = $2`, [entryId, bank.ledgerAccountId])).toEqual([{ s: -122_30 }]);
    expect(await rows(`SELECT amount::int AS amount, receipt_id FROM journal_line WHERE entry_id = $1 AND account_id = $2`, [entryId, fees])).toEqual(expect.arrayContaining([{ amount: 2_30, receipt_id: null }]));
    expect(await receiptRow(receiptId)).toEqual({ status: 'ready', journal_entry_id: entryId });

    await run('journal.draft.discard', { id: entryId });
    expect(await receiptRow(receiptId)).toEqual({ status: 'ready', journal_entry_id: null });
    expect(await linkRows(tx)).toEqual([]);
    expect(await view(tx)).toMatchObject({ state: 'open', openAmount: -122_30, charges: 2_30 });
  });
});
