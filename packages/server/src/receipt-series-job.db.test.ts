/**
 * The job that makes the receipts of recurring bills, on PostgreSQL (ADR-0044, migration 0069): the real list function across two organizations,
 * the real commands under row-level security, a fake clock. Two runs make nothing twice, a run after days off catches up, and two runs at the same
 * time (two servers) end with one receipt per period. Needs MARIE_TEST_DATABASE_URL (pnpm test:db).
 */
import { CommandExecutor, CommandRegistry, CountryRegistry, type Actor } from '@marie/core';
import { austria } from '@marie/country-at';
import { PgUnitOfWork, createOrganization, listReceiptSeriesSchedule } from '@marie/db';
import { createTestDatabase, databaseTestsEnabled, type TestDatabase } from '@marie/db/testing';
import { FILE_STORE, InMemoryFileStore, encodeBase64 } from '@marie/files';
import { samplePdf } from '@marie/files/testing';
import { registerImportCommands, registerLedgerCommands, registerTaxProfileCommands } from '@marie/ledger';
import { registerReceiptCommands } from '@marie/receipts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ReceiptSeriesJob } from './receipt-series-job.js';

const SCOPES = new Set(['ledger:read', 'ledger:write', 'receipts:read', 'receipts:write']);
const pdf = (text: string) => ({ fileName: `${text}.pdf`, contentBase64: encodeBase64(samplePdf(text)) });
const line = { description: 'Miete', accountId: null, taxCodeKey: null, net: 50000, tax: 10000 };

describe.skipIf(!databaseTestsEnabled)('the receipt series job on PostgreSQL', () => {
  let t: TestDatabase;
  let executor: CommandExecutor;
  const orgs = {} as Record<'a' | 'b', { id: string; user: string }>;
  const series = {} as Record<'a' | 'b', string>;
  const clock = { now: new Date('2026-12-08T10:00:00Z') };

  const run = async (who: 'a' | 'b', name: string, input: unknown) => {
    const actor: Actor = { type: 'user', id: orgs[who].user, scopes: SCOPES };
    const result = await executor.execute(name, input, { actor, channel: 'api', organizationId: orgs[who].id, now: clock.now });
    if (result.status !== 'executed') throw new Error(`${name}: ${JSON.stringify(result)}`);
    return result.output as Record<string, any>;
  };
  const periods = async (who: 'a' | 'b') =>
    (await t.admin.query(`SELECT series_period::text AS period FROM receipt WHERE series_id = $1 AND series_period IS NOT NULL ORDER BY series_period`, [series[who]])).rows.map((row) => row.period as string);
  const newJob = (log: string[] = []) => new ReceiptSeriesJob({ executor, list: () => listReceiptSeriesSchedule(t.db), clock: () => clock.now, log: (text) => log.push(text) });

  beforeAll(async () => {
    t = await createTestDatabase();
    for (const key of ['a', 'b'] as const) {
      const created = await createOrganization(t.db, { name: `job-${key}`, country: 'AT', baseCurrency: 'EUR', ownerEmail: `job-${key}@example.test`, ownerName: key });
      orgs[key] = { id: created.organizationId, user: created.ownerUserId };
    }
    const countries = new CountryRegistry();
    countries.register(austria);
    const registry = new CommandRegistry();
    registerLedgerCommands(registry);
    registerTaxProfileCommands(registry, countries);
    registerImportCommands(registry);
    registerReceiptCommands(registry, countries);
    executor = new CommandExecutor({ registry, unitOfWork: new PgUnitOfWork(t.db, [[FILE_STORE, new InMemoryFileStore()]]) });
    series.a = (await run('a', 'receipt_series.create', { name: 'A', kind: 'per_period', intervalMonths: 1, firstPeriod: '2026-10-15', template: { currency: 'EUR', lines: [line] } }))['id'];
    series.b = (await run('b', 'receipt_series.create', { name: 'B', kind: 'standing', intervalMonths: 3, firstPeriod: '2026-06-30', template: { currency: 'EUR', lines: [line] } }))['id'];
  });
  afterAll(async () => {
    await t.drop();
  });

  it('makes the due periods of every organization, as the system, and makes nothing twice', async () => {
    const job = newJob();
    expect(await job.tick()).toMatchObject({ series: 2, made: 4, failed: 0 });
    expect(await periods('a')).toEqual(['2026-10-15', '2026-11-15']);
    expect(await periods('b')).toEqual(['2026-06-30', '2026-09-30']);
    expect(await job.tick()).toMatchObject({ made: 0, failed: 0 });
    const events = (await t.admin.query(`SELECT organization_id, actor_type, actor_id, entry->>'channel' AS channel FROM audit_event WHERE command = 'receipt_series.create_receipt' AND actor_type = 'system'`)).rows;
    expect(events).toHaveLength(4);
    expect(events.every((event) => event.actor_id === 'receipt-series-job' && event.channel === 'job')).toBe(true);
    expect(new Set(events.map((event) => event.organization_id))).toEqual(new Set([orgs.a.id, orgs.b.id]));
  });

  it('catches up the days it was off, and two servers running at once end with one receipt per period', async () => {
    clock.now = new Date('2027-04-20T06:00:00Z');
    const [first, second] = await Promise.all([newJob().tick(), newJob().tick()]);
    // between them every period was made once; a collision is a failed run of one series, never a second receipt
    expect(first.made + second.made).toBe(7);
    expect(await periods('a')).toEqual(['2026-10-15', '2026-11-15', '2026-12-15', '2027-01-15', '2027-02-15', '2027-03-15', '2027-04-15']);
    expect(await periods('b')).toEqual(['2026-06-30', '2026-09-30', '2026-12-30', '2027-03-30']);
    expect(await newJob().tick()).toMatchObject({ made: 0, failed: 0 });
    // the end of a series ends the receipts
    await run('a', 'receipt_series.update', { id: series.a, endDate: '2027-04-30' });
    clock.now = new Date('2027-08-01T06:00:00Z');
    expect(await newJob().tick()).toMatchObject({ made: 1 });
    expect(await periods('a')).toHaveLength(7);
    expect(await periods('b')).toHaveLength(5);
  });

  it('makes nothing for a period that a captured receipt took, before or after the job made the empty one (ADR-0044 slice 3)', async () => {
    clock.now = new Date('2027-09-01T06:00:00Z');
    const seriesId = (await run('a', 'receipt_series.create', { name: 'C', kind: 'per_period', intervalMonths: 1, firstPeriod: '2027-10-15', template: { currency: 'EUR', lines: [line] } }))['id'] as string;
    const states = async () =>
      (await t.admin.query(`SELECT series_period::text AS period, status FROM receipt WHERE series_id = $1 AND series_period IS NOT NULL ORDER BY series_period, status`, [seriesId])).rows;
    // before: the upcoming period is taken by a captured receipt, so the job has nothing to make for it
    const first = (await run('a', 'receipt.capture', pdf('job-c-1')))['receipt'].id as string;
    await run('a', 'receipt_series.assign_receipt', { seriesId, period: '2027-10-15', receiptId: first });
    clock.now = new Date('2027-10-20T06:00:00Z');
    await newJob().tick();
    expect(await states()).toEqual([{ period: '2027-10-15', status: 'needs_review' }]);
    // after: the job made the empty receipt of the next period; the captured one replaces it and the job makes nothing more
    clock.now = new Date('2027-11-16T06:00:00Z');
    await newJob().tick();
    expect(await states()).toEqual([
      { period: '2027-10-15', status: 'needs_review' },
      { period: '2027-11-15', status: 'needs_review' },
    ]);
    const second = (await run('a', 'receipt.capture', pdf('job-c-2')))['receipt'].id as string;
    await run('a', 'receipt_series.assign_receipt', { seriesId, period: '2027-11-15', receiptId: second });
    expect(await newJob().tick()).toMatchObject({ failed: 0 });
    expect(await states()).toEqual([
      { period: '2027-10-15', status: 'needs_review' },
      { period: '2027-11-15', status: 'needs_review' },
      { period: '2027-11-15', status: 'rejected' },
    ]);
  });
});
