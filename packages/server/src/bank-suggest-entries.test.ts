/**
 * `bank_transaction.suggest_entries` over in-memory stores with the real Austrian module: the entries booked before their statement
 * was imported (a receipt, an invoice payment recorded by hand, a manual entry) are found for the open movement, ranked like the
 * documents, and left out when `bank_transaction.match {entryId}` would refuse them. The database query is in bank-matching.db.test.ts.
 */
import type { NewBankTransaction } from '@marie/bank';
import { encodeBase64 } from '@marie/files';
import { samplePdf } from '@marie/files/testing';
import type { Account, BankAccount } from '@marie/ledger';
import { beforeEach, describe, expect, it } from 'vitest';
import { PROFILE, austria, refused, run, setup, user, type Env } from './invoicing-setup.js';
import type { Actor } from '@marie/core';

const bankOnly: Actor = { type: 'user', id: 'u2', scopes: new Set(['bank:read', 'bank:write']) };

type Found = {
  entryId: string;
  sequenceNo: number | null;
  entryDate: string;
  status: 'draft' | 'posted';
  description: string;
  sourceType: string;
  documents: Array<{ kind: string; id: string; number: string | null; name: string | null }>;
  moved: number;
  free: number;
  linkAmount: number;
  step: number | null;
  reasons: Array<{ code: string }>;
  strong: boolean;
};
type Out = { remaining: number; entries: Found[]; cut: boolean };

describe('bank_transaction.suggest_entries (in memory, Austrian module)', () => {
  let env: Env;
  let main: BankAccount;
  let second: BankAccount;
  const accounts: Record<string, Account> = {};
  let contactId: string;

  async function seed(bankAccountId: string, rows: Array<Partial<NewBankTransaction> & { amount: number; bookingDate: string }>) {
    const file = await env.statements.insertFile({ sha256: crypto.randomUUID(), size: 1, mimeType: 'text/csv', originalName: 'statement.csv', storageKey: crypto.randomUUID(), source: 'upload', retainUntil: '2036-12-31' });
    const statement = await env.statements.insertStatement({ bankAccountId, fileId: file.id, format: 'csv', periodFrom: null, periodTo: null, openingBalance: null, closingBalance: null });
    await env.statements.markImported(statement.id, { periodFrom: null, periodTo: null, openingBalance: null, closingBalance: null, entryCount: rows.length, addedCount: rows.length, duplicateCount: 0, skippedPending: 0, skippedBeforeSeam: 0, skippedAfterSeam: 0, warnings: [] });
    return env.statements.insertTransactions(
      rows.map((row) => ({ bankAccountId, statementId: statement.id, dedupeKey: crypto.randomUUID(), valueDate: null, currency: 'EUR', counterpartyName: null, counterpartyIban: null, remittance: null, endToEndId: null, bankReference: null, details: [], ...row })),
    );
  }
  const one = async (row: Partial<NewBankTransaction> & { amount: number; bookingDate: string }, bankAccountId = main.id) => (await seed(bankAccountId, [row]))[0] as { id: string };
  const suggest = (id: string, extra: Record<string, unknown> = {}, actor: Actor = user) => run(env, 'bank_transaction.suggest_entries', { id, ...extra }, actor) as Promise<Out>;
  const match = (id: string, target: Record<string, unknown>) => run(env, 'bank_transaction.match', { id, target });
  const post = (entryId: string) => run(env, 'journal.post', { id: entryId });

  async function readyReceipt(extra: Record<string, unknown> = {}) {
    const captured = await run(env, 'receipt.capture', { fileName: 'scan.pdf', contentBase64: encodeBase64(samplePdf(`r${Math.random()}`)) });
    const id = captured['receipt'].id as string;
    await run(env, 'receipt.update', {
      id,
      kind: 'invoice',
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
  const bookEarly = async (receiptId: string, paymentDate = '2026-05-12', bankAccountId = main.id) => (await run(env, 'receipt.book', { id: receiptId, paymentDate, paymentAccount: 'bank', bankAccountId }))['entry'] as { id: string };

  async function handPaid(amount: number, paymentDate = '2026-05-18', bankAccountId?: string) {
    const draft = await run(env, 'invoice.draft.create', { contactId, issueDate: '2026-05-10', serviceFrom: '2026-05-02', serviceTo: '2026-05-02', lines: [{ name: 'Fotoshooting', quantity: '1', unit: 'day', unitPrice: 1000_00 }] });
    const invoice = await run(env, 'invoice.issue', { id: draft['id'] });
    const paid = await run(env, 'invoice.record_payment', { id: invoice['id'], paymentDate, amount, account: 'bank', ...(bankAccountId !== undefined && { bankAccountId }) });
    return { invoice, entry: paid['entry'] as { id: string } };
  }
  const manual = async (amount: number, description: string, entryDate = '2026-05-10', ledgerAccountId = main.ledgerAccountId) =>
    (
      await run(env, 'journal.draft.create', {
        entryDate,
        description,
        lines: [
          { accountId: ledgerAccountId, amount, currency: 'EUR' },
          { accountId: (accounts['AT:ea.bank_fees'] as Account).id, amount: -amount, currency: 'EUR' },
        ],
      })
    )['id'] as string;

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

  it('is a read command that says to check before booking, that nothing is linked, and whose texts are data', () => {
    const command = env.registry.get('bank_transaction.suggest_entries');
    expect([command?.scope, command?.risk]).toEqual(['bank:read', 'read']);
    expect(command?.description).toMatch(/avoid booking twice/);
    expect(command?.description).toMatch(/Nothing is linked/);
    expect(command?.description).toMatch(/written by third parties/);
    expect(env.registry.problems()).toEqual([]);
  });

  it('finds a receipt that was booked before its statement was imported, strong by number and amount, and the link takes it', async () => {
    const receiptId = await readyReceipt();
    const entry = await bookEarly(receiptId);
    const t = await one({ amount: -120_00, bookingDate: '2026-05-13', remittance: 'Zahlung ER-2026-77', counterpartyName: 'Papier Müller GmbH' });
    const out = await suggest(t.id);
    expect(out.remaining).toBe(-120_00);
    expect(out.entries).toHaveLength(1);
    expect(out.entries[0]).toMatchObject({
      entryId: entry.id,
      sequenceNo: null,
      entryDate: '2026-05-12',
      status: 'draft',
      sourceType: 'receipt',
      documents: [{ kind: 'receipt', id: receiptId, number: 'ER-2026-77', name: 'Papier Müller GmbH' }],
      moved: -120_00,
      free: -120_00,
      linkAmount: -120_00,
      step: 1,
      strong: true,
    });
    expect(out.entries[0]?.reasons.map((reason) => reason.code)).toEqual(expect.arrayContaining(['number_in_remittance', 'amount_equal', 'date_distance']));
    await match(t.id, { entryId: entry.id });
    // linked: nothing left to find, and the transaction is covered
    expect((await suggest(t.id)).entries).toEqual([]);
  });

  describe('documents need the scope of their kind (H-6 decision)', () => {
    const ledgerOnly: Actor = { type: 'user', id: 'u5', scopes: new Set(['bank:read', 'ledger:read']) };
    const withReceipts: Actor = { type: 'user', id: 'u6', scopes: new Set(['bank:read', 'ledger:read', 'receipts:read']) };
    const withInvoices: Actor = { type: 'user', id: 'u7', scopes: new Set(['bank:read', 'ledger:read', 'invoices:read']) };

    it('gives and searches the documents of a receipt only with receipts:read', async () => {
      const receiptId = await readyReceipt({ paymentHints: { reference: 'REF-SECRET-1' } });
      const entry = await bookEarly(receiptId);
      const t = await one({ amount: -120_00, bookingDate: '2026-05-13', remittance: 'Zahlung ER-2026-77 REF-SECRET-1', counterpartyName: 'Papier Müller GmbH' });
      const full = await suggest(t.id);
      expect(full.entries[0]).toMatchObject({ entryId: entry.id, step: 1, strong: true, documents: [{ kind: 'receipt', number: 'ER-2026-77', name: 'Papier Müller GmbH' }] });
      // a window of 90 days around the date does not need a text; the far transaction needs one
      const far = await one({ amount: -5_00, bookingDate: '2026-12-30' });
      // the payment reference is a field of the receipt only (the description of the entry is ledger data, as journal.list shows it to every reader of the ledger)
      const text = 'REF-SECRET-1';
      expect((await suggest(far.id, { text }, withReceipts)).entries.map((found) => found.entryId)).toEqual([entry.id]);
      expect((await suggest(far.id, { text }, ledgerOnly)).entries).toEqual([]);
      expect((await suggest(far.id, { text }, withInvoices)).entries).toEqual([]);
      expect((await suggest(far.id, { text }, withReceipts)).entries.map((found) => found.entryId)).toEqual([entry.id]);
      for (const actor of [ledgerOnly, withInvoices]) {
        const out = await suggest(t.id, {}, actor);
        expect(out.entries).toHaveLength(1);
        expect(out.entries[0]).toMatchObject({ entryId: entry.id, documents: [] });
        expect(out.entries[0]?.step).not.toBe(1);
        expect(JSON.stringify(out.entries[0]?.reasons)).not.toMatch(/REF-SECRET/);
        expect(JSON.stringify(out.entries[0]?.reasons)).not.toMatch(/number_in_remittance|number_differs/);
      }
      const seen = await suggest(t.id, {}, withReceipts);
      expect(seen.entries[0]).toMatchObject({ step: 1, strong: true, documents: [{ kind: 'receipt', number: 'ER-2026-77' }] });
    });

    it('gives and searches the documents of an invoice only with invoices:read', async () => {
      const { invoice, entry } = await handPaid(1200_00);
      await post(entry.id);
      const t = await one({ amount: 1200_00, bookingDate: '2026-05-21', remittance: `Rechnung ${invoice['number']}`, counterpartyName: 'Beispiel Handels GmbH' });
      expect((await suggest(t.id)).entries[0]).toMatchObject({ entryId: entry.id, step: 1, strong: true, documents: [{ kind: 'invoice', number: invoice['number'] }] });
      expect((await suggest(t.id, {}, withInvoices)).entries[0]).toMatchObject({ step: 1, documents: [{ kind: 'invoice', number: invoice['number'] }] });
      for (const actor of [ledgerOnly, withReceipts]) {
        const out = await suggest(t.id, {}, actor);
        expect(out.entries).toHaveLength(1);
        expect(out.entries[0]).toMatchObject({ entryId: entry.id, documents: [] });
        expect(out.entries[0]?.step).not.toBe(1);
        expect(JSON.stringify(out.entries[0]?.reasons)).not.toMatch(/number_in_remittance|number_differs/);
      }
    });

    it('says so in the description', () => {
      expect(env.registry.get('bank_transaction.suggest_entries')?.description).toMatch(/invoices:read.*receipts:read|receipts:read.*invoices:read/);
    });
  });

  it('marks no entry strong when a text is searched (L-3)', async () => {
    const receiptId = await readyReceipt();
    await bookEarly(receiptId);
    const t = await one({ amount: -120_00, bookingDate: '2026-05-13', remittance: 'Zahlung ER-2026-77', counterpartyName: 'Papier Müller GmbH' });
    expect((await suggest(t.id)).entries[0]?.strong).toBe(true);
    const searched = await suggest(t.id, { text: 'ER-2026-77' });
    expect(searched.entries).toHaveLength(1);
    expect(searched.entries.every((found) => !found.strong)).toBe(true);
  });

  it('finds an invoice payment recorded by hand, with the number of the posted entry, and a credit only for a credit', async () => {
    const { invoice, entry } = await handPaid(1200_00);
    await post(entry.id);
    const credit = await one({ amount: 1200_00, bookingDate: '2026-05-20', counterpartyName: 'Beispiel Handels GmbH', remittance: 'Danke' });
    const out = await suggest(credit.id);
    expect(out.entries).toHaveLength(1);
    expect(out.entries[0]).toMatchObject({ entryId: entry.id, status: 'posted', sourceType: 'document', moved: 1200_00, free: 1200_00, step: 4, strong: true });
    expect(out.entries[0]?.sequenceNo).toEqual(expect.any(Number));
    expect(out.entries[0]?.documents).toEqual([{ kind: 'invoice', id: invoice['id'], number: invoice['number'], name: 'Beispiel Handels GmbH' }]);
    // the invoice number in the remittance makes it step 1
    const named = await one({ amount: 1200_00, bookingDate: '2026-05-21', remittance: `Rechnung ${invoice['number']}` });
    expect((await suggest(named.id)).entries[0]).toMatchObject({ step: 1, strong: true });
    // money going out does not find it
    const debit = await one({ amount: -1200_00, bookingDate: '2026-05-20' });
    expect((await suggest(debit.id)).entries).toEqual([]);
  });

  it('finds a manual entry by its amount (step 5, never strong), and by its text without the date window', async () => {
    const draftId = await manual(-30_00, 'Kontoführung Mai', '2026-05-10');
    const t = await one({ amount: -30_00, bookingDate: '2026-05-31' });
    const out = await suggest(t.id);
    expect(out.entries).toEqual([expect.objectContaining({ entryId: draftId, step: 5, strong: false, sourceType: 'manual', documents: [], description: 'Kontoführung Mai' })]);

    // far away in time and of another amount: only the text finds it
    const far = await manual(-77_00, 'Sonderspesen Dezember', '2025-12-20');
    const other = await one({ amount: -30_00, bookingDate: '2026-05-31' });
    expect((await suggest(other.id)).entries.map((entry) => entry.entryId)).toEqual([draftId]);
    const byText = await suggest(other.id, { text: 'sonderspesen' });
    expect(byText.entries).toEqual([expect.objectContaining({ entryId: far, step: null, strong: false, linkAmount: -30_00, free: -77_00 })]);
  });

  it('searches the number, the party and the amount of the entry, every word must hit, accents are ignored', async () => {
    const receiptId = await readyReceipt();
    const entry = await bookEarly(receiptId, '2026-01-12');
    const t = await one({ amount: -999_00, bookingDate: '2026-05-31' });
    expect((await suggest(t.id)).entries).toEqual([]);
    for (const text of ['ER-2026-77', 'papier muller', 'Müller papier', '120,00', 'ER-2026-77 120,00']) {
      expect((await suggest(t.id, { text })).entries.map((found) => found.entryId), text).toEqual([entry.id]);
    }
    expect((await suggest(t.id, { text: 'ER-2026-77 119,00' })).entries).toEqual([]);
    expect((await suggest(t.id, { text: 'nothing like it' })).entries).toEqual([]);
    expect((await suggest(t.id, { text: '   ' })).entries).toEqual([]);
  });

  it('leaves out what match would refuse: other bank account, reversed, reversal, wrong direction, linked to this transaction', async () => {
    const t = await one({ amount: 1200_00, bookingDate: '2026-05-20' });
    const onSecond = await handPaid(1200_00, '2026-05-18', second.id);
    expect((await suggest(t.id)).entries).toEqual([]);

    const { entry } = await handPaid(1200_00);
    await post(entry.id);
    expect((await suggest(t.id)).entries.map((found) => found.entryId)).toEqual([entry.id]);
    const reversal = await run(env, 'journal.reverse', { id: entry.id });
    expect((await suggest(t.id)).entries).toEqual([]);
    expect((await suggest(t.id, { text: 'Beispiel' })).entries.map((found) => found.entryId)).not.toContain(reversal['id']);

    const out = await one({ amount: -1200_00, bookingDate: '2026-05-20' });
    const incoming = await handPaid(1200_00);
    expect((await suggest(out.id)).entries).toEqual([]);

    // the entry is on the PayPal account: its own transaction finds it
    const paypal = await one({ amount: 1200_00, bookingDate: '2026-05-20' }, second.id);
    expect((await suggest(paypal.id)).entries.map((found) => found.entryId)).toEqual([onSecond.entry.id]);
    await match(paypal.id, { entryId: onSecond.entry.id });
    expect((await suggest(paypal.id)).entries).toEqual([]);
    expect(incoming.entry.id).not.toBe(entry.id);
  });

  it('gives the free part of a partly linked entry and leaves out a fully linked one', async () => {
    const { entry } = await handPaid(1200_00);
    await post(entry.id);
    const first = await one({ amount: 500_00, bookingDate: '2026-05-20' });
    await match(first.id, { entryId: entry.id });
    // 700 are free: an amount of 900 fits no step, an amount of 700 is equal to the free part
    const bigger = await one({ amount: 900_00, bookingDate: '2026-05-21' });
    expect((await suggest(bigger.id)).entries).toEqual([]);
    expect((await suggest(bigger.id, { text: 'Beispiel' })).entries[0]).toMatchObject({ entryId: entry.id, free: 700_00, linkAmount: 700_00, step: null });
    const second_ = await one({ amount: 700_00, bookingDate: '2026-05-21' });
    const out = await suggest(second_.id);
    expect(out.entries[0]).toMatchObject({ entryId: entry.id, moved: 1200_00, free: 700_00, linkAmount: 700_00, step: 5 });
    expect(out.entries[0]?.reasons.find((reason) => reason.code === 'amount_equal')).toBeDefined();
    await match(second_.id, { entryId: entry.id });
    const third = await one({ amount: 50_00, bookingDate: '2026-05-22' });
    expect((await suggest(third.id)).entries).toEqual([]);
    expect((await suggest(third.id, { text: 'Beispiel' })).entries).toEqual([]);
  });

  it('links at most what is left of the transaction', async () => {
    const draftId = await manual(-300_00, 'Sammelzahlung', '2026-05-10');
    const t = await one({ amount: -100_00, bookingDate: '2026-05-12' });
    expect((await suggest(t.id, { text: 'Sammel' })).entries[0]).toMatchObject({ entryId: draftId, free: -300_00, linkAmount: -100_00 });
  });

  it('only entries within 90 days of the booking date without a text', async () => {
    const near = await manual(-30_00, 'Nahe', '2026-03-10');
    await manual(-30_00, 'Ferne', '2026-01-02');
    const t = await one({ amount: -30_00, bookingDate: '2026-06-01' });
    expect((await suggest(t.id)).entries.map((found) => found.entryId)).toEqual([near]);
    expect((await suggest(t.id, { text: 'ferne' })).entries.map((found) => found.description)).toEqual(['Ferne']);
  });

  it('two entries of the same amount at once make none of them strong; limit cuts the list', async () => {
    const one_ = await manual(-30_00, 'Eins', '2026-05-10');
    const two = await manual(-30_00, 'Zwei', '2026-05-14');
    const t = await one({ amount: -30_00, bookingDate: '2026-05-12' });
    const out = await suggest(t.id);
    expect(out.entries.map((found) => [found.step, found.strong])).toEqual([[5, false], [5, false]]);
    expect([one_, two]).toContain(out.entries[0]?.entryId);
    expect((await suggest(t.id, { limit: 1 })).entries).toHaveLength(1);
  });

  it('has nothing for an ignored, covered or unknown transaction, and needs the ledger read scope', async () => {
    const draftId = await manual(-30_00, 'Gebühr', '2026-05-10');
    const t = await one({ amount: -30_00, bookingDate: '2026-05-12' });
    expect((await suggest(t.id)).entries).toHaveLength(1);
    expect(await refused(env, 'bank_transaction.suggest_entries', { id: t.id }, bankOnly)).toMatchObject({ code: 'missing_scope' });
    expect(await refused(env, 'bank_transaction.suggest_entries', { id: crypto.randomUUID() })).toMatchObject({ code: 'unknown_transaction' });

    const ignored = await one({ amount: -30_00, bookingDate: '2026-05-12' });
    await run(env, 'bank_transaction.ignore', { id: ignored.id, reason: 'x' });
    expect((await suggest(ignored.id)).entries).toEqual([]);

    await match(t.id, { entryId: draftId });
    const covered = await suggest(t.id);
    expect(covered).toMatchObject({ remaining: 0, entries: [] });
  });
});
