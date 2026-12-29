/**
 * Streamable HTTP endpoint for MCP revision 2026-07-28 on Node's `http`.
 *
 * What the SDK does (not repeated here): per-request statelessness, the
 * `MCP-Protocol-Version` / `Mcp-Method` / `Mcp-Name` header checks against the
 * body (400, error -32020), the rejection of requests without the 2026
 * envelope (`legacy: 'reject'`), JSON-RPC handling, input and output schema
 * validation, `GET`/`DELETE` answers inside the handler.
 *
 * What this file adds, because the SDK handler explicitly leaves it to the
 * host: `Origin` and `Host` validation, bearer authentication with the 401
 * challenge, Protected Resource Metadata, and the 403 `insufficient_scope`
 * step-up challenge for a call to a tool the token has no scope for.
 */
import { HUMAN_ONLY_SCOPES, agentLabel, type CommandExecutor, type CommandRegistry } from '@marie/core';
import {
  CLIENT_INFO_META_KEY,
  OAuthError,
  OAuthErrorCode,
  bearerAuthChallengeResponse,
  createMcpHandler,
  getOAuthProtectedResourceMetadataUrl,
  hostHeaderValidationResponse,
  localhostAllowedOrigins,
  originValidationResponse,
  requireBearerAuth,
} from '@modelcontextprotocol/server';
import { toNodeHandler } from '@modelcontextprotocol/node';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { marieAuthOf, verifierFrom, withProgram, type Authenticate, type McpAuthInfo } from './auth.js';
import { programNameOf } from './program.js';
import { createToolServer, scopesSupported, type CommandErrorReport } from './tools.js';

export interface McpHandlerOptions {
  readonly registry: CommandRegistry;
  readonly executor: CommandExecutor;
  readonly authenticate: Authenticate;
  /**
   * Public URL of the MCP endpoint, e.g. `https://marie.example/mcp`. It is the
   * `resource` of the metadata and the audience tokens must carry.
   */
  readonly resourceUrl: string;
  /** Authorization servers listed in the Protected Resource Metadata. */
  readonly authorizationServers: readonly string[];
  /**
   * Hostnames (no scheme, no port) allowed in the `Origin` header. A request
   * without `Origin` passes; one with a different `Origin` gets 403.
   * Default: localhost names.
   */
  readonly allowedOrigins?: readonly string[];
  /**
   * Hostnames allowed in the `Host` header (DNS-rebinding protection for
   * servers bound to loopback). Default: not checked.
   */
  readonly allowedHosts?: readonly string[];
  /** The scopes listed in the resource metadata. Default: every scope of the registry. */
  readonly scopesSupported?: readonly string[];
  readonly serverName?: string;
  readonly serverVersion?: string;
  readonly clock?: () => Date;
  /**
   * Called with the name the calling program gives itself (`clientInfo`, not checked). What it returns becomes the actor's `program`;
   * undefined leaves the caller without one. Absent: the name is not used.
   */
  readonly programOf?: (caller: McpAuthInfo, reported: string) => Promise<string | undefined>;
  /** Receives errors the SDK handled itself (reporting only). */
  readonly onError?: (error: Error) => void;
  /** Unexpected errors of command handlers, with command name and the reference the agent was given. */
  readonly onCommandError?: (report: CommandErrorReport) => void;
}

export interface McpHttpEndpoint {
  /** Web-standard face, usable for in-process tests. */
  readonly fetch: (request: Request) => Promise<Response>;
  /** Request listener for `http.createServer`. */
  readonly listener: (req: IncomingMessage, res: ServerResponse) => void;
  readonly close: () => Promise<void>;
}

const WELL_KNOWN = '/.well-known/oauth-protected-resource';
const MAX_BODY_BYTES = 1024 * 1024;

function json(status: number, body: unknown, headers: Record<string, string> = {}): Response {
  return Response.json(body, { status, headers });
}

/** `tools/call` names in a JSON-RPC body (also tolerates an array). */
function calledTools(body: unknown): string[] {
  const messages = Array.isArray(body) ? body : [body];
  const names: string[] = [];
  for (const message of messages) {
    if (typeof message !== 'object' || message === null) continue;
    const { method, params } = message as { method?: unknown; params?: { name?: unknown } };
    if (method === 'tools/call' && typeof params?.name === 'string') names.push(params.name);
  }
  return names;
}

/** The program that sent the body, from the envelope every request of revision 2026-07-28 carries (`_meta`). */
function reportedProgram(body: unknown): string | undefined {
  const meta = (body as { params?: { _meta?: Record<string, unknown> } } | null | undefined)?.params?._meta;
  return agentLabel(programNameOf(meta?.[CLIENT_INFO_META_KEY]));
}

export function createMarieMcpEndpoint(options: McpHandlerOptions): McpHttpEndpoint {
  const resource = new URL(options.resourceUrl);
  const mcpPath = resource.pathname;
  const metadataUrl = getOAuthProtectedResourceMetadataUrl(resource);
  const metadataPaths = new Set([WELL_KNOWN, `${WELL_KNOWN}${mcpPath === '/' ? '' : mcpPath}`]);
  const allowedOrigins = [...(options.allowedOrigins ?? localhostAllowedOrigins())];
  const clock = options.clock ?? (() => new Date());

  const sdkHandler = createMcpHandler(
    (ctx) =>
      createToolServer(marieAuthOf(ctx.authInfo), {
        registry: options.registry,
        executor: options.executor,
        serverName: options.serverName ?? 'marie',
        serverVersion: options.serverVersion ?? '0.0.0',
        clock,
        ...(options.onError !== undefined && { onError: options.onError }),
        ...(options.onCommandError !== undefined && { onCommandError: options.onCommandError }),
      }),
    // Modern only: ADR-0012 adds 2025-era support only when a host needs it.
    { legacy: 'reject', ...(options.onError !== undefined && { onerror: options.onError }) },
  );

  const gate = requireBearerAuth({
    verifier: verifierFrom(options.authenticate),
    resourceMetadataUrl: metadataUrl,
    expectedResource: resource,
  });

  function metadataResponse(request: Request): Response {
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      return json(405, { error: 'method_not_allowed' }, { Allow: 'GET, HEAD' });
    }
    return json(
      200,
      {
        resource: options.resourceUrl,
        authorization_servers: [...options.authorizationServers],
        scopes_supported: options.scopesSupported ?? scopesSupported(options.registry),
        bearer_methods_supported: ['header'],
        resource_name: options.serverName ?? 'marie',
      },
      // Public discovery data, safe to read from any origin.
      { 'Access-Control-Allow-Origin': '*', 'Cache-Control': 'no-store' },
    );
  }

  async function fetchEndpoint(request: Request): Promise<Response> {
    const { pathname } = new URL(request.url);

    if (metadataPaths.has(pathname)) return metadataResponse(request);
    if (pathname !== mcpPath) return json(404, { error: 'not_found' });

    // DNS rebinding and cross-site requests: check before anything else is read.
    if (options.allowedHosts !== undefined) {
      const rejected = hostHeaderValidationResponse(request, [...options.allowedHosts]);
      if (rejected !== undefined) return rejected;
    }
    const badOrigin = originValidationResponse(request, allowedOrigins);
    if (badOrigin !== undefined) return badOrigin;

    if (request.method !== 'POST') {
      return json(405, { error: 'method_not_allowed' }, { Allow: 'POST' });
    }

    const authenticated = await gate(request);
    if (authenticated instanceof Response) return authenticated;
    const marie = marieAuthOf(authenticated);
    if (marie === undefined) {
      return bearerAuthChallengeResponse(new OAuthError(OAuthErrorCode.ServerError, 'Missing caller details'));
    }

    // The list hides tools the token has no scope for, so a call to one would
    // end as "unknown tool". The specification wants a step-up challenge
    // instead (HTTP 403, insufficient_scope with the scope), so a client can
    // ask the user for more. The body is read once and handed on unchanged.
    const bodyText = await request.text();
    if (bodyText.length > MAX_BODY_BYTES) return json(413, { error: 'request_too_large' });
    let parsed: unknown;
    try {
      parsed = JSON.parse(bodyText);
    } catch {
      parsed = undefined; // the SDK answers a parse error itself
    }
    for (const name of calledTools(parsed)) {
      const command = options.registry.get(name);
      if (command === undefined) continue;
      const disallowedByChannelOrActor =
        (command.channels !== undefined && !command.channels.includes('mcp')) ||
        (command.actors !== undefined && !command.actors.includes(marie.actor.type)) ||
        (marie.actor.type === 'agent' && HUMAN_ONLY_SCOPES.has(command.scope));
      if (disallowedByChannelOrActor) {
        return json(403, { error: 'forbidden', error_description: `Tool "${name}" is not available to this caller.` });
      }
      if (!marie.actor.scopes.has(command.scope)) {
        return bearerAuthChallengeResponse(
          new OAuthError(OAuthErrorCode.InsufficientScope, `Scope "${command.scope}" is required for ${name}`),
          { requiredScopes: [command.scope], resourceMetadataUrl: metadataUrl },
        );
      }
    }

    const forwarded = new Request(request.url, { method: 'POST', headers: request.headers, body: bodyText });
    const reported = options.programOf === undefined ? undefined : reportedProgram(parsed);
    const program = reported === undefined ? undefined : await options.programOf?.(marie, reported);
    return sdkHandler.fetch(forwarded, { authInfo: program === undefined ? authenticated : withProgram(authenticated, program) });
  }

  const nodeHandler = toNodeHandler(
    { fetch: (request) => fetchEndpoint(request) },
    { maxRequestBodySize: MAX_BODY_BYTES, ...(options.onError !== undefined && { onerror: options.onError }) },
  );

  return {
    fetch: fetchEndpoint,
    // The SDK's structural request type declares `method: string`, which
    // `IncomingMessage` (`string | undefined`) does not satisfy under
    // exactOptionalPropertyTypes.
    listener: (req, res) => void nodeHandler(req as unknown as Parameters<typeof nodeHandler>[0], res),
    close: () => sdkHandler.close(),
  };
}

