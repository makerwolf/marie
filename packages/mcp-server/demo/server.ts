/**
 * DEMO ONLY: a runnable MCP server over toy commands with made-up data. It is
 * not part of the package's public API and not meant for production.
 *
 *   MARIE_DEMO_READ_TOKEN=... MARIE_DEMO_WRITE_TOKEN=... pnpm --filter @marie/mcp-server demo
 *
 * Two fixed tokens come from the environment (never hard-coded). The server
 * listens on 127.0.0.1 only. There is no authorization server: the metadata
 * points at a placeholder.
 *
 * To try the confirmation flow, call `demo.notes.post` with the write token,
 * read the pending action id from this process's output or from the tool
 * result, then approve it as the granting user:
 *
 *   curl -X POST -H 'X-Demo-Approve: yes' http://127.0.0.1:3917/demo/approve/<id>
 */
import { InMemoryPendingActionStore, type Actor, type PendingAction } from '@marie/core';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { createMarieMcpEndpoint, type McpAuthInfo } from '../src/index.js';
import { DEMO_ORG, DEMO_USER, createDemoNotes } from './notes.js';

const HOST = '127.0.0.1';
const PORT = 3917;
const RESOURCE_URL = `http://${HOST}:${PORT}/mcp`;
const MIN_TOKEN_LENGTH = 16;

function tokenFromEnv(name: string): string {
  const value = process.env[name];
  if (value === undefined || value.length < MIN_TOKEN_LENGTH) {
    console.error(`${name} must be set to a random string of at least ${MIN_TOKEN_LENGTH} characters.`);
    process.exit(1);
  }
  return value;
}

const readToken = tokenFromEnv('MARIE_DEMO_READ_TOKEN');
const writeToken = tokenFromEnv('MARIE_DEMO_WRITE_TOKEN');
if (readToken === writeToken) {
  console.error('MARIE_DEMO_READ_TOKEN and MARIE_DEMO_WRITE_TOKEN must differ.');
  process.exit(1);
}

/** Prints every new pending action, so a human at the terminal can approve it. */
class AnnouncingPendingStore extends InMemoryPendingActionStore {
  override save(action: PendingAction): void {
    super.save(action);
    if (action.status === 'pending') {
      console.log(`[pending] ${action.command} ${JSON.stringify(action.input)} -> approve with: curl -X POST -H 'X-Demo-Approve: yes' http://${HOST}:${PORT}/demo/approve/${action.id}`);
    }
  }
}

const { registry, executor, audit } = createDemoNotes(new AnnouncingPendingStore());

function agent(id: string, scopes: string[]): Actor {
  return { type: 'agent', id, onBehalfOfUserId: DEMO_USER, grantId: `grant-${id}`, scopes: new Set(scopes) };
}

const tokens = new Map<string, McpAuthInfo>([
  [readToken, { actor: agent('demo-reader', ['notes:read']), organizationId: DEMO_ORG, clientId: 'demo-client', expiresAt: Math.floor(Date.now() / 1000) + 8 * 3600, audience: RESOURCE_URL }],
  [writeToken, { actor: agent('demo-writer', ['notes:read', 'notes:write', 'notes:post']), organizationId: DEMO_ORG, clientId: 'demo-client', expiresAt: Math.floor(Date.now() / 1000) + 8 * 3600, audience: RESOURCE_URL }],
]);

const mcp = createMarieMcpEndpoint({
  registry,
  executor,
  resourceUrl: RESOURCE_URL,
  // Placeholder: the embedded authorization server does not exist yet.
  authorizationServers: [`http://${HOST}:${PORT}/placeholder-authorization-server`],
  allowedHosts: [HOST, 'localhost'],
  authenticate: async (token) => tokens.get(token) ?? null,
  onError: (error) => console.error('[mcp]', error.message),
});

function isLoopback(req: IncomingMessage): boolean {
  const address = req.socket.remoteAddress;
  return address === '127.0.0.1' || address === '::1' || address === '::ffff:127.0.0.1';
}

async function demoRoutes(req: IncomingMessage, res: ServerResponse, path: string): Promise<void> {
  const send = (status: number, body: unknown) => {
    res.writeHead(status, { 'content-type': 'application/json' });
    res.end(JSON.stringify(body));
  };
  // A browser page can post to localhost. A browser never sends this custom
  // header cross-site without a preflight, which this server does not answer.
  if (!isLoopback(req) || req.headers.origin !== undefined || req.headers['x-demo-approve'] !== 'yes') {
    send(403, { error: 'forbidden' });
    return;
  }
  const approve = /^\/demo\/approve\/([0-9a-f-]{36})$/.exec(path);
  if (req.method === 'POST' && approve?.[1] !== undefined) {
    const result = await executor.approve(approve[1], {
      actor: { type: 'user', id: DEMO_USER, scopes: new Set(registry.list().map((command) => command.scope)) },
      channel: 'ui',
      organizationId: DEMO_ORG,
      now: new Date(),
    });
    console.log(`[approve] ${approve[1]} -> ${result.status}`);
    send(200, result);
    return;
  }
  if (req.method === 'GET' && path === '/demo/audit') {
    send(200, audit.events(DEMO_ORG));
    return;
  }
  send(404, { error: 'not_found' });
}

const server = createServer((req, res) => {
  const path = new URL(req.url ?? '/', `http://${HOST}`).pathname;
  if (path.startsWith('/demo/')) {
    demoRoutes(req, res, path).catch((error: unknown) => {
      console.error('[demo]', error);
      if (!res.headersSent) res.writeHead(500);
      res.end();
    });
    return;
  }
  mcp.listener(req, res);
});

server.listen(PORT, HOST, () => {
  console.log(`MARIE MCP demo (toy data) listening on ${RESOURCE_URL}`);
});

function shutdown(): void {
  server.close();
  void mcp.close().finally(() => process.exit(0));
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
