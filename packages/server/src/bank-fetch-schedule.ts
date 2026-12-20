/**
 * The scheduled fetch of bank transactions (ADR-0032, section 5): a job of the server process that, about every 15 minutes, looks for the
 * connections that are due and runs `bank_connection.fetch` for each, one after the other, as the system actor `bank-fetch-schedule` on the
 * channel `job` (the audit log shows it as such). It exists only where the bank fetch is on (`serve.ts` starts it).
 *
 * Which connections it may see: the application role reads one organization at a time, so the list comes from the narrow SECURITY DEFINER
 * function of migration 0050 (`listBankFetchSchedule`: organization, bank account, first day, when and how the last fetch ended; nothing
 * secret). The fetch itself then runs as an ordinary command inside the organization.
 *
 * When a connection is due (a plain function of the list and the clock, `isDue`):
 *  - the first day of its fetch has come, and
 *  - no fetch was recorded yet, or the connection was just renewed, or
 *  - the last one is at least 12 hours old; but after `limit_reached` not before the next UTC day, and after `busy`, `deadline`,
 *    `provider_error` or `store_failed` again after one hour.
 * A connection that is not `active` is not in the list: `needs_person` ends the scheduling until a person renews the connection.
 *
 * The job survives everything: one failing connection does not stop the next, nothing it throws escapes, and its log lines hold ids and
 * codes only (no IBAN, no text of the bank). `stop` ends the timer and waits for the fetch that is running.
 */
import type { CommandExecutor } from '@marie/core';

/** What the job needs to know of an active connection (the same fields `listBankFetchSchedule` returns). */
export interface ScheduledConnection {
  readonly organizationId: string;
  readonly bankAccountId: string;
  readonly fetchedFrom: string;
  readonly lastFetchAt: string | null;
  readonly lastFetchResult: string | null;
}

export const SCHEDULE_ACTOR_ID = 'bank-fetch-schedule';
export const SCHEDULE_INTERVAL_MS = 15 * 60_000;
const HOUR_MS = 3_600_000;
export const FETCH_EVERY_MS = 12 * HOUR_MS;
export const RETRY_AFTER_MS = HOUR_MS;
const RETRY_RESULTS: ReadonlySet<string> = new Set(['busy', 'deadline', 'provider_error', 'store_failed']);

const utcDay = (time: Date | number): string => new Date(time).toISOString().slice(0, 10);

/** Whether the scheduled fetch of this connection is due at `now`. */
export function isDue(entry: ScheduledConnection, now: Date): boolean {
  if (entry.fetchedFrom > utcDay(now)) return false;
  if (entry.lastFetchAt === null || entry.lastFetchResult === null || entry.lastFetchResult === 'renewed') return true;
  const last = new Date(entry.lastFetchAt).getTime();
  if (Number.isNaN(last)) return true;
  if (entry.lastFetchResult === 'limit_reached') return utcDay(now) > utcDay(last);
  if (RETRY_RESULTS.has(entry.lastFetchResult)) return now.getTime() - last >= RETRY_AFTER_MS;
  return now.getTime() - last >= FETCH_EVERY_MS;
}

export interface BankFetchScheduleOptions {
  readonly executor: Pick<CommandExecutor, 'execute'>;
  /** The active connections of all organizations (`listBankFetchSchedule`). */
  readonly list: () => Promise<readonly ScheduledConnection[]>;
  /** Server log: one line per fetch, ids and codes only. */
  readonly log?: (line: string) => void;
  /** Milliseconds between two looks. Default 15 minutes. */
  readonly intervalMs?: number;
  /** The first look after the start. Default: one minute, so that a start is not slowed by it. */
  readonly initialDelayMs?: number;
  /** The clock; tests pass their own. */
  readonly clock?: () => Date;
}

export class BankFetchSchedule {
  readonly #options: BankFetchScheduleOptions;
  #timer: ReturnType<typeof setTimeout> | undefined;
  #started = false;
  /** Set by `stop`: nothing starts after it. */
  #closed = false;
  #running: Promise<void> | undefined;

  constructor(options: BankFetchScheduleOptions) {
    this.#options = options;
  }

  #log(line: string): void {
    try {
      this.#options.log?.(line);
    } catch {
      // a failing log must not stop the schedule
    }
  }

  #now(): Date {
    return (this.#options.clock ?? (() => new Date()))();
  }

  /** Starts the timer. Calling it again does nothing. */
  start(): void {
    if (this.#started || this.#closed) return;
    this.#started = true;
    this.#arm(this.#options.initialDelayMs ?? 60_000);
  }

  #arm(delayMs: number): void {
    if (this.#closed) return;
    this.#timer = setTimeout(() => {
      void this.tick().finally(() => this.#arm(this.#options.intervalMs ?? SCHEDULE_INTERVAL_MS));
    }, delayMs);
    this.#timer.unref();
  }

  /** Ends the timer and waits for the fetch that is running (up to `timeoutMs`). Nothing starts after it. */
  async stop(timeoutMs = 15_000): Promise<void> {
    this.#closed = true;
    if (this.#timer !== undefined) clearTimeout(this.#timer);
    this.#timer = undefined;
    const running = this.#running;
    if (running === undefined) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([
      running,
      new Promise<void>((resolve) => {
        timer = setTimeout(resolve, timeoutMs);
        timer.unref();
      }),
    ]);
    if (timer !== undefined) clearTimeout(timer);
  }

  /** One look: fetches every connection that is due, one at a time. Never throws. A look that is still running is not started again. */
  tick(): Promise<void> {
    if (this.#running !== undefined) return this.#running;
    const run = this.#look().finally(() => {
      this.#running = undefined;
    });
    this.#running = run;
    return run;
  }

  async #look(): Promise<void> {
    let due: ScheduledConnection[];
    try {
      const now = this.#now();
      due = (await this.#options.list()).filter((entry) => isDue(entry, now));
    } catch {
      this.#log('[bank-fetch] the list of connections could not be read');
      return;
    }
    for (const entry of due) {
      if (this.#closed) return;
      await this.#fetch(entry);
    }
  }

  async #fetch(entry: ScheduledConnection): Promise<void> {
    const where = `organization ${entry.organizationId}, bank account ${entry.bankAccountId}`;
    try {
      const result = await this.#options.executor.execute(
        'bank_connection.fetch',
        { bankAccountId: entry.bankAccountId },
        {
          actor: { type: 'system', id: SCHEDULE_ACTOR_ID, scopes: new Set(['bank:read', 'bank:write', 'bank_connections:write', 'ledger:write', 'ledger:post', 'receipts:write']) },
          channel: 'job',
          organizationId: entry.organizationId,
          now: this.#now(),
        },
      );
      if (result.status === 'executed') {
        const output = result.output as { status?: unknown; failure?: { reason?: unknown } | null };
        const reason = output.failure?.reason;
        this.#log(`[bank-fetch] ${where}: ${typeof output.status === 'string' ? output.status : 'done'}${typeof reason === 'string' ? ` (${reason})` : ''}`);
      } else if (result.status === 'rejected') {
        this.#log(`[bank-fetch] ${where}: refused (${result.code ?? result.reason})`);
      } else {
        this.#log(`[bank-fetch] ${where}: not run (${result.status})`);
      }
    } catch {
      // The text of the error is not logged: it could hold values.
      this.#log(`[bank-fetch] ${where}: failed (unexpected error)`);
    }
  }
}
