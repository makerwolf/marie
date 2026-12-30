/**
 * The estimate commands over in-memory stores with the real Austrian module and the real renderer: the lifecycle, accepting and
 * declining, expiry, converting to an invoice draft, duplicating, and the refusals between estimates and invoices. The database
 * rules are in packages/db/src/estimates.db.test.ts.
 */
import { MARIE_STANDARD_LAYOUT } from '@marie/einvoice';
import { decodeBase64, encodeBase64 } from '@marie/files';
import { sampleImagePng } from '@marie/files/testing';
import { type Account } from '@marie/ledger';
import { beforeEach, describe, expect, it } from 'vitest';
import { PROFILE, agent, austria, refused, run, setup, user, type Env } from './invoicing-setup.js';

describe('estimate commands (in memory, Austrian module, real renderer)', () => {
  let env: Env;
  let incomeId: string;
  const accounts: Record<string, Account> = {};

  async function install(scheme: 'AT:standard' | 'AT:small_business') {
    await run(env, 'chart.install_template', { locale: 'de-AT', accounts: austria.chart.template(scheme, '2026-03-15'), systemAccounts: austria.chart.systemAccounts(scheme) });
    for (const account of await env.ledger.listAccounts({ activeOnly: false })) accounts[account.templateKey ?? account.key] = account;
    incomeId = (accounts['AT:ea.revenue_services'] as Account).id;
    await run(env, 'tax_profile.set', { validFrom: '2026-01-01', vatScheme: scheme, vatBasis: 'cash', vatFilingFrequency: 'monthly', profitVatTreatment: scheme === 'AT:standard' ? 'net' : 'gross' });
  }

  const newContact = async (extra: Record<string, unknown> = {}) =>
    (await run(env, 'contact.create', { name: 'Beispiel Handels GmbH', addressLine1: 'Musterstraße 12', postalCode: '1010', city: 'Wien', country: 'AT', vatId: 'ATU87654321', ...extra }))['contact'] as Record<string, any>;
  const estimate = async (contactId: string, extra: Record<string, unknown> = {}, now?: string) =>
    run(env, 'estimate.draft.create', { contactId, issueDate: '2026-05-10', lines: [{ name: 'Fotoshooting', quantity: '2', unit: 'day', unitPrice: 500_00 }], ...extra }, user, now);
  const issued = async (contactId: string, extra: Record<string, unknown> = {}) => run(env, 'estimate.issue', { id: (await estimate(contactId, extra))['id'] });

  beforeEach(async () => {
    env = setup();
    await install('AT:standard');
    await run(env, 'organization_profile.set', PROFILE);
  });

  it('registers consistently, with the scopes and risk classes of the brief', () => {
    expect(env.registry.problems()).toEqual([]);
    const byName = Object.fromEntries(env.registry.list().filter((c) => c.name.startsWith('estimate.')).map((c) => [c.name, [c.scope, c.risk]]));
    expect(byName).toEqual({
      'estimate.draft.create': ['estimates:write', 'draft'],
      'estimate.draft.update': ['estimates:write', 'draft'],
      'estimate.draft.discard': ['estimates:write', 'draft'],
      'estimate.get': ['estimates:read', 'read'],
      'estimate.list': ['estimates:read', 'read'],
      'estimate.preview': ['estimates:read', 'read'],
      'estimate.issue': ['estimates:issue', 'irreversible'],
      'estimate.mark': ['estimates:write', 'draft'],
      'estimate.set_note': ['estimates:write', 'draft'],
      'estimate.convert': ['invoices:write', 'draft'],
      'estimate.duplicate': ['estimates:write', 'draft'],
      'estimate.import_issued': ['import:write', 'irreversible'],
      'estimate.import_link': ['import:write', 'irreversible'],
      'estimate.find_by_number': ['estimates:read', 'read'],
    });
  });

  describe('drafts', () => {
    it('fills the defaults: valid for 30 days, no due date, the date of supply is the estimate date, rates fixed by that date', async () => {
      const contact = await newContact();
      const out = await estimate(contact['id']);
      expect(out).toMatchObject({ type: 'estimate', status: 'draft', number: null, issueDate: '2026-05-10', validUntil: '2026-06-09', dueDate: null, serviceFrom: '2026-05-10', serviceTo: '2026-05-10', expired: false, overdue: false, openAmount: 0, language: 'de-AT' });
      expect(out['lines'][0]).toMatchObject({ taxCodeKey: 'AT:vat.standard', rateBp: 2000, accountId: incomeId, net: 1000_00, tax: 200_00, gross: 1200_00, quantity: '2' });
      expect((await estimate(contact['id'], { validUntil: null }))['validUntil']).toBeNull();
      expect(await refused(env, 'estimate.draft.create', { contactId: contact['id'], issueDate: '2026-05-10', validUntil: '2026-05-09' })).toMatchObject({ code: 'invalid_input' });
    });

    it('updates (the validity keeps its length when the date moves) and discards without touching the numbers', async () => {
      const contact = await newContact();
      const draft = await estimate(contact['id'], { validUntil: '2026-05-20' });
      const moved = await run(env, 'estimate.draft.update', { id: draft['id'], issueDate: '2026-06-01', headerText: 'Gerne bieten wir an' });
      expect(moved).toMatchObject({ issueDate: '2026-06-01', serviceFrom: '2026-06-01', serviceTo: '2026-06-01', validUntil: '2026-06-11', headerText: 'Gerne bieten wir an' });
      expect((await run(env, 'estimate.draft.update', { id: draft['id'], validUntil: null }))['validUntil']).toBeNull();
      await run(env, 'estimate.draft.discard', { id: draft['id'] });
      expect(await refused(env, 'estimate.get', { id: draft['id'] })).toMatchObject({ code: 'not_found' });
      expect((await run(env, 'estimate.issue', { id: (await estimate(contact['id']))['id'] }))['number']).toBe('AN-2026-0001');
    });

    it('previews as a draft PDF without taking the number', async () => {
      const contact = await newContact();
      const draft = await estimate(contact['id']);
      const preview = await run(env, 'estimate.preview', { id: draft['id'] });
      expect(decodeBase64(preview['contentBase64'], 10_000_000).length).toBeGreaterThan(1000);
      expect((await run(env, 'estimate.get', { id: draft['id'] }))['numberToBe']).toBe('AN-2026-0001');
      expect((await run(env, 'number_sequence.list', {}))['sequences']).toEqual([]);
    });
  });

  describe('issuing', () => {
    it('takes the next number of the estimate series, freezes the snapshots, stores a PDF without e-invoice data under estimate-<number>.pdf', async () => {
      const contact = await newContact();
      const first = await run(env, 'estimate.issue', { id: (await estimate(contact['id']))['id'] });
      expect(first).toMatchObject({ status: 'issued', number: 'AN-2026-0001', revision: 1, embeddedXml: false, validUntil: '2026-06-09' });
      expect(first['xmlSkippedReason']).toContain('estimate');
      expect(first['organizationSnapshot']).toMatchObject({ legalName: 'Muster Fotografie e.U.' });
      expect(first['contactSnapshot']).toMatchObject({ name: 'Beispiel Handels GmbH' });
      const file = await run(env, 'invoice.get_file', { id: first['id'] });
      expect(file['name']).toBe('estimate-AN-2026-0001.pdf');
      expect(Buffer.from(decodeBase64(file['contentBase64'], 10_000_000)).toString('latin1')).not.toContain('factur-x.xml');
      expect((await issued(contact['id']))['number']).toBe('AN-2026-0002');
      expect(((await run(env, 'number_sequence.list', {}))['sequences'] as Array<Record<string, any>>).map((s) => [s['scope'], s['pattern']])).toEqual([['estimate', 'AN-{YYYY}-{seq:4}']]);
      expect(await refused(env, 'estimate.draft.update', { id: first['id'], headerText: 'x' })).toMatchObject({ code: 'frozen' });
      expect(await refused(env, 'estimate.draft.discard', { id: first['id'] })).toMatchObject({ code: 'frozen' });
      expect(await refused(env, 'estimate.issue', { id: first['id'] })).toMatchObject({ code: 'frozen' });
    });

    it('does not apply the invoice rules (a customer without an address, no seller identifier) but keeps the legal notes', async () => {
      const contact = await newContact({ addressLine1: null, postalCode: null, city: null, vatId: null });
      const draft = await estimate(contact['id']);
      expect((await run(env, 'estimate.get', { id: draft['id'] }))['issues']).toEqual([]);
      expect((await run(env, 'estimate.issue', { id: draft['id'] }))['status']).toBe('issued');
      await run(env, 'organization_profile.set', { ...PROFILE, vatId: null, taxNumber: null });
      const noIdentifier = await run(env, 'estimate.get', { id: (await estimate(contact['id']))['id'] });
      expect(noIdentifier['issues'].map((issue: any) => issue.messageKey)).not.toContain('einvoice_seller_identifier_missing');
    });

    it('warns before an estimate to a consumer that nowhere says it is non-binding, wherever the sentence would be printed', async () => {
      const consumer = await newContact({ kind: 'person', name: 'Erika Muster', vatId: null });
      const warning = 'AT:estimate.consumer_without_non_binding@footerText';
      const issuesOf = async (id: string) => ((await run(env, 'estimate.get', { id }))['issues'] as Array<Record<string, any>>).map((issue) => issue['id']);
      const draft = await estimate(consumer['id']);
      expect(await issuesOf(draft['id'])).toEqual([warning]);
      expect(await refused(env, 'estimate.issue', { id: draft['id'] })).toMatchObject({ code: 'warnings_not_acknowledged' });

      // Said in a text of the estimate, in the footer of the business: no warning.
      await run(env, 'estimate.draft.update', { id: draft['id'], footerText: 'Dieser Kostenvoranschlag ist unverbindlich.' });
      expect(await issuesOf(draft['id'])).toEqual([]);
      expect((await run(env, 'estimate.issue', { id: draft['id'] }))['status']).toBe('issued');
      const plain = await estimate(consumer['id']);
      await run(env, 'organization_profile.set', { ...PROFILE, invoiceFooterText: 'Alle Kostenvoranschläge sind unverbindlich.' });
      expect(await issuesOf(plain['id'])).toEqual([]);
      await run(env, 'organization_profile.set', PROFILE);

      // Who wants to guarantee the price says so and issues it.
      expect((await run(env, 'estimate.issue', { id: plain['id'], acknowledgedWarnings: [warning] }))['acknowledgedWarnings']).toEqual([warning]);
      // A business customer: nothing to warn about.
      expect(await issuesOf((await estimate((await newContact())['id']))['id'])).toEqual([]);
    });

    it('does not count the footer of the business or of the layout on a letter paper, where no footer is printed', async () => {
      const consumer = await newContact({ kind: 'person', name: 'Erika Muster', vatId: null });
      const warning = 'AT:estimate.consumer_without_non_binding@footerText';
      const issuesOf = async (id: string) => ((await run(env, 'estimate.get', { id }))['issues'] as Array<Record<string, any>>).map((issue) => issue['id']);
      const sentence = 'Alle Kostenvoranschläge sind unverbindlich.';
      await run(env, 'organization_profile.set', { ...PROFILE, invoiceFooterText: sentence });
      const paper = (await run(env, 'organization_logo.store', { fileName: 'paper.png', contentBase64: encodeBase64(sampleImagePng(210, 297, 0xee)), purpose: 'letter_paper' }))['fileId'] as string;
      const own = (await run(env, 'layout.create', { name: 'Briefpapier' })) as Record<string, any>;
      const columns = [[{ text: sentence }]];
      const layout = { ...MARIE_STANDARD_LAYOUT, footer: { ...MARIE_STANDARD_LAYOUT.footer, columns }, letterPaper: { followingPages: 'same', statesSeller: true } };
      await run(env, 'layout.update', { id: own['id'], layout, letterPaperFileId: paper, expectedVersion: 1 });
      expect(await issuesOf((await estimate(consumer['id']))['id'])).toEqual([]);
      expect(await issuesOf((await estimate(consumer['id'], { layoutRef: own['id'] }))['id'])).toEqual([warning]);
    });

    it('prints the small-business note as an invoice does', async () => {
      env = setup();
      await install('AT:small_business');
      await run(env, 'organization_profile.set', PROFILE);
      const contact = await newContact();
      const out = await issued(contact['id']);
      expect(out['legalNotes'][0]['key']).toBe('AT:invoice_note.small_business');
    });

    it('lets an agent prepare the estimate but holds the issue for a human', async () => {
      const contact = await newContact();
      const draft = await run(env, 'estimate.draft.create', { contactId: contact['id'], lines: [{ name: 'Fotoshooting', unitPrice: 100_00 }] }, agent);
      const held = await env.executor.execute('estimate.issue', { id: draft['id'] }, { actor: agent, channel: 'mcp', organizationId: '00000000-0000-7000-8000-000000000001', now: new Date('2026-05-20T10:00:00Z') });
      expect(held.status).toBe('confirmation_required');
      expect(JSON.stringify(held)).toContain('AN-2026-0001');
    });

    it('carries the currency of the estimate in the preview of its issue (wouldIssue), as the preview of an invoice does', async () => {
      const contact = await newContact();
      const draft = await run(env, 'estimate.draft.create', { contactId: contact['id'], lines: [{ name: 'Fotoshooting', unitPrice: 100_00 }] }, agent);
      const held = await env.executor.execute('estimate.issue', { id: draft['id'] }, { actor: agent, channel: 'mcp', organizationId: '00000000-0000-7000-8000-000000000001', now: new Date('2026-05-20T10:00:00Z') });
      expect(held.status).toBe('confirmation_required');
      expect((held as { preview: any }).preview.wouldIssue).toMatchObject({ documentId: draft['id'], currency: 'EUR', numberToBe: 'AN-2026-0001' });
    });
  });

  describe('accepting, declining and expiry', () => {
    it('switches the three issued states freely, and a draft cannot be marked', async () => {
      const contact = await newContact();
      const draft = await estimate(contact['id']);
      expect(await refused(env, 'estimate.mark', { id: draft['id'], status: 'accepted' })).toMatchObject({ code: 'wrong_status' });
      const out = await run(env, 'estimate.issue', { id: draft['id'] });
      for (const status of ['accepted', 'declined', 'issued', 'declined', 'accepted']) {
        expect(await run(env, 'estimate.mark', { id: out['id'], status })).toMatchObject({ status, number: 'AN-2026-0001', revision: 1, contentHash: out['contentHash'] });
      }
    });

    it('derives expired from the validity at read time; an accepted or declined estimate is not expired', async () => {
      const contact = await newContact();
      const open = await issued(contact['id'], { validUntil: '2026-05-25' });
      const accepted = await run(env, 'estimate.mark', { id: (await issued(contact['id'], { validUntil: '2026-05-25' }))['id'], status: 'accepted' });
      const unlimited = await issued(contact['id'], { validUntil: null });
      const on = (day: string) => run(env, 'estimate.get', { id: open['id'] }, user, day);
      expect((await on('2026-05-25T10:00:00Z'))['document']).toMatchObject({ status: 'issued', expired: false });
      expect((await on('2026-05-26T10:00:00Z'))['document']).toMatchObject({ status: 'issued', expired: true });
      const list = (status: string) => run(env, 'estimate.list', { status }, user, '2026-06-01T10:00:00Z').then((out) => (out['documents'] as Array<Record<string, any>>).map((d) => d['id']));
      expect(await list('expired')).toEqual([open['id']]);
      expect(new Set(await list('issued'))).toEqual(new Set([open['id'], unlimited['id']]));
      expect(await list('accepted')).toEqual([accepted['id']]);
      expect((await run(env, 'estimate.get', { id: unlimited['id'] }, user, '2030-01-01T10:00:00Z'))['document']['expired']).toBe(false);
    });
  });

  describe('converting', () => {
    it('makes an invoice draft with the same lines for the invoice date, links it, and marks an issued estimate accepted', async () => {
      const contact = await newContact({ defaultPaymentDays: 30 });
      const sent = await issued(contact['id'], { headerText: 'Angebot', footerText: 'Danke', paymentTerms: '50 % Anzahlung', priceMode: 'net' });
      const converted = await run(env, 'estimate.convert', { id: sent['id'], issueDate: '2026-06-01' });
      expect(converted['invoice']).toMatchObject({ type: 'invoice', status: 'draft', number: null, issueDate: '2026-06-01', serviceFrom: '2026-06-01', serviceTo: '2026-06-01', dueDate: '2026-07-01', validUntil: null, headerText: 'Angebot', footerText: 'Danke', paymentTerms: '50 % Anzahlung', contactId: contact['id'] });
      expect(converted['invoice']['lines'][0]).toMatchObject({ name: 'Fotoshooting', quantity: '2', accountId: incomeId, taxCodeKey: 'AT:vat.standard', net: 1000_00 });
      expect(converted['invoice']['links']).toEqual([{ fromDocumentId: sent['id'], toDocumentId: converted['invoice']['id'], relation: 'converted_to', fromNumber: 'AN-2026-0001', toNumber: null }]);
      expect(converted['estimate']).toMatchObject({ status: 'accepted' });
      // the invoice draft is an ordinary invoice draft; issuing it works, and its number does not touch the estimate series
      expect((await run(env, 'invoice.issue', { id: converted['invoice']['id'] }))['number']).toBe('2026-0001');
      // an accepted estimate can be converted again, and the declined one cannot
      expect((await run(env, 'estimate.convert', { id: sent['id'] }))['estimate']['status']).toBe('accepted');
      await run(env, 'estimate.mark', { id: sent['id'], status: 'declined' });
      expect(await refused(env, 'estimate.convert', { id: sent['id'] })).toMatchObject({ code: 'wrong_status' });
      expect(await refused(env, 'estimate.convert', { id: (await estimate(contact['id']))['id'] })).toMatchObject({ code: 'wrong_status' });
    });

    it('removes the link when the invoice draft is discarded, and leaves the estimate as it is', async () => {
      const contact = await newContact();
      const sent = await issued(contact['id']);
      const converted = await run(env, 'estimate.convert', { id: sent['id'] });
      expect((await run(env, 'estimate.get', { id: sent['id'] }))['document']['links']).toHaveLength(1);
      await run(env, 'invoice.draft.discard', { id: converted['invoice']['id'] });
      expect(await run(env, 'estimate.get', { id: sent['id'] })).toMatchObject({ document: { status: 'accepted', links: [] } });
    });
  });

  describe('duplicating', () => {
    it('makes a new draft dated today with the same validity length, from any estimate', async () => {
      const contact = await newContact();
      const sent = await issued(contact['id'], { validUntil: '2026-05-20', headerText: 'Angebot' });
      await run(env, 'estimate.mark', { id: sent['id'], status: 'declined' });
      const copy = await run(env, 'estimate.duplicate', { id: sent['id'] }, user, '2026-07-01T10:00:00Z');
      expect(copy).toMatchObject({ type: 'estimate', status: 'draft', number: null, issueDate: '2026-07-01', validUntil: '2026-07-11', headerText: 'Angebot', serviceFrom: '2026-07-01', serviceTo: '2026-07-01' });
      expect(copy['lines'][0]).toMatchObject({ name: 'Fotoshooting', quantity: '2', net: 1000_00 });
      const unlimited = await estimate(contact['id'], { validUntil: null });
      expect((await run(env, 'estimate.duplicate', { id: unlimited['id'] }))['validUntil']).toBeNull();
    });
  });

  describe('estimates and invoices apart', () => {
    it('refuses the invoice commands on an estimate and the estimate commands on an invoice', async () => {
      const contact = await newContact();
      const sent = await issued(contact['id']);
      const draft = await estimate(contact['id']);
      const invoice = await run(env, 'invoice.draft.create', { contactId: contact['id'], lines: [{ name: 'x', unitPrice: 100_00 }] });
      for (const name of ['invoice.get', 'invoice.validate', 'invoice.preview']) {
        const refusal = await refused(env, name, { id: draft['id'] });
        expect(refusal, name).toMatchObject({ code: 'not_found' });
        expect(refusal.details).toContain('estimate');
      }
      expect(await refused(env, 'invoice.get', { id: sent['id'] })).toMatchObject({ code: 'not_found' });
      expect(await refused(env, 'invoice.draft.update', { id: draft['id'], headerText: 'x' })).toMatchObject({ code: 'wrong_status' });
      expect(await refused(env, 'invoice.issue', { id: draft['id'] })).toMatchObject({ code: 'wrong_status' });
      expect(await refused(env, 'invoice.cancel', { id: sent['id'] })).toMatchObject({ code: 'wrong_status' });
      expect(await refused(env, 'invoice.reopen', { id: sent['id'] })).toBeDefined();
      expect(await refused(env, 'invoice.record_payment', { id: sent['id'], paymentDate: '2026-05-20', amount: 100, account: 'bank' })).toMatchObject({ code: 'wrong_status' });
      for (const name of ['estimate.get', 'estimate.preview', 'estimate.issue', 'estimate.draft.update', 'estimate.convert', 'estimate.duplicate']) {
        expect(await refused(env, name, { id: invoice['id'], headerText: 'x' }), name).toMatchObject({ code: 'not_found' });
      }
      expect(await refused(env, 'estimate.mark', { id: invoice['id'], status: 'accepted' })).toMatchObject({ code: 'not_found' });
    });

    it('lists estimates and invoices apart', async () => {
      const contact = await newContact();
      const sent = await issued(contact['id']);
      const invoice = await run(env, 'invoice.issue', { id: (await run(env, 'invoice.draft.create', { contactId: contact['id'], lines: [{ name: 'x', unitPrice: 100_00 }] }))['id'] });
      const ids = (out: Record<string, any>) => (out['documents'] as Array<Record<string, any>>).map((d) => d['id']);
      expect(ids(await run(env, 'invoice.list', {}))).toEqual([invoice['id']]);
      expect(ids(await run(env, 'estimate.list', {}))).toEqual([sent['id']]);
      expect(await run(env, 'estimate.list', { contactId: contact['id'], from: '2026-05-01', to: '2026-05-31', limit: 1 })).toMatchObject({ nextAfterId: sent['id'] });
    });
  });
  describe('a discount on the whole document (ADR-0037)', () => {
    const lines = [
      { name: 'Fotoshooting', unitPrice: 1000_00 },
      { name: 'Buch', unitPrice: 500_00, taxCodeKey: 'AT:vat.reduced_10' },
    ];

    it('carries the discount through issuing, converting and duplicating', async () => {
      const contact = await newContact();
      const sent = await issued(contact['id'], { lines, discount: { percentBp: 1000 } });
      expect(sent).toMatchObject({ discount: { percentBp: 1000 }, totals: { discountNet: 150_00, net: 1350_00, gross: 1575_00 } });
      const converted = await run(env, 'estimate.convert', { id: sent['id'] });
      expect(converted['invoice']).toMatchObject({ discount: { percentBp: 1000 }, totals: { discountNet: 150_00, gross: 1575_00 } });
      const copy = await run(env, 'estimate.duplicate', { id: sent['id'] });
      expect(copy).toMatchObject({ discount: { percentBp: 1000 }, totals: { discountNet: 150_00 } });
      const changed = await run(env, 'estimate.draft.update', { id: copy['id'], discount: { amount: 50_00 } });
      expect(changed).toMatchObject({ discount: { amount: 50_00 }, totals: { discountNet: 50_00, net: 1450_00 } });
      expect(await refused(env, 'estimate.draft.update', { id: copy['id'], discount: { amount: 9999_00 } })).toMatchObject({ code: 'invalid_input' });
      expect(await run(env, 'estimate.draft.update', { id: copy['id'], discount: null })).toMatchObject({ discount: null, totals: { discountNet: 0 } });
    });
  });
});
