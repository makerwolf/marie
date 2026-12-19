/**
 * The web server while the backup worker restores the installation. The worker tells the server through its state file for the job that it is
 * waiting for it (`waiting_for_server`); the server then answers every request with 503 `maintenance` (except `GET /api/health`, which Docker asks, and
 * the status of the restore, which the page asks), waits for requests and work in flight, ends its database connections and writes `quiet/<job id>`.
 * When the job is finished (`done` or `failed`) the server exits, and Docker (`restart: unless-stopped`) starts it again with fresh connections.
 * A server that starts while such a job is `running` at `waiting_for_server` or `swap` enters maintenance without touching the database.
 * Nothing here knows more of the job than its id, its status and its step.
 */
import { mkdir, writeFile } from 'node:fs/promises';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { dirs, quietFile, readJobState, type JobState } from '../backup-files.js';
import { HttpError, sendJson } from './http.js';

export interface MaintenanceOptions {
  readonly directory: string;
  /** Ends what keeps the database busy: background jobs and connections. Called once, after requests in flight have ended. */
  readonly quiesce: () => Promise<void>;
  /** The process ends (Docker starts it again). */
  readonly exit: (code: number) => void;
  readonly log?: (line: string) => void;
  /** How often the state file is read (default 1 s). */
  readonly pollMs?: number;
  /** How long after the job is finished the process exits (default 3 s): the page reads the last state first. */
  readonly exitDelayMs?: number;
  /** The longest wait for requests in flight, and for `quiesce` (default 45 s each). */
  readonly drainMs?: number;
}

const RESTORE_STATUS = /^\/api\/installation\/restore\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\/*$/u;

export class RestoreMaintenance {
  readonly #o: MaintenanceOptions;
  #entered = false;
  #quiet = false;
  #inFlight = 0;
  #idle: Array<() => void> = [];
  #watching: string | undefined;
  #since = 0;
  #timer: NodeJS.Timeout | undefined;
  #exiting = false;

  constructor(options: MaintenanceOptions) {
    this.#o = options;
  }

  #log = (line: string): void => (this.#o.log ?? (() => undefined))(line);

  /** Maintenance is on: every request but the two allowed ones is refused. */
  get entered(): boolean {
    return this.#entered;
  }

  /** The server has ended its work and written the quiet file. */
  get quiet(): boolean {
    return this.#quiet;
  }

  /** Counts a request until its response is over. Call it for every request. */
  track(res: ServerResponse): void {
    this.#inFlight += 1;
    let counted = true;
    const done = (): void => {
      if (!counted) return;
      counted = false;
      this.#inFlight -= 1;
      if (this.#inFlight === 0) for (const resolve of this.#idle.splice(0)) resolve();
    };
    res.once('close', done);
    res.once('finish', done);
  }

  /**
   * In maintenance: answers a request with 503 and returns true, unless it is one of the two that stay open (those return false, and the caller answers them).
   * Outside maintenance: false.
   */
  gate(req: IncomingMessage, res: ServerResponse): boolean {
    if (!this.#entered) return false;
    let path: string;
    try {
      path = new URL(req.url ?? '/', 'http://x').pathname;
    } catch {
      path = '';
    }
    const method = (req.method ?? 'GET').toUpperCase();
    if (method === 'GET' && (path === '/api/health' || RESTORE_STATUS.test(path))) return false;
    const error = new HttpError(503, 'maintenance', 'MARIE is being restored from a backup and is not available for a few minutes.', { code: 'maintenance', headers: { 'Retry-After': '5' } });
    for (const [name, value] of Object.entries(error.headers)) res.setHeader(name, value);
    res.setHeader('Cache-Control', 'no-store');
    sendJson(res, 503, error.body());
    return true;
  }

  /** The server accepted a restore request: watch that job. */
  watch(jobId: string): void {
    if (this.#watching !== undefined) return;
    this.#watching = jobId;
    this.#since = Date.now();
    this.#schedule(0);
  }

  /**
   * At start, before the database is used: a restore is at the step where the server must stay out of the way. Maintenance begins at once
   * (nothing is in flight, nothing is open), the quiet file is written and the server exits when the job ends.
   */
  async resume(state: JobState): Promise<void> {
    this.#watching = state.id;
    this.#entered = true;
    this.#log(`[restore] job ${state.id} is at "${state.step ?? '?'}": the server starts in maintenance`);
    await this.#writeQuiet(state.id);
    this.#schedule(0);
  }

  stop(): void {
    if (this.#timer !== undefined) clearTimeout(this.#timer);
    this.#timer = undefined;
  }

  #schedule(ms: number): void {
    if (this.#exiting) return;
    this.#timer = setTimeout(() => void this.#poll(), ms);
    this.#timer.unref();
  }

  async #poll(): Promise<void> {
    const id = this.#watching;
    if (id === undefined) return;
    try {
      const state = await readJobState(this.#o.directory, id);
      if (state !== undefined && state.kind === 'restore') {
        if (state.status === 'done' || state.status === 'failed') {
          if (this.#entered) {
            this.#exit(state);
            return;
          }
          // The restore ended before the server was asked to be quiet: nothing happens to the server.
          this.#watching = undefined;
          return;
        }
        if (state.status === 'running' && (state.step === 'waiting_for_server' || state.step === 'swap') && !this.#entered) await this.#enter(id);
      } else if (!this.#entered && Date.now() - this.#since > 10 * 60_000) {
        // No state for ten minutes: the worker never took the request.
        this.#watching = undefined;
        return;
      }
    } catch (error) {
      this.#log(`[restore] looking at the job failed: ${error instanceof Error ? error.message : String(error)}`);
    }
    if (this.#watching !== undefined) this.#schedule(this.#o.pollMs ?? 1000);
  }

  async #enter(id: string): Promise<void> {
    this.#entered = true;
    this.#log(`[restore] job ${id} waits for the server: entering maintenance`);
    const limit = this.#o.drainMs ?? 45_000;
    await Promise.race([this.#waitForIdle(), new Promise<void>((resolve) => setTimeout(resolve, limit).unref())]);
    await Promise.race([
      this.#o.quiesce().catch((error: unknown) => this.#log(`[restore] ending the work of the server failed: ${error instanceof Error ? error.message : String(error)}`)),
      new Promise<void>((resolve) => setTimeout(resolve, limit).unref()),
    ]);
    await this.#writeQuiet(id);
  }

  #waitForIdle(): Promise<void> {
    return this.#inFlight === 0 ? Promise.resolve() : new Promise((resolve) => this.#idle.push(resolve));
  }

  async #writeQuiet(id: string): Promise<void> {
    await mkdir(dirs(this.#o.directory).quiet, { recursive: true, mode: 0o700 });
    await writeFile(quietFile(this.#o.directory, id), '', { mode: 0o600 });
    this.#quiet = true;
  }

  #exit(state: JobState): void {
    if (this.#exiting) return;
    this.#exiting = true;
    this.#log(`[restore] job ${state.id} ${state.status}: the server ends in a moment and starts again`);
    setTimeout(() => this.#o.exit(0), this.#o.exitDelayMs ?? 3000);
  }
}
