/**
 * Backups started and downloaded in the web app. The web server never makes a backup itself: it writes a request file to the volume it shares with the
 * backup worker (`backup-worker.ts`, a service of its own that holds the admin credentials), reads the state files the worker writes and serves the archives.
 * Only the installation owner may start, download or delete one. What the audit log keeps: that it happened, by whom and the archive name; never content.
 */
import { randomBytes, randomUUID } from 'node:crypto';
import { constants, createWriteStream, type WriteStream } from 'node:fs';
import { open, readdir, rename, rm, stat, lstat, type FileHandle } from 'node:fs/promises';
import { join } from 'node:path';
import { Transform, type Readable } from 'node:stream';
import type { UnitOfWork } from '@marie/core';
import type { PgBackupKeyStore } from '@marie/db';
import { BACKUP_MAGIC } from '../backup-crypto.js';
import { parseTypedKey, sealRestoreKeys } from '../backup-restore-keys.js';
import {
  ARCHIVE_NAME,
  compactUtc,
  readJobState,
  archiveKindOf,
  asJobRequest,
  asJobState,
  dirs,
  ensureDirs,
  HEARTBEAT_MAX_AGE_MS,
  JOB_FILE,
  queuedState,
  readJsonFile,
  writeJsonAtomic,
  type ArchiveKind,
  type JobRequest,
  type JobState,
} from '../backup-files.js';
import type { AuthService, SignedInContext } from './auth-service.js';
import { HttpError } from './http.js';
import type { SecretBox } from './secret-box.js';

export interface ArchiveView {
  readonly name: string;
  readonly sizeBytes: number;
  readonly createdAt: string;
  readonly kind: ArchiveKind;
}

export interface BackupServerView {
  readonly archives: ArchiveView[];
  readonly job: JobState | null;
  /** This server has an import folder (`MARIE_IMPORT_DIR`): a backup may take the exports of the old system along. */
  readonly importFolder: boolean;
}

/** The job as the page shows it for a polling restore; `kind` tells the page what it is looking at. */

export interface BackupArchiveServiceOptions {
  readonly directory: string;
  readonly store: PgBackupKeyStore;
  readonly unitOfWork: UnitOfWork;
  readonly clock: () => Date;
  /** The fresh confirmation (password and code) a restore needs. */
  readonly auth: Pick<AuthService, 'reauthenticate'>;
  /** The largest archive an upload may be (default 20 GB). */
  readonly uploadMaxBytes?: number;
  /** This installation's secret box: seals the keys of a restore during setup for the worker. Absent: such a restore is refused (`backup_service_unavailable`). */
  readonly secrets?: SecretBox;
  /** The server has an import folder (`MARIE_IMPORT_DIR`). Absent: no, and a backup with `includeImport` is refused (`import_not_available`). */
  readonly importFolder?: boolean;
  /** Called once a restore request is written: the web server starts to watch that job (see `maintenance.ts`). */
  readonly onRestoreStart?: (jobId: string) => void;
}

export const DEFAULT_UPLOAD_MAX_BYTES = 20 * 1024 * 1024 * 1024;

const RECENT_JOB_MS = 60 * 60 * 1000;

export class BackupArchiveService {
  readonly #o: BackupArchiveServiceOptions;
  readonly #dirs: ReturnType<typeof dirs>;
  #starting = false;
  #uploading = false;

  constructor(options: BackupArchiveServiceOptions) {
    this.#o = options;
    this.#dirs = dirs(options.directory);
  }

  /** The worker has touched its heartbeat in the last 30 seconds. */
  async available(): Promise<boolean> {
    try {
      const info = await stat(this.#dirs.heartbeat);
      return this.#o.clock().getTime() - info.mtimeMs < HEARTBEAT_MAX_AGE_MS;
    } catch {
      return false;
    }
  }

  /** The `server` field of the backup status: null without a worker; the archives, the job and the import folder only for the installation owner (a job of a restore carries its id, which needs no session). */
  async serverView(isInstallationOwner: boolean): Promise<BackupServerView | null> {
    if (!(await this.available())) return null;
    if (!isInstallationOwner) return { archives: [], job: null, importFolder: false };
    return { archives: await this.#archives(), job: await this.#job(), importFolder: this.#o.importFolder === true };
  }

  async #archives(): Promise<ArchiveView[]> {
    const found: ArchiveView[] = [];
    let names: string[];
    try {
      names = await readdir(this.#dirs.archives);
    } catch {
      return [];
    }
    for (const name of names) {
      const kind = archiveKindOf(name);
      if (kind === undefined) continue;
      try {
        const info = await lstat(join(this.#dirs.archives, name));
        if (!info.isFile()) continue;
        found.push({ name, sizeBytes: info.size, createdAt: info.mtime.toISOString(), kind });
      } catch {
        // gone meanwhile
      }
    }
    return found.sort((a, b) => b.createdAt.localeCompare(a.createdAt) || b.name.localeCompare(a.name));
  }

  async #requests(): Promise<JobRequest[]> {
    const out: JobRequest[] = [];
    let names: string[];
    try {
      names = await readdir(this.#dirs.jobs);
    } catch {
      return [];
    }
    for (const name of names) {
      if (!JOB_FILE.test(name)) continue;
      const request = asJobRequest(await readJsonFile(join(this.#dirs.jobs, name)));
      if (request !== undefined) out.push(request);
    }
    return out;
  }

  async #states(): Promise<JobState[]> {
    const out: JobState[] = [];
    let names: string[];
    try {
      names = await readdir(this.#dirs.state);
    } catch {
      return [];
    }
    for (const name of names) {
      if (!JOB_FILE.test(name)) continue;
      const state = asJobState(await readJsonFile(join(this.#dirs.state, name)));
      if (state !== undefined) out.push(state);
    }
    return out;
  }

  /** The running (or waiting) job, else the newest finished one of the last hour, else null. */
  async #job(): Promise<JobState | null> {
    const states = await this.#states();
    const known = new Set(states.map((s) => s.id));
    // A request the worker has not yet picked up has no state; one it has picked up may still have both for a moment: the state wins.
    const all = [...states, ...(await this.#requests()).filter((r) => !known.has(r.id)).map(queuedState)];
    const open = all.filter((s) => s.status === 'queued' || s.status === 'running').sort((a, b) => b.startedAt.localeCompare(a.startedAt));
    if (open[0] !== undefined) return open[0];
    const now = this.#o.clock().getTime();
    const recent = all
      .filter((s) => s.finishedAt !== null && now - Date.parse(s.finishedAt) <= RECENT_JOB_MS)
      .sort((a, b) => (b.finishedAt ?? '').localeCompare(a.finishedAt ?? ''));
    return recent[0] ?? null;
  }

  async #requireOwner(context: SignedInContext): Promise<void> {
    if ((await this.#o.store.owner()) !== context.userId) {
      throw new HttpError(403, 'not_installation_owner', 'Only the person who set up this installation may do this.');
    }
  }

  /**
   * Writes a request for the worker. 409 `backup_service_unavailable`, `backup_key_missing`, `backup_busy` or `import_not_available` (`includeImport` on a server
   * without an import folder); 403 `not_installation_owner`. Whether the worker can reach the folder is the worker's to say (the job fails with the same code).
   */
  async start(context: SignedInContext, options: { includeImport?: boolean } = {}): Promise<JobState> {
    await this.#requireOwner(context);
    const includeImport = options.includeImport === true;
    if (includeImport && this.#o.importFolder !== true) throw new HttpError(409, 'import_not_available', 'This server has no import folder (MARIE_IMPORT_DIR).');
    if (!(await this.available())) throw new HttpError(409, 'backup_service_unavailable', 'The backup service is not running.');
    if ((await this.#o.store.status()).keyCount === 0) throw new HttpError(409, 'backup_key_missing', 'Set the backup key first.');
    if (this.#starting) throw busy();
    this.#starting = true;
    try {
      const current = await this.#job();
      if (current !== null && (current.status === 'queued' || current.status === 'running')) throw busy();
      await ensureDirs(this.#o.directory);
      const request: JobRequest = { id: randomUUID(), kind: 'backup', requestedAt: this.#o.clock().toISOString(), requestedBy: context.userId, ...(includeImport && { includeImport: true }) };
      await writeJsonAtomic(join(this.#dirs.jobs, `${request.id}.json`), request);
      await this.#audit(context, 'installation.backup_start', { includeImport }, { jobId: request.id });
      return queuedState(request);
    } finally {
      this.#starting = false;
    }
  }

  /**
   * Takes an archive from the browser: the raw body, streamed to the volume, checked for the magic bytes of an encrypted MARIE archive (`MARIEBK1`)
   * and the size limit. The name the person's file had is informational only: the archive gets a name of the volume's own scheme.
   * 400 `not_a_backup`, 413 `too_large`, 409 `backup_busy` / `backup_service_unavailable`, 403 `not_installation_owner`.
   */
  async upload(context: SignedInContext, body: Readable, declaredBytes: number | undefined, fileName: string | undefined): Promise<ArchiveView> {
    await this.#requireOwner(context);
    const view = await this.#acceptUpload(body, declaredBytes);
    await this.#audit(context, 'installation.backup_upload', { archiveName: view.name, ...(fileName !== undefined && { fileName: fileName.slice(0, 200) }) }, { sizeBytes: view.sizeBytes });
    return view;
  }

  /** The part of an upload that does not depend on who sends it (the caller has decided that the sender may). */
  async #acceptUpload(body: Readable, declaredBytes: number | undefined): Promise<ArchiveView> {
    if (!(await this.available())) throw new HttpError(409, 'backup_service_unavailable', 'The backup service is not running.');
    const limit = this.#o.uploadMaxBytes ?? DEFAULT_UPLOAD_MAX_BYTES;
    // A refused request leaves its body unread: the connection is closed with the answer.
    const close = { headers: { Connection: 'close' } };
    if (this.#uploading || this.#starting) throw new HttpError(409, 'backup_busy', 'A backup or restore is already running.', close);
    this.#uploading = true;
    try {
      const current = await this.#job();
      if (current !== null && (current.status === 'queued' || current.status === 'running')) throw new HttpError(409, 'backup_busy', 'A backup or restore is already running.', close);
      if (declaredBytes !== undefined && declaredBytes > limit) throw tooLarge(limit, close);
      await ensureDirs(this.#o.directory);
      const name = `marie-upload-${compactUtc(this.#o.clock())}-${randomBytes(4).toString('hex')}.tar.enc`;
      const path = join(this.#dirs.archives, name);
      const partial = `${path}.partial`;
      let total = 0;
      let head = Buffer.alloc(0);
      const checker = new Transform({
        transform(chunk: Buffer, _encoding, callback) {
          total += chunk.length;
          if (total > limit) return callback(tooLarge(limit, close));
          if (head.length < BACKUP_MAGIC.length) {
            head = Buffer.concat([head, chunk.subarray(0, BACKUP_MAGIC.length - head.length)]);
            if (head.length === BACKUP_MAGIC.length && !head.equals(BACKUP_MAGIC)) return callback(notABackup(close));
          }
          callback(null, chunk);
        },
        flush(callback) {
          callback(head.length === BACKUP_MAGIC.length && head.equals(BACKUP_MAGIC) ? null : notABackup(close));
        },
      });
      try {
        await receive(body, checker, createWriteStream(partial, { flags: 'wx', mode: 0o600 }));
        await rename(partial, path);
      } catch (error) {
        await rm(partial, { force: true });
        if (error instanceof HttpError) throw error;
        // The connection broke off: nothing to answer to.
        throw new HttpError(400, 'upload_interrupted', 'The upload did not arrive completely.', close);
      }
      const info = await lstat(path);
      return { name, sizeBytes: info.size, createdAt: info.mtime.toISOString(), kind: 'upload' };
    } finally {
      this.#uploading = false;
    }
  }

  /**
   * Asks the worker to replace the installation by an archive of the volume. The owner only, after a fresh confirmation like the backup key. Nothing
   * is checked of the archive here (the worker opens it); 404 `backup_not_found`, 409 `backup_busy`, 403 `reauthentication_failed`.
   */
  async restoreStart(context: SignedInContext, input: { archiveName: string; currentPassword: string; code: string; address: string }): Promise<JobState> {
    await this.#requireOwner(context);
    if (!(await this.available())) throw new HttpError(409, 'backup_service_unavailable', 'The backup service is not running.');
    if (this.#starting || this.#uploading) throw busy();
    this.#starting = true;
    try {
      const current = await this.#job();
      if (current !== null && (current.status === 'queued' || current.status === 'running')) throw busy();
      const info = ARCHIVE_NAME.test(input.archiveName) ? await lstat(join(this.#dirs.archives, input.archiveName)).catch(() => undefined) : undefined;
      if (info === undefined || !info.isFile()) throw new HttpError(404, 'backup_not_found', 'No such archive.');
      await this.#o.auth.reauthenticate(context, { currentPassword: input.currentPassword, code: input.code, address: input.address });
      await ensureDirs(this.#o.directory);
      const request: JobRequest = { id: randomUUID(), kind: 'restore', requestedAt: this.#o.clock().toISOString(), requestedBy: context.userId, archiveName: input.archiveName };
      await this.#audit(context, 'installation.restore_start', { archiveName: input.archiveName }, { jobId: request.id });
      await writeJsonAtomic(join(this.#dirs.jobs, `${request.id}.json`), request);
      this.#o.onRestoreStart?.(request.id);
      return queuedState(request);
    } finally {
      this.#starting = false;
    }
  }

  // --- a restore into a fresh installation, during its setup -----------------------------------------------------------
  // Nobody is signed in: the caller (`api.ts`) has checked the setup token (throttled, and false once setup is complete). Nothing here reads the database.

  /** For `GET /api/setup`: 'available' when the worker has a fresh heartbeat, else 'starting'. */
  async setupRestoreState(): Promise<'starting' | 'available'> {
    return (await this.available()) ? 'available' : 'starting';
  }

  /** The archives on the volume (a person may have put one there with the script, or uploaded one earlier). */
  async setupArchives(): Promise<ArchiveView[]> {
    if (!(await this.available())) throw new HttpError(409, 'backup_service_unavailable', 'The backup service is not running.');
    return this.#archives();
  }

  async setupUpload(body: Readable, declaredBytes: number | undefined): Promise<ArchiveView> {
    return this.#acceptUpload(body, declaredBytes);
  }

  /** A restore job (queued or running) exists: setup must wait for it. */
  async restoreInProgress(): Promise<boolean> {
    if (this.#starting) return true;
    const all = [...(await this.#states()), ...(await this.#requests()).map(queuedState)];
    return all.some((state) => state.kind === 'restore' && (state.status === 'queued' || state.status === 'running'));
  }

  /**
   * Asks the worker to restore the archive into this installation, which is not set up. The two keys are sealed with this installation's key for the job and
   * go into the request file only. 400 `invalid_backup_key` / `invalid_secret_key`, 404 `backup_not_found`, 409 `backup_busy` / `backup_service_unavailable`.
   * Whether the installation is really not set up is decided by the worker, on the live database (the token check of the caller is no boundary).
   */
  async setupRestoreStart(input: { archiveName: string; backupKey: string; secretKey: string }): Promise<JobState> {
    const backupKey = parseTypedKey(input.backupKey);
    if (backupKey === undefined) throw new HttpError(400, 'invalid_backup_key', 'The backup key must be 32 bytes, base64 encoded, as on the recovery sheet.', { code: 'invalid_backup_key' });
    const secretKey = parseTypedKey(input.secretKey);
    if (secretKey === undefined) throw new HttpError(400, 'invalid_secret_key', 'MARIE_SECRET_KEY must be 32 bytes, base64 encoded, as on the recovery sheet.', { code: 'invalid_secret_key' });
    try {
      if (this.#o.secrets === undefined || !(await this.available())) throw new HttpError(409, 'backup_service_unavailable', 'The backup service is not running.');
      if (this.#starting || this.#uploading) throw busy();
      this.#starting = true;
      try {
        const current = await this.#job();
        if (current !== null && (current.status === 'queued' || current.status === 'running')) throw busy();
        const info = ARCHIVE_NAME.test(input.archiveName) ? await lstat(join(this.#dirs.archives, input.archiveName)).catch(() => undefined) : undefined;
        if (info === undefined || !info.isFile()) throw new HttpError(404, 'backup_not_found', 'No such archive.');
        await ensureDirs(this.#o.directory);
        const id = randomUUID();
        const request: JobRequest = {
          id,
          kind: 'restore',
          requestedAt: this.#o.clock().toISOString(),
          requestedBy: null,
          archiveName: input.archiveName,
          sealedKeys: sealRestoreKeys(this.#o.secrets, id, { backupKey, secretKey }),
        };
        await writeJsonAtomic(join(this.#dirs.jobs, `${id}.json`), request);
        this.#o.onRestoreStart?.(id);
        return queuedState(request);
      } finally {
        this.#starting = false;
      }
    } finally {
      backupKey.fill(0);
      secretKey.fill(0);
    }
  }

  /** The state of a restore by its id: no session, no database (it must keep answering while the installation is replaced). 404 for anything else. */
  async restoreJob(id: string): Promise<JobState> {
    const state = await readJobState(this.#o.directory, id);
    if (state !== undefined && state.kind === 'restore') return state;
    // A request the worker has not picked up yet has no state.
    const request = JOB_FILE.test(`${id}.json`) ? asJobRequest(await readJsonFile(join(this.#dirs.jobs, `${id}.json`))) : undefined;
    if (request !== undefined && request.kind === 'restore' && request.id === id) return queuedState(request);
    throw new HttpError(404, 'not_found', 'No such restore.');
  }

  /** The last restore made from the web app, from the installation's own database. */
  async lastRestore(): Promise<{ finishedAt: string; archiveName: string } | null> {
    const last = await this.#o.store.lastRestore();
    return last === null ? null : { finishedAt: last.finishedAt.toISOString(), archiveName: last.archiveName };
  }

  /** Opens an archive for download (the caller streams it and closes the handle). 404 for any name that is not an archive of the volume. */
  async openDownload(context: SignedInContext, name: string): Promise<{ handle: FileHandle; sizeBytes: number }> {
    await this.#requireOwner(context);
    const path = await this.#archivePath(name);
    let handle: FileHandle | undefined;
    try {
      // O_NOFOLLOW: a link put in the folder is not followed.
      handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
      const info = await handle.stat();
      if (!info.isFile()) throw new Error('not a file');
      await this.#audit(context, 'installation.backup_download', { archiveName: name }, { recorded: true });
      return { handle, sizeBytes: info.size };
    } catch (error) {
      await handle?.close().catch(() => undefined);
      if (error instanceof HttpError) throw error;
      throw notFound();
    }
  }

  async delete(context: SignedInContext, name: string): Promise<void> {
    await this.#requireOwner(context);
    const path = await this.#archivePath(name);
    const info = await lstat(path).catch(() => undefined);
    if (info === undefined || !info.isFile()) throw notFound();
    // A job in flight may be reading this archive (a restore) or about to list it: nothing is deleted under it.
    const current = await this.#job();
    if (current !== null && (current.status === 'queued' || current.status === 'running')) throw busy();
    await rm(path, { force: true });
    await this.#audit(context, 'installation.backup_delete', { archiveName: name }, { recorded: true });
  }

  async #archivePath(name: string): Promise<string> {
    if (!(await this.available())) throw new HttpError(409, 'backup_service_unavailable', 'The backup service is not running.');
    if (!ARCHIVE_NAME.test(name)) throw notFound();
    return join(this.#dirs.archives, name);
  }

  async #audit(context: SignedInContext, command: string, input: Record<string, unknown>, output: Record<string, unknown>): Promise<void> {
    // To an organization the person owns, like the event of the backup key.
    const organization = context.organization?.role === 'owner' ? context.organization : context.memberships.find((m) => m.role === 'owner');
    if (organization === undefined) throw new HttpError(403, 'no_organization', 'This account belongs to no organization.');
    const now = this.#o.clock();
    await this.#o.unitOfWork.run(
      { actor: { type: 'user', id: context.userId, scopes: new Set() }, channel: 'ui', organizationId: organization.organizationId, now },
      async (scope) => {
        await scope.audit.append({
          organizationId: organization.organizationId,
          occurredAt: now.toISOString(),
          actorType: 'user',
          actorId: context.userId,
          channel: 'ui',
          command,
          input,
          output,
        });
      },
    );
  }
}

/**
 * body -> checker -> file. Not `pipeline`: that destroys the request on an error, and with it the connection the refusal has to be answered on.
 * On an error the rest of the body is read and thrown away; the answer goes with `Connection: close`. The error is reported once the file is closed:
 * its opening may still be under way, and would make the file after the caller has removed it.
 */
function receive(body: Readable, checker: Transform, out: WriteStream): Promise<void> {
  return new Promise((resolve, reject) => {
    let failed = false;
    const fail = (error: unknown): void => {
      if (failed) return;
      failed = true;
      body.unpipe(checker);
      body.resume();
      checker.destroy();
      if (out.closed) return reject(error);
      out.once('close', () => reject(error));
      out.destroy();
    };
    body.once('error', fail);
    body.once('close', () => {
      if (!body.readableEnded) fail(new Error('the connection broke off'));
    });
    checker.once('error', fail);
    out.once('error', fail);
    out.once('finish', () => {
      if (!failed) resolve();
    });
    body.pipe(checker).pipe(out);
  });
}

const tooLarge = (limit: number, options: { headers: Record<string, string> }): HttpError =>
  new HttpError(413, 'too_large', `The archive is larger than the limit of ${Math.floor(limit / 1024 / 1024)} MB.`, options);
const notABackup = (options: { headers: Record<string, string> }): HttpError =>
  new HttpError(400, 'not_a_backup', 'This file is not an encrypted MARIE backup.', options);
const busy = (): HttpError => new HttpError(409, 'backup_busy', 'A backup or restore is already running.');
const notFound = (): HttpError => new HttpError(404, 'not_found', 'No such archive.');
