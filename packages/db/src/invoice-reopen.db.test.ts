/**
 * Reopening issued invoices on PostgreSQL (migration 0013, ADR-0019): the policy, revisions that are never overwritten,
 * the triggers that let a frozen invoice change only through the two transitions, "left MARIE" from the access log,
 * payments and races, and the migration on rows that exist before it. See docs/spikes/0026-invoice-reopen-notes.md.
 */
import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CommandExecutor, CommandRegistry, CountryRegistry, type Actor, type CommandContext } from '@marie/core';
import { austria } from '@marie/country-at';
import { renderIssuedInvoice } from '@marie/einvoice';
import { FILE_STORE, InMemoryFileStore, decodeBase64 } from '@marie/files';
import { registerInvoicingCommands } from '@marie/invoicing';
import { registerReceiptCommands } from '@marie/receipts';
import { registerBookingCommands, registerLedgerCommands, registerTaxProfileCommands, registerVatReturnCommands } from '@marie/ledger';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createOrganization } from './bootstrap.js';
import { MIGRATIONS_DIRECTORY, migrate } from './migrate.js';
import { createTestDatabase, databaseTestsEnabled, inOrganization, seedOrganization, type TestDatabase } from './testing.js';
import { PgUnitOfWork } from './unit-of-work.js';

const SCOPES = new Set(['ledger:read', 'ledger:write', 'ledger:post', 'contacts:read', 'contacts:write', 'invoices:read', 'invoices:write', 'invoices:issue', 'files:read', 'file_access:read', 'audit:read']);
const user = (id: string): Actor => ({ type: 'user', id, scopes: SCOPES });
const agentOf = (userId: string, grantId = 'g1'): Actor => ({ type: 'agent', id: 'agent-1', onBehalfOfUserId: userId, grantId, scopes: SCOPES });

type Org = { id: string; user: string };
const PROFILE = {
  legalName: 'Muster Fotografie e.U.',
  addressLine1: 'Beispielgasse 1',
  postalCode: '5020',
  city: 'Salzburg',
  country: 'AT',
  vatId: 'ATU12345678',
  taxNumber: '91 123/4567',
  email: 'office@muster.example',
  iban: 'AT611904300234573201',
  bic: 'BKAUATWW',
  defaultPaymentDays: 14,
};

describe.skipIf(!databaseTestsEnabled)('reopening issued invoices on PostgreSQL', () => {
  let t: TestDatabase;
  let executor: CommandExecutor;
  let failing: CommandExecutor;
  let files: InMemoryFileStore;
  const orgs = {} as Record<'main' | 'strict' | 'warn' | 'other', Org>;

  const ctx = (org: Org, now = '2026-07-20T09:00:00Z', actor: Actor = user(org.user)): CommandContext => ({ actor, channel: 'api', organizationId: org.id, now: new Date(now) });
  const run = async (org: Org, name: string, input: unknown, now?: string, actor?: Actor) => {
    const result = await executor.execute(name, input, ctx(org, now, actor));
    if (result.status !== 'executed') throw new Error(`${name}: ${JSON.stringify(result)}`);
    return result.output as Record<string, any>;
  };
  const refused = async (org: Org, name: string, input: unknown, now?: string) => {
    const result = await executor.execute(name, input, ctx(org, now));
    if (result.status !== 'rejected') throw new Error(`${name} was not rejected: ${JSON.stringify(result)}`);
    return result;
  };
  const rows = async (sql: string, params: unknown[] = []) => (await t.admin.query(sql, params)).rows;
  const asApp = <T>(org: Org, work: (client: import('pg').PoolClient) => Promise<T>) => inOrganization(t.app, org.id, work, { type: 'user', id: org.user });
  /** A read of the file as the web app's viewer does it: a view. */
  const logView = (org: Org, fileId: string, documentId: string) =>
    asApp(org, (c) => c.query(`INSERT INTO file_access_log (organization_id, actor_type, actor_id, channel, file_id, document_id, kind) VALUES ($1, 'user', $2, 'ui', $3, $4, 'view')`, [org.id, org.user, fileId, documentId]));

  async function prepare(org: Org) {
    await run(org, 'chart.install_template', { locale: 'de-AT', accounts: austria.chart.template('AT:standard', '2026-03-15'), systemAccounts: austria.chart.systemAccounts('AT:standard') });
    await run(org, 'tax_profile.set', { validFrom: '2026-01-01', vatScheme: 'AT:standard', vatBasis: 'cash', vatFilingFrequency: 'monthly', profitVatTreatment: 'net' });
    await run(org, 'organization_profile.set', PROFILE);
  }
  const contactOf = async (org: Org) =>
    (await run(org, 'contact.create', { name: 'Beispiel Handels GmbH', addressLine1: 'Musterstraße 12', postalCode: '1010', city: 'Wien', country: 'AT', vatId: 'ATU87654321' }))['contact'].id as string;
  async function issued(org: Org, contactId: string, extra: Record<string, unknown> = {}) {
    const draft = await run(org, 'invoice.draft.create', { contactId, issueDate: '2026-05-10', serviceFrom: '2026-05-02', serviceTo: '2026-05-02', lines: [{ description: 'Fotoshooting', unitPrice: 1000_00 }], ...extra });
    return run(org, 'invoice.issue', { id: draft['id'] });
  }
  const contacts: Partial<Record<keyof typeof orgs, string>> = {};
  const contactFor = async (key: keyof typeof orgs) => (contacts[key] ??= await contactOf(orgs[key]));

  beforeAll(async () => {
    t = await createTestDatabase();
    for (const key of ['main', 'strict', 'warn', 'other'] as const) {
      const created = await createOrganization(t.db, { name: key, country: 'AT', baseCurrency: 'EUR', ownerEmail: `${key}@example.test`, ownerName: key });
      orgs[key] = { id: created.organizationId, user: created.ownerUserId };
    }
    const countries = new CountryRegistry();
    countries.register(austria);
    files = new InMemoryFileStore();
    const registry = new CommandRegistry();
    registerLedgerCommands(registry);
    registerTaxProfileCommands(registry, countries);
    registerBookingCommands(registry, countries);
    registerVatReturnCommands(registry, countries);
    registerReceiptCommands(registry, countries);
    registerInvoicingCommands(registry, countries, { renderer: { render: (input) => renderIssuedInvoice(input) } });
    executor = new CommandExecutor({ registry, unitOfWork: new PgUnitOfWork(t.db, [[FILE_STORE, files]]) });
    const failingRegistry = new CommandRegistry();
    registerLedgerCommands(failingRegistry);
    registerTaxProfileCommands(failingRegistry, countries);
    registerInvoicingCommands(failingRegistry, countries, { renderer: { render: async () => Promise.reject(new Error('the renderer broke')) } });
    failing = new CommandExecutor({ registry: failingRegistry, unitOfWork: new PgUnitOfWork(t.db, [[FILE_STORE, files]]) });
    for (const key of ['main', 'strict', 'warn', 'other'] as const) await prepare(orgs[key]);
    await run(orgs.strict, 'invoice_policy.set', { policy: 'strict' });
    await run(orgs.warn, 'invoice_policy.set', { policy: 'with_warning' });
  });
  afterAll(async () => {
    await t.drop();
  });

  describe('until_released (the default): a typo fixed in place', () => {
    let first: Record<string, any>;
    it('a new organization has no policy row and the default policy; a view does not take the file out of MARIE', async () => {
      const org = orgs.main;
      expect(await rows(`SELECT count(*)::int AS n FROM invoice_policy_change WHERE organization_id = $1`, [org.id])).toEqual([{ n: 0 }]);
      expect(await run(org, 'invoice_policy.get', {})).toMatchObject({ policy: 'until_released', isDefault: true });
      first = await issued(org, await contactFor('main'));
      expect(first).toMatchObject({ revision: 1, number: '2026-0001' });
      expect(await rows(`SELECT revision, number FROM document_revision WHERE document_id = $1`, [first['id']])).toEqual([{ revision: 1, number: '2026-0001' }]);
      await logView(org, first['pdfFileId'], first['id']);
      const state = await run(org, 'invoice.get', { id: first['id'] });
      expect(state['revisions'][0]['leftMarie']).toEqual({ left: false, at: null, kind: null });
      expect(state['reopen']).toMatchObject({ allowed: true, reasonCode: 'ok' });
    });

    it('reopens (the number is kept), edits, and issues again as revision 2 without a note; both PDFs are retrievable and the sequence is untouched', async () => {
      const org = orgs.main;
      const reopened = await run(org, 'invoice.reopen', { id: first['id'], reason: 'Tippfehler' });
      expect(reopened['document']).toMatchObject({ status: 'issued', reopened: true, number: '2026-0001', revision: 1 });
      expect(reopened['episode']).toMatchObject({ policy: 'until_released', state: 'open', reason: 'Tippfehler', leftMarie: { left: false } });
      await run(org, 'invoice.draft.update', { id: first['id'], lines: [{ description: 'Fotoshooting (Studio)', unitPrice: 1100_00 }] });
      const second = await run(org, 'invoice.issue', { id: first['id'] }, '2026-07-21T09:00:00Z');
      expect(second).toMatchObject({ status: 'issued', number: '2026-0001', revision: 2, legalNotes: [] });
      expect(second['pdfFileId']).not.toBe(first['pdfFileId']);
      const revisions = (await run(org, 'invoice.get', { id: first['id'] }))['revisions'];
      expect(revisions.map((r: any) => [r.revision, r.isCurrent, r.supersededByRevision, r.reason, r.policy])).toEqual([[1, false, 2, 'Tippfehler', 'until_released'], [2, true, null, null, null]]);
      // The server names the person behind a revision, an episode and a policy change (an id alone says nothing to the reader).
      const [name] = await rows(`SELECT display_name FROM app_user WHERE id = $1`, [org.user]);
      expect(revisions[0]).toMatchObject({ issuedBy: { type: 'user', id: org.user, name: name?.display_name }, supersededBy: { name: name?.display_name } });
      expect(await rows(`SELECT state FROM document_reopen WHERE document_id = $1`, [first['id']])).toEqual([{ state: 'reissued' }]);
      for (const revision of [1, 2]) {
        const file = await run(org, 'invoice.get_file', { id: first['id'], revision });
        expect(file['sha256']).toBe(revisions[revision - 1]['contentHash']);
        expect(Buffer.from(decodeBase64(file['contentBase64'], 10_000_000)).toString('latin1').startsWith('%PDF-1.7')).toBe(true);
      }
      // the number was not taken from the sequence again
      expect(await rows(`SELECT next_value::int AS n FROM number_sequence WHERE organization_id = $1 AND scope = 'invoice'`, [org.id])).toEqual([{ n: 2 }]);
      expect((await issued(org, await contactFor('main')))['number']).toBe('2026-0002');
    });

    it('a download takes the file out of MARIE: reopening is refused under until_released, with the access log as the reason', async () => {
      const org = orgs.main;
      const inv = await issued(org, await contactFor('main'));
      await run(org, 'invoice.get_file', { id: inv['id'] });
      const state = await run(org, 'invoice.get', { id: inv['id'] });
      expect(state['revisions'][0]['leftMarie']).toMatchObject({ left: true, kind: 'download' });
      expect(state['reopen']).toMatchObject({ allowed: false, reasonCode: 'left_marie' });
      expect(await refused(org, 'invoice.reopen', { id: inv['id'], reason: 'x' })).toMatchObject({ code: 'left_marie' });
      expect(await rows(`SELECT kind FROM file_access_log WHERE document_id = $1 AND kind <> 'view'`, [inv['id']])).toEqual([{ kind: 'download' }]);
    });

    it('names the agent behind a revision by the client name of its grant, as it names a person', async () => {
      const org = orgs.main;
      const grantId = (
        await rows(`INSERT INTO agent_grant (organization_id, client_id, client_name, granted_by_user_id, scopes) VALUES ($1, 'agent-1', 'Claude Code', $2, $3) RETURNING id`, [org.id, org.user, [...SCOPES]])
      )[0]?.id as string;
      const draft = await run(org, 'invoice.draft.create', { contactId: await contactFor('main'), issueDate: '2026-05-10', serviceFrom: '2026-05-02', serviceTo: '2026-05-02', lines: [{ description: 'Fotoshooting', unitPrice: 1000_00 }] });
      // An agent's issue waits for the person's approval, then runs as the agent.
      const held = await executor.execute('invoice.issue', { id: draft['id'] }, ctx(org, undefined, agentOf(org.user, grantId)));
      if (held.status !== 'confirmation_required') throw new Error(`not held: ${JSON.stringify(held)}`);
      const approved = await executor.approve(held.pendingActionId, ctx(org));
      if (approved.status !== 'executed') throw new Error(`not approved: ${JSON.stringify(approved)}`);
      const revisions = (await run(org, 'invoice.get', { id: draft['id'] }))['revisions'];
      expect(revisions[0]).toMatchObject({ issuedBy: { type: 'agent', id: 'agent-1', name: 'Claude Code' } });
      const events = (await run(org, 'invoice.history', { id: draft['id'], limit: 10 }))['events'] as Array<Record<string, any>>;
      expect(events.find((event) => event['command'] === 'invoice.issue')?.['actor']).toMatchObject({ type: 'agent', id: 'agent-1' });
    });

    it('an agent reading the PDF counts as leaving, whatever it says', async () => {
      const org = orgs.main;
      const inv = await issued(org, await contactFor('main'));
      await run(org, 'invoice.get_file', { id: inv['id'] }, undefined, agentOf(org.user));
      expect(await rows(`SELECT kind, actor_type FROM file_access_log WHERE document_id = $1`, [inv['id']])).toEqual([{ kind: 'agent', actor_type: 'agent' }]);
      // The access log filters by agent grant.
      expect((await run(org, 'file_access.list', { grantId: 'g1', documentId: inv['id'] }))['entries']).toMatchObject([{ grantId: 'g1', kind: 'agent' }]);
      expect((await run(org, 'file_access.list', { grantId: 'g2', documentId: inv['id'] }))['entries']).toEqual([]);
      expect((await run(org, 'invoice.get', { id: inv['id'] }))['revisions'][0]['leftMarie']).toMatchObject({ left: true, kind: 'agent' });
      expect(await refused(org, 'invoice.reopen', { id: inv['id'] })).toMatchObject({ code: 'left_marie' });
    });
  });

  describe('strict and with_warning', () => {
    it('strict refuses always, at the database as well', async () => {
      const org = orgs.strict;
      const inv = await issued(org, await contactFor('strict'));
      expect(await refused(org, 'invoice.reopen', { id: inv['id'] })).toMatchObject({ code: 'policy_strict' });
      expect((await run(org, 'invoice.get', { id: inv['id'] }))['reopen']).toMatchObject({ allowed: false, reasonCode: 'policy_strict' });
      await expect(
        asApp(org, (c) => c.query(`INSERT INTO document_reopen (organization_id, document_id, revision, policy, left_marie) VALUES ($1, $2, 1, 'with_warning', false)`, [org.id, inv['id']])),
      ).rejects.toThrow(/policy of this organization is strict/);
    });

    it('with_warning: no reason is needed while the invoice is inside, a reason is mandatory once it left; the new revision says it replaces the earlier version; both PDFs stay', async () => {
      const org = orgs.warn;
      const customer = await contactFor('warn');
      const quiet = await issued(org, customer);
      expect((await run(org, 'invoice.get', { id: quiet['id'] }))['reopen']).toMatchObject({ allowed: true, requiresReason: false, warning: null });
      await run(org, 'invoice.reopen', { id: quiet['id'] });
      await run(org, 'invoice.reopen.cancel', { id: quiet['id'] });

      const sent = await issued(org, customer);
      await run(org, 'invoice.get_file', { id: sent['id'] });
      const info = (await run(org, 'invoice.get', { id: sent['id'] }))['reopen'];
      expect(info).toMatchObject({ allowed: true, requiresReason: true });
      expect(info['warning']['de-AT']).toContain('verlassen');
      expect(await refused(org, 'invoice.reopen', { id: sent['id'] })).toMatchObject({ code: 'reason_required' });
      await expect(asApp(org, (c) => c.query(`INSERT INTO document_reopen (organization_id, document_id, revision, reason, policy, left_marie) VALUES ($1, $2, 1, NULL, 'until_released', false)`, [org.id, sent['id']]))).rejects.toThrow(/reason is required/);

      const reopened = await run(org, 'invoice.reopen', { id: sent['id'], reason: 'Falsche Leistungsbeschreibung' }, '2026-07-22T09:00:00Z');
      expect(reopened['episode']).toMatchObject({ policy: 'with_warning', reason: 'Falsche Leistungsbeschreibung', leftMarie: { left: true, kind: 'download' } });
      expect(reopened['document']).toMatchObject({ issueDate: '2026-07-22', dueDate: '2026-08-05' });
      await run(org, 'invoice.draft.update', { id: sent['id'], lines: [{ description: 'Fotoshooting, Studio, 2 Stunden', unitPrice: 1000_00 }] });
      const second = await run(org, 'invoice.issue', { id: sent['id'] }, '2026-07-22T09:00:00Z');
      expect(second).toMatchObject({ revision: 2, number: sent['number'], embeddedXml: true });
      expect(second['legalNotes'][0]['texts']['de-AT']).toBe('Berichtigte Rechnung. Ersetzt die Fassung vom 10.05.2026.');
      const revisions = (await run(org, 'invoice.get', { id: sent['id'] }))['revisions'];
      expect(revisions[0]).toMatchObject({ supersededByRevision: 2, reason: 'Falsche Leistungsbeschreibung', policy: 'with_warning', leftMarie: { left: true, kind: 'download' } });
      expect(revisions[1]['leftMarie']).toEqual({ left: false, at: null, kind: null });

      // both versions stay valid documents: the replaced one and the new one pass the PDF/A and EN 16931 checks when the validator is at hand
      const tools = process.env['MARIE_TOOLS_DIR'];
      const jar = tools !== undefined && existsSync(tools) ? readdirSync(tools).find((name) => /^Mustang-CLI-.*\.jar$/.test(name)) : undefined;
      if (jar !== undefined) {
        const dir = mkdtempSync(join(tmpdir(), 'marie-reopen-'));
        for (const revision of [1, 2]) {
          const file = await run(org, 'invoice.get_file', { id: sent['id'], revision });
          const path = join(dir, `rev${revision}.pdf`);
          writeFileSync(path, decodeBase64(file['contentBase64'], 10_000_000));
          let report: string;
          try {
            report = execFileSync('java', ['-jar', join(tools as string, jar), '--action', 'validate', '--source', path, '--disable-file-logging'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
          } catch (error) {
            report = String((error as { stdout?: string }).stdout ?? error);
          }
          expect(/<summary status="valid"\s*\/>\s*<\/validation>/.test(report), `revision ${revision}: ${report.slice(0, 600)}`).toBe(true);
        }
      }
    });

    it('switching the policy applies from then on and is recorded with old and new value', async () => {
      const org = orgs.main;
      const inv = await issued(org, await contactFor('main'));
      await run(org, 'invoice.get_file', { id: inv['id'] });
      expect(await refused(org, 'invoice.reopen', { id: inv['id'], reason: 'x' })).toMatchObject({ code: 'left_marie' });
      await run(org, 'invoice_policy.set', { policy: 'with_warning' });
      expect((await run(org, 'invoice_policy.get', {})).history[0]).toMatchObject({ policy: 'with_warning', previousPolicy: 'until_released' });
      expect((await run(org, 'invoice.reopen', { id: inv['id'], reason: 'Nachträglich' }))['episode']).toMatchObject({ policy: 'with_warning' });
      await run(org, 'invoice.reopen.cancel', { id: inv['id'] });
      await run(org, 'invoice_policy.set', { policy: 'until_released' });
      expect(await rows(`SELECT policy, previous_policy FROM invoice_policy_change WHERE organization_id = $1 ORDER BY id`, [org.id])).toEqual([
        { policy: 'with_warning', previous_policy: 'until_released' },
        { policy: 'until_released', previous_policy: 'with_warning' },
      ]);
      await expect(asApp(org, (c) => c.query(`UPDATE invoice_policy_change SET policy = 'strict'`))).rejects.toThrow(/permission denied/);
      await expect(t.admin.query(`DELETE FROM invoice_policy_change`)).rejects.toThrow(/never changed or deleted/);
    });
  });

  describe('the triggers', () => {
    it('a reopened invoice: header and lines change, nothing else; the number never; it is not deleted, paid or cancelled; restoring needs the revision unchanged', async () => {
      const org = orgs.other;
      const inv = await issued(org, await contactFor('other'));
      await run(org, 'invoice.reopen', { id: inv['id'] });
      const refuse = (sql: string, params: unknown[], pattern: RegExp) => expect(asApp(org, (c) => c.query(sql, params))).rejects.toThrow(pattern);
      // editable
      await asApp(org, (c) => c.query(`UPDATE document SET header_text = 'neu' WHERE id = $1`, [inv['id']]));
      // frozen
      await refuse(`UPDATE document SET number = '2026-9999' WHERE id = $1`, [inv['id']], /number of an invoice never changes/);
      await refuse(`UPDATE document SET organization_snapshot = '{}'::jsonb WHERE id = $1`, [inv['id']], /snapshots of a reopened invoice stay/);
      await refuse(`UPDATE document SET content_hash = repeat('b', 64) WHERE id = $1`, [inv['id']], /snapshots of a reopened invoice stay/);
      await refuse(`DELETE FROM document WHERE id = $1`, [inv['id']], /never deleted/);
      await refuse(`UPDATE document SET status = 'cancelled' WHERE id = $1`, [inv['id']], /issued again or restored/);
      await refuse(`UPDATE document SET status = 'paid' WHERE id = $1`, [inv['id']], /issued again or restored/);
      await refuse(`UPDATE document SET status = 'draft' WHERE id = $1`, [inv['id']], /issued again or restored/);
      // restoring with an edit that is still in place is refused
      await refuse(`UPDATE document SET status = 'issued' WHERE id = $1`, [inv['id']], /restored only with the content of the revision/);
      // issuing again by hand with the old file and a changed header is the same thing
      await refuse(`UPDATE document SET status = 'issued', header_text = 'x' WHERE id = $1`, [inv['id']], /restored only with the content/);
      // payments and cancellation cannot reach a reopened invoice
      expect(await refused(org, 'invoice.record_payment', { id: inv['id'], paymentDate: '2026-07-20', amount: 100, account: 'bank' })).toMatchObject({ code: 'wrong_status' });
      expect(await refused(org, 'invoice.cancel', { id: inv['id'] })).toMatchObject({ code: 'wrong_status' });
      expect(await refused(org, 'invoice.draft.discard', { id: inv['id'] })).toMatchObject({ code: 'number_consumed' });
      expect(await refused(org, 'invoice.reopen', { id: inv['id'] })).toMatchObject({ code: 'already_reopened' });
      const restored = await run(org, 'invoice.reopen.cancel', { id: inv['id'] });
      expect(restored['document']).toMatchObject({ status: 'issued', revision: 1, headerText: null, pdfFileId: inv['pdfFileId'] });
      expect(restored['episode']).toMatchObject({ state: 'cancelled' });
      expect(await rows(`SELECT count(*)::int AS n FROM document_revision WHERE document_id = $1`, [inv['id']])).toEqual([{ n: 1 }]);
    });

    it('revisions and episodes are write-once: nothing deletes them, nothing changes them but the supersession, once', async () => {
      const org = orgs.warn;
      const inv = await issued(org, await contactFor('warn'));
      await run(org, 'invoice.reopen', { id: inv['id'] });
      await run(org, 'invoice.draft.update', { id: inv['id'], headerText: 'Zweite Fassung' });
      await run(org, 'invoice.issue', { id: inv['id'] });
      for (const sql of [`DELETE FROM document_revision`, `UPDATE document_revision SET number = 'X'`, `UPDATE document_revision SET header_text = 'x'`, `UPDATE document_revision SET superseded_at = NULL`]) {
        await expect(t.admin.query(sql), sql).rejects.toThrow(/revisions of a document are never deleted|revision cannot be changed/);
      }
      await expect(t.admin.query(`DELETE FROM document_reopen`)).rejects.toThrow(/never deleted/);
      await expect(t.admin.query(`UPDATE document_reopen SET reason = 'x'`)).rejects.toThrow(/only closed, once/);
      await expect(t.admin.query(`UPDATE document_reopen SET state = 'open'`)).rejects.toThrow(/only closed, once/);
      await expect(t.admin.query(`TRUNCATE document_revision CASCADE`)).rejects.toThrow(/cannot be truncated/);
      await expect(asApp(org, (c) => c.query(`UPDATE document_revision SET superseded_at = now()`))).rejects.toThrow(/permission denied/);
      await expect(asApp(org, (c) => c.query(`INSERT INTO document_revision (organization_id, document_id, revision) VALUES ($1, $2, 9)`, [org.id, inv['id']]))).rejects.toThrow(/permission denied/);
      const stored = await rows(`SELECT revision, number, content_hash, rendered_pdf_file_id FROM document_revision WHERE document_id = $1 ORDER BY revision`, [inv['id']]);
      expect(stored).toHaveLength(2);
      expect(stored[0]?.number).toBe(stored[1]?.number);
    });

    it('a failed render leaves the invoice reopened, with no new revision and the number untouched', async () => {
      const org = orgs.warn;
      const inv = await issued(org, await contactFor('warn'));
      await run(org, 'invoice.reopen', { id: inv['id'] });
      await run(org, 'invoice.draft.update', { id: inv['id'], headerText: 'Geändert' });
      const result = await failing.execute('invoice.issue', { id: inv['id'] }, ctx(org));
      expect(result).toMatchObject({ status: 'rejected', code: 'render_failed' });
      expect(await rows(`SELECT status, number, header_text FROM document WHERE id = $1`, [inv['id']])).toEqual([{ status: 'reopened', number: inv['number'], header_text: 'Geändert' }]);
      expect(await rows(`SELECT count(*)::int AS n FROM document_revision WHERE document_id = $1`, [inv['id']])).toEqual([{ n: 1 }]);
      expect(await rows(`SELECT state FROM document_reopen WHERE document_id = $1`, [inv['id']])).toEqual([{ state: 'open' }]);
      expect((await run(org, 'invoice.issue', { id: inv['id'] }))['revision']).toBe(2);
    });

    it('issuing again must bring a new file, lines that add up, and cannot change the number or skip the episode', async () => {
      const org = orgs.warn;
      const inv = await issued(org, await contactFor('warn'));
      await run(org, 'invoice.reopen', { id: inv['id'] });
      await expect(
        asApp(org, (c) => c.query(`UPDATE document SET status = 'issued', content_hash = repeat('c', 64), net_total = 1 WHERE id = $1`, [inv['id']])),
      ).rejects.toThrow(/add up|restored only|number|file/);
      // without an open episode a frozen invoice cannot be moved to reopened by hand
      const other = await issued(org, await contactFor('warn'));
      await expect(asApp(org, (c) => c.query(`UPDATE document SET status = 'reopened' WHERE id = $1`, [other['id']]))).rejects.toThrow(/recorded reopen episode/);
      await run(org, 'invoice.reopen.cancel', { id: inv['id'] });
    });
  });

  describe('payments and races', () => {
    it('a payment, posted or draft, blocks reopening; the database refuses a reopen episode next to a payment', async () => {
      const org = orgs.main;
      await run(org, 'invoice_policy.set', { policy: 'with_warning' }).catch(() => undefined);
      const inv = await issued(org, await contactFor('main'));
      const paid = await run(org, 'invoice.record_payment', { id: inv['id'], paymentDate: '2026-06-03', amount: 1200_00, account: 'bank' });
      expect(await refused(org, 'invoice.reopen', { id: inv['id'], reason: 'x' })).toMatchObject({ code: 'has_payments' });
      await expect(asApp(org, (c) => c.query(`INSERT INTO document_reopen (organization_id, document_id, revision, policy, left_marie) VALUES ($1, $2, 1, 'with_warning', false)`, [org.id, inv['id']]))).rejects.toThrow(/payments are recorded/);
      await run(org, 'journal.post', { id: paid['entry'].id });
      expect(await refused(org, 'invoice.reopen', { id: inv['id'], reason: 'x' })).toMatchObject({ code: 'has_payments' });
      await run(org, 'journal.reverse', { id: paid['entry'].id });
      expect((await run(org, 'invoice.reopen', { id: inv['id'], reason: 'nach Storno der Zahlung' }))['document']['reopened']).toBe(true);
      await run(org, 'invoice.reopen.cancel', { id: inv['id'] });
    });

    it('two reopen calls cannot both succeed', async () => {
      const org = orgs.warn;
      const inv = await issued(org, await contactFor('warn'));
      const results = await Promise.all([1, 2, 3].map(() => executor.execute('invoice.reopen', { id: inv['id'], reason: 'parallel' }, ctx(org))));
      expect(results.filter((r) => r.status === 'executed')).toHaveLength(1);
      expect(results.filter((r) => r.status === 'rejected')).toHaveLength(2);
      expect(await rows(`SELECT state FROM document_reopen WHERE document_id = $1`, [inv['id']])).toEqual([{ state: 'open' }]);
      await run(org, 'invoice.reopen.cancel', { id: inv['id'] });
    });

    it('a reopen racing with a payment: exactly one of them wins, never both', async () => {
      const org = orgs.warn;
      for (let round = 0; round < 4; round += 1) {
        const inv = await issued(org, await contactFor('warn'));
        const [reopen, pay] = await Promise.all([
          executor.execute('invoice.reopen', { id: inv['id'], reason: 'race' }, ctx(org)),
          executor.execute('invoice.record_payment', { id: inv['id'], paymentDate: '2026-06-03', amount: 1200_00, account: 'bank' }, ctx(org)),
        ]);
        expect([reopen.status, pay.status].filter((s) => s === 'executed'), `round ${round}`).toHaveLength(1);
        const state = (await rows(`SELECT status FROM document WHERE id = $1`, [inv['id']]))[0]?.status;
        const payments = await rows(`SELECT count(*)::int AS n FROM document_payment WHERE document_id = $1 AND state <> 'reversed'`, [inv['id']]);
        expect(state === 'reopened' ? payments[0]?.n === 0 : payments[0]?.n === 1).toBe(true);
      }
    });
  });

  describe('logging and isolation', () => {
    it('audits issue, reopen with reason, policy and left-MARIE state, the re-issue and each policy change; the chain is intact', async () => {
      const org = orgs.warn;
      const events = await rows(`SELECT entry->>'command' AS command, entry->'input' AS input, entry->'output' AS output FROM audit_event WHERE organization_id = $1 ORDER BY seq`, [org.id]);
      const reopen = events.find((e) => e.command === 'invoice.reopen' && e.input.reason === 'Falsche Leistungsbeschreibung');
      expect(reopen?.output.episode).toMatchObject({ policy: 'with_warning', reason: 'Falsche Leistungsbeschreibung', leftMarie: { left: true, kind: 'download' } });
      expect(events.some((e) => e.command === 'invoice.issue' && e.output?.revision === 2)).toBe(true);
      expect(events.find((e) => e.command === 'invoice_policy.set')?.output).toMatchObject({ policy: 'with_warning', previousPolicy: 'until_released' });
      expect(events.some((e) => e.command === 'invoice.reopen.cancel')).toBe(true);
      expect(await run(org, 'audit.verify', {})).toMatchObject({ intact: true, firstBrokenSeq: null });
      // the access log filters the UI needs: by document and by kind
      const doc = (await rows(`SELECT document_id FROM file_access_log WHERE organization_id = $1 AND kind = 'download' LIMIT 1`, [org.id]))[0]?.document_id as string;
      const byDocument = await run(org, 'file_access.list', { documentId: doc });
      expect(byDocument['entries'].length).toBeGreaterThan(0);
      expect(byDocument['entries'].every((e: any) => e.documentId === doc)).toBe(true);
      const downloads = await run(org, 'file_access.list', { kind: 'download' });
      expect(downloads['entries'].length).toBeGreaterThan(0);
      expect(downloads['entries'].every((e: any) => e.kind === 'download')).toBe(true);
    });

    it('invoice.history lists the audited events of one invoice with who and why, and file_access.list names what was read and filters by person, subject and period', async () => {
      const org = orgs.warn;
      const doc = (await rows(`SELECT document_id FROM file_access_log WHERE organization_id = $1 AND kind = 'download' LIMIT 1`, [org.id]))[0]?.document_id as string;
      const history = await run(org, 'invoice.history', { id: doc });
      const commands = history['events'].map((event: any) => event.command);
      expect(commands).toEqual(expect.arrayContaining(['invoice.issue', 'invoice.reopen']));
      // Newest first, with who did it; the reopening carries the reason and the policy in force.
      expect(history['events'].map((event: any) => event.seq)).toEqual([...history['events'].map((event: any) => event.seq)].sort((a: number, b: number) => b - a));
      expect(history['events'].find((event: any) => event.command === 'invoice.reopen')).toMatchObject({ actor: { type: 'user', id: org.user }, policy: 'with_warning', reason: 'Falsche Leistungsbeschreibung' });
      // Nothing of other invoices: every event is about this document.
      expect(history['events'].every((event: any) => event.command.startsWith('invoice.'))).toBe(true);
      // The access log names the invoice and the revision, and who read it.
      const log = await run(org, 'file_access.list', { documentId: doc });
      expect(log['entries'][0]).toMatchObject({ documentId: doc, documentNumber: expect.stringMatching(/\d/), documentRevision: expect.any(Number), actorName: expect.any(String) });
      expect((await run(org, 'file_access.list', { subject: 'receipt' }))['entries']).toEqual([]);
      expect((await run(org, 'file_access.list', { subject: 'document' }))['entries'].length).toBeGreaterThan(0);
      expect((await run(org, 'file_access.list', { actorId: 'nobody' }))['entries']).toEqual([]);
      expect((await run(org, 'file_access.list', { documentId: doc, actorId: org.user }))['entries'].length).toBeGreaterThan(0);
      expect((await run(org, 'file_access.list', { grantId: 'no-such-grant' }))['entries']).toEqual([]);
      expect((await run(org, 'file_access.list', { from: '2999-01-01T00:00:00Z' }))['entries']).toEqual([]);
      expect((await run(org, 'file_access.list', { to: '2000-01-01T00:00:00Z' }))['entries']).toEqual([]);
    });

    it('another organization sees no revision, episode or policy, and cannot reopen what is not its own', async () => {
      const mine = await issued(orgs.main, await contactFor('main'));
      for (const table of ['document_revision', 'document_reopen', 'invoice_policy_change']) {
        const seen = await asApp(orgs.other, (c) => c.query(`SELECT count(*)::int AS n FROM ${table} WHERE organization_id = $1`, [orgs.main.id]));
        expect(seen.rows, table).toEqual([{ n: 0 }]);
      }
      expect(await refused(orgs.other, 'invoice.reopen', { id: mine['id'] })).toMatchObject({ code: 'not_found' });
      await expect(
        asApp(orgs.other, (c) => c.query(`INSERT INTO document_reopen (organization_id, document_id, revision, policy, left_marie) VALUES ($1, $2, 1, 'with_warning', false)`, [orgs.other.id, mine['id']])),
      ).rejects.toThrow(/foreign key|only an invoice/);
    });
  });

  describe('the migration on rows that exist before it', () => {
    it('gives every issued document revision 1 with the content it was issued with, and leaves drafts without one', async () => {
      const before = await createTestDatabase({ migrations: false });
      try {
        const directory = mkdtempSync(join(tmpdir(), 'marie-migrations-'));
        for (const name of readdirSync(MIGRATIONS_DIRECTORY).filter((file) => file < '0013')) cpSync(join(MIGRATIONS_DIRECTORY, name), join(directory, name));
        mkdirSync(directory, { recursive: true });
        await migrate({ connectionString: before.ownerUrl, directory });

        const org = await seedOrganization(before.admin, 'Old Org');
        const client = await before.admin.connect();
        let documentId = '';
        let draftId = '';
        try {
          await client.query('BEGIN');
          await client.query(`SELECT set_config('app.organization_id', $1, true), set_config('app.actor_type', 'user', true), set_config('app.actor_id', 'u', true)`, [org]);
          const account = (await client.query(`INSERT INTO account (organization_id, key, name, kind) VALUES ($1, 'rev', 'Revenue', 'income') RETURNING id`, [org])).rows[0].id;
          const contact = (await client.query(`INSERT INTO contact (organization_id, kind, name, is_business) VALUES ($1, 'company', 'Old Customer', true) RETURNING id`, [org])).rows[0].id;
          await client.query(`SELECT number_sequence_ensure('invoice', '{YYYY}-{seq:4}', 'yearly')`);
          const insertDoc = async () =>
            (await client.query(`INSERT INTO document (organization_id, type, contact_id, issue_date, service_date_from, service_date_to, currency, language, price_mode, net_total, tax_total, gross_total, totals)
                                 VALUES ($1, 'invoice', $2, '2026-05-10', '2026-05-02', '2026-05-02', 'EUR', 'de-AT', 'net', 10000, 2000, 12000, '{"net":10000,"tax":2000,"gross":12000,"byRate":[]}') RETURNING id`, [org, contact])).rows[0].id as string;
          documentId = await insertDoc();
          draftId = await insertDoc();
          await client.query(`INSERT INTO document_line (organization_id, document_id, position, description, quantity_milli, unit, unit_price, account_id, tax_code, tax_rate_bp, unit_price_net, discount_net, net, tax, gross)
                              VALUES ($1, $2, 1, 'Foto', 1000, 'piece', 10000, $3, 'AT:vat.standard', 2000, 10000, 0, 10000, 2000, 12000)`, [org, documentId, account]);
          const alloc = (await client.query(`SELECT * FROM document_allocate_number('invoice', '2026-05-10')`)).rows[0];
          const sha = 'a'.repeat(64);
          const file = (await client.query(`INSERT INTO file (organization_id, sha256, size_bytes, mime_type, original_name, storage_key, source, retain_until)
                                            VALUES ($1, $2, 10, 'application/pdf', 'x.pdf', $3, 'generated', '2033-12-31') RETURNING id`, [org, sha, `aa/${sha}`])).rows[0].id;
          await client.query(`UPDATE document SET status = 'issued', number = $2, number_sequence_id = $3, sequence_value = $4, sequence_year = $5, organization_snapshot = '{"legalName":"Old"}',
                              contact_snapshot = '{"name":"Old Customer"}', tax_profile_snapshot = '{}', legal_notes = '[]', rendering = '{"embeddedXml":false}', acknowledged_warnings = '[]',
                              rendered_pdf_file_id = $6, content_hash = $7 WHERE id = $1`, [documentId, alloc.formatted, alloc.sequence_id, alloc.seq_value, alloc.seq_year, file, sha]);
          await client.query('COMMIT');
        } catch (error) {
          await client.query('ROLLBACK');
          throw error;
        } finally {
          client.release();
        }

        await migrate({ connectionString: before.ownerUrl });
        const revisions = (await before.admin.query(`SELECT document_id, revision, number, gross_total::int AS gross, lines, content_hash, superseded_at FROM document_revision ORDER BY document_id`)).rows;
        expect(revisions).toHaveLength(1);
        expect(revisions[0]).toMatchObject({ document_id: documentId, revision: 1, number: '2026-0001', gross: 12000, content_hash: 'a'.repeat(64), superseded_at: null });
        expect(revisions[0].lines).toHaveLength(1);
        expect(revisions[0].lines[0]).toMatchObject({ position: 1, description: 'Foto', net: 10000, tax: 2000 });
        expect((await before.admin.query(`SELECT 1 FROM document_revision WHERE document_id = $1`, [draftId])).rows).toEqual([]);
        // the old rows follow the new rules at once: the issued invoice is reopenable in the database's eyes (policy default), the revision is protected
        await expect(before.admin.query(`DELETE FROM document_revision`)).rejects.toThrow(/never deleted/);
        expect((await before.admin.query(`SELECT kind FROM file_access_log`)).rows).toEqual([]);
      } finally {
        await before.drop();
      }
    });
  });
});
