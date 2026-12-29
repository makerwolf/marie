/**
 * Bank matching on PostgreSQL (migration 0019): the guards of bank_match (sign, both sums, immutability, deletes, entries that
 * do not count), the derived state through post, reverse and discard, tenant isolation, and the repository through the
 * commands (list by state, totals, links with their origin, suggestions from earlier payments, discarding a statement).
 */
import { registerBankEntrySuggestCommands, registerBankMatchingCommands, registerBankReceiptSuggestCommands, registerBankStatementCommands } from '@marie/bank';
import { CommandExecutor, CommandRegistry, CountryRegistry, type Actor, type CommandContext } from '@marie/core';
import { austria } from '@marie/country-at';
import { renderIssuedInvoice } from '@marie/einvoice';
import { FILE_STORE, InMemoryFileStore, encodeBase64 } from '@marie/files';
import { samplePdf } from '@marie/files/testing';
import { registerInvoicingCommands } from '@marie/invoicing';
import { LEDGER_STORE, registerBankAccountCommands, registerBookingCommands, registerLedgerCommands, registerTaxProfileCommands } from '@marie/ledger';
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

describe.skipIf(!databaseTestsEnabled)('bank matching on PostgreSQL', () => {
  let t: TestDatabase;
  let executor: CommandExecutor;
  const orgs = {} as Record<'main' | 'other', Org>;
  const banks = {} as Record<'main' | 'second' | 'other', { id: string; ledgerAccountId: string }>;
  let counter = 0;

  const ctx = (org: Org): CommandContext => ({ actor: user(org.user), channel: 'api', organizationId: org.id, now: new Date('2026-07-20T09:00:00Z') });
  const run = async (org: Org, name: string, input: unknown) => {
    const result = await executor.execute(name, input, ctx(org));
    if (result.status !== 'executed') throw new Error(`${name}: ${JSON.stringify(result)}`);
    return result.output as Record<string, any>;
  };
  const refused = async (org: Org, name: string, input: unknown) => {
    const result = await executor.execute(name, input, ctx(org));
    if (result.status !== 'rejected') throw new Error(`${name} was not rejected: ${JSON.stringify(result)}`);
    return result;
  };
  const rows = async (sql: string, params: unknown[] = []) => (await t.admin.query(sql, params)).rows;
  const asApp = <T>(org: Org, work: (client: import('pg').PoolClient) => Promise<T>) => inOrganization(t.app, org.id, work, { type: 'user', id: org.user });

  /** Imports one statement of the given rows (with fresh references) into a bank account and returns the transactions in the order given. */
  async function importRows(org: Org, bankAccountId: string, data: Array<Omit<Row, 'ref'>>): Promise<Array<{ id: string }>> {
    const withRefs = data.map((row) => ({ ...row, ref: `R${(counter += 1)}` }));
    const uploaded = await run(org, 'bank_statement.upload', { fileName: 'statement.xml', contentBase64: encodeBase64(enc(camt(withRefs))), bankAccountId });
    await run(org, 'bank_statement.import', { id: uploaded['statement'].id });
    const listed = (await run(org, 'bank_transaction.list', { bankAccountId, order: 'oldest', limit: 200 }))['transactions'] as Array<{ id: string; bankReference: string }>;
    return withRefs.map((row) => listed.find((x) => x.bankReference === row.ref) as { id: string });
  }
  const view = async (org: Org, id: string) => (await run(org, 'bank_transaction.get', { id }))['transaction'] as Record<string, any>;
  const draftEntry = async (org: Org, lines: Array<{ accountId: string; amount: number }>) =>
    (await run(org, 'journal.draft.create', { entryDate: '2026-05-10', description: 'Synthetic', lines: lines.map((line) => ({ ...line, currency: 'EUR' })) }))['id'] as string;
  const privateAccount = async (org: Org) => (await rows(`SELECT id FROM account WHERE organization_id = $1 AND system_role = 'private'`, [org.id]))[0]?.id as string;
  const link = (org: Org, transactionId: string, entryId: string, amount: number) =>
    asApp(org, (c) => c.query('INSERT INTO bank_match (organization_id, transaction_id, journal_entry_id, amount) VALUES ($1, $2, $3, $4)', [org.id, transactionId, entryId, amount]));
  /** What the search under "Freigaben" finds an entry by. */
  const searchText = (org: Org, id: string, include = { receipts: true, invoices: true, bank: true }) =>
    new PgUnitOfWork(t.db, []).run(ctx(org), async (scope) => (await scope.tx.get(LEDGER_STORE).searchTextOf([id], include)).get(id));
  const countLinks = async (org: Org) => ((await rows('SELECT count(*)::int AS n FROM bank_match WHERE organization_id = $1', [org.id]))[0] as { n: number }).n;
  async function issued(org: Org, contactId: string, net: number) {
    const draft = await run(org, 'invoice.draft.create', { contactId, issueDate: '2026-05-10', serviceFrom: '2026-05-02', serviceTo: '2026-05-02', lines: [{ name: 'Fotoshooting', unitPrice: net }] });
    return run(org, 'invoice.issue', { id: draft['id'] });
  }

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
    registerBankReceiptSuggestCommands(registry, countries);
    registerBankEntrySuggestCommands(registry, countries);
    expect(registry.problems()).toEqual([]);
    executor = new CommandExecutor({ registry, unitOfWork: new PgUnitOfWork(t.db, [[FILE_STORE, new InMemoryFileStore()]]) });
    for (const key of ['main', 'other'] as const) {
      const created = await createOrganization(t.db, { name: key, country: 'AT', baseCurrency: 'EUR', ownerEmail: `${key}@example.test`, ownerName: key });
      orgs[key] = { id: created.organizationId, user: created.ownerUserId };
      await run(orgs[key], 'chart.install_template', { locale: 'de-AT', accounts: austria.chart.template('AT:standard', '2026-03-15'), systemAccounts: austria.chart.systemAccounts('AT:standard') });
      await run(orgs[key], 'tax_profile.set', { validFrom: '2026-01-01', vatScheme: 'AT:standard', vatBasis: 'cash', vatFilingFrequency: 'monthly', profitVatTreatment: 'net' });
      await run(orgs[key], 'organization_profile.set', PROFILE);
      banks[key] = (await run(orgs[key], 'bank_account.create', { name: 'Girokonto', startDate: '2026-01-01' }))['bankAccount'];
    }
    banks.second = (await run(orgs.main, 'bank_account.create', { name: 'PayPal', startDate: '2026-01-01' }))['bankAccount'];
  });
  afterAll(async () => {
    await t.drop();
  });

  describe('the flow through the commands', () => {
    let contactId: string;
    it('an invoice paid: drafted, matched on posting, open again on reversal; the link stays as history', async () => {
      contactId = (await run(orgs.main, 'contact.create', { name: 'Beispiel Handels GmbH', addressLine1: 'Musterstraße 12', postalCode: '1010', city: 'Wien', country: 'AT', vatId: 'ATU87654321' }))['contact'].id;
      const invoice = await issued(orgs.main, contactId, 1000_00);
      const [tx] = await importRows(orgs.main, banks.main.id, [{ date: '2026-05-20', amount: 1200_00, name: 'Beispiel Handels GmbH', iban: 'DE89370400440532013000', text: `Rechnung ${invoice['number']}` }]);
      const suggestions = (await run(orgs.main, 'bank_transaction.suggest', { id: (tx as { id: string }).id }))['suggestions'];
      expect(suggestions[0]).toMatchObject({ kind: 'invoice', id: invoice['id'], step: 1 });
      const matched = await run(orgs.main, 'bank_transaction.match', { id: (tx as { id: string }).id, target: { invoiceId: invoice['id'] } });
      expect(matched['transaction']).toMatchObject({ state: 'drafted', matchedAmount: 1200_00, openAmount: 0 });
      expect(matched['transaction'].links).toEqual([expect.objectContaining({ entryStatus: 'draft', amount: 1200_00, invoice: { id: invoice['id'], number: invoice['number'] }, receiptId: null })]);
      expect(await rows(`SELECT created_by_actor_type, created_by_actor_id FROM bank_match WHERE organization_id = $1`, [orgs.main.id])).toEqual([{ created_by_actor_type: 'user', created_by_actor_id: orgs.main.user }]);

      const found = await searchText(orgs.main, matched['entry'].id);
      for (const part of [invoice['number'], 'Beispiel Handels GmbH', 'DE89370400440532013000', `Rechnung ${invoice['number']}`]) expect(found?.text).toContain(part);
      expect(found?.amounts).toContain(1200_00);
      expect(await searchText(orgs.other, matched['entry'].id)).toBeUndefined();

      await run(orgs.main, 'journal.post', { id: matched['entry'].id });
      expect(await view(orgs.main, (tx as { id: string }).id)).toMatchObject({ state: 'matched' });
      expect((await run(orgs.main, 'invoice.get', { id: invoice['id'] }))['document']['status']).toBe('paid');

      await run(orgs.main, 'journal.reverse', { id: matched['entry'].id });
      const after = await view(orgs.main, (tx as { id: string }).id);
      expect(after).toMatchObject({ state: 'open', matchedAmount: 0, openAmount: 1200_00 });
      expect(after.links).toEqual([expect.objectContaining({ entryStatus: 'reversed', amount: 1200_00 })]);
      // the freed amount can be linked again, to another entry
      const again = await run(orgs.main, 'bank_transaction.match', { id: (tx as { id: string }).id, target: { invoiceId: invoice['id'] } });
      expect(again['transaction']).toMatchObject({ state: 'drafted' });
      // a discarded draft takes its link with it
      const before = await countLinks(orgs.main);
      await run(orgs.main, 'journal.draft.discard', { id: again['entry'].id });
      expect(await countLinks(orgs.main)).toBe(before - 1);
      expect(await view(orgs.main, (tx as { id: string }).id)).toMatchObject({ state: 'open' });
    });

    it('lists by state and counts drafted apart from open, and knows the contact of an earlier posted payment by its IBAN', async () => {
      const invoice = await issued(orgs.main, contactId, 500_00);
      const next = await issued(orgs.main, contactId, 500_00);
      const [paid, later] = await importRows(orgs.main, banks.main.id, [
        { date: '2026-06-01', amount: 600_00, name: 'Anderer Name', iban: 'AT483200000012345864', text: 'Honorar' },
        { date: '2026-06-02', amount: 600_00, name: 'Anderer Name', iban: 'AT483200000012345864', text: 'Honorar Teil 2' },
      ]);
      const first = await run(orgs.main, 'bank_transaction.match', { id: (paid as { id: string }).id, target: { invoiceId: invoice['id'] } });
      // not posted yet: the IBAN is not known from a posted payment
      expect((await run(orgs.main, 'bank_transaction.suggest', { id: (later as { id: string }).id }))['suggestions'].map((s: { id: string; step: number }) => [s.id, s.step])).toEqual([[next['id'], 5]]);
      await run(orgs.main, 'journal.post', { id: first['entry'].id });
      const suggestions = (await run(orgs.main, 'bank_transaction.suggest', { id: (later as { id: string }).id }))['suggestions'];
      expect(suggestions.map((s: { id: string; step: number }) => [s.id, s.step])).toEqual([[next['id'], 3]]);
      expect(suggestions[0].reasons).toContainEqual({ code: 'iban_known', iban: 'AT483200000012345864', source: 'earlier_payment' });

      const second = await run(orgs.main, 'bank_transaction.match', { id: (later as { id: string }).id, target: { invoiceId: next['id'] } });
      const states = async (state: string) => ((await run(orgs.main, 'bank_transaction.list', { state, limit: 200 }))['transactions'] as Array<{ id: string }>).map((x) => x.id);
      expect(await states('matched')).toEqual([(paid as { id: string }).id]);
      expect(await states('drafted')).toEqual([(later as { id: string }).id]);
      expect(await states('open')).not.toContain((later as { id: string }).id);
      // `ids` keeps only the named transactions (the filter "with an open inquiry"); an empty list keeps none
      expect(((await run(orgs.main, 'bank_transaction.list', { ids: [(later as { id: string }).id], limit: 200 }))['transactions'] as Array<{ id: string }>).map((x) => x.id)).toEqual([(later as { id: string }).id]);
      expect((await run(orgs.main, 'bank_transaction.list', { ids: [], limit: 200 }))['transactions']).toEqual([]);
      const coverage = (await run(orgs.main, 'bank_transaction.list', { bankAccountId: banks.main.id }))['accounts'][0];
      // the open one is the first transaction of this file, freed again when its draft was discarded
      expect(coverage).toMatchObject({ draftedCredits: { count: 1, sum: 600_00 }, openCredits: { count: 1, sum: 1200_00 } });
      await run(orgs.main, 'journal.post', { id: second['entry'].id });
    });

    it('a receipt: booked whole, the link names the receipt; a part payment leaves the transaction open with its rest', async () => {
      const captured = await run(orgs.main, 'receipt.capture', { fileName: 'scan.pdf', contentBase64: encodeBase64(samplePdf('db-bank-1')) });
      const receiptId = captured['receipt'].id as string;
      const fees = (await rows(`SELECT id FROM account WHERE organization_id = $1 AND template_key = 'AT:ea.bank_fees'`, [orgs.main.id]))[0]?.id as string;
      await run(orgs.main, 'receipt.update', { id: receiptId, supplierName: 'Papier Müller', documentNumber: 'ER-1', issueDate: '2026-05-03', currency: 'EUR', netTotal: 100_00, taxTotal: 20_00, grossTotal: 120_00, lines: [{ description: 'Papier', accountId: fees, taxCodeKey: 'AT:vat.standard', net: 100_00, tax: 20_00 }] });
      await run(orgs.main, 'receipt.mark_ready', { id: receiptId });
      const [tx] = await importRows(orgs.main, banks.main.id, [{ date: '2026-05-12', amount: -150_00, name: 'Papier Müller', text: 'ER-1' }]);
      const id = (tx as { id: string }).id;
      const matched = await run(orgs.main, 'bank_transaction.match', { id, target: { receiptId } });
      expect(matched['transaction']).toMatchObject({ state: 'open', matchedAmount: -120_00, openAmount: -30_00 });
      expect(matched['transaction'].links[0]).toMatchObject({ receiptId, invoice: null, entryStatus: 'draft' });
      expect((await run(orgs.main, 'receipt.get', { id: receiptId }))['journalEntryId']).toBe(matched['entry'].id);
      const found = await searchText(orgs.main, matched['entry'].id);
      expect(found?.text).toContain('Papier Müller\nER-1');
      expect([...(found?.amounts ?? [])].sort((a, b) => a - b)).toEqual([120_00, 150_00]);
      const bare = await searchText(orgs.main, matched['entry'].id, { receipts: false, invoices: false, bank: false });
      expect(bare?.text).not.toContain('Papier Müller');
      expect(bare?.amounts).toEqual([]);
      const fee = await run(orgs.main, 'bank_transaction.book', { id, booking: { kind: 'category', lines: [{ accountId: fees, taxCodeKey: 'AT:vat.standard', net: 25_00, tax: 5_00 }] } });
      expect(fee['transaction']).toMatchObject({ state: 'drafted', openAmount: 0 });
      expect(fee['transaction'].links).toHaveLength(2);
    });

    it('suggest_for_receipt finds the movement over all active bank accounts, then match books it with a supply date', async () => {
      const captured = await run(orgs.main, 'receipt.capture', { fileName: 'scan.pdf', contentBase64: encodeBase64(samplePdf('db-bank-suggest')) });
      const receiptId = captured['receipt'].id as string;
      const fees = (await rows(`SELECT id FROM account WHERE organization_id = $1 AND template_key = 'AT:ea.bank_fees'`, [orgs.main.id]))[0]?.id as string;
      await run(orgs.main, 'receipt.update', { id: receiptId, supplierName: 'Büro Bedarf', documentNumber: 'DB-SUG-7', issueDate: '2026-05-03', currency: 'EUR', netTotal: 70_00, taxTotal: 14_00, grossTotal: 84_00, lines: [{ description: 'Papier', accountId: fees, taxCodeKey: 'AT:vat.standard', net: 70_00, tax: 14_00 }] });
      await run(orgs.main, 'receipt.mark_ready', { id: receiptId });
      await importRows(orgs.main, banks.main.id, [{ date: '2026-05-10', amount: -84_00, name: 'Anderswo' }]);
      const [hit] = await importRows(orgs.main, banks.second.id, [{ date: '2026-05-11', amount: -84_00, name: 'Büro Bedarf', text: 'DB-SUG-7' }]);
      const id = (hit as { id: string }).id;
      const out = await run(orgs.main, 'bank_transaction.suggest_for_receipt', { receiptId });
      expect(out['suggestions'].map((s: { transaction: { id: string }; step: number; strong: boolean }) => [s.transaction.id, s.step, s.strong])).toEqual([
        [id, 1, true],
        [expect.any(String), 5, false],
      ]);
      expect(out['accounts'].map((a: { bankAccountId: string }) => a.bankAccountId).sort()).toEqual([banks.main.id, banks.second.id].sort());
      expect(out['cut']).toBe(false);
      // another organization does not see the receipt
      expect(await refused(orgs.other, 'bank_transaction.suggest_for_receipt', { receiptId })).toMatchObject({ code: 'unknown_receipt' });
      const matched = await run(orgs.main, 'bank_transaction.match', { id, target: { receiptId, supplyDate: '2026-05-04' } });
      expect(matched['transaction']).toMatchObject({ state: 'drafted', openAmount: 0 });
      expect((await run(orgs.main, 'bank_transaction.suggest_for_receipt', { receiptId }))['suggestions']).toEqual([]);
    });

    it('refuses to ignore a transaction with links and to discard a statement with any link; unmatch frees both', async () => {
      const [tx] = await importRows(orgs.main, banks.main.id, [{ date: '2026-05-15', amount: -40_00 }]);
      const id = (tx as { id: string }).id;
      const booked = await run(orgs.main, 'bank_transaction.book', { id, booking: { kind: 'private' } });
      expect(await refused(orgs.main, 'bank_transaction.ignore', { id, reason: 'x' })).toMatchObject({ code: 'transaction_linked' });
      const statementId = (await view(orgs.main, id))['statementId'] as string;
      expect(await refused(orgs.main, 'bank_statement.discard', { id: statementId })).toMatchObject({ code: 'statement_in_use' });
      await run(orgs.main, 'bank_transaction.unmatch', { id, entryId: booked['entry'].id });
      expect((await run(orgs.main, 'bank_statement.discard', { id: statementId }))['deletedTransactions']).toBe(1);
    });

    it('a payment to the tax office splits into a VAT line and a private line, and the draft can be discarded', async () => {
      const [tx] = await importRows(orgs.main, banks.main.id, [{ date: '2026-05-18', amount: -250_00 }]);
      const id = (tx as { id: string }).id;
      const booked = await run(orgs.main, 'bank_transaction.book', { id, booking: { kind: 'tax_office', vatAmount: 100_00 } });
      expect(booked['entry'].lines.map((l: { amount: number }) => l.amount)).toEqual([-250_00, 100_00, 150_00]);
      expect(await view(orgs.main, id)).toMatchObject({ state: 'drafted' });
      await run(orgs.main, 'journal.draft.discard', { id: booked['entry'].id });
      expect(await view(orgs.main, id)).toMatchObject({ state: 'open', links: [] });
    });

    it('a payment in parts keeps the purpose of the private lines through posting and reversal, creates the surcharge category on first use, and the column accepts known values only', async () => {
      const [tx] = await importRows(orgs.main, banks.main.id, [{ date: '2026-05-19', amount: -480_00 }]);
      const id = (tx as { id: string }).id;
      const booked = await run(orgs.main, 'bank_transaction.book', {
        id,
        booking: { kind: 'tax_office', parts: [{ part: 'vat', amount: 100_00 }, { part: 'vat_charges', amount: 80_00 }, { part: 'income_tax', amount: 250_00 }, { part: 'income_tax_charges', amount: 50_00 }] },
      });
      const entryId = booked['entry'].id as string;
      const stored = () =>
        rows(
          `SELECT a.template_key, a.system_role, l.amount::int AS amount, l.purpose FROM journal_line l JOIN account a ON a.id = l.account_id AND a.organization_id = l.organization_id
           WHERE l.organization_id = $1 AND l.entry_id = $2 ORDER BY l.position`,
          [orgs.main.id, entryId],
        );
      expect(await stored()).toEqual([
        { template_key: expect.any(String), system_role: 'bank', amount: -480_00, purpose: null },
        { template_key: expect.any(String), system_role: 'vat_payable', amount: 100_00, purpose: null },
        { template_key: 'AT:ea.tax_office_charges', system_role: null, amount: 80_00, purpose: null },
        { template_key: expect.any(String), system_role: 'private', amount: 250_00, purpose: 'income_tax' },
        { template_key: expect.any(String), system_role: 'private', amount: 50_00, purpose: 'income_tax_charges' },
      ]);
      expect((await run(orgs.main, 'journal.get', { id: entryId }))['lines'].map((l: { purpose?: string }) => l.purpose)).toEqual([undefined, undefined, undefined, 'income_tax', 'income_tax_charges']);
      await run(orgs.main, 'journal.post', { id: entryId });
      const reversal = await run(orgs.main, 'journal.reverse', { id: entryId });
      expect((await run(orgs.main, 'journal.get', { id: reversal['id'] }))['lines'].map((l: { purpose?: string }) => l.purpose)).toEqual([undefined, undefined, undefined, 'income_tax', 'income_tax_charges']);

      const draft = await draftEntry(orgs.main, [{ accountId: await privateAccount(orgs.main), amount: 1_00 }, { accountId: banks.main.ledgerAccountId, amount: -1_00 }]);
      await expect(rows(`UPDATE journal_line SET purpose = 'gift' WHERE organization_id = $1 AND entry_id = $2 AND amount > 0`, [orgs.main.id, draft])).rejects.toThrow(/journal_line_purpose_known/);
      await rows(`UPDATE journal_line SET purpose = 'income_tax' WHERE organization_id = $1 AND entry_id = $2 AND amount > 0`, [orgs.main.id, draft]);
    });

    it('creates the surcharge category on first use in an organization whose chart predates it', async () => {
      const created = await createOrganization(t.db, { name: 'late', country: 'AT', baseCurrency: 'EUR', ownerEmail: 'late@example.test', ownerName: 'late' });
      const late: Org = { id: created.organizationId, user: created.ownerUserId };
      const template = austria.chart.template('AT:standard', '2026-03-15').filter((account) => account.key !== 'AT:ea.tax_office_charges');
      await run(late, 'chart.install_template', { locale: 'de-AT', accounts: template, systemAccounts: austria.chart.systemAccounts('AT:standard') });
      await run(late, 'tax_profile.set', { validFrom: '2026-01-01', vatScheme: 'AT:standard', vatBasis: 'cash', vatFilingFrequency: 'monthly', profitVatTreatment: 'net' });
      await run(late, 'organization_profile.set', PROFILE);
      const bank = (await run(late, 'bank_account.create', { name: 'Girokonto', startDate: '2026-01-01' }))['bankAccount'];
      const [tx] = await importRows(late, bank.id, [{ date: '2026-05-19', amount: -20_00 }]);
      const none = `SELECT count(*)::int AS n FROM account WHERE organization_id = $1 AND template_key = 'AT:ea.tax_office_charges'`;
      expect(await rows(none, [late.id])).toEqual([{ n: 0 }]);
      await run(late, 'bank_transaction.book', { id: (tx as { id: string }).id, booking: { kind: 'tax_office', parts: [{ part: 'vat_charges', amount: 20_00 }] } });
      expect(await rows(`SELECT kind, active, default_tax_code FROM account WHERE organization_id = $1 AND template_key = 'AT:ea.tax_office_charges'`, [late.id])).toEqual([{ kind: 'expense', active: true, default_tax_code: 'AT:vat.input.none' }]);
    });

    it('a transfer between two bank accounts links both transactions to the one entry', async () => {
      const [out] = await importRows(orgs.main, banks.main.id, [{ date: '2026-05-16', amount: -300_00 }]);
      const [arrives] = await importRows(orgs.main, banks.second.id, [{ date: '2026-05-17', amount: 300_00 }]);
      const done = await run(orgs.main, 'bank_transaction.book', { id: (out as { id: string }).id, booking: { kind: 'transfer', to: { transactionId: (arrives as { id: string }).id } } });
      expect(done['otherTransaction']).toMatchObject({ state: 'drafted', matchedAmount: 300_00 });
      expect(await rows(`SELECT count(*)::int AS n FROM bank_match WHERE organization_id = $1 AND journal_entry_id = $2`, [orgs.main.id, done['entry'].id])).toEqual([{ n: 2 }]);
      await run(orgs.main, 'journal.draft.discard', { id: done['entry'].id });
      expect(await view(orgs.main, (out as { id: string }).id)).toMatchObject({ state: 'open', links: [] });
      expect(await view(orgs.main, (arrives as { id: string }).id)).toMatchObject({ state: 'open', links: [] });
    });
  });

  describe('the guards of bank_match', () => {
    it('refuses the wrong direction, more than the transaction, more than the entry moves, and an entry that moves nothing on the bank account', async () => {
      const privateId = await privateAccount(orgs.main);
      const [c, d, o] = (await importRows(orgs.main, banks.main.id, [
        { date: '2026-05-20', amount: 100_00 },
        { date: '2026-05-20', amount: -100_00 },
        { date: '2026-05-20', amount: 100_00 },
      ])) as unknown as [{ id: string }, { id: string }, { id: string }];
      const entry = await draftEntry(orgs.main, [{ accountId: banks.main.ledgerAccountId, amount: 100_00 }, { accountId: privateId, amount: -100_00 }]);

      await expect(link(orgs.main, d.id, entry, -100_00)).rejects.toThrow(/marie:bank_match_over_entry/);
      await expect(link(orgs.main, c.id, entry, -100_00)).rejects.toThrow(/marie:bank_match_sign/);
      await expect(link(orgs.main, c.id, entry, 0)).rejects.toThrow(/marie:bank_match_sign|violates check constraint/);
      await expect(link(orgs.main, c.id, entry, 150_00)).rejects.toThrow(/marie:bank_match_over_transaction/);
      // 60 + 60 on an entry that moves 100: the second link exceeds the entry
      await link(orgs.main, c.id, entry, 60_00);
      await expect(link(orgs.main, o.id, entry, 60_00)).rejects.toThrow(/marie:bank_match_over_entry/);
      await link(orgs.main, o.id, entry, 40_00);
      // the same pair twice (an entry with room left, so that the sums do not speak first)
      const roomy = await draftEntry(orgs.main, [{ accountId: banks.main.ledgerAccountId, amount: 100_00 }, { accountId: privateId, amount: -100_00 }]);
      const o2 = (await importRows(orgs.main, banks.main.id, [{ date: '2026-05-20', amount: 100_00 }]))[0] as { id: string };
      await link(orgs.main, o2.id, roomy, 30_00);
      await expect(link(orgs.main, o2.id, roomy, 10_00)).rejects.toThrow(/bank_match_unique/);
      // an entry that moves nothing on this bank account's ledger account
      const unrelated = await draftEntry(orgs.main, [{ accountId: privateId, amount: 10_00 }, { accountId: banks.second.ledgerAccountId, amount: -10_00 }]);
      await expect(link(orgs.main, c.id, unrelated, 10_00)).rejects.toThrow(/marie:bank_match_over_entry/);
      // the transaction's own limit counts only what counts: 60 linked, 40 more fit, 41 do not
      const second = await draftEntry(orgs.main, [{ accountId: banks.main.ledgerAccountId, amount: 80_00 }, { accountId: privateId, amount: -80_00 }]);
      await expect(link(orgs.main, c.id, second, 41_00)).rejects.toThrow(/marie:bank_match_over_transaction/);
      await link(orgs.main, c.id, second, 40_00);
      expect(await view(orgs.main, c.id)).toMatchObject({ state: 'drafted', matchedAmount: 100_00 });
    });

    it('a link never changes; it is deleted by hand (unmatch) or with its discarded draft, and a posted entry keeps its links for good', async () => {
      const privateId = await privateAccount(orgs.main);
      const [tx] = await importRows(orgs.main, banks.main.id, [{ date: '2026-05-21', amount: -50_00 }]);
      const id = (tx as { id: string }).id;
      const entry = await draftEntry(orgs.main, [{ accountId: banks.main.ledgerAccountId, amount: -50_00 }, { accountId: privateId, amount: 50_00 }]);
      await link(orgs.main, id, entry, -50_00);
      // the application role has no UPDATE on the table at all; the trigger holds against everyone else
      await expect(asApp(orgs.main, (c) => c.query('UPDATE bank_match SET amount = -10 WHERE transaction_id = $1', [id]))).rejects.toThrow(/permission denied/);
      await expect(t.admin.query('UPDATE bank_match SET amount = -10 WHERE transaction_id = $1', [id])).rejects.toThrow(/marie:bank_match_immutable/);
      await expect(t.admin.query('UPDATE bank_match SET journal_entry_id = journal_entry_id WHERE transaction_id = $1', [id])).rejects.toThrow(/marie:bank_match_immutable/);
      // the draft is discarded: the link goes with it
      await asApp(orgs.main, (c) => c.query('DELETE FROM journal_entry WHERE id = $1', [entry]));
      expect(await rows('SELECT count(*)::int AS n FROM bank_match WHERE transaction_id = $1', [id])).toEqual([{ n: 0 }]);
      // a posted entry cannot be deleted, so its links stay
      const posted = await draftEntry(orgs.main, [{ accountId: banks.main.ledgerAccountId, amount: -50_00 }, { accountId: privateId, amount: 50_00 }]);
      await link(orgs.main, id, posted, -50_00);
      await run(orgs.main, 'journal.post', { id: posted });
      await expect(asApp(orgs.main, (c) => c.query('DELETE FROM journal_entry WHERE id = $1', [posted]))).rejects.toThrow(/marie:journal_immutable/);
      // unmatch is a plain delete of the link
      expect((await asApp(orgs.main, (c) => c.query('DELETE FROM bank_match WHERE transaction_id = $1 AND journal_entry_id = $2', [id, posted]))).rowCount).toBe(1);
      expect(await view(orgs.main, id)).toMatchObject({ state: 'open' });
    });

    it('a reversed entry does not count and takes no new link; a reversal entry is not linked; a transaction with counted links is not ignored', async () => {
      const privateId = await privateAccount(orgs.main);
      const [a, b] = (await importRows(orgs.main, banks.main.id, [
        { date: '2026-05-22', amount: -70_00 },
        { date: '2026-05-22', amount: -70_00 },
      ])) as unknown as [{ id: string }, { id: string }];
      const lines = [{ accountId: banks.main.ledgerAccountId, amount: -70_00 }, { accountId: privateId, amount: 70_00 }];
      const entry = await draftEntry(orgs.main, lines);
      await link(orgs.main, a.id, entry, -70_00);
      await run(orgs.main, 'journal.post', { id: entry });
      // posted and counted: the transaction cannot be set aside
      await expect(asApp(orgs.main, (c) => c.query(`UPDATE bank_transaction SET ignored_reason = 'x', ignored_at = now(), ignored_by_actor_type = 'user', ignored_by_actor_id = 'u' WHERE id = $1`, [a.id]))).rejects.toThrow(/marie:bank_transaction_linked/);
      const reversal = await run(orgs.main, 'journal.reverse', { id: entry });
      expect(await view(orgs.main, a.id)).toMatchObject({ state: 'open', matchedAmount: 0 });
      // the link to the reversed entry stays, uncounted: the transaction can be set aside now, and nothing new links to the entry
      await expect(link(orgs.main, b.id, entry, -70_00)).rejects.toThrow(/marie:bank_match_entry_not_counting/);
      await expect(link(orgs.main, b.id, reversal['id'], 70_00)).rejects.toThrow(/marie:bank_match_(entry_not_counting|sign)/);
      await expect(link(orgs.main, b.id, reversal['id'], -70_00)).rejects.toThrow(/marie:bank_match_(entry_not_counting|over_entry)/);
      await run(orgs.main, 'bank_transaction.ignore', { id: a.id, reason: 'x' });
      // an ignored transaction takes no link
      await expect(link(orgs.main, a.id, entry, -70_00)).rejects.toThrow(/marie:bank_match_/);
      const fresh = await draftEntry(orgs.main, lines);
      await expect(link(orgs.main, a.id, fresh, -70_00)).rejects.toThrow(/marie:bank_match_ignored/);
      // and the freed amount of b can be taken by another entry
      await link(orgs.main, b.id, fresh, -70_00);
      expect(await view(orgs.main, b.id)).toMatchObject({ state: 'drafted' });
    });

    it('rejects editing or deleting journal lines of a linked draft entry when bank_match invariants break', async () => {
      const privateId = await privateAccount(orgs.main);
      const [tx] = (await importRows(orgs.main, banks.main.id, [{ date: '2026-05-24', amount: -80_00 }])) as unknown as [{ id: string }];
      const entry = await draftEntry(orgs.main, [
        { accountId: banks.main.ledgerAccountId, amount: -80_00 },
        { accountId: privateId, amount: 80_00 },
      ]);
      await link(orgs.main, tx.id, entry, -80_00);

      // Reducing the bank ledger line on the draft below the linked amount fails at commit.
      await expect(
        asApp(orgs.main, async (c) => {
          await c.query('BEGIN');
          try {
            await c.query(`UPDATE journal_line SET amount = -4000 WHERE entry_id = $1 AND account_id = $2`, [entry, banks.main.ledgerAccountId]);
            await c.query(`UPDATE journal_line SET amount = 4000 WHERE entry_id = $1 AND account_id = $2`, [entry, privateId]);
            await c.query('COMMIT');
          } catch (error) {
            await c.query('ROLLBACK').catch(() => undefined);
            throw error;
          }
        }),
      ).rejects.toThrow(/marie:bank_match_over_entry/);

      // Discarding the draft entry still deletes bank_match cleanly via BEFORE DELETE trigger.
      await run(orgs.main, 'journal.draft.discard', { id: entry });
      expect(await view(orgs.main, tx.id)).toMatchObject({ state: 'open', matchedAmount: 0 });
    });
  });

  describe('entries that a transaction can be linked to (bank_transaction.suggest_entries)', () => {
    type Found = { entryId: string; sequenceNo: number | null; status: string; documents: Array<{ kind: string; id: string; number: string | null; name: string | null }>; moved: number; free: number; linkAmount: number; step: number | null; strong: boolean };
    const suggest = async (org: Org, id: string, extra: Record<string, unknown> = {}) => (await run(org, 'bank_transaction.suggest_entries', { id, ...extra }))['entries'] as Found[];
    const manualEntry = async (org: Org, bank: { ledgerAccountId: string }, amount: number, description: string, entryDate: string) => {
      const expense = (await rows(`SELECT id FROM account WHERE organization_id = $1 AND template_key = 'AT:ea.bank_fees'`, [org.id]))[0]?.id as string;
      return (
        await run(org, 'journal.draft.create', {
          entryDate,
          description,
          lines: [
            { accountId: bank.ledgerAccountId, amount, currency: 'EUR' },
            { accountId: expense, amount: -amount, currency: 'EUR' },
          ],
        })
      )['id'] as string;
    };

    it('finds a receipt booked early, an invoice payment recorded by hand and a manual entry, with their documents', async () => {
      const captured = await run(orgs.main, 'receipt.capture', { fileName: 'scan.pdf', contentBase64: encodeBase64(samplePdf('db-entries-1')) });
      const receiptId = captured['receipt'].id as string;
      const expense = (await rows(`SELECT id FROM account WHERE organization_id = $1 AND template_key = 'AT:ea.bank_fees'`, [orgs.main.id]))[0]?.id as string;
      await run(orgs.main, 'receipt.update', {
        id: receiptId,
        kind: 'invoice',
        supplierName: 'Papier Müller GmbH',
        documentNumber: 'ER-DB-4711',
        issueDate: '2026-06-03',
        currency: 'EUR',
        netTotal: 100_00,
        taxTotal: 20_00,
        grossTotal: 120_00,
        paymentHints: { reference: 'REF-DB-99' },
        lines: [{ description: 'Papier', accountId: expense, taxCodeKey: 'AT:vat.standard', net: 100_00, tax: 20_00 }],
      });
      await run(orgs.main, 'receipt.mark_ready', { id: receiptId });
      const early = await run(orgs.main, 'receipt.book', { id: receiptId, paymentDate: '2026-06-12', paymentAccount: 'bank', bankAccountId: banks.main.id });
      const [debit] = await importRows(orgs.main, banks.main.id, [{ date: '2026-06-13', amount: -120_00, name: 'Papier Müller GmbH', text: 'Zahlung ER-DB-4711' }]);
      const found = await suggest(orgs.main, (debit as { id: string }).id);
      expect(found).toEqual([
        expect.objectContaining({
          entryId: early['entry'].id,
          sequenceNo: null,
          status: 'draft',
          documents: [{ kind: 'receipt', id: receiptId, number: 'ER-DB-4711', name: 'Papier Müller GmbH' }],
          moved: -120_00,
          free: -120_00,
          linkAmount: -120_00,
          step: 1,
          strong: true,
        }),
      ]);
      // the payment reference of the receipt hint is a number too (step 2: the amount differs), and a word of the party finds it far away in time
      const [far] = await importRows(orgs.main, banks.main.id, [{ date: '2026-12-30', amount: -5_00, text: 'REF-DB-99' }]);
      expect((await suggest(orgs.main, (far as { id: string }).id)).map((entry) => entry.entryId)).toEqual([]);
      expect((await suggest(orgs.main, (far as { id: string }).id, { text: 'muller' })).map((entry) => [entry.entryId, entry.step])).toEqual([[early['entry'].id, 2]]);
      expect((await suggest(orgs.main, (far as { id: string }).id, { text: 'REF-DB-99 120,00' })).map((entry) => entry.entryId)).toEqual([early['entry'].id]);

      // without receipts:read the documents of a receipt are not read at all: no field, no step 1, no hit of the payment reference or the number (H-6 decision)
      const as = async (scopes: string[], id: string, extra: Record<string, unknown> = {}) => {
        const result = await executor.execute('bank_transaction.suggest_entries', { id, ...extra }, { ...ctx(orgs.main), actor: { type: 'user', id: orgs.main.user, scopes: new Set(scopes) } });
        if (result.status !== 'executed') throw new Error(JSON.stringify(result));
        return (result.output as { entries: Found[] }).entries;
      };
      const farId = (far as { id: string }).id;
      const debitId = (debit as { id: string }).id;
      // (the number and the name are in the description of the entry too, which every reader of the ledger sees; the payment reference is on the receipt only)
      expect((await as(['bank:read', 'ledger:read', 'invoices:read'], farId, { text: 'REF-DB-99' })).map((entry) => entry.entryId)).toEqual([]);
      expect((await as(['bank:read', 'ledger:read', 'receipts:read'], farId, { text: 'REF-DB-99' })).map((entry) => entry.entryId)).toEqual([early['entry'].id]);
      const hidden = await as(['bank:read', 'ledger:read', 'invoices:read'], debitId);
      expect(hidden).toEqual([expect.objectContaining({ entryId: early['entry'].id, documents: [] })]);
      expect(hidden[0]?.step).not.toBe(1);
      expect(JSON.stringify((hidden[0] as { reasons?: unknown } | undefined)?.reasons)).not.toMatch(/number_in_remittance|number_differs/);
      expect((await as(['bank:read', 'ledger:read', 'receipts:read'], debitId))[0]).toMatchObject({ step: 1, documents: [{ kind: 'receipt', number: 'ER-DB-4711' }] });

      // an invoice payment recorded by hand, posted: it has its sequence number
      const contact = (await run(orgs.main, 'contact.create', { name: 'Hand Kunde GmbH', addressLine1: 'Musterstraße 12', postalCode: '1010', city: 'Wien', country: 'AT', vatId: 'ATU87654321' }))['contact'].id;
      const invoice = await issued(orgs.main, contact, 700_00);
      const paid = await run(orgs.main, 'invoice.record_payment', { id: invoice['id'], paymentDate: '2026-06-15', amount: 840_00, account: 'bank', bankAccountId: banks.main.id });
      await run(orgs.main, 'journal.post', { id: paid['entry'].id });
      const [credit] = await importRows(orgs.main, banks.main.id, [{ date: '2026-06-16', amount: 840_00, name: 'Hand Kunde GmbH', text: 'Danke' }]);
      const hand = await suggest(orgs.main, (credit as { id: string }).id);
      expect(hand).toEqual([expect.objectContaining({ entryId: paid['entry'].id, status: 'posted', documents: [{ kind: 'invoice', id: invoice['id'], number: invoice['number'], name: 'Hand Kunde GmbH' }], step: 4, strong: true })]);
      expect(hand[0]?.sequenceNo).toEqual(expect.any(Number));

      // a manual entry: found by its amount, never strong
      const manual = await manualEntry(orgs.main, banks.main, -33_00, 'Kontoführung Juni', '2026-06-14');
      const [fee] = await importRows(orgs.main, banks.main.id, [{ date: '2026-06-30', amount: -33_00, text: 'Entgelt' }]);
      expect(await suggest(orgs.main, (fee as { id: string }).id)).toEqual([expect.objectContaining({ entryId: manual, step: 5, strong: false, documents: [] })]);
    });

    it('refuses to link an opening entry: the command and the trigger', async () => {
      const [tx] = await importRows(orgs.main, banks.main.id, [{ date: '2026-07-10', amount: 56_00, text: 'Eröffnungsbetrag' }]);
      const id = (tx as { id: string }).id;
      const opening = await manualEntry(orgs.main, banks.main, 56_00, 'Eröffnung zwei', '2026-07-09');
      await t.admin.query(`UPDATE journal_entry SET source_type = 'opening' WHERE id = $1`, [opening]);
      expect(await refused(orgs.main, 'bank_transaction.match', { id, target: { entryId: opening } })).toMatchObject({ code: 'entry_not_linkable' });
      await expect(
        t.admin.query(`INSERT INTO bank_match (organization_id, transaction_id, journal_entry_id, amount) VALUES ($1, $2, $3, 5600)`, [orgs.main.id, id, opening]),
      ).rejects.toThrow(/bank_match_entry_not_counting/);
    });

    it('leaves out an entry of another bank account, a reversed one, a reversal, an opening entry and what is linked to this transaction; a partial link gives the free part', async () => {
      const [tx] = await importRows(orgs.main, banks.main.id, [{ date: '2026-07-10', amount: 55_00, text: 'Bareinzahlung' }]);
      const id = (tx as { id: string }).id;
      const mine = await manualEntry(orgs.main, banks.main, 55_00, 'Meins', '2026-07-09');
      await manualEntry(orgs.main, banks.second, 55_00, 'Anderes Konto', '2026-07-09');
      const reversed = await manualEntry(orgs.main, banks.main, 55_00, 'Storniert', '2026-07-09');
      await run(orgs.main, 'journal.post', { id: reversed });
      const reversal = await run(orgs.main, 'journal.reverse', { id: reversed });
      const opening = await manualEntry(orgs.main, banks.main, 55_00, 'Eröffnung', '2026-07-09');
      await t.admin.query(`UPDATE journal_entry SET source_type = 'opening' WHERE id = $1`, [opening]);
      const found = await suggest(orgs.main, id);
      expect(found.map((entry) => entry.entryId)).toEqual([mine]);
      expect(found.map((entry) => entry.entryId)).not.toContain(reversal['id']);
      expect((await suggest(orgs.main, id, { text: 'Storniert' }))).toEqual([]);
      expect((await suggest(orgs.main, id, { text: 'Eröffnung' }))).toEqual([]);
      expect((await suggest(orgs.main, id, { text: 'Anderes' }))).toEqual([]);

      await run(orgs.main, 'bank_transaction.match', { id, target: { entryId: mine, amount: 20_00 } });
      expect(await suggest(orgs.main, id, { text: 'Meins' })).toEqual([]);
      const [next] = await importRows(orgs.main, banks.main.id, [{ date: '2026-07-11', amount: 35_00, text: 'Rest' }]);
      expect(await suggest(orgs.main, (next as { id: string }).id)).toEqual([expect.objectContaining({ entryId: mine, moved: 55_00, free: 35_00, linkAmount: 35_00, step: 5 })]);
      await run(orgs.main, 'bank_transaction.match', { id: (next as { id: string }).id, target: { entryId: mine } });
      const [later] = await importRows(orgs.main, banks.main.id, [{ date: '2026-07-12', amount: 35_00, text: 'Zu viel' }]);
      expect(await suggest(orgs.main, (later as { id: string }).id, { text: 'Meins' })).toEqual([]);
    });

    it('does not see the entries of another organization, and the other one does not see this transaction', async () => {
      const [tx] = await importRows(orgs.main, banks.main.id, [{ date: '2026-08-10', amount: -61_00, text: 'Gebühr' }]);
      const foreign = await manualEntry(orgs.other, banks.other, -61_00, 'Fremde Gebühr', '2026-08-09');
      const ownEntry = await manualEntry(orgs.main, banks.main, -61_00, 'Eigene Gebühr', '2026-08-09');
      expect((await suggest(orgs.main, (tx as { id: string }).id)).map((entry) => entry.entryId)).toEqual([ownEntry]);
      expect((await suggest(orgs.main, (tx as { id: string }).id, { text: 'Fremde' }))).toEqual([]);
      expect(await refused(orgs.other, 'bank_transaction.suggest_entries', { id: (tx as { id: string }).id })).toMatchObject({ code: 'unknown_transaction' });
      const [otherTx] = await importRows(orgs.other, banks.other.id, [{ date: '2026-08-10', amount: -61_00, text: 'Gebühr' }]);
      expect((await suggest(orgs.other, (otherTx as { id: string }).id)).map((entry) => entry.entryId)).toEqual([foreign]);
    });
  });

  describe('tenant isolation', () => {
    it('one organization sees nothing of the links of another and cannot link across', async () => {
      const privateId = await privateAccount(orgs.main);
      const [tx] = await importRows(orgs.main, banks.main.id, [{ date: '2026-05-25', amount: 25_00 }]);
      const entry = await draftEntry(orgs.main, [{ accountId: banks.main.ledgerAccountId, amount: 25_00 }, { accountId: privateId, amount: -25_00 }]);
      await link(orgs.main, (tx as { id: string }).id, entry, 25_00);
      expect((await asApp(orgs.other, (c) => c.query('SELECT count(*)::int AS n FROM bank_match'))).rows).toEqual([{ n: 0 }]);
      expect((await asApp(orgs.main, (c) => c.query('SELECT count(*)::int AS n FROM bank_match'))).rows[0].n).toBeGreaterThan(0);
      // the tenant policy refuses a row for another organization, and the composite keys refuse a transaction of another one
      await expect(asApp(orgs.other, (c) => c.query('INSERT INTO bank_match (organization_id, transaction_id, journal_entry_id, amount) VALUES ($1, $2, $3, 25)', [orgs.main.id, (tx as { id: string }).id, entry]))).rejects.toThrow(/row-level security|marie:bank_match_invalid/);
      await expect(link(orgs.other, (tx as { id: string }).id, entry, 25_00)).rejects.toThrow(/marie:bank_match_invalid|foreign key|violates/);
      // the commands of the other organization do not find the transaction
      expect(await refused(orgs.other, 'bank_transaction.match', { id: (tx as { id: string }).id, target: { entryId: entry } })).toMatchObject({ code: 'unknown_transaction' });
      expect((await asApp(orgs.other, (c) => c.query('DELETE FROM bank_match'))).rowCount).toBe(0);
    });
  });
});
