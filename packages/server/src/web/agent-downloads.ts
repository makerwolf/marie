/**
 * `GET /api/agent-downloads/<number>` (ADR-0073, slice 3): answers the bytes of one file, the credential is the key of
 * `file.request_download`. No session cookie is read. The grant behind the key, the person's membership and the scope are checked as for
 * every MCP call, and the file is read through the `get_file` command of its record as that agent, so the hash check and the entry in the file
 * access log are those of the command. A number is used up before its bytes are read. Nothing here logs the key.
 */
import type { GrantResolver } from '@marie/auth-server';
import type { Actor, CommandExecutor } from '@marie/core';
import { findAgentDownload, takeAgentDownload, type createDatabase } from '@marie/db';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { agentDownloadSpec, readCommandOf } from '../agent-downloads.js';
import { agentUploadKeyHash } from '../agent-uploads.js';
import { HttpError, sendJson, toHttpResult } from './http.js';
import { contentDisposition } from './security.js';

export interface AgentDownloadRouteOptions {
  readonly db: ReturnType<typeof createDatabase>;
  readonly executor: CommandExecutor;
  /** The grant check of the MCP endpoint; read per request, because it is made after the API handler. */
  readonly agentGrants?: (() => GrantResolver | undefined) | undefined;
  readonly now: () => Date;
}

const BEARER = /^Bearer ([A-Za-z0-9_-]{43})$/u;
const SCOPE = 'files:read';

/** One answer for every way a key can be wrong: unknown, expired, cancelled, revoked grant, lost right. */
const invalidKey = (): HttpError => new HttpError(401, 'invalid_download_key', 'This download key is not valid. Ask for a new one with file.request_download.');

export async function handleAgentDownload(options: AgentDownloadRouteOptions, req: IncomingMessage, res: ServerResponse, number: number): Promise<void> {
  const key = BEARER.exec(req.headers.authorization ?? '')?.[1];
  if (key === undefined) throw invalidKey();
  const hash = agentUploadKeyHash(key);
  const found = await findAgentDownload(options.db, hash, number, options.now());
  const resolve = options.agentGrants?.();
  if (found === undefined || resolve === undefined) throw invalidKey();
  const grant = await resolve(found.oidcGrantId, found.userId);
  if (grant === undefined || grant.grantId !== found.grantId || grant.organizationId !== found.organizationId || grant.allowedScopes?.has(SCOPE) !== true) throw invalidKey();

  const now = options.now();
  if (!(await takeAgentDownload(options.db, hash, number, now))) {
    // Cancelled or ended since it was found, or used up.
    if ((await findAgentDownload(options.db, hash, number, now)) === undefined) throw invalidKey();
    throw new HttpError(409, 'download_already_used', 'The file of this number was handed out already. Ask for a new address with file.request_download.');
  }

  const actor: Actor = { type: 'agent', id: found.clientId, onBehalfOfUserId: found.userId, grantId: found.grantId, scopes: new Set([SCOPE]) };
  const { command, input } = readCommandOf(agentDownloadSpec.parse(found.spec));
  const result = await options.executor.execute(command, input, { actor, channel: 'mcp', organizationId: found.organizationId, now });
  if (result.status !== 'executed') {
    const refusal = toHttpResult(result);
    sendJson(res, refusal.status, refusal.body, refusal.headers);
    return;
  }
  const file = result.output as { name: string; mimeType: string; sha256: string; contentBase64: string };
  const bytes = Buffer.from(file.contentBase64, 'base64');
  res.writeHead(200, {
    'Content-Type': file.mimeType,
    'Content-Length': bytes.length,
    'Content-Disposition': contentDisposition('attachment', file.name),
    'X-Content-Type-Options': 'nosniff',
    'Content-Security-Policy': "default-src 'none'; sandbox; frame-ancestors 'none'; base-uri 'none'",
    ETag: `"${file.sha256}"`,
    'Cache-Control': 'private, no-store',
  });
  res.end(bytes);
}
