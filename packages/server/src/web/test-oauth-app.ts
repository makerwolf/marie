/**
 * In-memory OAuth + MCP protocol test harness (no bookkeeping), extracted from the retired spike demo.
 */
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { createAuthorizationServer, type AuthorizationServer, type AuthorizationServerOptions, type StaticClient } from '@marie/auth-server';
import { CommandExecutor, CommandRegistry, DomainError, InMemoryAuditLog, InMemoryPendingActionStore, defineCommand } from '@marie/core';
import { createMarieMcpEndpoint, type McpHttpEndpoint } from '@marie/mcp-server';
import { z } from 'zod';

export const DEMO_ORG = 'demo-org';
export const DEMO_USER = 'demo-user';

export const DEMO_CLIENT: StaticClient = {
  clientId: 'marie-demo-client',
  clientName: 'MARIE demo client',
  redirectUris: ['http://127.0.0.1/callback', 'http://localhost/callback'],
};

interface Note {
  id: number;
  text: string;
  state: 'draft' | 'posted' | 'reversed';
}

const noteId = z.object({ id: z.number().int().min(1) });

function createTestNotes(pending = new InMemoryPendingActionStore()) {
  const notes: Note[] = [];
  const registry = new CommandRegistry();
  const audit = new InMemoryAuditLog();

  const find = (id: number): Note => {
    const note = notes.find((candidate) => candidate.id === id);
    if (note === undefined) throw new DomainError('not_found', `No note ${id}`);
    return note;
  };

  registry.register(
    defineCommand({
      name: 'demo.notes.list',
      description: 'List all notes with their state.',
      input: z.object({}),
      output: z.object({ notes: z.array(z.object({ id: z.number(), text: z.string(), state: z.string() })) }),
      scope: 'notes:read',
      risk: 'read',
      handler: () => ({ notes: notes.map((note) => ({ ...note })) }),
    }),
  );
  registry.register(
    defineCommand({
      name: 'demo.notes.add',
      description: 'Add a draft note.',
      input: z.object({ text: z.string().min(1).max(200) }),
      output: noteId,
      scope: 'notes:write',
      risk: 'draft',
      inverse: 'demo.notes.remove',
      handler: ({ text }) => {
        const note: Note = { id: notes.length + 1, text, state: 'draft' };
        notes.push(note);
        return { id: note.id };
      },
    }),
  );
  registry.register(
    defineCommand({
      name: 'demo.notes.remove',
      description: 'Remove a draft note.',
      input: noteId,
      output: noteId,
      scope: 'notes:write',
      risk: 'draft',
      inverse: 'demo.notes.add',
      handler: ({ id }) => {
        const note = find(id);
        if (note.state !== 'draft') throw new DomainError('not_a_draft', 'Only drafts can be removed');
        notes.splice(notes.indexOf(note), 1);
        return { id };
      },
    }),
  );
  registry.register(
    defineCommand({
      name: 'demo.notes.post',
      description: 'Post a draft note. Needs approval by a human.',
      input: noteId,
      output: z.object({ id: z.number(), state: z.literal('posted') }),
      scope: 'notes:post',
      risk: 'book',
      inverse: 'demo.notes.reverse',
      handler: ({ id }) => {
        const note = find(id);
        if (note.state !== 'draft') throw new DomainError('not_a_draft', 'Only drafts can be posted');
        note.state = 'posted';
        return { id, state: 'posted' as const };
      },
      preview: ({ id }) => {
        const note = find(id);
        if (note.state !== 'draft') throw new DomainError('not_a_draft', 'Only drafts can be posted');
        return { wouldPost: { id, text: note.text }, stateBefore: note.state, stateAfter: 'posted' };
      },
    }),
  );
  registry.register(
    defineCommand({
      name: 'demo.notes.reverse',
      description: 'Reverse a posted note. Needs approval by a human.',
      input: noteId,
      output: z.object({ id: z.number(), state: z.literal('reversed') }),
      scope: 'notes:post',
      risk: 'book',
      inverse: 'demo.notes.post',
      handler: ({ id }) => {
        const note = find(id);
        if (note.state !== 'posted') throw new DomainError('not_posted', 'Only posted notes can be reversed');
        note.state = 'reversed';
        return { id, state: 'reversed' as const };
      },
    }),
  );
  registry.register(
    defineCommand({
      name: 'demo.notes.seal',
      description: 'Seal the notebook for good. Always needs approval by a human.',
      input: z.object({}),
      output: z.object({ sealed: z.literal(true) }),
      scope: 'notes:post',
      risk: 'irreversible',
      handler: () => ({ sealed: true as const }),
    }),
  );

  const problems = registry.problems();
  if (problems.length > 0) throw new Error(problems.join('\n'));

  return { registry, audit, pending, notes, executor: new CommandExecutor({ registry, audit, pending }) };
}

export interface DemoAppOptions {
  readonly host?: string;
  readonly port?: number;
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
  readonly notes: ReturnType<typeof createTestNotes>;
  readonly auth: AuthorizationServer;
  readonly mcp: McpHttpEndpoint;
  readonly stop: () => Promise<void>;
}

export async function startDemoApp(options: DemoAppOptions): Promise<DemoApp> {
  const host = options.host ?? '127.0.0.1';
  const log = options.log ?? (() => undefined);

  let handler: (req: IncomingMessage, res: ServerResponse) => void = (_req, res) => {
    res.writeHead(503).end();
  };
  const server = createServer((req, res) => handler(req, res));
  await new Promise<void>((resolve) => server.listen(options.port ?? 0, host, resolve));
  const { port } = server.address() as AddressInfo;
  const origin = `http://${host}:${port}`;
  const resourceUrl = `${origin}/mcp`;
  const issuer = `${origin}/oauth`;

  const notes = createTestNotes(new InMemoryPendingActionStore());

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
