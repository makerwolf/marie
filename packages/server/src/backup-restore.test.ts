import { createHash, randomBytes } from 'node:crypto';
import { createWriteStream, existsSync } from 'node:fs';
import { chmod, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough, Readable, type Writable } from 'node:stream';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { encryptBackupStream } from './backup-crypto.js';
import { asJobState, dirs, ensureDirs, quietFile, writeJsonAtomic, type JobRequest } from './backup-files.js';
import { openRestoreKeys, sealRestoreKeys } from './backup-restore-keys.js';
import type { RestoreOptions, StagingDatabase } from './backup-restore.js';
import { SecretBox } from './web/secret-box.js';
import { BackupWorker, type ToolProcess, type ToolRunner, type WorkerKeys } from './backup-worker.js';

const ID = '11111111-1111-4111-8111-111111111111';
const ARCHIVE = 'marie-upload-20261219T100000Z-aaaaaaaa.tar.enc';
const sha = (text: string): string => createHash('sha256').update(text).digest('hex');
const request = (): JobRequest => ({ id: ID, kind: 'restore', requestedAt: '2026-12-19T10:00:00.000Z', requestedBy: 'user-1', archiveName: ARCHIVE });

interface Spec {
  readonly command: string;
  readonly args: readonly string[];
  readonly env?: Readonly<Record<string, string>>;
}
interface Call extends Spec {
  label: string;
  step: string | null;
}
interface Behaviour {
  status?: number;
  stdout?: string;
  effect?: (spec: Spec) => Promise<void> | void;
}

/** Fake tools; each call is named by `label`, its behaviour may be set per label, and a call remembers the step the job was at. */
class FakeRunner implements ToolRunner {
  readonly calls: Call[] = [];
  readonly behaviour = new Map<string, Behaviour>();
  constructor(private readonly stateOf: () => Promise<string | null>, private readonly defaults: (label: string, spec: Spec) => Behaviour) {}

  static label(spec: Spec): string {
    const { command, args } = spec;
    const sql = args.filter((_, i) => args[i - 1] === '-c').join(' ; ');
    if (command === 'psql') {
      if (sql.includes('CREATE DATABASE')) return 'psql-create';
      if (sql.includes('RENAME TO marie') && sql.includes('pg_terminate_backend')) return 'psql-swap';
      if (sql.includes('RENAME TO marie') && !sql.includes('pg_terminate_backend')) return 'psql-rollback';
      if (sql.includes('marie_restore_old')) return 'psql-drop-old';
      return 'psql-drop-staging';
    }
    if (command === 'pg_restore') return args.includes('--list') ? (spec.env?.['PGDATABASE'] === 'postgres' ? 'pg_restore-list-dump' : 'pg_restore-list') : 'pg_restore-staging';
    if (command === 'pg_dump') return 'pg_dump';
    if (command === 'tar') {
      if (args.includes('--no-same-owner')) return args[1]?.includes('/imp/') ? 'tar-extract-import' : 'tar-extract-files';
      if (args.includes('database.dump') && args.includes('-xf')) return 'tar-unpack';
      if (args.includes('--exclude=.tmp-*')) return 'tar-files';
      if (args.includes('--exclude=.partial-*')) return 'tar-import';
      if (args[0] === '-tf' && args[1]?.endsWith('import.tar')) return args[1].includes('safety') ? 'import-list' : 'import-names';
      if (args[0] === '-tvf' && args[1]?.endsWith('import.tar')) return 'import-kinds';
      if (args[0] === '-tf' && args[1]?.endsWith('files.tar') && args.length === 2) return args[1].includes('.work-') && !args[1].includes('safety') ? 'tar-names' : 'tar-list';
      if (args[0] === '-tvf') return 'tar-kinds';
      if (args[0] === '-tf' && args[1] === '-') return 'tar-list-stdin';
      if (args.includes('SHA256SUMS') && args.includes('-cf')) return 'tar-pack';
      return 'tar-list';
    }
    return command;
  }

  spawn(spec: Spec): ToolProcess {
    const label = FakeRunner.label(spec);
    const stdin = new PassThrough();
    const stdout = new PassThrough();
    stdin.resume();
    const exit = new Promise<number>((resolve) => {
      setImmediate(() => {
        void (async () => {
          const call: Call = { ...spec, label, step: await this.stateOf() };
          this.calls.push(call);
          const behaviour = { ...this.defaults(label, spec), ...this.behaviour.get(label) };
          await behaviour.effect?.(spec);
          if (behaviour.stdout !== undefined) stdout.write(behaviour.stdout);
          stdout.end();
          const done = (): void => resolve(behaviour.status ?? 0);
          if (stdin.writableEnded) done();
          else stdin.on('finish', done);
        })();
      });
    });
    return { stdin, stdout, exit, kill: () => { stdout.end(); stdin.end(); } };
  }
}

describe('the restore job of the backup worker', () => {
  let root: string;
  let volume: string;
  let filesDir: string;
  let staging: string[];
  let stagingOverrides: Partial<StagingDatabase>;
  let live: string[];
  let recorded: string[];
  let keysOpen: 'yes' | 'no_key' | 'throws' | 'none_stored';
  let runner: FakeRunner;
  let quietAfterMs: number | undefined;
  let archiveContent: string;
  let sums: string;
  let kindsText: string;
  let namesText: string;
  let importDir: string;
  /** The archive holds `import.tar`. */
  let withImport: boolean;
  /** The worker has an import folder. */
  let workerImport: boolean;
  let importNames: string;
  let importKinds: string;
  let importSum: string;

  const stateOf = async (): Promise<ReturnType<typeof asJobState>> => {
    try {
      return asJobState(JSON.parse(await readFile(join(dirs(volume).state, `${ID}.json`), 'utf8')));
    } catch {
      return undefined;
    }
  };

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'marie-rs-'));
    volume = join(root, 'vol');
    filesDir = join(root, 'files');
    await mkdir(filesDir);
    importDir = join(root, 'imp');
    await mkdir(join(importDir, 'org-1', 'export-a'), { recursive: true });
    await writeFile(join(importDir, 'org-1', 'export-a', 'live-export.json'), 'live export');
    withImport = false;
    workerImport = true;
    importNames = './org-2/\n./org-2/restored-export.json\n';
    importKinds = 'drwx------ 0/0 0 d t ./org-2/\n-rw-r--r-- 0/0 9 d t ./org-2/restored-export.json\n';
    importSum = sha('IMPORT');
    await ensureDirs(volume);
    await writeFile(join(dirs(volume).archives, ARCHIVE), 'MARIEBK1 not really');
    await writeFile(join(filesDir, 'live.txt'), 'live');
    await mkdir(join(filesDir, 'dir'));
    await writeFile(join(filesDir, 'dir', 'inner'), 'inner');
    staging = [];
    stagingOverrides = {};
    live = [];
    recorded = [];
    keysOpen = 'yes';
    restoreExtra = {};
    quietAfterMs = 20;
    archiveContent = 'MARIEBK1 not really';
    sums = `${sha('DUMP')}  database.dump\n${sha('FILES')}  files.tar\n`;
    kindsText = '-rw-r--r-- 0/0 3 2026-12-19 10:00 ./restored.txt\ndrwx------ 0/0 0 2026-12-19 10:00 ./sub/\n';
    namesText = './restored.txt\n./sub/\n';
    runner = new FakeRunner(
      async () => (await stateOf())?.step ?? null,
      (label, spec) => {
        switch (label) {
          case 'tar-unpack':
            return {
              // GNU tar names a member that is not there ("Not found in archive") and ends with 2, after it extracted the others.
              status: withImport ? 0 : 2,
              effect: async () => {
                const work = spec.args[1] as string;
                await writeFile(join(work, 'database.dump'), 'DUMP');
                await writeFile(join(work, 'files.tar'), 'FILES');
                if (withImport) await writeFile(join(work, 'import.tar'), 'IMPORT');
                await writeFile(join(work, 'SHA256SUMS'), withImport ? `${sums}${importSum}  import.tar\n` : sums);
              },
            };
          case 'import-names':
            return { stdout: importNames };
          case 'import-kinds':
            return { stdout: importKinds };
          case 'tar-import':
            return { stdout: 'IMPORT2' };
          case 'tar-extract-import':
            return {
              effect: async () => {
                const target = spec.args[1] as string;
                await mkdir(join(target, 'org-2'));
                await writeFile(join(target, 'org-2', 'restored-export.json'), 'restored export');
              },
            };
          case 'tar-names':
            return { stdout: namesText };
          case 'tar-kinds':
            return { stdout: kindsText };
          case 'pg_dump':
            return { stdout: 'DUMP2' };
          case 'tar-files':
            return { stdout: 'FILES2' };
          case 'tar-pack':
            return { stdout: 'INNER' };
          case 'tar-extract-files':
            return {
              effect: async () => {
                const target = spec.args[1] as string;
                await writeFile(join(target, 'restored.txt'), 'restored');
                await mkdir(join(target, 'sub'));
                await writeFile(join(target, 'sub', 'deep'), 'deep');
              },
            };
          default:
            return {};
        }
      },
    );
  });
  afterEach(async () => rm(root, { recursive: true, force: true }));

  const keys = (): WorkerKeys => ({
    exists: async () => keysOpen !== 'none_stored',
    encrypt: async (input: Readable, output: Writable) => {
      output.write('ENC:');
      for await (const chunk of input) output.write(chunk as Buffer);
      return 'abcd1234';
    },
    decrypt: async (input: Readable, output: Writable) => {
      if (keysOpen === 'no_key') return 'no_key';
      if (keysOpen === 'throws') throw new Error('no key opens it');
      input.resume();
      output.write('PLAIN');
      return 'done';
    },
  });

  const stagingDb = (): StagingDatabase => ({
    schemaMigrations: async () => {
      staging.push('schemaMigrations');
      return ['0001_a.sql', '0002_b.sql'];
    },
    migrate: async () => void staging.push('migrate'),
    reseal: async () => {
      staging.push('reseal');
      return 'done';
    },
    endSessions: async () => void staging.push('endSessions'),
    recordRestore: async (run) => void staging.push(`record:${run.archiveName}:${run.requestedBy}${run.secretKeyChanged ? ':key-changed' : ''}`),
    close: async () => void staging.push('close'),
    ...stagingOverrides,
  });

  let restoreExtra: Partial<RestoreOptions> = {};
  const make = (): BackupWorker =>
    new BackupWorker({
      directory: volume,
      filesDirectory: filesDir,
      ...(workerImport && { importDirectory: importDir }),
      databaseAdminUrl: 'postgres://marie_admin:s3cret@postgres:5432/marie',
      runner,
      keys: keys(),
      record: async (run) => void recorded.push(run.archiveName),
      clock: () => new Date('2026-12-19T10:00:05.000Z'),
      log: () => undefined,
      restore: {
        shippedMigrations: async () => ['0001_a.sql', '0002_b.sql', '0003_c.sql'],
        openStaging: () => stagingDb(),
        liveDatabase: { release: async () => void live.push('release'), reopen: () => void live.push('reopen') },
        quietTimeoutMs: 400,
        quietPollMs: 5,
        ...restoreExtra,
      },
    });

  /** The web server's part: it writes the quiet file once the job waits for it. */
  const serverGoesQuiet = (): void => {
    if (quietAfterMs === undefined) return;
    const mine = volume;
    void (async () => {
      for (let i = 0; i < 400; i += 1) {
        const state = asJobState(await readFile(join(dirs(mine).state, `${ID}.json`), 'utf8').then((text) => JSON.parse(text) as unknown, () => undefined));
        if (state?.step === 'waiting_for_server') {
          await writeFile(quietFile(mine, ID), '').catch(() => undefined);
          return;
        }
        await new Promise((resolve) => setTimeout(resolve, 5));
      }
    })();
  };

  const run = async (): Promise<NonNullable<ReturnType<typeof asJobState>>> => {
    await writeJsonAtomic(join(dirs(volume).jobs, `${ID}.json`), request());
    serverGoesQuiet();
    await make().tick();
    return (await stateOf()) as NonNullable<ReturnType<typeof asJobState>>;
  };
  const labels = (): string[] => runner.calls.map((c) => c.label);
  const nothingLeft = async (): Promise<void> => {
    expect((await readdir(filesDir)).filter((n) => n.startsWith('.restore-'))).toEqual([]);
    expect((await readdir(importDir)).filter((n) => n.startsWith('.restore-'))).toEqual([]);
    expect((await readdir(volume)).filter((n) => n.startsWith('.work-'))).toEqual([]);
    expect(existsSync(quietFile(volume, ID))).toBe(false);
  };
  const liveUntouched = async (): Promise<void> => {
    expect((await readdir(filesDir)).sort()).toEqual(['dir', 'live.txt']);
    expect(await readFile(join(filesDir, 'live.txt'), 'utf8')).toBe('live');
    expect(await readFile(join(filesDir, 'dir', 'inner'), 'utf8')).toBe('inner');
    await importUntouched();
  };
  const importUntouched = async (): Promise<void> => {
    expect((await readdir(importDir)).sort()).toEqual(['org-1']);
    expect(await readFile(join(importDir, 'org-1', 'export-a', 'live-export.json'), 'utf8')).toBe('live export');
  };

  it('restores: in this order, with the staging steps, the safety backup and the swap', async () => {
    const state = await run();
    expect(state).toMatchObject({ status: 'done', step: null, error: null, archiveName: ARCHIVE });
    expect(labels()).toEqual([
      'tar-unpack',
      'tar-names',
      'tar-kinds',
      'pg_restore-list-dump',
      // the safety backup
      'pg_dump',
      'tar-files',
      'pg_restore-list',
      'tar-list',
      'tar-pack',
      'tar-list-stdin',
      'psql-create',
      'pg_restore-staging',
      'tar-extract-files',
      'psql-swap',
      'psql-drop-old',
    ]);
    expect(runner.calls.map((c) => c.step)).toEqual([
      'open', 'open', 'open', 'open',
      'safety_backup', 'safety_backup', 'safety_backup', 'safety_backup', 'safety_backup', 'safety_backup',
      'database', 'database', 'files', 'swap', 'swap',
    ]);
    expect(staging).toEqual(['schemaMigrations', 'migrate', 'reseal', 'endSessions', `record:${ARCHIVE}:user-1`, 'close']);
    expect(live).toEqual(['release', 'reopen']);
    expect(recorded).toHaveLength(1);
    expect(recorded[0]).toMatch(/^marie-before-restore-\d{8}T\d{6}Z-[0-9a-f]{8}\.tar\.enc$/u);
    expect(await readdir(dirs(volume).archives)).toContain(recorded[0]);
    const create = runner.calls.find((c) => c.label === 'psql-create');
    expect(create?.env).toMatchObject({ PGUSER: 'marie_admin', PGPASSWORD: 's3cret', PGDATABASE: 'postgres' });
    expect(JSON.stringify(runner.calls.map((c) => c.args))).not.toContain('s3cret');
    expect(runner.calls.find((c) => c.label === 'pg_restore-staging')?.args).toEqual(['-d', 'marie_restore_staging', '--single-transaction', '--exit-on-error']);
    // the files: the live ones are gone, the restored ones are in place, no restore directory is left
    expect((await readdir(filesDir)).sort()).toEqual(['restored.txt', 'sub']);
    expect(await readFile(join(filesDir, 'sub', 'deep'), 'utf8')).toBe('deep');
    await nothingLeft();
  });

  it('refuses an archive that is not encrypted, or that no stored key opens, before anything is made', async () => {
    await writeFile(join(dirs(volume).archives, ARCHIVE), 'plain tar');
    expect(await run()).toMatchObject({ status: 'failed', step: 'open', error: { code: 'archive_not_opened', changed: false } });
    expect(runner.calls).toEqual([]);
    await nothingLeft();
    await liveUntouched();
  });

  for (const [title, setup, code] of [
    ['no key is stored', () => void (keysOpen = 'none_stored'), 'archive_not_opened'],
    ['no stored key opens it', () => void (keysOpen = 'throws'), 'archive_not_opened'],
    ['the checksums do not match', () => void (sums = `${'0'.repeat(64)}  database.dump\n${sha('FILES')}  files.tar\n`), 'archive_damaged'],
    ['a name of the file archive reaches outside', () => void (namesText = './ok\n../../etc/passwd\n'), 'archive_damaged'],
    ['a name of the file archive is absolute', () => void (namesText = '/etc/passwd\n'), 'archive_damaged'],
    ['a link is in the file archive', () => void (kindsText = '-rw-r--r-- 0/0 3 d t ./a\nlrwxrwxrwx 0/0 0 d t ./b -> /etc\n'), 'archive_damaged'],
    ['the dump cannot be read', () => runner.behaviour.set('pg_restore-list-dump', { status: 1 }), 'archive_damaged'],
    ['the unpacking fails', () => runner.behaviour.set('tar-unpack', { status: 2, effect: undefined as never }), 'archive_damaged'],
  ] as const) {
    it(`fails with ${code} and leaves nothing when ${title}`, async () => {
      setup();
      const state = await run();
      expect(state).toMatchObject({ status: 'failed', step: 'open', error: { code, changed: false } });
      expect(labels()).not.toContain('psql-create');
      expect(labels()).not.toContain('pg_dump');
      await nothingLeft();
      await liveUntouched();
    });
  }

  it('fails with archive_newer_version when the database holds a migration this code lacks, and drops the staging database', async () => {
    stagingOverrides = { schemaMigrations: async () => ['0001_a.sql', '0009_future.sql'] };
    const state = await run();
    expect(state).toMatchObject({ status: 'failed', step: 'migrate', error: { code: 'archive_newer_version', changed: false } });
    expect(labels().at(-1)).toBe('psql-drop-staging');
    expect(staging).toEqual(['close']);
    expect(live).toEqual([]);
    await nothingLeft();
    await liveUntouched();
  });

  it('fails with secret_key_mismatch when a sealed value does not open', async () => {
    stagingOverrides = { reseal: async () => 'mismatch' };
    expect(await run()).toMatchObject({ status: 'failed', step: 'migrate', error: { code: 'secret_key_mismatch', changed: false } });
    expect(labels().at(-1)).toBe('psql-drop-staging');
    await nothingLeft();
    await liveUntouched();
  });

  it('cleans up when the database restore or the extraction of the files fails', async () => {
    runner.behaviour.set('pg_restore-staging', { status: 1 });
    expect(await run()).toMatchObject({ status: 'failed', step: 'database', error: { code: 'database_restore_failed', changed: false } });
    expect(labels().at(-1)).toBe('psql-drop-staging');
    await nothingLeft();
    await liveUntouched();

    await rm(join(dirs(volume).state, `${ID}.json`));
    runner.calls.length = 0;
    runner.behaviour.delete('pg_restore-staging');
    runner.behaviour.set('tar-extract-files', { status: 2, effect: undefined as never });
    expect(await run()).toMatchObject({ status: 'failed', step: 'files', error: { code: 'failed', changed: false } });
    expect(labels().at(-1)).toBe('psql-drop-staging');
    expect(labels()).not.toContain('psql-swap');
    await nothingLeft();
    await liveUntouched();
  });

  it('gives up with server_not_quiet when the server does not go quiet, and changes nothing', async () => {
    quietAfterMs = undefined;
    const state = await run();
    expect(state).toMatchObject({ status: 'failed', step: 'waiting_for_server', error: { code: 'server_not_quiet', changed: false } });
    expect(labels()).not.toContain('psql-swap');
    expect(live).toEqual([]);
    expect(labels().at(-1)).toBe('psql-drop-staging');
    await nothingLeft();
    await liveUntouched();
  });

  it('rolls back the files and the database when the rename fails: failed, nothing changed', async () => {
    runner.behaviour.set('psql-swap', { status: 1 });
    const state = await run();
    expect(state).toMatchObject({ status: 'failed', step: 'swap', error: { code: 'failed', changed: false } });
    expect(labels().slice(-3)).toEqual(['psql-swap', 'psql-rollback', 'psql-drop-staging']);
    expect(live).toEqual(['release', 'reopen']);
    await nothingLeft();
    await liveUntouched();
  });

  it('says interrupted and changed when the rename fails and the database cannot be put back', async () => {
    runner.behaviour.set('psql-swap', { status: 1 });
    runner.behaviour.set('psql-rollback', { status: 1 });
    const state = await run();
    expect(state).toMatchObject({ status: 'failed', error: { code: 'interrupted', changed: true } });
    expect(state.finishedAt).not.toBeNull();
  });


  describe('with exports of the old system (import.tar)', () => {
    beforeEach(() => void (withImport = true));
    const importReplaced = async (): Promise<void> => {
      expect((await readdir(importDir)).sort()).toEqual(['org-2']);
      expect(await readFile(join(importDir, 'org-2', 'restored-export.json'), 'utf8')).toBe('restored export');
    };

    it('replaces the import folder together with the files, and puts the exports into the safety backup', async () => {
      const state = await run();
      expect(state).toMatchObject({ status: 'done', step: null, error: null });
      expect(labels()).toEqual([
        'tar-unpack', 'tar-names', 'tar-kinds', 'import-names', 'import-kinds', 'pg_restore-list-dump',
        // the safety backup holds the exports of the folder as it is now
        'pg_dump', 'tar-files', 'tar-import', 'pg_restore-list', 'tar-list', 'import-list', 'tar-pack', 'tar-list-stdin',
        'psql-create', 'pg_restore-staging', 'tar-extract-files', 'tar-extract-import', 'psql-swap', 'psql-drop-old',
      ]);
      expect(runner.calls.find((c) => c.label === 'tar-import')?.args).toEqual(
        expect.arrayContaining(['-C', importDir, '--exclude=.partial-*', '--exclude=.restore-new-*', '--exclude=.restore-old-*']),
      );
      expect(runner.calls.find((c) => c.label === 'tar-pack')?.args).toEqual(expect.arrayContaining(['database.dump', 'files.tar', 'import.tar', 'SHA256SUMS']));
      expect((await readdir(filesDir)).sort()).toEqual(['restored.txt', 'sub']);
      await importReplaced();
      await nothingLeft();
    });

    it('also replaces the exports when it restores during setup (no safety backup)', async () => {
      const own = new SecretBox(randomBytes(32));
      const key = randomBytes(32);
      const out = createWriteStream(join(dirs(volume).archives, ARCHIVE));
      await encryptBackupStream(Readable.from([Buffer.from('x')]), out, key);
      await new Promise<void>((resolve) => out.end(() => resolve()));
      restoreExtra = {
        liveSetupState: async () => 'none',
        openKeys: (sealed, jobId) => openRestoreKeys(own, jobId, sealed),
        isCurrentSecretKey: () => true,
      };
      await writeJsonAtomic(join(dirs(volume).jobs, `${ID}.json`), { id: ID, kind: 'restore', requestedAt: '2026-12-19T10:00:00.000Z', requestedBy: null, archiveName: ARCHIVE, sealedKeys: sealRestoreKeys(own, ID, { backupKey: key, secretKey: randomBytes(32) }) });
      serverGoesQuiet();
      await make().tick();
      expect(await stateOf()).toMatchObject({ status: 'done' });
      expect(labels()).not.toContain('tar-import');
      await importReplaced();
    });

    it('fails with import_not_available, before anything changes, when the worker has no import folder', async () => {
      workerImport = false;
      expect(await run()).toMatchObject({ status: 'failed', step: 'open', error: { code: 'import_not_available', changed: false } });
      expect(labels()).not.toContain('pg_dump');
      expect(labels()).not.toContain('psql-create');
      await nothingLeft();
      await liveUntouched();
    });

    for (const [title, setup] of [
      ['the checksum of import.tar does not match', () => void (importSum = '0'.repeat(64))],
      ['a name in import.tar reaches outside', () => void (importNames = './ok\n../../etc/passwd\n')],
      ['a name in import.tar is absolute', () => void (importNames = '/etc/passwd\n')],
      ['a link is in import.tar', () => void (importKinds = '-rw-r--r-- 0/0 3 d t ./a\nlrwxrwxrwx 0/0 0 d t ./b -> /etc\n')],
    ] as const) {
      it(`fails with archive_damaged and changes nothing when ${title}`, async () => {
        setup();
        expect(await run()).toMatchObject({ status: 'failed', step: 'open', error: { code: 'archive_damaged', changed: false } });
        expect(labels()).not.toContain('psql-create');
        expect(labels()).not.toContain('pg_dump');
        await nothingLeft();
        await liveUntouched();
      });
    }

    it('fails with archive_damaged when the checksum list names import.tar but the archive does not hold it', async () => {
      withImport = false;
      importSum = sha('IMPORT');
      sums = `${sha('DUMP')}  database.dump\n${sha('FILES')}  files.tar\n${sha('IMPORT')}  import.tar\n`;
      expect(await run()).toMatchObject({ status: 'failed', step: 'open', error: { code: 'archive_damaged', changed: false } });
      await nothingLeft();
      await liveUntouched();
    });

    it('cleans up the new exports when their extraction fails, and changes nothing', async () => {
      runner.behaviour.set('tar-extract-import', { status: 2, effect: undefined as never });
      expect(await run()).toMatchObject({ status: 'failed', step: 'files', error: { code: 'failed', changed: false } });
      expect(labels()).not.toContain('psql-swap');
      await nothingLeft();
      await liveUntouched();
    });

    it('rolls back the files, the exports and the database when the rename fails', async () => {
      runner.behaviour.set('psql-swap', { status: 1 });
      expect(await run()).toMatchObject({ status: 'failed', step: 'swap', error: { code: 'failed', changed: false } });
      await nothingLeft();
      await liveUntouched();
    });

    it.skipIf(process.getuid?.() === 0)('puts the files back when the import folder fails after them (a later directory of the same swap)', async () => {
      // The import folder cannot be written to once its new content is extracted: the swap fails there, after the files were moved aside.
      runner.behaviour.set('tar-extract-import', {
        effect: async (spec) => {
          await mkdir(join(spec.args[1] as string, 'org-2'));
          await chmod(importDir, 0o500);
        },
      });
      try {
        expect(await run()).toMatchObject({ status: 'failed', step: 'swap', error: { code: 'failed', changed: false } });
        expect(labels()).not.toContain('psql-swap');
        expect((await readdir(filesDir)).sort()).toEqual(['dir', 'live.txt']);
        expect(await readFile(join(filesDir, 'live.txt'), 'utf8')).toBe('live');
        expect(await readFile(join(filesDir, 'dir', 'inner'), 'utf8')).toBe('inner');
        expect(await readdir(importDir)).toContain('org-1');
      } finally {
        await chmod(importDir, 0o700);
      }
    });

    it('says interrupted when the rename fails and nothing can be put back', async () => {
      runner.behaviour.set('psql-swap', { status: 1 });
      runner.behaviour.set('psql-rollback', { status: 1 });
      expect(await run()).toMatchObject({ status: 'failed', error: { code: 'interrupted', changed: true } });
    });
  });

  it('leaves the import folder alone when the archive holds no import.tar (and the safety backup holds none)', async () => {
    const state = await run();
    expect(state).toMatchObject({ status: 'done' });
    expect(labels()).not.toContain('tar-import');
    expect(labels()).not.toContain('tar-extract-import');
    expect(runner.calls.find((c) => c.label === 'tar-pack')?.args).not.toContain('import.tar');
    await importUntouched();
    await nothingLeft();
  });

  it('restores an archive without import.tar on a worker that has no import folder', async () => {
    workerImport = false;
    expect(await run()).toMatchObject({ status: 'done' });
    await importUntouched();
  });

  describe('at the start of the worker', () => {
    const running = (step: string) => ({ id: ID, kind: 'restore', status: 'running', step, archiveName: ARCHIVE, startedAt: '2026-12-19T10:00:00.000Z', finishedAt: null, error: null });

    it('cleans up a restore that was running before the swap and fails it unchanged', async () => {
      await writeJsonAtomic(join(dirs(volume).state, `${ID}.json`), running('waiting_for_server'));
      await mkdir(join(filesDir, `.restore-new-${ID}`));
      await writeFile(quietFile(volume, ID), '');
      await make().recover();
      expect(await stateOf()).toMatchObject({ status: 'failed', error: { code: 'failed', changed: false } });
      expect(labels()).toEqual(['psql-drop-staging']);
      expect(await readdir(filesDir)).not.toContain(`.restore-new-${ID}`);
      expect(existsSync(quietFile(volume, ID))).toBe(false);
    });

    it('marks a restore that was at the swap interrupted and changed, and cleans up nothing', async () => {
      await writeJsonAtomic(join(dirs(volume).state, `${ID}.json`), running('swap'));
      await mkdir(join(filesDir, `.restore-new-${ID}`));
      await mkdir(join(filesDir, `.restore-old-${ID}`));
      await writeFile(quietFile(volume, ID), '');
      await make().recover();
      expect(await stateOf()).toMatchObject({ status: 'failed', error: { code: 'interrupted', changed: true } });
      expect(runner.calls).toEqual([]);
      expect(await readdir(filesDir)).toEqual(expect.arrayContaining([`.restore-new-${ID}`, `.restore-old-${ID}`]));
    });
  });

  describe('during setup (keys in the request)', () => {
    const own = new SecretBox(randomBytes(32));
    const typedBackupKey = randomBytes(32);
    const oldSecretKey = randomBytes(32);
    let setupState: Array<'none' | 'pending' | 'complete'>;
    let setupLooks: number;
    let openedWith: Buffer | undefined;
    let sealedFor: string;

    const setupRequest = (secretKey: Buffer = oldSecretKey, backupKey: Buffer = typedBackupKey): JobRequest => ({
      id: ID,
      kind: 'restore',
      requestedAt: '2026-12-19T10:00:00.000Z',
      requestedBy: null,
      archiveName: ARCHIVE,
      sealedKeys: sealRestoreKeys(own, sealedFor, { backupKey, secretKey }),
    });
    const writeEncrypted = async (key: Buffer): Promise<void> => {
      const out = createWriteStream(join(dirs(volume).archives, ARCHIVE));
      await encryptBackupStream(Readable.from([Buffer.from('some archive content')]), out, key);
      await new Promise<void>((resolve) => out.end(() => resolve()));
    };
    const runSetup = async (request: JobRequest = setupRequest()): Promise<NonNullable<ReturnType<typeof asJobState>>> => {
      await writeJsonAtomic(join(dirs(volume).jobs, `${ID}.json`), request);
      serverGoesQuiet();
      await make().tick();
      return (await stateOf()) as NonNullable<ReturnType<typeof asJobState>>;
    };

    beforeEach(async () => {
      setupState = ['none'];
      setupLooks = 0;
      openedWith = undefined;
      sealedFor = ID;
      await writeEncrypted(typedBackupKey);
      restoreExtra = {
        liveSetupState: async () => setupState[Math.min(setupLooks++, setupState.length - 1)] as 'none' | 'pending' | 'complete',
        openKeys: (sealed, jobId) => openRestoreKeys(own, jobId, sealed),
        isCurrentSecretKey: (key) => own.isCurrentKey(key),
        openStaging: (_database, oldKey) => {
          openedWith = oldKey === undefined ? undefined : Buffer.from(oldKey);
          return stagingDb();
        },
      };
    });

    it('opens the archive with the typed key, skips the safety backup, re-seals from the old secret key and records a changed key', async () => {
      const state = await runSetup();
      expect(state).toMatchObject({ status: 'done', step: null, error: null, archiveName: ARCHIVE });
      expect(labels()).not.toContain('pg_dump');
      expect(labels()).toEqual(['tar-unpack', 'tar-names', 'tar-kinds', 'pg_restore-list-dump', 'psql-create', 'pg_restore-staging', 'tar-extract-files', 'psql-swap', 'psql-drop-old']);
      expect(runner.calls.map((c) => c.step)).not.toContain('safety_backup');
      expect(openedWith?.equals(oldSecretKey)).toBe(true);
      expect(staging).toEqual(['schemaMigrations', 'migrate', 'reseal', 'endSessions', `record:${ARCHIVE}:null:key-changed`, 'close']);
      expect(setupLooks).toBe(2);
      expect(recorded).toEqual([]);
      expect((await readdir(filesDir)).sort()).toEqual(['restored.txt', 'sub']);
      // the request (with the sealed keys) is gone, and no key is in the state or the archive list changed
      expect(await readdir(dirs(volume).jobs)).toEqual([]);
      const stateText = await readFile(join(dirs(volume).state, `${ID}.json`), 'utf8');
      for (const key of [typedBackupKey, oldSecretKey]) expect(stateText).not.toContain(key.toString('base64'));
      await nothingLeft();
    });

    it('records no changed key when the typed secret key is the one of this installation, and may replace an abandoned setup', async () => {
      setupState = ['pending'];
      const state = await runSetup(setupRequest(Buffer.from(own.currentKeyForRecoverySheet(), 'base64')));
      expect(state).toMatchObject({ status: 'done' });
      expect(staging).toContain(`record:${ARCHIVE}:null`);
    });

    it('refuses with already_set_up when the live database is set up, before anything is read or made', async () => {
      setupState = ['complete'];
      expect(await runSetup()).toMatchObject({ status: 'failed', error: { code: 'already_set_up', changed: false } });
      expect(runner.calls).toEqual([]);
      expect(staging).toEqual([]);
      await nothingLeft();
      await liveUntouched();
    });

    it('looks again right before the swap: a setup completed meanwhile changes nothing', async () => {
      setupState = ['none', 'complete'];
      expect(await runSetup()).toMatchObject({ status: 'failed', step: 'waiting_for_server', error: { code: 'already_set_up', changed: false } });
      expect(labels()).not.toContain('psql-swap');
      expect(live).toEqual([]);
      expect(labels().at(-1)).toBe('psql-drop-staging');
      await nothingLeft();
      await liveUntouched();
    });

    it('fails closed: a worker that cannot look at the live database or open keys restores nothing', async () => {
      const { liveSetupState: _gone, ...without } = restoreExtra;
      restoreExtra = without;
      expect(await runSetup()).toMatchObject({ status: 'failed', error: { code: 'restore_not_available', changed: false } });
      expect(runner.calls).toEqual([]);
      await liveUntouched();
    });

    it('fails when the keys were not sealed for this job; the archive stays', async () => {
      sealedFor = '22222222-2222-4222-8222-222222222222';
      expect(await runSetup()).toMatchObject({ status: 'failed', error: { code: 'failed', changed: false } });
      expect(runner.calls).toEqual([]);
      expect(await readdir(dirs(volume).archives)).toContain(ARCHIVE);
    });

    it('fails with archive_not_opened for another backup key and leaves the archive and the installation alone', async () => {
      expect(await runSetup(setupRequest(oldSecretKey, randomBytes(32)))).toMatchObject({ status: 'failed', step: 'open', error: { code: 'archive_not_opened', changed: false } });
      expect(labels()).not.toContain('psql-create');
      expect(await readdir(dirs(volume).archives)).toContain(ARCHIVE);
      await nothingLeft();
      await liveUntouched();
    });

    it('fails with secret_key_mismatch for a wrong old secret key and leaves the archive alone', async () => {
      stagingOverrides = { reseal: async () => 'mismatch' };
      expect(await runSetup()).toMatchObject({ status: 'failed', step: 'migrate', error: { code: 'secret_key_mismatch', changed: false } });
      expect(labels().at(-1)).toBe('psql-drop-staging');
      expect(await readdir(dirs(volume).archives)).toContain(ARCHIVE);
      await nothingLeft();
      await liveUntouched();
    });

    it('does not read a request with keys that names a person', async () => {
      await writeJsonAtomic(join(dirs(volume).jobs, `${ID}.json`), { ...setupRequest(), requestedBy: 'user-1' });
      expect(await make().tick()).toBe(false);
      expect(await readdir(dirs(volume).jobs)).toEqual([]);
      expect(await stateOf()).toBeUndefined();
      expect(runner.calls).toEqual([]);
    });
  });
});
