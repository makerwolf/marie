/**
 * The backup worker (ADR-0034 and the backup page of the web app): takes requests the web server wrote as files, makes the same archive as
 * `deploy/marie backup` (`database.dump`, `files.tar`, optionally `import.tar`, `SHA256SUMS` in one tar, encrypted with the current backup key) and writes its state as files.
 * It holds the database admin and owner credentials and MARIE_SECRET_KEY, the web server holds none of them. The tools are called through a
 * `ToolRunner` (argument arrays, no shell), so tests use fakes. Nothing that goes into a state file is a key, a password or output of a tool.
 */
import { createHash, randomBytes } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { chmod, lstat, mkdir, readdir, rename, rm, stat, unlink, utimes, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import type { Readable, Writable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { runRestore, recoverRestore, type RestoreHost, type RestoreOptions } from './backup-restore.js';
import { expiredArchives } from './backup-retention.js';
import {
  asJobRequest,
  asJobState,
  compactUtc,
  dirs,
  ensureDirs,
  HEARTBEAT_INTERVAL_MS,
  JOB_FILE,
  readJobState,
  readJsonFile,
  writeJsonAtomic,
  type BackupStep,
  type JobRequest,
  type JobState,
} from './backup-files.js';

export interface ToolProcess {
  readonly stdin: Writable;
  readonly stdout: Readable;
  /** The exit status; -1 if the program could not be started or was killed. */
  readonly exit: Promise<number>;
  kill(): void;
}

export interface ToolRunner {
  spawn(spec: { readonly command: string; readonly args: readonly string[]; readonly env?: Readonly<Record<string, string>> }): ToolProcess;
}

/** The backup key, as the worker needs it (`web/backup-admin.ts` in production). */
export interface WorkerKeys {
  exists(): Promise<boolean>;
  /** Encrypts with the current key; the fingerprint, or undefined (nothing read) if no key is stored. Does not end `output`. */
  encrypt(input: Readable, output: Writable): Promise<string | undefined>;
  /** Decrypts with every stored key; 'no_key' if none is stored. Does not end `output`. */
  decrypt(input: Readable, output: Writable): Promise<'done' | 'no_key'>;
}

export interface BackupWorkerOptions {
  readonly directory: string;
  /** The stored files (`/data/files`). */
  readonly filesDirectory: string;
  /**
   * The import folder (`MARIE_IMPORT_DIR`, exports of the old system), optional: a backup request with `includeImport` or an archive that holds
   * `import.tar` needs it, else the job fails with `import_not_available`.
   */
  readonly importDirectory?: string;
  /** The admin URL of the database `marie`; its password goes to the tools through the environment only. */
  readonly databaseAdminUrl: string;
  readonly runner: ToolRunner;
  readonly keys: WorkerKeys;
  readonly record: (run: { archiveName: string; fingerprint: string }) => Promise<void>;
  /** After how many days old archives go (the setting of the page): null or 0 = none. Absent: none. */
  readonly keepDays?: () => Promise<number | null>;
  readonly clock?: () => Date;
  readonly log?: (line: string) => void;
  readonly pollMs?: number;
  /** What a restore needs besides the above; absent: a restore request fails with `restore_not_available`. */
  readonly restore?: RestoreOptions;
}

/** How often the worker looks for archives that are too old; it also looks at its start and after every job. */
export const CLEANUP_INTERVAL_MS = 10 * 60_000;

export class JobError extends Error {
  constructor(readonly code: string, message: string) {
    super(message);
  }
}

/** The PG* variables for the tools: the password is never an argument. */
export function pgEnvironment(url: string): Record<string, string> {
  const parsed = new URL(url);
  const env: Record<string, string> = {
    PGHOST: parsed.hostname,
    PGPORT: parsed.port === '' ? '5432' : parsed.port,
    PGUSER: decodeURIComponent(parsed.username),
    PGPASSWORD: decodeURIComponent(parsed.password),
    PGDATABASE: decodeURIComponent(parsed.pathname.replace(/^\//u, '')) || 'marie',
  };
  return env;
}

export class BackupWorker {
  readonly #o: BackupWorkerOptions;
  readonly #dirs: ReturnType<typeof dirs>;
  readonly #active = new Set<ToolProcess>();
  #stopping = false;
  #wake: (() => void) | undefined;
  #timer: NodeJS.Timeout | undefined;
  #loop: Promise<void> | undefined;

  constructor(options: BackupWorkerOptions) {
    this.#o = options;
    this.#dirs = dirs(options.directory);
  }

  #now = (): Date => (this.#o.clock ?? (() => new Date()))();
  #log = (line: string): void => (this.#o.log ?? ((l: string) => console.error(l)))(line);

  async heartbeat(): Promise<void> {
    const now = this.#now();
    try {
      await writeFile(this.#dirs.heartbeat, '', { flag: 'a', mode: 0o600 });
      await utimes(this.#dirs.heartbeat, now, now);
    } catch (error) {
      this.#log(`[backup] heartbeat failed: ${(error as Error).message}`);
    }
  }

  /** At start: scratch directories of an earlier run go, a job found running failed, partial archives go. */
  async recover(): Promise<void> {
    await ensureDirs(this.#o.directory);
    // after the loop over the states below, which may still need `.work-` of nothing: scratch goes first
    for (const name of await readdir(this.#o.directory)) {
      if (name.startsWith('.work-')) await rm(join(this.#o.directory, name), { recursive: true, force: true });
    }
    for (const name of await readdir(this.#dirs.archives)) {
      if (name.endsWith('.partial')) await rm(join(this.#dirs.archives, name), { force: true });
    }
    for (const name of await readdir(this.#dirs.state)) {
      if (!JOB_FILE.test(name)) {
        if (name.endsWith('.tmp')) await rm(join(this.#dirs.state, name), { force: true });
        continue;
      }
      const state = asJobState(await readJsonFile(join(this.#dirs.state, name)));
      if (state?.status === 'running') {
        if (state.kind === 'restore') {
          await recoverRestore(this.#host(state.id, async () => undefined), state);
        } else {
          await writeJsonAtomic(join(this.#dirs.state, name), { ...state, status: 'failed', finishedAt: this.#now().toISOString(), error: { code: 'failed', changed: false } });
          this.#log(`[backup] job ${state.id} was running when the worker stopped; marked failed`);
        }
      } else if (state !== undefined && state.finishedAt !== null && this.#now().getTime() - Date.parse(state.finishedAt) > 7 * 86_400_000) {
        await rm(join(this.#dirs.state, name), { force: true });
      }
    }
    await this.#removeStaleQuietFiles();
  }

  /** A quiet file of a job that no longer runs is of no use; the web server writes a new one for the next restore. */
  async #removeStaleQuietFiles(): Promise<void> {
    let names: string[];
    try {
      names = await readdir(this.#dirs.quiet);
    } catch {
      return;
    }
    for (const name of names) {
      const state = await readJobState(this.#o.directory, name);
      if (state?.status !== 'running') await rm(join(this.#dirs.quiet, name), { force: true });
    }
  }

  /** Takes the oldest request, if any, and works it off. Resolves true if there was one. */
  async tick(): Promise<boolean> {
    const requests: JobRequest[] = [];
    for (const name of await readdir(this.#dirs.jobs)) {
      const match = JOB_FILE.exec(name);
      if (match === null) continue;
      const request = asJobRequest(await readJsonFile(join(this.#dirs.jobs, name)));
      if (request === undefined || request.id !== match[1]) {
        // Not a request we know: say so, and drop it so it does not stay in the way.
        this.#log(`[backup] ignoring an unreadable request file ${name}`);
        await rm(join(this.#dirs.jobs, name), { force: true });
        continue;
      }
      requests.push(request);
    }
    requests.sort((a, b) => a.requestedAt.localeCompare(b.requestedAt));
    const request = requests[0];
    if (request === undefined) return false;
    await this.#run(request);
    return true;
  }

  /**
   * Removes the archives that are older than the setting says. Nothing while a request waits: it may be a restore of one of them. Jobs and this run one
   * after the other in the loop, so no archive goes while a job reads it; a download that runs keeps its open file. Resolves with the names removed.
   */
  async cleanUp(): Promise<string[]> {
    const keepDays = (await this.#o.keepDays?.()) ?? null;
    if (keepDays === null || keepDays < 1) return [];
    if ((await readdir(this.#dirs.jobs)).some((name) => JOB_FILE.test(name))) return [];
    const archives: Array<{ name: string; createdAtMs: number }> = [];
    for (const name of await readdir(this.#dirs.archives)) {
      const info = await lstat(join(this.#dirs.archives, name)).catch(() => undefined);
      if (info?.isFile() === true) archives.push({ name, createdAtMs: info.mtimeMs });
    }
    const expired = expiredArchives(archives, keepDays, this.#now().getTime());
    for (const name of expired) {
      await rm(join(this.#dirs.archives, name), { force: true });
      this.#log(`[backup] removed ${name}: older than ${keepDays} days`);
    }
    return expired;
  }

  async #run(request: JobRequest): Promise<void> {
    const statePath = join(this.#dirs.state, `${request.id}.json`);
    let state: JobState = { id: request.id, kind: request.kind, status: 'running', step: null, archiveName: request.archiveName ?? null, startedAt: this.#now().toISOString(), finishedAt: null, error: null };
    const save = async (patch: Partial<JobState>): Promise<void> => {
      state = { ...state, ...patch };
      await writeJsonAtomic(statePath, state);
    };
    // The state "running" is written before the request goes, so the server never sees neither.
    await save({});
    await unlink(join(this.#dirs.jobs, `${request.id}.json`)).catch(() => undefined);
    const work = join(this.#o.directory, `.work-${request.id}`);
    try {
      if (request.kind === 'restore') {
        await runRestore(this.#host(request.id, save), request);
        return;
      }
      const archiveName = await this.#backup('backup', request, work, async (step) => save({ step }), request.includeImport === true);
      await save({ status: 'done', step: null, archiveName, finishedAt: this.#now().toISOString() });
    } catch (error) {
      const code = error instanceof JobError ? error.code : 'failed';
      this.#log(`[backup] job ${request.id} failed (${code}): ${error instanceof Error ? error.message : String(error)}`);
      await save({ status: 'failed', finishedAt: this.#now().toISOString(), error: { code, changed: false } }).catch(() => undefined);
    } finally {
      await rm(work, { recursive: true, force: true });
    }
  }

  #spawn(command: string, args: readonly string[], env?: Record<string, string>): ToolProcess {
    const proc = this.#o.runner.spawn({ command, args, ...(env !== undefined && { env }) });
    this.#active.add(proc);
    void proc.exit.finally(() => this.#active.delete(proc));
    if (this.#stopping) proc.kill();
    return proc;
  }

  /** Runs a tool with stdin from a file (or none) and stdout to a file (or nowhere); resolves with the exit status. */
  async #tool(command: string, args: readonly string[], io: { env?: Record<string, string>; stdin?: string; stdout?: string }): Promise<number> {
    const proc = this.#spawn(command, args, io.env);
    const copies: Array<Promise<unknown>> = [];
    if (io.stdout !== undefined) copies.push(pipeline(proc.stdout, createWriteStream(io.stdout, { mode: 0o600 })));
    else proc.stdout.resume();
    if (io.stdin !== undefined) copies.push(pipeline(createReadStream(io.stdin), proc.stdin).catch((error: NodeJS.ErrnoException) => { if (error.code !== 'EPIPE') throw error; }));
    else proc.stdin.end();
    const [status] = await Promise.all([proc.exit, ...copies]);
    return status;
  }

  /** What a restore job may use of the worker. */
  #host(id: string, save: (patch: Partial<JobState>) => Promise<void>): RestoreHost {
    return {
      id,
      options: this.#o,
      directory: this.#o.directory,
      filesDirectory: this.#o.filesDirectory,
      ...(this.#o.importDirectory !== undefined && { importDirectory: this.#o.importDirectory }),
      now: () => this.#now(),
      log: (line) => this.#log(line),
      save,
      tool: (command, args, io) => this.#tool(command, args, io),
      lines: (command, args, onLine) => this.#lines(command, args, onLine),
      spawn: (command, args, env) => this.#spawn(command, args, env),
      stopping: () => this.#stopping,
      safetyBackup: (request, work, includeImport) => this.#backup('before-restore', request, work, async () => undefined, includeImport),
    };
  }

  /** Runs a tool and hands every line of its output to `onLine`; resolves with the exit status. */
  async #lines(command: string, args: readonly string[], onLine: (line: string) => void): Promise<number> {
    const proc = this.#spawn(command, args);
    proc.stdin.end();
    const reader = createInterface({ input: proc.stdout, crlfDelay: Infinity });
    const read = (async () => {
      for await (const line of reader) onLine(line);
    })();
    const [status] = await Promise.all([proc.exit, read]);
    return status;
  }

  async #backup(kind: 'backup' | 'before-restore', request: JobRequest, work: string, step: (s: BackupStep) => Promise<void>, includeImport: boolean): Promise<string> {
    if (includeImport && this.#o.importDirectory === undefined) throw new JobError('import_not_available', 'This worker has no import folder (MARIE_IMPORT_DIR).');
    if (!(await this.#o.keys.exists())) throw new JobError('backup_key_missing', 'No backup key is stored.');
    await mkdir(work, { mode: 0o700 });
    await chmod(work, 0o700);
    const env = pgEnvironment(this.#o.databaseAdminUrl);
    const dump = join(work, 'database.dump');
    const files = join(work, 'files.tar');

    // The order matters (as in the script): stored files are written before their database record and never changed or deleted, so files copied after the dump
    // contain everything the dump refers to. MARIE may keep running.
    await step('dump');
    if ((await this.#tool('pg_dump', ['-Fc'], { env, stdout: dump })) !== 0) throw new JobError('failed', 'pg_dump failed');
    await step('files');
    const tarStatus = await this.#tool(
      'tar',
      ['-C', this.#o.filesDirectory, '--warning=no-file-changed', '--warning=no-file-removed', '--exclude=.tmp-*', '--exclude=.restore-new-*', '--exclude=.restore-old-*', '-cf', '-', '.'],
      { stdout: files },
    );
    if (tarStatus !== 0 && tarStatus !== 1) throw new JobError('failed', `tar of the files exited with ${tarStatus}`);

    // The exports of the old system (optional). Nothing here is written by a running fetch into a finished export: a fetch works in `.partial-*`,
    // which is left out, and a finished export is not changed.
    const importTar = join(work, 'import.tar');
    if (includeImport && this.#o.importDirectory !== undefined) {
      await step('import');
      const importRoot = this.#o.importDirectory;
      // A folder that does not exist yet is an empty one.
      await mkdir(importRoot, { recursive: true }).catch(() => undefined);
      const importStatus = await this.#tool(
        'tar',
        ['-C', importRoot, '--warning=no-file-changed', '--warning=no-file-removed', '--exclude=.partial-*', '--exclude=.restore-new-*', '--exclude=.restore-old-*', '-cf', '-', '.'],
        { stdout: importTar },
      );
      if (importStatus !== 0 && importStatus !== 1) throw new JobError('failed', `tar of the import folder exited with ${importStatus}`);
    }

    if ((await this.#tool('pg_restore', ['--list'], { env, stdin: dump })) !== 0) throw new JobError('failed', 'the dump cannot be read back');
    if ((await stat(files)).size === 0) throw new JobError('failed', 'the file archive is empty');
    if ((await this.#tool('tar', ['-tf', files], {})) !== 0) throw new JobError('failed', 'the file archive cannot be read back');
    if (includeImport) {
      if ((await stat(importTar)).size === 0) throw new JobError('failed', 'the import archive is empty');
      if ((await this.#tool('tar', ['-tf', importTar], {})) !== 0) throw new JobError('failed', 'the import archive cannot be read back');
    }
    await writeFile(
      join(work, 'SHA256SUMS'),
      `${await sha256(dump)}  database.dump\n${await sha256(files)}  files.tar\n${includeImport ? `${await sha256(importTar)}  import.tar\n` : ''}`,
      { mode: 0o600 },
    );

    const name = `marie-${kind}-${compactUtc(this.#now())}-${randomBytes(4).toString('hex')}.tar.enc`;
    const archive = join(this.#dirs.archives, name);
    const partial = `${archive}.partial`;
    try {
      await step('encrypt');
      const packer = this.#spawn('tar', ['-C', work, '-cf', '-', 'database.dump', 'files.tar', ...(includeImport ? ['import.tar'] : []), 'SHA256SUMS']);
      packer.stdin.end();
      const out = createWriteStream(partial, { mode: 0o600 });
      let fingerprint: string | undefined;
      try {
        fingerprint = await this.#o.keys.encrypt(packer.stdout, out);
      } finally {
        await new Promise<void>((resolve) => out.end(() => resolve()));
      }
      if (fingerprint === undefined) {
        packer.kill();
        throw new JobError('backup_key_missing', 'No backup key is stored.');
      }
      if ((await packer.exit) !== 0) throw new JobError('failed', 'tar of the archive failed');

      await step('verify');
      const lister = this.#spawn('tar', ['-tf', '-']);
      lister.stdout.resume();
      let listed: 'done' | 'no_key';
      try {
        listed = await this.#o.keys.decrypt(createReadStream(partial), lister.stdin);
      } finally {
        lister.stdin.end();
      }
      if (listed !== 'done' || (await lister.exit) !== 0) throw new JobError('failed', 'the encrypted archive could not be verified');

      await rename(partial, archive);
      await this.#o.record({ archiveName: name, fingerprint }).catch((error: unknown) => {
        // As in the script: the archive is there; only the page does not show the run.
        this.#log(`[backup] the archive ${name} was written, but recording it failed: ${error instanceof Error ? error.message : String(error)}`);
      });
      return name;
    } catch (error) {
      await rm(partial, { force: true });
      throw error;
    }
  }

  /** Polls until `stop()`. */
  start(): void {
    void this.heartbeat();
    this.#timer = setInterval(() => void this.heartbeat(), HEARTBEAT_INTERVAL_MS);
    let cleanedAt = 0;
    this.#loop = (async () => {
      while (!this.#stopping) {
        let worked = false;
        try {
          worked = await this.tick();
        } catch (error) {
          this.#log(`[backup] ${error instanceof Error ? error.message : String(error)}`);
        }
        if (!this.#stopping && (worked || Date.now() - cleanedAt >= CLEANUP_INTERVAL_MS)) {
          cleanedAt = Date.now();
          await this.cleanUp().catch((error: unknown) => this.#log(`[backup] removing old archives failed: ${error instanceof Error ? error.message : String(error)}`));
        }
        if (!worked && !this.#stopping) await new Promise<void>((resolve) => { this.#wake = resolve; setTimeout(resolve, this.#o.pollMs ?? 2000).unref(); });
      }
    })();
  }

  /** Aborts the running job (it is marked failed), removes its scratch and ends the loop. */
  async stop(): Promise<void> {
    this.#stopping = true;
    if (this.#timer !== undefined) clearInterval(this.#timer);
    for (const proc of this.#active) proc.kill();
    this.#wake?.();
    await this.#loop;
  }
}

async function sha256(path: string): Promise<string> {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(path)) hash.update(chunk as Buffer);
  return hash.digest('hex');
}
