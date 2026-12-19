import { mkdir, mkdtemp, readdir, rm, symlink, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { UnitOfWork } from '@marie/core';
import type { PgBackupKeyStore } from '@marie/db';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { dirs, ensureDirs, writeJsonAtomic } from '../backup-files.js';
import type { SignedInContext } from './auth-service.js';
import { BackupArchiveService } from './backup-archive-service.js';
import { HttpError } from './http.js';

const NOW = new Date('2026-12-19T10:00:00.000Z');
const OWNER = 'user-owner';
const context = (userId: string): SignedInContext =>
  ({ userId, organization: { organizationId: 'org-1', role: 'owner' }, memberships: [{ organizationId: 'org-1', role: 'owner' }] }) as unknown as SignedInContext;

describe('BackupArchiveService', () => {
  let root: string;
  let keyCount: number;
  let audits: Array<{ command: string; input: unknown }>;
  let now: Date;
  const store = { owner: async () => OWNER, status: async () => ({ keyCount }) } as unknown as PgBackupKeyStore;
  const unitOfWork = {
    run: async (_ctx: unknown, work: (scope: { audit: { append: (event: { command: string; input: unknown }) => Promise<void> } }) => Promise<unknown>) =>
      work({ audit: { append: async (event) => void audits.push({ command: event.command, input: event.input }) } }),
  } as unknown as UnitOfWork;
  const service = () => new BackupArchiveService({ directory: root, store, unitOfWork, clock: () => now });
  const code = async (promise: Promise<unknown>): Promise<string> => {
    try {
      await promise;
      return 'no error';
    } catch (error) {
      return error instanceof HttpError ? `${error.status} ${error.body().error.reason}` : String(error);
    }
  };
  const heartbeat = async (at = NOW) => {
    await writeFile(dirs(root).heartbeat, '');
    await utimes(dirs(root).heartbeat, at, at);
  };
  const archive = async (name: string, content = 'x', mtime = NOW) => {
    const path = join(dirs(root).archives, name);
    await writeFile(path, content);
    await utimes(path, mtime, mtime);
  };

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'marie-ba-'));
    await ensureDirs(root);
    keyCount = 1;
    audits = [];
    now = NOW;
  });
  afterEach(async () => rm(root, { recursive: true, force: true }));

  it('is unavailable without a fresh heartbeat', async () => {
    expect(await service().serverView(true)).toBeNull();
    await heartbeat(new Date(NOW.getTime() - 31_000));
    expect(await service().serverView(true)).toBeNull();
    await heartbeat(new Date(NOW.getTime() - 20_000));
    expect(await service().serverView(true)).toEqual({ archives: [], job: null });
  });

  it('lists archives newest first with their kind, for the owner only; ignores other files', async () => {
    await heartbeat();
    await archive('marie-backup-20261218T100000Z-aaaaaaaa.tar.enc', 'abc', new Date('2026-12-18T10:00:00Z'));
    await archive('marie-before-restore-20261219T090000Z-bbbbbbbb.tar.enc', 'abcdef', new Date('2026-12-19T09:00:00Z'));
    await archive('marie-upload-20261219T095000Z-cccccccc.tar.enc', 'a', new Date('2026-12-19T09:50:00Z'));
    await archive('marie-backup-20261219T095000Z-cccccccc.tar.enc.partial');
    await archive('notes.txt');
    const view = await service().serverView(true);
    expect(view?.archives.map((a) => [a.name.replace(/-\d{8}T.*/u, ''), a.kind, a.sizeBytes])).toEqual([
      ['marie-upload', 'upload', 1],
      ['marie-before-restore', 'before_restore', 6],
      ['marie-backup', 'backup', 3],
    ]);
    expect((await service().serverView(false))?.archives).toEqual([]);
  });

  it('starts a job only for the owner, with a key, once at a time', async () => {
    await heartbeat();
    expect(await code(service().start(context('someone-else')))).toBe('403 not_installation_owner');
    keyCount = 0;
    expect(await code(service().start(context(OWNER)))).toBe('409 backup_key_missing');
    keyCount = 1;
    const job = await service().start(context(OWNER));
    expect(job).toMatchObject({ kind: 'backup', status: 'queued', step: null, archiveName: null, finishedAt: null, error: null });
    expect(await readdir(dirs(root).jobs)).toEqual([`${job.id}.json`]);
    expect(audits.map((a) => a.command)).toEqual(['installation.backup_start']);
    expect(await code(service().start(context(OWNER)))).toBe('409 backup_busy');
    expect((await service().serverView(true))?.job?.id).toBe(job.id);
  });

  it('refuses everything without the backup service', async () => {
    expect(await code(service().start(context(OWNER)))).toBe('409 backup_service_unavailable');
    expect(await code(service().openDownload(context(OWNER), 'marie-backup-20261218T100000Z-aaaaaaaa.tar.enc'))).toBe('409 backup_service_unavailable');
  });

  it('shows the running job, else the newest finished one of the last hour', async () => {
    await heartbeat();
    const base = { kind: 'backup', step: null, archiveName: null, error: null };
    await writeJsonAtomic(join(dirs(root).state, '11111111-1111-4111-8111-111111111111.json'), { ...base, id: '11111111-1111-4111-8111-111111111111', status: 'done', startedAt: '2026-12-19T08:00:00Z', finishedAt: '2026-12-19T08:05:00Z' });
    expect((await service().serverView(true))?.job).toBeNull();
    await writeJsonAtomic(join(dirs(root).state, '22222222-2222-4222-8222-222222222222.json'), { ...base, id: '22222222-2222-4222-8222-222222222222', status: 'failed', startedAt: '2026-12-19T09:30:00Z', finishedAt: '2026-12-19T09:31:00Z', error: { code: 'failed', changed: false } });
    expect((await service().serverView(true))?.job).toMatchObject({ id: '22222222-2222-4222-8222-222222222222', status: 'failed' });
    await writeJsonAtomic(join(dirs(root).state, '33333333-3333-4333-8333-333333333333.json'), { ...base, id: '33333333-3333-4333-8333-333333333333', status: 'running', step: 'files', startedAt: '2026-12-19T09:59:00Z', finishedAt: null });
    expect((await service().serverView(true))?.job).toMatchObject({ id: '33333333-3333-4333-8333-333333333333', status: 'running', step: 'files' });
  });

  it('refuses names that are not archives of the volume, whatever they try', async () => {
    await heartbeat();
    await archive('marie-backup-20261218T100000Z-aaaaaaaa.tar.enc');
    await writeFile(join(root, 'secret.tar.enc'), 'nope');
    await mkdir(join(root, 'outside'));
    await symlink(join(root, 'secret.tar.enc'), join(dirs(root).archives, 'marie-backup-20261218T100000Z-bbbbbbbb.tar.enc'));
    for (const name of [
      '../secret.tar.enc',
      '..%2Fsecret.tar.enc',
      '../heartbeat',
      'heartbeat',
      '/etc/passwd',
      'marie-backup-20261218T100000Z-aaaaaaaa.tar.enc/../../secret.tar.enc',
      'marie-backup-20261218T100000Z-AAAAAAAA.tar.enc',
      'marie-backup-20261218T100000Z-aaaaaaaa.tar.enc\n',
      'marie-backup-20261218T100000Z-aaaaaaaa.tar',
      'marie-backup-20261218T100000Z-aaaaaaaa.tar.enc.partial',
      'marie-other-20261218T100000Z-aaaaaaaa.tar.enc',
      '',
    ]) {
      expect(await code(service().openDownload(context(OWNER), name)), name).toBe('404 not_found');
      expect(await code(service().delete(context(OWNER), name)), name).toBe('404 not_found');
    }
    // A link in the folder is not followed.
    expect(await code(service().openDownload(context(OWNER), 'marie-backup-20261218T100000Z-bbbbbbbb.tar.enc'))).toBe('404 not_found');
    expect(await code(service().delete(context(OWNER), 'marie-backup-20261218T100000Z-bbbbbbbb.tar.enc'))).toBe('404 not_found');
    expect(audits).toEqual([]);
  });

  it('opens an archive for the owner only, and audits the name', async () => {
    await heartbeat();
    const name = 'marie-backup-20261218T100000Z-aaaaaaaa.tar.enc';
    await archive(name, 'hello');
    expect(await code(service().openDownload(context('someone-else'), name))).toBe('403 not_installation_owner');
    const { handle, sizeBytes } = await service().openDownload(context(OWNER), name);
    expect(sizeBytes).toBe(5);
    expect((await handle.readFile('utf8'))).toBe('hello');
    await handle.close();
    expect(audits).toEqual([{ command: 'installation.backup_download', input: { archiveName: name } }]);
  });

  it('deletes an archive for the owner only, and audits the name', async () => {
    await heartbeat();
    const name = 'marie-before-restore-20261218T100000Z-aaaaaaaa.tar.enc';
    await archive(name);
    expect(await code(service().delete(context('someone-else'), name))).toBe('403 not_installation_owner');
    await service().delete(context(OWNER), name);
    expect(await readdir(dirs(root).archives)).toEqual([]);
    expect(audits).toEqual([{ command: 'installation.backup_delete', input: { archiveName: name } }]);
    expect(await code(service().delete(context(OWNER), name))).toBe('404 not_found');
  });
});
