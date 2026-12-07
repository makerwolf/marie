/**
 * The HTTP-level rules of the API that do not depend on the database: response headers, the cross-site request
 * check, cookies and the client address. Pure functions over header values, so they are unit-tested without a server.
 */
import type { IncomingMessage } from 'node:http';
import { isIP } from 'node:net';

/** Header every state-changing request must carry. A cross-site form or a simple cross-site fetch cannot add it. */
export const REQUEST_HEADER = 'x-marie-request';

export const STATE_CHANGING_METHODS: ReadonlySet<string> = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

/**
 * Headers of every API response. `Referrer-Policy: same-origin` and not `no-referrer`: with `no-referrer`, browsers send
 * `Origin: null` on same-origin posts (the real-browser bug of spike 0013). The CSP is the strictest there is, which is
 * right for JSON: nothing in a JSON response may load or run anything.
 */
export function apiSecurityHeaders(options: { readonly secure: boolean }): Record<string, string> {
  return {
    'Cache-Control': 'no-store',
    Pragma: 'no-cache',
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Referrer-Policy': 'same-origin',
    'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
    'Cross-Origin-Resource-Policy': 'same-origin',
    'Cross-Origin-Opener-Policy': 'same-origin',
    ...(options.secure && { 'Strict-Transport-Security': 'max-age=31536000' }),
  };
}

/**
 * Headers of the static web app (HTML, scripts, styles). Strict: everything from this origin only, no inline script.
 * The frontend step may need to adjust `style-src` (inline styles) and `frame-src` / `object-src` for the document viewer.
 */
export function staticSecurityHeaders(options: { readonly secure: boolean }): Record<string, string> {
  return {
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Referrer-Policy': 'same-origin',
    'Content-Security-Policy':
      "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data: blob:; font-src 'self'; connect-src 'self'; " +
      "frame-src 'self'; object-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
    'Cross-Origin-Opener-Policy': 'same-origin',
    ...(options.secure && { 'Strict-Transport-Security': 'max-age=31536000' }),
  };
}

export type CrossSiteVerdict = { readonly ok: true } | { readonly ok: false; readonly why: string };

export interface CrossSiteInput {
  readonly method: string;
  readonly origin: string | undefined;
  readonly secFetchSite: string | undefined;
  readonly customHeader: string | undefined;
  readonly hasSessionCookie: boolean;
  /** Origins this server is reached at (the configured public origin, or the one derived from the request). */
  readonly allowedOrigins: ReadonlySet<string>;
}

/**
 * The cross-site rule for a state-changing request (GET and HEAD change nothing and are not checked).
 *
 *  1. The custom header must be present: a plain cross-site form cannot add it, a cross-site `fetch` that adds it
 *     triggers a preflight that this server never answers (there is no CORS).
 *  2. `Sec-Fetch-Site`, if sent, must be `same-origin` (`none` is a navigation by the user, never a `fetch` of the app).
 *  3. `Origin`, if sent, must be one of ours. The opaque `null` origin is accepted only together with
 *     `Sec-Fetch-Site: same-origin` (browsers send `null` on same-origin posts under some referrer policies;
 *     the rule fixed after spike 0013).
 *  4. If neither header was sent (not a browser, or a very old one): fine without a session cookie (a command-line
 *     client signing in), refused with one. A client that holds a cookie must say where it comes from.
 */
export function checkCrossSite(input: CrossSiteInput): CrossSiteVerdict {
  if (!STATE_CHANGING_METHODS.has(input.method)) return { ok: true };
  if (input.customHeader !== '1') return { ok: false, why: `The ${REQUEST_HEADER} header is missing.` };
  const { origin, secFetchSite } = input;
  if (secFetchSite !== undefined && secFetchSite !== 'same-origin') return { ok: false, why: 'The request is not same-origin.' };
  if (origin !== undefined) {
    if (origin === 'null') {
      if (secFetchSite !== 'same-origin') return { ok: false, why: 'An opaque origin is accepted only with Sec-Fetch-Site: same-origin.' };
    } else if (!input.allowedOrigins.has(origin)) {
      return { ok: false, why: 'The Origin header is not this server.' };
    }
    return { ok: true };
  }
  if (secFetchSite === 'same-origin') return { ok: true };
  if (input.hasSessionCookie) return { ok: false, why: 'A request with a session cookie must carry Origin or Sec-Fetch-Site.' };
  return { ok: true };
}

// --- cookies ---------------------------------------------------------------------------------------

/** `__Host-` needs `Secure`; a plain-http first start (localhost) uses the unprefixed name. */
export const SESSION_COOKIE_SECURE = '__Host-marie_session';
export const SESSION_COOKIE_PLAIN = 'marie_session';

export function parseCookies(header: string | undefined): Map<string, string> {
  const cookies = new Map<string, string>();
  if (header === undefined) return cookies;
  for (const part of header.split(';')) {
    const index = part.indexOf('=');
    if (index < 0) continue;
    const name = part.slice(0, index).trim();
    const value = part.slice(index + 1).trim();
    if (name !== '' && !cookies.has(name)) cookies.set(name, value);
  }
  return cookies;
}

export const sessionCookieName = (secure: boolean): string => (secure ? SESSION_COOKIE_SECURE : SESSION_COOKIE_PLAIN);

/** The session token a request carries, from the cookie that matches the transport (the `__Host-` one wins). */
export function sessionTokenOf(header: string | undefined): string | undefined {
  const cookies = parseCookies(header);
  const token = cookies.get(SESSION_COOKIE_SECURE) ?? cookies.get(SESSION_COOKIE_PLAIN);
  return token === undefined || token === '' ? undefined : token;
}

/**
 * `Set-Cookie` for a session. `Max-Age` is the lifetime of a long-lived (remembered) session; without it the cookie ends
 * when the browser closes. The server enforces idle and absolute time itself either way.
 */
export function sessionCookie(token: string, options: { readonly secure: boolean; readonly maxAgeSeconds?: number | undefined }): string {
  return [
    `${sessionCookieName(options.secure)}=${token}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Strict',
    ...(options.maxAgeSeconds === undefined ? [] : [`Max-Age=${options.maxAgeSeconds}`]),
    ...(options.secure ? ['Secure'] : []),
  ].join('; ');
}

export function clearedSessionCookie(options: { readonly secure: boolean }): string {
  return [
    `${sessionCookieName(options.secure)}=`,
    'Path=/',
    'HttpOnly',
    'SameSite=Strict',
    'Max-Age=0',
    ...(options.secure ? ['Secure'] : []),
  ].join('; ');
}

// --- client address and transport ------------------------------------------------------------------

export interface TransportOptions {
  /** Number of reverse proxies in front of the server that append to `X-Forwarded-For` / set `X-Forwarded-Proto`. 0: none, the headers are ignored. */
  readonly trustedProxies: number;
  /** The configured public origin, if any. */
  readonly publicOrigin: string | undefined;
}

const stripMapped = (address: string): string => (address.startsWith('::ffff:') && isIP(address.slice(7)) === 4 ? address.slice(7) : address);

/**
 * The address of the client for rate limiting and the session list. Without a trusted proxy that is the peer of the
 * connection. With N trusted proxies it is the N-th entry from the right of `X-Forwarded-For`: entries to the left of it
 * can be written by the client and are never used. IPv6 addresses are cut to their /64 prefix, so one subscriber cannot
 * dodge a limit by rotating through its range.
 */
export function clientAddress(req: Pick<IncomingMessage, 'headers' | 'socket'>, trustedProxies: number): string {
  let address = stripMapped(req.socket.remoteAddress ?? 'unknown');
  if (trustedProxies > 0) {
    const forwarded = req.headers['x-forwarded-for'];
    const list = (Array.isArray(forwarded) ? forwarded.join(',') : (forwarded ?? ''))
      .split(',')
      .map((part) => part.trim())
      .filter((part) => part !== '');
    const picked = list[list.length - trustedProxies];
    if (picked !== undefined && isIP(stripMapped(picked)) !== 0) address = stripMapped(picked);
  }
  if (isIP(address) === 6) {
    const groups = expandIpv6(address);
    if (groups !== undefined) return `${groups.slice(0, 4).join(':')}::/64`;
  }
  return address;
}

function expandIpv6(address: string): string[] | undefined {
  const [head = '', tail] = address.split('::');
  const left = head === '' ? [] : head.split(':');
  const right = tail === undefined || tail === '' ? [] : tail.split(':');
  const missing = 8 - left.length - right.length;
  if (tail === undefined ? left.length !== 8 : missing < 0) return undefined;
  const groups = tail === undefined ? left : [...left, ...Array<string>(missing).fill('0'), ...right];
  return groups.map((group) => group.toLowerCase().replace(/^0+(?=.)/u, ''));
}

/** Whether the request reached the proxy or the server over TLS. */
export function isSecureRequest(req: Pick<IncomingMessage, 'headers' | 'socket'>, options: TransportOptions): boolean {
  if (options.publicOrigin?.startsWith('https://') === true) return true;
  if ((req.socket as { encrypted?: boolean }).encrypted === true) return true;
  if (options.trustedProxies > 0) {
    const proto = req.headers['x-forwarded-proto'];
    const value = Array.isArray(proto) ? proto[0] : proto;
    return value?.split(',').at(-options.trustedProxies)?.trim().toLowerCase() === 'https';
  }
  return false;
}

/** The origins a request may legitimately name: the configured one, or (not configured) the one it was addressed to. */
export function allowedOriginsOf(req: Pick<IncomingMessage, 'headers' | 'socket'>, options: TransportOptions): ReadonlySet<string> {
  if (options.publicOrigin !== undefined) return new Set([options.publicOrigin]);
  const host = req.headers.host;
  if (host === undefined) return new Set();
  return new Set([`${isSecureRequest(req, options) ? 'https' : 'http'}://${host}`]);
}

// --- file names in headers -------------------------------------------------------------------------

/**
 * `Content-Disposition` for a download: the type (`attachment` or `inline`), an ASCII fallback `filename` without
 * anything that could end the quoted string or inject a header, and the real name in `filename*` (RFC 6266 / 8187).
 */
export function contentDisposition(type: 'attachment' | 'inline', name: string): string {
  const ascii = name.replace(/[^A-Za-z0-9._ -]/gu, '_').slice(0, 150) || 'file';
  const encoded = encodeURIComponent(name).replace(/['()*]/gu, (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`);
  return `${type}; filename="${ascii}"; filename*=UTF-8''${encoded}`;
}
