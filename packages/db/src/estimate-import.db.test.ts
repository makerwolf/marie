/**
 * Estimates issued in another system, on PostgreSQL (migration 0057; docs/spikes/0017-import-sevdesk-notes.md, "Estimates"): `estimate.import_issued` makes an
 * ISSUED estimate of origin `import` with the number of the other system and the original PDF, in the status the other system had; the tax codes are checked on
 * the date the caller gives (the old estimate lies before the range of the country module); the number is unique among the estimates and MARIE's own sequence
 * refuses to give it out; afterwards only the status changes, as for any estimate.
 */
import { CommandExecutor, CommandRegistry, CountryRegistry, type Actor } from '@marie/core';
import { austria } from '@marie/country-at';
import { renderIssuedInvoice } from '@marie/einvoice';
import { FILE_STORE, InMemoryFileStore } from '@marie/files';
import { registerInvoicingCommands } from '@marie/invoicing';
import { registerBookingCommands, registerImportCommands, registerLedgerCommands, registerTaxProfileCommands, registerVatReturnCommands } from '@marie/ledger';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createOrganization } from './bootstrap.js';
import { createTestDatabase, databaseTestsEnabled, inOrganization, type TestDatabase } from './testing.js';
import { PgUnitOfWork } from './unit-of-work.js';

const SCOPES = new Set(['ledger:read', 'ledger:write', 'ledger:post', 'filings:write', 'contacts:read', 'contacts:write', 'invoices:read', 'invoices:write', 'invoices:issue', 'estimates:read', 'estimates:write', 'estimates:issue', 'files:read', 'audit:read', 'import:write']);
const PROFILE = { legalName: 'Muster Fotografie e.U.', addressLine1: 'Beispielgasse 1', postalCode: '5020', city: 'Salzburg', country: 'AT', vatId: 'ATU12345678', taxNumber: '91 123/4567', email: 'office@muster.example', iban: 'AT611904300234573201', bic: 'BKAUATWW', defaultPaymentDays: 14 };

const pdf = (marker: string): Uint8Array => new TextEncoder().encode(`%PDF-1.4\n% original of ${marker}\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n`);
const base64 = (bytes: Uint8Array): string => Buffer.from(bytes).toString('base64');

describe.skipIf(!databaseTestsEnabled)('estimates issued in another system on PostgreSQL', () => {
  let t: TestDatabase;
  let executor: CommandExecutor;
  let org: { id: string; user: string };
  let customer: string;
  let incomeId: string;

  const actor = (): Actor => ({ type: 'user', id: org.user, scopes: SCOPES });
  const ctx = () => ({ actor: actor(), channel: 'api' as const, organizationId: org.id, now: new Date('2026-07-20T09:00:00Z') });
  const run = async (name: string, input: unknown) => {
    const result = await executor.execute(name, input, ctx());
    if (result.status !== 'executed') throw new Error(`${name}: ${JSON.stringify(result)}`);
    return result.output as Record<string, any>;
  };
  const refused = async (name: string, input: unknown) => {
    const result = await executor.execute(name, input, ctx());
    if (result.status !== 'rejected') throw new Error(`${name} was not rejected: ${JSON.stringify(result)}`);
    return result;
  };
  const rows = async (sql: string, params: unknown[] = []) => (await t.admin.query(sql, params)).rows;
  const asApp = <T>(work: (c: import('pg').PoolClient) => Promise<T>) => inOrganization(t.app, org.id, work, { type: 'user', id: org.user });

  let nextSource = 1;
  const importInput = (number: string, extra: Record<string, unknown> = {}) => ({
    sourceSystem: 'sevdesk',
    sourceKind: 'estimate',
    sourceId: `order-${nextSource++}`,
    number,
    contactId: customer,
    buyerAddress: 'Beispiel Handels GmbH\nMusterstraße 12\n1010 Wien',
    issueDate: '2019-04-02',
    currency: 'EUR',
    headerText: 'Gerne bieten wir Ihnen an:',
    footerText: null,
    status: 'issued',
    lines: [{ description: 'Fotoshooting', quantityMilli: 1000, unit: 'piece', unitPrice: 100_00, discountBp: null, discountAmount: null, accountId: incomeId, taxCodeKey: 'AT:vat.standard', rateBp: 2000, net: 100_00, tax: 20_00 }],
    totals: { net: 100_00, tax: 20_00, gross: 120_00 },
    rateDate: '2026-07-01',
    pdfBase64: base64(pdf(number)),
    ...extra,
  });

  beforeAll(async () => {
    t = await createTestDatabase();
    const created = await createOrganization(t.db, { name: 'imported estimates', country: 'AT', baseCurrency: 'EUR', ownerEmail: 'imported-estimates@example.test', ownerName: 'imported estimates' });
    org = { id: created.organizationId, user: created.ownerUserId };
    const countries = new CountryRegistry();
    countries.register(austria);
    const registry = new CommandRegistry();
    registerLedgerCommands(registry);
    registerTaxProfileCommands(registry, countries);
    registerBookingCommands(registry, countries);
    registerVatReturnCommands(registry, countries);
    registerImportCommands(registry);
    registerInvoicingCommands(registry, countries, { renderer: { render: (input) => renderIssuedInvoice(input) } });
    executor = new CommandExecutor({ registry, unitOfWork: new PgUnitOfWork(t.db, [[FILE_STORE, new InMemoryFileStore()]]) });
    await run('chart.install_template', { locale: 'de-AT', accounts: austria.chart.template('AT:standard', '2026-03-15'), systemAccounts: austria.chart.systemAccounts('AT:standard') });
    await run('tax_profile.set', { validFrom: '2026-01-01', vatScheme: 'AT:standard', vatBasis: 'cash', vatFilingFrequency: 'monthly', profitVatTreatment: 'net' });
    await run('organization_profile.set', PROFILE);
    customer = (await run('contact.create', { name: 'Beispiel Handels GmbH', addressLine1: 'Musterstraße 12', postalCode: '1010', city: 'Wien', country: 'AT', vatId: 'ATU87654321' }))['contact'].id;
    incomeId = ((await run('account.list', { activeOnly: true }))['accounts'] as Array<{ id: string; templateKey: string | null }>).find((account) => account.templateKey === 'AT:ea.revenue_services')?.id as string;
  });
  afterAll(async () => {
    await t.drop();
  });

  it('makes an issued estimate with the old number, the original bytes and the origin; no snapshot, no sequence, no validity, a revision for the file', async () => {
    const made = await run('estimate.import_issued', importInput('AN-2019-0007'));
    expect(made).toMatchObject({ created: true, number: 'AN-2019-0007', status: 'issued', fileStored: true, fileShared: false, retentionBasis: 'record_date' });
    const row = (await rows(`SELECT * FROM document WHERE id = $1`, [made['id']]))[0];
    expect(row).toMatchObject({
      origin: 'import',
      type: 'estimate',
      status: 'issued',
      number: 'AN-2019-0007',
      number_sequence_id: null,
      sequence_value: null,
      organization_snapshot: null,
      contact_snapshot: null,
      tax_profile_snapshot: null,
      valid_until: null,
      due_date: null,
      buyer_address: 'Beispiel Handels GmbH\nMusterstraße 12\n1010 Wien',
      contact_id: customer,
      gross_total: 12000,
    });
    expect((await rows(`SELECT count(*)::int AS n FROM document_revision WHERE document_id = $1`, [made['id']]))[0].n).toBe(1);
    expect((await rows(`SELECT source_kind, source_id, target_type FROM external_reference WHERE target_id = $1`, [made['id']]))[0]).toMatchObject({ source_kind: 'estimate', target_type: 'document' });
    const got = await run('estimate.get', { id: made['id'] });
    expect(got['document']).toMatchObject({ number: 'AN-2019-0007', status: 'issued', origin: 'import', validUntil: null, expired: false });
    expect(got['document'].pdfFileId).not.toBeNull();
    expect((await run('estimate.find_by_number', { numbers: ['AN-2019-0007', 'AN-1'] }))['found']).toMatchObject([{ number: 'AN-2019-0007', origin: 'import', reference: { sourceKind: 'estimate' } }]);
  });

  it('comes in as accepted or declined when the other system had it so; estimate.mark switches it afterwards', async () => {
    const accepted = await run('estimate.import_issued', importInput('AN-2019-0008', { status: 'accepted' }));
    expect(accepted['status']).toBe('accepted');
    const declined = await run('estimate.import_issued', importInput('AN-2019-0009', { status: 'declined' }));
    expect(declined['status']).toBe('declined');
    expect((await run('estimate.mark', { id: declined['id'], status: 'issued' }))['status']).toBe('issued');
    expect((await rows(`SELECT status FROM document WHERE id = $1`, [accepted['id']]))[0].status).toBe('accepted');
  });

  it('is idempotent per source record: the second call changes nothing', async () => {
    const input = importInput('AN-2019-0010');
    const first = await run('estimate.import_issued', input);
    const before = (await rows(`SELECT count(*)::int AS n FROM document WHERE type = 'estimate'`))[0].n;
    const second = await run('estimate.import_issued', input);
    expect(second).toMatchObject({ created: false, id: first['id'], number: 'AN-2019-0010' });
    expect((await rows(`SELECT count(*)::int AS n FROM document WHERE type = 'estimate'`))[0].n).toBe(before);
  });

  it('refuses a number that another estimate has (number_conflict), and keeps nothing of the refused one', async () => {
    const before = (await rows(`SELECT count(*)::int AS n FROM document`))[0].n;
    const result = await refused('estimate.import_issued', importInput('AN-2019-0007'));
    expect(result.code).toBe('number_conflict');
    expect((await rows(`SELECT count(*)::int AS n FROM document`))[0].n).toBe(before);
  });

  it('checks the tax codes on the date the caller gives, not on the date of the estimate', async () => {
    // the estimate is dated 2019, before what the country module knows: without a rate date it cannot be checked
    expect((await refused('estimate.import_issued', importInput('AN-2019-0011', { rateDate: undefined }))).code).toBe('outside_knowledge');
    expect((await refused('estimate.import_issued', importInput('AN-2019-0012', { lines: [{ ...importInput('x').lines[0], taxCodeKey: 'AT:no.such.code' }] }))).code).toBe('tax_code_not_allowed');
    expect((await refused('estimate.import_issued', importInput('AN-2019-0013', { totals: { net: 100_00, tax: 20_00, gross: 121_00 } }))).code).toBe('validation_failed');
  });

  it('is frozen as an estimate is: only the status changes', async () => {
    const made = await run('estimate.import_issued', importInput('AN-2019-0014'));
    await expect(asApp((c) => c.query(`UPDATE document SET number = 'AN-X' WHERE id = $1`, [made['id']]))).rejects.toThrow(/frozen/);
    await expect(asApp((c) => c.query(`UPDATE document SET header_text = 'changed' WHERE id = $1`, [made['id']]))).rejects.toThrow(/frozen/);
    await expect(asApp((c) => c.query(`DELETE FROM document WHERE id = $1`, [made['id']]))).rejects.toThrow(/never deleted|kept/);
  });

  it('the number is unique among estimates in the database, and MARIE’s own sequence does not give it out again', async () => {
    await run('estimate.import_issued', importInput('AN-2026-0001', { issueDate: '2026-03-02' }));
    await expect(
      t.admin.query(`UPDATE document SET number = 'AN-2026-0001' WHERE type = 'estimate' AND number = 'AN-2019-0014'`),
    ).rejects.toThrow(/document_estimate_number_unique|duplicate key|frozen/);
    await run('number_sequence.set', { scope: 'estimate', pattern: 'AN-{YYYY}-{seq:4}', reset: 'yearly', nextValue: 1 });
    const draft = await run('estimate.draft.create', { contactId: customer, issueDate: '2026-07-10', lines: [{ description: 'Fotoshooting', unitPrice: 100_00 }] });
    expect((await refused('estimate.issue', { id: draft['id'] })).code).toBe('number_conflict');
    await run('number_sequence.set', { scope: 'estimate', pattern: 'AN-{YYYY}-{seq:4}', reset: 'yearly', nextValue: 2 });
    expect((await run('estimate.issue', { id: draft['id'] }))['number']).toBe('AN-2026-0002');
  });

  it('comes in without a contact (the printed address is kept) and without a file', async () => {
    const made = await run('estimate.import_issued', importInput('AN-2019-0015', { contactId: null, pdfBase64: undefined }));
    expect(made).toMatchObject({ created: true, fileStored: false });
    const got = (await run('estimate.get', { id: made['id'] }))['document'];
    expect(got).toMatchObject({ contactId: null, pdfFileId: null, buyerAddress: 'Beispiel Handels GmbH\nMusterstraße 12\n1010 Wien' });
    expect((await rows(`SELECT count(*)::int AS n FROM document_revision WHERE document_id = $1`, [made['id']]))[0].n).toBe(0);
  });
});
