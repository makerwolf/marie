/**
 * The recapitulative statement on PostgreSQL (a throw-away database), ADR-0051 slice 5: the SQL behind `recapitulative_statement.*` for two customers and both kinds,
 * truncation to whole units, a cancellation issued in a later period (the earlier period shows the reduced sum, the later one the correction), an invoice without a VAT ID,
 * a draft, an advance invoice, and another organization that must not leak in. The same rules on in-memory stores are in recapitulative-statement.test.ts. Needs
 * MARIE_TEST_DATABASE_URL (pnpm test:db); skipped otherwise.
 */
import { CommandExecutor, type Actor, type CommandContext } from '@marie/core';
import { PgUnitOfWork, createOrganization } from '@marie/db';
import { createTestDatabase, databaseTestsEnabled, type TestDatabase } from '@marie/db/testing';
import { FILE_STORE, InMemoryFileStore } from '@marie/files';
import { austria } from '@marie/country-at';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createCommandRegistry } from './commands.js';

type Org = { id: string; user: string };

const PROFILE = { legalName: 'Muster Fotografie e.U.', addressLine1: 'Beispielgasse 1', postalCode: '5020', city: 'Salzburg', country: 'AT', vatId: 'ATU12345678', taxNumber: '91 123/4567', email: 'office@muster.example', iban: 'AT611904300234573201', bic: 'BKAUATWW', defaultPaymentDays: 14 };
const GOODS = 'AT:vat.exempt.intra_community_supply';
const LATE = ['AT:invoice.late_intra_community_invoice@issueDate', 'AT:invoice.late_eu_invoice@issueDate'];

describe.skipIf(!databaseTestsEnabled)('the recapitulative statement on PostgreSQL', () => {
  let t: TestDatabase;
  let executor: CommandExecutor;
  const { registry } = createCommandRegistry();
  const scopes = new Set(registry.list().map((command) => command.scope));
  let main: Org;
  let other: Org;
  let fr: string;
  let de: string;
  let february: string;

  const ctx = (org: Org, now = '2026-08-01T10:00:00Z'): CommandContext => ({ actor: { type: 'user', id: org.user, scopes } as Actor, channel: 'api', organizationId: org.id, now: new Date(now) });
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
  async function setupOrg(key: string): Promise<Org> {
    const created = await createOrganization(t.db, { name: key, country: 'AT', baseCurrency: 'EUR', ownerEmail: `${key}@example.test`, ownerName: key });
    const org = { id: created.organizationId, user: created.ownerUserId };
    await run(org, 'chart.install_template', { locale: 'de-AT', accounts: austria.chart.template('AT:standard', '2026-03-15'), systemAccounts: austria.chart.systemAccounts('AT:standard') });
    await run(org, 'tax_profile.set', { validFrom: '2026-01-01', vatScheme: 'AT:standard', vatBasis: 'cash', vatFilingFrequency: 'monthly', profitVatTreatment: 'net' });
    await run(org, 'organization_profile.set', PROFILE);
    return org;
  }
  const contact = async (org: Org, name: string, country: string, vatId: string | null) =>
    (await run(org, 'contact.create', { name, addressLine1: 'Straße 1', postalCode: '10000', city: 'Stadt', country, ...(vatId !== null && { vatId }) }))['contact'].id as string;
  async function draft(org: Org, contactId: string, code: string | null, unitPrice: number, supply: string, issue = supply, extra: Record<string, unknown> = {}) {
    return run(org, 'invoice.draft.create', {
      contactId,
      issueDate: issue,
      ...(extra['noSupplyTimeAgreed'] === true ? {} : { serviceFrom: supply, serviceTo: supply }),
      lines: [{ description: 'Leistung', quantity: '1', unit: 'piece', unitPrice, ...(code !== null && { taxCodeKey: code }) }],
      ...extra,
    });
  }
  const issued = async (org: Org, contactId: string, code: string | null, unitPrice: number, supply: string, issue = supply) =>
    run(org, 'invoice.issue', { id: (await draft(org, contactId, code, unitPrice, supply, issue))['id'], acknowledgedWarnings: LATE });

  beforeAll(async () => {
    t = await createTestDatabase();
    executor = new CommandExecutor({ registry, unitOfWork: new PgUnitOfWork(t.db, [[FILE_STORE, new InMemoryFileStore()]]) });
    main = await setupOrg('zm-main');
    other = await setupOrg('zm-other');
    fr = await contact(main, 'Client SARL', 'FR', 'FR12345678901');
    de = await contact(main, 'Beispiel Handels GmbH', 'DE', 'DE123456789');

    await issued(main, fr, GOODS, 1000_99, '2026-03-18', '2026-03-20');
    await issued(main, fr, GOODS, 20_00, '2026-03-25', '2026-05-12'); // a late invoice: April
    await issued(main, de, null, 500_50, '2026-03-10', '2026-04-02'); // a service: March
    await issued(main, de, GOODS, 99_99, '2026-03-05');
    await issued(main, de, GOODS, 100_00, '2026-03-06');
    await draft(main, fr, GOODS, 9999_00, '2026-03-21'); // a draft counts for nothing
    const cancelled = await issued(main, fr, GOODS, 400_00, '2026-03-22');
    await run(main, 'invoice.cancel', { id: cancelled['id'], issueDate: '2026-04-08' });
    february = (await issued(main, de, GOODS, 50_00, '2026-02-10'))['id'];
    await run(main, 'invoice.cancel', { id: february, issueDate: '2026-04-15' });
    // An advance invoice without an agreed time of supply counts when it is issued.
    await run(main, 'invoice.issue', { id: (await draft(main, de, null, 100_00, '2026-06-10', '2026-06-10', { kind: 'advance', noSupplyTimeAgreed: true }))['id'] });
    // The other organization has a customer with the same VAT ID and an invoice in March: it must not show up in main.
    const stranger = await contact(other, 'Fremd', 'FR', 'FR12345678901');
    await issued(other, stranger, GOODS, 7777_00, '2026-03-18');
  });
  afterAll(async () => {
    await t.drop();
  });

  it('adds up per customer VAT ID and kind in whole units, by the supply and invoice rules, without drafts and without another organization', async () => {
    const march = await run(main, 'recapitulative_statement.get', { year: 2026, kind: 'month', number: 3 });
    expect((march['rows'] as Array<Record<string, any>>).map((row) => [row['vatId'], row['kind'], row['amount'], row['exactAmount']])).toEqual([
      ['DE123456789', 'goods', 199, 199_99],
      ['DE123456789', 'service', 500, 500_50],
      ['FR12345678901', 'goods', 1000, 1000_99],
    ]);
    expect(march['problems']).toEqual([]);
    expect(march['dueDate']).toBe('2026-04-30');
    const frRow = (march['rows'] as Array<Record<string, any>>)[2] as Record<string, any>;
    expect(frRow['customerNames']).toEqual(['Client SARL']);
    expect((frRow['documents'] as Array<Record<string, any>>).map((d) => [d['net'], d['counts'], d['supplyDate']])).toEqual([[1000_99, true, '2026-03-18'], [400_00, false, '2026-03-22']]);
    const april = await run(main, 'recapitulative_statement.get', { year: 2026, kind: 'month', number: 4 });
    expect((april['rows'] as Array<Record<string, any>>).map((row) => [row['vatId'], row['kind'], row['amount']])).toEqual([['FR12345678901', 'goods', 20]]);
  });

  it('shows a cancellation in a later period as a correction of the earlier one, and notes a change after the due date', async () => {
    const april = await run(main, 'recapitulative_statement.get', { year: 2026, kind: 'month', number: 4 });
    expect((april['corrections'] as Array<Record<string, any>>).map((c) => [c['period']['number'], c['vatId'], c['kind'], c['previousAmount'], c['newAmount'], c['amount'], c['exactAmount']])).toEqual([
      [2, 'DE123456789', 'goods', 50, 0, -50, -50_00],
      [3, 'FR12345678901', 'goods', 1400, 1000, -400, -400_00],
    ]);
    expect((april['notes'] as Array<{ code: string }>).map((note) => note.code)).toEqual(['figures_for_typing', 'corrections_needed']);
    const feb = await run(main, 'recapitulative_statement.get', { year: 2026, kind: 'month', number: 2 });
    expect(feb['rows']).toEqual([]);
    expect(feb['notes']).toEqual([
      { code: 'figures_for_typing', documentIds: [] },
      { code: 'nothing_to_file', documentIds: [] },
      { code: 'changed_after_period_end', documentIds: [february] },
    ]);
  });

  it('lists the periods with their counts, counts the advance invoice in the period of its issue and writes the CSV', async () => {
    const list = await run(main, 'recapitulative_statement.periods', { year: 2026 });
    expect(list).toMatchObject({ available: true, kind: 'month', frequency: 'monthly' });
    expect((list['periods'] as Array<Record<string, any>>).map((p) => [p['number'], p['rows'], p['problems'], p['corrections']]).filter((p) => p[1] + p[2] + p[3] > 0)).toEqual([[3, 3, 0, 0], [4, 1, 0, 2], [6, 1, 0, 0]]);
    const june = await run(main, 'recapitulative_statement.get', { year: 2026, kind: 'month', number: 6 });
    expect(june['rows']).toMatchObject([{ vatId: 'DE123456789', kind: 'service', amount: 100 }]);
    expect((june['notes'] as Array<{ code: string }>).map((note) => note.code)).toContain('advance_invoice_counted_at_issue');
    const file = await run(main, 'recapitulative_statement.export', { year: 2026, kind: 'month', number: 6, locale: 'en' });
    expect(file['fileName']).toBe('zm-2026-m06.csv');
    expect(Buffer.from(file['contentBase64'], 'base64').toString('utf8')).toContain('DE123456789;service;100;');
  });

  it('reports an invoice without the customer\'s VAT ID (imported, no contact) as a problem and refuses the file', async () => {
    const incomeId = ((await run(main, 'account.list', { activeOnly: false }))['accounts'] as Array<{ id: string; templateKey: string | null }>).find((account) => account.templateKey === 'AT:ea.revenue_services')?.id as string;
    const line = { description: 'Leistung', quantityMilli: 1000, unit: 'piece', unitPrice: 300_00, discountBp: null, discountAmount: null, accountId: incomeId, taxCodeKey: 'AT:vat.out_of_scope.eu_b2b_service', rateBp: 0, net: 300_00, tax: 0 };
    const made = await run(main, 'invoice.import_issued', {
      sourceSystem: 'sevdesk', sourceKind: 'invoice', sourceId: 'zm-1', number: 'RE-ZM-1', contactId: null, buyerAddress: 'Unbekannt GmbH\nRue 1\n75001 Paris', issueDate: '2026-09-12', serviceFrom: '2026-09-12', serviceTo: '2026-09-12',
      dueDate: null, currency: 'EUR', headerText: null, footerText: null, lines: [line], totals: { net: 300_00, tax: 0, gross: 300_00 }, relatesTo: '2026-09-12',
    });
    const september = await run(main, 'recapitulative_statement.get', { year: 2026, kind: 'month', number: 9 });
    expect(september['rows']).toEqual([]);
    expect(september['problems']).toMatchObject([{ code: 'missing_vat_id', severity: 'error', documentId: made['id'], documentNumber: 'RE-ZM-1' }]);
    expect(await refused(main, 'recapitulative_statement.export', { year: 2026, kind: 'month', number: 9 })).toMatchObject({ code: 'recapitulative_statement_has_problems' });
  });

  it('keeps the other organization apart', async () => {
    const march = await run(other, 'recapitulative_statement.get', { year: 2026, kind: 'month', number: 3 });
    expect(march['rows']).toMatchObject([{ vatId: 'FR12345678901', kind: 'goods', amount: 7777, customerNames: ['Fremd'] }]);
  });
});
