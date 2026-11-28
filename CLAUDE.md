# Working notes for coding agents

MARIE – Money, Accounting, Receipts, Invoices, Estimates. Open source
(EUPL-1.2). The first user is the project owner: a sole proprietor in Austria
(standard VAT 20 %, cash-basis accounting, Istbesteuerung), moving from
sevdesk.

## Where the state of the project is written down

- What is built, what is open: [docs/ROADMAP.md](docs/ROADMAP.md).
- Why it was built that way: [docs/adr/](docs/adr/) (decisions) and
  [docs/spikes/](docs/spikes/) (notes per slice, with known limits).
- Open points: [docs/OPEN_QUESTIONS.md](docs/OPEN_QUESTIONS.md),
  [docs/TAX_ADVISOR_QUESTIONS.md](docs/TAX_ADVISOR_QUESTIONS.md).
- Small things waiting for a bundled run: "Backlog" at the end of this file.

## Language

- Repository (code, docs, commits): English.
- Conversation with the owner: German.
- Application: German (Austria) first, English complete.

## How the work is split

- The main session decides architecture, data model and priorities, reviews
  results, re-runs the checks and writes final documents.
- Research, implementation and validation go to subagents with
  `model: sonnet` (haiku for trivial lookups), each in its own git worktree
  and on its own branch.
- Keep subagent runs cheap: a short brief, a fresh agent for a small change
  (do not resume one with a long history), targeted tests only, several small
  fixes in one run, a short final report. The main session runs the full
  suites before merging.
- Every legal or tax statement needs a source, checked at the source for a
  sample. Mark what is uncertain. Nothing here was reviewed by a tax advisor.
- The interface is MARIE's own. It copies no other product (ADR-0018).

## Commits and merges

- Commit with `git commit -s`. Merge a finished, checked feature branch into
  local `main` without asking and report afterwards:
  `git merge --no-ff --signoff -m "…"` (`-s` on merge means strategy).
- There is no remote. Never push or publish without being asked.
- Never `git add -A` blindly.

## Data and safety rules of the owner

- `private/` and `bench-private/` hold real receipts and the sevdesk export.
  They stay local and out of the repository. No model reads their contents;
  scripts print structure and aggregates only. Subagents do not touch them.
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
| `pnpm check` | Type check, unit tests, API-client drift, boundary, file and licence checks |
| `pnpm db:up` | Start the development PostgreSQL (container `marie-postgres-dev`, port 54329) |
| `pnpm test:db` | Database tests; needs `pnpm db:up`; uses throw-away databases |
| `pnpm test:e2e` | Builds the web app and runs Playwright against a real server |
| `pnpm db:migrate` | Apply migrations to the development database `marie` |
| `pnpm web:build` | Build the web app to `packages/web/dist` |
| `pnpm web:generate` | Regenerate `packages/web/src/api/generated.ts` (also after a merge conflict in it) |
| `MARIE_WEB_DIR=packages/web/dist pnpm server` | Server on port 3940 (needs `MARIE_SECRET_KEY` in `.env`) |
| `pnpm auth:reset <email>` | Reset a person's sign-in |
| `pnpm import:sevdesk -- --export-dir … --until 2026-01-01 --assume-eur-if-currency-missing --dry-run` | Dry run of the sevdesk import |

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

## After moving the repository to another folder

- `git worktree prune` (old agent worktrees under `.claude/worktrees/` point
  to the old path; their branches are merged).
- `pnpm install`, then `pnpm check`.
- `pnpm db:up` recreates the container with the new paths. The data volume
  is named after the folder: it is found again only if the folder is still
  called `MARIE`.
- Register the MCP server again with the command above (Claude Code stores
  it per folder).

## Backlog (small, bundle into one run)

- Invoice editor head: the hint under "Rechnungsnummer" wraps and pushes the
  supply date to its own row; the English column header "Quantity" is cut
  off.
- Person or business as the default for a new contact.
- Search in lists over line texts.
- Approvals: show the warnings the agent acknowledged.
- Lock information from the server; names of other persons in the history;
  filter the access log by agent.
- A file uploaded first as a bank statement and then as a receipt ends in an
  internal error; it should be a rejection.
- Bank: enter a part payment when matching; the CSV preview should follow
  the separator and encoding; a test for the transfer between two bank
  accounts.
- A tax code for purchases without input tax (bank fees, insurance); needs a
  source.
- Not verified yet: Claude Code against the server with real sign-in, HTTPS
  behind a reverse proxy, a real import run, the import totals against the
  filed figures (owner), the logo placement by eye, a real bank statement
  file (camt.053 or CSV) through the import.

## Waiting for the owner

- Compare `private/import-totals.csv` with the sevdesk figures before any
  real import.
- Send the tax-advisor questions (Q-48 and the priority-A ones first).
- Regenerate the sevdesk token (it appeared in a chat once).
- FinanzOnline test transmission; answer on EBICS.
