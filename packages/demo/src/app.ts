/**
 * One process, one port: the MCP endpoint at /mcp, the embedded authorization
 * server under /oauth, and Protected Resource Metadata that points at it.
 * DEMO ONLY (toy commands, one demo user, in-memory state).
 */
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { createAuthorizationServer, type AuthorizationServer, type AuthorizationServerOptions, type StaticClient } from '@marie/auth-server';
import { InMemoryPendingActionStore } from '@marie/core';
import { createMarieMcpEndpoint, type McpHttpEndpoint } from '@marie/mcp-server';
import { DEMO_ORG, DEMO_USER, createDemoNotes } from '@marie/mcp-server/demo/notes';

export const DEMO_CLIENT: StaticClient = {
  clientId: 'marie-demo-client',
  clientName: 'MARIE demo client',
  // Native client: loopback redirects may use any port (RFC 8252, honoured by oidc-provider).
  redirectUris: ['http://127.0.0.1/callback', 'http://localhost/callback'],
};

export interface DemoAppOptions {
  readonly host?: string;
  /** 0 picks a free port (tests). */
  readonly port?: number;
  /** Password of the single demo user. The caller supplies it; nothing is hard-coded. */
  readonly userPassword: string;
  readonly dynamicClientRegistration?: AuthorizationServerOptions['dynamicClientRegistration'];
  readonly clientIdMetadataDocuments?: AuthorizationServerOptions['clientIdMetadataDocuments'];
  readonly accessTokenTtlSeconds?: number;
  readonly trustProxy?: boolean;
  readonly staticClients?: readonly StaticClient[];
  readonly log?: (line: string) => void;
}

export interface DemoApp {
  readonly server: Server;
  readonly origin: string;
  readonly resourceUrl: string;
  readonly issuer: string;
  readonly notes: ReturnType<typeof createDemoNotes>;
  readonly auth: AuthorizationServer;
  readonly mcp: McpHttpEndpoint;
  readonly stop: () => Promise<void>;
}

export async function startDemoApp(options: DemoAppOptions): Promise<DemoApp> {
  const host = options.host ?? '127.0.0.1';
  const log = options.log ?? (() => undefined);

  // Bind first so the real port is known before the issuer URL is fixed.
  let handler: (req: IncomingMessage, res: ServerResponse) => void = (_req, res) => {
    res.writeHead(503).end();
  };
  const server = createServer((req, res) => handler(req, res));
  await new Promise<void>((resolve) => server.listen(options.port ?? 0, host, resolve));
  const { port } = server.address() as AddressInfo;
  const origin = `http://${host}:${port}`;
  const resourceUrl = `${origin}/mcp`;
  const issuer = `${origin}/oauth`;

  class AnnouncingPendingStore extends InMemoryPendingActionStore {
    override save(action: Parameters<InMemoryPendingActionStore['save']>[0]): void {
      super.save(action);
      if (action.status === 'pending') {
        log(`[pending] ${action.command} ${JSON.stringify(action.input)} preview=${JSON.stringify(action.preview)} -> curl -X POST -H 'X-Demo-Approve: yes' ${origin}/demo/approve/${action.id}`);
      }
    }
  }
  const notes = createDemoNotes(new AnnouncingPendingStore());

  const auth = await createAuthorizationServer({
    issuer,
    resource: resourceUrl,
    registry: notes.registry,
    staticClients: options.staticClients ?? [DEMO_CLIENT],
    user: { id: DEMO_USER, displayName: 'Demo user', password: options.userPassword },
    organizationIdFor: (userId) => (userId === DEMO_USER ? DEMO_ORG : undefined),
    dynamicClientRegistration: options.dynamicClientRegistration,
    clientIdMetadataDocuments: options.clientIdMetadataDocuments,
    ...(options.accessTokenTtlSeconds !== undefined && { accessTokenTtlSeconds: options.accessTokenTtlSeconds }),
    ...(options.trustProxy !== undefined && { trustProxy: options.trustProxy }),
  });

  const mcp = createMarieMcpEndpoint({
    registry: notes.registry,
    executor: notes.executor,
    resourceUrl,
    authorizationServers: [issuer],
    allowedHosts: [host, 'localhost'],
    authenticate: auth.authenticate,
    onError: (error) => log(`[mcp] ${error.message}`),
  });

  const isLoopback = (req: IncomingMessage) => ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress ?? '');

  async function demoRoutes(req: IncomingMessage, res: ServerResponse, path: string): Promise<void> {
    const send = (status: number, body: unknown) => {
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(body));
    };
    // Stand-in for MARIE's review UI. Not reachable from a browser page: no Origin allowed, custom header required.
    if (!isLoopback(req) || req.headers.origin !== undefined || req.headers['x-demo-approve'] !== 'yes') {
      send(403, { error: 'forbidden' });
      return;
    }
    const approve = /^\/demo\/approve\/([0-9a-f-]{36})$/.exec(path);
    if (req.method === 'POST' && approve?.[1] !== undefined) {
      const result = await notes.executor.approve(approve[1], {
        actor: { type: 'user', id: DEMO_USER, scopes: new Set(notes.registry.list().map((command) => command.scope)) },
        channel: 'ui',
        organizationId: DEMO_ORG,
        now: new Date(),
      });
      send(200, result);
      return;
    }
    if (req.method === 'GET' && path === '/demo/pending') {
      send(200, notes.pending.list(DEMO_ORG));
      return;
    }
    if (req.method === 'GET' && path === '/demo/audit') {
      send(200, notes.audit.events(DEMO_ORG));
      return;
    }
    send(404, { error: 'not_found' });
  }

  handler = (req, res) => {
    void (async () => {
      const path = new URL(req.url ?? '/', origin).pathname;
      if (path.startsWith('/demo/')) return demoRoutes(req, res, path);
      if (await auth.handle(req, res)) return;
      mcp.listener(req, res);
    })().catch((error: unknown) => {
      log(`[error] ${error instanceof Error ? error.message : String(error)}`);
      if (!res.headersSent) res.writeHead(500);
      res.end();
    });
  };

  return {
    server,
    origin,
    resourceUrl,
    issuer,
    notes,
    auth,
    mcp,
    stop: async () => {
      await mcp.close();
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}
