/**
 * Document layouts on PostgreSQL (migration 0078, ADR-0050 slice 1): versions are written once, one standard per organization, names, soft delete,
 * isolation between organizations, the layout frozen in an issued invoice and the re-issue of an invoice that has none.
 */
import { CommandExecutor, CommandRegistry, CountryRegistry, type Actor, type CommandContext } from '@marie/core';
import { austria } from '@marie/country-at';
import { LEGACY_PAGE_LAYOUT, MARIE_STANDARD_LAYOUT, renderIssuedInvoice, type DocumentLayout } from '@marie/einvoice';
import { FILE_STORE, InMemoryFileStore, encodeBase64 } from '@marie/files';
import { sampleImagePng } from '@marie/files/testing';
import { readLogo, registerInvoicingCommands, type RenderInput } from '@marie/invoicing';
import { registerBookingCommands, registerLedgerCommands, registerTaxProfileCommands } from '@marie/ledger';
import { createHash } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createOrganization } from './bootstrap.js';
import { createTestDatabase, databaseTestsEnabled, inOrganization, type TestDatabase } from './testing.js';
import { PgUnitOfWork } from './unit-of-work.js';

const SCOPES = new Set(['ledger:read', 'ledger:write', 'ledger:post', 'contacts:read', 'contacts:write', 'invoices:read', 'invoices:write', 'invoices:issue', 'estimates:read', 'estimates:write', 'estimates:issue', 'files:read']);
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
const withSize = (size: number): DocumentLayout => ({ ...MARIE_STANDARD_LAYOUT, type: { ...MARIE_STANDARD_LAYOUT.type, baseSizePt: size } });

describe.skipIf(!databaseTestsEnabled)('document layouts on PostgreSQL', () => {
  let t: TestDatabase;
  let executor: CommandExecutor;
  let unitOfWork: PgUnitOfWork;
  const fileStore = new InMemoryFileStore();
  const orgs = {} as Record<'a' | 'b', Org>;
  const contacts: Partial<Record<'a' | 'b', string>> = {};
  let seen: RenderInput[] = [];

  const ctx = (org: Org): CommandContext => ({ actor: user(org.user), channel: 'api', organizationId: org.id, now: new Date('2026-07-20T09:00:00Z') });
  const run = async (org: Org, name: string, input: unknown) => {
    const result = await executor.execute(name, input, ctx(org));
    if (result.status !== 'executed') throw new Error(`${name}: ${JSON.stringify(result)}`);
    return result.output as Record<string, any>;
  };
  const refused = async (org: Org, name: string, input: unknown) => {
    const result = await executor.execute(name, input, ctx(org));
    if (result.status !== 'rejected') throw new Error(`${name} was not rejected: ${JSON.stringify(result)}`);
    return result;
  };
  const rows = async (sql: string, params: unknown[] = []) => (await t.admin.query(sql, params)).rows;
  const contactOf = async (key: 'a' | 'b') =>
    (contacts[key] ??= (await run(orgs[key], 'contact.create', { name: 'Beispiel Handels GmbH', addressLine1: 'Musterstraße 12', postalCode: '1010', city: 'Wien', country: 'AT', vatId: 'ATU87654321' }))['contact'].id as string);
  const draft = async (key: 'a' | 'b') =>
    run(orgs[key], 'invoice.draft.create', { contactId: await contactOf(key), issueDate: '2026-05-10', serviceFrom: '2026-05-02', serviceTo: '2026-05-02', lines: [{ name: 'Fotoshooting', unitPrice: 1000_00 }] });
  const renderingOf = async (documentId: string) => (await rows(`SELECT rendering FROM document WHERE id = $1`, [documentId]))[0]?.rendering as Record<string, any>;

  beforeAll(async () => {
    t = await createTestDatabase();
    for (const key of ['a', 'b'] as const) {
      const created = await createOrganization(t.db, { name: key, country: 'AT', baseCurrency: 'EUR', ownerEmail: `${key}@example.test`, ownerName: key });
      orgs[key] = { id: created.organizationId, user: created.ownerUserId };
    }
    const countries = new CountryRegistry();
    countries.register(austria);
    const registry = new CommandRegistry();
    registerLedgerCommands(registry, countries);
    registerTaxProfileCommands(registry, countries);
    registerBookingCommands(registry, countries);
    registerInvoicingCommands(registry, countries, { renderer: { render: (input) => (seen.push(input), renderIssuedInvoice(input)) } });
    unitOfWork = new PgUnitOfWork(t.db, [[FILE_STORE, fileStore]]);
    executor = new CommandExecutor({ registry, unitOfWork });
    for (const key of ['a', 'b'] as const) {
      const org = orgs[key];
      await run(org, 'chart.install_template', { locale: 'de-AT', accounts: austria.chart.template('AT:standard', '2026-03-15'), systemAccounts: austria.chart.systemAccounts('AT:standard') });
      await run(org, 'tax_profile.set', { validFrom: '2026-01-01', vatScheme: 'AT:standard', vatBasis: 'cash', vatFilingFrequency: 'monthly', profitVatTreatment: 'net' });
      await run(org, 'organization_profile.set', PROFILE);
    }
  });
  afterAll(async () => {
    await t.drop();
  });

  describe('a version written with the old table columns (before 2026-12-16)', () => {
    it('is read with the present ones, so a new invoice freezes three number columns, and the stored version stays as it was', async () => {
      const org = orgs.b;
      const made = await run(org, 'layout.create', { name: 'Alte Spalten' });
      await rows(
        `INSERT INTO document_layout_version (organization_id, layout_id, version_no, layout, logo_file_id, created_by_actor_type, created_by_actor_id)
         SELECT organization_id, layout_id, 2, $2::jsonb, logo_file_id, created_by_actor_type, created_by_actor_id FROM document_layout_version WHERE layout_id = $1`,
        [made['id'], JSON.stringify(LEGACY_PAGE_LAYOUT)],
      );
      expect((await run(org, 'layout.get', { id: made['id'] }))['layout']).toEqual(MARIE_STANDARD_LAYOUT);
      const invoice = await run(org, 'invoice.draft.create', { contactId: await contactOf('b'), issueDate: '2026-05-10', serviceFrom: '2026-05-02', serviceTo: '2026-05-02', layoutRef: made['id'], lines: [{ name: 'Fotoshooting', unitPrice: 1000_00 }] });
      await run(org, 'invoice.issue', { id: invoice['id'] });
      expect((await renderingOf(invoice['id'] as string))['layout']).toMatchObject({ versionNo: 2, data: { table: MARIE_STANDARD_LAYOUT.table } });
      expect((await rows(`SELECT layout FROM document_layout_version WHERE layout_id = $1 AND version_no = 2`, [made['id']]))[0]?.layout.table).toEqual(LEGACY_PAGE_LAYOUT.table);
    });
  });

  describe('the store', () => {
    it('lists the built-in layout first and creates, updates and restores versions that are never overwritten', async () => {
      const org = orgs.a;
      expect(((await run(org, 'layout.list', {}))['layouts'] as Array<{ builtIn: boolean; isStandard: boolean }>).map((entry) => [entry.builtIn, entry.isStandard])).toEqual([[true, true]]);
      const copy = await run(org, 'layout.create', { name: 'Eigen' });
      expect(copy).toMatchObject({ name: 'Eigen', versionNo: 1, isStandard: false });
      expect(await run(org, 'layout.update', { id: copy['id'], layout: withSize(10), expectedVersion: 1 })).toMatchObject({ versionNo: 2 });
      expect(await refused(org, 'layout.update', { id: copy['id'], layout: withSize(11), expectedVersion: 1 })).toMatchObject({ code: 'layout_version_conflict' });
      expect(await run(org, 'layout.restore_version', { id: copy['id'], versionNo: 1, expectedVersion: 2 })).toMatchObject({ versionNo: 3 });
      const got = await run(org, 'layout.get', { id: copy['id'] });
      expect(got['layout']).toEqual(MARIE_STANDARD_LAYOUT);
      expect(got['versions'].map((version: any) => [version.versionNo, version.createdBy.type])).toEqual([[3, 'user'], [2, 'user'], [1, 'user']]);
      expect(await rows(`SELECT version_no, layout->'type'->>'baseSizePt' AS size FROM document_layout_version WHERE layout_id = $1 ORDER BY version_no`, [copy['id']])).toEqual([
        { version_no: 1, size: '9' },
        { version_no: 2, size: '10' },
        { version_no: 3, size: '9' },
      ]);
    });

    it('refuses an invalid layout and keeps nothing of it', async () => {
      const org = orgs.a;
      const copy = await run(org, 'layout.create', { name: 'Ungültig' });
      expect(await refused(org, 'layout.update', { id: copy['id'], layout: { schemaVersion: 7 }, expectedVersion: 1 })).toMatchObject({ code: 'layout_invalid' });
      expect(await rows(`SELECT count(*)::int AS n FROM document_layout_version WHERE layout_id = $1`, [copy['id']])).toEqual([{ n: 1 }]);
    });

    it('never changes or deletes a version or a layout, and cannot be truncated', async () => {
      const [version] = await rows(`SELECT id, layout_id FROM document_layout_version LIMIT 1`);
      await expect(t.admin.query(`UPDATE document_layout_version SET layout = '{}'::jsonb WHERE id = $1`, [version.id])).rejects.toThrow(/layout_frozen/);
      await expect(t.admin.query(`DELETE FROM document_layout_version WHERE id = $1`, [version.id])).rejects.toThrow(/layout_frozen/);
      await expect(t.admin.query(`DELETE FROM document_layout WHERE id = $1`, [version.layout_id])).rejects.toThrow(/layout_kept/);
      await expect(t.admin.query(`UPDATE document_layout SET organization_id = organization_id, created_at = now() WHERE id = $1`, [version.layout_id])).rejects.toThrow(/layout_frozen/);
      await expect(t.admin.query(`TRUNCATE document_layout_version`)).rejects.toThrow(/layout_kept/);
      await expect(t.admin.query(`TRUNCATE document_layout CASCADE`)).rejects.toThrow(/layout_kept/);
    });

    it('has one standard layout per organization, in the commands and in the database', async () => {
      const org = orgs.a;
      const one = await run(org, 'layout.create', { name: 'Standard eins' });
      const two = await run(org, 'layout.create', { name: 'Standard zwei' });
      await run(org, 'layout.set_standard', { id: one['id'] });
      const switched = (await run(org, 'layout.set_standard', { id: two['id'] }))['layouts'] as Array<{ id: string | null; isStandard: boolean }>;
      expect(switched.filter((entry) => entry.isStandard).map((entry) => entry.id)).toEqual([two['id']]);
      await expect(t.admin.query(`UPDATE document_layout SET is_standard = true WHERE id = $1`, [one['id']])).rejects.toThrow(/document_layout_one_standard/);
      // another organization has its own standard
      expect(((await run(orgs.b, 'layout.list', {}))['layouts'] as Array<{ isStandard: boolean }>).filter((entry) => entry.isStandard)).toHaveLength(1);
      await run(org, 'layout.set_standard', { id: 'marie_standard' });
      expect(await rows(`SELECT count(*)::int AS n FROM document_layout WHERE organization_id = $1 AND is_standard`, [org.id])).toEqual([{ n: 0 }]);
    });

    it('names a layout once among those not deleted, deletes softly, and refuses to delete the standard or the built-in layout', async () => {
      const org = orgs.a;
      const named = await run(org, 'layout.create', { name: 'Name' });
      expect(await refused(org, 'layout.create', { name: 'Name' })).toMatchObject({ code: 'layout_name_taken' });
      await run(org, 'layout.set_standard', { id: named['id'] });
      expect(await refused(org, 'layout.delete', { id: named['id'] })).toMatchObject({ code: 'layout_is_standard' });
      expect(await refused(org, 'layout.delete', { id: 'marie_standard' })).toMatchObject({ code: 'layout_built_in' });
      await run(org, 'layout.set_standard', { id: 'marie_standard' });
      expect(await run(org, 'layout.delete', { id: named['id'] })).toMatchObject({ deleted: true });
      expect(await rows(`SELECT count(*)::int AS n FROM document_layout_version WHERE layout_id = $1`, [named['id']])).toEqual([{ n: 1 }]);
      expect(((await run(org, 'layout.list', {}))['layouts'] as Array<{ id: string | null }>).map((entry) => entry.id)).not.toContain(named['id']);
      await run(org, 'layout.create', { name: 'Name' });
      expect(await refused(org, 'layout.delete', { id: named['id'], deleted: false })).toMatchObject({ code: 'layout_name_taken' });
      expect(await refused(org, 'layout.get', { id: named['id'] })).toMatchObject({ code: 'layout_not_found' });
    });

    it('keeps organizations apart: no sight of, no change of and no use of the layout or the logo of another', async () => {
      const mine = await run(orgs.a, 'layout.create', { name: 'Nur A' });
      expect(await refused(orgs.b, 'layout.get', { id: mine['id'] })).toMatchObject({ code: 'layout_not_found' });
      expect(await refused(orgs.b, 'layout.update', { id: mine['id'], layout: withSize(10), expectedVersion: 1 })).toMatchObject({ code: 'layout_not_found' });
      expect(await refused(orgs.b, 'layout.set_standard', { id: mine['id'] })).toMatchObject({ code: 'layout_not_found' });
      expect(await refused(orgs.b, 'layout.delete', { id: mine['id'] })).toMatchObject({ code: 'layout_not_found' });
      const logo = (await run(orgs.a, 'organization_logo.store', { fileName: 'logo.png', contentBase64: encodeBase64(sampleImagePng()) }))['fileId'] as string;
      const own = await run(orgs.b, 'layout.create', { name: 'Nur B' });
      expect(await refused(orgs.b, 'layout.update', { id: own['id'], layout: withSize(10), logoFileId: logo, expectedVersion: 1 })).toMatchObject({ code: 'file_not_found' });
      // the row level security shows the application role its own organization only
      const visible = await inOrganization(t.app, orgs.b.id, (c) => c.query(`SELECT name FROM document_layout`), { type: 'user', id: orgs.b.user });
      expect(visible.rows.map((row) => row.name)).not.toContain('Nur A');
      expect(visible.rows.map((row) => row.name)).toContain('Nur B');
      const versions = await inOrganization(t.app, orgs.b.id, (c) => c.query(`SELECT count(*)::int AS n FROM document_layout_version WHERE layout_id = $1`, [mine['id']]), { type: 'user', id: orgs.b.user });
      expect(versions.rows[0].n).toBe(0);
    });

    it('takes a logo for a layout without a new profile version, and shows it as a logo', async () => {
      const org = orgs.a;
      const before = await rows(`SELECT count(*)::int AS n FROM organization_profile WHERE organization_id = $1`, [org.id]);
      const logo = (await run(org, 'organization_logo.store', { fileName: 'logo.png', contentBase64: encodeBase64(sampleImagePng()) }))['fileId'] as string;
      const copy = await run(org, 'layout.create', { name: 'Mit Logo' });
      expect(await run(org, 'layout.update', { id: copy['id'], layout: MARIE_STANDARD_LAYOUT, logoFileId: logo, expectedVersion: 1 })).toMatchObject({ logoFileId: logo });
      expect(await rows(`SELECT count(*)::int AS n FROM organization_profile WHERE organization_id = $1`, [org.id])).toEqual(before);
      expect(await rows(`SELECT logo_file_id FROM document_layout_version WHERE layout_id = $1 ORDER BY version_no`, [copy['id']])).toEqual([{ logo_file_id: null }, { logo_file_id: logo }]);
      const asApp = await inOrganization(t.app, org.id, (c) => c.query(`SELECT 1 FROM document_layout_version WHERE logo_file_id = $1`, [logo]), { type: 'user', id: org.user });
      expect(asApp.rowCount).toBe(1);
    });

    it('stores the letter paper of a version in its own columns (write-once, per organization), carries it to a copy and shows the files as logos', async () => {
      const org = orgs.a;
      const store = async (o: Org, shade: number) =>
        (await run(o, 'organization_logo.store', { fileName: 'paper.png', purpose: 'letter_paper', contentBase64: encodeBase64(sampleImagePng(210, 297, shade)) }))['fileId'] as string;
      const first = await store(org, 0xee);
      const following = await store(org, 0xcc);
      const copy = await run(org, 'layout.create', { name: 'Mit Briefpapier' });
      const paper: DocumentLayout = { ...MARIE_STANDARD_LAYOUT, letterPaper: { followingPages: 'own', statesSeller: true } };
      expect(await run(org, 'layout.update', { id: copy['id'], layout: paper, letterPaperFileId: first, letterPaperFollowingFileId: following, expectedVersion: 1 })).toMatchObject({ letterPaperFileId: first, letterPaperFollowingFileId: following });
      expect(await rows(`SELECT letter_paper_file_id, letter_paper_following_file_id FROM document_layout_version WHERE layout_id = $1 ORDER BY version_no`, [copy['id']])).toEqual([
        { letter_paper_file_id: null, letter_paper_following_file_id: null },
        { letter_paper_file_id: first, letter_paper_following_file_id: following },
      ]);
      expect(await run(org, 'layout.get', { id: copy['id'] })).toMatchObject({ letterPaperFileId: first, letterPaperFollowingFileId: following, layout: paper });
      expect(await run(org, 'layout.create', { name: 'Kopie mit Briefpapier', copyFrom: copy['id'] })).toMatchObject({ letterPaperFileId: first, letterPaperFollowingFileId: following });
      await expect(t.admin.query(`UPDATE document_layout_version SET letter_paper_file_id = NULL WHERE layout_id = $1`, [copy['id']])).rejects.toThrow(/layout_frozen/);
      // the files are served like logos, and only to the organization that stored them
      const asApp = await inOrganization(t.app, org.id, (c) => c.query(`SELECT 1 FROM document_layout_version WHERE letter_paper_file_id = $1 OR letter_paper_following_file_id = $1`, [following]), { type: 'user', id: org.user });
      // the layout and its copy name it
      expect(asApp.rowCount).toBe(2);
      const own = await run(orgs.b, 'layout.create', { name: 'Fremdes Papier' });
      expect(await refused(orgs.b, 'layout.update', { id: own['id'], layout: paper, letterPaperFileId: first, expectedVersion: 1 })).toMatchObject({ code: 'file_not_found' });
    });

    it('stores the image files of the extras of a version (migration 0097): write-once, checked against the organization, carried to a copy, served and drawn', async () => {
      const org = orgs.a;
      const file = (await run(org, 'organization_logo.store', { fileName: 'seal.png', contentBase64: encodeBase64(sampleImagePng(80, 40, 0x44)) }))['fileId'] as string;
      const own = await run(org, 'layout.create', { name: 'Mit Siegel' });
      const extras = [{ id: 'seal', area: 'bodyEnd', place: 'right', widthMm: 50, maxHeightMm: 30, spaceAboveMm: 8, kind: 'image' }];
      const layout = { ...MARIE_STANDARD_LAYOUT, extras } as DocumentLayout;
      expect(await run(org, 'layout.update', { id: own['id'], layout, extraImageFileIds: { seal: file }, expectedVersion: 1 })).toMatchObject({ versionNo: 2, extraImageFileIds: { seal: file } });
      expect(await rows(`SELECT extra_image_file_ids FROM document_layout_version WHERE layout_id = $1 ORDER BY version_no`, [own['id']])).toEqual([{ extra_image_file_ids: {} }, { extra_image_file_ids: { seal: file } }]);
      expect(await run(org, 'layout.get', { id: own['id'] })).toMatchObject({ extraImageFileIds: { seal: file } });
      expect(await run(org, 'layout.create', { name: 'Kopie mit Siegel', copyFrom: own['id'] })).toMatchObject({ extraImageFileIds: { seal: file } });
      await expect(t.admin.query(`UPDATE document_layout_version SET extra_image_file_ids = '{}' WHERE layout_id = $1`, [own['id']])).rejects.toThrow(/layout_frozen/);
      // a JSON object has no foreign key: the insert trigger refuses a file that is not the organization's own, and a value that is no file
      const foreign = (await run(orgs.b, 'organization_logo.store', { fileName: 'seal.png', contentBase64: encodeBase64(sampleImagePng(80, 40, 0x55)) }))['fileId'] as string;
      const insert = (value: object) =>
        t.admin.query(`INSERT INTO document_layout_version (organization_id, layout_id, version_no, layout, extra_image_file_ids) VALUES ($1, $2, 99, '{}', $3::jsonb)`, [org.id, own['id'], JSON.stringify(value)]);
      await expect(insert({ seal: foreign })).rejects.toThrow(/layout_file_unknown/);
      await expect(insert({ seal: 'not-a-file' })).rejects.toThrow(/layout_file_unknown/);
      await expect(insert({ seal: null })).rejects.toThrow(/layout_file_unknown/);
      await expect(t.admin.query(`INSERT INTO document_layout_version (organization_id, layout_id, version_no, layout, extra_image_file_ids) VALUES ($1, $2, 99, '{}', '[]')`, [org.id, own['id']])).rejects.toThrow();
      expect(await refused(orgs.b, 'layout.update', { id: (await run(orgs.b, 'layout.create', { name: 'Fremdes Siegel' }))['id'], layout, extraImageFileIds: { seal: file }, expectedVersion: 1 })).toMatchObject({ code: 'file_not_found' });
      // the file is served like a logo (the repository's isLogo), so an issued document is drawn with it and freezes the map
      await run(org, 'layout.set_standard', { id: own['id'] });
      seen = [];
      const issued = await run(org, 'invoice.issue', { id: (await draft('a'))['id'] });
      expect((await renderingOf(issued['id']))['layout']).toMatchObject({ layoutId: own['id'], versionNo: 2, extraImageFileIds: { seal: file } });
      expect(seen.at(-1)?.extraImages).toMatchObject({ seal: { mimeType: 'image/png' } });
      await run(org, 'layout.set_standard', { id: 'marie_standard' });
    });
  });

  describe('the layout of a document', () => {
    it('freezes the standard layout in the rendering of an issued invoice and keeps it when the layout changes', async () => {
      const org = orgs.b;
      const own = await run(org, 'layout.create', { name: 'Ausgabe' });
      await run(org, 'layout.update', { id: own['id'], layout: withSize(10), expectedVersion: 1 });
      await run(org, 'layout.set_standard', { id: own['id'] });
      seen = [];
      const issued = await run(org, 'invoice.issue', { id: (await draft('b'))['id'] });
      expect(seen.at(-1)?.layout).toEqual(withSize(10));
      expect(await renderingOf(issued['id'])).toMatchObject({ layout: { layoutId: own['id'], versionNo: 2, data: withSize(10), logoFileId: null } });
      await run(org, 'layout.update', { id: own['id'], layout: withSize(8), expectedVersion: 2 });
      expect(await renderingOf(issued['id'])).toMatchObject({ layout: { layoutId: own['id'], versionNo: 2, data: withSize(10) } });
      // the revision keeps its copy
      expect((await rows(`SELECT rendering FROM document_revision WHERE document_id = $1`, [issued['id']]))[0]?.rendering).toMatchObject({ layout: { versionNo: 2 } });
      await run(org, 'layout.set_standard', { id: 'marie_standard' });
      const built = await run(org, 'invoice.issue', { id: (await draft('b'))['id'] });
      expect(await renderingOf(built['id'])).toMatchObject({ layout: { key: 'marie_standard', data: MARIE_STANDARD_LAYOUT } });
      // a cancellation document takes the layout of its invoice
      const cancelled = await run(org, 'invoice.cancel', { id: issued['id'], issueDate: '2026-05-12' });
      expect(await renderingOf(cancelled['cancellation'].id)).toMatchObject({ layout: { layoutId: own['id'], versionNo: 2 } });
    });

    it('stores the draft\'s choice of layout (migration 0079), resolves it for preview and issue, and clears it at the issue', async () => {
      const org = orgs.b;
      const own = await run(org, 'layout.create', { name: 'Gewählt' });
      await run(org, 'layout.update', { id: own['id'], layout: withSize(10), expectedVersion: 1 });
      const stored = async (id: string) => (await rows(`SELECT layout_ref FROM document WHERE id = $1`, [id]))[0]?.layout_ref ?? null;
      const created = await run(org, 'invoice.draft.create', { contactId: contacts.b, issueDate: '2026-05-10', serviceFrom: '2026-05-02', serviceTo: '2026-05-02', lines: [{ name: 'Fotoshooting', unitPrice: 1000_00 }], layoutRef: own['id'] });
      expect(await stored(created['id'])).toBe(own['id']);
      expect(created).toMatchObject({ layoutRef: own['id'], effectiveLayout: { ref: own['id'], name: 'Gewählt', versionNo: 2 } });
      // a change of another field leaves it, null and the key are stored as given
      await run(org, 'invoice.draft.update', { id: created['id'], headerText: 'Hallo' });
      expect(await stored(created['id'])).toBe(own['id']);
      await run(org, 'invoice.draft.update', { id: created['id'], layoutRef: 'marie_standard' });
      expect(await stored(created['id'])).toBe('marie_standard');
      await run(org, 'invoice.draft.update', { id: created['id'], layoutRef: own['id'] });
      expect(await refused(org, 'invoice.draft.update', { id: created['id'], layoutRef: '00000000-0000-7000-8000-00000000dead' })).toMatchObject({ code: 'layout_not_found' });
      seen = [];
      await run(org, 'invoice.preview', { id: created['id'] });
      expect(seen.at(-1)?.layout).toEqual(withSize(10));
      const issued = await run(org, 'invoice.issue', { id: created['id'] });
      expect(await renderingOf(issued['id'])).toMatchObject({ layout: { layoutId: own['id'], versionNo: 2 } });
      expect(await stored(created['id'])).toBeNull();
      expect(issued).toMatchObject({ layoutRef: null, effectiveLayout: { ref: own['id'], versionNo: 2 } });
      // the database refuses a text that is neither the key nor an id
      await expect(t.admin.query(`UPDATE document SET layout_ref = 'whatever' WHERE id = $1`, [(await run(org, 'estimate.draft.create', { contactId: contacts.b, issueDate: '2026-05-10', lines: [{ name: 'A', unitPrice: 100 }] }))['id']])).rejects.toThrow();
      // an estimate: the choice goes to its invoice draft by the snapshot; a layout deleted meanwhile is not carried
      const estimate = await run(org, 'estimate.draft.create', { contactId: contacts.b, issueDate: '2026-05-10', lines: [{ name: 'Angebot', unitPrice: 500_00 }], layoutRef: own['id'] });
      await run(org, 'estimate.issue', { id: estimate['id'] });
      expect(await renderingOf(estimate['id'])).toMatchObject({ layout: { layoutId: own['id'], versionNo: 2 } });
      const converted = (await run(org, 'estimate.convert', { id: estimate['id'] }))['invoice'];
      expect(await stored(converted.id)).toBe(own['id']);
      await run(org, 'layout.delete', { id: own['id'] });
      expect(await stored(converted.id)).toBe(own['id']);
      expect(converted.id).not.toBe(estimate['id']);
      expect((await run(org, 'invoice.get', { id: converted.id }))['document']).toMatchObject({ layoutRef: own['id'], effectiveLayout: { ref: 'marie_standard' } });
      const second = (await run(org, 'estimate.convert', { id: estimate['id'] }))['invoice'];
      expect(await stored(second.id)).toBeNull();
    });

    it('stores the default layout of a contact (migration 0095), follows it for a draft and refuses a bad value', async () => {
      const org = orgs.b;
      const own = await run(org, 'layout.create', { name: 'Für Kunden' });
      await run(org, 'layout.update', { id: own['id'], layout: withSize(11), expectedVersion: 1 });
      const made = (await run(org, 'contact.create', { name: 'Mit Layout GmbH', addressLine1: 'Musterstraße 1', postalCode: '1010', city: 'Wien', country: 'AT', defaultLayoutRef: own['id'] }))['contact'];
      const stored = async () => (await rows(`SELECT default_layout_ref FROM contact WHERE id = $1`, [made.id]))[0]?.default_layout_ref ?? null;
      expect(made.defaultLayoutRef).toBe(own['id']);
      expect(await stored()).toBe(own['id']);
      expect(((await run(org, 'contact.get', { id: made.id }))['contact']).defaultLayoutRef).toBe(own['id']);
      const created = await run(org, 'invoice.draft.create', { contactId: made.id, issueDate: '2026-05-10', serviceFrom: '2026-05-02', serviceTo: '2026-05-02', lines: [{ name: 'Fotoshooting', unitPrice: 1000_00 }] });
      expect(created).toMatchObject({ layoutRef: null, effectiveLayout: { ref: own['id'], name: 'Für Kunden', source: 'contact' } });
      seen = [];
      const issued = await run(org, 'invoice.issue', { id: created['id'] });
      expect(seen.at(-1)?.layout).toEqual(withSize(11));
      expect(await renderingOf(issued['id'])).toMatchObject({ layout: { layoutId: own['id'], versionNo: 2 } });
      await run(org, 'contact.update', { id: made.id, name: 'Mit Layout GmbH', defaultLayoutRef: 'marie_standard' });
      expect(await stored()).toBe('marie_standard');
      await run(org, 'contact.update', { id: made.id, name: 'Mit Layout GmbH' });
      expect(await stored()).toBeNull();
      expect(await refused(org, 'contact.update', { id: made.id, name: 'Mit Layout GmbH', defaultLayoutRef: '00000000-0000-7000-8000-00000000dead' })).toMatchObject({ code: 'layout_not_found' });
      await expect(t.admin.query(`UPDATE contact SET default_layout_ref = 'whatever' WHERE id = $1`, [made.id])).rejects.toThrow();
      // a layout deleted meanwhile: the draft falls back to the standard
      await run(org, 'contact.update', { id: made.id, name: 'Mit Layout GmbH', defaultLayoutRef: own['id'] });
      await run(org, 'layout.delete', { id: own['id'] });
      const after = await run(org, 'invoice.draft.create', { contactId: made.id, issueDate: '2026-05-10', serviceFrom: '2026-05-02', serviceTo: '2026-05-02', lines: [{ name: 'A', unitPrice: 100 }] });
      expect(after['effectiveLayout']['source']).toBe('standard');
    });

    it('re-issues an invoice that has no layout in its snapshot without one, so nothing_changed still works', async () => {
      const org = orgs.b;
      const issued = await run(org, 'invoice.issue', { id: (await draft('b'))['id'] });
      // an invoice of before layouts: the guards are off for the seed only
      await t.admin.query(`ALTER TABLE document DISABLE TRIGGER USER`);
      await t.admin.query(`ALTER TABLE document_revision DISABLE TRIGGER USER`);
      await t.admin.query(`UPDATE document SET rendering = rendering - 'layout' WHERE id = $1`, [issued['id']]);
      await t.admin.query(`UPDATE document_revision SET rendering = rendering - 'layout' WHERE document_id = $1`, [issued['id']]);
      await t.admin.query(`ALTER TABLE document ENABLE TRIGGER USER`);
      await t.admin.query(`ALTER TABLE document_revision ENABLE TRIGGER USER`);
      const own = await run(org, 'layout.create', { name: 'Später' });
      await run(org, 'layout.set_standard', { id: own['id'] });
      await run(org, 'invoice.reopen', { id: issued['id'], reason: 'Tippfehler' });
      seen = [];
      await run(org, 'invoice.preview', { id: issued['id'] });
      expect(seen.at(-1)?.layout).toBeUndefined();
      expect(await refused(org, 'invoice.issue', { id: issued['id'] })).toMatchObject({ code: 'nothing_changed' });
      await run(org, 'invoice.draft.update', { id: issued['id'], lines: [{ name: 'Fotoshooting (Studio)', unitPrice: 1100_00 }] });
      const again = await run(org, 'invoice.issue', { id: issued['id'] });
      expect(seen.at(-1)?.layout).toBeUndefined();
      expect(again).toMatchObject({ revision: 2 });
      expect((await renderingOf(issued['id']))['layout']).toBeUndefined();
    });
  });
  describe('which files are logos (review finding C-2)', () => {
    it('refuses a stored file that was not stored as a logo, does not serve it, and accepts the same bytes once they are stored as a logo', async () => {
      const org = orgs.b;
      const bytes = sampleImagePng();
      const sha = createHash('sha256').update(bytes).digest('hex');
      // a receipt's image: a file of the organization with the same bytes, never stored through organization_logo.store
      const receiptFile = (
        await t.admin.query<{ id: string }>(
          `INSERT INTO file (organization_id, sha256, size_bytes, mime_type, original_name, storage_key, source, retain_until, created_by_actor_type, created_by_actor_id)
           VALUES ($1, $2, $3, 'image/png', 'receipt.png', $4, 'upload', '2040-01-01', 'user', 'u') RETURNING id`,
          [org.id, sha, bytes.length, `${sha.slice(0, 2)}/${sha}`],
        )
      ).rows[0]!.id;
      const readable = (fileId: string) => unitOfWork.run(ctx(org), (scope) => readLogo({ ...ctx(org), tx: scope.tx }, fileId));

      const own = await run(org, 'layout.create', { name: 'Ohne Logo' });
      expect(await refused(org, 'layout.preview', { layout: MARIE_STANDARD_LAYOUT, logoFileId: receiptFile })).toMatchObject({ code: 'file_not_found' });
      expect(await refused(org, 'layout.update', { id: own['id'], layout: MARIE_STANDARD_LAYOUT, logoFileId: receiptFile, expectedVersion: 1 })).toMatchObject({ code: 'file_not_found' });
      expect(await refused(org, 'organization_profile.set', { ...PROFILE, logoFileId: receiptFile })).toMatchObject({ code: 'file_not_found' });
      expect(await readable(receiptFile)).toBeUndefined();
      // even a layout version that names it (written around the commands) does not make it a logo
      await t.admin.query(`INSERT INTO document_layout_version (organization_id, layout_id, version_no, layout, logo_file_id, created_by_actor_type, created_by_actor_id) VALUES ($1, $2, 2, '{}'::jsonb, $3, 'user', 'u')`, [org.id, own['id'], receiptFile]);
      expect(await readable(receiptFile)).toBeUndefined();

      // the same bytes stored as a logo are the same file, now marked
      const stored = (await run(org, 'organization_logo.store', { fileName: 'logo.png', contentBase64: encodeBase64(bytes) }))['fileId'] as string;
      expect(stored).toBe(receiptFile);
      expect(await rows(`SELECT count(*)::int AS n FROM organization_logo_file WHERE organization_id = $1 AND file_id = $2`, [org.id, stored])).toEqual([{ n: 1 }]);
      expect(await run(org, 'organization_profile.set', { ...PROFILE, logoFileId: stored })).toHaveProperty('profile');
      expect(await readable(stored)).toMatchObject({ mimeType: 'image/png' });
      expect((await run(org, 'layout.preview', { layout: MARIE_STANDARD_LAYOUT, logoFileId: stored }))['pageCount']).toBeGreaterThan(0);
    });
  });
});
