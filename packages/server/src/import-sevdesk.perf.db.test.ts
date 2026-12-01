/**
 * Performance sanity of the sevdesk import: a generated export of a few thousand documents into PostgreSQL and the
 * disk store. Not part of the default run: it needs MARIE_TEST_DATABASE_URL and MARIE_PERF=1.
 *
 *   MARIE_PERF=1 MARIE_PERF_DOCUMENTS=1500 pnpm exec vitest run packages/server/src/import-sevdesk.perf.db.test.ts
 */
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createOrganization } from '@marie/db';
import { createTestDatabase, databaseTestsEnabled, type TestDatabase } from '@marie/db/testing';
import { largeSyntheticExport, writeExport } from '@marie/import-sevdesk/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { runImportCli } from './import-sevdesk.js';

const enabled = databaseTestsEnabled && process.env['MARIE_PERF'] === '1';
const documents = Number(process.env['MARIE_PERF_DOCUMENTS'] ?? 1500);

describe.skipIf(!enabled)('sevdesk import, a few thousand documents', () => {
  let t: TestDatabase;
  let work: string;

  beforeAll(async () => {
    t = await createTestDatabase();
    work = await mkdtemp(join(tmpdir(), 'marie-import-perf-'));
    await writeExport(join(work, 'export'), largeSyntheticExport(documents));
  });
  afterAll(async () => {
    await t.drop();
    await rm(work, { recursive: true, force: true });
  });

  it('imports in reasonable time and a second run is fast', async () => {
    const created = await createOrganization(t.db, { name: 'Perf Org', country: 'AT', baseCurrency: 'EUR', ownerEmail: 'perf@example.test', ownerName: 'Perf' });
    const args = [
      '--export-dir', join(work, 'export'), '--until', '2026-01-01', '--closed-through', '2025',
      '--leave-out-undecided', '--database-url', t.appUrl, '--file-dir', join(work, 'files'), '--organization-id', created.organizationId, '--user-id', created.ownerUserId,
    ];
    const io = (sink: { out: string }) => ({ env: {}, out: (text: string) => (sink.out += text), err: (text: string) => (sink.out += text), today: () => '2026-11-26' });

    const dry = { out: '' };
    let started = performance.now();
    expect(await runImportCli([...args.slice(0, 4), '--dry-run'], io(dry))).toBe(0);
    const dryMs = performance.now() - started;

    const first = { out: '' };
    started = performance.now();
    expect(await runImportCli(args, io(first))).toBe(0);
    const firstMs = performance.now() - started;

    const second = { out: '' };
    started = performance.now();
    expect(await runImportCli(args, io(second))).toBe(0);
    const secondMs = performance.now() - started;

    const entries = (await t.admin.query(`SELECT count(*)::int AS n FROM journal_entry WHERE organization_id = $1`, [created.organizationId])).rows[0].n as number;
    const receipts = (await t.admin.query(`SELECT count(*)::int AS n FROM receipt WHERE organization_id = $1`, [created.organizationId])).rows[0].n as number;
    console.log(`[perf] ${documents} vouchers + ${documents} invoices -> ${receipts} receipts, ${entries} entries: dry run ${Math.round(dryMs)} ms, import ${Math.round(firstMs)} ms (${Math.round(firstMs / (receipts + entries))} ms per record), second run ${Math.round(secondMs)} ms`);
    expect(entries).toBeGreaterThan(documents);
    expect(second.out).toContain('0 created');
  }, 600_000);
});
