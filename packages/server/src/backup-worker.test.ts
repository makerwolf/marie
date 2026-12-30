import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readdir, readFile, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough, type Readable, type Writable } from 'node:stream';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ARCHIVE_NAME, asJobRequest, asJobState, dirs, ensureDirs, writeJsonAtomic, type JobRequest } from './backup-files.js';
import { BackupWorker, pgEnvironment, type ToolProcess, type ToolRunner, type WorkerKeys } from './backup-worker.js';

const ID = '11111111-1111-4111-8111-111111111111';
const request = (id = ID, extra: Partial<JobRequest> = {}): JobRequest => ({ id, kind: 'backup', requestedAt: '2026-12-19T10:00:00.000Z', requestedBy: 'user-1', ...extra });

interface Call {
  command: string;
  args: readonly string[];
  env: Readonly<Record<string, string>> | undefined;
}

/** Fake tools: each one writes a fixed text to stdout, reads its stdin to the end and exits with the status given for its name. */
class FakeRunner implements ToolRunner {
  readonly calls: Call[] = [];
  readonly statuses = new Map<string, number>();
  spawn(spec: { command: string; args: readonly string[]; env?: Readonly<Record<string, string>> }): ToolProcess {
    this.calls.push({ command: spec.command, args: spec.args, env: spec.env });
    const stdin = new PassThrough();
    const stdout = new PassThrough();
    stdin.resume();
    const label = spec.command === 'tar' ? (spec.args.includes('-C') ? (spec.args.includes('--exclude=.tmp-*') ? 'tar-files' : spec.args.includes('--exclude=.partial-*') ? 'tar-import' : 'tar-pack') : spec.args[1] === '-' ? 'tar-list-stdin' : 'tar-list') : spec.command;
    const text = { pg_dump: 'DUMP', 'tar-files': 'FILES', 'tar-pack': 'INNER', 'tar-import': 'IMPORT' }[label as string];
    const exit = new Promise<number>((resolve) => {
      setImmediate(() => {
        if (text !== undefined) stdout.write(text);
        stdout.end();
        const done = (): void => resolve(this.statuses.get(label) ?? 0);
        if (stdin.writableEnded) done();
        else stdin.on('finish', done);
      });
    });
    return { stdin, stdout, exit, kill: () => { stdout.end(); stdin.end(); } };
  }
}

const fakeKeys = (stored: boolean): WorkerKeys & { recorded: string[] } => ({
  recorded: [],
  exists: async () => stored,
  encrypt: async (input: Readable, output: Writable) => {
    if (!stored) return undefined;
    output.write('ENC:');
    for await (const chunk of input) output.write(chunk as Buffer);
    return 'abcd1234';
  },
  decrypt: async (input: Readable, output: Writable) => {
    if (!stored) return 'no_key';
    for await (const chunk of input) output.write(chunk as Buffer);
    return 'done';
  },
});

describe('BackupWorker', () => {
  let root: string;
  let filesDir: string;
  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'marie-bw-'));
    filesDir = join(root, 'files');
    await mkdir(filesDir);
    await ensureDirs(join(root, 'vol'));
  });
  afterEach(async () => rm(root, { recursive: true, force: true }));

  const importDir = (): string => join(root, 'imp');
  const make = (runner: FakeRunner, keys: WorkerKeys, recorded: Array<{ archiveName: string; fingerprint: string }> = [], withImportFolder = true, keepDays?: number | null) =>
    new BackupWorker({
      directory: join(root, 'vol'),
      filesDirectory: filesDir,
      ...(withImportFolder && { importDirectory: importDir() }),
      databaseAdminUrl: 'postgres://marie_admin:s3cret%2Fpw@postgres:5432/marie',
      runner,
      keys,
      record: async (run) => void recorded.push(run),
      ...(keepDays !== undefined && { keepDays: async () => keepDays }),
      clock: () => new Date('2026-12-19T10:00:05.000Z'),
      log: () => undefined,
    });
  const stateOf = async (id = ID) => asJobState(JSON.parse(await readFile(join(dirs(join(root, 'vol')).state, `${id}.json`), 'utf8')));
  const enqueue = (id = ID, extra: Partial<JobRequest> = {}) => writeJsonAtomic(join(dirs(join(root, 'vol')).jobs, `${id}.json`), request(id, extra));

  it('makes an encrypted archive, records it, and leaves no scratch and no request', async () => {
    const runner = new FakeRunner();
    const recorded: Array<{ archiveName: string; fingerprint: string }> = [];
    const worker = make(runner, fakeKeys(true), recorded);
    await enqueue();
    expect(await worker.tick()).toBe(true);

    const state = await stateOf();
    expect(state).toMatchObject({ status: 'done', step: null, error: null });
    expect(state?.archiveName).toMatch(ARCHIVE_NAME);
    const volume = join(root, 'vol');
    expect(await readdir(dirs(volume).archives)).toEqual([state?.archiveName]);
    expect(await readFile(join(dirs(volume).archives, state?.archiveName ?? ''), 'utf8')).toBe('ENC:INNER');
    expect(recorded).toEqual([{ archiveName: state?.archiveName, fingerprint: 'abcd1234' }]);
    expect(await readdir(dirs(volume).jobs)).toEqual([]);
    expect((await readdir(volume)).filter((n) => n.startsWith('.work-'))).toEqual([]);
    expect(await worker.tick()).toBe(false);
  });

  it('removes archives older than the setting, but not the newest made here, a file of another name, or anything while a request waits', async () => {
    const archives = dirs(join(root, 'vol')).archives;
    const put = async (name: string, day: string): Promise<string> => {
      await writeFile(join(archives, name), 'x');
      await utimes(join(archives, name), new Date(day), new Date(day));
      return name;
    };
    const newest = await put('marie-backup-20261001T000000Z-00000001.tar.enc', '2026-10-01T00:00:00Z');
    const safety = await put('marie-before-restore-20260901T000000Z-00000002.tar.enc', '2026-09-01T00:00:00Z');
    const upload = await put('marie-upload-20261110T000000Z-00000003.tar.enc', '2026-11-10T00:00:00Z');
    const recent = await put('marie-upload-20261215T000000Z-00000004.tar.enc', '2026-12-15T00:00:00Z');
    const foreign = await put('notes.txt', '2020-01-01T00:00:00Z');
    const worker = (keepDays?: number | null): BackupWorker => make(new FakeRunner(), fakeKeys(true), [], true, keepDays);
    for (const none of [undefined, null, 0]) expect(await worker(none).cleanUp()).toEqual([]);
    await enqueue();
    expect(await worker(30).cleanUp()).toEqual([]);
    await rm(join(dirs(join(root, 'vol')).jobs, `${ID}.json`));
    expect((await worker(30).cleanUp()).sort()).toEqual([safety, upload].sort());
    expect((await readdir(archives)).sort()).toEqual([newest, recent, foreign].sort());
  });

  it('looks for old archives by itself once it runs', async () => {
    const archives = dirs(join(root, 'vol')).archives;
    for (const n of [1, 2]) {
      const name = `marie-backup-2026010${n}T000000Z-0000000${n}.tar.enc`;
      await writeFile(join(archives, name), 'x');
      await utimes(join(archives, name), new Date(`2026-01-0${n}T00:00:00Z`), new Date(`2026-01-0${n}T00:00:00Z`));
    }
    const worker = make(new FakeRunner(), fakeKeys(true), [], true, 30);
    worker.start();
    await expect.poll(() => readdir(archives)).toEqual(['marie-backup-20260102T000000Z-00000002.tar.enc']);
    await worker.stop();
  });

  it('passes the password through the environment, never an argument', async () => {
    const runner = new FakeRunner();
    await enqueue();
    await make(runner, fakeKeys(true)).tick();
    const dump = runner.calls.find((c) => c.command === 'pg_dump');
    expect(dump?.env).toMatchObject({ PGHOST: 'postgres', PGUSER: 'marie_admin', PGPASSWORD: 's3cret/pw', PGDATABASE: 'marie' });
    expect(JSON.stringify(runner.calls.map((c) => c.args))).not.toContain('s3cret');
    expect(pgEnvironment('postgres://u:p@h/db').PGPORT).toBe('5432');
    const tarFiles = runner.calls.find((c) => c.args.includes('--exclude=.tmp-*'));
    expect(tarFiles?.args).toContain(filesDir);
  });

  it('fails with backup_key_missing before any tool runs', async () => {
    const runner = new FakeRunner();
    await enqueue();
    await make(runner, fakeKeys(false)).tick();
    expect(await stateOf()).toMatchObject({ status: 'failed', error: { code: 'backup_key_missing', changed: false } });
    expect(runner.calls).toEqual([]);
    expect(await readdir(dirs(join(root, 'vol')).archives)).toEqual([]);
  });

  it('fails with "failed" when the dump fails, without a key, password or tool output in the state', async () => {
    const runner = new FakeRunner();
    runner.statuses.set('pg_dump', 1);
    await enqueue();
    await make(runner, fakeKeys(true)).tick();
    const state = await stateOf();
    expect(state).toMatchObject({ status: 'failed', step: 'dump', error: { code: 'failed', changed: false }, archiveName: null });
    expect(JSON.stringify(state)).not.toContain('s3cret');
    expect(await readdir(dirs(join(root, 'vol')).archives)).toEqual([]);
    expect((await readdir(join(root, 'vol'))).filter((n) => n.startsWith('.work-'))).toEqual([]);
  });

  it('accepts a changed file during the tar (status 1) but not status 2', async () => {
    const runner = new FakeRunner();
    runner.statuses.set('tar-files', 1);
    await enqueue();
    await make(runner, fakeKeys(true)).tick();
    expect((await stateOf())?.status).toBe('done');

    const second = new FakeRunner();
    second.statuses.set('tar-files', 2);
    const other = '22222222-2222-4222-8222-222222222222';
    await enqueue(other);
    await make(second, fakeKeys(true)).tick();
    expect((await stateOf(other))?.status).toBe('failed');
  });

  it('removes leftovers at start and fails a job that was running', async () => {
    const volume = join(root, 'vol');
    const d = dirs(volume);
    await mkdir(join(volume, '.work-old'));
    await writeFile(join(volume, '.work-old', 'database.dump'), 'x');
    await writeFile(join(d.archives, 'marie-backup-20261219T100000Z-aaaaaaaa.tar.enc.partial'), 'x');
    await writeJsonAtomic(join(d.state, `${ID}.json`), { id: ID, kind: 'backup', status: 'running', step: 'files', archiveName: null, startedAt: '2026-12-19T09:00:00.000Z', finishedAt: null, error: null });
    await make(new FakeRunner(), fakeKeys(true)).recover();
    expect(await readdir(volume)).not.toContain('.work-old');
    expect(await readdir(d.archives)).toEqual([]);
    expect(await stateOf()).toMatchObject({ status: 'failed', error: { code: 'failed', changed: false } });
  });

  describe('with the exports of the old system', () => {
    it('adds import.tar between the files and the encryption when asked, leaving out partial exports and restore directories', async () => {
      const runner = new FakeRunner();
      await enqueue(ID, { includeImport: true });
      await make(runner, fakeKeys(true)).tick();
      expect(await stateOf()).toMatchObject({ status: 'done', error: null });
      const tar = runner.calls.find((c) => c.args.includes('--exclude=.partial-*'));
      expect(tar?.args).toEqual(expect.arrayContaining(['-C', importDir(), '--exclude=.partial-*', '--exclude=.restore-new-*', '--exclude=.restore-old-*']));
      expect(runner.calls.find((c) => c.command === 'tar' && c.args.includes('SHA256SUMS') && c.args.includes('-cf'))?.args).toEqual(['-C', expect.stringContaining('.work-'), '-cf', '-', 'database.dump', 'files.tar', 'import.tar', 'SHA256SUMS']);
      // a folder that did not exist is made (and archived empty)
      expect(existsSync(importDir())).toBe(true);
    });

    it('reports the step "import" while it runs', async () => {
      const steps: string[] = [];
      const runner = new FakeRunner();
      const worker = make(runner, fakeKeys(true));
      await enqueue(ID, { includeImport: true });
      const watch = setInterval(() => void stateOf().then((state) => state?.step != null && steps.at(-1) !== state.step && steps.push(state.step), () => undefined), 0);
      await worker.tick();
      clearInterval(watch);
      expect(steps).toContain('import');
    });

    it('leaves the import folder out by default', async () => {
      const runner = new FakeRunner();
      await enqueue();
      await make(runner, fakeKeys(true)).tick();
      expect(runner.calls.some((c) => c.args.includes('--exclude=.partial-*'))).toBe(false);
      expect(runner.calls.find((c) => c.command === 'tar' && c.args.includes('SHA256SUMS') && c.args.includes('-cf'))?.args).not.toContain('import.tar');
      expect(existsSync(importDir())).toBe(false);
    });

    it('fails with import_not_available when asked on a worker without an import folder, before any tool runs', async () => {
      const runner = new FakeRunner();
      await enqueue(ID, { includeImport: true });
      await make(runner, fakeKeys(true), [], false).tick();
      expect(await stateOf()).toMatchObject({ status: 'failed', error: { code: 'import_not_available', changed: false } });
      expect(runner.calls).toEqual([]);
    });

    it('fails when the tar of the import folder fails (status 2) and accepts a changed file (status 1)', async () => {
      const runner = new FakeRunner();
      runner.statuses.set('tar-import', 2);
      await enqueue(ID, { includeImport: true });
      await make(runner, fakeKeys(true)).tick();
      expect(await stateOf()).toMatchObject({ status: 'failed', step: 'import', error: { code: 'failed', changed: false } });
      expect(await readdir(dirs(join(root, 'vol')).archives)).toEqual([]);

      const second = new FakeRunner();
      second.statuses.set('tar-import', 1);
      const other = '22222222-2222-4222-8222-222222222222';
      await enqueue(other, { includeImport: true });
      await make(second, fakeKeys(true)).tick();
      expect((await stateOf(other))?.status).toBe('done');
    });

    it('reads includeImport strictly: only a boolean', async () => {
      expect(asJobRequest({ ...request(), includeImport: true })).toMatchObject({ includeImport: true });
      expect(asJobRequest({ ...request(), includeImport: false })?.includeImport).toBeUndefined();
      expect(asJobRequest(request())?.includeImport).toBeUndefined();
      for (const bad of ['true', 1, null, {}]) expect(asJobRequest({ ...request(), includeImport: bad })).toBeUndefined();
    });
  });

  it('touches its heartbeat', async () => {
    await make(new FakeRunner(), fakeKeys(true)).heartbeat();
    expect(await readdir(join(root, 'vol'))).toContain('heartbeat');
  });
});
