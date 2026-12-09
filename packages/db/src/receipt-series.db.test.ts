/**
 * Receipt series on PostgreSQL (migration 0068; docs/spikes/0017-import-sevdesk-notes.md, "Recurring vouchers"): `receipt_series.import` makes the template with its
 * file and its external reference in one transaction and answers the existing one the second time; `receipt_series.import_link` sets the series of a receipt of an
 * import, also of a frozen one, once; `receipt.get`/`receipt.list` name the series; the document of the series is read through the file access log. The guard
 * of the receipt lets this one column change on an imported receipt and nothing else.
 */
import { CommandExecutor, CommandRegistry, CountryRegistry, type Actor, type CommandContext } from '@marie/core';
import { austria } from '@marie/country-at';
import { FILE_STORE, InMemoryFileStore, encodeBase64 } from '@marie/files';
import { samplePdf } from '@marie/files/testing';
import { registerImportCommands, registerLedgerCommands, registerTaxProfileCommands } from '@marie/ledger';
import { registerReceiptCommands } from '@marie/receipts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createOrganization } from './bootstrap.js';
import { listReceiptSeriesSchedule } from './receipt-series-schedule.js';
import { createTestDatabase, databaseTestsEnabled, inOrganization, type TestDatabase } from './testing.js';
import { PgUnitOfWork } from './unit-of-work.js';

const SCOPES = new Set(['ledger:read', 'ledger:write', 'receipts:read', 'receipts:write', 'import:write', 'files:read', 'file_access:read', 'audit:read']);
const user = (id: string): Actor => ({ type: 'user', id, scopes: SCOPES });
const MISSING = '00000000-0000-7000-8000-0000000000aa';

describe.skipIf(!databaseTestsEnabled)('receipt series on PostgreSQL', () => {
  let t: TestDatabase;
  let executor: CommandExecutor;
  let org: { id: string; user: string };
  let next = 1;

  const ctx = (): CommandContext => ({ actor: user(org.user), channel: 'api', organizationId: org.id, now: new Date('2026-07-25T09:00:00Z') });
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

  const seriesInput = (sourceId: string, extra: Record<string, unknown> = {}) => ({
    runId: undefined,
    sourceSystem: 'sevdesk',
    sourceKind: 'receipt_series',
    sourceId,
    name: 'Papier GmbH – Vertrag',
    supplierName: 'Papier GmbH',
    description: 'Vertrag 4711',
    intervalMonths: 1,
    startDate: '2024-01-15',
    endDate: null,
    relatesTo: '2025-03-01',
    ...extra,
  });
  const importReceipt = async (extra: Record<string, unknown> = {}, open = false) =>
    (
      await run(open ? 'receipt.import_open' : 'receipt.import', {
        sourceSystem: 'sevdesk',
        sourceKind: 'voucher',
        sourceId: `voucher-${next++}`,
        kind: 'invoice',
        supplierName: 'Papier GmbH',
        supplierVatId: null,
        documentNumber: null,
        issueDate: '2025-03-01',
        dueDate: null,
        currency: 'EUR',
        netTotal: 10000,
        taxTotal: 2000,
        grossTotal: 12000,
        paymentHints: {},
        lines: [{ description: 'Papier', accountId: null, net: 10000, tax: 2000, ...(open ? {} : { rateBp: 2000 }) }],
        relatesTo: '2025-03-01',
        ...extra,
      })
    )['id'] as string;

  beforeAll(async () => {
    t = await createTestDatabase();
    const created = await createOrganization(t.db, { name: 'series', country: 'AT', baseCurrency: 'EUR', ownerEmail: 'series@example.test', ownerName: 'series' });
    org = { id: created.organizationId, user: created.ownerUserId };
    const countries = new CountryRegistry();
    countries.register(austria);
    const registry = new CommandRegistry();
    registerLedgerCommands(registry);
    registerTaxProfileCommands(registry, countries);
    registerImportCommands(registry);
    registerReceiptCommands(registry, countries);
    expect(registry.problems()).toEqual([]);
    executor = new CommandExecutor({ registry, unitOfWork: new PgUnitOfWork(t.db, [[FILE_STORE, new InMemoryFileStore()]]) });
  });
  afterAll(async () => {
    await t.drop();
  });

  it('makes a series with its file and its reference in one transaction, and answers the same series the second time', async () => {
    const file = { fileName: 'vertrag.pdf', contentBase64: encodeBase64(samplePdf('series-contract')) };
    const made = await run('receipt_series.import', seriesInput('rv-1', { file }));
    expect(made).toMatchObject({ created: true, fileStored: true, fileShared: false, retentionBasis: 'record_date' });
    expect(await rows(`SELECT target_type, source_kind FROM external_reference WHERE target_id = $1`, [made['id']])).toEqual([{ target_type: 'receipt_series', source_kind: 'receipt_series' }]);
    expect(await rows(`SELECT interval_months, start_date, end_date, origin FROM receipt_series WHERE id = $1`, [made['id']])).toMatchObject([{ interval_months: 1, start_date: '2024-01-15', end_date: null, origin: 'import' }]);
    const again = await run('receipt_series.import', seriesInput('rv-1', { file }));
    expect(again).toMatchObject({ id: made['id'], created: false, fileStored: false });
    expect(await rows(`SELECT count(*)::int AS n FROM receipt_series WHERE organization_id = $1`, [org.id])).toEqual([{ n: 1 }]);
    // the same bytes are not stored twice: the series that comes second has no file
    const shared = await run('receipt_series.import', seriesInput('rv-2', { file }));
    expect(shared).toMatchObject({ created: true, fileStored: false, fileShared: true });
    // a bad end date is refused
    await refused('receipt_series.import', seriesInput('rv-3', { endDate: '2023-01-01' }));
    expect(await rows(`SELECT 1 FROM external_reference WHERE source_id = 'rv-3'`)).toEqual([]);
  });

  it('lists and gets series with their receipts, and reads the document through the file access log', async () => {
    const file = { fileName: 'vertrag.pdf', contentBase64: encodeBase64(samplePdf('series-read')) };
    const seriesId = (await run('receipt_series.import', seriesInput('rv-10', { file })))['id'] as string;
    const second = await importReceipt({ issueDate: '2025-04-01' });
    const first = await importReceipt({ issueDate: '2025-03-01' });
    const unlinked = await importReceipt();
    await run('receipt_series.import_link', { seriesId, receiptId: second });
    await run('receipt_series.import_link', { seriesId, receiptId: first });
    const detail = await run('receipt_series.get', { id: seriesId });
    expect(detail).toMatchObject({ id: seriesId, name: 'Papier GmbH – Vertrag', intervalMonths: 1, receiptCount: 2, file: { mimeType: 'application/pdf' } });
    expect((detail['receipts'] as Array<{ id: string }>).map((receipt) => receipt.id)).toEqual([first, second]);
    expect(detail['receipts'][0]).toEqual({ id: first, issueDate: '2025-03-01', grossTotal: 12000, currency: 'EUR', status: 'imported', hasFile: false, seriesPeriod: null });
    const listed = (await run('receipt_series.list', { limit: 50 }))['series'] as Array<{ id: string; receiptCount: number }>;
    expect(listed.find((entry) => entry.id === seriesId)?.receiptCount).toBe(2);
    expect((await run('receipt.get', { id: first }))['series']).toEqual({ id: seriesId, name: 'Papier GmbH – Vertrag' });
    const inList = (await run('receipt.list', { limit: 100 }))['receipts'] as Array<{ id: string; series: unknown }>;
    expect(inList.find((receipt) => receipt.id === first)?.series).toEqual({ id: seriesId, name: 'Papier GmbH – Vertrag' });
    expect(inList.find((receipt) => receipt.id === unlinked)?.series).toBeNull();
    await refused('receipt_series.get', { id: MISSING });

    const read = await run('receipt_series.get_file', { seriesId });
    expect(Buffer.from(read['contentBase64'], 'base64').equals(Buffer.from(samplePdf('series-read')))).toBe(true);
    expect(await rows(`SELECT kind, receipt_id, receipt_series_id, file_id FROM file_access_log WHERE receipt_series_id = $1`, [seriesId])).toEqual([{ kind: 'download', receipt_id: null, receipt_series_id: seriesId, file_id: read['fileId'] }]);
    const log = (await run('file_access.list', { subject: 'receipt_series' }))['entries'] as Array<Record<string, any>>;
    expect(log).toHaveLength(1);
    expect(log[0]).toMatchObject({ receiptSeriesId: seriesId, receiptId: null, receiptLabel: 'Papier GmbH – Vertrag' });
    // a series without a file has none to give
    const bare = (await run('receipt_series.import', seriesInput('rv-11')))['id'] as string;
    await refused('receipt_series.get_file', { seriesId: bare });
  });

  it('links a frozen receipt and an ordinary one once; a second call changes nothing, another series is refused', async () => {
    const one = (await run('receipt_series.import', seriesInput('rv-20')))['id'] as string;
    const two = (await run('receipt_series.import', seriesInput('rv-21')))['id'] as string;
    const frozen = await importReceipt();
    const ordinary = await importReceipt({}, true);
    expect((await run('receipt.get', { id: frozen }))['status']).toBe('imported');
    expect((await run('receipt.get', { id: ordinary }))['status']).toBe('needs_review');
    expect(await run('receipt_series.import_link', { seriesId: one, receiptId: frozen })).toEqual({ seriesId: one, receiptId: frozen, created: true });
    expect(await run('receipt_series.import_link', { seriesId: one, receiptId: ordinary })).toMatchObject({ created: true });
    expect(await run('receipt_series.import_link', { seriesId: one, receiptId: frozen })).toMatchObject({ created: false });
    await refused('receipt_series.import_link', { seriesId: two, receiptId: frozen });
    await refused('receipt_series.import_link', { seriesId: MISSING, receiptId: frozen });
    await refused('receipt_series.import_link', { seriesId: one, receiptId: MISSING });
    expect((await run('receipt.get', { id: frozen }))['series']).toMatchObject({ id: one });
    // the frozen receipt took nothing else: its header and status are as imported
    expect(await rows(`SELECT status, supplier_name, gross_total FROM receipt WHERE id = $1`, [frozen])).toEqual([{ status: 'imported', supplier_name: 'Papier GmbH', gross_total: 12000 }]);
    // an ordinary receipt of the series is still edited like any receipt
    await run('receipt.update', { id: ordinary, supplierName: 'Papier AG' });
    expect((await run('receipt.get', { id: ordinary }))['supplierName']).toBe('Papier AG');
  });

  it('keeps the series of a receipt for good, and a captured receipt that joins it once (the guard of the database)', async () => {
    const one = (await run('receipt_series.import', seriesInput('rv-30')))['id'] as string;
    const two = (await run('receipt_series.import', seriesInput('rv-31')))['id'] as string;
    const frozen = await importReceipt();
    const captured = (await run('receipt.capture', { fileName: 'scan.pdf', contentBase64: encodeBase64(samplePdf('series-captured')) }))['receipt'].id as string;
    await run('receipt_series.import_link', { seriesId: one, receiptId: frozen });
    await refused('receipt_series.import_link', { seriesId: one, receiptId: captured });
    const raw = async (sql: string, params: unknown[]) => inOrganization(t.app, org.id, (client) => client.query(sql, params), { type: 'user', id: org.user });
    await expect(raw(`UPDATE receipt SET series_id = $2 WHERE id = $1`, [frozen, two])).rejects.toThrow(/receipt_frozen/);
    await expect(raw(`UPDATE receipt SET series_id = NULL WHERE id = $1`, [frozen])).rejects.toThrow(/receipt_frozen/);
    // any receipt joins a series once (since 0069); the import command still takes receipts of an import only
    await raw(`UPDATE receipt SET series_id = $2 WHERE id = $1`, [captured, one]);
    await expect(raw(`UPDATE receipt SET series_id = $2 WHERE id = $1`, [captured, two])).rejects.toThrow(/receipt_frozen/);
    // joining a series changes nothing else, not even in the same statement
    const loose = await importReceipt();
    await expect(raw(`UPDATE receipt SET series_id = $2, supplier_name = 'x' WHERE id = $1`, [loose, one])).rejects.toThrow(/receipt_frozen/);
    // a series changes in a few fields only (0069) and is never deleted
    await expect(raw(`UPDATE receipt_series SET interval_months = 2 WHERE id = $1`, [one])).rejects.toThrow(/receipt_kept|permission denied/);
    await expect(raw(`DELETE FROM receipt_series WHERE id = $1`, [one])).rejects.toThrow(/receipt_kept|permission denied/);
  });

  it('brings a series in running with its kind, first period and first template version in one transaction, and completes only a bare series', async () => {
    const office = (await run('account.create', { key: 'import_series_office', name: 'Office', kind: 'expense' }))['id'] as string;
    const income = (await run('account.create', { key: 'import_series_sales', name: 'Sales', kind: 'income' }))['id'] as string;
    const template = { supplierName: 'Papier GmbH', supplierVatId: 'ATU12345678', currency: 'EUR', paymentHints: { iban: 'AT611904300234573201' }, dueDays: 0, lines: [{ description: 'Miete', accountId: office, taxCodeKey: 'AT:vat.standard', net: 50000, tax: 10000 }] };
    const running = { kind: 'standing', firstPeriod: '2026-02-15', template };

    // the three come together
    await refused('receipt_series.import', seriesInput('rv-r0', { kind: 'standing' }));
    await refused('receipt_series.import', seriesInput('rv-r0', { firstPeriod: '2026-02-15', template }));
    // a category that is no expense account, and a first period after the end: refused, nothing is written
    await refused('receipt_series.import', seriesInput('rv-r0', { ...running, template: { ...template, lines: [{ ...template.lines[0], accountId: income }] } }));
    await refused('receipt_series.import', seriesInput('rv-r0', { ...running, endDate: '2026-01-31' }));
    expect(await rows(`SELECT 1 FROM external_reference WHERE source_id = 'rv-r0'`)).toEqual([]);

    const made = await run('receipt_series.import', seriesInput('rv-r1', running));
    expect(made).toMatchObject({ created: true, templateSet: true });
    const detail = await run('receipt_series.get', { id: made['id'] });
    expect(detail).toMatchObject({ kind: 'standing', firstPeriod: '2026-02-15', origin: 'import', running: true });
    expect(detail['versions']).toHaveLength(1);
    expect(detail['versions'][0]).toMatchObject({ validFrom: '2026-02-15', supplierName: 'Papier GmbH', supplierVatId: 'ATU12345678', currency: 'EUR', dueDays: 0, paymentHints: { iban: 'AT611904300234573201' } });
    expect(detail['versions'][0].lines).toMatchObject([{ description: 'Miete', accountId: office, taxCodeKey: 'AT:vat.standard', net: 50000, tax: 10000 }]);

    // a second call changes nothing, whatever it carries
    const again = await run('receipt_series.import', seriesInput('rv-r1', { ...running, kind: 'per_period', firstPeriod: '2026-03-15', template: { ...template, supplierName: 'Andere' } }));
    expect(again).toMatchObject({ id: made['id'], created: false, templateSet: false });
    expect(await run('receipt_series.get', { id: made['id'] })).toMatchObject({ kind: 'standing', firstPeriod: '2026-02-15', versions: [{ supplierName: 'Papier GmbH' }] });

    // a bare series of an earlier run is completed by a call that carries all three, once
    const bare = (await run('receipt_series.import', seriesInput('rv-r2')))['id'] as string;
    expect(await run('receipt_series.import', seriesInput('rv-r2', running))).toMatchObject({ id: bare, created: false, templateSet: true });
    expect(await run('receipt_series.get', { id: bare })).toMatchObject({ kind: 'standing', firstPeriod: '2026-02-15', versions: [{ validFrom: '2026-02-15' }] });
    expect(await run('receipt_series.import', seriesInput('rv-r2', { ...running, firstPeriod: '2026-05-15' }))).toMatchObject({ created: false, templateSet: false });
    expect((await run('receipt_series.get', { id: bare }))['firstPeriod']).toBe('2026-02-15');

    // a series that has a version but no kind (a person set the template) is not touched either
    const half = (await run('receipt_series.import', seriesInput('rv-r3')))['id'] as string;
    await run('receipt_series.set_template', { seriesId: half, validFrom: '2026-01-01', currency: 'EUR', lines: [{ description: 'Eigen', accountId: null, taxCodeKey: null, net: 1, tax: 0 }] });
    expect(await run('receipt_series.import', seriesInput('rv-r3', running))).toMatchObject({ created: false, templateSet: false });
    expect(await run('receipt_series.get', { id: half })).toMatchObject({ kind: null, versions: [{ lines: [{ description: 'Eigen' }] }] });
  });

  it('lets the job list a series that an import brought in running', async () => {
    const seriesId = (await rows(`SELECT target_id FROM external_reference WHERE source_id = 'rv-r1'`))[0].target_id as string;
    expect((await listReceiptSeriesSchedule(t.db)).map((entry) => entry.seriesId)).toContain(seriesId);
  });
});
