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

describe('bank matching (in memory, Austrian module)', () => {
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

  it('registers consistently with the scopes and risk classes of the brief', () => {
    expect(env.registry.problems()).toEqual([]);
    const byName = Object.fromEntries(env.registry.list().filter((c) => /^bank_transaction\./.test(c.name)).map((c) => [c.name, [c.scope, c.risk]]));
    expect(byName).toMatchObject({
      'bank_transaction.match': ['bank:write', 'draft'],
      'bank_transaction.unmatch': ['bank:write', 'draft'],
      'bank_transaction.book': ['bank:write', 'draft'],
      'bank_transaction.suggest': ['bank:read', 'read'],
    });
    for (const name of ['bank_transaction.list', 'bank_transaction.get', 'bank_transaction.suggest', 'bank_transaction.match', 'bank_transaction.book', 'bank_transaction.unmatch']) {
      expect(env.registry.get(name)?.description, name).toMatch(/third parties|written by third parties/);
    }
    expect(env.registry.get('bank_transaction.unmatch')?.description).toMatch(/journal\.draft\.discard/);
    expect(env.registry.get('bank_transaction.unmatch')?.description).toMatch(/journal\.reverse/);
  });

  describe('money that comes back without a document', () => {
    const lineOn = (key: string, taxCodeKey: string, net: number, tax = 0) => ({ kind: 'category', lines: [{ accountId: (accounts[key] as Account).id, taxCodeKey, net, tax }] });
    const balanceOf = async (key: string) => {
      const account = accounts[key] as Account;
      const entries = await Promise.all((await env.ledger.listEntries({ status: 'posted', limit: 100 })).map((entry) => env.ledger.getEntry(entry.id)));
      return entries.flatMap((entry) => entry?.lines ?? []).filter((line) => line.accountId === account.id).reduce((sum, line) => sum + line.amount, 0);
    };

    it('a levy paid twice and paid back once: a credit takes the expense back with a negative line, and the levy counts once', async () => {
      const levy = (net: number) => lineOn('AT:ea.memberships', 'AT:vat.input.none', net);
      for (const bookingDate of ['2026-05-10', '2026-05-11']) await post((await book((await one({ amount: -100_00, bookingDate })).id, levy(100_00)))['entry'].id);
      const back = await one({ amount: 100_00, bookingDate: '2026-05-20' });
      const refund = await book(back.id, levy(-100_00));
      expect(refund['transaction']).toMatchObject({ state: 'drafted', matchedAmount: 100_00, openAmount: 0 });
      expect(refund['entry']).toMatchObject({ entryDate: '2026-05-20' });
      await post(refund['entry'].id);
      expect(await balanceOf('AT:ea.memberships')).toBe(100_00);
    });

    it('goods sent back: the input tax goes back in the period of the refund, not in that of the purchase', async () => {
      const goods = (net: number, tax: number) => lineOn('AT:ea.bank_fees', 'AT:vat.standard', net, tax);
      await post((await book((await one({ amount: -120_00, bookingDate: '2026-05-12' })).id, goods(100_00, 20_00)))['entry'].id);
      const refund = await book((await one({ amount: 120_00, bookingDate: '2026-06-02' })).id, goods(-100_00, -20_00));
      expect(refund['entry'].lines).toEqual([
        expect.objectContaining({ amount: -100_00, tax: expect.objectContaining({ code: 'AT:vat.standard', baseAmount: -100_00, amount: -20_00, pointDate: '2026-06-02' }) }),
        expect.objectContaining({ amount: -20_00 }),
        expect.objectContaining({ accountId: main.ledgerAccountId, amount: 120_00 }),
      ]);
      await post(refund['entry'].id);
      expect(await balanceOf('AT:ea.bank_fees')).toBe(0);
      expect(await balanceOf('AT:sys.vat_input')).toBe(0);
    });

    it('income paid back: a debit takes the income and its VAT back', async () => {
      const refund = await book((await one({ amount: -120_00, bookingDate: '2026-06-02' })).id, lineOn('AT:ea.revenue_other', 'AT:vat.standard', -100_00, -20_00));
      expect(refund['entry'].lines.map((line: { amount: number }) => line.amount)).toEqual([100_00, 20_00, -120_00]);
    });

    it('refuses the wrong sign and lines of both sides; a settlement takes a refund as a part', async () => {
      const credit = await one({ amount: 100_00, bookingDate: '2026-05-20' });
      expect(await failing('bank_transaction.book', { id: credit.id, booking: lineOn('AT:ea.memberships', 'AT:vat.input.none', 100_00) })).toMatchObject({ code: 'amount_mismatch' });
      expect(await failing('bank_transaction.book', { id: credit.id, booking: lineOn('AT:ea.revenue_other', 'AT:vat.standard', -100_00) })).toMatchObject({ code: 'amount_mismatch' });
      const debit = await one({ amount: -100_00, bookingDate: '2026-05-20' });
      expect(await failing('bank_transaction.book', { id: debit.id, booking: lineOn('AT:ea.memberships', 'AT:vat.input.none', -100_00) })).toMatchObject({ code: 'amount_mismatch' });
      const mixed = { kind: 'category', lines: [...lineOn('AT:ea.memberships', 'AT:vat.input.none', -40_00).lines, ...lineOn('AT:ea.revenue_other', 'AT:vat.standard', 50_00, 10_00).lines] };
      expect(await failing('bank_transaction.book', { id: credit.id, booking: mixed })).toMatchObject({ code: 'wrong_category_kind' });
      const settled = await run(env, 'bank_transaction.settle', {
        id: credit.id,
        parts: [
          { booking: lineOn('AT:ea.memberships', 'AT:vat.input.none', -40_00), amount: 40_00 },
          { booking: lineOn('AT:ea.revenue_other', 'AT:vat.standard', 50_00, 10_00), amount: 60_00 },
        ],
      });
      expect(settled['transaction']).toMatchObject({ state: 'drafted', openAmount: 0 });
    });
  });

  describe('an invoice paid by a transaction: the state follows the entry', () => {
    it('a transaction that names the number of a settled advance invoice is suggested for the final invoice; the advance invoice itself takes nothing more (ADR-0023)', async () => {
      const advance = await run(env, 'invoice.issue', {
        id: (await run(env, 'invoice.draft.create', { contactId, kind: 'advance', issueDate: '2026-05-10', serviceFrom: '2026-06-01', serviceTo: '2026-06-30', lines: [{ name: 'Anzahlung', quantity: '1', unit: 'piece', unitPrice: 500_00 }] }))['id'],
      });
      const first = await one({ amount: 600_00, bookingDate: '2026-05-12', remittance: `Anzahlung ${advance['number']}` });
      await post((await match(first.id, { invoiceId: advance['id'] }))['entry'].id);
      const final = await run(env, 'invoice.issue', {
        id: (await run(env, 'invoice.draft.create', { contactId, kind: 'final', advanceInvoiceIds: [advance['id']], issueDate: '2026-06-15', serviceFrom: '2026-06-01', serviceTo: '2026-06-30', lines: [{ name: 'Fotoshooting', quantity: '1', unit: 'piece', unitPrice: 1500_00 }] }))['id'],
      });
      expect(final).toMatchObject({ amountDue: 1200_00, openAmount: 1200_00 });
      expect((await run(env, 'invoice.get', { id: advance['id'] }))['document']).toMatchObject({ status: 'settled', openAmount: 0 });
      const rest = await one({ amount: 1200_00, bookingDate: '2026-06-30', remittance: `Rest zu ${advance['number']}` });
      const suggestions = (await run(env, 'bank_transaction.suggest', { id: rest.id }))['suggestions'];
      expect(suggestions[0]).toMatchObject({ kind: 'invoice', id: final['id'], openAmount: 1200_00, step: 1 });
      expect(suggestions.map((candidate: { id: string }) => candidate.id)).not.toContain(advance['id']);
      expect(await failing('bank_transaction.match', { id: rest.id, target: { invoiceId: advance['id'] } })).toMatchObject({ code: 'settled_by_final_invoice' });
      await post((await match(rest.id, { invoiceId: final['id'] }))['entry'].id);
      expect((await run(env, 'invoice.get', { id: final['id'] }))['document']).toMatchObject({ status: 'paid', openAmount: 0, paidAmount: 1200_00 });
    });

    it('open, drafted, matched on posting, open again on reversal; the invoice follows', async () => {
      const invoice = await issued(1000_00);
      const t = await one({ amount: 1200_00, bookingDate: '2026-05-20', counterpartyName: 'Beispiel Handels GmbH', remittance: `Rechnung ${invoice['number']}` });
      expect((await view(t.id))).toMatchObject({ state: 'open', matchedAmount: 0, openAmount: 1200_00, links: [] });

      const suggested = (await run(env, 'bank_transaction.suggest', { id: t.id }))['suggestions'];
      expect(suggested[0]).toMatchObject({ kind: 'invoice', id: invoice['id'], number: invoice['number'], openAmount: 1200_00, step: 1 });
      expect(suggested[0].reasons.map((r: { code: string }) => r.code)).toEqual(['number_in_remittance', 'amount_equal', 'name_close', 'date_distance']);
      expect(suggested.map((s: { strong: boolean }) => s.strong)).toEqual([true]);

      const matched = await match(t.id, { invoiceId: invoice['id'] });
      expect(matched['transaction']).toMatchObject({ state: 'drafted', matchedAmount: 1200_00, openAmount: 0 });
      const entry = matched['entry'];
      expect(entry).toMatchObject({ status: 'draft', entryDate: '2026-05-20' });
      expect(entry.lines.find((l: { accountId: string }) => l.accountId === main.ledgerAccountId)).toMatchObject({ amount: 1200_00 });
      expect(matched['transaction'].links).toEqual([
        expect.objectContaining({ entryId: entry.id, entryStatus: 'draft', amount: 1200_00, invoice: { id: invoice['id'], number: invoice['number'] }, receiptId: null }),
      ]);
      expect((await run(env, 'invoice.get', { id: invoice['id'] }))['document']['payments'][0]).toMatchObject({ bankAccountId: main.id, paymentDate: '2026-05-20' });

      await post(entry.id);
      expect(await view(t.id)).toMatchObject({ state: 'matched', links: [expect.objectContaining({ entryStatus: 'posted' })] });
      expect((await run(env, 'invoice.get', { id: invoice['id'] }))['document']['status']).toBe('paid');

      const reversal = await run(env, 'journal.reverse', { id: entry.id });
      const after = await view(t.id);
      expect(after).toMatchObject({ state: 'open', matchedAmount: 0, openAmount: 1200_00 });
      // the link to the reversed entry stays as history, marked so
      expect(after.links).toEqual([expect.objectContaining({ entryId: entry.id, entryStatus: 'reversed' })]);
      expect(reversal['reversesEntryId']).toBe(entry.id);
      expect((await run(env, 'invoice.get', { id: invoice['id'] }))['document']['status']).toBe('issued');
      // and the transaction can be matched again
      const again = await match(t.id, { invoiceId: invoice['id'] });
      expect(again['transaction']).toMatchObject({ state: 'drafted', matchedAmount: 1200_00 });
    });

    it('discarding the draft frees the transaction and removes the link', async () => {
      const invoice = await issued(1000_00);
      const t = await one({ amount: 1200_00, bookingDate: '2026-05-20' });
      const matched = await match(t.id, { invoiceId: invoice['id'] }, { paymentDate: '2026-05-21' });
      expect(matched['entry'].entryDate).toBe('2026-05-21');
      await run(env, 'journal.draft.discard', { id: matched['entry'].id });
      expect(await view(t.id)).toMatchObject({ state: 'open', links: [], matchedAmount: 0 });
    });

    it('an invoice paid by two transactions, and one transaction paying two invoices', async () => {
      const big = await issued(1000_00);
      const small = await issued(250_00);
      const t1 = await one({ amount: 500_00, bookingDate: '2026-05-20' });
      const t2 = await one({ amount: 1000_00, bookingDate: '2026-05-21' });

      // 500 of 1200: the transaction is covered, the invoice is not
      const first = await match(t1.id, { invoiceId: big['id'] });
      expect(first['transaction']).toMatchObject({ state: 'drafted', matchedAmount: 500_00 });
      // the second transaction (1000) pays the rest of the first invoice (700) by default and then the second invoice (300): one transaction, two entries
      const toBig = await match(t2.id, { invoiceId: big['id'] });
      expect(toBig['transaction']).toMatchObject({ state: 'open', matchedAmount: 700_00, openAmount: 300_00 });
      const toSmall = await match(t2.id, { invoiceId: small['id'] });
      expect(toSmall['transaction']).toMatchObject({ state: 'drafted', matchedAmount: 1000_00, openAmount: 0 });
      expect(toSmall['transaction'].links.map((l: { amount: number; invoice: { number: string } }) => [l.amount, l.invoice.number])).toEqual([[700_00, big['number']], [300_00, small['number']]]);

      await post(first['entry'].id);
      expect(await view(t1.id)).toMatchObject({ state: 'matched' });
      await post(toBig['entry'].id);
      expect(await view(t2.id)).toMatchObject({ state: 'drafted' });
      await post(toSmall['entry'].id);
      expect(await view(t2.id)).toMatchObject({ state: 'matched' });
      expect((await run(env, 'invoice.get', { id: big['id'] }))['document']['status']).toBe('paid');
      expect((await run(env, 'invoice.get', { id: small['id'] }))['document']['status']).toBe('paid');
    });

    it('a debit is matched to an invoice as a refund: negative entry on the bank account, the invoice goes back; a credit is refused as a refund', async () => {
      const invoice = await issued(1000_00);
      const paid = await match((await one({ amount: 1200_00, bookingDate: '2026-05-20' })).id, { invoiceId: invoice['id'] });
      await post(paid['entry'].id);
      const out = await one({ amount: -400_00, bookingDate: '2026-06-02' });
      const credit = await one({ amount: 100_00, bookingDate: '2026-06-02' });
      expect(await failing('bank_transaction.match', { id: credit.id, target: { invoiceId: invoice['id'], refund: true } })).toMatchObject({ code: 'wrong_direction' });
      expect(await failing('bank_transaction.match', { id: out.id, target: { invoiceId: invoice['id'], refund: true, amount: 500_00 } })).toMatchObject({ code: 'amount_exceeds_remaining' });
      const refunded = await match(out.id, { invoiceId: invoice['id'], refund: true });
      expect(refunded['transaction']).toMatchObject({ state: 'drafted', matchedAmount: -400_00, openAmount: 0 });
      expect(refunded['entry'].lines.find((l: { accountId: string }) => l.accountId === main.ledgerAccountId)).toMatchObject({ amount: -400_00 });
      await post(refunded['entry'].id);
      expect(await view(out.id)).toMatchObject({ state: 'matched' });
      expect((await run(env, 'invoice.get', { id: invoice['id'] }))['document']).toMatchObject({ status: 'partly_paid', paidAmount: 800_00 });
    });

    it('takes an explicit amount, refuses more than is left or open, and a debit', async () => {
      const invoice = await issued(1000_00);
      const t = await one({ amount: 500_00, bookingDate: '2026-05-20' });
      const debit = await one({ amount: -50_00, bookingDate: '2026-05-20' });
      expect(await failing('bank_transaction.match', { id: t.id, target: { invoiceId: invoice['id'], amount: 600_00 } })).toMatchObject({ reason: 'domain_error', code: 'amount_exceeds_remaining' });
      expect((await failing('bank_transaction.match', { id: t.id, target: { invoiceId: invoice['id'], amount: 600_00 } })).details).toMatch(/600\.00.*500\.00/);
      expect(await failing('bank_transaction.match', { id: debit.id, target: { invoiceId: invoice['id'] } })).toMatchObject({ code: 'wrong_direction' });
      const bigger = await one({ amount: 2000_00, bookingDate: '2026-05-20' });
      expect(await failing('bank_transaction.match', { id: bigger.id, target: { invoiceId: invoice['id'], amount: 1300_00 } })).toMatchObject({ code: 'overpayment' });
      const partly = await match(t.id, { invoiceId: invoice['id'], amount: 200_00 });
      expect(partly['transaction']).toMatchObject({ state: 'open', matchedAmount: 200_00, openAmount: 300_00 });
      expect(await failing('bank_transaction.match', { id: t.id, target: { invoiceId: crypto.randomUUID() } })).toMatchObject({ code: 'unknown_invoice' });
    });

    it('refuses a transaction that is ignored, before the start date, or covered; a draft invoice, and a tax point in a submitted period', async () => {
      const invoice = await issued(1000_00);
      const ignored = await one({ amount: 1200_00, bookingDate: '2026-05-20' });
      await run(env, 'bank_transaction.ignore', { id: ignored.id, reason: 'private' });
      expect(await failing('bank_transaction.match', { id: ignored.id, target: { invoiceId: invoice['id'] } })).toMatchObject({ code: 'transaction_ignored' });
      const before = await one({ amount: 1200_00, bookingDate: '2025-12-30' });
      expect(await failing('bank_transaction.match', { id: before.id, target: { invoiceId: invoice['id'] } })).toMatchObject({ code: 'transaction_before_start' });
      const covered = await one({ amount: 1200_00, bookingDate: '2026-05-20' });
      await match(covered.id, { invoiceId: invoice['id'] });
      expect(await failing('bank_transaction.match', { id: covered.id, target: { invoiceId: invoice['id'] } })).toMatchObject({ code: 'transaction_covered' });

      const draft = await run(env, 'invoice.draft.create', { contactId, issueDate: '2026-05-10', serviceFrom: '2026-05-02', serviceTo: '2026-05-02', lines: [{ name: 'x', unitPrice: 100_00 }] });
      const other = await one({ amount: 120_00, bookingDate: '2026-05-21' });
      expect(await failing('bank_transaction.match', { id: other.id, target: { invoiceId: draft['id'] } })).toMatchObject({ code: 'wrong_status' });

      // a submitted VAT period of June: a payment dated in it is refused, whatever the transaction says
      const form = austria.forms.versions('2026-06-10').find((version) => version.purpose === 'periodic_vat_return');
      const filing = await env.filings.create({ formKey: (form as { formKey: string }).formKey, formVersion: (form as { version: string }).version, periodKind: 'month', periodStart: '2026-06-01', periodEnd: '2026-06-30', lines: [], summary: [], diagnostics: { problems: [] } as never, correctsFilingId: null, actor: { type: 'user', id: 'u1' } });
      await env.filings.markSubmitted(filing.id, { submittedOn: '2026-07-10', actor: { type: 'user', id: 'u1' } });
      const june = await one({ amount: 120_00, bookingDate: '2026-06-12' });
      const second = await issued(100_00);
      expect(await failing('bank_transaction.match', { id: june.id, target: { invoiceId: second['id'] } })).toMatchObject({ code: 'period_filed' });
      expect(await failing('bank_transaction.match', { id: other.id, target: { invoiceId: second['id'] }, paymentDate: '2026-06-30' })).toMatchObject({ code: 'period_filed' });
      expect(await failing('bank_transaction.book', { id: june.id, booking: { kind: 'private' } })).toMatchObject({ code: 'period_filed' });
      expect(await failing('bank_transaction.book', { id: june.id, booking: { kind: 'tax_office' } })).toMatchObject({ code: 'period_filed' });
      expect(await view(june.id)).toMatchObject({ state: 'open', links: [] });
    });
  });

  describe('scopes beyond bank:write', () => {
    it('invoices, entries and bookings need ledger:write, receipts receipts:write; bank:read may suggest', async () => {
      const invoice = await issued(1000_00);
      const receiptId = await readyReceipt();
      const credit = await one({ amount: 1200_00, bookingDate: '2026-05-20' });
      const debit = await one({ amount: -120_00, bookingDate: '2026-05-20' });
      const forbidden = (result: { code?: string; details?: string }) => expect(result).toMatchObject({ reason: 'domain_error', code: 'missing_scope' });
      forbidden(await failing('bank_transaction.match', { id: credit.id, target: { invoiceId: invoice['id'] } }, bankOnly));
      forbidden(await failing('bank_transaction.match', { id: credit.id, target: { entryId: crypto.randomUUID() } }, bankOnly));
      forbidden(await failing('bank_transaction.match', { id: debit.id, target: { receiptId } }, withLedger));
      forbidden(await failing('bank_transaction.book', { id: debit.id, booking: { kind: 'private' } }, bankOnly));
      expect((await failing('bank_transaction.match', { id: credit.id, target: { invoiceId: invoice['id'] } }, bankOnly)).details).toMatch(/Forbidden.*ledger:write/);
      expect(await failing('bank_transaction.match', { id: credit.id, target: { invoiceId: invoice['id'] } }, readOnly)).toMatchObject({ reason: 'forbidden' });
      expect((await run(env, 'bank_transaction.suggest', { id: credit.id }, readOnly))['suggestions']).toHaveLength(1);
      // nothing was stored by the refusals
      expect(await view(credit.id)).toMatchObject({ state: 'open', links: [] });
      // an agent with the scopes may; the entry is a draft that a person posts
      const asAgent: Actor = { ...agent, scopes: new Set([...agent.scopes, 'bank:read', 'bank:write']) };
      expect((await match(credit.id, { invoiceId: invoice['id'] }, {}, asAgent))['entry']).toMatchObject({ status: 'draft' });
    });
  });

  describe('a receipt paid by a transaction', () => {
    it('books the receipt whole, as receipt.book does, and links the entry; reversal frees both', async () => {
      const receiptId = await readyReceipt();
      const t = await one({ amount: -120_00, bookingDate: '2026-05-12', counterpartyName: 'Papier Müller GmbH', remittance: 'ER-2026-77' });
      const suggested = (await run(env, 'bank_transaction.suggest', { id: t.id }))['suggestions'];
      expect(suggested[0]).toMatchObject({ kind: 'receipt', id: receiptId, number: 'ER-2026-77', openAmount: 120_00, step: 1 });

      const matched = await match(t.id, { receiptId });
      expect(matched['entry']).toMatchObject({ status: 'draft', entryDate: '2026-05-12', sourceType: 'receipt' });
      expect(matched['transaction']).toMatchObject({ state: 'drafted', matchedAmount: -120_00, openAmount: 0 });
      expect(matched['transaction'].links[0]).toMatchObject({ amount: -120_00, receiptId, invoice: null });
      const receipt = (await run(env, 'receipt.get', { id: receiptId }))['receipt'] ?? (await run(env, 'receipt.get', { id: receiptId }));
      expect(receipt).toMatchObject({ status: 'ready', journalEntryId: matched['entry'].id });
      await post(matched['entry'].id);
      expect(await view(t.id)).toMatchObject({ state: 'matched' });
      expect((await run(env, 'receipt.get', { id: receiptId }))['status']).toBe('booked');
      await run(env, 'journal.reverse', { id: matched['entry'].id });
      expect(await view(t.id)).toMatchObject({ state: 'open' });
      expect((await run(env, 'receipt.get', { id: receiptId }))['status']).toBe('ready');
    });

    it('takes the booking text that was given, or the default; refuses a blank or too long one', async () => {
      const first = await readyReceipt();
      const second = await readyReceipt();
      const a = await one({ amount: -120_00, bookingDate: '2026-05-12' });
      const b = await one({ amount: -120_00, bookingDate: '2026-05-13' });
      expect(await failing('bank_transaction.match', { id: a.id, target: { receiptId: first, description: '   ' } })).toMatchObject({ reason: 'invalid_input' });
      expect(await failing('bank_transaction.match', { id: a.id, target: { receiptId: first, description: 'x'.repeat(501) } })).toMatchObject({ reason: 'invalid_input' });
      expect(await view(a.id)).toMatchObject({ state: 'open', links: [] });
      expect((await match(a.id, { receiptId: first }))['entry'].description).toBe('Papier Müller GmbH ER-2026-77');
      const named = await match(b.id, { receiptId: second, description: ' Papier für Frau Mustermann ' });
      expect(named['entry'].description).toBe('Papier für Frau Mustermann');
    });

    it('a credit note needs a credit; an expense needs a debit; the amounts are named when they do not fit', async () => {
      const expense = await readyReceipt();
      const note = await readyReceipt({ documentNumber: 'GS-5' }, 'credit_note');
      const credit = await one({ amount: 120_00, bookingDate: '2026-05-12' });
      const debit = await one({ amount: -120_00, bookingDate: '2026-05-12' });
      const small = await one({ amount: -50_00, bookingDate: '2026-05-12' });
      const wrong = await failing('bank_transaction.match', { id: credit.id, target: { receiptId: expense } });
      expect(wrong).toMatchObject({ code: 'wrong_direction' });
      expect(wrong.details).toMatch(/-120\.00.*120\.00/);
      expect(await failing('bank_transaction.match', { id: debit.id, target: { receiptId: note } })).toMatchObject({ code: 'wrong_direction' });
      const tooSmall = await failing('bank_transaction.match', { id: small.id, target: { receiptId: expense } });
      expect(tooSmall).toMatchObject({ code: 'amount_exceeds_remaining' });
      expect(tooSmall.details).toMatch(/-120\.00.*-50\.00/);
      const matched = await match(credit.id, { receiptId: note });
      expect(matched['transaction']).toMatchObject({ state: 'drafted', matchedAmount: 120_00 });
      // a transaction that is partly covered leaves a smaller remainder for the next receipt
      expect(await failing('bank_transaction.match', { id: credit.id, target: { receiptId: note } })).toMatchObject({ code: 'transaction_covered' });
    });

    it('refuses a receipt that is not ready or booked already, and one that is unknown', async () => {
      const captured = await run(env, 'receipt.capture', { fileName: 'scan.pdf', contentBase64: encodeBase64(samplePdf('x')) });
      const t = await one({ amount: -120_00, bookingDate: '2026-05-12' });
      expect(await failing('bank_transaction.match', { id: t.id, target: { receiptId: captured['receipt'].id } })).toMatchObject({ code: 'wrong_status' });
      const ready = await readyReceipt();
      await match(t.id, { receiptId: ready });
      const t2 = await one({ amount: -120_00, bookingDate: '2026-05-13' });
      expect(await failing('bank_transaction.match', { id: t2.id, target: { receiptId: ready } })).toMatchObject({ code: 'already_booked' });
      expect(await failing('bank_transaction.match', { id: t2.id, target: { receiptId: crypto.randomUUID() } })).toMatchObject({ code: 'not_found' });
    });
  });

  describe('an income receipt (ADR-0045)', () => {
    /** An income receipt that is ready: one income line, 20 % VAT, a document of another party. */
    async function readyIncomeReceipt(extra: Record<string, unknown> = {}, kind: 'other' | 'self_billing' = 'other') {
      const captured = await run(env, 'receipt.capture', { fileName: 'payout.pdf', contentBase64: encodeBase64(samplePdf(`i${Math.random()}`)), direction: 'income', kind });
      const id = captured['receipt'].id as string;
      await run(env, 'receipt.update', {
        id,
        supplierName: 'Plattform GmbH',
        documentNumber: 'GS-2026-5',
        issueDate: '2026-05-03',
        currency: 'EUR',
        netTotal: 100_00,
        taxTotal: 20_00,
        grossTotal: 120_00,
        lines: [{ description: 'Auszahlung', accountId: (accounts['AT:ea.revenue_services'] as Account).id, taxCodeKey: 'AT:vat.standard', net: 100_00, tax: 20_00 }],
        ...extra,
      });
      await run(env, 'receipt.mark_ready', { id });
      return id;
    }

    it('books as income received: bank debit, income and output VAT credit; posting books the receipt, reversing frees it', async () => {
      const receiptId = await readyIncomeReceipt({}, 'self_billing');
      const t = await one({ amount: 120_00, bookingDate: '2026-05-12', counterpartyName: 'Plattform GmbH', remittance: 'GS-2026-5' });
      const suggested = (await run(env, 'bank_transaction.suggest', { id: t.id }))['suggestions'];
      expect(suggested[0]).toMatchObject({ kind: 'receipt', id: receiptId, number: 'GS-2026-5', openAmount: 120_00, step: 1 });

      const matched = await match(t.id, { receiptId });
      expect(matched['entry']).toMatchObject({ status: 'draft', entryDate: '2026-05-12', sourceType: 'receipt' });
      expect(matched['transaction']).toMatchObject({ state: 'drafted', matchedAmount: 120_00, openAmount: 0 });
      const lines = matched['entry'].lines as Array<{ accountId: string; amount: number; tax?: { code: string; amount: number } }>;
      expect(lines.find((line) => line.accountId === (accounts['AT:ea.revenue_services'] as Account).id)).toMatchObject({ amount: -100_00, tax: { code: 'AT:vat.standard', amount: 20_00 } });
      expect(lines.find((line) => line.accountId === main.ledgerAccountId)).toMatchObject({ amount: 120_00 });
      expect(lines.reduce((sum, line) => sum + line.amount, 0)).toBe(0);
      expect(lines).toHaveLength(3);
      expect(await run(env, 'receipt.get', { id: receiptId })).toMatchObject({ status: 'ready', journalEntryId: matched['entry'].id, direction: 'income' });

      await post(matched['entry'].id);
      expect(await view(t.id)).toMatchObject({ state: 'matched' });
      expect((await run(env, 'receipt.get', { id: receiptId }))['status']).toBe('booked');
      await run(env, 'journal.reverse', { id: matched['entry'].id });
      expect(await view(t.id)).toMatchObject({ state: 'open' });
      expect(await run(env, 'receipt.get', { id: receiptId })).toMatchObject({ status: 'ready', journalEntryId: null });
    });

    it('needs a credit; an expense receipt needs a debit; each refusal names the case', async () => {
      const income = await readyIncomeReceipt();
      const expense = await readyReceipt();
      const debit = await one({ amount: -120_00, bookingDate: '2026-05-12' });
      const credit = await one({ amount: 120_00, bookingDate: '2026-05-12' });
      const wrongIncome = await failing('bank_transaction.match', { id: debit.id, target: { receiptId: income } });
      expect(wrongIncome).toMatchObject({ code: 'wrong_direction' });
      expect(wrongIncome.details).toMatch(/income receipt.*money received.*debit/);
      const wrongExpense = await failing('bank_transaction.match', { id: credit.id, target: { receiptId: expense } });
      expect(wrongExpense).toMatchObject({ code: 'wrong_direction' });
      expect(wrongExpense.details).toMatch(/income receipt/);
      // a debit lists the expense receipt only, a credit the income receipt only
      const forDebit = (await run(env, 'bank_transaction.suggest', { id: debit.id }))['suggestions'].map((s: { id: string }) => s.id);
      const forCredit = (await run(env, 'bank_transaction.suggest', { id: credit.id }))['suggestions'].map((s: { id: string }) => s.id);
      expect(forDebit).toContain(expense);
      expect(forDebit).not.toContain(income);
      expect(forCredit).toContain(income);
      expect(forCredit).not.toContain(expense);
    });

    it('can be part of a settlement with an invoice, in one entry that moves money received', async () => {
      const invoice = await issued(100_00);
      const receiptId = await readyIncomeReceipt();
      const t = await one({ amount: 240_00, bookingDate: '2026-05-12' });
      const settled = await run(env, 'bank_transaction.settle', { id: t.id, parts: [{ invoiceId: invoice['id'] }, { receiptId }] });
      expect(settled['transaction']).toMatchObject({ state: 'drafted', matchedAmount: 240_00 });
      const lines = settled['entry'].lines as Array<{ accountId: string; amount: number; receiptId?: string }>;
      expect(lines.filter((line) => line.accountId === main.ledgerAccountId).reduce((sum, line) => sum + line.amount, 0)).toBe(240_00);
      expect(lines.some((line) => line.receiptId === receiptId)).toBe(true);
      await post(settled['entry'].id);
      expect((await run(env, 'receipt.get', { id: receiptId }))['status']).toBe('booked');
      expect((await run(env, 'invoice.get', { id: invoice['id'] }))['document']).toMatchObject({ status: 'paid' });
    });

    it('in a foreign currency (slice 3): found by its number, matched to a credit with the amount that arrived, refused for a debit, and part of a settlement with its amount', async () => {
      const receiptId = await readyIncomeReceipt({ currency: 'USD' });
      const credit = await one({ amount: 96_00, bookingDate: '2026-05-12', remittance: 'GS-2026-5' });
      const suggested = (await run(env, 'bank_transaction.suggest', { id: credit.id }))['suggestions'];
      expect(suggested[0]).toMatchObject({ kind: 'receipt', id: receiptId, receiptDirection: 'income', currency: 'USD', step: 2 });
      const debit = await one({ amount: -96_00, bookingDate: '2026-05-12' });
      expect(await failing('bank_transaction.match', { id: debit.id, target: { receiptId, vatRate: '1.25' } })).toMatchObject({ code: 'wrong_direction' });

      // the amount of the link is what arrived for the whole document (here: what the credit leaves open); 20.00 USD tax at 1.25 is 16.00 EUR
      const matched = await match(credit.id, { receiptId, vatRate: '1.25' });
      expect(matched['entry'].lines.map((line: { amount: number }) => line.amount)).toEqual([-80_00, -16_00, 96_00]);
      expect(matched['entry'].lines.at(-1)).toMatchObject({ accountId: main.ledgerAccountId });
      expect(matched['transaction']).toMatchObject({ state: 'drafted', matchedAmount: 96_00, openAmount: 0 });
      expect(await run(env, 'receipt.get', { id: receiptId })).toMatchObject({ journalEntryId: matched['entry'].id, fx: { vatRate: '1.25000000', paidBase: 96_00 } });

      // a settlement takes it with the amount of the bank account (no default), and not without
      const other = await readyIncomeReceipt({ currency: 'USD' });
      const invoice = await issued(100_00);
      const second = await one({ amount: 216_00, bookingDate: '2026-05-13' });
      expect(await failing('bank_transaction.settle', { id: second.id, parts: [{ invoiceId: invoice['id'] }, { receiptId: other }] })).toMatchObject({ code: 'amount_mismatch' });
      const previewed = await run(env, 'bank_transaction.settle_preview', { id: second.id, parts: [{ invoiceId: invoice['id'] }, { receiptId: other }] });
      expect(previewed['canSettle']).toBe(false);
      expect(previewed['parts'][1]).toMatchObject({ kind: 'receipt', bankAmount: null, problem: { code: 'amount_mismatch' } });
      const settled = await run(env, 'bank_transaction.settle', { id: second.id, parts: [{ invoiceId: invoice['id'] }, { receiptId: other, amount: 96_00, vatRate: '1.25' }] });
      expect(settled['transaction']).toMatchObject({ state: 'drafted', matchedAmount: 216_00, openAmount: 0 });
      const bankLines = settled['entry'].lines.filter((line: { accountId: string }) => line.accountId === main.ledgerAccountId);
      expect(bankLines.map((line: { amount: number }) => line.amount).reduce((sum: number, amount: number) => sum + amount, 0)).toBe(216_00);
      expect(settled['entry'].lines.reduce((sum: number, line: { amount: number }) => sum + line.amount, 0)).toBe(0);
      expect(await run(env, 'receipt.get', { id: other })).toMatchObject({ journalEntryId: settled['entry'].id, fx: { vatRate: '1.25000000', paidBase: 96_00 } });

      // a receipt in the currency of the bank account takes no amount and no rate
      const plain = await readyIncomeReceipt();
      const third = await one({ amount: 120_00, bookingDate: '2026-05-14' });
      expect(await failing('bank_transaction.settle', { id: third.id, parts: [{ receiptId: plain, amount: 120_00 }, { booking: { kind: 'private' }, amount: -1_00 }] })).toMatchObject({ code: 'amount_mismatch' });
    });
  });

  describe('an entry that exists already', () => {
    async function handPaid(amount: number, bankAccountId?: string) {
      const invoice = await issued(1000_00);
      const paid = await run(env, 'invoice.record_payment', { id: invoice['id'], paymentDate: '2026-05-18', amount, account: 'bank', ...(bankAccountId !== undefined && { bankAccountId }) });
      return { invoice, entry: paid['entry'] };
    }

    it('links a payment recorded by hand, whole or in parts, and takes the transactions to the entry', async () => {
      const { invoice, entry } = await handPaid(1200_00);
      await post(entry.id);
      const t1 = await one({ amount: 500_00, bookingDate: '2026-05-20' });
      const t2 = await one({ amount: 900_00, bookingDate: '2026-05-21' });
      const first = await match(t1.id, { entryId: entry.id });
      expect(first['transaction']).toMatchObject({ state: 'matched', matchedAmount: 500_00, links: [expect.objectContaining({ entryId: entry.id, entryStatus: 'posted', invoice: { id: invoice['id'], number: invoice['number'] } })] });
      // 700 of the entry are free: the default is the smaller of 900 and 700
      const second = await match(t2.id, { entryId: entry.id });
      expect(second['transaction']).toMatchObject({ state: 'open', matchedAmount: 700_00, openAmount: 200_00 });
      const t3 = await one({ amount: 10_00, bookingDate: '2026-05-22' });
      expect(await failing('bank_transaction.match', { id: t3.id, target: { entryId: entry.id } })).toMatchObject({ code: 'amount_exceeds_entry' });
      expect(await failing('bank_transaction.match', { id: t1.id, target: { entryId: entry.id } })).toMatchObject({ code: 'transaction_covered' });
    });

    it('refuses an explicit amount above what is left, above what the entry has free, and a link twice', async () => {
      const { entry } = await handPaid(300_00);
      const t = await one({ amount: 1000_00, bookingDate: '2026-05-20' });
      expect(await failing('bank_transaction.match', { id: t.id, target: { entryId: entry.id, amount: 400_00 } })).toMatchObject({ code: 'amount_exceeds_entry' });
      const done = await match(t.id, { entryId: entry.id, amount: 100_00 });
      expect(done['transaction']).toMatchObject({ state: 'open', matchedAmount: 100_00 });
      expect(await failing('bank_transaction.match', { id: t.id, target: { entryId: entry.id } })).toMatchObject({ code: 'already_linked' });
      const small = await one({ amount: 50_00, bookingDate: '2026-05-20' });
      expect(await failing('bank_transaction.match', { id: small.id, target: { entryId: entry.id, amount: 80_00 } })).toMatchObject({ code: 'amount_exceeds_remaining' });
    });

    it('refuses an opening entry', async () => {
      const draft = await env.ledger.createDraft({
        entryDate: '2026-05-01',
        description: 'Eröffnung',
        sourceType: 'opening',
        lines: [
          { accountId: main.ledgerAccountId, amount: 700_00, currency: 'EUR' },
          { accountId: (accounts['AT:ea.bank_fees'] as Account).id, amount: -700_00, currency: 'EUR' },
        ],
      });
      const t = await one({ amount: 700_00, bookingDate: '2026-05-20' });
      expect(await failing('bank_transaction.match', { id: t.id, target: { entryId: draft.id } })).toMatchObject({ code: 'entry_not_linkable' });
    });

    it('refuses a reversed entry, a reversal, an entry of another bank account, the wrong direction and an unknown entry', async () => {
      const { entry } = await handPaid(1200_00);
      await post(entry.id);
      const reversal = await run(env, 'journal.reverse', { id: entry.id });
      const t = await one({ amount: 1200_00, bookingDate: '2026-05-20' });
      expect(await failing('bank_transaction.match', { id: t.id, target: { entryId: entry.id } })).toMatchObject({ code: 'entry_not_linkable' });
      expect(await failing('bank_transaction.match', { id: t.id, target: { entryId: reversal['id'] } })).toMatchObject({ code: 'entry_not_linkable' });
      expect(await failing('bank_transaction.match', { id: t.id, target: { entryId: crypto.randomUUID() } })).toMatchObject({ code: 'unknown_entry' });

      const onSecond = await handPaid(1200_00, second.id);
      expect(await failing('bank_transaction.match', { id: t.id, target: { entryId: onSecond.entry.id } })).toMatchObject({ code: 'entry_not_linkable' });
      const paypal = await one({ amount: 1200_00, bookingDate: '2026-05-20' }, second.id);
      expect((await match(paypal.id, { entryId: onSecond.entry.id }))['transaction']).toMatchObject({ state: 'drafted' });
      // money going out against an entry that took money in
      const out = await one({ amount: -1200_00, bookingDate: '2026-05-20' });
      const fresh = await handPaid(1200_00);
      expect(await failing('bank_transaction.match', { id: out.id, target: { entryId: fresh.entry.id } })).toMatchObject({ code: 'wrong_direction' });
    });
  });

  describe('unmatch', () => {
    it('removes the link and leaves the entry; a link that is not there is refused', async () => {
      const invoice = await issued(1000_00);
      const t = await one({ amount: 1200_00, bookingDate: '2026-05-20' });
      const matched = await match(t.id, { invoiceId: invoice['id'] });
      const entryId = matched['entry'].id as string;
      expect(await failing('bank_transaction.unmatch', { id: t.id, entryId: crypto.randomUUID() })).toMatchObject({ code: 'link_not_found' });
      const out = await run(env, 'bank_transaction.unmatch', { id: t.id, entryId });
      expect(out['transaction']).toMatchObject({ state: 'open', links: [] });
      expect((await run(env, 'journal.get', { id: entryId }))).toMatchObject({ status: 'draft' });
      expect((await run(env, 'invoice.get', { id: invoice['id'] }))['document']['payments']).toHaveLength(1);
      // the same entry can be linked again by hand
      expect((await match(t.id, { entryId }))['transaction']).toMatchObject({ state: 'drafted' });
    });
  });

  describe('booking without a document', () => {
    it('books bank fees to a category: an expense for a debit, income for a credit, gross equal to what is left', async () => {
      const t = await one({ amount: -3_60, bookingDate: '2026-05-31', counterpartyName: 'Bank', remittance: 'Kontoführung Mai' });
      const booked = await book(t.id, fee(3_00, 60));
      expect(booked['entry']).toMatchObject({ status: 'draft', entryDate: '2026-05-31', description: 'Bank – Kontoführung Mai', sourceType: 'manual' });
      expect(booked['entry'].lines.find((l: { accountId: string }) => l.accountId === main.ledgerAccountId)).toMatchObject({ amount: -3_60 });
      expect(booked['transaction']).toMatchObject({ state: 'drafted', matchedAmount: -3_60 });
      await post(booked['entry'].id);
      expect(await view(t.id)).toMatchObject({ state: 'matched' });

      const interest = await one({ amount: 12_00, bookingDate: '2026-05-31' });
      const income = await book(interest.id, { kind: 'category', lines: [{ accountId: (accounts['AT:ea.revenue_services'] as Account).id, taxCodeKey: 'AT:vat.standard', net: 10_00, tax: 2_00 }], description: 'Zinsen' });
      expect(income['entry']).toMatchObject({ description: 'Zinsen' });
      expect(income['transaction']).toMatchObject({ state: 'drafted', matchedAmount: 12_00 });
    });

    it('refuses lines that do not add up to what is left, or point the wrong way', async () => {
      const t = await one({ amount: -3_60, bookingDate: '2026-05-31' });
      const off = await failing('bank_transaction.book', { id: t.id, booking: fee(3_00, 0) });
      expect(off).toMatchObject({ code: 'amount_mismatch' });
      expect(off.details).toMatch(/-3\.00.*-3\.60/);
      // lines that would pay money in against a debit come to the wrong sign, which the amounts show
      expect(await failing('bank_transaction.book', { id: t.id, booking: fee(-3_00, -60) })).toMatchObject({ code: 'amount_mismatch' });
      expect(await failing('bank_transaction.book', { id: t.id, booking: { kind: 'category', lines: [{ accountId: (accounts['AT:ea.bank_fees'] as Account).id, taxCodeKey: 'AT:vat.nonsense', net: 3_00, tax: 60 }] } })).toMatchObject({ code: 'tax_code_not_valid' });
      expect(await view(t.id)).toMatchObject({ state: 'open', links: [] });
      // what is left is what counts: a receipt that covers 120.00 of a debit of 150.00 leaves 30.00 for a fee
      const big = await one({ amount: -150_00, bookingDate: '2026-05-31' });
      await match(big.id, { receiptId: await readyReceipt() });
      const rest = await book(big.id, fee(25_00, 5_00));
      expect(rest['entry'].lines.find((l: { accountId: string }) => l.accountId === main.ledgerAccountId)).toMatchObject({ amount: -30_00 });
      expect(rest['transaction']).toMatchObject({ state: 'drafted', matchedAmount: -150_00, links: [expect.anything(), expect.anything()] });
    });

    it('books a private withdrawal and a private deposit as plain entries against the private account', async () => {
      const out = await one({ amount: -200_00, bookingDate: '2026-05-05', counterpartyName: 'Bankomat', remittance: 'Behebung' });
      const withdrawal = await book(out.id, { kind: 'private' }, { paymentDate: '2026-05-06' });
      const privateId = (accounts['AT:eq.private'] ?? (await env.ledger.listAccounts({ activeOnly: false })).find((a) => a.systemRole === 'private')) as Account;
      expect(withdrawal['entry']).toMatchObject({ entryDate: '2026-05-06', description: 'Bankomat – Behebung' });
      expect(withdrawal['entry'].lines).toEqual([
        { accountId: main.ledgerAccountId, amount: -200_00, currency: 'EUR' },
        { accountId: privateId.id, amount: 200_00, currency: 'EUR' },
      ]);
      const inn = await one({ amount: 80_00, bookingDate: '2026-05-07' });
      const deposit = await book(inn.id, { kind: 'private', description: 'Einlage' });
      expect(deposit['entry'].lines.map((l: { amount: number }) => l.amount)).toEqual([80_00, -80_00]);
      expect(deposit['transaction']).toMatchObject({ state: 'drafted' });
      await post(withdrawal['entry'].id);
      expect(await view(out.id)).toMatchObject({ state: 'matched' });
    });

    it('books a payment to the tax office: the VAT part on the VAT account, the rest on the private account, without tax lines', async () => {
      const accountsNow = await env.ledger.listAccounts({ activeOnly: false });
      const role = (name: string) => accountsNow.find((a) => a.systemRole === name) as Account;
      const vatPayable = role('vat_payable');
      const privateAccount = role('private');
      const whole = await one({ amount: -300_00, bookingDate: '2026-05-05', counterpartyName: 'Finanzamt', remittance: 'USt 03/2026' });
      const all = await book(whole.id, { kind: 'tax_office' });
      expect(all['entry'].lines).toEqual([
        { accountId: main.ledgerAccountId, amount: -300_00, currency: 'EUR' },
        { accountId: vatPayable.id, amount: 300_00, currency: 'EUR' },
      ]);
      expect(all['transaction']).toMatchObject({ state: 'drafted', openAmount: 0 });
      await post(all['entry'].id);
      expect(await view(whole.id)).toMatchObject({ state: 'matched' });

      const split = await one({ amount: -500_00, bookingDate: '2026-05-06' });
      const part = await book(split.id, { kind: 'tax_office', vatAmount: 120_00, description: 'USt und ESt-Vorauszahlung' });
      expect(part['entry']).toMatchObject({ description: 'USt und ESt-Vorauszahlung' });
      expect(part['entry'].lines).toEqual([
        { accountId: main.ledgerAccountId, amount: -500_00, currency: 'EUR' },
        { accountId: vatPayable.id, amount: 120_00, currency: 'EUR' },
        { accountId: privateAccount.id, amount: 380_00, currency: 'EUR' },
      ]);

      const none = await one({ amount: -200_00, bookingDate: '2026-05-07' });
      expect((await book(none.id, { kind: 'tax_office', vatAmount: 0 }))['entry'].lines).toEqual([
        { accountId: main.ledgerAccountId, amount: -200_00, currency: 'EUR' },
        { accountId: privateAccount.id, amount: 200_00, currency: 'EUR' },
      ]);
    });

    it('books a refund from the tax office with the opposite signs', async () => {
      const accountsNow = await env.ledger.listAccounts({ activeOnly: false });
      const role = (name: string) => accountsNow.find((a) => a.systemRole === name) as Account;
      const credit = await one({ amount: 450_00, bookingDate: '2026-05-08', counterpartyName: 'Finanzamt' });
      const refund = await book(credit.id, { kind: 'tax_office', vatAmount: 100_00 });
      expect(refund['entry'].lines).toEqual([
        { accountId: main.ledgerAccountId, amount: 450_00, currency: 'EUR' },
        { accountId: role('vat_payable').id, amount: -100_00, currency: 'EUR' },
        { accountId: role('private').id, amount: -350_00, currency: 'EUR' },
      ]);
      expect(refund['entry'].lines.reduce((sum: number, l: { amount: number }) => sum + l.amount, 0)).toBe(0);
    });

    it('refuses a VAT part outside 0 and the amount that is left, and a negative one', async () => {
      const t = await one({ amount: -100_00, bookingDate: '2026-05-09' });
      expect(await failing('bank_transaction.book', { id: t.id, booking: { kind: 'tax_office', vatAmount: 100_01 } })).toMatchObject({ code: 'amount_mismatch' });
      expect(await failing('bank_transaction.book', { id: t.id, booking: { kind: 'tax_office', vatAmount: -1 } })).toMatchObject({ reason: expect.any(String) });
      expect(await view(t.id)).toMatchObject({ state: 'open', links: [] });
    });

    describe('suggest: a movement with the tax office', () => {
      const proposalOf = async (id: string) => (await run(env, 'bank_transaction.suggest', { id }))['taxOffice'];

      it('is null for any other counterparty, and nothing is booked', async () => {
        const t = await one({ amount: -77_00, bookingDate: '2026-05-10', counterpartyName: 'Muster GmbH', remittance: '1234/567+89U' });
        expect(await proposalOf(t.id)).toBeNull();
        expect(await view(t.id)).toMatchObject({ state: 'open', links: [] });
      });

      it('proposes the part from the code, by name or by the account of the list', async () => {
        const byName = await one({ amount: -88_00, bookingDate: '2026-05-10', counterpartyName: 'Finanzamt Österreich', remittance: '123456789/0123+0456U' });
        expect(await proposalOf(byName.id)).toMatchObject({ basis: 'name', parts: [{ part: 'vat', amount: 88_00, code: 'U' }] });
        const byIban = await one({ amount: -89_00, bookingDate: '2026-05-10', counterpartyIban: 'AT88 0100 0000 0550 4116', remittance: '0123+0456E' });
        expect(await proposalOf(byIban.id)).toMatchObject({ basis: 'iban', parts: [{ part: 'income_tax', amount: 89_00, code: 'E' }] });
        const charges = await one({ amount: -90_00, bookingDate: '2026-05-10', counterpartyName: 'Finanzamt', remittance: '0123+0456SZA' });
        expect(await proposalOf(charges.id)).toMatchObject({ parts: [{ part: null, amount: 90_00, code: 'SZA' }] });
        const two = await one({ amount: -91_00, bookingDate: '2026-05-10', counterpartyName: 'Finanzamt', remittance: '1/2+3U 1/2+4E' });
        expect(await proposalOf(two.id)).toMatchObject({ parts: [{ part: 'vat', amount: null }, { part: 'income_tax', amount: null }] });
        const empty = await one({ amount: -92_00, bookingDate: '2026-05-10', counterpartyName: 'Finanzamt' });
        expect(await proposalOf(empty.id)).toMatchObject({ parts: [] });
        expect(await view(empty.id)).toMatchObject({ state: 'open', links: [] });
      });

      it('proposes vat with the amount when a submitted return shows it as payable', async () => {
        const form = austria.forms.versions('2026-06-10').find((version) => version.purpose === 'periodic_vat_return');
        const filing = await env.filings.create({
          formKey: (form as { formKey: string }).formKey,
          formVersion: (form as { version: string }).version,
          periodKind: 'month',
          periodStart: '2026-04-01',
          periodEnd: '2026-04-30',
          lines: [],
          summary: [{ key: 'payable', label: 'Payable', amount: 321_45, estimate: false }],
          diagnostics: { problems: [], warnings: [] },
          correctsFilingId: null,
          actor: { type: 'user', id: 'u1' },
        });
        await env.filings.markSubmitted(filing.id, { submittedOn: '2026-05-12', actor: { type: 'user', id: 'u1' } });
        const t = await one({ amount: -321_45, bookingDate: '2026-05-15', counterpartyName: 'Finanzamt Österreich' });
        const proposal = await proposalOf(t.id);
        expect(proposal).toMatchObject({ parts: [{ part: 'vat', amount: 321_45 }] });
        expect(proposal.reasons).toContainEqual(expect.objectContaining({ code: 'vat_filing_payable_equal', filingId: filing.id }));
      });
    });

    describe('a payment to the tax office in parts', () => {
      const role = async (name: string) => (await env.ledger.listAccounts({ activeOnly: false })).find((a) => a.systemRole === name) as Account;
      const charges = async () => (await env.ledger.listAccounts({ activeOnly: false })).find((a) => a.templateKey === 'AT:ea.tax_office_charges') as Account;

      it('splits one transfer into VAT and income tax: the VAT account and the private account with a purpose', async () => {
        const t = await one({ amount: -500_00, bookingDate: '2026-05-06' });
        const booked = await book(t.id, { kind: 'tax_office', parts: [{ part: 'vat', amount: 120_00 }, { part: 'income_tax', amount: 380_00 }] });
        expect(booked['entry'].lines).toEqual([
          { accountId: main.ledgerAccountId, amount: -500_00, currency: 'EUR' },
          { accountId: (await role('vat_payable')).id, amount: 120_00, currency: 'EUR' },
          { accountId: (await role('private')).id, amount: 380_00, currency: 'EUR', purpose: 'income_tax' },
        ]);
        await post(booked['entry'].id);
        expect(await view(t.id)).toMatchObject({ state: 'matched' });
      });

      it('books surcharges on the VAT as an expense and those on the income tax as private', async () => {
        const t = await one({ amount: -35_00, bookingDate: '2026-05-06' });
        const booked = await book(t.id, { kind: 'tax_office', parts: [{ part: 'vat_charges', amount: 10_00 }, { part: 'income_tax_charges', amount: 25_00 }] });
        const category = await charges();
        expect(category).toMatchObject({ kind: 'expense', name: 'Säumniszuschläge und Stundungszinsen zur Umsatzsteuer' });
        expect(booked['entry'].lines).toEqual([
          { accountId: main.ledgerAccountId, amount: -35_00, currency: 'EUR' },
          { accountId: category.id, amount: 10_00, currency: 'EUR' },
          { accountId: (await role('private')).id, amount: 25_00, currency: 'EUR', purpose: 'income_tax_charges' },
        ]);
      });

      it('books a refund with the opposite signs, and refuses what does not add up, repeats a part or mixes both forms', async () => {
        const credit = await one({ amount: 300_00, bookingDate: '2026-05-08' });
        const refund = await book(credit.id, { kind: 'tax_office', parts: [{ part: 'vat', amount: 100_00 }, { part: 'income_tax', amount: 200_00 }] });
        expect(refund['entry'].lines.map((l: { amount: number; purpose?: string }) => [l.amount, l.purpose])).toEqual([[300_00, undefined], [-100_00, undefined], [-200_00, 'income_tax']]);

        const t = await one({ amount: -100_00, bookingDate: '2026-05-09' });
        expect(await failing('bank_transaction.book', { id: t.id, booking: { kind: 'tax_office', parts: [{ part: 'vat', amount: 60_00 }, { part: 'income_tax', amount: 30_00 }] } })).toMatchObject({ code: 'amount_mismatch' });
        expect(await failing('bank_transaction.book', { id: t.id, booking: { kind: 'tax_office', parts: [{ part: 'vat', amount: 60_00 }, { part: 'vat', amount: 40_00 }] } })).toMatchObject({ code: 'tax_parts_invalid' });
        expect(await failing('bank_transaction.book', { id: t.id, booking: { kind: 'tax_office', vatAmount: 10_00, parts: [{ part: 'vat', amount: 100_00 }] } })).toMatchObject({ code: 'tax_parts_invalid' });
        expect(await failing('bank_transaction.book', { id: t.id, booking: { kind: 'tax_office', parts: [{ part: 'vat', amount: 0 }] } })).toMatchObject({ reason: expect.any(String) });
        expect(await view(t.id)).toMatchObject({ state: 'open', links: [] });
      });

      it('lets a small business book a VAT part (reverse charge)', async () => {
        const small = setup();
        await run(small, 'chart.install_template', { locale: 'de-AT', accounts: austria.chart.template('AT:small_business', '2026-03-15'), systemAccounts: austria.chart.systemAccounts('AT:small_business') });
        await run(small, 'tax_profile.set', { validFrom: '2026-01-01', vatScheme: 'AT:small_business', vatBasis: 'cash', vatFilingFrequency: 'none', profitVatTreatment: 'gross' });
        await run(small, 'organization_profile.set', PROFILE);
        const bank = (await run(small, 'bank_account.create', { name: 'Girokonto', startDate: '2026-01-01' }))['bankAccount'] as BankAccount;
        const file = await small.statements.insertFile({ sha256: crypto.randomUUID(), size: 1, mimeType: 'text/csv', originalName: 's.csv', storageKey: crypto.randomUUID(), source: 'upload', retainUntil: '2036-12-31' });
        const statement = await small.statements.insertStatement({ bankAccountId: bank.id, fileId: file.id, format: 'csv', periodFrom: null, periodTo: null, openingBalance: null, closingBalance: null });
        await small.statements.markImported(statement.id, { periodFrom: null, periodTo: null, openingBalance: null, closingBalance: null, entryCount: 1, addedCount: 1, duplicateCount: 0, skippedPending: 0, skippedBeforeSeam: 0, skippedAfterSeam: 0, warnings: [] });
        const [tx] = await small.statements.insertTransactions([{ bankAccountId: bank.id, statementId: statement.id, dedupeKey: crypto.randomUUID(), bookingDate: '2026-05-06', valueDate: null, amount: -50_00, currency: 'EUR', counterpartyName: null, counterpartyIban: null, remittance: null, endToEndId: null, bankReference: null, details: [] }]);
        const booked = await run(small, 'bank_transaction.book', { id: (tx as { id: string }).id, booking: { kind: 'tax_office', parts: [{ part: 'vat', amount: 50_00 }] } });
        const vat = (await small.ledger.listAccounts({ activeOnly: false })).find((a) => a.systemRole === 'vat_payable') as Account;
        expect(booked['entry'].lines[1]).toEqual({ accountId: vat.id, amount: 50_00, currency: 'EUR' });
      });

      it('keeps the category for surcharges on the VAT from being archived', async () => {
        const category = await charges();
        expect(await failing('account.set_active', { id: category.id, active: false })).toMatchObject({ code: 'account_cannot_be_archived' });
        expect((await run(env, 'account.set_active', { id: (accounts['AT:ea.bank_fees'] as Account).id, active: false }))['active']).toBe(false);
      });
    });

    describe('tax_account.transfer', () => {
      const role = async (name: string) => (await env.ledger.listAccounts({ activeOnly: false })).find((a) => a.systemRole === name) as Account;

      it('sets a VAT credit off against the income tax: debit the to side, credit the from side, no bank line', async () => {
        const done = await run(env, 'tax_account.transfer', { date: '2026-06-15', amount: 400_00, from: 'vat', to: 'income_tax' });
        expect(done['entry']).toMatchObject({ status: 'draft', entryDate: '2026-06-15', sourceType: 'manual' });
        expect(done['entry'].lines).toEqual([
          { accountId: (await role('private')).id, amount: 400_00, currency: 'EUR', purpose: 'income_tax' },
          { accountId: (await role('vat_payable')).id, amount: -400_00, currency: 'EUR' },
        ]);
        await post(done['entry'].id);
      });

      it('works the other way: an income tax credit paying VAT charges', async () => {
        const done = await run(env, 'tax_account.transfer', { date: '2026-06-15', amount: 25_00, from: 'income_tax', to: 'vat_charges', description: 'Umbuchung ESt auf USt-Zuschlag' });
        const category = (await env.ledger.listAccounts({ activeOnly: false })).find((a) => a.templateKey === 'AT:ea.tax_office_charges') as Account;
        expect(done['entry']).toMatchObject({ description: 'Umbuchung ESt auf USt-Zuschlag' });
        expect(done['entry'].lines).toEqual([
          { accountId: category.id, amount: 25_00, currency: 'EUR' },
          { accountId: (await role('private')).id, amount: -25_00, currency: 'EUR', purpose: 'income_tax' },
        ]);
      });

      it('refuses equal parts, a closed year at posting and a missing scope', async () => {
        expect(await failing('tax_account.transfer', { date: '2026-06-15', amount: 1_00, from: 'vat', to: 'vat' })).toMatchObject({ code: 'tax_parts_invalid' });
        expect(await failing('tax_account.transfer', { date: '2026-06-15', amount: 0, from: 'vat', to: 'income_tax' })).toMatchObject({ reason: expect.any(String) });
        expect(await failing('tax_account.transfer', { date: '2026-06-15', amount: 1_00, from: 'vat', to: 'income_tax' }, readOnly)).toMatchObject({ reason: 'forbidden' });
        // like every other draft, the entry is refused when it is posted into a closed year
        const draft = await run(env, 'tax_account.transfer', { date: '2026-06-15', amount: 1_00, from: 'vat', to: 'income_tax' });
        await env.ledger.closeFiscalYear(2026, { imported: false });
        expect(await failing('journal.post', { id: draft['entry'].id })).toMatchObject({ code: 'period_closed' });
      });
    });

    it('books a transfer to another bank account: one side now, the other with match {entryId} when its statement arrives', async () => {
      const out = await one({ amount: -500_00, bookingDate: '2026-05-10' });
      const transfer = await book(out.id, { kind: 'transfer', to: { bankAccountId: second.id } });
      expect(transfer['entry'].lines).toEqual([
        { accountId: main.ledgerAccountId, amount: -500_00, currency: 'EUR' },
        { accountId: second.ledgerAccountId, amount: 500_00, currency: 'EUR' },
      ]);
      expect(transfer['otherTransaction']).toBeNull();
      const arrives = await one({ amount: 500_00, bookingDate: '2026-05-11' }, second.id);
      const linked = await match(arrives.id, { entryId: transfer['entry'].id });
      expect(linked['transaction']).toMatchObject({ state: 'drafted', matchedAmount: 500_00 });
      await post(transfer['entry'].id);
      expect(await view(out.id)).toMatchObject({ state: 'matched' });
      expect(await view(arrives.id)).toMatchObject({ state: 'matched' });
      // a reversal frees both sides
      await run(env, 'journal.reverse', { id: transfer['entry'].id });
      expect(await view(out.id)).toMatchObject({ state: 'open' });
      expect(await view(arrives.id)).toMatchObject({ state: 'open' });
    });

    it('books a transfer with both transactions at once, linked to the one entry', async () => {
      const out = await one({ amount: -300_00, bookingDate: '2026-05-10' });
      const arrives = await one({ amount: 300_00, bookingDate: '2026-05-11' }, second.id);
      const done = await book(out.id, { kind: 'transfer', to: { transactionId: arrives.id } });
      expect(done['entry'].lines.map((l: { accountId: string; amount: number }) => [l.accountId, l.amount])).toEqual([[main.ledgerAccountId, -300_00], [second.ledgerAccountId, 300_00]]);
      expect(done['transaction']).toMatchObject({ state: 'drafted' });
      expect(done['otherTransaction']).toMatchObject({ id: arrives.id, state: 'drafted', matchedAmount: 300_00 });
      expect((await view(arrives.id)).links[0]).toMatchObject({ entryId: done['entry'].id, amount: 300_00 });
    });

    it('books a transfer to the cash account, and refuses what is not a transfer', async () => {
      const out = await one({ amount: -100_00, bookingDate: '2026-05-10' });
      const cash = (await env.ledger.listAccounts({ activeOnly: false })).find((a) => a.systemRole === 'cash') as Account;
      expect((await book(out.id, { kind: 'transfer', to: 'cash' }))['entry'].lines[1]).toMatchObject({ accountId: cash.id, amount: 100_00 });

      const a = await one({ amount: -100_00, bookingDate: '2026-05-10' });
      const sameAccount = await one({ amount: 100_00, bookingDate: '2026-05-10' });
      const different = await one({ amount: 99_00, bookingDate: '2026-05-10' }, second.id);
      expect(await failing('bank_transaction.book', { id: a.id, booking: { kind: 'transfer', to: { transactionId: sameAccount.id } } })).toMatchObject({ code: 'transfer_invalid' });
      expect(await failing('bank_transaction.book', { id: a.id, booking: { kind: 'transfer', to: { transactionId: different.id } } })).toMatchObject({ code: 'transfer_invalid' });
      expect(await failing('bank_transaction.book', { id: a.id, booking: { kind: 'transfer', to: { bankAccountId: main.id } } })).toMatchObject({ code: 'transfer_invalid' });
      expect(await failing('bank_transaction.book', { id: a.id, booking: { kind: 'transfer', to: { bankAccountId: crypto.randomUUID() } } })).toMatchObject({ code: 'unknown_bank_account' });
      await run(env, 'bank_account.update', { id: second.id, active: false });
      expect(await failing('bank_transaction.book', { id: a.id, booking: { kind: 'transfer', to: { bankAccountId: second.id } } })).toMatchObject({ code: 'bank_account_inactive' });
      expect(await view(a.id)).toMatchObject({ state: 'open', links: [] });

      // Currency mismatches on transfer to bankAccountId or transactionId
      const usdLedger = await env.ledger.createAccount({ key: 'bank.usd', name: 'USD Konto', kind: 'asset' });
      const usdAccount = await env.banks.insert({ name: 'USD Konto', iban: null, currency: 'USD', ledgerAccountId: usdLedger.id, startDate: '2026-01-01', seamDate: null });
      expect(await failing('bank_transaction.book', { id: a.id, booking: { kind: 'transfer', to: { bankAccountId: usdAccount.id } } })).toMatchObject({ code: 'currency_mismatch' });
      const usdTx = await one({ amount: 100_00, bookingDate: '2026-05-10', currency: 'USD' }, usdAccount.id);
      expect(await failing('bank_transaction.book', { id: a.id, booking: { kind: 'transfer', to: { transactionId: usdTx.id } } })).toMatchObject({ code: 'currency_mismatch' });

      // Source transaction already partially matched cannot transfer in full
      await run(env, 'bank_account.update', { id: second.id, active: true });
      const smallOut = await one({ amount: -120_00, bookingDate: '2026-05-10' });
      await post((await match(smallOut.id, { entryId: (await run(env, 'journal.draft.create', { entryDate: '2026-05-10', description: 'teil', lines: [{ accountId: main.ledgerAccountId, amount: -20_00, currency: 'EUR' }, { accountId: (accounts['AT:ea.bank_fees'] as Account).id, amount: 20_00, currency: 'EUR' }] }))['id'] }))['entry'].id);
      const fullOpposite = await one({ amount: 100_00, bookingDate: '2026-05-10' }, second.id);
      expect(await failing('bank_transaction.book', { id: smallOut.id, booking: { kind: 'transfer', to: { transactionId: fullOpposite.id } } })).toMatchObject({ code: 'transfer_invalid' });
    });

    it('forwards rateByPaymentDate when matching a bank refund to an imported invoice', async () => {
      const importer: Actor = { ...user, scopes: new Set([...user.scopes, 'import:write']) };
      const incomeId = (accounts['AT:ea.revenue_services'] as Account).id;
      const imported = await run(env, 'invoice.import_issued', {
        sourceSystem: 'sevdesk',
        sourceKind: 'invoice',
        sourceId: 'imp-bank-refund',
        contactId,
        buyerAddress: 'Beispiel Handels GmbH\nMusterstraße 12\n1010 Wien',
        number: 'RE-2024-0099',
        issueDate: '2024-06-15',
        serviceFrom: '2024-06-15',
        serviceTo: '2024-06-15',
        rateDate: '2026-05-15',
        dueDate: null,
        currency: 'EUR',
        headerText: null,
        footerText: null,
        lines: [{ name: 'Altjahr', quantityMilli: 1000, unit: 'piece', unitPrice: 100_00, discountBp: null, discountAmount: null, accountId: incomeId, taxCodeKey: 'AT:vat.standard', rateBp: 2000, net: 100_00, tax: 20_00 }],
        totals: { net: 100_00, tax: 20_00, gross: 120_00 },
        relatesTo: '2024-06-15',
      }, importer);
      const payTx = await one({ amount: 120_00, bookingDate: '2026-05-15' });
      await post((await match(payTx.id, { invoiceId: imported['id'], rateByPaymentDate: true }))['entry'].id);

      const refundTx = await one({ amount: -60_00, bookingDate: '2026-06-20' });
      expect(await failing('bank_transaction.match', { id: refundTx.id, target: { invoiceId: imported['id'], refund: true } })).toMatchObject({ code: expect.any(String) });
      const refunded = await match(refundTx.id, { invoiceId: imported['id'], refund: true, rateByPaymentDate: true });
      await post(refunded['entry'].id);
      expect((await run(env, 'invoice.get', { id: imported['id'] }))['document']).toMatchObject({ status: 'partly_paid', paidAmount: 60_00 });
    });

    it('shortens a long default description', async () => {
      const t = await one({ amount: -5_00, bookingDate: '2026-05-10', counterpartyName: 'Bank', remittance: 'x'.repeat(400) });
      const out = await book(t.id, { kind: 'private' });
      expect(out['entry'].description.length).toBeLessThanOrEqual(140);
      expect(out['entry'].description.endsWith('…')).toBe(true);
    });
  });

  describe('what stops ignoring and discarding', () => {
    it('refuses to ignore a transaction with links, and to discard a statement with any link, also one to a reversed entry', async () => {
      const { statement, transactions } = await seed(main.id, [
        { amount: -10_00, bookingDate: '2026-05-10' },
        { amount: -20_00, bookingDate: '2026-05-11' },
      ]);
      const [a, b] = transactions as unknown as [{ id: string }, { id: string }];
      const booked = await book(a.id, { kind: 'private' });
      expect(await failing('bank_transaction.ignore', { id: a.id, reason: 'x' })).toMatchObject({ code: 'transaction_linked' });
      expect(await failing('bank_statement.discard', { id: statement.id })).toMatchObject({ code: 'statement_in_use' });
      // once the link goes, the statement can be discarded; ignoring works for the other one
      await run(env, 'bank_transaction.unmatch', { id: a.id, entryId: booked['entry'].id });
      await run(env, 'bank_transaction.ignore', { id: b.id, reason: 'x' });
      expect(await failing('bank_statement.discard', { id: statement.id })).toMatchObject({ code: 'statement_in_use' });
      await run(env, 'bank_transaction.unignore', { id: b.id });
      // a link to a reversed entry stays and keeps the statement
      const again = await book(a.id, { kind: 'private' });
      await post(again['entry'].id);
      await run(env, 'journal.reverse', { id: again['entry'].id });
      expect(await view(a.id)).toMatchObject({ state: 'open' });
      expect((await failing('bank_statement.discard', { id: statement.id })).details).toMatch(/linked/);
      await run(env, 'bank_transaction.unmatch', { id: a.id, entryId: again['entry'].id });
      expect(await run(env, 'bank_statement.discard', { id: statement.id })).toMatchObject({ deletedTransactions: 2 });
    });

    it('a discarded draft takes its link with it, so the statement can be discarded', async () => {
      const { statement, transactions } = await seed(main.id, [{ amount: -10_00, bookingDate: '2026-05-10' }]);
      const booked = await book((transactions[0] as { id: string }).id, { kind: 'private' });
      await run(env, 'journal.draft.discard', { id: booked['entry'].id });
      expect(await run(env, 'bank_statement.discard', { id: statement.id })).toMatchObject({ deletedTransactions: 1 });
    });
  });

  describe('lists', () => {
    it('shows the state, filters by it and counts drafted apart from open', async () => {
      const { transactions } = await seed(main.id, [
        { amount: -10_00, bookingDate: '2026-05-10' },
        { amount: -20_00, bookingDate: '2026-05-11' },
        { amount: 30_00, bookingDate: '2026-05-12' },
        { amount: 40_00, bookingDate: '2026-05-13' },
        { amount: 50_00, bookingDate: '2025-05-13' },
      ]);
      const [a, b, c] = transactions as unknown as Array<{ id: string }>;
      const drafted = await book((a as { id: string }).id, { kind: 'private' });
      const posted = await book((b as { id: string }).id, { kind: 'private' });
      await post(posted['entry'].id);
      await book((c as { id: string }).id, { kind: 'private' }, { paymentDate: '2026-05-14' });
      // a partly covered credit stays open, with only what is open of it counted
      const partial = await one({ amount: 100_00, bookingDate: '2026-05-15' });
      await match(partial.id, { invoiceId: (await issued(50_00))['id'] });
      const listed = await run(env, 'bank_transaction.list', { bankAccountId: main.id, order: 'oldest' });
      expect(listed['transactions'].map((t: { state: string }) => t.state)).toEqual(['before_start', 'drafted', 'matched', 'drafted', 'open', 'open']);
      // the sum of the open ones is what is open of them: 40.00 and 100.00 less the 60.00 the invoice took
      expect(listed['accounts'][0]).toMatchObject({
        openCredits: { count: 2, sum: 80_00 },
        openDebits: { count: 0, sum: 0 },
        draftedCredits: { count: 1, sum: 30_00 },
        draftedDebits: { count: 1, sum: -10_00 },
      });
      const only = async (state: string) => (await run(env, 'bank_transaction.list', { state }))['transactions'].length;
      expect([await only('open'), await only('drafted'), await only('matched'), await only('before_start'), await only('ignored')]).toEqual([2, 2, 1, 1, 0]);
      expect(drafted['transaction'].state).toBe('drafted');
    });
  });

  describe('suggestions', () => {
    it('ranks by the five steps and names the IBAN known from an earlier posted payment', async () => {
      const other = (await run(env, 'contact.create', { name: 'Fremdfirma KG', addressLine1: 'Weg 1', postalCode: '1010', city: 'Wien', country: 'AT', vatId: 'ATU11223344' }))['contact'].id as string;
      const third = (await run(env, 'contact.create', { name: 'Ganz Anders', addressLine1: 'Weg 2', postalCode: '1010', city: 'Wien', country: 'AT', vatId: 'ATU55667788' }))['contact'].id as string;
      const known = await issued(1000_00);
      const first = await one({ amount: 1200_00, bookingDate: '2026-05-20', counterpartyIban: 'DE89370400440532013000', counterpartyName: 'Irgendwer' });
      await post((await match(first.id, { invoiceId: known['id'] }))['entry'].id);

      const equalName = await issued(500_00, {}, other);
      const equalIban = await issued(500_00);
      const partNumber = await issued(300_00, {}, other);
      const amountOnly = await issued(500_00, {}, third);
      const t = await one({
        amount: 600_00,
        bookingDate: '2026-05-25',
        counterpartyIban: 'DE89370400440532013000',
        counterpartyName: 'Fremdfirma',
        remittance: `Zahlung ${partNumber['number']}`,
      });
      const suggestions = (await run(env, 'bank_transaction.suggest', { id: t.id }))['suggestions'] as Array<{ id: string; step: number; strong: boolean; reasons: Array<{ code: string; source?: string }> }>;
      expect(suggestions.map((s) => [s.id, s.step])).toEqual([
        [partNumber['id'], 2],
        [equalIban['id'], 3],
        [equalName['id'], 4],
        [amountOnly['id'], 5],
      ]);
      expect(suggestions[1]?.reasons.find((r) => r.code === 'iban_known')).toMatchObject({ source: 'earlier_payment' });
      expect(suggestions[0]?.reasons).toContainEqual({ code: 'amount_differs', open: 360_00, remaining: 600_00 });
      expect((await run(env, 'bank_transaction.suggest', { id: t.id, limit: 2 }))['suggestions']).toHaveLength(2);
      // the first is a part payment (step 2): nothing is strong
      expect(suggestions.map((s) => s.strong)).toEqual([false, false, false, false]);
    });

    it('marks one suggestion as strong on the whole ranking, not on the part that is returned', async () => {
      const a = (await run(env, 'contact.create', { name: 'Fremdfirma KG', addressLine1: 'Weg 1', postalCode: '1010', city: 'Wien', country: 'AT', vatId: 'ATU11223344' }))['contact'].id as string;
      const b = (await run(env, 'contact.create', { name: 'Fremdfirma GmbH', addressLine1: 'Weg 2', postalCode: '1010', city: 'Wien', country: 'AT', vatId: 'ATU55667788' }))['contact'].id as string;
      const first = await issued(500_00, {}, a);
      const t = await one({ amount: 600_00, bookingDate: '2026-05-25', counterpartyName: 'Fremdfirma' });
      const both = (await run(env, 'bank_transaction.suggest', { id: t.id }))['suggestions'] as Array<{ id: string; step: number; strong: boolean }>;
      expect(both.map((s) => [s.id, s.step, s.strong])).toEqual([[first['id'], 4, true]]);
      const second = await issued(500_00, {}, b);
      const two = (await run(env, 'bank_transaction.suggest', { id: t.id }))['suggestions'] as Array<{ id: string; step: number; strong: boolean }>;
      expect(two.map((s) => [s.step, s.strong])).toEqual([[4, false], [4, false]]);
      expect((await run(env, 'bank_transaction.suggest', { id: t.id, limit: 1 }))['suggestions'] as unknown[]).toHaveLength(1);
      expect(((await run(env, 'bank_transaction.suggest', { id: t.id, limit: 1 }))['suggestions'] as Array<{ strong: boolean }>)[0]?.strong).toBe(false);
      expect(second['id']).toBeDefined();
    });

    it('offers receipts for a debit and credit notes for a credit, never a booked receipt, and nothing for a covered transaction', async () => {
      const expense = await readyReceipt({ supplierName: 'Nebenan', documentNumber: 'N-1', paymentHints: { iban: 'AT00 1111 2222 3333' } });
      const note = await readyReceipt({ documentNumber: 'GUT-9' }, 'credit_note');
      const debit = await one({ amount: -120_00, bookingDate: '2026-05-12', counterpartyIban: 'AT00111122223333' });
      const credit = await one({ amount: 120_00, bookingDate: '2026-05-12' });
      expect(((await run(env, 'bank_transaction.suggest', { id: debit.id }))['suggestions'] as Array<{ id: string; step: number }>).map((s) => [s.id, s.step])).toEqual([[expense, 3]]);
      expect(((await run(env, 'bank_transaction.suggest', { id: credit.id }))['suggestions'] as Array<{ id: string }>).map((s) => s.id)).toEqual([note]);
      await match(debit.id, { receiptId: expense });
      expect(await run(env, 'bank_transaction.suggest', { id: debit.id })).toEqual({ remaining: 0, suggestions: [], taxOffice: null, privateProposal: null, transferProposal: null, seriesProposal: null });
      const other = await one({ amount: -120_00, bookingDate: '2026-05-13' });
      expect((await run(env, 'bank_transaction.suggest', { id: other.id }))['suggestions']).toEqual([]);
    });

    it('suggests for what is left of a partly covered transaction', async () => {
      const small = await issued(250_00);
      const t = await one({ amount: 1500_00, bookingDate: '2026-05-20' });
      await match(t.id, { invoiceId: (await issued(1000_00))['id'] });
      const out = await run(env, 'bank_transaction.suggest', { id: t.id });
      expect(out['remaining']).toBe(300_00);
      expect(out['suggestions'].map((s: { id: string; step: number }) => [s.id, s.step])).toEqual([[small['id'], 5]]);
    });
  });
});
