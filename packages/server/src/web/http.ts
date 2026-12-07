import type { DecisionResult, ExecutionResult, RejectionReason } from '@marie/core';
import type { IncomingMessage, ServerResponse } from 'node:http';

/** Every error the API sends has this body: `{ error: { reason, code?, message, ... } }`. `reason` is stable and meant for programs. */
export interface ErrorBody {
  readonly error: {
    readonly reason: string;
    readonly code?: string;
    readonly message: string;
    readonly [extra: string]: unknown;
  };
}

/** An error the router turns into a response. Its message is safe to show (never SQL, paths or secrets). */
export class HttpError extends Error {
  readonly status: number;
  readonly reason: string;
  readonly code: string | undefined;
  readonly headers: Record<string, string>;
  readonly extra: Record<string, unknown>;

  constructor(status: number, reason: string, message: string, options: { code?: string; headers?: Record<string, string>; extra?: Record<string, unknown> } = {}) {
    super(message);
    this.name = 'HttpError';
    this.status = status;
    this.reason = reason;
    this.code = options.code;
    this.headers = options.headers ?? {};
    this.extra = options.extra ?? {};
  }

  body(): ErrorBody {
    return { error: { reason: this.reason, ...(this.code !== undefined && { code: this.code }), message: this.message, ...this.extra } };
  }
}

/**
 * Status codes of rejected commands, decided once:
 *  - 400 the input does not fit the command's schema;
 *  - 403 the actor lacks the scope, or may not decide this pending action;
 *  - 404 unknown command, unknown pending action;
 *  - 409 the pending action is not pending any more (a state conflict, retrying cannot help);
 *  - 422 a business rule refused the command (`domain_error`, `preview_failed`): the request is well-formed and the
 *    caller is allowed, but the books say no. `code` is the rule's stable code.
 */
export const REJECTION_STATUS: Readonly<Record<RejectionReason, number>> = {
  invalid_input: 400,
  forbidden: 403,
  not_allowed_to_decide: 403,
  unknown_command: 404,
  unknown_pending_action: 404,
  not_pending: 409,
  domain_error: 422,
  preview_failed: 422,
};

export interface HttpResult {
  readonly status: number;
  readonly body: unknown;
  readonly headers?: Record<string, string>;
}

const FORBIDDEN_MESSAGE = 'You are not allowed to do this.';

/**
 * Maps the executor's result to HTTP: executed -> 200 with the command's output as the body;
 * confirmation required -> 202 `{ status: 'confirmation_required', pendingActionId, preview? }`;
 * declined -> 200 `{ status: 'declined', pendingActionId }`; rejected -> 4xx with the error body.
 */
export function toHttpResult(result: DecisionResult): HttpResult {
  switch (result.status) {
    case 'executed':
      return { status: 200, body: result.output, ...(result.auditSeq !== null && { headers: { 'X-Marie-Audit-Seq': String(result.auditSeq) } }) };
    case 'confirmation_required':
      return {
        status: 202,
        body: {
          status: 'confirmation_required',
          pendingActionId: result.pendingActionId,
          ...(result.preview !== undefined && { preview: result.preview }),
        },
      };
    case 'declined':
      return { status: 200, body: { status: 'declined', pendingActionId: result.pendingActionId } };
    case 'rejected': {
      const status = REJECTION_STATUS[result.reason];
      // The scope a command needs is not a secret (GET /api/commands lists it), but the message stays generic.
      const message = result.reason === 'forbidden' ? FORBIDDEN_MESSAGE : (result.details ?? result.reason);
      return {
        status,
        body: { error: { reason: result.reason, ...(result.code !== undefined && { code: result.code }), message } } satisfies ErrorBody,
      };
    }
  }
}

export type { ExecutionResult };

// --- reading and writing --------------------------------------------------------------------------

/** Reads the whole request body, refusing more than `limit` bytes while it streams in (not after). */
export async function readBody(req: IncomingMessage, limit: number): Promise<Buffer> {
  const declared = req.headers['content-length'];
  if (declared !== undefined && Number(declared) > limit) throw tooLarge(limit);
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req as AsyncIterable<Buffer>) {
    size += chunk.length;
    if (size > limit) throw tooLarge(limit);
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

const tooLarge = (limit: number): HttpError =>
  new HttpError(413, 'payload_too_large', `The request body is larger than ${limit} bytes.`, { headers: { Connection: 'close' } });

export function isJsonContentType(header: string | undefined): boolean {
  if (header === undefined) return false;
  const [type, ...parameters] = header.split(';').map((part) => part.trim().toLowerCase());
  if (type !== 'application/json') return false;
  return parameters.every((parameter) => parameter === 'charset=utf-8');
}

/** The body of a JSON request: `application/json` only. An empty body is `{}`. Anything that is not an object is refused. */
export async function readJson(req: IncomingMessage, limit: number): Promise<Record<string, unknown>> {
  const body = await readBody(req, limit);
  if (body.length === 0) return {};
  if (!isJsonContentType(req.headers['content-type'])) {
    throw new HttpError(415, 'unsupported_media_type', 'The body must be JSON with Content-Type: application/json.');
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(body.toString('utf8'));
  } catch {
    throw new HttpError(400, 'invalid_json', 'The body is not valid JSON.');
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new HttpError(400, 'invalid_json', 'The body must be a JSON object.');
  }
  return parsed as Record<string, unknown>;
}

export function sendJson(res: ServerResponse, status: number, body: unknown, headers: Record<string, string | string[]> = {}): void {
  const payload = Buffer.from(JSON.stringify(body));
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': payload.length, ...headers });
  res.end(payload);
}

/** An optional true/false field; anything else than a boolean or a missing field is a 400. */
export function optionalBoolean(body: Record<string, unknown>, name: string): boolean | undefined {
  const value = body[name];
  if (value === undefined) return undefined;
  if (typeof value !== 'boolean') throw new HttpError(400, 'invalid_input', `"${name}" must be true or false.`);
  return value;
}

/** Strings only, bounded: the fields of the auth endpoints. */
export function stringField(body: Record<string, unknown>, name: string, maxLength = 1000): string {
  const value = body[name];
  if (typeof value !== 'string' || value.length > maxLength) {
    throw new HttpError(400, 'invalid_input', `"${name}" must be a string of at most ${maxLength} characters.`);
  }
  return value;
}
