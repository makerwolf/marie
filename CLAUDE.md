# Working notes for coding agents

MARIE – Money, Accounting, Receipts, Invoices, Estimates. Open source
(EUPL-1.2). The first user is the project owner: a sole proprietor in Austria
(standard VAT 20 %, cash-basis accounting, Istbesteuerung), moving from
sevdesk.

MARIE is built for all self-employed people, not for the owner's cases
only (the owner, again on 2026-12-10): a case that the law or ordinary
practice allows is designed in, also when the owner's data has none.

## Where the state of the project is written down

- What is built, what is open: [docs/ROADMAP.md](docs/ROADMAP.md).
- Why it was built that way: [docs/adr/](docs/adr/) (decisions) and
  [docs/spikes/](docs/spikes/) (notes per slice, with known limits).
- What a person can do with it, page by page: the handbook
  [docs/handbuch/](docs/handbuch/README.md) (German; `befehle/` is
  generated). A change of a screen changes the handbook page of its area.
- Open points: [docs/OPEN_QUESTIONS.md](docs/OPEN_QUESTIONS.md),
  [docs/TAX_ADVISOR_QUESTIONS.md](docs/TAX_ADVISOR_QUESTIONS.md), with provisional
  answers from the sources (2026-12-17, read by no tax advisor) in
  [docs/TAX_ADVISOR_PROVISIONAL_ANSWERS.md](docs/TAX_ADVISOR_PROVISIONAL_ANSWERS.md).
- Known limits and small things waiting for a bundled run:
  [docs/BACKLOG.md](docs/BACKLOG.md). What the owner has to try, read or
  decide: [docs/OWNER_TODO.md](docs/OWNER_TODO.md). Both are long and are not
  loaded with this file (do not include them with `@`):
  - Before work on an area, search the backlog for the area, its ADR number
    and its commands (`grep -n -i -A8`), and read what it finds.
  - After the work, add or change the item there, not here. A limit that
    stands in the "As built" of an ADR is named there once; the backlog only
    points to it. Delete an item that is done.
- The website (GitHub Pages) is built from `site/` and from the documents above:
  [site/README.md](site/README.md). A new handbook page appears there once
  `docs/handbuch/README.md` lists it; a new document under `docs/` only once
  `site/sources.mjs` lists it.

## Language

- Repository (code, docs, commits): English. The handbook under
  `docs/handbuch/` is German (the owner's decision, 2026-12-09).
- `README.md` is German, `README.en.md` its English twin (2026-12-13):
  a change of one changes the other.
- Conversation with the owner: German.
- Application: German (Austria) first, English complete.

## How the work is split

- The main session decides architecture, data model and priorities, reviews
  results, re-runs the checks and writes final documents.
- Who does the work (2026-12-26, for a main session on Opus, which costs
  about twice as much per token as Sonnet; the rule before was made for
  Fable, at four to five times):
  - The main session makes small and medium changes itself: the brief, the
    reading in and the review of a subagent would cost more than they save.
  - `model: sonnet` for larger work with a clear outline: research, mechanical
    changes over many files, tests, validation, screens after an existing
    pattern.
  - `model: opus` for delicate implementation that is still worth handing
    over: booking logic, tax rules, migrations, concurrency.
  - `model: haiku` for simple lookups.
  - With a main session on Fable, hand over implementation of any size again.
- A subagent that changes files works in its own git worktree and on its own
  branch.
- Keep subagent runs cheap: a short brief, a fresh agent instead of one with
  a long history, targeted tests only, several small fixes in one run, a
  short final report. The main session runs the full suites before merging.
- Every legal or tax statement needs a source, checked at the source for a
  sample. Mark what is uncertain. Nothing here was reviewed by a tax advisor.
- The interface is MARIE's own. It copies no other product (ADR-0018).

## Commits and merges

- Commit with `git commit -s`. Merge a finished, checked feature branch into
  local `main` without asking and report afterwards:
  `git merge --no-ff --signoff -m "…"` (`-s` on merge means strategy).
- The remote `origin` is the GitHub repository `makerwolf/marie`
  (since 2026-12-13; public as GitHub reports it on 2026-12-19). Never push or publish without being asked; push only
  `main` and release tags, never agent branches.
- Releases: versions `YEAR.MONTH.N` (CONTRIBUTING.md, "Versions and
  releases"); the first is `v2026.12.0-alpha.1`.
- Never `git add -A` blindly.

## Data and safety rules of the owner

- `private/` and `bench-private/` hold real receipts and the sevdesk export.
  They stay local and out of the repository. No model reads their contents;
  scripts print structure and aggregates only. Subagents do not touch them.
  One exception (the owner, 2026-12-19, ADR-0063): the bench may send a
  private set to the host its manifest names in `allowedHosts`, and the
  owner allowed `inference.hetzner.com` for receipts exported from his
  MARIE. No session and no subagent reads such a set or adds a host.
- No record counts, sums or sizes of the owner's sevdesk account in
  repository files (shares are fine).
- The sevdesk token lives only in `private/sevdesk.env`: never print it; use
  it only in the `Authorization` header to `my.sevdesk.de`, GET only.
- No real secrets in the repository; development credentials come from
  `.env` (see `.env.example`).
- The local server is a development environment: no real customer data.
- Subagents must not run `docker compose down`, touch the database `marie`,
  use ports 3920, 3930 or 3940, use `pkill -f`, or stop processes they did
  not start.

## Commands

Node 24 (nvm) and pnpm through corepack. If the shell starts with another
Node version, `pnpm` is not found; prefix commands with:

```bash
export NVM_DIR="$HOME/.nvm"; . "$NVM_DIR/nvm.sh"; nvm use 24 >/dev/null
```

| Command | What it does |
|---|---|
| `pnpm check` | Type check, unit tests, API-client and command-reference drift, handbook links, boundary, file and licence checks, and the build of the website |
| `pnpm site:dev` / `pnpm site:build` | The website of `site/` (GitHub Pages) on a local port / built to `site/.vitepress/dist` ([site/README.md](site/README.md)) |
| `pnpm site:screenshots [directory]` | Writes the website's screenshots to `docs/assets/screenshots` from a run of `MARIE_E2E_SCREENSHOTS=1 pnpm test:e2e` (needs `cwebp`) |
| `pnpm db:up` | Start the development PostgreSQL (container `marie-postgres-dev`, port 54329) |
| `pnpm test:db` | Database tests; needs `pnpm db:up`; uses throw-away databases |
| `pnpm test:e2e` | Builds the web app and runs Playwright against a real server; six spec files at once, the largest first (`MARIE_E2E_WORKERS`; about 2.3 minutes on 16 cores; with 8 it is 1.9 minutes, but one run in three has a failing test), screenshots only with `MARIE_E2E_SCREENSHOTS=1` |
| `pnpm test:e2e:only receipts bank` | The named spec files only, without building first (after a change under `packages/web/src` or in a server package run `pnpm web:build` before). A file is the smallest unit: its tests build on each other, so `--grep` for single tests fails |
| `cd macos && swift test` / `macos/build-app.sh` | Tests and bundle of the app for macOS ([macos/README.md](macos/README.md)); not part of `pnpm check`. A run of the tests must print two lines "Test run with … passed": the process can end early with status 0 |
| `cd apple/MarieKit && swift test` | Tests of the rules shared by the apps for macOS and iOS; a change there needs the tests of both apps |
| `ios/test.sh` | Tests and build of the app for iOS in a simulator ([ios/README.md](ios/README.md)); not part of `pnpm check` |
| `deploy/smoke-test.sh` | Deployment check in an own Compose project: install, backup, restore, update ([docs/DEPLOYMENT.md](docs/DEPLOYMENT.md)) |
| `pnpm db:migrate` | Apply migrations to the development database `marie` |
| `pnpm web:build` | Build the web app to `packages/web/dist` |
| `pnpm web:generate` | Regenerate `packages/web/src/api/generated.ts` and the command reference `docs/handbuch/befehle/` (also after a merge conflict in them) |
| `MARIE_WEB_DIR=packages/web/dist pnpm server` | Server on port 3940 (needs `MARIE_SECRET_KEY` in `.env`) |
| `pnpm ocr:models` | Fetch the model files of the text recognition for scans into `.tools/ocr` (13 MB from Hugging Face, checked; not in the repository). A worktree has its own `.tools`; without the files the tests with the real models are skipped |
| `pnpm auth:reset <email>` | Reset a person's sign-in |
| `pnpm import:sevdesk -- --export-dir … --until 2026-01-01 --closed-through 2025 --assume-eur-if-currency-missing --dry-run` | Dry run of the sevdesk import |

One test run at a time on this machine (2026-12-23, `scripts/test-lock.mjs`): vitest and Playwright wait at their start
until the run before has ended, over all worktrees and sessions, however they are started. Whoever waits sees
`[test-lock] Another test run is going (process …)`: do not start it again and do not stop the other run. The waiting
counts against the time limit of a tool call, so start full suites in the background. `MARIE_TEST_LOCK=off` runs without
it; watch mode never takes it. A worktree has the lock only once it contains this commit. Not covered: `tsc -b` and
builds, `deploy/smoke-test.sh`, the validators.

E-invoice validation: `MARIE_VALIDATE_OUT=<dir> pnpm --filter @marie/einvoice validate`
(validators are downloaded to `.tools/`).

Claude Code as an agent against the local server:

```bash
claude mcp add --transport http --client-id marie-local-agent --callback-port 43111 marie http://127.0.0.1:3940/mcp
```

## Things that went wrong before

- Do not start the server from a tree a subagent is working in; subagents
  work in worktrees.
- "Port 3940 in use": an older server is still running; the owner stops it.
- In a folder synced by iCloud, conflict copies named `name 2.ext` appear
  after merges and break migrations and tests. If a check fails oddly, look
  for untracked `* 2.*` files and ask the owner before deleting them.
- After a taller editor head, an accessibility check failed because a row sat
  under the sticky header; `captureScreen` in
  `packages/web/e2e/fixtures.ts` takes a `settle` callback for that.
- The "keyboard only" e2e tests (receipts, invoices) failed in busy full
  runs: they pressed Enter in a combobox before its options had loaded, and
  the combobox dropped the typed text. Since 2026-12-01 Enter chooses only an
  option that is shown (the list says "Wird geladen …" meanwhile), and a test
  waits for the option before Enter, as a person would. The receipts test
  also waits for its row in the list before it tabs there (2026-12-02).
- Database tests timed out on a busy machine because every DROP DATABASE
  waits for an immediate checkpoint of the whole cluster. The test databases
  of a vitest run are now dropped once at its end
  (`packages/db/src/test-run.ts`); a run stopped by hand leaves its
  `marie_t_<run>_*` databases behind.
- The advance/final "keyboard only" e2e test failed now and then in full
  runs for the same reason (it tabbed before the customer's advance
  invoices had loaded); it waits for the list since 2026-12-02. The cause
  was read from the code, the failure was not reproduced.

- The server ran out of memory after about 65 MCP requests (2026-12-09, found through the Claude desktop app):
  a tool server is built per request, and the SDK's validator compiles every schema object it is given and keeps
  the compiled code for good, about 16 MB per request with 206 tools. The schemas are now made once per command
  (`toolSchemasOf` in `packages/mcp-server/src/tools.ts`). Anything handed to the SDK per request must be the same
  object every time.

- The agents e2e test ("connected agents, keyboard only") failed in every
  full run on 2026-12-10 and passed alone: Escape hides a native dialog at
  once, but its `close` event reaches React a task later; Enter on the
  opener in between changes nothing, because the state still says open. A
  test waits until the dialog's content has left the document before it
  opens the dialog again (`packages/web/src/ui/Dialog.tsx` renders the
  content only while open).

- The e2e test "income receipt in US dollars with 20 % tax" found the Euro
  tax field empty in some full runs (until 2026-12-16): `getByText('Gespeichert')`
  ignores case and matches a part, so "Nicht gespeicherte Änderungen" satisfied
  it and the page was reloaded before the save. Wait for a state text with
  `{ exact: true }`.

- The e2e test "model proposal" of `receipts.spec.ts` failed its phone
  accessibility check in some full runs (2026-12-10 to 2026-12-19) and never
  alone or in sixteen parallel copies of the file: the tax code of a line lay
  half under the sticky bar. The window of that capture is as tall as the
  form since 2026-12-19; four full runs passed after, the failure was not
  reproduced on purpose.

- Tests of the invoice and estimate editors now and then found an amount of 0,00 after `save-state` said saved (2026-12-17 to 2026-12-23, thought
  to be input lost by the editors). "Position hinzufügen" moved the focus to the name of the new line in a `setTimeout`; Playwright's `fill`
  selects a field and then inserts the text where the focus is, so on a busy machine the price landed in the name ("Leistung1.000,00", price
  empty). Shown on 2026-12-23 by delaying that timer; some 240 invoices with slow answers and slow pages lost nothing. A person could meet it too:
  the editors move the focus without a timer since the same evening ("Typed input in the draft editors" in docs/BACKLOG.md). The tests still wait for
  `toBeFocused()` after `add-line`, which is no longer needed. That the older cases (a discount, the second line) had this cause is likely, not shown.

## After moving the repository to another folder

- `git worktree prune` (old agent worktrees under `.claude/worktrees/` point
  to the old path; their branches are merged).
- `pnpm install`, then `pnpm check`.
- `pnpm db:up` recreates the container with the new paths. The data volume
  is named after the folder: it is found again only if the folder is still
  called `MARIE`.
- Register the MCP server again with the command above (Claude Code stores
  it per folder).
