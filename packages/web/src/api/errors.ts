/** The error format of the API: `{ error: { reason, code?, message, retryAfterSeconds?, attemptsLeft?, ref? } }`. */

export interface ErrorBody {
  readonly reason: string;
  readonly code?: string;
  readonly message: string;
  readonly retryAfterSeconds?: number;
  readonly attemptsLeft?: number;
  /** Eight hex characters of a 500: the operator's log has the detail under the same reference. */
  readonly ref?: string;
  /** What a refusal lists (the problems of a theme file): the server's JSON as it came, read by the screen that knows its shape. */
  readonly problems?: unknown;
}

/** The server answered with an error status. */
export class ApiError extends Error {
  readonly status: number;
  readonly reason: string;
  readonly code: string | undefined;
  readonly retryAfterSeconds: number | undefined;
  readonly attemptsLeft: number | undefined;
  readonly ref: string | undefined;
  readonly problems: unknown;

  constructor(status: number, body: ErrorBody) {
    super(body.message);
    this.name = 'ApiError';
    this.status = status;
    this.reason = body.reason;
    this.code = body.code;
    this.retryAfterSeconds = body.retryAfterSeconds;
    this.attemptsLeft = body.attemptsLeft;
    this.ref = body.ref;
    this.problems = body.problems;
  }

  /** A command was refused by a business rule: the request was fine, the books say no. */
  get isDomainError(): boolean {
    return this.status === 422 && this.reason === 'domain_error';
  }
}

/** The request never produced an answer (offline, server down, connection reset). */
export class NetworkError extends Error {
  constructor(options?: { cause?: unknown }) {
    super('The server cannot be reached.', options);
    this.name = 'NetworkError';
  }
}

function numberOrUndefined(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

/** Reads the body of an error response; anything that does not look like the API's format becomes `unexpected_response`. */
export function parseErrorBody(raw: unknown, status: number, retryAfterHeader: string | null): ErrorBody {
  const error = typeof raw === 'object' && raw !== null ? (raw as { error?: unknown }).error : undefined;
  const header = retryAfterHeader === null ? undefined : numberOrUndefined(Number(retryAfterHeader));
  if (typeof error === 'object' && error !== null) {
    const e = error as Record<string, unknown>;
    const retry = numberOrUndefined(e['retryAfterSeconds']) ?? header;
    const attempts = numberOrUndefined(e['attemptsLeft']);
    return {
      reason: typeof e['reason'] === 'string' ? e['reason'] : 'unexpected_response',
      message: typeof e['message'] === 'string' ? e['message'] : `HTTP ${status}`,
      ...(typeof e['code'] === 'string' && { code: e['code'] }),
      ...(retry !== undefined && { retryAfterSeconds: retry }),
      ...(attempts !== undefined && { attemptsLeft: attempts }),
      ...(typeof e['ref'] === 'string' && { ref: e['ref'] }),
      ...(e['problems'] !== undefined && { problems: e['problems'] }),
    };
  }
  return { reason: 'unexpected_response', message: `HTTP ${status}`, ...(header !== undefined && { retryAfterSeconds: header }) };
}
