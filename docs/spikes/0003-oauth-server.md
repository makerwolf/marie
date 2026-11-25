# Spike 0003: Embedded OAuth authorization server for the MCP endpoint

- Date: 2026-11-25
- Question (ADR-0012): can MARIE embed an OAuth 2.1 authorization server so
  that an MCP client obtains a token through a standard flow and uses it
  against the MCP endpoint, with tokens bound to that endpoint and scopes
  chosen on a consent screen?
- **Result: yes, with `oidc-provider`. The complete flow runs in tests
  without a browser. No real browser and no real MCP host were tried, and
  the login is a stand-in for user accounts that do not exist yet.**

Configuration details, sources and the full list of shortcuts are in
[0003-oauth-server-notes.md](0003-oauth-server-notes.md). Research and
implementation were done by a delegated agent; the main session reviewed the
security-relevant code, re-ran all checks and tried the demo by hand.

## Decision taken

`oidc-provider` 9.15.1 (MIT) is the authorization-server library. Among the
candidates compared in spike 0002 it is the only standalone library that
covers what the MCP specification asks for without bringing its own user
model.

## What was built

- **Core:** a command may define a `preview` that computes its effect without
  changing state. A held agent action stores that preview and returns it; a
  command whose preview fails is rejected instead of queued. Pending actions
  can be listed per organization, by status and by grant.
- **`packages/auth-server`:** the configured authorization server, an
  in-memory storage adapter behind the library's adapter interface, the login
  and consent pages, and the token verifier for the MCP endpoint.
- **`packages/demo`:** one process with the MCP endpoint, the authorization
  server and the metadata documents, plus the end-to-end tests.

## Verified by running

`pnpm check`: 105 tests pass. The end-to-end test walks the flow over real
HTTP on a local port:

1. The MCP endpoint answers 401 and points to its metadata.
2. The client finds the authorization server and its metadata.
3. Authorization request with PKCE and the MCP endpoint as `resource`.
4. Login, then consent to a subset of the requested scopes.
5. Code exchanged for tokens; the MCP client lists exactly the tools the
   granted scopes allow.
6. A booking command is held and returns its preview.
7. Refresh rotates the token; the old one is refused.

| Protection | Result |
|---|---|
| Request without PKCE, or with method `plain` | refused |
| Wrong PKCE verifier | refused |
| No `resource`, or a foreign one | refused |
| Token issued for another resource, tampered or expired token | 401 at the MCP endpoint |
| Consent denied | error redirect, no code |
| Redirect URI not registered | error page, no redirect |
| Reuse of an old refresh token | the whole grant is revoked; its access tokens stop working at once |
| Implicit, password and client-credentials grants | not available |
| Dynamic client registration | off by default (404) |

The SDK's own OAuth client also completed the flow against the server.
By hand against the running demo: both metadata documents, 400 for an
authorization request without PKCE, 404 for registration.

## Findings

1. **Tokens are signed JWTs (ES256, five minutes).** The MCP endpoint
   verifies them with the public key and needs no call to the authorization
   server. An extra check against the grant makes revocation immediate.
2. **Discovery for an issuer with a path needs two extra routes** that the
   library does not serve itself. Three discovery URLs work; they are listed
   in the notes.
3. **Several library defaults had to be changed:** PKCE is required for every
   client; pushed authorization requests and DPoP are switched off (a
   DPoP-bound token would have been accepted as a plain bearer token);
   refresh tokens are issued without the `offline_access` scope, because MCP
   clients may not ask for it; the default error page was replaced because it
   loads a font from a third party.
4. **Client ID Metadata Documents work but are experimental** in the library
   and make the server fetch URLs chosen by clients. They are off by default
   and need an explicit allow function. The library's own protection against
   requests to internal addresses was not tested against real addresses.
5. **The pinned type definitions are one minor version behind the library**
   (9.13.1 against 9.15.1), because pnpm refused a release younger than its
   minimum age.

## Shortcuts that must not reach production

- One demo user with a password from an environment variable; no hashing, no
  rate limit, no second factor. Real user accounts replace this.
- Signing and cookie keys are generated at start-up; every restart
  invalidates all tokens. Production needs persisted, rotated keys.
- Storage is in memory.
- Plain HTTP on loopback, so cookies are not marked `Secure`.
- Every user maps to the one demo organization.
- Login and consent are not written to the audit log.
- A consent lasts up to 14 days and there is no screen to revoke it.
- The demo's approve route is a local test endpoint, not a review screen.

## Not covered

- A real browser, Claude Code, the MCP Inspector or any other host.
- Operation behind a TLS proxy.
- PostgreSQL storage, key management, user accounts.
- Auto-approval settings per grant (the token never carries them).
- Concurrency (two requests redeeming the same code or refresh token).

## Consequences

- ADR-0012 stands: embedding works, and the token verifier accepts keys from
  a remote source, so an external identity provider can replace the embedded
  server later.
- The MCP spike (ROADMAP Phase 0) is complete on the server side. What
  remains is the test with real hosts, which needs the owner's machine.
- Before this becomes product code: user accounts and sessions, persistent
  storage and keys, the review screen for pending actions, a screen to see
  and revoke grants, and a security review of the login and consent pages.
