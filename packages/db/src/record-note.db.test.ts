/**
 * The notes on records on PostgreSQL (migrations 0122 and 0123, ADR-0075): on a posted entry in a closed year, the journal search with paging, two writers at once, a discarded
 * draft and tenant isolation. Needs MARIE_TEST_DATABASE_URL (pnpm test:db); skipped otherwise. The data is invented.
 */
import { registerBankStatementCommands } from '@marie/bank';
import { CommandExecutor, CommandRegistry, CountryRegistry, type Actor, type CommandContext } from '@marie/core';
import { austria } from '@marie/country-at';
import { renderIssuedInvoice } from '@marie/einvoice';
import { FILE_STORE, InMemoryFileStore, encodeBase64 } from '@marie/files';
import { samplePdf } from '@marie/files/testing';
import { registerInvoicingCommands } from '@marie/invoicing';
import { registerBankAccountCommands, registerImportCommands, registerLedgerCommands, registerTaxProfileCommands } from '@marie/ledger';
import { registerReceiptCommands } from '@marie/receipts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createOrganization } from './bootstrap.js';
import { createTestDatabase, databaseTestsEnabled, inOrganization, type TestDatabase } from './testing.js';
import { PgUnitOfWork } from './unit-of-work.js';

const SCOPES = new Set(['ledger:read', 'ledger:write', 'ledger:post', 'receipts:read', 'receipts:write', 'bank:read', 'bank:write', 'files:read', 'import:write', 'contacts:read', 'contacts:write', 'invoices:read', 'invoices:write', 'invoices:issue', 'estimates:read', 'estimates:write', 'estimates:issue']);
type Org = { id: string; user: string };

describe.skipIf(!databaseTestsEnabled)('notes on records on PostgreSQL', () => {
  let t: TestDatabase;
  let executor: CommandExecutor;
  const orgs = {} as Record<'main' | 'other', Org>;
  let accountIds: [string, string];

  const ctx = (org: Org): CommandContext => ({ actor: { type: 'user', id: org.user, scopes: SCOPES } as Actor, channel: 'api', organizationId: org.id, now: new Date('2026-07-25T09:00:00Z') });
  const attempt = (name: string, input: unknown, org: Org = orgs.main) => executor.execute(name, input, ctx(org));
  const run = async (name: string, input: unknown = {}, org: Org = orgs.main) => {
    const result = await attempt(name, input, org);
    if (result.status !== 'executed') throw new Error(`${name}: ${JSON.stringify(result)}`);
    return result.output as Record<string, any>;
  };
  const rows = async (sql: string, params: unknown[] = []) => (await t.admin.query(sql, params)).rows;
  const entry = async (description: string, extra: Record<string, unknown> = {}, amount = 10_00, date = '2026-07-10') =>
    (
      await run('journal.draft.create', {
        entryDate: date,
        description,
        lines: [
          { accountId: accountIds[0], amount, currency: 'EUR', ...extra },
          { accountId: accountIds[1], amount: -amount, currency: 'EUR' },
        ],
      })
    )['id'] as string;
  const capture = async (name: string) => (await run('receipt.capture', { fileName: `${name}.pdf`, contentBase64: encodeBase64(samplePdf(name)), readLater: true }))['receipt'].id as string;

  beforeAll(async () => {
    t = await createTestDatabase();
    const countries = new CountryRegistry();
    countries.register(austria);
    const registry = new CommandRegistry();
    registerLedgerCommands(registry);
    registerTaxProfileCommands(registry, countries);
    registerImportCommands(registry, countries);
    registerBankAccountCommands(registry);
    registerBankStatementCommands(registry, countries);
    registerReceiptCommands(registry, countries);
    registerInvoicingCommands(registry, countries, { renderer: { render: (input) => renderIssuedInvoice(input) } });
    expect(registry.problems()).toEqual([]);
    executor = new CommandExecutor({ registry, unitOfWork: new PgUnitOfWork(t.db, [[FILE_STORE, new InMemoryFileStore()]]) });
    for (const key of ['main', 'other'] as const) {
      const created = await createOrganization(t.db, { name: key, country: 'AT', baseCurrency: 'EUR', ownerEmail: `notes-${key}@example.test`, ownerName: key });
      orgs[key] = { id: created.organizationId, user: created.ownerUserId };
    }
    await run('chart.install_template', { locale: 'de-AT', accounts: austria.chart.template('AT:standard', '2026-03-15'), systemAccounts: austria.chart.systemAccounts('AT:standard') });
    await run('tax_profile.set', { validFrom: '2026-01-01', vatScheme: 'AT:standard', vatBasis: 'cash', vatFilingFrequency: 'monthly', profitVatTreatment: 'net' });
    const accounts = await rows(`SELECT id FROM account WHERE organization_id = $1 ORDER BY key LIMIT 2`, [orgs.main.id]);
    accountIds = [accounts[0]!.id, accounts[1]!.id];
  });
  afterAll(async () => {
    await t?.drop();
  });

  it('changes on a posted entry in a closed year without a guard error and without the text in the audit log', async () => {
    const id = await entry('Altjahr', {}, 10_00, '2024-03-01');
    await run('journal.post', { id });
    await run('fiscal_year.close', { year: 2024, imported: true });
    expect(await run('journal.set_note', { id, note: 'geheim 1', expectedVersion: 0 })).toMatchObject({ noteVersion: 1 });
    expect(await run('journal.set_note', { id, note: null, expectedVersion: 1 })).toEqual({ id, note: null, noteVersion: 2 });
    expect(await run('journal.set_note', { id, note: 'neu', expectedVersion: 2 })).toMatchObject({ noteVersion: 3 });
    expect(await run('journal.get', { id })).toMatchObject({ note: { text: 'neu' }, noteVersion: 3 });
    expect(JSON.stringify(await rows(`SELECT * FROM audit_event WHERE organization_id = $1 AND command = 'journal.set_note'`, [orgs.main.id]))).not.toContain('geheim');
  });

  it('lets only one of two writers at once win, for a first note and for a change', async () => {
    const id = await capture('race');
    for (const version of [0, 1]) {
      const results = await Promise.all([1, 2].map((n) => attempt('receipt.set_note', { id, note: `v${version}-${n}`, expectedVersion: version })));
      expect(results.map((result) => result.status).sort()).toEqual(['executed', 'rejected']);
      expect(results.find((result) => result.status === 'rejected')).toMatchObject({ code: 'note_changed' });
    }
    expect(await run('receipt.get', { id })).toMatchObject({ noteVersion: 2 });
  });

  it('searches the journal over description, number, note, receipt note and amount, with paging', async () => {
    const receiptId = await capture('journal-search');
    await run('receipt.set_note', { id: receiptId, note: 'Straßenfest Gerüst', expectedVersion: 0 });
    const ids = [await entry('Zelt', { receiptId }, 48_90), await entry('Bier'), await entry('Zelt Aufbau')];
    await run('journal.set_note', { id: ids[1], note: 'für das STRASSENFEST', expectedVersion: 0 });
    const page = async (input: Record<string, unknown>) => (await run('journal.list', input))['entries'] as Array<Record<string, any>>;
    const found = async (text: string) => (await page({ text })).map((row) => row['id']);
    expect(await found('strassenfest')).toEqual([ids[0], ids[1]]);
    expect(await found('gerust 48,90')).toEqual([ids[0]]);
    expect(await found('zelt aufbau')).toEqual([ids[2]]);
    expect(await found('100%')).toEqual([]);
    for (const sort of [undefined, 'description'] as const) {
      const first = await page({ text: 'strassenfest', limit: 1, sort });
      const second = await page({ text: 'strassenfest', limit: 1, sort, afterId: first[0]!['id'] });
      expect([...first, ...second].map((row) => row['id']).sort()).toEqual([ids[0], ids[1]].sort());
    }
    const all = await page({ text: 'strassenfest' });
    expect(all.map((row) => [row['hasReceiptNote'], row['noteVersion']])).toEqual([[true, 0], [false, 1]]);
    expect((await run('receipt.list', { search: 'gerust' }))['receipts']).toHaveLength(1);
  });

  it('goes with a discarded draft and a discarded statement', async () => {
    const id = await entry('Entwurf');
    await run('journal.set_note', { id, note: 'x', expectedVersion: 0 });
    await run('journal.draft.discard', { id });
    expect(await rows(`SELECT 1 FROM record_note WHERE journal_entry_id = $1`, [id])).toEqual([]);

    const bankAccountId = (await run('bank_account.create', { name: 'Girokonto', iban: null, startDate: '2026-01-01' }))['bankAccount'].id;
    const csv = 'Datum;Betrag;Text\n10.07.2026;-12,00;Kabel\n';
    const uploaded = await run('bank_statement.upload', { fileName: 's.csv', contentBase64: encodeBase64(new TextEncoder().encode(csv)), bankAccountId });
    const statementId = uploaded['statement'].id;
    await run('bank_statement.import', { id: statementId, csvMapping: { separator: ';', encoding: 'utf-8', headerRows: 1, dateFormat: 'DD.MM.YYYY', decimal: ',', columns: { bookingDate: 0, amount: 1, remittance: [2] } } });
    const [transaction] = (await run('bank_transaction.list', {}))['transactions'];
    await run('bank_transaction.set_note', { id: transaction.id, note: 'Verlängerung', expectedVersion: 0 });
    expect((await run('bank_transaction.list', { text: 'verlanger' }))['transactions']).toMatchObject([{ id: transaction.id, noteVersion: 1 }]);
    await run('bank_statement.discard', { id: statementId });
    expect(await rows(`SELECT 1 FROM record_note WHERE bank_transaction_id = $1`, [transaction.id])).toEqual([]);
  });

  it('is on invoices and archived invoices, is found, marks the entries that carry them and goes with a discarded draft', async () => {
    await run('organization_profile.set', { legalName: 'Muster e.U.', addressLine1: 'Beispielgasse 1', postalCode: '5020', city: 'Salzburg', country: 'AT', vatId: 'ATU12345678', iban: 'AT611904300234573201', defaultPaymentDays: 14 });
    const contactId = (await run('contact.create', { name: 'Beispiel Handels GmbH', addressLine1: 'Musterstraße 12', postalCode: '1010', city: 'Wien', country: 'AT', vatId: 'ATU87654321' }))['contact'].id;
    const draft = async () => (await run('invoice.draft.create', { contactId, issueDate: '2026-07-10', serviceFrom: '2026-07-02', serviceTo: '2026-07-02', lines: [{ name: 'Fotoshooting', unitPrice: 1000_00 }] }))['id'] as string;

    const gone = await draft();
    await run('invoice.set_note', { id: gone, note: 'x', expectedVersion: 0 });
    await run('invoice.draft.discard', { id: gone });
    expect(await rows(`SELECT 1 FROM record_note WHERE document_id = $1`, [gone])).toEqual([]);
    const estimate = (await run('estimate.draft.create', { contactId, issueDate: '2026-07-10', lines: [{ name: 'Stand', unitPrice: 100_00 }] }))['id'];
    expect(await attempt('invoice.set_note', { id: estimate, note: 'x', expectedVersion: 0 })).toMatchObject({ status: 'rejected', code: 'not_found' });

    const id = await draft();
    await run('invoice.set_note', { id, note: 'Gerüstbau geheim', expectedVersion: 0 });
    await run('invoice.issue', { id });
    expect((await run('invoice.get', { id }))['document']).toMatchObject({ note: { text: 'Gerüstbau geheim' }, noteVersion: 1 });
    expect((await run('invoice.list', { search: 'gerustbau' }))['documents']).toMatchObject([{ id, noteVersion: 1 }]);
    expect((await run('invoice.history', { id }))['events'].map((event: Record<string, unknown>) => event['command'])).not.toContain('invoice.set_note');
    expect(JSON.stringify(await rows(`SELECT * FROM audit_event WHERE organization_id = $1`, [orgs.main.id]))).not.toContain('Gerüstbau');

    const paid = (await run('invoice.record_payment', { id, paymentDate: '2026-07-12', amount: 1200_00, account: 'bank' }))['entry'].id;
    const old = await entry('Altzahlung', {}, 120_00);
    await run('journal.post', { id: old });
    const archivedId = (
      await run('archived_invoice.import', {
        sourceSystem: 'sevdesk', sourceId: '7', number: 'ALT-7', sourceType: 'RE', contactId: null, customerName: 'Altkunde', buyerAddress: null, issueDate: '2024-03-01', serviceFrom: null, serviceTo: null,
        dueDate: null, currency: 'EUR', netTotal: 100_00, taxTotal: 20_00, grossTotal: 120_00, headerText: null, footerText: null, lines: [], entryIds: [old], relatesTo: '2024-03-01',
      })
    )['id'];
    await run('archived_invoice.set_note', { id: archivedId, note: 'Kellerkiste', expectedVersion: 0 });
    expect(await run('archived_invoice.get', { id: archivedId })).toMatchObject({ invoice: { note: { text: 'Kellerkiste' } } });
    expect((await run('archived_invoice.list', { search: 'kellerkiste' }))['invoices']).toMatchObject([{ id: archivedId, noteVersion: 1 }]);

    const listed = async (input: Record<string, unknown>) => (await run('journal.list', input))['entries'] as Array<Record<string, any>>;
    expect((await listed({ text: 'gerustbau' })).map((row) => row['id'])).toEqual([paid]);
    expect((await listed({ text: 'kellerkiste' })).map((row) => row['id'])).toEqual([old]);
    expect((await listed({ ids: [paid, old] })).map((row) => row['hasInvoiceNote'])).toEqual([true, true]);
    expect(await attempt('invoice.set_note', { id, note: 'fremd', expectedVersion: 1 }, orgs.other)).toMatchObject({ status: 'rejected', code: 'not_found' });
    expect(await attempt('archived_invoice.set_note', { id: archivedId, note: 'fremd', expectedVersion: 1 }, orgs.other)).toMatchObject({ status: 'rejected', code: 'not_found' });
  });

  it('is on estimates, is found by their search and goes with a discarded draft', async () => {
    const contactId = (await run('contact.create', { name: 'Muster Messebau GmbH', addressLine1: 'Musterstraße 3', postalCode: '4020', city: 'Linz', country: 'AT' }))['contact'].id;
    const draft = async () => (await run('estimate.draft.create', { contactId, issueDate: '2026-07-10', lines: [{ name: 'Stand', unitPrice: 100_00 }] }))['id'] as string;

    const gone = await draft();
    await run('estimate.set_note', { id: gone, note: 'x', expectedVersion: 0 });
    await run('estimate.draft.discard', { id: gone });
    expect(await rows(`SELECT 1 FROM record_note WHERE document_id = $1`, [gone])).toEqual([]);

    const id = await draft();
    await run('estimate.set_note', { id, note: 'Hallenplan geheim', expectedVersion: 0 });
    await run('estimate.issue', { id });
    expect((await run('estimate.get', { id }))['document']).toMatchObject({ status: 'issued', note: { text: 'Hallenplan geheim' }, noteVersion: 1 });
    expect((await run('estimate.list', { search: 'hallenplan' }))['documents']).toMatchObject([{ id, noteVersion: 1 }]);
    expect(JSON.stringify(await rows(`SELECT * FROM audit_event WHERE organization_id = $1`, [orgs.main.id]))).not.toContain('Hallenplan');
    expect(await attempt('estimate.set_note', { id, note: 'fremd', expectedVersion: 1 }, orgs.other)).toMatchObject({ status: 'rejected', code: 'not_found' });
  });

  it('keeps organizations apart', async () => {
    const id = await entry('Nur hier');
    await run('journal.set_note', { id, note: 'hier', expectedVersion: 0 });
    expect(await attempt('journal.set_note', { id, note: 'fremd', expectedVersion: 1 }, orgs.other)).toMatchObject({ status: 'rejected', code: 'not_found' });
    await inOrganization(t.app, orgs.other.id, async (client) => {
      expect((await client.query(`SELECT 1 FROM record_note`)).rows).toEqual([]);
      expect((await client.query(`UPDATE record_note SET body = 'fremd'`)).rowCount).toBe(0);
    });
    await expect(
      inOrganization(t.app, orgs.other.id, (client) => client.query(`INSERT INTO record_note (organization_id, journal_entry_id, body, version) VALUES ($1, $2, 'x', 1)`, [orgs.other.id, id]), { type: 'user', id: orgs.other.user }),
    ).rejects.toThrow(/record_note_journal_entry/);
    expect(await rows(`SELECT body FROM record_note WHERE journal_entry_id = $1`, [id])).toEqual([{ body: 'hier' }]);
  });
});
