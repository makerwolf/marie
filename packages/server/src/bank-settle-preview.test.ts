/**
 * `bank_transaction.settle_preview` (the plan of a settlement without storing it), the documents of a settlement link and `journal.documents`,
 * over in-memory stores with the real Austrian module. The same cases against PostgreSQL are in packages/db/src/bank-settle.db.test.ts.
 */
import type { NewBankTransaction } from '@marie/bank';
import type { Actor } from '@marie/core';
import { encodeBase64 } from '@marie/files';
import { samplePdf } from '@marie/files/testing';
import type { Account, BankAccount } from '@marie/ledger';
import { beforeEach, describe, expect, it } from 'vitest';
import { PROFILE, austria, refused, run, setup, user, type Env } from './invoicing-setup.js';

const bankReadOnly: Actor = { type: 'user', id: 'u2', scopes: new Set(['bank:read']) };
const ledgerReadOnly: Actor = { type: 'user', id: 'u3', scopes: new Set(['ledger:read']) };

describe('settlement preview and documents (in memory, Austrian module)', () => {
  let env: Env;
  let main: BankAccount;
  const accounts: Record<string, Account> = {};
  let contactId: string;

  async function one(row: Partial<NewBankTransaction> & { amount: number; bookingDate: string }) {
    const file = await env.statements.insertFile({ sha256: crypto.randomUUID(), size: 1, mimeType: 'text/csv', originalName: 'statement.csv', storageKey: crypto.randomUUID(), source: 'upload', retainUntil: '2036-12-31' });
    const statement = await env.statements.insertStatement({ bankAccountId: main.id, fileId: file.id, format: 'csv', periodFrom: null, periodTo: null, openingBalance: null, closingBalance: null });
    await env.statements.markImported(statement.id, { periodFrom: null, periodTo: null, openingBalance: null, closingBalance: null, entryCount: 1, addedCount: 1, duplicateCount: 0, skippedPending: 0, skippedBeforeSeam: 0, skippedAfterSeam: 0, warnings: [] });
    const [created] = await env.statements.insertTransactions([
      { bankAccountId: main.id, statementId: statement.id, dedupeKey: crypto.randomUUID(), valueDate: null, currency: 'EUR', counterpartyName: null, counterpartyIban: null, remittance: null, endToEndId: null, bankReference: null, details: [], ...row },
    ]);
    return created as { id: string };
  }
  /** An issued invoice of one line: net, 20 % VAT. */
  async function issued(net: number) {
    const draft = await run(env, 'invoice.draft.create', { contactId, issueDate: '2026-05-10', serviceFrom: '2026-05-02', serviceTo: '2026-05-02', lines: [{ name: 'Fotoshooting', quantity: '1', unit: 'day', unitPrice: net }] });
    return run(env, 'invoice.issue', { id: draft['id'] });
  }
  /** A ready expense receipt, net plus 20 % VAT. */
  async function readyReceipt(net: number, documentNumber = 'ER-2026-77') {
    const captured = await run(env, 'receipt.capture', { fileName: 'scan.pdf', contentBase64: encodeBase64(samplePdf(`r${Math.random()}`)) });
    const id = captured['receipt'].id as string;
    const tax = Math.round(net / 5);
    await run(env, 'receipt.update', {
      id,
      kind: 'invoice',
      supplierName: 'Papier Müller GmbH',
      documentNumber,
      issueDate: '2026-05-03',
      currency: 'EUR',
      netTotal: net,
      taxTotal: tax,
      grossTotal: net + tax,
      lines: [{ description: 'Papier', accountId: (accounts['AT:ea.bank_fees'] as Account).id, taxCodeKey: 'AT:vat.standard', net, tax }],
    });
    await run(env, 'receipt.mark_ready', { id });
    return id;
  }
  const fee = (gross: number) => {
    const tax = Math.round(gross / 6);
    return { kind: 'category', lines: [{ accountId: (accounts['AT:ea.bank_fees'] as Account).id, taxCodeKey: 'AT:vat.standard', net: gross - tax, tax }] };
  };
  const preview = (id: string, parts: unknown[], extra: Record<string, unknown> = {}, actor: Actor = user) => run(env, 'bank_transaction.settle_preview', { id, parts, ...extra }, actor);
  const view = async (id: string) => (await run(env, 'bank_transaction.get', { id }))['transaction'] as Record<string, any>;

  beforeEach(async () => {
    env = setup();
    await run(env, 'chart.install_template', { locale: 'de-AT', accounts: austria.chart.template('AT:standard', '2026-03-15'), systemAccounts: austria.chart.systemAccounts('AT:standard') });
    for (const account of await env.ledger.listAccounts({ activeOnly: false })) accounts[account.templateKey ?? account.key] = account;
    await run(env, 'tax_profile.set', { validFrom: '2026-01-01', vatScheme: 'AT:standard', vatBasis: 'cash', vatFilingFrequency: 'monthly', profitVatTreatment: 'net' });
    await run(env, 'organization_profile.set', PROFILE);
    main = (await run(env, 'bank_account.create', { name: 'Girokonto', startDate: '2026-01-01' }))['bankAccount'] as BankAccount;
    contactId = (await run(env, 'contact.create', { name: 'Beispiel Handels GmbH', addressLine1: 'Musterstraße 12', postalCode: '1010', city: 'Wien', country: 'AT', vatId: 'ATU87654321' }))['contact'].id;
  });

  describe('bank_transaction.settle_preview', () => {
    it('two invoices in one sum: both planned, nothing left, and settle with the same input succeeds', async () => {
      const a = await issued(500_00);
      const b = await issued(500_00);
      const t = await one({ amount: 1200_00, bookingDate: '2026-05-20' });
      const parts = [{ invoiceId: a['id'] }, { invoiceId: b['id'] }];
      const out = await preview(t.id, parts);
      expect(out).toMatchObject({ explained: 1200_00, transactionOpen: 1200_00, left: 0, problems: [], canSettle: true });
      expect(out['parts']).toEqual([
        expect.objectContaining({ index: 0, kind: 'invoice', bankAmount: 600_00, problem: null, invoiceId: a['id'], number: a['number'], contactName: 'Beispiel Handels GmbH', openAmount: 600_00 }),
        expect.objectContaining({ index: 1, kind: 'invoice', bankAmount: 600_00, problem: null, invoiceId: b['id'] }),
      ]);
      expect(out['lines']).toEqual(expect.any(Array));
      expect(out['warnings']).toEqual([]);
      // nothing was stored by the preview
      expect(await view(t.id)).toMatchObject({ state: 'open', openAmount: 1200_00, links: [] });
      expect(await env.ledger.listEntries({ limit: 100 })).toEqual([]);
      const settled = await run(env, 'bank_transaction.settle', { id: t.id, parts });
      expect(settled['transaction']).toMatchObject({ state: 'drafted', openAmount: 0 });
      // the entry settle made has the lines the preview showed
      expect((settled['entry'].lines as unknown[]).length).toBe((out['lines'] as unknown[]).length);
    });

    it('an invoice and an expense receipt in the other direction', async () => {
      const invoice = await issued(1000_00);
      const receiptId = await readyReceipt(100_00);
      const t = await one({ amount: 1080_00, bookingDate: '2026-05-20' });
      const out = await preview(t.id, [{ invoiceId: invoice['id'] }, { receiptId }]);
      expect(out).toMatchObject({ explained: 1080_00, left: 0, canSettle: true, problems: [] });
      expect(out['parts'][1]).toMatchObject({ kind: 'receipt', bankAmount: -120_00, receiptId, documentNumber: 'ER-2026-77', supplierName: 'Papier Müller GmbH', grossTotal: 120_00, direction: 'expense' });
      await run(env, 'bank_transaction.settle', { id: t.id, parts: [{ invoiceId: invoice['id'] }, { receiptId }] });
    });

    it('an invoice and a fee without a document', async () => {
      const invoice = await issued(250_00);
      const t = await one({ amount: 294_00, bookingDate: '2026-05-20' });
      const out = await preview(t.id, [{ invoiceId: invoice['id'] }, { booking: fee(6_00), amount: -6_00 }]);
      expect(out).toMatchObject({ explained: 294_00, left: 0, canSettle: true });
      expect(out['parts'][1]).toMatchObject({ kind: 'movement', bankAmount: -6_00, problem: null, invoiceId: null, receiptId: null });
    });

    it('shows what is left while the person builds the list, and one part is too few', async () => {
      const invoice = await issued(250_00);
      const t = await one({ amount: 400_00, bookingDate: '2026-05-20' });
      const out = await preview(t.id, [{ invoiceId: invoice['id'] }]);
      expect(out).toMatchObject({ explained: 300_00, transactionOpen: 400_00, left: 100_00, canSettle: false });
      expect(out['problems']).toEqual([expect.objectContaining({ code: 'too_few_parts' })]);
      expect(await refused(env, 'bank_transaction.settle', { id: t.id, parts: [{ invoiceId: invoice['id'] }] })).toMatchObject({ reason: 'invalid_input' });
    });

    it('a part that fails shows its problem without throwing, the others are planned', async () => {
      const invoice = await issued(250_00);
      const t = await one({ amount: 300_00, bookingDate: '2026-05-20' });
      const unknown = crypto.randomUUID();
      const out = await preview(t.id, [{ invoiceId: invoice['id'] }, { invoiceId: unknown }]);
      expect(out['parts'][0]).toMatchObject({ bankAmount: 300_00, problem: null });
      expect(out['parts'][1]).toMatchObject({ kind: 'invoice', bankAmount: null, invoiceId: unknown, number: null, problem: { code: 'unknown_invoice' } });
      expect(out).toMatchObject({ explained: 300_00, canSettle: false, lines: null, warnings: null });
      expect(await refused(env, 'bank_transaction.settle', { id: t.id, parts: [{ invoiceId: invoice['id'] }, { invoiceId: unknown }] })).toMatchObject({ code: 'unknown_invoice' });
    });

    it('a document twice, the wrong direction and more than is left are reported with the codes of settle', async () => {
      const invoice = await issued(100_00);
      const receiptId = await readyReceipt(25_00);
      const small = await one({ amount: 80_00, bookingDate: '2026-05-24' });
      const debit = await one({ amount: -50_00, bookingDate: '2026-05-24' });
      const credit = await one({ amount: 90_00, bookingDate: '2026-05-24' });

      const twice = await preview(credit.id, [{ invoiceId: invoice['id'] }, { invoiceId: invoice['id'], amount: 10_00 }]);
      expect((twice['problems'] as Array<{ code: string }>)[0]?.code).toBe('duplicate_document');
      expect(twice['canSettle']).toBe(false);
      expect(await refused(env, 'bank_transaction.settle', { id: credit.id, parts: [{ invoiceId: invoice['id'] }, { invoiceId: invoice['id'], amount: 10_00 }] })).toMatchObject({ code: 'duplicate_document' });

      // 120 in, 30 out = 90 in: against a debit it is the wrong way, against 80 it is too much
      const wrong = await preview(debit.id, [{ invoiceId: invoice['id'] }, { receiptId }]);
      expect(wrong).toMatchObject({ canSettle: false, explained: 90_00, left: -140_00 });
      expect(wrong['problems']).toEqual([expect.objectContaining({ code: 'wrong_direction' })]);
      expect(await refused(env, 'bank_transaction.settle', { id: debit.id, parts: [{ invoiceId: invoice['id'] }, { receiptId }] })).toMatchObject({ code: 'wrong_direction' });
      const over = await preview(small.id, [{ invoiceId: invoice['id'] }, { receiptId }]);
      expect(over['problems']).toEqual([expect.objectContaining({ code: 'amount_exceeds_remaining' })]);
      expect(over['canSettle']).toBe(false);
      expect(await refused(env, 'bank_transaction.settle', { id: small.id, parts: [{ invoiceId: invoice['id'] }, { receiptId }] })).toMatchObject({ code: 'amount_exceeds_remaining' });
      // and the same documents fit the 90
      expect((await preview(credit.id, [{ invoiceId: invoice['id'] }, { receiptId }]))['canSettle']).toBe(true);
    });

    it('a part for what is partly covered: what the links leave open is the base', async () => {
      const a = await issued(500_00);
      const b = await issued(500_00);
      const t = await one({ amount: 1500_00, bookingDate: '2026-05-20' });
      await run(env, 'bank_transaction.match', { id: t.id, target: { invoiceId: a['id'] } });
      const out = await preview(t.id, [{ invoiceId: b['id'] }, { booking: fee(6_00), amount: -6_00 }]);
      expect(out).toMatchObject({ transactionOpen: 900_00, explained: 594_00, left: 306_00, canSettle: true });
    });

    it('refuses a transaction that is not open, and a caller without the scope of a part kind', async () => {
      const invoice = await issued(100_00);
      const t = await one({ amount: 120_00, bookingDate: '2026-05-20' });
      await run(env, 'bank_transaction.match', { id: t.id, target: { invoiceId: invoice['id'] } });
      expect(await refused(env, 'bank_transaction.settle_preview', { id: t.id, parts: [{ invoiceId: invoice['id'] }] })).toMatchObject({ code: 'transaction_covered' });
      const open = await one({ amount: 10_00, bookingDate: '2026-05-21' });
      expect(await refused(env, 'bank_transaction.settle_preview', { id: open.id, parts: [{ invoiceId: invoice['id'] }] }, bankReadOnly)).toMatchObject({ code: 'missing_scope' });
      expect(await refused(env, 'bank_transaction.settle_preview', { id: crypto.randomUUID(), parts: [{ invoiceId: invoice['id'] }] })).toMatchObject({ code: 'unknown_transaction' });
    });
  });

  describe('documents of a settlement', () => {
    it('the link and journal.documents list every document; a plain payment is no settlement', async () => {
      const a = await issued(250_00);
      const receiptId = await readyReceipt(10_00, 'ER-DOC-1');
      const t = await one({ amount: 282_00, bookingDate: '2026-05-20' });
      const settled = await run(env, 'bank_transaction.settle', { id: t.id, parts: [{ invoiceId: a['id'] }, { receiptId }, { booking: fee(6_00), amount: -6_00 }] });
      const entryId = settled['entry'].id as string;

      const link = (await view(t.id))['links'][0];
      // the single fields keep the first invoice (an invoice comes before a receipt), the list has both in line order
      expect(link).toMatchObject({ invoice: { id: a['id'], number: a['number'] }, receiptId: null });
      expect(link['documents']).toEqual([
        { kind: 'invoice', id: a['id'], number: a['number'] },
        { kind: 'receipt', id: receiptId, documentNumber: 'ER-DOC-1', supplierName: 'Papier Müller GmbH' },
      ]);

      const docs = await run(env, 'journal.documents', { id: entryId });
      expect(docs).toMatchObject({
        entryId,
        settlement: true,
        invoices: [{ id: a['id'], number: a['number'], contactName: 'Beispiel Handels GmbH', kind: 'payment', amount: 300_00 }],
        receipts: [{ id: receiptId, documentNumber: 'ER-DOC-1', supplierName: 'Papier Müller GmbH', grossTotal: 12_00, direction: 'expense' }],
        bankTransactions: [{ id: t.id, bankAccountId: main.id, bookingDate: '2026-05-20', amount: 282_00, currency: 'EUR', linkedAmount: 282_00 }],
      });
      // the fee: its expense account and its input tax line, no bank line
      const movements = docs['movements'] as Array<{ accountId: string; amount: number }>;
      expect(movements.length).toBeGreaterThan(0);
      expect(movements.some((movement) => movement.accountId === main.ledgerAccountId)).toBe(false);
      expect(movements.reduce((sum, movement) => sum + movement.amount, 0)).toBe(6_00);

      // posted entries read the same; a caller with ledger:read only gets the lists as null
      await run(env, 'journal.post', { id: entryId });
      expect(await run(env, 'journal.documents', { id: entryId }, ledgerReadOnly)).toMatchObject({ settlement: true, invoices: null, receipts: null, bankTransactions: null, movements });

      // an invoice paid on its own and a receipt booked on its own are no settlements
      const b = await issued(100_00);
      const plain = await run(env, 'invoice.record_payment', { id: b['id'], amount: 120_00, paymentDate: '2026-05-21', account: 'bank' });
      const plainDocs = await run(env, 'journal.documents', { id: plain['entry'].id });
      expect(plainDocs).toMatchObject({ settlement: false, invoices: [{ id: b['id'], kind: 'payment', amount: 120_00 }], receipts: [], movements: [] });
      const r2 = await readyReceipt(50_00, 'ER-DOC-2');
      const booked = await run(env, 'receipt.book', { id: r2, paymentDate: '2026-05-21', paymentAccount: 'bank' });
      expect(await run(env, 'journal.documents', { id: booked['entry'].id })).toMatchObject({ settlement: false, invoices: [], receipts: [{ id: r2, grossTotal: 60_00 }], movements: [] });
      expect(await refused(env, 'journal.documents', { id: crypto.randomUUID() })).toMatchObject({ code: 'not_found' });
    });

    it('two invoices in one sum are a settlement; a plain booking with a bank line is not', async () => {
      const a = await issued(500_00);
      const b = await issued(500_00);
      const t = await one({ amount: 1200_00, bookingDate: '2026-05-20' });
      const settled = await run(env, 'bank_transaction.settle', { id: t.id, parts: [{ invoiceId: a['id'] }, { invoiceId: b['id'] }] });
      expect(await run(env, 'journal.documents', { id: settled['entry'].id })).toMatchObject({ settlement: true, movements: [] });
      expect(((await view(t.id))['links'][0]['documents'] as unknown[]).length).toBe(2);

      const f = await one({ amount: -6_00, bookingDate: '2026-05-22' });
      const booked = await run(env, 'bank_transaction.book', { id: f.id, booking: fee(6_00) });
      const docs = await run(env, 'journal.documents', { id: booked['entry'].id });
      expect(docs).toMatchObject({ settlement: false, invoices: [], receipts: [] });
      expect(((await view(f.id))['links'][0]['documents'])).toEqual([]);
    });
  });

  describe('bank_transaction.suggest_settlement', () => {
    const propose = (id: string, actor: Actor = user) => run(env, 'bank_transaction.suggest_settlement', { id }, actor);

    it('proposes the invoices named in the remittance, with the difference', async () => {
      const a = await issued(500_00);
      const b = await issued(500_00);
      await issued(100_00);
      const t = await one({ amount: 1198_00, bookingDate: '2026-05-20', remittance: `Zahlung ${a['number']} und ${b['number']}` });
      const out = await propose(t.id);
      expect(out['searchCut']).toBe(false);
      expect(out['proposals']).toHaveLength(1);
      expect(out['proposals'][0]).toMatchObject({ rule: 'numbers', sum: 1200_00, difference: -2_00, ambiguous: false });
      expect((out['proposals'][0].documents as Array<Record<string, unknown>>).map((document) => document['id']).sort()).toEqual([a['id'], b['id']].sort());
      expect(out['proposals'][0].documents[0]).toMatchObject({ kind: 'invoice', number: a['number'], name: 'Beispiel Handels GmbH', openAmount: 600_00 });
      expect(out['proposals'][0].strong).toBe(false);
    });

    it('proposes the customer\'s invoices that add up exactly, none for a debit, none for a single invoice', async () => {
      await run(env, 'bank_transaction.suggest_settlement', { id: (await one({ amount: 10_00, bookingDate: '2026-05-20' })).id });
      const a = await issued(100_00);
      const b = await issued(200_00);
      const t = await one({ amount: 360_00, bookingDate: '2026-05-20', counterpartyName: 'Beispiel Handels GmbH' });
      const out = await propose(t.id);
      expect(out['proposals']).toHaveLength(1);
      expect(out['proposals'][0]).toMatchObject({ rule: 'customer', sum: 360_00, difference: 0 });
      expect((out['proposals'][0].documents as Array<Record<string, unknown>>).map((document) => document['id']).sort()).toEqual([a['id'], b['id']].sort());
      expect(out['proposals'][0].strong).toBe(false);

      const debit = await one({ amount: -360_00, bookingDate: '2026-05-20', counterpartyName: 'Beispiel Handels GmbH' });
      expect(await propose(debit.id)).toEqual({ proposals: [], searchCut: false });
      const single = await one({ amount: 120_00, bookingDate: '2026-05-20', counterpartyName: 'Beispiel Handels GmbH' });
      expect((await propose(single.id))['proposals']).toEqual([]);
    });

    it('needs invoices:read for a credit and receipts:read for a debit', async () => {
      const t = await one({ amount: 360_00, bookingDate: '2026-05-20' });
      expect(await refused(env, 'bank_transaction.suggest_settlement', { id: t.id }, bankReadOnly)).toMatchObject({ reason: 'domain_error' });
      const debit = await one({ amount: -360_00, bookingDate: '2026-05-20' });
      const invoicesOnly: Actor = { type: 'user', id: 'u4', scopes: new Set(['bank:read', 'invoices:read']) };
      expect(await refused(env, 'bank_transaction.suggest_settlement', { id: debit.id }, invoicesOnly)).toMatchObject({ reason: 'domain_error' });
    });

    it('a debit whose remittance names two ready receipts: a strong numbers proposal, and settle books both as one draft', async () => {
      const r1 = await readyReceipt(100_00, 'ER-2026-101');
      const r2 = await readyReceipt(200_00, 'ER-2026-102');
      await readyReceipt(50_00, 'ER-2026-103');
      const t = await one({ amount: -360_00, bookingDate: '2026-05-20', remittance: 'Eingangsrechnungen ER-2026-101 und ER-2026-102' });
      const out = await propose(t.id);
      expect(out['proposals']).toHaveLength(1);
      expect(out['proposals'][0]).toMatchObject({ rule: 'numbers', sum: 360_00, difference: 0, ambiguous: false, strong: true });
      expect(out['proposals'][0].documents).toEqual([
        expect.objectContaining({ kind: 'receipt', id: r1, number: 'ER-2026-101', name: 'Papier Müller GmbH', openAmount: 120_00, receiptDirection: 'expense' }),
        expect.objectContaining({ kind: 'receipt', id: r2, number: 'ER-2026-102', openAmount: 240_00 }),
      ]);
      const settled = await run(env, 'bank_transaction.settle', { id: t.id, parts: [{ receiptId: r1 }, { receiptId: r2 }] });
      expect(settled['transaction']).toMatchObject({ state: 'drafted', openAmount: 0 });
      expect(((await view(t.id))['links'][0]['documents'] as unknown[]).length).toBe(2);
    });

    it('a debit: the receipts of one supplier that add up (rule customer, not strong); none for a credit; a credit with an income receipt needs receipts:read', async () => {
      await readyReceipt(100_00, 'ER-2026-201');
      await readyReceipt(200_00, 'ER-2026-202');
      const t = await one({ amount: -360_00, bookingDate: '2026-05-20', counterpartyName: 'Papier Müller GmbH' });
      const out = await propose(t.id);
      expect(out['proposals']).toHaveLength(1);
      expect(out['proposals'][0]).toMatchObject({ rule: 'customer', difference: 0, strong: false });
      // an expense receipt is not money received: a credit of the same amount finds none
      const credit = await one({ amount: 360_00, bookingDate: '2026-05-20', counterpartyName: 'Papier Müller GmbH' });
      expect((await propose(credit.id))['proposals']).toEqual([]);
    });

    it('a credit finds an invoice and an income receipt together by number; without receipts:read it finds the invoice only', async () => {
      const a = await issued(100_00);
      const captured = await run(env, 'receipt.capture', { fileName: 'scan.pdf', contentBase64: encodeBase64(samplePdf('income')), direction: 'income', kind: 'other' });
      const id = captured['receipt'].id as string;
      await run(env, 'receipt.update', {
        id,
        supplierName: 'Kunde Z',
        documentNumber: 'EIN-2026-9',
        issueDate: '2026-05-03',
        currency: 'EUR',
        netTotal: 50_00,
        taxTotal: 10_00,
        grossTotal: 60_00,
        lines: [{ description: 'Provision', accountId: (accounts['AT:ea.revenue_services'] as Account).id, taxCodeKey: 'AT:vat.standard', net: 50_00, tax: 10_00 }],
      });
      await run(env, 'receipt.mark_ready', { id });
      const t = await one({ amount: 180_00, bookingDate: '2026-05-20', remittance: `${a['number']} EIN-2026-9` });
      const out = await propose(t.id);
      expect(out['proposals'][0]).toMatchObject({ rule: 'numbers', difference: 0, strong: true });
      expect((out['proposals'][0].documents as Array<Record<string, unknown>>).map((document) => document['kind']).sort()).toEqual(['invoice', 'receipt']);
      expect((out['proposals'][0].documents as Array<Record<string, unknown>>).find((document) => document['kind'] === 'receipt')).toMatchObject({ receiptDirection: 'income' });
      const invoicesOnly: Actor = { type: 'user', id: 'u4', scopes: new Set(['bank:read', 'invoices:read']) };
      expect((await propose(t.id, invoicesOnly))['proposals']).toEqual([]);
    });
  });
});
