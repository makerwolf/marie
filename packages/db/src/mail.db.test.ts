/**
 * Sending documents by e-mail on PostgreSQL (migration 0016): the mail settings row with its sealed password, the append-only
 * delivery table with its guards, row-level security, and the rollback of a send that the mail server refuses.
 */
import { createCipheriv, randomBytes } from 'node:crypto';
import { CommandExecutor, CommandRegistry, CountryRegistry, type Actor, type CommandContext } from '@marie/core';
import { austria } from '@marie/country-at';
import { renderIssuedInvoice } from '@marie/einvoice';
import { FILE_STORE, InMemoryFileStore } from '@marie/files';
import { registerInvoicingCommands, type MailMessage } from '@marie/invoicing';
import { registerBookingCommands, registerLedgerCommands, registerTaxProfileCommands } from '@marie/ledger';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createOrganization } from './bootstrap.js';
import { createTestDatabase, databaseTestsEnabled, inOrganization, type TestDatabase } from './testing.js';
import { PgUnitOfWork } from './unit-of-work.js';

const SCOPES = new Set(['ledger:read', 'ledger:write', 'ledger:post', 'contacts:read', 'contacts:write', 'invoices:read', 'invoices:write', 'invoices:issue', 'estimates:read', 'estimates:write', 'estimates:issue', 'files:read', 'documents:send', 'mail_settings:read', 'mail_settings:write']);
const PROFILE = { legalName: 'Muster Fotografie e.U.', addressLine1: 'Beispielgasse 1', postalCode: '5020', city: 'Salzburg', country: 'AT', vatId: 'ATU12345678', taxNumber: '91 123/4567', email: 'office@muster.example', iban: 'AT611904300234573201', bic: 'BKAUATWW', defaultPaymentDays: 14 };
const SETTINGS = { host: 'smtp.example.com', port: 587, security: 'starttls', username: 'office@muster.example', password: 'sehr-geheimes-passwort', fromName: 'Muster Fotografie', fromAddress: 'office@muster.example', bccSelf: false };
const KEY = randomBytes(32);

/** Stands in for the secret box of the server: a value with its layout (0x01, key id, nonce, ciphertext, tag). */
function seal(plaintext: string): Buffer {
  const nonce = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', KEY, nonce);
  const body = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  return Buffer.concat([Buffer.of(1), randomBytes(4), nonce, body, cipher.getAuthTag()]);
}

describe.skipIf(!databaseTestsEnabled)('sending documents by e-mail on PostgreSQL', () => {
  let t: TestDatabase;
  let executor: CommandExecutor;
  let failingExecutor: CommandExecutor;
  const sent: MailMessage[] = [];
  const orgs = {} as Record<'main' | 'other', { id: string; user: string }>;
  let contactId: string;

  const ctx = (org: { id: string; user: string }, now: string): CommandContext => ({ actor: { type: 'user', id: org.user, scopes: SCOPES } satisfies Actor, channel: 'api', organizationId: org.id, now: new Date(now) });
  const exec = async (who: CommandExecutor, org: { id: string; user: string }, name: string, input: unknown, now = '2026-05-20T09:00:00Z') => who.execute(name, input, ctx(org, now));
  const run = async (name: string, input: unknown, org = orgs.main) => {
    const result = await exec(executor, org, name, input);
    if (result.status !== 'executed') throw new Error(`${name}: ${JSON.stringify(result)}`);
    return result.output as Record<string, any>;
  };
  const rows = async (sql: string, params: unknown[] = []) => (await t.admin.query(sql, params)).rows;
  const asApp = <T>(org: { id: string; user: string }, work: (client: import('pg').PoolClient) => Promise<T>) => inOrganization(t.app, org.id, work, { type: 'user', id: org.user });
  const issued = async () => run('invoice.issue', { id: (await run('invoice.draft.create', { contactId, issueDate: '2026-05-10', lines: [{ description: 'Fotoshooting', unitPrice: 1000_00 }] }))['id'] });

  async function newOrganization(name: string) {
    const created = await createOrganization(t.db, { name, country: 'AT', baseCurrency: 'EUR', ownerEmail: `${name}@example.test`, ownerName: name });
    return { id: created.organizationId, user: created.ownerUserId };
  }

  beforeAll(async () => {
    t = await createTestDatabase();
    const countries = new CountryRegistry();
    countries.register(austria);
    // one file store for both executors, so the PDF stored by one can be read by the other
    const files = new InMemoryFileStore();
    const withFiles = (send: (message: MailMessage) => Promise<{ messageId: string }>) => {
      const registry = new CommandRegistry();
      registerLedgerCommands(registry);
      registerTaxProfileCommands(registry, countries);
      registerBookingCommands(registry, countries);
      registerInvoicingCommands(registry, countries, { renderer: { render: (input) => renderIssuedInvoice(input) }, mail: { sender: { send }, sealer: { seal: (password) => seal(password) } } });
      return new CommandExecutor({ registry, unitOfWork: new PgUnitOfWork(t.db, [[FILE_STORE, files]]) });
    };
    executor = withFiles(async (message) => {
      sent.push(message);
      return { messageId: message.messageId };
    });
    failingExecutor = withFiles(async () => Promise.reject(new Error('554 5.7.1 Relay access denied')));
    orgs.main = await newOrganization('mail-main');
    orgs.other = await newOrganization('mail-other');
    await run('chart.install_template', { locale: 'de-AT', accounts: austria.chart.template('AT:standard', '2026-03-15'), systemAccounts: austria.chart.systemAccounts('AT:standard') });
    await run('tax_profile.set', { validFrom: '2026-01-01', vatScheme: 'AT:standard', vatBasis: 'cash', vatFilingFrequency: 'monthly', profitVatTreatment: 'net' });
    await run('organization_profile.set', PROFILE);
    contactId = (await run('contact.create', { name: 'Beispiel Handels GmbH', email: 'einkauf@beispiel.example', eInvoiceConsent: true, addressLine1: 'Musterstraße 12', postalCode: '1010', city: 'Wien', country: 'AT', vatId: 'ATU87654321' }))['contact'].id as string;
  });
  afterAll(async () => {
    await t.drop();
  });

  describe('the mail settings', () => {
    it('keep one row per organization with the password only sealed: nothing in clear in the table, the output or the audit log', async () => {
      const saved = await run('mail_settings.set', SETTINGS);
      expect(saved).toMatchObject({ passwordSet: true, configured: true, host: 'smtp.example.com' });
      expect(JSON.stringify(saved)).not.toContain('geheimes');
      const [row] = await rows(`SELECT password_sealed, to_jsonb(m)::text AS everything FROM mail_settings m WHERE organization_id = $1`, [orgs.main.id]);
      expect((row.password_sealed as Buffer)[0]).toBe(1);
      expect((row.password_sealed as Buffer).length).toBeGreaterThanOrEqual(34);
      expect(row.everything).not.toContain('geheimes');
      expect((row.password_sealed as Buffer).toString('latin1')).not.toContain('geheimes');
      const events = await rows(`SELECT entry::text AS entry FROM audit_event WHERE organization_id = $1 AND command = 'mail_settings.set'`, [orgs.main.id]);
      expect(events).toHaveLength(1);
      expect(events[0].entry).not.toContain('geheimes');
      expect(events[0].entry).toContain('"password": "set"');

      // a second save updates the same row; absent keeps the sealed password, null removes it
      const { password: _password, ...without } = SETTINGS;
      await run('mail_settings.set', { ...without, port: 465, security: 'tls' });
      expect(await rows(`SELECT port, security, password_sealed IS NOT NULL AS has_password FROM mail_settings WHERE organization_id = $1`, [orgs.main.id])).toEqual([{ port: 465, security: 'tls', has_password: true }]);
      expect(await run('mail_settings.set', { ...without, password: null })).toMatchObject({ passwordSet: false });
      await run('mail_settings.set', SETTINGS);
    });

    it('refuse a plain-text password, encryption switched off for a remote host, and deletion, in the database itself', async () => {
      await expect(asApp(orgs.main, (c) => c.query(`UPDATE mail_settings SET password_sealed = convert_to('sehr-geheimes-passwort', 'UTF8')`))).rejects.toThrow(/password_sealed/);
      await expect(asApp(orgs.main, (c) => c.query(`UPDATE mail_settings SET security = 'none'`))).rejects.toThrow(/mail_settings_no_plain_text/);
      await expect(asApp(orgs.main, (c) => c.query(`UPDATE mail_settings SET security = 'none', host = '127.0.0.1'`))).resolves.toBeDefined();
      await run('mail_settings.set', SETTINGS);
      await expect(asApp(orgs.main, (c) => c.query(`DELETE FROM mail_settings`))).rejects.toThrow(/permission denied/);
      await expect(t.admin.query(`DELETE FROM mail_settings WHERE organization_id = $1`, [orgs.main.id])).rejects.toThrow(/never deleted/);
      await expect(t.admin.query(`TRUNCATE mail_settings`)).rejects.toThrow(/cannot be truncated/);
    });

    it('are the organization\'s own: another organization sees nothing and writes nothing into it', async () => {
      expect(await run('mail_settings.get', {}, orgs.other)).toMatchObject({ configured: false, passwordSet: false });
      const seen = await asApp(orgs.other, (c) => c.query(`SELECT count(*)::int AS n FROM mail_settings`));
      expect(seen.rows).toEqual([{ n: 0 }]);
      await expect(
        asApp(orgs.other, (c) => c.query(`INSERT INTO mail_settings (organization_id, host, port, security, from_name, from_address) VALUES ($1, 'smtp.example.com', 587, 'tls', 'X', 'x@example.com')`, [orgs.main.id])),
      ).rejects.toThrow(/row-level security/);
    });
  });

  describe('sending', () => {
    it('records the delivery, a send entry in the file access log and the left-MARIE state, all in the database', async () => {
      const invoice = await issued();
      const before = sent.length;
      const out = await run('document.send', { id: invoice['id'], to: ['einkauf@beispiel.example'], cc: ['chef@beispiel.example'] });
      expect(sent).toHaveLength(before + 1);
      expect(sent.at(-1)).toMatchObject({ to: ['einkauf@beispiel.example'], cc: ['chef@beispiel.example'], messageId: out['messageId'], attachments: [{ filename: `invoice-${invoice['number']}.pdf` }] });
      const [delivery] = await rows(`SELECT revision, to_addresses, cc_addresses, subject, message_id, attachment_file_id, sent_by_actor_type, sent_by_actor_id FROM document_delivery WHERE document_id = $1`, [invoice['id']]);
      expect(delivery).toMatchObject({ revision: 1, to_addresses: ['einkauf@beispiel.example'], cc_addresses: ['chef@beispiel.example'], message_id: out['messageId'], attachment_file_id: invoice['pdfFileId'], sent_by_actor_type: 'user', sent_by_actor_id: orgs.main.user });
      expect(await rows(`SELECT kind, document_id FROM file_access_log WHERE file_id = $1`, [invoice['pdfFileId']])).toEqual([{ kind: 'send', document_id: invoice['id'] }]);
      expect(await rows(`SELECT left_kind FROM document_file_left($1, $2)`, [orgs.main.id, invoice['pdfFileId']])).toEqual([{ left_kind: 'send' }]);
      const state = await run('invoice.get', { id: invoice['id'] });
      expect(state['deliveries']).toHaveLength(1);
      expect(state['deliveries'][0]).toMatchObject({ to: ['einkauf@beispiel.example'], revision: 1, actor: { type: 'user', id: orgs.main.user } });
      expect(state['reopen']).toMatchObject({ allowed: false, reasonCode: 'left_marie' });
    });

    it('sends an advance invoice that a final invoice has settled, as a paid or cancelled invoice can be sent again', async () => {
      const advance = await run('invoice.issue', {
        id: (await run('invoice.draft.create', { contactId, kind: 'advance', issueDate: '2026-05-02', serviceFrom: '2026-05-15', serviceTo: '2026-05-20', lines: [{ description: 'Anzahlung Fotoshooting', unitPrice: 1000_00 }] }))['id'],
      });
      const payment = await run('invoice.record_payment', { id: advance['id'], paymentDate: '2026-05-10', amount: 1200_00, account: 'bank' });
      await run('journal.post', { id: payment['entry'].id });
      await run('invoice.issue', {
        id: (await run('invoice.draft.create', { contactId, kind: 'final', advanceInvoiceIds: [advance['id']], issueDate: '2026-05-20', serviceFrom: '2026-05-15', serviceTo: '2026-05-20', lines: [{ description: 'Fotoshooting', unitPrice: 3000_00 }] }))['id'],
      });
      expect((await run('invoice.get', { id: advance['id'] }))['document']).toMatchObject({ status: 'settled' });
      const before = sent.length;
      await run('document.send', { id: advance['id'], to: ['einkauf@beispiel.example'] });
      expect(sent).toHaveLength(before + 1);
      expect(sent.at(-1)).toMatchObject({ attachments: [{ filename: `invoice-${advance['number']}.pdf` }] });
      expect(await rows(`SELECT count(*)::int AS n FROM document_delivery WHERE document_id = $1`, [advance['id']])).toEqual([{ n: 1 }]);
    });

    it('records nothing when the mail server refuses: no delivery, no access log entry, the document has not left', async () => {
      const invoice = await issued();
      const failed = await exec(failingExecutor, orgs.main, 'document.send', { id: invoice['id'], to: ['einkauf@beispiel.example'] });
      expect(failed).toMatchObject({ status: 'rejected', code: 'mail_failed' });
      expect(JSON.stringify(failed)).toContain('554 5.7.1 Relay access denied');
      expect(await rows(`SELECT count(*)::int AS n FROM document_delivery WHERE document_id = $1`, [invoice['id']])).toEqual([{ n: 0 }]);
      expect(await rows(`SELECT count(*)::int AS n FROM file_access_log WHERE file_id = $1`, [invoice['pdfFileId']])).toEqual([{ n: 0 }]);
      expect(await rows(`SELECT count(*)::int AS n FROM document_file_left($1, $2)`, [orgs.main.id, invoice['pdfFileId']])).toEqual([{ n: 0 }]);
      expect((await run('invoice.get', { id: invoice['id'] }))['reopen']).toMatchObject({ allowed: true });
    });

    it('keeps deliveries: never changed, deleted or truncated, not written for a draft, a reopened invoice or another document\'s file', async () => {
      const invoice = await issued();
      await run('document.send', { id: invoice['id'], to: ['einkauf@beispiel.example'] });
      await expect(t.admin.query(`UPDATE document_delivery SET subject = 'x' WHERE document_id = $1`, [invoice['id']])).rejects.toThrow(/never changed or deleted/);
      await expect(t.admin.query(`DELETE FROM document_delivery WHERE document_id = $1`, [invoice['id']])).rejects.toThrow(/never changed or deleted/);
      await expect(t.admin.query(`TRUNCATE document_delivery`)).rejects.toThrow(/cannot be truncated/);

      const insert = (documentId: unknown, fileId: unknown) =>
        asApp(orgs.main, (c) =>
          c.query(`INSERT INTO document_delivery (organization_id, document_id, revision, to_addresses, cc_addresses, subject, body, attachment_file_id, message_id) VALUES ($1, $2, 1, '["a@example.com"]', '[]', 's', 'b', $3, '<x@y>')`, [orgs.main.id, documentId, fileId]),
        );
      const draft = await run('invoice.draft.create', { contactId, issueDate: '2026-05-10', lines: [{ description: 'x', unitPrice: 100_00 }] });
      await expect(insert(draft['id'], invoice['pdfFileId'])).rejects.toThrow(/only an issued document can be sent/);
      const other = await issued();
      await expect(insert(other['id'], invoice['pdfFileId'])).rejects.toThrow(/PDF of that revision/);
      await run('invoice_policy.set', { policy: 'with_warning' });
      const reopenable = await issued();
      await run('invoice.reopen', { id: reopenable['id'] });
      await expect(insert(reopenable['id'], reopenable['pdfFileId'])).rejects.toThrow(/only an issued document can be sent/);
      await expect(insert(other['id'], other['pdfFileId'])).resolves.toBeDefined();
    });

    it('are the organization\'s own: another organization sees no delivery and cannot write one for it', async () => {
      const invoice = await issued();
      await run('document.send', { id: invoice['id'], to: ['einkauf@beispiel.example'] });
      const seen = await asApp(orgs.other, (c) => c.query(`SELECT count(*)::int AS n FROM document_delivery WHERE organization_id = $1`, [orgs.main.id]));
      expect(seen.rows).toEqual([{ n: 0 }]);
      await expect(
        asApp(orgs.other, (c) => c.query(`INSERT INTO document_delivery (organization_id, document_id, revision, to_addresses, cc_addresses, subject, body, attachment_file_id, message_id) VALUES ($1, $2, 1, '["a@example.com"]', '[]', 's', 'b', $3, '<x@y>')`, [orgs.main.id, invoice['id'], invoice['pdfFileId']])),
      ).rejects.toThrow(/row-level security|only an issued document/);
    });
  });
});
