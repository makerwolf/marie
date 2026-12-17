import { createHash, randomBytes } from 'node:crypto';
import { createServer, request as httpRequest } from 'node:http';
import { CommandRegistry, defineCommand } from '@marie/core';
import { SignJWT, createLocalJWKSet, exportJWK, generateKeyPair, type JWK } from 'jose';
import { afterEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { constantTimeEqual, escapeHtml, type SessionLogin } from './interactions.js';
import { createInMemoryAdapter } from './memory-adapter.js';
import { scopeCatalog } from './scopes.js';
import { createAuthorizationServer, isRequestHostAllowed } from './server.js';
import { createTokenAuthenticator } from './tokens.js';

type PrivateKey = Awaited<ReturnType<typeof generateKeyPair>>['privateKey'];
const ISSUER = 'https://auth.example.test/oauth';
const RESOURCE = 'https://mcp.example.test/mcp';

async function keys(alg = 'ES256') {
  const pair = await generateKeyPair(alg);
  const jwk = { ...(await exportJWK(pair.publicKey)), kid: `k-${alg}`, alg, use: 'sig' } as JWK;
  return { privateKey: pair.privateKey, set: createLocalJWKSet({ keys: [jwk] }) };
}

describe('token authenticator', () => {
  async function setup(extra: { isGrantActive?: (id: string) => Promise<boolean> } = {}) {
    const { privateKey, set } = await keys();
    const authenticate = createTokenAuthenticator({
      issuer: ISSUER,
      resource: RESOURCE,
      keys: set,
      algorithms: ['ES256'],
      organizationIdFor: (user) => (user === 'user-1' ? 'org-1' : undefined),
      ...extra,
    });
    const sign = (claims: Record<string, unknown> = {}, header: Record<string, unknown> = {}, key: PrivateKey = privateKey) =>
      new SignJWT({ scope: 'a:read b:write', client_id: 'client-1', grant_id: 'grant-1', ...claims })
        .setProtectedHeader({ alg: 'ES256', typ: 'at+jwt', kid: 'k-ES256', ...header })
        .setIssuer((claims['iss'] as string | undefined) ?? ISSUER)
        .setAudience((claims['aud'] as string | undefined) ?? RESOURCE)
        .setSubject((claims['sub'] as string | undefined) ?? 'user-1')
        .setJti('jti-1')
        .setIssuedAt()
        .setExpirationTime((claims['exp'] as number | undefined) ?? '5m')
        .sign(key);
    return { authenticate, sign };
  }

  it('returns an agent actor on behalf of the user, with grant, scopes, audience and expiry', async () => {
    const { authenticate, sign } = await setup();
    const info = await authenticate(await sign());
    expect(info).toMatchObject({
      organizationId: 'org-1',
      clientId: 'client-1',
      audience: RESOURCE,
      actor: { type: 'agent', id: 'client-1', onBehalfOfUserId: 'user-1', grantId: 'grant-1' },
    });
    expect([...(info?.actor.scopes ?? [])].sort()).toEqual(['a:read', 'b:write']);
    expect(info?.expiresAt).toBeGreaterThan(Date.now() / 1000);
  });

  it('refuses a wrong audience, issuer, type, algorithm and a missing grant', async () => {
    const { authenticate, sign } = await setup();
    expect(await authenticate(await sign({ aud: 'https://other.example/mcp' }))).toBeNull();
    expect(await authenticate(await sign({ iss: 'https://evil.example/oauth' }))).toBeNull();
    expect(await authenticate(await sign({}, { typ: 'JWT' }))).toBeNull();
    expect(await authenticate(await sign({ grant_id: undefined }))).toBeNull();
    expect(await authenticate(await sign({ scope: undefined }))).toBeNull();
    // A client-credentials shaped token (sub = client) is not a person's agent.
    expect(await authenticate(await sign({ sub: 'client-1' }))).toBeNull();
    // A user without an organization.
    expect(await authenticate(await sign({ sub: 'user-2' }))).toBeNull();
  });

  it('refuses expired, tampered, unsigned, foreign-key and malformed tokens', async () => {
    const { authenticate, sign } = await setup();
    expect(await authenticate(await sign({ exp: Math.floor(Date.now() / 1000) - 5 }))).toBeNull();

    const good = await sign();
    const [h = '', p = '', s = ''] = good.split('.');
    const body = JSON.parse(Buffer.from(p, 'base64url').toString()) as Record<string, unknown>;
    const forged = Buffer.from(JSON.stringify({ ...body, scope: 'a:read b:write c:post' })).toString('base64url');
    expect(await authenticate(`${h}.${forged}.${s}`)).toBeNull();
    expect(await authenticate(`${h}.${p}.${s.slice(0, -3)}AAA`)).toBeNull();

    const none = `${Buffer.from('{"alg":"none","typ":"at+jwt"}').toString('base64url')}.${p}.`;
    expect(await authenticate(none)).toBeNull();

    const stranger = await keys();
    expect(await authenticate(await sign({}, {}, stranger.privateKey))).toBeNull();
    for (const junk of ['', 'a.b', 'a.b.c', 'x'.repeat(5000)]) expect(await authenticate(junk)).toBeNull();
  });

  it('refuses a token whose grant was revoked, even though it has not expired', async () => {
    const active = new Set(['grant-1']);
    const { authenticate, sign } = await setup({ isGrantActive: async (id) => active.has(id) });
    const token = await sign();
    expect(await authenticate(token)).not.toBeNull();
    active.delete('grant-1');
    expect(await authenticate(token)).toBeNull();
  });
});

describe('in-memory adapter', () => {
  it('stores, expires, consumes once, and revokes by grant', async () => {
    let now = 1_000_000;
    const { factory, store } = createInMemoryAdapter(() => now);
    const code = factory('AuthorizationCode');
    const refresh = factory('RefreshToken');
    const session = factory('Session');

    await code.upsert('c1', { jti: 'c1', grantId: 'g1' } as never, 60);
    await refresh.upsert('r1', { jti: 'r1', grantId: 'g1' } as never, 3600);
    await refresh.upsert('r2', { jti: 'r2', grantId: 'g2' } as never, 3600);
    await session.upsert('s1', { jti: 's1', uid: 'uid-1' } as never, 3600);

    expect(await code.find('c1')).toMatchObject({ jti: 'c1' });
    expect(await session.findByUid('uid-1')).toMatchObject({ jti: 's1' });
    expect(await code.find('missing')).toBeUndefined();

    await code.consume('c1');
    expect(await code.find('c1')).toMatchObject({ consumed: expect.any(Number) });
    await expect(code.consume('c1')).rejects.toThrow(/already consumed/);

    // Models are separate namespaces.
    expect(await refresh.find('c1')).toBeUndefined();

    await refresh.revokeByGrantId('g1');
    expect(await code.find('c1')).toBeUndefined();
    expect(await refresh.find('r1')).toBeUndefined();
    expect(await refresh.find('r2')).toMatchObject({ jti: 'r2' });

    now += 61_000;
    expect(store.size()).toBe(2);
    now += 3_600_000;
    expect(await refresh.find('r2')).toBeUndefined();
    expect(await session.findByUid('uid-1')).toBeUndefined();
    expect(store.size()).toBe(0);
  });

  it('does not share state between payload copies', async () => {
    const { factory } = createInMemoryAdapter();
    const model = factory('Grant');
    const payload = { jti: 'g', resources: { a: 'x' } };
    await model.upsert('g', payload as never, 60);
    payload.resources.a = 'changed';
    expect(await model.find('g')).toMatchObject({ resources: { a: 'x' } });
  });
});

describe('helpers', () => {
  it('escapes HTML in everything shown on the pages', () => {
    expect(escapeHtml(`<img src=x onerror="a('b')">&`)).toBe('&lt;img src=x onerror=&quot;a(&#39;b&#39;)&quot;&gt;&amp;');
  });

  it('compares secrets of different lengths without throwing', () => {
    expect(constantTimeEqual('abc', 'abc')).toBe(true);
    expect(constantTimeEqual('abc', 'abcd')).toBe(false);
    expect(constantTimeEqual('', 'x')).toBe(false);
  });

  it('builds the scope catalog from the registry', () => {
    const registry = new CommandRegistry();
    const make = (name: string, scope: string, risk: 'read' | 'draft') =>
      defineCommand({ name, description: name, input: z.object({}), output: z.object({}), scope, risk, ...(risk === 'draft' && { inverse: 'x.read' }), handler: () => ({}) });
    registry.register(make('x.write', 'x:write', 'draft'));
    registry.register(make('x.read', 'x:read', 'read'));
    registry.register(make('x.list', 'x:read', 'read'));
    expect(scopeCatalog(registry).map((i) => [i.scope, i.commands.map((c) => c.name)])).toEqual([
      ['x:read', ['x.list', 'x.read']],
      ['x:write', ['x.write']],
    ]);
  });
});

describe('host validation and HTTPS cookie/HSTS hardening', () => {
  const cleanups: Array<() => Promise<void>> = [];
  afterEach(async () => {
    while (cleanups.length > 0) await cleanups.pop()?.();
  });

  it('rejects a forged X-Forwarded-Host even when Host matches expectedHost', () => {
    expect(isRequestHostAllowed({ headers: { host: 'marie.example', 'x-forwarded-host': 'evil.example' } }, 'marie.example', true)).toBe(false);
    expect(isRequestHostAllowed({ headers: { host: 'marie.example', 'x-forwarded-host': 'evil.example, marie.example' } }, 'marie.example', true)).toBe(false);
    expect(isRequestHostAllowed({ headers: { host: 'marie.example', 'x-forwarded-host': 'marie.example, evil.example' } }, 'marie.example', true)).toBe(false);
    expect(isRequestHostAllowed({ headers: { host: 'marie.example', 'x-forwarded-host': '' } }, 'marie.example', true)).toBe(false);
    expect(isRequestHostAllowed({ headers: { host: 'marie.example', 'x-forwarded-host': ['marie.example', 'evil.example'] } }, 'marie.example', true)).toBe(false);
    expect(isRequestHostAllowed({ headers: { host: '127.0.0.1:3940', 'x-forwarded-host': 'MARIE.EXAMPLE' } }, 'marie.example', true)).toBe(true);
    expect(isRequestHostAllowed({ headers: { host: 'marie.example' } }, 'marie.example', true)).toBe(true);
    expect(isRequestHostAllowed({ headers: { host: 'evil.example' } }, 'marie.example', true)).toBe(false);

    // Without trustProxy, X-Forwarded-Host is ignored by Koa so Host is authoritative.
    expect(isRequestHostAllowed({ headers: { host: 'evil.example', 'x-forwarded-host': 'marie.example' } }, 'marie.example', false)).toBe(false);
    expect(isRequestHostAllowed({ headers: { host: 'marie.example', 'x-forwarded-host': 'evil.example' } }, 'marie.example', false)).toBe(true);
  });

  async function startHttpAuth(issuer: string, extra: { trustProxy?: boolean; cookieKeys?: string[]; csrfKeys?: Buffer[]; adapter?: ReturnType<typeof createInMemoryAdapter>['factory']; login?: SessionLogin } = {}) {
    const registry = new CommandRegistry();
    for (const [name, scope, risk] of [['demo.write', 'demo:write', 'draft'], ['demo.admin', 'demo:admin', 'irreversible']] as const) {
      registry.register(defineCommand({ name, description: name, input: z.object({}), output: z.object({}), scope, risk, handler: () => ({}) }));
    }
    registry.register(
      defineCommand({
        name: 'demo.read',
        description: 'Read demo',
        input: z.object({}),
        output: z.object({}),
        scope: 'demo:read',
        risk: 'read',
        handler: () => ({}),
      }),
    );
    const auth = await createAuthorizationServer({
      issuer,
      resource: `${new URL(issuer).origin}/mcp`,
      registry,
      staticClients: [{ clientId: 'c1', clientName: 'Test Client', redirectUris: ['http://127.0.0.1:43111/cb'] }],
      ...(extra.login === undefined ? { user: { id: 'u1', displayName: 'User', password: 'secret-password' } } : {}),
      organizationIdFor: () => 'org-1',
      ...extra,
    });
    const server = createServer((req, res) => {
      void auth.handle(req, res).then((handled) => {
        if (!handled) {
          res.writeHead(404).end();
        }
      });
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    cleanups.push(() => new Promise((resolve) => server.close(() => resolve())));
    const addr = server.address();
    const port = typeof addr === 'object' && addr !== null ? addr.port : 0;
    return { auth, baseUrl: `http://127.0.0.1:${port}` };
  }

  function pkce() {
    const verifier = randomBytes(32).toString('base64url');
    const challenge = createHash('sha256').update(verifier).digest('base64url');
    return { verifier, challenge };
  }

  async function sendHttp(
    urlString: string,
    options: { method?: string; headers?: Record<string, string>; body?: string } = {},
  ): Promise<{ status: number; headers: Record<string, string | string[] | undefined>; setCookies: string[]; text: string }> {
    const url = new URL(urlString);
    return new Promise((resolve, reject) => {
      const req = httpRequest(
        {
          hostname: url.hostname,
          port: url.port,
          path: url.pathname + url.search,
          method: options.method ?? 'GET',
          headers: options.headers,
        },
        (res) => {
          const chunks: Buffer[] = [];
          res.on('data', (chunk: Buffer) => chunks.push(chunk));
          res.on('end', () => {
            const setCookies = Array.isArray(res.headers['set-cookie'])
              ? res.headers['set-cookie']
              : res.headers['set-cookie'] !== undefined
                ? [res.headers['set-cookie']]
                : [];
            resolve({
              status: res.statusCode ?? 0,
              headers: res.headers,
              setCookies,
              text: Buffer.concat(chunks).toString('utf8'),
            });
          });
        },
      );
      req.on('error', reject);
      if (options.body !== undefined) req.write(options.body);
      req.end();
    });
  }

  it('rejects forged X-Forwarded-Host on discovery, sets Secure cookies and HSTS over HTTPS', async () => {
    const cookieKeys = [randomBytes(32).toString('hex')];
    const csrfKeys = [randomBytes(32)];
    const { baseUrl } = await startHttpAuth('https://marie.example/oauth', { trustProxy: true, cookieKeys, csrfKeys });

    const forged = await sendHttp(`${baseUrl}/.well-known/oauth-authorization-server/oauth`, {
      headers: { host: 'marie.example', 'x-forwarded-host': 'evil.example', 'x-forwarded-proto': 'https' },
    });
    expect(forged.status).toBe(421);
    expect(forged.headers['strict-transport-security']).toBe('max-age=31536000');

    const discovery = await sendHttp(`${baseUrl}/.well-known/oauth-authorization-server/oauth`, {
      headers: { host: '127.0.0.1:3940', 'x-forwarded-host': 'marie.example', 'x-forwarded-proto': 'https' },
    });
    expect(discovery.status).toBe(200);
    expect(discovery.headers['strict-transport-security']).toBe('max-age=31536000');
    const metadata = JSON.parse(discovery.text) as { issuer: string; authorization_endpoint: string };
    expect(metadata.issuer).toBe('https://marie.example/oauth');
    expect(metadata.authorization_endpoint).toBe('https://marie.example/oauth/auth');

    const { challenge } = pkce();
    const authParams = new URLSearchParams({
      response_type: 'code',
      client_id: 'c1',
      redirect_uri: 'http://127.0.0.1:43111/cb',
      scope: 'demo:read',
      resource: 'https://marie.example/mcp',
      state: 'st1',
      code_challenge: challenge,
      code_challenge_method: 'S256',
    });
    const authRes = await sendHttp(`${baseUrl}/oauth/auth?${authParams.toString()}`, {
      headers: { host: 'marie.example', 'x-forwarded-host': 'marie.example', 'x-forwarded-proto': 'https' },
    });
    expect(authRes.status).toBe(303);
    expect(authRes.headers['strict-transport-security']).toBe('max-age=31536000');
    const authCookies = authRes.setCookies;
    const interactionCookie = authCookies.find((c) => c.startsWith('_interaction='));
    const resumeCookie = authCookies.find((c) => c.startsWith('_interaction_resume='));
    expect(interactionCookie).toMatch(/;\s*secure\b/iu);
    expect(resumeCookie).toMatch(/;\s*secure\b/iu);

    const interactionLocation = authRes.headers['location'] as string;
    const interactionPath = new URL(interactionLocation, 'https://marie.example').pathname;
    const cookieHeader = authCookies.map((c) => c.split(';')[0]).join('; ');

    const langRes = await sendHttp(`${baseUrl}${interactionPath}?lang=en`, {
      headers: { host: 'marie.example', 'x-forwarded-host': 'marie.example', 'x-forwarded-proto': 'https', cookie: cookieHeader },
    });
    expect(langRes.status).toBe(200);
    expect(langRes.headers['strict-transport-security']).toBe('max-age=31536000');
    const langCookie = langRes.setCookies.find((c) => c.startsWith('marie_lang='));
    expect(langCookie).toMatch(/;\s*Secure\b/u);

    const csrf = /name="csrf" value="([^"]+)"/.exec(langRes.text)?.[1] as string;
    const loginBody = new URLSearchParams({ csrf, username: 'u1', password: 'secret-password' }).toString();
    const loginRes = await sendHttp(`${baseUrl}${interactionPath}/login`, {
      method: 'POST',
      headers: {
        host: 'marie.example',
        'x-forwarded-host': 'marie.example',
        'x-forwarded-proto': 'https',
        origin: 'https://marie.example',
        'sec-fetch-site': 'same-origin',
        'content-type': 'application/x-www-form-urlencoded',
        'content-length': String(Buffer.byteLength(loginBody)),
        cookie: cookieHeader,
      },
      body: loginBody,
    });
    expect(loginRes.status).toBe(303);

    const resumeLocation = loginRes.headers['location'] as string;
    const resumePath = new URL(resumeLocation, 'https://marie.example').pathname;
    const updatedCookieHeader = [
      ...new Map([...authCookies, ...loginRes.setCookies].map((c) => [c.split('=')[0], c.split(';')[0]])).values(),
    ].join('; ');
    const resumeRes = await sendHttp(`${baseUrl}${resumePath}`, {
      headers: { host: 'marie.example', 'x-forwarded-host': 'marie.example', 'x-forwarded-proto': 'https', cookie: updatedCookieHeader },
    });
    expect(resumeRes.status).toBe(303);
    const sessionCookie = resumeRes.setCookies.find((c) => c.startsWith('_session='));
    expect(sessionCookie).toMatch(/;\s*secure\b/iu);
  });

  it('select all / select none re-render the consent page without finishing it, and never tick a scope the role may not grant', async () => {
    const login: SessionLogin = {
      current: async () => ({
        userId: 'u1',
        displayName: 'User',
        organizationId: 'org-1',
        organizationName: 'Org',
        role: 'member',
        offerableScopes: new Set(['demo:read', 'demo:write']),
      }),
      password: async () => ({ ok: false, status: 401, message: 'no' }),
      secondFactor: async () => ({ ok: false, status: 401, message: 'no' }),
      recordGrant: async () => undefined,
    };
    const csrfKeys = [randomBytes(32)];
    const { baseUrl } = await startHttpAuth('http://localhost:3940/oauth', { login, csrfKeys });
    const jar = new Map<string, string>();
    const take = (cookies: string[]) => cookies.forEach((c) => jar.set(c.split('=')[0] as string, c.split(';')[0] as string));
    const cookie = () => [...jar.values()].join('; ');
    const get = async (location: string) => {
      const target = new URL(location, 'http://localhost:3940');
      const r = await sendHttp(`${baseUrl}${target.pathname}${target.search}`, { headers: { host: 'localhost:3940', cookie: cookie() } });
      take(r.setCookies);
      return r;
    };
    const authParams = new URLSearchParams({
      response_type: 'code',
      client_id: 'c1',
      redirect_uri: 'http://127.0.0.1:43111/cb',
      scope: 'demo:read demo:write demo:admin',
      resource: 'http://localhost:3940/mcp',
      state: 'st1',
      code_challenge: pkce().challenge,
      code_challenge_method: 'S256',
    });
    let r = await get(`/oauth/auth?${authParams.toString()}`);
    for (let i = 0; i < 6 && r.status === 303; i += 1) {
      const next = r.headers['location'] as string;
      if (next.startsWith('http://127.0.0.1:43111')) break;
      r = await get(next);
    }
    expect(r.status).toBe(200);
    expect(r.text).toContain('value="select_all"');
    // Enter in the form submits the first submit button: that must be "approve", not "select_all".
    expect(r.text.indexOf('value="approve"')).toBeLessThan(r.text.indexOf('value="select_all"'));
    const interactionPath = new URL(
      /action="([^"]+)"/.exec(r.text)?.[1]?.replaceAll('&#x2F;', '/').replaceAll('&amp;', '&') ?? '',
      baseUrl,
    ).pathname;

    const post = async (page: string, decision: string) => {
      const csrf = /name="csrf" value="([^"]+)"/.exec(page)?.[1] as string;
      const body = new URLSearchParams({ csrf, decision, scope: 'demo:read' }).toString();
      const res = await sendHttp(`${baseUrl}${interactionPath}`, {
        method: 'POST',
        headers: {
          host: 'localhost:3940',
          origin: 'http://localhost:3940',
          'sec-fetch-site': 'same-origin',
          'content-type': 'application/x-www-form-urlencoded',
          'content-length': String(Buffer.byteLength(body)),
          cookie: cookie(),
        },
        body,
      });
      take(res.setCookies);
      return res;
    };
    const toolsOf = (html: string) => /<div class="scope-tools">.*?<\/div>/su.exec(html)?.[0] ?? '';
    const inputOf = (html: string, scope: string) => new RegExp(`<input[^>]*value="${scope}"[^>]*>`, 'u').exec(html)?.[0] ?? '';

    // Default: only the read-only scope is ticked.
    expect(inputOf(r.text, 'demo:read')).toContain('checked');
    expect(inputOf(r.text, 'demo:write')).not.toContain('checked');
    expect(toolsOf(r.text)).toContain('select_all');
    expect(toolsOf(r.text)).not.toContain('class="primary"');

    const all = await post(r.text, 'select_all');
    expect(all.status).toBe(200);
    expect(inputOf(all.text, 'demo:read')).toContain('checked');
    expect(inputOf(all.text, 'demo:write')).toContain('checked');
    expect(inputOf(all.text, 'demo:admin')).not.toContain('checked');
    expect(inputOf(all.text, 'demo:admin')).toContain('disabled');
    expect(toolsOf(all.text)).toContain('<button type="submit" name="decision" value="approve" class="primary">');

    const none = await post(all.text, 'select_none');
    expect(none.status).toBe(200);
    for (const scope of ['demo:read', 'demo:write', 'demo:admin']) expect(inputOf(none.text, scope)).not.toContain('checked');
    expect(inputOf(none.text, 'demo:admin')).toContain('disabled');
    expect(toolsOf(none.text)).not.toContain('class="primary"');

    // The interaction is still open: a missing CSRF token is still refused.
    const noCsrf = await sendHttp(`${baseUrl}${interactionPath}`, {
      method: 'POST',
      headers: { host: 'localhost:3940', origin: 'http://localhost:3940', 'sec-fetch-site': 'same-origin', 'content-type': 'application/x-www-form-urlencoded', cookie: cookie() },
      body: 'decision=select_all',
    });
    expect(noCsrf.status).toBeGreaterThanOrEqual(400);
  });

  it('shows the granted scopes again when a connected client authorizes once more, and gives exactly the ticked ones', async () => {
    const recorded: string[][] = [];
    const login: SessionLogin = {
      current: async () => ({
        userId: 'u1',
        displayName: 'User',
        organizationId: 'org-1',
        organizationName: 'Org',
        role: 'member',
        offerableScopes: new Set(['demo:read', 'demo:write']),
      }),
      password: async () => ({ ok: false, status: 401, message: 'no' }),
      secondFactor: async () => ({ ok: false, status: 401, message: 'no' }),
      recordGrant: async (input) => {
        recorded.push(input.scopes);
      },
    };
    const { baseUrl } = await startHttpAuth('http://localhost:3940/oauth', { login, csrfKeys: [randomBytes(32)] });
    const jar = new Map<string, string>();
    const take = (cookies: string[]) => cookies.forEach((c) => jar.set(c.split('=')[0] as string, c.split(';')[0] as string));
    const cookie = () => [...jar.values()].join('; ');
    const get = async (location: string) => {
      const target = new URL(location, 'http://localhost:3940');
      const r = await sendHttp(`${baseUrl}${target.pathname}${target.search}`, { headers: { host: 'localhost:3940', cookie: cookie() } });
      take(r.setCookies);
      return r;
    };
    const inputOf = (html: string, scope: string) => new RegExp(`<input[^>]*value="${scope}"[^>]*>`, 'u').exec(html)?.[0] ?? '';
    /** Starts an authorization and follows it to the consent page (200) or the end (the redirect with the code). */
    const authorize = async (verifier: { challenge: string }) => {
      const params = new URLSearchParams({
        response_type: 'code',
        client_id: 'c1',
        redirect_uri: 'http://127.0.0.1:43111/cb',
        scope: 'demo:read demo:write',
        resource: 'http://localhost:3940/mcp',
        state: 'st1',
        code_challenge: verifier.challenge,
        code_challenge_method: 'S256',
      });
      let r = await get(`/oauth/auth?${params.toString()}`);
      for (let i = 0; i < 6 && r.status === 303; i += 1) {
        const next = r.headers['location'] as string;
        if (next.startsWith('http://127.0.0.1:43111')) break;
        r = await get(next);
      }
      return r;
    };
    const approve = async (page: string, scopes: string[]) => {
      const interactionPath = new URL(/action="([^"]+)"/.exec(page)?.[1]?.replaceAll('&#x2F;', '/').replaceAll('&amp;', '&') ?? '', baseUrl).pathname;
      const csrf = /name="csrf" value="([^"]+)"/.exec(page)?.[1] as string;
      const body = new URLSearchParams([['csrf', csrf], ['decision', 'approve'], ...scopes.map((scope) => ['scope', scope] as [string, string])]).toString();
      const res = await sendHttp(`${baseUrl}${interactionPath}`, {
        method: 'POST',
        headers: {
          host: 'localhost:3940',
          origin: 'http://localhost:3940',
          'sec-fetch-site': 'same-origin',
          'content-type': 'application/x-www-form-urlencoded',
          'content-length': String(Buffer.byteLength(body)),
          cookie: cookie(),
        },
        body,
      });
      take(res.setCookies);
      let r = res;
      for (let i = 0; i < 6 && r.status === 303; i += 1) {
        const next = r.headers['location'] as string;
        if (next.startsWith('http://127.0.0.1:43111')) return next;
        r = await get(next);
      }
      throw new Error(`no redirect with a code (status ${r.status})`);
    };
    const scopesOfToken = async (redirect: string, verifier: string) => {
      const code = new URL(redirect).searchParams.get('code') ?? '';
      const body = new URLSearchParams({
        grant_type: 'authorization_code',
        code,
        code_verifier: verifier,
        client_id: 'c1',
        redirect_uri: 'http://127.0.0.1:43111/cb',
        resource: 'http://localhost:3940/mcp',
      }).toString();
      const res = await sendHttp(`${baseUrl}/oauth/token`, {
        method: 'POST',
        headers: { host: 'localhost:3940', 'content-type': 'application/x-www-form-urlencoded', 'content-length': String(Buffer.byteLength(body)) },
        body,
      });
      expect(res.status).toBe(200);
      const token = (JSON.parse(res.text) as { access_token: string }).access_token;
      const payload = JSON.parse(Buffer.from(token.split('.')[1] as string, 'base64url').toString('utf8')) as { scope: string };
      return payload.scope.split(' ').sort();
    };

    // First connection: both scopes ticked.
    const first = pkce();
    const page1 = await authorize(first);
    expect(page1.status).toBe(200);
    expect(page1.text).not.toContain('schon verbunden');
    expect(await scopesOfToken(await approve(page1.text, ['demo:read', 'demo:write']), first.verifier)).toEqual(['demo:read', 'demo:write']);

    // Again with the same client: the page lists what is granted, ticked, and can be approved.
    const second = pkce();
    const page2 = await authorize(second);
    expect(page2.status).toBe(200);
    expect(page2.text).toContain('schon verbunden');
    expect(page2.text).toContain('value="approve"');
    expect(inputOf(page2.text, 'demo:read')).toContain('checked');
    expect(inputOf(page2.text, 'demo:write')).toContain('checked');
    expect(await scopesOfToken(await approve(page2.text, ['demo:read', 'demo:write']), second.verifier)).toEqual(['demo:read', 'demo:write']);

    // A third time, one granted scope unticked: it is gone from the token, and the grant record follows.
    const third = pkce();
    const page3 = await authorize(third);
    expect(page3.status).toBe(200);
    expect(inputOf(page3.text, 'demo:write')).toContain('checked');
    expect(await scopesOfToken(await approve(page3.text, ['demo:read']), third.verifier)).toEqual(['demo:read']);
    expect(recorded.at(-1)).toEqual(['demo:read']);

    // And the scope can be given back the next time.
    const fourth = pkce();
    const page4 = await authorize(fourth);
    expect(page4.status).toBe(200);
    expect(inputOf(page4.text, 'demo:read')).toContain('checked');
    expect(inputOf(page4.text, 'demo:write')).not.toContain('checked');
    expect(await scopesOfToken(await approve(page4.text, ['demo:read', 'demo:write']), fourth.verifier)).toEqual(['demo:read', 'demo:write']);

    // A read-only scope the person unticked is not ticked again on the next reconnect; the granted one is.
    const fifth = pkce();
    const page5 = await authorize(fifth);
    expect(await scopesOfToken(await approve(page5.text, ['demo:write']), fifth.verifier)).toEqual(['demo:write']);
    const sixth = pkce();
    const page6 = await authorize(sixth);
    expect(page6.status).toBe(200);
    expect(inputOf(page6.text, 'demo:write')).toContain('checked');
    expect(inputOf(page6.text, 'demo:read')).not.toContain('checked');
  });

  it('keeps cookies without Secure and omits HSTS on http://localhost dev issuers, and supports CSRF key rotation', async () => {
    const adapter = createInMemoryAdapter().factory;
    const oldCookieKey = randomBytes(32).toString('hex');
    const oldCsrfKey = randomBytes(32);
    const first = await startHttpAuth('http://localhost:3940/oauth', { cookieKeys: [oldCookieKey], csrfKeys: [oldCsrfKey], adapter });

    const { challenge } = pkce();
    const authParams = new URLSearchParams({
      response_type: 'code',
      client_id: 'c1',
      redirect_uri: 'http://127.0.0.1:43111/cb',
      scope: 'demo:read',
      resource: 'http://localhost:3940/mcp',
      state: 'st2',
      code_challenge: challenge,
      code_challenge_method: 'S256',
    });
    const authRes = await sendHttp(`${first.baseUrl}/oauth/auth?${authParams.toString()}`, {
      headers: { host: 'localhost:3940' },
    });
    expect(authRes.status).toBe(303);
    expect(authRes.headers['strict-transport-security']).toBeUndefined();
    const authCookies = authRes.setCookies;
    for (const c of authCookies) expect(c).not.toMatch(/;\s*secure\b/iu);

    const interactionPath = new URL(authRes.headers['location'] as string, 'http://localhost:3940').pathname;
    const cookieHeader = authCookies.map((c) => c.split(';')[0]).join('; ');
    const loginPage = await sendHttp(`${first.baseUrl}${interactionPath}?lang=de-AT`, {
      headers: { host: 'localhost:3940', cookie: cookieHeader },
    });
    expect(loginPage.headers['strict-transport-security']).toBeUndefined();
    expect(loginPage.setCookies.find((c) => c.startsWith('marie_lang='))).not.toMatch(/;\s*Secure\b/u);
    const csrf = /name="csrf" value="([^"]+)"/.exec(loginPage.text)?.[1] as string;

    // Rotate both cookie and CSRF keys while preserving the old keys as fallbacks.
    const newCookieKey = randomBytes(32).toString('hex');
    const newCsrfKey = randomBytes(32);
    const rotated = await startHttpAuth('http://localhost:3940/oauth', {
      cookieKeys: [newCookieKey, oldCookieKey],
      csrfKeys: [newCsrfKey, oldCsrfKey],
      adapter,
    });

    const loginBody = new URLSearchParams({ csrf, username: 'u1', password: 'secret-password' }).toString();
    const loginPost = await sendHttp(`${rotated.baseUrl}${interactionPath}/login`, {
      method: 'POST',
      headers: {
        host: 'localhost:3940',
        origin: 'http://localhost:3940',
        'sec-fetch-site': 'same-origin',
        'content-type': 'application/x-www-form-urlencoded',
        'content-length': String(Buffer.byteLength(loginBody)),
        cookie: cookieHeader,
      },
      body: loginBody,
    });
    expect(loginPost.status).toBe(303);
  });

  it('returns 400 with security headers for a malformed request URL instead of throwing', async () => {
    const server = await createAuthorizationServer({
      issuer: ISSUER,
      resource: RESOURCE,
      registry: new CommandRegistry(),
      staticClients: [],
      adapter: createInMemoryAdapter().factory,
      user: { id: 'u1', displayName: 'User', password: 'secret-password' },
    });
    const headers: Record<string, string | string[]> = {};
    let statusCode = 0;
    let body = '';
    const res = {
      writeHead: (code: number, hdrs: Record<string, string | string[]> = {}) => {
        statusCode = code;
        Object.assign(headers, hdrs);
        return res;
      },
      end: (chunk?: unknown) => {
        if (chunk !== undefined) body += String(chunk);
        return res;
      },
    } as never;
    const handled = await server.handle({ url: 'http://[bad', headers: { host: 'auth.example.test' }, socket: {} } as never, res);
    expect(handled).toBe(true);
    expect(statusCode).toBe(400);
    expect(body).toContain('Bad request');
    expect(headers['X-Content-Type-Options']).toBe('nosniff');
  });
});
