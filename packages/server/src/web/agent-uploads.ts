/**
 * `PUT /api/agent-uploads/<number>` (ADR-0073): the body is one file, the credential is the key of `receipt.request_upload`. No session
 * cookie is read. The key is checked before the body; the grant behind it, the person's membership and the scope are checked as for every
 * MCP call, and the file goes through the command that exists (`receipt.capture`, `receipt.attach_file`) as that agent.
 * Nothing here logs the key.
 */
import type { GrantResolver } from '@marie/auth-server';
import type { Actor, CommandExecutor } from '@marie/core';
import { claimAgentUpload, findAgentUpload, finishAgentUpload, holdAgentUpload, releaseAgentUpload, type FoundAgentUpload, type createDatabase } from '@marie/db';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { agentUploadKeyHash, agentUploadSpec, type AgentUploadSpec } from '../agent-uploads.js';
import { HttpError, readBody, sendJson, toHttpResult, type HttpResult } from './http.js';

export interface AgentUploadRouteOptions {
  readonly db: ReturnType<typeof createDatabase>;
  readonly executor: CommandExecutor;
  /** The grant check of the MCP endpoint; read per request, because it is made after the API handler. */
  readonly agentGrants?: (() => GrantResolver | undefined) | undefined;
  readonly maxFileBytes: number;
  /** How long a file may take to arrive; the server itself waits up to an hour when backups are uploaded. Default four minutes. */
  readonly timeoutMs?: number | undefined;
  readonly now: () => Date;
  readonly log: (line: string) => void;
}

const BEARER = /^Bearer ([A-Za-z0-9_-]{43})$/u;
const CLOSE = { Connection: 'close' };
const SCOPE = 'receipts:write';
/** Shorter than the five minutes after which a claim ends. */
const TIMEOUT_MS = 4 * 60_000;

/** One answer for every way a key can be wrong: unknown, expired, cancelled, revoked grant, lost right. */
const invalidKey = (): HttpError =>
  new HttpError(401, 'invalid_upload_key', 'This upload key is not valid. Ask for a new one with receipt.request_upload.', { headers: CLOSE });
const alreadyUsed = (receiptId: string | null): HttpError =>
  new HttpError(409, 'upload_already_used', 'The file of this number is stored already.', { headers: CLOSE, extra: { receiptId } });

/** `readBody` with an end. The answer closes the connection, which ends the reading as well. */
async function readFile(req: IncomingMessage, limit: number, timeoutMs: number): Promise<Buffer> {
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new HttpError(408, 'upload_too_slow', 'The file did not arrive in time.', { headers: CLOSE })), timeoutMs);
  });
  const body = readBody(req, limit);
  body.catch(() => undefined);
  try {
    return await Promise.race([body, late]);
  } finally {
    clearTimeout(timer);
  }
}

export async function handleAgentUpload(options: AgentUploadRouteOptions, req: IncomingMessage, res: ServerResponse, number: number): Promise<void> {
  const key = BEARER.exec(req.headers.authorization ?? '')?.[1];
  if (key === undefined) throw invalidKey();
  const hash = agentUploadKeyHash(key);

  /** `at` decides whether the upload is still open. */
  const authorize = async (at: Date): Promise<FoundAgentUpload> => {
    const found = await findAgentUpload(options.db, hash, number, at);
    const resolve = options.agentGrants?.();
    if (found === undefined || resolve === undefined) throw invalidKey();
    const grant = await resolve(found.oidcGrantId, found.userId);
    if (grant === undefined || grant.grantId !== found.grantId || grant.organizationId !== found.organizationId || grant.allowedScopes?.has(SCOPE) !== true) throw invalidKey();
    return found;
  };

  let claimedAt = options.now();
  const found = await authorize(claimedAt);
  if (found.usedAt !== null) throw alreadyUsed(found.receiptId);
  if (!(await claimAgentUpload(options.db, hash, number, claimedAt))) {
    const now = await findAgentUpload(options.db, hash, number, claimedAt);
    if (now === undefined) throw invalidKey();
    if (now.usedAt !== null) throw alreadyUsed(now.receiptId);
    throw new HttpError(409, 'upload_in_progress', 'This number is being uploaded right now.', { headers: CLOSE });
  }

  let stored = false;
  let refusal: HttpResult | undefined;
  try {
    let bytes: Buffer;
    try {
      bytes = await readFile(req, options.maxFileBytes, options.timeoutMs ?? TIMEOUT_MS);
    } catch (error) {
      if (error instanceof HttpError || req.complete) throw error;
      throw new HttpError(400, 'upload_interrupted', 'The connection broke before the file had arrived.', { headers: CLOSE });
    }
    if (bytes.length === 0) throw new HttpError(400, 'empty_file', 'The file is empty.');
    // Again after the body, as of now: a grant revoked or an upload cancelled or ended meanwhile stores nothing, and neither does a claim somebody else took over.
    const arrivedAt = options.now();
    const still = await authorize(arrivedAt);
    if (still.usedAt !== null) throw alreadyUsed(still.receiptId);
    if (!(await holdAgentUpload(options.db, hash, number, claimedAt, arrivedAt))) {
      throw new HttpError(409, 'upload_in_progress', 'Another upload of this number took over.', { headers: CLOSE });
    }
    claimedAt = arrivedAt;

    const spec: AgentUploadSpec = agentUploadSpec.parse(found.spec);
    const actor: Actor = { type: 'agent', id: found.clientId, onBehalfOfUserId: found.userId, grantId: found.grantId, scopes: new Set([SCOPE]) };
    const contentBase64 = bytes.toString('base64');
    let command: 'receipt.capture' | 'receipt.attach_file';
    let input: Record<string, unknown>;
    if ('receiptId' in spec) {
      command = 'receipt.attach_file';
      input = { receiptId: spec.receiptId, file: { fileName: spec.fileName, contentBase64 }, ...(spec.role !== undefined && { role: spec.role }) };
    } else {
      command = 'receipt.capture';
      input = { ...spec, contentBase64 };
    }
    const result = await options.executor.execute(command, input, { actor, channel: 'mcp', organizationId: found.organizationId, now: options.now() });
    if (result.status !== 'executed') {
      // Answered below, once the number is free: the agent may send the next file the moment it reads the refusal.
      refusal = toHttpResult(result);
      return;
    }
    stored = true;

    interface Receipt {
      readonly id: string;
      readonly status: string;
      readonly extractionState: { readonly jobRunning: boolean };
    }
    const captured = command === 'receipt.capture' ? (result.output as { created: boolean; duplicateOf: string | null; receipt: Receipt }) : undefined;
    const receipt = captured === undefined ? (result.output as Receipt) : captured.receipt;
    const created = captured?.created ?? true;
    if (!(await finishAgentUpload(options.db, hash, number, claimedAt, options.now(), receipt.id))) options.log(`[agent-uploads] the claim ended while receipt ${receipt.id} was stored`);
    sendJson(res, created ? 201 : 200, {
      receiptId: receipt.id,
      status: receipt.status,
      created,
      duplicateOf: captured?.duplicateOf ?? null,
      jobRunning: receipt.extractionState.jobRunning,
    });
  } finally {
    if (!stored) {
      // A number that was not used can be sent again: refused, broken off or failed.
      await releaseAgentUpload(options.db, hash, number, claimedAt).catch((error: unknown) => options.log(`[agent-uploads] release failed: ${String(error)}`));
    }
    if (refusal !== undefined) sendJson(res, refusal.status, refusal.body, refusal.headers);
  }
}
