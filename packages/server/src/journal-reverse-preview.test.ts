/**
 * journal.reverse_preview over in-memory stores: it must not crash where a store is a stub (assets) and returns what is known: a plain
 * entry, a booked receipt, an invoice payment, a closed year, an entry that was reversed, a reversal. The same cases
 * against PostgreSQL, with the real refusals next to each blocker, are in journal-reverse.db.test.ts.
 */
import { encodeBase64 } from '@marie/files';
import { samplePdf } from '@marie/files/testing';
import type { Account } from '@marie/ledger';
import { beforeEach, describe, expect, it } from 'vitest';
import { PROFILE, austria, refused, run, setup, user, type Env } from './invoicing-setup.js';

describe('journal.reverse_preview (in memory, Austrian module)', () => {
  let env: Env;
  const accounts: Record<string, Account> = {};
  let contactId: string;
  const preview = (id: string) => run(env, 'journal.reverse_preview', { id });
  const post = (id: string) => run(env, 'journal.post', { id });
  const manual = async (entryDate: string) =>
    post(
      (
        await run(env, 'journal.draft.create', {
          entryDate,
          description: 'manual',
          lines: [
            { accountId: (accounts['AT:ea.bank_fees'] as Account).id, amount: 10_00, currency: 'EUR' },
            { accountId: (accounts['AT:ea.revenue_services'] as Account).id, amount: -10_00, currency: 'EUR' },
          ],
        })
      )['id'],
    );

  beforeEach(async () => {
    env = setup();
    await run(env, 'chart.install_template', { locale: 'de-AT', accounts: austria.chart.template('AT:standard', '2026-03-15'), systemAccounts: austria.chart.systemAccounts('AT:standard') });
    for (const account of await env.ledger.listAccounts({ activeOnly: false })) accounts[account.templateKey ?? account.key] = account;
    await run(env, 'tax_profile.set', { validFrom: '2026-01-01', vatScheme: 'AT:standard', vatBasis: 'cash', vatFilingFrequency: 'monthly', profitVatTreatment: 'net' });
    await run(env, 'organization_profile.set', PROFILE);
    await run(env, 'bank_account.create', { name: 'Girokonto', startDate: '2026-01-01' });
    contactId = (await run(env, 'contact.create', { name: 'Beispiel Handels GmbH', addressLine1: 'Musterstraße 12', postalCode: '1010', city: 'Wien', country: 'AT', vatId: 'ATU87654321' }))['contact'].id;
  });

  it('a plain entry, then reversed, then its reversal', async () => {
    const entry = await manual('2026-01-15');
    expect(await preview(entry['id'])).toMatchObject({ blockers: [], ownRoute: null, notes: [], effects: { assets: [], depreciation: null } });
    const reversal = await run(env, 'journal.reverse', { id: entry['id'] });
    expect((await preview(entry['id']))['blockers']).toEqual([expect.objectContaining({ code: 'already_reversed', reversedByEntryId: reversal['id'] })]);
    expect((await preview(reversal['id']))['blockers']).toEqual([expect.objectContaining({ code: 'reversal_not_reversible', reversesEntryId: entry['id'] })]);
    await expect(run(env, 'journal.reverse', { id: reversal['id'] })).rejects.toThrow(/reversal_not_reversible/);
  });

  it('a booked receipt and an invoice payment', async () => {
    const receiptId = (await run(env, 'receipt.capture', { fileName: 'scan.pdf', contentBase64: encodeBase64(samplePdf('r1')) }))['receipt'].id as string;
    await run(env, 'receipt.update', { id: receiptId, kind: 'invoice', supplierName: 'Papier Müller GmbH', documentNumber: 'ER-1', issueDate: '2026-05-03', currency: 'EUR', netTotal: 100_00, taxTotal: 20_00, grossTotal: 120_00, lines: [{ description: 'Papier', accountId: (accounts['AT:ea.bank_fees'] as Account).id, taxCodeKey: 'AT:vat.standard', net: 100_00, tax: 20_00 }] });
    await run(env, 'receipt.mark_ready', { id: receiptId });
    const booked = await run(env, 'receipt.book', { id: receiptId, paymentDate: '2026-05-04', paymentAccount: 'bank' });
    await post(booked['entry'].id);
    expect((await preview(booked['entry'].id))['effects']['receipts']).toEqual([{ id: receiptId, label: 'Papier Müller GmbH · ER-1' }]);

    const draft = await run(env, 'invoice.draft.create', { contactId, issueDate: '2026-05-10', serviceFrom: '2026-05-10', serviceTo: '2026-05-10', lines: [{ description: 'Fotoshooting', quantity: '1', unit: 'day', unitPrice: 1000_00 }] });
    const invoice = await run(env, 'invoice.issue', { id: draft['id'] });
    const payment = await run(env, 'invoice.record_payment', { id: invoice['id'], paymentDate: '2026-05-20', amount: 500_00, account: 'bank' });
    await post(payment['entry'].id);
    const out = await preview(payment['entry'].id);
    expect(out['blockers']).toEqual([]);
    expect(out['effects']['payments']).toEqual([expect.objectContaining({ documentId: invoice['id'], amount: 500_00, kind: 'payment', invoiceStatusAfter: 'issued' })]);
  });

  it('a closed year (the filed-period lock needs the filing commands, which this setup lacks: see the db test)', async () => {
    const old = await manual('2025-06-01');
    await env.ledger.closeFiscalYear(2025, { imported: true });
    expect((await preview(old['id']))['blockers']).toEqual([expect.objectContaining({ code: 'period_closed', year: 2025, imported: true })]);
    await expect(run(env, 'journal.reverse', { id: old['id'] })).rejects.toThrow(/period_closed/);
  });

  // The refusals of document_payment_guard for posted -> reversed; the same cases with the real triggers are in journal-reverse.db.test.ts.
  describe('invoice payments the guard of the database refuses to retire', () => {
    const invoice = async () => run(env, 'invoice.issue', { id: (await run(env, 'invoice.draft.create', { contactId, issueDate: '2026-05-10', serviceFrom: '2026-05-10', serviceTo: '2026-05-10', lines: [{ description: 'Fotoshooting', quantity: '1', unit: 'day', unitPrice: 1000_00 }] }))['id'] });
    const pay = async (id: string, amount: number) => (await post((await run(env, 'invoice.record_payment', { id, paymentDate: '2026-05-20', amount, account: 'bank' }))['entry'].id))['id'] as string;
    const refund = async (id: string, amount: number) => (await post((await run(env, 'invoice.record_refund', { id, refundDate: '2026-05-25', amount, account: 'bank' }))['entry'].id))['id'] as string;
    const codes = (out: Record<string, any>): string[] => (out['blockers'] as Array<{ code: string }>).map((blocker) => blocker.code);
    /** The preview names a blocker, and the real reversal is refused with the first one. */
    async function blocked(entryId: string) {
      const out = await preview(entryId);
      expect(codes(out).length).toBeGreaterThan(0);
      expect((await refused(env, 'journal.reverse', { id: entryId })).code).toBe(codes(out)[0]);
      return out;
    }

    it('a payment that was paid back: overrefund, until the refund is reversed', async () => {
      const issued = await invoice();
      const gross = issued['totals'].gross as number;
      const paymentEntry = await pay(issued['id'], gross);
      const refundEntry = await refund(issued['id'], 300_00);
      expect((await blocked(paymentEntry))['blockers']).toEqual([expect.objectContaining({ code: 'overrefund', documentId: issued['id'] })]);
      await run(env, 'journal.reverse', { id: refundEntry });
      expect((await preview(paymentEntry))['blockers']).toEqual([]);
    });

    it('the refund of a cancelled invoice cannot be reversed (the payment would count again)', async () => {
      const issued = await invoice();
      const gross = issued['totals'].gross as number;
      const paymentEntry = await pay(issued['id'], gross);
      const refundEntry = await refund(issued['id'], gross);
      await run(env, 'invoice.cancel', { id: issued['id'], acknowledgedWarnings: ['AT:invoice.late_invoice@issueDate'] });
      expect((await blocked(refundEntry))['blockers']).toEqual([expect.objectContaining({ code: 'refund_of_cancelled_invoice', documentId: issued['id'] })]);
      expect(codes(await blocked(paymentEntry))).toEqual(['overrefund']);
    });

    it('the payment of an advance invoice that a final invoice settles', async () => {
      const advance = await run(env, 'invoice.issue', { id: (await run(env, 'invoice.draft.create', { contactId, kind: 'advance', issueDate: '2026-05-02', serviceFrom: '2026-06-01', serviceTo: '2026-06-30', lines: [{ description: 'Anzahlung', unitPrice: 1000_00 }] }))['id'] });
      const paymentEntry = await pay(advance['id'], 1200_00);
      const finalDraft = await run(env, 'invoice.draft.create', { contactId, kind: 'final', advanceInvoiceIds: [advance['id']], issueDate: '2026-06-15', serviceFrom: '2026-06-01', serviceTo: '2026-06-30', lines: [{ description: 'Fotoshooting', unitPrice: 2000_00 }] });
      await run(env, 'invoice.issue', { id: finalDraft['id'] });
      expect((await blocked(paymentEntry))['blockers']).toEqual([expect.objectContaining({ code: 'settled_by_final_invoice', documentId: advance['id'] })]);
    });

    it('the payment of an advance invoice is not reversed below what invoices deducted (advance_credit_held)', async () => {
      const advance = await run(env, 'invoice.issue', { id: (await run(env, 'invoice.draft.create', { contactId, kind: 'advance', issueDate: '2026-05-10', noSupplyTimeAgreed: true, lines: [{ description: 'Anzahlung', unitPrice: 1000_00 }] }))['id'] });
      const paymentEntry = await pay(advance['id'], 1200_00);
      const regular = await run(env, 'invoice.draft.create', { contactId, issueDate: '2026-06-10', serviceFrom: '2026-06-01', serviceTo: '2026-06-01', lines: [{ description: 'Leistung', unitPrice: 400_00 }], advanceDeductions: [{ advanceInvoiceId: advance['id'], amount: 300_00 }] });
      await run(env, 'invoice.issue', { id: regular['id'] });
      expect((await blocked(paymentEntry))['blockers']).toEqual([expect.objectContaining({ code: 'advance_credit_held', documentId: advance['id'] })]);
      await run(env, 'invoice.cancel', { id: regular['id'] });
      expect((await preview(paymentEntry))['blockers']).toEqual([]);
    });
  });
});
