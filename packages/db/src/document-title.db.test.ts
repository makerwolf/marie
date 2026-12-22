/**
 * The title of a document on PostgreSQL (migration 0112, ADR-0068): set after the issue, gone with a discarded draft, searched, written only if
 * none was ever there, kept over reopen and restore, and tenant isolation. Needs MARIE_TEST_DATABASE_URL (pnpm test:db); skipped otherwise.
 * The data is invented.
 */
import { CommandExecutor, CommandRegistry, CountryRegistry, type Actor } from '@marie/core';
import { austria } from '@marie/country-at';
import { renderIssuedInvoice } from '@marie/einvoice';
import { FILE_STORE, InMemoryFileStore } from '@marie/files';
import { registerInvoicingCommands } from '@marie/invoicing';
import { registerImportCommands, registerLedgerCommands, registerTaxProfileCommands } from '@marie/ledger';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createOrganization } from './bootstrap.js';
import { createTestDatabase, databaseTestsEnabled, inOrganization, type TestDatabase } from './testing.js';
import { PgUnitOfWork } from './unit-of-work.js';

const SCOPES = new Set(['ledger:read', 'ledger:write', 'contacts:read', 'contacts:write', 'invoices:read', 'invoices:write', 'invoices:issue', 'estimates:read', 'estimates:write', 'files:read', 'import:write']);
const PROFILE = { legalName: 'Muster e.U.', addressLine1: 'Beispielgasse 1', postalCode: '5020', city: 'Salzburg', country: 'AT', vatId: 'ATU12345678', iban: 'AT611904300234573201', defaultPaymentDays: 14 };

interface Org {
  readonly id: string;
  readonly user: string;
}

describe.skipIf(!databaseTestsEnabled)('document titles on PostgreSQL', () => {
  let t: TestDatabase;
  let executor: CommandExecutor;
  let org: Org;
  let other: Org;
  let contactId: string;

  const attempt = (name: string, input: unknown, as: Org = org, now = '2026-07-20T09:00:00Z') => {
    const actor: Actor = { type: 'user', id: as.user, scopes: SCOPES };
    return executor.execute(name, input, { actor, channel: 'api', organizationId: as.id, now: new Date(now) });
  };
  const run = async (name: string, input: unknown = {}, as: Org = org, now?: string): Promise<Record<string, any>> => {
    const result = await attempt(name, input, as, now);
    if (result.status !== 'executed') throw new Error(`${name}: ${JSON.stringify(result)}`);
    return result.output as Record<string, any>;
  };
  const rows = async (documentId: string) => (await t.admin.query(`SELECT title FROM document_title WHERE document_id = $1`, [documentId])).rows;
  const draft = (extra: Record<string, unknown> = {}) =>
    run('invoice.draft.create', { contactId, issueDate: '2026-05-10', serviceFrom: '2026-05-02', serviceTo: '2026-05-02', lines: [{ name: 'Fotoshooting', unitPrice: 1000_00 }], ...extra });
  const search = async (words: string, command = 'invoice.list') => ((await run(command, { search: words }))['documents'] as Array<{ id: string }>).map((row) => row.id);

  beforeAll(async () => {
    t = await createTestDatabase();
    const countries = new CountryRegistry();
    countries.register(austria);
    const registry = new CommandRegistry();
    registerLedgerCommands(registry);
    registerTaxProfileCommands(registry, countries);
    registerImportCommands(registry);
    registerInvoicingCommands(registry, countries, { renderer: { render: (input) => renderIssuedInvoice(input) } });
    executor = new CommandExecutor({ registry, unitOfWork: new PgUnitOfWork(t.db, [[FILE_STORE, new InMemoryFileStore()]]) });
    const make = async (name: string): Promise<Org> => {
      const created = await createOrganization(t.db, { name, country: 'AT', baseCurrency: 'EUR', ownerEmail: `${name}@example.test`, ownerName: name });
      return { id: created.organizationId, user: created.ownerUserId };
    };
    org = await make('titles');
    other = await make('titles-other');
    await run('chart.install_template', { locale: 'de-AT', accounts: austria.chart.template('AT:standard', '2026-03-15'), systemAccounts: austria.chart.systemAccounts('AT:standard') });
    await run('tax_profile.set', { validFrom: '2026-01-01', vatScheme: 'AT:standard', vatBasis: 'cash', vatFilingFrequency: 'monthly', profitVatTreatment: 'net' });
    await run('organization_profile.set', PROFILE);
    contactId = (await run('contact.create', { name: 'Beispiel Handels GmbH', addressLine1: 'Musterstraße 12', postalCode: '1010', city: 'Wien', country: 'AT', vatId: 'ATU87654321' }))['contact'].id;
  });
  afterAll(async () => {
    await t?.drop();
  });

  it('changes after the issue without a guard error, and the search finds it, without accents, beside untitled documents', async () => {
    const made = await draft({ title: 'Café Sommerfest' });
    const untitled = await draft();
    const issued = await run('invoice.issue', { id: made['id'] });
    expect(issued).toMatchObject({ title: 'Café Sommerfest', printedTitle: 'Café Sommerfest' });
    expect(await search('cafe sommer')).toEqual([made['id']]);
    await run('document.set_title', { id: made['id'], title: 'Winterfest' });
    expect((await run('invoice.get', { id: made['id'] }))['document']).toMatchObject({ title: 'Winterfest', printedTitle: 'Café Sommerfest', contentHash: issued['contentHash'] });
    expect(await search('winterfest')).toEqual([made['id']]);
    expect(await search('fotoshooting winterfest')).toEqual([made['id']]);
    expect(await search('fotoshooting')).toContain(untitled['id']);
    const estimate = await run('estimate.draft.create', { contactId, issueDate: '2026-05-10', lines: [{ name: 'Stand', unitPrice: 100_00 }], title: 'Messestand' });
    expect(await search('messestand', 'estimate.list')).toEqual([estimate['id']]);
  });

  it('goes with a discarded draft', async () => {
    const made = await draft({ title: 'Weg damit' });
    expect(await rows(made['id'])).toEqual([{ title: 'Weg damit' }]);
    await run('invoice.draft.discard', { id: made['id'] });
    expect(await rows(made['id'])).toEqual([]);
  });

  it('is written by the import only where none was ever there', async () => {
    const fresh = await draft();
    const removed = await draft({ title: 'x' });
    await run('document.set_title', { id: removed['id'], title: null });
    expect(await rows(removed['id'])).toEqual([{ title: null }]);
    const ids = [fresh['id'], removed['id']];
    expect(await run('import.titles_missing', { documentIds: ids, archivedIds: [] })).toMatchObject({ documentIds: [fresh['id']] });
    const input = { documents: ids.map((id) => ({ id, title: 'Aus dem alten System' })), archived: [] };
    expect(await run('import.set_titles', input)).toEqual({ added: 1 });
    expect(await run('import.set_titles', input)).toEqual({ added: 0 });
    expect([await rows(fresh['id']), await rows(removed['id'])]).toEqual([[{ title: 'Aus dem alten System' }], [{ title: null }]]);
  });

  it('counts as a change of a reopened invoice, and a restore keeps it', async () => {
    const issued = await run('invoice.issue', { id: (await draft())['id'] });
    const id = issued['id'] as string;
    await run('invoice.reopen', { id });
    await run('document.set_title', { id, title: 'Behalten' });
    await run('invoice.reopen.cancel', { id });
    expect((await run('invoice.get', { id }))['document']).toMatchObject({ title: 'Behalten', printedTitle: null });
    await run('invoice.reopen', { id });
    expect(await run('invoice.issue', { id }, org, '2026-07-21T09:00:00Z')).toMatchObject({ revision: 2, printedTitle: 'Behalten' });
  });

  it('keeps organizations apart', async () => {
    const made = await draft({ title: 'Nur hier' });
    expect(await attempt('document.set_title', { id: made['id'], title: 'fremd' }, other)).toMatchObject({ status: 'rejected', code: 'not_found' });
    await inOrganization(t.app, other.id, async (client) => {
      expect((await client.query(`SELECT 1 FROM document_title`)).rows).toEqual([]);
      expect((await client.query(`UPDATE document_title SET title = 'fremd' WHERE document_id = $1`, [made['id']])).rowCount).toBe(0);
    });
    await expect(
      inOrganization(t.app, other.id, (client) => client.query(`INSERT INTO document_title (organization_id, document_id, title, updated_by_actor_type, updated_by_actor_id) VALUES ($1, $2, 'x', 'user', 'u')`, [other.id, made['id']]), { type: 'user', id: other.user }),
    ).rejects.toThrow(/document_title_document/);
    expect(await rows(made['id'])).toEqual([{ title: 'Nur hier' }]);
  });
});
