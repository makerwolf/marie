/**
 * A tiny stand-in for a browser, for tests: a cookie jar that honours `Path`,
 * manual redirect following, and helpers for the authorization code flow with
 * PKCE. No HTML engine; the two pages are read with regular expressions.
 */
import { createHash, randomBytes } from 'node:crypto';

interface Cookie {
  name: string;
  value: string;
  path: string;
}

export class Browser {
  readonly cookies: Cookie[] = [];
  /** The `Accept-Language` of every request, English unless a test says otherwise (the pages are read in one language). */
  acceptLanguage = 'en';

  #store(url: URL, setCookie: string): void {
    const [pair = '', ...attributes] = setCookie.split(';').map((part) => part.trim());
    const eq = pair.indexOf('=');
    const name = pair.slice(0, eq);
    const value = pair.slice(eq + 1);
    let path = url.pathname.replace(/\/[^/]*$/, '') || '/';
    let expired = value === '';
    for (const attribute of attributes) {
      const [key = '', ...rest] = attribute.split('=');
      const v = rest.join('=');
      if (key.toLowerCase() === 'path') path = v;
      if (key.toLowerCase() === 'max-age' && Number(v) <= 0) expired = true;
      if (key.toLowerCase() === 'expires' && Date.parse(v) < Date.now()) expired = true;
    }
    const index = this.cookies.findIndex((cookie) => cookie.name === name && cookie.path === path);
    if (index >= 0) this.cookies.splice(index, 1);
    if (!expired) this.cookies.push({ name, value, path });
  }

  /** One request, no redirect following. */
  async request(url: string, init: RequestInit = {}): Promise<Response> {
    const target = new URL(url);
    const header = this.cookies
      .filter((cookie) => target.pathname.startsWith(cookie.path))
      .map((cookie) => `${cookie.name}=${cookie.value}`)
      .join('; ');
    const headers = new Headers(init.headers);
    if (header !== '') headers.set('cookie', header);
    if (!headers.has('accept-language')) headers.set('accept-language', this.acceptLanguage);
    const response = await fetch(target, { ...init, headers, redirect: 'manual' });
    for (const cookie of response.headers.getSetCookie()) this.#store(target, cookie);
    return response;
  }

  /**
   * Follows redirects until a page (non-3xx) or until the next location starts
   * with `stopAt` (the client's redirect URI, which is never requested).
   */
  async follow(url: string, stopAt: string, init: RequestInit = {}): Promise<{ response?: Response; callback?: URL; url: string }> {
    let current = url;
    let options = init;
    for (let hops = 0; hops < 15; hops += 1) {
      const response = await this.request(current, options);
      options = {};
      const location = response.headers.get('location');
      if (response.status < 300 || response.status >= 400 || location === null) return { response, url: current };
      const next = new URL(location, current).href;
      if (next.startsWith(stopAt)) {
        await response.arrayBuffer();
        return { callback: new URL(next), url: current };
      }
      await response.arrayBuffer();
      current = next;
    }
    throw new Error('too many redirects');
  }
}

export function pkcePair(): { verifier: string; challenge: string } {
  const verifier = randomBytes(32).toString('base64url');
  return { verifier, challenge: createHash('sha256').update(verifier).digest('base64url') };
}

export function formBody(fields: Record<string, string | string[]>): { body: string; headers: Record<string, string> } {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(fields)) {
    for (const item of Array.isArray(value) ? value : [value]) params.append(key, item);
  }
  return { body: params.toString(), headers: { 'content-type': 'application/x-www-form-urlencoded' } };
}

export interface AuthorizeOptions {
  readonly authorizationEndpoint: string;
  readonly clientId: string;
  readonly redirectUri: string;
  readonly scope: string;
  /** `undefined` leaves the parameter out. */
  readonly resource: string | undefined;
  readonly state?: string | undefined;
  readonly challenge?: string | undefined;
  readonly challengeMethod?: string | undefined;
  readonly username: string;
  readonly password: string;
  /** Scopes to tick on the consent page, or 'deny'. */
  readonly grant: readonly string[] | 'deny';
  /** Extra form fields for the consent step, for tampering tests. */
  readonly consentExtra?: Record<string, string | string[]>;
}

export interface AuthorizeResult {
  readonly browser: Browser;
  /** The redirect back to the client, when there was one. */
  readonly callback?: URL;
  /** The last page, when the flow ended on a page. */
  readonly page?: { status: number; html: string; headers: Headers };
  readonly consentHtml?: string;
}

const attr = (html: string, pattern: RegExp): string => {
  const match = pattern.exec(html);
  if (match?.[1] === undefined) throw new Error(`pattern ${pattern} not found in page`);
  return match[1].replaceAll('&amp;', '&');
};

export async function authorize(options: AuthorizeOptions, browser = new Browser()): Promise<AuthorizeResult> {
  const url = new URL(options.authorizationEndpoint);
  url.searchParams.set('response_type', 'code');
  url.searchParams.set('client_id', options.clientId);
  url.searchParams.set('redirect_uri', options.redirectUri);
  url.searchParams.set('scope', options.scope);
  if (options.resource !== undefined) url.searchParams.set('resource', options.resource);
  if (options.state !== undefined) url.searchParams.set('state', options.state);
  if (options.challenge !== undefined) {
    url.searchParams.set('code_challenge', options.challenge);
    if (options.challengeMethod !== undefined) url.searchParams.set('code_challenge_method', options.challengeMethod);
  }

  let consentHtml: string | undefined;
  let step = await browser.follow(url.href, options.redirectUri);
  for (let guard = 0; guard < 6; guard += 1) {
    if (step.callback !== undefined) return { browser, callback: step.callback, ...(consentHtml !== undefined && { consentHtml }) };
    const response = step.response;
    if (response === undefined) throw new Error('no response');
    const html = await response.text();
    const page = { status: response.status, html, headers: response.headers };
    if (response.status !== 200 || !/name="csrf"/.test(html)) return { browser, page, ...(consentHtml !== undefined && { consentHtml }) };

    const action = new URL(attr(html, /<form method="post" action="([^"]+)"/), step.url).href;
    const csrf = attr(html, /name="csrf" value="([^"]+)"/);
    if (html.includes('name="username"')) {
      const post = formBody({ csrf, username: options.username, password: options.password });
      step = await browser.follow(action, options.redirectUri, { method: 'POST', ...post });
      if (step.response?.status === 401) return { browser, page: { status: 401, html: await step.response.text(), headers: step.response.headers } };
    } else {
      consentHtml = html;
      const fields: Record<string, string | string[]> =
        options.grant === 'deny'
          ? { csrf, decision: 'deny' }
          : { csrf, decision: 'approve', scope: [...options.grant] };
      const post = formBody({ ...fields, ...options.consentExtra });
      step = await browser.follow(action, options.redirectUri, { method: 'POST', ...post });
    }
  }
  throw new Error('flow did not finish');
}

export async function tokenRequest(
  tokenEndpoint: string,
  fields: Record<string, string>,
): Promise<{ status: number; body: Record<string, unknown> }> {
  const response = await fetch(tokenEndpoint, { method: 'POST', ...formBody(fields) });
  return { status: response.status, body: (await response.json()) as Record<string, unknown> };
}
