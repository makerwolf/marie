/**
 * The HTTP API for the web app: command endpoint, sign-in, sessions, setup, bytes. A request listener over `node:http`,
 * no framework. The full description for clients is docs/spikes/0018-http-api-sign-in-notes.md.
 *
 * Order of checks for every request under /api: security headers on the response, then (state-changing methods) the
 * cross-site rule, then routing, then authentication where the route needs it, then the body (bounded), then the work.
 * An unauthenticated caller never makes the server read a large body.
 */
import type { GrantResolver } from '@marie/auth-server';
import { BOOKING_FILE_STORE, CommandExecutor, DomainError, type Actor, type CommandContext, type CommandRegistry, type CountryRegistry, type PendingAction } from '@marie/core';
import { FileError, base64Length, decodeBase64, readFileStream, sniffMimeType } from '@marie/files';
import { PgUnitOfWork, type MembershipRole, type createDatabase } from '@marie/db';

type Db = ReturnType<typeof createDatabase>;
import { MAX_FONT_FILE_BYTES } from '@marie/einvoice';
import { MAX_LAYOUT_FILE_BYTES, MAX_LETTER_PAPER_BYTES, MAX_LOGO_BYTES, readLogo } from '@marie/invoicing';
import { newErrorRef, type CommandErrorReport } from '@marie/mcp-server';
import { RECEIPT_DIRECTIONS, RECEIPT_KINDS } from '@marie/receipts';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { isIP } from 'node:net';
import { pipeline } from 'node:stream/promises';
import { IMPORT_DRAFT_STORE } from '@marie/ledger';
import { decideAgentDraft, withAgentDrafts } from '../agent-drafts.js';
import { searchApprovals, type ApprovalSearch } from '../approval-search.js';
import { checkRange } from '../handover/commands.js';
import { handoverBusy, handoverSlots } from '../handover/limit.js';
import { buildPlan, type PlanEntry } from '../handover/plan.js';
import { buildBookingFile } from '../booking-file/plan.js';
import { ZipStreamWriter } from '../handover/zip.js';
import type { ImportDraftService } from '../import-draft-service.js';
import type { BackupArchiveService } from './backup-archive-service.js';
import type { BackupKeyService } from './backup-key-service.js';
import { KEEP_DAYS_MAX } from '../backup-retention.js';
import type { StorageService } from './storage-service.js';
import type { UpdateService } from '../update/update-service.js';
import type { YaxiArchives } from '../yaxi-archives.js';
import { handleAgentDownload } from './agent-downloads.js';
import { handleAgentUpload } from './agent-uploads.js';
import { AuthService, organizationView, type SignedInContext } from './auth-service.js';
import { buildCatalog, roleScopes, type Catalog } from './catalog.js';
import { ClientGoneError, writeChunk } from './stream-write.js';
import { themeChoiceSet, themeCreate, themeDelete, themeFileName, themeList, themeRefOf, themeRename, themeView } from './me-themes.js';
import { HttpError, optionalBoolean, readBody, readJson, sendJson, stringField, toHttpResult } from './http.js';
import {
  REQUEST_HEADER,
  allowedOriginsOf,
  apiSecurityHeaders,
  checkCrossSite,
  clearedSessionCookie,
  clientAddress,
  contentDisposition,
  isSecureRequest,
  sessionCookie,
  sessionTokenOf,
  STATE_CHANGING_METHODS,
  type TransportOptions,
} from './security.js';

/** What a person needs to connect an agent such as Claude Code. */
export interface AgentConnectionInfo {
  readonly mcpUrl: string;
  readonly issuer: string;
  readonly clientId: string;
}

export interface ApiOptions {
  readonly db: Db;
  readonly registry: CommandRegistry;
  readonly countries: CountryRegistry;
  readonly executor: CommandExecutor;
  readonly unitOfWork: PgUnitOfWork;
  readonly auth: AuthService;
  /** Where the app is served, e.g. `https://marie.example`; undefined on a plain-http first start (the Host header decides). */
  readonly publicOrigin?: string | undefined;
  /** Reverse proxies in front of the server (for the client address and the scheme). Default 0. */
  readonly trustedProxies?: number | undefined;
  /** Must be the limit the receipt commands were registered with. Default 20 MB. */
  readonly maxFileBytes: number;
  /** How long the file of an agent may take to arrive (ADR-0073); default four minutes. */
  readonly agentUploadTimeoutMs?: number | undefined;
  /** The plan service of the import draft; absent: the route of the original files of the import answers 404. */
  readonly importDrafts?: ImportDraftService | undefined;
  /** The diagnostic archives of failed YAXI calls (ADR-0032, section 5); absent: the list says `available: false` and there is no download. */
  readonly yaxiArchives?: YaxiArchives | undefined;
  /** How an agent connects (MCP address, authorization server, client id); read per request, because the port is known late. */
  readonly agentConnection?: (() => AgentConnectionInfo | undefined) | undefined;
  /** Whether an agent's grant still holds, for the upload addresses (ADR-0073); read per request, because it is made later. */
  readonly agentGrants?: (() => GrantResolver | undefined) | undefined;
  /** The backup key of the installation (ADR-0034); absent: its routes answer 404. */
  readonly backupKeys?: BackupKeyService | undefined;
  /** How the storage is used (ADR-0034); absent: its route answers 404. */
  readonly storage?: StorageService | undefined;
  /** Backups started and downloaded in the web app; absent (no MARIE_BACKUP_DIR): `server` of the status is null and the routes answer 409 `backup_service_unavailable`. */
  readonly backupArchives?: BackupArchiveService | undefined;
  /** Updates from the web app (ADR-0064); absent: its routes answer 404. */
  readonly updates?: UpdateService | undefined;
  readonly onCommandError?: ((report: CommandErrorReport) => void) | undefined;
  readonly log?: ((line: string) => void) | undefined;
}

/** Largest body of the auth, setup and pending-action endpoints. */
export const SMALL_BODY_LIMIT = 16 * 1024;
const COMMAND_EXTRA_BYTES = 256 * 1024;
/** Scopes of connecting and managing agents: a membership with `agentsAllowed: false` holds none of them. */
const AGENT_SCOPES: ReadonlySet<string> = new Set(['agents:read', 'agents:write']);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;
const INLINE_TYPES: ReadonlySet<string> = new Set(['application/pdf', 'image/png', 'image/jpeg']);

interface Signed extends SignedInContext {
  readonly role: MembershipRole;
  readonly scopes: ReadonlySet<string>;
  /** The person may connect agents and use approvals in this organization (the membership's switch). */
  readonly agentsAllowed: boolean;
}

type Handler = (req: IncomingMessage, res: ServerResponse, request: RequestInfo) => Promise<void>;

interface RequestInfo {
  readonly method: string;
  readonly path: string;
  readonly segments: readonly string[];
  readonly url: URL;
  readonly secure: boolean;
  readonly address: string;
}

export interface ApiHandler {
  /** Handles the request if its path is under /api and resolves true; resolves false for any other path. */
  (req: IncomingMessage, res: ServerResponse): Promise<boolean>;
}

/** The history cursor is `<decision time>|<id>`; anything else is a client error. */
function parseHistoryCursor(text: string): { readonly at: string; readonly id: string } {
  const [at, id, ...rest] = text.split('|');
  if (at === undefined || id === undefined || rest.length > 0 || Number.isNaN(Date.parse(at)) || !UUID.test(id)) {
    throw new HttpError(400, 'invalid_input', 'before is not a valid cursor.');
  }
  return { at, id };
}

export function createApiHandler(options: ApiOptions): ApiHandler {
  const transport: TransportOptions = { trustedProxies: options.trustedProxies ?? 0, publicOrigin: options.publicOrigin };
  const { auth, executor, unitOfWork } = options;
  const roles = roleScopes(options.registry);
  const catalogs = new Map<string, Catalog>();
  const log = options.log ?? (() => undefined);
  const commandBodyLimit = base64Length(options.maxFileBytes) + COMMAND_EXTRA_BYTES;

  /** The scopes of a role for a person: without the agent scopes when the membership does not allow agents. */
  const scopesFor = (role: MembershipRole, agentsAllowed: boolean): ReadonlySet<string> => {
    const own = roles.scopes.get(role) ?? new Set<string>();
    return agentsAllowed ? own : new Set([...own].filter((scope) => !AGENT_SCOPES.has(scope)));
  };

  const catalogFor = (role: MembershipRole, scopes: ReadonlySet<string>): Catalog => {
    const key = `${role}:${scopes.has('agents:read')}`;
    let catalog = catalogs.get(key);
    if (catalog === undefined) {
      catalog = buildCatalog(options.registry, scopes);
      catalogs.set(key, catalog);
    }
    return catalog;
  };

  function internalError(res: ServerResponse, label: string, error: unknown): void {
    const ref = newErrorRef();
    const failure = error instanceof Error ? error : new Error(String(error));
    // The one place with detail: the operator's log. The caller gets the reference only.
    if (options.onCommandError !== undefined) options.onCommandError({ command: label, ref, error: failure });
    else log(`[error] ref ${ref} ${label}: ${failure.name}: ${failure.message}`);
    sendJson(res, 500, {
      error: { reason: 'internal_error', ref, message: `The request failed unexpectedly (ref ${ref}). Nothing was changed. Tell the operator the reference.` },
    });
  }

  async function authenticate(req: IncomingMessage): Promise<Signed> {
    const token = sessionTokenOf(req.headers.cookie);
    const context = token === undefined ? undefined : await auth.resolve(token);
    if (context === undefined) throw new HttpError(401, 'unauthenticated', 'Sign in first.');
    if (context.organization === undefined) throw new HttpError(403, 'no_organization', 'This account belongs to no organization.');
    const role = context.organization.role;
    const agentsAllowed = context.organization.agentsAllowed;
    return { ...context, role, agentsAllowed, scopes: scopesFor(role, agentsAllowed) };
  }

  const commandContext = (signed: Signed): CommandContext => {
    const actor: Actor = { type: 'user', id: signed.userId, scopes: signed.scopes };
    return { actor, channel: 'ui', organizationId: (signed.organization as { organizationId: string }).organizationId, now: auth.now() };
  };

  const sessionView = (signed: Signed): unknown => ({
    user: { id: signed.userId, email: signed.email, displayName: signed.displayName },
    organization: organizationView(signed.organization as NonNullable<Signed['organization']>),
    organizations: signed.memberships.map(organizationView),
    scopes: [...signed.scopes].sort(),
    session: {
      id: signed.sessionId,
      expiresAt: signed.expiresAt.toISOString(),
      idleTimeoutSeconds: signed.idleSeconds,
      remembered: signed.remembered,
    },
    rememberDays: signed.rememberDays,
    rememberMaxDays: signed.rememberMaxDays,
    commandsVersion: catalogFor(signed.role, signed.scopes).version,
  });

  /** A remembered session gets a cookie that outlives the browser; any other ends with the browser (no `Max-Age`). */
  const setSessionCookie = (res: ServerResponse, token: string, secure: boolean, rememberedSeconds: number | undefined): void => {
    res.setHeader('Set-Cookie', sessionCookie(token, { secure, ...(rememberedSeconds !== undefined && { maxAgeSeconds: rememberedSeconds }) }));
  };

  // --- routes --------------------------------------------------------------------------------------

  const routes: Array<{ method: string; pattern: RegExp; handler: Handler }> = [];
  const route = (method: string, pattern: string, handler: Handler): void => {
    routes.push({ method, pattern: new RegExp(`^${pattern}$`, 'u'), handler });
  };

  route('GET', '/api/health', async (_req, res) => sendJson(res, 200, { status: 'ok' }));

  // Setup ----------------------------------------------------------------------------------------
  // A restore from a backup into this fresh installation (ADR-0034, amendment of 2026-12-20): 'none' without a backup folder or once setup is complete,
  // 'starting' while the backup worker has no fresh heartbeat, else 'available'.
  route('GET', '/api/setup', async (_req, res) => {
    const stage = await auth.setupStage();
    const restore = stage === 'complete' || options.backupArchives === undefined ? 'none' : await options.backupArchives.setupRestoreState();
    sendJson(res, 200, { needed: stage !== 'complete', stage, restore }, { 'Cache-Control': 'no-store' });
  });
  // While a restore job runs, nobody may start or confirm a setup: the restore replaces the database under it.
  const assertNoRestoreRunning = async (): Promise<void> => {
    if (options.backupArchives !== undefined && (await options.backupArchives.restoreInProgress())) {
      throw new HttpError(409, 'backup_busy', 'A backup or restore is already running.');
    }
  };
  route('POST', '/api/setup', async (req, res, info) => {
    const body = await readJson(req, SMALL_BODY_LIMIT);
    const setupToken = stringField(body, 'setupToken');
    await auth.checkSetupToken(setupToken, info.address);
    await assertNoRestoreRunning();
    const created = await auth.setup({
      setupToken,
      email: stringField(body, 'email', 320),
      displayName: stringField(body, 'displayName', 200),
      password: stringField(body, 'password', 1024),
      organizationName: stringField(body, 'organizationName', 200),
      country: stringField(body, 'country', 2),
      address: info.address,
    });
    sendJson(res, 201, { totp: created.totp, baseCurrency: created.baseCurrency, next: 'POST /api/setup/confirm' });
  });
  route('POST', '/api/setup/confirm', async (req, res, info) => {
    const body = await readJson(req, SMALL_BODY_LIMIT);
    const setupToken = stringField(body, 'setupToken');
    await auth.checkSetupToken(setupToken, info.address);
    await assertNoRestoreRunning();
    const done = await auth.confirmSetup({
      setupToken,
      code: stringField(body, 'code', 64),
      address: info.address,
    });
    sendJson(res, 200, { recoveryCodes: done.recoveryCodes, next: 'POST /api/auth/sign-in' });
  });

  // The routes of a restore during setup: the setup token is the only credential, checked first (throttled like a sign-in) and again by the worker's own
  // look at the live database. The service answers 409 `backup_service_unavailable` where no backup folder is configured.
  const setupRestore = (): BackupArchiveService => {
    if (options.backupArchives === undefined) throw new HttpError(409, 'backup_service_unavailable', 'The backup service is not running.');
    return options.backupArchives;
  };
  route('POST', '/api/setup/restore/archives', async (req, res, info) => {
    const body = await readJson(req, SMALL_BODY_LIMIT);
    await auth.checkSetupToken(stringField(body, 'setupToken'), info.address);
    sendJson(res, 200, { archives: await setupRestore().setupArchives() }, { 'Cache-Control': 'no-store' });
  });
  route('POST', '/api/setup/restore/upload', async (req, res, info) => {
    // The token comes before the body is read; a refusal leaves the body unread and closes the connection.
    try {
      await auth.checkSetupToken(firstHeader(req.headers['x-marie-setup-token']) ?? '', info.address);
    } catch (error) {
      if (error instanceof HttpError) throw new HttpError(error.status, error.reason, error.message, { ...(error.code !== undefined && { code: error.code }), headers: { ...error.headers, Connection: 'close' }, extra: error.extra });
      throw error;
    }
    const declared = req.headers['content-length'] === undefined ? undefined : Number(req.headers['content-length']);
    const archive = await setupRestore().setupUpload(req, declared !== undefined && Number.isFinite(declared) ? declared : undefined);
    sendJson(res, 201, { archive }, { 'Cache-Control': 'no-store' });
  });
  route('POST', '/api/setup/restore', async (req, res, info) => {
    const body = await readJson(req, SMALL_BODY_LIMIT);
    await auth.checkSetupToken(stringField(body, 'setupToken'), info.address);
    const job = await setupRestore().setupRestoreStart({
      archiveName: stringField(body, 'archiveName', 200),
      backupKey: stringField(body, 'backupKey', 200),
      secretKey: stringField(body, 'secretKey', 200),
    });
    sendJson(res, 202, { job }, { 'Cache-Control': 'no-store' });
  });

  // Sign-in --------------------------------------------------------------------------------------
  route('POST', '/api/auth/sign-in', async (req, res, info) => {
    const body = await readJson(req, SMALL_BODY_LIMIT);
    const result = await auth.signIn({
      email: stringField(body, 'email', 320),
      password: stringField(body, 'password', 1024),
      address: info.address,
    });
    sendJson(res, 200, { status: 'second_factor_required', pendingToken: result.pendingToken, expiresInSeconds: result.expiresInSeconds, methods: ['totp', 'recovery_code'] });
  });
  route('POST', '/api/auth/second-factor', async (req, res, info) => {
    const body = await readJson(req, SMALL_BODY_LIMIT);
    const { token, context, lifetimeSeconds } = await auth.secondFactor({
      pendingToken: stringField(body, 'pendingToken', 200),
      code: stringField(body, 'code', 64),
      address: info.address,
      userAgent: req.headers['user-agent'] ?? null,
      remember: optionalBoolean(body, 'remember') ?? false,
    });
    setSessionCookie(res, token, info.secure, context.remembered ? lifetimeSeconds : undefined);
    const organization = context.organization as NonNullable<typeof context.organization>;
    const signed: Signed = { ...context, role: organization.role, agentsAllowed: organization.agentsAllowed, scopes: scopesFor(organization.role, organization.agentsAllowed) };
    sendJson(res, 200, sessionView(signed));
  });
  route('POST', '/api/auth/sign-out', async (req, res, info) => {
    const token = sessionTokenOf(req.headers.cookie);
    const context = token === undefined ? undefined : await auth.resolve(token);
    if (context !== undefined) await auth.signOut(context);
    // Always clears the cookie and always answers 204, signed in or not.
    res.writeHead(204, { 'Set-Cookie': clearedSessionCookie({ secure: info.secure }) });
    res.end();
  });
  route('GET', '/api/auth/session', async (req, res) => sendJson(res, 200, sessionView(await authenticate(req))));
  route('POST', '/api/auth/organization', async (req, res) => {
    const signed = await authenticate(req);
    const body = await readJson(req, SMALL_BODY_LIMIT);
    await auth.switchOrganization(signed, stringField(body, 'organizationId', 64));
    sendJson(res, 200, sessionView(await authenticate(req)));
  });
  route('GET', '/api/auth/sessions', async (req, res) => {
    sendJson(res, 200, { sessions: await auth.listSessions(await authenticate(req)) });
  });
  route('DELETE', '/api/auth/sessions', async (req, res) => {
    sendJson(res, 200, { ended: await auth.endOtherSessions(await authenticate(req)) });
  });
  route('DELETE', '/api/auth/sessions/([0-9a-f-]{36})', async (req, res, info) => {
    const signed = await authenticate(req);
    const sessionId = info.segments[4] as string;
    await auth.endSession(signed, sessionId);
    if (sessionId === signed.sessionId) res.setHeader('Set-Cookie', clearedSessionCookie({ secure: info.secure }));
    sendJson(res, 200, { ended: 1 });
  });
  route('PUT', '/api/auth/remember-days', async (req, res) => {
    const signed = await authenticate(req);
    const body = await readJson(req, SMALL_BODY_LIMIT);
    const days = body['days'];
    if (typeof days !== 'number') throw new HttpError(400, 'invalid_input', '"days" must be a whole number.');
    sendJson(res, 200, await auth.setRememberDays(signed, days));
  });
  // Themes of the signed-in person (ADR-0061): routes, not commands. Nothing here belongs to an organization or reaches an agent.
  const THEME_REF = '([^/]{1,80})';
  route('GET', '/api/me/themes', async (req, res) => {
    const signed = await authenticate(req);
    sendJson(res, 200, await themeList(auth.store, signed.userId), { 'Cache-Control': 'private, no-store' });
  });
  route('POST', '/api/me/themes', async (req, res) => {
    const signed = await authenticate(req);
    sendJson(res, 201, await themeCreate(auth.store, signed.userId, await readJson(req, SMALL_BODY_LIMIT)));
  });
  route('PUT', '/api/me/theme-choice', async (req, res) => {
    const signed = await authenticate(req);
    sendJson(res, 200, await themeChoiceSet(auth.store, signed.userId, await readJson(req, SMALL_BODY_LIMIT)));
  });
  route('PATCH', `/api/me/themes/${THEME_REF}`, async (req, res, info) => {
    const signed = await authenticate(req);
    sendJson(res, 200, await themeRename(auth.store, signed.userId, themeRefOf(info.segments[4] as string), await readJson(req, SMALL_BODY_LIMIT)));
  });
  route('DELETE', `/api/me/themes/${THEME_REF}`, async (req, res, info) => {
    const signed = await authenticate(req);
    sendJson(res, 200, await themeDelete(auth.store, signed.userId, themeRefOf(info.segments[4] as string)));
  });
  route('GET', `/api/me/themes/${THEME_REF}/export`, async (req, res, info) => {
    const signed = await authenticate(req);
    const view = await themeView(auth.store, signed.userId, themeRefOf(info.segments[4] as string));
    const bytes = Buffer.from(`${JSON.stringify(view.file, null, 2)}\n`, 'utf8');
    res.writeHead(200, {
      'Content-Type': 'application/json; charset=utf-8',
      'Content-Length': bytes.length,
      'Content-Disposition': contentDisposition('attachment', themeFileName(view.name)),
      'X-Content-Type-Options': 'nosniff',
      'Cache-Control': 'private, no-store',
    });
    res.end(bytes);
  });

  route('POST', '/api/auth/password', async (req, res, info) => {
    const signed = await authenticate(req);
    const body = await readJson(req, SMALL_BODY_LIMIT);
    const result = await auth.changePassword(signed, {
      currentPassword: stringField(body, 'currentPassword', 1024),
      newPassword: stringField(body, 'newPassword', 1024),
      code: stringField(body, 'code', 64),
      address: info.address,
    });
    sendJson(res, 200, result);
  });
  route('POST', '/api/auth/totp/begin', async (req, res, info) => {
    const signed = await authenticate(req);
    const body = await readJson(req, SMALL_BODY_LIMIT);
    sendJson(res, 200, await auth.beginTotpEnrolment(signed, {
      currentPassword: stringField(body, 'currentPassword', 1024),
      code: stringField(body, 'code', 64),
      address: info.address,
    }));
  });
  route('POST', '/api/auth/totp/confirm', async (req, res, info) => {
    const signed = await authenticate(req);
    const body = await readJson(req, SMALL_BODY_LIMIT);
    sendJson(res, 200, await auth.confirmTotpEnrolment(signed, { code: stringField(body, 'code', 64), address: info.address }));
  });
  route('POST', '/api/auth/recovery-codes', async (req, res, info) => {
    const signed = await authenticate(req);
    const body = await readJson(req, SMALL_BODY_LIMIT);
    sendJson(res, 200, await auth.regenerateRecoveryCodes(signed, {
      currentPassword: stringField(body, 'currentPassword', 1024),
      code: stringField(body, 'code', 64),
      address: info.address,
    }));
  });

  // Invitations (ADR-0048): the token names the invitation; no session is needed to look at it or to accept as a new person.
  const TOKEN = '([A-Za-z0-9_-]{1,200})';
  route('GET', `/api/invitations/${TOKEN}`, async (_req, res, info) => {
    sendJson(res, 200, await auth.invitationView({ token: info.segments[3] as string, address: info.address }), { 'Cache-Control': 'no-store' });
  });
  route('POST', `/api/invitations/${TOKEN}/accept`, async (req, res, info) => {
    const token = info.segments[3] as string;
    const body = await readJson(req, SMALL_BODY_LIMIT);
    const password = body['password'];
    if (typeof password === 'string' && password.length > 1024) throw new HttpError(400, 'invalid_input', 'The password is too long.');
    if (typeof password === 'string' && password !== '') {
      // A new person: the password starts the second-factor enrolment.
      const begun = await auth.invitationBegin({ token, password, address: info.address });
      sendJson(res, 201, begun, { 'Cache-Control': 'no-store' });
      return;
    }
    // A person who can sign in: their session decides who accepts.
    const cookie = sessionTokenOf(req.headers.cookie);
    const context = cookie === undefined ? undefined : await auth.resolve(cookie);
    if (context === undefined) throw new HttpError(401, 'unauthenticated', 'Sign in first, or choose a password if you have no sign-in yet.');
    const accepted = await auth.invitationAcceptExisting(context, { token, address: info.address });
    sendJson(res, 200, accepted, { 'Cache-Control': 'no-store' });
  });
  route('POST', `/api/invitations/${TOKEN}/confirm`, async (req, res, info) => {
    const body = await readJson(req, SMALL_BODY_LIMIT);
    const done = await auth.invitationConfirm({ token: info.segments[3] as string, code: stringField(body, 'code', 64), address: info.address });
    sendJson(res, 200, { recoveryCodes: done.recoveryCodes, organizationName: done.organizationName, next: 'POST /api/auth/sign-in' }, { 'Cache-Control': 'no-store' });
  });

  // The backup key of the installation (ADR-0034): people only, by their session; an agent's token reaches neither route.
  const backupKeys = (): BackupKeyService => {
    if (options.backupKeys === undefined) throw new HttpError(404, 'not_found', 'No such endpoint.');
    return options.backupKeys;
  };
  route('GET', '/api/installation/backup', async (req, res) => {
    const signed = await authenticate(req);
    const status = await backupKeys().status(signed);
    const server = options.backupArchives === undefined ? null : await options.backupArchives.serverView(status.isInstallationOwner);
    const lastRestore = options.backupArchives === undefined || !status.isInstallationOwner ? null : await options.backupArchives.lastRestore();
    sendJson(res, 200, { ...status, server, lastRestore }, { 'Cache-Control': 'no-store' });
  });
  const backupArchives = (): BackupArchiveService => {
    if (options.backupArchives === undefined) throw new HttpError(409, 'backup_service_unavailable', 'The backup service is not running.');
    return options.backupArchives;
  };
  const ARCHIVE_REF = '([^/]{1,200})';
  const archiveNameOf = (raw: string): string => {
    try {
      return decodeURIComponent(raw);
    } catch {
      return '';
    }
  };
  route('POST', '/api/installation/backups', async (req, res) => {
    const signed = await authenticate(req);
    const body = await readJson(req, SMALL_BODY_LIMIT);
    // `includeImport`: also the exports of the old system (the import folder). Absent: no, so a client that does not know it behaves as before.
    const includeImport = optionalBoolean(body, 'includeImport') ?? false;
    sendJson(res, 202, { job: await backupArchives().start(signed, { includeImport }) }, { 'Cache-Control': 'no-store' });
  });
  // The archive of a person's own computer, as the raw body (the name of their file is informational, in a percent-encoded header).
  route('POST', '/api/installation/backups/upload', async (req, res) => {
    const signed = await authenticate(req);
    const declared = req.headers['content-length'] === undefined ? undefined : Number(req.headers['content-length']);
    const rawName = firstHeader(req.headers['x-marie-file-name']);
    let fileName: string | undefined;
    try {
      fileName = rawName === undefined ? undefined : decodeURIComponent(rawName);
    } catch {
      fileName = undefined;
    }
    const archive = await backupArchives().upload(signed, req, declared !== undefined && Number.isFinite(declared) ? declared : undefined, fileName);
    sendJson(res, 201, { archive }, { 'Cache-Control': 'no-store' });
  });
  route('POST', '/api/installation/restore', async (req, res, info) => {
    const signed = await authenticate(req);
    const body = await readJson(req, SMALL_BODY_LIMIT);
    const job = await backupArchives().restoreStart(signed, {
      archiveName: stringField(body, 'archiveName', 200),
      currentPassword: stringField(body, 'currentPassword', 1024),
      code: stringField(body, 'code', 64),
      address: info.address,
    });
    sendJson(res, 202, { job }, { 'Cache-Control': 'no-store' });
  });
  // The state of a restore needs no session and no database: it is read from the volume by the id nobody can guess, and it has to answer while
  // the installation is being replaced and nobody can sign in.
  route('GET', '/api/installation/restore/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})', async (_req, res, info) => {
    if (options.backupArchives === undefined) throw new HttpError(404, 'not_found', 'No such endpoint.');
    sendJson(res, 200, { job: await options.backupArchives.restoreJob(info.segments[4] as string) }, { 'Cache-Control': 'no-store' });
  });
  route('GET', `/api/installation/backups/${ARCHIVE_REF}`, async (req, res, info) => {
    const signed = await authenticate(req);
    const name = archiveNameOf(info.segments[4] as string);
    const { handle, sizeBytes } = await backupArchives().openDownload(signed, name);
    try {
      res.writeHead(200, {
        'Content-Type': 'application/octet-stream',
        'Content-Length': sizeBytes,
        'Content-Disposition': contentDisposition('attachment', name),
        'X-Content-Type-Options': 'nosniff',
        'Cache-Control': 'no-store',
      });
      await pipeline(handle.createReadStream({ autoClose: false }), res);
    } catch {
      // The client went away or the read failed after the first byte: the connection is all that is left to end.
      res.destroy();
    } finally {
      await handle.close().catch(() => undefined);
    }
  });
  route('DELETE', `/api/installation/backups/${ARCHIVE_REF}`, async (req, res, info) => {
    const signed = await authenticate(req);
    await backupArchives().delete(signed, archiveNameOf(info.segments[4] as string));
    res.writeHead(204, { 'Cache-Control': 'no-store' });
    res.end();
  });
  // What the data and the backups take, and what is free: the installation owner only.
  route('GET', '/api/installation/storage', async (req, res) => {
    const signed = await authenticate(req);
    if (options.storage === undefined) throw new HttpError(404, 'not_found', 'No such endpoint.');
    sendJson(res, 200, await options.storage.view(signed), { 'Cache-Control': 'no-store' });
  });
  // The settings of the backups (ADR-0034): the installation owner only. `nightlyIncludeImport` (strictly a boolean), `keepDays` (a whole number of days, 0 = never) or both.
  route('PUT', '/api/installation/backup-settings', async (req, res) => {
    const signed = await authenticate(req);
    const body = await readJson(req, SMALL_BODY_LIMIT);
    const nightlyIncludeImport = optionalBoolean(body, 'nightlyIncludeImport');
    const keepDays = (body as Record<string, unknown>)['keepDays'];
    if (keepDays !== undefined && (typeof keepDays !== 'number' || !Number.isInteger(keepDays) || keepDays < 0 || keepDays > KEEP_DAYS_MAX)) {
      throw new HttpError(400, 'invalid_input', `"keepDays" must be a whole number from 0 to ${KEEP_DAYS_MAX}.`);
    }
    if (nightlyIncludeImport === undefined && keepDays === undefined) throw new HttpError(400, 'invalid_input', '"nightlyIncludeImport" (true or false) or "keepDays" is required.');
    if (nightlyIncludeImport !== undefined) await backupKeys().setNightlyIncludeImport(signed, nightlyIncludeImport);
    if (keepDays !== undefined) await backupKeys().setKeepDays(signed, keepDays);
    sendJson(res, 200, { ...(nightlyIncludeImport !== undefined && { nightlyIncludeImport }), ...(keepDays !== undefined && { keepDays }) }, { 'Cache-Control': 'no-store' });
  });
  // Updates from the web app (ADR-0064): the installation owner only, by their session; an agent's token reaches none of these routes.
  const updates = (): UpdateService => {
    if (options.updates === undefined) throw new HttpError(404, 'not_found', 'No such endpoint.');
    return options.updates;
  };
  route('GET', '/api/installation/update', async (req, res) => {
    const signed = await authenticate(req);
    sendJson(res, 200, await updates().view(signed), { 'Cache-Control': 'no-store' });
  });
  route('PUT', '/api/installation/update-settings', async (req, res) => {
    const signed = await authenticate(req);
    const body = await readJson(req, SMALL_BODY_LIMIT);
    const value = optionalBoolean(body, 'checkEnabled');
    if (value === undefined) throw new HttpError(400, 'invalid_input', '"checkEnabled" must be true or false.');
    await updates().setCheckEnabled(signed, value);
    sendJson(res, 200, { checkEnabled: value }, { 'Cache-Control': 'no-store' });
  });
  route('POST', '/api/installation/update/check', async (req, res) => {
    const signed = await authenticate(req);
    sendJson(res, 200, await updates().check(signed), { 'Cache-Control': 'no-store' });
  });
  route('POST', '/api/installation/update', async (req, res, info) => {
    const signed = await authenticate(req);
    const body = await readJson(req, SMALL_BODY_LIMIT);
    const request = await updates().start(signed, {
      tag: stringField(body, 'tag', 40),
      allowUncomparable: optionalBoolean(body, 'allowUncomparable') ?? false,
      currentPassword: stringField(body, 'password', 1024),
      code: stringField(body, 'code', 64),
      address: info.address,
    });
    sendJson(res, 202, { request }, { 'Cache-Control': 'no-store' });
  });
  route('POST', '/api/installation/backup-key', async (req, res, info) => {
    const signed = await authenticate(req);
    const body = await readJson(req, SMALL_BODY_LIMIT);
    const sheet = await backupKeys().create(signed, {
      currentPassword: stringField(body, 'currentPassword', 1024),
      code: stringField(body, 'code', 64),
      address: info.address,
      origin: [...allowedOriginsOf(req, transport)][0] ?? null,
    });
    sendJson(res, 200, sheet, { 'Cache-Control': 'no-store' });
  });

  // Commands -------------------------------------------------------------------------------------
  route('GET', '/api/commands', async (req, res) => {
    const signed = await authenticate(req);
    const catalog = catalogFor(signed.role, signed.scopes);
    const etag = `"${catalog.version}"`;
    // Cache-Control: no-store is on every response; the ETag still lets a client skip the transfer when it asks.
    if (req.headers['if-none-match'] === etag) {
      res.writeHead(304, { ETag: etag });
      res.end();
      return;
    }
    sendJson(res, 200, catalog, { ETag: etag });
  });
  route('POST', '/api/commands/([a-z][a-z0-9_]*(?:\\.[a-z][a-z0-9_]*)+)', async (req, res, info) => {
    const signed = await authenticate(req);
    const name = info.segments[3] as string;
    const input = await readJson(req, commandBodyLimit);
    let result;
    try {
      // The address of the person's request goes to the bank with a fetch or a new connection (ADR-0077, section 5); IPv4 only, never stored or logged.
      result = await executor.execute(name, input, { ...commandContext(signed), ...(isIP(info.address) === 4 && { personAddress: info.address }) });
    } catch (error) {
      return internalError(res, name, error);
    }
    const mapped = toHttpResult(result);
    sendJson(res, mapped.status, mapped.body, mapped.headers);
  });

  // Pending actions (agents' commands waiting for a human) -----------------------------------------
  // Approvals and the agent connection belong to a person who may have agents (ADR-0048): an advisor with the switch on uses them like a member.
  const humanOnly = (signed: Signed): void => {
    if (!signed.agentsAllowed) throw new HttpError(403, 'forbidden', 'You are not allowed to do this.');
  };
  interface PendingRequest {
    readonly status: unknown;
    readonly limit: number;
    readonly before: string | null;
    readonly search?: ApprovalSearch;
  }
  const pendingPage = async (signed: Signed, { status, limit, before, search }: PendingRequest) => {
    if (status !== 'pending' && status !== 'approved' && status !== 'rejected' && status !== 'decided') {
      throw new HttpError(400, 'invalid_input', 'status must be pending, approved, rejected or decided.');
    }
    if (!Number.isInteger(limit) || limit < 1 || limit > 200) throw new HttpError(400, 'invalid_input', 'limit must be a whole number from 1 to 200.');
    const context = commandContext(signed);
    const cursor = before === null ? undefined : parseHistoryCursor(before);
    const own: readonly (PendingAction & { readonly discardsDraft?: boolean })[] = await unitOfWork.run(context, async (scope) => {
      const read = async (): Promise<readonly PendingAction[]> => {
        if (status === 'pending') return withAgentDrafts(scope, context, await scope.pending.list(context.organizationId, { status }));
        if (status !== 'decided') return scope.pending.list(context.organizationId, { status });
        return [...(await scope.pending.list(context.organizationId, { status: 'approved' })), ...(await scope.pending.list(context.organizationId, { status: 'rejected' }))];
      };
      // Only the actions of agents that act for this user: they are the only ones this user may decide.
      const mine = (await read()).filter((action) => action.requestedBy.onBehalfOfUserId === signed.userId);
      return search === undefined ? mine : searchApprovals(scope, context, mine, search);
    });
    // Decided actions: newest decision first, paged by a stable (time, id) cursor. Pending ones: oldest first.
    const decidedKey = (action: PendingAction): string => action.decidedAt ?? action.requestedAt;
    const ordered = status === 'pending' ? own : [...own].sort((a, b) => (decidedKey(a) === decidedKey(b) ? (a.id < b.id ? 1 : -1) : decidedKey(a) < decidedKey(b) ? 1 : -1));
    const afterCursor =
      cursor === undefined ? ordered : ordered.filter((action) => decidedKey(action) < cursor.at || (decidedKey(action) === cursor.at && action.id < cursor.id));
    const page = status === 'pending' ? afterCursor : afterCursor.slice(0, limit);
    const last = page[page.length - 1];
    return {
      pendingActions: page.map((action) => ({
        id: action.id,
        command: action.command,
        input: action.input,
        preview: action.preview ?? null,
        reason: action.reason ?? null,
        declineNote: action.declineNote ?? null,
        status: action.status,
        requestedAt: action.requestedAt,
        decidedAt: action.decidedAt ?? null,
        decidedByUserId: action.decidedByUserId ?? null,
        channel: action.channel,
        requestedBy: {
          type: action.requestedBy.type,
          id: action.requestedBy.id,
          grantId: action.requestedBy.grantId ?? null,
          program: action.requestedBy.program ?? null,
          model: action.requestedBy.model ?? null,
        },
        origin: action.origin ?? 'request',
        discardsDraft: action.discardsDraft ?? false,
      })),
      nextBefore: status !== 'pending' && last !== undefined && afterCursor.length > page.length ? `${decidedKey(last)}|${last.id}` : null,
    };
  };
  route('GET', '/api/pending-actions', async (req, res) => {
    const signed = await authenticate(req);
    humanOnly(signed);
    const params = new URL(req.url ?? '/', 'http://x').searchParams;
    const limit = params.get('limit');
    sendJson(res, 200, await pendingPage(signed, { status: params.get('status') ?? 'pending', limit: limit === null ? 50 : Number(limit), before: params.get('before') }));
  });
  // Reads only. A POST because the titles of the commands come along: the words a person reads are in the web app.
  route('POST', '/api/pending-actions/search', async (req, res) => {
    const signed = await authenticate(req);
    humanOnly(signed);
    const body = await readJson(req, SMALL_BODY_LIMIT);
    const titles = body['titles'] ?? {};
    if (typeof titles !== 'object' || titles === null || Array.isArray(titles) || !Object.values(titles).every((title) => typeof title === 'string')) {
      throw new HttpError(400, 'invalid_input', '"titles" must be an object of strings.');
    }
    const limit = body['limit'] ?? 50;
    const before = body['before'] === undefined ? null : stringField(body, 'before', 100);
    sendJson(res, 200, await pendingPage(signed, { status: body['status'], limit: typeof limit === 'number' ? limit : Number.NaN, before, search: { text: stringField(body, 'text', 200), titles: titles as Record<string, string> } }));
  });
  route('GET', '/api/agent-connection', async (req, res) => {
    const signed = await authenticate(req);
    humanOnly(signed);
    const connection = options.agentConnection?.();
    if (connection === undefined) throw new HttpError(404, 'not_found', 'Agent access is not available.');
    sendJson(res, 200, connection);
  });
  route('POST', '/api/pending-actions/([0-9a-f-]{36})/(approve|decline)', async (req, res, info) => {
    const signed = await authenticate(req);
    humanOnly(signed);
    const body = await readJson(req, SMALL_BODY_LIMIT);
    const id = info.segments[3] as string;
    const verb = info.segments[4];
    // The note belongs to a decline; an approval ignores it. The executor trims and bounds it.
    const note = verb === 'decline' ? body['note'] : undefined;
    if (note !== undefined && typeof note !== 'string') throw new HttpError(400, 'invalid_input', '"note" must be a string.');
    const context = commandContext(signed);
    let result;
    try {
      result = verb === 'approve' ? await executor.approve(id, context) : await executor.decline(id, context, note === undefined ? {} : { note });
    } catch (error) {
      return internalError(res, `pending-actions.${verb}`, error);
    }
    const mapped = toHttpResult(result);
    sendJson(res, mapped.status, mapped.body, mapped.headers);
  });

  // A draft of an agent for which no posting was asked (ADR-0074); the id is the entry's.
  route('POST', '/api/agent-drafts/([0-9a-f-]{36})/(approve|decline)', async (req, res, info) => {
    const signed = await authenticate(req);
    humanOnly(signed);
    const body = await readJson(req, SMALL_BODY_LIMIT);
    const verb = info.segments[4] as 'approve' | 'decline';
    const note = verb === 'decline' ? body['note'] : undefined;
    if (note !== undefined && typeof note !== 'string') throw new HttpError(400, 'invalid_input', '"note" must be a string.');
    let result;
    try {
      result = await decideAgentDraft(executor, info.segments[3] as string, verb, commandContext(signed), note);
    } catch (error) {
      return internalError(res, `agent-drafts.${verb}`, error);
    }
    const mapped = toHttpResult(result);
    sendJson(res, mapped.status, mapped.body, mapped.headers);
  });

  // Bytes ----------------------------------------------------------------------------------------
  // Files of an agent (ADR-0073): the key of receipt.request_upload is the only credential, no session.
  route('PUT', '/api/agent-uploads/([1-9][0-9]?)', async (req, res, info) => {
    await handleAgentUpload(
      { db: options.db, executor, agentGrants: options.agentGrants, maxFileBytes: options.maxFileBytes, timeoutMs: options.agentUploadTimeoutMs, now: () => auth.now(), log },
      req,
      res,
      Number(info.segments[3]),
    );
  });
  // The other way (slice 3): the key of file.request_download hands out each of its files once.
  route('GET', '/api/agent-downloads/([1-9][0-9]?)', async (req, res, info) => {
    await handleAgentDownload({ db: options.db, executor, agentGrants: options.agentGrants, now: () => auth.now() }, req, res, Number(info.segments[3]));
  });
  route('POST', '/api/files/receipts', async (req, res, info) => {
    const signed = await authenticate(req);
    if (!signed.scopes.has('receipts:write')) throw new HttpError(403, 'forbidden', 'You are not allowed to do this.');
    const type = (req.headers['content-type'] ?? '').split(';')[0]?.trim().toLowerCase() ?? '';
    if (type === 'multipart/form-data' || type === 'application/x-www-form-urlencoded' || type === 'text/plain' || type === 'application/json') {
      throw new HttpError(415, 'unsupported_media_type', 'Send the file itself as the request body (not a form, not JSON), with its name in X-Marie-File-Name.');
    }
    let fileName: string;
    try {
      fileName = decodeURIComponent(String(req.headers['x-marie-file-name'] ?? 'upload'));
    } catch {
      throw new HttpError(400, 'invalid_input', 'X-Marie-File-Name must be percent-encoded UTF-8.');
    }
    if (fileName.length === 0 || fileName.length > 1000) throw new HttpError(400, 'invalid_input', 'X-Marie-File-Name must have 1 to 1000 characters.');
    const kind = info.url.searchParams.get('kind');
    if (kind !== null && !(RECEIPT_KINDS as readonly string[]).includes(kind)) {
      throw new HttpError(400, 'invalid_input', `Invalid receipt kind: ${kind}.`);
    }
    const direction = info.url.searchParams.get('direction');
    if (direction !== null && !(RECEIPT_DIRECTIONS as readonly string[]).includes(direction)) {
      throw new HttpError(400, 'invalid_input', `Invalid receipt direction: ${direction}.`);
    }
    // `read=later`: no model starts by itself, the page asks the person first and then calls receipt.extract.
    const read = info.url.searchParams.get('read');
    if (read !== null && read !== 'later' && read !== 'pages') throw new HttpError(400, 'invalid_input', `Invalid value of read: ${read}.`);
    // What the person says the document is: a header, never the query string (the address is logged). Percent-encoded UTF-8, at most 200 characters.
    let extractionHint = '';
    try {
      extractionHint = decodeURIComponent(String(req.headers['x-marie-extraction-hint'] ?? '')).trim();
    } catch {
      throw new HttpError(400, 'invalid_input', 'X-Marie-Extraction-Hint must be percent-encoded UTF-8.');
    }
    if (extractionHint.length > 200) throw new HttpError(400, 'invalid_input', 'X-Marie-Extraction-Hint must have at most 200 characters.');
    // The limit is enforced while the body streams in; a larger Content-Length is refused before reading anything.
    const bytes = await readBody(req, options.maxFileBytes);
    if (bytes.length === 0) throw new HttpError(400, 'empty_file', 'The file is empty.');
    const input: Record<string, unknown> = { fileName, contentBase64: bytes.toString('base64'), source: 'upload' };
    if (extractionHint !== '') input['extractionHint'] = extractionHint;
    if (read === 'later') input['readLater'] = true;
    // `read=pages`: further pages follow (receipt.attach_file); nothing is read before receipt.extract.
    if (read === 'pages') input['morePages'] = true;
    if (kind !== null) input['kind'] = kind;
    if (direction !== null) input['direction'] = direction;
    let result;
    try {
      result = await executor.execute('receipt.capture', input, commandContext(signed));
    } catch (error) {
      return internalError(res, 'receipt.capture', error);
    }
    const mapped = toHttpResult(result);
    const created = result.status === 'executed' && (result.output as { created?: boolean }).created === true;
    sendJson(res, mapped.status === 200 && created ? 201 : mapped.status, mapped.body, mapped.headers);
  });
  route('POST', '/api/files/bank-statements', async (req, res, info) => {
    const signed = await authenticate(req);
    if (!signed.scopes.has('bank:write')) throw new HttpError(403, 'forbidden', 'You are not allowed to do this.');
    const type = (req.headers['content-type'] ?? '').split(';')[0]?.trim().toLowerCase() ?? '';
    if (type === 'multipart/form-data' || type === 'application/x-www-form-urlencoded' || type === 'text/plain' || type === 'application/json') {
      throw new HttpError(415, 'unsupported_media_type', 'Send the file itself as the request body (not a form, not JSON), with its name in X-Marie-File-Name.');
    }
    let fileName: string;
    try {
      fileName = decodeURIComponent(String(req.headers['x-marie-file-name'] ?? 'upload'));
    } catch {
      throw new HttpError(400, 'invalid_input', 'X-Marie-File-Name must be percent-encoded UTF-8.');
    }
    if (fileName.length === 0 || fileName.length > 1000) throw new HttpError(400, 'invalid_input', 'X-Marie-File-Name must have 1 to 1000 characters.');
    const bankAccountId = info.url.searchParams.get('bankAccountId');
    if (bankAccountId === null || !UUID.test(bankAccountId)) {
      throw new HttpError(400, 'invalid_input', 'Name the bank account in the query: ?bankAccountId=<uuid>');
    }
    // The limit is enforced while the body streams in; a larger Content-Length is refused before reading anything.
    const bytes = await readBody(req, options.maxFileBytes);
    if (bytes.length === 0) throw new HttpError(400, 'empty_file', 'The file is empty.');
    const input: Record<string, unknown> = { fileName, contentBase64: bytes.toString('base64'), bankAccountId };
    let result;
    try {
      result = await executor.execute('bank_statement.upload', input, commandContext(signed));
    } catch (error) {
      return internalError(res, 'bank_statement.upload', error);
    }
    const mapped = toHttpResult(result);
    const created = result.status === 'executed' && (result.output as { created?: boolean }).created === true;
    sendJson(res, mapped.status === 200 && created ? 201 : mapped.status, mapped.body, mapped.headers);
  });
  route('GET', '/api/files/([0-9a-f-]{36})', async (req, res, info) => {
    const signed = await authenticate(req);
    const fileId = info.segments[3] as string;
    if (!signed.scopes.has('files:read')) throw new HttpError(403, 'forbidden', 'You are not allowed to do this.');
    const context = commandContext(signed);
    // Without the parameter the bytes are for the application's own viewer (a `view`, shown inline). `?download=1` is an
    // explicit download by the person (`download`, an attachment); only that counts as the file leaving MARIE. The browser
    // can of course save a view by its own means: nothing can prevent that, and the distinction does not pretend to.
    const download = info.url.searchParams.get('download') === '1';
    let content;
    try {
      // Authorised, verified and logged in one transaction: no bytes leave without an entry in the file access log.
      content = await unitOfWork.run(context, (scope) => readFileStream({ ...context, tx: scope.tx }, fileId, { kind: download ? 'download' : 'view' }));
    } catch (error) {
      if (error instanceof FileError && error.code === 'file_not_found') throw new HttpError(404, 'file_not_found', 'No such file.');
      return internalError(res, 'GET /api/files', error instanceof FileError ? new Error(`${error.code}: ${error.message}`) : error);
    }
    // The type was decided from the bytes when the file came in; decide again from the head bytes, and serve anything
    // that no longer agrees as an opaque download.
    const sniffed = sniffMimeType(content.head);
    const type = sniffed !== undefined && sniffed === content.file.mimeType ? sniffed : 'application/octet-stream';
    const inline = !download && INLINE_TYPES.has(type);
    res.writeHead(200, {
      'Content-Type': type,
      'Content-Length': content.file.size,
      'Content-Disposition': contentDisposition(inline ? 'inline' : 'attachment', content.file.originalName),
      'X-Content-Type-Options': 'nosniff',
      // A file can never run script in this origin: no script, no network, a sandbox without any allowance.
      // It may be framed by the app itself (the document viewer), by nobody else.
      'Content-Security-Policy': "default-src 'none'; sandbox; frame-ancestors 'self'; base-uri 'none'",
      'X-Frame-Options': 'SAMEORIGIN',
      ETag: `"${content.file.sha256}"`,
      // Private data: never stored by a shared cache; the browser may keep it for this session only.
      'Cache-Control': 'private, no-store',
    });
    for await (const chunk of content.openStream()) {
      // A client that went away is not an error: stop quietly (leaving the loop closes the stream).
      if (!(await writeChunk(res, chunk))) return;
    }
    res.end();
  });

  /** Streams an archive; every stored document is read, hash-checked and logged (kind `export`) in a unit of work of its own. True when the last byte went out. */
  const sendArchive = async (res: ServerResponse, label: string, context: CommandContext, fileName: string, entries: readonly PlanEntry[]): Promise<boolean> => {
    res.writeHead(200, {
      'Content-Type': 'application/zip',
      'Content-Disposition': contentDisposition('attachment', fileName),
      'X-Content-Type-Options': 'nosniff',
      'Cache-Control': 'private, no-store',
    });
    const send = async (chunk: Uint8Array): Promise<void> => {
      if (!(await writeChunk(res, chunk))) throw new ClientGoneError();
    };
    try {
      const writer = new ZipStreamWriter(send, context.now);
      for (const entry of entries) {
        if (entry.kind === 'bytes') {
          await writer.addBytes(entry.path, entry.bytes, entry.compress);
          continue;
        }
        const content = await unitOfWork.run(context, (scope) => readFileStream({ ...context, tx: scope.tx }, entry.fileId, { kind: 'export' }));
        if (content.file.sha256 !== entry.sha256) throw new Error(`The file ${entry.path} changed while the package was made.`);
        await writer.addStream(entry.path, content.openStream());
      }
      await writer.finish();
      res.end();
      return true;
    } catch (error) {
      // The client went away: nothing to report, nobody to tell.
      if (error instanceof ClientGoneError) {
        res.destroy();
        return false;
      }
      // The headers are out: all that is left is to break the response, so that the client sees an incomplete download and not a short archive.
      const failure = error instanceof Error ? error : new Error(String(error));
      options.onCommandError?.({ command: label, ref: newErrorRef(), error: failure });
      if (options.onCommandError === undefined) log(`[error] ${label}: ${failure.name}: ${failure.message}`);
      res.destroy(failure);
      return false;
    }
  };

  // The handover package of a period (ADR-0048 section 7): one ZIP, streamed. The plan is made in one unit of work, the audit event is written before the
  // first byte leaves, and every document file is read, hash-checked and logged (kind `export`) in a unit of work of its own while it streams.
  route('GET', '/api/handover-package', async (req, res, info) => {
    const signed = await authenticate(req);
    if (!signed.scopes.has('handover:export')) throw new HttpError(403, 'forbidden', 'You are not allowed to do this.');
    const from = info.url.searchParams.get('from');
    const to = info.url.searchParams.get('to');
    if (from === null || to === null) throw new HttpError(400, 'invalid_input', 'Name the period in the query: ?from=YYYY-MM-DD&to=YYYY-MM-DD');
    try {
      checkRange(from, to);
    } catch (error) {
      if (error instanceof DomainError) throw new HttpError(400, error.code, error.message);
      throw error;
    }
    // The plan is held in memory until the last byte is sent, so only a few packages are made at once.
    const release = handoverSlots.tryAcquire();
    if (release === undefined) {
      const busy = handoverBusy();
      throw new HttpError(503, busy.code, busy.message, { headers: { 'Retry-After': '30' } });
    }
    try {
      const context = commandContext(signed);
      let plan;
      try {
        plan = await unitOfWork.run(context, (scope) => buildPlan({ ...context, tx: scope.tx }, { registry: options.registry, countries: options.countries, version: process.env['MARIE_VERSION'] }, { from, to }));
      } catch (error) {
        if (error instanceof DomainError) throw new HttpError(409, error.code, error.message);
        return internalError(res, 'GET /api/handover-package', error);
      }
      // The one audit event of the download, written here and not by a command (a command would be open to any caller with the scope). Same name and shape
      // as the event the command `handover.record_export` used to write, so the member activity list shows old and new events alike.
      try {
        await unitOfWork.run(context, async (scope) => {
          await scope.audit.append({
            organizationId: context.organizationId,
            occurredAt: context.now.toISOString(),
            actorType: context.actor.type,
            actorId: context.actor.id,
            channel: context.channel,
            command: 'handover.record_export',
            input: { from, to, counts: plan.counts, documents: plan.documents, files: plan.entries.length },
            output: { recorded: true },
          });
        });
      } catch (error) {
        return internalError(res, 'handover.record_export', error);
      }
      await sendArchive(res, 'GET /api/handover-package', context, `${plan.locale === 'de' ? 'uebergabepaket' : 'handover-package'}_${from}_${to}.zip`, plan.entries);
    } finally {
      release();
    }
  });

  // The booking file for the tax advisor's program (ADR-0080): made like the handover package, with the same places and the same log. That the file covers these
  // entries is remembered only once the last byte went out, so a download that broke off counts for nothing.
  route('GET', '/api/booking-file', async (req, res, info) => {
    const signed = await authenticate(req);
    if (!signed.scopes.has('handover:export')) throw new HttpError(403, 'forbidden', 'You are not allowed to do this.');
    const query = info.url.searchParams;
    const from = query.get('from');
    const to = query.get('to');
    const flag = (name: string): boolean => {
      const value = query.get(name);
      if (value !== 'true' && value !== 'false') throw new HttpError(400, 'invalid_input', `Say ${name}=true or ${name}=false in the query.`);
      return value === 'true';
    };
    if (from === null || to === null) throw new HttpError(400, 'invalid_input', 'Name the period in the query: ?from=YYYY-MM-DD&to=YYYY-MM-DD');
    const [onlyNew, withAssets] = [flag('onlyNew'), flag('withAssets')];
    try {
      checkRange(from, to);
    } catch (error) {
      if (error instanceof DomainError) throw new HttpError(400, error.code, error.message);
      throw error;
    }
    const release = handoverSlots.tryAcquire();
    if (release === undefined) {
      const busy = handoverBusy();
      throw new HttpError(503, busy.code, busy.message, { headers: { 'Retry-After': '30' } });
    }
    try {
      const context = commandContext(signed);
      let plan;
      try {
        plan = await unitOfWork.run(context, async (scope) => {
          const made = await buildBookingFile({ ...context, tx: scope.tx }, options.countries, { from, to }, { onlyNew, withAssets });
          if (made.openAssignments.length > 0) throw new DomainError('booking_file_accounts_open', `${made.openAssignments.length} account(s) have no number of the tax advisor's chart yet.`);
          if (made.written === 0 && made.skipped.length === 0) throw new DomainError('booking_file_empty', 'There is no entry to hand over in this period.');
          await scope.audit.append({
            organizationId: context.organizationId,
            occurredAt: context.now.toISOString(),
            actorType: context.actor.type,
            actorId: context.actor.id,
            channel: context.channel,
            command: 'booking_file.record_export',
            input: { from, to, onlyNew, withAssets, program: made.program.key, entries: made.written, skipped: made.skipped.length, documents: made.documents },
            output: { recorded: true },
          });
          return made;
        });
      } catch (error) {
        if (error instanceof DomainError) throw new HttpError(409, error.code, error.message);
        return internalError(res, 'GET /api/booking-file', error);
      }
      const sent = await sendArchive(res, 'GET /api/booking-file', context, `${plan.program.key}_${from}_${to}.zip`, plan.files);
      if (sent) await unitOfWork.run(context, (scope) => scope.tx.get(BOOKING_FILE_STORE).recordRun({ from, to, withAssets, lastEntryNumber: plan.lastEntryNumber }));
    } finally {
      release();
    }
  });

  // The diagnostic archives of failed YAXI calls (ADR-0032, section 5) of the person's organization, for YAXI's support: only YAXI can decrypt them and they may
  // hold personal data, so they need the scope that writes the key (the owner, people only). An archive kept before its name held the organization is not listed.
  const archiveReader = async (req: IncomingMessage): Promise<string> => {
    const signed = await authenticate(req);
    if (!signed.scopes.has('bank_fetch_key:write')) throw new HttpError(403, 'forbidden', 'You are not allowed to do this.');
    return commandContext(signed).organizationId;
  };
  route('GET', '/api/bank-fetch/yaxi-archives', async (req, res) => {
    const organizationId = await archiveReader(req);
    try {
      sendJson(res, 200, { available: options.yaxiArchives !== undefined, archives: (await options.yaxiArchives?.list(organizationId)) ?? [] }, { 'Cache-Control': 'no-store' });
    } catch (error) {
      internalError(res, 'GET /api/bank-fetch/yaxi-archives', error);
    }
  });
  route('GET', '/api/bank-fetch/yaxi-archives/([\\w.-]{1,200})', async (req, res, info) => {
    const organizationId = await archiveReader(req);
    const name = info.segments[4] as string;
    let bytes: Buffer | undefined;
    try {
      bytes = await options.yaxiArchives?.read(organizationId, name);
    } catch (error) {
      return internalError(res, 'GET /api/bank-fetch/yaxi-archives/:name', error);
    }
    if (bytes === undefined) throw new HttpError(404, 'file_not_found', 'No such file.');
    res.writeHead(200, {
      'Content-Type': 'text/plain; charset=utf-8',
      'Content-Length': bytes.length,
      'Content-Disposition': contentDisposition('attachment', name),
      'X-Content-Type-Options': 'nosniff',
      'Cache-Control': 'private, no-store',
    });
    res.end(bytes);
  });

  // The original file of a document of the export that falls out of the import (ADR-0024, section 4) or of a voucher of an open year with a
  // file, or the document of a template of recurring vouchers that a voucher of the export was made from. The document must be on the list of the current plan: nothing else of the export is reachable this way. Not part of the file access log (see docs/spikes/0017, "Server (step 2b)").
  route('GET', '/api/import/sevdesk/files/(voucher|invoice)/([^/]{1,200})', async (req, res, info) => {
    const signed = await authenticate(req);
    if (!signed.scopes.has('import:read')) throw new HttpError(403, 'forbidden', 'You are not allowed to do this.');
    const importer = options.importDrafts;
    if (importer === undefined) throw new HttpError(404, 'file_not_found', 'No such file.');
    const kind = info.segments[5] as 'voucher' | 'invoice';
    let sourceId: string;
    try {
      sourceId = decodeURIComponent(info.segments[6] as string);
    } catch {
      throw new HttpError(404, 'file_not_found', 'No such file.');
    }
    const context = commandContext(signed);
    let found: { readonly exportName: string } | undefined;
    try {
      found = await unitOfWork.run(context, async (scope) => {
        const store = scope.tx.get(IMPORT_DRAFT_STORE);
        const draft = await store.find('sevdesk');
        if (draft === undefined || importer.blockerOf(draft) !== null) return undefined;
        const built = await importer.planFor(context.organizationId, draft, await store.listDecisions(draft.id));
        // Also a voucher of an open year whose positions the account mapping shows (the dialog "Buchungen ansehen").
        const listed =
          built.plan.exceptions.some((exception) => exception.sourceKind === kind && exception.sourceId === sourceId && exception.hasFile) ||
          (kind === 'voucher' && built.plan.openCandidates.some((candidate) => candidate.sourceId === sourceId && candidate.fileName !== null)) ||
          // The document of a template of recurring vouchers that at least one voucher of the export was made from, whatever the template's own date, status or year.
          (kind === 'voucher' && Object.hasOwn(built.plan.voucherTemplates, sourceId) && built.plan.voucherTemplates[sourceId]?.hasFile === true);
        return listed ? { exportName: draft.exportName as string } : undefined;
      });
    } catch (error) {
      if (error instanceof DomainError) throw new HttpError(404, 'file_not_found', 'No such file.');
      return internalError(res, 'GET /api/import/sevdesk/files', error);
    }
    if (found === undefined) throw new HttpError(404, 'file_not_found', 'No such file.');
    let file;
    try {
      file = await importer.readSourceFile(context.organizationId, found.exportName, kind, sourceId);
    } catch (error) {
      return internalError(res, 'GET /api/import/sevdesk/files', error);
    }
    if (file === undefined) throw new HttpError(404, 'file_not_found', 'No such file.');
    const inline = INLINE_TYPES.has(file.mimeType);
    res.writeHead(200, {
      'Content-Type': file.mimeType,
      'Content-Length': file.bytes.length,
      'Content-Disposition': contentDisposition(inline ? 'inline' : 'attachment', file.name),
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "default-src 'none'; sandbox; frame-ancestors 'self'; base-uri 'none'",
      'X-Frame-Options': 'SAMEORIGIN',
      'Cache-Control': 'private, no-store',
    });
    res.end(Buffer.from(file.bytes));
  });

  // The company logo: stored by `organization_logo.store` (the command checks type, size and colour model), shown from the Company page.
  route('POST', '/api/files/logo', async (req, res) => {
    const signed = await authenticate(req);
    if (!signed.scopes.has('invoices:write')) throw new HttpError(403, 'forbidden', 'You are not allowed to do this.');
    const type = (req.headers['content-type'] ?? '').split(';')[0]?.trim().toLowerCase() ?? '';
    if (type === 'multipart/form-data' || type === 'application/x-www-form-urlencoded' || type === 'text/plain' || type === 'application/json') {
      throw new HttpError(415, 'unsupported_media_type', 'Send the file itself as the request body (not a form, not JSON), with its name in X-Marie-File-Name.');
    }
    let fileName: string;
    try {
      fileName = decodeURIComponent(String(req.headers['x-marie-file-name'] ?? 'logo'));
    } catch {
      throw new HttpError(400, 'invalid_input', 'X-Marie-File-Name must be percent-encoded UTF-8.');
    }
    if (fileName.length === 0 || fileName.length > 1000) throw new HttpError(400, 'invalid_input', 'X-Marie-File-Name must have 1 to 1000 characters.');
    // `X-Marie-File-Purpose: letter_paper` stores a layout's letter paper and `font` a font file (a larger limit each); without it the file is a logo.
    const purpose = String(req.headers['x-marie-file-purpose'] ?? 'logo');
    if (purpose !== 'logo' && purpose !== 'letter_paper' && purpose !== 'font') throw new HttpError(400, 'invalid_input', 'X-Marie-File-Purpose must be logo, letter_paper or font.');
    const bytes = await readBody(req, purpose === 'letter_paper' ? MAX_LETTER_PAPER_BYTES : purpose === 'font' ? MAX_FONT_FILE_BYTES : MAX_LOGO_BYTES);
    if (bytes.length === 0) throw new HttpError(400, 'empty_file', 'The file is empty.');
    let result;
    try {
      result = await executor.execute('organization_logo.store', { fileName, contentBase64: bytes.toString('base64'), purpose }, commandContext(signed));
    } catch (error) {
      return internalError(res, 'organization_logo.store', error);
    }
    const mapped = toHttpResult(result);
    sendJson(res, mapped.status === 200 ? 201 : mapped.status, mapped.body, mapped.headers);
  });
  // A logo is not a document: no file access log row. Only a file that some version of the profile or of a layout names as logo or letter paper is served.
  route('GET', '/api/organization/logo/([0-9a-f-]{36})', async (req, res, info) => {
    const signed = await authenticate(req);
    const fileId = info.segments[4] as string;
    const context = commandContext(signed);
    let logo;
    try {
      logo = await unitOfWork.run(context, (scope) => readLogo({ ...context, tx: scope.tx }, fileId));
    } catch (error) {
      return internalError(res, 'GET /api/organization/logo', error instanceof FileError ? new Error(`${error.code}: ${error.message}`) : error);
    }
    if (logo === undefined) throw new HttpError(404, 'file_not_found', 'No such file.');
    const sniffed = sniffMimeType(logo.bytes);
    const type = sniffed !== undefined && sniffed === logo.mimeType && INLINE_TYPES.has(sniffed) ? sniffed : 'application/octet-stream';
    res.writeHead(200, {
      'Content-Type': type,
      'Content-Length': logo.bytes.length,
      'Content-Disposition': contentDisposition(type === 'application/octet-stream' ? 'attachment' : 'inline', type === 'image/jpeg' ? 'logo.jpg' : 'logo.png'),
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "default-src 'none'; sandbox; frame-ancestors 'self'; base-uri 'none'",
      'X-Frame-Options': 'SAMEORIGIN',
      ETag: `"${logo.sha256}"`,
      'Cache-Control': 'private, no-store',
    });
    res.end(Buffer.from(logo.bytes));
  });

  // A layout as a file to pass on (ADR-0050 slice 6): the bytes of `layout.export`, as a download. Nothing is stored; the file holds no data of the organization.
  route('GET', '/api/layouts/([0-9a-f-]{36}|marie_standard)/export', async (req, res, info) => {
    const signed = await authenticate(req);
    let result;
    try {
      result = await executor.execute('layout.export', { id: info.segments[3] as string }, commandContext(signed));
    } catch (error) {
      return internalError(res, 'layout.export', error);
    }
    if (result.status !== 'executed') {
      const mapped = toHttpResult(result);
      sendJson(res, mapped.status, mapped.body, mapped.headers);
      return;
    }
    const output = result.output as { fileName: string; contentBase64: string };
    const bytes = decodeBase64(output.contentBase64, MAX_LAYOUT_FILE_BYTES);
    res.writeHead(200, {
      'Content-Type': 'application/json; charset=utf-8',
      'Content-Length': bytes.length,
      'Content-Disposition': contentDisposition('attachment', output.fileName),
      'X-Content-Type-Options': 'nosniff',
      'Cache-Control': 'private, no-store',
    });
    res.end(Buffer.from(bytes));
  });
  // The file of a layout as the raw request body (up to 25 MB, more than a command body may be), the name to give it in `X-Marie-Layout-Name` (percent-encoded, optional).
  route('POST', '/api/layouts/import', async (req, res) => {
    const signed = await authenticate(req);
    if (!signed.scopes.has('invoices:write')) throw new HttpError(403, 'forbidden', 'You are not allowed to do this.');
    const type = (req.headers['content-type'] ?? '').split(';')[0]?.trim().toLowerCase() ?? '';
    if (type === 'multipart/form-data' || type === 'application/x-www-form-urlencoded') {
      throw new HttpError(415, 'unsupported_media_type', 'Send the layout file itself as the request body (not a form).');
    }
    let name: string | undefined;
    try {
      const header = req.headers['x-marie-layout-name'];
      name = typeof header === 'string' && header !== '' ? decodeURIComponent(header) : undefined;
    } catch {
      throw new HttpError(400, 'invalid_input', 'X-Marie-Layout-Name must be percent-encoded UTF-8.');
    }
    const bytes = await readBody(req, MAX_LAYOUT_FILE_BYTES);
    if (bytes.length === 0) throw new HttpError(400, 'empty_file', 'The file is empty.');
    let result;
    try {
      result = await executor.execute('layout.import', { contentBase64: bytes.toString('base64'), ...(name !== undefined && { name }) }, commandContext(signed));
    } catch (error) {
      return internalError(res, 'layout.import', error);
    }
    const mapped = toHttpResult(result);
    sendJson(res, mapped.status, mapped.body, mapped.headers);
  });

  // A draft invoice as a PDF, rendered on demand and never stored: nothing to clean up, nothing outlives the request.
  route('GET', '/api/invoices/([0-9a-f-]{36})/preview\\.pdf', async (req, res, info) => {
    const signed = await authenticate(req);
    const invoiceId = info.segments[3] as string;
    let result;
    try {
      result = await executor.execute('invoice.preview', { id: invoiceId }, commandContext(signed));
    } catch (error) {
      return internalError(res, 'invoice.preview', error);
    }
    if (result.status !== 'executed') {
      const mapped = toHttpResult(result);
      sendJson(res, mapped.status, mapped.body, mapped.headers);
      return;
    }
    const bytes = decodeBase64((result.output as { contentBase64: string }).contentBase64, 64 * 1024 * 1024);
    res.writeHead(200, {
      'Content-Type': 'application/pdf',
      'Content-Length': bytes.length,
      'Content-Disposition': contentDisposition('inline', 'draft-preview.pdf'),
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "default-src 'none'; sandbox; frame-ancestors 'self'; base-uri 'none'",
      'X-Frame-Options': 'SAMEORIGIN',
      'Cache-Control': 'private, no-store',
    });
    res.end(Buffer.from(bytes));
  });

  // A draft estimate as a PDF, rendered on demand and never stored (the same as an invoice draft's).
  route('GET', '/api/estimates/([0-9a-f-]{36})/preview\\.pdf', async (req, res, info) => {
    const signed = await authenticate(req);
    const estimateId = info.segments[3] as string;
    let result;
    try {
      result = await executor.execute('estimate.preview', { id: estimateId }, commandContext(signed));
    } catch (error) {
      return internalError(res, 'estimate.preview', error);
    }
    if (result.status !== 'executed') {
      const mapped = toHttpResult(result);
      sendJson(res, mapped.status, mapped.body, mapped.headers);
      return;
    }
    const bytes = decodeBase64((result.output as { contentBase64: string }).contentBase64, 64 * 1024 * 1024);
    res.writeHead(200, {
      'Content-Type': 'application/pdf',
      'Content-Length': bytes.length,
      'Content-Disposition': contentDisposition('inline', 'draft-preview.pdf'),
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "default-src 'none'; sandbox; frame-ancestors 'self'; base-uri 'none'",
      'X-Frame-Options': 'SAMEORIGIN',
      'Cache-Control': 'private, no-store',
    });
    res.end(Buffer.from(bytes));
  });

  // --- dispatch -----------------------------------------------------------------------------------

  return async (req, res) => {
    const rawUrl = req.url ?? '/';
    const secure = isSecureRequest(req, transport);
    let url: URL;
    try {
      url = new URL(rawUrl, 'http://x');
    } catch {
      if (rawUrl === '/api' || rawUrl.startsWith('/api/')) {
        for (const [name, value] of Object.entries(apiSecurityHeaders({ secure }))) res.setHeader(name, value);
        sendJson(res, 400, { error: { reason: 'invalid_input', message: 'Malformed request URL.' } });
        return true;
      }
      return false;
    }
    if (url.pathname !== '/api' && !url.pathname.startsWith('/api/')) return false;
    const method = (req.method ?? 'GET').toUpperCase();
    for (const [name, value] of Object.entries(apiSecurityHeaders({ secure }))) res.setHeader(name, value);
    try {
      const verdict = checkCrossSite({
        method,
        origin: firstHeader(req.headers.origin),
        secFetchSite: firstHeader(req.headers['sec-fetch-site']),
        customHeader: firstHeader(req.headers[REQUEST_HEADER]),
        hasSessionCookie: sessionTokenOf(req.headers.cookie) !== undefined,
        allowedOrigins: allowedOriginsOf(req, transport),
      });
      if (!verdict.ok) throw new HttpError(403, 'cross_site_request', verdict.why, { headers: { Connection: 'close' } });

      const path = url.pathname.replace(/\/+$/u, '');
      const matches = routes.filter((candidate) => candidate.pattern.test(path));
      const found = matches.find((candidate) => candidate.method === method);
      if (found === undefined) {
        if (matches.length > 0) {
          throw new HttpError(405, 'method_not_allowed', 'This method is not allowed here.', { headers: { Allow: matches.map((m) => m.method).join(', ') } });
        }
        throw new HttpError(404, 'not_found', 'No such endpoint.');
      }
      if (STATE_CHANGING_METHODS.has(method) === false && req.headers['content-length'] !== undefined && Number(req.headers['content-length']) > 0) {
        throw new HttpError(400, 'invalid_input', 'A GET request has no body.');
      }
      await found.handler(req, res, { method, path, segments: path.split('/'), url, secure, address: clientAddress(req, transport.trustedProxies) });
    } catch (error) {
      if (res.headersSent) {
        res.destroy();
        return true;
      }
      if (error instanceof HttpError) {
        for (const [name, value] of Object.entries(error.headers)) res.setHeader(name, value);
        sendJson(res, error.status, error.body());
      } else {
        internalError(res, `${method} ${url.pathname.replace(/[0-9a-f]{8}-[0-9a-f-]{27}/gu, ':id').replace(/^\/api\/invitations\/[^/]+/u, '/api/invitations/:token')}`, error);
      }
    }
    return true;
  };
}

const firstHeader = (value: string | string[] | undefined): string | undefined => (Array.isArray(value) ? value[0] : value);

