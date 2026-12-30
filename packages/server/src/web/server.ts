/**
 * The real server (`pnpm server`): PostgreSQL as the application role, the schema check, the country modules, the file
 * store, the HTTP API with human sign-in, the MCP endpoint and the OAuth authorization server for agents (both on the
 * real sign-in, with stored grants), and the web build if one is configured. One process, one origin, no CORS.
 *
 *   /api/*            the API for the web app          /mcp                         the MCP endpoint (resource)
 *   /oauth/*          the authorization server         /.well-known/oauth-*         discovery
 *   everything else   the web build (if configured)
 */
import { createAuthorizationServer, scopeCatalog, type AuthorizationServer, type GrantResolver, type StaticClient } from '@marie/auth-server';
import { CommandExecutor, DOCUMENT_AVAILABLE_HOOK, HUMAN_ONLY_SCOPES } from '@marie/core';
import { documentAvailableHook } from '@marie/bank';
import { OWED_TAX_PORT } from '@marie/ledger';
import { owedTaxPort } from '@marie/receipts';
import { GRANT_PROGRAMS_MAX, PgBackupKeyStore, PgUnitOfWork, PgUpdateSettingStore, assertApplicationRole, checkSchemaVersion, createPgOAuthAdapter, databaseBytes, describeSchemaCheck, listOpenCalculationRuns, listReceiptSeriesSchedule, recordAgentProgram, sweepAgentDownloads, sweepAgentUploads, sweepOAuthRecords, type createDatabase } from '@marie/db';
import { FILE_STORE, type FileStore } from '@marie/files';
import { FX_RATE_SOURCE, type FxRateSource } from '@marie/ledger';
import { createMarieMcpEndpoint, type McpAuthInfo, type McpHttpEndpoint } from '@marie/mcp-server';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { bankConnectionOptions, SecretBoxExtractionTokenSealer, type BankFetchSetup } from '../bank-connection.js';
import { createCommandRegistry } from '../commands.js';
import type { ExternalCallGate } from '../external-calls.js';
import { CalculatorJob, type CalculatorJobOptions } from '../calculator/job.js';
import { ExtractionJob } from '../extraction-job.js';
import { ImportDraftService } from '../import-draft-service.js';
import { ImportFetchJob, type ImportFetchJobOptions } from '../import-fetch-job.js';
import { ImportRunJob } from '../import-run-job.js';
import { createMail } from '../mail.js';
import { ReceiptSeriesJob } from '../receipt-series-job.js';
import { createAgentLogin } from './agent-login.js';
import type { RestoreMaintenance } from './maintenance.js';
import { BackupArchiveService } from './backup-archive-service.js';
import { ReleaseChecker } from '../update/release-checker.js';
import { UpdateService } from '../update/update-service.js';
import { BackupKeyService } from './backup-key-service.js';
import { StorageService } from './storage-service.js';
import { createApiHandler, type AgentConnectionInfo } from './api.js';
import { AuthService, type AuthConfig } from './auth-service.js';
import { portInUseError } from './port-in-use.js';
import { roleScopes } from './catalog.js';
import { ensureSigningKeys } from './keys.js';
import { formatCommandError } from './log.js';
import type { SecretBox } from './secret-box.js';
import { apiSecurityHeaders, isSecureRequest } from './security.js';
import { createStaticHandler } from './static.js';

export interface AgentOptions {
  /** The pre-registered public client for local tools (PKCE, loopback redirect on any port). Default id `marie-local-agent`. */
  readonly clientId?: string;
  readonly clientName?: string;
  /** Dynamic client registration (RFC 7591). OFF by default: open registration lets anyone create clients that show up in the consent screen under a name they chose. */
  readonly dynamicClientRegistration?: { readonly initialAccessToken?: string };
  /** How long an agent stays connected without a new consent. Default 90 days. */
  readonly grantTtlSeconds?: number;
  readonly accessTokenTtlSeconds?: number;
  /** A new signing key is created when the newest is older than this. Default 90 days. */
  readonly keyRotationDays?: number;
}

export interface WebServerOptions {
  /** Connection as the application role (`marie_app`); the migrations have been applied. */
  readonly db: ReturnType<typeof createDatabase>;
  readonly fileStore: FileStore;
  /** Where the storage view of the page "Backup" measures: the folder of `fileStore` and the diagnostics volume. Absent: that view answers 404. */
  readonly storageDirectories?: { readonly files: string; readonly diagnostics?: string | undefined };
  /** The data-encryption key (and earlier ones): TOTP secrets and signing keys are sealed with it. */
  readonly secrets: SecretBox;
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
  /** How long the file of an agent may take to arrive (ADR-0073); default four minutes. */
  readonly agentUploadTimeoutMs?: number;
  /** Where mails are written as `.eml` files instead of being sent (tests, e2e; MARIE_MAIL_CAPTURE_DIR). */
  readonly mailCaptureDirectory?: string;
  /** Whether SMTP may connect to loopback/private/CGNAT addresses (MARIE_MAIL_ALLOW_PRIVATE_ADDRESSES=1). Off by default. */
  readonly mailAllowPrivateAddresses?: boolean;
  /** The folder the exports of another system are put in for the import (MARIE_IMPORT_DIR); absent: the import in the web app is off. */
  readonly importDirectory?: string;
  /** The volume shared with the backup worker (MARIE_BACKUP_DIR); absent: no backups from the web app. */
  readonly backupDirectory?: string;
  /** The volume shared with the update service of the host (MARIE_UPDATE_DIR, ADR-0064); absent: no update button, only the command for the host. */
  readonly updateDirectory?: string;
  /** The version of this image (MARIE_VERSION). */
  readonly installedVersion?: string;
  /** Where the releases are listed (MARIE_RELEASES_URL); default: GitHub. Tests only. */
  readonly releasesUrl?: string;
  /** For tests only: the network of the release checker. */
  readonly releaseFetch?: typeof fetch;
  /** Look for releases at the start and every 24 hours (default false, so no test reaches the network; `serve.ts` switches it on). */
  readonly releaseCheckAutostart?: boolean;
  /** The largest archive an upload may be, in bytes (MARIE_BACKUP_UPLOAD_MAX_MB). Default 20 GB. */
  readonly backupUploadMaxBytes?: number;
  /** The maintenance of a restore (needs `backupDirectory`); the caller makes it, because it also decides at start whether the server starts in maintenance. */
  readonly restoreMaintenance?: RestoreMaintenance;
  /** For tests only: the network and the waiting of the fetch of an export (the host itself is fixed in the fetch module). */
  readonly importFetchTesting?: Pick<ImportFetchJobOptions, 'fetch' | 'delayMs' | 'sleep'>;
  /** Where exchange rates come from when none is stored (the ECB reference rates); absent: no fetching, rates are entered by hand (ADR-0026). */
  readonly fxRateSource?: FxRateSource;
  /** The job that reads documents with a local model (ADR-0030, ADR-0056); absent: no organization can read documents with a model. */
  readonly extraction?: ExtractionJob;
  /** For tests only: answers instead of the model of the calculator. */
  readonly calculatorAsk?: CalculatorJobOptions['ask'];
  /** The factory of the provider of the automatic bank fetch for the key of an organization (ADR-0032; `startBankFetch`, or a fake in tests); absent: the fetch is off. */
  readonly bankFetch?: BankFetchSetup;
  /** The gate of its calls; default: the one of this process. Tests pass their own. */
  readonly bankFetchGate?: ExternalCallGate;
  readonly auth?: Partial<AuthConfig>;
  readonly agents?: AgentOptions;
  readonly clock?: () => Date;
  readonly log?: (line: string) => void;
}

export interface WebServer {
  readonly server: Server;
  /** The origin the server listens on (agents are told `resourceUrl` and `issuer`, which use the public origin if one is configured). */
  readonly origin: string;
  /** The MCP endpoint and the authorization server's issuer, as agents are told them. */
  readonly resourceUrl: string;
  readonly issuer: string;
  readonly auth: AuthService;
  readonly authorizationServer: AuthorizationServer;
  readonly executor: CommandExecutor;
  readonly registry: ReturnType<typeof createCommandRegistry>['registry'];
  /** The one-time setup token if setup is needed (printed once by the caller, only its hash is stored); otherwise undefined. */
  readonly setupToken: string | undefined;
  readonly stop: () => Promise<void>;
  /** Ends what keeps the database busy (timers and background jobs) but not the HTTP server: for a restore, which replaces the database under it. */
  readonly quiesce: () => Promise<void>;
}

const DAY = 86_400;

export async function startWebServer(options: WebServerOptions): Promise<WebServer> {
  const log = options.log ?? (() => undefined);
  const maxFileBytes = options.maxFileBytes ?? 20 * 1024 * 1024;
  const clock = options.clock ?? (() => new Date());
  const agents = options.agents ?? {};

  if (options.publicOrigin !== undefined && !/^https?:\/\/[^/]+$/u.test(options.publicOrigin)) {
    throw new Error(`The public origin "${options.publicOrigin}" must look like https://marie.example (scheme and host, no path, no trailing slash).`);
  }
  // Tenant isolation rests on row-level security: refuse a role that bypasses it.
  await assertApplicationRole(options.db);
  const schemaProblem = describeSchemaCheck(await checkSchemaVersion(options.db));
  if (schemaProblem !== undefined) throw new Error(schemaProblem);

  const importDrafts = options.importDirectory === undefined ? undefined : new ImportDraftService({ root: options.importDirectory });
  const importRun = importDrafts === undefined ? undefined : new ImportRunJob({ importDraft: importDrafts, log, clock });
  const importFetch = importDrafts === undefined ? undefined : new ImportFetchJob({ importDraft: importDrafts, log, clock, ...options.importFetchTesting });
  // Extraction is set up per organization (ADR-0056): the commands always exist, the job reads for an organization only when its setting says ollama.
  const extraction = options.extraction ?? new ExtractionJob({ log });
  const calculator = new CalculatorJob({ lane: extraction, log, clock, ...(options.calculatorAsk !== undefined && { ask: options.calculatorAsk }) });
  // The return address of a bank connection is built from the origin the server is reached at; the port is known after it listens.
  let reachedAt = options.publicOrigin ?? '';
  const { countries, registry } = createCommandRegistry({ maxFileBytes, publicBaseUrl: () => reachedAt, ...(options.bankFetch !== undefined && { bankConnection: bankConnectionOptions(options.bankFetch, options.secrets, () => reachedAt, options.bankFetchGate) }),...(options.importFetchTesting?.fetch !== undefined && { companyFetch: { fetch: options.importFetchTesting.fetch } }), mail: createMail(options.secrets, { captureDirectory: options.mailCaptureDirectory, allowPrivateAddresses: options.mailAllowPrivateAddresses }), ...(importDrafts !== undefined && { importDraft: importDrafts }), ...(importRun !== undefined && { importRun }), ...(importFetch !== undefined && { importFetch }), extraction, calculator, tokenSealer: new SecretBoxExtractionTokenSealer(options.secrets) });
  const unitOfWork = new PgUnitOfWork(options.db, [[FILE_STORE, options.fileStore], [DOCUMENT_AVAILABLE_HOOK, documentAvailableHook(countries)], [OWED_TAX_PORT, owedTaxPort(countries)], ...(options.fxRateSource === undefined ? [] : [[FX_RATE_SOURCE, options.fxRateSource] as const])]);
  const executor = new CommandExecutor({ registry, unitOfWork });
  importRun?.attach(executor);
  extraction.attach({ executor, files: options.fileStore });
  calculator.attach(executor);
  // partial directories of a fetch that a dead process left (nothing is fetching yet, so every one of them is dead)
  importFetch?.cleanupPartials().then(
    (removed) => removed > 0 && log(`[import] removed ${removed} partial fetch director${removed === 1 ? 'y' : 'ies'} left by an earlier process`),
    () => log('[import] could not look for partial fetches in the import folder'),
  );
  const auth = new AuthService({
    db: options.db,
    countries,
    secrets: options.secrets,
    ...(options.auth !== undefined && { config: options.auth }),
    ...(options.clock !== undefined && { clock: options.clock }),
  });

  // Secrets at rest: the signing keys are opened with the configured key first, so a wrong key stops the start here.
  // TOTP secrets and mail passwords are sealed and re-sealed by `pnpm secrets:reseal` (owner role), not by the server.
  const keys = await ensureSigningKeys(options.db, options.secrets, clock(), agents.keyRotationDays === undefined ? {} : { rotationDays: agents.keyRotationDays });
  if (keys.created) log('[keys] created a signing key for the authorization server');

  const stage = await auth.setupStage();
  const setupToken = stage === 'complete' ? undefined : await auth.issueSetupToken();

  // Updates from the web app (ADR-0064): the server looks for a release; the host service installs it.
  const updateSettings = new PgUpdateSettingStore(options.db);
  const ownerStore = new PgBackupKeyStore(options.db);
  const updateStore = { owner: () => ownerStore.owner(), checkEnabled: () => updateSettings.checkEnabled(), setCheckEnabled: (u: string, v: boolean, n: Date) => updateSettings.setCheckEnabled(u, v, n) };
  const releaseChecker = new ReleaseChecker({
    ...(options.releasesUrl !== undefined && { url: options.releasesUrl }),
    ...(options.releaseFetch !== undefined && { fetch: options.releaseFetch }),
    clock,
    enabled: () => updateStore.checkEnabled(),
    log,
  });
  const updates = new UpdateService({
    directory: options.updateDirectory,
    installedVersion: options.installedVersion,
    checker: releaseChecker,
    store: updateStore,
    unitOfWork,
    auth,
    clock,
  });

  let connection: AgentConnectionInfo | undefined;
  const transport = { trustedProxies: options.trustedProxies ?? 0, publicOrigin: options.publicOrigin };
  // Late-bound like `connection`: the authorization side is made after the API handler.
  let grantResolver: GrantResolver | undefined;
  const api = createApiHandler({
    db: options.db,
    registry,
    countries,
    executor,
    unitOfWork,
    auth,
    backupKeys: new BackupKeyService({ store: new PgBackupKeyStore(options.db), secrets: options.secrets, auth, unitOfWork }),
    updates,
    storage:
      options.storageDirectories === undefined
        ? undefined
        : new StorageService({
            store: new PgBackupKeyStore(options.db),
            databaseBytes: () => databaseBytes(options.db),
            clock,
            filesDirectory: options.storageDirectories.files,
            diagnosticsDirectory: options.storageDirectories.diagnostics,
            backupDirectory: options.backupDirectory,
            importDirectory: options.importDirectory,
          }),
    backupArchives:
      options.backupDirectory === undefined
        ? undefined
        : new BackupArchiveService({
            directory: options.backupDirectory,
            store: new PgBackupKeyStore(options.db),
            unitOfWork,
            clock,
            auth,
            secrets: options.secrets,
            importFolder: options.importDirectory !== undefined,
            ...(options.backupUploadMaxBytes !== undefined && { uploadMaxBytes: options.backupUploadMaxBytes }),
            onRestoreStart: (id) => options.restoreMaintenance?.watch(id),
          }),
    publicOrigin: options.publicOrigin,
    trustedProxies: transport.trustedProxies,
    maxFileBytes,
    agentUploadTimeoutMs: options.agentUploadTimeoutMs,
    importDrafts,
    yaxiArchives: options.bankFetch?.yaxiArchives,
    agentConnection: () => connection,
    agentGrants: () => grantResolver,
    onCommandError: (report) => log(formatCommandError(report)),
    log,
  });
  const serveStatic =
    options.webDirectory === undefined ? undefined : await createStaticHandler({ root: options.webDirectory, secure: (req) => isSecureRequest(req, transport) });

  // Bind first, so that the real port is known before the issuer and resource URLs are fixed.
  let handler: (req: IncomingMessage, res: ServerResponse) => Promise<void> = async (_req, res) => {
    res.writeHead(503).end();
  };
  const server = createServer((req, res) => {
    options.restoreMaintenance?.track(res);
    if (options.restoreMaintenance?.gate(req, res) === true) return;
    handler(req, res).catch((error: unknown) => {
      log(`[error] ${error instanceof Error ? error.message : String(error)}`);
      if (!res.headersSent) res.writeHead(500);
      res.end();
    });
  });
  // An archive of tens of gigabytes takes longer than the five minutes Node allows for a whole request.
  if (options.backupDirectory !== undefined) server.requestTimeout = 3_600_000;
  const host = options.host ?? '127.0.0.1';
  await new Promise<void>((resolve, reject) => {
    server.once('error', (error: NodeJS.ErrnoException) => {
      reject(error.code === 'EADDRINUSE' && options.port !== undefined && options.port !== 0 ? portInUseError(host, options.port) : error);
    });
    server.listen(options.port ?? 0, host, resolve);
  });
  const { port } = server.address() as AddressInfo;
  const listenOrigin = `http://${host.includes(':') ? `[${host}]` : host}:${port}`;
  const origin = options.publicOrigin ?? listenOrigin;
  reachedAt = origin;
  const resourceUrl = `${origin}/mcp`;
  const issuer = `${origin}/oauth`;

  const roles = roleScopes(registry);
  const grantTtlSeconds = agents.grantTtlSeconds ?? 90 * DAY;
  const { login, resolveGrant } = createAgentLogin({ db: options.db, auth, roles, transport, grantTtlSeconds });
  grantResolver = resolveGrant;
  const client: StaticClient = {
    clientId: agents.clientId ?? 'marie-local-agent',
    clientName: agents.clientName ?? 'Local agent',
    // Native client: loopback redirects may use any port (RFC 8252, honoured by oidc-provider).
    // `/callback` is what Claude Code uses, `/oauth/callback` the default path of the stdio bridge `mcp-remote`.
    redirectUris: [
      'http://127.0.0.1/callback',
      'http://localhost/callback',
      'http://127.0.0.1/oauth/callback',
      'http://localhost/oauth/callback',
    ],
  };
  connection = { mcpUrl: resourceUrl, issuer, clientId: client.clientId };

  const authorizationServer = await createAuthorizationServer({
    issuer,
    resource: resourceUrl,
    registry,
    staticClients: [client],
    login,
    resolveGrant,
    signingKeys: keys.privateKeys,
    cookieKeys: options.secrets.deriveKeys('marie:oauth:cookie:v1').map((key) => key.toString('hex')),
    csrfKeys: options.secrets.deriveKeys('marie:oauth:csrf:v1'),
    excludeScopes: HUMAN_ONLY_SCOPES,
    adapter: createPgOAuthAdapter(options.db, clock) as never,
    dynamicClientRegistration: agents.dynamicClientRegistration,
    trustProxy: transport.trustedProxies > 0,
    grantTtlSeconds,
    ...(agents.accessTokenTtlSeconds !== undefined && { accessTokenTtlSeconds: agents.accessTokenTtlSeconds }),
  });
  const grantable = scopeCatalog(registry)
    .map((info) => info.scope)
    .filter((scope) => !HUMAN_ONLY_SCOPES.has(scope));

  const hostname = new URL(origin).hostname;
  const loopback = hostname === '127.0.0.1' || hostname === 'localhost' || hostname === '[::1]';
  // Local programs share one client id, so its name says nothing; the program names itself with every request. A client registered under
  // its own name keeps the name the person saw when they agreed.
  const seenPrograms = new Map<string, Set<string>>();
  const programOf = async (caller: McpAuthInfo, reported: string): Promise<string | undefined> => {
    const { grantId, onBehalfOfUserId: userId } = caller.actor;
    if (caller.clientId !== client.clientId || grantId === undefined || userId === undefined) return undefined;
    const seen = seenPrograms.get(grantId) ?? new Set<string>();
    seenPrograms.set(grantId, seen);
    if (!seen.has(reported) && seen.size < GRANT_PROGRAMS_MAX) {
      try {
        await recordAgentProgram(options.db, { id: grantId, organizationId: caller.organizationId, userId }, reported);
        seen.add(reported);
      } catch (error) {
        log(`[mcp] the program of a grant was not recorded: ${String(error)}`);
      }
    }
    return reported;
  };
  const mcp: McpHttpEndpoint = createMarieMcpEndpoint({
    registry,
    executor,
    resourceUrl,
    authorizationServers: [issuer],
    allowedHosts: loopback ? [hostname, 'localhost', '127.0.0.1'] : [hostname],
    allowedOrigins: loopback ? [hostname, 'localhost', '127.0.0.1'] : [hostname],
    scopesSupported: grantable,
    authenticate: authorizationServer.authenticate,
    programOf,
    clock,
    onError: (error) => log(`[mcp] ${error.message}`),
    onCommandError: (report) => log(formatCommandError(report)),
  });

  handler = async (req, res) => {
    if (await api(req, res)) return;
    if (await authorizationServer.handle(req, res)) return;
    const headers = apiSecurityHeaders({ secure: isSecureRequest(req, transport) });
    let path: string;
    try {
      path = new URL(req.url ?? '/', 'http://x').pathname;
    } catch {
      res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8', ...headers });
      res.end(JSON.stringify({ error: { reason: 'invalid_input', message: 'Malformed request URL.' } }));
      return;
    }
    if (path === '/mcp' || path.startsWith('/.well-known/oauth-protected-resource')) {
      mcp.listener(req, res);
      return;
    }
    if (serveStatic !== undefined && (await serveStatic(req, res))) return;
    res.writeHead(404, { 'Content-Type': 'application/json; charset=utf-8', ...headers });
    res.end(JSON.stringify({ error: { reason: 'not_found', message: 'No web app is served here; the API is under /api.' } }));
  };

  // Housekeeping: expired authorization records, and the signing key schedule (a new key signs after the next start).
  const timers = [
    setInterval(() => void sweepOAuthRecords(options.db, clock()).catch((error: unknown) => log(`[oauth] sweep failed: ${String(error)}`)), 3_600_000),
    setInterval(() => void sweepAgentDownloads(options.db, clock()).catch((error: unknown) => log(`[agent-downloads] sweep failed: ${String(error)}`)), 3_600_000),
    setInterval(() => void sweepAgentUploads(options.db, clock()).catch((error: unknown) => log(`[agent-uploads] sweep failed: ${String(error)}`)), 3_600_000),
    setInterval(
      () =>
        void ensureSigningKeys(options.db, options.secrets, clock(), agents.keyRotationDays === undefined ? {} : { rotationDays: agents.keyRotationDays })
          .then((result) => result.created && log('[keys] created a new signing key; it signs after the next start'))
          .catch((error: unknown) => log(`[keys] check failed: ${String(error)}`)),
      86_400_000,
    ),
  ];
  for (const timer of timers) timer.unref();

  // The receipts of recurring bills: at the start and then every hour, on the server's own clock (ADR-0044). It runs after the server listens, in the background.
  const receiptSeries = new ReceiptSeriesJob({ executor, list: () => listReceiptSeriesSchedule(options.db), log, clock });
  receiptSeries.start();
  // Questions of the calculator that waited when the server stopped (ADR-0079 section 8).
  void listOpenCalculationRuns(options.db)
    .then((runs) => calculator.resume(runs))
    .catch((error: unknown) => log(`[calculator] could not look for waiting questions: ${String(error)}`));
  if (options.releaseCheckAutostart === true) releaseChecker.start();

  return {
    server,
    origin: listenOrigin,
    resourceUrl,
    issuer,
    auth,
    authorizationServer,
    executor,
    registry,
    setupToken,
    quiesce: async () => {
      for (const timer of timers) clearInterval(timer);
      releaseChecker.stop();
      await receiptSeries.stop();
      await Promise.allSettled([extraction.stop(), importFetch?.stop(), importRun?.stop()]);
    },
    stop: async () => {
      for (const timer of timers) clearInterval(timer);
      releaseChecker.stop();
      await receiptSeries.stop();
      await mcp.close();
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      await Promise.allSettled([extraction.stop(), importFetch?.stop(), importRun?.stop()]);
    },
  };
}
