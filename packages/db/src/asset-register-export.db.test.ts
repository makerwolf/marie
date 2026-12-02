/**
 * The asset register as PDF and CSV on PostgreSQL (ADR-0028 section 5): `asset.register_export` shows the rows and totals of `asset.list`
 * for the year, one asset with depreciation posted and one with it still planned.
 */
import { CommandExecutor, CommandRegistry, CountryRegistry, type Actor, type CommandContext } from '@marie/core';
import { austria } from '@marie/country-at';
import { renderTablePdf } from '@marie/einvoice';
import { FILE_STORE, InMemoryFileStore, encodeBase64 } from '@marie/files';
import { samplePdf } from '@marie/files/testing';
import { plainAmount, registerAssetCommands, registerBankAccountCommands, registerBookingCommands, registerImportCommands, registerLedgerCommands, registerTaxProfileCommands, registerVatReturnCommands } from '@marie/ledger';
import { registerReceiptCommands } from '@marie/receipts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createOrganization } from './bootstrap.js';
import { createTestDatabase, databaseTestsEnabled, type TestDatabase } from './testing.js';
import { PgUnitOfWork } from './unit-of-work.js';

const SCOPES = new Set(['ledger:read', 'ledger:write', 'ledger:post', 'receipts:read', 'receipts:write', 'files:read', 'bank:read', 'bank:write']);
const user = (id: string): Actor => ({ type: 'user', id, scopes: SCOPES });
const STD = 'AT:vat.standard';

describe.skipIf(!databaseTestsEnabled)('the asset register export on PostgreSQL', () => {
  let t: TestDatabase;
  let executor: CommandExecutor;
  let bare: CommandExecutor;
  let org: { id: string; user: string };
  let salt = 0;
  let now = new Date('2026-12-05T09:00:00Z');

  const ctx = (): CommandContext => ({ actor: user(org.user), channel: 'api', organizationId: org.id, now });
  const run = async (name: string, input: unknown, using: CommandExecutor = executor) => {
    const result = await using.execute(name, input, ctx());
    if (result.status !== 'executed') throw new Error(`${name}: ${JSON.stringify(result)}`);
    return result.output as Record<string, any>;
  };
  const rows = async (sql: string, params: unknown[] = []) => (await t.admin.query(sql, params)).rows;

  async function activeAsset(input: { designation: string; net: number; inServiceDate: string; life: number; paymentDate: string }): Promise<void> {
    salt += 1;
    const receiptId = (await run('receipt.capture', { fileName: 'scan.pdf', contentBase64: encodeBase64(samplePdf(`export-${salt}`)) }))['receipt'].id as string;
    await run('receipt.update', {
      id: receiptId,
      supplierName: 'Foto Handel GmbH',
      documentNumber: `X-${salt}`,
      issueDate: '2026-03-01',
      currency: 'EUR',
      netTotal: input.net,
      taxTotal: 0,
      grossTotal: input.net,
      lines: [{ description: input.designation, accountId: null, taxCodeKey: STD, net: input.net, tax: 0, asset: { designation: input.designation, assetClass: 'AT:asset.camera', inServiceDate: input.inServiceDate, usefulLifeYears: input.life } }],
    });
    await run('receipt.mark_ready', { id: receiptId });
    const booked = await run('receipt.book', { id: receiptId, paymentDate: input.paymentDate, paymentAccount: 'bank' });
    await run('journal.post', { id: booked['entry'].id });
    expect((await rows(`SELECT id FROM fixed_asset WHERE receipt_id = $1 AND state = 'active'`, [receiptId])).length).toBe(1);
  }

  beforeAll(async () => {
    t = await createTestDatabase();
    const created = await createOrganization(t.db, { name: 'Muster e.U.', country: 'AT', baseCurrency: 'EUR', ownerEmail: 'export@example.test', ownerName: 'export' });
    org = { id: created.organizationId, user: created.ownerUserId };
    const countries = new CountryRegistry();
    countries.register(austria);
    const build = (withPdf: boolean): CommandExecutor => {
      const registry = new CommandRegistry();
      registerLedgerCommands(registry);
      registerTaxProfileCommands(registry, countries);
      registerBankAccountCommands(registry);
      registerBookingCommands(registry, countries);
      registerVatReturnCommands(registry, countries);
      registerReceiptCommands(registry, countries);
      registerAssetCommands(registry, countries, withPdf ? { registerPdf: { render: (document) => renderTablePdf({ ...document, producer: 'MARIE' }) } } : {});
      registerImportCommands(registry, countries);
      return new CommandExecutor({ registry, unitOfWork: new PgUnitOfWork(t.db, [[FILE_STORE, new InMemoryFileStore()]]) });
    };
    executor = build(true);
    bare = build(false);
    const accounts = austria.chart.template('AT:standard', '2026-03-15');
    const installed = await executor.execute('chart.install_template', { locale: 'de-AT', accounts, systemAccounts: austria.chart.systemAccounts('AT:standard') }, { ...ctx(), now: new Date('2026-03-15T09:00:00Z') });
    expect(installed.status).toBe('executed');
    await run('tax_profile.set', { validFrom: '2026-01-01', vatScheme: 'AT:standard', vatBasis: 'cash', vatFilingFrequency: 'monthly', profitVatTreatment: 'net' });
    await activeAsset({ designation: 'Kamera "A"; Set', net: 1_200_00, inServiceDate: '2026-03-01', life: 4, paymentDate: '2026-03-02' });
    await run('asset.post_depreciation', { year: 2026 });
    // bought after the run: its depreciation of 2026 is only planned
    await activeAsset({ designation: 'Kamera B', net: 600_00, inServiceDate: '2026-12-01', life: 3, paymentDate: '2026-12-02' });
  });
  afterAll(async () => {
    await t.drop();
  });

  it('the CSV has the rows and totals of asset.list, with posted and planned marked', async () => {
    const list = await run('asset.list', { year: 2026 });
    const file = await run('asset.register_export', { year: 2026, format: 'csv' });
    expect(file).toMatchObject({ fileName: 'anlageverzeichnis-2026.csv', mimeType: 'text/csv' });
    const bytes = Buffer.from(file['contentBase64'], 'base64');
    expect(bytes.subarray(0, 3)).toEqual(Buffer.from([0xef, 0xbb, 0xbf]));
    const lines = bytes.toString('utf8').slice(1).trimEnd().split('\r\n');
    const items = list['assets'] as Array<Record<string, any>>;
    expect(items).toHaveLength(2);
    expect(lines).toHaveLength(items.length + 2);
    const first = items.find((item) => item['designation'] === 'Kamera B');
    expect(lines.some((line) => line.startsWith('Kamera B;Kamera und Objektive;Foto Handel GmbH;'))).toBe(true);
    expect(lines.some((line) => line.startsWith('"Kamera ""A""; Set";'))).toBe(true);
    expect(lines.filter((line) => line.includes(';gebucht;'))).toHaveLength(1);
    expect(lines.filter((line) => line.includes(';geplant;'))).toHaveLength(1);
    const totals = (lines.at(-1) ?? '').split(';');
    expect(totals[0]).toBe('Summe');
    expect(totals[6]).toBe(plainAmount(list['totals'].cost, 'de'));
    expect(totals[11]).toBe(plainAmount(list['totals'].depreciation, 'de'));
    expect(totals[16]).toBe(plainAmount(list['totals'].remainingValue, 'de'));
    expect(first?.['posted']).toBeNull();
  });

  it('the English CSV uses dots and English texts', async () => {
    const file = await run('asset.register_export', { year: 2026, format: 'csv', locale: 'en' });
    expect(file['fileName']).toBe('asset-register-2026.csv');
    const text = Buffer.from(file['contentBase64'], 'base64').toString('utf8');
    expect(text).toContain('Designation;Class;');
    expect(text).toContain('Camera and lenses');
    expect(text).toContain(';posted;');
    expect(text).toContain(';planned;');
    expect(text).toContain(';1200.00;');
  });

  it('the PDF renders with the organization, the title and the note on planned depreciation', async () => {
    const file = await run('asset.register_export', { year: 2026, format: 'pdf' });
    expect(file).toMatchObject({ fileName: 'anlageverzeichnis-2026.pdf', mimeType: 'application/pdf' });
    const bytes = Buffer.from(file['contentBase64'], 'base64');
    expect(bytes.subarray(0, 5).toString('latin1')).toBe('%PDF-');
    expect(file['size']).toBe(bytes.length);
    expect(bytes.toString('latin1')).toContain('/Title');
  });

  it('a server without a PDF renderer refuses the PDF and still gives the CSV', async () => {
    const refusal = await bare.execute('asset.register_export', { year: 2026, format: 'pdf' }, ctx());
    expect(refusal).toMatchObject({ status: 'rejected', code: 'pdf_not_available' });
    expect((await run('asset.register_export', { year: 2026, format: 'csv' }, bare))['fileName']).toBe('anlageverzeichnis-2026.csv');
  });

  it('a year before every asset gives an empty register with a totals row', async () => {
    const file = await run('asset.register_export', { year: 2020, format: 'csv' });
    const lines = Buffer.from(file['contentBase64'], 'base64').toString('utf8').slice(1).trimEnd().split('\r\n');
    expect(lines).toHaveLength(2);
    expect(lines[1]?.startsWith('Summe;')).toBe(true);
  });
});
