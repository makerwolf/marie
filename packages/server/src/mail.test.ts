/**
 * Sending issued documents by e-mail over in-memory stores with the Austrian module and the real renderer: the mail
 * server settings, the defaults and warnings, sending and what it records. What needs a database (table guards, the
 * rollback of a failed send, the sealed password) is in packages/db/src/mail.db.test.ts.
 */
import { InMemoryAuditLog } from '@marie/core';
import { austria } from '@marie/country-at';
import { beforeEach, describe, expect, it } from 'vitest';
import { ORG, PROFILE, agent, context, refused, run, setup, user, type Env } from './invoicing-setup.js';

const SETTINGS = { host: 'smtp.example.com', port: 587, security: 'starttls', username: 'office@muster.example', password: 'geheim-passwort', fromName: 'Muster Fotografie', fromAddress: 'office@muster.example', replyTo: 'antwort@muster.example', bccSelf: true };

describe('sending documents by e-mail (in memory)', () => {
  let env: Env;
  let contactId: string;

  async function prepare(options: Parameters<typeof setup>[0] = {}) {
    env = setup(options);
    await run(env, 'chart.install_template', { locale: 'de-AT', accounts: austria.chart.template('AT:standard', '2026-03-15'), systemAccounts: austria.chart.systemAccounts('AT:standard') });
    await run(env, 'tax_profile.set', { validFrom: '2026-01-01', vatScheme: 'AT:standard', vatBasis: 'cash', vatFilingFrequency: 'monthly', profitVatTreatment: 'net' });
    await run(env, 'organization_profile.set', PROFILE);
    contactId = await newContact();
  }
  const newContact = async (extra: Record<string, unknown> = {}) =>
    ((await run(env, 'contact.create', { name: 'Beispiel Handels GmbH', email: 'einkauf@beispiel.example', addressLine1: 'Musterstraße 12', postalCode: '1010', city: 'Wien', country: 'AT', vatId: 'ATU87654321', ...extra }))['contact'] as { id: string }).id;
  const issuedInvoice = async (extra: Record<string, unknown> = {}) =>
    run(env, 'invoice.issue', { id: (await run(env, 'invoice.draft.create', { contactId, issueDate: '2026-05-10', serviceFrom: '2026-05-02', serviceTo: '2026-05-02', lines: [{ description: 'Fotoshooting', unitPrice: 1000_00 }], ...extra }))['id'] });
  const issuedEstimate = async (extra: Record<string, unknown> = {}) =>
    run(env, 'estimate.issue', { id: (await run(env, 'estimate.draft.create', { contactId, issueDate: '2026-05-10', lines: [{ description: 'Fotoshooting', unitPrice: 1000_00 }], ...extra }))['id'] });
  const configure = (extra: Record<string, unknown> = {}) => run(env, 'mail_settings.set', { ...SETTINGS, ...extra });
  const CONSENT = 'einvoice_consent_missing@contact';

  beforeEach(async () => prepare());

  it('registers consistently with the scopes and risk classes of the brief', () => {
    expect(env.registry.problems()).toEqual([]);
    const byName = Object.fromEntries(env.registry.list().filter((c) => c.name.startsWith('mail_settings.') || c.name.startsWith('document.send')).map((c) => [c.name, [c.scope, c.risk]]));
    expect(byName).toEqual({
      'mail_settings.get': ['mail_settings:read', 'read'],
      'mail_settings.set': ['mail_settings:write', 'draft'],
      'mail_settings.test': ['mail_settings:write', 'draft'],
      'document.send': ['documents:send', 'irreversible'],
      'document.send.defaults': ['invoices:read', 'read'],
    });
  });

  describe('mail settings', () => {
    it('start unconfigured; a round trip never returns the password; absent keeps it, null clears it', async () => {
      expect(await run(env, 'mail_settings.get', {})).toMatchObject({ configured: false, passwordSet: false });
      const saved = await configure();
      expect(saved).toMatchObject({ host: 'smtp.example.com', port: 587, security: 'starttls', username: 'office@muster.example', fromName: 'Muster Fotografie', replyTo: 'antwort@muster.example', bccSelf: true, passwordSet: true, configured: true });
      expect(JSON.stringify(saved)).not.toContain('geheim');
      expect(JSON.stringify(await run(env, 'mail_settings.get', {}))).not.toContain('geheim');
      // the stored row holds the sealed form only
      const stored = (await env.stores.mailSettings.current())?.passwordSealed;
      expect(Buffer.from(stored as Uint8Array).toString()).not.toContain('geheim-passwort');

      const { password: _password, ...withoutPassword } = SETTINGS;
      expect(await run(env, 'mail_settings.set', { ...withoutPassword, port: 465, security: 'tls' })).toMatchObject({ port: 465, security: 'tls', passwordSet: true });
      expect(await run(env, 'mail_settings.set', { ...withoutPassword, password: null })).toMatchObject({ passwordSet: false });
      expect((await env.stores.mailSettings.current())?.passwordSealed).toBeNull();
    });

    it('does not put the password into the audit log', async () => {
      await configure();
      const events = (env.audit as InMemoryAuditLog).events(ORG);
      const event = events.find((candidate) => candidate.command === 'mail_settings.set');
      expect(event).toBeDefined();
      expect(JSON.stringify(event)).not.toContain('geheim');
      expect(event?.input).toMatchObject({ host: 'smtp.example.com', password: 'set' });
    });

    it('accepts no encryption for localhost only, and refuses a bad address', async () => {
      expect(await refused(env, 'mail_settings.set', { ...SETTINGS, security: 'none' })).toMatchObject({ reason: 'invalid_input' });
      expect(await run(env, 'mail_settings.set', { ...SETTINGS, host: 'LocalHost', port: 1025, security: 'none' })).toMatchObject({ host: 'localhost', security: 'none' });
      expect(await run(env, 'mail_settings.set', { ...SETTINGS, host: '127.0.0.1', security: 'none' })).toMatchObject({ security: 'none' });
      expect(await refused(env, 'mail_settings.set', { ...SETTINGS, fromAddress: 'kein-mail' })).toMatchObject({ reason: 'invalid_input' });
    });

    it('is out of reach of an agent', async () => {
      for (const name of ['mail_settings.get', 'mail_settings.set', 'mail_settings.test']) {
        const result = await env.executor.execute(name, name === 'mail_settings.set' ? SETTINGS : name === 'mail_settings.test' ? { to: 'x@example.com' } : {}, context(agent, 'mcp'));
        expect(result).toMatchObject({ status: 'rejected', reason: 'forbidden' });
      }
    });

    it('sends a test mail, or says why not', async () => {
      expect(await refused(env, 'mail_settings.test', { to: 'ich@example.com' })).toMatchObject({ code: 'mail_not_configured' });
      await configure();
      expect(await run(env, 'mail_settings.test', { to: 'ich@example.com' })).toEqual({ ok: true, error: null });
      expect(env.mailbox[0]).toMatchObject({ to: ['ich@example.com'], subject: 'MARIE test mail', from: { name: 'Muster Fotografie', address: 'office@muster.example' }, attachments: [] });
      await prepare({ failMail: '535 Authentication failed' });
      await configure();
      expect(await run(env, 'mail_settings.test', { to: 'ich@example.com' })).toEqual({ ok: false, error: '535 Authentication failed' });
    });
  });

  describe('defaults and warnings', () => {
    it('gives the invoice text in German with the contact\'s address, the PDF name and the consent warning', async () => {
      const invoice = await issuedInvoice();
      const defaults = await run(env, 'document.send.defaults', { id: invoice['id'] });
      expect(defaults['to']).toEqual(['einkauf@beispiel.example']);
      expect(defaults['subject']).toBe(`Rechnung ${invoice['number']} von Muster Fotografie e.U.`);
      expect(defaults['body']).toContain(`die Rechnung ${invoice['number']} vom 10.05.2026 über`);
      expect(defaults['body']).toContain('1.200,00');
      expect(defaults['body']).toContain('Bitte überweisen Sie den Betrag bis 24.05.2026.');
      expect(defaults['body']).toContain('Muster Fotografie e.U.');
      expect(defaults['attachmentName']).toBe(`invoice-${invoice['number']}.pdf`);
      expect(defaults['mailConfigured']).toBe(false);
      expect(defaults['warnings']).toHaveLength(1);
      expect(defaults['warnings'][0]).toMatchObject({ id: CONSENT, severity: 'warning' });
      expect(defaults['warnings'][0]['message']['en']).toContain('Wording not reviewed');
    });

    it('gives the English texts, and none of the consent warning when consent is on record', async () => {
      contactId = await newContact({ defaultLanguage: 'en', eInvoiceConsent: true, eInvoiceConsentDate: '2026-01-05' });
      const invoice = await issuedInvoice();
      const defaults = await run(env, 'document.send.defaults', { id: invoice['id'] });
      expect(defaults['warnings']).toEqual([]);
      expect(defaults['subject']).toBe(`Invoice ${invoice['number']} from Muster Fotografie e.U.`);
      expect(defaults['body']).toContain(`please find attached invoice ${invoice['number']} dated 10 May 2026, total €1,200.00.`);
      expect(defaults['body']).toContain('Please pay by 24 May 2026.');
      expect(defaults['body']).toContain('Kind regards');
    });

    it('has texts for estimates and cancellations in both languages', async () => {
      const german = await issuedEstimate();
      const d1 = await run(env, 'document.send.defaults', { id: german['id'] });
      expect(d1['subject']).toBe(`Angebot ${german['number']} von Muster Fotografie e.U.`);
      expect(d1['body']).toContain('Das Angebot gilt bis 09.06.2026.');
      expect(d1['warnings']).toEqual([]);
      contactId = await newContact({ defaultLanguage: 'en' });
      const english = await issuedEstimate();
      const d2 = await run(env, 'document.send.defaults', { id: english['id'] });
      expect(d2['subject']).toBe(`Estimate ${english['number']} from Muster Fotografie e.U.`);
      expect(d2['body']).toContain('The estimate is valid until 9 June 2026.');

      contactId = await newContact();
      const invoice = await issuedInvoice();
      const cancelled = await run(env, 'invoice.cancel', { id: invoice['id'], issueDate: '2026-05-12', acknowledgedWarnings: [] });
      const d3 = await run(env, 'document.send.defaults', { id: cancelled['cancellation']['id'] });
      expect(d3['subject']).toMatch(/^Stornorechnung /u);
      expect(d3['body']).toContain('die Stornorechnung');
    });

    it('warns about an expired and a declined estimate, and asks for each to be acknowledged', async () => {
      const estimate = await issuedEstimate();
      await configure();
      expect((await run(env, 'document.send.defaults', { id: estimate['id'] }, user, '2026-06-10T10:00:00Z'))['warnings'].map((w: any) => w.id)).toEqual(['estimate_expired@document']);
      await run(env, 'estimate.mark', { id: estimate['id'], status: 'declined' });
      const warnings = (await run(env, 'document.send.defaults', { id: estimate['id'] }, user, '2026-06-10T10:00:00Z'))['warnings'].map((w: any) => w.id);
      expect(warnings).toEqual(['estimate_declined@document', 'estimate_expired@document']);
      const input = { id: estimate['id'], to: ['kunde@example.com'] };
      expect(await refused(env, 'document.send', input)).toMatchObject({ code: 'warnings_not_acknowledged' });
      expect((await run(env, 'document.send', { ...input, acknowledgedWarnings: ['estimate_declined@document'] }, user, '2026-06-10T10:00:00Z').catch((error: Error) => error.message))).toContain('warnings_not_acknowledged');
      expect(await run(env, 'document.send', { ...input, acknowledgedWarnings: warnings }, user, '2026-06-10T10:00:00Z')).toMatchObject({ revision: 1 });
      expect(env.mailbox).toHaveLength(1);
    });
  });

  describe('sending', () => {
    it('sends the stored PDF, records the delivery and a send entry in the access log, and the invoice has left MARIE', async () => {
      await configure();
      const invoice = await issuedInvoice();
      const input = { id: invoice['id'], to: ['einkauf@beispiel.example', 'buchhaltung@beispiel.example'], cc: ['chef@beispiel.example'] };
      expect(await refused(env, 'document.send', input)).toMatchObject({ code: 'warnings_not_acknowledged' });
      expect(env.mailbox).toHaveLength(0);
      expect(await run(env, 'invoice.get', { id: invoice['id'] })).toMatchObject({ deliveries: [], reopen: { allowed: true } });

      const sent = await run(env, 'document.send', { ...input, subject: 'Ihre Rechnung', acknowledgedWarnings: [CONSENT] });
      expect(sent).toMatchObject({ revision: 1, to: input.to, cc: input.cc, subject: 'Ihre Rechnung', attachmentName: `invoice-${invoice['number']}.pdf` });

      const message = env.mailbox[0];
      expect(message).toMatchObject({ organizationId: ORG, from: { name: 'Muster Fotografie', address: 'office@muster.example' }, replyTo: 'antwort@muster.example', to: input.to, cc: input.cc, bcc: ['office@muster.example'], subject: 'Ihre Rechnung', messageId: sent['messageId'] });
      expect(message?.text).toContain(`die Rechnung ${invoice['number']}`);
      expect(message?.connection).toMatchObject({ host: 'smtp.example.com', port: 587, security: 'starttls', username: 'office@muster.example' });
      expect(message?.attachments).toHaveLength(1);
      expect(message?.attachments[0]).toMatchObject({ filename: `invoice-${invoice['number']}.pdf`, contentType: 'application/pdf' });
      expect(Buffer.from(message?.attachments[0]?.content as Uint8Array).toString('latin1').startsWith('%PDF-')).toBe(true);

      const logged = env.accessLog.entries.filter((entry) => entry.kind === 'send');
      expect(logged).toHaveLength(1);
      expect(logged[0]).toMatchObject({ documentId: invoice['id'], fileId: invoice['pdfFileId'], actorId: 'u1' });

      const state = await run(env, 'invoice.get', { id: invoice['id'] });
      expect(state['deliveries']).toEqual([expect.objectContaining({ id: sent['deliveryId'], to: input.to, cc: input.cc, subject: 'Ihre Rechnung', revision: 1, actor: { type: 'user', id: 'test-user' } })]);
      expect(state['reopen']).toMatchObject({ allowed: false, reasonCode: 'left_marie' });
      expect(state['revisions'][0]['leftMarie']).toMatchObject({ left: true, kind: 'send' });
    });

    it('uses the default subject and text, lists the newest delivery first, and leaves the bcc out unless asked', async () => {
      await configure({ bccSelf: false, replyTo: null });
      contactId = await newContact({ eInvoiceConsent: true, eInvoiceConsentDate: '2026-01-05' });
      const invoice = await issuedInvoice();
      const defaults = await run(env, 'document.send.defaults', { id: invoice['id'] });
      await run(env, 'document.send', { id: invoice['id'], to: defaults['to'] });
      await run(env, 'document.send', { id: invoice['id'], to: defaults['to'], subject: 'Erinnerung' });
      expect(env.mailbox[0]).toMatchObject({ subject: defaults['subject'], text: defaults['body'], bcc: [], replyTo: null, cc: [] });
      expect((await run(env, 'invoice.get', { id: invoice['id'] }))['deliveries'].map((d: any) => d.subject)).toEqual(['Erinnerung', defaults['subject']]);
    });

    it('sends an estimate in each issued state, and shows the delivery on estimate.get', async () => {
      await configure();
      const estimate = await issuedEstimate();
      await run(env, 'document.send', { id: estimate['id'], to: ['kunde@example.com'] });
      await run(env, 'estimate.mark', { id: estimate['id'], status: 'accepted' });
      await run(env, 'document.send', { id: estimate['id'], to: ['kunde@example.com'] });
      expect((await run(env, 'estimate.get', { id: estimate['id'] }))['deliveries']).toHaveLength(2);
      expect(env.accessLog.entries.filter((entry) => entry.kind === 'send')).toHaveLength(2);
    });

    it('sends paid and cancelled invoices and a cancellation', async () => {
      await configure();
      contactId = await newContact({ eInvoiceConsent: true });
      const paid = await issuedInvoice();
      const payment = await run(env, 'invoice.record_payment', { id: paid['id'], paymentDate: '2026-05-20', amount: 1200_00, account: 'bank' });
      await run(env, 'journal.post', { id: payment['entry'].id });
      expect((await run(env, 'invoice.get', { id: paid['id'] }))['document']).toMatchObject({ status: 'paid' });
      const other = await issuedInvoice();
      const cancelled = await run(env, 'invoice.cancel', { id: other['id'], issueDate: '2026-05-12' });
      for (const id of [paid['id'], other['id'], cancelled['cancellation']['id']]) await run(env, 'document.send', { id, to: ['kunde@example.com'] });
      expect(env.mailbox).toHaveLength(3);
    });

    it('refuses a draft and a reopened invoice, and a send without mail settings', async () => {
      const draft = await run(env, 'invoice.draft.create', { contactId, issueDate: '2026-05-10', lines: [{ description: 'x', unitPrice: 100_00 }] });
      expect(await refused(env, 'document.send', { id: draft['id'], to: ['a@example.com'] })).toMatchObject({ code: 'wrong_status' });
      const estimateDraft = await run(env, 'estimate.draft.create', { contactId, issueDate: '2026-05-10', lines: [{ description: 'x', unitPrice: 100_00 }] });
      expect(await refused(env, 'document.send.defaults', { id: estimateDraft['id'] })).toMatchObject({ code: 'wrong_status' });

      const invoice = await issuedInvoice();
      expect(await refused(env, 'document.send', { id: invoice['id'], to: ['a@example.com'], acknowledgedWarnings: [CONSENT] })).toMatchObject({ code: 'mail_not_configured' });
      await configure();
      await run(env, 'invoice.reopen', { id: invoice['id'], reason: 'Tippfehler' });
      expect(await refused(env, 'document.send', { id: invoice['id'], to: ['a@example.com'], acknowledgedWarnings: [CONSENT] })).toMatchObject({ code: 'wrong_status' });
      expect(env.mailbox).toHaveLength(0);
      expect(env.accessLog.entries.filter((entry) => entry.kind === 'send')).toHaveLength(0);
    });

    it('checks the recipients: one to ten, valid, no line breaks in the subject', async () => {
      await configure();
      const invoice = await issuedInvoice();
      expect(await refused(env, 'document.send', { id: invoice['id'], to: [] })).toMatchObject({ reason: 'invalid_input' });
      expect(await refused(env, 'document.send', { id: invoice['id'], to: ['kein-mail'] })).toMatchObject({ reason: 'invalid_input' });
      expect(await refused(env, 'document.send', { id: invoice['id'], to: Array.from({ length: 11 }, (_, i) => `a${i}@example.com`) })).toMatchObject({ reason: 'invalid_input' });
      expect(await refused(env, 'document.send', { id: invoice['id'], to: ['a@example.com'], subject: 'Hallo\r\nBcc: x@example.com' })).toMatchObject({ reason: 'invalid_input' });
    });

    it('holds an agent\'s request for a person, with recipients, subject, text, attachment name and size', async () => {
      await configure();
      const invoice = await issuedInvoice();
      const held = await env.executor.execute('document.send', { id: invoice['id'], to: ['a@example.com'], acknowledgedWarnings: [CONSENT] }, context(agent, 'mcp'));
      expect(held).toMatchObject({ status: 'confirmation_required' });
      const preview = (held as unknown as { preview: { wouldSend: Record<string, any> } }).preview.wouldSend;
      expect(preview).toMatchObject({ documentId: invoice['id'], number: invoice['number'], to: ['a@example.com'], attachmentName: `invoice-${invoice['number']}.pdf` });
      expect(preview['attachmentSize']).toBeGreaterThan(1000);
      expect(preview['subject']).toContain(invoice['number']);
      expect(env.mailbox).toHaveLength(0);
    });

    it('fails with mail_failed and the server\'s text when the server refuses', async () => {
      await prepare({ failMail: '550 5.1.1 Mailbox unavailable' });
      await configure();
      contactId = await newContact({ eInvoiceConsent: true });
      const invoice = await issuedInvoice();
      const failure = await refused(env, 'document.send', { id: invoice['id'], to: ['a@example.com'] });
      expect(failure).toMatchObject({ code: 'mail_failed' });
      expect(failure.details).toContain('550 5.1.1 Mailbox unavailable');
      expect(env.mailbox).toHaveLength(0);
    });
  });
});
