import { describe, expect, it } from 'vitest';
import {
  allowedOriginsOf,
  apiSecurityHeaders,
  checkCrossSite,
  clearedSessionCookie,
  clientAddress,
  contentDisposition,
  isSecureRequest,
  parseCookies,
  sessionCookie,
  sessionTokenOf,
  type CrossSiteInput,
} from './security.js';

const ORIGIN = 'https://marie.example';
const base: CrossSiteInput = {
  method: 'POST',
  origin: ORIGIN,
  secFetchSite: 'same-origin',
  customHeader: '1',
  hasSessionCookie: true,
  allowedOrigins: new Set([ORIGIN]),
};
const verdict = (change: Partial<CrossSiteInput>) => checkCrossSite({ ...base, ...change }).ok;

describe('cross-site rule for state-changing requests', () => {
  it('accepts a same-origin request with the custom header', () => {
    expect(verdict({})).toBe(true);
  });

  it('does not check requests that change nothing', () => {
    expect(verdict({ method: 'GET', customHeader: undefined, origin: 'https://evil.example', secFetchSite: 'cross-site' })).toBe(true);
  });

  it('always needs the custom header', () => {
    expect(verdict({ customHeader: undefined })).toBe(false);
    expect(verdict({ customHeader: '0' })).toBe(false);
    expect(verdict({ customHeader: undefined, hasSessionCookie: false, origin: undefined, secFetchSite: undefined })).toBe(false);
  });

  it('refuses any Sec-Fetch-Site other than same-origin', () => {
    for (const site of ['cross-site', 'same-site', 'none']) expect(verdict({ secFetchSite: site }), site).toBe(false);
  });

  it('refuses another origin and accepts only the configured one', () => {
    expect(verdict({ origin: 'https://evil.example', secFetchSite: undefined })).toBe(false);
    expect(verdict({ origin: 'http://marie.example', secFetchSite: undefined })).toBe(false);
    expect(verdict({ origin: ORIGIN, secFetchSite: undefined })).toBe(true);
  });

  it('accepts the opaque null origin only together with Sec-Fetch-Site: same-origin (the bug found with a real browser)', () => {
    expect(verdict({ origin: 'null', secFetchSite: 'same-origin' })).toBe(true);
    expect(verdict({ origin: 'null', secFetchSite: undefined })).toBe(false);
    expect(verdict({ origin: 'null', secFetchSite: undefined, hasSessionCookie: false })).toBe(false);
    expect(verdict({ origin: 'null', secFetchSite: 'cross-site' })).toBe(false);
  });

  it('lets a client without a cookie omit both headers, and refuses one that carries the session cookie', () => {
    expect(verdict({ origin: undefined, secFetchSite: undefined, hasSessionCookie: false })).toBe(true);
    expect(verdict({ origin: undefined, secFetchSite: undefined, hasSessionCookie: true })).toBe(false);
    // Sec-Fetch-Site alone is enough when it says same-origin
    expect(verdict({ origin: undefined, secFetchSite: 'same-origin', hasSessionCookie: true })).toBe(true);
  });
});

describe('cookies', () => {
  it('sets HttpOnly, SameSite=Strict, Path=/ and Secure on https, with the __Host- prefix', () => {
    const cookie = sessionCookie('abc', { secure: true, maxAgeSeconds: 100 });
    expect(cookie).toBe('__Host-marie_session=abc; Path=/; HttpOnly; SameSite=Strict; Max-Age=100; Secure');
    expect(cookie).not.toMatch(/Domain/u);
  });

  it('works on plain http for a localhost first start: no Secure, no prefix', () => {
    const cookie = sessionCookie('abc', { secure: false, maxAgeSeconds: 100 });
    expect(cookie).toBe('marie_session=abc; Path=/; HttpOnly; SameSite=Strict; Max-Age=100');
    expect(clearedSessionCookie({ secure: false })).toMatch(/^marie_session=; .*Max-Age=0$/u);
  });

  it('reads the token from the cookie header, the __Host- cookie first', () => {
    expect(sessionTokenOf('a=1; marie_session=plain; b=2')).toBe('plain');
    expect(sessionTokenOf('marie_session=plain; __Host-marie_session=secure')).toBe('secure');
    expect(sessionTokenOf('other=1')).toBeUndefined();
    expect(sessionTokenOf('marie_session=')).toBeUndefined();
    expect(sessionTokenOf(undefined)).toBeUndefined();
    expect(parseCookies('x=1; x=2').get('x')).toBe('1');
  });
});

const request = (headers: Record<string, string>, remote: string, encrypted = false) =>
  ({ headers, socket: { remoteAddress: remote, encrypted } }) as unknown as Parameters<typeof clientAddress>[0];

describe('client address and transport', () => {
  it('uses the peer address when no proxy is trusted and ignores forwarding headers', () => {
    expect(clientAddress(request({ 'x-forwarded-for': '1.2.3.4' }, '10.0.0.1'), 0)).toBe('10.0.0.1');
    expect(clientAddress(request({}, '::ffff:192.0.2.7'), 0)).toBe('192.0.2.7');
  });

  it('takes the entry the trusted proxy appended, counted from the right, so a forged left part does not count', () => {
    const forged = request({ 'x-forwarded-for': '6.6.6.6, 203.0.113.9' }, '10.0.0.1');
    expect(clientAddress(forged, 1)).toBe('203.0.113.9');
    expect(clientAddress(request({ 'x-forwarded-for': '203.0.113.9, 10.1.1.1' }, '10.0.0.1'), 2)).toBe('203.0.113.9');
    expect(clientAddress(request({ 'x-forwarded-for': 'garbage' }, '10.0.0.1'), 1)).toBe('10.0.0.1');
    expect(clientAddress(request({}, '10.0.0.1'), 1)).toBe('10.0.0.1');
  });

  it('keys IPv6 clients by their /64', () => {
    const a = clientAddress(request({}, '2001:db8:1:2:aaaa:bbbb:cccc:dddd'), 0);
    const b = clientAddress(request({}, '2001:db8:1:2:1::9'), 0);
    expect(a).toBe('2001:db8:1:2::/64');
    expect(b).toBe(a);
  });

  it('decides about https from the public origin, the socket or a trusted proxy', () => {
    expect(isSecureRequest(request({}, '1.1.1.1'), { trustedProxies: 0, publicOrigin: undefined })).toBe(false);
    expect(isSecureRequest(request({}, '1.1.1.1'), { trustedProxies: 0, publicOrigin: 'https://marie.example' })).toBe(true);
    expect(isSecureRequest(request({}, '1.1.1.1', true), { trustedProxies: 0, publicOrigin: undefined })).toBe(true);
    expect(isSecureRequest(request({ 'x-forwarded-proto': 'https' }, '1.1.1.1'), { trustedProxies: 0, publicOrigin: undefined })).toBe(false);
    expect(isSecureRequest(request({ 'x-forwarded-proto': 'https' }, '1.1.1.1'), { trustedProxies: 1, publicOrigin: undefined })).toBe(true);
  });

  it('allows the configured origin, or else the one the request was addressed to', () => {
    expect([...allowedOriginsOf(request({ host: 'evil.example' }, '1.1.1.1'), { trustedProxies: 0, publicOrigin: ORIGIN })]).toEqual([ORIGIN]);
    expect([...allowedOriginsOf(request({ host: '127.0.0.1:3940' }, '127.0.0.1'), { trustedProxies: 0, publicOrigin: undefined })]).toEqual(['http://127.0.0.1:3940']);
  });
});

describe('response headers and file names', () => {
  it('sends the same protective headers as the authorization server on every API response', () => {
    const headers = apiSecurityHeaders({ secure: false });
    expect(headers).toMatchObject({
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      'X-Frame-Options': 'DENY',
      'Referrer-Policy': 'same-origin',
      'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
    });
    expect(headers).not.toHaveProperty('Strict-Transport-Security');
    expect(apiSecurityHeaders({ secure: true })['Strict-Transport-Security']).toBeDefined();
  });

  it('builds a Content-Disposition that cannot end its quoted string or inject a header', () => {
    const value = contentDisposition('attachment', 'Rechnung "Äpfel"\r\nSet-Cookie: x=1.pdf');
    expect(value).not.toMatch(/[\r\n]/u);
    expect(value).toMatch(/^attachment; filename="[A-Za-z0-9._ -]*"; filename\*=UTF-8''[A-Za-z0-9%._-]+$/u);
    expect(contentDisposition('inline', 'Rechnung Äpfel.pdf')).toContain("filename*=UTF-8''Rechnung%20%C3%84pfel.pdf");
  });
});
