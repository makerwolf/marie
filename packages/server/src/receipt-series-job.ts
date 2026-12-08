/**
 * The receipts of recurring bills (ADR-0044, point 1): a job of the server process that, at the start and then every hour, makes the receipt of
 * every period of every receipt series that is due up to today (the server's business date, from its clock) and has none. It acts as the system
 * actor `receipt-series-job` on the channel `job`, so the audit log shows it as such, and makes each receipt with the command
 * `receipt_series.create_receipt` (the same code a person's hand-made receipt goes through).
 *
 * Which series it may see: the application role reads one organization at a time, so the list of series that can make receipts (a kind, a first
 * period and a template version) comes from the narrow SECURITY DEFINER function of migration 0069 (two ids). Everything else is read and written
 * by ordinary commands inside the organization, under row-level security.
 *
 * Nothing is made twice: a period has at most one receipt (unique in the database, and `create_receipt` answers the existing one), so a second run,
 * two servers, or a run after days off make nothing twice and catch up what was missed. At most `PERIODS_PER_RUN` periods per series per run (the
 * oldest first; the rest follows in the next run, and the log says so). One series that fails does not stop the others; its log line holds ids and
 * codes only, no value of a record.
 */
import type { CommandExecutor } from '@marie/core';

export const RECEIPT_SERIES_ACTOR_ID = 'receipt-series-job';
export const RECEIPT_SERIES_INTERVAL_MS = 3_600_000;
export const PERIODS_PER_RUN = 24;

/** What the job needs to know of a series: the same two ids `listReceiptSeriesSchedule` returns. */
export interface ScheduledSeries {
  readonly organizationId: string;
  readonly seriesId: string;
}

export interface ReceiptSeriesJobOptions {
  readonly executor: Pick<CommandExecutor, 'execute'>;
  /** The series of all organizations that can make receipts (`listReceiptSeriesSchedule`). */
  readonly list: () => Promise<readonly ScheduledSeries[]>;
  /** Server log: ids and codes only. */
  readonly log?: (line: string) => void;
  /** Milliseconds between two runs. Default one hour. */
  readonly intervalMs?: number;
  /** The clock; the server passes its own (the e2e harness moves it). */
  readonly clock?: () => Date;
  /** At most this many periods per series per run. Default 24. */
  readonly periodsPerRun?: number;
}

/** What one run did: counts only. */
export interface ReceiptSeriesRunSummary {
  readonly series: number;
  readonly made: number;
  readonly failed: number;
  readonly capped: number;
}

export class ReceiptSeriesJob {
  readonly #options: ReceiptSeriesJobOptions;
  #timer: ReturnType<typeof setInterval> | undefined;
  #closed = false;
  #running: Promise<ReceiptSeriesRunSummary> | undefined;

  constructor(options: ReceiptSeriesJobOptions) {
    this.#options = options;
  }

  #log(line: string): void {
    try {
      this.#options.log?.(line);
    } catch {
      // a failing log must not stop the job
    }
  }

  #now(): Date {
    return (this.#options.clock ?? (() => new Date()))();
  }

  /** Runs once now (in the background) and then every interval. The timer does not keep the process alive. Calling it again does nothing. */
  start(): void {
    if (this.#timer !== undefined || this.#closed) return;
    void this.tick();
    this.#timer = setInterval(() => void this.tick(), this.#options.intervalMs ?? RECEIPT_SERIES_INTERVAL_MS);
    this.#timer.unref();
  }

  /** Ends the timer and waits for the run that is going on (up to `timeoutMs`). Nothing starts after it. */
  async stop(timeoutMs = 15_000): Promise<void> {
    this.#closed = true;
    if (this.#timer !== undefined) clearInterval(this.#timer);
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

  /** One run over every series. Never throws. A run that is still going on is not started again; its summary is returned. */
  tick(): Promise<ReceiptSeriesRunSummary> {
    if (this.#running !== undefined) return this.#running;
    const run = this.#run().finally(() => {
      this.#running = undefined;
    });
    this.#running = run;
    return run;
  }

  async #run(): Promise<ReceiptSeriesRunSummary> {
    let entries: readonly ScheduledSeries[];
    try {
      entries = await this.#options.list();
    } catch {
      this.#log('[receipt-series] the list of series could not be read');
      return { series: 0, made: 0, failed: 0, capped: 0 };
    }
    let made = 0;
    let failed = 0;
    let capped = 0;
    for (const entry of entries) {
      if (this.#closed) break;
      const result = await this.#series(entry);
      made += result.made;
      if (result.failed) failed += 1;
      if (result.capped) capped += 1;
    }
    return { series: entries.length, made, failed, capped };
  }

  async #series(entry: ScheduledSeries): Promise<{ made: number; failed: boolean; capped: boolean }> {
    const where = `organization ${entry.organizationId}, series ${entry.seriesId}`;
    const cap = this.#options.periodsPerRun ?? PERIODS_PER_RUN;
    const context = () => ({
      actor: { type: 'system' as const, id: RECEIPT_SERIES_ACTOR_ID, scopes: new Set(['receipts:read', 'receipts:write']) },
      channel: 'job' as const,
      organizationId: entry.organizationId,
      now: this.#now(),
    });
    let made = 0;
    try {
      const got = await this.#options.executor.execute('receipt_series.get', { id: entry.seriesId }, context());
      if (got.status !== 'executed') {
        this.#log(`[receipt-series] ${where}: not read (${got.status === 'rejected' ? (got.code ?? got.reason) : got.status})`);
        return { made: 0, failed: true, capped: false };
      }
      const open = (got.output as { periods: ReadonlyArray<{ period: string; state: string }> }).periods.filter((entryOfPeriod) => entryOfPeriod.state === 'open');
      const due = open.slice(0, cap);
      for (const { period } of due) {
        if (this.#closed) break;
        const result = await this.#options.executor.execute('receipt_series.create_receipt', { seriesId: entry.seriesId, period }, context());
        if (result.status !== 'executed') {
          this.#log(`[receipt-series] ${where}, period ${period}: not made (${result.status === 'rejected' ? (result.code ?? result.reason) : result.status})`);
          return { made, failed: true, capped: false };
        }
        if ((result.output as { created?: unknown }).created === true) made += 1;
      }
      const capped = open.length > cap;
      if (made > 0) this.#log(`[receipt-series] ${where}: made ${made} receipt${made === 1 ? '' : 's'}`);
      if (capped) this.#log(`[receipt-series] ${where}: cap of ${cap} periods per run reached, ${open.length - cap} more wait for the next run`);
      return { made, failed: false, capped };
    } catch {
      // The text of the error is not logged: it could hold values.
      this.#log(`[receipt-series] ${where}: failed (unexpected error)`);
      return { made, failed: true, capped: false };
    }
  }
}
