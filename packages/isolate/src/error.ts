export type IsolateErrorCode = 'memory_limit' | 'timeout' | 'crashed' | 'result_too_large' | 'task_failed' | 'stopped' | 'aborted';

/**
 * Why a call to a single-use child process failed. The message never carries
 * the input of the task; log `code` only.
 *
 * - `memory_limit`: the child's resident memory went above the limit; it was killed.
 * - `timeout`: the wall-clock limit passed; it was killed.
 * - `crashed`: the child ended without an answer (a signal, an exit, a failed start).
 * - `result_too_large`: the answer is larger than the limit and was not sent.
 * - `task_failed`: the handler threw; the message is the handler's own.
 * - `stopped`: the runner was stopped (shutdown).
 * - `aborted`: the caller's AbortSignal fired; the child was killed (or removed from the queue).
 */
export class IsolateError extends Error {
  readonly code: IsolateErrorCode;

  constructor(code: IsolateErrorCode, message?: string) {
    super(message ?? code);
    this.name = 'IsolateError';
    this.code = code;
  }
}
