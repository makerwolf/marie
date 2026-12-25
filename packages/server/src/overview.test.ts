/**
 * The overview command over in-memory stores with the real Austrian module: the profit of the year from posted entries only
 * (a reversal nets out, a draft does not count), the position at the tax office and the periods of the VAT return (one overdue),
 * open and overdue invoices, the counts of what waits, and the sections a caller without the scope does not get.
 * The SQL aggregates behind it are tested in packages/db (overview.db.test.ts).
 */
import type { NewBankTransaction } from '@marie/bank';
import type { Actor } from '@marie/core';
import { encodeBase64 } from '@marie/files';
import { samplePdf } from '@marie/files/testing';
import type { Account, BankAccount } from '@marie/ledger';
import { beforeEach, describe, expect, it } from 'vitest';
import { knowledgeEndsSoon } from './overview.js';
import { PROFILE, austria, run, setup, user, type Env } from './invoicing-setup.js';

const ledgerOnly: Actor = { type: 'user', id: 'u5', scopes: new Set(['ledger:read']) };

describe('overview.get (in memory, Austrian module)', () => {
  let env: Env;
  let main: BankAccount;
  const accounts: Record<string, Account> = {};
  let contactId: string;

  const post = (id: string) => run(env, 'journal.post', { id });
  const overview = (input: Record<string, unknown> = { on: '2026-05-20' }, actor: Actor = user) => run(env, 'overview.get', input, actor);

  async function issued(net: number, issueDate: string) {
    const draft = await run(env, 'invoice.draft.create', { contactId, issueDate, serviceFrom: issueDate, serviceTo: issueDate, lines: [{ name: 'Fotoshooting', quantity: '1', unit: 'day', unitPrice: net }] });
    return run(env, 'invoice.issue', { id: draft['id'] });
  }
  async function pay(invoiceId: string, amount: number, paymentDate: string) {
    const paid = await run(env, 'invoice.record_payment', { id: invoiceId, paymentDate, amount, account: 'bank' });
    await post(paid['entry'].id);
  }
  const expense = (net: number, tax: number, paymentDate: string) =>
    run(env, 'booking.record_expense', { paymentDate, paymentAccount: 'bank', description: 'Papier', lines: [{ accountId: (accounts['AT:ea.bank_fees'] as Account).id, taxCodeKey: 'AT:vat.standard', net, tax }] });

  async function seedTransactions(rows: Array<Partial<NewBankTransaction> & { amount: number; bookingDate: string }>) {
    const file = await env.statements.insertFile({ sha256: crypto.randomUUID(), size: 1, mimeType: 'text/csv', originalName: 'statement.csv', storageKey: crypto.randomUUID(), source: 'upload', retainUntil: '2036-12-31' });
    const statement = await env.statements.insertStatement({ bankAccountId: main.id, fileId: file.id, format: 'csv', periodFrom: null, periodTo: null, openingBalance: null, closingBalance: null });
    await env.statements.markImported(statement.id, { periodFrom: null, periodTo: null, openingBalance: null, closingBalance: null, entryCount: rows.length, addedCount: rows.length, duplicateCount: 0, skippedPending: 0, skippedBeforeSeam: 0, skippedAfterSeam: 0, warnings: [] });
    return env.statements.insertTransactions(
      rows.map((row) => ({ bankAccountId: main.id, statementId: statement.id, dedupeKey: crypto.randomUUID(), valueDate: null, currency: 'EUR', counterpartyName: null, counterpartyIban: null, remittance: null, endToEndId: null, bankReference: null, details: [], ...row })),
    );
  }

  beforeEach(async () => {
    env = setup();
    await run(env, 'chart.install_template', { locale: 'de-AT', accounts: austria.chart.template('AT:standard', '2026-03-15'), systemAccounts: austria.chart.systemAccounts('AT:standard') });
    for (const account of await env.ledger.listAccounts({ activeOnly: false })) accounts[account.templateKey ?? account.key] = account;
    await run(env, 'tax_profile.set', { validFrom: '2026-01-01', vatScheme: 'AT:standard', vatBasis: 'cash', vatFilingFrequency: 'monthly', profitVatTreatment: 'net' });
    await run(env, 'organization_profile.set', PROFILE);
    main = (await run(env, 'bank_account.create', { name: 'Girokonto', startDate: '2026-01-01' }))['bankAccount'] as BankAccount;
    contactId = (await run(env, 'contact.create', { name: 'Beispiel Handels GmbH', addressLine1: 'Musterstraße 12', postalCode: '1010', city: 'Wien', country: 'AT', vatId: 'ATU87654321' }))['contact'].id;
  });

  it('says that the knowledge of the module ends soon from 1 November of the year of its end', async () => {
    const until = austria.meta.knowledgeUntil;
    const year = until.slice(0, 4);
    expect(knowledgeEndsSoon(until, `${year}-10-31`)).toBe(false);
    expect(knowledgeEndsSoon(until, `${year}-11-01`)).toBe(true);
    expect(knowledgeEndsSoon(until, until)).toBe(true);
    expect(knowledgeEndsSoon(until, `${Number(year) + 1}-01-01`)).toBe(true);
    expect(await overview({ on: `${year}-10-31` })).toMatchObject({ knowledge: { country: 'AT', until, endingSoon: false } });
    expect(await overview({ on: `${year}-11-01` })).toMatchObject({ knowledge: { until, endingSoon: true } });
  });

  it('is a read command of ledger:read', () => {
    expect(env.registry.problems()).toEqual([]);
    expect(env.registry.get('overview.get')).toMatchObject({ scope: 'ledger:read', risk: 'read' });
    expect(env.registry.get('overview.get')?.description).toMatch(/before the corrections of the tax return/);
  });

  it('carries the threshold monitors of the country (the same list as monitor.list), null outside the knowledge of its module', async () => {
    const out = await overview({ on: '2026-05-20' });
    expect((out['monitors'] as Array<{ key: string; state: string }>).map((monitor) => monitor.key)).toEqual(['AT:small_business_turnover', 'AT:vat_return_period', 'AT:cash_register', 'AT:bookkeeping']);
    expect(out['monitors']).toEqual((await run(env, 'monitor.list', { on: '2026-05-20' }))['monitors']);
    expect((await overview({ on: '2028-02-01' }))['monitors']).toBeNull();
  });

  it('an empty organization: zeros, no periods with figures', async () => {
    const out = await overview();
    expect(out).toMatchObject({
      on: '2026-05-20',
      year: 2026,
      currency: 'EUR',
      profit: { income: 0, expenses: 0, result: 0, from: '2026-01-01', to: '2026-05-20' },
      vat: { position: 0 },
      invoices: { openCount: 0, openAmount: 0, overdueCount: 0, overdueAmount: 0, otherCurrencies: 0 },
      todo: { receiptsToReview: 0, receiptsToBook: 0, bankOpen: 0, bankDrafted: 0, journalDrafts: 0 },
    });
    expect(out['vat'].periods.every((period: { overdue: boolean; state: string }) => !period.overdue && period.state === 'empty')).toBe(true);
  });

  it('profit, position and periods count posted entries only; a reversal nets out; one period is overdue', async () => {
    // March: an invoice of 1000 net paid in full (200 VAT owed), an expense of 100 net with 20 input VAT.
    const first = await issued(1000_00, '2026-02-10');
    await pay(first['id'], 1200_00, '2026-03-05');
    await post((await expense(100_00, 20_00, '2026-03-10'))['entry'].id);
    // An expense that was posted and reversed: nothing is left of it.
    const wrong = await expense(50_00, 10_00, '2026-03-12');
    await post(wrong['entry'].id);
    await run(env, 'journal.reverse', { id: wrong['entry'].id });
    // A draft: counted as a draft, not in any sum.
    await expense(70_00, 14_00, '2026-03-20');
    // April: 300 gross of an invoice of 1200 gross paid (250 net, 50 VAT).
    const part = await issued(1000_00, '2026-04-01');
    await pay(part['id'], 300_00, '2026-04-20');

    const out = await overview();
    expect(out['profit']).toEqual({ income: 1250_00, expenses: 100_00, result: 1150_00, from: '2026-01-01', to: '2026-05-20', plannedDepreciation: 0, resultAfterPlanned: 1150_00, profitVatTreatment: 'net' });
    // owed: 200 + 50 output VAT, less 20 input VAT
    expect(out['vat']['position']).toBe(230_00);
    expect(out['todo']['journalDrafts']).toBe(1);

    const byMonth = Object.fromEntries(out['vat']['periods'].map((period: { period: { month: number } }) => [period.period.month, period]));
    expect(Object.keys(byMonth)).toEqual(['2', '3', '4', '5']);
    expect(byMonth['3']).toMatchObject({ state: 'figures', payable: 180_00, dueDate: '2026-05-15', overdue: true });
    expect(byMonth['4']).toMatchObject({ state: 'figures', payable: 50_00, dueDate: '2026-06-15', overdue: false });
    expect(byMonth['2']).toMatchObject({ state: 'empty', overdue: false });
    expect(byMonth['5']).toMatchObject({ state: 'empty', overdue: false });

    // A day earlier in the year: the periods reach across the turn of the year only as far as they exist.
    const early = await overview({ on: '2026-01-10' });
    expect(early['profit']).toMatchObject({ income: 0, expenses: 0, from: '2026-01-01', to: '2026-01-10' });
    expect(early['vat']['periods'].map((period: { from: string }) => period.from)).not.toContain('2026-04-01');
    // The profit stops at the day: on 4 March the payment of 5 March is not in it.
    expect((await overview({ on: '2026-03-04' }))['profit']['income']).toBe(0);
  });

  it('open and overdue invoices: issued and partly paid ones, paid ones not', async () => {
    const paidInFull = await issued(100_00, '2026-04-01');
    await pay(paidInFull['id'], 120_00, '2026-04-03');
    const overdue = await issued(500_00, '2026-04-01'); // gross 600, due 15 April
    const partly = await issued(1000_00, '2026-04-01'); // gross 1200, due 15 April, 300 paid
    await pay(partly['id'], 300_00, '2026-04-05');
    await issued(200_00, '2026-05-15'); // gross 240, due 29 May: open, not overdue
    await run(env, 'invoice.draft.create', { contactId, issueDate: '2026-05-16', serviceFrom: '2026-05-16', serviceTo: '2026-05-16', lines: [{ name: 'Entwurf', quantity: '1', unit: 'day', unitPrice: 999_00 }] });
    expect(overdue['status']).toBe('issued');

    expect((await overview())['invoices']).toEqual({ openCount: 3, openAmount: 600_00 + 900_00 + 240_00, overdueCount: 2, overdueAmount: 600_00 + 900_00, otherCurrencies: 0 });
    // On the due date itself an invoice is not overdue yet (only the overdue figures depend on the day).
    expect((await overview({ on: '2026-04-15' }))['invoices']).toMatchObject({ openCount: 3, overdueCount: 0, overdueAmount: 0 });
  });

  it('counts what waits: receipts to review and to book, open and drafted bank transactions, journal drafts', async () => {
    const capture = async () => (await run(env, 'receipt.capture', { fileName: 'scan.pdf', contentBase64: encodeBase64(samplePdf(`r${Math.random()}`)) }))['receipt'].id as string;
    await capture();
    await capture();
    const ready = await capture();
    await run(env, 'receipt.update', {
      id: ready,
      kind: 'invoice',
      supplierName: 'Papier Müller GmbH',
      documentNumber: 'ER-1',
      issueDate: '2026-05-03',
      currency: 'EUR',
      netTotal: 100_00,
      taxTotal: 20_00,
      grossTotal: 120_00,
      lines: [{ description: 'Papier', accountId: (accounts['AT:ea.bank_fees'] as Account).id, taxCodeKey: 'AT:vat.standard', net: 100_00, tax: 20_00 }],
    });
    await run(env, 'receipt.mark_ready', { id: ready });

    const rows = await seedTransactions([
      { amount: -50_00, bookingDate: '2026-05-02' },
      { amount: 80_00, bookingDate: '2026-05-03' },
      { amount: -12_00, bookingDate: '2026-05-04' },
      { amount: -9_00, bookingDate: '2025-12-01' }, // before the start date of the account: not open
    ]);
    // One of them is booked as a fee: a draft entry, so the transaction is drafted and the entry is a journal draft.
    const third = rows[2] as { id: string };
    await run(env, 'bank_transaction.book', { id: third.id, booking: { kind: 'category', lines: [{ accountId: (accounts['AT:ea.bank_fees'] as Account).id, taxCodeKey: 'AT:vat.standard', net: 10_00, tax: 2_00 }] } });

    expect((await overview())['todo']).toEqual({ receiptsToReview: 2, receiptsToBook: 1, bankOpen: 2, bankDrafted: 1, journalDrafts: 1, depreciationToPost: 0, yearToClose: null });
    // A booked receipt whose entry is still a draft is no longer "to book".
    await run(env, 'receipt.book', { id: ready, paymentDate: '2026-05-05', paymentAccount: 'bank' });
    expect((await overview())['todo']).toMatchObject({ receiptsToReview: 2, receiptsToBook: 0, journalDrafts: 2 });
    await run(env, 'journal.draft.discard', { id: ((await run(env, 'receipt.get', { id: ready }))['journalEntryId']) });
    expect((await overview())['todo']).toMatchObject({ receiptsToBook: 1, journalDrafts: 1 });
    // Posting the draft empties both counts.
    const drafts = await env.ledger.listEntries({ status: 'draft', limit: 10 });
    await post(drafts[0]?.id as string);
    expect((await overview())['todo']).toMatchObject({ bankOpen: 2, bankDrafted: 0, journalDrafts: 0 });
  });

  it('names the previous year to close from January to June while it has posted entries and is open (ADR-0051)', async () => {
    expect((await overview({ on: '2027-02-10' }))['todo']).toMatchObject({ yearToClose: null });
    const booked = await expense(10_00, 2_00, '2026-11-05');
    await post((booked['entry'] as { id: string }).id);
    expect((await overview({ on: '2027-02-10' }))['todo']).toMatchObject({ yearToClose: 2026 });
    expect((await overview({ on: '2027-06-30' }))['todo']).toMatchObject({ yearToClose: 2026 });
    expect((await overview({ on: '2027-07-01' }))['todo']).toMatchObject({ yearToClose: null });
    await env.ledger.closeFiscalYear(2026, { imported: false });
    expect((await overview({ on: '2027-02-10' }))['todo']).toMatchObject({ yearToClose: null });
  });

  it('leaves out the sections whose scope the caller lacks', async () => {
    await issued(100_00, '2026-04-01');
    await run(env, 'receipt.capture', { fileName: 'scan.pdf', contentBase64: encodeBase64(samplePdf('x')) });
    const out = await overview({ on: '2026-05-20' }, ledgerOnly);
    expect(out['invoices']).toBeNull();
    expect(out['todo']).toEqual({ receiptsToReview: null, receiptsToBook: null, bankOpen: null, bankDrafted: null, journalDrafts: 0, depreciationToPost: 0, yearToClose: null });
    expect(out['profit']).toBeDefined();
    const bankToo: Actor = { type: 'user', id: 'u6', scopes: new Set(['ledger:read', 'bank:read']) };
    expect((await overview({ on: '2026-05-20' }, bankToo))['todo']).toMatchObject({ receiptsToReview: null, bankOpen: 0 });
  });

  it('defaults to the day of the command', async () => {
    const out = await run(env, 'overview.get', {}, user, '2026-07-01T10:00:00Z');
    expect(out).toMatchObject({ on: '2026-07-01', year: 2026 });
  });

  it('a tax profile without a filing frequency lists no periods', async () => {
    const quiet = setup();
    await run(quiet, 'chart.install_template', { locale: 'de-AT', accounts: austria.chart.template('AT:standard', '2026-03-15'), systemAccounts: austria.chart.systemAccounts('AT:standard') });
    expect((await run(quiet, 'overview.get', { on: '2026-05-20' }))['vat']).toEqual({ position: 0, periods: [] });
  });
});
