/**
 * A gate for network calls that run inside the transaction of a command (docs/CODE_REVIEW.md, section 4).
 *
 * `document.send`, `mail_settings.test` and `import_draft.fetch_company_proposal` must talk to a foreign server before their command can
 * finish (a delivery is recorded only if the mail went out), so the database connection of the command is held meanwhile. The server
 * has 10 pool connections (`serve.ts`). The gate keeps such calls from ever using them up:
 *
 * - at most `MAX_EXTERNAL_CALLS` run at once in the whole process. A call that finds no free slot fails at once with `busy`: waiting
 *   would hold a connection too, and a command that holds one while it waits for a slot is the thing to avoid.
 * - every call has an overall deadline. When it runs out, the signal handed to the call is aborted (the call closes its socket) and the
 *   caller gets `deadline` without waiting for the call to finish. The slot is free again at that moment.
 *
 * At most 3 of 10 connections are held by external calls; the other seven stay for ordinary requests and background work.
 */

/** Calls at once, for the whole process: 3 of the 10 pool connections of `serve.ts`. */
export const MAX_EXTERNAL_CALLS = 3;

export type ExternalCallErrorCode = 'busy' | 'deadline';

export class ExternalCallError extends Error {
  readonly code: ExternalCallErrorCode;

  constructor(code: ExternalCallErrorCode) {
    super(code === 'busy' ? 'Too many external calls are running at the moment.' : 'The external call did not finish in time.');
    this.name = 'ExternalCallError';
    this.code = code;
  }
}

export class ExternalCallGate {
  readonly #max: number;
  #active = 0;

  constructor(max: number = MAX_EXTERNAL_CALLS) {
    this.#max = max;
  }

  /** How many calls run now. */
  get active(): number {
    return this.#active;
  }

  /**
   * Runs `call` in a free slot. Throws `ExternalCallError` `busy` when none is free, and `deadline` when `deadlineMs` passed before `call`
   * settled; then `signal` is aborted, which `call` must honour by closing what it opened. An error of `call` itself passes through.
   */
  async run<T>(deadlineMs: number, call: (signal: AbortSignal) => Promise<T>): Promise<T> {
    if (this.#active >= this.#max) throw new ExternalCallError('busy');
    this.#active += 1;
    const controller = new AbortController();
    let timer: NodeJS.Timeout | undefined;
    let freed = false;
    const free = (): void => {
      if (freed) return;
      freed = true;
      this.#active -= 1;
      clearTimeout(timer);
    };
    const expired = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => {
        const error = new ExternalCallError('deadline');
        free();
        controller.abort(error);
        reject(error);
      }, deadlineMs);
    });
    expired.catch(() => undefined);
    const work = (async () => call(controller.signal))();
    // what the call does after the deadline is of no interest any more
    work.catch(() => undefined);
    try {
      return await Promise.race([work, expired]);
    } finally {
      free();
    }
  }
}

/** The gate of this process, shared by every call site. Tests pass their own. */
export const externalCalls = new ExternalCallGate();
