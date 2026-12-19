/**
 * The extraction setting of an organization on PostgreSQL (migration 0091, ADR-0056): one row per organization, row-level security, who changed it
 * stamped on the row, the commands that read and set it, the drop of waiting reads after the commit (and not after a rollback), and the receipts
 * that wait in the inbox. Needs MARIE_TEST_DATABASE_URL (pnpm test:db).
 */
import { CommandExecutor, CommandRegistry, CountryRegistry, type Actor, type CommandContext } from '@marie/core';
import { austria } from '@marie/country-at';
import { FILE_STORE, InMemoryFileStore, encodeBase64 } from '@marie/files';
import { samplePdf } from '@marie/files/testing';
import { registerReceiptCommands, type ExtractionPort, type ExtractionRequest, type ProbeResult } from '@marie/receipts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createOrganization } from './bootstrap.js';
import { createTestDatabase, databaseTestsEnabled, inOrganization, type TestDatabase } from './testing.js';
import { PgUnitOfWork } from './unit-of-work.js';

const OWNER = new Set(['receipts:read', 'receipts:write', 'extraction_settings:write']);
const MEMBER = new Set(['receipts:read', 'receipts:write']);

type Org = { id: string; user: string };

describe.skipIf(!databaseTestsEnabled)('the extraction setting on PostgreSQL', () => {
  let t: TestDatabase;
  let executor: CommandExecutor;
  const orgs = {} as Record<'main' | 'other', Org>;
  const dropped: string[] = [];
  const started: ExtractionRequest[] = [];
  const reserved = new Set<string>();
  let probeResult: ProbeResult = { status: 'ok', onThisMachine: true, models: [{ name: 'vision-test:8b' }] };
  const port: ExtractionPort = {
    isBusy: (org, id) => reserved.has(`${org}/${id}`),
    reserve: (org, id) => (reserved.has(`${org}/${id}`) ? false : (reserved.add(`${org}/${id}`), true)),
    release: (org, id) => void reserved.delete(`${org}/${id}`),
    start: (request) => void started.push(request),
    probe: async () => probeResult,
    drop: (org) => void dropped.push(org),
  };

  const ctx = (org: Org, scopes: ReadonlySet<string> = OWNER): CommandContext => ({ actor: { type: 'user', id: org.user, scopes } satisfies Actor, channel: 'api', organizationId: org.id, now: new Date('2026-12-13T09:00:00Z') });
  const run = async (org: Org, name: string, input: unknown, scopes?: ReadonlySet<string>) => {
    const result = await executor.execute(name, input, ctx(org, scopes));
    if (result.status !== 'executed') throw new Error(`${name}: ${JSON.stringify(result)}`);
    return result.output as Record<string, any>;
  };
  const refusal = async (org: Org, name: string, input: unknown, scopes?: ReadonlySet<string>) => {
    const result = await executor.execute(name, input, ctx(org, scopes));
    if (result.status !== 'rejected') throw new Error(`${name} was not rejected: ${JSON.stringify(result)}`);
    return JSON.stringify(result);
  };
  const rows = async (sql: string, params: unknown[] = []) => (await t.admin.query(sql, params)).rows;
  const asApp = <T>(org: Org, work: (client: import('pg').PoolClient) => Promise<T>) => inOrganization(t.app, org.id, work, { type: 'user', id: org.user });

  beforeAll(async () => {
    t = await createTestDatabase();
    for (const key of ['main', 'other'] as const) {
      const created = await createOrganization(t.db, { name: key, country: 'AT', baseCurrency: 'EUR', ownerEmail: `${key}@example.test`, ownerName: key });
      orgs[key] = { id: created.organizationId, user: created.ownerUserId };
    }
    const countries = new CountryRegistry();
    countries.register(austria);
    const registry = new CommandRegistry();
    registerReceiptCommands(registry, countries, { extraction: port });
    executor = new CommandExecutor({ registry, unitOfWork: new PgUnitOfWork(t.db, [[FILE_STORE, new InMemoryFileStore()]]) });
  });
  afterAll(async () => {
    await t.drop();
  });

  it('has no row until a person decides, and the application role sees its own organization only', async () => {
    expect(await rows(`SELECT 1 FROM extraction_setting`)).toEqual([]);
    expect(await run(orgs.main, 'extraction_settings.get', {})).toMatchObject({ state: 'undecided', url: null, model: null, inboxWaiting: 0 });
    await run(orgs.main, 'extraction_settings.set', { state: 'off' });
    expect(await rows(`SELECT state, url, model, trusted_network, updated_by_actor_type, updated_by_actor_id FROM extraction_setting WHERE organization_id = $1`, [orgs.main.id])).toEqual([
      { state: 'off', url: null, model: null, trusted_network: false, updated_by_actor_type: 'user', updated_by_actor_id: orgs.main.user },
    ]);
    expect(await asApp(orgs.other, async (client) => (await client.query(`SELECT organization_id FROM extraction_setting`)).rows)).toEqual([]);
    await expect(asApp(orgs.other, (client) => client.query(`INSERT INTO extraction_setting (organization_id, state) VALUES ($1, 'off')`, [orgs.main.id]))).rejects.toThrow();
    expect(await run(orgs.other, 'extraction_settings.get', {})).toMatchObject({ state: 'undecided' });
    await expect(t.admin.query(`TRUNCATE extraction_setting`)).rejects.toThrow();
  });

  it('stores ollama with the address, the model and the statement, replaces it in place and stamps the change', async () => {
    const set = await run(orgs.main, 'extraction_settings.set', { state: 'ollama', url: 'http://127.0.0.1:11434', model: 'vision-test:8b' });
    expect(set).toEqual({
      previous: { state: 'off', url: null, model: null, trustedNetwork: false, reasoningEffort: null },
      current: { state: 'ollama', url: 'http://127.0.0.1:11434', model: 'vision-test:8b', trustedNetwork: false, reasoningEffort: null },
    });
    expect(await rows(`SELECT count(*)::int AS n FROM extraction_setting WHERE organization_id = $1`, [orgs.main.id])).toEqual([{ n: 1 }]);
    probeResult = { status: 'ok', onThisMachine: false, models: [{ name: 'vision-test:8b' }] };
    await run(orgs.main, 'extraction_settings.set', { state: 'ollama', url: 'http://192.168.1.20:11434', model: 'vision-test:8b', trustedNetwork: true });
    expect(await run(orgs.main, 'extraction_settings.get', {}, MEMBER)).toMatchObject({ state: 'ollama', url: 'http://192.168.1.20:11434', trustedNetwork: true, onThisMachine: false });
    const audit = (await rows(`SELECT entry FROM audit_event WHERE organization_id = $1 AND command = 'extraction_settings.set' ORDER BY seq`, [orgs.main.id])) as Array<{ entry: any }>;
    expect(audit).toHaveLength(3);
    expect(audit[2]?.entry.output).toMatchObject({ previous: { state: 'ollama', url: 'http://127.0.0.1:11434' }, current: { state: 'ollama', url: 'http://192.168.1.20:11434', model: 'vision-test:8b', trustedNetwork: true } });
    probeResult = { status: 'ok', onThisMachine: true, models: [{ name: 'vision-test:8b' }] };
  });

  it('refuses a row that contradicts itself', async () => {
    await expect(asApp(orgs.other, (client) => client.query(`INSERT INTO extraction_setting (organization_id, state, url, model) VALUES ($1, 'ollama', NULL, NULL)`, [orgs.other.id]))).rejects.toThrow();
    await expect(asApp(orgs.other, (client) => client.query(`INSERT INTO extraction_setting (organization_id, state, url, model) VALUES ($1, 'off', 'http://127.0.0.1:11434', 'm')`, [orgs.other.id]))).rejects.toThrow();
    await expect(asApp(orgs.other, (client) => client.query(`INSERT INTO extraction_setting (organization_id, state, url, model) VALUES ($1, 'cloud', 'x', 'y')`, [orgs.other.id]))).rejects.toThrow();
  });

  it('is owner only, and stores nothing when the check fails', async () => {
    expect(await refusal(orgs.other, 'extraction_settings.set', { state: 'off' }, MEMBER)).toContain('forbidden');
    probeResult = { status: 'failed', reason: 'unreachable', onThisMachine: true };
    expect(await refusal(orgs.other, 'extraction_settings.set', { state: 'ollama', url: 'http://127.0.0.1:11434', model: 'vision-test:8b' })).toContain('extraction_unreachable');
    expect(await rows(`SELECT 1 FROM extraction_setting WHERE organization_id = $1`, [orgs.other.id])).toEqual([]);
    probeResult = { status: 'ok', onThisMachine: true, models: [{ name: 'vision-test:8b' }] };
    expect(await refusal(orgs.other, 'extraction_settings.set', { state: 'ollama', url: 'http://127.0.0.1:11434', model: 'other:1b' })).toContain('extraction_model_unavailable');
  });

  it('tells the job to drop the waiting reads after the commit of a change only', async () => {
    dropped.length = 0;
    await run(orgs.main, 'extraction_settings.set', { state: 'ollama', url: 'http://127.0.0.1:11434', model: 'vision-test:8b' });
    expect(dropped).toEqual([orgs.main.id]);
    dropped.length = 0;
    await run(orgs.main, 'extraction_settings.set', { state: 'ollama', url: 'http://127.0.0.1:11434', model: 'vision-test:8b' });
    expect(dropped).toEqual([]);
    probeResult = { status: 'failed', reason: 'timeout', onThisMachine: true };
    await refusal(orgs.main, 'extraction_settings.set', { state: 'ollama', url: 'http://127.0.0.1:11435', model: 'vision-test:8b' });
    expect(dropped).toEqual([]);
    probeResult = { status: 'ok', onThisMachine: true, models: [{ name: 'vision-test:8b' }] };
  });

  it('reads a request with the setting of the organization, and lists and queues what waits in the inbox', async () => {
    started.length = 0;
    const captured = await run(orgs.main, 'receipt.capture', { fileName: 'a.pdf', contentBase64: encodeBase64(samplePdf('db-a')) });
    expect(captured['receipt'].extractionState).toMatchObject({ providerOn: true, provider: 'ollama', model: 'vision-test:8b', setting: 'ollama', jobRunning: true });
    expect(started.at(-1)).toMatchObject({ url: 'http://127.0.0.1:11434', model: 'vision-test:8b', organizationId: orgs.main.id });
    reserved.clear();
    await run(orgs.main, 'receipt.capture', { fileName: 'b.pdf', contentBase64: encodeBase64(samplePdf('db-b')) });
    reserved.clear();
    await run(orgs.main, 'receipt.capture', { fileName: 'note.xml', contentBase64: encodeBase64(new TextEncoder().encode('<?xml version="1.0"?><note>x</note>')) });
    // another organization has the same kind of receipt but no setting: no model reads it (the rules of ADR-0060 are asked for) and it counts its own only
    const foreign = await run(orgs.other, 'receipt.capture', { fileName: 'c.pdf', contentBase64: encodeBase64(samplePdf('db-c')) });
    expect(foreign['receipt'].extractionState).toMatchObject({ providerOn: false, setting: 'undecided', jobRunning: true });
    expect(started.at(-1)).toMatchObject({ kind: 'rules', organizationId: orgs.other.id });
    expect(await run(orgs.main, 'extraction_settings.get', {})).toMatchObject({ inboxWaiting: 2 });
    expect(await run(orgs.other, 'extraction_settings.get', {})).toMatchObject({ inboxWaiting: 1 });

    started.length = 0;
    expect(await run(orgs.main, 'receipt.extract_inbox', {})).toEqual({ queued: 2, left: 0 });
    expect(started).toHaveLength(2);
    expect(started.every((request) => request.kind === 'model' && request.url === 'http://127.0.0.1:11434' && request.model === 'vision-test:8b' && request.organizationId === orgs.main.id)).toBe(true);
    expect(await run(orgs.main, 'receipt.extract_inbox', {})).toEqual({ queued: 0, left: 0 });
    expect(await refusal(orgs.other, 'receipt.extract_inbox', {})).toContain('no_provider');
    // a receipt with a run is not waiting any more
    const waiting = (await rows(`SELECT r.id, rf.file_id FROM receipt r JOIN receipt_file rf ON rf.receipt_id = r.id JOIN file f ON f.id = rf.file_id WHERE r.organization_id = $1 AND f.mime_type = 'application/pdf'`, [orgs.main.id])) as Array<{ id: string; file_id: string }>;
    const result = await executor.execute('receipt.store_extraction', { receiptId: waiting[0]?.id, fileId: waiting[0]?.file_id, provider: 'ollama', model: 'vision-test:8b', modelDigest: null, pipelineVersion: 'v', durationMs: 1, result: { status: 'failed', failure: 'timeout' } }, { ...ctx(orgs.main, MEMBER), channel: 'job' });
    expect(result.status).toBe('executed');
    expect(await run(orgs.main, 'extraction_settings.get', {})).toMatchObject({ inboxWaiting: 1 });
  });
});
