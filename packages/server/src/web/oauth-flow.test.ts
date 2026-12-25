import { randomBytes } from 'node:crypto';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { decodeJwt, decodeProtectedHeader } from 'jose';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DEMO_CLIENT, DEMO_ORG, DEMO_USER, startDemoApp, type DemoApp, type DemoAppOptions } from './test-oauth-app.js';
import { Browser, authorize, formBody, pkcePair, tokenRequest, type AuthorizeOptions } from './test-browser.js';

// Created at runtime, never written down anywhere.
const PASSWORD = randomBytes(12).toString('hex');
const REDIRECT = 'http://127.0.0.1:43111/callback';
const ALL_SCOPES = 'notes:read notes:write notes:post';

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  while (cleanups.length > 0) await cleanups.pop()?.();
});

async function start(options: Partial<DemoAppOptions> = {}): Promise<DemoApp> {
  const app = await startDemoApp({ userPassword: PASSWORD, ...options });
  cleanups.push(() => app.stop());
  return app;
}

interface Metadata {
  issuer: string;
  authorization_endpoint: string;
  token_endpoint: string;
  [key: string]: unknown;
}

/** Steps 1 and 2 of the MCP flow: 401 challenge, Protected Resource Metadata, authorization server metadata. */
async function discover(app: DemoApp): Promise<{ challenge: string; prm: Record<string, unknown>; metadata: Metadata; metadataUrl: string }> {
  const unauthenticated = await fetch(app.resourceUrl, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
    body: '{}',
  });
  expect(unauthenticated.status).toBe(401);
  const challenge = unauthenticated.headers.get('www-authenticate') ?? '';
  const prmUrl = /resource_metadata="([^"]+)"/.exec(challenge)?.[1];
  expect(prmUrl).toBe(`${app.origin}/.well-known/oauth-protected-resource/mcp`);
  const prm = (await (await fetch(prmUrl ?? '')).json()) as Record<string, unknown>;
  expect(prm['resource']).toBe(app.resourceUrl);
  const [issuer] = prm['authorization_servers'] as string[];
  expect(issuer).toBe(app.issuer);

  // RFC 8414 section 3.1 path insertion, first in the MCP specification's list.
  const url = new URL(issuer ?? '');
  const metadataUrl = `${url.origin}/.well-known/oauth-authorization-server${url.pathname}`;
  const response = await fetch(metadataUrl);
  expect(response.status).toBe(200);
  const metadata = (await response.json()) as Metadata;
  // RFC 8414 section 3.3: the issuer in the document must equal the one used to build the URL.
  expect(metadata.issuer).toBe(issuer);
  return { challenge, prm, metadata, metadataUrl };
}

interface Session {
  readonly app: DemoApp;
  readonly metadata: Metadata;
  readonly verifier: string;
  readonly callback: URL;
}

async function runAuthorization(app: DemoApp, overrides: Partial<AuthorizeOptions> = {}): Promise<Session & { result: Awaited<ReturnType<typeof authorize>> }> {
  const { metadata } = await discover(app);
  const { verifier, challenge } = pkcePair();
  const result = await authorize({
    authorizationEndpoint: metadata.authorization_endpoint,
    clientId: DEMO_CLIENT.clientId,
    redirectUri: REDIRECT,
    scope: ALL_SCOPES,
    resource: app.resourceUrl,
    state: 'state-xyz',
    challenge,
    challengeMethod: 'S256',
    username: DEMO_USER,
    password: PASSWORD,
    grant: ['notes:read', 'notes:write'],
    ...overrides,
  });
  return { app, metadata, verifier, callback: result.callback ?? new URL('http://invalid.example/'), result };
}

async function exchange(session: Session, overrides: Record<string, string> = {}) {
  const code = session.callback.searchParams.get('code') ?? '';
  return tokenRequest(session.metadata.token_endpoint, {
    grant_type: 'authorization_code',
    code,
    redirect_uri: REDIRECT,
    client_id: DEMO_CLIENT.clientId,
    code_verifier: session.verifier,
    resource: session.app.resourceUrl,
    ...overrides,
  });
}

async function mcpClient(app: DemoApp, accessToken: string): Promise<Client> {
  const client = new Client({ name: 'marie-flow-test', version: '0.0.0' }, { versionNegotiation: { mode: 'auto' } });
  await client.connect(
    new StreamableHTTPClientTransport(new URL(app.resourceUrl), { requestInit: { headers: { Authorization: `Bearer ${accessToken}` } } }),
  );
  cleanups.push(() => client.close());
  return client;
}

async function login(app: DemoApp, grant: string[]): Promise<{ tokens: Record<string, string>; session: Session }> {
  const session = await runAuthorization(app, { grant });
  const tokens = await exchange(session);
  expect(tokens.status).toBe(200);
  return { tokens: tokens.body as Record<string, string>, session };
}

describe('discovery', () => {
  it('serves authorization server metadata at every URL an MCP client tries for a path-based issuer', async () => {
    const app = await start();
    const { metadata } = await discover(app);
    const urls = {
      rfc8414PathInsertion: `${app.origin}/.well-known/oauth-authorization-server/oauth`,
      oidcPathInsertion: `${app.origin}/.well-known/openid-configuration/oauth`,
      oidcPathAppending: `${app.origin}/oauth/.well-known/openid-configuration`,
    };
    for (const url of Object.values(urls)) {
      const response = await fetch(url);
      expect(response.status, url).toBe(200);
      expect(await response.json()).toEqual(metadata);
    }
    // These are what a client would try for an issuer without a path. Not served, on purpose: the issuer has a path.
    expect((await fetch(`${app.origin}/.well-known/oauth-authorization-server`)).status).toBe(404);
    expect((await fetch(`${app.origin}/.well-known/openid-configuration`)).status).toBe(404);
  });

  it('advertises PKCE S256, the issuer parameter, code flow only, and no registration by default', async () => {
    const app = await start();
    const { metadata, challenge } = await discover(app);
    expect(challenge).toContain('resource_metadata=');
    expect(metadata['code_challenge_methods_supported']).toEqual(['S256']);
    expect(metadata['authorization_response_iss_parameter_supported']).toBe(true);
    expect(metadata['response_types_supported']).toEqual(['code']);
    expect(metadata['grant_types_supported']).toEqual(['authorization_code', 'refresh_token']);
    expect(metadata['registration_endpoint']).toBeUndefined();
    expect(metadata['client_id_metadata_document_supported']).toBeUndefined();
    expect(metadata['introspection_endpoint']).toBeUndefined();
    expect(metadata['userinfo_endpoint']).toBeUndefined();
    expect(metadata.token_endpoint).toBe(`${app.issuer}/token`);
    expect(Object.values(metadata).filter((v) => typeof v === 'string').every((v) => !String(v).startsWith('http://') || String(v).startsWith(app.origin))).toBe(true);
  });

  it('advertises the MCP scopes in the Protected Resource Metadata, taken from the command registry', async () => {
    const app = await start();
    const { prm } = await discover(app);
    expect(prm['scopes_supported']).toEqual(['notes:post', 'notes:read', 'notes:write']);
    expect(app.auth.scopes).toEqual(['notes:post', 'notes:read', 'notes:write']);
  });

  it('refuses a request whose Host header is not the issuer host', async () => {
    const app = await start();
    const { request } = await import('node:http');
    const status = await new Promise<number>((resolve, reject) => {
      const req = request(`${app.origin}/oauth/.well-known/openid-configuration`, { headers: { host: 'evil.example' } }, (res) => {
        res.resume();
        resolve(res.statusCode ?? 0);
      });
      req.on('error', reject);
      req.end();
    });
    expect(status).toBe(421);
  });

  it('builds endpoint URLs from forwarded headers only when the proxy is trusted', async () => {
    const plain = await start();
    const trusting = await startTrusting();
    const get = async (app: DemoApp) =>
      (await (await fetch(`${app.origin}/oauth/.well-known/openid-configuration`, { headers: { 'x-forwarded-proto': 'https' } })).json()) as Metadata;
    expect((await get(plain)).token_endpoint.startsWith('http://')).toBe(true);
    expect((await get(trusting)).token_endpoint.startsWith('https://')).toBe(true);
  });
});

async function startTrusting(): Promise<DemoApp> {
  const app = await start({ trustProxy: true });
  return app;
}

describe('authorization code flow with PKCE', () => {
  it('issues a resource-bound JWT for the granted subset and the MCP endpoint serves exactly that subset', async () => {
    const app = await start();
    const session = await runAuthorization(app, { grant: ['notes:read', 'notes:write'] });
    const { callback, result } = session;

    // Consent page content: client, redirect URI, resource, scopes as checkboxes; read-only scope pre-ticked.
    const html = result.consentHtml ?? '';
    expect(html).toContain('MARIE demo client');
    expect(html).toContain(REDIRECT);
    expect(html).toContain(app.resourceUrl);
    for (const scope of ['notes:read', 'notes:write', 'notes:post']) expect(html).toContain(`<input type="checkbox" name="scope" value="${scope}"`);
    expect(html).toMatch(/value="notes:read" checked/);
    expect(html).not.toMatch(/value="notes:post" checked/);
    expect(html).toContain('name="decision" value="approve"');
    expect(html).toContain('name="decision" value="deny"');

    // RFC 9207: iss in the authorization response, plus state echoed.
    expect(callback.searchParams.get('iss')).toBe(app.issuer);
    expect(callback.searchParams.get('state')).toBe('state-xyz');
    expect(callback.searchParams.get('code')).toBeTruthy();

    const tokens = await exchange(session);
    expect(tokens.status).toBe(200);
    const body = tokens.body as Record<string, string | number>;
    expect(body['token_type']).toBe('Bearer');
    expect(body['expires_in']).toBeLessThanOrEqual(300);
    expect(String(body['scope']).split(' ').sort()).toEqual(['notes:read', 'notes:write']);
    expect(body['refresh_token']).toBeTruthy();

    const accessToken = String(body['access_token']);
    expect(decodeProtectedHeader(accessToken)).toMatchObject({ alg: 'ES256', typ: 'at+jwt' });
    const claims = decodeJwt(accessToken);
    expect(claims).toMatchObject({ iss: app.issuer, aud: app.resourceUrl, sub: DEMO_USER, client_id: DEMO_CLIENT.clientId });
    expect(String(claims['scope']).split(' ').sort()).toEqual(['notes:read', 'notes:write']);
    expect(typeof claims['grant_id']).toBe('string');
    expect((claims.exp ?? 0) - (claims.iat ?? 0)).toBeLessThanOrEqual(300);

    const client = await mcpClient(app, accessToken);
    const names = (await client.listTools()).tools.map((tool) => tool.name).filter((name) => name !== 'guide.read' && name !== 'approval.status');
    expect(names).toEqual(['demo.notes.add', 'demo.notes.list', 'demo.notes.remove']);

    // A draft command runs and is audited with the grant from the token.
    const added = await client.callTool({ name: 'demo.notes.add', arguments: { text: 'via oauth' } });
    expect(added.structuredContent).toEqual({ id: 1 });
    expect(app.notes.audit.events(DEMO_ORG).at(-1)).toMatchObject({
      actorType: 'agent',
      actorId: DEMO_CLIENT.clientId,
      onBehalfOfUserId: DEMO_USER,
      grantId: claims['grant_id'],
      channel: 'mcp',
    });

    // The scope that was not granted yields the step-up challenge, not a result.
    const raw = await fetch(app.resourceUrl, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${accessToken}`,
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
        'mcp-protocol-version': '2026-07-28',
        'mcp-method': 'tools/call',
        'mcp-name': 'demo.notes.post',
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'demo.notes.post', arguments: { id: 1 } } }),
    });
    expect(raw.status).toBe(403);
    expect(raw.headers.get('www-authenticate')).toContain('scope="notes:post"');
  });

  it('holds a booking command with a preview, which the user then approves', async () => {
    const app = await start();
    const { tokens } = await login(app, ['notes:read', 'notes:write', 'notes:post']);
    const client = await mcpClient(app, String(tokens['access_token']));
    await client.callTool({ name: 'demo.notes.add', arguments: { text: 'to be posted' } });
    const held = await client.callTool({ name: 'demo.notes.post', arguments: { id: 1 } });
    expect(held.isError).toBeFalsy();
    expect(held.structuredContent).toMatchObject({
      status: 'confirmation_required',
      preview: { wouldPost: { id: 1, text: 'to be posted' }, stateBefore: 'draft', stateAfter: 'posted' },
    });
    expect(app.notes.notes[0]?.state).toBe('draft');
    const pending = app.notes.pending.list(DEMO_ORG, { status: 'pending' });
    expect(pending).toHaveLength(1);
    expect(pending[0]?.requestedBy.grantId).toBe(decodeJwt(String(tokens['access_token']))['grant_id']);
  });

  it('rotates refresh tokens, refuses the old one, and revokes the whole grant on reuse', async () => {
    const app = await start();
    const { tokens, session } = await login(app, ['notes:read']);
    const first = tokens['refresh_token'] ?? '';
    const refresh = (token: string) =>
      tokenRequest(session.metadata.token_endpoint, {
        grant_type: 'refresh_token',
        refresh_token: token,
        client_id: DEMO_CLIENT.clientId,
        resource: app.resourceUrl,
      });

    const second = await refresh(first);
    expect(second.status).toBe(200);
    const secondBody = second.body as Record<string, string>;
    expect(secondBody['refresh_token']).toBeTruthy();
    expect(secondBody['refresh_token']).not.toBe(first);
    expect(decodeJwt(secondBody['access_token'] ?? '')['grant_id']).toBe(decodeJwt(tokens['access_token'] ?? '')['grant_id']);
    expect(String(secondBody['scope'])).toBe('notes:read');
    // The refreshed access token works.
    expect((await (await mcpClient(app, secondBody['access_token'] ?? '')).listTools()).tools.map((t) => t.name).filter((name) => name !== 'guide.read' && name !== 'approval.status')).toEqual(['demo.notes.list']);

    // The old refresh token is refused ...
    const reused = await refresh(first);
    expect(reused.status).toBe(400);
    expect(reused.body['error']).toBe('invalid_grant');
    // ... and the reuse kills the chain: the newest refresh token no longer works either,
    expect((await refresh(secondBody['refresh_token'] ?? '')).body['error']).toBe('invalid_grant');
    // and the still-unexpired access token is refused by the MCP endpoint at once (grant check).
    const probe = await fetch(app.resourceUrl, { method: 'POST', headers: { authorization: `Bearer ${secondBody['access_token']}` }, body: '{}' });
    expect(probe.status).toBe(401);
  });

  it('refuses a refresh token for another resource', async () => {
    const app = await start();
    const { tokens, session } = await login(app, ['notes:read']);
    const result = await tokenRequest(session.metadata.token_endpoint, {
      grant_type: 'refresh_token',
      refresh_token: tokens['refresh_token'] ?? '',
      client_id: DEMO_CLIENT.clientId,
      resource: 'https://other.example/mcp',
    });
    expect(result.status).toBe(400);
    expect(result.body['error']).toBe('invalid_target');
  });

  it('accepts a redirect URI with another loopback port (RFC 8252) for the native demo client', async () => {
    const app = await start();
    const session = await runAuthorization(app, { redirectUri: 'http://127.0.0.1:50999/callback' });
    expect(session.callback.searchParams.get('code')).toBeTruthy();
  });
});

describe('refusals', () => {
  it('rejects a wrong PKCE verifier', async () => {
    const app = await start();
    const session = await runAuthorization(app);
    const wrong = await exchange(session, { code_verifier: pkcePair().verifier });
    expect(wrong.status).toBe(400);
    expect(wrong.body['error']).toBe('invalid_grant');
    // Library behaviour (actions/grants/authorization_code.js): PKCE is checked
    // before the code is consumed, so the code is NOT burned by a wrong
    // verifier. Only the holder of the right verifier gets tokens.
    expect((await exchange(session)).status).toBe(200);
  });

  it('rejects a second use of a code and revokes the tokens it produced', async () => {
    const app = await start();
    const session = await runAuthorization(app);
    const first = await exchange(session);
    expect(first.status).toBe(200);
    expect((await exchange(session)).body['error']).toBe('invalid_grant');
    const probe = await fetch(app.resourceUrl, { method: 'POST', headers: { authorization: `Bearer ${String(first.body['access_token'])}` }, body: '{}' });
    expect(probe.status).toBe(401);
  });

  it('refuses the authorization request without PKCE, with the plain method, or without a method', async () => {
    const app = await start();
    for (const overrides of [
      { challenge: undefined as unknown as string, challengeMethod: undefined },
      { challengeMethod: 'plain' },
      { challengeMethod: undefined },
    ]) {
      const result = await runAuthorization(app, overrides as Partial<AuthorizeOptions>);
      expect(result.callback?.searchParams.get('error')).toBe('invalid_request');
      expect(result.callback?.searchParams.get('iss')).toBe(app.issuer);
      expect(result.callback?.searchParams.get('code')).toBeNull();
    }
  });

  it('refuses a request without the resource parameter, with error and iss on the redirect', async () => {
    const app = await start();
    const result = await runAuthorization(app, { resource: undefined });
    expect(result.callback?.searchParams.get('error')).toBe('invalid_target');
    expect(result.callback?.searchParams.get('iss')).toBe(app.issuer);
    expect(result.callback?.searchParams.get('state')).toBe('state-xyz');
  });

  it('refuses a foreign resource, at the authorization and at the token endpoint', async () => {
    const app = await start();
    const foreign = await runAuthorization(app, { resource: 'https://other.example/mcp' });
    expect(foreign.callback?.searchParams.get('error')).toBe('invalid_target');

    const good = await runAuthorization(app);
    const swapped = await exchange(good, { resource: 'https://other.example/mcp' });
    expect(swapped.status).toBe(400);
    expect(swapped.body['error']).toBe('invalid_target');
  });

  it('offers nothing to approve when the client asks for no scope, and issues no code', async () => {
    const app = await start();
    const session = await runAuthorization(app, { scope: '', grant: ['notes:read'] });
    expect(session.result.consentHtml).toContain('asked for no permission');
    expect(session.result.consentHtml).not.toContain('value="approve"');
    expect(session.result.callback).toBeUndefined();
  });

  it('refuses two resources in one request', async () => {
    const app = await start();
    const { metadata } = await discover(app);
    const { challenge } = pkcePair();
    const url = new URL(metadata.authorization_endpoint);
    url.search = new URLSearchParams({
      response_type: 'code', client_id: DEMO_CLIENT.clientId, redirect_uri: REDIRECT, scope: 'notes:read', code_challenge: challenge, code_challenge_method: 'S256',
    }).toString();
    url.searchParams.append('resource', app.resourceUrl);
    url.searchParams.append('resource', 'https://other.example/mcp');
    const step = await new Browser().follow(url.href, REDIRECT);
    expect(step.callback?.searchParams.get('error')).toBe('invalid_target');
  });

  it('answers a denied consent with access_denied, state and iss on the redirect', async () => {
    const app = await start();
    const result = await runAuthorization(app, { grant: 'deny' });
    expect(result.callback?.searchParams.get('error')).toBe('access_denied');
    expect(result.callback?.searchParams.get('state')).toBe('state-xyz');
    expect(result.callback?.searchParams.get('iss')).toBe(app.issuer);
    expect(result.callback?.searchParams.get('code')).toBeNull();
  });

  it('does not redirect to an unregistered redirect URI, and shows an error page instead', async () => {
    const app = await start();
    const result = await runAuthorization(app, { redirectUri: 'https://attacker.example/callback' });
    expect(result.result.callback).toBeUndefined();
    expect(result.result.page?.status).toBe(400);
    expect(result.result.page?.html).toContain('redirect_uri');
    // The one lookalike that must also fail: same loopback host, different path.
    const path = await runAuthorization(app, { redirectUri: 'http://127.0.0.1:43111/other' });
    expect(path.result.callback).toBeUndefined();
    expect(path.result.page?.status).toBe(400);
  });

  it('refuses an unknown client without redirecting', async () => {
    const app = await start();
    const result = await runAuthorization(app, { clientId: 'nobody' });
    expect(result.result.callback).toBeUndefined();
    expect(result.result.page?.status).toBe(400);
  });

  it('refuses a wrong password and shows no tokens', async () => {
    const app = await start();
    const result = await runAuthorization(app, { password: `${PASSWORD}x` });
    expect(result.result.callback).toBeUndefined();
    expect(result.result.page?.status).toBe(401);
    expect(result.result.page?.html).toContain('wrong');
  });

  it('refuses refresh and token requests with the response types and grants that must not exist', async () => {
    const app = await start();
    const { metadata } = await discover(app);
    for (const grant_type of ['password', 'client_credentials', 'implicit']) {
      const result = await tokenRequest(metadata.token_endpoint, { grant_type, client_id: DEMO_CLIENT.clientId, username: DEMO_USER, password: PASSWORD, scope: 'notes:read' });
      expect(result.status, grant_type).toBe(400);
      expect(result.body['error']).toBe('unsupported_grant_type');
    }
    const url = new URL(metadata.authorization_endpoint);
    for (const response_type of ['token', 'id_token', 'code id_token']) {
      url.search = new URLSearchParams({ response_type, client_id: DEMO_CLIENT.clientId, redirect_uri: REDIRECT, scope: 'notes:read', resource: app.resourceUrl }).toString();
      const step = await new Browser().follow(url.href, REDIRECT);
      const error = step.callback?.href ?? (await step.response?.text()) ?? '';
      expect(error, response_type).toMatch(/unsupported_response_type|invalid_request/);
    }
  });
});

describe('token verification at the MCP endpoint', () => {
  const probe = (app: DemoApp, token: string) =>
    fetch(app.resourceUrl, { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: '{}' });

  it('refuses a tampered signature, an altered payload, garbage, and a token of another server', async () => {
    const app = await start();
    const other = await start();
    const { tokens } = await login(app, ['notes:read']);
    const good = tokens['access_token'] ?? '';
    expect((await mcpClient(app, good)).listTools).toBeDefined();

    const [h = '', p = '', s = ''] = good.split('.');
    const flipped = `${s.slice(0, -2)}${s.endsWith('AA') ? 'BB' : 'AA'}`;
    const claims = decodeJwt(good);
    const forgedPayload = Buffer.from(JSON.stringify({ ...claims, scope: ALL_SCOPES })).toString('base64url');
    const foreign = (await login(other, ['notes:read'])).tokens['access_token'] ?? '';
    for (const token of [`${h}.${p}.${flipped}`, `${h}.${forgedPayload}.${s}`, 'garbage', `${h}.${p}.`, '', foreign, `${h}.${p}`]) {
      const response = await probe(app, token);
      expect(response.status, token.slice(0, 20)).toBe(401);
      expect(response.headers.get('www-authenticate')).toContain('resource_metadata=');
    }
    // The foreign token has another audience and another key; the same instance of the test also proves it works at home.
    expect((await probe(other, foreign)).status).not.toBe(401);
  });

  it('refuses an expired token', async () => {
    // Only Date is faked (timers and sockets stay real), so the token is "fresh" for exactly as long as the
    // test says, however busy the machine is. A real 1 s lifetime made the first probe race the expiry.
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() });
    try {
      const app = await start({ accessTokenTtlSeconds: 60 });
      const { tokens } = await login(app, ['notes:read']);
      const token = tokens['access_token'] ?? '';
      expect((await probe(app, token)).status).not.toBe(401);
      vi.setSystemTime(Date.now() + 61_000);
      expect((await probe(app, token)).status).toBe(401);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('interaction pages', () => {
  it('sets anti-framing and no-store headers on login and consent pages, and allows only stylesheets from its own origin', async () => {
    const app = await start();
    const login = await runAuthorization(app, { password: 'wrong-password-123' });
    const headers = login.result.page?.headers;
    expect(headers?.get('x-frame-options')).toBe('DENY');
    expect(headers?.get('content-security-policy')).toMatch(/frame-ancestors 'none'/);
    expect(headers?.get('content-security-policy')).toMatch(/default-src 'none'/);
    expect(headers?.get('content-security-policy')).toMatch(/style-src 'self'(;|$)/);
    expect(headers?.get('content-security-policy')).not.toMatch(/unsafe-inline|nonce-/);
    expect(headers?.get('cache-control')).toBe('no-store');
    expect(headers?.get('x-content-type-options')).toBe('nosniff');
    expect(login.result.page?.html).not.toContain('<script');
    expect(login.result.page?.html).not.toContain('<style');
    expect(login.result.page?.html).not.toMatch(/\sstyle=/);
    // Library-rendered error pages and endpoints carry the framing headers too.
    const bad = await fetch(`${app.issuer}/auth?client_id=nobody`);
    expect(bad.headers.get('x-frame-options')).toBe('DENY');
  });

  it('speaks German by default, English on request or by the browser language, remembers a manual choice, and serves its stylesheets itself', async () => {
    const app = await start();
    const { metadata } = await discover(app);
    const { challenge } = pkcePair();
    const authorizeUrl = `${metadata.authorization_endpoint}?${new URLSearchParams({
      response_type: 'code',
      client_id: DEMO_CLIENT.clientId,
      redirect_uri: REDIRECT,
      scope: 'notes:read',
      resource: app.resourceUrl,
      code_challenge: challenge,
      code_challenge_method: 'S256',
    }).toString()}`;
    const page = async (browser: Browser, url = authorizeUrl): Promise<{ html: string; url: string }> => {
      const step = await browser.follow(url, REDIRECT);
      return { html: (await step.response?.text()) ?? '', url: step.url };
    };

    const german = new Browser();
    german.acceptLanguage = 'fr-CH, de-AT;q=0.8, en;q=0.5';
    const first = await page(german);
    expect(first.html).toContain('<html lang="de-AT">');
    expect(first.html).toContain('Anmelden');
    expect(first.html).toContain('Benutzername');
    expect(first.html).toContain('href="/oauth/assets/tokens.css"');

    // No language we know: German, the first language of the product.
    const other = new Browser();
    other.acceptLanguage = 'fr-FR';
    expect((await page(other)).html).toContain('<html lang="de-AT">');

    // The manual switch is a link on the page; the choice is kept in a cookie for the rest of the flow.
    const switched = await page(german, `${first.url}?lang=en`);
    expect(switched.html).toContain('<html lang="en">');
    expect(switched.html).toContain('Sign in to MARIE');
    expect(german.cookies.some((cookie) => cookie.name === 'marie_lang' && cookie.value === 'en')).toBe(true);
    expect((await page(german, first.url)).html).toContain('<html lang="en">');
    // A made-up language is ignored.
    expect((await page(german, `${first.url}?lang=xx`)).html).toContain('<html lang="en">');

    // Both stylesheets come from this origin, as text/css, with a validator; nothing is inline.
    for (const name of ['tokens.css', 'pages.css']) {
      const response = await fetch(`${app.issuer}/assets/${name}`);
      expect(response.status).toBe(200);
      expect(response.headers.get('content-type')).toMatch(/^text\/css/);
      const etag = response.headers.get('etag') ?? '';
      expect(etag).not.toBe('');
      expect((await fetch(`${app.issuer}/assets/${name}`, { headers: { 'if-none-match': etag } })).status).toBe(304);
      expect(await response.text()).toContain('--accent');
    }
    expect((await fetch(`${app.issuer}/assets/nothing.css`)).status).toBe(404);
  });

  async function reachConsent(app: DemoApp) {
    const { metadata } = await discover(app);
    const browser = new Browser();
    const { challenge } = pkcePair();
    const url = new URL(metadata.authorization_endpoint);
    url.search = new URLSearchParams({
      response_type: 'code', client_id: DEMO_CLIENT.clientId, redirect_uri: REDIRECT, scope: ALL_SCOPES, resource: app.resourceUrl, code_challenge: challenge, code_challenge_method: 'S256',
    }).toString();
    const loginStep = await browser.follow(url.href, REDIRECT);
    const loginHtml = (await loginStep.response?.text()) ?? '';
    const action = new URL(/<form method="post" action="([^"]+)"/.exec(loginHtml)?.[1] ?? '', loginStep.url).href;
    const csrf = /name="csrf" value="([^"]+)"/.exec(loginHtml)?.[1] ?? '';
    return { browser, action, csrf, loginStep };
  }

  it('refuses a form post without or with a wrong CSRF token, from another origin, and without the interaction cookie', async () => {
    const app = await start();
    const { browser, action, csrf } = await reachConsent(app);
    const good = { username: DEMO_USER, password: PASSWORD };

    for (const fields of [good, { ...good, csrf: 'nope' }]) {
      const response = await browser.request(action, { method: 'POST', ...formBody(fields) });
      expect(response.status).toBe(403);
    }
    const crossOrigin = formBody({ ...good, csrf });
    for (const headers of [{ origin: 'https://evil.example' }, { 'sec-fetch-site': 'cross-site' }, { origin: 'null' }, { origin: 'null', 'sec-fetch-site': 'cross-site' }]) {
      const response = await browser.request(action, { method: 'POST', body: crossOrigin.body, headers: { ...crossOrigin.headers, ...headers } });
      expect(response.status).toBe(403);
    }
    // Same valid token but no cookie jar: a different browser cannot use it.
    const stranger = await new Browser().request(action, { method: 'POST', ...formBody({ ...good, csrf }) });
    expect(stranger.status).toBe(400);
    // The right request still works afterwards, also the way a browser sends it under a strict
    // referrer policy: an opaque origin, declared same-origin by the browser itself.
    const sameOriginForm = formBody({ ...good, csrf });
    const ok = await browser.request(action, { method: 'POST', body: sameOriginForm.body, headers: { ...sameOriginForm.headers, origin: 'null', 'sec-fetch-site': 'same-origin' } });
    expect(ok.status).toBe(303);
  });

  it('grants only scopes that were requested, whatever the form contains', async () => {
    const app = await start();
    const session = await runAuthorization(app, { scope: 'notes:read', grant: ['notes:read'], consentExtra: {} });
    // Same flow again, now with a smuggled scope the client never asked for.
    const smuggled = await runAuthorization(app, { scope: 'notes:read', grant: ['notes:read', 'notes:post'] });
    expect(session.callback.searchParams.get('code')).toBeTruthy();
    const tokens = await exchange(smuggled);
    expect(String(tokens.body['scope'])).toBe('notes:read');
  });

  it('does not issue anything when no permission is ticked', async () => {
    const app = await start();
    const result = await runAuthorization(app, { grant: [] });
    expect(result.result.callback).toBeUndefined();
    expect(result.result.page?.status).toBe(400);
    expect(result.result.page?.html).toContain('Tick at least one permission');
  });
});

describe('client registration options', () => {
  it('refuses dynamic registration by default', async () => {
    const app = await start();
    const response = await fetch(`${app.issuer}/reg`, { method: 'POST', ...formBody({}), headers: { 'content-type': 'application/json' }, body: '{"redirect_uris":["http://127.0.0.1/cb"]}' });
    expect(response.status).toBe(404);
  });

  it('registers a client dynamically when enabled, and marks it as not operator-registered on the consent page', async () => {
    const app = await start({ dynamicClientRegistration: {} });
    const { metadata } = await discover(app);
    expect(metadata['registration_endpoint']).toBe(`${app.issuer}/reg`);
    const registered = await fetch(String(metadata['registration_endpoint']), {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        client_name: '<b>Evil &amp; Co</b>',
        redirect_uris: ['http://127.0.0.1/callback'],
        application_type: 'native',
        token_endpoint_auth_method: 'none',
        grant_types: ['authorization_code', 'refresh_token'],
        response_types: ['code'],
      }),
    });
    expect(registered.status).toBe(201);
    const client = (await registered.json()) as { client_id: string };
    const session = await runAuthorization(app, { clientId: client.client_id, grant: ['notes:read'] });
    expect(session.result.consentHtml).toContain('not registered by the operator');
    // The name is data, not markup.
    expect(session.result.consentHtml).not.toContain('<b>Evil');
    expect(session.result.consentHtml).toContain('&lt;b&gt;Evil');
    const tokens = await exchange(session, { client_id: client.client_id });
    expect(tokens.status).toBe(200);
    expect(decodeJwt(String(tokens.body['access_token']))['client_id']).toBe(client.client_id);
  });

  it('requires the initial access token when one is configured', async () => {
    const token = randomBytes(8).toString('hex');
    const app = await start({ dynamicClientRegistration: { initialAccessToken: token } });
    const body = JSON.stringify({ redirect_uris: ['http://127.0.0.1/callback'], application_type: 'native', token_endpoint_auth_method: 'none' });
    const headers = { 'content-type': 'application/json' };
    expect((await fetch(`${app.issuer}/reg`, { method: 'POST', headers, body })).status).toBe(401);
    expect((await fetch(`${app.issuer}/reg`, { method: 'POST', headers: { ...headers, authorization: `Bearer ${token}` }, body })).status).toBe(201);
  });

  it('resolves a Client ID Metadata Document when enabled, only for hosts the operator allows', async () => {
    const clientId = 'https://client.example.test/oauth/client.json';
    const fetched: string[] = [];
    const document = {
      client_id: clientId,
      client_name: 'Metadata Document Client',
      // Exact URI: a document without application_type is a "web" client and gets no loopback port flexibility.
      redirect_uris: [REDIRECT],
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
      token_endpoint_auth_method: 'none',
    };
    const app = await start({
      clientIdMetadataDocuments: {
        allowFetch: (id) => new URL(id).hostname === 'client.example.test',
        fetch: async (url) => {
          fetched.push(url);
          return Response.json(url === clientId ? document : {}, { headers: { 'cache-control': 'max-age=60' } });
        },
      },
    });
    const { metadata } = await discover(app);
    expect(metadata['client_id_metadata_document_supported']).toBe(true);

    const session = await runAuthorization(app, { clientId, grant: ['notes:read'] });
    expect(session.result.consentHtml).toContain('Metadata Document Client');
    expect(session.result.consentHtml).toContain('not registered by the operator');
    const tokens = await exchange(session, { client_id: clientId });
    expect(tokens.status).toBe(200);
    expect(decodeJwt(String(tokens.body['access_token']))['client_id']).toBe(clientId);
    expect(fetched).toEqual([clientId]);

    // Host not on the operator's list: refused before any fetch.
    const denied = await runAuthorization(app, { clientId: 'https://elsewhere.example/c.json' });
    expect(denied.result.callback).toBeUndefined();
    expect(denied.result.page?.status).toBe(400);
    expect(fetched).toEqual([clientId]);
    // Not an https URL with a path: never fetched.
    const notUrl = await runAuthorization(app, { clientId: 'http://client.example.test/c.json' });
    expect(notUrl.result.callback).toBeUndefined();
    expect(fetched).toEqual([clientId]);
  });

  it('refuses a metadata document whose client_id does not match its URL, or whose redirect URI differs', async () => {
    const clientId = 'https://client.example.test/oauth/client.json';
    const app = await start({
      clientIdMetadataDocuments: {
        allowFetch: () => true,
        fetch: async () => Response.json({ client_id: 'https://client.example.test/other.json', redirect_uris: ['http://127.0.0.1/callback'], token_endpoint_auth_method: 'none' }),
      },
    });
    const mismatch = await runAuthorization(app, { clientId });
    expect(mismatch.result.callback).toBeUndefined();
    expect(mismatch.result.page?.status).toBeGreaterThanOrEqual(400);

    const good = await start({
      clientIdMetadataDocuments: {
        allowFetch: () => true,
        fetch: async () => Response.json({ client_id: clientId, redirect_uris: ['http://127.0.0.1/callback'], token_endpoint_auth_method: 'none' }),
      },
    });
    const foreignRedirect = await runAuthorization(good, { clientId, redirectUri: 'https://attacker.example/cb' });
    expect(foreignRedirect.result.callback).toBeUndefined();
    expect(foreignRedirect.result.page?.status).toBe(400);
  });
});

describe('the SDK client driving the flow itself', () => {
  it('discovers, authorizes through a browser stand-in, and connects', async () => {
    const app = await start();
    const saved: { tokens?: Record<string, unknown>; verifier?: string; info?: unknown } = {};
    let callback: URL | undefined;
    const provider = {
      get redirectUrl() { return REDIRECT; },
      get clientMetadata() {
        return { client_name: 'sdk test', redirect_uris: [REDIRECT], grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'], token_endpoint_auth_method: 'none' };
      },
      clientInformation: () => ({ client_id: DEMO_CLIENT.clientId }),
      tokens: () => saved.tokens as never,
      saveTokens: (tokens: unknown) => { saved.tokens = tokens as Record<string, unknown>; },
      saveCodeVerifier: (v: string) => { saved.verifier = v; },
      codeVerifier: () => saved.verifier ?? '',
      redirectToAuthorization: async (url: URL) => {
        // The "browser": log in and tick the scopes the client asked for.
        const scopes = (url.searchParams.get('scope') ?? '').split(' ').filter(Boolean);
        const result = await authorize({
          authorizationEndpoint: `${url.origin}${url.pathname}`,
          clientId: url.searchParams.get('client_id') ?? '',
          redirectUri: url.searchParams.get('redirect_uri') ?? '',
          scope: scopes.join(' '),
          resource: url.searchParams.get('resource') ?? undefined,
          state: url.searchParams.get('state') ?? undefined,
          challenge: url.searchParams.get('code_challenge') ?? undefined,
          challengeMethod: url.searchParams.get('code_challenge_method') ?? undefined,
          username: DEMO_USER,
          password: PASSWORD,
          grant: scopes,
        });
        callback = result.callback;
      },
    };
    const connect = async () => {
      const client = new Client({ name: 'sdk-oauth', version: '0.0.0' }, { versionNegotiation: { mode: 'auto' } });
      const transport = new StreamableHTTPClientTransport(new URL(app.resourceUrl), { authProvider: provider as never });
      return { client, transport };
    };
    const first = await connect();
    let failure: unknown;
    try {
      await first.client.connect(first.transport);
    } catch (error) {
      failure = error;
    }
    // Whatever happened, record it in the test output so the notes can quote it.
    console.log('[sdk-oauth] first connect:', failure instanceof Error ? `${failure.name}: ${failure.message}` : 'connected');
    if (callback !== undefined) {
      await first.transport.finishAuth(callback.searchParams);
      const second = await connect();
      await second.client.connect(second.transport);
      cleanups.push(() => second.client.close());
      const names = (await second.client.listTools()).tools.map((t) => t.name);
      console.log('[sdk-oauth] tools after finishAuth:', names.join(','));
      expect(names.length).toBeGreaterThan(0);
    } else {
      throw failure ?? new Error('the SDK never asked for authorization');
    }
  });
});
