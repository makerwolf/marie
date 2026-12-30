/**
 * The items catalogue on PostgreSQL (migration 0055, ADR-0036 slice 1): the repository, tenant isolation, the unique number, accent-insensitive search,
 * the version check, `item_id` on lines through issue, reopen, restore and cancellation, and the refusal to delete an item a line uses.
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

const SCOPES = new Set(['ledger:read', 'ledger:write', 'ledger:post', 'contacts:read', 'contacts:write', 'items:read', 'items:write', 'invoices:read', 'invoices:write', 'invoices:issue', 'files:read']);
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

describe.skipIf(!databaseTestsEnabled)('items catalogue on PostgreSQL', () => {
  let t: TestDatabase;
  let executor: CommandExecutor;
  const orgs = {} as Record<'main' | 'other', Org>;

  const ctx = (org: Org, now = '2026-07-20T09:00:00Z'): CommandContext => ({ actor: user(org.user), channel: 'api', organizationId: org.id, now: new Date(now) });
  const run = async (org: Org, name: string, input: unknown, now?: string) => {
    const result = await executor.execute(name, input, ctx(org, now));
    if (result.status !== 'executed') throw new Error(`${name}: ${JSON.stringify(result)}`);
    return result.output as Record<string, any>;
  };
  const refused = async (org: Org, name: string, input: unknown) => {
    const result = await executor.execute(name, input, ctx(org));
    if (result.status !== 'rejected') throw new Error(`${name} was not rejected: ${JSON.stringify(result)}`);
    return result;
  };
  const rows = async (sql: string, params: unknown[] = []) => (await t.admin.query(sql, params)).rows;
  const newItem = async (org: Org, extra: Record<string, unknown> = {}) => (await run(org, 'item.create', { name: 'Fotoshooting', unit: 'hour', unitPriceNet: 120_00, ...extra }))['item'] as Record<string, any>;
  let contactId = '';
  const draftWith = (org: Org, lines: Array<Record<string, unknown>>) =>
    run(org, 'invoice.draft.create', { contactId, issueDate: '2026-05-10', serviceFrom: '2026-05-02', serviceTo: '2026-05-02', lines });

  beforeAll(async () => {
    t = await createTestDatabase();
    for (const key of ['main', 'other'] as const) {
      const created = await createOrganization(t.db, { name: key, country: 'AT', baseCurrency: 'EUR', ownerEmail: `${key}@example.test`, ownerName: key });
      orgs[key] = { id: created.organizationId, user: created.ownerUserId };
    }
    const countries = new CountryRegistry();
    countries.register(austria);
    const registry = new CommandRegistry();
    registerLedgerCommands(registry);
    registerTaxProfileCommands(registry, countries);
    registerBookingCommands(registry, countries);
    registerInvoicingCommands(registry, countries, { renderer: { render: (input) => renderIssuedInvoice(input) } });
    executor = new CommandExecutor({ registry, unitOfWork: new PgUnitOfWork(t.db, [[FILE_STORE, new InMemoryFileStore()]]) });
    for (const key of ['main', 'other'] as const) {
      const org = orgs[key];
      await run(org, 'chart.install_template', { locale: 'de-AT', accounts: austria.chart.template('AT:standard', '2026-03-15'), systemAccounts: austria.chart.systemAccounts('AT:standard') });
      await run(org, 'tax_profile.set', { validFrom: '2026-01-01', vatScheme: 'AT:standard', vatBasis: 'cash', vatFilingFrequency: 'monthly', profitVatTreatment: 'net' });
      await run(org, 'organization_profile.set', PROFILE);
    }
    contactId = (await run(orgs.main, 'contact.create', { name: 'Beispiel Handels GmbH', addressLine1: 'Musterstraße 12', postalCode: '1010', city: 'Wien', country: 'AT', vatId: 'ATU87654321' }))['contact'].id;
  });
  afterAll(async () => {
    await t.drop();
  });

  it('creates, changes under the version, archives and restores; a stale version and an unknown id are refused', async () => {
    const item = await newItem(orgs.main, { number: 'P-1', description: 'Zwei Stunden', taxCodeKey: 'AT:vat.standard' });
    expect(item).toMatchObject({ number: 'P-1', unitPriceNet: 120_00, version: 1, archivedAt: null, accountId: null });
    const updated = (await run(orgs.main, 'item.update', { id: item['id'], expectedVersion: 1, number: 'P-1', name: 'Shooting', unit: 'day', unitPriceNet: 900_00 }))['item'];
    expect(updated).toMatchObject({ name: 'Shooting', unit: 'day', unitPriceNet: 900_00, description: null, taxCodeKey: null, version: 2 });
    expect(await refused(orgs.main, 'item.update', { id: item['id'], expectedVersion: 1, name: 'x', unitPriceNet: 1 })).toMatchObject({ code: 'item_version_conflict' });
    expect(await refused(orgs.main, 'item.update', { id: crypto.randomUUID(), expectedVersion: 1, name: 'x', unitPriceNet: 1 })).toMatchObject({ code: 'item_not_found' });
    const archived = (await run(orgs.main, 'item.archive', { id: item['id'] }))['item'];
    expect(archived).toMatchObject({ version: 3 });
    expect(archived['archivedAt']).not.toBeNull();
    // archiving again changes nothing
    expect((await run(orgs.main, 'item.archive', { id: item['id'] }))['item']).toMatchObject({ version: 3 });
    expect((await run(orgs.main, 'item.restore', { id: item['id'] }))['item']).toMatchObject({ archivedAt: null, version: 4 });
    const audit = await rows(`SELECT command FROM audit_event WHERE organization_id = $1 AND command LIKE 'item.%' ORDER BY seq`, [orgs.main.id]);
    expect(audit.map((row) => row.command)).toEqual(['item.create', 'item.update', 'item.archive', 'item.archive', 'item.restore']);
  });

  it('keeps the name of an own unit, and the database refuses a unit without its name and a name without its unit', async () => {
    const item = await newItem(orgs.main, { name: 'Ferienwohnung', unit: 'own', unitName: 'Nacht' });
    expect((await run(orgs.main, 'item.get', { id: item['id'] }))['item']).toMatchObject({ unit: 'own', unitName: 'Nacht' });
    expect((await run(orgs.main, 'item.update', { id: item['id'], expectedVersion: 1, name: 'Ferienwohnung', unit: 'lfm', unitPriceNet: 1 }))['item']).toMatchObject({ unit: 'lfm', unitName: null });
    await expect(t.admin.query(`UPDATE item SET unit = 'own' WHERE id = $1`, [item['id']])).rejects.toThrow(/item_unit_name_check/);
    await expect(t.admin.query(`UPDATE item SET unit_name = 'Nacht' WHERE id = $1`, [item['id']])).rejects.toThrow(/item_unit_name_check/);
    await expect(t.admin.query(`UPDATE item SET unit = 'yard' WHERE id = $1`, [item['id']])).rejects.toThrow(/item_unit_check/);
  });

  it('the number is unique within an organization only; an income account is checked; the other organization sees nothing', async () => {
    const first = await newItem(orgs.main, { name: 'Nummeriert', number: 'U-1' });
    expect(await refused(orgs.main, 'item.create', { name: 'Doppelt', unitPriceNet: 1, number: 'U-1' })).toMatchObject({ code: 'item_number_taken' });
    const second = await newItem(orgs.main, { name: 'Zweiter', number: 'U-2' });
    expect(await refused(orgs.main, 'item.update', { id: second['id'], expectedVersion: 1, name: 'Zweiter', unitPriceNet: 1, number: 'U-1' })).toMatchObject({ code: 'item_number_taken' });
    await newItem(orgs.main, { name: 'Ohne 1' });
    await newItem(orgs.main, { name: 'Ohne 2' });
    // the same number in another organization is fine, and that organization does not see the items of this one
    const foreign = await newItem(orgs.other, { name: 'Fremd', number: 'U-1' });
    expect((await run(orgs.other, 'item.list', {}))['items'].map((item: { id: string }) => item.id)).toEqual([foreign['id']]);
    expect(await refused(orgs.other, 'item.get', { id: first['id'] })).toMatchObject({ code: 'item_not_found' });
    expect(await refused(orgs.other, 'item.delete', { id: first['id'] })).toMatchObject({ code: 'item_not_found' });
    expect(await refused(orgs.other, 'item.archive', { id: first['id'] })).toMatchObject({ code: 'item_not_found' });
    // an account of another organization or an account that is no income account
    const mainAccounts = await rows(`SELECT id, kind FROM account WHERE organization_id = $1`, [orgs.main.id]);
    const expense = mainAccounts.find((account) => account.kind === 'expense');
    const income = mainAccounts.find((account) => account.kind === 'income');
    expect(await refused(orgs.main, 'item.create', { name: 'x', unitPriceNet: 1, accountId: expense.id })).toMatchObject({ code: 'invalid_input' });
    expect(await refused(orgs.other, 'item.create', { name: 'x', unitPriceNet: 1, accountId: income.id })).toMatchObject({ code: 'account_not_found' });
    expect((await run(orgs.main, 'item.create', { name: 'Mit Konto', unitPriceNet: 1, accountId: income.id }))['item']).toMatchObject({ accountId: income.id });
  });

  it('searches number, name and description without accents or case, hides archived items, and pages by name', async () => {
    const org = orgs.other;
    await newItem(org, { name: 'Müller Beratung', number: 'S-10' });
    await newItem(org, { name: 'Porträt', description: 'Studio, Beleuchtung inklusive' });
    const hidden = await newItem(org, { name: 'Zeitaufwand ruhend' });
    await run(org, 'item.archive', { id: hidden['id'] });
    const names = async (input: Record<string, unknown>) => ((await run(org, 'item.list', input))['items'] as Array<{ name: string }>).map((item) => item.name);
    expect(await names({ search: 'muller' })).toEqual(['Müller Beratung']);
    expect(await names({ search: 'MÜLLER' })).toEqual(['Müller Beratung']);
    expect(await names({ search: 's-10' })).toEqual(['Müller Beratung']);
    expect(await names({ search: 'beleuchtung' })).toEqual(['Porträt']);
    expect(await names({ search: 'zeitaufwand' })).toEqual([]);
    expect(await names({ search: 'zeitaufwand', includeArchived: true })).toEqual(['Zeitaufwand ruhend']);
    expect(await names({ search: '100%' })).toEqual([]);
    const page = await run(org, 'item.list', { limit: 2 });
    expect(page['items']).toHaveLength(2);
    expect((await run(org, 'item.list', { limit: 2, after: page['next'] }))['items'].map((item: { name: string }) => item.name)).toEqual(['Porträt'].filter((name) => !page['items'].some((i: { name: string }) => i.name === name)));
  });

  it('a line keeps its item through issue, reopening, restoring and cancellation; a delete is refused while a line uses the item, also by the database', async () => {
    const org = orgs.main;
    const item = await newItem(org, { name: 'Verwendet', number: 'V-1' });
    const draft = await draftWith(org, [
      { name: 'Mit Artikel', unitPrice: 50_00, itemId: item['id'], unit: 'own', unitName: 'Nacht' },
      { name: 'Ohne Artikel', unitPrice: 10_00, unit: 'm2' },
    ]);
    const units = (lines: Array<{ unit: string; unitName: string | null }>) => lines.map((line) => [line.unit, line.unitName]);
    const both = [['own', 'Nacht'], ['m2', null]];
    expect(units(draft['lines'])).toEqual(both);
    expect(draft['lines'].map((line: { itemId: string | null }) => line.itemId)).toEqual([item['id'], null]);
    expect(await run(org, 'item.get', { id: item['id'] })).toMatchObject({ inUse: true });
    expect(await refused(org, 'item.delete', { id: item['id'] })).toMatchObject({ code: 'item_in_use' });
    await run(org, 'item.archive', { id: item['id'] });
    expect(await refused(org, 'item.delete', { id: item['id'] })).toMatchObject({ code: 'item_in_use' });
    // the database says no too, whatever the application does
    await expect(t.admin.query(`DELETE FROM item WHERE id = $1`, [item['id']])).rejects.toThrow(/document_line_item_fk/);
    // an archived item stays on a draft that is changed, and cannot go on a new line
    const moved = await run(org, 'invoice.draft.update', { id: draft['id'], serviceTo: '2026-05-03' });
    expect(moved['lines'][0]['itemId']).toBe(item['id']);
    expect(await refused(org, 'invoice.draft.create', { contactId, lines: [{ name: 'x', unitPrice: 1_00, itemId: item['id'] }] })).toMatchObject({ code: 'item_archived' });
    expect(await refused(org, 'invoice.draft.create', { contactId, lines: [{ name: 'x', unitPrice: 1_00, itemId: orgs.other.id }] })).toMatchObject({ code: 'item_not_found' });
    // issue: the revision carries the item, the revision of an invoice without items is unchanged
    const issued = await run(org, 'invoice.issue', { id: draft['id'] });
    expect(issued['lines'].map((line: { itemId: string | null }) => line.itemId)).toEqual([item['id'], null]);
    const [revision] = await rows(`SELECT lines FROM document_revision WHERE document_id = $1 AND revision = 1`, [draft['id']]);
    expect(revision.lines[0]).toMatchObject({ item_id: item['id'], unit: 'own', unit_name: 'Nacht' });
    expect('item_id' in revision.lines[1]).toBe(false);
    expect('unit_name' in revision.lines[1]).toBe(false);
    // reopen, change the second line, restore the issued revision by cancelling the episode: the item comes back with the lines
    await run(org, 'invoice.reopen', { id: draft['id'], reason: 'Tippfehler' });
    await run(org, 'invoice.draft.update', { id: draft['id'], lines: [{ name: 'Nur noch eine', unitPrice: 5_00 }] });
    const restored = await run(org, 'invoice.reopen.cancel', { id: draft['id'] });
    expect(restored['document']['lines'].map((line: { itemId: string | null }) => line.itemId)).toEqual([item['id'], null]);
    expect(units(restored['document']['lines'])).toEqual(both);
    // reopen and issue again with the item kept
    await run(org, 'invoice.reopen', { id: draft['id'], reason: 'noch einmal' });
    await run(org, 'invoice.draft.update', { id: draft['id'], lines: [{ name: 'Mit Artikel', unitPrice: 55_00, itemId: item['id'], unit: 'own', unitName: 'Nacht' }, { name: 'Ohne Artikel', unitPrice: 10_00 }] });
    const again = await run(org, 'invoice.issue', { id: draft['id'] });
    expect(again).toMatchObject({ revision: 2 });
    expect(again['lines'][0]['itemId']).toBe(item['id']);
    // a cancellation document keeps the item
    const cancelled = await run(org, 'invoice.cancel', { id: draft['id'] });
    expect(cancelled['cancellation']['lines'][0]).toMatchObject({ itemId: item['id'], net: -55_00, unit: 'own', unitName: 'Nacht' });
    expect(await rows(`SELECT count(*)::int AS n FROM document_line WHERE organization_id = $1 AND item_id = $2`, [org.id, item['id']])).toEqual([{ n: 2 }]);
    // an unused item is deleted
    const unused = await newItem(org, { name: 'Unbenutzt' });
    expect(await run(org, 'item.delete', { id: unused['id'] })).toEqual({ id: unused['id'] });
    expect(await rows(`SELECT 1 FROM item WHERE id = $1`, [unused['id']])).toEqual([]);
  });

  it('the app role sees only its organization', async () => {
    const mine = await inOrganization(t.app, orgs.other.id, (c) => c.query(`SELECT organization_id FROM item`), { type: 'user', id: orgs.other.user });
    expect(new Set(mine.rows.map((row) => row.organization_id))).toEqual(new Set([orgs.other.id]));
  });
});
