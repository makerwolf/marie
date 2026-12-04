/**
 * `document.send` cut by the overall deadline of the mail gate, on PostgreSQL: the mail server takes the connection and then says nothing, the
 * real `SmtpMailSender` ends the send at its deadline, the command fails with `mail_failed`, and nothing is recorded (no delivery, no access
 * log entry, the document has not left). `mail_settings.test` answers `ok: false` with the text. Needs MARIE_TEST_DATABASE_URL (pnpm test:db).
 */
import { randomBytes } from 'node:crypto';
import { createServer, type Server, type Socket } from 'node:net';
import { CommandExecutor, CommandRegistry, CountryRegistry, type Actor, type CommandContext } from '@marie/core';
import { austria } from '@marie/country-at';
import { PgUnitOfWork, createOrganization } from '@marie/db';
import { createTestDatabase, databaseTestsEnabled, type TestDatabase } from '@marie/db/testing';
import { renderIssuedInvoice } from '@marie/einvoice';
import { FILE_STORE, InMemoryFileStore } from '@marie/files';
import { registerInvoicingCommands } from '@marie/invoicing';
import { registerBookingCommands, registerLedgerCommands, registerTaxProfileCommands } from '@marie/ledger';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ExternalCallGate } from './external-calls.js';
import { createMail } from './mail.js';
import { SecretBox } from './web/secret-box.js';

const SCOPES = new Set(['ledger:read', 'ledger:write', 'ledger:post', 'contacts:read', 'contacts:write', 'invoices:read', 'invoices:write', 'invoices:issue', 'files:read', 'documents:send', 'mail_settings:read', 'mail_settings:write']);
const PROFILE = { legalName: 'Muster Fotografie e.U.', addressLine1: 'Beispielgasse 1', postalCode: '5020', city: 'Salzburg', country: 'AT', vatId: 'ATU12345678', taxNumber: '91 123/4567', email: 'office@muster.example', iban: 'AT611904300234573201', bic: 'BKAUATWW', defaultPaymentDays: 14 };

describe.skipIf(!databaseTestsEnabled)('a send cut by the deadline on PostgreSQL', () => {
  let t: TestDatabase;
  let executor: CommandExecutor;
  let org: { id: string; user: string };
  let contactId: string;
  let silent: Server;
  const sockets: Socket[] = [];

  const ctx = (): CommandContext => ({ actor: { type: 'user', id: org.user, scopes: SCOPES } satisfies Actor, channel: 'api', organizationId: org.id, now: new Date('2026-05-20T09:00:00Z') });
  const exec = (name: string, input: unknown) => executor.execute(name, input, ctx());
  const run = async (name: string, input: unknown) => {
    const result = await exec(name, input);
    if (result.status !== 'executed') throw new Error(`${name}: ${JSON.stringify(result)}`);
    return result.output as Record<string, any>;
  };
  const rows = async (sql: string, params: unknown[] = []) => (await t.admin.query(sql, params)).rows;

  beforeAll(async () => {
    silent = createServer((socket) => {
      sockets.push(socket);
      socket.on('error', () => undefined);
    });
    await new Promise<void>((resolve) => silent.listen(0, '127.0.0.1', resolve));
    const port = (silent.address() as { port: number }).port;
    t = await createTestDatabase();
    const countries = new CountryRegistry();
    countries.register(austria);
    const registry = new CommandRegistry();
    registerLedgerCommands(registry);
    registerTaxProfileCommands(registry, countries);
    registerBookingCommands(registry, countries);
    const mail = createMail(new SecretBox(randomBytes(32)), { timeoutMs: 30_000, deadlineMs: 400, allowPrivateAddresses: true, gate: new ExternalCallGate(3) });
    registerInvoicingCommands(registry, countries, { renderer: { render: (input) => renderIssuedInvoice(input) }, mail });
    executor = new CommandExecutor({ registry, unitOfWork: new PgUnitOfWork(t.db, [[FILE_STORE, new InMemoryFileStore()]]) });
    const created = await createOrganization(t.db, { name: 'mail-deadline', country: 'AT', baseCurrency: 'EUR', ownerEmail: 'mail-deadline@example.test', ownerName: 'Mail Deadline' });
    org = { id: created.organizationId, user: created.ownerUserId };
    await run('chart.install_template', { locale: 'de-AT', accounts: austria.chart.template('AT:standard', '2026-03-15'), systemAccounts: austria.chart.systemAccounts('AT:standard') });
    await run('tax_profile.set', { validFrom: '2026-01-01', vatScheme: 'AT:standard', vatBasis: 'cash', vatFilingFrequency: 'monthly', profitVatTreatment: 'net' });
    await run('organization_profile.set', PROFILE);
    await run('mail_settings.set', { host: '127.0.0.1', port, security: 'none', username: 'office@muster.example', password: 'geheim', fromName: 'Muster Fotografie', fromAddress: 'office@muster.example', bccSelf: false });
    contactId = (await run('contact.create', { name: 'Beispiel Handels GmbH', email: 'einkauf@beispiel.example', eInvoiceConsent: true, addressLine1: 'Musterstraße 12', postalCode: '1010', city: 'Wien', country: 'AT', vatId: 'ATU87654321' }))['contact'].id as string;
  });
  afterAll(async () => {
    sockets.forEach((socket) => socket.destroy());
    await new Promise<void>((resolve) => silent.close(() => resolve()));
    await t.drop();
  });

  it('fails with mail_failed at the deadline and records nothing', async () => {
    const invoice = await run('invoice.issue', { id: (await run('invoice.draft.create', { contactId, issueDate: '2026-05-10', lines: [{ description: 'Fotoshooting', unitPrice: 1000_00 }] }))['id'] });
    const started = Date.now();
    const failed = await exec('document.send', { id: invoice['id'], to: ['einkauf@beispiel.example'] });
    expect(Date.now() - started).toBeLessThan(5000);
    expect(failed).toMatchObject({ status: 'rejected', code: 'mail_failed' });
    expect(JSON.stringify(failed)).toContain('took too long');
    expect(await rows(`SELECT count(*)::int AS n FROM document_delivery WHERE document_id = $1`, [invoice['id']])).toEqual([{ n: 0 }]);
    expect(await rows(`SELECT count(*)::int AS n FROM file_access_log WHERE file_id = $1`, [invoice['pdfFileId']])).toEqual([{ n: 0 }]);
    expect(await rows(`SELECT count(*)::int AS n FROM document_file_left($1, $2)`, [org.id, invoice['pdfFileId']])).toEqual([{ n: 0 }]);
    expect(sockets.length).toBeGreaterThan(0);
    expect(sockets.every((socket) => socket.destroyed || socket.readyState !== 'open')).toBe(true);
  });

  it('answers a test mail with ok: false and the plain text', async () => {
    expect(await run('mail_settings.test', { to: 'ich@example.com' })).toMatchObject({ ok: false, error: expect.stringContaining('took too long') });
  });
});
