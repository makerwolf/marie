/**
 * A line has a name and a formatted description (ADR-0054, migration 0090): what the migration does to the rows that exist before it, that a legacy line
 * (one stored text) keeps its shape in every revision and compares equal to it, that an edited line becomes a line of the new model, and the search.
 */
import { cpSync, mkdirSync, mkdtempSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CommandExecutor, CommandRegistry, CountryRegistry, type Actor, type CommandContext } from '@marie/core';
import { austria } from '@marie/country-at';
import { renderIssuedInvoice } from '@marie/einvoice';
import { FILE_STORE, InMemoryFileStore } from '@marie/files';
import { registerInvoicingCommands } from '@marie/invoicing';
import { registerReceiptCommands } from '@marie/receipts';
import { registerBookingCommands, registerLedgerCommands, registerTaxProfileCommands, registerVatReturnCommands } from '@marie/ledger';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createOrganization } from './bootstrap.js';
import { MIGRATIONS_DIRECTORY, migrate } from './migrate.js';
import { createTestDatabase, databaseTestsEnabled, seedOrganization, type TestDatabase } from './testing.js';
import { PgUnitOfWork } from './unit-of-work.js';

const SCOPES = new Set(['ledger:read', 'ledger:write', 'ledger:post', 'contacts:read', 'contacts:write', 'invoices:read', 'invoices:write', 'invoices:issue', 'items:read', 'items:write', 'files:read', 'file_access:read', 'audit:read']);
const user = (id: string): Actor => ({ type: 'user', id, scopes: SCOPES });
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

describe.skipIf(!databaseTestsEnabled)('the name and the description of a line on PostgreSQL', () => {
  let t: TestDatabase;
  let executor: CommandExecutor;
  let org: { id: string; user: string };
  let contactId = '';

  const ctx = (now = '2026-07-20T09:00:00Z'): CommandContext => ({ actor: user(org.user), channel: 'api', organizationId: org.id, now: new Date(now) });
  const run = async (name: string, input: unknown, now?: string) => {
    const result = await executor.execute(name, input, ctx(now));
    if (result.status !== 'executed') throw new Error(`${name}: ${JSON.stringify(result)}`);
    return result.output as Record<string, any>;
  };
  const refused = async (name: string, input: unknown) => {
    const result = await executor.execute(name, input, ctx());
    if (result.status !== 'rejected') throw new Error(`${name} was not rejected: ${JSON.stringify(result)}`);
    return result;
  };
  const rows = async (sql: string, params: unknown[] = []) => (await t.admin.query(sql, params)).rows;
  const draft = (lines: unknown[]) =>
    run('invoice.draft.create', { contactId, issueDate: '2026-05-10', serviceFrom: '2026-05-02', serviceTo: '2026-05-02', lines });
  /** What a line looked like before the migration: one text, no name. Possible on a draft only, which is exactly how such a document got issued. */
  const makeLegacy = (documentId: string, text: string) =>
    rows(`UPDATE document_line SET description = $2, name = NULL, description_rich = NULL WHERE document_id = $1`, [documentId, text]);

  beforeAll(async () => {
    t = await createTestDatabase();
    const created = await createOrganization(t.db, { name: 'main', country: 'AT', baseCurrency: 'EUR', ownerEmail: 'main@example.test', ownerName: 'main' });
    org = { id: created.organizationId, user: created.ownerUserId };
    const countries = new CountryRegistry();
    countries.register(austria);
    const registry = new CommandRegistry();
    registerLedgerCommands(registry);
    registerTaxProfileCommands(registry, countries);
    registerBookingCommands(registry, countries);
    registerVatReturnCommands(registry, countries);
    registerReceiptCommands(registry, countries);
    registerInvoicingCommands(registry, countries, { renderer: { render: (input) => renderIssuedInvoice(input) } });
    executor = new CommandExecutor({ registry, unitOfWork: new PgUnitOfWork(t.db, [[FILE_STORE, new InMemoryFileStore()]]) });
    await run('chart.install_template', { locale: 'de-AT', accounts: austria.chart.template('AT:standard', '2026-03-15'), systemAccounts: austria.chart.systemAccounts('AT:standard') });
    await run('tax_profile.set', { validFrom: '2026-01-01', vatScheme: 'AT:standard', vatBasis: 'cash', vatFilingFrequency: 'monthly', profitVatTreatment: 'net' });
    await run('organization_profile.set', PROFILE);
    contactId = (await run('contact.create', { name: 'Beispiel Handels GmbH', addressLine1: 'Musterstraße 12', postalCode: '1010', city: 'Wien', country: 'AT', vatId: 'ATU87654321' }))['contact'].id;
  });
  afterAll(async () => {
    await t.drop();
  });

  describe('a line of the new model', () => {
    it('keeps its name and the structure; a plain string becomes paragraphs; an empty text is none', async () => {
      const made = await draft([
        { name: 'Beratung', description: 'Erste Zeile\nZweite Zeile', unitPrice: 100_00 },
        { name: 'Workshop', description: { blocks: [{ type: 'paragraph', runs: [{ text: 'Fett', bold: true }] }, { type: 'bulletList', items: [{ runs: [{ text: 'Punkt' }] }] }] }, unitPrice: 50_00 },
        { name: 'Nur Name', description: '   ', unitPrice: 10_00 },
      ]);
      const lines = (await run('invoice.get', { id: made['id'] }))['document']['lines'];
      expect(lines.map((line: any) => line.name)).toEqual(['Beratung', 'Workshop', 'Nur Name']);
      expect(lines[0].description).toEqual({ blocks: [{ type: 'paragraph', runs: [{ text: 'Erste Zeile' }] }, { type: 'paragraph', runs: [{ text: 'Zweite Zeile' }] }] });
      expect(lines[1].description.blocks[0].runs[0]).toEqual({ text: 'Fett', bold: true });
      expect(lines[2].description).toBeNull();
      expect(await rows(`SELECT name, description, description_rich IS NULL AS none FROM document_line WHERE document_id = $1 ORDER BY position`, [made['id']])).toEqual([
        { name: 'Beratung', description: null, none: false },
        { name: 'Workshop', description: null, none: false },
        { name: 'Nur Name', description: null, none: true },
      ]);
    });

    it('refuses a name with a line break, one above 300 characters, a missing name and a structure with unknown keys', async () => {
      for (const line of [{ name: 'a\nb', unitPrice: 1 }, { name: 'x'.repeat(301), unitPrice: 1 }, { description: 'only', unitPrice: 1 }, { name: 'ok', description: { blocks: [], html: '<b>' }, unitPrice: 1 }]) {
        expect(await refused('invoice.draft.create', { contactId, lines: [line] })).toMatchObject({ reason: 'invalid_input' });
      }
    });

    it('is found by the search through its name and the text of its description', async () => {
      const made = await draft([{ name: 'Suchname Alpha', description: { blocks: [{ type: 'paragraph', runs: [{ text: 'Hinter' }, { text: 'grundtext Zeta', bold: true }] }] }, unitPrice: 5_00 }]);
      const names = async (search: string) => ((await run('invoice.list', { search }))['documents'] as Array<Record<string, any>>).map((d) => d['id']);
      expect(await names('suchname')).toContain(made['id']);
      expect(await names('zeta')).toContain(made['id']);
      expect(await names('"bold"')).not.toContain(made['id']);
    });

    it('an item has the structure as its description and its search reads the plain text', async () => {
      const created = (await run('item.create', { name: 'Fotostunde', description: 'Anfahrt inklusive\nBildbearbeitung', unitPriceNet: 120_00 }))['item'];
      expect(created.description.blocks).toHaveLength(2);
      const found = async (search: string) => ((await run('item.list', { search }))['items'] as Array<Record<string, any>>).map((item) => item['id']);
      expect(await found('bildbearbeitung')).toContain(created.id);
      expect(await found('nirgends')).not.toContain(created.id);
      expect(await refused('item.create', { name: 'y'.repeat(301), unitPriceNet: 1 })).toMatchObject({ reason: 'invalid_input' });
      const long = (await run('item.create', { name: 'z'.repeat(300), unitPriceNet: 1 }))['item'];
      expect(long.name).toHaveLength(300);
    });
  });

  describe('a legacy line (one stored text), as every document issued before the migration has it', () => {
    let issued: Record<string, any>;

    it('is read out split at the first line break, and is issued, stored in the revision and compared without the new keys', async () => {
      const made = await draft([{ name: 'x', unitPrice: 1000_00 }]);
      await makeLegacy(made['id'], 'Fotoshooting\nStudio, 2 Stunden\n\nmit Nachbearbeitung');
      issued = await run('invoice.issue', { id: made['id'] });
      const line = (await run('invoice.get', { id: made['id'] }))['document']['lines'][0];
      expect(line.name).toBe('Fotoshooting');
      expect(line.description).toEqual({ blocks: [{ type: 'paragraph', runs: [{ text: 'Studio, 2 Stunden' }] }, { type: 'paragraph', runs: [] }, { type: 'paragraph', runs: [{ text: 'mit Nachbearbeitung' }] }] });
      const [stored] = await rows(`SELECT l.name, l.description, l.description_rich FROM document_line l WHERE l.document_id = $1`, [made['id']]);
      expect(stored).toEqual({ name: null, description: 'Fotoshooting\nStudio, 2 Stunden\n\nmit Nachbearbeitung', description_rich: null });
      const [revision] = await rows(`SELECT lines, lines = document_lines_json($2, $1) AS same FROM document_revision WHERE document_id = $1 AND revision = 1`, [made['id'], org.id]);
      expect(revision.same).toBe(true);
      expect(revision.lines[0]).toHaveProperty('description', 'Fotoshooting\nStudio, 2 Stunden\n\nmit Nachbearbeitung');
      expect(Object.keys(revision.lines[0])).not.toContain('name');
      expect(Object.keys(revision.lines[0])).not.toContain('description_rich');
    });

    it('reopens and is put back unchanged, with its legacy lines, and issuing it again without a change is refused', async () => {
      await run('invoice.reopen', { id: issued['id'], reason: 'Prüfung' });
      expect(await refused('invoice.issue', { id: issued['id'] })).toMatchObject({ code: 'nothing_changed' });
      await run('invoice.reopen.cancel', { id: issued['id'] });
      const [after] = await rows(`SELECT l.name, l.description, d.status, (SELECT lines FROM document_revision WHERE document_id = d.id AND revision = 1) = document_lines_json(d.organization_id, d.id) AS same
                                  FROM document d JOIN document_line l ON l.document_id = d.id WHERE d.id = $1`, [issued['id']]);
      expect(after).toEqual({ name: null, description: 'Fotoshooting\nStudio, 2 Stunden\n\nmit Nachbearbeitung', status: 'issued', same: true });
    });

    it('becomes a line of the new model when it is changed: the new revision carries name and structure, the old one stays as it was', async () => {
      await run('invoice.reopen', { id: issued['id'], reason: 'Korrektur' });
      const reopenedLine = (await run('invoice.get', { id: issued['id'] }))['document']['lines'][0];
      // the editor sends back what it was shown
      await run('invoice.draft.update', { id: issued['id'], lines: [{ name: reopenedLine.name, description: reopenedLine.description, unitPrice: 1000_00 }] });
      const second = await run('invoice.issue', { id: issued['id'] }, '2026-07-21T09:00:00Z');
      expect(second['revision']).toBe(2);
      const revisions = await rows(`SELECT revision, lines FROM document_revision WHERE document_id = $1 ORDER BY revision`, [issued['id']]);
      expect(revisions[0].lines[0]).toHaveProperty('description', 'Fotoshooting\nStudio, 2 Stunden\n\nmit Nachbearbeitung');
      expect(revisions[1].lines[0]).toMatchObject({ name: 'Fotoshooting', description: null });
      expect(revisions[1].lines[0].description_rich.blocks).toHaveLength(3);
      const [live] = await rows(`SELECT (SELECT lines FROM document_revision WHERE document_id = d.id AND revision = 2) = document_lines_json(d.organization_id, d.id) AS same FROM document d WHERE d.id = $1`, [issued['id']]);
      expect(live.same).toBe(true);
    });

    it('cancelling it mirrors the legacy text, and a copy through the command is a line of the new model', async () => {
      const made = await draft([{ name: 'x', unitPrice: 200_00 }]);
      await makeLegacy(made['id'], 'Leistung A\nDetails');
      await run('invoice.issue', { id: made['id'] });
      const cancelled = await run('invoice.cancel', { id: made['id'] });
      const lines = await rows(`SELECT name, description FROM document_line WHERE document_id = $1`, [cancelled['cancellation']?.id ?? cancelled['id']]);
      expect(lines).toEqual([{ name: null, description: 'Leistung A\nDetails' }]);
      const original = (await run('invoice.get', { id: made['id'] }))['document']['lines'][0];
      const copy = await draft([{ name: original.name, description: original.description, unitPrice: 200_00 }]);
      expect(await rows(`SELECT name, description IS NULL AS no_text FROM document_line WHERE document_id = $1`, [copy['id']])).toEqual([{ name: 'Leistung A', no_text: true }]);
    });
  });

  describe('the migration on rows that exist before it', () => {
    it('converts the lines of drafts and the items, and leaves an issued document and its revision byte for byte', async () => {
      const before = await createTestDatabase({ migrations: false });
      try {
        const directory = mkdtempSync(join(tmpdir(), 'marie-migrations-'));
        mkdirSync(directory, { recursive: true });
        for (const name of readdirSync(MIGRATIONS_DIRECTORY).filter((file) => file < '0090')) cpSync(join(MIGRATIONS_DIRECTORY, name), join(directory, name));
        await migrate({ connectionString: before.ownerUrl, directory });

        const orgId = await seedOrganization(before.admin, 'Old Org');
        const client = await before.admin.connect();
        let issuedId = '';
        let draftId = '';
        const longFirst = `${'wort '.repeat(70)}ende`;
        try {
          await client.query('BEGIN');
          await client.query(`SELECT set_config('app.organization_id', $1, true), set_config('app.actor_type', 'user', true), set_config('app.actor_id', 'u', true)`, [orgId]);
          const account = (await client.query(`INSERT INTO account (organization_id, key, name, kind) VALUES ($1, 'rev', 'Revenue', 'income') RETURNING id`, [orgId])).rows[0].id;
          const contact = (await client.query(`INSERT INTO contact (organization_id, kind, name, is_business) VALUES ($1, 'company', 'Old Customer', true) RETURNING id`, [orgId])).rows[0].id;
          await client.query(`SELECT number_sequence_ensure('invoice', '{YYYY}-{seq:4}', 'yearly')`);
          const insertDoc = async () =>
            (await client.query(`INSERT INTO document (organization_id, type, contact_id, issue_date, service_date_from, service_date_to, currency, language, price_mode, net_total, tax_total, gross_total, totals)
                                 VALUES ($1, 'invoice', $2, '2026-05-10', '2026-05-02', '2026-05-02', 'EUR', 'de-AT', 'net', 10000, 2000, 12000, '{"net":10000,"tax":2000,"gross":12000,"byRate":[]}') RETURNING id`, [orgId, contact])).rows[0].id as string;
          issuedId = await insertDoc();
          draftId = await insertDoc();
          const insertLine = (document: string, position: number, text: string) =>
            client.query(`INSERT INTO document_line (organization_id, document_id, position, description, quantity_milli, unit, unit_price, account_id, tax_code, tax_rate_bp, unit_price_net, discount_net, net, tax, gross)
                          VALUES ($1, $2, $3, $4, 1000, 'piece', 10000, $5, 'AT:vat.standard', 2000, 10000, 0, 10000, 2000, 12000)`, [orgId, document, position, text, account]);
          await insertLine(issuedId, 1, 'Foto\nStudio');
          await insertLine(draftId, 1, 'Foto');
          await insertLine(draftId, 2, 'Beratung\nzwei Stunden\n\nvor Ort  ');
          await insertLine(draftId, 3, longFirst);
          const alloc = (await client.query(`SELECT * FROM document_allocate_number('invoice', '2026-05-10')`)).rows[0];
          const sha = 'a'.repeat(64);
          const file = (await client.query(`INSERT INTO file (organization_id, sha256, size_bytes, mime_type, original_name, storage_key, source, retain_until)
                                            VALUES ($1, $2, 10, 'application/pdf', 'x.pdf', $3, 'generated', '2033-12-31') RETURNING id`, [orgId, sha, `aa/${sha}`])).rows[0].id;
          await client.query(`UPDATE document SET status = 'issued', number = $2, number_sequence_id = $3, sequence_value = $4, sequence_year = $5, organization_snapshot = '{"legalName":"Old"}',
                              contact_snapshot = '{"name":"Old Customer"}', tax_profile_snapshot = '{}', legal_notes = '[]', rendering = '{"embeddedXml":false}', acknowledged_warnings = '[]',
                              rendered_pdf_file_id = $6, content_hash = $7 WHERE id = $1`, [issuedId, alloc.formatted, alloc.sequence_id, alloc.seq_value, alloc.seq_year, file, sha]);
          await client.query(`INSERT INTO item (organization_id, name, description, unit, unit_price_net) VALUES ($1, 'Artikel', 'Text\nzweite Zeile', 'piece', 100), ($1, 'Ohne Text', NULL, 'piece', 100)`, [orgId]);
          await client.query('COMMIT');
        } catch (error) {
          await client.query('ROLLBACK');
          throw error;
        } finally {
          client.release();
        }
        const revisionBefore = (await before.admin.query(`SELECT lines FROM document_revision WHERE document_id = $1`, [issuedId])).rows[0].lines;
        expect(revisionBefore).toHaveLength(1);

        await migrate({ connectionString: before.ownerUrl });

        // the issued document: the same line, no name, and the same revision
        const issuedLines = (await before.admin.query(`SELECT name, description, description_rich FROM document_line WHERE document_id = $1`, [issuedId])).rows;
        expect(issuedLines).toEqual([{ name: null, description: 'Foto\nStudio', description_rich: null }]);
        const revisionAfter = (await before.admin.query(`SELECT lines, lines = document_lines_json(organization_id, document_id) AS same FROM document_revision WHERE document_id = $1`, [issuedId])).rows[0];
        expect(revisionAfter.lines).toEqual(revisionBefore);
        expect(revisionAfter.same).toBe(true);

        // the draft: first line to the name, the rest to the description, a long first line cut at a word end
        const draftLines = (await before.admin.query(`SELECT position, name, description, description_rich FROM document_line WHERE document_id = $1 ORDER BY position`, [draftId])).rows;
        expect(draftLines[0]).toEqual({ position: 1, name: 'Foto', description: null, description_rich: null });
        expect(draftLines[1]).toMatchObject({ name: 'Beratung', description: null });
        expect(draftLines[1].description_rich).toEqual({
          blocks: [{ type: 'paragraph', runs: [{ text: 'zwei Stunden' }] }, { type: 'paragraph', runs: [] }, { type: 'paragraph', runs: [{ text: 'vor Ort' }] }],
        });
        expect(draftLines[2].name.length).toBeLessThanOrEqual(300);
        expect(draftLines[2].name.endsWith('wort')).toBe(true);
        const overflow = draftLines[2].description_rich.blocks[0].runs[0].text as string;
        expect(`${draftLines[2].name} ${overflow}`).toBe(longFirst);

        // the items
        const items = (await before.admin.query(`SELECT name, description FROM item ORDER BY name`)).rows;
        expect(items[0]).toEqual({ name: 'Artikel', description: { blocks: [{ type: 'paragraph', runs: [{ text: 'Text' }] }, { type: 'paragraph', runs: [{ text: 'zweite Zeile' }] }] } });
        expect(items[1]).toEqual({ name: 'Ohne Text', description: null });
      } finally {
        await before.drop();
      }
    });
  });
});
