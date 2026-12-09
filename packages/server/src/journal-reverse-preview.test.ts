/**
 * journal.reverse_preview over in-memory stores: it must not crash where a store is a stub (assets) and returns what is known: a plain
 * entry, a booked receipt, an invoice payment, a closed year, an entry that was reversed, a reversal. The same cases
 * against PostgreSQL, with the real refusals next to each blocker, are in journal-reverse.db.test.ts.
 */
import { encodeBase64 } from '@marie/files';
import { samplePdf } from '@marie/files/testing';
import type { Account } from '@marie/ledger';
import { beforeEach, describe, expect, it } from 'vitest';
import { PROFILE, austria, run, setup, user, type Env } from './invoicing-setup.js';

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
});
