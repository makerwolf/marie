/**
 * The threshold monitors over in-memory stores with the real Austrian module (ADR-0051, slice 4): how the measures are composed from issued invoices
 * (by the day of the supply, not of the payment), a cancelled invoice, an advance invoice with its final invoice, income receipts, income booked without
 * a document and cash received; what `monitor.list` and `overview.get` hand out. The SQL aggregates are tested in packages/db (monitors.db.test.ts).
 */
import type { Actor } from '@marie/core';
import { encodeBase64 } from '@marie/files';
import { samplePdf } from '@marie/files/testing';
import type { Account } from '@marie/ledger';
import { beforeEach, describe, expect, it } from 'vitest';
import { PROFILE, austria, run, setup, user, type Env } from './invoicing-setup.js';

const ledgerOnly: Actor = { type: 'user', id: 'u5', scopes: new Set(['ledger:read']) };

describe('monitor.list and the monitors of the overview (in memory, Austrian module)', () => {
  let env: Env;
  let customerId: string;
  const accounts: Record<string, Account> = {};

  const list = (input: Record<string, unknown> = { on: '2027-12-12' }, actor: Actor = user) => run(env, 'monitor.list', input, actor);
  const monitor = async (key: string, input: Record<string, unknown> = { on: '2027-12-12' }) => {
    const found = ((await list(input))['monitors'] as Array<Record<string, any>>).find((entry) => entry['key'] === key);
    if (found === undefined) throw new Error(`no monitor ${key}`);
    return found;
  };
  const fact = (entry: Record<string, any>, key: string) => (entry['facts'] as Array<{ key: string; value: unknown }>).find((candidate) => candidate.key === key)?.value;

  async function invoice(net: number, supply: string, extra: Record<string, unknown> = {}) {
    const draft = await run(env, 'invoice.draft.create', { contactId: customerId, issueDate: supply, serviceFrom: supply, serviceTo: supply, lines: [{ description: 'Fotoshooting', quantity: '1', unit: 'day', unitPrice: net * 100 }], ...extra });
    return run(env, 'invoice.issue', { id: draft['id'] });
  }
  async function pay(id: string, amount: number, paymentDate: string, account: 'bank' | 'cash' = 'bank') {
    const paid = await run(env, 'invoice.record_payment', { id, paymentDate, amount, account });
    await run(env, 'journal.post', { id: paid['entry'].id });
  }

  async function install(scheme: 'AT:standard' | 'AT:small_business', from: string, frequency: 'monthly' | 'quarterly' | 'none' = 'monthly') {
    env = setup();
    await run(env, 'chart.install_template', { locale: 'de-AT', accounts: austria.chart.template('AT:standard', '2026-03-15'), systemAccounts: austria.chart.systemAccounts('AT:standard') });
    for (const account of await env.ledger.listAccounts({ activeOnly: false })) accounts[account.templateKey ?? account.key] = account;
    await run(env, 'tax_profile.set', { validFrom: from, vatScheme: scheme, vatBasis: 'cash', vatFilingFrequency: frequency, ...(scheme === 'AT:standard' && { profitVatTreatment: 'net' }) });
    await run(env, 'organization_profile.set', PROFILE);
    customerId = ((await run(env, 'contact.create', { name: 'Beispiel Handels GmbH', addressLine1: 'Musterstraße 12', postalCode: '1010', city: 'Wien', country: 'AT', vatId: 'ATU87654321' }))['contact'] as { id: string }).id;
  }

  describe('a standard profile since 2026', () => {
    beforeEach(() => install('AT:standard', '2026-01-01'));

    it('is a read command of ledger:read and the overview carries the same list', async () => {
      expect(env.registry.problems()).toEqual([]);
      expect(env.registry.get('monitor.list')).toMatchObject({ scope: 'ledger:read', risk: 'read' });
      const out = await list();
      expect(out).toMatchObject({ on: '2027-12-12', country: 'AT', currency: 'EUR' });
      expect((out['monitors'] as Array<{ key: string }>).map((entry) => entry.key)).toEqual(['AT:small_business_turnover', 'AT:vat_return_period', 'AT:cash_register', 'AT:bookkeeping']);
      const overview = await run(env, 'overview.get', { on: '2027-12-12' }, ledgerOnly);
      expect(overview['monitors']).toEqual(out['monitors']);
      expect((out['monitors'] as Array<Record<string, any>>)[0]).toMatchObject({ labels: { 'de-AT': 'Kleinunternehmergrenze', en: 'Small-business limit' }, state: 'info', currency: 'EUR', consequence: null });
    });

    it('counts invoices by the day of the supply (not the payment), a cancelled invoice for nothing, an advance invoice with the part its final invoice adds, income receipts and income booked without a document', async () => {
      // A supply of 2026 that is paid in cash in January 2027: counts for 2026, and its money for the cash of 2027.
      const old = await invoice(8000, '2026-12-20');
      await pay(old['id'], 9600_00, '2027-01-10', 'cash');
      await invoice(10_000, '2027-02-10');
      const cancelled = await invoice(30_000, '2027-03-10');
      await run(env, 'invoice.cancel', { id: cancelled['id'] });
      // An advance invoice of 1 000 (paid), a final invoice of 3 000 that deducts it: together 3 000, not 4 000.
      const advance = await run(env, 'invoice.issue', { id: (await run(env, 'invoice.draft.create', { contactId: customerId, kind: 'advance', issueDate: '2027-05-10', noSupplyTimeAgreed: true, lines: [{ description: 'Anzahlung', unitPrice: 1000_00 }] }))['id'] });
      await pay(advance['id'], 1200_00, '2027-05-12');
      const final = await run(env, 'invoice.draft.create', { contactId: customerId, kind: 'final', advanceInvoiceIds: [advance['id']], issueDate: '2027-06-30', serviceFrom: '2027-06-01', serviceTo: '2027-06-30', lines: [{ description: 'Gesamtleistung', unitPrice: 3000_00 }] });
      await run(env, 'invoice.issue', { id: final['id'] });
      // An income receipt of 5 000 net (supply April), ready.
      const capture = await run(env, 'receipt.capture', { fileName: 'scan.pdf', contentBase64: encodeBase64(samplePdf('income')), direction: 'income' });
      const receiptId = capture['receipt'].id as string;
      await run(env, 'receipt.update', {
        id: receiptId,
        supplierName: 'Plattform GmbH',
        documentNumber: 'P-1',
        issueDate: '2027-04-20',
        serviceDateTo: '2027-04-15',
        currency: 'EUR',
        netTotal: 5000_00,
        taxTotal: 1000_00,
        grossTotal: 6000_00,
        lines: [{ description: 'Auszahlung', accountId: (accounts['AT:ea.revenue_services'] as Account).id, taxCodeKey: 'AT:vat.standard', net: 5000_00, tax: 1000_00 }],
      });
      await run(env, 'receipt.mark_ready', { id: receiptId });
      // Income at a bank transaction without a document, received in cash.
      const direct = await run(env, 'booking.record_income', { paymentDate: '2027-05-05', paymentAccount: 'cash', description: 'Verkauf', lines: [{ accountId: (accounts['AT:ea.revenue_services'] as Account).id, taxCodeKey: 'AT:vat.standard', net: 2000_00, tax: 400_00 }] });
      await run(env, 'journal.post', { id: direct['entry'].id });

      const small = await monitor('AT:small_business_turnover');
      // standard scheme: information; gross figures: 2026: 8 000 + 20 %; 2027: 10 000 + 3 000 + 5 000 + 2 000, each + 20 %
      expect(small).toMatchObject({ state: 'info', amount: 9600_00, limit: 55_000_00 });
      expect(fact(small, 'previous_year_amount')).toBe(9600_00);
      expect(fact(small, 'current_year_amount')).toBe(24_000_00);
      expect(small['unknowns']).toEqual(['payment_basis_rows', 'other_activities_of_the_person']);

      const vat = await monitor('AT:vat_return_period');
      expect(vat).toMatchObject({ state: 'info', messageKey: 'AT:vat_return_period.could_file_quarterly', amount: 8000_00 });
      expect(fact(vat, 'no_return_needed')).toBe(true);

      const cash = await monitor('AT:cash_register');
      // net turnover of 2027 is 20 000 (> 15 000); the cash is 9 600 (paid in January) + 2 400 (May) = 12 000 (> 7 500): both passed in May, monthly: duty from September
      expect(cash).toMatchObject({ state: 'exceeded', amount: 20_000_00, limit: 15_000_00, consequence: { key: 'AT:cash_register.duty_from', from: '2027-09-01' } });
      expect(fact(cash, 'cash_amount')).toBe(12_000_00);
      expect(fact(cash, 'both_exceeded_in')).toBe('2027-05');

      const books = await monitor('AT:bookkeeping');
      expect(books).toMatchObject({ state: 'ok', amount: 20_000_00 });
      expect(fact(books, 'turnover_previous_year')).toBe(8000_00);

      // The same list on an earlier day sees only what was supplied by then.
      expect(fact(await monitor('AT:small_business_turnover', { on: '2027-02-28' }), 'current_year_amount')).toBe(12_000_00);
    });

    it('says nothing before the range of the module and for a day outside its knowledge', async () => {
      expect((await list({ on: '2024-12-31' }))['monitors']).toEqual([]);
      expect((await list({ on: '2028-01-01' }))['monitors']).toEqual([]);
      expect((await run(env, 'overview.get', { on: '2028-01-01' }))['monitors']).toBeNull();
    });
  });

  it('a small-business profile: a supply of the previous year above 55 000 is exceeded, whenever it was paid', async () => {
    await install('AT:small_business', '2026-01-01', 'none');
    await invoice(56_000, '2026-12-20');
    const small = await monitor('AT:small_business_turnover');
    expect(small).toMatchObject({ state: 'exceeded', messageKey: 'AT:small_business.previous_year_exceeded', amount: 56_000_00, consequence: { key: 'AT:small_business.taxable_from_year_start', from: '2027-01-01' } });
    // 2027 itself: a supply of 20 000 in March
    await invoice(20_000, '2027-03-10');
    expect(fact(await monitor('AT:small_business_turnover'), 'current_year_amount')).toBe(20_000_00);
    expect(await monitor('AT:vat_return_period')).toMatchObject({ state: 'info', messageKey: 'AT:vat_return_period.small_business' });
  });

  it('without a tax profile the overview has no monitors and the list is empty', async () => {
    env = setup();
    await run(env, 'organization_profile.set', PROFILE);
    expect((await list())['monitors']).toEqual([]);
    expect((await run(env, 'overview.get', { on: '2027-12-12' }))['monitors']).toBeNull();
  });

  it('a first year without a previous year has no return period to compare', async () => {
    await install('AT:standard', '2027-01-01');
    const vat = await monitor('AT:vat_return_period');
    expect(vat).toMatchObject({ state: 'info', messageKey: 'AT:vat_return_period.first_year' });
    expect(vat['unknowns']).toEqual(['first_year']);
  });
});
