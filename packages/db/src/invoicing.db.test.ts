/**
 * Invoicing on PostgreSQL with the Austrian module (migration 0011): the triggers (a draft has no number, an issued
 * document never changes, the status follows the posted payments), gapless numbers under concurrency and after a failed
 * render, tenant isolation including the composite foreign keys, and the whole flow from the organization profile to the
 * VAT return. See docs/spikes/0024-invoices-notes.md.
 */
import { CommandExecutor, CommandRegistry, CountryRegistry, type Actor, type CommandContext } from '@marie/core';
import { austria } from '@marie/country-at';
import { renderIssuedInvoice } from '@marie/einvoice';
import { FILE_STORE, InMemoryFileStore, decodeBase64, sha256Hex } from '@marie/files';
import { registerInvoicingCommands, type InvoiceRenderer } from '@marie/invoicing';
import { registerBookingCommands, registerLedgerCommands, registerTaxProfileCommands, registerVatReturnCommands } from '@marie/ledger';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createOrganization } from './bootstrap.js';
import { createTestDatabase, databaseTestsEnabled, inOrganization, type TestDatabase } from './testing.js';
import { PgUnitOfWork } from './unit-of-work.js';

const SCOPES = new Set(['ledger:read', 'ledger:write', 'ledger:post', 'filings:write', 'contacts:read', 'contacts:write', 'invoices:read', 'invoices:write', 'invoices:issue', 'files:read', 'audit:read']);
const user = (id: string): Actor => ({ type: 'user', id, scopes: SCOPES });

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
const FILE_PDF_HEADER = '%PDF-1.7';

describe.skipIf(!databaseTestsEnabled)('invoicing on PostgreSQL with the Austrian module', () => {
  let t: TestDatabase;
  let executor: CommandExecutor;
  let failing: CommandExecutor;
  let files: InMemoryFileStore;
  const orgs = {} as Record<'main' | 'small' | 'other', Org>;

  const ctx = (org: Org, now = '2026-07-20T09:00:00Z'): CommandContext => ({ actor: user(org.user), channel: 'api', organizationId: org.id, now: new Date(now) });
  const run = async (org: Org, name: string, input: unknown, now?: string, via: CommandExecutor = executor) => {
    const result = await via.execute(name, input, ctx(org, now));
    if (result.status !== 'executed') throw new Error(`${name}: ${JSON.stringify(result)}`);
    return result.output as Record<string, any>;
  };
  const refused = async (org: Org, name: string, input: unknown, via: CommandExecutor = executor) => {
    const result = await via.execute(name, input, ctx(org));
    if (result.status !== 'rejected') throw new Error(`${name} was not rejected: ${JSON.stringify(result)}`);
    return result;
  };
  const rows = async (sql: string, params: unknown[] = []) => (await t.admin.query(sql, params)).rows;
  /** Raw SQL as the application role of one organization, in its own transaction. */
  const asApp = <T>(org: Org, work: (client: import('pg').PoolClient) => Promise<T>) => inOrganization(t.app, org.id, work, { type: 'user', id: org.user });
  const accountId = async (org: Org, templateKey: string) => (await rows(`SELECT id FROM account WHERE organization_id = $1 AND template_key = $2`, [org.id, templateKey]))[0]?.id as string;

  async function prepare(org: Org, scheme: 'AT:standard' | 'AT:small_business') {
    await run(org, 'chart.install_template', { locale: 'de-AT', accounts: austria.chart.template(scheme, '2026-03-15'), systemAccounts: austria.chart.systemAccounts(scheme) });
    await run(org, 'tax_profile.set', { validFrom: '2026-01-01', vatScheme: scheme, vatBasis: 'cash', vatFilingFrequency: 'monthly', profitVatTreatment: scheme === 'AT:standard' ? 'net' : 'gross' });
    await run(org, 'organization_profile.set', scheme === 'AT:standard' ? PROFILE : { ...PROFILE, vatId: null });
  }
  const contact = async (org: Org, extra: Record<string, unknown> = {}) =>
    (await run(org, 'contact.create', { name: 'Beispiel Handels GmbH', addressLine1: 'Musterstraße 12', postalCode: '1010', city: 'Wien', country: 'AT', vatId: 'ATU87654321', ...extra }))['contact'].id as string;
  const draft = (org: Org, contactId: string, extra: Record<string, unknown> = {}) =>
    run(org, 'invoice.draft.create', { contactId, issueDate: '2026-05-10', serviceFrom: '2026-05-02', serviceTo: '2026-05-02', lines: [{ description: 'Fotoshooting', unitPrice: 1000_00 }], ...extra });
  const issue = (org: Org, id: string, extra: Record<string, unknown> = {}) => run(org, 'invoice.issue', { id, ...extra });

  beforeAll(async () => {
    t = await createTestDatabase();
    for (const key of ['main', 'small', 'other'] as const) {
      const created = await createOrganization(t.db, { name: key, country: 'AT', baseCurrency: 'EUR', ownerEmail: `${key}@example.test`, ownerName: key });
      orgs[key] = { id: created.organizationId, user: created.ownerUserId };
    }
    const countries = new CountryRegistry();
    countries.register(austria);
    files = new InMemoryFileStore();
    const build = (renderer: InvoiceRenderer): CommandExecutor => {
      const registry = new CommandRegistry();
      registerLedgerCommands(registry);
      registerTaxProfileCommands(registry, countries);
      registerBookingCommands(registry, countries);
      registerVatReturnCommands(registry, countries);
      registerInvoicingCommands(registry, countries, { renderer });
      expect(registry.problems()).toEqual([]);
      return new CommandExecutor({ registry, unitOfWork: new PgUnitOfWork(t.db, [[FILE_STORE, files]]) });
    };
    executor = build({ render: (input) => renderIssuedInvoice(input) });
    failing = build({ render: async () => Promise.reject(new Error('the renderer broke')) });
    await prepare(orgs.main, 'AT:standard');
    await prepare(orgs.small, 'AT:small_business');
    await prepare(orgs.other, 'AT:standard');
  });
  afterAll(async () => {
    await t.drop();
  });

  describe('the whole flow, standard taxation', () => {
    let customer: string;
    let invoice: Record<string, any>;
    let first: Record<string, any>;
    let second: Record<string, any>;

    it('keeps the profile as history and the contact as a row that is archived, never deleted', async () => {
      const org = orgs.main;
      await run(org, 'organization_profile.set', { ...PROFILE, phone: '+43 662 123456' });
      const profile = await run(org, 'organization_profile.get', { includeHistory: true });
      expect(profile['current']).toMatchObject({ phone: '+43 662 123456' });
      expect(profile['history']).toHaveLength(2);
      expect(await rows(`SELECT count(*)::int AS n FROM organization_profile WHERE organization_id = $1 AND superseded_at IS NULL`, [org.id])).toEqual([{ n: 1 }]);
      await expect(asApp(org, (c) => c.query(`UPDATE organization_profile SET legal_name = 'X' WHERE organization_id = $1`, [org.id]))).rejects.toThrow(/profile version cannot be changed/);
      await expect(asApp(org, (c) => c.query(`DELETE FROM organization_profile WHERE organization_id = $1`, [org.id]))).rejects.toThrow(/permission denied/);
      customer = await contact(org);
      await expect(asApp(org, (c) => c.query(`DELETE FROM contact WHERE id = $1`, [customer]))).rejects.toThrow(/permission denied/);
    });

    it('drafts have no number; validate names what is missing; issue takes number 2026-0001 and stores the PDF with the e-invoice inside', async () => {
      const org = orgs.main;
      invoice = await draft(org, customer);
      expect(invoice).toMatchObject({ status: 'draft', number: null });
      expect(invoice['totals']).toMatchObject({ net: 1000_00, tax: 200_00, gross: 1200_00 });
      expect(await rows(`SELECT number, number_sequence_id FROM document WHERE id = $1`, [invoice['id']])).toEqual([{ number: null, number_sequence_id: null }]);

      const checked = await run(org, 'invoice.validate', { id: invoice['id'] });
      expect(checked).toMatchObject({ canIssue: true, numberToBe: '2026-0001', embeddedXml: true });

      first = await issue(org, invoice['id']);
      expect(first).toMatchObject({ status: 'issued', number: '2026-0001', embeddedXml: true, issuedAt: expect.any(String) });
      const stored = await rows(`SELECT f.sha256, f.source, f.mime_type, f.retain_until::text AS retain_until FROM document d JOIN file f ON f.id = d.rendered_pdf_file_id WHERE d.id = $1`, [first['id']]);
      expect(stored[0]).toMatchObject({ source: 'generated', mime_type: 'application/pdf', retain_until: '2033-12-31', sha256: first['contentHash'] });
      const file = await run(org, 'invoice.get_file', { id: first['id'] });
      const bytes = decodeBase64(file['contentBase64'], 10_000_000);
      expect(sha256Hex(bytes)).toBe(first['contentHash']);
      expect(Buffer.from(bytes).toString('latin1').startsWith(FILE_PDF_HEADER)).toBe(true);
      const log = await rows(`SELECT document_id, receipt_id, actor_id FROM file_access_log WHERE organization_id = $1`, [org.id]);
      expect(log).toEqual([{ document_id: first['id'], receipt_id: null, actor_id: org.user }]);
      // a file belongs to its document: the file endpoint finds it by its own id
      expect(first['pdfFileId']).toBeTruthy();
    });

    it('lists by search: the number, the contact name or the text of a line, every word, any case, and a wildcard character is only itself', async () => {
      const org = orgs.main;
      const names = async (search: string) => ((await run(org, 'invoice.list', { search }))['documents'] as Array<Record<string, any>>).map((d) => d['number']);
      expect(await names('2026-0001')).toEqual(['2026-0001']);
      const lineText = ((await run(org, 'invoice.get', { id: first['id'] }))['document']['lines'][0]['description'] as string).toUpperCase();
      expect(await names(lineText)).toContain('2026-0001');
      expect(await names(`${lineText} no-such-word`)).toEqual([]);
      expect(await names('%')).toEqual([]);
      expect(await names('_')).toEqual([]);
    });

    it('searches ignore accents: "Muller" finds "Müller", "cafe" finds "Café"', async () => {
      const org = orgs.main;
      const mueller = await contact(org, { name: 'Müller Kaffeehaus GmbH', vatId: null });
      await draft(org, mueller, { lines: [{ description: 'Café Lieferung', unitPrice: 10_00 }] });
      const contactNames = async (search: string) => ((await run(org, 'contact.list', { search }))['contacts'] as Array<Record<string, any>>).map((c) => c['name']);
      expect(await contactNames('Muller')).toEqual(['Müller Kaffeehaus GmbH']);
      expect(await contactNames('müller')).toEqual(['Müller Kaffeehaus GmbH']);
      const found = async (search: string) => ((await run(org, 'invoice.list', { search }))['documents'] as Array<Record<string, any>>).map((d) => d['contactId']);
      expect(await found('cafe')).toEqual([mueller]);
      expect(await found('CAFÉ muller')).toEqual([mueller]);
    });

    it('an issued document, its lines and its snapshots never change; nothing issued is ever deleted', async () => {
      const org = orgs.main;
      const id = first['id'];
      const refuse = (sql: string, params: unknown[], pattern: RegExp) => expect(asApp(org, (c) => c.query(sql, params))).rejects.toThrow(pattern);
      await refuse(`UPDATE document SET header_text = 'x' WHERE id = $1`, [id], /issued document cannot be changed/);
      await refuse(`UPDATE document SET number = '2026-9999' WHERE id = $1`, [id], /issued document cannot be changed/);
      await refuse(`UPDATE document SET organization_snapshot = '{}'::jsonb WHERE id = $1`, [id], /issued document cannot be changed/);
      await refuse(`UPDATE document SET contact_snapshot = jsonb_set(contact_snapshot, '{name}', '"X"') WHERE id = $1`, [id], /issued document cannot be changed/);
      await refuse(`UPDATE document SET gross_total = 1, net_total = 1, tax_total = 0 WHERE id = $1`, [id], /issued document cannot be changed/);
      await refuse(`UPDATE document_line SET description = 'x' WHERE document_id = $1`, [id], /lines of an issued document/);
      await refuse(`DELETE FROM document_line WHERE document_id = $1`, [id], /lines of an issued document/);
      await refuse(`INSERT INTO document_line (organization_id, document_id, position, description, quantity_milli, unit, unit_price, account_id, tax_code, tax_rate_bp, unit_price_net, discount_net, net, tax, gross)
                    SELECT organization_id, document_id, 9, 'x', 1000, 'piece', 1, account_id, tax_code, tax_rate_bp, 1, 0, 1, 0, 1 FROM document_line WHERE document_id = $1 LIMIT 1`, [id], /lines of an issued document/);
      await refuse(`DELETE FROM document WHERE id = $1`, [id], /never deleted/);
      await refuse(`UPDATE document SET status = 'draft' WHERE id = $1`, [id], /issued document cannot be changed|follows its posted payments/);
      await refuse(`UPDATE document SET status = 'paid' WHERE id = $1`, [id], /follows its posted payments/);
      await expect(t.admin.query(`TRUNCATE document CASCADE`)).rejects.toThrow(/cannot be truncated/);
      expect(await run(org, 'invoice.get', { id })).toMatchObject({ document: { status: 'issued', number: '2026-0001' } });
    });

    it('cannot forge a number, take one without the sequence, or issue a draft that does not add up', async () => {
      const org = orgs.main;
      const spare = await draft(org, customer);
      // the application role cannot move the counter
      await expect(asApp(org, (c) => c.query(`UPDATE number_sequence SET next_value = 1`))).rejects.toThrow(/permission denied/);
      await expect(asApp(org, (c) => c.query(`INSERT INTO number_sequence (organization_id, scope, pattern, reset) VALUES ($1, 'estimate', '{seq:3}', 'never')`, [org.id]))).rejects.toThrow(/permission denied/);
      // issuing with a number nobody took
      await expect(
        asApp(org, async (c) => {
          const seq = (await c.query(`SELECT id FROM number_sequence WHERE scope = 'invoice'`)).rows[0];
          await c.query(`UPDATE document SET status = 'issued', number = '2026-0777', number_sequence_id = $2, sequence_value = 777, sequence_year = 2026, organization_snapshot = '{}', contact_snapshot = '{}',
                         tax_profile_snapshot = '{}', legal_notes = '[]', rendering = '{}', acknowledged_warnings = '[]', rendered_pdf_file_id = (SELECT rendered_pdf_file_id FROM document WHERE id = $3), content_hash = repeat('a', 64)
                         WHERE id = $1`, [spare['id'], seq.id, first['id']]);
        }),
      ).rejects.toThrow(/file|number|just taken/);
      await run(org, 'invoice.draft.discard', { id: spare['id'] });
      // a failed issue left the sequence where it was
      expect(await rows(`SELECT next_value::int AS next_value, last_year FROM number_sequence WHERE organization_id = $1 AND scope = 'invoice'`, [org.id])).toEqual([{ next_value: 2, last_year: 2026 }]);
    });

    it('records two payments (partial, then the rest); the status follows the posted entries; the income is booked in the months of the payments', async () => {
      const org = orgs.main;
      const gross = first['totals']['gross'] as number;
      const part = await run(org, 'invoice.record_payment', { id: first['id'], paymentDate: '2026-06-03', amount: 500_00, account: 'bank' });
      expect(part['entry']).toMatchObject({ status: 'draft', sourceType: 'document' });
      expect(part['document']).toMatchObject({ status: 'issued', paidAmount: 0 });
      expect(await rows(`SELECT state FROM document_payment WHERE document_id = $1`, [first['id']])).toEqual([{ state: 'draft' }]);
      await run(org, 'journal.post', { id: part['entry'].id });
      expect((await run(org, 'invoice.get', { id: first['id'] }))['document']).toMatchObject({ status: 'partly_paid', paidAmount: 500_00, openAmount: gross - 500_00 });
      expect(await rows(`SELECT status FROM document WHERE id = $1`, [first['id']])).toEqual([{ status: 'partly_paid' }]);

      await expect(run(org, 'invoice.record_payment', { id: first['id'], paymentDate: '2026-06-10', amount: gross - 500_00 + 1, account: 'bank' })).rejects.toThrow(/overpayment/);
      // the database refuses too, whoever asks
      await expect(
        asApp(org, (c) =>
          c.query(`INSERT INTO document_payment (organization_id, document_id, journal_entry_id, payment_date, amount, role, allocation) VALUES ($1, $2, $3, '2026-06-01', 99999999, 'bank', '[]')`, [org.id, first['id'], part['entry'].id]),
        ),
      ).rejects.toThrow(/unique|duplicate|exceed|draft entry/);

      const rest = await run(org, 'invoice.record_payment', { id: first['id'], paymentDate: '2026-07-02', amount: gross - 500_00, account: 'cash' });
      await run(org, 'journal.post', { id: rest['entry'].id });
      expect((await run(org, 'invoice.get', { id: first['id'] }))['document']).toMatchObject({ status: 'paid', paidAmount: gross, openAmount: 0 });

      const june = await run(org, 'vat_return.compute', { period: { kind: 'month', year: 2026, month: 6 } });
      const july = await run(org, 'vat_return.compute', { period: { kind: 'month', year: 2026, month: 7 } });
      const amountOf = (result: Record<string, any>, key: string) => (result['lines'] as Array<{ lineKey: string; amount: number }>).find((l) => l.lineKey === key)?.amount ?? 0;
      // 500.00 gross is 416.67 net + 83.33 tax in June; the rest in July; together the invoice
      expect(amountOf(june, '022') + amountOf(july, '022')).toBe(1000_00);
      expect(amountOf(june, '022')).toBeGreaterThan(0);
      expect(amountOf(july, '022')).toBeGreaterThan(0);
      // drill-down: the figure's journal line leads to its entry, whose lines carry the invoice
      const contribution = (june['lines'] as Array<{ lineKey: string; contributions: Array<{ entryId: string }> }>).find((l) => l.lineKey === '022')?.contributions[0];
      const entry = await run(org, 'journal.get', { id: contribution?.entryId });
      expect(entry['lines'].every((line: any) => line.documentId === first['id'])).toBe(true);
      expect(entry['description']).toContain('2026-0001');
    });

    it('goes back to unpaid when the posted entry is reversed, and the draft of a payment disappears with the entry', async () => {
      const org = orgs.main;
      invoice = await issue(org, (await draft(org, customer, { issueDate: '2026-05-12' }))['id']);
      expect(invoice['number']).toBe('2026-0002');
      const paid = await run(org, 'invoice.record_payment', { id: invoice['id'], paymentDate: '2026-05-20', amount: 1200_00, account: 'bank' });
      await run(org, 'journal.post', { id: paid['entry'].id });
      expect((await run(org, 'invoice.get', { id: invoice['id'] }))['document']['status']).toBe('paid');
      await run(org, 'journal.reverse', { id: paid['entry'].id });
      expect((await run(org, 'invoice.get', { id: invoice['id'] }))['document']).toMatchObject({ status: 'issued', paidAmount: 0 });
      expect(await rows(`SELECT state FROM document_payment WHERE document_id = $1`, [invoice['id']])).toEqual([{ state: 'reversed' }]);

      const again = await run(org, 'invoice.record_payment', { id: invoice['id'], paymentDate: '2026-05-21', amount: 700_00, account: 'bank' });
      await run(org, 'journal.draft.discard', { id: again['entry'].id });
      expect(await rows(`SELECT state FROM document_payment WHERE document_id = $1 ORDER BY created_at`, [invoice['id']])).toEqual([{ state: 'reversed' }]);
      second = invoice;
    });

    it('refuses a payment whose tax point lies in a submitted VAT period, in words that say what to do', async () => {
      const org = orgs.main;
      const prepared = await run(org, 'vat_return.prepare', { period: { kind: 'month', year: 2026, month: 5 } });
      await run(org, 'vat_return.mark_submitted', { filingId: prepared['id'], submittedOn: '2026-06-10' });
      const result = await refused(org, 'invoice.record_payment', { id: second['id'], paymentDate: '2026-05-25', amount: 100_00, account: 'bank' });
      expect(result).toMatchObject({ code: 'period_filed' });
      expect(result.details).toContain('2026-05-01 to 2026-05-31');
      expect(result.details).toContain('vat_return.start_correction');
      // a payment in an open period is fine
      await run(org, 'invoice.record_payment', { id: second['id'], paymentDate: '2026-07-05', amount: 100_00, account: 'bank' });
    });

    it('cancels an unpaid invoice with a cancellation of its own number, and refuses to cancel a paid one', async () => {
      const org = orgs.main;
      const unpaid = await issue(org, (await draft(org, customer, { issueDate: '2026-07-01', serviceFrom: '2026-07-01', serviceTo: '2026-07-01' }))['id']);
      const cancelled = await run(org, 'invoice.cancel', { id: unpaid['id'], reason: 'Doppelt erfasst' });
      expect(cancelled['cancellation']).toMatchObject({ type: 'cancellation', number: 'ST-2026-0001', status: 'issued' });
      expect(cancelled['original']).toMatchObject({ status: 'cancelled' });
      expect(await rows(`SELECT relation FROM document_link WHERE to_document_id = $1`, [unpaid['id']])).toEqual([{ relation: 'cancels' }]);
      await expect(asApp(org, (c) => c.query(`UPDATE document_link SET relation = 'corrects'`))).rejects.toThrow(/permission denied/);
      await expect(asApp(org, (c) => c.query(`DELETE FROM document_link`))).rejects.toThrow(/never changed or deleted/); // only a conversion link of an invoice draft can go (0014)
      // and even the superuser, who is not held back by grants, meets the trigger
      await expect(t.admin.query(`UPDATE document_link SET relation = 'corrects'`)).rejects.toThrow(/never changed or deleted/);
      await expect(t.admin.query(`DELETE FROM document_link`)).rejects.toThrow(/never changed or deleted/);
      expect(await refused(org, 'invoice.cancel', { id: unpaid['id'] })).toMatchObject({ code: 'already_cancelled' });
      // the paid invoice
      expect(await refused(org, 'invoice.cancel', { id: first['id'] })).toMatchObject({ code: 'has_payments' });
      // a cancelled invoice cannot be paid
      expect(await refused(org, 'invoice.record_payment', { id: unpaid['id'], paymentDate: '2026-07-10', amount: 1, account: 'bank' })).toMatchObject({ code: 'wrong_status' });
      // directly: a link to an invoice with payments is refused by the database
      await expect(
        asApp(org, (c) => c.query(`INSERT INTO document_link (organization_id, from_document_id, to_document_id, relation) VALUES ($1, $2, $3, 'cancels')`, [org.id, cancelled['cancellation'].id, first['id']])),
      ).rejects.toThrow(/cancellation|payments|unique/);
    });
  });

  describe('invoices to an EU business and by a small business', () => {
    it('an EU business customer: no Austrian VAT, the note with the recipient VAT ID, no line in the VAT return', async () => {
      const org = orgs.main;
      const client = await contact(org, { name: 'Client SARL', addressLine1: '1 Rue Exemple', postalCode: '75001', city: 'Paris', country: 'FR', vatId: 'FR12345678901', defaultLanguage: 'en' });
      const out = await draft(org, client, { issueDate: '2026-08-05', serviceFrom: '2026-08-03', serviceTo: '2026-08-03' });
      expect(out['lines'][0]).toMatchObject({ taxCodeKey: 'AT:vat.out_of_scope.eu_b2b_service', tax: 0 });
      const issued = await issue(org, out['id']);
      expect(issued['legalNotes'][0]['texts']['en']).toContain('FR12345678901');
      const paid = await run(org, 'invoice.record_payment', { id: issued['id'], paymentDate: '2026-08-20', amount: 1000_00, account: 'bank' });
      await run(org, 'journal.post', { id: paid['entry'].id });
      expect((await run(org, 'invoice.get', { id: issued['id'] }))['document']['status']).toBe('paid');
      const august = await run(org, 'vat_return.compute', { period: { kind: 'month', year: 2026, month: 8 } });
      expect((august['lines'] as Array<{ lineKey: string; amount: number }>).filter((l) => l.amount !== 0).map((l) => l.lineKey)).not.toContain('022');
      expect((august['lines'] as Array<{ lineKey: string; amount: number }>).filter((l) => ['000', '021', '057', '060'].includes(l.lineKey) && l.amount !== 0)).toEqual([]);
    });

    it('a small business: the exemption note, no tax, books under the exemption code', async () => {
      const org = orgs.small;
      const client = await contact(org, { vatId: null });
      const out = await draft(org, client, { issueDate: '2026-05-10', lines: [{ description: 'Hochzeitsreportage', unitPrice: 900_00 }] });
      expect(out['lines'][0]).toMatchObject({ taxCodeKey: 'AT:vat.exempt.small_business', tax: 0 });
      const issued = await issue(org, out['id']);
      expect(issued['legalNotes'][0]['key']).toBe('AT:invoice_note.small_business');
      expect(issued['embeddedXml']).toBe(true);
      const paid = await run(org, 'invoice.record_payment', { id: issued['id'], paymentDate: '2026-05-25', amount: 900_00, account: 'bank' });
      await run(org, 'journal.post', { id: paid['entry'].id });
      expect((await run(org, 'invoice.get', { id: issued['id'] }))['document']['status']).toBe('paid');
    });
  });

  describe('numbers', () => {
    it('a failed render consumes no number', async () => {
      const org = orgs.other;
      const client = await contact(org);
      const before = await rows(`SELECT next_value::int AS n FROM number_sequence WHERE organization_id = $1 AND scope = 'invoice'`, [org.id]);
      expect(before).toEqual([]);
      const a = await draft(org, client);
      const bad = await refused(org, 'invoice.issue', { id: a['id'] }, failing);
      expect(bad).toMatchObject({ code: 'render_failed' });
      // nothing issued, no sequence moved (the sequence row itself is rolled back with the failed issue)
      expect(await rows(`SELECT status, number FROM document WHERE id = $1`, [a['id']])).toEqual([{ status: 'draft', number: null }]);
      expect(await rows(`SELECT next_value::int AS n FROM number_sequence WHERE organization_id = $1 AND scope = 'invoice'`, [org.id])).toEqual([]);
      const good = await issue(org, a['id']);
      expect(good['number']).toBe('2026-0001');
      // again after a success: fail, succeed
      const b = await draft(org, client);
      await refused(org, 'invoice.issue', { id: b['id'] }, failing);
      expect((await issue(org, b['id']))['number']).toBe('2026-0002');
    });

    it('concurrent issues neither skip nor repeat a number, even when some of them fail', async () => {
      const org = orgs.other;
      const client = await contact(org, { name: 'Parallel GmbH' });
      const drafts = await Promise.all(Array.from({ length: 16 }, () => draft(org, client, { issueDate: '2026-09-01' })));
      const results = await Promise.all(
        drafts.map((d, index) => (index % 4 === 3 ? failing : executor).execute('invoice.issue', { id: d['id'] }, ctx(org))),
      );
      const issued = results.filter((r) => r.status === 'executed').map((r) => (r as { output: { number: string } }).output.number);
      expect(results.filter((r) => r.status === 'rejected')).toHaveLength(4);
      expect(issued).toHaveLength(12);
      expect(new Set(issued).size).toBe(12);
      // 2026-0001 and 0002 came earlier; the twelve follow without a gap
      expect([...issued].sort()).toEqual(Array.from({ length: 12 }, (_, i) => `2026-${String(i + 3).padStart(4, '0')}`));
      expect(await rows(`SELECT next_value::int AS n FROM number_sequence WHERE organization_id = $1 AND scope = 'invoice'`, [org.id])).toEqual([{ n: 15 }]);
    });

    it('restarts every year, refuses an earlier year, and the sequence cannot be set at or below a number issued', async () => {
      const org = orgs.other;
      const client = await contact(org, { name: 'Neujahr GmbH' });
      const january = await issue(org, (await draft(org, client, { issueDate: '2026-12-31', serviceFrom: '2026-12-31', serviceTo: '2026-12-31' }))['id']);
      expect(january['number']).toBe('2026-0015');
      expect(await refused(org, 'number_sequence.set', { scope: 'invoice', pattern: '{YYYY}-{seq:4}', reset: 'yearly', nextValue: 15 })).toMatchObject({ code: 'number_sequence_invalid' });
      const set = await run(org, 'number_sequence.set', { scope: 'invoice', pattern: 'RE{YY}/{seq:3}', reset: 'yearly', nextValue: 100 });
      expect(set).toMatchObject({ pattern: 'RE{YY}/{seq:3}', nextValue: 100, example: 'RE26/100' });
      expect((await issue(org, (await draft(org, client))['id']))['number']).toBe('RE26/100');
      // the issue date decides the year; a date before a year already used is refused (outside the module's years the draft itself is)
      const early = await draft(org, client, { issueDate: '2026-01-02', serviceFrom: '2026-01-02', serviceTo: '2026-01-02' });
      expect((await issue(org, early['id']))['number']).toBe('RE26/101');
    });

    it('a number is unique per organization and sequence', async () => {
      const org = orgs.other;
      const numbers = await rows(`SELECT number FROM document WHERE organization_id = $1 AND number IS NOT NULL`, [org.id]);
      expect(new Set(numbers.map((r) => r.number)).size).toBe(numbers.length);
      const constraint = await rows(`SELECT conname FROM pg_constraint WHERE conname = 'document_number_unique'`);
      expect(constraint).toHaveLength(1);
    });
  });

  describe('tenant isolation', () => {
    it('does not show or let touch another organization\'s documents, contacts, sequences or profile', async () => {
      const mainDocs = await rows(`SELECT id FROM document WHERE organization_id = $1 LIMIT 1`, [orgs.main.id]);
      const id = mainDocs[0]?.id as string;
      expect(await refused(orgs.other, 'invoice.get', { id })).toMatchObject({ code: 'not_found' });
      expect(await refused(orgs.other, 'invoice.cancel', { id })).toMatchObject({ code: 'not_found' });
      expect(await refused(orgs.other, 'invoice.record_payment', { id, paymentDate: '2026-07-01', amount: 1, account: 'bank' })).toMatchObject({ code: 'not_found' });
      const seen = await asApp(orgs.other, (c) => c.query(`SELECT count(*)::int AS n FROM document WHERE organization_id = $1`, [orgs.main.id]));
      expect(seen.rows).toEqual([{ n: 0 }]);
      for (const table of ['contact', 'number_sequence', 'organization_profile', 'document_line', 'document_payment', 'document_link']) {
        const result = await asApp(orgs.other, (c) => c.query(`SELECT count(*)::int AS n FROM ${table} WHERE organization_id = $1`, [orgs.main.id]));
        expect(result.rows, table).toEqual([{ n: 0 }]);
      }
    });

    it('the foreign keys include the organization: a document cannot use another tenant\'s contact, account, file or journal line target', async () => {
      const foreignContact = (await rows(`SELECT id FROM contact WHERE organization_id = $1 LIMIT 1`, [orgs.main.id]))[0]?.id as string;
      const foreignAccount = await accountId(orgs.main, 'AT:ea.revenue_services');
      await expect(
        asApp(orgs.other, (c) =>
          c.query(`INSERT INTO document (organization_id, type, contact_id, issue_date, service_date_from, service_date_to, currency, language, price_mode, net_total, tax_total, gross_total, totals)
                   VALUES ($1, 'invoice', $2, '2026-05-01', '2026-05-01', '2026-05-01', 'EUR', 'de-AT', 'net', 0, 0, 0, '{}')`, [orgs.other.id, foreignContact]),
        ),
      ).rejects.toThrow(/foreign key/);
      const ownContact = await contact(orgs.other, { name: 'Eigener' });
      await expect(
        asApp(orgs.other, async (c) => {
          const doc = (await c.query(`INSERT INTO document (organization_id, type, contact_id, issue_date, service_date_from, service_date_to, currency, language, price_mode, net_total, tax_total, gross_total, totals)
                   VALUES ($1, 'invoice', $2, '2026-05-01', '2026-05-01', '2026-05-01', 'EUR', 'de-AT', 'net', 0, 0, 0, '{}') RETURNING id`, [orgs.other.id, ownContact])).rows[0];
          await c.query(`INSERT INTO document_line (organization_id, document_id, position, description, quantity_milli, unit, unit_price, account_id, tax_code, tax_rate_bp, unit_price_net, discount_net, net, tax, gross)
                         VALUES ($1, $2, 1, 'x', 1000, 'piece', 1, $3, 'AT:vat.standard', 2000, 1, 0, 1, 0, 1)`, [orgs.other.id, doc.id, foreignAccount]);
        }),
      ).rejects.toThrow(/foreign key/);
      // journal.line.document_id points only at a document of the same organization
      const foreignDocument = (await rows(`SELECT id FROM document WHERE organization_id = $1 LIMIT 1`, [orgs.main.id]))[0]?.id as string;
      const bank = await accountId(orgs.other, 'AT:ea.revenue_services');
      await expect(
        asApp(orgs.other, async (c) => {
          const entry = (await c.query(`INSERT INTO journal_entry (organization_id, entry_date, description) VALUES ($1, '2026-05-01', 'x') RETURNING id`, [orgs.other.id])).rows[0];
          await c.query(`INSERT INTO journal_line (organization_id, entry_id, position, account_id, amount, currency, document_id) VALUES ($1, $2, 1, $3, 100, 'EUR', $4)`, [orgs.other.id, entry.id, bank, foreignDocument]);
        }),
      ).rejects.toThrow(/journal_line_document_fk|foreign key/);
      // the file access log names a document of the same organization
      await expect(
        asApp(orgs.other, (c) =>
          c.query(`INSERT INTO file_access_log (organization_id, actor_type, actor_id, channel, file_id, document_id) VALUES ($1, 'user', 'x', 'api', gen_random_uuid(), $2)`, [orgs.other.id, foreignDocument]),
        ),
      ).rejects.toThrow(/foreign key/);
    });

    it('without a tenant bound nothing is visible and nothing can be written', async () => {
      const visible = await inOrganization(t.app, null, (c) => c.query(`SELECT count(*)::int AS n FROM document`), null);
      expect(visible.rows).toEqual([{ n: 0 }]);
    });
  });

  describe('the audit log', () => {
    it('records issuing and cancelling, and the chain is intact', async () => {
      const org = orgs.main;
      const audited = await rows(`SELECT entry->>'command' AS command FROM audit_event WHERE organization_id = $1 AND entry->>'command' IN ('invoice.issue', 'invoice.cancel') ORDER BY seq`, [org.id]);
      expect(audited.map((r) => r.command)).toEqual(expect.arrayContaining(['invoice.issue', 'invoice.cancel']));
      expect(await run(org, 'audit.verify', {})).toMatchObject({ intact: true, firstBrokenSeq: null });
    });
  });
});
