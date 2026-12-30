import fs from 'node:fs';
import { mkdir, mkdtemp, readdir, readFile, rm, symlink, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { PassThrough, Readable } from 'node:stream';
import type { UnitOfWork } from '@marie/core';
import type { PgBackupKeyStore } from '@marie/db';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ARCHIVE_NAME, dirs, ensureDirs, writeJsonAtomic } from '../backup-files.js';
import { openRestoreKeys } from '../backup-restore-keys.js';
import type { SignedInContext } from './auth-service.js';
import { BackupArchiveService } from './backup-archive-service.js';
import { HttpError } from './http.js';
import { SecretBox } from './secret-box.js';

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
  const service = (extra: Partial<ConstructorParameters<typeof BackupArchiveService>[0]> = {}) =>
    new BackupArchiveService({ directory: root, store, unitOfWork, clock: () => now, auth: { reauthenticate: async () => undefined }, ...extra });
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
    expect(await service().serverView(true)).toEqual({ archives: [], job: null, importFolder: false });
    expect((await service({ importFolder: true }).serverView(true))?.importFolder).toBe(true);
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

  it('asks for the exports of the old system only when the server has an import folder', async () => {
    await heartbeat();
    expect(await code(service().start(context(OWNER), { includeImport: true }))).toBe('409 import_not_available');
    expect(await readdir(dirs(root).jobs)).toEqual([]);
    const job = await service({ importFolder: true }).start(context(OWNER), { includeImport: true });
    expect(JSON.parse(await readFile(join(dirs(root).jobs, `${job.id}.json`), 'utf8'))).toMatchObject({ kind: 'backup', includeImport: true });
    expect(audits.at(-1)).toMatchObject({ command: 'installation.backup_start', input: { includeImport: true } });
  });

  it('writes no includeImport into a request that does not ask for it', async () => {
    await heartbeat();
    const job = await service({ importFolder: true }).start(context(OWNER), { includeImport: false });
    expect(JSON.parse(await readFile(join(dirs(root).jobs, `${job.id}.json`), 'utf8'))).not.toHaveProperty('includeImport');
    await rm(join(dirs(root).jobs, `${job.id}.json`));
    const plain = await service({ importFolder: true }).start(context(OWNER));
    expect(JSON.parse(await readFile(join(dirs(root).jobs, `${plain.id}.json`), 'utf8'))).not.toHaveProperty('includeImport');
  });

  it('shows a person who is not the owner that the service runs, and nothing of its jobs or its folders', async () => {
    await heartbeat();
    await service().start(context(OWNER));
    expect(await service({ importFolder: true }).serverView(false)).toEqual({ archives: [], job: null, importFolder: false });
    expect((await service().serverView(true))?.job).toMatchObject({ status: 'queued' });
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

  it('deletes nothing while a job is queued or running', async () => {
    await heartbeat();
    const name = 'marie-backup-20261218T100000Z-aaaaaaaa.tar.enc';
    await archive(name);
    await service().start(context(OWNER));
    expect(await code(service().delete(context(OWNER), name))).toBe('409 backup_busy');
    expect(await readdir(dirs(root).archives)).toEqual([name]);
  });
  describe('upload', () => {
    const bodyOf = (...parts: string[]): Readable => Readable.from(parts.map((part) => Buffer.from(part)));
    const names = async () => (await readdir(dirs(root).archives)).sort();

    it('stores an archive that starts with the magic under a name of its own, and audits it', async () => {
      await heartbeat();
      const view = await service().upload(context(OWNER), bodyOf('MARIE', 'BK1', ' the rest'), 17, 'my%20file.tar.enc');
      expect(view).toMatchObject({ kind: 'upload', sizeBytes: 17 });
      expect(view.name).toMatch(ARCHIVE_NAME);
      expect(await names()).toEqual([view.name]);
      expect(await readFile(join(dirs(root).archives, view.name), 'utf8')).toBe('MARIEBK1 the rest');
      expect(audits).toEqual([{ command: 'installation.backup_upload', input: { archiveName: view.name, fileName: 'my%20file.tar.enc' } }]);
    });

    it('is for the owner only and needs the service', async () => {
      expect(await code(service().upload(context(OWNER), bodyOf('MARIEBK1'), undefined, undefined))).toBe('409 backup_service_unavailable');
      await heartbeat();
      expect(await code(service().upload(context('someone-else'), bodyOf('MARIEBK1'), undefined, undefined))).toBe('403 not_installation_owner');
      expect(await names()).toEqual([]);
    });

    it('refuses a file without the magic, an empty one and a short one, and leaves nothing', async () => {
      await heartbeat();
      for (const body of [bodyOf('plain tar content'), bodyOf(''), bodyOf('MARIE')]) {
        expect(await code(service().upload(context(OWNER), body, undefined, undefined))).toBe('400 not_a_backup');
      }
      expect(await names()).toEqual([]);
      expect(audits).toEqual([]);
    });

    it('leaves nothing either when the file is still being opened at the refusal', async () => {
      await heartbeat();
      // A busy machine: the write stream's file opens only after the refusal is known.
      const realOpen = fs.open;
      const slow = vi.spyOn(fs, 'open').mockImplementation(((...args: Parameters<typeof realOpen>) => void setTimeout(() => realOpen(...args), 50)) as typeof realOpen);
      try {
        expect(await code(service().upload(context(OWNER), bodyOf('plain tar content'), undefined, undefined))).toBe('400 not_a_backup');
        expect(slow).toHaveBeenCalledOnce();
        await new Promise((resolve) => setTimeout(resolve, 100));
      } finally {
        slow.mockRestore();
      }
      expect(await names()).toEqual([]);
    });

    it('refuses an archive above the limit, declared or not, and removes the partial file', async () => {
      await heartbeat();
      const small = { uploadMaxBytes: 20 };
      expect(await code(service(small).upload(context(OWNER), bodyOf('MARIEBK1'), 21, undefined))).toBe('413 too_large');
      expect(await code(service(small).upload(context(OWNER), bodyOf('MARIEBK1', ' 123456', '7890123456'), undefined, undefined))).toBe('413 too_large');
      expect(await names()).toEqual([]);
      expect((await service(small).upload(context(OWNER), bodyOf('MARIEBK1', ' 12345678901'), 20, undefined)).sizeBytes).toBe(20);
    });

    it('refuses while a job runs, or another upload is under way', async () => {
      await heartbeat();
      const id = '33333333-3333-4333-8333-333333333333';
      await writeJsonAtomic(join(dirs(root).state, `${id}.json`), { id, kind: 'backup', status: 'running', step: 'dump', archiveName: null, startedAt: NOW.toISOString(), finishedAt: null, error: null });
      expect(await code(service().upload(context(OWNER), bodyOf('MARIEBK1'), undefined, undefined))).toBe('409 backup_busy');
      await rm(join(dirs(root).state, `${id}.json`));
      const slow = new PassThrough();
      const first = service();
      const pending = first.upload(context(OWNER), slow, undefined, undefined);
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(await code(first.upload(context(OWNER), bodyOf('MARIEBK1'), undefined, undefined))).toBe('409 backup_busy');
      slow.end('MARIEBK1');
      await pending;
      expect(await names()).toHaveLength(1);
    });

    it('removes the partial file when the connection breaks off', async () => {
      await heartbeat();
      const broken = new PassThrough();
      const pending = service().upload(context(OWNER), broken, undefined, undefined);
      broken.write('MARIEBK1 half');
      await new Promise((resolve) => setTimeout(resolve, 10));
      broken.destroy();
      expect(await code(pending)).toBe('400 upload_interrupted');
      expect(await names()).toEqual([]);
    });
  });

  describe('restore', () => {
    const NAME = 'marie-backup-20261218T100000Z-aaaaaaaa.tar.enc';
    const input = { archiveName: NAME, currentPassword: 'pw', code: '123456', address: '127.0.0.1' };
    let reauthentications: number;
    let started: string[];
    const restoring = (failReauthentication = false) =>
      service({
        auth: {
          reauthenticate: async () => {
            reauthentications += 1;
            if (failReauthentication) throw new HttpError(403, 'reauthentication_failed', 'No.');
          },
        },
        onRestoreStart: (id) => void started.push(id),
      });
    beforeEach(() => {
      reauthentications = 0;
      started = [];
    });

    it('writes a request for the worker after the owner confirmed, audits it and tells the watcher', async () => {
      await heartbeat();
      await archive(NAME);
      const job = await restoring().restoreStart(context(OWNER), input);
      expect(job).toMatchObject({ kind: 'restore', status: 'queued', archiveName: NAME });
      const request = JSON.parse(await readFile(join(dirs(root).jobs, `${job.id}.json`), 'utf8')) as Record<string, unknown>;
      expect(request).toMatchObject({ id: job.id, kind: 'restore', archiveName: NAME, requestedBy: OWNER });
      expect(audits).toEqual([{ command: 'installation.restore_start', input: { archiveName: NAME } }]);
      expect(started).toEqual([job.id]);
      expect(reauthentications).toBe(1);
      expect(await code(restoring().restoreStart(context(OWNER), input))).toBe('409 backup_busy');
    });

    it('checks the owner, the service, the archive and busy before it asks for the password, and then the password', async () => {
      expect(await code(restoring().restoreStart(context(OWNER), input))).toBe('409 backup_service_unavailable');
      await heartbeat();
      expect(await code(restoring().restoreStart(context('someone-else'), input))).toBe('403 not_installation_owner');
      expect(await code(restoring().restoreStart(context(OWNER), input))).toBe('404 backup_not_found');
      for (const archiveName of ['../x', 'heartbeat', `${NAME}.partial`, '']) {
        expect(await code(restoring().restoreStart(context(OWNER), { ...input, archiveName })), archiveName).toBe('404 backup_not_found');
      }
      await archive(NAME);
      expect(reauthentications).toBe(0);
      expect(await code(restoring(true).restoreStart(context(OWNER), input))).toBe('403 reauthentication_failed');
      expect(await readdir(dirs(root).jobs)).toEqual([]);
      expect(audits).toEqual([]);
      expect(started).toEqual([]);
    });

    it('reads the state of a restore without a session or a database, by its id, for restores only', async () => {
      const id = '44444444-4444-4444-8444-444444444444';
      const backup = '55555555-5555-4555-8555-555555555555';
      const noStore = { owner: async () => { throw new Error('no database here'); }, status: async () => { throw new Error('no database here'); } } as unknown as PgBackupKeyStore;
      const bare = new BackupArchiveService({ directory: root, store: noStore, unitOfWork, clock: () => now, auth: { reauthenticate: async () => undefined } });
      await writeJsonAtomic(join(dirs(root).state, `${id}.json`), { id, kind: 'restore', status: 'running', step: 'swap', archiveName: NAME, startedAt: NOW.toISOString(), finishedAt: null, error: null });
      await writeJsonAtomic(join(dirs(root).state, `${backup}.json`), { id: backup, kind: 'backup', status: 'running', step: 'dump', archiveName: null, startedAt: NOW.toISOString(), finishedAt: null, error: null });
      expect(await bare.restoreJob(id)).toMatchObject({ id, kind: 'restore', status: 'running', step: 'swap' });
      expect(await code(bare.restoreJob(backup))).toBe('404 not_found');
      expect(await code(bare.restoreJob('66666666-6666-4666-8666-666666666666'))).toBe('404 not_found');
      expect(await code(bare.restoreJob('../state/' + id))).toBe('404 not_found');
    });

    it('shows a restore job as the job of the page, and a queued one before the worker took it', async () => {
      await heartbeat();
      await archive(NAME);
      const job = await restoring().restoreStart(context(OWNER), input);
      expect((await service().serverView(true))?.job).toMatchObject({ id: job.id, kind: 'restore', status: 'queued', archiveName: NAME });
      expect(await service().restoreJob(job.id)).toMatchObject({ id: job.id, status: 'queued' });
    });

    it('gives the last restore from the database', async () => {
      const last = { finishedAt: new Date('2026-12-19T09:00:00Z'), archiveName: NAME };
      const withStore = (value: typeof last | null) => service({ store: { owner: async () => OWNER, status: async () => ({ keyCount }), lastRestore: async () => value } as unknown as PgBackupKeyStore });
      expect(await withStore(last).lastRestore()).toEqual({ finishedAt: '2026-12-19T09:00:00.000Z', archiveName: NAME });
      expect(await withStore(null).lastRestore()).toBeNull();
    });
  });

  describe('restore during setup', () => {
    const NAME = 'marie-upload-20261218T100000Z-aaaaaaaa.tar.enc';
    const box = new SecretBox(randomBytes(32));
    const backupKey = randomBytes(32);
    const secretKey = randomBytes(32);
    const input = { archiveName: NAME, backupKey: backupKey.toString('base64'), secretKey: secretKey.toString('base64') };
    let started: string[];
    // The setup routes need no person and no database: the store would throw.
    const noStore = { owner: async () => { throw new Error('no database here'); }, status: async () => { throw new Error('no database here'); } } as unknown as PgBackupKeyStore;
    const setup = (extra: Partial<ConstructorParameters<typeof BackupArchiveService>[0]> = {}) =>
      new BackupArchiveService({ directory: root, store: noStore, unitOfWork, clock: () => now, auth: { reauthenticate: async () => undefined }, secrets: box, onRestoreStart: (id) => void started.push(id), ...extra });
    beforeEach(() => {
      started = [];
    });

    it('says whether the worker is there', async () => {
      expect(await setup().setupRestoreState()).toBe('starting');
      await heartbeat();
      expect(await setup().setupRestoreState()).toBe('available');
    });

    it('lists the archives of the volume, and needs the worker', async () => {
      expect(await code(setup().setupArchives())).toBe('409 backup_service_unavailable');
      await heartbeat();
      await archive(NAME, 'abc');
      expect((await setup().setupArchives()).map((a) => [a.name, a.kind, a.sizeBytes])).toEqual([[NAME, 'upload', 3]]);
    });

    it('stores an upload without a person and audits nothing; refuses a file that is not an archive', async () => {
      await heartbeat();
      const view = await setup().setupUpload(Readable.from([Buffer.from('MARIEBK1 rest')]), 13);
      expect(view).toMatchObject({ kind: 'upload', sizeBytes: 13 });
      expect(await code(setup().setupUpload(Readable.from([Buffer.from('plain')]), undefined))).toBe('400 not_a_backup');
      expect(audits).toEqual([]);
      expect(await readdir(dirs(root).archives)).toEqual([view.name]);
    });

    it('writes a request with the keys sealed for the job, never in the clear, and tells the watcher', async () => {
      await heartbeat();
      await archive(NAME);
      const job = await setup().setupRestoreStart({ ...input, backupKey: ` ${backupKey.toString('base64').slice(0, 20)}\n ${backupKey.toString('base64').slice(20)} ` });
      expect(job).toMatchObject({ kind: 'restore', status: 'queued', archiveName: NAME, error: null });
      expect(JSON.stringify(job)).not.toContain('sealedKeys');
      const text = await readFile(join(dirs(root).jobs, `${job.id}.json`), 'utf8');
      const request = JSON.parse(text) as { requestedBy: unknown; sealedKeys: string };
      expect(request).toMatchObject({ id: job.id, kind: 'restore', archiveName: NAME, requestedBy: null });
      for (const key of [backupKey, secretKey]) {
        expect(text).not.toContain(key.toString('base64'));
        expect(text).not.toContain(key.toString('hex'));
      }
      const opened = openRestoreKeys(box, job.id, request.sealedKeys);
      expect(opened.backupKey.equals(backupKey) && opened.secretKey.equals(secretKey)).toBe(true);
      expect(() => openRestoreKeys(box, '77777777-7777-4777-8777-777777777777', request.sealedKeys)).toThrow();
      expect(started).toEqual([job.id]);
      expect(audits).toEqual([]);
      expect(await setup().restoreInProgress()).toBe(true);
      expect(await code(setup().setupRestoreStart(input))).toBe('409 backup_busy');
      expect(await code(setup().setupUpload(Readable.from([Buffer.from('MARIEBK1')]), undefined))).toBe('409 backup_busy');
    });

    it('refuses keys that are not 32 bytes of base64 before anything else, naming which one', async () => {
      for (const bad of ['', 'abc', backupKey.toString('hex'), `${backupKey.toString('base64')}A`, backupKey.subarray(0, 31).toString('base64'), 'x'.repeat(44)]) {
        expect(await code(setup().setupRestoreStart({ ...input, backupKey: bad })), bad).toBe('400 invalid_backup_key');
        expect(await code(setup().setupRestoreStart({ ...input, secretKey: bad })), bad).toBe('400 invalid_secret_key');
      }
      expect(await readdir(dirs(root).jobs)).toEqual([]);
    });

    it('checks the service and the archive, and leaves the archive after a refusal', async () => {
      expect(await code(setup().setupRestoreStart(input))).toBe('409 backup_service_unavailable');
      await heartbeat();
      expect(await code(setup().setupRestoreStart(input))).toBe('404 backup_not_found');
      for (const archiveName of ['../x', 'heartbeat', `${NAME}.partial`, '']) {
        expect(await code(setup().setupRestoreStart({ ...input, archiveName })), archiveName).toBe('404 backup_not_found');
      }
      expect(await code(setup({ secrets: undefined as never }).setupRestoreStart(input))).toBe('409 backup_service_unavailable');
      await archive(NAME);
      await setup().setupRestoreStart(input);
      expect(await readdir(dirs(root).archives)).toEqual([NAME]);
    });

    it('knows a running restore from a running backup', async () => {
      await heartbeat();
      expect(await setup().restoreInProgress()).toBe(false);
      const id = '88888888-8888-4888-8888-888888888888';
      await writeJsonAtomic(join(dirs(root).state, `${id}.json`), { id, kind: 'backup', status: 'running', step: 'dump', archiveName: null, startedAt: NOW.toISOString(), finishedAt: null, error: null });
      expect(await setup().restoreInProgress()).toBe(false);
      await writeJsonAtomic(join(dirs(root).state, `${id}.json`), { id, kind: 'restore', status: 'running', step: 'open', archiveName: NAME, startedAt: NOW.toISOString(), finishedAt: null, error: null });
      expect(await setup().restoreInProgress()).toBe(true);
      await writeJsonAtomic(join(dirs(root).state, `${id}.json`), { id, kind: 'restore', status: 'failed', step: 'open', archiveName: NAME, startedAt: NOW.toISOString(), finishedAt: NOW.toISOString(), error: { code: 'failed', changed: false } });
      expect(await setup().restoreInProgress()).toBe(false);
    });
  });
});
