/**
 * The real server (`pnpm server`): PostgreSQL as the application role, the schema check, the country modules, the file
 * store, the HTTP API with human sign-in, and the web build if one is configured. One process, one origin, no CORS.
 *
 * Not in here (later steps of ADR-0018): the MCP endpoint and the OAuth server on the real sign-in. The development
 * server (`pnpm dev:server`, app.ts) keeps providing those, unchanged.
 */
import { CommandExecutor } from '@marie/core';
import { PgUnitOfWork, assertApplicationRole, checkSchemaVersion, describeSchemaCheck, type createDatabase } from '@marie/db';
import { FILE_STORE, type FileStore } from '@marie/files';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { formatCommandError } from '../app.js';
import { createCommandRegistry } from '../commands.js';
import { createApiHandler } from './api.js';
import { AuthService, type AuthConfig } from './auth-service.js';
import { apiSecurityHeaders, isSecureRequest } from './security.js';
import { createStaticHandler } from './static.js';

export interface WebServerOptions {
  /** Connection as the application role (`marie_app`); the migrations have been applied. */
  readonly db: ReturnType<typeof createDatabase>;
  readonly fileStore: FileStore;
  readonly host?: string;
  /** 0 picks a free port (tests). */
  readonly port?: number;
  /** `https://marie.example`; leave out on a plain-http first start. */
  readonly publicOrigin?: string;
  /** Reverse proxies between the client and this process. Default 0: forwarding headers are ignored. */
  readonly trustedProxies?: number;
  /** Directory of the web build to serve; absent: API only. */
  readonly webDirectory?: string;
  /** Largest receipt file in bytes. Default 20 MB. */
  readonly maxFileBytes?: number;
  readonly auth?: Partial<AuthConfig>;
  readonly clock?: () => Date;
  readonly log?: (line: string) => void;
}

export interface WebServer {
  readonly server: Server;
  /** The origin the server listens on, e.g. `http://127.0.0.1:3940`. */
  readonly origin: string;
  readonly auth: AuthService;
  readonly executor: CommandExecutor;
  readonly registry: ReturnType<typeof createCommandRegistry>['registry'];
  /** The one-time setup token if setup is needed (printed once by the caller, only its hash is stored); otherwise undefined. */
  readonly setupToken: string | undefined;
  readonly stop: () => Promise<void>;
}

export async function startWebServer(options: WebServerOptions): Promise<WebServer> {
  const log = options.log ?? (() => undefined);
  const maxFileBytes = options.maxFileBytes ?? 20 * 1024 * 1024;

  if (options.publicOrigin !== undefined && !/^https?:\/\/[^/]+$/u.test(options.publicOrigin)) {
    throw new Error(`The public origin "${options.publicOrigin}" must look like https://marie.example (scheme and host, no path, no trailing slash).`);
  }
  // Tenant isolation rests on row-level security: refuse a role that bypasses it.
  await assertApplicationRole(options.db);
  const schemaProblem = describeSchemaCheck(await checkSchemaVersion(options.db));
  if (schemaProblem !== undefined) throw new Error(schemaProblem);

  const { countries, registry } = createCommandRegistry({ maxFileBytes });
  const unitOfWork = new PgUnitOfWork(options.db, [[FILE_STORE, options.fileStore]]);
  const executor = new CommandExecutor({ registry, unitOfWork });
  const auth = new AuthService({
    db: options.db,
    countries,
    ...(options.auth !== undefined && { config: options.auth }),
    ...(options.clock !== undefined && { clock: options.clock }),
  });

  const stage = await auth.setupStage();
  const setupToken = stage === 'complete' ? undefined : await auth.issueSetupToken();

  const transport = { trustedProxies: options.trustedProxies ?? 0, publicOrigin: options.publicOrigin };
  const api = createApiHandler({
    db: options.db,
    registry,
    countries,
    executor,
    unitOfWork,
    auth,
    publicOrigin: options.publicOrigin,
    trustedProxies: transport.trustedProxies,
    maxFileBytes,
    onCommandError: (report) => log(formatCommandError(report)),
    log,
  });
  const serveStatic =
    options.webDirectory === undefined ? undefined : await createStaticHandler({ root: options.webDirectory, secure: (req) => isSecureRequest(req, transport) });

  const handler = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    if (await api(req, res)) return;
    if (serveStatic !== undefined && (await serveStatic(req, res))) return;
    const headers = apiSecurityHeaders({ secure: isSecureRequest(req, transport) });
    res.writeHead(404, { 'Content-Type': 'application/json; charset=utf-8', ...headers });
    res.end(JSON.stringify({ error: { reason: 'not_found', message: 'No web app is served here; the API is under /api.' } }));
  };
  const server = createServer((req, res) => {
    handler(req, res).catch((error: unknown) => {
      log(`[error] ${error instanceof Error ? error.message : String(error)}`);
      if (!res.headersSent) res.writeHead(500);
      res.end();
    });
  });
  const host = options.host ?? '127.0.0.1';
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(options.port ?? 0, host, resolve);
  });
  const { port } = server.address() as AddressInfo;
  const origin = `http://${host.includes(':') ? `[${host}]` : host}:${port}`;

  return {
    server,
    origin,
    auth,
    executor,
    registry,
    setupToken,
    stop: async () => {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}
