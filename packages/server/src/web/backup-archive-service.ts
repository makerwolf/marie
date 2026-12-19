/**
 * Backups started and downloaded in the web app. The web server never makes a backup itself: it writes a request file to the volume it shares with the
 * backup worker (`backup-worker.ts`, a service of its own that holds the admin credentials), reads the state files the worker writes and serves the archives.
 * Only the installation owner may start, download or delete one. What the audit log keeps: that it happened, by whom and the archive name; never content.
 */
import { randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { open, readdir, rm, stat, lstat, type FileHandle } from 'node:fs/promises';
import { join } from 'node:path';
import type { UnitOfWork } from '@marie/core';
import type { PgBackupKeyStore } from '@marie/db';
import {
  ARCHIVE_NAME,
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
import type { SignedInContext } from './auth-service.js';
import { HttpError } from './http.js';

export interface ArchiveView {
  readonly name: string;
  readonly sizeBytes: number;
  readonly createdAt: string;
  readonly kind: ArchiveKind;
}

export interface BackupServerView {
  readonly archives: ArchiveView[];
  readonly job: JobState | null;
}

export interface BackupArchiveServiceOptions {
  readonly directory: string;
  readonly store: PgBackupKeyStore;
  readonly unitOfWork: UnitOfWork;
  readonly clock: () => Date;
}

const RECENT_JOB_MS = 60 * 60 * 1000;

export class BackupArchiveService {
  readonly #o: BackupArchiveServiceOptions;
  readonly #dirs: ReturnType<typeof dirs>;
  #starting = false;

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

  /** The `server` field of the backup status: null without a worker; the archives only for the installation owner. */
  async serverView(isInstallationOwner: boolean): Promise<BackupServerView | null> {
    if (!(await this.available())) return null;
    return { archives: isInstallationOwner ? await this.#archives() : [], job: await this.#job() };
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

  /** Writes a request for the worker. 409 `backup_service_unavailable`, `backup_key_missing` or `backup_busy`; 403 `not_installation_owner`. */
  async start(context: SignedInContext): Promise<JobState> {
    await this.#requireOwner(context);
    if (!(await this.available())) throw new HttpError(409, 'backup_service_unavailable', 'The backup service is not running.');
    if ((await this.#o.store.status()).keyCount === 0) throw new HttpError(409, 'backup_key_missing', 'Set the backup key first.');
    if (this.#starting) throw busy();
    this.#starting = true;
    try {
      const current = await this.#job();
      if (current !== null && (current.status === 'queued' || current.status === 'running')) throw busy();
      await ensureDirs(this.#o.directory);
      const request: JobRequest = { id: randomUUID(), kind: 'backup', requestedAt: this.#o.clock().toISOString(), requestedBy: context.userId };
      await writeJsonAtomic(join(this.#dirs.jobs, `${request.id}.json`), request);
      await this.#audit(context, 'installation.backup_start', {}, { jobId: request.id });
      return queuedState(request);
    } finally {
      this.#starting = false;
    }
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

const busy = (): HttpError => new HttpError(409, 'backup_busy', 'A backup or restore is already running.');
const notFound = (): HttpError => new HttpError(404, 'not_found', 'No such archive.');
