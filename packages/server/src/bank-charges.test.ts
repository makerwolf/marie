/**
 * The bank's own charges within a payment (ADR-0020) over in-memory stores with the real Austrian module: a card payment abroad whose
 * text names "SPESEN: 2,30" is proposed for the invoice it paid, and one match books document and charges in one entry.
 */
import type { NewBankTransaction } from '@marie/bank';
import type { Actor } from '@marie/core';
import { encodeBase64 } from '@marie/files';
import { samplePdf } from '@marie/files/testing';
import type { Account, BankAccount } from '@marie/ledger';
import { beforeEach, describe, expect, it } from 'vitest';
import { PROFILE, austria, refused, run, setup, user, type Env } from './invoicing-setup.js';

const TEXT = 'E-COMM 138,00 US K2 20.12. 12:00 EXAMPLE VOICE SPRINGFIELD 00000 840 SPESEN: 2,30';
const noLedger: Actor = { type: 'user', id: 'u5', scopes: new Set(['bank:read', 'bank:write', 'receipts:read', 'receipts:write']) };

type Line = { accountId: string; amount: number; receiptId?: string; documentId?: string };
type Entry = { id: string; entryDate: string; description: string; sourceType: string; lines: Line[] };

describe('charges of the bank (in memory, Austrian module)', () => {
  let env: Env;
  let main: BankAccount;
  const accounts: Record<string, Account> = {};
  let contactId: string;
  let fees: string;
  let software: string;

  async function seed(row: Partial<NewBankTransaction> & { amount: number; bookingDate: string }): Promise<string> {
    const file = await env.statements.insertFile({ sha256: crypto.randomUUID(), size: 1, mimeType: 'text/csv', originalName: 'statement.csv', storageKey: crypto.randomUUID(), source: 'upload', retainUntil: '2036-12-31' });
    const statement = await env.statements.insertStatement({ bankAccountId: main.id, fileId: file.id, format: 'csv', periodFrom: null, periodTo: null, openingBalance: null, closingBalance: null });
    await env.statements.markImported(statement.id, { periodFrom: null, periodTo: null, openingBalance: null, closingBalance: null, entryCount: 1, addedCount: 1, duplicateCount: 0, skippedPending: 0, skippedBeforeSeam: 0, skippedAfterSeam: 0, warnings: [] });
    const [created] = await env.statements.insertTransactions([
      { bankAccountId: main.id, statementId: statement.id, dedupeKey: crypto.randomUUID(), valueDate: null, currency: 'EUR', counterpartyName: null, counterpartyIban: null, remittance: null, endToEndId: null, bankReference: null, details: [], ...row },
    ]);
    return (created as { id: string }).id;
  }
  const voiceTool = (extra: Partial<NewBankTransaction> = {}) => seed({ amount: -140_30, bookingDate: '2026-12-21', remittance: TEXT, ...extra });

  async function readyReceipt(extra: Record<string, unknown> = {}): Promise<string> {
    const captured = await run(env, 'receipt.capture', { fileName: 'scan.pdf', contentBase64: encodeBase64(samplePdf(`r${Math.random()}`)) });
    const id = captured['receipt'].id as string;
    await run(env, 'receipt.update', {
      id,
      kind: 'invoice',
      supplierName: 'Example Voice Inc.',
      documentNumber: 'EX-1001',
      issueDate: '2026-12-20',
      currency: 'EUR',
      netTotal: 138_00,
      taxTotal: 0,
      grossTotal: 138_00,
      lines: [{ description: 'Software', accountId: software, taxCodeKey: 'AT:vat.reverse_charge.foreign_service', net: 138_00, tax: 0 }],
      ...extra,
    });
    await run(env, 'receipt.mark_ready', { id });
    return id;
  }

  const view = async (id: string) => (await run(env, 'bank_transaction.get', { id }))['transaction'] as Record<string, any>;
  const match = (id: string, target: Record<string, unknown>, actor: Actor = user) => run(env, 'bank_transaction.match', { id, target }, actor);
  const onBank = (entry: Entry) => entry.lines.filter((line) => line.accountId === main.ledgerAccountId).reduce((sum, line) => sum + line.amount, 0);
  const onFees = (entry: Entry) => entry.lines.filter((line) => line.accountId === fees);
  const documentsOf = (id: string, actor: Actor = user) => run(env, 'journal.documents', { id }, actor) as Promise<Record<string, any>>;

  beforeEach(async () => {
    env = setup();
    await run(env, 'chart.install_template', { locale: 'de-AT', accounts: austria.chart.template('AT:standard', '2026-03-15'), systemAccounts: austria.chart.systemAccounts('AT:standard') });
    for (const account of await env.ledger.listAccounts({ activeOnly: false })) accounts[account.templateKey ?? account.key] = account;
    fees = (accounts['AT:ea.bank_fees'] as Account).id;
    software = (accounts['AT:ea.other_expenses'] as Account).id;
    await run(env, 'tax_profile.set', { validFrom: '2026-01-01', vatScheme: 'AT:standard', vatBasis: 'cash', vatFilingFrequency: 'monthly', profitVatTreatment: 'net' });
    await run(env, 'organization_profile.set', PROFILE);
    main = (await run(env, 'bank_account.create', { name: 'Girokonto', startDate: '2026-01-01' }))['bankAccount'] as BankAccount;
    contactId = (await run(env, 'contact.create', { name: 'Beispiel Handels GmbH', addressLine1: 'Musterstraße 12', postalCode: '1010', city: 'Wien', country: 'AT', vatId: 'ATU87654321' }))['contact'].id;
  });

  it('proposes the movement as very likely in both directions and names the charges', async () => {
    const receiptId = await readyReceipt();
    const id = await voiceTool();
    expect((await view(id))['charges']).toBe(2_30);
    const forward = await run(env, 'bank_transaction.suggest', { id });
    expect(forward['suggestions']).toMatchObject([{ id: receiptId, step: 5, strong: true, charges: 2_30, openAmount: 138_00 }]);
    expect(forward['suggestions'][0].reasons[0]).toEqual({ code: 'amount_equal_with_charges', amount: 138_00, charges: 2_30, remaining: 140_30 });
    const back = await run(env, 'bank_transaction.suggest_for_receipt', { receiptId });
    expect(back['suggestions']).toMatchObject([{ step: 5, strong: true, transaction: { id, charges: 2_30 } }]);
    const list = await run(env, 'bank_transaction.strong_proposals', {});
    expect(list['proposals']).toMatchObject([{ transactionId: id, clear: false, suggestion: { id: receiptId, charges: 2_30 } }]);
  });

  it('is never clear, although the number stands in the text', async () => {
    await readyReceipt();
    await voiceTool({ remittance: `${TEXT} EX-1001` });
    const list = await run(env, 'bank_transaction.strong_proposals', {});
    expect(list['proposals']).toMatchObject([{ clear: false, suggestion: { step: 1, charges: 2_30 } }]);
  });

  it('books the receipt and the charges in one draft entry that covers the movement', async () => {
    const receiptId = await readyReceipt();
    const id = await voiceTool();
    const out = await match(id, { receiptId, charges: { amount: 2_30 } });
    const entry = out['entry'] as Entry;
    expect(entry).toMatchObject({ entryDate: '2026-12-21', sourceType: 'manual', description: 'Example Voice Inc. EX-1001' });
    expect(onBank(entry)).toBe(-140_30);
    expect(onFees(entry)).toMatchObject([{ amount: 2_30 }]);
    expect(onFees(entry)[0]?.receiptId).toBeUndefined();
    // The charge is rendered and billed on the day of the debit: no notice about its tax point.
    expect(out['warnings']).toEqual([]);
    expect(entry.lines.some((line) => line.accountId === software && line.receiptId === receiptId)).toBe(true);
    expect(out['transaction']).toMatchObject({ state: 'drafted', openAmount: 0, matchedAmount: -140_30, charges: null });
    expect(out['transaction'].links).toMatchObject([{ entryId: entry.id, amount: -140_30, receiptId }]);
    expect((await run(env, 'receipt.get', { id: receiptId }))['journalEntryId']).toBe(entry.id);

    const documents = await documentsOf(entry.id);
    expect(documents['settlement']).toBe(true);
    expect(documents['bankTransactions']).toMatchObject([{ id, bankAccountName: 'Girokonto', linkedAmount: -140_30, openAmount: 0, remittance: TEXT, counterpartyName: null }]);
    expect(documents['bankAccounts']).toEqual([{ id: main.id, name: 'Girokonto', iban: main.iban, amount: -140_30, linkedAmount: -140_30, lastBookingDate: '2026-12-21' }]);
    expect(documents['movements']).toEqual([{ accountId: fees, amount: 2_30 }]);
    await run(env, 'journal.post', { id: entry.id });
    expect((await run(env, 'receipt.get', { id: receiptId }))['status']).toBe('booked');
  });

  it('leaves the charges open without them, and takes a booking text', async () => {
    const receiptId = await readyReceipt();
    const id = await voiceTool();
    const out = await match(id, { receiptId });
    expect(out['transaction']).toMatchObject({ openAmount: -2_30, charges: null });
    const documents = await documentsOf(out['entry'].id);
    expect(documents['bankTransactions']).toMatchObject([{ linkedAmount: -138_00, openAmount: -2_30 }]);
    expect(documents['bankAccounts']).toMatchObject([{ amount: -138_00, linkedAmount: -138_00 }]);
    expect(documents['settlement']).toBe(false);

    const other = await readyReceipt({ documentNumber: 'WF-1002' });
    const second = await voiceTool();
    const named = await match(second, { receiptId: other, description: 'Büroprogramm', charges: { amount: 2_30, accountId: software } });
    expect(named['entry'].description).toBe('Büroprogramm');
    expect((named['entry'] as Entry).lines.filter((line) => line.accountId === software && line.receiptId === undefined)).toMatchObject([{ amount: 2_30 }]);
  });

  it('shows the bank account of a receipt booked without a movement', async () => {
    const receiptId = await readyReceipt();
    await voiceTool({ bookingDate: '2026-12-22', remittance: 'anderes', amount: -5_00 });
    const booked = await run(env, 'receipt.book', { id: receiptId, paymentDate: '2026-12-21', paymentAccount: 'bank', bankAccountId: main.id });
    const documents = await documentsOf(booked['entry'].id);
    expect(documents).toMatchObject({ settlement: false, movements: [], bankTransactions: [] });
    expect(documents['bankAccounts']).toMatchObject([{ id: main.id, amount: -138_00, linkedAmount: 0, lastBookingDate: '2026-12-22' }]);
    const withoutBank: Actor = { type: 'user', id: 'u6', scopes: new Set(['ledger:read']) };
    expect(await documentsOf(booked['entry'].id, withoutBank)).toMatchObject({ bankAccounts: null, bankTransactions: null, movements: [] });
  });

  it('takes the charges off a credit for an invoice', async () => {
    const draft = await run(env, 'invoice.draft.create', { contactId, issueDate: '2026-12-10', serviceFrom: '2026-12-02', serviceTo: '2026-12-02', lines: [{ name: 'Fotoshooting', quantity: '1', unit: 'day', unitPrice: 100_00 }] });
    const invoice = await run(env, 'invoice.issue', { id: draft['id'] });
    const id = await seed({ amount: 117_50, bookingDate: '2026-12-21', remittance: `Zahlung ${invoice['number']} Entgelt 2,50` });
    expect((await run(env, 'bank_transaction.suggest', { id }))['suggestions']).toMatchObject([{ id: invoice['id'], step: 1, strong: true, charges: 2_50 }]);
    const out = await match(id, { invoiceId: invoice['id'], charges: { amount: 2_50 } });
    const entry = out['entry'] as Entry;
    expect(onBank(entry)).toBe(117_50);
    expect(onFees(entry)).toMatchObject([{ amount: 2_50 }]);
    expect(out['transaction']).toMatchObject({ openAmount: 0 });
    await run(env, 'journal.post', { id: entry.id });
    expect((await run(env, 'invoice.get', { id: invoice['id'] }))['document']['status']).toBe('paid');
  });

  it('pays a receipt in a foreign currency with what is left beside the charges', async () => {
    const receiptId = await readyReceipt({ currency: 'USD', netTotal: 140_00, grossTotal: 140_00, lines: [{ description: 'Software', accountId: software, taxCodeKey: 'AT:vat.reverse_charge.foreign_service', net: 140_00, tax: 0 }] });
    const id = await voiceTool({ remittance: `${TEXT} EX-1001` });
    expect((await run(env, 'bank_transaction.suggest', { id }))['suggestions']).toMatchObject([{ id: receiptId, step: 2, charges: 2_30 }]);
    const out = await run(env, 'bank_transaction.match', { id, target: { receiptId, vatRate: '1.1', charges: { amount: 2_30 } } });
    const entry = out['entry'] as Entry;
    expect(onBank(entry)).toBe(-140_30);
    expect(entry.lines.find((line) => line.accountId === software)?.amount).toBe(138_00);
    expect(out['transaction']).toMatchObject({ openAmount: 0 });
  });

  it('finds a receipt in US dollars whose amount the text names, and books it with the charges as the rest', async () => {
    const card = 'E-COMM 50,00 USD K1 20.02. 14:20 EXAMPLE SHOP PALO ALTO 94303 840 SPESEN: 1,39 KURS: 1,25000 VOM:19.02.2026';
    await run(env, 'fx_rate.set', { currency: 'USD', date: '2026-02-20', rate: '1.25' });
    const receiptId = await readyReceipt({
      currency: 'USD',
      supplierName: 'Example Shop',
      documentNumber: 'EX-5001',
      issueDate: '2026-02-20',
      netTotal: 50_00,
      grossTotal: 50_00,
      lines: [{ description: 'Software', accountId: software, taxCodeKey: 'AT:vat.reverse_charge.foreign_service', net: 50_00, tax: 0 }],
    });
    const id = await seed({ amount: -41_39, bookingDate: '2026-02-23', remittance: card });
    const reason = { code: 'foreign_amount_in_remittance', amount: 50_00, currency: 'USD', rate: '1.25000', converted: 40_00 };

    const forward = await run(env, 'bank_transaction.suggest', { id });
    expect(forward['suggestions']).toMatchObject([{ id: receiptId, step: 5, strong: true, charges: 1_39, openAmount: 50_00, currency: 'USD' }]);
    expect(forward['suggestions'][0].reasons[0]).toEqual(reason);
    const back = await run(env, 'bank_transaction.suggest_for_receipt', { receiptId });
    expect(back['suggestions']).toMatchObject([{ step: 5, strong: true, transaction: { id, charges: 1_39 } }]);
    expect(back['suggestions'][0].reasons[0]).toEqual(reason);
    // a foreign-currency document is never booked by the rule
    const list = await run(env, 'bank_transaction.strong_proposals', {});
    expect(list['proposals']).toMatchObject([{ transactionId: id, clear: false, suggestion: { id: receiptId, charges: 1_39 } }]);

    const out = await match(id, { receiptId, charges: { amount: 1_39 } });
    const entry = out['entry'] as Entry;
    expect(out['entry'].status).toBe('draft');
    expect(entry.lines.filter((line) => line.accountId === main.ledgerAccountId).map((line) => line.amount).sort((a, b) => a - b)).toEqual([-40_00, -1_39]);
    expect(out['transaction']).toMatchObject({ openAmount: 0 });
  });

  it('refuses charges that leave nothing, that do not fit, without the category, without ledger:write and for an entry', async () => {
    const receiptId = await readyReceipt();
    const id = await voiceTool();
    const failing = (target: Record<string, unknown>, actor: Actor = user) => refused(env, 'bank_transaction.match', { id, target }, actor);
    expect(await failing({ receiptId, charges: { amount: 140_30 } })).toMatchObject({ code: 'amount_exceeds_remaining' });
    expect(await failing({ receiptId, charges: { amount: 3_00 } })).toMatchObject({ code: 'amount_exceeds_remaining' });
    expect(await failing({ receiptId, charges: { amount: 2_30 } }, noLedger)).toMatchObject({ code: 'missing_scope' });
    expect((await failing({ entryId: crypto.randomUUID(), charges: { amount: 2_30 } })).reason).toBe('invalid_input');
    await run(env, 'account.set_active', { id: fees, active: false });
    expect(await failing({ receiptId, charges: { amount: 2_30 } })).toMatchObject({ code: 'charges_account_missing' });
    expect((await view(id))['openAmount']).toBe(-140_30);
    expect((await run(env, 'receipt.get', { id: receiptId }))['journalEntryId']).toBeNull();
  });
});
