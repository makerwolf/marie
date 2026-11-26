# Spike 0013: development server on the real ledger, and domain errors as results

> **Superseded (2026-11-26):** the development server described here, with its single development user, the in-memory
> OAuth server and `/dev/approve`, was removed when MCP and OAuth moved onto the real sign-in with stored grants
> ([spike 0022](0022-mcp-on-real-sign-in-notes.md)). The error model (section 1) and the lessons below still hold; the
> instructions for running `pnpm dev:server` do not.

Status: built and tested on 2026-11-26. DEVELOPMENT PREVIEW: single user, no
sign-in, no UI. Not for real data, not for deployment.

## What was built

1. **Domain errors are results** (`@marie/core`, `@marie/ledger`, `@marie/mcp-server`).
2. **`@marie/server`** (`packages/server`): one process that serves the real
   ledger commands through MCP, backed by PostgreSQL.

### 1. Error model

Before: a handler that threw `LedgerError` or `PostingError` made
`CommandExecutor.execute` reject with the exception. The unit of work rolled
back (PostgreSQL transaction), so nothing was stored and no audit event was
written, but the caller got an exception, not a result. In the MCP adapter that
exception left `createToolServer`'s handler; to my reading of the SDK it ends
up as an `isError` result carrying the raw exception message (not run). For a
database error that message could contain SQL. When the human approved a held
command and it failed, the exception propagated, everything rolled back and the
action stayed `pending` (this was already tested in `commands.db.test.ts`).

Now:

- `@marie/core` has `DomainError<Code>` (stable `code`, human `message`).
  `LedgerError` and `PostingError` extend it (least invasive: they keep their
  names, their code unions and `instanceof`). The database package's translated
  errors (`translateDbError`) already return `LedgerError`, so they need no
  change. The country API's `OutsideKnowledgeError` and `NotSupportedYetError`
  were already mapped to `PostingError` by the booking commands.
- The executor lets a `DomainError` propagate through the unit of work, so it
  rolls back, and only then turns it into
  `{ status: 'rejected', reason: 'domain_error', code, details: message }`.
  This holds for `execute` and for `approve`.
- Audit: unchanged policy. Every other rejection (`forbidden`, `invalid_input`,
  `unknown_command`, `preview_failed`, ...) writes no audit event, and neither
  does `domain_error`. Rejected commands are not audited; only effects are.
- Pending actions: a command that fails on a rule during `approve` rolls back
  the whole unit, including the status change. The action **stays `pending`**
  (as before), the human gets the `domain_error` result and can try again or
  decline. No new state was added. An unexpected error during approval also
  leaves it pending and propagates.
- `preview` that throws a `DomainError` still gives `preview_failed`, now with
  the `code` as well. A preview that throws anything else now **propagates**
  (before, its message was put into `details`, which could leak internals).
  This is the one place where an existing behaviour changed beyond the new
  reason; the tests were adapted.
- MCP: `toToolResult` writes `isError: true` with `<code>: <message>`, for
  example `tax_code_not_valid: Line 1: tax code AT:vat.x is not valid on the
  date of this booking.` A preview refusal reads `preview_failed (<code>): ...`.
  An unexpected error in a handler is reported to the operator through
  `onError` and the agent only gets `internal_error: The command failed
  unexpectedly. Nothing was changed. ...`.
- Tests that expected `rejects.toMatchObject({ code })` now check the result
  (`reason: 'domain_error', code`). The in-memory unit of work has no
  transaction, as before: only the PostgreSQL unit of work rolls back.

### 2. The development server

Composition root `packages/server`: PostgreSQL unit of work, the Austrian
country module, `registerLedgerCommands`, `registerTaxProfileCommands`,
`registerBookingCommands`, the MCP endpoint at `/mcp`, the embedded
authorization server under `/oauth`. Modelled on `packages/demo/src/app.ts`.
Scopes offered come from the registry (`scopeCatalog`): `ledger:read`,
`ledger:write`, `ledger:post`, `audit:read`.

Files: `app.ts` (`startDevServer`), `bootstrap.ts`, `commands.ts`, `main.ts`
(entry), `server.db.test.ts`.

**Bootstrap** runs at start-up, not as a separate script: one command less
between "migrated" and "agent connected", and the end-to-end test runs exactly
what a developer runs. It is idempotent and never changes existing data:

- Organization (country AT, EUR), development user and owner membership with
  fixed ids (the application role cannot search for organizations: row-level
  security; `ensureOrganization` in `@marie/db` checks the known id).
- Chart template for `MARIE_DEV_VAT_SCHEME` (default `AT:standard`), only
  when the organization has no account yet.
- Tax profile period from 2026-01-01, only when there is none. Development
  defaults, not tax advice: cash basis (`profitMethod: cash_basis`), VAT basis
  `cash`, filing `monthly` where the scheme charges VAT (`none` otherwise),
  profit VAT treatment `net` unless the scheme forces one (small business:
  `gross`).
- Chart and profile go through the command layer as the development user, so
  they are audited. If the existing profile has another scheme than the
  environment, it logs a warning; switch schemes with a fresh database.

## How to run it

```bash
cp .env.example .env            # dev-only values; change MARIE_DEV_PASSWORD
pnpm db:up                      # PostgreSQL in Docker (127.0.0.1:54329)
pnpm db:migrate                 # migrations as the owner role (separate step)
pnpm dev:server                 # builds, then starts on 127.0.0.1:3930
```

Without a `.env`, pass the password in the shell:
`MARIE_DEV_PASSWORD=<12+ characters> pnpm dev:server`. The server connects as
`marie_app` (`MARIE_DATABASE_URL`, default is the dev container) and refuses
to start with a superuser or BYPASSRLS role. The log prints the endpoints, the
sign-in (user name `dev`, the password from the environment) and a ready-made
`curl` line whenever a command is held for approval. Stop with Ctrl-C.
Everything under `/oauth` needs the server to be running; its keys, grants and
tokens are in memory and gone on restart.

Environment: `MARIE_DATABASE_URL`, `MARIE_DEV_PASSWORD` (>= 12 characters),
`MARIE_DEV_PORT` (default 3930; 3920 is refused), `MARIE_DEV_VAT_SCHEME`,
`MARIE_DEV_DCR=1` (dynamic client registration, off by default).

### Approving held commands (stand-in)

```bash
curl -H 'x-marie-dev-approve: yes' http://127.0.0.1:3930/dev/pending
curl -X POST -H 'x-marie-dev-approve: yes' http://127.0.0.1:3930/dev/approve/<pendingActionId>
```

Approval runs `executor.approve` as the development user (a human actor), so
the audit event shows the agent as actor and the user as confirmer. A command
that fails a rule on approval answers HTTP 409 with the `domain_error` result
and stays pending.

### Connecting Claude Code (UNTESTED)

Spike 0002 documents `claude mcp add --transport http marie-demo
http://127.0.0.1:3917/mcp --header "Authorization: Bearer <token>"` for a
static bearer token. That does not apply here: tokens come from the OAuth
server. The equivalent form without a header would be

```bash
claude mcp add --transport http marie-dev http://127.0.0.1:3930/mcp
```

followed by signing in through Claude Code's MCP menu (`/mcp`). This was not
run; spike 0003 lists "behaviour with Claude Code" as untested too. If the host
cannot use the pre-registered public client `marie-dev-client` (PKCE S256,
redirect `http://127.0.0.1/callback` on any port), start the server with
`MARIE_DEV_DCR=1`. The end-to-end test uses the MCP client SDK and the
authorization code flow with PKCE against the real server.

## Stand-ins and security limits

- One development user, no user management, password from the environment,
  compared in constant time; the user name is `dev` (new optional
  `loginName` on the auth server's user, default is its id).
- `/dev/approve/*` and `/dev/pending` are the stand-in for the review UI:
  loopback peer only, header `x-marie-dev-approve: yes`, any `Origin` header is
  refused. Anyone who can run a process on this machine can approve.
- OAuth grants, tokens, refresh chains and signing keys are in memory (the
  auth server's in-memory adapter); a restart signs every agent out.
- Listens on 127.0.0.1 only; `Host` is checked against `127.0.0.1` and
  `localhost`. No TLS.
- The fixed development ids make the organization findable; nothing else about
  it is secret. Do not point this at a database with real data.
- Errors of the HTTP layer go to the log, never to the caller; handler errors
  that are not domain errors never reach the agent (`internal_error`).

## Other changes

- `@marie/db`: `ensureOrganization`, optional fixed `ids` for
  `createOrganization`, `assertApplicationRole`, subpath export `./testing`
  (the test helpers, used by the server's end-to-end test).
- `@marie/demo`: subpath export `./browser` so the server test reuses the
  authorization-flow helpers instead of a second OAuth client.
- `scripts/check-boundaries.mjs`: only `@marie/server` may depend on
  `@marie/db` together with a country module (production dependencies and
  non-test sources); only `@marie/db` and `@marie/server` may depend on
  `@marie/db` at all. Rules for core and ledger unchanged.
- Root scripts: `dev:server`; `test:db` now includes `packages/server`.
- No new third-party dependencies, no migrations.

## Open points

- Sign-in, user management and the review UI do not exist; the approval
  stand-in is temporary.
- Persistent OAuth grants, tokens and keys (and `agent_grant` rows, which the
  table already has but nothing writes).
- Claude Code interop is untested; so is a long-running session (access
  tokens live 300 s by default and rely on refresh tokens).
- Switching the VAT scheme of an existing development database needs a fresh
  database (`docker compose -f docker-compose.dev.yml down -v`).
- Whether `tax_profile.set` (risk `irreversible`) and `chart.install_template`
  should keep needing a human for the bootstrap-like setup an agent might want
  to do is a product decision; today they do.
- The login user name is `dev`; the user's id is a fixed UUID.
- Lesson: do not start the dev server from a working tree in which a build is
  being changed. Work on changes in a separate worktree, so the server runs a
  consistent build against a migrated database.

## Checked by the main session

On 2026-11-26: `pnpm check` (687 tests) and `pnpm test:db` (136 tests)
repeated, both green. The server was started once against the dev database
on a spare port: bootstrap created organization, chart (37 accounts) and tax
profile; `/mcp` without a token answers 401; `/dev/pending` answers 403
without the header and with an `Origin` header, 200 with the header; the
resource metadata lists the four scopes. Added afterwards: the server refuses
to start with the placeholder password of `.env.example`. Not tried: a real
MCP host (Claude Code) signing in and calling tools.

## First trial with Claude Code (project owner, 2026-11-26)

- `claude mcp add --transport http marie-dev http://127.0.0.1:3930/mcp` alone
  fails: Claude Code wants dynamic client registration and reports
  "Incompatible auth server: does not support dynamic client registration".
  It works with the pre-registered client instead:
  `claude mcp add --transport http --client-id marie-dev-client --callback-port 8765 marie-dev http://127.0.0.1:3930/mcp`
  (Claude Code redirects to `http://localhost:<port>/callback`).
- The sign-in form was then refused with "Cross-site request refused." in a
  real browser. Cause (concluded from the code and known browser behaviour,
  not measured in that browser): the pages sent `Referrer-Policy: no-referrer`,
  under which a browser sends `Origin: null` on the page's own form post, and
  the cross-site check refused any origin other than the server's. Fixed in
  `packages/auth-server/src/interactions.ts`: the policy is `same-origin`, and
  an opaque origin is accepted only together with `Sec-Fetch-Site: same-origin`.
  The test client never set these headers, which is why no test caught it.
- After the fix the sign-in went through: the consent page appeared (read
  scopes pre-ticked, write scopes unticked) and Claude Code connected, as
  reported by the project owner.
- With the granted scopes Claude Code then, without help: listed the 37
  accounts (`account.list`), recorded an office-supplies expense of 100 net
  plus 20 tax as a draft (`booking.record_expense`; it found the category and
  read back the balanced lines and the tax point), and on "post the draft"
  received `confirmation_required` and told the user that a human has to
  approve it in MARIE and that it cannot do so itself.
- `vat_return.compute` failed with `internal_error`: the server was running
  code that reads the `filing` table while migration 0006 had not been applied
  to the dev database. The server had been started from an unfinished
  intermediate build while another change was in progress in the same working
  tree. The message gave no hint, and the real exception was only in the
  server's terminal. After applying migration 0006 and restarting the server,
  `vat_return.compute` for November 2026 returned line 060 = 20,00 and an
  estimated credit of 20,00, as reported by the project owner.
- Built in response: `startDevServer` now calls `checkSchemaVersion`
  (`@marie/db`) before it binds its port. It compares the migration files the
  code ships (names and SHA-256, as the runner reads them) with
  `schema_migration` and refuses to start unless they match, naming the pending
  migrations and `pnpm db:migrate` (or, if the database is ahead of the code,
  the unknown migrations; or a changed file). `marie_app` may only read
  `schema_migration`; the migration runner grants that `SELECT` on every run
  (no new migration), so a database migrated before this change needs one
  `pnpm db:migrate` first; the start-up message says so.
- Also built: an unexpected error in a command handler is now logged by the dev
  server as `[error] ref <id> command <name>: <ErrorName>: <message>` followed
  by the stack trace (and causes). The agent still gets only the fixed
  `internal_error` text, now as `internal_error (ref <id>): ...` with the same
  random 8-character id, so a human can match the two.
