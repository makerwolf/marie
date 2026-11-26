# Spike 0010: persistence foundation (notes)

Date: 2026-11-26. Branch `feat/persistence`. Code: `packages/db` (`@marie/db`), `packages/ledger` (`@marie/ledger`), the
unit-of-work port in `packages/core/src/unit-of-work.ts`. Nothing is committed yet. This is a first durable slice, not
a finished persistence layer; the shortcuts and gaps are listed at the end.

## What exists

| Part | Where | What it does |
|---|---|---|
| Unit-of-work port | `core/src/unit-of-work.ts`, `core/src/commands.ts` | `CommandExecutor` runs handler + audit append (+ pending-action status change) inside `UnitOfWork.run`. Handlers get `context.tx`, an opaque `TransactionHandle` from which they fetch typed stores by `StoreKey<T>`. Core knows no SQL and no driver. In-memory implementations still work (`InMemoryUnitOfWork`, no rollback). |
| Ledger commands | `ledger/src` | Zod-described commands over a `LedgerRepository` interface; `InMemoryLedgerRepository` for unit tests. Country-neutral (tax codes are opaque keys). |
| PostgreSQL package | `db/src`, `db/migrations`, `db/bootstrap` | Migration runner, schema types, `PgUnitOfWork`, `PgAuditLog`, `PgPendingActionStore`, `PgLedgerRepository`, `createOrganization` bootstrap. |
| Dev database | `docker-compose.dev.yml`, `.env.example` | Service `marie-postgres-dev`, image `postgres:18.7`, `127.0.0.1:54329`, named volume `marie_marie-postgres-dev-data`. |

Commands (`registerLedgerCommands`): `account.create`, `account.list`, `account.set_active`, `journal.draft.create`,
`journal.draft.discard`, `journal.post` (book), `journal.reverse` (book), `journal.list`, `journal.get`, `audit.verify`.
Scopes: `ledger:read`, `ledger:write`, `ledger:post`, `audit:read`. Two commands were added to the requested list
because the registry requires every `draft` and `book` command to name an existing inverse: `account.set_active`
(archive/restore, its own inverse, the inverse of `account.create`) and `journal.draft.discard` (inverse of
`journal.draft.create`). `journal.reverse` is its own inverse (reversing a reversal is allowed, once).
`createOrganization` is a bootstrap function in `@marie/db`, not a command.

### Changes to the core (all existing tests still pass unchanged)

- `AuditSink.append`, `PendingActionStore.save/get/list` return `T | Promise<T>` (`MaybePromise`). A union instead of a
  hard `Promise` keeps the synchronous in-memory classes and their tests (`audit.events(...)`, `pending.get(...)` are
  read synchronously in the MCP and demo tests) working; the executor awaits everything.
- `PendingActionStore.get(id, { forUpdate })`: lets the database adapter lock the action while it is decided.
- `CommandContext` is unchanged for callers; handlers and previews receive `HandlerContext` (= context + `tx`).
- `CommandExecutor` accepts `{ registry, unitOfWork }` or the old `{ registry, audit, pending }` (wrapped in
  `InMemoryUnitOfWork`). `approve` locks the pending action, calls `scope.actAs(agent)` so the database sees the agent as
  the actor, runs the command and marks the action approved in the same unit. A failing command leaves the action pending.
- `audit.ts` exports `GENESIS_HASH` and `computeEventHash` so the database adapter uses the one hash scheme.

## Schema (migrations `0001`-`0004`, plain SQL)

Conventions: UUIDv7 ids from `uuidv7()` (PostgreSQL 18), `timestamptz` UTC, business dates `date`, money `bigint` minor
units + `char(3)` currency, snake_case, `created_at` everywhere, one comment per table/trigger in the SQL.

| Table | Rationale / integrity rules |
|---|---|
| `organization` | Tenant root. RLS: `id = app_current_org()`. |
| `app_user` | Global person (one user, several organizations); visible only while a member of the current organization; insert needs an organization context. |
| `membership` | Roles `owner`/`member`/`accountant_readonly`; unique per (organization, user). |
| `tax_profile_period` | Half-open dated ranges; **exclusion constraint** (`btree_gist`) forbids overlaps per organization. |
| `agent_grant` | Minimal: client, granting user, scopes, confirmation policy (jsonb), expiry/revocation. |
| `account` | `key` unique per organization, kind enum, `active` flag; never deleted (no DELETE grant). |
| `fiscal_period` | Year + `open`/`closed`; a year without a row counts as open; trigger rejects posting into a closed one. |
| `journal_head`, `audit_head` | One counter row per organization, locked by the writers; the serialisation point (row lock, no table lock). |
| `journal_entry` | Created as `draft` only; draft -> posted is the posting transition. Trigger assigns gapless `sequence_no`, `posted_at`, actor (from `app.actor_*`), period; posted rows cannot be updated or deleted; `UNIQUE (organization_id, reverses_entry_id)` = reversed once. |
| `journal_line` | Signed amount, currency, optional tax snapshot (code, rate in basis points, base, tax, point date; all-or-none check), plain-uuid contact/receipt/document columns. Frozen with the entry. |
| `audit_event` | Append-only, `seq` + `prev_hash` + `hash` + the exact hashed `entry` jsonb; `command`, `actor_type`, `actor_id` are generated columns. |
| `pending_action` | Command, input, preview, requester snapshot (jsonb, incl. scopes); only the decision (pending -> approved/rejected, once) can change; never deleted. |
| `schema_migration` | Name + SHA-256 per applied file; owner only. |

Rules and where they live:

| Rule | Mechanism |
|---|---|
| Tenant isolation | `organization_id` on every business table; RLS enabled and **forced** with one policy `organization_id = app_current_org()` (USING and WITH CHECK); composite FKs `(organization_id, x_id)` so a row cannot reference another tenant's row (FK checks bypass RLS, so this holds even for hidden rows). |
| Audit append-only | `BEFORE UPDATE/DELETE` row triggers and `BEFORE TRUNCATE` statement trigger raise for every role; the app role additionally has no UPDATE/DELETE/TRUNCATE privilege. |
| Audit linkage | `BEFORE INSERT` trigger (SECURITY DEFINER) locks `audit_head`, requires `seq = last_seq + 1` and `prev_hash = last_hash`, requires `entry.organizationId` to match, advances the head. The hash itself is computed in the application with `computeEventHash`; the database does not recompute it (it cannot reproduce the canonical JSON), so a wrong hash that links correctly is only caught by the application-side walk. |
| Audit verification | `PgAuditLog.verifyChain()` (the `audit.verify` command) loads the chain, runs core `findBrokenLink` and compares the tail with `audit_head` (finds a deleted tail). SQL function `audit_verify_linkage(org)` does the cheap linkage-only check inside the database. |
| Gapless numbers | `sequence_no` comes from `UPDATE journal_head ... RETURNING` in the posting trigger; the counter change rolls back with a failed transaction, so no gap. Concurrent posters queue on the head row. |
| Balanced entries | `CONSTRAINT TRIGGER ... DEFERRABLE INITIALLY DEFERRED` on the draft -> posted update: at commit, at least two lines, every currency sums to zero, and a reversal mirrors its original account by account. Entry and lines can be written in one transaction. |
| Posted rows immutable | Triggers on `journal_entry` and `journal_line` (and TRUNCATE). The line trigger locks the parent `FOR SHARE`, so a line write cannot race a posting (tested). |
| Closed period | Posting trigger looks up `fiscal_period` for the year of `entry_date`. |

### How RLS is wired

1. Migrations run as `marie_owner`; the application connects as `marie_app` (`LOGIN NOSUPERUSER NOBYPASSRLS`, owns nothing).
   `packages/db/bootstrap/roles.sql` creates both roles (superuser, once, idempotent); migration 0001 fails with a clear
   message if `marie_app` is missing.
2. Every unit of work starts a transaction and calls `set_config('app.organization_id', org, true)` plus
   `app.actor_type`/`app.actor_id` (`is_local = true` is exactly `SET LOCAL`; it can take bound parameters).
3. `app_current_org()` reads the setting and returns NULL when it is unset or empty, so no policy matches: reads return
   nothing, writes fail with a row-level-security error.
4. `FORCE ROW LEVEL SECURITY` makes the owner subject to the policies as well. Only superusers (and `BYPASSRLS`) skip them.
5. Triggers that must write tables the app role may not touch (`audit_head`, `journal_head`) are `SECURITY DEFINER`
   functions owned by the owner role, with a pinned `search_path`; they are still bound by RLS through the same setting.
   The organization-creation trigger temporarily sets the setting to the new organization and restores it.
6. Bootstrap: `createOrganization` runs as the app role, generates the organization id with `uuidv7()`, binds it, then
   inserts organization, owner user and membership; the two head rows come from triggers.

Privileges of `marie_app`: SELECT/INSERT/UPDATE on most tables, DELETE only on `membership`, `journal_entry`,
`journal_line` (drafts); SELECT only on the head tables; SELECT and INSERT only on `audit_event`; nothing on
`schema_migration`; no TRUNCATE anywhere.

## Migration runner (`packages/db/src/migrate.ts`)

Files `NNNN_name.sql` in order, one transaction per file (`BEGIN; <file>; INSERT schema_migration; COMMIT`). Session-level
advisory lock first, so concurrent runners queue (tested with five at once: every file applied once). Errors: changed
checksum of an applied file, applied file missing, new file sorting before an applied one, badly named file, failing
SQL (rolled back, nothing recorded). No down migrations. CLI: `node packages/db/dist/cli.js migrate` with
`MARIE_DATABASE_OWNER_URL`.

## How to run

```sh
pnpm install
pnpm db:up          # docker compose -f docker-compose.dev.yml up -d --wait   (first start creates roles + database "marie")
pnpm db:migrate     # as marie_owner, default postgres://marie_owner:marie-dev-only@localhost:54329/marie
pnpm test:db        # tsc -b, then vitest on packages/db and packages/ledger against MARIE_TEST_DATABASE_URL
pnpm check:db       # pnpm check + pnpm test:db
pnpm db:down        # stop; the volume stays (docker compose -f docker-compose.dev.yml down -v deletes it)
```

`MARIE_TEST_DATABASE_URL` is a **superuser** URL (default in `test:db`: `postgres://marie_admin:marie-dev-only@localhost:54329/postgres`).
Each `*.db.test.ts` file creates `marie_t_<random>` owned by `marie_owner`, migrates it, connects as `marie_app`, and
drops it (`DROP DATABASE ... WITH (FORCE)`) afterwards, so files run in parallel and leave nothing behind. The test
helper sets the passwords of the cluster-wide roles to the password of the URL (the dev password on the dev
container). Without the variable the database tests are skipped and print one warning per file:
`[marie/db] MARIE_TEST_DATABASE_URL is not set: PostgreSQL integration tests are SKIPPED.`; `pnpm check` is green without
Docker. `.env.example` lists the variables; the dev password `marie-dev-only` is a dev value and is not a secret.

## Dependencies

| Package | Version | Licence | Used by |
|---|---|---|---|
| `pg` | 8.23.1 | MIT | `@marie/db` (pool, migration runner) |
| `kysely` | 0.29.9 | MIT | `@marie/db` (typed queries) |
| `@types/pg` | 8.23.1 | MIT | dev |
| `zod` | ^4.6.7 (already used) | MIT | `@marie/ledger`, `@marie/db` tests |

Transitive: `pg-pool` 3.14.0, `pg-protocol` 1.16.1, `pg-types` 2.2.0, `pg-connection-string` 2.14.1, `pgpass` 1.0.5,
`pg-cloudflare` 1.4.1 and `postgres-*`/`xtend` (MIT), `pg-int8`, `split2` (ISC). `scripts/check-licenses.mjs` passes
(141 packages). Both libraries run on Node 24 (the whole suite ran there). Image: `postgres:18.7` (Debian, PostgreSQL
18.7; the newest 18.x tag on Docker Hub on 2026-11-26). The dev compose mounts the data volume at
`/var/lib/postgresql` (the PostgreSQL 18 image layout).

`scripts/check-boundaries.mjs` now guards `packages/ledger` like the core (no country vocabulary or module imports) and
additionally forbids `pg`, `kysely` and `@marie/db` as dependencies of core or ledger, and core depending on ledger.

## Tests and measured results

Unit tests (no database, in the default `pnpm check`): 560 passed in the whole repository (548 before this slice; +7
ledger, +5 core unit-of-work, `ledger` and `core` run in milliseconds). Integration tests (real PostgreSQL 18.7,
`pnpm test:db`): 6 files, 51 tests (the 7 ledger unit tests are included in that count), about 1.4 s wall time in
total. Six consecutive runs of the `packages/db` suite (before the last test, the line-versus-posting race, was added): 43/43 each time; the final suite, 44 tests in `packages/db`, was run three more times, see the report; no flaky test seen.

| File | Covered |
|---|---|
| `rls.db.test.ts` (11) | role is not owner/superuser/BYPASSRLS; RLS enabled and forced on every table; no organization = nothing visible or writable (also an empty setting); A cannot see, update or delete B's rows; forged `organization_id` rejected on insert and update; composite FK blocks cross-tenant line->account and reversal references; owner is subject to RLS; app role cannot touch heads, migration log, TRUNCATE; bootstrap as app role; tax periods cannot overlap (but may touch, and are independent per organization). |
| `audit.db.test.ts` (8) | append and verify; UPDATE/DELETE/TRUNCATE rejected for app role (privilege), owner (trigger) and superuser (trigger); wrong seq / wrong prev_hash / foreign organization rejected; **20 concurrent appends** for one organization -> seq 1..20 and an intact chain; 30 interleaved appends for two organizations -> 1..15 each, both intact; a rolled-back append leaves no gap; tampering by a superuser with triggers disabled (changed payload, rewritten hash, deleted tail) is found by `verifyChain` and, for linkage, by `audit_verify_linkage`. |
| `journal.db.test.ts` (13) | drafts editable/deletable; posting sets number, time, actor; direct insert as posted rejected; missing actor rejected; **unbalanced, one-line and cross-currency postings rejected at commit** with nothing left behind; posted entry/lines immutable (UPDATE, DELETE, line INSERT, TRUNCATE) for app role and owner; **25 concurrent postings, 5 of them failing at commit -> the 20 successful ones get consecutive numbers**; no gap after a failed posting; closed period rejected, open/absent period accepted; second reversal rejected (unique constraint), mismatching reversal and reversal of a draft rejected; two racing reversals through the repository: one wins, one gets `already_reversed`; a line insert racing a posting blocks and then fails; error translation; list filters/paging; tax fields all-or-none. |
| `commands.db.test.ts` (7) | the ten commands end to end with exactly one audit event per write and none per read; handler throwing after a write -> no row, no audit event; audit failure -> handler's rows rolled back, chain continues without gap afterwards; agent posting held with preview, approved by two **concurrent approvals -> exactly one executed**, the other `not_pending`; audit event carries agent, confirmer and grant, posting trigger records the agent as actor; failing approved command keeps the action pending; decline; impossible action not queued; organization B cannot read A's entry, cannot decide A's pending action; pending list filters. |
| `migrate.db.test.ts` (5) | ordered apply, checksums, idempotent re-run, new file picked up, checksum mismatch, vanished file, file sorting early, bad name; failing file rolls back and records nothing; five concurrent runners apply every file once; the package's real migrations on a blank database; the app role can neither run migrations nor create tables. |
| `ledger.test.ts` (7), `unit-of-work.test.ts` (5) | no database: input validation (balance, two lines, integers, currency, dates, uuids), command set consistency, draft/post/reverse flow on the in-memory repository, held agent actions with previews; executor behaviour with a transactional fake unit of work. |

## Shortcuts and known limits

- **`MaybePromise` instead of strictly async ports** (see above); the in-memory unit of work has no rollback.
- **Dev database is single-purpose**: the init script gives every role the dev password and creates the `marie` database.
  There is no production role provisioning beyond `bootstrap/roles.sql` and the documented step of setting passwords.
- `set_config(..., true)` instead of literal `SET LOCAL` (equivalent; bindable).
- Pending-action ids come from `uuidv7()` through `UnitScope.newId`; everything else gets its id from column defaults.
- `audit_event.entry` is the hashed JSON as stored (jsonb); the application hashes the JSON round trip of the entry, so
  values that JSON cannot carry (`undefined`, `NaN`, dates, a NUL character in text) are normalised before hashing and
  storing. Command inputs and outputs are zod-parsed JSON, so this does not occur today.
- The database checks audit linkage but not the hash value (see above). Anyone with the owner role can still drop a trigger
  or rewrite the whole chain consistently; that is the tamper-evidence limit of ADR-0010.
- `verifyChain` loads the whole chain into memory.
- `app_user` has no password or login material and its RLS policy hides users from everyone outside a shared organization:
  the log-in lookup by e-mail (before an organization is known) needs a separate, narrowly scoped path in the auth slice.
- `createOrganization` always creates a new user; adding an existing person to a second organization is not implemented.
- `fiscal_period` has no command (no close/reopen, no audit); tests close periods with SQL. A reversal is dated like the
  original unless `entryDate` is given, so reversing into a closed period fails (`period_closed`).
- Foreign-currency lines have no base-currency amount or rate column yet (DATA_MODEL design rule 2); per-currency
  balance is enforced, nothing converts.
- Account `key`/`kind` can still change after use; there is no rule forbidding a kind change on an account with lines.
- `journal.list` pages by id (creation order) without a total; no lines in the summary.
- Domain errors (`LedgerError`) are thrown, as handler errors are today; the MCP adapter has no mapping for them yet.
- Posted entries have no `source_id` writes yet (column exists, repository stores NULL) and `created_by_actor_id` is filled
  from `app.actor_id` by default only.
- The CI job `database` in `.github/workflows/ci.yml` has **never run**; the workflow as a whole has never run.
- Windows: `test:db`/`db:migrate` use POSIX `${VAR:-default}` expansion in package scripts.

## Missing (not done, deliberately)

- Backup and restore (`pg_dump`/WAL archiving, restore test, point-in-time recovery), and a documented procedure.
- Connection pooling settings (pool size `max` is a constructor option, default 10; no timeouts, no PgBouncer notes).
  Note for a transaction-pooling proxy: all tenant settings are transaction-local, which is compatible.
- Down migrations (by decision); a migration lint (for example "every table has RLS") beyond the integration test.
- Performance work: no indexes beyond keys and a few lookups, no load figures, no partitioning of `audit_event`/`journal_line`.
- Statement and lock timeouts, retry on serialization or deadlock errors (default isolation is READ COMMITTED; the
  row-lock design avoids deadlocks within one organization, but no retry layer exists).
- Remaining tables of DATA_MODEL: contact, item, document*, receipt*, file, bank*, allocation, tax_code, number_sequence,
  fixed_asset, rule, filing*, extraction*, report_mapping; opening-balance and chart-template handling.
- Per-organization secret encryption, file storage, read access log (AI.md 2.5), audit retention/export/anchoring.
- Production role/password provisioning, TLS settings, `pg_hba` guidance.
