/**
 * The aggregates behind overview.get on PostgreSQL (a throw-away database): the sums per account of posted entries
 * (accountMovements), the count of drafts, the receipts per status, the open and overdue invoices, and the bank coverage, each
 * scoped to its own organization. The same scenario on in-memory stores is in overview.test.ts. Needs MARIE_TEST_DATABASE_URL
 * (pnpm test:db); skipped otherwise.
 */
import { CommandExecutor, type Actor, type CommandContext } from '@marie/core';
import { PgUnitOfWork, createOrganization } from '@marie/db';
import { createTestDatabase, databaseTestsEnabled, type TestDatabase } from '@marie/db/testing';
import { FILE_STORE, InMemoryFileStore, encodeBase64 } from '@marie/files';
import { samplePdf } from '@marie/files/testing';
import { austria } from '@marie/country-at';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createCommandRegistry } from './commands.js';

type Org = { id: string; user: string };

const PROFILE = { legalName: 'Muster Fotografie e.U.', addressLine1: 'Beispielgasse 1', postalCode: '5020', city: 'Salzburg', country: 'AT', vatId: 'ATU12345678', taxNumber: '91 123/4567', email: 'office@muster.example', iban: 'AT611904300234573201', bic: 'BKAUATWW', defaultPaymentDays: 14 };

const ntry = (ref: string, amount: number, date: string): string => {
  const credit = amount > 0;
  const party = credit ? 'Dbtr' : 'Cdtr';
  const text = `${Math.floor(Math.abs(amount) / 100)}.${String(Math.abs(amount) % 100).padStart(2, '0')}`;
  return (
    `<Ntry><AcctSvcrRef>${ref}</AcctSvcrRef><Amt Ccy="EUR">${text}</Amt><CdtDbtInd>${credit ? 'CRDT' : 'DBIT'}</CdtDbtInd><Sts>BOOK</Sts><BookgDt><Dt>${date}</Dt></BookgDt><ValDt><Dt>${date}</Dt></ValDt>` +
    `<NtryDtls><TxDtls><RltdPties><${party}><Nm>Gegenpartei</Nm></${party}></RltdPties><RmtInf><Ustrd>Zahlung</Ustrd></RmtInf></TxDtls></NtryDtls></Ntry>`
  );
};
const camt = (rows: Array<[string, number, string]>): string => {
  const closing = rows.reduce((sum, row) => sum + row[1], 0);
  const text = `${Math.floor(Math.abs(closing) / 100)}.${String(Math.abs(closing) % 100).padStart(2, '0')}`;
  return (
    `<?xml version="1.0" encoding="UTF-8"?><Document xmlns="urn:iso:std:iso:20022:tech:xsd:camt.053.001.02"><BkToCstmrStmt><GrpHdr><MsgId>M1</MsgId><CreDtTm>2026-07-01T00:00:00</CreDtTm></GrpHdr>` +
    `<Stmt><Id>S1</Id><FrToDt><FrDtTm>2026-01-01T00:00:00</FrDtTm><ToDtTm>2026-12-31T23:59:59</ToDtTm></FrToDt><Acct><Id><IBAN>AT611904300234573201</IBAN></Id><Ccy>EUR</Ccy></Acct>` +
    `<Bal><Tp><CdOrPrtry><Cd>OPBD</Cd></CdOrPrtry></Tp><Amt Ccy="EUR">0.00</Amt><CdtDbtInd>CRDT</CdtDbtInd><Dt><Dt>2026-01-01</Dt></Dt></Bal>` +
    `<Bal><Tp><CdOrPrtry><Cd>CLBD</Cd></CdOrPrtry></Tp><Amt Ccy="EUR">${text}</Amt><CdtDbtInd>${closing >= 0 ? 'CRDT' : 'DBIT'}</CdtDbtInd><Dt><Dt>2026-12-31</Dt></Dt></Bal>${rows.map((row) => ntry(...row)).join('')}</Stmt></BkToCstmrStmt></Document>`
  );
};

describe.skipIf(!databaseTestsEnabled)('overview.get on PostgreSQL', () => {
  let t: TestDatabase;
  let executor: CommandExecutor;
  const orgs = {} as Record<'main' | 'other', Org>;
  const { registry } = createCommandRegistry();
  const scopes = new Set(registry.list().map((command) => command.scope));

  const ctx = (org: Org, actor: Actor = { type: 'user', id: org.user, scopes }): CommandContext => ({ actor, channel: 'api', organizationId: org.id, now: new Date('2026-05-20T10:00:00Z') });
  const run = async (org: Org, name: string, input: unknown, actor?: Actor) => {
    const result = await executor.execute(name, input, ctx(org, actor));
    if (result.status !== 'executed') throw new Error(`${name}: ${JSON.stringify(result)}`);
    return result.output as Record<string, any>;
  };
  const setupOrg = async (key: 'main' | 'other') => {
    const created = await createOrganization(t.db, { name: key, country: 'AT', baseCurrency: 'EUR', ownerEmail: `${key}@example.test`, ownerName: key });
    const org = { id: created.organizationId, user: created.ownerUserId };
    orgs[key] = org;
    await run(org, 'chart.install_template', { locale: 'de-AT', accounts: austria.chart.template('AT:standard', '2026-03-15'), systemAccounts: austria.chart.systemAccounts('AT:standard') });
    await run(org, 'tax_profile.set', { validFrom: '2026-01-01', vatScheme: 'AT:standard', vatBasis: 'cash', vatFilingFrequency: 'monthly', profitVatTreatment: 'net' });
    await run(org, 'organization_profile.set', PROFILE);
    const contact = (await run(org, 'contact.create', { name: 'Beispiel Handels GmbH', addressLine1: 'Musterstraße 12', postalCode: '1010', city: 'Wien', country: 'AT', vatId: 'ATU87654321' }))['contact'].id as string;
    return { org, contact };
  };
  const issued = async (org: Org, contactId: string, net: number, issueDate: string) => {
    const draft = await run(org, 'invoice.draft.create', { contactId, issueDate, serviceFrom: issueDate, serviceTo: issueDate, lines: [{ name: 'Fotoshooting', quantity: '1', unit: 'day', unitPrice: net }] });
    return run(org, 'invoice.issue', { id: draft['id'] });
  };
  const pay = async (org: Org, invoiceId: string, amount: number, paymentDate: string) => {
    const paid = await run(org, 'invoice.record_payment', { id: invoiceId, paymentDate, amount, account: 'bank' });
    await run(org, 'journal.post', { id: paid['entry'].id });
  };

  beforeAll(async () => {
    t = await createTestDatabase();
    executor = new CommandExecutor({ registry, unitOfWork: new PgUnitOfWork(t.db, [[FILE_STORE, new InMemoryFileStore()]]) });
    const main = await setupOrg('main');
    const other = await setupOrg('other');
    const { org, contact } = main;

    // Income, a posted and reversed expense, a draft, partly paid and overdue invoices.
    const first = await issued(org, contact, 1000_00, '2026-02-10');
    await pay(org, first['id'], 1200_00, '2026-03-05');
    const accounts = (await run(org, 'account.list', { activeOnly: false }))['accounts'] as Array<{ id: string; templateKey: string | null }>;
    const fees = accounts.find((account) => account.templateKey === 'AT:ea.bank_fees')?.id as string;
    const expense = (net: number, tax: number, paymentDate: string) =>
      run(org, 'booking.record_expense', { paymentDate, paymentAccount: 'bank', description: 'Papier', lines: [{ accountId: fees, taxCodeKey: 'AT:vat.standard', net, tax }] });
    await run(org, 'journal.post', { id: (await expense(100_00, 20_00, '2026-03-10'))['entry'].id });
    const wrong = await expense(50_00, 10_00, '2026-03-12');
    await run(org, 'journal.post', { id: wrong['entry'].id });
    await run(org, 'journal.reverse', { id: wrong['entry'].id });
    await expense(70_00, 14_00, '2026-03-20');
    const part = await issued(org, contact, 1000_00, '2026-04-01');
    await pay(org, part['id'], 300_00, '2026-04-20');
    await issued(org, contact, 500_00, '2026-04-01');
    await issued(org, contact, 200_00, '2026-05-15');

    // Receipts: two to review, one ready.
    const capture = async () => (await run(org, 'receipt.capture', { fileName: 'scan.pdf', contentBase64: encodeBase64(samplePdf(`r${Math.random()}`)) }))['receipt'].id as string;
    await capture();
    await capture();
    const ready = await capture();
    await run(org, 'receipt.update', { id: ready, kind: 'invoice', supplierName: 'Papier Müller GmbH', documentNumber: 'ER-1', issueDate: '2026-05-03', currency: 'EUR', netTotal: 100_00, taxTotal: 20_00, grossTotal: 120_00, lines: [{ description: 'Papier', accountId: fees, taxCodeKey: 'AT:vat.standard', net: 100_00, tax: 20_00 }] });
    await run(org, 'receipt.mark_ready', { id: ready });

    // Bank: two transactions, one booked as a fee (drafted).
    const bank = (await run(org, 'bank_account.create', { name: 'Girokonto', startDate: '2026-01-01' }))['bankAccount'] as { id: string };
    const uploaded = await run(org, 'bank_statement.upload', { fileName: 'statement.xml', contentBase64: encodeBase64(new TextEncoder().encode(camt([['R1', -50_00, '2026-05-02'], ['R2', -12_00, '2026-05-04']]))), bankAccountId: bank.id });
    await run(org, 'bank_statement.import', { id: uploaded['statement'].id });
    const listed = (await run(org, 'bank_transaction.list', { bankAccountId: bank.id, order: 'oldest' }))['transactions'] as Array<{ id: string; bankReference: string }>;
    await run(org, 'bank_transaction.book', { id: (listed.find((row) => row.bankReference === 'R2') as { id: string }).id, booking: { kind: 'category', lines: [{ accountId: fees, taxCodeKey: 'AT:vat.standard', net: 10_00, tax: 2_00 }] } });

    // Another organization with its own figures: none of them may show up in the main one.
    await pay(other.org, (await issued(other.org, other.contact, 4000_00, '2026-04-01'))['id'], 4800_00, '2026-04-02');
    await issued(other.org, other.contact, 777_00, '2026-04-01');
    await run(other.org, 'receipt.capture', { fileName: 'scan.pdf', contentBase64: encodeBase64(samplePdf('other')) });
  });
  afterAll(async () => {
    await t.drop();
  });

  it('sums, counts and invoices of the organization, and nothing of another one', async () => {
    const out = await run(orgs.main, 'overview.get', { on: '2026-05-20' });
    expect(out['profit']).toEqual({ income: 1250_00, expenses: 100_00, result: 1150_00, from: '2026-01-01', to: '2026-05-20', plannedDepreciation: 0, resultAfterPlanned: 1150_00, profitVatTreatment: 'net' });
    // 250 output VAT less 20 input VAT; the fee of 2 is still a draft.
    expect(out['vat']['position']).toBe(230_00);
    expect(out['invoices']).toEqual({ openCount: 3, openAmount: 900_00 + 600_00 + 240_00, overdueCount: 2, overdueAmount: 900_00 + 600_00, otherCurrencies: 0 });
    expect(out['todo']).toEqual({ receiptsToReview: 2, receiptsToBook: 1, bankOpen: 1, bankDrafted: 1, journalDrafts: 2, depreciationToPost: 0, yearToClose: null });
    const march = out['vat']['periods'].find((period: { period: { month: number } }) => period.period.month === 3);
    expect(march).toMatchObject({ state: 'figures', dueDate: '2026-05-15', overdue: true });
  });

  it('counts a ready receipt with a booking draft among the journal drafts, not as to book', async () => {
    const listed = (await run(orgs.main, 'receipt.list', { status: 'ready' }))['receipts'] as Array<{ id: string }>;
    const booked = await run(orgs.main, 'receipt.book', { id: listed[0]?.id, paymentDate: '2026-05-05', paymentAccount: 'bank' });
    expect((await run(orgs.main, 'overview.get', { on: '2026-05-20' }))['todo']).toMatchObject({ receiptsToBook: 0, journalDrafts: 3 });
    await run(orgs.main, 'journal.draft.discard', { id: booked['entry'].id });
  });

  it('leaves out what the scopes of the caller do not cover', async () => {
    const out = await run(orgs.main, 'overview.get', { on: '2026-05-20' }, { type: 'user', id: orgs.main.user, scopes: new Set(['ledger:read']) });
    expect(out['invoices']).toBeNull();
    expect(out['todo']).toEqual({ receiptsToReview: null, receiptsToBook: null, bankOpen: null, bankDrafted: null, journalDrafts: 2, depreciationToPost: 0, yearToClose: null });
  });
});
