/**
 * Embedded OAuth 2.1 authorization server for the MARIE MCP endpoint, built on
 * oidc-provider 9.15.1. Every option below names the section of
 * oidc-provider's docs/README.md (v9.15.1) it comes from.
 *
 * Mounting: oidc-provider is a Koa app. `provider.callback()` is a plain Node
 * request listener. Under a path prefix it needs `req.originalUrl` set to the
 * full path and `req.url` stripped of the prefix (docs: "Mounting
 * oidc-provider", the hapi example does exactly this), otherwise the URLs it
 * builds (`urlFor`) lose the prefix. Discovery for a path-based issuer needs
 * extra routes the library does not serve itself (docs, same section, "Tip").
 */
import { randomBytes } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { CommandRegistry } from '@marie/core';
import type { Authenticate } from '@marie/mcp-server';
import { calculateJwkThumbprint, createLocalJWKSet, exportJWK, generateKeyPair, type JWK } from 'jose';
import Provider, { errors, type ClientMetadata, type Configuration } from 'oidc-provider';
import { createInteractionHandler, escapeHtml, securityHeaders, type DemoUser, type SessionLogin } from './interactions.js';
import { createInMemoryAdapter } from './memory-adapter.js';
import { scopeCatalog, type ScopeInfo } from './scopes.js';
import { createTokenAuthenticator, type GrantResolver } from './tokens.js';

export interface StaticClient {
  readonly clientId: string;
  readonly clientName: string;
  readonly redirectUris: readonly string[];
}

export interface AuthorizationServerOptions {
  /** Issuer identifier, including the mount path: `http://127.0.0.1:3917/oauth`. */
  readonly issuer: string;
  /** Canonical URL of the MCP endpoint: the only resource tokens are issued for. */
  readonly resource: string;
  readonly registry: CommandRegistry;
  /** Public clients registered by the operator (PKCE required, no secret). */
  readonly staticClients: readonly StaticClient[];
  /** The protocol demo's stand-in for user accounts. Exactly one of `user` and `login`. */
  readonly user?: DemoUser;
  readonly organizationIdFor?: (userId: string) => string | undefined;
  /** Real accounts: the sign-in and consent pages ask the application's own session (see `SessionLogin`). */
  readonly login?: SessionLogin;
  /**
   * Maps a token's grant to what it may do (organization, scope ceiling, auto-approve) and says whether it still
   * exists. Replaces `organizationIdFor` and makes revocation immediate.
   */
  readonly resolveGrant?: GrantResolver;
  /**
   * Persisted signing keys, private JWKs, the newest first (it signs; all of them verify). Without them a key is
   * generated at every start and tokens die with the process: the protocol demo only.
   */
  readonly signingKeys?: readonly JWK[];
  /** Scopes that exist in the command registry but are never offered to agents. */
  readonly excludeScopes?: ReadonlySet<string>;
  /** Keys for the library's signed cookies; random per start if absent. */
  readonly cookieKeys?: readonly string[];
  /** Keys for the interaction form CSRF HMAC (newest first: signs with the first, verifies against all); random per start if absent. */
  readonly csrfKeys?: readonly Buffer[];
  /**
   * Dynamic Client Registration (RFC 7591). OFF unless set. Open registration
   * lets anyone create clients; set `initialAccessToken` to require a bearer token.
   */
  readonly dynamicClientRegistration?: { readonly initialAccessToken?: string } | undefined;
  /**
   * Client ID Metadata Documents (draft-03, experimental in oidc-provider).
   * OFF unless set. Enabling makes this server fetch URLs chosen by clients:
   * `allowFetch` is mandatory, there is no allow-all default.
   */
  readonly clientIdMetadataDocuments?:
    | {
        readonly allowFetch: (clientId: string) => boolean | Promise<boolean>;
        /** Replaces the global fetch; tests use it because the library's SSRF guard blocks loopback. */
        readonly fetch?: (url: string, init: RequestInit) => Promise<Response>;
      }
    | undefined;
  readonly accessTokenTtlSeconds?: number;
  readonly refreshTokenTtlSeconds?: number;
  /** Lifetime of the consent (grant) and so the longest a refresh chain can live. */
  readonly grantTtlSeconds?: number;
  /** Set when a TLS-terminating proxy sets X-Forwarded-Proto / -Host (docs: "Trusting TLS offloading proxies"). */
  readonly trustProxy?: boolean;
  /** Replaces the in-memory adapter. */
  readonly adapter?: Configuration['adapter'];
}

export interface AuthorizationServer {
  readonly issuer: string;
  readonly resource: string;
  readonly provider: Provider;
  readonly scopes: readonly string[];
  readonly catalog: readonly ScopeInfo[];
  /** Serves everything under the mount path and the two path-inserted discovery URLs. Returns false for other paths. */
  readonly handle: (req: IncomingMessage, res: ServerResponse) => Promise<boolean>;
  /** For `createMarieMcpEndpoint({ authenticate })`. */
  readonly authenticate: Authenticate;
  /** Public verification keys, e.g. for an external resource server. */
  readonly publicJwks: { readonly keys: readonly JWK[] };
}

const SIGNING_ALG = 'ES256';
const DEFAULT_ACCESS_TOKEN_TTL = 300;
const DEFAULT_REFRESH_TOKEN_TTL = 14 * 24 * 3600;

export async function createAuthorizationServer(options: AuthorizationServerOptions): Promise<AuthorizationServer> {
  const issuerUrl = new URL(options.issuer);
  const mountPath = issuerUrl.pathname.replace(/\/$/, '');
  if (mountPath === '') throw new Error('The issuer needs a path (e.g. /oauth) so it can live next to the MCP endpoint.');
  const { resource } = options;

  if ((options.user === undefined) === (options.login === undefined)) throw new Error('Give the authorization server exactly one of `user` and `login`.');
  const catalog = scopeCatalog(options.registry).filter((info) => !(options.excludeScopes?.has(info.scope) ?? false));
  const scopes = catalog.map((info) => info.scope);

  // SPIKE: keys are generated at every start. Tokens and refresh chains die
  // with the process. Production needs persisted keys, a rotation schedule
  // (new key last in the set, then first, see docs "jwks") and an encrypted
  // store. The cookie signing keys below have the same problem.
  let privateKeys: JWK[];
  if (options.signingKeys !== undefined && options.signingKeys.length > 0) {
    privateKeys = [...options.signingKeys];
  } else {
    const { privateKey } = await generateKeyPair(SIGNING_ALG, { extractable: true });
    const privateJwk = await exportJWK(privateKey);
    const kid = await calculateJwkThumbprint(privateJwk);
    privateKeys = [{ ...privateJwk, kid, use: 'sig', alg: SIGNING_ALG } as JWK];
  }
  const publicJwks = {
    keys: privateKeys.map((key) => {
      const { d: _d, p: _p, q: _q, dp: _dp, dq: _dq, qi: _qi, ...publicPart } = key;
      return publicPart as JWK;
    }),
  };

  const { factory: memoryAdapter } = createInMemoryAdapter();
  const accessTokenTtl = options.accessTokenTtlSeconds ?? DEFAULT_ACCESS_TOKEN_TTL;
  const refreshTokenTtl = options.refreshTokenTtlSeconds ?? DEFAULT_REFRESH_TOKEN_TTL;
  const operatorClientIds = new Set(options.staticClients.map((client) => client.clientId));

  const clients: ClientMetadata[] = options.staticClients.map((client) => ({
    client_id: client.clientId,
    client_name: client.clientName,
    redirect_uris: [...client.redirectUris],
    // Public client: no secret, PKCE is mandatory (see `pkce`).
    token_endpoint_auth_method: 'none',
    grant_types: ['authorization_code', 'refresh_token'],
    response_types: ['code'],
    application_type: 'native',
  }));

  const dcr = options.dynamicClientRegistration;
  const cimd = options.clientIdMetadataDocuments;
  const secureIssuer = issuerUrl.protocol === 'https:';

  const configuration: Configuration = {
    adapter: options.adapter ?? memoryAdapter,
    clients,
    jwks: { keys: privateKeys as never[] },
    cookies: {
      keys: options.cookieKeys !== undefined && options.cookieKeys.length > 0 ? [...options.cookieKeys] : [randomBytes(32).toString('hex'), randomBytes(32).toString('hex')],
      long: { httpOnly: true, sameSite: 'lax', ...(secureIssuer && { secure: true }) },
      short: { httpOnly: true, sameSite: 'lax', ...(secureIssuer && { secure: true }) },
    },

    // "responseTypes": code only. No implicit, no hybrid. The library has no
    // password grant at all (FAQ "Password Grant Type, ROPC"), and
    // client_credentials / device flow stay disabled (their features default off).
    responseTypes: ['code'],
    // "pkce.required": the default only demands PKCE for public clients; here
    // always. S256 is the only method the library accepts (sender_constraints.js).
    pkce: { required: () => true },
    // "clientAuthMethods": public clients, or secret-based ones for DCR clients.
    clientAuthMethods: ['none', 'client_secret_basic', 'client_secret_post'],
    clientDefaults: { id_token_signed_response_alg: SIGNING_ALG },
    // "scopes": only the OIDC-level extras. MARIE's own scopes belong to the
    // resource server below, not here.
    scopes: ['openid', 'offline_access'],
    // "claims" / "findAccount": only `sub`.
    // Real accounts: an account id only ever comes from our own sign-in step, so any id is one of ours.
    findAccount: async (_ctx, id) =>
      options.user === undefined || id === options.user.id ? { accountId: id, claims: async () => ({ sub: id }) } : undefined,

    // "renderError": the default page pulls a web font from fonts.googleapis.com,
    // a third-party request from our origin. Plain page, no external resources.
    renderError: async (ctx, out) => {
      ctx.type = 'html';
      const rows = Object.entries(out)
        .map(([key, value]) => `<p><strong>${escapeHtml(key)}</strong>: ${escapeHtml(value)}</p>`)
        .join('');
      ctx.body = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Authorization error</title></head><body><h1>Authorization error</h1>${rows}</body></html>`;
    },

    // "interactions.url": where the library sends the browser for login and consent.
    interactions: { url: (_ctx, interaction) => `${mountPath}/interaction/${interaction.uid}` },

    // "ttl": short access tokens come from the resource server entry below.
    ttl: {
      AuthorizationCode: 60,
      RefreshToken: refreshTokenTtl,
      Grant: options.grantTtlSeconds ?? 14 * 24 * 3600,
      Interaction: 10 * 60,
      Session: 24 * 3600,
    },
    // "rotateRefreshToken": always; reuse of a consumed token revokes the whole grant.
    rotateRefreshToken: true,
    // "issueRefreshToken": the default also demands the `offline_access` scope.
    // MCP clients may not ask for it (spec: "MAY add offline_access"), and a
    // 5 minute access token without a refresh token is unusable.
    issueRefreshToken: async (_ctx, client) => client.grantTypeAllowed('refresh_token'),
    // "expiresWithSession": the default ties tokens without offline_access to
    // the browser session. An agent's grant must outlive the login cookie.
    expiresWithSession: async () => false,
    // "extraTokenClaims": the grant id goes into the JWT so MARIE can audit and revoke by grant.
    extraTokenClaims: async (_ctx, token) => {
      const grantId = (token as { grantId?: string }).grantId;
      return grantId === undefined ? undefined : { grant_id: grantId };
    },

    features: {
      // "features.devInteractions": MUST be off, it accepts any password.
      devInteractions: { enabled: false },
      userinfo: { enabled: false },
      rpInitiatedLogout: { enabled: false },
      introspection: { enabled: false },
      // PAR and DPoP are on by default in the library. Not needed here, and a
      // DPoP-bound token would be accepted by the MCP endpoint as a plain bearer.
      pushedAuthorizationRequests: { enabled: false },
      dPoP: { enabled: false },
      revocation: { enabled: true },
      registration: dcr === undefined
        ? { enabled: false }
        : { enabled: true, initialAccessToken: dcr.initialAccessToken ?? false },
      registrationManagement: { enabled: false },
      clientIdMetadataDocument: cimd === undefined
        ? { enabled: false }
        : { enabled: true, ack: 'draft-03', allowFetch: async (_ctx, clientId) => cimd.allowFetch(clientId) },
      // "features.resourceIndicators" (RFC 8707).
      resourceIndicators: {
        enabled: true,
        // Called when the authorization request has no `resource`. Throwing
        // makes a request without one fail with invalid_target instead of
        // silently issuing a token for nothing. (At the token endpoint the
        // library passes `oneOf` when a grant covers several resources.)
        defaultResource: async (_ctx, _client, oneOf) => {
          if (oneOf?.includes(resource)) return resource;
          throw new errors.InvalidTarget('the "resource" parameter is required and must be the MCP endpoint');
        },
        // The MCP endpoint is the only resource that exists.
        getResourceServerInfo: async (_ctx, indicator) => {
          if (indicator !== resource) throw new errors.InvalidTarget(`unknown resource ${indicator}`);
          return {
            scope: scopes.join(' '),
            audience: resource,
            accessTokenTTL: accessTokenTtl,
            accessTokenFormat: 'jwt',
            jwt: { sign: { alg: SIGNING_ALG } },
          };
        },
      },
    },

    ...(cimd?.fetch !== undefined && { fetch: cimd.fetch as never }),
  };

  const provider = new Provider(options.issuer, configuration);
  if (options.trustProxy === true) provider.proxy = true;
  const callback = provider.callback();

  const isSecureRequest = (req: IncomingMessage): boolean => {
    if (secureIssuer) return true;
    if ((req.socket as { encrypted?: boolean } | undefined)?.encrypted === true) return true;
    if (options.trustProxy === true) {
      const proto = first(req.headers['x-forwarded-proto']);
      const last = proto
        ?.split(',')
        .map((part) => part.trim())
        .filter((part) => part !== '')
        .at(-1);
      return last?.toLowerCase() === 'https';
    }
    return false;
  };

  const csrfKeys = options.csrfKeys !== undefined && options.csrfKeys.length > 0 ? [...options.csrfKeys] : [randomBytes(32)];

  const interactions = createInteractionHandler(
    {
      provider,
      origin: issuerUrl.origin,
      resource,
      catalog,
      ...(options.user !== undefined && { user: options.user }),
      ...(options.login !== undefined && { login: options.login }),
      csrfKeys,
      isSecure: isSecureRequest,
      isOperatorClient: (clientId) => operatorClientIds.has(clientId),
    },
    mountPath,
  );

  // Koa builds absolute URLs from the Host header (or X-Forwarded-Host when provider.proxy is true).
  // Without checking the effective host, a forged header would poison discovery URLs and redirects.
  const expectedHost = issuerUrl.host;

  const discoveryPaths = new Map<string, string>([
    [`/.well-known/oauth-authorization-server${mountPath}`, '/.well-known/oauth-authorization-server'],
    [`/.well-known/openid-configuration${mountPath}`, '/.well-known/openid-configuration'],
  ]);

  async function handle(req: IncomingMessage, res: ServerResponse): Promise<boolean> {
    const secure = isSecureRequest(req);
    let url: URL;
    try {
      url = new URL(req.url ?? '/', issuerUrl.origin);
    } catch {
      res.writeHead(400, { 'Content-Type': 'text/plain', ...securityHeaders(false, secure) });
      res.end('Bad request');
      return true;
    }
    let inner: string | undefined = discoveryPaths.get(url.pathname);
    if (inner === undefined && (url.pathname === mountPath || url.pathname.startsWith(`${mountPath}/`))) {
      inner = url.pathname.slice(mountPath.length) || '/';
    }
    if (inner === undefined) return false;

    if (!isRequestHostAllowed(req, expectedHost, options.trustProxy === true)) {
      res.writeHead(421, { 'Content-Type': 'text/plain', ...securityHeaders(false, secure) });
      res.end('Misdirected request');
      return true;
    }

    // Headers first, so error pages and redirects of the library carry them too.
    for (const [name, value] of Object.entries(securityHeaders(false, secure))) res.setHeader(name, value);

    if (await interactions(req, res, inner)) return true;

    // The library derives its mount path from req.originalUrl (helpers/oidc_context.js urlFor).
    (req as IncomingMessage & { originalUrl?: string }).originalUrl = `${mountPath}${inner}${url.search}`;
    req.url = `${inner}${url.search}`;
    await callback(req, res);
    return true;
  }

  const authenticate = createTokenAuthenticator({
    issuer: options.issuer,
    resource,
    keys: createLocalJWKSet(publicJwks as never),
    algorithms: [SIGNING_ALG],
    ...(options.organizationIdFor !== undefined && { organizationIdFor: options.organizationIdFor }),
    ...(options.resolveGrant !== undefined && { resolveGrant: options.resolveGrant }),
    // Immediate revocation: a grant that the library destroyed (refresh token
    // reuse, revocation, expiry) invalidates its access tokens at once.
    isGrantActive: async (grantId) => (await provider.Grant.find(grantId)) !== undefined,
  });

  return { issuer: options.issuer, resource, provider, scopes, catalog, handle, authenticate, publicJwks };
}

function first(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

/**
 * Checks that the host Koa uses to build absolute URLs matches `expectedHost`.
 * When `trustProxy` is true, Koa uses `X-Forwarded-Host` if present, so a forged `X-Forwarded-Host`
 * cannot be masked by a valid `Host` header, and multi-hop/conflicting `X-Forwarded-Host` values are rejected.
 */
export function isRequestHostAllowed(req: Pick<IncomingMessage, 'headers'>, expectedHost: string, trustProxy: boolean): boolean {
  const expected = expectedHost.toLowerCase();
  if (trustProxy) {
    const rawForwarded = req.headers['x-forwarded-host'];
    if (rawForwarded !== undefined) {
      if (Array.isArray(rawForwarded) && rawForwarded.length !== 1) return false;
      const value = Array.isArray(rawForwarded) ? rawForwarded[0] : rawForwarded;
      if (typeof value !== 'string') return false;
      const parts = value.split(',').map((part) => part.trim().toLowerCase());
      if (parts.length === 0 || parts.some((part) => part === '' || part !== expected)) return false;
      return true;
    }
  }
  const host = req.headers.host;
  return typeof host === 'string' && host.trim().toLowerCase() === expected;
}
