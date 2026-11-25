# Spike 0003: embedded OAuth 2.1 authorization server (notes)

Date: 2026-11-25. Branch `spike/oauth-server`. Nothing committed.

Question: can MARIE embed `oidc-provider` so that an MCP client obtains a token
through authorization code + PKCE and uses it against the existing MCP
endpoint, with tokens bound to the MCP resource and scopes chosen on a consent
screen?

Answer: yes, verified by running (section 7). Real hosts (Claude Code etc.) and
real browsers were not tried. "Ran" means I executed it; "read" means I only
read it.

## 1. Library and sources

- `oidc-provider` 9.15.1 (MIT, published 2026-11-20), pinned exactly. Depends on
  `koa` 3.3.0, `jose` ^6.2.17, `debug`. `jose` is pinned to 6.2.17.
- The npm tarball contains only `lib/`. There are no docs and no type
  definitions inside it. Sources used:
  - `docs/README.md` and `docs/events.md` at tag `v9.15.1`
    (raw.githubusercontent.com/panva/node-oidc-provider/v9.15.1/docs/README.md),
    `example/routes/express.js` and `example/my_adapter.js` at the same tag.
    Fetched into a scratch directory outside the repo.
  - The installed source in `node_modules/oidc-provider/lib` where the docs say
    nothing (read: `helpers/initialize_app.js`, `actions/discovery.js`,
    `helpers/oidc_context.js`, `shared/check_resource.js`,
    `models/formats/jwt.js`, `models/grant.js`, `helpers/client_id_metadata_document.js`,
    `helpers/fetch_request.js`, `actions/authorization/sender_constraints.js`).
  - MCP specification 2026-07-28: `/basic/authorization`,
    `/basic/authorization/authorization-server-discovery`,
    `/basic/authorization/client-registration` (read).
- Types: `@types/oidc-provider` **9.13.1**, not 9.15.0. pnpm's release-age
  policy refused 9.15.0 (published the same day); pnpm offered to write an
  exclusion into `pnpm-workspace.yaml`. I reverted that and took the newest
  version old enough. 9.13.1 already types `clientIdMetadataDocument`. Licence
  MIT.
- `pnpm check` licence step passes with the new packages (122 packages).

## 2. Package layout and dependency direction

- `packages/auth-server` (`@marie/auth-server`): `server.ts` (provider
  configuration, mounting), `interactions.ts` (login, consent, CSRF, headers),
  `memory-adapter.ts` (storage), `tokens.ts` (the `Authenticate` bridge),
  `scopes.ts` (catalog from the registry). Depends on `@marie/core`,
  `@marie/mcp-server` (types only: `Authenticate`, `McpAuthInfo`), `jose`,
  `oidc-provider`.
- `packages/demo` (`@marie/demo`, private): one process serving MCP, the
  authorization server and Protected Resource Metadata; plus the flow tests.
  It uses the toy commands of `@marie/mcp-server` through a new export
  `@marie/mcp-server/demo/notes`.
- `@marie/mcp-server` does not depend on the auth server. The static-token demo
  `packages/mcp-server/demo/server.ts` is **kept as is** (still compiles, its
  tests run). Its Protected Resource Metadata still points at a placeholder.
- The bridge lives in the auth-server package. It only verifies a standard
  RFC 9068 JWT with a JWKS, so an external provider can replace the embedded
  server by passing `createRemoteJWKSet(...)` instead of the local key set.

## 3. Configuration used, with the doc section for each

All names are oidc-provider options (docs/README.md v9.15.1, "Configuration
options") unless noted.

| Setting | Value | Doc section |
|---|---|---|
| Mounting | `provider.callback()`; `req.originalUrl` set to the full path, `req.url` stripped of `/oauth` | "Mounting oidc-provider" (hapi example does the same); `helpers/oidc_context.js` `urlFor` (read) |
| Discovery for a path issuer | extra routes for path insertion, see 4 | "Mounting oidc-provider", the two Tips |
| `responseTypes` | `['code']` | `responseTypes` |
| PKCE | `pkce.required: () => true`; S256 is the only method the library accepts | `pkce.required`; `actions/authorization/sender_constraints.js` (read) |
| Grants | only `authorization_code`, `refresh_token`. The library has no password grant | FAQ "Password Grant Type, ROPC" |
| `features.devInteractions` | `enabled: false` (it accepts any password) | `features.devInteractions` |
| `features.resourceIndicators` | `getResourceServerInfo` allows only the MCP URL and returns scope list, `audience`, `accessTokenTTL`, `accessTokenFormat: 'jwt'`, `jwt.sign.alg: 'ES256'`; `defaultResource` throws `InvalidTarget` when the request names no resource | `features.resourceIndicators` and its helpers |
| Access token TTL | 300 s (resource server `accessTokenTTL`) | `getResourceServerInfo`, `ttl` |
| `rotateRefreshToken` | `true` | `rotateRefreshToken` |
| `issueRefreshToken` | any client allowed `refresh_token` (default also requires `offline_access`) | `issueRefreshToken` |
| `expiresWithSession` | always `false` | `expiresWithSession` |
| `ttl` | code 60 s, refresh token and grant 14 days, interaction 10 min, session 24 h | `ttl` |
| `extraTokenClaims` | adds `grant_id` | `extraTokenClaims` |
| `interactions.url` | `/oauth/interaction/<uid>` | `interactions.url` |
| `jwks` | one ES256 key generated at start-up | `jwks` |
| `cookies.keys` | two random keys at start-up | `cookies.keys` |
| `clientAuthMethods` | `none`, `client_secret_basic`, `client_secret_post` | `clientAuthMethods` |
| `features.pushedAuthorizationRequests`, `features.dPoP`, `introspection`, `userinfo`, `rpInitiatedLogout` | disabled (PAR and DPoP are on by default; a DPoP-bound token would be accepted as plain bearer by the endpoint) | respective feature sections; discovery output (ran) |
| `renderError` | plain page (the default pulls a web font from fonts.googleapis.com) | `renderError`; default seen in the error page output (ran) |
| `features.registration` | off unless `dynamicClientRegistration` is given | `features.registration` |
| `features.clientIdMetadataDocument` | off unless `clientIdMetadataDocuments` is given; `ack: 'draft-03'`; `allowFetch` is mandatory | `features.clientIdMetadataDocument`, `features` (acknowledging experiments) |
| `provider.proxy` | set only with option `trustProxy` | "Trusting TLS offloading proxies" |

Not configurable, observed (ran): the metadata always says
`code_challenge_methods_supported: ["S256"]` and
`authorization_response_iss_parameter_supported: true` (hard-coded in
`actions/discovery.js`), and every authorization response, including errors,
carries `iss`.

## 4. Discovery URLs (ran)

Issuer `http://127.0.0.1:<port>/oauth`. The MCP specification tells clients to
try, for an issuer with a path, in this order: (1) RFC 8414 path insertion,
(2) OpenID path insertion, (3) OpenID path appending.

| URL | Result |
|---|---|
| `/.well-known/oauth-authorization-server/oauth` (1) | 200, **needs our route** (the library does not serve it) |
| `/.well-known/openid-configuration/oauth` (2) | 200, **needs our route** |
| `/oauth/.well-known/openid-configuration` (3) | 200, served by the library under the mount |
| `/oauth/.well-known/oauth-authorization-server` | 200, library, not a URL clients use |
| `/.well-known/oauth-authorization-server`, `/.well-known/openid-configuration` (no path) | 404, correct: the issuer has a path |

All three client URLs return the identical document, and its `issuer` equals the
issuer used to build the URL (RFC 8414 section 3.3, which the spec requires
clients to check). The Protected Resource Metadata is served at
`/.well-known/oauth-protected-resource/mcp` and `/.well-known/oauth-protected-resource`
and lists the issuer.

Issuer/proxy points:
- Koa builds endpoint URLs from the `Host` header (`ctx.href`). The handler
  answers 421 for a `Host` other than the issuer's, so a forged Host cannot
  reach the metadata (ran).
- Behind a TLS-terminating proxy, `provider.proxy = true` makes the library
  trust `X-Forwarded-Proto`; with option `trustProxy` the endpoint URLs then
  become `https://` (ran with a forged header against a non-trusting and a
  trusting instance). A real proxy was not tried. When `trustProxy` is on, the
  host check also accepts `X-Forwarded-Host`; the proxy must set or strip it.

## 5. Decisions

### Token format: JWT (RFC 9068), ES256, 5 minutes

- Why JWT: the MCP endpoint can verify it with the public key only, no call
  into the authorization server's storage. That is the interface an external
  identity provider would also offer (ADR-0012: "validation side written
  against standard metadata"). The claims needed are in the token: `sub`,
  `client_id`, `scope`, `exp`, `aud` and, through `extraTokenClaims`,
  `grant_id` (all asserted in a test).
- Cost: a JWT cannot be revoked. Mitigations: 300 s lifetime, and the bridge's
  `isGrantActive` hook, which here asks the provider whether the grant still
  exists. When refresh-token reuse or code reuse destroys the grant, its
  still-unexpired access tokens are refused at once (ran). For an external
  provider this hook would be an introspection call or be dropped.
- Verification (`tokens.ts`): signature, algorithm pinned to ES256, `typ`
  `at+jwt`, `iss` equal, `aud` contains the MCP URL, `exp`, required claims,
  `sub` differs from `client_id` (refuses a client-credentials shape), user
  maps to an organization, grant active. Clock tolerance 0 (single process).
  Unit tests (ran): wrong audience, wrong issuer, wrong `typ`, `alg: none`,
  foreign key, flipped signature bit, edited payload, expired, junk, missing
  grant or scope, revoked grant.
- The MCP endpoint additionally compares the audience to its own URL
  (`expectedResource`, existing code).

### Refresh tokens

Opaque, rotated on every use. Presenting an already used refresh token returns
`invalid_grant` and destroys the whole grant, including the newest refresh
token (ran). Deviation from library default: refresh tokens are issued without
`offline_access`, because the MCP spec only says clients MAY ask for it and a
5 minute token is useless without one.

### Client registration

- Pre-registered public client `marie-demo-client`: no secret, PKCE required,
  `application_type: native`, so a loopback redirect may use any port (RFC 8252,
  `models/client.js` `#redirectAllowed`, read; ran with ports 43111 and 50999
  against a registered port-less URI). Other paths and hosts are refused (ran).
- **DCR** (option `dynamicClientRegistration`, default off): ran. Off: `POST
  /oauth/reg` is 404 and metadata has no `registration_endpoint`. On: 201, the
  client can run the whole flow. Open registration (no initial access token)
  lets anyone create clients; the consent page therefore labels every
  non-operator client "not registered by the operator" and escapes its name
  (ran with a `<b>` name). With `initialAccessToken` the endpoint answers 401
  without it (ran). Not examined: RFC 7592 management (disabled), rate limits,
  storage growth (in memory every registration stays).
- **CIMD** (option `clientIdMetadataDocuments`, default off, experimental
  draft-03 in 9.15.1): works. Ran with an injected `fetch` that serves the
  document: metadata gains `client_id_metadata_document_supported: true`; the
  flow completes with the URL as `client_id`; a `client_id` whose document says
  another `client_id` is refused; a redirect URI not in the document is
  refused (page, no redirect); a host rejected by `allowFetch` is refused
  before any fetch; `http://` URLs are never fetched. Document redirect URIs
  are exact: a document without `application_type: native` is a web client and
  gets no loopback port flexibility.
  **SSRF** (read, `helpers/fetch_request.js`, `helpers/client_id_metadata_document.js`):
  the library already requires `https`, a path, no credentials in the URL, does
  not follow redirects, uses a 2.5 s timeout, limits the body size, and destroys
  connections that resolve to special-use IP ranges (loopback, private, link
  local, ...) through an undici dispatcher hook. I could not test the real
  fetch against such an address because that guard also blocks the loopback
  test server (hence the injected `fetch` in tests); the guard silently falls
  back to "no check" with only a log warning if the undici dispatcher is not
  found. Still: enabling CIMD means the server fetches URLs chosen by
  unauthenticated parties, from inside the network. Therefore there is no allow
  all default: `allowFetch` must be supplied (host allow list, rate limit,
  egress firewall).

### Scopes

`registry.list()` is the source: `scopeCatalog()` groups commands by scope
(`notes:post`, `notes:read`, `notes:write` in the demo). The same scopes are the
resource server's scope list in the provider and `scopes_supported` in the
Protected Resource Metadata. They are not in the authorization server's own
`scopes_supported` (that lists `openid`, `offline_access`; the `discovery`
option cannot override standard properties). A request for a scope not in the
list is ignored by the library. The consent page lists each scope with its
commands and risk classes; only scopes that consist of read commands are
pre-ticked. A client that asks for no scope sees a consent page with nothing to
approve and gets no code (ran).

### Storage

`memory-adapter.ts` implements the library's `Adapter` interface (all seven
methods, TTL, `consume` rejecting a second call, `revokeByGrantId`, copies on
write) in its own file; a PostgreSQL adapter replaces `createInMemoryAdapter()`
through the `adapter` option. Tested with unit tests and indirectly by the flow.

## 6. Login, consent, CSRF, framing

- Login: one demo user (`demo-user`), password given by the caller (demo:
  `MARIE_DEMO_PASSWORD`, at least 12 characters, refuses to start otherwise;
  tests: 12 random bytes in hex per run). Compared via SHA-256 digests and
  `timingSafeEqual`; both fields are always compared. Marked as a stand-in in
  code and on the page.
- Consent: client name, client id, redirect URI, resource, one checkbox per
  requested scope with its commands, Approve and Deny. Unticked scopes are
  recorded as rejected on the grant (`rejectResourceScope`), otherwise the
  library's `rs_scopes_missing` check loops back to consent. Ticked values are
  intersected with what the request offered, so a smuggled scope is dropped
  (ran). Nothing ticked: error and re-render, no code (ran). Deny:
  `access_denied` with `state` and `iss` on the redirect (ran).
- CSRF. The library's model: the interaction is identified by an unguessable
  uid in the URL and by a signed, HttpOnly, `SameSite=Lax` cookie scoped to the
  interaction path; `interactionDetails` and `interactionFinished` fail without
  it. The library's own `devInteractions` add nothing else. I added: an HMAC of
  the uid (process-random key) in a hidden field, compared in constant time;
  rejection of a POST whose `Origin` is not the issuer origin or whose
  `Sec-Fetch-Site` is not `same-origin`; form body limited to 16 KiB and
  `application/x-www-form-urlencoded` only. Ran: no token, wrong token, wrong
  `Origin`, wrong `Sec-Fetch-Site` all 403; right token without the cookie 400;
  then the legitimate request still works.
- Framing and sniffing: `X-Frame-Options: DENY`, CSP `default-src 'none';
  style-src 'nonce-...'; frame-ancestors 'none'; base-uri 'none'`,
  `Cache-Control: no-store`, `Referrer-Policy: no-referrer`,
  `X-Content-Type-Options: nosniff` on interaction pages. The mount wrapper
  also sets the framing, no-store and nosniff headers on every response of the
  library (error pages, endpoints). No scripts at all. `form-action` is left
  out of the CSP deliberately: I believe Chromium also applies it to the
  redirects after a form post, which end at the client's redirect URI. That is
  from memory and **not verified**.
- Cookies are not `Secure` over `http://` (library derives it from the
  request). Production must serve HTTPS.

## 7. What was verified by running

Commands (each prefixed with `export NVM_DIR="$HOME/.nvm"; . "$NVM_DIR/nvm.sh"; nvm use 24 >/dev/null;`):

```
pnpm check
npx vitest run packages/demo packages/auth-server
```

`pnpm check`: 6 test files, 105 tests passed (core 22 incl. 6 new preview and
listing tests, mcp-server 24 (was 22), auth-server 9, demo 34 flow tests,
country-at 5, einvoice 11); boundaries, files and licences ok. The demo tests ran three times
in a row without a failure.

Flow tests (`packages/demo/src/flow.test.ts`, real HTTP on an ephemeral port, no
browser; `browser.ts` is a cookie jar plus manual redirects):

- 401 challenge -> `resource_metadata` -> PRM -> RFC 8414 metadata (issuer
  check) -> authorization request with PKCE S256 and `resource` -> login ->
  consent with a subset -> redirect with `code`, `state`, `iss` -> token
  exchange -> JWT claims -> MCP SDK client lists exactly the tools of the
  granted subset (`demo.notes.add`, `list`, `remove`) -> a draft command is
  audited with actor `agent`, client id, user, grant id -> `demo.notes.post`
  (scope not granted) gets the 403 `insufficient_scope` challenge.
- With all scopes: `demo.notes.post` returns `confirmation_required` with a
  `preview`; the pending action is listed with the token's grant id.
- Refresh: new refresh token differs, new access token works and keeps the
  grant id, old refresh token `invalid_grant`, newest refresh token revoked,
  unexpired access token refused (401). Refresh with another `resource`:
  `invalid_target`.
- Negatives: wrong PKCE verifier (`invalid_grant`); code reuse; missing
  `code_challenge`, `plain`, challenge without method (all `invalid_request`
  with `iss`); missing `resource` and foreign `resource` at the authorization
  endpoint (`invalid_target`) and at the token endpoint; two `resource`s;
  unregistered redirect URI (error page, no redirect, also a lookalike path);
  unknown client; wrong password; denied consent; `password`,
  `client_credentials`, `implicit` grants (`unsupported_grant_type`); `token`,
  `id_token`, `code id_token` response types refused; tampered, forged,
  truncated, foreign-server and expired tokens (401 with `resource_metadata`).
- The SDK client driving the flow itself (`StreamableHTTPClientTransport` with
  an `authProvider`): **works.** First `connect` throws `UnauthorizedError`
  after calling `redirectToAuthorization`; the test plays the browser; then
  `finishAuth(callbackParams)` (it validates `iss`) and a new connection list
  all six tools. The SDK took the scope from `scopes_supported` (no `scope` in
  the challenge), used the static client, PKCE and `resource` on its own.
  Dynamic registration or CIMD from the SDK side was not tried.
- Demo run: `MARIE_DEMO_PASSWORD=<random> pnpm --filter @marie/demo demo`
  (after `pnpm build`), `curl` of the two metadata documents and a 401 probe,
  then stopped; no process left.

Facts learned by running:
- A wrong PKCE verifier does **not** burn the code (PKCE is checked before the
  code is consumed): the right verifier still works afterwards. Only the
  verifier holder gets tokens, so this is acceptable, but not "single attempt".
- With the token endpoint omitting `resource`, the docs say a grant with one
  resource may omit it (`features.resourceIndicators` rules). Not tested.
- Access token `scope` in the token response is the granted subset.

## 8. Read only, not run

- The library's real outbound fetch and SSRF guard (CIMD), any real HTTPS.
- RFC 7592 client management, `initialAccessToken` stored in the adapter
  (`InitialAccessToken` model), request objects (JAR), the device flow.
- Behaviour in real browsers, with Claude Code, claude.ai, MCP Inspector.
- Concurrent `consume` calls; the adapter is single-threaded.
- Docs for `pkce` and `interactions` are empty in the README section headers
  (the text sits under `pkce.required`, `interactions.policy`, `interactions.url`).

## 9. What did not work or needed a workaround

- `pnpm add @types/oidc-provider` (9.15.0) was blocked by the release-age
  policy and pnpm tried to add an exclusion; reverted, 9.13.1 used.
- The library does not serve the path-inserted discovery URLs; the wrapper
  rewrites them.
- Without `req.originalUrl` the library drops the `/oauth` prefix from every
  URL it builds.
- `defaultResource` is the only hook that runs when the authorization request
  has no `resource`; throwing from it is the way to make `resource` mandatory.
- The default error page loads a Google font. Replaced.
- Upstream `jose` has no `KeyLike` export in 6.x; test code uses the
  `generateKeyPair` return type.

## 10. Security shortcuts in the spike (must not reach production)

1. One hard-wired demo user with a shared password; no account store, no
   lockout, no rate limit, no MFA, no password hashing (compared in clear text
   in memory).
2. Signing key and cookie keys are generated at every start: no persistence, no
   rotation, no key-id history. All tokens and refresh chains die on restart.
3. In-memory storage: no persistence, unbounded growth (sweeps are lazy), single
   process only, no atomic consume across processes.
4. Plain HTTP on loopback; cookies are not `Secure`. Production needs HTTPS,
   HSTS and a correct `trustProxy` setup.
5. DCR, when enabled, is open registration unless an initial access token is
   set; no rate limit or quota.
6. CIMD, when enabled, depends on the library's SSRF guard (not tested against
   real addresses) and on a caller-supplied `allowFetch`. No egress controls.
7. No audit of authorization events (login, consent, token issue, reuse); the
   library emits events (`docs/events.md`) that are not wired up.
8. `organizationIdFor` maps every user to the demo organization; `autoApprove`
   is never set from the token (per-grant policy must come from MARIE data).
9. The approve route of the demo is a loopback-only curl endpoint, not the
   review UI. The MCP endpoint's `allowedHosts` and `Origin` checks are demo
   values.
10. Consent has no "remember" or revoke UI, no grant list, no step-up flow
    beyond the library's re-consent when a larger scope is requested.
11. `expiresWithSession: false` and refresh without `offline_access`: a grant
    outlives the browser login up to 14 days. A revocation UI must exist first.
12. The bridge's grant check reads the provider's storage; an external
    identity provider needs an equivalent.
13. No `Secure`/`__Host-` cookie names; interaction cookie path scoped but
    default names.

## 11. Open questions

1. Real users: how do accounts, login, MFA and "remember me" integrate with
   `findAccount` and the interaction session? Where does the organization of a
   grant come from (the consent screen needs an organization choice for users in
   several)?
2. Where do `agent_grant` rows live relative to the provider's `Grant`?
   Suggestion: one table keyed by the provider's grant id, holding the
   per-grant `autoApprove` policy and a revocation flag that `isGrantActive`
   reads.
3. Make `resource` optional at the authorization endpoint for clients that do
   not send it (spec says clients MUST, so refusing is correct, but hosts may
   differ)? Needs the interop test.
4. Should the consent screen offer the presets from docs/AI.md 2.3 (read only,
   assistant, bookkeeper)?
5. Refresh token lifetime and grant lifetime (14 days here) versus how often
   users must re-consent.
6. CIMD: allow list or trust policy, and whether to show the client's `logo_uri`
   (the docs warn it must be prefetched and served from a trusted server).
7. Library version policy: CIMD is experimental and minor releases may break it
   (`ack: 'draft-03'` makes the provider throw at start-up when it changes).
   Pin with `~` or exactly, as done here.
8. Promote the "WWW-Authenticate scope" hint: the MCP endpoint's 401 carries no
   `scope`; clients then use `scopes_supported` (all scopes). A token request
   for fewer scopes is the client's choice.
