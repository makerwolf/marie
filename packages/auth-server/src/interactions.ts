/**
 * Login and consent pages for oidc-provider "interactions" (docs: "User
 * flows"). Server-rendered HTML, no framework, no scripts.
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
  /** Scopes this user may grant to an agent in this organization (their role's scopes, without the human-only ones). */
  readonly offerableScopes: ReadonlySet<string>;
}

export type LoginResult<T> = { readonly ok: true; readonly value: T } | { readonly ok: false; readonly status: number; readonly message: string; readonly restart?: boolean };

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
  readonly csrfKey: Buffer;
  /** Client ids that were registered by the operator, as opposed to dynamically or by metadata document. */
  readonly isOperatorClient: (clientId: string) => boolean;
}

const MAX_BODY_BYTES = 16 * 1024;
const PATH = /^\/interaction\/([A-Za-z0-9_-]{8,128})(?:\/(login|second-factor|consent))?$/;

export function escapeHtml(value: unknown): string {
  return String(value)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

/** Anti-framing, anti-sniffing and no-cache headers, plus a CSP that only allows our own nonce'd style. */
export function securityHeaders(nonce?: string): Record<string, string> {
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
    'Content-Security-Policy': `default-src 'none'; style-src ${nonce === undefined ? "'none'" : `'nonce-${nonce}'`}; frame-ancestors 'none'; base-uri 'none'`,
  };
}

function digest(value: string): Buffer {
  return createHash('sha256').update(value).digest();
}

/** Constant-time equality of two strings of any length (compares their SHA-256 digests). */
export function constantTimeEqual(a: string, b: string): boolean {
  return timingSafeEqual(digest(a), digest(b));
}

function csrfToken(context: InteractionContext, uid: string): string {
  return createHmac('sha256', context.csrfKey).update(`interaction:${uid}`).digest('base64url');
}

function page(title: string, body: string): { html: string; nonce: string } {
  const nonce = randomBytes(16).toString('base64url');
  const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>${escapeHtml(title)}</title>
<style nonce="${nonce}">
body{font:16px/1.5 system-ui,sans-serif;max-width:40rem;margin:2rem auto;padding:0 1rem}
dt{font-weight:600;margin-top:.75rem}dd{margin:0;word-break:break-all}
fieldset{margin:1rem 0}label{display:block;margin:.5rem 0}
.warn{border:1px solid #b45309;padding:.5rem .75rem}.err{color:#b91c1c}
button{font:inherit;padding:.4rem 1rem;margin-right:.5rem}
small{display:block;color:#555}
</style>
</head>
<body>
${body}
</body>
</html>`;
  return { html, nonce };
}

function send(res: ServerResponse, status: number, title: string, body: string): void {
  const { html, nonce } = page(title, body);
  res.writeHead(status, { 'Content-Type': 'text/html; charset=utf-8', ...securityHeaders(nonce) });
  res.end(html);
}

function errorPage(res: ServerResponse, status: number, message: string): void {
  send(res, status, 'Error', `<h1>Something went wrong</h1><p>${escapeHtml(message)}</p>`);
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

function clientSection(context: InteractionContext, clientId: string, name: string | undefined, redirectUri: string): string {
  const operator = context.isOperatorClient(clientId);
  return `<dl>
<dt>Application</dt><dd>${escapeHtml(name ?? clientId)}</dd>
<dt>Client ID</dt><dd>${escapeHtml(clientId)}</dd>
<dt>Returns you to</dt><dd>${escapeHtml(redirectUri)}</dd>
<dt>Wants to use</dt><dd>${escapeHtml(context.resource)}</dd>
</dl>${operator ? '' : '<p class="warn">This application was not registered by the operator of this server. Its name is chosen by the application itself. Only continue if you started this connection yourself.</p>'}`;
}

export function createInteractionHandler(context: InteractionContext, mountPath: string) {
  const { login: sessionLogin, user: demoUser } = context;
  if ((sessionLogin === undefined) === (demoUser === undefined)) throw new Error('Give the interaction handler exactly one of `user` and `login`.');
  const formAction = (uid: string, step: 'login' | 'second-factor' | 'consent') => `${mountPath}/interaction/${encodeURIComponent(uid)}/${step}`;
  const csrfField = (uid: string): string => `<input type="hidden" name="csrf" value="${escapeHtml(csrfToken(context, uid))}">`;

  function renderLogin(res: ServerResponse, d: Details, clientName: string | undefined, error?: string, status?: number): void {
    const clientId = String(d.params['client_id']);
    const real = sessionLogin !== undefined;
    const body = `<h1>Sign in to MARIE</h1>
${real ? '<p>Sign in with your MARIE account to let this application work for you.</p>' : '<p><strong>Demo sign-in (spike): one demo user, not real accounts.</strong></p>'}
${clientSection(context, clientId, clientName, String(first(d.params['redirect_uri']) ?? ''))}
${error === undefined ? '' : `<p class="err" role="alert">${escapeHtml(error)}</p>`}
<form method="post" action="${escapeHtml(formAction(d.uid, 'login'))}" autocomplete="off">
${csrfField(d.uid)}
${real ? '<label>E-mail address <input name="email" type="email" required autocomplete="username"></label>' : '<label>User name <input name="username" required autocomplete="username"></label>'}
<label>Password <input name="password" type="password" required autocomplete="current-password"></label>
<button type="submit">${real ? 'Continue' : 'Sign in'}</button>
</form>`;
    send(res, status ?? (error === undefined ? 200 : 401), 'Sign in', body);
  }

  function renderSecondFactor(res: ServerResponse, d: Details, clientName: string | undefined, pendingToken: string, error?: string, status?: number): void {
    const body = `<h1>Second factor</h1>
<p>Enter the code from your authenticator app, or a recovery code.</p>
${clientSection(context, String(d.params['client_id']), clientName, String(first(d.params['redirect_uri']) ?? ''))}
${error === undefined ? '' : `<p class="err" role="alert">${escapeHtml(error)}</p>`}
<form method="post" action="${escapeHtml(formAction(d.uid, 'second-factor'))}" autocomplete="off">
${csrfField(d.uid)}
<input type="hidden" name="pending" value="${escapeHtml(pendingToken)}">
<label>Code <input name="code" required autocomplete="one-time-code" inputmode="text"></label>
<button type="submit">Sign in</button>
</form>`;
    send(res, status ?? (error === undefined ? 200 : 401), 'Second factor', body);
  }

  function renderConsent(res: ServerResponse, d: Details, clientName: string | undefined, who: SessionUser | undefined, error?: string): void {
    const details = d.prompt.details as { missingResourceScopes?: Record<string, string[]> };
    const missing = new Set(details.missingResourceScopes?.[context.resource] ?? []);
    const allowedByRole = (scope: string): boolean => who === undefined || who.offerableScopes.has(scope);
    const rows = context.catalog
      .filter((info) => missing.has(info.scope))
      .map((info) => {
        // Pre-tick only scopes that merely read. Anything that changes data
        // is the user's explicit choice.
        const readOnly = info.commands.every((command) => command.risk === 'read');
        const allowed = allowedByRole(info.scope);
        const list = info.commands.map((c) => `${escapeHtml(c.name)} (${escapeHtml(c.risk)})`).join(', ');
        const note = allowed ? '' : '<small class="err">Your role in this organization may not grant this permission.</small>';
        return `<label><input type="checkbox" name="scope" value="${escapeHtml(info.scope)}"${readOnly && allowed ? ' checked' : ''}${allowed ? '' : ' disabled'}> <strong>${escapeHtml(info.scope)}</strong><small>${list}</small>${note}</label>`;
      })
      .join('\n');
    const identity =
      who === undefined
        ? `<p>Signed in as ${escapeHtml(demoUser?.displayName ?? '')}.</p>`
        : `<p>Signed in as ${escapeHtml(who.displayName)}. The application will work in <strong>${escapeHtml(who.organizationName)}</strong> (your role there: ${escapeHtml(who.role)}). The permission stays with that organization.</p>`;
    const body = `<h1>Allow access?</h1>
${identity}
${clientSection(context, String(d.params['client_id']), clientName, String(first(d.params['redirect_uri']) ?? ''))}
${error === undefined ? '' : `<p class="err" role="alert">${escapeHtml(error)}</p>`}
<form method="post" action="${escapeHtml(formAction(d.uid, 'consent'))}">
${csrfField(d.uid)}
<fieldset><legend>Permissions requested. Unticked permissions are not granted.</legend>
${rows || '<p>This application asked for no permission that this server can grant.</p>'}
</fieldset>
${rows === '' ? '' : '<button type="submit" name="decision" value="approve">Approve</button>'}
<button type="submit" name="decision" value="deny">Deny</button>
</form>`;
    send(res, error === undefined ? 200 : 400, 'Allow access', body);
  }

  async function load(req: IncomingMessage, res: ServerResponse, uid: string): Promise<{ d: Details; clientName: string | undefined } | undefined> {
    let d: Details;
    try {
      d = (await context.provider.interactionDetails(req, res)) as unknown as Details;
    } catch {
      errorPage(res, 400, 'This sign-in session has expired or was not started in this browser. Start again from the application.');
      return undefined;
    }
    if (d.uid !== uid) {
      errorPage(res, 400, 'This page does not belong to your current sign-in session.');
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

  /** Returns true when the request was for an interaction route. `path` has the mount path removed. */
  return async function handle(req: IncomingMessage, res: ServerResponse, path: string): Promise<boolean> {
    const match = PATH.exec(path);
    if (match === null) return false;
    const [, uid = '', step] = match;

    try {
      if (req.method === 'GET' && step === undefined) {
        const loaded = await load(req, res, uid);
        if (loaded === undefined) return true;
        const { d, clientName } = loaded;
        if (d.prompt.name === 'login') {
          // Already signed in to MARIE in this browser: no form, straight on to the consent.
          const who = await sessionLogin?.current(req);
          if (who !== undefined) await finishLogin(req, res, who.userId);
          else renderLogin(res, d, clientName);
        } else if (d.prompt.name === 'consent') {
          const who = await sessionLogin?.current(req);
          if (sessionLogin !== undefined && (who === undefined || who.userId !== d.session?.accountId)) {
            errorPage(res, 400, 'Your MARIE session ended or belongs to someone else. Start again from the application.');
          } else renderConsent(res, d, clientName, who);
        } else errorPage(res, 501, `Unsupported step "${d.prompt.name}".`);
        return true;
      }

      if (req.method === 'POST' && (step === 'login' || step === 'second-factor' || step === 'consent')) {
        if (!sameOrigin(req, context.origin)) {
          errorPage(res, 403, 'Cross-site request refused.');
          return true;
        }
        const form = await readForm(req);
        if (form === undefined) {
          errorPage(res, 400, 'Unsupported or oversized form.');
          return true;
        }
        const loaded = await load(req, res, uid);
        if (loaded === undefined) return true;
        const { d, clientName } = loaded;
        if (!constantTimeEqual(form.get('csrf') ?? '', csrfToken(context, uid))) {
          errorPage(res, 403, 'The form token is missing or wrong. Reload the page and try again.');
          return true;
        }

        if (step === 'login' || step === 'second-factor') {
          if (d.prompt.name !== 'login') {
            errorPage(res, 400, 'Not waiting for a sign-in.');
            return true;
          }
          if (sessionLogin === undefined) {
            if (step !== 'login' || demoUser === undefined) {
              errorPage(res, 400, 'No such step.');
              return true;
            }
            // Both comparisons always run, so the response time does not tell
            // which of the two was wrong.
            const userOk = constantTimeEqual(form.get('username') ?? '', demoUser.loginName ?? demoUser.id);
            const passwordOk = constantTimeEqual(form.get('password') ?? '', demoUser.password);
            if (!(userOk && passwordOk)) {
              renderLogin(res, d, clientName, 'User name or password is wrong.');
              return true;
            }
            await finishLogin(req, res, demoUser.id);
            return true;
          }
          if (step === 'login') {
            const result = await sessionLogin.password({ email: form.get('email') ?? '', password: form.get('password') ?? '', req });
            if (!result.ok) renderLogin(res, d, clientName, result.message, result.status);
            else renderSecondFactor(res, d, clientName, result.value.pendingToken);
            return true;
          }
          const pending = form.get('pending') ?? '';
          const result = await sessionLogin.secondFactor({ pendingToken: pending, code: form.get('code') ?? '', req });
          if (!result.ok) {
            if (result.restart === true) renderLogin(res, d, clientName, result.message, result.status);
            else renderSecondFactor(res, d, clientName, pending, result.message, result.status);
            return true;
          }
          res.setHeader('Set-Cookie', result.value.setCookie);
          const signedIn = await sessionLogin.current({ headers: { cookie: result.value.setCookie.split(';')[0] ?? '' } } as IncomingMessage);
          if (signedIn === undefined) {
            errorPage(res, 500, 'Signing in failed.');
            return true;
          }
          await finishLogin(req, res, signedIn.userId);
          return true;
        }

        // consent
        if (d.prompt.name !== 'consent') {
          errorPage(res, 400, 'Not waiting for a decision.');
          return true;
        }
        const who = await sessionLogin?.current(req);
        if (sessionLogin !== undefined && (who === undefined || who.userId !== d.session?.accountId)) {
          errorPage(res, 400, 'Your MARIE session ended or belongs to someone else. Start again from the application.');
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
        const details = d.prompt.details as { missingResourceScopes?: Record<string, string[]>; missingOIDCScope?: string[] };
        const asked = details.missingResourceScopes?.[context.resource] ?? [];
        // Only scopes that were actually asked for, and that the user's role may hand on, can be granted, whatever the form says.
        const offered = new Set(asked.filter((scope) => who === undefined || who.offerableScopes.has(scope)));
        const chosen = [...new Set(form.getAll('scope'))].filter((scope) => offered.has(scope));
        if (chosen.length === 0) {
          renderConsent(res, d, clientName, who, 'Tick at least one permission, or press Deny.');
          return true;
        }
        const accountId = d.session?.accountId;
        if (accountId === undefined) {
          errorPage(res, 400, 'No signed-in user.');
          return true;
        }
        const { Grant } = context.provider;
        const grant = d.grantId === undefined ? new Grant({ accountId, clientId: String(d.params['client_id']) }) : await Grant.find(d.grantId);
        if (grant === undefined) {
          errorPage(res, 400, 'The grant for this session no longer exists.');
          return true;
        }
        if (details.missingOIDCScope !== undefined) grant.addOIDCScope(details.missingOIDCScope.join(' '));
        grant.addResourceScope(context.resource, chosen.join(' '));
        // Record the unticked ones as rejected, otherwise the library's
        // "rs_scopes_missing" check asks for consent again in a loop.
        const refused = asked.filter((scope) => !chosen.includes(scope));
        if (refused.length > 0) grant.rejectResourceScope(context.resource, refused.join(' '));
        const grantId = await grant.save();
        if (sessionLogin !== undefined && who !== undefined) {
          // The grant belongs to the organization of this session from now on.
          await sessionLogin.recordGrant({
            oidcGrantId: grantId,
            userId: who.userId,
            organizationId: who.organizationId,
            clientId: String(d.params['client_id']),
            clientName: clientName ?? String(d.params['client_id']),
            scopes: chosen,
          });
        }
        await context.provider.interactionFinished(
          req,
          res,
          { consent: d.grantId === undefined ? { grantId } : {} },
          { mergeWithLastSubmission: true },
        );
        return true;
      }

      res.writeHead(405, { Allow: 'GET, POST', ...securityHeaders() });
      res.end();
      return true;
    } catch (error) {
      console.error('[auth-server] interaction error', error instanceof Error ? error.message : error);
      if (!res.headersSent) errorPage(res, 500, 'Unexpected error.');
      else res.end();
      return true;
    }
  };
}
