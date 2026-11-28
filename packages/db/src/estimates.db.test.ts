/**
 * Estimates on PostgreSQL (migration 0014): the transitions the document guard allows, the validity column and its checks,
 * the conversion link (the one link that can be deleted, only with its invoice draft), numbering, and what an estimate can
 * never do (be paid, be reopened, be cancelled).
 */
import { CommandExecutor, CommandRegistry, CountryRegistry, type Actor, type CommandContext } from '@marie/core';
import { austria } from '@marie/country-at';
import { renderIssuedInvoice } from '@marie/einvoice';
import { FILE_STORE, InMemoryFileStore } from '@marie/files';
import { registerInvoicingCommands } from '@marie/invoicing';
import { registerBookingCommands, registerLedgerCommands, registerTaxProfileCommands } from '@marie/ledger';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createOrganization } from './bootstrap.js';
import { createTestDatabase, databaseTestsEnabled, inOrganization, type TestDatabase } from './testing.js';
import { PgUnitOfWork } from './unit-of-work.js';

const SCOPES = new Set(['ledger:read', 'ledger:write', 'ledger:post', 'contacts:read', 'contacts:write', 'invoices:read', 'invoices:write', 'invoices:issue', 'estimates:read', 'estimates:write', 'estimates:issue', 'files:read']);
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

describe.skipIf(!databaseTestsEnabled)('estimates on PostgreSQL', () => {
  let t: TestDatabase;
  let executor: CommandExecutor;
  let org: { id: string; user: string };
  let contactId: string;

  const ctx = (now: string): CommandContext => ({ actor: { type: 'user', id: org.user, scopes: SCOPES } satisfies Actor, channel: 'api', organizationId: org.id, now: new Date(now) });
  const run = async (name: string, input: unknown, now = '2026-05-20T09:00:00Z') => {
    const result = await executor.execute(name, input, ctx(now));
    if (result.status !== 'executed') throw new Error(`${name}: ${JSON.stringify(result)}`);
    return result.output as Record<string, any>;
  };
  const refused = async (name: string, input: unknown) => {
    const result = await executor.execute(name, input, ctx('2026-05-20T09:00:00Z'));
    if (result.status !== 'rejected') throw new Error(`${name} was not rejected: ${JSON.stringify(result)}`);
    return result;
  };
  const rows = async (sql: string, params: unknown[] = []) => (await t.admin.query(sql, params)).rows;
  const asApp = <T>(work: (client: import('pg').PoolClient) => Promise<T>) => inOrganization(t.app, org.id, work, { type: 'user', id: org.user });
  const draft = (extra: Record<string, unknown> = {}) => run('estimate.draft.create', { contactId, issueDate: '2026-05-10', lines: [{ description: 'Fotoshooting', unitPrice: 1000_00 }], ...extra });
  const sent = async (extra: Record<string, unknown> = {}) => run('estimate.issue', { id: (await draft(extra))['id'] });
  const invoiceDraft = () => run('invoice.draft.create', { contactId, issueDate: '2026-05-10', lines: [{ description: 'Fotoshooting', unitPrice: 1000_00 }] });

  beforeAll(async () => {
    t = await createTestDatabase();
    const created = await createOrganization(t.db, { name: 'estimates', country: 'AT', baseCurrency: 'EUR', ownerEmail: 'estimates@example.test', ownerName: 'estimates' });
    org = { id: created.organizationId, user: created.ownerUserId };
    const countries = new CountryRegistry();
    countries.register(austria);
    const registry = new CommandRegistry();
    registerLedgerCommands(registry);
    registerTaxProfileCommands(registry, countries);
    registerBookingCommands(registry, countries);
    registerInvoicingCommands(registry, countries, { renderer: { render: (input) => renderIssuedInvoice(input) } });
    executor = new CommandExecutor({ registry, unitOfWork: new PgUnitOfWork(t.db, [[FILE_STORE, new InMemoryFileStore()]]) });
    await run('chart.install_template', { locale: 'de-AT', accounts: austria.chart.template('AT:standard', '2026-03-15'), systemAccounts: austria.chart.systemAccounts('AT:standard') });
    await run('tax_profile.set', { validFrom: '2026-01-01', vatScheme: 'AT:standard', vatBasis: 'cash', vatFilingFrequency: 'monthly', profitVatTreatment: 'net' });
    await run('organization_profile.set', PROFILE);
    contactId = (await run('contact.create', { name: 'Beispiel Handels GmbH', addressLine1: 'Musterstraße 12', postalCode: '1010', city: 'Wien', country: 'AT', vatId: 'ATU87654321' }))['contact'].id as string;
  });
  afterAll(async () => {
    await t.drop();
  });

  it('issues with a number of its own series, stores the validity on the row and the revision, and writes revision 1 only', async () => {
    const first = await sent({ validUntil: '2026-06-30' });
    expect(first).toMatchObject({ status: 'issued', number: 'AN-2026-0001', validUntil: '2026-06-30', revision: 1, embeddedXml: false });
    const [row] = await rows(`SELECT valid_until::text, due_date, service_date_from::text AS f, service_date_to::text AS tto, issue_date::text AS i FROM document WHERE id = $1`, [first['id']]);
    expect(row).toMatchObject({ valid_until: '2026-06-30', due_date: null, f: '2026-05-10', tto: '2026-05-10', i: '2026-05-10' });
    expect(await rows(`SELECT revision, number, valid_until::text FROM document_revision WHERE document_id = $1`, [first['id']])).toEqual([{ revision: 1, number: 'AN-2026-0001', valid_until: '2026-06-30' }]);
    expect(await rows(`SELECT mime_type, original_name FROM file WHERE id = $1`, [first['pdfFileId']])).toEqual([{ mime_type: 'application/pdf', original_name: 'estimate-AN-2026-0001.pdf' }]);
    await expect(t.admin.query(`UPDATE file SET size_bytes = size_bytes + 1 WHERE id = $1`, [first['pdfFileId']])).rejects.toThrow();
    // the invoice series is separate: it starts at its own first number
    expect((await run('invoice.issue', { id: (await invoiceDraft())['id'] }))['number']).toBe('2026-0001');
    expect((await sent())['number']).toBe('AN-2026-0002');
  });

  it('continues a series set by the user, and refuses a counter at or below an issued number', async () => {
    const before = await sent();
    const highest = Number((before['number'] as string).slice(-4));
    await expect(refused('number_sequence.set', { scope: 'estimate', pattern: 'AN-{YYYY}-{seq:4}', reset: 'yearly', nextValue: highest })).resolves.toMatchObject({ code: 'number_sequence_invalid' });
    await run('number_sequence.set', { scope: 'estimate', pattern: 'ANG-{YYYY}-{seq:3}', reset: 'yearly', nextValue: 50 });
    expect((await sent())['number']).toBe('ANG-2026-050');
    expect(await rows(`SELECT scope FROM number_sequence WHERE organization_id = $1 ORDER BY scope`, [org.id])).toEqual([{ scope: 'estimate' }, { scope: 'invoice' }]);
  });

  describe('the three issued states', () => {
    it('are switched among freely, nothing else on the row changes, and no revision is written', async () => {
      const e = await sent();
      const before = (await rows(`SELECT to_jsonb(d) - 'status' AS rest FROM document d WHERE id = $1`, [e['id']]))[0];
      for (const status of ['accepted', 'declined', 'issued', 'accepted', 'issued', 'declined']) {
        expect(await run('estimate.mark', { id: e['id'], status })).toMatchObject({ status, revision: 1 });
        expect((await rows(`SELECT to_jsonb(d) - 'status' AS rest FROM document d WHERE id = $1`, [e['id']]))[0]).toEqual(before);
      }
      expect(await rows(`SELECT count(*)::int AS n FROM document_revision WHERE document_id = $1`, [e['id']])).toEqual([{ n: 1 }]);
    });

    it('are the only states an issued estimate can have; a draft is issued, not accepted, and an invoice is never accepted', async () => {
      const e = await sent();
      for (const status of ['draft', 'paid', 'partly_paid', 'cancelled', 'reopened', 'expired']) {
        await expect(t.admin.query(`UPDATE document SET status = $2 WHERE id = $1`, [e['id'], status]), status).rejects.toThrow();
      }
      const d = await draft();
      for (const status of ['accepted', 'declined']) await expect(t.admin.query(`UPDATE document SET status = $2 WHERE id = $1`, [d['id'], status]), status).rejects.toThrow(/a draft can only be issued/);
      const inv = await run('invoice.issue', { id: (await invoiceDraft())['id'] });
      for (const status of ['accepted', 'declined', 'expired']) await expect(t.admin.query(`UPDATE document SET status = $2 WHERE id = $1`, [inv['id'], status]), status).rejects.toThrow();
      await expect(asApp((c) => c.query(`UPDATE document SET status = 'accepted' WHERE id = $1`, [inv['id']]))).rejects.toThrow();
    });

    it('freeze everything else, and an issued estimate is never deleted', async () => {
      const e = await sent();
      for (const change of [`valid_until = '2026-12-31'`, `header_text = 'x'`, `gross_total = 1, net_total = 1, tax_total = 0`, `issue_date = '2026-05-11', service_date_from = '2026-05-11', service_date_to = '2026-05-11'`]) {
        await expect(asApp((c) => c.query(`UPDATE document SET ${change} WHERE id = $1`, [e['id']])), change).rejects.toThrow(/cannot be changed/);
      }
      await expect(asApp((c) => c.query(`DELETE FROM document WHERE id = $1`, [e['id']]))).rejects.toThrow(/never deleted/);
      await expect(asApp((c) => c.query(`UPDATE document_line SET description = 'x' WHERE document_id = $1`, [e['id']]))).rejects.toThrow(/cannot be changed/);
    });

    it('cannot be paid, reopened or cancelled', async () => {
      const e = await sent();
      await expect(
        asApp((c) => c.query(`INSERT INTO document_payment (organization_id, document_id, journal_entry_id, payment_date, amount, role, allocation) VALUES ($1, $2, gen_random_uuid(), '2026-05-20', 100, 'bank', '[]')`, [org.id, e['id']])),
      ).rejects.toThrow(/issued, unpaid or partly paid invoice/);
      await expect(asApp((c) => c.query(`INSERT INTO document_reopen (organization_id, document_id, revision, reason, policy, left_marie) VALUES ($1, $2, 1, NULL, 'until_released', false)`, [org.id, e['id']]))).rejects.toThrow(/only an invoice can be reopened/);
      expect(await refused('invoice.cancel', { id: e['id'] })).toMatchObject({ code: 'wrong_status' });
    });
  });

  describe('the validity and the dates of an estimate', () => {
    it('must not be before the estimate date, and only an estimate has one', async () => {
      const d = await draft();
      await expect(t.admin.query(`UPDATE document SET valid_until = '2026-05-09' WHERE id = $1`, [d['id']])).rejects.toThrow(/document_valid_until/);
      await expect(t.admin.query(`UPDATE document SET valid_until = issue_date WHERE id = $1`, [d['id']])).resolves.toBeDefined();
      await expect(t.admin.query(`UPDATE document SET valid_until = NULL WHERE id = $1`, [d['id']])).resolves.toBeDefined();
      const inv = await invoiceDraft();
      await expect(t.admin.query(`UPDATE document SET valid_until = '2026-12-31' WHERE id = $1`, [inv['id']])).rejects.toThrow(/document_valid_until/);
    });

    it('carry no due date, and the date of supply is the estimate date', async () => {
      const d = await draft();
      await expect(t.admin.query(`UPDATE document SET due_date = '2026-06-01' WHERE id = $1`, [d['id']])).rejects.toThrow(/document_estimate_dates/);
      await expect(t.admin.query(`UPDATE document SET service_date_to = '2026-05-11' WHERE id = $1`, [d['id']])).rejects.toThrow(/document_estimate_dates/);
      expect(await run('estimate.draft.update', { id: d['id'], issueDate: '2026-05-12' })).toMatchObject({ serviceFrom: '2026-05-12', serviceTo: '2026-05-12', dueDate: null });
    });
  });

  describe('the conversion link', () => {
    it('is made by estimate.convert, and goes with the invoice draft when it is discarded; nothing else of the estimate changes', async () => {
      const e = await sent();
      const converted = await run('estimate.convert', { id: e['id'], issueDate: '2026-06-01' });
      expect(converted['estimate']['status']).toBe('accepted');
      expect(await rows(`SELECT relation, from_document_id, to_document_id FROM document_link WHERE from_document_id = $1`, [e['id']])).toEqual([{ relation: 'converted_to', from_document_id: e['id'], to_document_id: converted['invoice']['id'] }]);
      await run('invoice.draft.discard', { id: converted['invoice']['id'] });
      expect(await rows(`SELECT count(*)::int AS n FROM document_link WHERE from_document_id = $1`, [e['id']])).toEqual([{ n: 0 }]);
      expect(await rows(`SELECT status FROM document WHERE id = $1`, [e['id']])).toEqual([{ status: 'accepted' }]);
    });

    it('is deleted only while its invoice is a draft; every other link stays write-once', async () => {
      const e = await sent();
      const converted = await run('estimate.convert', { id: e['id'] });
      const invoiceId = converted['invoice']['id'] as string;
      await expect(t.admin.query(`UPDATE document_link SET relation = 'converted_to' WHERE from_document_id = $1`, [e['id']])).rejects.toThrow(/never changed or deleted/);
      // while the invoice is a draft the application role may delete the link (and the draft)
      await asApp((c) => c.query(`DELETE FROM document_link WHERE from_document_id = $1`, [e['id']]));
      await asApp((c) => c.query(`INSERT INTO document_link (organization_id, from_document_id, to_document_id, relation) VALUES ($1, $2, $3, 'converted_to')`, [org.id, e['id'], invoiceId]));
      // once the invoice is issued the link stays
      await run('invoice.issue', { id: invoiceId });
      await expect(asApp((c) => c.query(`DELETE FROM document_link WHERE from_document_id = $1`, [e['id']]))).rejects.toThrow(/never changed or deleted/);
      await expect(t.admin.query(`DELETE FROM document_link WHERE from_document_id = $1`, [e['id']])).rejects.toThrow(/never changed or deleted/);
      // a cancellation link is never deleted
      const cancelled = await run('invoice.cancel', { id: invoiceId });
      await expect(asApp((c) => c.query(`DELETE FROM document_link WHERE from_document_id = $1`, [cancelled['cancellation']['id']]))).rejects.toThrow(/never changed or deleted/);
    });

    it('joins an issued or accepted estimate to an invoice draft, nothing else', async () => {
      const link = (from: string, to: string) => t.admin.query(`INSERT INTO document_link (organization_id, from_document_id, to_document_id, relation) VALUES ($1, $2, $3, 'converted_to')`, [org.id, from, to]);
      const e = await sent();
      const target = await invoiceDraft();
      const estimateDraft = await draft();
      await expect(link(estimateDraft['id'], target['id'])).rejects.toThrow(/converted to an invoice draft/);
      await run('estimate.mark', { id: e['id'], status: 'declined' });
      await expect(link(e['id'], target['id'])).rejects.toThrow(/converted to an invoice draft/);
      await run('estimate.mark', { id: e['id'], status: 'issued' });
      const issuedInvoice = await run('invoice.issue', { id: (await invoiceDraft())['id'] });
      await expect(link(e['id'], issuedInvoice['id'])).rejects.toThrow(/converted to an invoice draft/);
      await expect(link(issuedInvoice['id'], target['id'])).rejects.toThrow(/converted to an invoice draft/);
      await expect(link(e['id'], target['id'])).resolves.toBeDefined();
    });
  });
});
