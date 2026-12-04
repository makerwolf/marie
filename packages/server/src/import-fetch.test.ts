/**
 * The fetch of the export from the web app (ADR-0024, step 4a): the commands over the real registry with a fake of the old system (no
 * network, invented data). What it proves: the export appears in the import folder under a new name, sealed, and `set_source` accepts it;
 * the token is in no place the server keeps (audit log, pending actions, status, console, errors); an agent is refused; the busy, the
 * not-configured and the not-writable cases; cancelling and failing remove the partial directory; a dead process's partials are removed.
 */
import { chmod, mkdir, readdir, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fakeSevdeskFetch } from '@marie/import-sevdesk/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ImportDraftService } from './import-draft-service.js';
import { ImportFetchJob } from './import-fetch-job.js';
import { ORG, importDraftEnv, type ImportDraftEnv } from './import-draft-setup.js';

const TOKEN = 'tok-Zzyzx-9f8e7d6c5b4a-DISTINCT-VALUE';
const EXPECTED_NAME = 'sevdesk-2026-11-29-1015';

const codeOf = async (result: ReturnType<ImportDraftEnv['attempt']>): Promise<string | undefined> => {
  const outcome = await result;
  return outcome.status === 'rejected' ? (outcome.code ?? outcome.reason) : undefined;
};

/** A gate that holds the first request for the vouchers until it is opened. */
function gate() {
  let open!: () => void;
  const opened = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { opened, open };
}

async function settle(env: ImportDraftEnv, wanted: readonly string[] = ['finished', 'failed', 'cancelled']): Promise<Record<string, any>> {
  for (let i = 0; i < 400; i += 1) {
    const status = await env.run('import_draft.fetch_status');
    if (wanted.includes(status['state'])) return status;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error('the fetch did not settle');
}

const entries = async (env: ImportDraftEnv): Promise<string[]> => (await readdir(env.orgRoot)).sort();
const OTHER_ORG = '00000000-0000-7000-8000-000000000002';

describe('the fetch of the export from the web app', () => {
  const consoleLines: string[] = [];
  const serverLog: string[] = [];
  let env: ImportDraftEnv;
  let fake: ReturnType<typeof fakeSevdeskFetch>;
  let held: ReturnType<typeof gate> | undefined;

  beforeEach(async () => {
    consoleLines.length = 0;
    serverLog.length = 0;
    for (const method of ['log', 'info', 'warn', 'error', 'debug'] as const) vi.spyOn(console, method).mockImplementation((...args: unknown[]) => void consoleLines.push(args.map(String).join(' ')));
    held = undefined;
    fake = fakeSevdeskFetch({
      token: TOKEN,
      override: async (url) => {
        if (held !== undefined && url.pathname === '/api/v1/Voucher') await held.opened;
        return undefined;
      },
    });
    env = await importDraftEnv({ log: (line) => serverLog.push(line), fetching: { fetch: fake.fetch } });
  });
  afterEach(async () => {
    vi.restoreAllMocks();
    await env.dispose();
  });

  it('declares the three commands with their scopes, risks and inverses', () => {
    const table = Object.fromEntries(env.registry.list().filter((command) => command.name.startsWith('import_draft.') && command.name.includes('fetch')).map((command) => [command.name, [command.scope, command.risk, command.inverse ?? null]]));
    expect(table).toEqual({
      'import_draft.fetch_export': ['import:write', 'draft', 'import_draft.cancel_fetch'],
      'import_draft.fetch_status': ['import:read', 'read', null],
      'import_draft.cancel_fetch': ['import:write', 'draft', 'import_draft.fetch_export'],
      'import_draft.fetch_company_proposal': ['import:write', 'draft', 'import_draft.fetch_company_proposal'],
    });
    expect(env.registry.problems()).toEqual([]);
  });

  it('answers at once, fetches in the background, and the finished export can be chosen with its seal ok', async () => {
    expect(await env.run('import_draft.fetch_status')).toEqual({ state: 'idle', startedAt: null, finishedAt: null, progress: null, failureCode: null, exportName: null });
    held = gate();
    expect(await env.run('import_draft.fetch_export', { token: TOKEN })).toEqual({ started: true });
    expect(env.transaction.open).toBe(false);
    expect(await env.run('import_draft.fetch_status')).toMatchObject({ state: 'running', exportName: null, failureCode: null });
    // while it works, the directory cannot be listed or chosen
    for (let i = 0; i < 200 && !(await entries(env)).some((name) => name.startsWith('.partial-')); i += 1) await new Promise((resolve) => setTimeout(resolve, 5));
    expect((await entries(env)).some((name) => name.startsWith('.partial-'))).toBe(true);
    expect((await env.run('import_draft.list_sources'))['sources'].map((source: { name: string }) => source.name)).not.toContain(EXPECTED_NAME);
    const partial = (await entries(env)).find((name) => name.startsWith('.partial-')) as string;
    expect(await codeOf(env.attempt('import_draft.set_source', { exportName: partial }))).toBe('import_source_invalid');
    held.open();

    const status = await settle(env);
    expect(status).toMatchObject({ state: 'finished', exportName: EXPECTED_NAME, failureCode: null });
    expect(status['progress']).toMatchObject({ resourcesDone: status['progress'].resourcesTotal });
    expect(status['progress'].filesDone).toBe(status['progress'].filesTotal);
    expect((await entries(env)).filter((name) => name.startsWith('.'))).toEqual([]);
    expect((await env.run('import_draft.list_sources'))['sources']).toContainEqual({ name: EXPECTED_NAME, hasManifest: true });
    expect(await env.run('import_draft.set_source', { exportName: EXPECTED_NAME })).toMatchObject({ exportName: EXPECTED_NAME, seal: 'ok' });
    // another organization never sees this organization's fetched export
    expect(await env.service.listSources(OTHER_ORG)).toEqual([]);
    await expect(env.service.exportDirectory(OTHER_ORG, EXPECTED_NAME)).rejects.toMatchObject({ code: 'import_source_unknown' });
    // it did not choose the export by itself: the draft was empty before and holds the chosen one only now
    expect(serverLog.filter((line) => line.startsWith('[import] fetch'))).toEqual(['[import] fetch started', '[import] fetch finished']);
  });

  it('keeps the token out of the audit log, the pending actions, the status, the console, the server log and every error', async () => {
    await env.run('import_draft.fetch_export', { token: TOKEN });
    const status = await settle(env);
    // a second, refused start, an invalid token and a cancel that has nothing to cancel
    const failures = [
      await env.attempt('import_draft.fetch_export', { token: `${TOKEN} with a space` }),
      await env.attempt('import_draft.fetch_export', { token: 'short' }),
      await env.attempt('import_draft.cancel_fetch', {}),
      await env.attempt('import_draft.fetch_export', { token: TOKEN }, { type: 'agent', id: 'agent-1', onBehalfOfUserId: 'tester', scopes: new Set(env.registry.list().map((command) => command.scope)) }),
    ];
    await settle(env);
    const auditText = JSON.stringify(env.audit.events(ORG));
    const fetchEvent = env.audit.events(ORG).find((event) => event.command === 'import_draft.fetch_export');
    expect(fetchEvent?.input).toEqual({ tokenGiven: true });
    expect(auditText).not.toContain(TOKEN);
    expect(auditText).not.toContain('DISTINCT');
    expect(JSON.stringify(env.pending.list(ORG))).not.toContain('DISTINCT');
    expect(env.pending.list(ORG)).toEqual([]);
    expect(JSON.stringify(status)).not.toContain('DISTINCT');
    expect(JSON.stringify(failures)).not.toContain('DISTINCT');
    expect(consoleLines.join('\n')).not.toContain('DISTINCT');
    expect(serverLog.join('\n')).not.toContain('DISTINCT');
    for (const requested of fake.requests) expect(requested.url).not.toContain('DISTINCT');
    // the invalid inputs are refused as input, with no echo of what was typed
    expect(failures[0]).toMatchObject({ status: 'rejected', reason: 'invalid_input' });
    expect(failures[1]).toMatchObject({ status: 'rejected', reason: 'invalid_input' });
  });

  it('refuses an agent, even one with every scope, and holds nothing for confirmation', async () => {
    const agent = { type: 'agent' as const, id: 'agent-1', onBehalfOfUserId: 'tester', grantId: 'grant-1', scopes: new Set(env.registry.list().map((command) => command.scope)) };
    const refused = await env.attempt('import_draft.fetch_export', { token: TOKEN }, agent);
    expect(refused).toMatchObject({ status: 'rejected', reason: 'domain_error', code: 'import_fetch_needs_person' });
    expect(env.pending.list(ORG)).toEqual([]);
    expect(env.audit.events(ORG)).toEqual([]);
    expect(env.fetchJob.status(ORG).state).toBe('idle');
    expect(fake.requests).toEqual([]);
    // were the command ever held for confirmation, its preview refuses first, before anything is stored
    const command = env.registry.get('import_draft.fetch_export');
    expect(() => command?.preview?.({ token: TOKEN }, {} as never)).toThrow(/person/);
    // a system caller is no person either
    expect(await codeOf(env.attempt('import_draft.fetch_export', { token: TOKEN }, { type: 'system', id: 's', scopes: agent.scopes }))).toBe('import_fetch_needs_person');
  });

  it('refuses a second fetch while one works, and a fetch while an import run works', async () => {
    held = gate();
    await env.run('import_draft.fetch_export', { token: TOKEN });
    expect(await codeOf(env.attempt('import_draft.fetch_export', { token: TOKEN }))).toBe('import_fetch_busy');
    held.open();
    await settle(env);
    expect(env.job.reserve(ORG)).toBe(true); // a run works
    expect(await codeOf(env.attempt('import_draft.fetch_export', { token: TOKEN }))).toBe('import_fetch_busy');
    expect(env.fetchJob.status(ORG).state).toBe('finished'); // the refused start changed nothing
    env.job.release(ORG);
    // finished is not busy: the next one gets the next free name
    await env.run('import_draft.fetch_export', { token: TOKEN });
    expect(await settle(env)).toMatchObject({ state: 'finished', exportName: `${EXPECTED_NAME}-2` });
    expect((await entries(env)).filter((name) => name.startsWith('sevdesk-'))).toEqual([EXPECTED_NAME, `${EXPECTED_NAME}-2`]);
  });

  it('is refused without an import folder and when the folder cannot be written to', async () => {
    const plain = await importDraftEnv({ configured: false });
    try {
      expect(await codeOf(plain.attempt('import_draft.fetch_export', { token: TOKEN }))).toBe('import_not_configured');
      expect(await codeOf(plain.attempt('import_draft.fetch_status'))).toBe('import_not_configured');
      expect(await codeOf(plain.attempt('import_draft.cancel_fetch'))).toBe('import_not_configured');
    } finally {
      await plain.dispose();
    }
    const missing = new ImportFetchJob({ importDraft: new ImportDraftService({ root: join(env.work, 'no-such-folder') }) });
    await expect(missing.checkWritable(ORG)).rejects.toMatchObject({ code: 'import_fetch_disk' });
    if (process.getuid?.() !== 0) {
      await chmod(env.root, 0o555);
      try {
        expect(await codeOf(env.attempt('import_draft.fetch_export', { token: TOKEN }))).toBe('import_fetch_disk');
        expect(env.fetchJob.status(ORG).state).toBe('idle');
      } finally {
        await chmod(env.root, 0o755);
      }
    }
  });

  it('cancels a working fetch: the state is cancelled and nothing is left in the import folder', async () => {
    const before = await entries(env);
    held = gate();
    await env.run('import_draft.fetch_export', { token: TOKEN });
    expect(await env.run('import_draft.cancel_fetch')).toEqual({ cancelling: true });
    const status = await settle(env);
    held.open();
    expect(status).toMatchObject({ state: 'cancelled', exportName: null, failureCode: null });
    expect(await entries(env)).toEqual(before);
    expect(await codeOf(env.attempt('import_draft.cancel_fetch'))).toBe('import_fetch_not_running');
    // after a cancel the next fetch is possible
    held = undefined;
    await env.run('import_draft.fetch_export', { token: TOKEN });
    expect(await settle(env)).toMatchObject({ state: 'finished' });
  });

  it('fails with a code when the old system refuses the token, and removes the partial directory', async () => {
    const before = await entries(env);
    await env.run('import_draft.fetch_export', { token: 'tok-Zzyzx-wrong-token-DISTINCT' });
    const status = await settle(env);
    expect(status).toMatchObject({ state: 'failed', failureCode: 'import_fetch_unauthorized', exportName: null });
    expect(await entries(env)).toEqual(before);
    expect(serverLog).toContain('[import] fetch failed (import_fetch_unauthorized)');
    expect(consoleLines.join('\n')).not.toContain('DISTINCT');
  });

  it('removes the partial directories of a dead process at the start, and only those', async () => {
    await mkdir(join(env.orgRoot, '.partial-sevdesk-2026-01-01-0000', 'files'), { recursive: true });
    await writeFile(join(env.orgRoot, '.partial-sevdesk-2026-01-01-0000', 'vouchers.json'), '{}');
    await mkdir(join(env.root, '.partial-legacy'), { recursive: true });
    await writeFile(join(env.orgRoot, '.partial-a-file'), 'x');
    await mkdir(join(env.orgRoot, '.other-hidden-folder'));
    expect(await env.fetchJob.cleanupPartials()).toBe(2);
    const left = await entries(env);
    expect(left).not.toContain('.partial-sevdesk-2026-01-01-0000');
    expect(await readdir(env.root)).not.toContain('.partial-legacy');
    expect(left).toContain('.partial-a-file');
    expect(left).toContain('.other-hidden-folder');
    expect(left).toContain('plain');
    expect((await stat(join(env.orgRoot, 'plain'))).isDirectory()).toBe(true);
  });

  it('is idle after a restart (a new job knows of no fetch)', async () => {
    await env.run('import_draft.fetch_export', { token: TOKEN });
    await settle(env);
    const restarted = new ImportFetchJob({ importDraft: env.service });
    expect(restarted.status(ORG).state).toBe('idle');
  });

  it('stop() prevents new fetches, aborts an active fetch, and waits for it to settle', async () => {
    held = gate();
    await env.run('import_draft.fetch_export', { token: TOKEN });
    let drained = false;
    const stopPromise = env.fetchJob.stop(5000).then(() => {
      drained = true;
    });
    await new Promise((r) => setTimeout(r, 20));
    expect(env.fetchJob.reserve(ORG)).toBe(false);
    held.open();
    await stopPromise;
    expect(drained).toBe(true);
    expect(env.fetchJob.isRunning(ORG)).toBe(false);
  });
});
