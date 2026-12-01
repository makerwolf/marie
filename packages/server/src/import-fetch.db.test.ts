/**
 * The fetch of the export on the real stack (ADR-0024, step 4a): PostgreSQL (a throw-away database), the real unit of work and its commit
 * hooks, the audit log and the table of pending actions of the database, a fake of the old system (no network). The token must be in no
 * row of either table; an agent is refused without a pending action; the fetch starts after the commit and the finished export can be
 * chosen with its seal. Needs MARIE_TEST_DATABASE_URL (pnpm test:db); skipped otherwise. The data is invented.
 */
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CommandExecutor, type Actor, type CommandContext } from '@marie/core';
import { PgUnitOfWork, createOrganization } from '@marie/db';
import { createTestDatabase, databaseTestsEnabled, type TestDatabase } from '@marie/db/testing';
import { FILE_STORE, InMemoryFileStore } from '@marie/files';
import { fakeSevdeskFetch } from '@marie/import-sevdesk/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createCommandRegistry } from './commands.js';
import { ImportDraftService } from './import-draft-service.js';
import { ImportFetchJob } from './import-fetch-job.js';

const TOKEN = 'tok-Zzyzx-db-5a4b3c2d1e-DISTINCT-VALUE';

describe.skipIf(!databaseTestsEnabled)('the fetch of the export on PostgreSQL', () => {
  let t: TestDatabase;
  let work: string;
  let org: { id: string; user: string };
  let executor: CommandExecutor;
  let scopes: ReadonlySet<string>;
  const log: string[] = [];

  const ctx = (actor: Actor): CommandContext => ({ actor, channel: 'ui', organizationId: org.id, now: new Date('2026-11-29T10:00:00Z') });
  const person = (): Actor => ({ type: 'user', id: org.user, scopes });
  const run = async (name: string, input: unknown = {}): Promise<Record<string, any>> => {
    const result = await executor.execute(name, input, ctx(person()));
    if (result.status !== 'executed') throw new Error(`${name}: ${JSON.stringify(result)}`);
    return result.output as Record<string, any>;
  };

  beforeAll(async () => {
    t = await createTestDatabase();
    work = await mkdtemp(join(tmpdir(), 'marie-import-fetch-db-'));
    const service = new ImportDraftService({ root: work, today: () => '2026-11-29' });
    const fake = fakeSevdeskFetch({ token: TOKEN });
    const importFetch = new ImportFetchJob({ importDraft: service, log: (line) => log.push(line), fetch: fake.fetch, delayMs: 0, sleep: async () => undefined, clock: () => new Date('2026-11-29T10:15:00Z') });
    const { registry } = createCommandRegistry({ importDraft: service, importFetch });
    scopes = new Set(registry.list().map((command) => command.scope));
    executor = new CommandExecutor({ registry, unitOfWork: new PgUnitOfWork(t.db, [[FILE_STORE, new InMemoryFileStore()]]) });
    const created = await createOrganization(t.db, { name: 'Fetch Org', country: 'AT', baseCurrency: 'EUR', ownerEmail: 'fetch@example.test', ownerName: 'Fetch' });
    org = { id: created.organizationId, user: created.ownerUserId };
  });
  afterAll(async () => {
    await rm(work, { recursive: true, force: true });
    await t?.drop();
  });

  it('fetches after the commit, seals the export, and leaves the token in no row', async () => {
    const agent: Actor = { type: 'agent', id: 'agent-db', onBehalfOfUserId: org.user, grantId: 'grant-db', scopes };
    expect(await executor.execute('import_draft.fetch_export', { token: TOKEN }, ctx(agent))).toMatchObject({ status: 'rejected', code: 'import_fetch_needs_person' });
    expect(await run('import_draft.fetch_export', { token: TOKEN })).toEqual({ started: true });
    let status: Record<string, any> = {};
    for (let i = 0; i < 600; i += 1) {
      status = await run('import_draft.fetch_status');
      if (status['state'] !== 'running') break;
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    expect(status).toMatchObject({ state: 'finished', exportName: 'sevdesk-2026-11-29-1015' });
    expect((await readdir(work)).filter((name) => name.startsWith('.'))).toEqual([]);
    expect(await run('import_draft.set_source', { exportName: 'sevdesk-2026-11-29-1015' })).toMatchObject({ seal: 'ok' });

    // every row of the audit chain and of the pending actions, as text
    const audit = (await t.admin.query(`SELECT command, entry::text AS text FROM audit_event WHERE organization_id = $1`, [org.id])).rows;
    expect(audit.find((row) => row.command === 'import_draft.fetch_export')).toBeDefined();
    expect(JSON.stringify(audit)).not.toContain('DISTINCT');
    expect(JSON.parse(audit.find((row) => row.command === 'import_draft.fetch_export')?.text).input).toEqual({ tokenGiven: true });
    const pending = (await t.admin.query(`SELECT to_jsonb(p)::text AS text FROM pending_action p`)).rows;
    expect(pending).toEqual([]);
    expect(log.join('\n')).not.toContain('DISTINCT');
  });
});
