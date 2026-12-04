/**
 * The fetch of an export from the old system, started from the web app (ADR-0024, step 4a): a job owned by the server process, one per
 * organization at a time, that starts after the commit of its command (`COMMIT_HOOKS`), like the run of the import (`import-run-job.ts`).
 *
 * The token: handed over once, in an object that this job wipes when the job ends; it lives in the memory of this process and in the
 * `Authorization` header of the requests, nowhere else (the audit log, the pending actions, the status, the log and every error carry
 * codes only; nothing here stores it).
 *
 * The files: while the fetch works they are in a directory the import folder's listing cannot show and `set_source` cannot choose (its
 * name starts with a dot, which `EXPORT_NAME` refuses). The manifest is written last, then the directory gets its final name
 * (`sevdesk-YYYY-MM-DD-HHMM`, with a suffix if that exists). A fetch that fails or is cancelled removes its partial directory; so does the
 * start of the server for those a dead process left (`cleanupPartials`). An existing export is never overwritten.
 *
 * What it keeps in memory per organization: the state, the times, the progress (the name of a fixed resource and counts), a short
 * failure code and the name of the finished export. Counts go to the signed-in person through `import_draft.fetch_status` and nowhere
 * else: the server log gets one line per start and end with the code only.
 */
import { access, constants, lstat, mkdir, readdir, rename, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { DomainError } from '@marie/core';
import { FetchExportError, fetchExport, type FetchProgress } from '@marie/import-sevdesk';
import { ImportDraftError, ORGANIZATION_ID, type ImportDraftService } from './import-draft-service.js';

export type FetchState = 'idle' | 'running' | 'finished' | 'failed' | 'cancelled';

export interface FetchStatus {
  readonly state: FetchState;
  readonly startedAt: string | null;
  readonly finishedAt: string | null;
  /** A fixed resource name and counts; null until the first report. */
  readonly progress: FetchProgress | null;
  /** The code of the failure; null unless the state is `failed`. */
  readonly failureCode: string | null;
  /** The name of the finished export in the import folder; null unless the state is `finished`. */
  readonly exportName: string | null;
}

/** The token in a box the job empties when it ends. */
export interface TokenBox {
  token: string;
}

/** The prefix of a directory that is still being written (not a valid export name). */
export const PARTIAL_PREFIX = '.partial-';

export interface ImportFetchJobOptions {
  readonly importDraft: ImportDraftService;
  /** Server log; only codes are written to it. */
  readonly log?: (line: string) => void;
  readonly clock?: () => Date;
  /** For tests: the network. The default is the global `fetch`; the host is fixed in the fetch module, not here. */
  readonly fetch?: typeof fetch;
  /** For tests: no waiting between requests. */
  readonly delayMs?: number;
  readonly sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
}

interface Memory {
  state: FetchState;
  startedAt: string | null;
  finishedAt: string | null;
  progress: FetchProgress | null;
  failureCode: string | null;
  exportName: string | null;
  controller: AbortController | undefined;
}

const pad = (value: number): string => String(value).padStart(2, '0');

/** `sevdesk-YYYY-MM-DD-HHMM` in UTC. */
export function exportBaseName(now: Date): string {
  return `sevdesk-${now.getUTCFullYear()}-${pad(now.getUTCMonth() + 1)}-${pad(now.getUTCDate())}-${pad(now.getUTCHours())}${pad(now.getUTCMinutes())}`;
}

const exists = (path: string): Promise<boolean> => lstat(path).then(() => true, () => false);

/** What may be said about a failure: a code, never a message. */
function failureCodeOf(error: unknown): string {
  if (error instanceof FetchExportError) return error.code;
  if (error instanceof DomainError) return error.code;
  return 'unexpected_error';
}

export class ImportFetchJob {
  readonly #options: ImportFetchJobOptions;
  readonly #memory = new Map<string, Memory>();
  readonly #active = new Set<Promise<void>>();
  #stopped = false;

  constructor(options: ImportFetchJobOptions) {
    this.#options = options;
  }

  /** Stops accepting new fetches, cancels active transfers, and waits up to `timeoutMs` for in-flight tasks to settle. */
  async stop(timeoutMs = 10_000): Promise<void> {
    this.#stopped = true;
    for (const memory of this.#memory.values()) memory.controller?.abort();
    if (this.#active.size === 0) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([
      Promise.allSettled([...this.#active]),
      new Promise<void>((resolve) => {
        timer = setTimeout(resolve, timeoutMs);
        timer.unref?.();
      }),
    ]);
    if (timer !== undefined) clearTimeout(timer);
  }

  #now(): Date {
    return this.#options.clock?.() ?? new Date();
  }

  status(organizationId: string): FetchStatus {
    const memory = this.#memory.get(organizationId);
    if (memory === undefined) return { state: 'idle', startedAt: null, finishedAt: null, progress: null, failureCode: null, exportName: null };
    return { state: memory.state, startedAt: memory.startedAt, finishedAt: memory.finishedAt, progress: memory.progress, failureCode: memory.failureCode, exportName: memory.exportName };
  }

  isRunning(organizationId: string): boolean {
    return this.#memory.get(organizationId)?.state === 'running';
  }

  /** The import folder (and any existing organization subfolder) exists and the server may write in it; throws `import_fetch_disk`. */
  async checkWritable(organizationId: string): Promise<void> {
    if (!ORGANIZATION_ID.test(organizationId)) {
      throw new ImportDraftError('import_source_invalid', 'Invalid organization identifier.');
    }
    try {
      const root = await this.#options.importDraft.realRoot();
      await access(root, constants.W_OK);
      const orgDir = join(root, organizationId);
      let info: Awaited<ReturnType<typeof lstat>> | undefined;
      try {
        info = await lstat(orgDir);
      } catch (error) {
        if ((error as { code?: unknown }).code !== 'ENOENT') throw error;
      }
      if (info !== undefined) {
        if (info.isSymbolicLink() || !info.isDirectory()) throw new Error('not a directory');
        await access(orgDir, constants.W_OK);
      }
    } catch (error) {
      if (error instanceof ImportDraftError && error.code === 'import_source_invalid') throw error;
      throw new ImportDraftError('import_fetch_disk', 'The server cannot write to the import folder (MARIE_IMPORT_DIR).');
    }
  }

  /** Takes the place of the one fetch of the organization; false when one is working. Synchronous, so two commands cannot both get it. */
  reserve(organizationId: string): boolean {
    if (this.#stopped || this.isRunning(organizationId)) return false;
    this.#memory.set(organizationId, { state: 'running', startedAt: this.#now().toISOString(), finishedAt: null, progress: null, failureCode: null, exportName: null, controller: new AbortController() });
    return true;
  }

  /** Gives the place back when the command that reserved it was rolled back: as if nothing had been asked. */
  release(organizationId: string, previous: FetchStatus): void {
    const memory = this.#memory.get(organizationId);
    if (memory === undefined || memory.state !== 'running') return;
    if (previous.state === 'idle') this.#memory.delete(organizationId);
    else this.#memory.set(organizationId, { ...previous, controller: undefined });
  }

  /** Stops the fetch of the organization; false when none is working. The job ends as `cancelled` and removes what it wrote. */
  cancel(organizationId: string): boolean {
    const memory = this.#memory.get(organizationId);
    if (memory === undefined || memory.state !== 'running') return false;
    memory.controller?.abort();
    return true;
  }

  /** Starts the fetch of a reserved place. Call it after the transaction of the command has committed. Returns when the fetch is over. */
  launch(organizationId: string, box: TokenBox): Promise<void> {
    const memory = this.#memory.get(organizationId);
    const log = this.#options.log ?? (() => undefined);
    if (memory === undefined || memory.state !== 'running' || memory.controller === undefined) {
      box.token = '';
      return Promise.resolve();
    }
    log('[import] fetch started');
    const controller = memory.controller;
    const tracked = this.#execute(organizationId, box, memory, controller.signal)
      .then(
        (name) => {
          memory.exportName = name;
          memory.state = 'finished';
          log('[import] fetch finished');
        },
        (error: unknown) => {
          if (error instanceof FetchExportError && error.code === 'import_fetch_cancelled') {
            memory.state = 'cancelled';
            log('[import] fetch cancelled');
          } else {
            memory.failureCode = failureCodeOf(error);
            memory.state = 'failed';
            log(`[import] fetch failed (${memory.failureCode})`);
          }
        },
      )
      .finally(() => {
        box.token = '';
        memory.finishedAt = this.#now().toISOString();
        memory.controller = undefined;
        this.#active.delete(tracked);
      });
    this.#active.add(tracked);
    return tracked;
  }

  /** Takes a name for the export and makes the partial directory for it; never a name that exists. */
  async #claim(root: string): Promise<{ readonly name: string; readonly partial: string; readonly final: string }> {
    const base = exportBaseName(this.#now());
    for (let suffix = 1; suffix < 1000; suffix += 1) {
      const name = suffix === 1 ? base : `${base}-${suffix}`;
      const final = join(root, name);
      const partial = join(root, `${PARTIAL_PREFIX}${name}`);
      if (await exists(final)) continue;
      try {
        await mkdir(partial); // not recursive: fails when it exists
      } catch (error) {
        if ((error as { code?: unknown }).code === 'EEXIST') continue;
        throw new ImportDraftError('import_fetch_disk', 'The export cannot be written to the import folder.');
      }
      return { name, partial, final };
    }
    throw new ImportDraftError('import_fetch_disk', 'No free name for the export in the import folder.');
  }

  async #execute(organizationId: string, box: TokenBox, memory: Memory, signal: AbortSignal): Promise<string> {
    const options = this.#options;
    let orgRoot: string;
    try {
      orgRoot = await options.importDraft.ensureOrgRoot(organizationId);
    } catch (error) {
      if (error instanceof ImportDraftError && error.code === 'import_source_invalid') throw error;
      throw new ImportDraftError('import_fetch_disk', 'The server cannot write to the import folder (MARIE_IMPORT_DIR).');
    }
    const { name, partial, final } = await this.#claim(orgRoot);
    try {
      await fetchExport({
        token: box.token,
        outDirectory: partial,
        fetch: options.fetch ?? globalThis.fetch,
        clock: () => this.#now(),
        signal,
        allFiles: true,
        removeOnFailure: true,
        onProgress: (progress) => {
          memory.progress = progress;
        },
        ...(options.delayMs !== undefined && { delayMs: options.delayMs }),
        ...(options.sleep !== undefined && { sleep: options.sleep }),
      });
      if (signal.aborted) throw new FetchExportError('import_fetch_cancelled');
      // an export that exists is never replaced (a rename onto an empty directory would succeed)
      if (await exists(final)) throw new ImportDraftError('import_fetch_disk', 'The export name was taken meanwhile.');
      try {
        await rename(partial, final);
      } catch {
        throw new ImportDraftError('import_fetch_disk', 'The export cannot be written to the import folder.');
      }
      return name;
    } catch (error) {
      await rm(partial, { recursive: true, force: true }).catch(() => undefined);
      throw error;
    }
  }

  /** Removes the partial directories a dead process left. Call it once at the start of the server, before any fetch. Returns how many it removed. */
  async cleanupPartials(): Promise<number> {
    const root = await this.#options.importDraft.realRoot();
    let removed = 0;
    const cleanDir = async (dir: string): Promise<void> => {
      for (const entry of await readdir(dir)) {
        if (!entry.startsWith(PARTIAL_PREFIX)) continue;
        const path = join(dir, entry);
        const info = await lstat(path);
        if (!info.isDirectory()) continue; // a link or a file with that name is not ours
        await rm(path, { recursive: true, force: true });
        removed += 1;
      }
    };
    await cleanDir(root);
    for (const entry of await readdir(root)) {
      if (!ORGANIZATION_ID.test(entry)) continue;
      const orgDir = join(root, entry);
      const info = await lstat(orgDir);
      if (!info.isDirectory() || info.isSymbolicLink()) continue;
      await cleanDir(orgDir);
    }
    return removed;
  }
}
