/**
 * Slice 3 of ADR-0044 on PostgreSQL (migration 0070): a document for a receipt that has none (`receipt.attach_file`), a captured receipt that takes
 * a period of a series (`receipt_series.assign_receipt`) with the guards of the database behind it, and the hints.
 */
import { CommandExecutor, CommandRegistry, CountryRegistry, type Actor, type CommandContext } from '@marie/core';
import { austria } from '@marie/country-at';
import { FILE_STORE, InMemoryFileStore, encodeBase64 } from '@marie/files';
import { samplePdf } from '@marie/files/testing';
import { registerImportCommands, registerLedgerCommands, registerTaxProfileCommands } from '@marie/ledger';
import { registerReceiptCommands } from '@marie/receipts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createOrganization } from './bootstrap.js';
import { createTestDatabase, databaseTestsEnabled, inOrganization, type TestDatabase } from './testing.js';
import { PgUnitOfWork } from './unit-of-work.js';

const SCOPES = new Set(['ledger:read', 'ledger:write', 'receipts:read', 'receipts:write', 'import:write', 'files:read']);
const line = { description: 'Miete Büro', accountId: null, taxCodeKey: null, net: 50000, tax: 10000 };
const pdf = (text: string) => ({ fileName: `${text}.pdf`, contentBase64: encodeBase64(samplePdf(text)) });

type Org = { id: string; user: string };

describe.skipIf(!databaseTestsEnabled)('documents and periods for the receipts of a series on PostgreSQL', () => {
  let t: TestDatabase;
  let executor: CommandExecutor;
  let org: Org;
  let now = '2026-12-08T10:00:00Z';

  const ctx = (who: Org, actor?: Actor): CommandContext => ({ actor: actor ?? { type: 'user', id: who.user, scopes: SCOPES }, channel: 'api', organizationId: who.id, now: new Date(now) });
  const run = async (name: string, input: unknown, who: Org = org) => {
    const result = await executor.execute(name, input, ctx(who));
    if (result.status !== 'executed') throw new Error(`${name}: ${JSON.stringify(result)}`);
    return result.output as Record<string, any>;
  };
  const refused = async (name: string, input: unknown) => {
    const result = await executor.execute(name, input, ctx(org));
    if (result.status !== 'rejected') throw new Error(`${name} was not rejected: ${JSON.stringify(result)}`);
    return result;
  };
  const rows = async (sql: string, params: unknown[] = []) => (await t.admin.query(sql, params)).rows;
  const raw = async (sql: string, params: unknown[]) => inOrganization(t.app, org.id, (client) => client.query(sql, params), { type: 'user', id: org.user });
  let counter = 0;
  const make = (extra: Record<string, unknown> = {}) => {
    counter += 1;
    return run('receipt_series.create', { name: `Miete ${counter}`, kind: 'per_period', intervalMonths: 1, firstPeriod: '2026-10-15', template: { currency: 'EUR', dueDays: 7, supplierName: 'Hausverwaltung GmbH', paymentHints: { iban: 'AT611904300234573201' }, lines: [line] }, ...extra });
  };
  const capture = async (text: string) => (await run('receipt.capture', pdf(text)))['receipt'].id as string;
  const versionOf = async (seriesId: string) => ((await run('receipt_series.get', { id: seriesId }))['versions'][0] as { id: string }).id;

  beforeAll(async () => {
    t = await createTestDatabase();
    const first = await createOrganization(t.db, { name: 'docs-a', country: 'AT', baseCurrency: 'EUR', ownerEmail: 'docs-a@example.test', ownerName: 'a' });
    org = { id: first.organizationId, user: first.ownerUserId };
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

  it('attaches the first document to a receipt of a series, keeps it for one receipt, and writes the audit log without the bytes', async () => {
    const seriesId = (await make())['id'] as string;
    const made = (await run('receipt_series.create_receipt', { seriesId, period: '2026-10-15' }))['receipt'];
    const attached = await run('receipt.attach_file', { receiptId: made.id, file: pdf('attach-one') });
    expect(attached).toMatchObject({ id: made.id, status: 'needs_review', files: [{ originalName: 'attach-one.pdf', mimeType: 'application/pdf' }] });
    expect(await rows(`SELECT rf.position, f.retain_until > now() AS kept FROM receipt_file rf JOIN file f ON f.id = rf.file_id WHERE rf.receipt_id = $1`, [made.id])).toEqual([{ position: 1, kept: true }]);
    // a second file is a further page at the end (ADR-0065)
    await run('receipt.attach_file', { receiptId: made.id, file: pdf('attach-two') });
    expect((await rows(`SELECT rf.position, rf.role FROM receipt_file rf WHERE rf.receipt_id = $1 ORDER BY rf.position`, [made.id]))).toEqual([{ position: 1, role: 'page' }, { position: 2, role: 'page' }]);
    const second = (await run('receipt_series.create_receipt', { seriesId, period: '2026-11-15' }))['receipt'];
    expect(await refused('receipt.attach_file', { receiptId: second.id, file: pdf('attach-one') })).toMatchObject({ code: 'duplicate_file' });
    await run('receipt.reject', { id: second.id, reason: 'made in error' });
    expect(await refused('receipt.attach_file', { receiptId: second.id, file: pdf('attach-three') })).toMatchObject({ code: 'wrong_status' });
    const event = (await rows(`SELECT entry FROM audit_event WHERE command = 'receipt.attach_file' AND organization_id = $1 ORDER BY seq LIMIT 1`, [org.id]))[0];
    expect(JSON.stringify(event.entry)).toContain('sha256');
    expect(JSON.stringify(event.entry)).not.toContain(encodeBase64(samplePdf('attach-one')).slice(0, 60));
  });

  it('lets a captured receipt take the period of an empty receipt in one transaction, and the job sees the period as taken', async () => {
    const seriesId = (await make())['id'] as string;
    const empty = (await run('receipt_series.create_receipt', { seriesId, period: '2026-11-15' }))['receipt'];
    const captured = await capture('assign-one');
    const result = await run('receipt_series.assign_receipt', { seriesId, period: '2026-11-15', receiptId: captured });
    expect(result).toMatchObject({ replacedReceiptId: empty.id, copiedLines: true, receipt: { id: captured, status: 'needs_review', series: { id: seriesId }, grossTotal: 60000, supplierName: 'Hausverwaltung GmbH', paymentHints: { iban: 'AT611904300234573201' } } });
    expect(await rows(`SELECT id, status, rejected_reason, series_period::text AS period FROM receipt WHERE series_id = $1 AND series_period IS NOT NULL ORDER BY status`, [seriesId])).toEqual(
      expect.arrayContaining([
        { id: captured, status: 'needs_review', rejected_reason: null, period: '2026-11-15' },
        { id: empty.id, status: 'rejected', rejected_reason: 'replaced by an uploaded document', period: '2026-11-15' },
      ]),
    );
    // the job's path: the period has a receipt, nothing is made, and the one that stands is the captured one
    expect(await run('receipt_series.create_receipt', { seriesId, period: '2026-11-15' })).toMatchObject({ created: false, receipt: { id: captured } });
    const detail = await run('receipt_series.get', { id: seriesId });
    expect(detail['periods'].find((entry: { period: string }) => entry.period === '2026-11-15')).toMatchObject({ state: 'receipt', receipt: { id: captured, status: 'needs_review', hasFile: true, replaceable: false } });
    expect(detail['receiptCount']).toBe(2);
    expect(detail['versions'][0].receiptCount).toBe(2);
    // the audit log names the command with the replaced receipt
    expect(await rows(`SELECT count(*)::int AS n FROM audit_event WHERE command = 'receipt_series.assign_receipt' AND organization_id = $1`, [org.id])).toEqual([{ n: 1 }]);
    // the rejected one cannot come back while the captured one holds the period
    expect(await refused('receipt.reopen', { id: empty.id })).toMatchObject({ code: 'period_taken' });
    // and a period that has a document is taken for a second captured receipt
    expect(await refused('receipt_series.assign_receipt', { seriesId, period: '2026-11-15', receiptId: await capture('assign-two') })).toMatchObject({ code: 'period_taken' });
  });

  it('refuses a receipt that cannot take a period, and a period that cannot be taken, with nothing left behind', async () => {
    const seriesId = (await make())['id'] as string;
    const other = (await make())['id'] as string;
    const captured = await capture('refuse-one');
    // the empty receipt of a period that has its document is not replaced; the captured receipt stays as it was
    const withDocument = (await run('receipt_series.create_receipt', { seriesId, period: '2026-10-15' }))['receipt'];
    await run('receipt.attach_file', { receiptId: withDocument.id, file: pdf('has-document') });
    expect(await refused('receipt_series.assign_receipt', { seriesId, period: '2026-10-15', receiptId: captured })).toMatchObject({ code: 'period_taken' });
    expect(await refused('receipt_series.assign_receipt', { seriesId, period: '2026-10-16', receiptId: captured })).toMatchObject({ code: 'period_not_on_grid' });
    expect(await refused('receipt_series.assign_receipt', { seriesId, period: '2027-01-15', receiptId: captured })).toMatchObject({ code: 'period_in_future' });
    expect(await rows(`SELECT series_id FROM receipt WHERE id = $1`, [captured])).toEqual([{ series_id: null }]);
    // a receipt that has no file: the one a series made
    const noFile = (await run('receipt_series.create_receipt', { seriesId, period: '2026-11-15' }))['receipt'];
    expect(await refused('receipt_series.assign_receipt', { seriesId: other, period: '2026-11-15', receiptId: noFile.id })).toMatchObject({ code: 'invalid_input' });
    // rejected receipts, and one that belongs to a series already
    const rejected = await capture('refuse-rejected');
    await run('receipt.reject', { id: rejected, reason: 'wrong' });
    expect(await refused('receipt_series.assign_receipt', { seriesId, period: '2026-12-15', receiptId: rejected })).toMatchObject({ code: 'wrong_status' });
    await run('receipt_series.assign_receipt', { seriesId: other, period: '2026-12-15', receiptId: captured });
    expect(await refused('receipt_series.assign_receipt', { seriesId, period: '2026-12-15', receiptId: captured })).toMatchObject({ code: 'invalid_input' });
    // a period whose only receipt is rejected is free
    const free = (await run('receipt_series.create_receipt', { seriesId: other, period: '2026-11-15' }))['receipt'];
    await run('receipt.reject', { id: free.id, reason: 'made in error' });
    expect(await run('receipt_series.assign_receipt', { seriesId: other, period: '2026-11-15', receiptId: await capture('refuse-free') })).toMatchObject({ replacedReceiptId: null });
  });

  it('is guarded in the database: the period is set once, together with the series, on a receipt with a file that can still change', async () => {
    const seriesId = (await make())['id'] as string;
    const otherSeries = (await make())['id'] as string;
    const version = await versionOf(seriesId);
    const otherVersion = await versionOf(otherSeries);
    const captured = await capture('guard-one');
    const take = (id: string, series: string, period: string | null, versionId: string | null) =>
      raw(`UPDATE receipt SET series_id = $2, series_period = $3, series_version_id = $4 WHERE id = $1`, [id, series, period, versionId]);
    // a period without its version, or the version of another series, is refused
    await expect(raw(`UPDATE receipt SET series_id = $2, series_period = '2026-10-15' WHERE id = $1`, [captured, seriesId])).rejects.toThrow(/receipt_series_period_pair|receipt_frozen/);
    await expect(take(captured, seriesId, '2026-10-15', otherVersion)).rejects.toThrow(/another series/);
    // nothing else changes along with it
    await expect(raw(`UPDATE receipt SET series_id = $2, series_period = '2026-10-15', series_version_id = $3, supplier_name = 'X' WHERE id = $1`, [captured, seriesId, version])).rejects.toThrow(/changes nothing else/);
    // a receipt without a file, a rejected, an imported receipt
    const noFile = (await run('receipt_series.create_receipt', { seriesId: otherSeries, period: '2026-10-15' }))['receipt'].id as string;
    await expect(raw(`INSERT INTO receipt (organization_id) VALUES ($1)`, [org.id])).resolves.toBeDefined();
    const bare = (await rows(`SELECT id FROM receipt WHERE organization_id = $1 AND series_id IS NULL AND NOT EXISTS (SELECT FROM receipt_file f WHERE f.receipt_id = receipt.id) ORDER BY id DESC LIMIT 1`, [org.id]))[0].id as string;
    await expect(take(bare, seriesId, '2026-10-15', version)).rejects.toThrow(/with a file/);
    await run('receipt.reject', { id: captured, reason: 'wrong' });
    await expect(take(captured, seriesId, '2026-10-15', version)).rejects.toThrow(/not booked, rejected or imported/);
    await run('receipt.reopen', { id: captured });
    // the allowed step, once
    await take(captured, seriesId, '2026-10-15', version);
    expect(await rows(`SELECT series_id, series_period::text AS period, series_version_id FROM receipt WHERE id = $1`, [captured])).toEqual([{ series_id: seriesId, period: '2026-10-15', series_version_id: version }]);
    // never changed or cleared afterwards
    await expect(take(captured, seriesId, '2026-11-15', version)).rejects.toThrow(/never changes/);
    await expect(take(captured, seriesId, null, null)).rejects.toThrow(/receipt_series_period_pair|receipt_frozen/);
    await expect(raw(`UPDATE receipt SET series_id = NULL, series_period = NULL, series_version_id = NULL WHERE id = $1`, [captured])).rejects.toThrow(/receipt_frozen/);
    // a receipt that a series made has a period already: it takes no other
    await expect(take(noFile, seriesId, '2026-11-15', version)).rejects.toThrow(/receipt_frozen/);
  });

  it('keeps one receipt per period for those that are not rejected', async () => {
    const seriesId = (await make())['id'] as string;
    const version = await versionOf(seriesId);
    const first = (await run('receipt_series.create_receipt', { seriesId, period: '2026-10-15' }))['receipt'].id as string;
    const insert = () => raw(`INSERT INTO receipt (organization_id, origin, series_id, series_period, series_version_id) VALUES ($1, 'series', $2, '2026-10-15', $3)`, [org.id, seriesId, version]);
    await expect(insert()).rejects.toThrow(/receipt_one_per_series_period/);
    await run('receipt.reject', { id: first, reason: 'made in error' });
    await insert(); // the rejected one no longer holds the period
    await expect(insert()).rejects.toThrow(/receipt_one_per_series_period/);
    await expect(raw(`UPDATE receipt SET status = 'needs_review', rejected_reason = NULL WHERE id = $1`, [first])).rejects.toThrow(/receipt_one_per_series_period/);
    expect(await refused('receipt.reopen', { id: first })).toMatchObject({ code: 'period_taken' });
  });

  it('answers the hints: overdue after 7 days, waiting for a document, stalled after three overdue receipts', async () => {
    const seriesId = (await make({ firstPeriod: '2027-01-15', name: 'Hinweise' }))['id'] as string;
    now = '2027-01-15T08:00:00Z';
    for (const period of ['2027-01-15']) await run('receipt_series.create_receipt', { seriesId, period });
    now = '2027-02-15T08:00:00Z';
    await run('receipt_series.create_receipt', { seriesId, period: '2027-02-15' });
    now = '2027-03-15T08:00:00Z';
    await run('receipt_series.create_receipt', { seriesId, period: '2027-03-15' });
    const mine = (list: { items: Array<{ seriesId: string }> }) => list.items.filter((item) => item.seriesId === seriesId);
    now = '2027-03-23T08:00:00Z'; // the March receipt is due on 22 March: 1 day back
    let hints = await run('receipt_series.hints', {});
    expect(mine(hints['overdue'])).toHaveLength(2);
    expect(mine(hints['stalled'])).toHaveLength(0);
    expect(mine(hints['waitingForDocument'])).toHaveLength(3);
    now = '2027-03-30T08:00:00Z'; // 8 days back
    hints = await run('receipt_series.hints', {});
    expect(mine(hints['overdue'])).toHaveLength(3);
    expect(mine(hints['stalled'])).toMatchObject([{ period: '2027-03-15', seriesName: 'Hinweise' }]);
    now = '2026-12-08T10:00:00Z';
  });
});
