/**
 * Receipt series made in MARIE on PostgreSQL (migration 0069; docs/adr/0044-recurring-receipts-made-in-marie.md, slice 1): the template with its
 * versions and documents, the receipt of a period (one per period, set at insert only), the guards of the database, the audit log, the retention
 * of the documents, and the narrow function the job of the server lists the series with.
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
const line = { description: 'Miete Büro', accountId: null, taxCodeKey: null, net: 50000, tax: 10000 };
const MISSING = '00000000-0000-7000-8000-0000000000aa';

type Org = { id: string; user: string };

describe.skipIf(!databaseTestsEnabled)('receipt series made in MARIE on PostgreSQL', () => {
  let t: TestDatabase;
  let executor: CommandExecutor;
  let org: Org;
  let other: Org;
  let now = '2026-12-08T10:00:00Z';

  const ctx = (who: Org, actor?: Actor): CommandContext => ({ actor: actor ?? user(who.user), channel: 'api', organizationId: who.id, now: new Date(now) });
  const run = async (name: string, input: unknown, who: Org = org, actor?: Actor) => {
    const result = await executor.execute(name, input, ctx(who, actor));
    if (result.status !== 'executed') throw new Error(`${name}: ${JSON.stringify(result)}`);
    return result.output as Record<string, any>;
  };
  const refused = async (name: string, input: unknown, who: Org = org) => {
    const result = await executor.execute(name, input, ctx(who));
    if (result.status !== 'rejected') throw new Error(`${name} was not rejected: ${JSON.stringify(result)}`);
    return result;
  };
  const rows = async (sql: string, params: unknown[] = []) => (await t.admin.query(sql, params)).rows;
  const raw = async (sql: string, params: unknown[], who: Org = org) => inOrganization(t.app, who.id, (client) => client.query(sql, params), { type: 'user', id: who.user });
  const make = (extra: Record<string, unknown> = {}, who: Org = org) =>
    run('receipt_series.create', { name: 'Büromiete', kind: 'per_period', intervalMonths: 1, firstPeriod: '2026-10-15', template: { currency: 'EUR', dueDays: 7, supplierName: 'Hausverwaltung GmbH', lines: [line] }, ...extra }, who);

  beforeAll(async () => {
    t = await createTestDatabase();
    const first = await createOrganization(t.db, { name: 'series-a', country: 'AT', baseCurrency: 'EUR', ownerEmail: 'series-a@example.test', ownerName: 'a' });
    const second = await createOrganization(t.db, { name: 'series-b', country: 'AT', baseCurrency: 'EUR', ownerEmail: 'series-b@example.test', ownerName: 'b' });
    org = { id: first.organizationId, user: first.ownerUserId };
    other = { id: second.organizationId, user: second.ownerUserId };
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

  it('makes a series with its first version and lists its periods; the receipt of a period is made once, with the values of its version', async () => {
    const made = await make();
    const seriesId = made['id'] as string;
    expect(made).toMatchObject({ origin: 'manual', kind: 'per_period', firstPeriod: '2026-10-15', versionCount: 1, running: true });
    await run('receipt_series.set_template', { seriesId, validFrom: '2026-11-01', currency: 'EUR', supplierName: 'Hausverwaltung GmbH', dueDays: 0, lines: [{ ...line, net: 52000, tax: 10400 }] });
    const october = await run('receipt_series.create_receipt', { seriesId, period: '2026-10-15' });
    const november = await run('receipt_series.create_receipt', { seriesId, period: '2026-11-15' });
    expect(october).toMatchObject({ created: true, receipt: { status: 'needs_review', origin: 'series', issueDate: '2026-10-15', dueDate: '2026-10-22', netTotal: 50000, taxTotal: 10000, grossTotal: 60000, supplierName: 'Hausverwaltung GmbH', files: [] } });
    expect(november).toMatchObject({ created: true, receipt: { issueDate: '2026-11-15', dueDate: '2026-11-15', netTotal: 52000, taxTotal: 10400, grossTotal: 62400 } });
    expect((await run('receipt_series.create_receipt', { seriesId, period: '2026-10-15' }))).toMatchObject({ created: false, receipt: { id: october['receipt'].id } });
    expect(await rows(`SELECT count(*)::int AS n FROM receipt WHERE series_id = $1 AND series_period IS NOT NULL`, [seriesId])).toEqual([{ n: 2 }]);
    const detail = await run('receipt_series.get', { id: seriesId });
    expect(detail['periods'].map((entry: { period: string; state: string }) => [entry.period, entry.state])).toEqual([['2026-10-15', 'receipt'], ['2026-11-15', 'receipt'], ['2026-12-15', 'upcoming']]);
    expect(detail['versions'].map((version: { validFrom: string; receiptCount: number }) => [version.validFrom, version.receiptCount])).toEqual([['2026-10-15', 1], ['2026-11-01', 1]]);
    // the receipt is an ordinary receipt of the list, named by its series
    expect((await run('receipt.get', { id: october['receipt'].id }))).toMatchObject({ origin: 'series', series: { id: seriesId, name: 'Büromiete' } });
    expect(await rows(`SELECT origin, series_period::text AS period, series_version_id IS NOT NULL AS has_version FROM receipt WHERE id = $1`, [october['receipt'].id])).toEqual([{ origin: 'series', period: '2026-10-15', has_version: true }]);
    // errors
    await refused('receipt_series.create_receipt', { seriesId, period: '2026-11-16' });
    await refused('receipt_series.create_receipt', { seriesId, period: '2026-12-15' });
    await refused('receipt_series.create_receipt', { seriesId: MISSING, period: '2026-10-15' });
  });

  it('writes the audit log for every write, with the system as the actor for the job', async () => {
    const made = await make({ name: 'Audit' });
    const seriesId = made['id'] as string;
    const system: Actor = { type: 'system', id: 'receipt-series-job', scopes: new Set(['receipts:read', 'receipts:write']) };
    const result = await executor.execute('receipt_series.create_receipt', { seriesId, period: '2026-10-15' }, { ...ctx(org, system), channel: 'job' });
    expect(result.status).toBe('executed');
    await run('receipt_series.update', { id: seriesId, name: 'Audit 2' });
    const events = await rows(`SELECT command, actor_type, actor_id, entry->>'channel' AS channel FROM audit_event WHERE organization_id = $1 AND command LIKE 'receipt_series.%' ORDER BY seq DESC LIMIT 3`, [org.id]);
    expect(events).toEqual([
      { command: 'receipt_series.update', actor_type: 'user', actor_id: org.user, channel: 'api' },
      { command: 'receipt_series.create_receipt', actor_type: 'system', actor_id: 'receipt-series-job', channel: 'job' },
      { command: 'receipt_series.create', actor_type: 'user', actor_id: org.user, channel: 'api' },
    ]);
  });

  it('keeps the document of a version for one owner, reads it through the file access log, and moves its retention forward with each receipt', async () => {
    const pdf = samplePdf('rent-contract');
    const made = await make({ name: 'Vertrag', kind: 'standing', firstPeriod: '2026-12-01', template: { validFrom: '2026-01-01', currency: 'EUR', lines: [line], file: { fileName: 'mietvertrag.pdf', contentBase64: encodeBase64(pdf) } } });
    const seriesId = made['id'] as string;
    expect(made).toMatchObject({ fileStored: true, fileShared: false });
    const version = made['versions'][0] as { id: string; file: { id: string } };
    const retention = async () => (await rows(`SELECT retain_until::text AS until FROM file WHERE id = $1`, [version.file.id]))[0].until as string;
    const first = await retention();
    now = '2027-03-10T09:00:00Z';
    await run('receipt_series.create_receipt', { seriesId, period: '2026-12-01' });
    const afterDecember = await retention();
    expect(afterDecember >= first).toBe(true);
    await run('receipt_series.create_receipt', { seriesId, period: '2027-01-01' });
    await run('receipt_series.create_receipt', { seriesId, period: '2027-03-01' });
    const later = await retention();
    expect(later > first).toBe(true);
    // a second period of the same year does not move it back
    await run('receipt_series.create_receipt', { seriesId, period: '2027-02-01' });
    expect(await retention()).toBe(later);
    now = '2026-12-08T10:00:00Z';

    const read = await run('receipt_series.get_file', { seriesId, versionId: version.id });
    expect(Buffer.from(read['contentBase64'], 'base64').equals(Buffer.from(pdf))).toBe(true);
    expect(await rows(`SELECT kind, receipt_id, receipt_series_id, file_id FROM file_access_log WHERE receipt_series_id = $1`, [seriesId])).toEqual([{ kind: 'download', receipt_id: null, receipt_series_id: seriesId, file_id: version.file.id }]);
    await refused('receipt_series.get_file', { seriesId, versionId: MISSING });
    // the same bytes a second time are not stored twice
    expect(await make({ name: 'Kopie', kind: 'standing', template: { currency: 'EUR', lines: [line], file: { fileName: 'kopie.pdf', contentBase64: encodeBase64(pdf) } } })).toMatchObject({ fileStored: false, fileShared: true });
    // a file of a version is not also a file of a receipt (the guard of the database), nor of a series
    const receiptId = (await run('receipt.capture', { fileName: 'x.pdf', contentBase64: encodeBase64(samplePdf('another')) }))['receipt'].id as string;
    await expect(raw(`INSERT INTO receipt_file (organization_id, receipt_id, file_id, position) VALUES ($1, $2, $3, 2)`, [org.id, receiptId, version.file.id])).rejects.toThrow(/receipt_kept/);
  });

  it('turns a receipt that is there into the template of a series, and the receipt joins it', async () => {
    const captured = (await run('receipt.capture', { fileName: 'rechnung.pdf', contentBase64: encodeBase64(samplePdf('rent-bill-db')) }))['receipt'].id as string;
    await run('receipt.update', { id: captured, supplierName: 'Hausverwaltung GmbH', issueDate: '2026-09-01', dueDate: '2026-09-15', currency: 'EUR', netTotal: 50000, taxTotal: 10000, grossTotal: 60000, lines: [line] });
    const made = await run('receipt_series.create', { name: 'Aus Beleg', kind: 'per_period', intervalMonths: 1, firstPeriod: '2026-10-01', fromReceiptId: captured });
    expect(made).toMatchObject({ startDate: '2026-09-01', receiptCount: 1 });
    expect(made['versions'][0]).toMatchObject({ validFrom: '2026-10-01', dueDays: 14, supplierName: 'Hausverwaltung GmbH', lines: [{ net: 50000, tax: 10000 }] });
    expect((await run('receipt.get', { id: captured }))['series']).toMatchObject({ id: made['id'] });
    expect(await rows(`SELECT series_period FROM receipt WHERE id = $1`, [captured])).toEqual([{ series_period: null }]);
  });

  it('lets name, end, kind and first period of a series change, and the last two only until a receipt of a period exists', async () => {
    const seriesId = (await make({ name: 'Wechsel' }))['id'] as string;
    await run('receipt_series.update', { id: seriesId, kind: 'standing', firstPeriod: '2026-10-20' });
    await run('receipt_series.update', { id: seriesId, kind: 'per_period', firstPeriod: '2026-10-15', endDate: '2027-12-15', name: 'Wechsel 2', description: 'Text' });
    await run('receipt_series.create_receipt', { seriesId, period: '2026-10-15' });
    expect(await refused('receipt_series.update', { id: seriesId, kind: 'standing' })).toMatchObject({ code: 'series_started' });
    expect(await refused('receipt_series.update', { id: seriesId, firstPeriod: '2026-09-15' })).toMatchObject({ code: 'series_started' });
    expect(await refused('receipt_series.update', { id: seriesId, endDate: '2026-09-30' })).toMatchObject({ code: 'invalid_input' });
    await run('receipt_series.update', { id: seriesId, endDate: '2026-12-15' });
    expect(await rows(`SELECT name, kind, first_period::text AS first_period, end_date::text AS end_date FROM receipt_series WHERE id = $1`, [seriesId])).toEqual([{ name: 'Wechsel 2', kind: 'per_period', first_period: '2026-10-15', end_date: '2026-12-15' }]);
  });

  it('gives an imported series its kind and first period; the function lists a series only with a kind, a first period and a version, for every organization', async () => {
    const imported = (await run('receipt_series.import', { sourceSystem: 'sevdesk', sourceKind: 'receipt_series', sourceId: 'rv-t1', name: 'Alt', supplierName: null, description: null, intervalMonths: 1, startDate: '2024-01-15', endDate: null, relatesTo: '2025-03-01' }))['id'] as string;
    const listed = async () => (await listReceiptSeriesSchedule(t.db)).map((entry) => entry.seriesId);
    expect(await listed()).not.toContain(imported);
    await run('receipt_series.set_template', { seriesId: imported, validFrom: '2026-01-15', currency: 'EUR', lines: [line] });
    expect(await listed()).not.toContain(imported);
    await run('receipt_series.update', { id: imported, kind: 'per_period', firstPeriod: '2026-10-15' });
    expect(await listed()).toContain(imported);
    const foreign = (await make({ name: 'Andere Firma' }, other))['id'] as string;
    const entries = await listReceiptSeriesSchedule(t.db);
    expect(entries).toContainEqual({ organizationId: org.id, seriesId: imported });
    expect(entries).toContainEqual({ organizationId: other.id, seriesId: foreign });
    expect(Object.keys(entries[0] ?? {}).sort()).toEqual(['organizationId', 'seriesId']);
    // the other organization cannot read or use the series of this one
    await refused('receipt_series.get', { id: imported }, other);
    await refused('receipt_series.create_receipt', { seriesId: imported, period: '2026-10-15' }, other);
    await refused('receipt_series.remove_template_version', { seriesId: imported, versionId: MISSING }, other);
    expect(await t.app.query(`SELECT count(*)::int AS n FROM receipt_series`)).toMatchObject({ rows: [{ n: 0 }] });
  });

  it('keeps versions, lines, periods and series as the guards say (the database refuses what the commands do not offer)', async () => {
    const made = await make({ name: 'Wächter' });
    const seriesId = made['id'] as string;
    const versionId = made['versions'][0].id as string;
    const unused = (await run('receipt_series.set_template', { seriesId, validFrom: '2026-12-01', currency: 'EUR', lines: [line] }))['versions'].find((version: { validFrom: string }) => version.validFrom === '2026-12-01').id as string;
    const receiptId = (await run('receipt_series.create_receipt', { seriesId, period: '2026-10-15' }))['receipt'].id as string;
    // a version is never changed; one that a receipt names is not deleted, its lines do not change; an unused one may go
    await expect(raw(`UPDATE receipt_series_version SET due_days = 30 WHERE id = $1`, [unused])).rejects.toThrow(/receipt_kept|permission denied/);
    await expect(raw(`DELETE FROM receipt_series_version WHERE id = $1`, [versionId])).rejects.toThrow(/receipt_kept|violates foreign key/);
    await expect(raw(`DELETE FROM receipt_series_version_line WHERE version_id = $1`, [versionId])).rejects.toThrow(/receipt_kept/);
    await expect(raw(`INSERT INTO receipt_series_version_line (organization_id, version_id, position, description, net) VALUES ($1, $2, 2, 'x', 1)`, [org.id, versionId])).rejects.toThrow(/receipt_kept/);
    await expect(raw(`UPDATE receipt_series_version_line SET net = 1 WHERE version_id = $1`, [unused])).rejects.toThrow(/receipt_kept|permission denied/);
    expect(await refused('receipt_series.remove_template_version', { seriesId, versionId })).toMatchObject({ code: 'template_in_use' });
    expect((await run('receipt_series.remove_template_version', { seriesId, versionId: unused }))['versions']).toHaveLength(1);
    // one date, one version
    expect(await refused('receipt_series.set_template', { seriesId, validFrom: '2026-10-15', currency: 'EUR', lines: [line] })).toMatchObject({ code: 'invalid_input' });
    // the period of a receipt is set at insert only, and one receipt per period
    await expect(raw(`UPDATE receipt SET series_period = '2026-11-15' WHERE id = $1`, [receiptId])).rejects.toThrow(/receipt_frozen/);
    await expect(raw(`UPDATE receipt SET series_version_id = NULL WHERE id = $1`, [receiptId])).rejects.toThrow(/receipt_frozen/);
    await expect(
      raw(`INSERT INTO receipt (organization_id, origin, series_id, series_period, series_version_id) VALUES ($1, 'series', $2, '2026-10-15', $3)`, [org.id, seriesId, versionId]),
    ).rejects.toThrow(/receipt_one_per_series_period/);
    await expect(raw(`INSERT INTO receipt (organization_id, origin, series_id) VALUES ($1, 'series', $2)`, [org.id, seriesId])).rejects.toThrow(/receipt_origin_series_period/);
    await expect(raw(`INSERT INTO receipt (organization_id, series_id, series_period) VALUES ($1, $2, '2026-11-15')`, [org.id, seriesId])).rejects.toThrow(/receipt_series_period_pair/);
    // the series changes in a few fields only, and is never deleted
    await expect(raw(`UPDATE receipt_series SET interval_months = 2 WHERE id = $1`, [seriesId])).rejects.toThrow(/permission denied|receipt_kept/);
    await expect(raw(`UPDATE receipt_series SET origin = 'import' WHERE id = $1`, [seriesId])).rejects.toThrow(/permission denied|receipt_kept/);
    await expect(raw(`UPDATE receipt_series SET kind = 'standing' WHERE id = $1`, [seriesId])).rejects.toThrow(/receipt_kept/);
    await expect(raw(`DELETE FROM receipt_series WHERE id = $1`, [seriesId])).rejects.toThrow(/permission denied|receipt_kept/);
    // a made series has a kind and a first period
    await expect(raw(`INSERT INTO receipt_series (organization_id, name, interval_months, start_date, origin) VALUES ($1, 'x', 1, '2026-01-01', 'manual')`, [org.id])).rejects.toThrow(/receipt_series_manual_has_template/);
    // the series of a receipt still never changes
    await expect(raw(`UPDATE receipt SET series_id = NULL WHERE id = $1`, [receiptId])).rejects.toThrow(/receipt_frozen/);
  });
  it('refuses a receipt whose template version belongs to another series, also at insert (0088)', async () => {
    const mine = await make({ name: 'Eigene Reihe' });
    const theirs = await make({ name: 'Fremde Reihe' });
    const seriesId = mine['id'] as string;
    const foreignVersion = theirs['versions'][0].id as string;
    await expect(
      raw(`INSERT INTO receipt (organization_id, origin, series_id, series_period, series_version_id) VALUES ($1, 'series', $2, '2026-11-15', $3)`, [org.id, seriesId, foreignVersion]),
    ).rejects.toThrow(/receipt_series_version_in_series_fk/);
    await expect(
      raw(`INSERT INTO receipt (organization_id, origin, series_id, series_period, series_version_id) VALUES ($1, 'series', $2, '2026-11-15', $3)`, [org.id, seriesId, mine['versions'][0].id]),
    ).resolves.toBeDefined();
  });
});
