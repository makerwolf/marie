/**
 * Matching bank transactions to the books (ADR-0020, sections 3 to 6) over in-memory stores with the real Austrian module:
 * the derived state through draft, post, reverse and discard, invoices paid by several transactions and several invoices paid
 * by one, receipts, entries recorded by hand, bookings without a document, transfers, suggestions, and every rejection.
 * The database guards and the PostgreSQL repository are in bank-matching.db.test.ts (packages/db).
 */
import type { NewBankTransaction } from '@marie/bank';
import { encodeBase64 } from '@marie/files';
import { samplePdf } from '@marie/files/testing';
import type { Account, BankAccount } from '@marie/ledger';
import { beforeEach, describe, expect, it } from 'vitest';
import { PROFILE, agent, austria, context, refused, run, setup, user, type Env } from './invoicing-setup.js';
import type { Actor } from '@marie/core';

const bankOnly: Actor = { type: 'user', id: 'u2', scopes: new Set(['bank:read', 'bank:write']) };
const withLedger: Actor = { type: 'user', id: 'u3', scopes: new Set(['bank:read', 'bank:write', 'ledger:write']) };
const readOnly: Actor = { type: 'user', id: 'u4', scopes: new Set(['bank:read']) };

describe('bank_transaction.suggest_for_receipt (in memory, Austrian module)', () => {
  let env: Env;
  let main: BankAccount;
  let second: BankAccount;
  const accounts: Record<string, Account> = {};
  let contactId: string;

  async function seed(bankAccountId: string, rows: Array<Partial<NewBankTransaction> & { amount: number; bookingDate: string }>) {
    const file = await env.statements.insertFile({ sha256: crypto.randomUUID(), size: 1, mimeType: 'text/csv', originalName: 'statement.csv', storageKey: crypto.randomUUID(), source: 'upload', retainUntil: '2036-12-31' });
    const statement = await env.statements.insertStatement({ bankAccountId, fileId: file.id, format: 'csv', periodFrom: null, periodTo: null, openingBalance: null, closingBalance: null });
    await env.statements.markImported(statement.id, { periodFrom: null, periodTo: null, openingBalance: null, closingBalance: null, entryCount: rows.length, addedCount: rows.length, duplicateCount: 0, skippedPending: 0, skippedBeforeSeam: 0, skippedAfterSeam: 0, warnings: [] });
    const created = await env.statements.insertTransactions(
      rows.map((row) => ({ bankAccountId, statementId: statement.id, dedupeKey: crypto.randomUUID(), valueDate: null, currency: 'EUR', counterpartyName: null, counterpartyIban: null, remittance: null, endToEndId: null, bankReference: null, details: [], ...row })),
    );
    return { statement, transactions: created };
  }
  const one = async (row: Partial<NewBankTransaction> & { amount: number; bookingDate: string }, bankAccountId = main.id) => (await seed(bankAccountId, [row])).transactions[0] as { id: string; statementId: string };

  /** An issued invoice of one line: net, 20 % VAT. */
  async function issued(net: number, extra: Record<string, unknown> = {}, forContact = contactId) {
    const draft = await run(env, 'invoice.draft.create', { contactId: forContact, issueDate: '2026-05-10', serviceFrom: '2026-05-02', serviceTo: '2026-05-02', lines: [{ name: 'Fotoshooting', quantity: '1', unit: 'day', unitPrice: net }], ...extra });
    return run(env, 'invoice.issue', { id: draft['id'] });
  }
  const view = async (id: string, actor: Actor = user) => (await run(env, 'bank_transaction.get', { id }, actor))['transaction'] as Record<string, any>;
  const match = (id: string, target: Record<string, unknown>, extra: Record<string, unknown> = {}, actor: Actor = user) => run(env, 'bank_transaction.match', { id, target, ...extra }, actor);
  const book = (id: string, booking: Record<string, unknown>, extra: Record<string, unknown> = {}, actor: Actor = user) => run(env, 'bank_transaction.book', { id, booking, ...extra }, actor);
  const post = (entryId: string) => run(env, 'journal.post', { id: entryId });
  const failing = (name: string, input: unknown, actor: Actor = user) => refused(env, name, input, actor);
  const fee = (net: number, tax: number) => ({ kind: 'category', lines: [{ accountId: (accounts['AT:ea.bank_fees'] as Account).id, taxCodeKey: 'AT:vat.standard', net, tax }] });

  /** A receipt that is ready to book: one expense line, 20 % VAT. */
  async function readyReceipt(extra: Record<string, unknown> = {}, kind: 'invoice' | 'credit_note' = 'invoice') {
    const captured = await run(env, 'receipt.capture', { fileName: 'scan.pdf', contentBase64: encodeBase64(samplePdf(`r${Math.random()}`)) });
    const id = captured['receipt'].id as string;
    await run(env, 'receipt.update', {
      id,
      kind,
      supplierName: 'Papier Müller GmbH',
      documentNumber: 'ER-2026-77',
      issueDate: '2026-05-03',
      currency: 'EUR',
      netTotal: 100_00,
      taxTotal: 20_00,
      grossTotal: 120_00,
      lines: [{ description: 'Papier', accountId: (accounts['AT:ea.bank_fees'] as Account).id, taxCodeKey: 'AT:vat.standard', net: 100_00, tax: 20_00 }],
      ...extra,
    });
    await run(env, 'receipt.mark_ready', { id });
    return id;
  }

  beforeEach(async () => {
    env = setup();
    await run(env, 'chart.install_template', { locale: 'de-AT', accounts: austria.chart.template('AT:standard', '2026-03-15'), systemAccounts: austria.chart.systemAccounts('AT:standard') });
    for (const account of await env.ledger.listAccounts({ activeOnly: false })) accounts[account.templateKey ?? account.key] = account;
    await run(env, 'tax_profile.set', { validFrom: '2026-01-01', vatScheme: 'AT:standard', vatBasis: 'cash', vatFilingFrequency: 'monthly', profitVatTreatment: 'net' });
    await run(env, 'organization_profile.set', PROFILE);
    main = (await run(env, 'bank_account.create', { name: 'Girokonto', startDate: '2026-01-01' }))['bankAccount'] as BankAccount;
    second = (await run(env, 'bank_account.create', { name: 'PayPal', startDate: '2026-01-01' }))['bankAccount'] as BankAccount;
    contactId = (await run(env, 'contact.create', { name: 'Beispiel Handels GmbH', addressLine1: 'Musterstraße 12', postalCode: '1010', city: 'Wien', country: 'AT', vatId: 'ATU87654321' }))['contact'].id;
  });


  const suggestFor = (receiptId: string, extra: Record<string, unknown> = {}, actor: Actor = user) => run(env, 'bank_transaction.suggest_for_receipt', { receiptId, ...extra }, actor);
  type Out = { suggestions: Array<{ transaction: { id: string; bankAccountId: string; openAmount: number }; step: number; strong: boolean }>; collective: Array<{ transaction: { id: string }; rule: string; strong: boolean; documents: Array<{ id: string }> }>; accounts: Array<{ bankAccountId: string; lastBookingDate: string | null }>; cut: boolean };

  it('is registered as a read command and says whose texts are data', () => {
    const command = env.registry.get('bank_transaction.suggest_for_receipt');
    expect([command?.scope, command?.risk]).toEqual(['bank:read', 'read']);
    expect(command?.description).toMatch(/written by third parties/);
    expect(env.registry.problems()).toEqual([]);
  });

  it('finds the movement by number, over all active bank accounts, and marks it strong when both directions agree', async () => {
    const receiptId = await readyReceipt();
    await one({ amount: -50_00, bookingDate: '2026-05-12' });
    const hit = await one({ amount: -120_00, bookingDate: '2026-05-12', remittance: 'Zahlung ER-2026-77', counterpartyName: 'Papier Müller GmbH' }, second.id);
    const out = (await suggestFor(receiptId)) as Out;
    expect(out.suggestions.map((s) => [s.transaction.id, s.step, s.strong])).toEqual([[hit.id, 1, true]]);
    expect(out.suggestions[0]?.transaction).toMatchObject({ bankAccountId: second.id, openAmount: -120_00 });
    expect(out.accounts.map((a) => [a.bankAccountId, a.lastBookingDate]).sort()).toEqual([[main.id, '2026-05-12'], [second.id, '2026-05-12']].sort());
    expect(out.cut).toBe(false);
    // the match uses the same movement, with a supply date of its own
    const matched = await match(hit.id, { receiptId, supplyDate: '2026-05-04' });
    expect(matched['entry']).toMatchObject({ status: 'draft', entryDate: '2026-05-12' });
    expect(((await suggestFor(receiptId)) as Out).suggestions).toEqual([]);
  });

  it('is not strong when the number stands in two movements, or the forward direction names another document', async () => {
    const receiptId = await readyReceipt();
    await one({ amount: -120_00, bookingDate: '2026-05-12', remittance: 'ER-2026-77' });
    await one({ amount: -120_00, bookingDate: '2026-05-14', remittance: 'ER-2026-77 nochmal' });
    const two = (await suggestFor(receiptId)) as Out;
    expect(two.suggestions.map((s) => [s.step, s.strong])).toEqual([[1, false], [1, false]]);

    // a second ready receipt with the same number makes the forward ranking ambiguous for both movements
    const twin = await readyReceipt();
    const one_ = (await suggestFor(twin, { limit: 1 })) as Out;
    expect(one_.suggestions[0]?.strong).toBe(false);
  });

  it('proposes a movement 2 cents off as step 6, and finds it as equal once the difference is on the receipt', async () => {
    const receiptId = await readyReceipt();
    const hit = await one({ amount: -120_02, bookingDate: '2026-05-05', counterpartyName: 'Papier Müller GmbH' });
    const before = (await suggestFor(receiptId)) as Out;
    expect(before.suggestions.map((s) => [s.transaction.id, s.step, s.strong])).toEqual([[hit.id, 6, false]]);
    const forward = await run(env, 'bank_transaction.suggest', { id: hit.id });
    expect(forward['suggestions']).toMatchObject([{ id: receiptId, step: 6, strong: false, openAmount: 120_00 }]);
    expect(forward['suggestions'][0].reasons[0]).toEqual({ code: 'amount_near', open: 120_00, remaining: 120_02, difference: 2 });
    expect((await run(env, 'bank_transaction.strong_proposals', {}))['proposals']).toEqual([]);

    const category = (accounts['AT:ea.bank_fees'] as Account).id;
    await run(env, 'receipt.update', {
      id: receiptId,
      lines: [
        { description: 'Papier', accountId: category, taxCodeKey: 'AT:vat.standard', net: 100_00, tax: 20_00 },
        { description: 'Differenz', accountId: category, taxCodeKey: 'AT:vat.input.none', net: 2, tax: 0, paymentDifference: true },
      ],
    });
    await run(env, 'receipt.mark_ready', { id: receiptId });
    const after = (await suggestFor(receiptId)) as Out;
    expect(after.suggestions.map((s) => [s.step, s.strong])).toEqual([[4, true]]);
    expect((await run(env, 'bank_transaction.suggest', { id: hit.id }))['suggestions']).toMatchObject([{ id: receiptId, step: 4, strong: true, openAmount: 120_02 }]);
    const matched = await match(hit.id, { receiptId });
    expect((matched['entry'].lines as Array<{ amount: number }>).map((line) => line.amount).sort((a, b) => a - b)).toEqual([-120_02, 2, 20_00, 100_00]);
    expect((await view(hit.id))['openAmount']).toBe(0);
  });

  it('a monthly subscription of equal amounts picks the nearest date, and a rival at the same distance is no strong match', async () => {
    const receiptId = await readyReceipt({ documentNumber: 'ABO-1', supplierName: 'Abo GmbH' });
    const may = await one({ amount: -120_00, bookingDate: '2026-05-04', counterpartyName: 'Abo GmbH' });
    await one({ amount: -120_00, bookingDate: '2026-04-03', counterpartyName: 'Abo GmbH' });
    await one({ amount: -120_00, bookingDate: '2026-03-03', counterpartyName: 'Abo GmbH' });
    const out = (await suggestFor(receiptId)) as Out;
    expect(out.suggestions[0]?.transaction.id).toBe(may.id);
    expect(out.suggestions.map((s) => s.step)).toEqual([4, 4, 4]);
    expect(out.suggestions[0]?.strong).toBe(true);
    // 2026-05-03 is the issue date: a movement on 2026-05-02 is as far away as the one on 2026-05-04
    await one({ amount: -120_00, bookingDate: '2026-05-02', counterpartyName: 'Abo GmbH' });
    expect(((await suggestFor(receiptId)) as Out).suggestions.map((s) => s.strong)).toEqual([false, false, false, false]);
  });

  it('a credit note and an income receipt are found on credits only', async () => {
    const note = await readyReceipt({ documentNumber: 'GS-5' }, 'credit_note');
    const debit = await one({ amount: -120_00, bookingDate: '2026-05-12', remittance: 'GS-5' });
    const credit = await one({ amount: 120_00, bookingDate: '2026-05-12', remittance: 'GS-5' });
    expect(((await suggestFor(note)) as Out).suggestions.map((s) => s.transaction.id)).toEqual([credit.id]);
    expect(debit.id).not.toBe(credit.id);
  });

  it('finds a receipt in a foreign currency by its number only', async () => {
    const usd = await readyReceipt({ currency: 'USD', netTotal: 100_00, taxTotal: 0, grossTotal: 100_00, documentNumber: 'USD-2026-9', lines: [{ description: 'Software', accountId: (accounts['AT:ea.bank_fees'] as Account).id, taxCodeKey: 'AT:vat.out_of_scope.no_supply', net: 100_00, tax: 0 }] });
    await one({ amount: -100_00, bookingDate: '2026-05-12' });
    const byNumber = await one({ amount: -92_00, bookingDate: '2026-05-12', remittance: 'USD-2026-9' });
    const out = (await suggestFor(usd)) as Out;
    expect(out.suggestions.map((s) => [s.transaction.id, s.step, s.strong])).toEqual([[byNumber.id, 2, false]]);
  });

  it('leaves out ignored, covered, before-start movements and those of an inactive account', async () => {
    const receiptId = await readyReceipt();
    const ignored = await one({ amount: -120_00, bookingDate: '2026-05-12' });
    await run(env, 'bank_transaction.ignore', { id: ignored.id, reason: 'doppelt' });
    const early = await one({ amount: -120_00, bookingDate: '2025-12-30' });
    const covered = await one({ amount: -120_00, bookingDate: '2026-05-12' });
    await match(covered.id, { receiptId: await readyReceipt({ documentNumber: 'X-1' }) });
    const gone = await one({ amount: -120_00, bookingDate: '2026-05-12' }, second.id);
    await run(env, 'bank_account.update', { id: second.id, active: false });
    const out = (await suggestFor(receiptId)) as Out;
    expect(out.suggestions.map((s) => s.transaction.id)).toEqual([]);
    expect(out.accounts.map((a) => a.bankAccountId)).toEqual([main.id]);
    expect([early.id, gone.id]).toHaveLength(2);
  });

  it('looks at a receipt in review as if it were ready: the same movement, strong', async () => {
    const receiptId = await readyReceipt();
    await run(env, 'receipt.update', { id: receiptId, supplierName: 'Papier Müller GmbH' });
    const receipt = (await run(env, 'receipt.get', { id: receiptId })) as Record<string, any>;
    expect(receipt['status']).toBe('needs_review');
    const hit = await one({ amount: -120_00, bookingDate: '2026-05-12', remittance: 'Zahlung ER-2026-77', counterpartyName: 'Papier Müller GmbH' });
    const out = (await suggestFor(receiptId)) as Out;
    expect(out.suggestions.map((s) => [s.transaction.id, s.step, s.strong])).toEqual([[hit.id, 1, true]]);
  });

  it('answers empty for a receipt that is not ready or booked, and refuses an unknown one', async () => {
    const captured = await run(env, 'receipt.capture', { fileName: 'scan.pdf', contentBase64: encodeBase64(samplePdf('x')) });
    await one({ amount: -120_00, bookingDate: '2026-05-12' });
    const draft = (await suggestFor(captured['receipt'].id)) as Out;
    expect(draft.suggestions).toEqual([]);
    expect(draft.accounts).toHaveLength(2);
    expect(await failing('bank_transaction.suggest_for_receipt', { receiptId: crypto.randomUUID() })).toMatchObject({ code: 'unknown_receipt' });
    expect(await failing('bank_transaction.suggest_for_receipt', { receiptId: captured['receipt'].id }, readOnly)).toMatchObject({ code: 'missing_scope' });
  });

  it('proposes a payment that covers several documents, strong when every number is named', async () => {
    const first = await readyReceipt({ documentNumber: 'ER-1001' });
    const second_ = await readyReceipt({ documentNumber: 'ER-1002' });
    const t = await one({ amount: -240_00, bookingDate: '2026-05-12', remittance: 'ER-1001 ER-1002' });
    const out = (await suggestFor(first)) as Out;
    expect(out.collective).toHaveLength(1);
    expect(out.collective[0]).toMatchObject({ rule: 'numbers', strong: true, transaction: { id: t.id } });
    expect(out.collective[0]?.documents.map((d) => d.id).sort()).toEqual([first, second_].sort());
    // a strong collective payment replaces the strong single suggestion
    expect(out.suggestions.every((s) => !s.strong)).toBe(true);
  });

  it('does not leak open invoices or customer names in collective suggestions without invoices:read (H-6)', async () => {
    const note = await readyReceipt({ documentNumber: 'GS-99' }, 'credit_note');
    const inv = await issued(100_00);
    const invNumber = inv['number'] as string;
    const invId = inv['id'] as string;
    await one({ amount: 240_00, bookingDate: '2026-05-12', remittance: `GS-99 ${invNumber}` });

    const withoutInvoicesRead: Actor = { type: 'user', id: 'u5', scopes: new Set(['bank:read', 'receipts:read']) };
    const scopedOut = (await suggestFor(note, {}, withoutInvoicesRead)) as Out;
    expect(scopedOut.collective).toEqual([]);
    expect(JSON.stringify(scopedOut.collective)).not.toContain(invNumber);
    expect(JSON.stringify(scopedOut)).not.toContain(invId);
    expect(JSON.stringify(scopedOut)).not.toContain('Beispiel Handels GmbH');

    const withInvoicesRead: Actor = { type: 'user', id: 'u6', scopes: new Set(['bank:read', 'receipts:read', 'invoices:read']) };
    const fullOut = (await suggestFor(note, {}, withInvoicesRead)) as Out;
    expect(fullOut.collective).toHaveLength(1);
    expect(fullOut.collective[0]?.documents.map((d) => d.id).sort()).toEqual([note, invId].sort());
  });
});
