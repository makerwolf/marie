import { CommandRegistry, defineCommand } from '@marie/core';
import { SignJWT, createLocalJWKSet, exportJWK, generateKeyPair, type JWK } from 'jose';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { constantTimeEqual, escapeHtml } from './interactions.js';
import { createInMemoryAdapter } from './memory-adapter.js';
import { scopeCatalog } from './scopes.js';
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
