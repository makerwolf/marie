/**
 * DEVELOPMENT PREVIEW: single user, no sign-in, no UI.
 *
 * One process, one port, on the real ledger: PostgreSQL through the unit of
 * work of `@marie/db`, the Austrian country module, every ledger command, the
 * MCP endpoint at /mcp and the embedded authorization server under /oauth.
 * Modelled on `@marie/demo`, with the real command registry instead of toy
 * notes and PostgreSQL instead of in-memory stores.
 *
 * What is a stand-in until the product has sign-in and a review UI:
 *  - one development user bound to one organization; the password comes from
 *    the environment; there is no user management;
 *  - `/dev/approve/<id>` and `/dev/pending`: loopback only, custom header, no
 *    Origin. They approve an agent's held command as the development user.
 *  - OAuth grants, tokens and signing keys live in memory (`@marie/auth-server`)
 *    and are gone when the process stops.
 */
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { createAuthorizationServer, type AuthorizationServer, type AuthorizationServerOptions, type StaticClient } from '@marie/auth-server';
import {
  CommandExecutor,
  type CommandContext,
  type CommandExecutorPorts,
  type CommandRegistry,
  type ExecutionResult,
} from '@marie/core';
import { FILE_STORE, type FileStore } from '@marie/files';
import { PgUnitOfWork, assertApplicationRole, checkSchemaVersion, describeSchemaCheck, type createDatabase } from '@marie/db';
import { createMarieMcpEndpoint, type CommandErrorReport, type McpHttpEndpoint } from '@marie/mcp-server';
import {
  DEFAULT_VAT_SCHEME,
  DEV_LOGIN_NAME,
  DEV_ORGANIZATION_ID,
  DEV_USER_ID,
  devContext,
  ensureDevelopmentData,
} from './bootstrap.js';
import { createCommandRegistry } from './commands.js';

export const DEV_CLIENT: StaticClient = {
  clientId: 'marie-dev-client',
  clientName: 'MARIE development client',
  // Native client: loopback redirects may use any port (RFC 8252, honoured by oidc-provider).
  redirectUris: ['http://127.0.0.1/callback', 'http://localhost/callback'],
};

/** Header the approval stand-in requires. A browser page cannot add it to a simple cross-site request. */
export const APPROVE_HEADER = 'x-marie-dev-approve';

export interface DevServerOptions {
  /** Connection as the application role (`marie_app`); the migrations have been applied. */
  readonly db: ReturnType<typeof createDatabase>;
  /** Password of the single development user. The caller supplies it; nothing is hard-coded. */
  readonly userPassword: string;
  /** Default `AT:standard`. */
  readonly vatScheme?: string;
  readonly host?: string;
  /** 0 picks a free port (tests). */
  readonly port?: number;
  /** Where the bytes of receipts live. The caller chooses the adapter; nothing is stored in the database. */
  readonly fileStore: FileStore;
  /** Largest file a receipt may be captured from, in bytes. Default 20 MB. */
  readonly maxFileBytes?: number;
  readonly dynamicClientRegistration?: AuthorizationServerOptions['dynamicClientRegistration'];
  readonly accessTokenTtlSeconds?: number;
  readonly staticClients?: readonly StaticClient[];
  readonly log?: (line: string) => void;
}

export interface DevServer {
  readonly server: Server;
  readonly origin: string;
  readonly resourceUrl: string;
  readonly issuer: string;
  readonly organizationId: string;
  readonly userId: string;
  readonly registry: CommandRegistry;
  readonly executor: CommandExecutor;
  readonly auth: AuthorizationServer;
  readonly mcp: McpHttpEndpoint;
  readonly stop: () => Promise<void>;
}

/** Tells the developer where to approve, right when an agent's command is held. */
class AnnouncingExecutor extends CommandExecutor {
  readonly #announce: (name: string, result: ExecutionResult) => void;

  constructor(ports: CommandExecutorPorts, announce: (name: string, result: ExecutionResult) => void) {
    super(ports);
    this.#announce = announce;
  }

  override async execute(name: string, rawInput: unknown, context: CommandContext): Promise<ExecutionResult> {
    const result = await super.execute(name, rawInput, context);
    this.#announce(name, result);
    return result;
  }
}

/**
 * The operator's log entry for an unexpected command error: reference, command,
 * error name and message, stack (and the stacks of its causes). The agent only
 * gets the reference (`internal_error (ref ...)`); this is the one place with detail.
 */
export function formatCommandError({ command, ref, error }: CommandErrorReport): string {
  const parts = [`[error] ref ${ref} command ${command}: ${error.name}: ${error.message}`, error.stack ?? '(no stack trace)'];
  let cause: unknown = error.cause;
  for (let depth = 0; cause !== undefined && depth < 3; depth += 1) {
    parts.push(`Caused by: ${cause instanceof Error ? (cause.stack ?? `${cause.name}: ${cause.message}`) : String(cause)}`);
    cause = cause instanceof Error ? cause.cause : undefined;
  }
  return parts.join('\n');
}

const isLoopback = (req: IncomingMessage): boolean =>
  ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress ?? '');

export async function startDevServer(options: DevServerOptions): Promise<DevServer> {
  const host = options.host ?? '127.0.0.1';
  const log = options.log ?? (() => undefined);
  const vatScheme = options.vatScheme ?? DEFAULT_VAT_SCHEME;

  // Tenant isolation rests on row-level security: refuse a role that bypasses it.
  await assertApplicationRole(options.db);

  // Code and database must belong together: a handler that expects a table from a migration
  // that has not been applied would fail on every call with nothing but "internal_error".
  const schemaProblem = describeSchemaCheck(await checkSchemaVersion(options.db));
  if (schemaProblem !== undefined) throw new Error(schemaProblem);

  const { countries, registry } = createCommandRegistry(options.maxFileBytes === undefined ? {} : { maxFileBytes: options.maxFileBytes });
  const unitOfWork = new PgUnitOfWork(options.db, [[FILE_STORE, options.fileStore]]);
  let origin = '';
  const executor = new AnnouncingExecutor({ registry, unitOfWork }, (name, result) => {
    if (result.status === 'confirmation_required') {
      log(
        `[pending] ${name} held for approval: curl -X POST -H '${APPROVE_HEADER}: yes' ${origin}/dev/approve/${result.pendingActionId}` +
          `  (list: curl -H '${APPROVE_HEADER}: yes' ${origin}/dev/pending)`,
      );
    }
  });

  await ensureDevelopmentData({ db: options.db, executor, registry, countries, vatScheme, log });

  // Bind first so the real port is known before the issuer URL is fixed.
  let handler: (req: IncomingMessage, res: ServerResponse) => void = (_req, res) => {
    res.writeHead(503).end();
  };
  const server = createServer((req, res) => handler(req, res));
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(options.port ?? 0, host, resolve);
  });
  const { port } = server.address() as AddressInfo;
  origin = `http://${host}:${port}`;
  const resourceUrl = `${origin}/mcp`;
  const issuer = `${origin}/oauth`;

  const auth = await createAuthorizationServer({
    issuer,
    resource: resourceUrl,
    registry,
    staticClients: options.staticClients ?? [DEV_CLIENT],
    user: { id: DEV_USER_ID, loginName: DEV_LOGIN_NAME, displayName: 'Development user', password: options.userPassword },
    organizationIdFor: (userId) => (userId === DEV_USER_ID ? DEV_ORGANIZATION_ID : undefined),
    dynamicClientRegistration: options.dynamicClientRegistration,
    ...(options.accessTokenTtlSeconds !== undefined && { accessTokenTtlSeconds: options.accessTokenTtlSeconds }),
  });

  const mcp = createMarieMcpEndpoint({
    registry,
    executor,
    resourceUrl,
    authorizationServers: [issuer],
    allowedHosts: [host, 'localhost'],
    authenticate: auth.authenticate,
    onError: (error) => log(`[mcp] ${error.message}`),
    onCommandError: (report) => log(formatCommandError(report)),
  });

  async function devRoutes(req: IncomingMessage, res: ServerResponse, path: string): Promise<void> {
    const send = (status: number, body: unknown) => {
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(body));
    };
    // STAND-IN for MARIE's review UI. Not reachable from a browser page: no Origin allowed, custom header required.
    if (!isLoopback(req) || req.headers.origin !== undefined || req.headers[APPROVE_HEADER] !== 'yes') {
      send(403, { error: 'forbidden' });
      return;
    }
    const approve = /^\/dev\/approve\/([0-9a-f-]{36})$/.exec(path);
    if (req.method === 'POST' && approve?.[1] !== undefined) {
      // As the development user (a human actor): only the user the agent acts for may decide.
      const result = await executor.approve(approve[1], devContext(registry));
      send(result.status === 'executed' ? 200 : 409, result);
      return;
    }
    if (req.method === 'GET' && path === '/dev/pending') {
      const context = devContext(registry);
      const pending = await unitOfWork.run(context, async (scope) =>
        scope.pending.list(DEV_ORGANIZATION_ID, { status: 'pending' }),
      );
      send(200, pending);
      return;
    }
    send(404, { error: 'not_found' });
  }

  handler = (req, res) => {
    void (async () => {
      const path = new URL(req.url ?? '/', origin).pathname;
      if (path.startsWith('/dev/')) return devRoutes(req, res, path);
      if (await auth.handle(req, res)) return;
      mcp.listener(req, res);
    })().catch((error: unknown) => {
      // The message goes to the operator's log, never to the caller.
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
    organizationId: DEV_ORGANIZATION_ID,
    userId: DEV_USER_ID,
    registry,
    executor,
    auth,
    mcp,
    stop: async () => {
      await mcp.close();
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}
