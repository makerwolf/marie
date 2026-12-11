/**
 * Own fonts on PostgreSQL (migration 0082, ADR-0050 slice 6): the record is written once and only its deletion mark is set (once), names are unique
 * among the fonts that are not deleted, organizations are isolated, and an invoice issued with a font names its files in the frozen layout.
 */
import { readFileSync } from 'node:fs';
import { CommandExecutor, CommandRegistry, CountryRegistry, type Actor, type CommandContext } from '@marie/core';
import { austria } from '@marie/country-at';
import { LAYOUT_FONTS, MARIE_STANDARD_LAYOUT, renderIssuedInvoice, type DocumentLayout } from '@marie/einvoice';
import { FILE_STORE, InMemoryFileStore, encodeBase64 } from '@marie/files';
import { registerInvoicingCommands, type RenderInput } from '@marie/invoicing';
import { registerBookingCommands, registerLedgerCommands, registerTaxProfileCommands } from '@marie/ledger';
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

describe.skipIf(!databaseTestsEnabled)('own fonts on PostgreSQL', () => {
  let t: TestDatabase;
  let executor: CommandExecutor;
  const orgs = {} as Record<'a' | 'b', Org>;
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
  const store = async (org: Org, path: string) => (await run(org, 'organization_logo.store', { fileName: 'font.ttf', contentBase64: encodeBase64(readFileSync(path)), purpose: 'font' }))['fileId'] as string;
  const create = async (org: Org, name: string) =>
    run(org, 'font.create', { name, regularFileId: await store(org, LAYOUT_FONTS.lora.files.regular), boldFileId: await store(org, LAYOUT_FONTS.lora.files.bold), licenceConfirmed: true });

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
    executor = new CommandExecutor({ registry, unitOfWork: new PgUnitOfWork(t.db, [[FILE_STORE, new InMemoryFileStore()]]) });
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

  it('writes the record with what was measured and who confirmed the licence statement, and lists it', async () => {
    const made = await create(orgs.a, 'Hausschrift');
    expect(made).toMatchObject({ name: 'Hausschrift', styles: ['regular', 'bold'], fsType: 0, usedBy: [] });
    const [row] = await rows(`SELECT name, scripts, tabular_figures, fs_type, licence_confirmed_by_actor_type, licence_confirmed_by_actor_id, licence_confirmed_at, italic_file_id FROM layout_font WHERE id = $1`, [made['id']]);
    expect(row).toMatchObject({ name: 'Hausschrift', tabular_figures: true, fs_type: 0, licence_confirmed_by_actor_type: 'user', licence_confirmed_by_actor_id: orgs.a.user, italic_file_id: null });
    expect(row.scripts).toEqual(expect.arrayContaining(['latin', 'latin-ext']));
    expect(row.licence_confirmed_at).toBeInstanceOf(Date);
    expect(((await run(orgs.a, 'font.list', {}))['fonts'] as Array<{ name: string }>).map((font) => font.name)).toEqual(['Hausschrift']);
  });

  it('never changes or removes a record: only the deletion mark is set, once, and the table cannot be truncated', async () => {
    const [font] = await rows(`SELECT id FROM layout_font LIMIT 1`);
    await expect(t.admin.query(`UPDATE layout_font SET name = 'Anders' WHERE id = $1`, [font.id])).rejects.toThrow(/font_frozen/);
    await expect(t.admin.query(`UPDATE layout_font SET fs_type = 2 WHERE id = $1`, [font.id])).rejects.toThrow(/font_frozen/);
    await expect(t.admin.query(`DELETE FROM layout_font WHERE id = $1`, [font.id])).rejects.toThrow(/font_kept/);
    await expect(t.admin.query(`TRUNCATE layout_font`)).rejects.toThrow(/font_kept/);
    await t.admin.query(`UPDATE layout_font SET deleted_at = now() WHERE id = $1`, [font.id]);
    await expect(t.admin.query(`UPDATE layout_font SET deleted_at = NULL WHERE id = $1`, [font.id])).rejects.toThrow(/font_frozen/);
    await expect(t.admin.query(`UPDATE layout_font SET deleted_at = now() + interval '1 day' WHERE id = $1`, [font.id])).rejects.toThrow(/font_frozen/);
  });

  it('keeps a name once among the fonts that are not deleted, and the application role may only set the deletion mark', async () => {
    const one = await create(orgs.a, 'Zweimal');
    expect(await refused(orgs.a, 'font.create', { name: 'Zweimal', regularFileId: await store(orgs.a, LAYOUT_FONTS.lora.files.regular), licenceConfirmed: true })).toMatchObject({ code: 'font_name_taken' });
    await expect(inOrganization(t.app, orgs.a.id, (c) => c.query(`UPDATE layout_font SET name = 'X' WHERE id = $1`, [one['id']]), { type: 'user', id: orgs.a.user })).rejects.toThrow();
    await run(orgs.a, 'font.delete', { id: one['id'] });
    expect(await create(orgs.a, 'Zweimal')).toMatchObject({ name: 'Zweimal' });
  });

  it('isolates organizations', async () => {
    const mine = await create(orgs.a, 'Nur A');
    expect(await refused(orgs.b, 'font.delete', { id: mine['id'] })).toMatchObject({ code: 'font_not_found' });
    expect(((await run(orgs.b, 'font.list', {}))['fonts'] as unknown[]).length).toBe(0);
    const visible = await inOrganization(t.app, orgs.b.id, (c) => c.query(`SELECT name FROM layout_font`), { type: 'user', id: orgs.b.user });
    expect(visible.rows).toEqual([]);
    // a font file of another organization is no file of this one
    expect(await refused(orgs.b, 'font.create', { name: 'Fremd', regularFileId: mine['files'].regular, licenceConfirmed: true })).toMatchObject({ code: 'file_not_found' });
  });

  it('freezes the file ids in an issued invoice and draws it again with them after the font was deleted', async () => {
    const org = orgs.a;
    const made = await create(org, 'Eingefroren');
    const ref = `own:${made['id']}`;
    const layout: DocumentLayout = { ...MARIE_STANDARD_LAYOUT, type: { ...MARIE_STANDARD_LAYOUT.type, baseFont: ref as 'inter' } };
    const own = await run(org, 'layout.create', { name: 'Mit Schrift' });
    await run(org, 'layout.update', { id: own['id'], layout, expectedVersion: 1 });
    await run(org, 'layout.set_standard', { id: own['id'] });
    const contact = (await run(org, 'contact.create', { name: 'Beispiel Handels GmbH', addressLine1: 'Musterstraße 12', postalCode: '1010', city: 'Wien', country: 'AT', vatId: 'ATU87654321' }))['contact'].id as string;
    const draft = await run(org, 'invoice.draft.create', { contactId: contact, issueDate: '2026-05-10', serviceFrom: '2026-05-02', serviceTo: '2026-05-02', lines: [{ description: 'Fotoshooting', unitPrice: 1000_00 }] });
    const issued = await run(org, 'invoice.issue', { id: draft['id'] });
    const [row] = await rows(`SELECT rendering FROM document WHERE id = $1`, [issued['id']]);
    expect(row.rendering.layout.fonts[ref]).toEqual({ regular: made['files'].regular, bold: made['files'].bold });
    expect(seen.at(-1)?.ownFonts?.[ref]?.bold).toBeInstanceOf(Uint8Array);
    expect(await refused(org, 'font.delete', { id: made['id'] })).toMatchObject({ code: 'font_in_use' });

    await run(org, 'layout.update', { id: own['id'], layout: MARIE_STANDARD_LAYOUT, expectedVersion: 2 });
    await run(org, 'font.delete', { id: made['id'] });
    await run(org, 'invoice.reopen', { id: issued['id'], reason: 'Tippfehler' });
    await run(org, 'invoice.preview', { id: issued['id'] });
    expect(seen.at(-1)?.ownFonts?.[ref]?.regular).toBeInstanceOf(Uint8Array);
    expect(await refused(org, 'invoice.issue', { id: issued['id'] })).toMatchObject({ code: 'nothing_changed' });
  });
});
