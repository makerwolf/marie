/**
 * The bank proposes for the receipts of a receipt series (ADR-0044, slice 2), over in-memory stores with the Austrian module: the list of
 * proposals, the single proposal on `bank_transaction.suggest`, the states exact / differs / waits_for_document, the order in which transactions
 * take receipts, and the confirmation that books the receipt through the path of `bank_transaction.match`.
 */
import type { NewBankTransaction } from '@marie/bank';
import type { Account, BankAccount } from '@marie/ledger';
import { beforeEach, describe, expect, it } from 'vitest';
import type { Actor } from '@marie/core';
import { ORG, context, run, setup, user, type Env } from './invoicing-setup.js';

const NOW = '2026-12-08T10:00:00Z';
const IBAN = 'AT611904300234573201';
const OTHER_IBAN = 'DE89370400440532013000';
const bankOnly: Actor = { type: 'user', id: 'u2', scopes: new Set(['bank:read', 'bank:write']) };
const agent: Actor = { type: 'agent', id: 'a1', onBehalfOfUserId: 'u1', grantId: 'g1', scopes: new Set(['bank:read', 'bank:write', 'ledger:write', 'receipts:write']) };

describe('series proposals for bank transactions', () => {
  let env: Env;
  let main: BankAccount;
  let rent: Account;

  const line = (net = 100_00, tax = 20_00) => ({ description: 'Miete Büro', accountId: rent.id, taxCodeKey: 'AT:vat.standard', net, tax });
  const template = (net = 100_00, tax = 20_00, iban = IBAN) => ({ currency: 'EUR', dueDays: 7, supplierName: 'Hausverwaltung GmbH', paymentHints: { iban }, lines: [line(net, tax)] });
  const call = (name: string, input: unknown, actor: Actor = user) => run(env, name, input, actor, NOW);

  async function makeSeries(kind: 'standing' | 'per_period', extra: Record<string, unknown> = {}) {
    const made = await call('receipt_series.create', { name: 'Büromiete', kind, intervalMonths: 1, firstPeriod: '2026-10-15', template: template(), ...extra });
    return made['id'] as string;
  }
  /** The receipt of a period, made by hand as the job would make it. */
  async function receiptOf(seriesId: string, period: string) {
    return (await call('receipt_series.create_receipt', { seriesId, period }))['receipt'].id as string;
  }
  async function seed(rows: Array<Partial<NewBankTransaction> & { amount: number; bookingDate: string }>) {
    const file = await env.statements.insertFile({ sha256: crypto.randomUUID(), size: 1, mimeType: 'text/csv', originalName: 'statement.csv', storageKey: crypto.randomUUID(), source: 'upload', retainUntil: '2036-12-31' });
    const statement = await env.statements.insertStatement({ bankAccountId: main.id, fileId: file.id, format: 'csv', periodFrom: null, periodTo: null, openingBalance: null, closingBalance: null });
    await env.statements.markImported(statement.id, { periodFrom: null, periodTo: null, openingBalance: null, closingBalance: null, entryCount: rows.length, addedCount: rows.length, duplicateCount: 0, skippedPending: 0, skippedBeforeSeam: 0, skippedAfterSeam: 0, warnings: [] });
    const created = await env.statements.insertTransactions(
      rows.map((row) => ({ bankAccountId: main.id, statementId: statement.id, dedupeKey: crypto.randomUUID(), valueDate: null, currency: 'EUR', counterpartyName: 'Hausverwaltung GmbH', counterpartyIban: IBAN, remittance: null, endToEndId: null, bankReference: null, details: [], ...row })),
    );
    return created.map((transaction) => transaction.id);
  }
  const proposals = async (actor: Actor = user) => (await call('bank_transaction.series_proposals', {}, actor))['proposals'] as Array<Record<string, any>>;
  const book = (ids: string[], actor: Actor = user) => call('bank_transaction.book_series_proposals', { ids }, actor);

  beforeEach(async () => {
    env = setup();
    await call('chart.install_template', { locale: 'de-AT', accounts: (await import('@marie/country-at')).austria.chart.template('AT:standard', '2026-03-15'), systemAccounts: (await import('@marie/country-at')).austria.chart.systemAccounts('AT:standard') });
    for (const account of await env.ledger.listAccounts({ activeOnly: false })) if (account.templateKey === 'AT:ea.bank_fees') rent = account;
    await call('tax_profile.set', { validFrom: '2026-01-01', vatScheme: 'AT:standard', vatBasis: 'cash', vatFilingFrequency: 'monthly', profitVatTreatment: 'net' });
    main = (await call('bank_account.create', { name: 'Girokonto', startDate: '2026-01-01' }))['bankAccount'] as BankAccount;
  });

  it('registers the read command as free and the confirmation as irreversible, so an agent waits for a person', async () => {
    expect(env.registry.problems()).toEqual([]);
    expect(env.registry.get('bank_transaction.series_proposals')).toMatchObject({ scope: 'bank:read', risk: 'read' });
    expect(env.registry.get('bank_transaction.book_series_proposals')).toMatchObject({ scope: 'bank:write', risk: 'irreversible' });
    const seriesId = await makeSeries('standing');
    const receiptId = await receiptOf(seriesId, '2026-10-15');
    const [tx] = (await seed([{ amount: -120_00, bookingDate: '2026-10-20' }])) as [string];
    expect((await env.executor.execute('bank_transaction.series_proposals', {}, context(agent, 'mcp', NOW))).status).toBe('executed');
    const held = await env.executor.execute('bank_transaction.book_series_proposals', { ids: [tx] }, context(agent, 'mcp', NOW));
    expect(held.status).toBe('confirmation_required');
    expect(((await call('receipt.get', { id: receiptId })) as Record<string, any>)['journalEntryId']).toBeNull();
  });

  it('proposes an exact amount of a standing series, also on the single proposal of the transaction, and books nothing by itself', async () => {
    const seriesId = await makeSeries('standing');
    const receiptId = await receiptOf(seriesId, '2026-10-15');
    const [out, stranger, incoming, spaced] = (await seed([
      { amount: -120_00, bookingDate: '2026-10-20' },
      { amount: -120_00, bookingDate: '2026-10-21', counterpartyIban: OTHER_IBAN },
      { amount: 120_00, bookingDate: '2026-10-22' },
      { amount: -50_00, bookingDate: '2026-10-23', counterpartyIban: 'at61 1904 3002 3457 3201' },
    ])) as [string, string, string, string];
    const listed = await proposals();
    expect(listed).toMatchObject([{ transactionId: out, receiptId, seriesId, seriesName: 'Büromiete', seriesKind: 'standing', period: '2026-10-15', state: 'exact', receiptGross: 120_00, difference: null, openAmount: -120_00, currency: 'EUR', bankAccountId: main.id }]);
    const single = async (id: string) => (await call('bank_transaction.suggest', { id }))['seriesProposal'];
    expect(await single(out)).toMatchObject({ receiptId, state: 'exact' });
    expect(await single(stranger)).toBeNull();
    expect(await single(incoming)).toBeNull();
    // the IBAN is compared without spaces and case; the list's text search does not find this stored form, the detail does (and it takes the receipt after the older transaction)
    expect(await single(spaced)).toBeNull();
    expect(((await call('receipt.get', { id: receiptId })) as Record<string, any>)['status']).toBe('needs_review');
    expect(((await call('bank_transaction.get', { id: out }))['transaction'] as Record<string, unknown>)['state']).toBe('open');
  });

  it('shows a different amount with the difference and never books it through the proposal', async () => {
    const seriesId = await makeSeries('standing');
    const receiptId = await receiptOf(seriesId, '2026-10-15');
    const [tx] = (await seed([{ amount: -125_00, bookingDate: '2026-10-20' }])) as [string];
    expect(await proposals()).toMatchObject([{ transactionId: tx, receiptId, state: 'differs', difference: 5_00, receiptGross: 120_00 }]);
    const result = (await book([tx]))['results'];
    expect(result).toMatchObject([{ transactionId: tx, receiptId, status: 'refused', code: 'series_amount_differs' }]);
    expect(((await call('receipt.get', { id: receiptId })) as Record<string, any>)['status']).toBe('needs_review');
    expect(((await call('bank_transaction.get', { id: tx }))['transaction'] as Record<string, unknown>)['state']).toBe('open');
  });

  it('shows a receipt that waits for its document, and books it once the series needs none or the file is there', async () => {
    const seriesId = await makeSeries('per_period');
    const receiptId = await receiptOf(seriesId, '2026-10-15');
    const [tx] = (await seed([{ amount: -120_00, bookingDate: '2026-10-20' }])) as [string];
    expect(await proposals()).toMatchObject([{ transactionId: tx, receiptId, state: 'waits_for_document', difference: null }]);
    expect((await book([tx]))['results']).toMatchObject([{ status: 'refused', code: 'series_waits_for_document' }]);
    expect(((await call('receipt.get', { id: receiptId })) as Record<string, any>)['journalEntryId']).toBeNull();
  });

  it('prefers the receipt with the amount of the transaction and gives the receipts to the transactions oldest first', async () => {
    const seriesId = await makeSeries('standing');
    await call('receipt_series.set_template', { seriesId, validFrom: '2026-11-01', ...template(130_00, 26_00) });
    const october = await receiptOf(seriesId, '2026-10-15');
    const november = await receiptOf(seriesId, '2026-11-15');
    // the later transaction is inserted first: the order is that of the dates
    const [late, early] = (await seed([
      { amount: -156_00, bookingDate: '2026-11-20' },
      { amount: -120_00, bookingDate: '2026-11-18' },
    ])) as [string, string];
    expect((await proposals()).map((p) => [p['transactionId'], p['receiptId'], p['state']])).toEqual([
      [early, october, 'exact'],
      [late, november, 'exact'],
    ]);
  });

  it('proposes the oldest period with the difference when no receipt has the amount, and a receipt never twice', async () => {
    const seriesId = await makeSeries('standing');
    const october = await receiptOf(seriesId, '2026-10-15');
    const november = await receiptOf(seriesId, '2026-11-15');
    const [first, second, third] = (await seed([
      { amount: -99_00, bookingDate: '2026-11-25' },
      { amount: -99_00, bookingDate: '2026-11-26' },
      { amount: -99_00, bookingDate: '2026-11-27' },
    ])) as [string, string, string];
    expect((await proposals()).map((p) => [p['transactionId'], p['receiptId'], p['state'], p['difference']])).toEqual([
      [first, october, 'differs', -21_00],
      [second, november, 'differs', -21_00],
    ]);
    expect(third).toBeDefined();
  });

  it('books the exact proposals: the receipt is reviewed by the caller, paid by the transaction on its date, and the transaction is linked', async () => {
    const seriesId = await makeSeries('standing');
    const october = await receiptOf(seriesId, '2026-10-15');
    const november = await receiptOf(seriesId, '2026-11-15');
    const [first, second] = (await seed([
      { amount: -120_00, bookingDate: '2026-10-20' },
      { amount: -120_00, bookingDate: '2026-11-19' },
    ])) as [string, string];
    const results = (await book([first, second]))['results'] as Array<Record<string, any>>;
    expect(results.map((r) => [r['transactionId'], r['receiptId'], r['status']])).toEqual([
      [first, october, 'booked'],
      [second, november, 'booked'],
    ]);
    const entry = results[0]?.['entry'];
    expect(entry).toMatchObject({ status: 'draft', entryDate: '2026-10-20' });
    expect(entry.lines.find((l: { accountId: string }) => l.accountId === main.ledgerAccountId)).toMatchObject({ amount: -120_00 });
    expect(results[0]?.['transaction']).toMatchObject({ state: 'drafted', links: [{ entryId: entry.id, receiptId: october, amount: -120_00 }] });
    const receipt = (await call('receipt.get', { id: october })) as Record<string, any>;
    expect(receipt).toMatchObject({ status: 'ready', journalEntryId: entry.id, reviewedBy: { type: 'user', id: 'u1' } });
    // posting the entry makes the receipt booked and the transaction matched; nothing is proposed any more
    await call('journal.post', { id: entry.id });
    expect(((await call('receipt.get', { id: october })) as Record<string, any>)['status']).toBe('booked');
    expect(((await call('bank_transaction.get', { id: first }))['transaction'] as Record<string, unknown>)['state']).toBe('matched');
    expect(await proposals()).toEqual([]);
  });

  it('reports an item that no longer qualifies on its own and still books the others, leaving nothing behind', async () => {
    const seriesId = await makeSeries('standing');
    const october = await receiptOf(seriesId, '2026-10-15');
    const [good, stranger, ignored] = (await seed([
      { amount: -120_00, bookingDate: '2026-10-20' },
      { amount: -10_00, bookingDate: '2026-10-21', counterpartyIban: OTHER_IBAN },
      { amount: -30_00, bookingDate: '2026-10-22' },
    ])) as [string, string, string];
    await call('bank_transaction.ignore', { id: ignored, reason: 'test' });
    const results = (await book([stranger, ignored, good]))['results'] as Array<Record<string, any>>;
    expect(results[0]).toMatchObject({ transactionId: stranger, receiptId: null, status: 'refused', code: 'no_series_proposal' });
    expect(results[1]).toMatchObject({ transactionId: ignored, status: 'refused' });
    expect(results[2]).toMatchObject({ transactionId: good, receiptId: october, status: 'booked' });
    // once booked, the transaction has no proposal any more
    const again = (await book([good]))['results'];
    expect(again).toMatchObject([{ status: 'refused', code: 'no_series_proposal' }]);
  });

  it('leaves the receipt in review when its booking is refused, and needs ledger:write and receipts:write', async () => {
    const seriesId = await makeSeries('standing', { template: { ...template(), lines: [{ ...line(), taxCodeKey: 'AT:vat.nonsense' }] } });
    const october = await receiptOf(seriesId, '2026-10-15');
    const [tx] = (await seed([{ amount: -120_00, bookingDate: '2026-10-20' }])) as [string];
    const results = (await book([tx]))['results'] as Array<Record<string, any>>;
    expect(results).toMatchObject([{ transactionId: tx, receiptId: october, status: 'refused' }]);
    expect(((await call('receipt.get', { id: october })) as Record<string, any>)['status']).toBe('needs_review');
    expect(((await call('bank_transaction.get', { id: tx }))['transaction'] as Record<string, unknown>)['state']).toBe('open');
    const denied = await env.executor.execute('bank_transaction.book_series_proposals', { ids: [tx] }, context(bankOnly, 'api', NOW));
    expect(denied).toMatchObject({ status: 'rejected', code: 'missing_scope' });
    expect(ORG).toBeDefined();
  });
});
