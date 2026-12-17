/**
 * Login and consent pages for oidc-provider "interactions" (docs: "User
 * flows"). Server-rendered HTML, no framework, no scripts, no inline style:
 * the look is the shared design tokens plus one page stylesheet, both served
 * from the page's own origin (`<mount>/assets/...`). German (Austria) and
 * English, chosen by the `marie_lang` cookie (set by the language links),
 * else by `Accept-Language`, else German.
 *
 * SPIKE: the login page authenticates ONE demo user against a password given
 * at start-up. It stands in for MARIE's real user accounts and must not reach
 * production.
 *
 * CSRF. The library's model is: the interaction is identified by an
 * unguessable uid in the URL AND by a signed, HttpOnly, SameSite=Lax cookie
 * scoped to the interaction path; `interactionDetails` and `interactionFinished`
 * fail without that cookie, so a forged cross-site POST has none of it. On top
 * of that this file (a) puts an HMAC of the uid into every form and checks it
 * in constant time, and (b) rejects a POST whose `Origin` or `Sec-Fetch-Site`
 * header says it did not come from this origin. The library's own dev
 * interactions do none of (a) and (b).
 */
import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Provider } from 'oidc-provider';
import { describeRisk, describeScope, isLocale, negotiateLocale, type Locale, type RiskKey, readTokensCss } from '@marie/shared-ui';
import { PAGE_CSS } from './page-style.js';
import { PAGE_MESSAGE_KEYS, translator, type PageMessageKey, type Translate } from './page-messages.js';
import type { ScopeInfo } from './scopes.js';

export interface DemoUser {
  readonly id: string;
  readonly displayName: string;
  /** What the user types as user name. Defaults to `id`. */
  readonly loginName?: string;
  /** Plain text, read from the environment in the demo and random in tests. */
  readonly password: string;
}

/** The MARIE account behind the request: who is signed in, in which organization, and what they may hand to an agent. */
export interface SessionUser {
  readonly userId: string;
  readonly displayName: string;
  readonly organizationId: string;
  readonly organizationName: string;
  readonly role: string;
  /** False: the person may not connect an agent in this organization (ADR-0048); the consent is refused. */
  readonly agentsAllowed?: boolean;
  /** Scopes this user may grant to an agent in this organization (their role's scopes, without the human-only ones). */
  readonly offerableScopes: ReadonlySet<string>;
}

export type LoginResult<T> =
  | { readonly ok: true; readonly value: T }
  | {
      readonly ok: false;
      readonly status: number;
      /** English text for logs and for reasons the pages do not know; the pages show their own words for the known `reason`s. */
      readonly message: string;
      /** Machine-readable cause (`invalid_credentials`, `too_many_attempts`, `invalid_code`, `invalid_pending_token`). */
      readonly reason?: string;
      readonly retryAfterSeconds?: number;
      readonly restart?: boolean;
    };

/**
 * Real sign-in for the interaction pages: the authorization server has no accounts of its own. The caller (the
 * composition root) supplies the MARIE session and sign-in; this file only renders the pages and asks.
 */
export interface SessionLogin {
  /** The signed-in user of this request (from the session cookie), if any. */
  current(req: IncomingMessage): Promise<SessionUser | undefined>;
  /** Step 1 of sign-in: e-mail and password. */
  password(input: { email: string; password: string; req: IncomingMessage }): Promise<LoginResult<{ pendingToken: string }>>;
  /** Step 2: the code. On success `setCookie` is the MARIE session cookie to send. */
  secondFactor(input: { pendingToken: string; code: string; req: IncomingMessage }): Promise<LoginResult<{ setCookie: string }>>;
  /** Stores what the user consented to, bound to the organization of the session. */
  recordGrant(input: {
    oidcGrantId: string;
    userId: string;
    organizationId: string;
    clientId: string;
    clientName: string;
    scopes: string[];
  }): Promise<void>;
}

export interface InteractionContext {
  readonly provider: Provider;
  /** Origin of the issuer, e.g. `http://127.0.0.1:3917`. */
  readonly origin: string;
  readonly resource: string;
  readonly catalog: readonly ScopeInfo[];
  /** Spike stand-in (the protocol demo). Exactly one of `user` and `login`. */
  readonly user?: DemoUser;
  readonly login?: SessionLogin;
  readonly csrfKey?: Buffer;
  /** Keys for the form CSRF HMAC (newest first: signs with the first, verifies against all). */
  readonly csrfKeys?: readonly Buffer[];
  /** Whether the request reached the server (or trusted proxy) over HTTPS. */
  readonly isSecure?: (req: IncomingMessage) => boolean;
  /** Client ids that were registered by the operator, as opposed to dynamically or by metadata document. */
  readonly isOperatorClient: (clientId: string) => boolean;
}

const MAX_BODY_BYTES = 16 * 1024;
const PATH = /^\/interaction\/([A-Za-z0-9_-]{8,128})(?:\/(login|second-factor|consent))?$/;
const LANG_COOKIE = 'marie_lang';
const RISK_ORDER: readonly RiskKey[] = ['read', 'draft', 'book', 'irreversible'];

export function escapeHtml(value: unknown): string {
  return String(value)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

/**
 * Anti-framing, anti-sniffing and no-cache headers, plus a CSP that allows no script and, for our own pages (`styles`),
 * only stylesheets from this origin. Pages written by the library get no style at all.
 */
export function securityHeaders(styles = false, secure = false): Record<string, string> {
  return {
    'Cache-Control': 'no-store',
    Pragma: 'no-cache',
    'X-Frame-Options': 'DENY',
    'X-Content-Type-Options': 'nosniff',
    // `same-origin`, not `no-referrer`: with `no-referrer` browsers send `Origin: null`
    // on the page's own form post, which the cross-site check below would refuse.
    // Other origins still get no referrer, so the interaction uid does not leak.
    'Referrer-Policy': 'same-origin',
    // `form-action` is left out on purpose: Chromium also applies it to the
    // redirects that follow a form post, and those end at the client's own
    // redirect URI, which is by design on another origin.
    'Content-Security-Policy': `default-src 'none'; style-src ${styles ? "'self'" : "'none'"}; frame-ancestors 'none'; base-uri 'none'`,
    ...(secure && { 'Strict-Transport-Security': 'max-age=31536000' }),
  };
}

function digest(value: string): Buffer {
  return createHash('sha256').update(value).digest();
}

/** Constant-time equality of two strings of any length (compares their SHA-256 digests). */
export function constantTimeEqual(a: string, b: string): boolean {
  return timingSafeEqual(digest(a), digest(b));
}

function csrfTokenForKey(key: Buffer, uid: string): string {
  return createHmac('sha256', key).update(`interaction:${uid}`).digest('base64url');
}

function resolveCsrfKeys(context: InteractionContext): readonly Buffer[] {
  const keys = context.csrfKeys !== undefined && context.csrfKeys.length > 0 ? context.csrfKeys : context.csrfKey !== undefined ? [context.csrfKey] : [];
  if (keys.length === 0) throw new Error('InteractionContext requires at least one CSRF key.');
  return keys;
}

/** What a page needs to speak: the language, the translator and where the page's own files live. */
interface View {
  readonly locale: Locale;
  readonly t: Translate;
  readonly mountPath: string;
  readonly secure: boolean;
  /** The interaction the page belongs to, for the language links; absent on pages without one. */
  readonly uid?: string;
}

function cookieValue(req: IncomingMessage, name: string): string | undefined {
  for (const part of (req.headers.cookie ?? '').split(';')) {
    const [key, ...rest] = part.trim().split('=');
    if (key === name) return rest.join('=');
  }
  return undefined;
}

/** The language of a request: the explicit choice (cookie) first, then the browser's languages, then German. */
export function localeOfRequest(req: IncomingMessage): Locale {
  const chosen = cookieValue(req, LANG_COOKIE);
  if (isLocale(chosen)) return chosen;
  const header = req.headers['accept-language'];
  return negotiateLocale(Array.isArray(header) ? header.join(',') : header);
}

function viewOf(req: IncomingMessage, mountPath: string, secure: boolean, uid?: string, locale?: Locale): View {
  const chosen = locale ?? localeOfRequest(req);
  return { locale: chosen, t: translator(chosen), mountPath, secure, ...(uid !== undefined && { uid }) };
}

function languageLinks(v: View): string {
  if (v.uid === undefined) return '';
  const base = `${v.mountPath}/interaction/${encodeURIComponent(v.uid)}`;
  const link = (locale: Locale, label: PageMessageKey): string =>
    `<a href="${escapeHtml(`${base}?lang=${locale}`)}" lang="${locale}" hreflang="${locale}"${v.locale === locale ? ' aria-current="true"' : ''}>${escapeHtml(v.t(label))}</a>`;
  return `<nav class="lang" aria-label="${escapeHtml(v.t('page.language'))}">${link('de-AT', 'page.language.de')}${link('en', 'page.language.en')}</nav>`;
}

function page(v: View, titleKey: PageMessageKey, body: string): string {
  return `<!doctype html>
<html lang="${escapeHtml(v.t('page.lang'))}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<meta name="color-scheme" content="light dark">
<title>${escapeHtml(v.t(titleKey))} · MARIE</title>
<link rel="stylesheet" href="${escapeHtml(v.mountPath)}/assets/tokens.css">
<link rel="stylesheet" href="${escapeHtml(v.mountPath)}/assets/pages.css">
</head>
<body>
<div class="page">
<div class="top"><span class="brand">${escapeHtml(v.t('page.brand'))}</span>${languageLinks(v)}</div>
<main>
${body}
</main>
</div>
</body>
</html>`;
}

function send(res: ServerResponse, status: number, v: View, titleKey: PageMessageKey, body: string): void {
  res.writeHead(status, { 'Content-Type': 'text/html; charset=utf-8', ...securityHeaders(true, v.secure) });
  res.end(page(v, titleKey, body));
}

function errorPage(res: ServerResponse, status: number, v: View, key: PageMessageKey, values?: Readonly<Record<string, string | number>>): void {
  send(res, status, v, 'error.title', `<h1>${escapeHtml(v.t('error.h1'))}</h1><p>${escapeHtml(v.t(key, values))}</p>`);
}

async function readForm(req: IncomingMessage): Promise<URLSearchParams | undefined> {
  const type = (req.headers['content-type'] ?? '').split(';')[0]?.trim().toLowerCase();
  if (type !== 'application/x-www-form-urlencoded') return undefined;
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    const buffer = chunk as Buffer;
    size += buffer.length;
    if (size > MAX_BODY_BYTES) return undefined;
    chunks.push(buffer);
  }
  return new URLSearchParams(Buffer.concat(chunks).toString('utf8'));
}

/** Rejects posts that did not come from our own pages. Missing headers are allowed (the token and cookie still apply). */
function sameOrigin(req: IncomingMessage, origin: string): boolean {
  const { origin: sent, 'sec-fetch-site': site } = req.headers;
  if (site !== undefined && site !== 'same-origin') return false;
  // An opaque origin (`null`, e.g. under a `no-referrer` policy) is accepted only
  // when the browser itself states that the request is same-origin.
  if (sent === 'null') return site === 'same-origin';
  if (sent !== undefined && sent !== origin) return false;
  return true;
}

function first(value: unknown): string | undefined {
  if (Array.isArray(value)) return typeof value[0] === 'string' ? value[0] : undefined;
  return typeof value === 'string' ? value : undefined;
}

interface Details {
  uid: string;
  prompt: { name: string; details: Record<string, unknown> };
  params: Record<string, unknown>;
  session?: { accountId?: string } | undefined;
  grantId?: string | undefined;
}

function clientSection(context: InteractionContext, v: View, clientId: string, name: string | undefined, redirectUri: string): string {
  const operator = context.isOperatorClient(clientId);
  return `<dl class="facts">
<dt>${escapeHtml(v.t('client.application'))}</dt><dd>${escapeHtml(name ?? clientId)}</dd>
<dt>${escapeHtml(v.t('client.id'))}</dt><dd>${escapeHtml(clientId)}</dd>
<dt>${escapeHtml(v.t('client.returnsTo'))}</dt><dd>${escapeHtml(redirectUri)}</dd>
<dt>${escapeHtml(v.t('client.wantsToUse'))}</dt><dd>${escapeHtml(context.resource)}</dd>
</dl>${operator ? '' : `<p class="notice warn" role="note"><strong>${escapeHtml(v.t('client.unregistered'))}</strong></p>`}`;
}

/** The text, escaped for HTML, with the first occurrence of `part` in bold: the organization is what the person must not overlook. */
function emphasize(text: string, part: string): string {
  const index = part === '' ? -1 : text.indexOf(part);
  if (index < 0) return escapeHtml(text);
  return `${escapeHtml(text.slice(0, index))}<strong>${escapeHtml(part)}</strong>${escapeHtml(text.slice(index + part.length))}`;
}

/** The role's translated name; a role this table does not know is shown by its key. */
function roleLabel(t: Translate, role: string): string {
  const key = `role.${role}`;
  return (PAGE_MESSAGE_KEYS as readonly string[]).includes(key) ? t(key as PageMessageKey) : role;
}

function highestRisk(info: ScopeInfo): RiskKey {
  let highest = 0;
  for (const command of info.commands) highest = Math.max(highest, RISK_ORDER.indexOf(command.risk as RiskKey));
  return RISK_ORDER[highest] ?? 'read';
}

/** The risk level most of the scope's commands have (ties go to the lower level, so a scope is not painted worse than it is). */
function majorityRisk(info: ScopeInfo): RiskKey {
  const counts = new Map<RiskKey, number>();
  for (const command of info.commands) counts.set(command.risk as RiskKey, (counts.get(command.risk as RiskKey) ?? 0) + 1);
  let best: RiskKey = 'read';
  let bestCount = -1;
  for (const key of RISK_ORDER) {
    const count = counts.get(key) ?? 0;
    if (count > bestCount) {
      best = key;
      bestCount = count;
    }
  }
  return best;
}

/** How many commands of the scope wait for the person's approval when an agent calls them. */
function approvalCount(info: ScopeInfo): number {
  return info.commands.filter((command) => command.risk === 'book' || command.risk === 'irreversible').length;
}

/** A failed sign-in step in the page's language: the known reasons get our words, anything else the server's text. */
function loginProblem(v: View, result: { readonly message: string; readonly reason?: string; readonly retryAfterSeconds?: number; readonly restart?: boolean }): string {
  switch (result.reason) {
    case 'invalid_credentials':
    case 'invalid_pending_token':
    case 'invalid_input':
      return v.t(`reason.${result.reason}`);
    case 'too_many_attempts':
      return v.t('reason.too_many_attempts', { seconds: result.retryAfterSeconds ?? 60 });
    case 'invalid_code':
      return v.t(result.restart === true ? 'reason.invalid_code_restart' : 'reason.invalid_code');
    default:
      return result.message;
  }
}

export function createInteractionHandler(context: InteractionContext, mountPath: string) {
  const { login: sessionLogin, user: demoUser } = context;
  if ((sessionLogin === undefined) === (demoUser === undefined)) throw new Error('Give the interaction handler exactly one of `user` and `login`.');
  const csrfKeys = resolveCsrfKeys(context);
  const primaryCsrfKey = csrfKeys[0] as Buffer;
  const verifyCsrf = (submitted: string, uid: string): boolean => {
    let ok = false;
    for (const key of csrfKeys) {
      if (constantTimeEqual(submitted, csrfTokenForKey(key, uid))) ok = true;
    }
    return ok;
  };
  const formAction = (uid: string, step: 'login' | 'second-factor' | 'consent') => `${mountPath}/interaction/${encodeURIComponent(uid)}/${step}`;
  const csrfField = (uid: string): string => `<input type="hidden" name="csrf" value="${escapeHtml(csrfTokenForKey(primaryCsrfKey, uid))}">`;
  const problem = (text: string): string => `<p class="notice err" role="alert"><strong>${escapeHtml(text)}</strong></p>`;

  function renderLogin(res: ServerResponse, v: View, d: Details, clientName: string | undefined, error?: string, status?: number): void {
    const clientId = String(d.params['client_id']);
    const real = sessionLogin !== undefined;
    const { t } = v;
    const body = `<h1>${escapeHtml(t('login.h1'))}</h1>
<p>${escapeHtml(real ? t('login.lead') : t('login.demoLead'))}</p>
${clientSection(context, v, clientId, clientName, String(first(d.params['redirect_uri']) ?? ''))}
${error === undefined ? '' : problem(error)}
<form method="post" action="${escapeHtml(formAction(d.uid, 'login'))}" autocomplete="off">
${csrfField(d.uid)}
${real ? `<label class="field">${escapeHtml(t('login.email'))}<input name="email" type="email" required autocomplete="username"></label>` : `<label class="field">${escapeHtml(t('login.username'))}<input name="username" required autocomplete="username"></label>`}
<label class="field">${escapeHtml(t('login.password'))}<input name="password" type="password" required autocomplete="current-password"></label>
<div class="actions"><button type="submit" class="primary">${escapeHtml(real ? t('login.continue') : t('login.signIn'))}</button></div>
</form>`;
    send(res, status ?? (error === undefined ? 200 : 401), v, 'login.title', body);
  }

  function renderSecondFactor(res: ServerResponse, v: View, d: Details, clientName: string | undefined, pendingToken: string, error?: string, status?: number): void {
    const { t } = v;
    const body = `<h1>${escapeHtml(t('second.h1'))}</h1>
<p>${escapeHtml(t('second.lead'))}</p>
${clientSection(context, v, String(d.params['client_id']), clientName, String(first(d.params['redirect_uri']) ?? ''))}
${error === undefined ? '' : problem(error)}
<form method="post" action="${escapeHtml(formAction(d.uid, 'second-factor'))}" autocomplete="off">
${csrfField(d.uid)}
<input type="hidden" name="pending" value="${escapeHtml(pendingToken)}">
<label class="field">${escapeHtml(t('second.code'))}<input name="code" required autocomplete="one-time-code" inputmode="text"></label>
<div class="actions"><button type="submit" class="primary">${escapeHtml(t('second.signIn'))}</button></div>
</form>`;
    send(res, status ?? (error === undefined ? 200 : 401), v, 'second.title', body);
  }

  /**
   * What the consent page and its approval work on: the scopes the client still lacks, and those the existing grant
   * already holds for this resource (a re-authorization of a connected client). The catalog limits both.
   */
  async function consentScopes(d: Details): Promise<{ granted: Set<string>; asked: string[] }> {
    const details = d.prompt.details as { missingResourceScopes?: Record<string, string[]> };
    const known = new Set(context.catalog.map((info) => info.scope));
    const missing = new Set((details.missingResourceScopes?.[context.resource] ?? []).filter((scope) => known.has(scope)));
    const granted = new Set<string>();
    if (d.grantId !== undefined) {
      const grant = await context.provider.Grant.find(d.grantId);
      for (const scope of grant?.getResourceScope(context.resource).split(' ') ?? []) if (known.has(scope)) granted.add(scope);
    }
    // A scope the person unticked before is "rejected" for the library and no longer missing; the client asks for it
    // again, so it is offered again (unticked) and can be given back.
    const requested = String(first(d.params['scope']) ?? '').split(' ').filter((scope) => known.has(scope));
    return { granted, asked: [...new Set([...missing, ...granted, ...requested])] };
  }

  async function renderConsent(res: ServerResponse, v: View, d: Details, clientName: string | undefined, who: SessionUser | undefined, error?: string, tick?: 'all' | 'none'): Promise<void> {
    const { t, locale } = v;
    const { granted, asked } = await consentScopes(d);
    const shown = new Set(asked);
    const allowedByRole = (scope: string): boolean => who === undefined || who.offerableScopes.has(scope);
    // Harmless permissions first, the ones that change the books last; within a level by name.
    const rows = context.catalog
      .filter((info) => shown.has(info.scope))
      .sort((a, b) => RISK_ORDER.indexOf(highestRisk(a)) - RISK_ORDER.indexOf(highestRisk(b)))
      .map((info, index) => {
        // Pre-tick only scopes that merely read. Anything that changes data
        // is the user's explicit choice. On a reconnect (an existing grant) exactly the granted scopes are
        // ticked: a read-only scope the person unticked before stays unticked.
        const readOnly = tick === 'all' ? true : tick === 'none' ? false : granted.size > 0 ? granted.has(info.scope) : info.commands.every((command) => command.risk === 'read');
        const allowed = allowedByRole(info.scope);
        const words = describeScope(info.scope, locale);
        const risk = describeRisk(majorityRisk(info), locale);
        const approvals = approvalCount(info);
        const approvalsText = approvals === 0 ? '' : ` ${approvals === 1 ? t('consent.approvalsOne') : t('consent.approvals', { count: approvals })}`;
        const id = `scope-${index}`;
        const commands = info.commands.map((c) => `<li><code>${escapeHtml(c.name)}</code> (${escapeHtml(describeRisk(c.risk as RiskKey, locale).title)})</li>`).join('');
        const note = allowed ? '' : `<span class="scope-risk"><strong>${escapeHtml(t('consent.notAllowed'))}</strong></span>`;
        return `<div class="scope${allowed ? '' : ' disabled'}">
<label class="scope-head" for="${id}"><input type="checkbox" name="scope" value="${escapeHtml(info.scope)}"${readOnly && allowed ? ' checked' : ''}${allowed ? '' : ' disabled'} id="${id}"><span><span class="scope-title">${escapeHtml(words.title)}</span><span class="scope-text">${escapeHtml(words.text)}</span><span class="scope-risk">${escapeHtml(t('consent.riskLabel'))}: ${escapeHtml(risk.title)}, ${escapeHtml(risk.text)}.${escapeHtml(approvalsText)}</span>${note}</span></label>
<details><summary>${escapeHtml(t('consent.commands', { count: info.commands.length }))}</summary><ul>${commands}</ul></details>
</div>`;
      })
      .join('\n');
    const identity =
      who === undefined
        ? `<p>${escapeHtml(t('consent.signedInDemo', { name: demoUser?.displayName ?? '' }))}</p>`
        : `<p>${emphasize(t('consent.signedIn', { name: who.displayName, organization: who.organizationName, role: roleLabel(t, who.role) }), who.organizationName)}</p>`;
    const agentsOff = who?.agentsAllowed === false;
    const body = agentsOff
      ? `<h1>${escapeHtml(t('consent.h1'))}</h1>
${identity}
${problem(t('consent.agentsOff'))}
<form method="post" action="${escapeHtml(formAction(d.uid, 'consent'))}">
${csrfField(d.uid)}
<div class="actions"><button type="submit" name="decision" value="deny">${escapeHtml(t('consent.deny'))}</button></div>
</form>`
      : `<h1>${escapeHtml(t('consent.h1'))}</h1>
${identity}
${clientSection(context, v, String(d.params['client_id']), clientName, String(first(d.params['redirect_uri']) ?? ''))}
${error === undefined ? '' : problem(error)}
${granted.size === 0 ? '' : `<p>${escapeHtml(t('consent.reconnect'))}</p>`}
<form method="post" action="${escapeHtml(formAction(d.uid, 'consent'))}">
${csrfField(d.uid)}
<fieldset><legend>${escapeHtml(t('consent.legend'))}</legend>
${rows === '' ? '' : `<button type="submit" name="decision" value="approve" class="default-submit" tabindex="-1" aria-hidden="true">${escapeHtml(t('consent.approve'))}</button>`}
${rows === '' ? '' : `<div class="scope-tools"><button type="submit" name="decision" value="select_all">${escapeHtml(t('consent.selectAll'))}</button><button type="submit" name="decision" value="select_none">${escapeHtml(t('consent.selectNone'))}</button>${tick === 'all' && context.catalog.some((info) => shown.has(info.scope) && allowedByRole(info.scope)) ? `<button type="submit" name="decision" value="approve" class="primary">${escapeHtml(t('consent.approve'))}</button>` : ''}</div>`}
${rows || `<p>${escapeHtml(t('consent.none'))}</p>`}
</fieldset>
<div class="actions">
${rows === '' ? '' : `<button type="submit" name="decision" value="approve" class="primary">${escapeHtml(t('consent.approve'))}</button>`}
<button type="submit" name="decision" value="deny">${escapeHtml(t('consent.deny'))}</button>
</div>
</form>`;
    send(res, error === undefined ? 200 : 400, v, 'consent.title', body);
  }

  async function load(req: IncomingMessage, res: ServerResponse, v: View, uid: string): Promise<{ d: Details; clientName: string | undefined } | undefined> {
    let d: Details;
    try {
      d = (await context.provider.interactionDetails(req, res)) as unknown as Details;
    } catch {
      errorPage(res, 400, v, 'error.expired');
      return undefined;
    }
    if (d.uid !== uid) {
      errorPage(res, 400, v, 'error.wrongSession');
      return undefined;
    }
    const client = await context.provider.Client.find(String(d.params['client_id']));
    return { d, clientName: client?.clientName };
  }

  async function finishLogin(req: IncomingMessage, res: ServerResponse, accountId: string): Promise<void> {
    await context.provider.interactionFinished(
      req,
      res,
      // remember: false keeps the browser session cookie non-persistent.
      { login: { accountId, remember: false } },
      { mergeWithLastSubmission: false },
    );
  }

  /** The two stylesheets of the pages, from this origin: the shared design tokens and the page rules. */
  const assets = new Map<string, { body: string; etag: string }>(
    [
      ['/assets/tokens.css', readTokensCss()],
      ['/assets/pages.css', PAGE_CSS],
    ].map(([name, body]) => [name as string, { body: body as string, etag: `"${createHash('sha256').update(body as string).digest('base64url').slice(0, 22)}"` }]),
  );

  function serveAsset(res: ServerResponse, req: IncomingMessage, name: string, secure: boolean): void {
    const asset = assets.get(name);
    if (asset === undefined) {
      res.writeHead(404, securityHeaders(false, secure)).end();
      return;
    }
    // A stylesheet holds nothing private: it may be cached, but must be revalidated (it changes with a release).
    const headers = { ...securityHeaders(false, secure), 'Cache-Control': 'no-cache', ETag: asset.etag, 'Content-Type': 'text/css; charset=utf-8' };
    if (req.headers['if-none-match'] === asset.etag) {
      res.writeHead(304, headers).end();
      return;
    }
    res.writeHead(200, headers);
    res.end(req.method === 'HEAD' ? undefined : asset.body);
  }

  /** Returns true when the request was for an interaction route. `path` has the mount path removed. */
  return async function handle(req: IncomingMessage, res: ServerResponse, path: string): Promise<boolean> {
    const secure = context.isSecure?.(req) ?? context.origin.startsWith('https://');
    if (path.startsWith('/assets/') && (req.method === 'GET' || req.method === 'HEAD')) {
      serveAsset(res, req, path, secure);
      return true;
    }
    const match = PATH.exec(path);
    if (match === null) return false;
    const [, uid = '', step] = match;
    let v = viewOf(req, mountPath, secure, uid);

    try {
      if (req.method === 'GET' && step === undefined) {
        // The language links: remember the choice for the rest of this sign-in and the next ones.
        const requested = new URL(req.url ?? '/', 'http://x').searchParams.get('lang');
        if (isLocale(requested)) {
          v = viewOf(req, mountPath, secure, uid, requested);
          res.setHeader('Set-Cookie', `${LANG_COOKIE}=${requested}; Path=${mountPath}; Max-Age=31536000; SameSite=Lax; HttpOnly${secure ? '; Secure' : ''}`);
        }
        const loaded = await load(req, res, v, uid);
        if (loaded === undefined) return true;
        const { d, clientName } = loaded;
        if (d.prompt.name === 'login') {
          // Already signed in to MARIE in this browser: no form, straight on to the consent.
          const who = await sessionLogin?.current(req);
          if (who !== undefined) await finishLogin(req, res, who.userId);
          else renderLogin(res, v, d, clientName);
        } else if (d.prompt.name === 'consent') {
          const who = await sessionLogin?.current(req);
          if (sessionLogin !== undefined && (who === undefined || who.userId !== d.session?.accountId)) {
            errorPage(res, 400, v, 'error.sessionEnded');
          } else await renderConsent(res, v, d, clientName, who);
        } else errorPage(res, 501, v, 'error.unsupportedStep', { step: d.prompt.name });
        return true;
      }

      if (req.method === 'POST' && (step === 'login' || step === 'second-factor' || step === 'consent')) {
        if (!sameOrigin(req, context.origin)) {
          errorPage(res, 403, v, 'error.crossSite');
          return true;
        }
        const form = await readForm(req);
        if (form === undefined) {
          errorPage(res, 400, v, 'error.badForm');
          return true;
        }
        const loaded = await load(req, res, v, uid);
        if (loaded === undefined) return true;
        const { d, clientName } = loaded;
        if (!verifyCsrf(form.get('csrf') ?? '', uid)) {
          errorPage(res, 403, v, 'error.csrf');
          return true;
        }

        if (step === 'login' || step === 'second-factor') {
          if (d.prompt.name !== 'login') {
            errorPage(res, 400, v, 'error.notWaitingLogin');
            return true;
          }
          if (sessionLogin === undefined) {
            if (step !== 'login' || demoUser === undefined) {
              errorPage(res, 400, v, 'error.noSuchStep');
              return true;
            }
            // Both comparisons always run, so the response time does not tell
            // which of the two was wrong.
            const userOk = constantTimeEqual(form.get('username') ?? '', demoUser.loginName ?? demoUser.id);
            const passwordOk = constantTimeEqual(form.get('password') ?? '', demoUser.password);
            if (!(userOk && passwordOk)) {
              renderLogin(res, v, d, clientName, v.t('login.demoWrong'));
              return true;
            }
            await finishLogin(req, res, demoUser.id);
            return true;
          }
          if (step === 'login') {
            const result = await sessionLogin.password({ email: form.get('email') ?? '', password: form.get('password') ?? '', req });
            if (!result.ok) renderLogin(res, v, d, clientName, loginProblem(v, result), result.status);
            else renderSecondFactor(res, v, d, clientName, result.value.pendingToken);
            return true;
          }
          const pending = form.get('pending') ?? '';
          const result = await sessionLogin.secondFactor({ pendingToken: pending, code: form.get('code') ?? '', req });
          if (!result.ok) {
            if (result.restart === true) renderLogin(res, v, d, clientName, loginProblem(v, result), result.status);
            else renderSecondFactor(res, v, d, clientName, pending, loginProblem(v, result), result.status);
            return true;
          }
          res.setHeader('Set-Cookie', result.value.setCookie);
          const signedIn = await sessionLogin.current({ headers: { cookie: result.value.setCookie.split(';')[0] ?? '' } } as IncomingMessage);
          if (signedIn === undefined) {
            errorPage(res, 500, v, 'error.signInFailed');
            return true;
          }
          await finishLogin(req, res, signedIn.userId);
          return true;
        }

        // consent
        if (d.prompt.name !== 'consent') {
          errorPage(res, 400, v, 'error.notWaitingDecision');
          return true;
        }
        const who = await sessionLogin?.current(req);
        if (sessionLogin !== undefined && (who === undefined || who.userId !== d.session?.accountId)) {
          errorPage(res, 400, v, 'error.sessionEnded');
          return true;
        }
        if (form.get('decision') === 'approve' && who?.agentsAllowed === false) {
          await renderConsent(res, v, d, clientName, who);
          return true;
        }
        if (form.get('decision') === 'select_all' || form.get('decision') === 'select_none') {
          if (who?.agentsAllowed === false) await renderConsent(res, v, d, clientName, who);
          else await renderConsent(res, v, d, clientName, who, undefined, form.get('decision') === 'select_all' ? 'all' : 'none');
          return true;
        }
        if (form.get('decision') !== 'approve') {
          await context.provider.interactionFinished(
            req,
            res,
            { error: 'access_denied', error_description: 'The resource owner denied the request' },
            { mergeWithLastSubmission: false },
          );
          return true;
        }
        const details = d.prompt.details as { missingOIDCScope?: string[] };
        const { asked } = await consentScopes(d);
        // Only scopes that were actually asked for, and that the user's role may hand on, can be granted, whatever the form says.
        const offered = new Set(asked.filter((scope) => who === undefined || who.offerableScopes.has(scope)));
        const chosen = [...new Set(form.getAll('scope'))].filter((scope) => offered.has(scope));
        if (chosen.length === 0) {
          await renderConsent(res, v, d, clientName, who, v.t('consent.tickOne'));
          return true;
        }
        const accountId = d.session?.accountId;
        if (accountId === undefined) {
          errorPage(res, 400, v, 'error.noUser');
          return true;
        }
        const { Grant } = context.provider;
        const grant = d.grantId === undefined ? new Grant({ accountId, clientId: String(d.params['client_id']) }) : await Grant.find(d.grantId);
        if (grant === undefined) {
          errorPage(res, 400, v, 'error.grantGone');
          return true;
        }
        if (details.missingOIDCScope !== undefined) grant.addOIDCScope(details.missingOIDCScope.join(' '));
        // The grant ends with exactly the chosen scopes: rebuild both lists (an unticked scope that was granted is
        // removed, one that was rejected before and is ticked now is no longer rejected). The unticked ones stay
        // recorded as rejected, otherwise the library's "rs_scopes_missing" check asks for consent again in a loop.
        const refused = asked.filter((scope) => !chosen.includes(scope));
        const store = grant as unknown as { resources?: Record<string, string>; rejected?: { resources?: Record<string, string> } };
        const split = (value: string | undefined): string[] => (value ?? '').split(' ').filter((scope) => scope !== '');
        const keptGranted = split(store.resources?.[context.resource]).filter((scope) => !asked.includes(scope));
        const keptRejected = split(store.rejected?.resources?.[context.resource]).filter((scope) => !asked.includes(scope));
        store.resources = { ...store.resources, [context.resource]: [...keptGranted, ...chosen].join(' ') };
        store.rejected = { ...store.rejected, resources: { ...store.rejected?.resources, [context.resource]: [...keptRejected, ...refused].join(' ') } };
        const grantId = await grant.save();
        if (sessionLogin !== undefined && who !== undefined) {
          // The grant belongs to the organization of this session from now on. If MARIE cannot record it, a new
          // grant is destroyed again, so that no grant exists that MARIE does not know.
          try {
            await sessionLogin.recordGrant({
              oidcGrantId: grantId,
              userId: who.userId,
              organizationId: who.organizationId,
              clientId: String(d.params['client_id']),
              clientName: clientName ?? String(d.params['client_id']),
              scopes: chosen,
            });
          } catch (error) {
            if (d.grantId === undefined) await grant.destroy().catch(() => undefined);
            throw error;
          }
        }
        await context.provider.interactionFinished(
          req,
          res,
          { consent: d.grantId === undefined ? { grantId } : {} },
          { mergeWithLastSubmission: true },
        );
        return true;
      }

      res.writeHead(405, { Allow: 'GET, POST', ...securityHeaders(false, secure) });
      res.end();
      return true;
    } catch (error) {
      console.error('[auth-server] interaction error', error instanceof Error ? error.message : error);
      if (!res.headersSent) errorPage(res, 500, v, 'error.unexpected');
      else res.end();
      return true;
    }
  };
}
