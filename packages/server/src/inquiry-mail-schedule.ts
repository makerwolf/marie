/**
 * The daily mail about inquiries (ADR-0048 section 6): a job of the server that, once a day, runs `inquiry.send_digest` for every organization that
 * has sent posts and mail set up, as the system actor `inquiry-mail-schedule` on the channel `job`. Each member in force with unread posts that no
 * earlier mail covered gets one mail (the marks inside the command keep a post from being mailed twice, so a restart on the same day is harmless).
 *
 * The list of organizations comes from the narrow SECURITY DEFINER function of migration 0077 (ids only). The job survives everything: one failing
 * organization does not stop the next, nothing it throws escapes, and its log lines hold ids and codes only.
 */
import type { CommandExecutor } from '@marie/core';

export const INQUIRY_MAIL_ACTOR_ID = 'inquiry-mail-schedule';
export const INQUIRY_MAIL_INTERVAL_MS = 24 * 3_600_000;

export interface InquiryMailScheduleOptions {
  readonly executor: Pick<CommandExecutor, 'execute'>;
  /** The organizations that have sent posts and mail settings (`listInquiryMailOrganizations`). */
  readonly list: () => Promise<readonly string[]>;
  readonly log?: (line: string) => void;
  /** Milliseconds between two looks. Default one day. */
  readonly intervalMs?: number;
  /** The first look after the start. Default ten minutes, so that a start is not slowed by it. */
  readonly initialDelayMs?: number;
  readonly clock?: () => Date;
}

export class InquiryMailSchedule {
  readonly #options: InquiryMailScheduleOptions;
  #timer: ReturnType<typeof setTimeout> | undefined;
  #started = false;
  #closed = false;
  #running: Promise<void> | undefined;

  constructor(options: InquiryMailScheduleOptions) {
    this.#options = options;
  }

  #log(line: string): void {
    try {
      this.#options.log?.(line);
    } catch {
      // a failing log must not stop the schedule
    }
  }

  start(): void {
    if (this.#started || this.#closed) return;
    this.#started = true;
    this.#arm(this.#options.initialDelayMs ?? 600_000);
  }

  #arm(delayMs: number): void {
    if (this.#closed) return;
    this.#timer = setTimeout(() => {
      void this.tick().finally(() => this.#arm(this.#options.intervalMs ?? INQUIRY_MAIL_INTERVAL_MS));
    }, delayMs);
    this.#timer.unref();
  }

  /** Ends the timer and waits for the look that is running (up to `timeoutMs`). */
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

  /** One look: mails every organization, one at a time. Never throws. A look that is still running is not started again. */
  tick(): Promise<void> {
    if (this.#running !== undefined) return this.#running;
    const run = this.#look().finally(() => {
      this.#running = undefined;
    });
    this.#running = run;
    return run;
  }

  async #look(): Promise<void> {
    let organizations: readonly string[];
    try {
      organizations = await this.#options.list();
    } catch {
      this.#log('[inquiry-mail] the list of organizations could not be read');
      return;
    }
    for (const organizationId of organizations) {
      if (this.#closed) return;
      try {
        const result = await this.#options.executor.execute(
          'inquiry.send_digest',
          {},
          {
            actor: { type: 'system', id: INQUIRY_MAIL_ACTOR_ID, scopes: new Set(['inquiries:write']) },
            channel: 'job',
            organizationId,
            now: (this.#options.clock ?? (() => new Date()))(),
          },
        );
        if (result.status === 'executed') {
          const output = result.output as { mailed?: unknown; recipients?: unknown; reason?: unknown };
          this.#log(`[inquiry-mail] organization ${organizationId}: ${output.mailed === true ? `${String(output.recipients)} mailed` : `none (${String(output.reason)})`}`);
        } else if (result.status === 'rejected') {
          this.#log(`[inquiry-mail] organization ${organizationId}: refused (${result.code ?? result.reason})`);
        } else {
          this.#log(`[inquiry-mail] organization ${organizationId}: not run (${result.status})`);
        }
      } catch {
        this.#log(`[inquiry-mail] organization ${organizationId}: failed (unexpected error)`);
      }
    }
  }
}
