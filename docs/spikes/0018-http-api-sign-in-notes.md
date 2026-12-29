# Spike 0018: HTTP API and human sign-in (ADR-0018, step 1a)

Status: built and tested on 2026-11-26. The server side a browser app needs.
No frontend in this step. (When this was written the development server
`pnpm dev:server` still existed; it was retired when MCP and OAuth moved onto
this sign-in, see [spike 0022](0022-mcp-on-real-sign-in-notes.md), which also
encrypts the TOTP secrets named below as a weakness.)

## What was built

- **`pnpm server`** (`packages/server/src/serve.ts`, `web/server.ts`): the real
  server. PostgreSQL as the application role, schema check at start, country
  registry, file store, the API below, optional static serving of a web build.
- **HTTP API generated from the command registry**: `POST /api/commands/{name}`,
  `GET /api/commands` (JSON Schemas, versioned by a hash), pending actions.
- **Human sign-in**: password (Argon2id) plus a mandatory TOTP second factor,
  ten recovery codes, server-side sessions, rate limiting in PostgreSQL,
  password change, TOTP re-enrolment, session list.
- **First-run setup** with a one-time token.
- **Bytes**: raw-body upload that runs `receipt.capture`, download of stored
  files, and the **file access log** (also written by `receipt.get_file` for
  agents), with the command `file_access.list`.
- **Operator reset** (`pnpm auth:reset <e-mail>`, owner role).
- **Migration `0009_sign_in.sql`**.

Files: `packages/db/migrations/0009_sign_in.sql`; `packages/db/src/{auth-store,setup,file-access-log}.ts`;
`packages/files/src/access-log.ts`; `packages/receipts/src/file-content.ts`
(plus `getFileById` in the repository ports and a new command in `commands.ts`);
`packages/server/src/web/*` (`api`, `auth-service`, `password`, `totp`, `tokens`,
`security`, `http`, `catalog`, `static`, `server`, `config`, `admin`),
`packages/server/src/{serve,admin-main}.ts`; `.env.example`; root scripts
`server` and `auth:reset`.

No new third-party dependency. `zod` (already used by five packages) is now also
a dependency of `@marie/server`, for the JSON Schemas of the catalog. `@marie/files`
moved from a dev to a normal dependency of `@marie/db`.

## Running it

```bash
pnpm db:migrate                      # owner role; applies 0009
MARIE_DATABASE_URL=postgres://marie_app:...@host/marie pnpm server
```

On a database without users the server prints a **setup token once**:

```
FIRST-RUN SETUP. No user exists yet. Setup token (shown once, valid until the first user is confirmed):
  <43 characters>
```

Environment variables (all in `.env.example`): `MARIE_DATABASE_URL`,
`MARIE_PUBLIC_ORIGIN` (unset on a plain-http first start), `MARIE_PORT` (3940),
`MARIE_BIND` (127.0.0.1), `MARIE_TRUSTED_PROXIES` (0), `MARIE_WEB_DIR`,
`MARIE_FILE_DIR`, `MARIE_MAX_FILE_MB` (20), `MARIE_SESSION_IDLE_MINUTES` (240),
`MARIE_SESSION_MAX_DAYS` (7), `MARIE_SESSION_REMEMBER_DAYS` (30, 1 to 90; the default and the maximum of "stay signed in"), `MARIE_TOTP_ISSUER`.

An existing development database must be migrated (`pnpm db:migrate`) before
either server starts with this code: the schema check refuses to start otherwise.

## API for the frontend

Everything is JSON under `/api`, same origin as the web app, no CORS. Time
values are ISO 8601 strings.

### What the client must send

| Request | Header |
| --- | --- |
| every `POST`, `PUT`, `PATCH`, `DELETE` | `X-Marie-Request: 1` |
| JSON bodies | `Content-Type: application/json` (an empty body means `{}`) |
| upload | `X-Marie-File-Name: <percent-encoded UTF-8 name>`, any content type except form types and JSON |
| every request | the session cookie (the browser sends it by itself) |

A browser adds `Origin` and `Sec-Fetch-Site` itself. A client that is not a
browser and holds a session cookie must add `Origin: <public origin>` (or
`Sec-Fetch-Site: same-origin`); without a cookie it may leave both out (sign-in
from a command line).

### Errors

Every error body: `{ "error": { "reason": "...", "code": "...", "message": "..." } }`
(`code` only for domain errors and password problems; some add fields, such as
`retryAfterSeconds` or `attemptsLeft`). `reason` is stable and meant for programs;
`message` is for people and never contains SQL, paths or secrets.

| Status | `reason` |
| --- | --- |
| 400 | `invalid_input`, `invalid_json`, `invalid_password` (`code`: `too_short`, `too_long`, `is_email`), `invalid_code`, `empty_file`, `unsupported_country` |
| 401 | `unauthenticated`, `invalid_credentials`, `invalid_code`, `invalid_pending_token` |
| 403 | `forbidden`, `not_allowed_to_decide`, `cross_site_request`, `reauthentication_failed`, `not_a_member`, `invalid_setup_token`, `no_organization` |
| 404 | `unknown_command`, `unknown_pending_action`, `file_not_found`, `unknown_session`, `not_found` |
| 405 | `method_not_allowed` (with `Allow`) |
| 409 | `not_pending`, `setup_closed`, `setup_not_started` |
| 413 | `payload_too_large` |
| 415 | `unsupported_media_type` |
| 422 | `domain_error` (`code` = the rule's stable code), `preview_failed` |
| 429 | `too_many_attempts` (`Retry-After` header, `retryAfterSeconds`) |
| 500 | `internal_error` with `ref`: 8 hex characters; the operator's log has the detail under the same `ref` |

Rejected commands map once and for all: 400 the input does not fit the schema,
403 missing scope or not allowed to decide, 404 unknown, 409 a pending action
that is not pending, **422 a business rule refused it** (the request is
well-formed and allowed, the books say no; `code` names the rule).

### Commands

- `GET /api/commands` -> `{ version, commands: [{ name, description, scope, risk, inverse, input, output }] }`.
  `input` and `output` are JSON Schema (draft 2020-12, as `z.toJSONSchema`
  produces). Only the commands the caller may use. Sorted by name, deterministic;
  `version` is the first 16 hex characters of the SHA-256 of the canonical JSON of
  `commands` (also the `ETag`; `If-None-Match` gives 304). The session response
  carries `commandsVersion` so the client knows when to refetch. Generate the typed
  client from an **owner's** catalog.
- `POST /api/commands/{name}` with the input as the body.
  - `200` the output of the command, as the body. Commands that change state
    answer with `X-Marie-Audit-Seq`.
  - `202` `{ status: "confirmation_required", pendingActionId, preview? }`. A human
    actor normally never gets this; the mapping exists.
  - `4xx` / `500` as above.
- Channel is `ui`; actor type `user`; the audit log records the signed-in user.

Scopes of a human come from the role in the current organization:

| Role | Scopes |
| --- | --- |
| `owner` | every scope of the registry |
| `member` | every scope except `file_access:read` |
| `accountant_readonly` | scopes of which **every** command has risk `read`, except `file_access:read`: `audit:read`, `files:read`, `ledger:read`, `receipts:read` |

Deviation from the brief: `member` lacks `file_access:read`, because the access
log is for owners only and the registry has no per-role check. No scope in the
registry mixes read and write commands today (a unit test asserts it); a scope
that did would be left out for the accountant as a whole.

### Pending actions (for human actors; not for `accountant_readonly`)

- `GET /api/pending-actions?status=pending|approved|rejected` -> `{ pendingActions: [{ id, command, input, preview, status, requestedAt, channel, requestedBy: { type, id, grantId } }] }`.
  Only actions of agents that act on behalf of the signed-in user: those are the
  ones this user may decide.
- `POST /api/pending-actions/search` with `{ status, text, titles?, limit?, before? }` -> as the list, but only the actions in which every word of
  `text` occurs (since 2026-12-29). Reads only. `titles` names the commands as the page shows them (`draft` for a draft nobody asked to post): the
  server has no such words.
- `POST /api/pending-actions/{id}/approve` -> as a command result (200 with the output, 422 when a rule refuses; the action stays pending then).
- `POST /api/pending-actions/{id}/decline` -> `200 { status: "declined", pendingActionId }`.

### Sign-in

| Endpoint | Body | Answer |
| --- | --- | --- |
| `POST /api/auth/sign-in` | `{ email, password }` | `200 { status: "second_factor_required", pendingToken, expiresInSeconds: 300, methods: ["totp", "recovery_code"] }`. Never a session. |
| `POST /api/auth/second-factor` | `{ pendingToken, code, remember? }` (6-digit TOTP, or a recovery code in any spelling; `remember` is a boolean, default false: "stay signed in") | `200` the session view and `Set-Cookie`. |
| `POST /api/auth/sign-out` | `{}` | `204`, cookie cleared; the same when not signed in. |
| `GET /api/auth/session` | | `200 { user, organization, organizations, scopes, session: { id, expiresAt, idleTimeoutSeconds, remembered }, rememberDays, rememberMaxDays, commandsVersion }`, or 401. |
| `PUT /api/auth/remember-days` | `{ days }` (whole number, 1 to `rememberMaxDays`, else `400 invalid_input`) | `200 { rememberDays, rememberMaxDays }`. No re-authentication; same origin rules as the other state-changing routes; no audit entry (like the other auth settings). |
| `POST /api/auth/organization` | `{ organizationId }` | `200` the new session view; `403 not_a_member`. |
| `GET /api/auth/sessions` | | `{ sessions: [{ id, current, createdAt, lastSeenAt, expiresAt, clientAddress, userAgent }] }` |
| `DELETE /api/auth/sessions/{id}` | | `200 { ended: 1 }`; `404 unknown_session` (also for another user's session) |
| `DELETE /api/auth/sessions` | | ends all **other** sessions: `200 { ended: n }` |
| `POST /api/auth/password` | `{ currentPassword, newPassword, code }` | `200 { endedSessions }`; all other sessions end |
| `POST /api/auth/totp/begin` | `{ currentPassword, code }` | `200 { secret, otpauthUri }` (the frontend renders the QR code); the old authenticator keeps working |
| `POST /api/auth/totp/confirm` | `{ code }` (from the new secret) | `200 { recoveryCodes }` (new set, shown once); other sessions end |
| `POST /api/auth/recovery-codes` | `{ currentPassword, code }` | `200 { recoveryCodes }` (new set) |

`code` in the re-authentication steps is a fresh TOTP code or an unused recovery
code. Sequence of a sign-in:

```
client                                  server
  POST /api/auth/sign-in {email,password}
                                        verify password (a dummy hash for unknown e-mail)
  <- 200 {pendingToken}                 pending token: 5 min, 5 wrong codes, single purpose
  POST /api/auth/second-factor {pendingToken, code, remember?}
                                        TOTP step must be higher than any accepted before, or a recovery code (once)
  <- 200 session view, Set-Cookie       new random session id, only its SHA-256 is stored
  GET  /api/auth/session ...            cookie from here on
```

The cookie: `marie_session=<43 chars>; Path=/; HttpOnly; SameSite=Strict`, with `; Max-Age=<remember lifetime>`
only for a remembered session. Without "stay signed in" the cookie has no `Max-Age` (it ends when the browser closes);
the server still ends the session after the idle time (`MARIE_SESSION_IDLE_MINUTES`) or the absolute time
(`MARIE_SESSION_MAX_DAYS`). A remembered session (`remember: true`) lives the person's own number of days (`app_user.remember_days`, migration 0065, set through `PUT /api/auth/remember-days`; NULL means the default), never more than `MARIE_SESSION_REMEMBER_DAYS` (30): the effective days are `min(own ?? maximum, maximum)`, the cookie's `Max-Age` is that lifetime, and a change affects only sessions made afterwards (a stored value above a lowered maximum is capped at sign-in). The session view reports the effective days as `rememberDays` and the maximum as `rememberMaxDays`; the web app offers the field on the settings page. The session stores
its own idle limit of the same length (`user_session.idle_seconds`, migration 0064; NULL means the server's limit), so it
has no idle timeout in effect. The session view reports that limit as `idleTimeoutSeconds` and `remembered`; the
session list has `remembered` too. Switching the organization does not touch the cookie, so the kind stays. The agent
login (`agent-login.ts`) makes ordinary sessions (cookie with `Max-Age` = absolute lifetime).
With an https public origin (or an https request) `__Host-marie_session=...; Secure`.

### First-run setup

| Endpoint | Body | Answer |
| --- | --- | --- |
| `GET /api/setup` | | `{ needed, stage: "none" \| "enrolment_pending" \| "complete" }` |
| `POST /api/setup` | `{ setupToken, email, displayName, password, organizationName, country }` | `201 { totp: { secret, otpauthUri }, baseCurrency }` |
| `POST /api/setup/confirm` | `{ setupToken, code }` | `200 { recoveryCodes }`; the setup token is deleted |

```
fresh database:  server prints the setup token (once)
  GET  /api/setup                       -> needed: true, stage: none
  POST /api/setup {...}                 -> user, organization (base currency = the country module's default),
                                           owner membership, password, PENDING TOTP secret; one transaction
  (the user scans the QR code; the account cannot sign in yet)
  POST /api/setup {...} again           -> replaces the abandoned attempt (same user and organization,
                                           new values and a new secret): an abandoned setup can be repeated
  POST /api/setup/confirm {code}        -> the secret is proven; recovery codes shown once; setup is closed
  POST /api/auth/sign-in ...            -> normal sign-in (the next TOTP code: the confirming code is spent)
  then, as commands: chart.install_template, tax_profile.set
```

Setup is possible while no user exists, or while the only user has not
confirmed the second factor. It is serialised by an advisory lock, so
concurrent setups leave one account. A restart before the first confirmed user
prints a new token (the old one stops working). A database that already has users
without credentials (the development database) offers no setup.

### Bytes

- `POST /api/files/receipts`: **the raw file as the body** (one file per
  request), name in `X-Marie-File-Name` (percent-encoded), optional `?kind=invoice|till_receipt|credit_note|other`.
  Runs `receipt.capture` with source `upload` (same sniffing, limit, audit,
  duplicate detection). `201` when new, `200` with `duplicateOf` when the bytes existed. The size
  limit is enforced while the body streams in (`413`), and a bigger `Content-Length`
  is refused before reading. `400 empty_file`, `422 unsupported_file_type`, `415` for form and JSON content types.
- `GET /api/files/{fileId}`: the stored file. Needs `files:read`. Headers:
  `Content-Type` decided again from the bytes (anything that no longer agrees
  with the stored type is served as `application/octet-stream`), `X-Content-Type-Options: nosniff`,
  `Content-Disposition` (`inline` only for PDF, PNG, JPEG; XML and everything
  else `attachment`; an ASCII fallback name plus `filename*`), `Content-Security-Policy: default-src 'none'; sandbox; frame-ancestors 'self'; base-uri 'none'`,
  `Cache-Control: private, no-store`. The read, the authorisation and the
  access log entry are one database transaction.
- `file_access.list` (command, scope `file_access:read`, owners): `{ limit, beforeId } -> { entries: [{ id, occurredAt, actorType, actorId, onBehalfOfUserId, grantId, channel, fileId, receiptId }], nextBeforeId }`, newest first.

### Other

`GET /api/health` -> `{ status: "ok" }`. Any other path: the static web build if
`MARIE_WEB_DIR` is set (`index.html` as fallback for paths without an extension,
dotfiles and traversal refused, symbolic links must stay inside, never a directory
listing, strict CSP for the app), else a JSON 404.

Headers on **every** API response: `Cache-Control: no-store`, `Pragma: no-cache`,
`X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`,
`Referrer-Policy: same-origin` (not `no-referrer`: see spike 0013),
`Content-Security-Policy: default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'`,
`Cross-Origin-Resource-Policy` and `-Opener-Policy: same-origin`; with https also
`Strict-Transport-Security: max-age=31536000`.

## Decisions and reasons

**Login lookup without an organization.** `app_user` is visible only inside an
organization, and sign-in happens before one is known. The credential tables
(`user_credential`, `recovery_code`, `user_session`, `pending_sign_in`,
`sign_in_throttle`, `setup_token`) have RLS enabled and forced, **no grant to
`marie_app` and no policy for it**. The application reaches them only through
29 `SECURITY DEFINER` functions (`auth_*`) owned by the migration owner, with
`search_path = pg_catalog, pg_temp`, `EXECUTE` revoked from `PUBLIC` and granted
to `marie_app`. `auth_login_lookup(email)` returns four columns for one user.
Because `FORCE ROW LEVEL SECURITY` applies to the owner too, the functions need
a way to see `app_user`, `membership` and `organization` across tenants: three
**`SELECT`-only policies for the owner role** (the role that runs the migration;
it connects only to run migrations and to run the operator reset). The other
choice, a policy on `current_setting(...)`, could be set by the application
itself, which is exactly what must not work. Tests: `marie_app` gets
`permission denied` on every table, cannot see users outside an organization,
and every function is checked for owner, `prosecdef`, fixed `search_path` and ACL.
A bug or SQL injection in the application can still call the functions (it can
check one e-mail's password hash through `auth_login_lookup`), but cannot list
users, sessions, secrets or codes. Time is an argument of every function, so
lifetimes and back-off are tested without waiting.

**Password hash.** `crypto.argon2` of Node 24 (added in v24.7.0; documentation
read at nodejs.org on 2026-11-26: parameters `message`, `nonce` (at least 8, 16
recommended), `parallelism`, `tagLength`, `memory` in KiB, `passes`, optional
`secret` and `associatedData`; algorithms `argon2d|argon2i|argon2id`), no native
add-on, no dependency. **Argon2id, 64 MiB, 3 passes, 1 lane, 16-byte salt,
32-byte tag**, about 70 ms per hash on the development machine (OWASP's floor is
19 MiB / 2 passes). Stored as `$argon2id$v=19$m=65536,t=3,p=1$<salt>$<tag>`; the
parameters travel with the hash, a sign-in with weaker stored parameters re-hashes
(tested), comparison is `timingSafeEqual`, input is NFKC-normalised. The async
variant runs in libuv's thread pool (four hashes of 64 MiB at once at most).
Rules: 12 to 256 characters, no composition rules, not the e-mail address, no
lookup of leaked passwords (no outbound calls). An unknown e-mail verifies a dummy hash,
so the answer and the work are the same.

**TOTP.** RFC 6238 on RFC 4226 with `node:crypto`: SHA-1, 30 s, 6 digits, window
+-1 step, tested against the RFC vectors (RFC 4226 appendix D, RFC 6238 appendix B
with eight digits). Replay: the highest accepted time step is stored per user and a
code is accepted only for a higher step, atomically in SQL (eight concurrent
submissions of one code: one wins). The code that confirms an enrolment is spent
too. Secrets are 160 bits. Recovery codes: ten of the form `xxxxx-xxxxx` (about 50
bits each), stored as SHA-256, single use.

**Sessions.** 256 random bits (base64url); only SHA-256 is stored, so a database
dump holds no usable session. Idle lifetime 4 h, absolute lifetime 7 days (both
configurable; sessions are moved forward in the database at most once a minute).
A new id at every sign-in. A removed membership takes effect at once (the session
falls back to another organization or none). Password change and TOTP
confirmation end all other sessions.

**Rate limiting** (PostgreSQL, survives restarts). Per account (key: SHA-256 of
the e-mail, so unknown addresses behave the same; for second-factor and
re-authentication guesses: the user id) the first 5 failures are free, then the
account waits 30 s, 60 s, 120 s ... up to 15 minutes. Per client address: 20 free
failures, then the same doubling. A key quiet for an hour starts from zero. A
success resets the account counter, never the address counter. Nothing is locked
for good, so someone who knows an e-mail can delay its owner by at most 15 minutes
at a time (the price of not locking out forever). The pending token survives 5
wrong codes. IPv6 clients are keyed by their /64. With `MARIE_TRUSTED_PROXIES=N`
the address is the N-th entry from the right of `X-Forwarded-For` (entries left of
it are client-controlled and never used); with 0 the header is ignored.

**CSRF.** Every state-changing request needs `X-Marie-Request: 1`; if
`Sec-Fetch-Site` is present it must be `same-origin`; if `Origin` is present it
must be this server's (the configured public origin, or, unset, the one the request
was addressed to); an opaque `Origin: null` only together with
`Sec-Fetch-Site: same-origin` (the rule fixed after the real-browser bug of spike
0013); with neither header, a request **without** a session cookie passes (a
command-line client signing in) and one **with** a cookie is refused. A cross-site
form cannot add the custom header, a cross-site `fetch` that adds it needs a
preflight this server never answers. SameSite=Strict is the second line. Bodies:
JSON only, 16 KiB for the auth endpoints, the base64 size of the file limit plus
256 KiB for commands (read only after authentication).

**Upload format.** A raw body with the name in a header, not multipart: a
multipart parser is the largest part of a hand-written HTTP stack and a classic
source of bugs, and a dependency is not wanted. A raw body streams, the size limit
works byte by byte, and a browser sends a `File` as the body of `fetch`/`XHR`
directly (upload progress works with XHR). One file per request is a requirement
anyway. The limit: the bytes are base64-encoded for `receipt.capture`, so a
request holds the file twice for a moment (20 MB: about 70 MB of memory).

**Files and inline display.** A file is never given a type by its name: the sniffed
type is checked again at download. PDF, PNG, JPEG are `inline`, XML is an
attachment. The `sandbox` CSP (no `allow-scripts`) means uploaded content can
never run script in MARIE's origin. Caveat for the frontend: Chromium's built-in
PDF viewer does not render under `Content-Security-Policy: sandbox`; show PDFs by
fetching the bytes and rendering them with a library in the page, or decide on a
relaxation when the viewer exists.

**Access log.** `file_access_log` is a tenant table (RLS) and append-only
(trigger, for the application role, the owner and a superuser alike). One helper,
`readStoredFile` in `@marie/receipts`, is the only path to file content: lookup,
read, hash check, log entry. The command `receipt.get_file` and the HTTP download
both use it, in the unit of work that authorised the read; a failed read (damaged
or missing bytes) logs nothing and answers 500 with a reference.

**Unexpected errors.** Same mechanism as MCP: `newErrorRef` and `formatCommandError`
(both reused, nothing moved); the caller gets only `ref`.

## Operator recovery

There is no e-mail yet. A locked-out single user recovers with a **recovery
code** (any one of ten signs in; then re-enrol the authenticator and get a new
set). If those are gone too, the operator on the database machine runs

```bash
MARIE_DATABASE_OWNER_URL=postgres://marie_owner:...@host/marie pnpm auth:reset person@example.test
```

which prints a new generated password, a new authenticator key (and its
`otpauth://` URI) and ten new recovery codes, **once**, ends all the person's
sessions and clears the sign-in throttling. It works for a user that never had
credentials. It needs the owner role: the application role has no access to the
tables. The person changes the password and re-enrols at once.

## Limits and weaknesses

- **TOTP secrets are stored in plain text** in `user_credential` (they must be
  readable to verify codes). A database dump gives them away, together with
  password hashes that are memory-hard. Encrypting them with a key from the
  environment is the obvious next step; not done to keep the first start free of key handling.
- A setup token printed in a terminal is a bearer secret for as long as setup is open;
  the first request wins. Run the first setup before the server is reachable from outside.
- No HTTP-level `Host` check; a rebinding attack has no cookie to use (SameSite=Strict)
  and state-changing requests need same-origin proof, but a configured public origin
  could also pin the `Host`. Not done.
- Rate limits are per account and per address: a botnet that knows an e-mail can keep the
  account in a 15-minute wait. There is no alert and no CAPTCHA.
- `receipt.capture` through the upload holds the file in memory twice; fine at 20 MB.
- Downloads read the whole file into memory (the file store port has no stream); no `Range`.
- `file_access:read` is also offered by the development server's OAuth server (it lists every scope of the registry); agents can be granted it.
- The sign-in tests use test hash parameters (fast); the production parameters are checked only for their value and format.
- One process is assumed for the in-process parts (the setup is serialised in the database anyway).
- Not tested: a real browser, TLS, a real reverse proxy.

## Left for later steps

- **Passkeys** as the preferred method (next slice of ADR-0018).
- **MCP and OAuth on the real sign-in**: the authorization server uses this
  sign-in instead of the development user, with grants and refresh tokens stored in
  `agent_grant` (the table exists, nothing writes it); the `/dev/approve` stand-in is
  removed once the approvals screen exists.
- **E-mail based password reset** and e-mail confirmation (no mail sending exists).
- User management (invite, roles, remove), revoking sessions of other users, an audit view of sign-ins.
- Encryption of TOTP secrets; an `X-Marie-Request`-free read-only token for the local bridge, if ever needed.
- The frontend: React app against `GET /api/commands`.

## Checked

`pnpm check` green (909 tests passed, 199 skipped because they need the
database); `pnpm test:db` green (366 passed, 1 skipped: the existing performance test). Smoke test by hand of `pnpm server`'s entry on a throw-away database
(setup state, static fallback, headers, token printed once) and of the reset CLI.
