# Spike 0022: MCP and OAuth on the real sign-in, with stored grants (ADR-0018, section 2)

Status: built and tested on 2026-11-26. The development server (`pnpm dev:server`, one development user, in-memory
OAuth, `/dev/approve`) is gone; `pnpm server` serves agents.

## What was built

- **One process, one origin.** `pnpm server` serves `/api/*` (the web app's API), `/mcp` (the MCP resource),
  `/oauth/*` (the embedded authorization server, oidc-provider), the two discovery documents under `/.well-known/`,
  and the web build. Issuer (`<origin>/oauth`) and resource (`<origin>/mcp`) come from `MARIE_PUBLIC_ORIGIN`, or from
  the address the server listens on.
- **Human authentication with the MARIE account.** The authorization server has no accounts or passwords of its
  own. Its sign-in and consent pages call MARIE's `AuthService` (the same password, TOTP, recovery code, throttling and
  session code as the API).
- **Stored grants.** Authorization codes, refresh tokens, sessions and interactions live in PostgreSQL
  (`oauth_record`), signing keys in `oauth_signing_key` (sealed), what a user consented to in `agent_grant`. Everything
  survives a restart; a grant can be listed, revoked, and its activity read.
- **Token to actor.** A verified access token is mapped, on every request, through the stored grant to an agent `Actor`
  with scopes, `onBehalfOfUserId`, `grantId` (the `agent_grant.id`), the organization and the grant's `autoApprove` list.
- **Commands for humans:** `agent.list_grants`, `agent.revoke_grant`, `agent.list_activity` (scopes `agents:read`,
  `agents:write`; never offered to agents). Pending actions already name the grant that asked.
- **Encryption at rest** of TOTP secrets and signing keys with `MARIE_SECRET_KEY` (AES-256-GCM).
- **Retired:** `pnpm dev:server`, the development bootstrap (organization, user, chart, tax profile), `/dev/approve`,
  `/dev/pending`, the in-memory OAuth wiring in `packages/server`. `packages/demo` (the protocol demo with toy notes)
  keeps using the in-memory adapter and its demo user.
- **Migration `0010_agent_grants.sql`.**

Files: `packages/db/migrations/0010_agent_grants.sql`; `packages/db/src/{oauth-adapter,agent-grant-repository}.ts`
(plus `auth-store.ts`); `packages/core/src/agents.ts`; `packages/auth-server/src/{interactions,server,tokens}.ts`;
`packages/mcp-server/src/http.ts` (a `scopesSupported` option); `packages/server/src/web/{server,agent-login,keys,secret-box,log,catalog,config,auth-service,admin}.ts`,
`packages/server/src/{serve,admin-main}.ts`; `packages/web/src/api/generated.ts` (regenerated: three new commands) and
`packages/web/e2e/harness.ts` (one line: the harness passes a key).

## Flows

### Connecting an agent

```
agent (Claude Code)                browser                          MARIE server
  claude mcp add ... /mcp
  POST /mcp (no token)  ------------------------------------------>  401, WWW-Authenticate: resource_metadata
  GET  /.well-known/oauth-protected-resource/mcp  ---------------->  resource, authorization server, scopes
  GET  /.well-known/oauth-authorization-server/oauth ------------->  endpoints (no registration endpoint unless enabled)
  opens  /oauth/auth?client_id=...&code_challenge=...&resource=...  ->  the library stores the interaction
                                    302 /oauth/interaction/<uid>
                                    - a MARIE session cookie is present: no form, on to the consent
                                    - none: "Sign in to MARIE": e-mail + password, then the code (TOTP or recovery code)
                                      -> the same AuthService as /api/auth/*, same rate limits; sets the MARIE session cookie
                                    consent page: the organization of the session and the user's role, scopes with the
                                      commands behind them; read-only scopes ticked, write scopes not; scopes the role may
                                      not grant are shown disabled; human-only scopes are not shown at all
                                    POST consent -> grant saved by the library, agent_grant row (organization, user, client,
                                      scopes, expiry) written, 302 to the client's redirect URI with the code
  POST /oauth/token (code + PKCE verifier + resource)  ----------->  access token (JWT, 5 min), refresh token
  POST /mcp  Authorization: Bearer ...  -------------------------->  tools/list limited by granted scopes
```

### What an agent does and who decides

```
agent: journal.post  -> executor: risk "book", actor is an agent -> held: pending action (records grantId)
human (web app / API): GET /api/pending-actions -> POST /api/pending-actions/{id}/approve
   -> the command runs as the agent: audit event with actor = client, grantId, onBehalfOfUserId, confirmedByUserId
human: agent.list_activity {grantId} -> the audited commands of that grant, newest first, paged by beforeSeq
```

### Revocation and expiry

`agent.revoke_grant` (own grants only) sets `revoked_at`, deletes the grant's records (codes, refresh tokens, the library's
grant) in the same transaction. The next request with a still-unexpired access token fails with 401, because every request
looks the grant up (`agent_grant_resolve`: unknown, revoked and expired grants resolve to nothing). A refresh token stops
working at once. Refresh-token reuse (a consumed token presented again) makes the library destroy the grant; the adapter
turns that into `revoked_at` as well, so the user sees it as revoked.

## Decisions and reasons

**Consent rendering.** The authorization server's own server-rendered pages, driven by the MARIE session, not a page in
the React app. It already lists the commands behind each scope, it carries the CSRF and clickjacking protections fixed after
the real-browser bug (HMAC of the interaction id in every form, same-origin check with the opaque-`null` rule,
`X-Frame-Options: DENY`, `frame-ancestors 'none'`, `no-store`), and it needs no change in `packages/web`.

**Deviation: no redirect to the web app's sign-in.** The design asked for a redirect to the web app with a validated
return path. That does not work with the app as it is: its sign-in returns with a client-side navigation
(`navigate({ to })`), which cannot leave the single-page app for `/oauth/...`; and the session cookie is `SameSite=Strict`, so
the redirect chain that begins at the agent's authorization request may not carry it. I was asked to stay out of
`packages/web`. So the interaction pages carry their own sign-in form over the same code. Result: one sign-in
implementation, one set of limits, no open-redirect surface (there is no return path to validate: the library's own
`resume` URL is the only place the browser is sent to, and it is tied to the interaction id and a signed cookie). If the app
later honours a full-page return, the redirect can replace the form.

**Scopes an agent can get.** The scopes of the user's role in the organization of the session, without the human-only scopes
(`agents:read`, `agents:write`, `file_access:read`; `HUMAN_ONLY_SCOPES` in `@marie/core`). They are cut at consent (the
form is filtered on the server), and again on every request: the actor's scopes are the grant's scopes intersected with the
role's today, so a downgrade takes write tools away at once and a removed membership ends the grant's use. A read-only
accountant cannot be talked into granting write scopes (tested, also with a forged form).

**Organization.** The grant is bound to the organization the session acts in at consent time and shown on the consent
page. Switching organization in the web app afterwards does not move the agent (tested). A second consent in a browser that
still has the library's session reuses its earlier grant for that client: close the browser or connect from a fresh one to
connect the same client to another organization.

**Token format and storage.** Access tokens are signed JWTs (ES256, 5 minutes, `typ: at+jwt`, audience the MCP URL, claim
`grant_id`): short, and revocation does not rely on them (the grant is looked up per request). Refresh tokens and
authorization codes are opaque. The library looks tokens up by the value a client presents, so the adapter stores the
**SHA-256 of that value** (`id_hash`) and drops `jti` (which is the value) from the stored payload: a database dump holds
no code or refresh token that can be presented. Models that carry no bearer secret (sessions, interactions, grants) are
stored as given; the library's session cookie is signed with a key that is not in the database. Not encrypted: the payload
(grant id, account id, scope, expiry, PKCE challenge, rotation counters): nothing in it opens a door. Consuming a code or
refresh token is one atomic `UPDATE ... WHERE consumed_at IS NULL`; concurrent consumers: one wins (the old adapter
contract the in-memory version met by being single-threaded). Expired records are deleted hourly by the running server.

**Database access.** As in 0009: RLS enabled and forced on `oauth_record` and `oauth_signing_key`, a policy for the
migration owner only, no privilege for `marie_app`; `SECURITY DEFINER` functions (`oauth_*`, `agent_grant_resolve`,
`auth_totp_*`) with a fixed `search_path`, executable by `marie_app` only. `agent_grant` stays a tenant table with its
policy; the owner gets one more policy for the definer functions (a token does not say which organization it is for, so
`agent_grant_resolve` finds the grant first and returns the organization). Tested: the application role gets `permission denied`
on the two tables, no stored record contains a token value, the functions' owner, definer flag, search path and ACL.

**Signing keys.** Generated at the first start (ES256), stored as AES-256-GCM ciphertext of the private JWK (associated
data `oauth_signing_key:<kid>`), loaded at every start; the same key signs after a restart (tested). Rotation: at each start,
and once a day while running, a new key is created if the newest is older than **90 days**; it signs from the next start
(the running provider keeps its key set), all non-retired keys verify, and a key a newer one has replaced for **7 days** is
retired (published keys and verification stop). Restart at least every 90 days (any update does). The library's cookie keys
are random per start: an interaction in flight (10 minutes) does not survive a restart; nothing else depends on them.

**Encryption at rest** (`MARIE_SECRET_KEY`, 32 random bytes, base64). `pnpm server` refuses to start without it and prints
`openssl rand -base64 32` (nothing is generated into a file). Sealed value: `0x01 | key id (4 bytes) | nonce (12) | ciphertext | tag (16)`;
associated data names the row (`user_credential:totp:<user id>`, `oauth_signing_key:<kid>`), so a value moved to another
row does not open. At start, before anything is served: every stored signing key is opened with the
configured key (a wrong key, a tampered value or a moved value stops the start with an error). Plain-text TOTP secrets
(20 bytes: the first version of the sign-in) are sealed in place, values sealed with another configured key are
re-sealed, and every TOTP secret and mail password is checked against the key by the operator command `pnpm secrets:reseal`
(`reseal` in `admin-main.ts`, owner role; a one-shot `reseal` service in the Compose file runs it before `marie`). Until
2026-12-04 the server did this at start through definer functions that handed all sealed values to the application role;
migration 0047 took those functions away from it. Compare-and-set, so runs at once cannot clash; a second run does nothing. Key change: put the new key in `MARIE_SECRET_KEY` and the old one in
`MARIE_SECRET_KEY_PREVIOUS`; remove the old one after one start. `pnpm auth:reset` needs the key too. The key is as
sensitive as the database: **keep it with the database backups, and not in the same place as them unprotected**; without it
the encrypted values are unreadable (users would enrol again; agents would have to be connected again).

**Clients.** The pre-registered public client for local tools (PKCE S256, redirect `http://127.0.0.1/callback` or
`http://localhost/callback`, any port; since 2026-12-09 also the path `/oauth/callback` on both hosts, the default
of the stdio bridge `mcp-remote` that the Claude desktop app needs, read from mcp-remote 0.18.1 and not tried with
the real app) has the id `marie-local-agent` (`MARIE_AGENT_CLIENT_ID`). **Dynamic client
registration is off** (`MARIE_AGENT_DCR=1` turns it on, `MARIE_AGENT_DCR_TOKEN` requires a registration token): open
registration lets anyone create clients; the consent page always says when a client was not registered by the operator,
and shows the name the client chose for itself.

**Pending actions.** The pending action stores the full requesting actor including `grantId`; the API list returns it.
`autoApprove` is read from the grant (`agent_grant.auto_approve`) into the actor; nothing writes it yet, so every `book`
command of an agent is held, as before.

## Connecting Claude Code

```bash
claude mcp add --transport http --client-id marie-local-agent --callback-port 43111 marie http://127.0.0.1:3940/mcp
```

Then start the sign-in from Claude Code (`/mcp`). The browser opens the MARIE page: sign in (or be signed in already),
tick what the agent may do, approve. Use the address you configured (`MARIE_PUBLIC_ORIGIN`); the server answers only for the
host in the issuer (421 otherwise): `localhost` and `127.0.0.1` are different hosts. **This form was not tried with a real
Claude Code** (the protocol, PKCE, refresh and the MCP SDK client are tested end to end); if a host cannot use a
pre-registered client, switch dynamic client registration on with a token.

## Settings added

`MARIE_SECRET_KEY` (required), `MARIE_SECRET_KEY_PREVIOUS`, `MARIE_AGENT_CLIENT_ID`, `MARIE_AGENT_GRANT_DAYS` (90),
`MARIE_AGENT_DCR`, `MARIE_AGENT_DCR_TOKEN`. Removed with the dev server: `MARIE_DEV_PASSWORD`, `MARIE_DEV_PORT`,
`MARIE_DEV_VAT_SCHEME`, `MARIE_DEV_DCR`, `MARIE_DEV_FILE_DIR` (now `MARIE_FILE_DIR`), `MARIE_DEV_MAX_FILE_MB`
(now `MARIE_MAX_FILE_MB`). `pnpm import:sevdesk` now needs `--organization-id` and `--user-id` (it defaulted to the
development ones).

## Limits and open points

- Grants are per user: `agent.list_grants` and `agent.revoke_grant` handle the caller's own grants. An owner cannot see or
  revoke a member's agents (there is no admin scope yet). `agents:write` is given to every role, also the read-only
  accountant, so that anyone can disconnect their own agent.
- Access tokens stay valid in the library's sense for 5 minutes after revocation, but MARIE refuses them at once (the
  grant is looked up per request); an external resource server that only verified the JWT would not.
- One lookup of the grant and one of the memberships per MCP request: two small queries.
- No UI yet for the grant list (the commands exist and are in the generated API client), for `autoApprove`, or for the
  `last used` display; the approvals screen of the web app is the place for them.
- The consent form is in English only (the web app is German first); a later step can translate it or move it into the app.
- The interaction cookie of the library is `SameSite=Lax`, signed with a per-start key.
- `pnpm web:dev` (Vite on another origin) is for the app only: for agents run the built app from the server's origin.
- The audit view of `agent.list_activity` shows audited commands only (reads are not audited; `receipt.get_file` shows in
  the file access log).
- Not tested: a real Claude Code, TLS, a reverse proxy in front of `/oauth` (`MARIE_TRUSTED_PROXIES` makes the library
  honour `X-Forwarded-*`).

## Checked

`pnpm check` green (1132 tests passed, 206 skipped without the database), `pnpm test:db` green (386 passed, 1 skipped, the
existing performance test), `pnpm test:e2e` green (16 tests, a real browser against the real server).
