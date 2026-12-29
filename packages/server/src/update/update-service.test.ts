import { chmod, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { UnitOfWork } from '@marie/core';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ExternalCallGate } from '../external-calls.js';
import type { SignedInContext } from '../web/auth-service.js';
import { HttpError } from '../web/http.js';
import { ReleaseChecker } from './release-checker.js';
import { UpdateService, installedForComparison } from './update-service.js';
import { hostFile, requestFile, stateFile } from './update-files.js';

const NOW = new Date('2026-12-20T12:00:00Z');
const OWNER = 'user-owner';
const context = (userId: string): SignedInContext =>
  ({ userId, organization: { organizationId: 'org-1', role: 'owner' }, memberships: [{ organizationId: 'org-1', role: 'owner' }] }) as unknown as SignedInContext;
const minutesAgo = (n: number): string => new Date(NOW.getTime() - n * 60_000).toISOString();

describe('UpdateService', () => {
  let dir: string;
  let audits: Array<{ command: string; input: unknown }>;
  let order: string[];
  let reauth: () => Promise<void>;
  let checkEnabled: boolean;
  let releases: unknown;
  const unitOfWork = {
    run: async (_ctx: unknown, work: (scope: { audit: { append: (event: { command: string; input: unknown }) => Promise<void> } }) => Promise<unknown>) =>
      work({ audit: { append: async (event) => void (audits.push({ command: event.command, input: event.input }), order.push('audit')) } }),
  } as unknown as UnitOfWork;
  const store = {
    owner: async () => OWNER,
    checkEnabled: async () => checkEnabled,
    setCheckEnabled: async (_u: string, value: boolean) => void (checkEnabled = value),
  };
  const make = (installed: string | undefined = 'v2026.12.0-alpha.4', directory: string | null = dir) => {
    const checker = new ReleaseChecker({
      url: 'https://example.test/r',
      fetch: (async () => new Response(JSON.stringify(releases), { status: 200 })) as unknown as typeof fetch,
      gate: new ExternalCallGate(),
      enabled: async () => checkEnabled,
      clock: () => new Date(NOW.getTime() + 10 * 60_000 * ++tick),
    });
    const service = new UpdateService({ directory: directory ?? undefined, installedVersion: installed, checker, store, unitOfWork, auth: { reauthenticate: async () => reauth() }, clock: () => NOW });
    return { service, checker };
  };
  let tick = 0;
  const code = async (promise: Promise<unknown>): Promise<string> => {
    try {
      await promise;
      return 'no error';
    } catch (error) {
      return error instanceof HttpError ? `${error.status} ${error.body().error.reason}` : String(error);
    }
  };
  const host = (at = minutesAgo(1), installed = 'v2026.12.0-alpha.4') => writeFile(hostFile(dir), JSON.stringify({ at, installed, agent: 1 }));
  const input = (over: Partial<Parameters<UpdateService['start']>[1]> = {}) => ({ tag: 'v2026.12.0-alpha.5', allowUncomparable: false, currentPassword: 'pw', code: '123456', address: '1.2.3.4', ...over });

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'marie-us-'));
    audits = [];
    order = [];
    tick = 0;
    checkEnabled = true;
    reauth = async () => void order.push('reauth');
    releases = [{ tag_name: 'v2026.12.0-alpha.5', name: 'Alpha 5', body: 'notes', draft: false, html_url: 'https://github.com/makerwolf/marie/releases/tag/v2026.12.0-alpha.5' }];
  });
  afterEach(async () => rm(dir, { recursive: true, force: true }));

  it('shows nothing but the fact to a person who is not the owner', async () => {
    const { service } = make();
    expect(await service.view(context('somebody'))).toEqual({ isInstallationOwner: false });
    expect(await code(service.check(context('somebody')))).toBe('403 not_installation_owner');
    expect(await code(service.setCheckEnabled(context('somebody'), false))).toBe('403 not_installation_owner');
    expect(await code(service.start(context('somebody'), input()))).toBe('403 not_installation_owner');
  });

  it('shows the release, the comparison and the host', async () => {
    const { service } = make();
    await host();
    await service.check(context(OWNER));
    const view = (await service.view(context(OWNER))) as Awaited<ReturnType<typeof service.view>> & { comparison: string };
    expect(view).toMatchObject({
      installedVersion: 'v2026.12.0-alpha.4',
      checkEnabled: true,
      comparison: 'newer',
      release: { tag: 'v2026.12.0-alpha.5', notes: 'notes' },
      host: { available: true, installed: 'v2026.12.0-alpha.4' },
      request: null,
      state: null,
      requestExpired: false,
    });
  });

  it('writes a request after the audit event and the confirmation', async () => {
    const { service } = make();
    await host();
    await service.check(context(OWNER));
    const result = await service.start(context(OWNER), input());
    expect(order).toEqual(['reauth', 'audit']);
    expect(audits).toEqual([{ command: 'installation.update_start', input: { tag: 'v2026.12.0-alpha.5', installedVersion: 'v2026.12.0-alpha.4' } }]);
    expect(await readdir(dir)).toContain('request.json');
    expect(JSON.parse(await readFile(requestFile(dir), 'utf8'))).toEqual({ id: result.id, tag: 'v2026.12.0-alpha.5', requestedAt: NOW.toISOString(), allowUncomparable: false });
    // a second one while the first waits
    expect(await code(service.start(context(OWNER), input()))).toBe('409 update_busy');
  });

  it('refuses a wrong password or code and writes nothing', async () => {
    const { service } = make();
    await host();
    await service.check(context(OWNER));
    reauth = async () => {
      throw new HttpError(403, 'reauthentication_failed', 'no');
    };
    expect(await code(service.start(context(OWNER), input()))).toBe('403 reauthentication_failed');
    expect(await readdir(dir)).not.toContain('request.json');
    expect(audits).toEqual([]);
  });

  it('refuses without a host service, without a folder, for another tag and without a known release', async () => {
    const { service } = make();
    expect(await code(service.start(context(OWNER), input()))).toBe('409 release_unknown');
    await service.check(context(OWNER));
    expect(await code(service.start(context(OWNER), input()))).toBe('409 host_unavailable');
    await host(minutesAgo(5));
    expect(await code(service.start(context(OWNER), input()))).toBe('409 host_unavailable');
    await host();
    expect(await code(service.start(context(OWNER), input({ tag: 'v2026.12.0-alpha.4' })))).toBe('409 tag_not_newest');
    expect(await code(service.start(context(OWNER), input({ tag: 'v2026.12.0; reboot' })))).toBe('409 tag_not_newest');
    const bare = make('v2026.12.0-alpha.4', null);
    await bare.service.check(context(OWNER));
    expect(await code(bare.service.start(context(OWNER), input()))).toBe('409 update_service_unavailable');
    expect(await readdir(dir)).not.toContain('request.json');
  });

  // Root may write anywhere, whatever the mode says.
  it.skipIf(process.getuid?.() === 0)('says that it may not write into the folder, before it asks for the password and before the audit event', async () => {
    const { service } = make();
    await host();
    await service.check(context(OWNER));
    expect(await service.view(context(OWNER))).toMatchObject({ folderWritable: true });
    await chmod(dir, 0o555);
    try {
      expect(await service.view(context(OWNER))).toMatchObject({ host: { available: true }, folderWritable: false });
      expect(await code(service.start(context(OWNER), input()))).toBe('409 update_folder_not_writable');
      expect(order).toEqual([]);
      // The folder changes between the look and the write: the same answer, no internal error.
      await chmod(dir, 0o755);
      reauth = async () => chmod(dir, 0o555);
      expect(await code(service.start(context(OWNER), input()))).toBe('409 update_folder_not_writable');
    } finally {
      await chmod(dir, 0o755);
    }
    expect(await readdir(dir)).toEqual(['host.json']);
  });

  it('installs only a newer release; an installation that is no tag needs the confirmation', async () => {
    // The name the host reports decides; the version of the image (package.json, without the `v`) only where no host answers.
    const same = make('2026.12.0-alpha.5');
    await host(minutesAgo(1), 'v2026.12.0-alpha.5');
    await same.service.check(context(OWNER));
    expect(await code(same.service.start(context(OWNER), input()))).toBe('409 not_newer');
    const older = make('2026.12.0');
    await host(minutesAgo(1), 'v2026.12.0');
    await older.service.check(context(OWNER));
    expect(await code(older.service.start(context(OWNER), input()))).toBe('409 not_newer');

    // A source copied from a computer: the image says alpha.4, the host knows it is no release.
    const local = make('2026.12.0-alpha.4');
    await host(minutesAgo(1), 'local-0123456789ab');
    await local.service.check(context(OWNER));
    expect(await code(local.service.start(context(OWNER), input()))).toBe('409 uncomparable_needs_confirmation');
    await local.service.start(context(OWNER), input({ allowUncomparable: true }));
    expect(JSON.parse(await readFile(requestFile(dir), 'utf8')).allowUncomparable).toBe(true);
  });

  it('compares with the image version, with a v, where no host answers', async () => {
    expect(installedForComparison('2026.12.0-alpha.4', { available: false, installed: null })).toBe('v2026.12.0-alpha.4');
    expect(installedForComparison('2026.12.0-alpha.4', { available: false, installed: 'local-0123456789ab' })).toBe('v2026.12.0-alpha.4');
    expect(installedForComparison('2026.12.0-alpha.4', { available: true, installed: 'local-0123456789ab' })).toBe('local-0123456789ab');
    expect(installedForComparison('something', { available: false, installed: null })).toBe('something');
    expect(installedForComparison(undefined, { available: false, installed: null })).toBeUndefined();
    const { service } = make('2026.12.0-alpha.4');
    await service.check(context(OWNER));
    expect(await service.view(context(OWNER))).toMatchObject({ comparison: 'newer', host: { available: false } });
  });

  it('refuses while an update runs, and again once its state is final', async () => {
    const { service } = make();
    await host();
    await service.check(context(OWNER));
    const state = (step: string) => ({ id: '3f2b8a52-7c3e-4f0a-9d3a-0a5b0c4d1e11', tag: 'v2026.12.0-alpha.5', from: null, step, error: null, startedAt: minutesAgo(3), endedAt: null });
    await writeFile(stateFile(dir), JSON.stringify(state('building')));
    expect(await code(service.start(context(OWNER), input()))).toBe('409 update_busy');
    await writeFile(stateFile(dir), JSON.stringify(state('done')));
    expect(await code(service.start(context(OWNER), input()))).toBe('no error');
  });

  it('reports a request nobody took once, and removes it', async () => {
    const { service } = make();
    await writeFile(requestFile(dir), JSON.stringify({ id: '3f2b8a52-7c3e-4f0a-9d3a-0a5b0c4d1e11', tag: 'v2026.12.0-alpha.5', requestedAt: minutesAgo(20), allowUncomparable: false }));
    expect(await service.view(context(OWNER))).toMatchObject({ requestExpired: true, request: null });
    expect(await service.view(context(OWNER))).toMatchObject({ requestExpired: false });
  });

  it('switches the look off and refuses an on-demand look then', async () => {
    const { service } = make();
    await service.setCheckEnabled(context(OWNER), false);
    expect(audits).toEqual([{ command: 'installation.update_settings_set', input: { checkEnabled: false } }]);
    expect(await code(service.check(context(OWNER)))).toBe('409 update_check_disabled');
  });
});
