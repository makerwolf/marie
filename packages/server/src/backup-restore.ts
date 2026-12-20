/**
 * The restore job of the backup worker (the page "Sicherung"): the same work as `restore()` of `deploy/marie`, in the same order and with the same care.
 * Everything up to `files` happens beside the live installation (a staging database `marie_restore_staging`, a directory `.restore-new-<id>` in the
 * files directory, and the same in the import folder when the archive holds `import.tar`); only `swap` touches it, and only after the web server has said that it is quiet (the file `quiet/<id>`). A failure before `swap`
 * cleans up and says `changed: false`; a swap that cannot be rolled back completely says `interrupted` and `changed: true`.
 * Nothing that goes into a state file is a key, a password or tool output.
 */
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { mkdir, open, readdir, readFile, rename, rm, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { dirs, quietFile, writeJsonAtomic, type JobRequest, type JobState, type JobStep } from './backup-files.js';
import { BACKUP_MAGIC, decryptBackupStream } from './backup-crypto.js';
import type { RestoreKeys } from './backup-restore-keys.js';
import { JobError, pgEnvironment, type BackupWorkerOptions, type ToolProcess } from './backup-worker.js';

/** The staging database as the owner role sees it (`backup-restore-staging.ts` in production). */
export interface StagingDatabase {
  /** The names in its `schema_migration`. */
  schemaMigrations(): Promise<string[]>;
  /** Applies the migrations this code ships that it lacks. */
  migrate(): Promise<void>;
  /** Opens every sealed value with the configured key(s) and seals it with the current one; 'mismatch' if one does not open. */
  reseal(): Promise<'done' | 'mismatch'>;
  /** Ends every sign-in session of a person. */
  endSessions(): Promise<void>;
  recordRestore(run: { archiveName: string; requestedBy: string | null; now: Date; secretKeyChanged: boolean }): Promise<void>;
  close(): Promise<void>;
}

export interface RestoreOptions {
  /** The names of the migrations this code ships. */
  readonly shippedMigrations: () => Promise<string[]>;
  /** `oldSecretKey`: the MARIE_SECRET_KEY of the installation the archive comes from (a restore during setup); the values are re-sealed from it to the configured key. */
  readonly openStaging: (database: string, oldSecretKey?: Buffer) => StagingDatabase;
  /**
   * The setup state of the LIVE database as the owner role reads it (`auth_setup_state()`): 'none' (no user), 'pending' (an abandoned setup) or 'complete'.
   * A restore request that carries keys (a restore during setup) is carried out only while this is not 'complete'. This check is the security boundary
   * of that path: the web server can write such a request, so it cannot be trusted to have checked.
   */
  readonly liveSetupState?: () => Promise<'none' | 'pending' | 'complete'>;
  /** Opens the keys of a request (`openRestoreKeys` with the worker's box); throws if they are not sealed for this job with this installation's key. */
  readonly openKeys?: (sealed: string, jobId: string) => RestoreKeys;
  /** Whether a typed MARIE_SECRET_KEY is the one this installation uses (then a restore does not change the secret key). */
  readonly isCurrentSecretKey?: (key: Buffer) => boolean;
  /** The worker's own connection to the live database: ended before the swap, opened again after it (done or rolled back). */
  readonly liveDatabase: { release(): Promise<void>; reopen(): void };
  /** How long to wait for the web server (default 120 s) and how often to look (default 250 ms). */
  readonly quietTimeoutMs?: number;
  readonly quietPollMs?: number;
}

/** What a restore job uses of the worker. */
export interface RestoreHost {
  readonly id: string;
  readonly options: BackupWorkerOptions;
  readonly directory: string;
  readonly filesDirectory: string;
  /** The import folder, if the worker has one (`options.importDirectory`). */
  readonly importDirectory?: string;
  now(): Date;
  log(line: string): void;
  save(patch: Partial<JobState>): Promise<void>;
  tool(command: string, args: readonly string[], io: { env?: Record<string, string>; stdin?: string; stdout?: string }): Promise<number>;
  lines(command: string, args: readonly string[], onLine: (line: string) => void): Promise<number>;
  spawn(command: string, args: readonly string[], env?: Record<string, string>): ToolProcess;
  stopping(): boolean;
  safetyBackup(request: JobRequest, work: string, includeImport: boolean): Promise<string>;
}

export const STAGING = 'marie_restore_staging';
export const OLD = 'marie_restore_old';
const QUIET_TIMEOUT_MS = 120_000;
const QUIET_POLL_MS = 250;

const newDirectory = (id: string): string => `.restore-new-${id}`;
const oldDirectory = (id: string): string => `.restore-old-${id}`;

/** The environment for the tools that talk to the cluster as the admin, to the database `postgres` (or another). */
const adminEnvironment = (host: RestoreHost, database: string): Record<string, string> => ({ ...pgEnvironment(host.options.databaseAdminUrl), PGDATABASE: database });

async function psql(host: RestoreHost, statements: readonly string[]): Promise<number> {
  const args = ['-q', '-v', 'ON_ERROR_STOP=1', ...statements.flatMap((statement) => ['-c', statement])];
  return host.tool('psql', args, { env: adminEnvironment(host, 'postgres') });
}

const dropStaging = (host: RestoreHost): Promise<number> => psql(host, [`DROP DATABASE IF EXISTS ${STAGING} WITH (FORCE)`]);

async function sha256(path: string): Promise<string> {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(path)) hash.update(chunk as Buffer);
  return hash.digest('hex');
}

/** Whether an entry of a restored directory (files, import folder) is one of the two restore directories of this job. */
const isOwnDirectory = (name: string, id: string): boolean => name === newDirectory(id) || name === oldDirectory(id);

export async function runRestore(host: RestoreHost, request: JobRequest): Promise<void> {
  const { id } = host;
  const opts = host.options.restore;
  const fail = async (code: string, changed: boolean, status: 'failed' = 'failed'): Promise<void> => {
    await host.save({ status, finishedAt: host.now().toISOString(), error: { code, changed } }).catch(() => undefined);
  };
  const work = join(host.directory, `.work-${id}`);
  const filesRoot = host.filesDirectory;
  const fresh = join(filesRoot, newDirectory(id));
  const importRoot = host.importDirectory;
  const freshImport = importRoot === undefined ? undefined : join(importRoot, newDirectory(id));
  let stagingMade = false;
  let swapStarted = false;
  let keys: RestoreKeys | undefined;
  try {
    if (opts === undefined) throw new JobError('restore_not_available', 'This worker was not set up to restore.');
    if (request.archiveName === undefined) throw new JobError('failed', 'The request names no archive.');
    const archive = join(dirs(host.directory).archives, request.archiveName);

    // A restore during setup (keys in the request): only into an installation that is not set up. Checked before anything is read or made.
    const duringSetup = request.sealedKeys !== undefined;
    if (duringSetup) {
      // Fails closed: a worker that cannot look at the live database or open keys does not restore during setup.
      if (opts.liveSetupState === undefined || opts.openKeys === undefined) throw new JobError('restore_not_available', 'This worker was not set up to restore during setup.');
      if ((await opts.liveSetupState()) === 'complete') throw new JobError('already_set_up', 'The installation is set up already.');
      try {
        keys = opts.openKeys(request.sealedKeys as string, id);
      } catch {
        throw new JobError('failed', 'The keys of the request cannot be opened.');
      }
    }
    await mkdir(work, { mode: 0o700 });

    // 1. open --------------------------------------------------------------------------------------------------
    await host.save({ step: 'open' });
    const { hasImport } = await openArchive(host, archive, work, keys?.backupKey);
    // An archive with exports replaces the exports here; without an import folder nothing can take them, and nothing has changed yet.
    if (hasImport && importRoot === undefined) throw new JobError('import_not_available', 'The archive holds exports of the old system, but this worker has no import folder.');

    // 2. a backup of the current state, like any other (not for an installation that has nothing yet) ------------------
    if (!duringSetup) {
      await host.save({ step: 'safety_backup' });
      await host.safetyBackup(request, join(host.directory, `.work-${id}-safety`), hasImport).finally(() => rm(join(host.directory, `.work-${id}-safety`), { recursive: true, force: true }));
    }

    // 3. the staging database ----------------------------------------------------------------------------------------
    await host.save({ step: 'database' });
    stagingMade = true;
    if ((await psql(host, [`DROP DATABASE IF EXISTS ${STAGING} WITH (FORCE)`, `CREATE DATABASE ${STAGING} OWNER marie_owner`])) !== 0) {
      throw new JobError('failed', 'the staging database could not be made');
    }
    const restored = await host.tool('pg_restore', ['-d', STAGING, '--single-transaction', '--exit-on-error'], { env: adminEnvironment(host, STAGING), stdin: join(work, 'database.dump') });
    if (restored !== 0) throw new JobError('database_restore_failed', 'pg_restore into the staging database failed');

    // 4. bring the staging database up to this version -------------------------------------------------------------
    await host.save({ step: 'migrate' });
    const staging = keys === undefined ? opts.openStaging(STAGING) : opts.openStaging(STAGING, keys.secretKey);
    try {
      const shipped = new Set(await opts.shippedMigrations());
      if ((await staging.schemaMigrations()).some((name) => !shipped.has(name))) {
        throw new JobError('archive_newer_version', 'the archive was made by a newer version of MARIE');
      }
      await staging.migrate();
      if ((await staging.reseal()) === 'mismatch') throw new JobError('secret_key_mismatch', 'a sealed value does not open with MARIE_SECRET_KEY');
      await staging.endSessions();
      await staging.recordRestore({ archiveName: request.archiveName, requestedBy: request.requestedBy, now: host.now(), secretKeyChanged: keys !== undefined && !(opts.isCurrentSecretKey?.(keys.secretKey) ?? false) });
    } finally {
      await staging.close().catch(() => undefined);
    }

    // 5. the files beside the live ones -------------------------------------------------------------------------------
    await host.save({ step: 'files' });
    await rm(fresh, { recursive: true, force: true });
    await mkdir(fresh, { mode: 0o700 });
    if ((await host.tool('tar', ['-C', fresh, '--no-same-owner', '--no-overwrite-dir', '-xf', '-'], { stdin: join(work, 'files.tar') })) !== 0) {
      throw new JobError('failed', 'the files could not be extracted');
    }
    if (hasImport && freshImport !== undefined) {
      await rm(freshImport, { recursive: true, force: true });
      await mkdir(freshImport, { recursive: true, mode: 0o700 });
      if ((await host.tool('tar', ['-C', freshImport, '--no-same-owner', '--no-overwrite-dir', '-xf', '-'], { stdin: join(work, 'import.tar') })) !== 0) {
        throw new JobError('failed', 'the exports could not be extracted');
      }
    }

    // 6. wait until the web server is quiet ----------------------------------------------------------------------
    await host.save({ step: 'waiting_for_server' });
    if (!(await waitForQuiet(host, opts))) throw new JobError('server_not_quiet', 'the web server did not go quiet in time');
    // Again, immediately before the swap: the installation must still be one that is not set up (nothing is changed yet; the cleanup below runs).
    if (duringSetup && (await (opts.liveSetupState as NonNullable<typeof opts.liveSetupState>)()) === 'complete') throw new JobError('already_set_up', 'The installation is set up already.');

    // 7. swap ----------------------------------------------------------------------------------------------------------
    swapStarted = true;
    await host.save({ step: 'swap' });
    const outcome = await swap(host, opts, [
      { root: filesRoot, fresh },
      ...(hasImport && importRoot !== undefined && freshImport !== undefined ? [{ root: importRoot, fresh: freshImport }] : []),
    ]);
    if (outcome === 'incomplete') {
      await fail('interrupted', true);
      return;
    }
    if (outcome === 'rolled_back') {
      await fail('failed', false);
      return;
    }
    stagingMade = false;
    await host.save({ status: 'done', step: null, finishedAt: host.now().toISOString() });
  } catch (error) {
    const code = error instanceof JobError ? error.code : 'failed';
    host.log(`[restore] job ${id} failed (${code}): ${error instanceof Error ? error.message : String(error)}`);
    if (swapStarted) {
      // `swap` handles its own failures; an error that gets here left the installation in a state nobody checked.
      await fail('interrupted', true);
    } else {
      await fail(code, false);
    }
  } finally {
    if (!swapStarted) {
      await rm(fresh, { recursive: true, force: true }).catch(() => undefined);
      if (freshImport !== undefined) await rm(freshImport, { recursive: true, force: true }).catch(() => undefined);
      if (stagingMade) await dropStaging(host).catch(() => undefined);
    }
    await rm(work, { recursive: true, force: true }).catch(() => undefined);
    await rm(quietFile(host.directory, id), { force: true }).catch(() => undefined);
    keys?.backupKey.fill(0);
    keys?.secretKey.fill(0);
  }
}

// --- step 1 ------------------------------------------------------------------------------------------------------------

/** Opens, extracts and checks the archive in `work`; says whether it holds `import.tar` (the exports of the old system). */
async function openArchive(host: RestoreHost, archive: string, work: string, typedKey?: Buffer): Promise<{ hasImport: boolean }> {
  const keys = host.options.keys;
  // A restore during setup opens the archive with the key the person typed (no key is stored yet); every other check stays as it is.
  if (typedKey === undefined && !(await keys.exists())) throw new JobError('archive_not_opened', 'No backup key is stored.');
  const head = Buffer.alloc(BACKUP_MAGIC.length);
  try {
    const handle = await open(archive, 'r');
    try {
      await handle.read(head, 0, head.length, 0);
    } finally {
      await handle.close();
    }
  } catch {
    throw new JobError('archive_not_opened', 'The archive cannot be read.');
  }
  if (!head.equals(BACKUP_MAGIC)) throw new JobError('archive_not_opened', 'The file is not an encrypted MARIE archive.');

  const unpacker = host.spawn('tar', ['-C', work, '-xf', '-', 'database.dump', 'files.tar', 'SHA256SUMS', 'import.tar']);
  unpacker.stdout.resume();
  let written = 0;
  const counted = new PassThrough();
  counted.on('data', (chunk: Buffer) => (written += chunk.length));
  const piped = pipeline(counted, unpacker.stdin).catch(() => undefined);
  let decrypted: 'done' | 'no_key' | undefined;
  try {
    if (typedKey === undefined) {
      decrypted = await keys.decrypt(createReadStream(archive), counted);
    } else {
      await decryptBackupStream(createReadStream(archive), counted, [typedKey]);
      decrypted = 'done';
    }
  } catch {
    decrypted = undefined;
  } finally {
    counted.end();
    await piped;
  }
  const status = await unpacker.exit;
  if (decrypted === undefined) {
    // Nothing was written: no key opens it. Something was: it was opened and then broke.
    throw new JobError(written === 0 ? 'archive_not_opened' : 'archive_damaged', written === 0 ? 'No stored key opens the archive.' : 'The archive breaks off or was changed.');
  }
  if (decrypted === 'no_key') throw new JobError('archive_not_opened', 'No backup key is stored.');
  const isFile = (name: string): Promise<boolean> => stat(join(work, name)).then((info) => info.isFile(), () => false);
  const hasImport = await isFile('import.tar');
  // `import.tar` is optional and tar fails when a named member is missing (GNU tar: "Not found in archive", status 2, the other members are extracted all the same).
  // So that status counts only for an archive without it; if anything else broke, a member is missing or its checksum below does not match.
  if (status !== 0 && !(status === 2 && !hasImport)) throw new JobError('archive_damaged', 'The decrypted archive cannot be read.');

  for (const name of ['database.dump', 'files.tar', 'SHA256SUMS']) {
    if (!(await isFile(name))) throw new JobError('archive_damaged', `The archive holds no ${name}.`);
  }
  const sums = new Map<string, string>();
  for (const line of (await readFile(join(work, 'SHA256SUMS'), 'utf8')).split('\n')) {
    const match = /^([0-9a-f]{64}) [ *](database\.dump|files\.tar|import\.tar)$/u.exec(line.trim());
    if (match !== null) sums.set(match[2] as string, match[1] as string);
  }
  for (const name of hasImport ? ['database.dump', 'files.tar', 'import.tar'] : ['database.dump', 'files.tar']) {
    if (sums.get(name) !== (await sha256(join(work, name)))) throw new JobError('archive_damaged', `The checksum of ${name} does not match.`);
  }
  // A checksum line for a member the archive lacks: cut off or tampered with.
  if (!hasImport && sums.has('import.tar')) throw new JobError('archive_damaged', 'The archive lists import.tar but does not hold it.');

  // Only regular files and directories, only relative paths without `..`: nothing a link or an absolute name could use to reach outside.
  for (const name of hasImport ? ['files.tar', 'import.tar'] : ['files.tar']) {
    let unsafe = false;
    const names = await host.lines('tar', ['-tf', join(work, name)], (line) => {
      if (line.startsWith('/') || line.split('/').includes('..')) unsafe = true;
    });
    if (names !== 0 || unsafe) throw new JobError('archive_damaged', `The ${name === 'files.tar' ? 'file' : 'import'} archive cannot be read or holds unsafe paths.`);
    const kinds = await host.lines('tar', ['-tvf', join(work, name)], (line) => {
      if (line !== '' && line[0] !== '-' && line[0] !== 'd') unsafe = true;
    });
    if (kinds !== 0 || unsafe) throw new JobError('archive_damaged', `The ${name === 'files.tar' ? 'file' : 'import'} archive holds an entry that is neither a file nor a directory.`);
  }

  if ((await host.tool('pg_restore', ['--list'], { env: adminEnvironment(host, 'postgres'), stdin: join(work, 'database.dump') })) !== 0) {
    throw new JobError('archive_damaged', 'The dump cannot be read back.');
  }
  return { hasImport };
}

// --- step 6 ------------------------------------------------------------------------------------------------------------

async function waitForQuiet(host: RestoreHost, opts: RestoreOptions): Promise<boolean> {
  const timeout = opts.quietTimeoutMs ?? QUIET_TIMEOUT_MS;
  const poll = opts.quietPollMs ?? QUIET_POLL_MS;
  const started = Date.now();
  while (Date.now() - started < timeout) {
    if (host.stopping()) return false;
    if (await stat(quietFile(host.directory, host.id)).then(() => true, () => false)) return true;
    await new Promise<void>((resolve) => setTimeout(resolve, poll));
  }
  return false;
}

// --- step 7 ------------------------------------------------------------------------------------------------------------

type SwapOutcome = 'done' | 'rolled_back' | 'incomplete';

const RENAME_LIVE_OUT = `DO $$ BEGIN IF EXISTS (SELECT 1 FROM pg_database WHERE datname = 'marie') THEN EXECUTE 'ALTER DATABASE marie RENAME TO ${OLD}'; END IF; END $$`;
const RENAME_OLD_BACK = `DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_database WHERE datname = 'marie') AND EXISTS (SELECT 1 FROM pg_database WHERE datname = '${OLD}') THEN EXECUTE 'ALTER DATABASE ${OLD} RENAME TO marie'; END IF; END $$`;

async function entriesOf(directory: string, except: (name: string) => boolean): Promise<string[]> {
  return (await readdir(directory)).filter((name) => !except(name));
}

/** Moves `names` from one directory to another; returns the names that did not move (the first failure ends it). */
async function moveAll(from: string, to: string, names: readonly string[]): Promise<{ moved: string[]; failed: string[] }> {
  const moved: string[] = [];
  for (const [index, name] of names.entries()) {
    try {
      await rename(join(from, name), join(to, name));
      moved.push(name);
    } catch {
      return { moved, failed: names.slice(index) };
    }
  }
  return { moved, failed: [] };
}

/** A directory the restore replaces: the stored files, and the import folder when the archive holds exports. */
interface Tree {
  readonly root: string;
  /** The new content, extracted beside the live one (`<root>/.restore-new-<id>`). */
  readonly fresh: string;
}

async function swap(host: RestoreHost, opts: RestoreOptions, trees: readonly Tree[]): Promise<SwapOutcome> {
  const { id } = host;
  const own = (name: string): boolean => isOwnDirectory(name, id);
  const state = trees.map((tree) => ({ ...tree, old: join(tree.root, oldDirectory(id)), movedOut: [] as string[], movedIn: [] as string[] }));
  let stage: 'files_moving' | 'files_in' | 'database' = 'files_moving';

  // Puts the old entries back; true if every entry of every directory is back. Removes what the new ones put there first.
  const rollbackFiles = async (): Promise<boolean> => {
    let complete = true;
    for (const tree of state) {
      for (const name of tree.movedIn) await rm(join(tree.root, name), { recursive: true, force: true }).catch(() => undefined);
      const back = await moveAll(tree.old, tree.root, tree.movedOut).catch(() => ({ moved: [] as string[], failed: tree.movedOut }));
      await rm(tree.fresh, { recursive: true, force: true }).catch(() => undefined);
      if (back.failed.length === 0) {
        await rm(tree.old, { recursive: true, force: true }).catch(() => undefined);
      } else {
        complete = false;
        host.log(`[restore] rollback of ${tree.root} is incomplete: ${back.failed.length} entr${back.failed.length === 1 ? 'y' : 'ies'} of the old content stay in ${tree.old}`);
      }
    }
    return complete;
  };

  try {
    // The worker's own connection must not keep the live database busy.
    await opts.liveDatabase.release();

    // All directories move their old content aside first, then take the new one in; one entry at a time, so that a failure knows what is where.
    for (const tree of state) {
      await rm(tree.old, { recursive: true, force: true });
      await mkdir(tree.old, { mode: 0o700 });
      for (const name of await entriesOf(tree.root, own)) {
        const result = await moveAll(tree.root, tree.old, [name]);
        if (result.failed.length > 0) throw new Error(`could not move ${name} aside`);
        tree.movedOut.push(name);
      }
    }
    stage = 'files_in';
    for (const tree of state) {
      for (const name of await entriesOf(tree.fresh, () => false)) {
        const result = await moveAll(tree.fresh, tree.root, [name]);
        if (result.failed.length > 0) throw new Error(`could not move ${name} in`);
        tree.movedIn.push(name);
      }
      await rm(tree.fresh, { recursive: true, force: true });
    }

    stage = 'database';
    const renamed = await psql(host, [
      `DROP DATABASE IF EXISTS ${OLD} WITH (FORCE)`,
      `SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = 'marie' AND pid <> pg_backend_pid()`,
      RENAME_LIVE_OUT,
      `ALTER DATABASE ${STAGING} RENAME TO marie`,
    ]);
    if (renamed !== 0) throw new Error('the database could not be renamed');
  } catch (error) {
    host.log(`[restore] the swap failed at ${stage}: ${error instanceof Error ? error.message : String(error)}`);
    let databaseBack = true;
    if (stage === 'database') {
      databaseBack = (await psql(host, [RENAME_OLD_BACK])) === 0;
      await dropStaging(host).catch(() => undefined);
      if (!databaseBack) host.log(`[restore] rollback of the database is incomplete: the previous database is ${OLD} (if it exists)`);
    } else {
      await dropStaging(host).catch(() => undefined);
    }
    const filesBack = await rollbackFiles();
    opts.liveDatabase.reopen();
    return databaseBack && filesBack ? 'rolled_back' : 'incomplete';
  }

  // Done: what is left of the old installation goes.
  if ((await psql(host, [`DROP DATABASE IF EXISTS ${OLD} WITH (FORCE)`]).catch(() => 1)) !== 0) host.log(`[restore] the previous database ${OLD} could not be dropped; drop it by hand`);
  for (const tree of state) await rm(tree.old, { recursive: true, force: true }).catch(() => host.log(`[restore] the previous content in ${tree.old} could not be removed`));
  opts.liveDatabase.reopen();
  return 'done';
}

// --- recovery ------------------------------------------------------------------------------------------------------------

/** A restore found `running` at the start of the worker: before the swap it is cleaned up and failed; at the swap nothing is touched. */
export async function recoverRestore(host: RestoreHost, state: JobState): Promise<void> {
  const statePath = join(dirs(host.directory).state, `${state.id}.json`);
  const step: JobStep | null = state.step;
  if (step === 'swap') {
    host.log(`[restore] job ${state.id} was at the swap when the worker stopped: the installation may be half replaced (previous files in ${join(host.filesDirectory, oldDirectory(state.id))}${host.importDirectory === undefined ? '' : `, previous exports in ${join(host.importDirectory, oldDirectory(state.id))}`}, previous database ${OLD}); nothing was cleaned up`);
    await writeJsonAtomic(statePath, { ...state, status: 'failed', finishedAt: host.now().toISOString(), error: { code: 'interrupted', changed: true } });
    return;
  }
  await rm(join(host.filesDirectory, newDirectory(state.id)), { recursive: true, force: true }).catch(() => undefined);
  if (host.importDirectory !== undefined) await rm(join(host.importDirectory, newDirectory(state.id)), { recursive: true, force: true }).catch(() => undefined);
  await dropStaging(host).catch(() => undefined);
  await rm(quietFile(host.directory, state.id), { force: true }).catch(() => undefined);
  await writeJsonAtomic(statePath, { ...state, status: 'failed', finishedAt: host.now().toISOString(), error: { code: 'failed', changed: false } });
  host.log(`[restore] job ${state.id} was running when the worker stopped; cleaned up and marked failed (nothing was changed)`);
}
