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
- Small things waiting for a bundled run: "Backlog" at the end of this file.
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
  the editors move the focus without a timer since the same evening ("Typed input in the draft editors" in the backlog). The tests still wait for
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

## Backlog (small, bundle into one run)

- Real use (the owner, 2026-12-17): the import of the real sevdesk export ran
  on the production server and succeeded, and the bank fetch through YAXI
  works there without errors. Items below that say "never run with the real
  export" or "with the real account" are older than this; what the owner did
  not name (single screens, the comparison with the filed figures) stays open.
- Differences between MARIE and the sources (2026-12-17, the table at the top of
  docs/TAX_ADVISOR_PROVISIONAL_ANSWERS.md). Built 2026-12-18 (no migration): a
  negative input tax of a whole period stands in line 067 of the U 30 as a
  positive amount (Q-18), the estimate of the amount payable counts 090 and
  067 (none only with 063), and a reverse-charge supply paid in a month
  before the supply takes the end of the month of payment (Q-06 d). Limits: a
  return prepared before keeps its stored lines and the wrong sign until it is
  discarded and prepared again; the tax point of entries booked before is not
  recomputed; a prepayment of a part only (the rest after the supply) takes the
  rule of its own payment date, which was not tried in a test; the receipt
  review shows no sentence about the earlier month; never uploaded to
  FinanzOnline.
- Three more differences built on 2026-12-18 (migration 0100). Zero-emission
  car (Q-31, ADR-0038 "As built (2026-12-18, acquisition cost of a vehicle)"):
  a vehicle takes an acquisition cost, gross; the country module gives the
  band (full, self-supply above 40 000 Euro, none above 80 000) to the
  vehicles page and the import proposals. The self-supply is named, not
  booked; the receipt review and the booking know no vehicle, so a receipt of
  a car above 80 000 Euro still books with the code the person chooses;
  leasing is not settled; base currency only; no link to the asset register.
  Private share (Q-80): the switch and the booking dialog name the written
  notice to the tax office (§ 12 Abs 2 Z 1 lit b UStG); nothing records
  whether it was sent. E 1a line 9233 (Q-78 b, ADR-0051 "As built
  (2026-12-18)"): under the gross method the input tax of an expense line
  that is not deductible stands in 9233 (part `vat_paid_non_deductible`),
  recognised by amount = tax base + tax of the line; a foreign-currency or
  imported line that does not hold this stays in its cost line; the
  `vat_payable` side of a reverse charge without deduction is unchanged
  (Q-78 c); the drill-down was not seen on screen. None of the sentences was
  read by the owner; nothing was seen by eye or on a phone.

- Agent guides (ADR-0058, built 2026-12-16): the server sends core rules and
  the guides `basics`, `booking`, `import` as instructions, resources, prompts
  and the tool `guide.read`; never tried with Claude Desktop through
  `mcp-remote`; whether Claude Code reads the `instructions` with protocol
  2026-07-28 and shows the prompts as `/mcp__marie__<name>` was not checked by
  hand; the Docker copy of `packages/mcp-server/guides` was not built; the
  drift test knows only commands named as `area.verb` in backticks (not
  `import_draft.*` wildcards or commands in prose); the guides are English
  and were not re-read after the move.
- Lock information from the server (today the browser matches a
  `period_filed` error against the filings list; larger than a bundled
  item).
- Bank: re-reading the CSV preview keeps the header-row count and the
  mapping (the owner decides what should happen instead); one transaction
  for several invoices.
- Several camt.053 files at once (2026-12-04, web app only): a batch is
  recognised by file names ending in `.xml`; a mix with CSV takes the first
  file only; no discard for the whole batch; a failed file in the middle
  lets the later ones warn of a gap; the table was not looked at on a
  phone; not tried with the real daily files.
- Advance and final invoices (ADR-0023): the editor does not explain a
  refused expected supply date beyond the module's knowledge (after
  2027-12-31 since the extension of 2026-12-06); taking back a
  saved expected period; the cancellation document of a final invoice.
- An existing organization gets new template defaults only when
  `chart.install_country_template` runs again; nothing runs it by itself.
- Receipt review: the part amount for receipts (a receipt is booked whole).
- Import draft (ADR-0024): reading the original file of a document that
  falls out is not in the file access log (the log knows stored files only);
  the state of a run lives in the server's memory; `bank_account.create`
  writes the name and IBAN of the account into the audit log
  (`import.bank_account` no longer does, through `auditInput` and the
  `auditOutput` hook of 2026-12-03).
- Import screens (ADR-0024, step 3): the tax type
  of a mapping row is named for `custom` and `unspecified` only (which
  other values a real export holds is not known); the question before
  leaving a step with unsaved input offers no "save and leave";
  none of the screens was used with a real export yet.
- Fetch of the export (ADR-0024, step 4, docs/spikes/0035): never run
  against the real service; no resume and no disk-space check; the state
  lives in the server's memory; the import volume is an optional part of a
  backup since 2026-12-20 (ADR-0034, the item "Exports of the old system in
  a backup" below); where a person finds the token in the old system is
  not documented.
- Tests under load (after the fix of 2026-12-01): the timeout of the test
  "is deleted only while its invoice is a draft" in
  `packages/db/src/estimates.db.test.ts` was not reproduced (at most 0.6 s
  next to two full runs and twelve busy CPU processes); in that setting the
  test "changes nothing when it runs again" of
  `packages/server/src/import-sevdesk.invoices.db.test.ts` (about 1 s alone)
  hit the 5 s limit once at a load average of 27, and once more next to a
  parallel `pnpm test:e2e` (2026-12-04; passed alone).
  On 2026-12-12 (settlement screen, load average near 20) the test "a
  large file of tens of thousands of rows imports within the size limit"
  of `packages/bank/src/statements.test.ts` hit its 5 s limit in two full
  `pnpm check` runs (2.2 s alone, on main as on the branch), and
  `reopen.spec.ts` "an agent: reopening ..." found the policy not yet
  changed once (passed alone).
- Settlements (ADR-0025; command, import and screen built, the screen
  2026-12-12, limits in its two "As built (2026-12-12)"): proposals of
  a combination only for credits and of invoices only (no receipt, no
  fee), the number search finds a number inside a longer one; a fee row on the screen is a category
  only (the command takes private, transfer and tax office too); the
  search shows at most 50 hits and reads the first 100 invoices per
  status and 100 ready receipts; a foreign-currency document can be
  added and is refused at its row; the editor keeps nothing after
  closing or a reload; pages not looked at by eye; the import applies no
  settlement with a part payment, with a fee without a document, with
  payment links on several days or in a foreign currency.
- sevdesk import, tax profile check before the first write (2026-12-02,
  `import_tax_profile_missing`): a year counts as covered only when
  profiles cover all of it, so an organization whose profile starts in the
  middle of its first year is refused although no payment lies before (the
  plan has no payment dates per year); years come from paid receipts and
  invoices only, not from settlements; the command-line dry run reports it
  only with a database; `tax_profile.set` cannot start a period before an
  existing one, so a profile that starts too late cannot be repaired.
- Import draft, country of contacts: every address of the old system
  carries a country reference id, only the table behind it is missing
  (`contact_country_unresolved`). Let the person map each id that occurs
  (shown with its number of contacts) to a country in the import draft, and
  on the command line; do not guess from the postal code, whose format and
  the id disagree for some contacts.
- sevdesk import, number series (taken over since 2026-12-01 for invoices
  and estimates, while MARIE's series has given out no number): only in a
  run that has invoices of open years; the counter width of estimates comes
  from the digits of the old next number; the restart rule is assumed
  `never`; the country limits are tested through a mocked refusal only; no
  choice in the import draft to keep MARIE's own series.
- From the second check of the tax questions (2026-12-01,
  docs/TAX_ADVISOR_QUESTIONS.md): `vehicle_costs_zero_emission` knew no
  cost limit (full input tax up to 40 000 Euro, self-supply up to 80 000,
  none above; Q-31); business meals have no default tax code although the
  input tax is all or nothing (Q-30); whether a downloaded or resent
  invoice is marked as a duplicate (Q-57); the prepayment to a foreign
  supplier before the month of the supply was built on 2026-12-18 (Q-06 d).
- Foreign currency (ADR-0026, first slice built): a receipt that shows
  Austrian tax; the monthly rate of the ministry as a setting; a screen for
  the stored rates; a foreign receipt in several payments
  and in the sevdesk import (expense vouchers come in since 2026-12-08,
  ADR-0041, revenue vouchers since 2026-12-10, ADR-0045; invoices still skip); matching by
  amount on the bank screen (found by its number only).
- Not verified yet: Claude Code against the server with real sign-in, a
  real import run, the import totals against the
  filed figures (owner), the logo placement by eye, a real bank statement
  file (camt.053 or CSV) through the import, a real fetch of the ECB rates
  while booking a receipt in a foreign currency.
- Foreign-currency vouchers in the import (ADR-0041, built 2026-12-08,
  limits in its "As built"): paid from the cash box not booked; no e2e;
  never applied with the real export or an account mapping; whether the
  old Euro amount is the bank's conversion is open (Open 1).

- Draft vouchers (ADR-0042, built 2026-12-08): not tried with the real
  export (does `/Voucher` list drafts, do they carry a `document`?); a draft
  of the revenue direction comes in as an income receipt (since
  2026-12-10; one without a readable direction as an expense); a position without a mapping
  target has no category; the decision list no longer offers drafts; the
  source name on the receipt page is a fixed list; no e2e.

- Documents that fall out of the import (page rebuilt 2026-12-08, spike
  notes 0017 "Screens (step 3c)"): the sentences "Was Sie stattdessen tun
  können" were not read by the owner; filters
  and lists above 10 documents have a unit test only; not seen with the
  real export.

- Documents that wait for an input (built 2026-12-10, spike notes 0017
  "Documents that wait for an input"): the block "Wartet auf Ihre Angabe"
  was never seen by eye, on a phone or with the real export, and has no
  e2e (the harness export has no foreign-currency voucher and applies
  both mappings); a mixed `document_in_open_year` group has one "leave
  out" button for vouchers and invoices together; a `leave_out` stored
  for a foreign-currency voucher before 2026-12-10 shows until the
  conversion is chosen and is stale after; the new sentences were not
  read by the owner.

- Opening balances (ADR-0027, slice 1): not tried with a real import and statement yet. VAT of the
  old time (slice 2): no e2e test with a carry-over date (the harness cannot
  make a completed import run); a stated 0 ("nothing open", 2026-12-03)
  cannot be taken back to "not stated"; an empty amount field saves as 0;
  the form that adds a period not listed yet refuses 0.
- Asset register (ADR-0028, slice 1, server side): no in-memory asset
  store, so the memory server and memory-based tests cannot capitalise; no
  test of a capitalised receipt in a foreign currency; the low-value limit
  is a constant, not dated, and the Austrian knowledge range is not checked
  for it; the supplier address comes only from the asset choice (a receipt
  has no address); the write-once guard of `fixed_asset` must be relaxed
  for depreciation and disposal (slices 2 and 3).
- Asset register screens (ADR-0028, slice 1): an asset cannot be edited after booking;
  the low-value hint in the review uses net and gross of the line, not the
  cost with non-deductible input tax (the server decides at booking);
  amounts in the base currency only.
- Depreciation (ADR-0028, slice 2): the e2e test of posting starts its
  server at 2026-12-15 (`startAt` of the harness, 2026-12-06). `fiscal_year.close` has a screen since 2026-12-12 (ADR-0051 slice 2),
  which shows `depreciation_missing` as a point of its checklist (`asset_has_depreciation` shows in the reversal dialog since
  2026-12-09). The post dialog builds its preview from `asset.list`, not from
  the server's preview (which runs only for an approval; a read-only
  command like `asset.dispose_preview` is missing).
- Disposal (ADR-0028, slice 3): private withdrawal (`withdrawn`) is refused
  until Q-56; the disposal-year rule is an assumption (Q-62 a); the E 2 note numbers in
  `packages/country-at/src/chart.ts` for 9060 ("20 to 23", a guess) and
  9210 ("40") were not checked at the source.
- Assets taken over (ADR-0028, slice 4): the `isAsset` flag is stored on import lines from now on only, so
  receipts imported before need a new run to show proposals; a proposal in
  a foreign currency is not converted (the form leaves the cost empty);
  the supplier is text, not a contact; a taken-over asset cannot be edited
  after booking; a half-year remaining life is not checked against the
  class minimum; no e2e of the form (the harness cannot make a completed
  import run).

- Asset positions of open imported years (2026-12-02: the receipt stays
  in review, not booked or matched): the account mapping still asks for a
  target for a combination used only by asset positions; the hint
  "Im alten System als Anlage markiert" follows the line position and is
  lost when lines are reordered or removed; the totals show `(none)` as
  the key of a line without a target.

- Register export (ADR-0028 section 5, 2026-12-02): the PDF is not
  PDF/A; it lists booked assets only (the page also shows drafts).

- Structured e-invoices (ADR-0029, slice 1, docs/spikes/0036): a plain XML
  invoice has no readable view (a command with `files:read`, logged, over
  the stored result); the buyer check (`buyer_not_organization`, by VAT id
  at capture) has no "confirmed" state, shows in the note of the review
  page only and never reaches a receipt captured before 2026-12-02 or
  while the organization had no VAT id; no
  suggestion for the category from the file (the tax code of `AE` and `K` lines since 2026-12-23); no reading again for a receipt
  captured earlier and none in the sevdesk import; a credit note whose file
  carries negative amounts keeps them (the check `credit_note_negative`
  then asks the person); the CII paths were checked against samples and
  MARIE's own writer, not against the D16B schema; a UBL credit note is
  covered by an own fixture only; ebInterface 4.x has no VAT category and
  no ebInterface file has a net total of its own (the breakdown check is
  empty there); never
  tried with a real supplier's e-invoice.

- Model extraction (ADR-0030, docs/spikes/0037): run over 22 real
  receipts by a script (2026-12-02, the owner's sample check: very good),
  but never through the server, with Ollama on another machine or in the
  Docker image; no count of right and wrong values per level; half of
  those receipts have no text layer (OCR is the next step) (local network and the Tailscale range allowed since 2026-12-02, plain
  HTTP); a host name
  that resolves to a public address is refused at the first document, not
  at start;
  the provider is a setting of the installation, not of the organization;
  a run
  that ends over unsaved text does not refill the form; no test through the HTTP
  server with the job; the numbers of spike 0009 were not measured again
  after the move to pdfjs 6.

- Version checks (2026-12-02): `expectedEntryId` of `opening.set_balance`
  and `opening.set_vat_carry_over` and `expectedVersion` of the three `import_draft.set_*_mapping` commands
  are optional, so an agent that leaves them out still overwrites; no
  other command has such a check; the draft version is one number for the whole draft, so any
  change of the draft makes a mapping save stale.
- Search without accents (migration 0042, `unaccent`): creating the
  extension as `marie_owner` was not tried through
  `deploy/smoke-test.sh`; the filters in the web app (client side) do not
  fold "ß" to "ss" as the database and the in-memory stores do.
- Agent names in the invoice history come from the newest grant of the
  client in the organization: a renamed client shows its new name on old
  entries, a client without grants none.
- `packages/db/src/journal.db.test.ts` "assigns a gapless sequence_no
  under 20 concurrent postings" hit its 5 s limit once in a full
  `pnpm test:db` at a load average of 10 (2026-12-02) and passed three
  times alone.
- Code review of 2026-12-03 (docs/CODE_REVIEW.md lists what is open; merged
  2026-12-04): a PDF e-invoice the isolated reader gives up on (memory,
  time), or one above 5 MB, counts as "no e-invoice" without a note to
  the person (the server logs the code); revoking a grant rejects its
  pending actions (since 2026-12-10; a pending action has no reason
  field, the audit event of the revoke names the grant); for a foreign-currency
  line "input tax was deducted" is read per entry, not per line; an export
  must lie under `<MARIE_IMPORT_DIR>/<organizationId>/`; `cap_drop: ALL`
  in `compose.yaml` was tried on Docker Desktop only; the suggestion of
  `euB2bService` for a small business with an EU business customer has
  the law as its source and no tax advisor's review.
- Functional findings of the code review (merged 2026-12-04): a `settled`
  advance invoice can be emailed again since 2026-12-04 (the owner's
  decision; marking copies as duplicates stays Q-57); two identical rows in
  two statements of one camt file count as one transaction, also when
  they carry no bank reference; a stored bank statement in UTF-16 is
  served as an opaque download; the import run labels its entries with
  the organization's base currency and does not refuse a plan built for
  another one; a received e-invoice whose net plus tax misses the gross
  by one cent gets `gross_differs` (BR-CO-15 was not read at the source).
- Small findings of the code review (merged 2026-12-04): a session stops
  resolving (401) once the membership in its organization is gone; the
  invoice link in an expanded VAT line comes from the entry's source
  (`sourceType` `document`), no longer from its lines, so an entry of
  another source shows none; `IMPORT_RUN_SCOPES` lists what `applyPlan`
  calls today and must grow with it (not tried with a real import); the
  untyped queries in `invoicing-repository.ts` were not rewritten; the
  pinned image digests are updated by hand (docs/DEPLOYMENT.md).
- PDF isolation (docs/spikes/0039, merged 2026-12-04): the memory poll
  overshoots by 20 to 70 MB; outside Linux there is no kernel backstop;
  images and XML are still read in the server process; `receipt.capture`
  waits for a child (two at once) inside its transaction; a large scan
  that needs more than `MARIE_PDF_MEMORY_MB` (512) fails its extraction;
  `MARIE_MEMORY_LIMIT` (2g) is a guess until the size of the real VM is
  known; a bomb was never tried in the built image, and not with a
  server that is itself large.
- External calls inside commands (merged 2026-12-04): mail sends and the
  company fetch share three slots, a fourth fails at once (the fetch
  with `import_fetch_busy`, whose text speaks of a running fetch or
  import); a send cut at the 45 s deadline may still have reached the
  recipient and is not recorded; STARTTLS and implicit TLS over the
  sender's own socket were tried by hand against a local server only
  (no test in the suite, no real mail server).
- `organization_profile.set` is risk `irreversible` since 2026-12-04 (the
  owner's decision: an agent changes the IBAN or the VAT id only with a
  person's approval): the approval names the fields that would change, old and new (since
  2026-12-10; private IBANs as counts): a change of the logo or the
  default income account says only that it changes; never tried
  through a real MCP client and approval.
- Sealed secrets (migration 0047, merged 2026-12-04): the server no
  longer checks or re-seals authenticator secrets and mail passwords at
  start; after a change of `MARIE_SECRET_KEY` in development run
  `pnpm secrets:reseal` (the deployment runs it in the `reseal`
  container on every start); a failing `reseal` that keeps `marie` from
  starting was not tried in a real stack, only the passing case.

- Guided start (ADR-0033, built 2026-12-05, limits in its "As built"):
  no e2e test of the path without a tax profile (move from sevdesk, the
  import step "start"); after the bank's confirmation the person lands on
  the bank page, not where they started; the start step shows its latest
  date only when the form is sent; the 90 days of the connect dialog are
  a constant of the web app; pages other than the import were not looked
  at without a tax profile and a chart of accounts.

- Backup key (ADR-0034, built 2026-12-05, limits in its "As built"):
  no transfer of the installation's owner; no removal of an older key;
  the key and its audit entry are not one transaction; the prompts of
  `deploy/marie restore` and `deploy/setup.sh --recovery` were never
  typed into (the smoke test uses the environment); the print layout of
  the sheet was not looked at.

- Import mapping screens (2026-12-05): the plain-language examples of a
  category (`examples` of the chart template, German only) reach the
  import mapping only, not the receipt review or other category choices
  (their categories come from stored accounts); the texts were written
  without a tax advisor and the owner has not read them yet; the fields
  of a row stand one below the other at every width (the owner's decision,
  2026-12-08; the one-row layout of a wide panel is gone).

- Positions behind a booking-account combination (2026-12-08,
  `import_draft.account_mapping_positions`, dialog "Buchungen ansehen"):
  not for the invoice mapping; "Keine Zahlung bekannt" means no payment in
  the open years the plan knows; the date is the voucher's own; whether a
  voucher in another currency without `foreign` holds Euro amounts was not
  checked; opening the original file is not in the file access log; the
  route (`/api/import/sevdesk/files/voucher/…`) has no test of a
  refusal for a missing scope (every web role has `import:read`); not looked at on a phone or with the
  real export.

- Tax account (ADR-0035, built 2026-12-05): no transition correction for
  a change of gross/net method (refused once anything is posted, Q-63);
  the payment date decides for a UVA paid in January (Q-64); the E 1a
  line 9230 of `AT:ea.tax_office_charges` and a refund of charges (Q-65);
  the remittance layout is not verified (the period is mostly null); the
  VAT return signal does not check whether a period was paid; the
  suggestion reasons carry a code the web app words (the English text of
  the API is for agents); the English sentence of `reason.filing` says
  "payable" for a refundable return too; no e2e of the parts
  form and the set-off dialog; the import step `tax_office_vat` never ran
  with a real export or in an e2e against PostgreSQL; gross profit of an
  imported closed year ignores its technical VAT accounts; next slice:
  the FinanzOnline account information (`ATEXT`).

- Year 2027 (spike notes 0041, built 2026-12-06): U 30 2027 and E 1a
  2026/2027 are `assumed`; compare their Kennzahlen once the BMF
  publishes them. Re-read the Abgabenänderungsgesetz 2026 once it is in
  the BGBl (plenary 2026-12-09). A stored filing does not carry the form
  status; the line source of a 2027 U 30 line cites the 2026 PDF; the e2e
  specs take the year from the real clock and were not run in 2027; the
  2027 holidays were not checked against an outside calendar. Before
  October 2027: extend to 2028 (the test "EARLY WARNING" turns red then).

- Vehicle accounts in the import mapping (2026-12-06, Q-68): the command-line
  dialogue (`account-mapping-fill.ts`) makes no vehicle proposal; a 0 % line
  is always reinterpreted at the code's own rate (20 %); such receipts stay
  in review unbooked (the owner may prefer them booked with the note); no
  e2e test (the harness export has no vehicle account); not tried with the
  real export. The proposal is made for every source rate (a 20 % row of a
  deductible car is also proposed as not deductible: the owner keeps it so,
  2026-12-06). Choosing `vehicle_costs` by hand on a 0 % insurance row gives
  the non-deductible code and splits off tax; the review note shows it.

- Items catalogue (ADR-0036, built 2026-12-06): not tried with the real
  export; a changed part in a later export is counted, not applied; the
  import draft has no step of its own for items (counts in the report);
  the editor's item list reads the first 200 active items; the dropdown was
  not looked at on a phone.

- sevdesk import of estimates (2026-12-06, spike notes 0017 "Estimates",
  migrations 0057 and 0058): dry run against the real export plans all of
  them and 69 links to invoices; not applied to a database with the real
  export yet. A link rests on `Invoice.origin` only; an invoice of a closed
  year is no document and stays unlinked (counted); no links when the
  estimates part stops. A combination used only by
  estimates (EU, 0 %) needs a target in the invoice mapping file, so the
  owner's filled file must be written again; tax codes are checked on the
  cut-over date, not the estimate's date; `validUntil` is empty (sevdesk
  has none), so old sent estimates never expire; statuses 750 and 1000
  count as accepted; optional positions are left out (they stay in the
  PDF); the estimate series is
  taken over only in a run that plans invoices; estimates are not in the
  import draft's list of documents that fall out; no e2e.

- Discount on the whole document (ADR-0037, migration 0059, built
  2026-12-06, limits in its "As built"): not on advance and final
  invoices; the web shows line amounts after their share (a note says
  so), the PDF before it; a gross amount can differ by up to two cents
  from "gross before minus the amount"; the old system's discount is read
  as negative `sumDiscounts` (one estimate seen), a positive one is a
  surcharge and stays out; the PDF was not looked at by eye, the editor not on a
  real phone; received e-invoices with document allowances are not read.
  Invoices with a discount and totals with a rounding cent come into the
  import since 2026-12-12 (ADR-0037 "As built (2026-12-12)"): never run
  with the real export; an advance invoice with a discount fails at the
  command; whether sevdesk's own VAT figures used header or positions is
  unknown; the sentences were not read by the owner.

- Proposals in the import mappings (ADR-0038 slice 1, built 2026-12-06,
  limits in its "As built"): no e2e shows a proposal (harness exports use
  `custom`); group layout not looked at by eye (the command-line fill
  dialogue is English as a whole). The fetch test of `import.spec.ts` failed once
  (one export fewer in the list than expected) and passed on the rerun.
- Vehicles (ADR-0038 slice 3, built 2026-12-07, limits in its "As
  built"): the command-line fill dialogue knows no vehicles; a vehicle
  change drops unsaved row input on the mapping screen; a light truck
  goes to `vehicle_costs` with the deductible code (assumption); no e2e
  of the settings page or the import box. The older backlog item
  "Vehicle accounts in the import mapping" holds where it speaks of the
  command line and the 0 % reinterpretation.
- Agent proposals (ADR-0038 slice 2, built 2026-12-07): the access log
  entry `import_context` names neither the mapping nor the rows and is
  written for people calling the API too; the skill `marie-import` was
  never run by an agent; never tried with a real MCP client or export.

- Zahlen mit Code (ADR-0039, built 2026-12-07; IBAN and BIC of the
  profile checked since 2026-12-22): scanned once with George, from the
  receiving account itself, which gave an error; not yet from another account; no e2e test; the draft preview shows a hint, not the code.
- Private and income tax targets in the import (ADR-0040 slice 1, built
  2026-12-07): no e2e test and not tried with the real export; a revenue
  voucher (deposit, refund of income tax) is kept as a candidate only on
  the built-in accounts by code or an account with exactly the name
  Privatentnahmen, Privateinlagen or Einkommensteuer, so an own-named
  account of that kind never reaches the mapping as a revenue voucher; the
  report counts the bookings as info reasons (`open_receipt_private`,
  `open_receipt_income_tax`) but not per year; the income tax part books
  against the private system account; the command-line fill dialogue
  takes `p` and `i`; the closed-year and bank-matching parts (sections 3
  and 4) are not built.
- Private evaluation (ADR-0040, slice 4, built 2026-12-07): `private.list` and the page "Privat" (`/private`). The kind
  `paid_receipt` is every line on a private account whose entry has source type `receipt` or `document` (an invoice
  payment, a refund too); the amount is signed as in the ledger (debit positive), the page shows deposits and receipts
  paid privately as positive amounts, income tax as booked; an entry with several lines on private accounts gives
  several rows (the page joins income tax and its charges of one entry); totals per currency, no conversion; the
  cash box is not part of it; the CSV is built in the browser from the rows (one line per ledger line); no e2e test and
  the page was not looked at by eye or on a phone; no pagination (a year of a sole proprietor is small).

- Private IBANs (ADR-0040 slice 3, built 2026-12-07, migration 0063): the
  list lives on the organization profile (at most 10, checksum checked, not
  copied into invoice snapshots, count only in the audit log); the proposal
  needs the stored counterparty IBAN to equal one of them without spaces and
  case (the open-proposal list finds them through the IBAN text search, so a
  transaction stored with spaces is proposed on its detail only); only
  open transactions, booked whole as a draft, never partly; the bank page
  button confirms every proposal of the shown bank account (up to 200), not
  only the loaded rows; no e2e; the owner's own IBAN of another bank account
  of the organization is not treated as private.
- Private accounts of closed years (ADR-0040 slice 2, built 2026-12-07): by
  the code of the built-in account (`ACCOUNTING_TYPE_PERSONAL_DRAWINGS`,
  `_PRIVATE_DEPOSIT`, `_PRIVATE`, `_INCOME_TAX`) or by a confirmed mapping
  row (`private`, `income_tax`), not by name; the mapping decides only for
  accounts the plan holds when the mapping is applied; both directions stay
  two accounts. Without the system account `private` (no chart installed)
  the account is equity without a parent and `private.list` misses it. An
  account made by an earlier run is not reclassified. The equity accounts
  drop out of the profit of imported years, as intended; not tried with the
  real export.

- Receipt series (ADR-0043, built 2026-12-08, limits in its "As built"):
  never applied with the real export (the dry run plans every template);
  pages not looked at by eye or on a phone, no e2e; a series cannot be
  made, edited or deleted and makes no receipts; the access log filter
  has a choice for series and bank statements since 2026-12-10; vouchers with a recurring start date but no
  `origin` join no series.

- Recurring receipts made in MARIE (ADR-0044, slices 1 to 3 built
  2026-12-08/09, limits in its "As built"): generated receipts are always
  `needs_review` until Q-70; a confirmed bank proposal makes a draft entry
  that still has to be posted; no extraction after a document is attached
  to a generated receipt; the 7 days of "overdue" and the three receipts
  of "stalled" are constants; never tried with the real export and a
  mapping; looked at in e2e screenshots only (the phone only for the
  series page).

- Handbook (docs/handbuch, written 2026-12-09 from code, i18n texts and
  ADRs by subagents; command names, links and most labels were checked by
  script, the claims the writers marked as unsure by hand): never read by
  the owner; no page was compared with the running app; no screenshots;
  which receipt checks block "Als bereit markieren" is given by example
  only; the command descriptions in `befehle/` are English. Found while
  writing: no screen shows or changes the tax
  profile after the guided start.

- Reversal in the web app (built 2026-12-09, docs/spikes/0042, Q-71): the
  preview repeats the trigger rules (the database decides; the in-memory
  server refuses the same payment cases since 2026-12-10 and has no assets); `period_filed` names the
  first filing; an entry without a tax line (tax-office payment, tax account
  transfer) can be reversed inside a submitted VAT period (the dialog only
  says so); a later import run books a reversed tax-office payment again
  (read from code, no test); reversing a year's depreciation while a later
  year stands only warns; a closed year has no way forward (Q-71); the
  receipt page says "Buchung storniert" (since 2026-12-10) only while the
  receipt is not booked again (its entry list marks the reversed original
  always); the dialog shows a payment
  amount in the currency of the first line and takes the VAT period from the
  tax profile; the lines table scrolls sideways on a phone; an agent's
  default reversal description is English (the organization has no
  language setting); e2e covers a receipt, a filed
  period and the phone view only; no date can be chosen.

- Dry-run report of the import (rebuilt 2026-12-09: verdict from
  `blockersOf`, notes grouped by disposition, `reportGroups.ts`): the 108
  new reason sentences (German and English) were not read by the owner or
  a tax advisor; the map "you can still change this" (`TODO_STEP`) is
  small (`payment_in_open_year` is left out on purpose: no step makes
  it go away); reasons of a run that
  failed a check ("werden nicht übernommen") stand in the group "comes
  over, look at it" because their disposition is `flagged`; a missing
  mapping is no blocker in the verdict (the import starts without it);
  seen in the e2e screenshot only, not on a phone or with the real export.

- Foreign-currency revenue vouchers in the import (ADR-0041, "Revenue
  vouchers (2026-12-09)"): a closed year takes them as booked (Euro
  amounts of the old system, an assumption like Q-59/Q-60); an open year
  follows the person's choice since ADR-0045 slice 4, and one on a tax-office or
  private account becomes a candidate in the base currency (tested since
  2026-12-10, also on a stored bank transaction); not tried with
  the real export. The rewritten advice texts of the exceptions page add
  the closed-year sentence to every reason that can fire before the year
  is known, and were not read by the owner. An income without any document is booked in the web app at its
  bank transaction ("Ohne Beleg buchen", category); an income with a
  document of another party is an income receipt (ADR-0045 slice 2, "Belege"
  with the choice "Einnahme"). Income received in cash without a document
  has no screen (`booking.record_income` is for agents).

- Revenue vouchers of open years in the import (ADR-0045 slice 4, built
  2026-12-10, limits in its "As built"): an existing filled mapping file
  or draft lacks the income rows, so a run reports
  `account_mapping_undecided` until they are decided; no proposals for
  income rows; the cash-box payment of a foreign income receipt is not
  booked; the option texts of the
  select "Art" were shortened (2026-12-10) and not looked at by eye;
  never run with the real export. Tests that
  failed once under load at a load average of 14 and passed alone:
  `packages/web/src/features/bank/connection.test.tsx` ("goes to the
  return page when the provider says waiting"), one run of
  `pnpm test:e2e:only import`, and `bank/batch.test.tsx` (seen by a
  subagent).

- Refund of an expense in the import (ADR-0045 "As built (expense
  refund target)", built 2026-12-10): an income row of the account mapping
  takes `expense_refund` and the voucher comes in as a supplier credit
  note. Never run with the real export; a voucher with refund and income
  lines stays open (`open_receipt_refund_mixed_lines`); nothing links the
  credit note to the original receipt; a refund in a foreign currency is applied in a settlement since
  2026-12-13 (ADR-0025 "As built (2026-12-13)", never run with the real export); the e2e only counts the three kinds, it does
  not choose the refund; the new sentences were not read by the owner. A
  filled mapping file or draft of before keeps its income rows as they
  were decided.

- Income receipts, model and server (ADR-0045 slice 1, built 2026-12-10,
  migration 0072, limits in its "As built"): base currency only; a negative
  income document is not turned; the tax code direction is checked only
  where the country registry is at hand (the booking decides otherwise);
  the page "Privat" with an income receipt paid privately was read from
  code only; `receipt.import_open` is expense only.

- Income receipts, screens (ADR-0045 slice 2, built 2026-12-10, limits
  in its "As built"): the choice Ausgabe/Einnahme resets on each visit;
  the direction cannot be changed while the form has unsaved input; the
  preview and the supply-date field of the booking dialog keep the
  expense wording; `AT:vat.out_of_scope.no_supply` (Q-73) is refused on
  invoices through `forInvoices: false`, the third-country code is still
  offered there; the small-business monitor is declared and computed
  nowhere; the new sentences were not read by the owner; seen in e2e
  screenshots (German, light; phone for the review) only.

- Exempt supplies of § 6 Abs 1 UStG (ADR-0046, built 2026-12-10, limits
  in the ADR; Q-74): no exclusion or apportionment of input tax (a hint
  only, not in the invoice editor); the three export-like codes are not
  for invoices; nothing checks a code against the activity or the
  small-business scheme; not offered in the invoice mapping of the
  import; the invoice note was not looked at in a PDF, no e2e of an
  exempt invoice; the labels are long for a select and were not seen on
  a phone.

- Income receipts in a foreign currency (ADR-0045 slice 3, built
  2026-12-10, migration 0073, limits in its "As built"): the entry takes
  the converted tax, not the stated one (Q-72 e); a settlement takes it since
  2026-12-13 (ADR-0025), not several payments; `booking.record_income` stays base currency; the
  supply-day rate rule is tested with the toy country only (the Austrian
  module refuses the accrual tax point); never tried with a real payout
  statement, a real dollar credit or fetched rates; not seen on a phone.

- Provision number for line 020 of the U 30 (ADR-0046, built
  2026-12-10; form parameters declared by the country module, stored in
  the filing's diagnostics): one number per return (the XSD has one
  `VST`); a return stored before has none; the prefill reads the newest
  200 returns; never uploaded to FinanzOnline; the full-page e2e
  screenshot shows the app header displaced (not checked whether only the
  capture does that); not seen on a phone.

- Overpaid documents in the import (ADR-0047 slice 1, built 2026-12-10):
  a payment larger than what is open counts up to the open amount, the
  rest of the bank transaction stays open; a further payment of a paid
  document is left out. A settlement part with a capped payment is `part_not_planned`;
  a foreign-currency voucher with an excess was not looked at; the excess
  of a cash payment and of a closed year is booked nowhere; never run with
  the real export; the new sentences were not read by the owner; Q-75.

- Deducting an advance invoice in parts (ADR-0047 slice 2, built
  2026-12-10, migration 0074, limits in its "As built"): a regular
  invoice names advance invoices with an amount and does not settle them;
  a final invoice deducts what is left. Not together with a document
  discount; an advance invoice with nothing left that will not be paid
  further is closed only by a final invoice; `creditLeft` is null in list
  rows, so no list of customers with a credit; what is left per rate is
  not shown on the advance page; PDF, XML, phone and dark mode were not looked
  at by eye; the new sentences were not read by the owner. Seen in full
  runs at a load of 7 to 10 and passed alone: `receipts.spec.ts` "model
  proposal" (serious accessibility violations on the phone review, three
  of eight full runs, also before this work), and the 5 s limit of "does
  nothing at all when it runs again" in
  `packages/server/src/import-sevdesk.db.test.ts`.

- "Guthaben des Kunden" on the bank page (ADR-0047 slice 3, built
  2026-12-10, web only, limits in its "As built"): opens the draft of an
  advance invoice over the rest of a credit transaction; the person issues
  it and matches the rest. A debit cannot be matched to an invoice as a
  refund on the bank screen (the refund is recorded on the advance invoice
  page); presets come from the first line of the one matched invoice; no
  check against the base currency; the note with `fromTx` shows on any
  advance invoice opened with it; not seen on a phone or in dark mode; the
  new sentences were not read by the owner.

- Review option for vouchers that fall out (ADR-0024 section 5, widened
  2026-12-10, spike notes 0017 "Review for nearly every voucher"): a voucher
  without a readable direction comes in as an expense receipt; a
  foreign-currency voucher offers the review choice only once the
  conversion is chosen; the report's
  `draftVouchers` count includes the chosen vouchers; never run with the
  real export; the new sentences were not read by the owner.

- Issued invoices that fall out as income receipts in review (ADR-0045
  "An issued invoice of the old system as an income receipt", built
  2026-12-10, limits in spike notes 0017 "Review for an issued invoice";
  Q-76): the payment is not imported or matched; a final or partly paid
  invoice holds its full total; the customer is text, no contact; no
  conversion of a foreign currency; a document discount is not read; the
  conflict with a real import of the same invoice is counted
  (`open_invoice_receipt_conflict`), not resolved; not seen on a phone,
  never run with the real export; the sentences were not read by the
  owner.

- Members, invitations and the tax advisor levels (ADR-0048 slice 1, built
  2026-12-11, migration 0075, limits in its "As built"): accepting an invitation is not in the audit log; one owner,
  no transfer; the invitation mail was never sent through a real mail
  server; pages not seen by eye, on a phone, in dark mode or in English;
  the return page of the bank connection does not reach its timeout in the
  component test when the shell does not poll approvals (the test session
  got `agents:read`, the cause was not found); scopes inside stored OAuth
  grant payloads were not migrated, only `agent_grant.scopes`.

- Vouchers with two kinds of lines in the import (ADR-0049, built
  2026-12-11, limits in its "As built"): in-memory tests only, no
  PostgreSQL test; a dry run with the real export plans both vouchers
  (2026-12-11), never applied; a surcharge on a tax
  account goes along in the part of its line; a "leave out" stored for
  `open_private_mixed_lines` has no effect any more; the sentences were
  not read by the owner; Q-77. Full `pnpm test:db` runs at a load of 15
  to 19 failed in 3 to 4 changing files by the 5 s limit (all passed
  alone), and the development PostgreSQL restarted once after "untracked
  child process exited with exit code 2" (cause not found).

- What a member did since the owner last looked (ADR-0048 section 4,
  built 2026-12-11, migration 0076, `member.list_activity`): no link to
  the thing for bank, asset and VAT commands (journal entry, receipt,
  invoice and contact only, as in the agent list); commands of invoices,
  estimates, items, the import and settings show their command name, not
  words; `member.mark_activity_seen` is itself in the audit log (left out
  of the list and the count); an ended member shows no line; the count of
  a new member starts at the first audited command; not seen by eye or on
  a phone.

- Inquiries (ADR-0048 sections 5 and 6, built 2026-12-11, migration
  0077, `inquiry.*`, limits in the ADR's "As built"; marks, filter and
  hints added the same day): the VAT hint (`inquiry.open_in_period`)
  places a receipt by its document date, not by its payment, so under
  cash accounting it misses a receipt dated earlier and paid in the
  period, and it counts no asset, estimate or general inquiry; the filter
  "Mit offener Rückfrage" is not in the URL and stops at 500 things; the
  asset list filters in the browser; only the receipt list has a
  component test of mark and filter, the `ids` input of the estimate list
  has no test; no panel on drafts
  of invoices and estimates or on a VAT period without a stored return; a
  discarded agent draft of a new inquiry leaves an empty hidden inquiry; a
  failed notification mail is in the server log only; subject labels are
  tested for receipts and entries only; the mail was never sent through a
  real mail server and no agent ever wrote a draft through MCP; a
  reactivated membership counts unread from its first start; pages not
  seen by eye, on a phone, in dark mode or in English; the side
  navigation scrolls in a low window since this work (not looked at).

- Handover package (ADR-0048 section 7, built 2026-12-11, `GET
  /api/handover-package`, `handover.preview`, page `/handover`, limits in
  the ADR's "As built"): lists as CSV only (the asset register also as
  PDF); an invoice in a foreign currency has no base amounts in its list,
  a foreign receipt the paid base gross only; no asset register for a
  year the country module does not reach (before 2025); the plan is not
  read under one snapshot; a hash mismatch in the middle of the download
  breaks it after the audit event was written (the route writes the
  event itself since 2026-12-12, `handover.record_export` is no command
  any more); at most 10 calendar years; an archive
  above 4 GB was never tried; the year choice offers the last five
  calendar years; the cancellation rows have no unit test; whether the
  package is what an audit asks for was not checked at the source; never
  made with real books, never opened in a spreadsheet by a person, no
  file was read by a tax advisor; page not seen by eye, on a phone, in
  dark mode or in English.

- Document layouts (ADR-0050, slices 1 to 5 and letter paper, the
  contact's layout, own fonts, extra texts and images and the layout file
  of slice 6 built 2026-12-11; a layout file carries no own font, only
  its name; italic
  is drawn in the formatted description of a line only; a text with a character
  the font lacks is set in Inter as a whole; a letter paper as PDF is
  not supported, no JPEG paper was validated as PDF/A; limits in
  its "As built" sections; since 2026-12-15 type sizes per block and a free
  information block, not seen on a phone, in dark mode or in English;
  `packages/db/src/receipts.db.test.ts` "migration 0007" hit its 5 s limit
  once in the full run of that day and passed in the next): the
  editor previews sample documents only,
  always with tax; no dragging on a phone; the overlap check of a free
  against a placed element uses nominal heights; a footer line that wraps
  in a free frame is dropped whole; `invoice.validate` does not report the
  overflow warning before issuing; a deviation per document kind changes
  the table columns only; the layout does not go along to a final
  invoice; `layoutRef` of a draft keeps the id of a deleted layout; the
  zones do not show a clash of logo and contact block; in the full runs
  of slice 3 at a load average near 20, `bank/batch.test.tsx` ("uploads
  all, shows them oldest first") and the e2e "income receipt in US
  dollars with 20 % tax" (the Euro tax field stayed empty) failed once
  each and passed alone (the e2e twice); in the full e2e run of slice 5 the
  fetch test of `import.spec.ts` failed again with one export fewer in
  the list (seven later tests of the file did not run) and the file
  passed alone; in the full runs after the extras of slice 6
  `packages/db/src/mail.db.test.ts` hit its hook and test limits once
  and the e2e "model proposal" of `receipts.spec.ts` failed its phone
  accessibility check again; both passed in the next run; the version list names no person; no test
  uploads a logo; a draft cannot choose a layout; fonts from `@expo-google-fonts/*` (not tried in the
  Docker image); window right at 120 mm is an assumption; a document
  issued before keeps the old page and its Latin-only glyphs when
  reopened; `layout_invalid` has its problems as JSON in the message; no
  page was seen by the owner. The hashes in
  `packages/einvoice/src/invoice-pdf.golden.test.ts` are never updated:
  a red golden test means old documents would change.

- E 1a report (ADR-0051 slice 1, built 2026-12-12, limits in its "As
  built"): the planned depreciation is a notice, not a line; tax owed as
  the recipient without deduction shows as VAT received (Q-78 c); a
  previous year without a form has no amounts per line; only 9200 has a
  correction line; no `reportsAs` proposals for imported accounts; never
  compared with a filed E 1a; page not seen by the owner, on a phone or
  in English, the PDF by a test only; the German labels are the headings
  of the E 2 notes, not the form's own wording; on a phone long words
  of a label break in the middle. In two full e2e runs with screenshots
  on 2026-12-12 `advance-part.spec.ts` ("an ordinary invoice deducts
  300,00 …") failed its accessibility check once each and passed alone
  and in the full runs without screenshots.

- Closing a year (ADR-0051 slice 2, built 2026-12-12, limits in its "As
  built"): the checklist links lead to lists, not to the single things
  (receipts in review of all years, the bank page, the journal); a
  receipt without a document date is not counted; who closed a year is
  not shown; no reopening (Q-71); the sentences were not read by the
  owner; seen in e2e screenshots only; no year with real data was
  closed. `advance-part.spec.ts` fails its accessibility check in every
  full e2e run with `MARIE_E2E_SCREENSHOTS=1` (four runs on 2026-12-12)
  and passes without screenshots and alone: not looked into.

- Private share of a receipt line (ADR-0051 slice 3, built 2026-12-12,
  limits in its two "As built" sections): the default of a category
  (migration 0083, `account.set_private_share_default`) is set on the
  receipt review and the page "Kategorien"; it fills a line through
  `receipt.update` when the share is left out, and lines are matched by
  position, so reordered lines sent without the field can carry a share
  to another line; a stored line does not say that its share came from
  a default; the refusal for a tax code shows only after the attempt to
  book; the tables of the page "Privat" scroll sideways on a phone; the
  sentences were not read by the owner; refused for
  reverse charge and intra-Community acquisitions; a foreign-currency
  receipt only with a code without tax; not in series templates, the
  import or bank bookings without a receipt; Q-80.

- Monitors (ADR-0051 slice 4, built 2026-12-12, limits in its "As
  built"): an advance invoice not paid in full is counted twice in part;
  foreign-currency documents are left out; cash includes VAT and knows no
  card payments; asset sales count (Q-79); one organization, not the
  person; the sources stand open under every monitor and are English;
  the sentences were not read by the owner; seen in e2e screenshots
  only. When a limit changes by law: `packages/country-at/src/monitors.ts`
  (the bookkeeping limit of 1 000 000 is announced).

- Recapitulative statement (ADR-0051 slice 5, built 2026-12-12, limits
  in its "As built"): nothing records a filed statement; a change of the
  filing frequency within a year is not followed; due dates are not
  moved off weekends; credit notes have no link to an invoice; the
  e-invoice of a supply of goods names the buyer's country as the place
  of delivery; the invoice editor never proposes the goods code by
  itself; not offered to a small business (Q-82); no e2e with a problem
  or a correction; the sentences were not read by the owner; never
  compared with a filed statement.

- Settings page "Kategorien" (ADR-0052, built 2026-12-12, web only,
  limits in its "As built"): expense categories only; no creating,
  renaming or archiving; no line number of the form; the member activity
  words name no category; unsaved input of a row is lost on leaving the
  page; not seen by eye or on a real phone; the sentences were not read
  by the owner.

- Follow-up review of 2026-12-12 (blocks 1 and 2 fixed on
  `fix/review-2026-12-12-blocks-1-2`, migrations 0084 to 0088; the
  findings file is local, `.claude/handover/review-findings-2026-12-12.md`):
  the logo render still runs in the server process and
  `layout.preview` has no cap of renders at once (a logo within the new
  pixel limits inflates to about 64 MB); an oversized logo stored before
  refuses rendering and issuing until a smaller one is stored; a footer
  that is cut is reported by `layout.preview` only; the reversal of an
  entry of a closed year is refused whatever its date (Q-71), a tax
  point in a closed year and changes of documents, `account.reports_as`,
  assets and tax profile periods of a closed year are not (the owner
  decides); `cancelReopen` does not restore `scan_to_pay` (the revision
  does not hold it); two confirmations of one invited address at once
  were not tried in parallel; what was left of blocks 4 and 5 stands below
  (checked read-only: C-8a part 2, the bookkeeping buffer year and
  M-4.1 are decisions).
- Review block 3 (built 2026-12-12, no migration): the list of EU VAT
  id prefixes of the recapitulative statement was compared with a
  secondary source only, and that `XI` counts for goods only was not
  checked; the cash register monitor says "duty continues" from the
  figures of the year before and sees no duty from earlier years; the
  column "Abgezogen" of the handover lists is not limited to the
  period's end; a VAT return period that straddles a change of the tax
  profile follows the profile of its first day
  (`unfiledVatPeriods`); an advance invoice with a document discount
  of an open imported year falls out (`open_invoice_advance_discount`,
  its sentences were not read by the owner); the default private share
  in receipt series is still missing (a gap, not a fault); C-8b part 2
  of the review did not hold.
- Review block 4 (built 2026-12-12, no migration): a YAXI call that is
  already running cannot be cancelled (the client libraries take no
  signal; the deadline only stops new calls); `bank_connection.fetch`
  still makes two provider calls in one transaction; inquiry mails are
  still sent inside the command's transaction, now for 60 s at most (the
  rest at the next look), and a failed send starts the cooldown too; the
  ECB download fails with a missing rate when all three external-call
  slots are busy; at most two handover packages (preview or download) at
  once, a third is refused with `handover_busy` (the page shows the
  server's sentence, not looked at); any change of a member's role
  declines what their agents have waiting, the grants stay; an approved
  agent action runs with the stored scopes cut to what the approving
  person holds now (the grant's scopes are not read again against the
  role); `bank_connection.search_banks` needs `bank_connections:write`;
  the audit log of receipt series and of the company proposal holds ids,
  counts and flags only from now on (older events keep what they hold);
  `documents.get` per open invoice in `bank_transaction.suggest_settlement`
  is not batched; the export reader refuses symlinks in every export,
  sealed or not; the web fixes with keys (review page, series, inquiry,
  VAT and ZM period, member activity, layout editor, bank connection)
  have no test of their own; M-4.1 and M-4.3 of the review are untouched
  (the owner decides).
- Review block 5 (built 2026-12-12, no migration; the review is worked
  through with it): not done: the untyped `sql<Row>` queries (M-11, open
  since the review before), L-6 (style only), `'de-AT'` in
  `commands-layouts.ts` (the document language is a closed type of
  invoicing and einvoice) and the German CSV header and "FinanzOnline"
  in `recapitulative-statement.ts` (L-7: where such texts live is a
  decision). A layout with an unknown key or above 64 KB is refused on
  create, update and preview; one stored before can be copied and
  restored, an update of it must drop the extra keys. The backup key
  event goes to an organization the installation owner owns (refused
  without one); the keys are not zeroed when the audit write fails. A
  consent that fails to record destroys a new OAuth grant, an existing
  one keeps the scopes just saved. `stop_grace_period` is 60 s (not
  tried in a real stack). `setStandard` of layouts is not locked (the
  unique index answers with `layout_version_conflict`). Without a test:
  the log redaction of the invitation token, the password length, the
  backup key organization, the paging of filings in the reversal
  preview, the lock of `setDeleted`, the uuid joins, `sendDraft`.

- Second reading of the review fixes (built 2026-12-13, migration 0089;
  the findings file is local,
  `.claude/handover/review-findings-2026-12-13.md`): the logo check
  walks the whole PNG and inflates its data with a limit, at storing
  and at every render (about 20 ms for a 16-megapixel logo, in the
  server process; a cache by file hash is not built); a 16-bit RGBA
  logo near the pixel limit is refused; PNG checksums are not checked
  (png-js does not either); a JPEG with marker C8 or CC before its
  frame is refused. The column "Abgezogen" of the handover invoice list
  is empty for an invoice in a foreign currency (the amount is in the
  document's currency and the list has no original column for it).
  Without a test: `isLogo` of the layout repository, the fetch lock
  that now waits for the rollback hook.

- List filters (ADR-0053, built 2026-12-13, limits in its "As built"):
  no page was seen by eye, on a phone, in dark mode or in English; the
  sentences were not read by the owner; the currency note assumes EUR;
  no payment date column on receipts; the commands do not refuse `from`
  after `to`; free text search on receipts, journal and "Privat" is
  open (ADR).

- Name and formatted description of a line (ADR-0054, built 2026-12-13,
  migration 0090, limits in its "As built"): a command needs `name` on
  every line, the old single `description` is refused; legacy lines of
  issued documents keep their one text; the editor does not offer the
  layout's colours and reduces pasted text by itself; no real sevdesk
  HTML was seen; not seen by the owner, on a phone or in dark mode; the
  sentences were not read by the owner.

- One toolbar over every list (ADR-0055, built 2026-12-13, limits in
  its "As built"): the access log keeps its own form under the toolbar;
  view switches (state, status, role, archived) are no chips; the panel
  starts closed for an amount from the address; only invoices and
  receipts were seen in screenshots (not dark mode, not English); the
  sentences were not read by the owner.

- Belegerkennung set up in the web app (ADR-0056, built 2026-12-13,
  migration 0091, limits in its "As built"): the variables
  `MARIE_EXTRACTION`, `MARIE_OLLAMA_MODEL`, `MARIE_OLLAMA_URL` are no
  longer read (the server warns at start); never run against a real
  Ollama or in the Docker image; `extraction_settings.check` needs no
  approval for an agent that holds the scope; several organizations of
  different owners on one installation can each point the server into
  the operator's network; a receipt with a failed run is not in the inbox
  offer; no page was seen by eye, on a phone, in dark mode or in English;
  the sentences were not read by the owner. The older item "Model
  extraction (ADR-0030)" holds except where it speaks of the provider as
  a setting of the installation.

- Proposals for the lines of a receipt (ADR-0057; section 1 and the
  supplier history built 2026-12-13, limits in its two "As built"): a
  receipt with only a gross amount read gets no line; a receipt read
  before is not read again; the mark of a history proposal is gone after
  a reload; imported closed years give no history (archived categories);
  nothing was seen by eye or on a phone; the sentences were not read by
  the owner. The subject and assigning (built 2026-12-13, migration
  0092, third "As built"): not for structured e-invoices; measured with
  `gemma4:12b` on synthetic documents and invented subjects only, the
  private set was not run with prompt 3; never run through the server
  with a real model; the assigning prompt says "expense category" for an
  income receipt too.

- Reading a receipt again and the hint of the person (ADR-0057 "Reading
  again, and a hint of the person", built 2026-12-14, migration 0093):
  reading again replaces also what the person changed (the dialog says
  so); a run whose receipt changed meanwhile ends as `not_applied`; the
  first reading from the inbox has no hint field; the hint was never run
  against a real model and its effect is not measured; no e2e; nothing
  seen by eye or on a phone; the sentences were not read by the owner.

- The question before the first reading (ADR-0057 "Asked before the
  reading", built 2026-12-16, no migration): the question lives in the
  upload list only, after leaving the page the receipt waits unread in
  the inbox and nothing in the list marks it; the upload list does not
  say when the reading has ended; never run against a real model; not
  seen on a phone; the sentences were not read by the owner.

- Three number columns in the line table (ADR-0050 "As built (three
  columns for the numbers)", built 2026-12-16, no migration): the editors
  keep unit and tax as fields of their own; not tried with the owner's
  layouts; the issued pages were not seen by eye, on a phone or in dark
  mode; a reopened old invoice keeps the old table.

- Asset choice on the receipt review only where it is useful (ADR-0028,
  last paragraph, built 2026-12-16, no migration): the list of categories
  that buy no asset is MARIE's own judgement; parts of one unit and rental
  are explained, not detected; input tax deduction is read from the tax
  profile of today; the sentences were not read by the owner, not seen on
  a phone.
- Low-value limit with a private share (2026-12-16, EStR Rz 3894): the
  whole cost of the line is compared, not the business part; such a line
  above the limit cannot be booked at all while the private use of an
  asset is open (Q-56); that the input tax of the private part does not
  count as cost is an assumption; receipts booked before are not checked.

- Bank movements in the dialog "Beleg buchen" (ADR-0020 "from the receipt to
  the movement", built 2026-12-16, no migration): a payment of several documents has no e2e; a
  foreign-currency receipt is proposed by its number only; a draft opened
  again does not name its movement; the sentences were
  not read by the owner.

- Linking a movement to an entry that exists (ADR-0020, last "As built",
  built 2026-12-16, no migration): an entry on another bank account is not
  found; the bulk buttons of private and series proposals do not look at
  existing entries; no hint when the entry date and the bank's date lie in
  different VAT periods; the sentences were not read by the owner.

- PDFs read by rules without a model (ADR-0060 slice 2, built 2026-12-17,
  migration 0098, limits in its "As built (2026-12-17, slice 2)"): never run
  with the owner's real receipts through the server; the name search reads
  all non-archived contacts whatever their role and the first 2000 supplier
  pairs; a PDF that gives nothing stays in the inbox with no sign of the
  attempt; `zero_tax_stated` has no sentence on the page; with a model set up
  nothing changes for the rules' own run (beside a model see slice 3 below); the existing e2e and server tests that upload
  text PDFs without a model now see "Zu prüfen" instead of the inbox (adapted
  in `receipts.spec.ts` and `extraction-settings.test.ts`, other specs not run
  by the subagent); the sentences were not read by the owner.
- Rules and model together (ADR-0060 slice 3, built 2026-12-17, limits in its "As built (2026-12-17, slice 3)"):
  measured with the benchmark on 100 real receipts (table in the ADR: where both agree the gross is right in 98 %, where they differ on the date the
  model is right more often, too few to change the rule), never run through the server with a real model; the value the model read instead is not shown or stored;
  the rules' amounts win even over a model breakdown that adds up; a receipt in the model queue shows no values of the
  rules; the text layer is read twice; the sentences were not
  read by the owner; the existing server tests of the model alone now hand the job a PDF reader without text.
- Scans and photos read by the rules (ADR-0060 slice 4, built 2026-12-17, no migration, limits in its "As built (2026-12-17, slice 4)"):
  measured on both splits (tables in the ADR): amounts that add up are unmarked but wrong in about one of ten scans; a photo upload now costs a child process of up to about 1 GB
  for a few seconds, also without a model; a scan uploaded before stays in the inbox until uploaded again; the lane of the rules is shared
  with the text PDFs; a scanned page inside a PDF with text is not read; no document number is stated from recognised text; never run through the server with a
  real photo and the real model files; the sentences were not read by the owner and nothing was seen by eye or on a phone. This
  changes ADR-0059 section 1 (the recognition proposes through the rules and runs without a model) and makes the next item partly outdated.
- Local text recognition for scans and photos (ADR-0059, built 2026-12-16,
  no migration, limits in docs/spikes/0045; since slice 4 of ADR-0060 its text is read by rules too): measured on synthetic receipts
  and, as counts without right or wrong, on 11 real ones (2026-12-17: 80 of 122
  values `supported`; service dates and document numbers without a label stay
  `check`); the rules "only date", "only amount" and "largest total" (ADR-0059
  section 6) rest on booked values mostly not checked by hand; the thresholds of the levels are those of a
  text layer; a PDF with some digital text and a scanned page is not read;
  the model gets a sideways photo as it is; a new set of model files needs a
  restart; time on the small VM unknown; the line on the page
  "Belegerkennung" and the new sentences were not read by the owner, nothing
  seen by eye or on a phone; no e2e.

- Booking text and line description of a receipt (ADR-0020 and ADR-0057
  "As built (2026-12-16)", no migration): a payment of several documents
  keeps the text of the movement; the text cannot be changed after the
  booking; journal lines carry no text of their own; not seen by eye, on
  a real phone or in English; the sentences were not read by the owner.

- A tax note on the document (ADR-0057 "A tax note on the document", built
  2026-12-16, no migration): PDFs with a text layer only; needs the model run
  (nothing with extraction off); the proposal takes the highest acquisition rate, so
  goods at a reduced rate get the wrong code until the person changes it (codes per rate since 2026-12-23, ADR-0070); a
  structured e-invoice gets none; reverse charge, export and other notes are
  not read; the phrase list (six languages) was tried on the text
  of one real invoice (German) only; never run against a real model; the sentence was not
  read by the owner.

- Reader of text PDFs by rules (ADR-0060 slice 1, built 2026-12-16, limits in
  its "As built"): only in `@marie/extraction` and the benchmark, not in the
  server, the receipts or the web app; measured on both splits
  (tables in the ADR; slice 2 is cleared, the supplier's name only as a search
  key for the contact);
  the supplier's name and the own VAT id (needed when buyer's and seller's
  ids both stand on a document) are the weak points; the German and English
  labels only.

- Review of 2026-12-17 (H, M and L items built 2026-12-17, migration 0099; the
  findings file is local, `.claude/handover/review-findings-2026-12-17.md`):
  M-9, L-1 and the rest of M-18 were built on 2026-12-17 (no migration): the
  page goes to the text finder with one scale and white padding (`OCR_VERSION`
  ends in `-2`; on real scans no field moved by more than 0.1 points, spike
  0045), the model fetch reads a bounded stream, the model files are checked
  by SHA-256 once per process, the Apache-2.0 text and a notice lie beside the
  models in the Docker image (the copy was tried alone, the image was not
  built), an uploaded font is embedded on trial, and the validator has JPEG
  letter papers and an OTF font (the OTF case only with `MARIE_VALIDATE_OTF`,
  no such font is in the repository). A font whose `loca` points outside
  `glyf` is refused by three letters without an outline only. M-19 point 2 did
  not hold (a collective payment of a foreign-currency receipt cannot occur).
  `text-rules-3`: thresholds set from invented documents, measured on the
  development split only; a document with several currencies has the one at its
  total. `bank_transaction.suggest_entries` gives documents only with
  `invoices:read` or `receipts:read`; the entry's description still names them.
  A letter-paper-sized image stored earlier as logo of the profile is refused
  at the next save of the profile. After a reload of an invoice draft with an
  own layout the first option no longer names the contact's layout. The tests
  with the real OCR models were skipped (no model files on this machine); they
  ran after the merge with ADR-0060 slice 4 (`text-rules-4`). In one full e2e run
  (2026-12-17) `invoices.spec.ts` "a draft: several rates and a discount" saw the
  line result stay at 0,00 after the save; cause found and fixed on 2026-12-23
  ("Typed input in the draft editors" below).

- Receipts dated before what the country module knows (built 2026-12-17, no
  migration, docs/spikes/0012 "As built (2026-12-17)"): the form shows the
  codes of the booking's date, else of the first known day, and the booking
  takes the rate of the payment day (`rateByPaymentDate`, now for any receipt
  so dated, also through a bank movement or a collective payment); whether
  the payment day's rate is right for such a supply was not checked at the
  source (tax advisor); a code valid only from the payment day shows only
  once a booking entry exists; nothing after the last known day; the header
  shows "Vorläufiges Zahlungsdatum" / "Zahlungsdatum" from the booking entry;
  no e2e; not seen by eye or on a phone; the sentences were not read by the
  owner. In the e2e run of 2026-12-17 `bank-settle.spec.ts` "case 1, keyboard
  only" did not reach its element once (with `receipts` and `bank` beside it)
  and passed alone.

- A number of something else is no document number (built 2026-12-18, no
  migration, ADR-0060 "As built (2026-12-18)", `text-rules-5`): a bare
  "Nummer", "Nr", "Number" or "No" after another word ("Karten-Nr.", "Card
  No", "Terminal Nr") is no label of the document number, for the rules and
  for the score of a model's value; the words that keep it one
  (`DOCUMENT_WORDS` in `packages/extraction/src/ollama-vision/labels.ts`,
  "Ticket" among them) are MARIE's own list; a glued word the label list does
  not know and a card number without a label are not covered; tested with
  invented lines only, the benchmark was not run again, and the wording of
  the parking ticket that showed it is not known.

- Rows of an item table add up (built 2026-12-18, no migration, ADR-0060 "As
  built (2026-12-18, rows of an item table)", `text-rules-6`): a line with
  one rate, base, tax and their sum is a row; two or more rows that together
  are a labelled total are the breakdown, one row per rate. The receipt gets
  one line per rate, not one per row; a table without the sum on each line
  is read as before; the benchmark was not run again; receipts read before
  keep their values until read again.

- Description of a receipt line from the hint and from earlier receipts
  (built 2026-12-18, no migration, ADR-0057 "As built (2026-12-18,
  description from the hint and from earlier receipts)"): a reading that
  gives one line takes the person's hint as its description, word for word;
  else the newest earlier receipt of the supplier with the same number of
  lines and the same net and tax per position gives its descriptions. No
  mark on the page says where the text came from; a changed amount (a new
  leasing rate) gives no description; a hint is not used for several lines;
  reading again replaces a description the person typed; never run with a
  real model; the handbook sentences were not read by the owner.

- Lines of a booking with more room (built 2026-12-18, web only, no
  migration): the dialog "Beleg buchen" is 56rem wide from its preview on;
  in the tax column a label and its value stay on one line; where the table
  itself is narrower than 34rem (a phone, a narrow dialog) every line is a
  small card, on every page that shows the lines of an entry. Seen in e2e
  screenshots (book preview on a desktop; journal detail and reversal dialog
  at 360 px), not on a real phone; the book preview itself was not captured
  at phone width; the other dialogs with entry lines keep their width.

- The date in the text of a bank movement (ADR-0020 "As built (2026-12-18)",
  no migration): a receipt or invoice whose date stands in the text of the
  movement ("21.01. 10:15" of a card payment) counts as dated on that day,
  with the reason `date_in_remittance`. The step does not change (an equal
  amount alone is never "very likely"); only `DD.MM.` forms and the ISO date
  are read; not for the proposals of existing entries; tested with invented
  texts, not seen on screen; the sentence was not read by the owner.

- Hints used before in the field for the Belegerkennung (built 2026-12-18,
  no migration, `receipt.extraction_hints`): the list comes from the hints
  the receipts hold (exact text, most used first, at most 100), so "Parkbeleg"
  and "parkbeleg" are two entries and a hint no receipt holds any more is
  gone; no way to remove an entry from the list; an agent with
  `receipts:read` reads the texts too (the audit log keeps the count);
  Escape closing the list only was tested in a form, not inside the native
  dialog; the list is fixed to the window (`useFloatingList`) so that a
  dialog does not cut it; the lists of
  `Combobox` are still cut by a dialog; not seen by eye, on a phone, in dark mode or in English; the
  handbook sentences were not read by the owner.

  Since 2026-12-22 (web only) the four hints used most stand as buttons under the field, at all three places, and the list opens only
  once something is typed (or with the arrow key down); while it is open it still covers what stands below; a button fills the field, and in the
  question after the upload it starts the reading at once (the owner, 2026-12-22; a wrong press means reading again); seen in e2e screenshots with one button only, not on a phone.

- The clearly best movement chosen beforehand in "Beleg buchen" (ADR-0020
  "As built (2026-12-18): the clearly best movement ...", web only): equal
  amount, no tie, no payment of several documents, at most 60 days unless
  the number stands in the text; a till receipt always at most 7 days (the
  date in the movement's text counts as the day itself). The rule lives in the web app (an agent
  gets no hint), the 60 and 7 days are constants, no e2e, not seen on screen;
  the handbook sentences were not read by the owner.

- The supplier history before the content (built 2026-12-18, no migration,
  ADR-0057 "As built (2026-12-18, history before content)"): in a reading the
  category of a line comes from the supplier history when it agrees, else
  from the model; an earlier receipt whose category is archived no longer
  votes; "Parken, Maut" are examples of both vehicle categories; on the
  review page a tax code that was proposed follows a change of the category
  (the new default if its rate fits, else empty). Receipts read before keep
  the model's category until read again; the history is per supplier (VAT id
  or exact name), so parking tickets under changing names get it from the
  examples only; "proposed, not chosen" lives in the page beyond what the
  stored run says; that parking and tolls exclude the input tax was not found
  in the UStR (LStR Rz 375 names them as car costs); no e2e, never run with
  a real model, not seen by eye or on a phone; the handbook sentences were
  not read by the owner. In the full e2e run of that day
  `extraction-settings.spec.ts` got a 500 from `/api/setup` in its bootstrap
  and `estimates.spec.ts` "a draft for a customer" did not reach the editor
  heading; both files passed alone: not looked into.

- Sorting the receipt list (built 2026-12-18, no migration, `sort` of
  `receipt.list`: date, name, number, amount; web: `receiptSort.ts`, the
  address keys `sort` and `order`): receipts only, the other lists have no
  sort buttons; a receipt without the value stands last in both directions
  (by date as before: first when newest); the name is the supplier name of
  the receipt, so a row that shows its file name counts as without a name;
  amounts signed and without conversion (no test with a negative amount);
  PostgreSQL's `unaccent` folds some letters (æ) the in-memory store does
  not; header and rows share a grid through CSS subgrid; the lead of the
  page still says "vom neuesten zum ältesten"; seen in e2e screenshots
  (German, light, desktop and phone) with two receipts without values, not
  with real data, in dark mode or in English; no e2e clicks a sort button;
  the full database and check runs of that night failed by 5 s limits only,
  at a load average above 30 from another thread (the receipt list tests
  passed alone).


- Themes (ADR-0061 slice 1, built 2026-12-19, migration 0101, limits in
  its "As built"): a theme is a file of colours of the person, reached
  through `/api/me/...` routes, not commands; uploading does not choose
  the theme; the copy of the colours in the browser shows the last
  person's theme on the sign-in page; the three new palettes were checked
  by numbers and on the settings page only; no editor (slice 2), no
  default of the installation; not seen by the owner, on a phone or with a
  screen reader; the sentences were not read by the owner. In this
  worktree `pnpm test:e2e:only themes` matches every spec (the path holds
  the word); name the file: `e2e/themes.spec.ts`.

- e2e run with eight workers (2026-12-19; the default stays six, where
  seven of seven full runs passed): six of sixteen full runs had a failing
  test. Fixed in the tests: the phone capture of "model proposal"
  (`receipts.spec.ts`), "nothing moves while the preview is drawn again"
  (`layouts.spec.ts`, the places were read before the preview was fitted to
  the new window) and "keyboard only" of `vat.spec.ts` (the export named the
  preparation that "Neu vorbereiten" was just discarding; a person who is
  fast gets `filing_wrong_status` in the dialog too). Not looked into:
  `bank-settle.spec.ts` "case 8" did not find `strong-entry-link` after the
  change to phone width (twice; not in twenty copies of the file alone);
  `estimates.spec.ts` "a discount on the whole estimate" kept 120,00 after
  `save-state` said saved (the typed discount went into another field; found
  and fixed on 2026-12-23, "Typed input in the draft editors" below); the `afterAll` of
  `extraction-settings.spec.ts` hung 90 s once; "exceptions: single
  decision ..." of `import.spec.ts` waited 90 s for a disabled
  "Zurücknehmen" once. The accessibility check runs all rules in the light
  theme and the colour rules in the dark one since 2026-12-19 (a theme is
  colours only). `layouts.spec.ts` and `receipts.spec.ts` (about 65 s each)
  set the lower bound of a run. Stopped runs left some 450 `marie_t_*`
  databases in the development cluster.

- Duplicate receipts (ADR-0062 slice 1, built 2026-12-19, no migration): the
  same file is recognised at the upload as before; the same document in
  another file from the values of the receipt (`same_number`, `same_values`),
  computed in `receipt.get`, shown as a notice on the review page and as the
  warning `possible_duplicate`. Open (ADR, "Open"): no command sets the status
  `duplicate` (the person uses "Ablehnen", which is enough: the owner,
  2026-12-19); no "these are two documents", so
  the warning of a legitimate pair stays; no mark in the list or the upload
  list; no picture fingerprint of scans; the candidate query has no index and
  stops at 20. The advice "Ablehnen" shows on a booked receipt too (there the
  booking would have to be reversed); an imported receipt shows no notice of
  its own; an income receipt says "Lieferant unbekannt"; no e2e; never tried
  with real receipts or a real scan; not seen by eye, on a phone, in dark mode
  or in English; the sentences were not read by the owner. Since 2026-12-20
  (ADR-0062 "As built (2026-12-20, recurring bills)"): the same number counts
  only on the same issue date (or with one date missing), and two receipts of
  one series for different periods never match; a scan with a misread date no
  longer matches by its number; a series receipt beside a captured bill of the
  same period still advises "Ablehnen" instead of assigning it to the series.

- Website (built 2026-12-19, `site/`, VitePress 1.6, no migration; decisions:
  German first, the handbook read in place, the tax advisor documents, spikes
  and code review not published, screenshots from the e2e run committed as
  WebP under `docs/assets/screenshots`): never published, the Pages workflow
  never ran; the four background pages, the home page, "Ausprobieren" and
  "Mitmachen" are new German sentences nobody has read; the claims on them
  were taken from README, VISION and the handbook, not checked one by one at
  the code; the English part has a home page and the developer documents
  only; the screenshots are chosen by a list and cut by hand-set offsets
  (`top` of a scrolled page), so a changed test can move a picture; 31 of
  the 33 pictures were looked at as thumbnails only; no feedback form (an
  issue needs a GitHub account); no issue templates; `pnpm site:dev` does
  not watch `docs/`; the search index leaves the command groups out; anchors
  follow GitHub's rule (`githubSlug`), a heading with a link or code in it
  was not tried; seen in the preview at desktop and phone width, light and
  dark, in one browser.

- Backups and restores from the web app (ADR-0034 "Amendment (2026-12-19)",
  built 2026-12-19, migration 0102, limits in its "As built"): the Compose
  service `backup` holds the admin role; archives lie in the volume
  `backups` on the same machine, nothing prunes them and the page does not
  show the nightly ones; a worker that stops for good in the middle of a
  restore leaves the server in maintenance; a server restarted before the
  worker waits for it does not watch the job (`server_not_quiet`); no route
  test through the HTTP server; a request may take an hour once
  `MARIE_BACKUP_DIR` is set; the development server has no worker, so the
  new parts of the page were seen in component tests and through
  `deploy/smoke-test.sh` (API) only, never in a browser, on a phone, in dark
  mode or in English; the sentences were not read by the owner. In this
  worktree `vitest run src/features/settings/backup` matched nothing (the
  path held the word): name the files.

- Settings as a grouped overview (built 2026-12-19, web only, no migration):
  `/settings` is four groups of rows with a search (`settingsRows.ts`); profile,
  appearance, security and sessions are pages of their own
  (`/settings/account`, `/appearance`, `/security`, `/sessions`); every page
  below the settings has the same way back (`ui/SettingsBreadcrumb.tsx`). The
  groups and the short descriptions are MARIE's own choice; the overview is
  still about two screens tall on a desktop; a row shows no state (only the
  profile its name); the search knows the rows, not what is on their pages;
  seen in e2e screenshots (hub, security, sessions), not on a real phone, with
  a screen reader, and the English hub not at all; the sentences were not read
  by the owner.

- Client and bench for an OpenAI-compatible API (ADR-0063 "As built
  (2026-12-19, tickets 1 and 2)", no migration, nothing in the server):
  never run against a real provider or a real TLS host; the 429 of the
  consumption cap is told from words that are a guess; the command-line
  flags `--base-url`, `--reasoning-effort` and `--reader` were not run
  against the mock; `ollama-vision/` was not split into neutral files; the
  privacy guard of the bench is unchanged (a public host only on synthetic
  sets). In the first full `pnpm check` (load average 57) six web component
  tests hit their 1 s wait (bank connection, three import pages, advance
  editor, BookDialog); all passed in the next run.

- Export of booked receipts into a bench set and the host exception of
  the bench guard (ADR-0063 "Stage B allowed", built 2026-12-19): never run
  against a real MARIE or with a real session cookie; the truth is the
  receipt as booked (address, service date, due date, IBAN and lines are
  not scored), and a value first proposed by `gemma4:12b` favours it (tag
  `read_by_model`); `imported` receipts are left out; all files are held in
  memory until the end; `--allow-host` of the exporter writes the entry the
  ADR first wanted written by hand.

- External service for the Belegerkennung (ADR-0063 "As built
  (2026-12-19, the provider)", migration 0103, limits there): never run
  against a real public host through the server; the invented page of the
  check was never read by a real model; pause and waiting tokens live in
  the server's memory; tokens of a failed call are not in the month's sum;
  no per-receipt switch, no limit of MARIE's own; the English page, dark
  mode and a phone were not looked at; the sentences were not read by the
  owner or by anyone with legal training.

- The tax code sets the rate of a stored receipt line (built 2026-12-19, web
  only, no migration): the tax of a line loaded from the stored receipt
  counts as not typed (`taxStored` of `LineForm`), so a new tax code, also one
  a category brings, sets its rate and the tax is calculated again; a stored
  tax that already fits the new code's rate stays. A tax the document states
  and the model read is replaced too ("Laut Dokument" still shows it); a
  typed tax stays as before; component tests only, no e2e, not seen in a
  browser; the handbook sentence was not read by the owner.

- A parking ticket without tax (built 2026-12-19, no migration, ADR-0057 "A parking ticket without tax", `text-rules-8`): one line over the
  whole amount, vehicle costs, `AT:vat.input.none`, when the text names parking and shows no sign of a tax; parking words in German only; a
  ticket with a VAT id or "0 %" is read as before; no code before the knowledge of the country module (2024); other fees of authorities
  are not recognised; one real ticket tried by script (it says "Handyparken", not "Parkschein"), the benchmark not run again, no e2e, not seen by eye; the sentences were not read by the owner.

- A supplier outside the EU without tax (built 2026-12-20, no migration, ADR-0057 "A supplier outside the EU without tax", `text-rules-9`,
  `joint-3`): one line over the total and `AT:vat.reverse_charge.foreign_service`; a service is assumed (goods only by words such as "shipping"),
  always 20 %; own lists of countries and words (English, German); no code for an EU supplier with a printed reverse-charge note; the service
  period of an item line is not read; one real invoice tried through the job with a mocked model, the benchmark not run again, no e2e, not seen by eye; the sentences were
  not read by the owner; not yet in `CHANGELOG.md`.

- Restore during the first-run setup (ADR-0034 "Amendment (2026-12-20)", migration 0104, limits in its "As built"): used once on a real
  installation (the move to the Proxmox VM, 2026-12-20), else through `deploy/smoke-test.sh` (API); the page has component tests and was looked at with invented answers only; no e2e; archives
  from before the move open only on another empty installation or with the script; over plain HTTP the page warns and does not refuse; the sentences
  were not read by the owner. `resealSecrets` covers the signing keys since then: a new kind of sealed value must be added there, or the server
  does not start after such a restore.

- Setup link (built 2026-12-20, no migration): the server prints `<origin>/setup#token=…` beside the token, `deploy/marie setup-link` shows it and
  `deploy/marie up` prints it while no first person exists; the setup page and the restore form read the token from the fragment, keep it in
  `sessionStorage` of the tab and show no token field (the field comes back when the server refuses the token). With a `MARIE_PUBLIC_ORIGIN` the
  person cannot reach, the link points there all the same; `deploy/marie update` prints no link; `setup-token` reads the latest start of the log only;
  component tests only: no e2e opens a link, `deploy/marie` was not run against Docker, nothing was seen in a browser or on a phone; the sentences
  were not read by the owner. A setup without any token for an installation on this computer only was considered and not built.

- Exports of the old system in a backup (ADR-0034 "Amendment (2026-12-20, exports of the old system in a backup)", no migration, limits in its
  "As built"): the import folder goes into an archive as `import.tar` when the checkbox of the page "Sicherung" is set (default on, remembered per
  browser) and with `deploy/marie backup` unless `--no-import` (the backup before an update leaves it out).
  The nightly backup of a VM follows a setting since 2026-12-20 (migration 0105, table `backup_setting`, `PUT /api/installation/backup-settings`,
  `deploy/marie backup --scheduled`, ADR-0034 "the nightly backup follows a setting"): off by default, changed by the installation owner on the page
  "Sicherung". The switch shows only while the server has an import folder; a VM set up before keeps including the exports until it has the new image
  and the new `nightly-backup.sh`; a timer of one's own that calls `deploy/marie backup` without `--scheduled` includes them; a restore brings the
  setting of the archive along; no e2e, not seen in a browser; the sentences were not read by the owner.
  An archive with exports replaces the exports of the server at a restore, one without leaves them. The archive list and the restore dialog do not
  say which archive holds exports; all organizations in one archive, no size limit, no progress of the step; the work directory holds a second copy
  of the exports while a backup or restore runs (no disk-space check); an installation not yet updated shows the checkbox and fails such a backup
  with `import_not_available`; the unit tests use fake tools (real tar only in `deploy/smoke-test.sh`, which passed); the page was not seen in a
  browser, on a phone or in English; the sentences were not read by the owner. `packages/server/src/deploy-marie.test.ts` reads the swap script
  out of `deploy/marie` by its variable name `swap_script`.

- Proxmox installer (built 2026-12-20, `deploy/proxmox/create-vm.sh`, `bootstrap.sh`, `update.sh`, `release-lib.sh`,
  `test-installer.sh`; limits in docs/spikes/0033 "Installer script"): never run on a real Proxmox (stand-ins for `qm`, and
  one complete installation in an emulated arm64 VM without Proxmox, access `lan`); no release contains the scripts yet, so `--version` fails until one does
  (`--source-archive` meanwhile); IPv4 only; the download of a release has no checksum beyond HTTPS; the Tailscale part
  inside the VM was not run; `update.sh` was not run against GitHub and wants `--force` once on a VM that came from `ship.sh`; the German handbook sentences were not read by the owner.
- Review before 2026.12.0-alpha.5 (2026-12-20, three read-only passes over the changes since alpha.4; nothing held the release back): a
  restore, during the setup or by the owner, runs `pg_restore` of the uploaded dump as the admin role of the cluster
  (`packages/server/src/backup-restore.ts`), so who holds the setup token of an empty installation can run what a superuser of the
  database container can (the changelog says to treat the token like a password; restoring as `marie_owner` was not tried);
  `requestTimeout` is one hour for every request once `MARIE_BACKUP_DIR` is set (`packages/server/src/web/server.ts`), not for the upload
  routes only; an upload that stalls is said to keep backups and restores waiting until that hour ends (read by a subagent, not checked);
  `update.sh` switches `current` before `deploy/marie update` runs, so a failed build leaves the new tree beside the old containers;
  an unpacked release of a name is never fetched again; the image build needs apt.postgresql.org; the installer's default finds a
  published GitHub release only, not a bare tag; a garage ticket that says "Parkgebühr" and prints no tax gets the code without input tax.

- Updates from the web app (ADR-0064 slice 1, built 2026-12-20, migration 0106, limits in its "As built"): the server asks GitHub for
  the newest release once a day (a setting, on by default), the owner of the installation starts the update on "Einstellungen,
  Aktualisierung" with password and code, and `deploy/proxmox/update-agent.sh` (a systemd timer on the host, every minute) checks the
  request and runs `update.sh`; they talk through `host.json`, `request.json` and `state.json` in the volume `update`. Only for the
  layout `/opt/marie/releases`; no signature of a release; no update without a person; nothing ran on a real installation (timer,
  `flock`, the mount point, a whole update), the checker never asked the real GitHub; the comparison follows the release name the
  host reports (`MARIE_VERSION` is the `package.json` version, without `v`); the overview row names no available update; no e2e;
  not seen in a browser; the sentences were not read by the owner.
- Review of the updates from the web app before 2026.12.0-alpha.5 (2026-12-20, one read-only pass; nothing held the release back;
  `write_json` of `deploy/proxmox/update-agent.sh` now sets the mode by the descriptor): a release whose tag is outside the pattern
  (`-rc.1`) and stands first in GitHub's list makes every look fail with `invalid_tag`, in the server and in `update.sh --check`; the
  audit event `installation.update_start` is written before the request file, so a failed write leaves a start in the log that
  never happened; whether an agent's token reaches the update routes was not checked (the route comment says session only). In the
  runs of that day the development PostgreSQL restarted once more after "untracked child process exited with exit code 2", at the
  end of a full `pnpm test:db` (all tests had passed, the run ended with "Connection terminated unexpectedly"); the next run met the
  recovery and failed in most files; about 650 `marie_t_*` databases of stopped runs lie in the cluster.

- Several files per receipt (ADR-0065 slice 1, built 2026-12-20, migration 0107, limits in its "As built"): never tried with real receipts, a real
  phone or a real model; "first two pages and the last" is not measured; a page that could not be read still counts as read; the receipt list shows
  no sign of several files; the take-over list filters in the browser (200 receipts per state); the approval page of an agent's late file has no
  test of its own; the sentences were not read by the owner.
- Several photos as one receipt at the upload (ADR-0065 slice 2, built 2026-12-20, no migration, limits in its second "As built"): never tried on a real
  phone with its camera; photos in the dialog are lost when the page is reloaded; a receipt whose upload broke off lies in the inbox unmarked;
  `ui/Dialog.tsx` ignores a late `close` event of a dialog that is open again (all dialogs); the sentences were not read by the owner.

- The date in the text makes a match very likely (built 2026-12-20, no migration, ADR-0020 last "As built"): equal amount and the date of the
  document in the text of the movement are `strong` without a rival of the same day, on the bank page, for entries that exist and in "Beleg buchen";
  a differing counterparty name does not count against it; not seen on screen; the handbook sentence was not read by the owner.

- Very likely matches in the bank list (ADR-0020 "As built (2026-12-20): very likely matches in the list", no migration,
  `bank_transaction.strong_proposals`): the row of an open movement shows its one very likely proposal with "Zuordnen und buchen" (match or
  settlement, then `journal.post`), and "Alle ansehen und buchen" books the chosen ones one after the other in the browser. The newest 200 open
  movements only; the rule which proposal wins lives twice (`strong-winner.ts` and the web's `strongView.ts`); the row names the first reason, not
  the deciding one; no line on the overview; nothing is booked without a click (booking the clearest case by itself is asked, not decided); the
  column beside the row (from 64rem list width) was not seen, only the form below the row in one e2e screenshot; not on a phone, in dark mode or in
  English; the dialog for all has component tests only; the sentences were not read by the owner. Posting on the transaction panel now moves the
  keyboard before the lists refresh (`DraftEntry` in `TransactionDetail.tsx`).

- Clear proposals booked by themselves (ADR-0020 "Amendment (2026-12-20)", migration 0108, `bank_settings.get | set`,
  `bank_transaction.book_clear_proposals`, limits in the amendment): off by default, per organization; after `bank_statement.import` and
  `bank_connection.fetch` (the scheduled fetch too, whose system actor holds `ledger:write`, `ledger:post` and `receipts:write` since then) a
  movement is matched and posted when the number of a ready receipt or an issued invoice stands in its text, the amount is equal, no other
  candidate exists, both are in the base currency and the movement was never linked; the link is marked (`bank_match.automatic`). Never inside
  an agent's own import or fetch. Since the same day also at the end of `receipt.mark_ready` and `invoice.issue`, for that one document only
  (`DOCUMENT_AVAILABLE_HOOK` of `@marie/core`, filled by `@marie/bank` in `web/server.ts`; output `autoBooked`; a notice on the receipt and
  the invoice page that is gone after a reload; not for the sevdesk import, nor for the receipt a series proposal marks ready; the notice has
  a component test of its own only and was not seen in a browser); the newest 200 open movements per run (1000 for one document); statements of the old system are skipped; no list of "booked
  by the rule since I last looked", only the mark and the filter; the undo of a refused posting is tested in memory only; the switch and the
  line above the list were seen in e2e screenshots (German, light), the mark, the filter and the result line of an import not at all; no e2e
  switches it on; never run with a real bank file or a real scheduled fetch; the sentences were not read by the owner or a tax advisor.

- One PDF with several invoices (ADR-0066, built 2026-12-20, migration 0109, limits in its "As built"): receipts share a file, each with its
  pages; `receipt.split`, a proposal from page counters or document numbers, the dialog "Beleg teilen". The recognition was run on one real file by
  script; nothing else was tried with real files, a real model or a phone; no screenshot of the dialog was looked at; a receipt holds a file once
  (parts whose pages do not touch cannot be merged); the page does not link the other receipts of the file; no proposal for scans or above 20
  pages; one debit for several parts gets no settlement proposal (ADR-0025 proposes invoices only); the sentences were not read by the owner. In
  this worktree `pnpm test:e2e:only receipt-split` matched every spec (the path held the word): name the file `e2e/receipt-split.spec.ts`.

- Lists that load by themselves (built 2026-12-20, web only, no migration, `ui/MoreButton.tsx`,
  `lib/useLoadAtEnd.ts`): the button under a list is watched with an IntersectionObserver, 600 px ahead, on receipts,
  series, invoices, estimates, bank, journal, contacts, items, inquiries, access log and member activity; lists inside
  a page keep the click (agent activity, approval history, ledger lines of the annual report, import exceptions); after
  a failed load only the button tries again; coming back from a detail page fetches all loaded pages again; on the
  bank page the list loads on while a person scrolls past it to what stands below (not looked at); one component
  test (receipts) with a stand-in observer, never seen in a browser or on a phone, no e2e loads a second page; the
  handbook sentences were not read by the owner.

- Payment reference labels and a misread identifier (built 2026-12-20, no migration, ADR-0060 "As built (2026-12-20, payment
  reference labels and a misread identifier)", `text-rules-10`, post-processing 6): a label of the document number or the payment
  reference may be followed by "nummer", "nr", "number" or "no", glued or apart ("Zahlungsreferenznummer", "Referenz-Nr."); a
  document number or payment reference of the model that is not in the text layer but equals exactly one token of it after folding
  I/l/1, O/0, S/5, B/8, Z/2 becomes that token (`matched_text_layer`). Text-layer PDFs only; a token split by spaces is not found;
  the pairs are MARIE's own choice; no joint-level test; the benchmark and a real model were not run; receipts read before keep
  their values until read again; the sentence was not read by the owner.

- The service period of a receipt in the date distance (built 2026-12-20, no migration, ADR-0020 "As built (2026-12-20): the
  service period of a receipt"): a receipt's distance to a bank movement is the shorter of the days to its issue date and to its
  service period (0 inside it, one date alone is both ends); the reason `date_distance` then carries `basis: 'service'` and the page
  says "Abstand zum Leistungszeitraum". Order, "very likely", the movement chosen beforehand in "Beleg buchen" and the bank page follow
  it. Invoices keep their due date; the date in the movement's text is still the issue date only; not seen on screen; the sentence
  was not read by the owner.

- Fewer clicks when booking a receipt (built 2026-12-20, web only, no migration, ADR-0020 "As built (2026-12-20): fewer clicks"): the
  primary "Buchen" of the review marks ready and opens the dialog; a clear movement makes the draft by itself and the dialog opens at the
  preview ("Zahlung ändern"; closing discards that draft); "Buchen und weiter" posts and goes to the next receipt with "Gebucht als Nr. …".
  A draft of the dialog left behind by a closed tab stays as an ordinary draft; Ctrl/Cmd+Enter twice can post a clear receipt before the
  preview was read; Ctrl/Cmd+Enter inside the dialog has no test of its own; not seen by eye, on a phone or in English; the sentences were
  not read by the owner. Since 2026-12-21: a card "Zahlung" in the accent colour above the action bar (`PaymentCard.tsx`, sticky with the bar as one block)
  names the payment the booking will take (date, amount, party, account, remittance, all reasons of the suggestion, not only the deciding
  ones) and holds "Buchen" and "Andere Zahlung"; the bar keeps "Speichern", "Als bereit markieren", "Ablehnen" as small buttons; one more
  request per page view. Since the same day the card shows only when a payment is chosen beforehand and stands under the amounts (not
  sticky); else "Buchen" stands in the bar; the bar button may give way to the card a moment after the suggestions load; the import
  remark is a small tag in the header with the checksum behind a button. "Nächster Beleg" moves forward through review and inbox instead of
  going back to the oldest; the note "Der vorige Beleg (…) wurde gebucht, Buchung Nr. …" stands at the top of the page it leads to, with a
  button "Schließen". What the owner saw on 2026-12-20 (dialog and note staying on the next receipt) was not reproduced; the fix is the
  likely cause read from the code. Seen in e2e screenshots (German, light, desktop and phone), not with a real movement in a browser.

- A rounding cent between the printed amounts (built 2026-12-21, no migration, ADR-0057 "As built (2026-12-21, a rounding cent between
  the printed amounts)"): a till that prints net and tax each rounded from the gross (48,09 = 40,08 + 8,02) gave a line one cent above
  the paid amount; now the read gross and tax stay and the net of the largest line gives way (`net_adjusted_to_gross`), the header
  keeps the printed values. Gaps of at most one cent per line only; also in the totals path (a read tax within one cent now wins over
  gross minus net); receipts read before keep their lines until read again; never run with a real model; the sentence was not read
  by the owner.

- A number at a boundary of the text, the date before a number (built 2026-12-21, no migration, ADR-0020 "As built
  (2026-12-21)"): a document number counts in the text of a bank movement only when it starts and ends at a boundary (a space,
  a sign, a change between letter and digit), so not inside a card number or a transaction id; this holds for every caller
  (suggestions, settlements, booking by itself). An equal amount with the document's date in the text now stands before a
  number with another amount (step 2); the steps are unchanged. Not asked for: a step 5 first is no longer very likely while
  any step 3 or 4 candidate exists. A number glued between letters ("AB1234CD") still counts; never tried with the real
  movement of the owner; not seen on screen.

- No duplicate ids in the information block (built 2026-12-21, no migration, ADR-0050 "As built (2026-12-21, no duplicate ids in the
  information block)"): the block prints the own VAT id and tax number only when the footer does not show that field (layout field
  `infoBlock.sellerIdsOnce`, set on every stored layout when it is read; a letter paper prints no footer, so the block keeps them there). Issued
  documents keep their frozen layout and do not change. A footer line cut off by the footer's room still counts as shown; `layouts.db.test.ts`
  was not run (Docker was not up); nothing seen by eye.

- A payment a few cents off and a private part of a line (built 2026-12-22, migration 0110, ADR-0020 "As built
  (2026-12-22)" and ADR-0051 "As built (2026-12-22)"; limits there): a receipt line `paymentDifference` outside the
  document, `paidTotal`, step 6 `amount_near` (10 minor units, 3 days; never very likely, never booked by the rule), and
  "Privaten Teil abspalten" / "Ganz privat" on the review page. Expense receipts in the base currency only; no e2e of the
  difference; the settlement with such a receipt has no test of its own; a payment below the invoice is only warned about
  (Q-83); not seen by eye, on a phone, in dark mode or in English; the sentences were not read by the owner. In the full
  runs of that night the development PostgreSQL restarted once more at the end of `pnpm test:db` (all tests had passed)
  and the e2e run that followed met the recovery; both passed in the next run.

- The name of a line is bold by default (built 2026-12-22, no migration, ADR-0054 last "As built"): for all kinds of
  documents; a layout with an explicit `nameBold: false` stays regular; issued documents keep their frozen layout.

- Documents of closed imported years (ADR-0067, built 2026-12-22, migration 0111, limits in its "As built"): issued invoices of closed years lie in
  a table of their own (`archived_invoice`), tab "Archiv" under "Rechnungen", a notice on the other tabs while searching; filled by the import or
  afterwards by `import_draft.archive_invoices`; receipts have the tabs "Übernommen" and "Alle" and a text search. Never run with the real export;
  not in the handover package, on the contact's page or in the bank matching; the receipt tabs were not looked at by eye or on a phone, no English
  screen was; the sentences were not read by the owner.

- Title of a document (ADR-0068, built 2026-12-22, migration 0112, limits in its "As built"): beside the document, changed at any time, printed
  below the heading at the issue, in the lists and the search, taken from the old system's `header` (the import had never read it). The catch-up
  "Titel nachholen" never ran with the real export; the estimate and archive pages, the import card with titles only, English and dark mode were
  not looked at by eye; the sentences were not read by the owner. In the full e2e run `receipt-files.spec.ts` "the second page is taken over ..."
  failed once (PageDown did not move to page 2) and passed three times alone.

- Money in and out on the overview (ADR-0069, built 2026-12-22, no migration, `overview.money_flow`, limits in its "As built"): posted
  movements of bank and cash only; open invoices and receipts in review stand twice on the page (tiles and the older tables); the tables
  were kept because the owner did not ask to remove them; seen in e2e screenshots with invented bookings (German light, English dark, phone),
  not with real books.
- Review before 2026.12.0-alpha.6 (2026-12-22, two read-only passes over the changes since alpha.5): one fault fixed before the release: the rule
  that books by itself took a payment reference in the text for the number of the document (a reference is often the same every month); it now
  wants the receipt's own number (`documentNumberInText`). Open, read from the code only: who removes the link of an entry the rule booked
  (`bank_transaction.unmatch`) and then reverses the entry leaves a movement without any link, so the next fetch may book the same pair
  again (reversing alone is safe); a title added by "Titel nachholen" to an issued document is printed if that document is reopened and issued
  again.

- No VAT on a document whose recipient owes it (built 2026-12-22, no migration, ADR-0057 "As built (2026-12-22, no VAT on a document whose
  recipient owes it)"): with a reverse-charge or intra-Community code the review page fixes the tax of a line at 0 and shows a sentence in place
  of rate and tax; marking ready, booking and the posting policy refuse such a line with tax (`line_tax_on_recipient_owed`,
  `tax_on_recipient_owed`). The account mapping of the import still accepts such a code for a source rate of 20 % (the receipt stays in review);
  codes for the other rates came on 2026-12-23 (ADR-0070); the deduction named follows the tax profile of
  today; seen in e2e screenshots only (German, light); the sentences were not read by the owner. Three entries booked the wrong way in 2026
  were reversed and booked again on 2026-12-22; years to 2024 were not searched. At a load
  average of 30 to 89 (another session's e2e run) `backup-archive-service.test.ts`, `extraction-openai-job.test.ts` and
  `extraction-settings.test.ts` hit their 5 s limit in full `pnpm check` runs of that day; all passed alone and in the next full run.

- Reason of the agent on an approval (built 2026-12-22, web only, no migration): the card shows `description` of `journal.reverse` and `reason` of
  `invoice.cancel`, `invoice.reopen` and `vat_return.withdraw_external` first, as "Begründung des Agenten" (`agentReason` in
  `features/approvals/model.ts`: a new command with such a field must be added there). All other commands that wait take the reason beside
  their input since 2026-12-25 (next item). The sentences were not read by the owner.

- Checking an agent's booking on the approval card (built 2026-12-25, migration 0120, ADR-0012 "As built (2026-12-25, a reason and an answer for
  approvals)", limits there): the card of `journal.post` and `journal.reverse` shows the bank movement with its whole text, the receipt or invoice with
  its lines, the file on request, and what is missing (`EntryBasis.tsx`); every tool of risk `book` or `irreversible` takes `approvalReason`; declining
  opens a field for a word to the agent, which reads it with `approval.status` (a tool of the MCP server, not a command). A new command with a reason
  field of its own names it in `approvalReasonField` and in `REASON_FIELDS` of `features/approvals/model.ts`. No approval of several at once (the
  owner, 2026-12-25). Never used by a real agent; the cards of an invoice, an archived invoice, a foreign currency and a reversal have no
  test; `receipt.book_owed_tax` shows no receipt; the sentences were not read by the owner. Since the same day the movement folds out behind the
  button "Kontobewegung" (web only) with a link to the bank list.

- A link to a bank movement marks it in the list (built 2026-12-25, web only, no migration, `useArrival.ts`): entered with `tx` and without
  `state`, the page takes the state (and account) of the movement, reads the list on (200 per page, at most 10 pages) and scrolls to the row. The mark
  of the open row had never shown: the router writes `aria-current="page"` over the "true" the style asked for, so style a `Link` by the attribute,
  not its value. A reload while working through the open ones changes the list to the state of the open movement; other filters in the address can
  still hide the row; reading on is tested in a component test only. The panel calls the text "Buchungstext der Bank", search and reasons still
  say "Verwendungszweck". YAXI's `additionalInformation` is not read (camt's `AddtlNtryInf` is, where there is no other text), so a fetched
  movement could lack a text the bank sent there; not checked with real data.

- Explanations behind an "i" (built 2026-12-23, web only, no migration, `ui/FieldHead.tsx`, prop `info` of `Field`, `TextField` and `DateField`):
  on the receipt review the help of a field and the reason of its mark stand behind an "i", the mark at the right edge of the label's row; since the
  same day in the amounts too (`AmountBlock`, so also for bank bookings without a receipt and series templates), with "Wie bisher" for a proposal
  from the supplier history and the reason of the lines' mark behind the "i" of "Beträge". In sight stay errors, warnings, why a switch is blocked,
  hints with a link and the useful life without a source. Every "i" is one more stop for Tab (about four per line, more with a private share or
  an asset); a frozen receipt shows none;
  the booking dialog and other pages stand as before; not tried on a real phone or with a screen reader; the new short sentences were not read
  by the owner.

- Calendar in every date field (built 2026-12-23, web only, no migration, `ui/DatePicker.tsx` inside `ui/DateField.tsx`): days outside `min` and
  `max` are struck through; other limits between fields (an end before its start) are said by the form only after the choice; two dates are chosen
  one after the other, not as a range; one more stop for Tab per field; the panel lies in the browser's top layer (`popover`). A filter change
  keeps the scroll position on every list since then. In Safari the arrows for month and year closed it (found by the owner the same day, fixed:
  Safari does not focus a clicked button; the tests make Chromium do the same, no test runs in WebKit). Seen in e2e screenshots, not on a real
  phone or with a screen reader. Date
  fields that stand level by their lower edge sit 4 px above their neighbours (the empty line for the reading keeps the gap of the field);
  taking it away for all of them put a control of the advance invoice editor under the sticky bar (`advance-final.spec.ts`), so only the
  filter has it.

- Tax owed by the recipient (ADR-0070, built 2026-12-23, migration 0113, limits in its "As built"): acquisition codes per rate and without
  deduction, `receipt.owed_tax_open`, `receipt.book_owed_tax`, the box on the page of a VAT period. Entries booked before are not changed and
  nothing searches for wrong ones (paid in a later period than the invoice, a car, a reduced rate). Left from the audit of that day, not
  ordered: a cent between 065 and the tax of the form (sum of rounded lines); a missing delivery date is replaced by the issue date. The list
  cannot tell a paid but unbooked receipt from an unpaid one; no line on the overview; the box never ran with real books; the sentences were
  not read by the owner or a tax advisor (Q-09).

- Charges the bank names in its text, and what a booking does with the account (built 2026-12-23, no migration, ADR-0020 "As built
  (2026-12-23)", limits there): "SPESEN: 2,30" plus the document is an equal amount, one entry books both (`charges` of
  `bank_transaction.match`); "Beleg buchen" and the entry page name account, movement and the bank's text, and the dialog warns when a rest stays
  open or no movement is linked. The list of words is MARIE's own; nothing searches for
  entries booked without their movement; the sentences were not read by the owner.

- The amount of a foreign-currency receipt in the bank's text (built 2026-12-23, no migration, ADR-0020 "As built (2026-12-23): the amount of a
  foreign-currency receipt in the text of the bank", limits there): "50,00 USD" in the text of a movement counts like an equal amount for a
  receipt over 50,00 USD (reason `foreign_amount_in_remittance`, with the bank's rate when it explains the debit), so it is proposed, chosen
  beforehand and can be very likely; booked with the named charges, never by the rule. "138,00 US" (two letters) is a country and a Euro amount.
  The format is that of one bank; no currency sign, no space as thousands separator; never run with a real statement; the sentences were not
  read by the owner.

- A tax code from the VAT category of an e-invoice (built 2026-12-23, no migration, ADR-0029 "As built (2026-12-23, a tax code from the VAT
  category of the file)", limits there): `receipt.line_proposals` gives a line without tax of an expense e-invoice from a supplier with a foreign
  VAT id the reverse-charge code (`AE`) or an acquisition code (`K`), `taxCodeSource: 'document'`, also for receipts captured before. Other
  categories give none; the rate is assumed; proposed on the review page only (an agent applies it with `receipt.update`); the sibling switch on
  a later category change has no test; never tried with a real file, not seen in a browser; the sentences were not read by the owner. `receipt.get`
  and `receipt.list` failed in the Claude desktop app for a receipt on the VM with "must NOT have additional properties" (2026-12-23): probably the
  tool list of before the last `ship.sh`, not looked into further.

- The asset register of the old system and lists kept in the export (built 2026-12-23, migration 0114, ADR-0028 "As built (2026-12-23, the
  asset register of the old system)", docs/spikes/0035 "More lists of the old system"): `Asset` and `AssetPos` prefill "Anlage übernehmen"
  through `asset_candidate_detail`; `VatReport`, `Reminder`, `Letter`, `Discounts`, `Email`, `TextTemplate`, `Project`, `PartUnity` and
  `OrderLog` are fetched and named in the dry-run report, not imported (the owner, 2026-12-23: fetch them so that others have the data and
  can build the features). Never run with a real export; the shape of the first three lists is unknown (empty in the owner's account); the
  remaining value of the old system is a proposal; an export fetched before has none of it; the dialog and the card were not seen in a
  browser; the sentences were not read by the owner. Unread fields found by the same probe (buyer reference and second name of a contact,
  debitor numbers, internal notes, tags) are listed in the spike notes and not built.

- The bank connection behind a button (built 2026-12-23, web only, no migration): on the page "Bank" the block "Verbindung zur Bank" is closed
  and the button of that name in the page header opens and closes it; it is open by itself when the connection needs the person
  (`needs_person`, consent soon or over, fetch paused) and stays open from then on until the person closes it or changes the account. A block
  the person closed stays closed, also when a fetch that still runs then fails with "needs person"; a last fetch that failed for another
  reason (the bank's daily limit) does not open it; the choice is not remembered over a reload. `.stack[hidden]` hides in `base.css` now
  (the `display` of `.stack` had won over `hidden`). Not seen by eye or with a screen reader. Since the same day "Jetzt abrufen" stands in the
  page header before that button (`useBankFetch`, a plain button) and its result on the page above the block, also while the block is
  closed; the result is dropped on a change of the account and stays when the fetch itself takes the button away (the connection then
  needs the person). On a phone the header has four buttons one below the other; seen in a subagent's screenshots (German, light, desktop
  and 360 px), not in dark mode, in English or by the owner.

- Contact persons and the address for e-invoices (ADR-0071 slice 1, built 2026-12-23, migration 0115, limits in its "As built"): entries of a
  contact (`contact_person.*`), `eInvoiceAddress` with a scheme and `buyerReference` on the contact, the section "Ansprechpersonen" and the group
  "E-Rechnung" on the contact page. Slice 2 (the same day, migration 0116, its own "As built"): a draft names `contactPersonId` and, for
  invoices, `buyerReference`; frozen at the issue with the buyer's electronic address; printed as "z. Hd." and "Ihre Referenz" (two layout
  switches); BT-49, BT-10, BG-9 and BG-6 in the XML; two advisory warnings for business customers in Germany; `contact_person.delete` refused
  for a person a document names. Slice 3 (the same day, no migration, its own "As built"): `document.send.defaults` proposes `to` and `cc`
  from the address for e-invoices, the marked persons and the document's person and returns `choices`; the send dialog offers them. A person
  archived or without an address is never proposed, also not with the address frozen at the issue. Slice 4 (the same day, migration 0117,
  its own "As built"): the import turns a person below an organization into its contact person (not when an invoice, estimate or archived
  invoice names it), further addresses into entries, the invoice address into `eInvoiceAddress`; catch-up "Ansprechpersonen nachholen"
  (`import_draft.contact_persons`, `import_draft.add_contact_persons`). The key table of communication ways and `buyerReference` are known
  from the public API description only: never run with a real export, and an export fetched before may lack the key table. Open: point 4
  of "For the owner" in the ADR (points 2 and 3 were built as proposed, without the owner's answer). BT-49 is now written for every new invoice whose contact has an e-mail address; no e2e
  of an estimate with a person; the reader was not tried with the new blocks; `contact.update` without the new fields clears them; only `EM` addresses are checked; the BMF letters were read from
  mirrors and BT-49 as mandatory in XRechnung was not found in the rule files; seen in e2e screenshots (German, light), the sentences were not
  read by the owner.

- The questions of an upload come with the upload (built 2026-12-23, web only, no migration, `DropZones.tsx`): the page "Belege" shows neither
  the choice expense/income nor the hint field at rest; a drag of files shows two areas that fill the window (expense about two thirds, income
  one third) and the area of the drop is the direction; the header has "Beleg hochladen" and "Einnahme hochladen"; the hint is asked per file
  after the upload only (the existing question, so only where a model would read the receipt). Gone: one hint for all files of an upload, and
  any hint at the upload without a model (the rules read at once; "Noch einmal lesen lassen" takes one). A drop on the wrong area uploads with
  the wrong direction (the mark "Einnahme" in the upload list shows it); a drop before the areas are drawn counts as an expense; a click on the
  areas closes them. The message "Hinweis nicht übernommen, der Beleg war schon da" of `UploadPanel` can no longer occur and was left in the
  code. A real drag from the desktop was tried in no browser (dispatched events in tests only); the areas one above the other in a narrow
  window were not seen; the sentences, also of the handbook, were not read by the owner.

- "Beleg buchen" after a discarded draft (2026-12-23, web only): the e2e test "case 9" of `bank-settle.spec.ts` failed in every run since it
  was written (not seen because the full e2e run had not been repeated after it). After "Entwurf verwerfen" the form showed the answer about
  the movements from before the draft, with the bank account chosen, and the movement took the choice over once the new answer arrived; the
  test "chose" the account that was chosen already, which is no choice. An answer older than the form's last opening now counts as loading
  (`useBookPaymentData`), and the test waits for the movement and chooses the account by its own option. Unchanged on purpose: while the
  movements load, the accounts are shown and can be chosen (a choice made then stays), so an account shown as chosen and not touched still
  gives way to a movement that arrives; the button that makes the draft is off meanwhile.

- App for macOS (ADR-0072 slice 1, built 2026-12-26, `macos/`, limits in its "As built (slice 1)" and in `macos/README.md`): "MARIE.app" replaces
  "MARIE Helper" (menu bar panel and commands as before, server control as a switch) and shows the web app in windows with the tabs of macOS,
  one store per installation. Tried by script against a real server with invented data, never used by a person; the list of checks by hand is in
  `macos/README.md`. The accessibility identifier of the menu bar symbol stays "MARIE Helper" on purpose (Thaw sorts by it). The CI job
  `macos-app` (runner `xcode-27`) never ran. Nothing tells the sessions of the app from those of Safari. Tests, pictures and test copies must
  not touch the owner's running app: another bundle id (`io.github.makerwolf.marie.check`), a temporary folder. The probe of slice 0 stays on
  the branch `spike/desktop-app`, not merged. Next: slice 2 (signing, updates), only on the owner's word. The sentences were not read by the owner.

- Alignment of a footer column (built 2026-12-23, no migration, ADR-0050 "As built (2026-12-23, alignment of a footer column)"):
  `footer.columnAlign` of a layout, left, centred or right per column, a select "Ausrichtung" in the section "Fußzeile"; absent means as
  before (left in its place, the anchor side in a free frame), a chosen value wins in a free frame too. A right column set to the right that
  reaches down to the page number moves the number below it; a right-aligned column in a free frame or a wide centred one can still meet
  it. The footer text below the columns stays left; an older MARIE refuses a layout file with the field; issued documents keep their
  footer. Not seen by eye, on a phone, in dark mode or in English; no e2e; the sentences were not read by the owner.

- The information block at the top or the bottom (built 2026-12-23, no migration, ADR-0050 "As built (2026-12-23, the information block at the
  top or the bottom)"): `infoBlock.verticalAlign` (`top`, `bottom`; absent: top), a select "Vertikale Ausrichtung" in the editor. In a free
  frame the facts end at the lower edge (each column), and a block that does not fit grows upwards, not above the page and not into the address
  field. In its place it ends at the lower edge of the envelope window, which often changes nothing (about 39 mm of room; the editor says so).
  The alignment never moves the title and the table (fixed the same day, found by the owner): a frame that reaches below the title has its
  facts end 4 points above the title, and a nearly full frame moves them by less than its empty room.
  A block growing upwards can meet the logo or the contact block (the layout check looks at the frame only); an older MARIE refuses a layout
  file with the field; issued documents do not change. Not seen by eye, the frame handles not in a browser; no e2e; the sentences were not
  read by the owner.

- Sorting the bank list (built 2026-12-23, no migration, `sort` of `bank_transaction.list`: date, name, amount; web: `bankSort.ts`, the shared
  `lib/listSort.ts` and `ui/SortButton.tsx`, used by the receipt list too): amounts signed, so the largest debit stands last; the name is the
  counterparty, else its IBAN; no button for the state (the filter "Stand" does that); three more stops for Tab above the rows. On a list wider
  than 64rem a row with a proposal beside it is narrower, so its amount does not stand under "Betrag". The proposals above the list and
  "Alle ansehen und buchen" keep their own order. Seen in e2e screenshots with three invented movements; the handbook sentences were not read by
  the owner.

- Sorting invoices, estimates, journal and contacts (built 2026-12-23, no migration, `sort` and `order` of `invoice.list`, `estimate.list`,
  `archived_invoice.list`, `journal.list`, `contact.list`; `packages/core/src/list-sort.ts` and its twin `packages/db/src/list-sort.ts`; web:
  `ui/SortHeader.tsx`, `<list>Sort.ts`): the buttons are the column headers (the journal on a phone has a line above the rows); document numbers
  by their value (RE-2026-9 before RE-2026-10); a missing value last both ways, except the default order by payment date (unpaid first, as
  before). The order of contacts by name is folded now (accents, case) and no longer that of the database's collation. Amounts without
  conversion; a journal entry in several currencies counts with its largest debit total; no button for the state and the roles. The number,
  open amount and payment date are computed per row without an index; not measured with many documents. On a phone the tables of invoices,
  estimates and contacts scroll sideways, so the right columns' buttons are reached by scrolling. PostgreSQL's `unaccent` folds some letters (ø, æ)
  that the in-memory stores do not. Items, series and inquiries have no sort buttons.
  Seen in e2e screenshots with invented data; the
  handbook sentences were not read by the owner.

- Review before 2026.12.0-alpha.7 (2026-12-23, two read-only passes over the changes since alpha.6; nothing held the release back). Open, read from
  the code only: an invoice issued before this release, reopened and issued again without a change, is no longer refused with `nothing_changed`
  (the new fields `invoiceContactName` and `electronicAddress` are missing in the old snapshots), so a revision with the same content is made;
  `invoice.draft.update` with another `contactId` and no `buyerReference` keeps the reference of the customer before (the web editor replaces it).
  Before the push the commits since alpha.6 were rewritten with invented data in place of a real purchase in tests and documents: branches and
  worktrees made before that evening hold the old commits. Never merge them into `main` and never push them; the old state is the local branch
  `backup/main-before-rewrite-2026-12-23`. Tests and documents take invented names, amounts and bank texts, also when a real case led to them.
  In one of three full e2e runs of that evening `invoices.spec.ts` "a draft: several rates and a discount" lacked the amount of line 2 in the total
  after the save, as on 2026-12-17 and in `estimates.spec.ts` on 2026-12-19: a fault of both editors, fixed the same day (next item).

- Typed input in the draft editors (fixed 2026-12-23, web only, no migration, `useDraftEditor.ts` and `lib/useFocusAfterRender.ts`; tests in
  `lostInput.test.tsx`): two faults of the invoice and the estimate editor. After "Position hinzufügen" (and moving or duplicating a line) the focus
  went to the name of the line by `setTimeout(…, 0)`, which Chromium runs only after painting: in a measurement it came after the next fields were
  filled in most rounds, and what was typed at that moment landed in the name ("Reisekosten3", quantity 1; seen in 2 of 350 lines under load). This
  explains the three failed e2e runs, which left no picture or trace to prove it. The other fault: a save that started between a change and its
  rendering sent the old text and called the new one saved (shown in a component test for the line description only, never seen in a browser). That the
  answer of a save overwrites later input did not hold. After duplicating a line the focus is on the copy's name now, not on the "…" button. Never
  move the focus with a timer after an event; timers of that kind are left in `PaymentDifference.tsx`, `SplitDialog.tsx`, `CloseYear.tsx` and
  `SettleEditor.tsx` (each moves the focus once when something opens or closes; not looked into).
  In the first of two full e2e runs after the fix `bank-settle.spec.ts` "case 8" failed its phone accessibility check (`target-size` of the primary
  button, load average above 20); it passed with the file alone and in the second run: not looked into.

- A counter wider than its pattern (fixed 2026-12-23, migration 0118): the SQL function `number_format` cut the counter to N digits of `{seq:N}`
  (`lpad`), while the preview named the whole number. Issuing failed with `number_conflict`, or gave out the cut number silently where it was free:
  likely after an import, whose takeover proposes `{seq:1}` when the old next number has one digit and no older number fits. Nothing searches for
  documents issued with a cut number (they keep it); this counts them, read only: `SELECT count(*) FROM document WHERE sequence_value IS NOT NULL AND
  position(sequence_value::text IN number) = 0`. The length limit of a number (40 characters in Austria) is checked for a counter that fills its
  width only. An old series whose numbers went past their width has the wider one as its format in the import, so a series set by hand with the
  narrower width is reported as `open_invoice_sequence_format_differs` and not moved (read from the code, no test).

- Quick actions on an open bank movement (built 2026-12-24, web only, no migration, ADR-0020 "As built (2026-12-24)", limits there):
  "Als Privatentnahme buchen" / "Als Privateinlage buchen" books and posts with one click under the header of the panel, three more buttons open
  "Ohne Beleg buchen" with their kind; value date, IBAN and references stand behind "Alle Angaben"; part payment, search for an entry, settlement,
  customer credit and "Ignorieren" behind "Weitere Möglichkeiten" (open by itself with a settlement proposal). The private button takes no
  booking text; the buttons wrap to three rows on a phone; a test that needs a folded block opens the group first (`bank-more`, `tx-all-data`);
  seen in three e2e screenshots (German, light); the sentences were not read by the owner.

- The next receipt after a booking (built 2026-12-24, web only, no migration, ADR-0020 "The next receipt (2026-12-24)", `useNextReceipt.ts`):
  receipts that are ready count too, after review and inbox; the place in the row is the one of the opening; without another receipt the done
  step leads to the list ("Zu den Belegen"). The order is oldest first, not that of the list the person came from (its sort and filters
  are not known to the page); a ready receipt that waits for its payment is offered too; at most 200 receipts per state are read.

- The page "Bank" over the whole width (built 2026-12-24, web only, no migration): `data-full-width` around the page in `router.tsx`, so every state
  of it has the same width; the text of the bank wraps in the list (`.txText`), in a list narrower than 44rem it stays one line (the open movement
  shows it whole). The owner had seen the list wide and then narrow: no page kept a wrong width in some 180 random page changes in Chromium and
  WebKit, and the bank page never had the full width before; what changes the list is opening a movement (1088 to 488 px), so that is the likely
  cause, not a proven one. The other lists keep 72rem (the owner, 2026-12-24: only the bank page). Seen in screenshots with invented movements (German, light, 1280 to 2560 px, phone), not
  with proposals beside the rows on a wide window.

- The very likely matches shown whole (built 2026-12-24, no migration, ADR-0020 "As built (2026-12-24): the very likely matches shown whole", limits
  there): the block above the bank list shows the first three matches with the bank's text, a link to the document and "Zuordnen und buchen" (posts
  at once); the dialog has a card per match with the whole movement, the receipt and its lines, every reason, the file on request and links in a
  new tab (`StrongBulk.tsx`, `StrongCard.tsx`). `bank_transaction.strong_proposals` gives the movement's text, IBAN, value date and references. A match
  whose movement is also in view in the list shows twice, each with its button; invoice lines are not shown; a collective payment and an entry were
  seen in component tests only; seen in e2e screenshots, not on a real phone; the sentences were not read by the owner.

- A "Gutschrift" on an income receipt is recognised (built 2026-12-24, no migration, ADR-0045 "As built (2026-12-24, a "Gutschrift" is
  recognised)", limits there, `text-rules-11`, `joint-4`): the kind "Gutschrift statt Rechnung" is proposed, quietly for a title
  ("Honorargutschrift" too, letter-spaced too, or "§ 11 (7) UStG"; `text-rules-12`), with "Bitte prüfen" for a mention in the text. The note about § 11 UStG stands behind the "i" of "Art des Belegs" (a frozen receipt shows none).
  Nothing checks for an own invoice over the same supply; never tried
  with a real document or model; not seen by eye; the sentences were not read by the owner.

- Upload address for agents (ADR-0073 slice 1, built 2026-12-25, migration 0119, limits in its "As built"): `receipt.request_upload` gives a key for
  15 minutes and one address per file, `PUT /api/agent-uploads/<n>` runs `receipt.capture` or `receipt.attach_file` as the agent. Never tried with a
  real agent, through Caddy or Tailscale, or in PowerShell; not for bank statements and not for downloads (slices 2 and 3, both still Base64 through
  the model); the chat of the desktop app has no way in; the handbook sentences were not read by the owner.

- Drafts of an agent under "Freigaben" and the receipt tab "Entwurf" (ADR-0074, built 2026-12-26, migration 0121, limits in its "As built"): every
  open draft entry an agent made is a card (`packages/server/src/agent-drafts.ts`), asked for or not; declining discards it (`onDecline` of
  `journal.post`), a person's `journal.post` or `journal.draft.discard` closes the request that waits (`closesRequest`). Drafts of invoices and
  estimates are not shown there. The backfill saw invented rows only; never used by a real agent; the sentences were not read by the owner.

- One totals area on the receipt review (built 2026-12-26, no migration, ADR-0057 "As built (2026-12-26, one totals area)", limits there):
  `ReceiptTotals.tsx` instead of "Summen", "Laut Dokument" and "Gedruckte Summe weicht ab"; the totals a run read survive a change of the lines
  (`document` of the review form), so who corrects a misread amount in the line presses "Falsch gelesen" too. A proposal of the tax code or a
  notice for an EU supplier that charges VAT was offered and not ordered. Q-84 is new. The sentences were not read by the owner.

- Notes on bookings, receipts, invoices, estimates and bank movements (ADR-0075, built 2026-12-26, migrations 0122 and 0123, limits in its two "As built"):
  `<area>.set_note` with a required `expectedVersion`; the text never reaches the audit log. A command whose answer is written into the cache of a `get` goes
  through `keepNote` (`features/notes/noteCache.ts`), or the note is lost on the page; `Doc` of an invoice has no note, `NotedDoc` (from `invoice.get`) has.
  The note stands above "Rückfragen", the sign beside the title (`NoteJump.tsx`) leads to it: a new page with a note does the same. Assets have
  none; the invoice made from an estimate does not show the estimate's note. The journal has a text search since then. The conflict of two writers and read-only roles were seen in component tests only; not on a real phone; the
  sentences were not read by the owner. Note and inquiries are boxes (`ui/RecordBlock.tsx`) since the same day: what else people add beside a record takes it.

- The focus ring stands 5 px outside a control, and every ancestor with an `overflow` other than `visible` cuts it (2026-12-26, web only): give such a
  container padding (`--ring` in `Review.module.css`) or the control `outline-offset: -3px`. `record-notes.spec.ts` checks the receipt form only; the
  other places were found by measuring every captured page once, and their rings inside were not looked at one by one.
  In a full e2e run of that day next to a waiting unit run `year-close.spec.ts` did not find the link "Jahr 2026 abschließen" on the overview within 90 s, and
  `appearance.test.tsx` read the accent colour before it was applied; both passed alone and in the next full runs: not looked into.

- Transfers between own bank accounts (ADR-0076, built 2026-12-26, migration 0124): an open movement whose counterparty IBAN is another own bank account's
  is linked to the entry or movement of the other side, else booked against that account; the switch `autoBookTransfers` is off at first. Never run with a
  real fetch or statement; the bank gives the IBAN for a part of the movements only, one without it gets a proposal only when an entry waits for it; interest
  and the tax withheld on a savings account without statements are booked nowhere (their tax treatment is not looked into); a rule-booked transfer that is
  unlinked without a reversal is linked again at the next run; 7 and 30 days are constants; the panel names all reasons for "bitte prüfen", not the one that
  holds; the quick buttons of the panel appear only once the suggestions have answered; dark mode, English and the result line of the button were not seen
  by eye; the sentences were not read by the owner.

- Bank fetch through Erste Connect (ADR-0077, built 2026-12-26, migration 0125, limits in its "As built", facts in docs/spikes/0047): a second provider
  beside YAXI, for business accounts at Erste Bank and Sparkassen. Tried with the sandbox on 2026-12-26 (probe and commands: credentials,
  an account the new wallet already held, two fetches, balance), never with a real account or production; the bank's login page was not walked through. The
  sandbox gives no `entryReference`, so entries are recognised by their content; its `additionalInformation` is not shown. Whether a savings account is
  delivered is not stated anywhere (P5). `pnpm erste:probe` prints structure only, sandbox only. The new-tab way was not tried in a real browser; the sentences were not
  read by the owner. The adapter of an organization must stay the same object between `start` and `continue` (`ersteConnectionFactory`).
  In the first full `pnpm test:db` of that day `receipt-files.db.test.ts` "lets one of two concurrent merges of the same source win" hit its 5 s limit and the
  clean-up its 10 s; PostgreSQL logged no deadlock, ten runs alone and the next full run passed: cause not found (receipt code, not changed here).


- CSV statements of George (built 2026-12-26, no migration, `csv.ts`): the columns of the George export are suggested rightly, and a file whose
  column of the own IBAN ("Eigene IBAN", "IBAN Auftragskonto", "Own ...") names another or a second account is refused with `iban_mismatch`, at the
  upload already. Tried by script with one real George export (parser only, UTF-16, not through the page); the header words of other banks are MARIE's
  own list; a file without such a column, with masked numbers, or a mapping whose last row before the data is not the header is not checked; a mapping
  saved before wins over the new suggestion; a CSV states no balance, so nothing checks its sum; the handbook sentences were not read by the owner.

## Waiting for the owner

- CSV of George (2026-12-26): restart the server (no migration, no `pnpm web:build`); the VM: `deploy/proxmox/ship.sh root@<vm>`. On "Bank" upload the CSV of one account: the columns should stand rightly without a change ("Partner IBAN" as "IBAN der Gegenpartei"). Then try the same file on another account: it should be refused.

- Erste Connect (ADR-0077, 2026-12-26): the sandbox works (its credentials lie in `private/erste-connect-sandbox/`). Whether
  an account other than the business account is delivered shows the first test in production (P5). Next in the portal: the check for the production environment (a description of the
  purpose, approved by the bank), the contract, the free WAC certificate ("Administration Center, Certificates, Generate a certificate"; needs 2FA; the private key is shown once),
  then the credentials of the tab "Production". Then `pnpm db:migrate` (migration 0125), `pnpm web:build`, restart the server; the VM: `deploy/proxmox/ship.sh root@<vm>`. An account that is connected
  through YAXI: end that connection first. Read the sentences on "Bankabruf".

- Transfers between own accounts (ADR-0076, 2026-12-26): `pnpm db:migrate` (migration 0124), `pnpm web:build`, restart the server; the VM:
  `deploy/proxmox/ship.sh root@<vm>`. Under "Einstellungen, Bankkonten" add a second own account with its IBAN, its start date and its opening balance.
  On "Bank" the open transfers of the first one should say "Umbuchung auf …": book one from the panel, then the rest above the list, then switch on
  "Umbuchungen zwischen eigenen Konten automatisch buchen". Say whether interest on an account without statements should be bookable there without a statement.

- Boxes for note and inquiries, focus ring (2026-12-26): `pnpm web:build`, restart the server (no migration); the VM: `deploy/proxmox/ship.sh root@<vm>`.
  Open a receipt with a note, scroll down, then click into the fields on the left. Say whether the two boxes are told apart well enough.

- Notes (ADR-0075, 2026-12-26): `pnpm db:migrate` (migrations 0122 and 0123), `pnpm web:build`, restart the server; the VM:
  `deploy/proxmox/ship.sh root@<vm>`. Write a note on an invoice and on its draft, look at the sign beside the title (point at it, press it) on a receipt, an
  invoice, a booking and a bank movement, on the phone too. Do the same on an estimate. Say whether the place fits now, whether the note of a movement should show on the booking
  as well, and whether an invoice should show the note of the estimate it was made from.

- Totals of a receipt (2026-12-26): `pnpm web:build`, restart the server (no migration); the VM: `deploy/proxmox/ship.sh root@<vm>`. Open the
  receipt whose VAT you do not deduct: three rows should stand under the lines ("Vorsteuer, die Sie abziehen 0,00"), without a warning.
  Change the amount of a line on another receipt and try both buttons, then leave without saving. Q-84 goes to the tax advisor.

- Drafts of an agent (ADR-0074, 2026-12-26): `pnpm db:migrate` (migration 0121), `pnpm web:build`, restart the server; the VM:
  `deploy/proxmox/ship.sh root@<vm>`. The drafts the agent left should stand under "Freigaben" and, with a receipt, in the tab "Entwurf" of
  "Belege". Decline one with a word and ask the agent what became of it (`approval.status`). Say if a draft is missing under "Freigaben".

- Bank movement on an approval (2026-12-25): `pnpm web:build`, restart the server (no migration); the VM: `deploy/proxmox/ship.sh root@<vm>`. On
  "Freigaben" press "Kontobewegung", then "In der Bankliste öffnen": the row should be marked on the left and the text of the bank stand first on
  the right. If the panel says that no text is stored while the bank's own app shows one, say so.

- Approvals (2026-12-25): `pnpm db:migrate` (migration 0120), `pnpm web:build`, restart the server; the VM:
  `deploy/proxmox/ship.sh root@<vm>`. Open "Freigaben": the bookings that wait already show movement, receipt and what is missing, but no reason.
  Connect the agent again so that it knows the new fields, decline one booking with a word and ask the agent what became of it. Say whether
  other approvals (issuing an invoice, sending a mail) need more on their card.

- Upload by an agent (ADR-0073, 2026-12-25): `pnpm db:migrate` (migration 0119), `pnpm web:build`, restart the server; the VM:
  `deploy/proxmox/ship.sh root@<vm>`. In Claude Code connect MARIE (`/mcp`) and say "Lade <Datei> als Ausgabe in MARIE hoch", then a folder with several
  files. Say whether the agent took the upload address by itself or tried `receipt.capture`, and read "Belege hochladen lassen" in the handbook.

- "Gutschrift" as income (2026-12-24): `pnpm web:build`, restart the server (no migration); the VM: `deploy/proxmox/ship.sh root@<vm>`. Open an income receipt that is a credit note of the customer and use "Noch einmal lesen lassen": "Art des Belegs" should be "Gutschrift statt Rechnung".

- The very likely matches (2026-12-24): `pnpm web:build`, restart the server (no migration); the VM: `deploy/proxmox/ship.sh root@<vm>`. On "Bank"
  open "Beleg ansehen" in the block above the list, then "Ansehen und buchen" and "Beleg hier anzeigen". Say whether three matches in the block are
  right, and whether the match in the list row is still needed beside it.

- The bank list over the whole width (2026-12-24): `pnpm web:build`, restart the server (no migration); the VM:
  `deploy/proxmox/ship.sh root@<vm>`. Look at "Bank" with a wide window, then open a movement (the list gives way to it). If the page still jumps to
  narrow without that, say what you did just before.

- The next receipt after a booking (2026-12-24): `pnpm web:build`, restart the server (no migration); the VM:
  `deploy/proxmox/ship.sh root@<vm>`. Book a receipt from the tab "Bereit": the preview should offer "Buchen und weiter", and after "Nur buchen"
  the window "Gebucht" should offer "Nächster Beleg". Say whether the next one should follow the order of the list (newest first) instead, and whether
  receipts that still wait for their payment are in the way.

- Quick actions on a bank movement (2026-12-24): `pnpm web:build`, restart the server (no migration); the VM: `deploy/proxmox/ship.sh root@<vm>`.
  On "Bank" open an open movement: press "Als Privatentnahme buchen" on a private debit (it is booked at once; reverse it in the journal if it
  was a test), try "Umbuchung", "Finanzamt" and "Ohne Beleg (Kategorie)", open "Alle Angaben" and "Weitere Möglichkeiten", on the phone too. Say
  whether the panel is still too long (then the page is rebuilt around one question, the second proposal) and whether a button is missing or
  one too many.

- Sorting the bank list (2026-12-23): `pnpm web:build`, restart the server (no migration); the VM: `deploy/proxmox/ship.sh root@<vm>`. On
  "Bank" click "Datum", "Name" and "Betrag" above the rows, each twice, also with a movement open. Say whether "Betrag" should rather ignore the
  sign (largest movement first, whether in or out). The same steps bring the sorting of invoices (with "Archiv"), estimates, journal and
  contacts: click the column headers there, change the tab (the sort must stay), and look at the journal on the phone.

- Information block at the bottom (2026-12-23): `pnpm web:build`, restart the server (no migration); the VM:
  `deploy/proxmox/ship.sh root@<vm>`. In a layout with the "Belegdaten" at a free position choose "Vertikale Ausrichtung: Unten", look at the
  preview with few and with many facts (customer VAT id, reference) and at the title below; then the same without a free position and read
  the hint. Say whether the block in its place should grow above its start too.

- Alignment in the footer (2026-12-23): `pnpm web:build`, restart the server (no migration); the VM: `deploy/proxmox/ship.sh root@<vm>`.
  Under "Einstellungen, Layouts", section "Fußzeile", set "Ausrichtung" per column (left, centred, right), look at the preview with
  "PDF-Vorschau" on and off and at the page number beside a right-aligned right column, then "Übernehmen".

- App for macOS (ADR-0072 slice 1, 2026-12-26): quit "MARIE Helper", then `cd macos && ./build-app.sh`, move `macos/build/MARIE.app` to
  `/Applications`, open it, and delete the old app. Go through "Checks by hand" in `macos/README.md`: above all the sign-in with the
  shortcut of 1Password, a draft with unsaved input and ⌘Q, dragging a receipt from the Finder, a PDF download, printing, the bank and
  back, the same tabs after a restart, one command in "Server". Work a day in it instead of the browser and say what is missing.

- Upload on the page "Belege" (2026-12-23): `pnpm web:build`, restart the server (no migration); the VM: `deploy/proxmox/ship.sh root@<vm>`.
  Drag a PDF onto "Belege" and drop it on each of the two areas once, in Safari too; press "Einnahme hochladen"; with the model on answer
  "Wofür ist dieser Beleg?" after the upload. Say whether the income area is too large or too small and whether a hint for several files at
  once is missed.

- Contact persons (ADR-0071, 2026-12-23): `pnpm db:migrate` (migrations 0115 to 0117), `pnpm web:build`, restart the server; the VM:
  `deploy/proxmox/ship.sh root@<vm>`. Open a company under "Kontakte", add a person and a department under "Ansprechpersonen", fill "Adresse für
  E-Rechnungen" and "Referenz des Kunden", and search the list for the person's name. Read the sentences. Decide points 2 to 4 of "For the
  owner" in the ADR (who receives an invoice by default, "z. Hd." and "Ihre Referenz" printed by default, XRechnung as a format). Slice 2:
  enter "Ansprechperson für Rechnungen" under "Meine Firma" (an approval for an agent, a plain save for you), choose a person and a reference
  on an invoice draft and on an estimate draft, look at the preview and at the two switches of the layout, issue a test invoice on the local
  server and open its XML; a draft for a German business customer without the address or the reference should show the two notes. Slice 3:
  open "Senden" on an issued invoice and on an estimate of a contact with an address for e-invoices and persons, read the sentence under
  the recipients and add an address with the buttons; say whether the invoice should rather go to the person first. Slice 4 (migration
  0117): under "Einstellungen, Import aus dem alten System", step "Import starten", press "Ansprechpersonen nachholen" (fetch the export
  again before, so that it holds the kinds of the addresses); look at a company that had persons in sevdesk, at the labels of the further
  addresses and at the list of persons that are still contacts of their own, and archive those you do not need. Say what the labels read
  and whether an address for e-invoices was recognised.

- The bank connection behind a button (2026-12-23): `pnpm web:build`, restart the server (no migration); the VM:
  `deploy/proxmox/ship.sh root@<vm>`. On "Bank" press "Verbindung zur Bank" twice and "Jetzt abrufen" beside it (the result should stand
  below the buttons with the block closed), and look at the four buttons on the phone.

- Asset register of sevdesk (2026-12-23): `pnpm db:migrate` (migration 0114), `pnpm web:build`, restart the server; the VM:
  `deploy/proxmox/ship.sh root@<vm>`. Fetch the export again (the old one has no assets), choose it, and press "Anlagenangaben nachholen" under
  "Import starten". Then open a proposal under "Anlagen": the form should be filled; compare the remaining values with the last E 1a. Read the
  sentences. Say which of the lists that are kept only (docs/spikes/0035) should be imported next.

- Tax code of an e-invoice (2026-12-23): `pnpm web:build`, restart the server (no migration); the VM: `deploy/proxmox/ship.sh root@<vm>`. Open the
  sevdesk invoice in review: "Reverse Charge – Auslandsleistung" should stand in the tax code with "Bitte prüfen"; read the sentence behind the
  "i". Connect the MARIE connector of the Claude app again and say whether `receipt.get` then answers.

- A foreign-currency receipt and its card payment (2026-12-23): `pnpm web:build`, restart the server (no migration); the VM:
  `deploy/proxmox/ship.sh root@<vm>`. Open a receipt in US dollars whose card debit is on the account ("... USD ... SPESEN: ... KURS: ..."): the card
  "Zahlung" should name the movement with the amount in dollars and the bank's rate, and the preview the charges. Read the sentences.

- Charges in the bank's text (2026-12-23): done by the owner the same day (the receipt from abroad is booked on its debit with the charges).
  Left: read the sentences, and say whether MARIE should list the entries on a bank account that are linked to no movement.

- Calendar in the date fields (2026-12-23): `pnpm web:build`, restart the server (no migration); the VM: `deploy/proxmox/ship.sh root@<vm>`.
  On "Bank" choose "Benutzerdefiniert" and pick both days with the calendar; try it on a receipt, an invoice draft and in "Beleg buchen", on the
  phone too, and in Safari.

- Tax owed by the recipient (ADR-0070, 2026-12-23): `pnpm db:migrate` (migration 0113), `pnpm web:build`, restart the server; the VM:
  `deploy/proxmox/ship.sh root@<vm>`. Open the last periods under "Umsatzsteuer": the box "Noch nicht bezahlt, Steuer aber schon fällig" names
  unpaid purchases from abroad. On a receipt look at the new codes and choose "Kfz-Kosten" with an acquisition. Read the sentences. Look at
  earlier acquisitions (car, reduced rate, paid in a later month than the invoice): wrong ones are to be reversed and booked again, in a
  submitted period through a correction. Q-09 goes to the tax advisor.

- Explanations behind an "i" (2026-12-23): `pnpm web:build`, restart the server (no migration); the VM: `deploy/proxmox/ship.sh root@<vm>`. Open a
  receipt with "Bitte prüfen", press the "i" with the mouse and on the phone. Look at the amounts too: a category from earlier receipts says "Wie bisher".

- No VAT with reverse charge and intra-Community acquisition (2026-12-22): `pnpm web:build`, restart the server (no migration); the VM:
  `deploy/proxmox/ship.sh root@<vm>`. On a receipt in review choose "Innergemeinschaftlicher Erwerb": rate and tax give way to a sentence and
  the amount stays. Read the sentences.

- Reason of the agent (2026-12-22): `pnpm web:build`, restart the server (no migration); the VM: `deploy/proxmox/ship.sh root@<vm>`. Let an agent
  propose a reversal and look at "Freigaben": its text should stand at the top of the card. Say whether every waiting action should carry a reason.

- Hints as buttons (2026-12-22): `pnpm web:build`, restart the server (no migration); the VM: `deploy/proxmox/ship.sh root@<vm>`. Upload a
  receipt, press one of the buttons beside "Gleich lesen als:" (the reading starts at once); upload another and leave the field empty.

- Money in and out (ADR-0069, 2026-12-22): `pnpm web:build`, restart the server (no migration); the VM: `deploy/proxmox/ship.sh root@<vm>`.
  On "Übersicht" choose a year with bookings, click a month, a day, "Ganzes Jahr", switch "Ohne Privates" and the account. Compare one
  month with the bank statement. Read the sentences. Say whether the older table "Offene Rechnungen" can go.

- Titles of invoices (ADR-0068, 2026-12-22): `pnpm db:migrate` (migration 0112), `pnpm web:build`, restart the server; the VM:
  `deploy/proxmox/ship.sh root@<vm>`. Under "Einstellungen, Import aus dem alten System", step "Import starten", press "Titel nachholen" (or
  "Rechnungen und Titel nachholen"; the export must still be there). Then look at the list of invoices, search a word of a title, change one on an
  issued invoice, and look at the preview of a draft with a title. Read the sentences. (That the title is printed: the owner, 2026-12-22.)

- Documents of closed years (ADR-0067, 2026-12-22): `pnpm db:migrate` (migration 0111), `pnpm web:build`, restart the server; the VM:
  `deploy/proxmox/ship.sh root@<vm>`. Under "Einstellungen, Import aus dem alten System", step "Import starten", press "Rechnungen nachholen" (the
  export must still be there with all PDFs, else fetch it again; cut-over date and last closed year as in the import). Then search an old invoice
  under "Rechnungen", open it with its PDF, and look at "Belege, Übernommen" and "Alle" with a search. Say whether the archive belongs in the
  handover package and on the contact's page.

- Bold name of a line (2026-12-22): restart the server (no migration, no `pnpm web:build`); the VM:
  `deploy/proxmox/ship.sh root@<vm>`. Open the preview of an invoice draft: the name should be bold. If not, look at the
  switch "Bezeichnung einer Position fett drucken" of its layout.

- Payment difference and private part (2026-12-22): `pnpm db:migrate` (migration 0110), `pnpm web:build`, restart the
  server; the VM: `deploy/proxmox/ship.sh root@<vm>`. The receipt with 2 cents more debited: discard its booking draft,
  open it; the card "Zahlung" should name the movement with "0,02 € mehr abgebucht"; "Differenz übernehmen", choose the
  category, save and book. The fuel receipt with the bottle of water: "Privaten Teil abspalten" with the gross amount of
  the water, then book and look at the preview. Read the sentences; say whether 10 cents and 3 days fit.

- No duplicate ids in the information block (2026-12-21): restart the server (no migration, no `pnpm web:build`); the VM:
  `deploy/proxmox/ship.sh root@<vm>`. Open the estimate draft and its preview: "UID" and "Steuernr." should stand only in the footer,
  "UID Kunde" still in the block.

- Payment of a receipt with the date in the text (2026-12-21): restart the server (no migration, no `pnpm web:build`); the VM:
  `deploy/proxmox/ship.sh root@<vm>`. Open a receipt paid by card in "Beleg buchen": the movement whose text names the date of the receipt should stand first. Say whether a movement you expected lost its number hit.

- A rounding cent (2026-12-21): restart the server (no migration, `pnpm web:build` for the sentence); the VM:
  `deploy/proxmox/ship.sh root@<vm>`. Open a till receipt whose net and tax add up to one cent more than the gross and use "Noch einmal lesen lassen" (or set the line by hand): net and tax of the line should add up to the gross. Read the sentence of the mark.

- Fewer clicks when booking (2026-12-20): `pnpm web:build`, restart the server (no migration); the VM: `deploy/proxmox/ship.sh root@<vm>`.
  On a receipt in review press "Buchen": with a clear payment the preview opens at once, "Buchen und weiter" leads to the next receipt.
  Try "Zahlung ändern" and closing the preview (the draft is gone). Say whether the preview could be skipped for the clearest case.
  Since 2026-12-21 (`pnpm web:build`, restart; the VM: `ship.sh`): the card "Zahlung" above the buttons with "Buchen" and "Andere
  Zahlung", the note of the previous receipt at the top, and "Nächster Beleg" several times in a row; say whether the card is too tall. Then the card under the amounts, "Buchen" in the bar of a receipt without a clear
  payment, and the tag "Aus sevdesk importiert" with "Prüfsumme" in the header of an imported receipt. The note of the
  receipt recognition is one line since the same day (title, fields to look at, button; the rest under "Mehr dazu"), and a receipt in
  review that was never read offers "Dokument lesen lassen": say whether anything folded away should stand at once. The card is above the
  bar again (same day), shows already for a receipt in review (the payment search no longer waits for "bereit"), and all buttons of card
  and bar are equally wide: open a receipt in review whose payment is on the account; the card should stand there before any click. If the dialog or "Gebucht als Nr. …" still stays on the next receipt, say which button.

- Parking statements fetched later (2026-12-20): `pnpm web:build`, restart the server (no migration); the VM:
  `deploy/proxmox/ship.sh root@<vm>`. Open a parking statement whose service period lies weeks before its date, in "Beleg buchen":
  the debit of that period should stand first with "Im Leistungszeitraum des Belegs" (or "… Tage Abstand zum Leistungszeitraum").

- Payment reference of an Amazon invoice (2026-12-20): `pnpm web:build`, restart the server (no migration); the VM:
  `deploy/proxmox/ship.sh root@<vm>`. Open a marketplace invoice with such a reference and use "Noch einmal lesen lassen": the
  reference should read with a capital I, without "Bitte prüfen".

- Lists that load by themselves (2026-12-20): `pnpm web:build`, restart the server (no migration); the VM:
  `deploy/proxmox/ship.sh root@<vm>`. Scroll down "Belege", "Rechnungen", "Bank" and "Journal" where they hold more
  than one page, on the phone too, open a row far down and go back. Say where the loading is in the way.

- One PDF with several invoices (ADR-0066, 2026-12-20): `pnpm db:migrate` (migration 0109), `pnpm web:build`, restart the server; the VM:
  `deploy/proxmox/ship.sh root@<vm>`. Upload the marketplace PDF with two invoices: the receipt should wait in the inbox with "Diese Datei enthält
  vermutlich 2 Rechnungen"; split as proposed and look at both receipts (pages shown, supplier, amount), then open "Beleg teilen" by hand on
  another PDF of several pages. Read the sentences. Say whether a file should be split without a click when the rules are sure, whether the
  receipts of one file should link each other, and whether a debit that pays several receipts should get a proposal on the bank page.

- Clear proposals booked by themselves (2026-12-20): `pnpm db:migrate` (migration 0108), `pnpm web:build`, restart the server; the VM:
  `deploy/proxmox/ship.sh root@<vm>`. Read the sentences under "Einstellungen, Bankkonten, Automatisch buchen" and switch it on if they fit;
  after the next statement or fetch look at the result line, at the mark "Automatisch gebucht" and at the filter of the bank page, and reverse
  one such booking once. With the switch on, mark a receipt ready whose payment is on the account already and names its number: the page
  should say that it was booked. Say whether the overview should list what the rule booked.

- Very likely matches in the bank list (2026-12-20): `pnpm web:build`, restart the server (no migration); the VM:
  `deploy/proxmox/ship.sh root@<vm>`. On "Bank" with the state "Offen" look at the rows with "Passt sehr wahrscheinlich", press "Zuordnen und buchen"
  on one, open "Alle ansehen und buchen", take one out and book the rest. Read the sentences. Say whether the clearest case (number in the text,
  equal amount, no second candidate) should be booked without a click, as a setting that is off by default, and whether the overview should name
  the count.

- Several files per receipt (ADR-0065, 2026-12-20): `pnpm db:migrate` (migration 0107), `pnpm web:build`, restart the server; the VM:
  `deploy/proxmox/ship.sh root@<vm>`. Upload two photos of one receipt, open the first, "Datei hinzufügen, Anderen Beleg übernehmen", then "Noch
  einmal lesen lassen"; try "Dateien ordnen"; on a booked and on an imported receipt use "Datei nachreichen". Read the sentences.
- Several photos as one receipt (ADR-0065 slice 2, 2026-12-20): no migration of its own. On the phone open "Belege", photograph a receipt of two pages
  ("Weitere Seite", then "Ein Beleg mit 2 Seiten") and one of a single page ("Fertig"); on the computer choose three files at once. Say whether the
  question after a single photo is worth its extra tap.

- Updates from the web app (ADR-0064, 2026-12-20): `pnpm db:migrate` (migration 0106), `pnpm web:build`, restart the local server and
  look at "Einstellungen, Aktualisierung" (it shows the newest release and the command for the host, no button: the first real
  request to GitHub). The VM: `deploy/proxmox/ship.sh root@<vm>` (it installs the timer); then `systemctl list-timers marie-update.timer`
  on the VM, and the page there should offer the button once a release newer than the installed source exists (the VM came from
  `ship.sh`, so the page asks for the confirmation that the version cannot be compared). Press it once, watch the steps, and look at
  `/var/log/marie-update.log`. Read the sentences. Say whether updates at night without a click should follow (ADR-0064 wants signed
  releases first).

- Proxmox installer (2026-12-20): on the Proxmox host download `deploy/proxmox/create-vm.sh` (or copy it), run it with
  `--dry-run`, then for real with `--source-archive` of `git archive --format=tar.gz -o /tmp/marie.tar.gz HEAD` (no release has the
  scripts yet); say what fails (the first run on real Proxmox), whether the questions and the summary read well, and look at
  `/var/log/marie-install.log` in the VM. Then delete the test VM it made, or keep it.

- Exports in the backup (2026-12-20): the installation on port 3950: `deploy/marie update` (it gives the service `backup` the import folder and
  applies migration 0105; the local server: `pnpm db:migrate`, `pnpm web:build`). On "Einstellungen, Sicherung" look at the checkbox "Exporte aus dem alten System mitsichern", start a backup with it and one without
  and compare the sizes; restore from the one with exports and look at the import page. Read the sentences. The nightly backup leaves the
  exports out unless "Exporte auch im nächtlichen Backup mitsichern" is switched on there (migration 0105; the owner, 2026-12-20): look at the switch
  and, after a night, at the size of the archive. Keep one backup with exports outside the machine. Say whether the archive list should name the
  archives that hold exports.

- Setup link (2026-12-20): `pnpm web:build`, restart the server on a database without a person (or set up a second, empty installation as in the
  next item) and click the link the server prints (Docker: `deploy/marie setup-link`): the page should show no token field. Open `/setup` without
  the link and read the hint under "Einrichtungstoken". Say whether an installation on this computer only should need no token at all.

- Restore during the setup (ADR-0034): done on 2026-12-20 with the move to the Proxmox VM. Left: say which sentences of that page and
  of the recovery sheet should read differently.

- Invoices of suppliers outside the EU (2026-12-20): `pnpm web:build`, restart the server (no migration); the VM:
  `deploy/proxmox/ship.sh root@<vm>`. Open an invoice of a supplier in the United States and use "Noch einmal lesen lassen" (or upload it again):
  one line at 0 % with "Reverse Charge – Auslandsleistung" and its mark. Read the sentence of the mark.

- Parking tickets without tax (2026-12-19): `pnpm web:build`, restart the server (no migration); the installation on port 3950:
  `deploy/marie update`. Open a parking ticket of a city and use "Noch einmal lesen lassen" (or upload it again): one line with
  "Kfz-Kosten" and "Ohne Vorsteuer (keine Umsatzsteuer ausgewiesen)". If not, say which words stand on the ticket, above all whether it
  prints a UID.

- Tax code and rate (2026-12-19): `pnpm web:build`, restart the server (no
  migration); the installation on port 3950: `deploy/marie update`. Open a
  receipt in review whose line shows 20 % as calculated and choose a code
  without tax: rate and tax should go to 0; choose another code of the same
  rate: the tax should stay.

- Settings overview (2026-12-19): `pnpm web:build`, restart the server (no
  migration); the installation on port 3950: `deploy/marie update`. Open
  "Einstellungen", type into the search, open "Anmeldung und Sicherheit" and
  "Sitzungen", and go back with the line above the heading. Say whether the
  groups and the order fit, and read the row descriptions.

- External service for the Belegerkennung (ADR-0063, built 2026-12-19):
  `pnpm db:migrate` (migration 0103), `pnpm web:build`, restart the server;
  the installations: `deploy/marie update`. Under "Einstellungen,
  Belegerkennung" choose "Mit einem externen Dienst", Hetzner, read "Was
  Ihren Server verlässt" and the consent and give it, store a token made
  only for MARIE with a low monthly limit, save with GLM 5.3 Flash, press
  "Anbieter prüfen" (the first real check: does the model read the invented
  page?), upload a receipt and look at the note on the review page and at
  the month's tokens. Read the sentences. Say whether a "never send this
  receipt" switch or a limit of MARIE's own should follow.

- Backups in the web app (ADR-0034, 2026-12-19): the installation on port
  3950: `deploy/marie update` (it builds the image with the PostgreSQL
  client, applies migration 0102 and starts the service `backup`; the local
  server needs `pnpm db:migrate` and `pnpm web:build` and shows the page as
  before). On "Einstellungen, Sicherung" start a backup, download it, upload
  it again, delete the upload; then restore from the backup (password and
  code; MARIE restarts and asks for a new sign-in) and look at "Zuletzt
  wiederhergestellt" and the archive "Vor einer Wiederherstellung gemacht".
  Read the sentences. Say whether old archives should be removed by
  themselves and whether the nightly archives should show on the page.

- Website (2026-12-19): `pnpm install`, then `pnpm site:dev` and read the home
  page, "Rundgang", the four pages under "Hintergründe", "Ausprobieren" and
  "Mitmachen"; say what should read differently and which pictures should
  change. To publish: in the repository settings choose "Pages, Build and
  deployment, Source: GitHub Actions", then push `main`; the address is
  https://makerwolf.github.io/marie/. Say whether a domain of its own is
  wanted, and whether issue templates or another way to send feedback
  without a GitHub account should follow.

- Duplicate receipts (ADR-0062, 2026-12-19): `pnpm web:build`, restart the
  server (no migration); the installation on port 3950: `deploy/marie
  update`. Upload a file a second time ("Schon vorhanden"); upload a scan or
  a photo of a receipt that exists as PDF and open it once it is read: the
  notice "Diesen Beleg gibt es vielleicht schon" should name the other
  receipt. Read the sentences.

- Themes (ADR-0061, 2026-12-19): `pnpm install`, `pnpm db:migrate`
  (migration 0101), `pnpm web:build`, restart the server; the
  installations: `deploy/marie update`. Under "Einstellungen,
  Erscheinungsbild" choose "Wald", "Graphit" and "Hoher Kontrast" in light
  and dark and look at a few pages (receipts, an invoice draft, the bank
  page); download a template under "Vorlagen", change colours, upload it
  and choose it; upload one with a pale text colour and read the refusal.
  Say which colours of the three palettes should change, and read the
  sentences.

- Sorting the receipt list (2026-12-18): `pnpm web:build`, restart the
  server (no migration); the installation on port 3950: `deploy/marie
  update`. On "Belege" click "Name", "Nummer", the date and "Betrag" above
  the rows, each twice, and change the tab (the sort must stay).

- Category proposals (2026-12-18): `pnpm web:build`, restart the server (no
  migration); the installation on port 3950: `deploy/marie update`. Open a parking ticket of a garage in review and use "Noch einmal
  lesen lassen": "Kfz-Kosten" should stand there with "Wie bei früheren
  Belegen dieses Lieferanten" and the code "nicht abziehbar". On a receipt
  with a proposed code change the category and watch the tax code. An older parking receipt is booked on "Kfz-Kosten" with
  the deductible code: reverse it and book it again if that was not meant,
  and look at other receipts whose category was changed after the reading.

- Hints used before (2026-12-18): `pnpm web:build`, restart the server (no
  migration); the installation on port 3950: `deploy/marie update`. Open
  "Noch einmal lesen lassen" on a receipt, click into the hint field, type
  "Park" and take "Parkbeleg" with the arrow key and Enter; press Escape
  with the list open (the dialog must stay); look at the field above the
  upload on "Belege" too.

- Leasing invoice read with its total (2026-12-18): restart the server (no
  migration, no `pnpm web:build`); the installation on port 3950:
  `deploy/marie update`. Open the leasing invoice of December 2026 and use
  "Noch einmal lesen lassen": gross should be the amount the bank debited,
  and the dialog "Beleg buchen" should then propose that movement. The
  line should read as the hint says ("Was ist das für ein Beleg?"); after
  booking it, the leasing invoice of the next month should arrive with the
  same description.

- Card number as document number (2026-12-18): `pnpm web:build` is not
  needed, restart the server; the installation on port 3950: `deploy/marie
  update` (it also brings the tax code names for receipts before 2025, which
  that installation lacked on 2026-12-18). Read the parking ticket again
  ("Noch einmal lesen lassen"): the number field should stay empty; if not,
  say what stands before the number on the ticket.

- Differences to the sources (2026-12-18): `pnpm db:migrate` (migration
  0100), `pnpm web:build`, restart the server; the installations:
  `deploy/marie update`. Under "Einstellungen, Fahrzeuge" enter the acquisition cost of a car and read the sentence under it; read the new
  sentence at "Privatanteil"; with the gross method look at line 9233 of the
  "Jahresabschluss". A VAT return that is
  prepared and not yet submitted and has an amount in line 067: discard it and
  prepare it again. One that was submitted with a negative 067 needs a
  corrected return (ask the tax advisor).

- Before publishing and the tax answers (2026-12-17): no migration; `pnpm
  web:build` is not needed, restart the server; the installations:
  `deploy/marie update` (the image then carries the licence of the models).
  Read the table at the top of docs/TAX_ADVISOR_PROVISIONAL_ANSWERS.md and
  decide which differences are to be built. Look whether any VAT return that
  was filed from MARIE has an amount in line 067 (its sign would be wrong,
  Q-18). If a private share of telephone or internet was booked in 2026: the
  split of the input tax is to be notified to the tax office in writing by
  2026-12-31 (§ 12 Abs 2 Z 1 lit b UStG, Q-80; ask the tax advisor).

- Receipts dated before 2025 (2026-12-17): `pnpm web:build`, restart the
  server (no migration); the installation on port 3950: `deploy/marie
  update`. Open an imported parking ticket dated before 2025: the
  sentence above the lines, choose the tax code the document shows, mark it
  ready and book it with its payment of 2025; look at "Vorläufiges
  Zahlungsdatum" in the header. Enter a car under vehicles.

- Review of 2026-12-17: `pnpm db:migrate` (migration 0099), `pnpm web:build`,
  restart the server; the installation on port 3950: `deploy/marie update`.
  Look at the help text of "Was ist das für ein Beleg?" on "Belege" and change a
  layout while "Übernehmen" runs (the change must stay).

- PDFs read by rules without a model (ADR-0060 slice 2, 2026-12-17): `pnpm db:migrate`
  (migration 0098), `pnpm web:build`, restart the server; the installation on
  port 3950: `deploy/marie update`. With the setting "undecided" or "off" upload
  a PDF invoice with a text layer: the receipt should land in "Zu prüfen" with
  the note "Aus dem Text des PDFs gelesen"; look at the marks (name from a contact
  with the same UID, "Bitte prüfen" on a name found by search), book two receipts
  of one supplier and open a third; a photo is read since slice 4 (next item) if the
  model files are there. Read the sentences.

- Rules and model together (ADR-0060 slice 3, 2026-12-17): `pnpm web:build`, restart the server (no migration of its
  own); the installation on port 3950: `deploy/marie update`. With the model set up upload a PDF invoice with a text layer
  and look at the marks (agreeing values quiet, "Bitte prüfen" with the sentence where they differ) and at the new
  sentence in the note; switch the model off in the network (or choose a model name that is not there) and upload a PDF:
  the receipt should land in "Zu prüfen" with the values of the text and the cause.

- Photos and scans read by the rules (ADR-0060 slice 4, 2026-12-17): `pnpm ocr:models` once (the
  files are needed now also without a model), `pnpm web:build`, restart the server (no migration); the
  installation on port 3950: `deploy/marie update`. With the setting "undecided" or "off" upload a
  photographed till receipt and a scanned invoice: they should land in "Zu prüfen" with the note
  "Aus dem Foto oder Scan gelesen" (no document number; date, VAT id and a lone amount marked as read
  once); with a model set up look at the joint note and at agreeing values; read the sentences.
  Upload a photo and leave the page: the list of files should stop asking.

- Text recognition for scans (2026-12-16): `pnpm install`, `pnpm
  ocr:models`, `pnpm web:build`, restart the server (no migration); the
  installation on port 3950: `deploy/marie update`. Upload a photographed
  receipt and look at the marks.

- A tax note on the document (ADR-0057, 2026-12-16): `pnpm web:build`, restart
  the server (no migration); read a receipt (PDF with text) that says
  "Innergemeinschaftliche Lieferung" at 0 % again ("Noch einmal lesen lassen")
  and look at the tax code and its mark; read the sentence.

- Booking text and line description (2026-12-16): `pnpm web:build`,
  restart the server (no migration); on a receipt in review look at
  "Beschreibung" of a line and change the category, then book it with an
  own "Buchungstext" and look at the journal.

- Linking an existing booking (2026-12-16): `pnpm web:build`, restart the
  server (no migration); on "Bank" open a movement whose receipt was booked
  before the import and press "Verknüpfen".

- Bank movements in the dialog "Beleg buchen" (2026-12-16): `pnpm
  web:build`, restart the server (no migration); book a receipt whose payment
  is imported (it should be preselected), one whose payment is not, and one
  through "Andere Kontobewegung suchen".

- Asset choice on receipts (2026-12-16): `pnpm web:build`, restart the
  server (no migration); open a receipt below and one above 1 000 Euro,
  choose "Geringwertige Wirtschaftsgüter" and "Miete" as category, and
  read the sentences.

- Three number columns (2026-12-16): `pnpm web:build`, restart the server;
  look at the preview of an invoice and an estimate with the own layout,
  one with two tax rates, and at an invoice issued before (unchanged).

- Layout editor as panes (ADR-0050 "As built (editor panes)"): `pnpm
  web:build`, restart the server (no migration); open a layout under
  "Einstellungen, Layouts", click frames in the preview, open and close
  sections by their headings, press Escape, choose a document kind.
  Not seen on a phone, in dark mode, in English or with a screen reader.
  Since 2026-12-16: drag the logo and the "Belegdaten" at an upper corner,
  and try "Links und rechts" and "Schriftgröße der Bezeichnung". A contact
  block or a footer column in its place has no handles (only when free).
  Guides (2026-12-16, no migration): `pnpm web:build`, restart the server;
  pull a guide out of a ruler, take it to a corner of a frame (it snaps only
  near the corner), move an element onto it, delete it with Entf, and look at
  the section "Hilfslinien"; not seen on a real screen reader or in English.
  Fast preview (2026-12-16, no migration): `pnpm web:build`, restart the
  server; edit a layout with "PDF-Vorschau" off and on, with the own logo and
  the own letter paper, and compare the two pictures; look at the one-line
  "ENTWURF" on a draft too. Not seen on a phone or in English.

- Reading again and the hint (ADR-0057): `pnpm db:migrate` (migration
  0093), `pnpm web:build`, restart the server; the installation on port
  3950: `deploy/marie update`. Upload a receipt with "Was ist das für
  ein Beleg?" filled in and look at the proposed category; on a receipt
  in review use "Noch einmal lesen lassen" with a changed hint.

- Proposals on the review page (ADR-0057): `pnpm db:migrate` (migration
  0092), `pnpm web:build`, restart the server; the installation on port
  3950: `deploy/marie update`. Upload a fuel receipt: the line should
  read "Diesel" with "Kfz-Kosten" and its tax code proposed. Run the
  benchmark over the private set once with the new prompt and compare
  with the run of 2026-12-02. Upload the photo receipt again and look at the line, at "Laut
  Dokument" and at the count in the note; book two receipts of one
  supplier and open a third: category and tax code should stand there
  with "Wie bei früheren Belegen dieses Lieferanten".

- Belegerkennung (ADR-0056): `pnpm db:migrate` (migration 0091), `pnpm
  web:build`, restart the server; follow the hint above "Belege" to
  "Einstellungen, Belegerkennung", check `http://127.0.0.1:11434`, choose
  a model, save, and let the receipts in the inbox be read; look at the
  marks on one receipt with a text layer and one photo; read the
  sentences. This is also the first run of the extraction through the
  server with a real model.

- One toolbar for search and filters (ADR-0055): `pnpm web:build`,
  restart the server (no migration); look at "Belege", "Rechnungen",
  "Bank" and "Kontakte", open "Filter", set an amount and remove its chip.

- Name and description of a line (ADR-0054): `pnpm db:migrate`
  (migration 0090), `pnpm web:build`, restart the server; write an
  invoice with a formatted description (bold, a list, a colour), look at
  the preview and the PDF, open an invoice issued before (it must look as
  it did), give an item a description and choose it in a line, switch on
  "Bezeichnung einer Position fett drucken" in a layout. A connected
  agent must send `name` for a line from now on.

- List filters (ADR-0053): `pnpm web:build`, restart the server (no
  migration); on "Belege" choose "Dieser Monat" and, under "Datum",
  "Zahlungsdatum", then an amount under "Weitere Filter"; open a VAT
  period and follow "Belege dieses Zeitraums" and "Rechnungen dieses
  Zeitraums"; look at "Bank" (Eingang/Ausgang), "Privat" and the tab
  "Alle" of the invoices; read the sentences.

- Foreign-currency receipts in settlements (ADR-0025 "As built
  (2026-12-13)"): `pnpm web:build`, restart the server; on the bank page
  explain the Payoneer credit of 2025-05-07 with "Mit mehreren Teilen
  erklären" (the USD receipt with "Betrag auf dem Konto" and its counter
  part), or let a new import run apply it.

- Review fixes (2026-12-12): after the merge `pnpm db:migrate`
  (migrations 0084 to 0089), `pnpm web:build`, restart the server; look
  at one invoice preview with the own logo and download one
  "Übergabepaket". Decide: a tax point in a closed year, locks on
  documents and `account.reports_as` of a closed year, whether
  `advisor_books` may change bank accounts, and the buffer year of the
  bookkeeping monitor (§ 189 UGB, tax advisor).
  From block 3: look at "Registrierkasse" under "Grenzen im Blick" and
  at the open items of an "Übergabepaket" with a deducted advance
  invoice; ask the tax advisor whether VAT of a reversal or credit
  note reduces its own E 1a line (9093/9233, C-8a part 2).
  From block 4: nothing to migrate; on "Bank" switch between two
  accounts while an import is open, and open two layouts one after the
  other in "Einstellungen, Layouts" (unsaved changes must not travel).

- Categories (ADR-0052): `pnpm web:build`, restart the server; open
  "Einstellungen, Kategorien", set, change and remove a default private
  share, then choose that category on a receipt in review; for an own
  category choose and take back "Zählt im Jahresabschluss als".

- Recapitulative statement (ADR-0051 slice 5): `pnpm web:build`, restart
  the server; under "Umsatzsteuer, Zusammenfassende Meldung" open a
  period with invoices to EU businesses and compare it with the
  statement filed for it. Q-81 and Q-82 go to the tax advisor.

- Monitors (ADR-0051 slice 4): `pnpm web:build`, restart the server (no
  migration of its own; 0082 belongs to the private share), look at
  "Grenzen im Blick" on the overview and read the sentences. Q-79 goes
  to the tax advisor.

- Private share (ADR-0051 slice 3): `pnpm db:migrate` (migration 0082),
  `pnpm web:build`, restart the server; on the review of a telephone
  receipt switch on "Privatanteil", book it and look at the booking
  preview, the page "Privat" and the E 1a line; then (migration 0083)
  "Als Vorgabe für diese Kategorie speichern" and a second receipt of
  that category. Say whether the full-assignment alternative of § 12
  Abs 2 Z 1 UStG is needed.

- Closing a year (ADR-0051 slice 2): `pnpm db:migrate` (migration
  0081), `pnpm web:build`, restart the server; open "Jahresabschluss,
  Jahr abschließen" for 2025 and read the checklist and the sentences.
  Do not close a year on the local server that you still want to book
  in: there is no way back. Q-71 goes to the tax advisor before the
  first real close.

- E 1a report (ADR-0051 slice 1): `pnpm db:migrate` (migration 0080),
  `pnpm web:build`, restart the server; open "Jahresabschluss", expand a
  Kennzahl down to a booking, give an own account a category under "In
  keiner Kennzahl", download PDF and CSV. After a real import: compare
  an imported year with the E 1a that was filed. Q-78 goes to the tax
  advisor.

- Settlements on the bank page (ADR-0025, 2026-12-12): `pnpm web:build`,
  restart the server, then on an open credit "Mit mehreren Teilen
  erklären": a proposal ("Vorschlag übernehmen"), two invoices in one
  sum, an invoice with a fee
  without a document, post, and look at the entry, the invoice page and
  the reversal dialog. Q-50 goes to the tax advisor.

- Document layouts (ADR-0050 slices 1 to 6 begun): `pnpm install`,
  `pnpm db:migrate` (migrations 0094 to 0097), `pnpm web:build`, restart
  the server. New invoices and estimates
  are drawn with the new Inter files (names such as "Łukasz" print now);
  look at one preview. Then "Einstellungen, Layouts": make a layout,
  change font, colour, logo place and footer, look at the six sample
  documents, drag the logo and a footer column on the page, switch the
  logo to "Freie Position" and move it, give "Angebot" its own columns,
  drag the block with the invoice number, give blocks their own type size,
  "Übernehmen", choose the layout on an invoice draft and on a contact,
  upload an own font under "Eigene Schriften" and use it, add a text and
  a signature image under "Zusätzliche Elemente", save a layout as a file
  and make a new one from it, upload an own
  letter paper as PNG or JPEG (and say whether the
  checkbox for the statements of the business is the right answer),
  set it as the standard and look at a draft.
  Read the font list of ADR-0050 section 5 and strike or add.

- Split vouchers in the import (ADR-0049, 2026-12-11): `pnpm web:build`,
  `deploy/marie update` for the installation on port 3950, then look at
  the dry-run report of the import draft (the two vouchers are planned in
  a dry run by script); Q-77 goes to the tax advisor.

- Tax advisor access (ADR-0048): `pnpm db:migrate` (migrations 0075, 0076),
  `pnpm web:build`, then invite a person under "Einstellungen, Personen"
  on the local server and accept the link in another browser; then ask
  something with "Steuerberatung fragen" on a receipt and answer it as
  the invited person (migrations 0075 to 0077); download an
  "Übergabepaket" for last year under "Einstellungen" and open its lists
  in a spreadsheet. Ask the
  tax advisor which program the office uses (assumed RZL) and whether it
  would read a test file.

- Review option on "Nicht übernommene Belege" (2026-12-10): `pnpm
  web:build` (the deployment on port 3950: `deploy/marie update`), then
  look at the section "Hier haben Sie die Wahl" (vouchers and issued
  invoices); Q-76 goes to the tax advisor.

- Overpaid invoice (ADR-0047, 2026-12-10): `pnpm web:build`, then look at
  the dry-run report: the invoice with the excess should stand under
  "comes over, look at it"; after an import book the rest of its bank
  transaction with "Ohne Beleg buchen" as income (the tip).
  Q-75 goes to the tax advisor.
- Advance invoice in parts (ADR-0047 slice 2): `pnpm db:migrate`
  (migration 0074), `pnpm web:build`; issue an advance invoice, record
  its payment, then deduct a part of it on an ordinary invoice ("Anzahlung
  abziehen") and look at the PDF.
- Customer credit (ADR-0047 slice 3): on the bank page try "Guthaben des
  Kunden" on a transaction that is larger than its invoice, issue the
  advance invoice and match the rest.
- Refund of an expense in the import (2026-12-10): `pnpm web:build`, then
  in the accounts step of the import draft look at the rows under
  "Einnahmen ohne eigene Rechnung" on expense accounts: confirm or set
  "Erstattung einer Ausgabe" (and write the filled mapping file again).
- Income receipts and exempt supplies (ADR-0045 all four slices,
  ADR-0046, built 2026-12-10): `pnpm db:migrate` (migrations 0072 and
  0073), `pnpm web:build`, then upload one document as "Einnahme" under
  "Belege" and book it (one in dollars too); in the import draft decide
  the new rows "Einnahmen ohne eigene Rechnung" of the accounts step
  (and write the filled mapping file again); Q-72 to Q-74 go to the tax
  advisor.
- Reversal in the web app: `pnpm db:migrate` (migration 0071); try
  "Stornieren" once on the local server (a receipt, a bank booking); Q-71
  goes to the tax advisor.
- Receipt series (ADR-0043, ADR-0044): `pnpm db:migrate` (migrations 0068
  to 0070); in the import draft look at "Buchungen ansehen" for the two
  bookings of the recurring voucher; make one series by hand; say whether
  the assumed points 3 and 4 of ADR-0044 "For the owner" hold; Q-70 goes
  to the tax advisor; write the filled account mapping file again (the
  command line refuses it: one unknown combination).

- Foreign currency in the import (ADR-0041): look at one card statement of
  a dollar payment (is the old Euro amount the bank's conversion, the fee
  the bank's charge?), `pnpm db:migrate` (0066, 0067), then answer the
  question in the scope step of the import.

- Private money (ADR-0040): `pnpm db:migrate` (migration 0063), enter
  the private IBANs under "Meine Firma", set the targets Privatentnahme /
  Einkommensteuer in the own account mapping file again, then look at the
  page "Privat" after an import.
- Try "Import begleiten" once: connect Claude Code as on the page
  `/settings/import/agent` (`pnpm db:migrate` first, migrations 0060 and
  0061) and let it propose for the real export.
- Check the standard table
  (`packages/import-sevdesk/src/standard-accounts-at.data.ts`, ADR-0038):
  set `state` to `checked` per entry you agree with; doubtful ones are the
  wage accounts, vehicle leasing/parking without a tax code, freight under
  postage, "Kleingeräte" as low-value assets.

- The owner's installation runs on a Proxmox VM behind Tailscale since 2026-12-20 (docs/spikes/0033-deployment-notes.md); the
  one on port 3950 of the Mac is stopped and its data kept. Where an item says "the installation on port 3950: `deploy/marie
  update`", read `deploy/proxmox/ship.sh root@<vm>` (the owner knows the address; it stays out of the repository). Open there: a new
  backup with the new key, the first nightly run, the bank fetch, the receipt recognition (address of Ollama), a Proxmox backup
  job on another storage, an agent with the new address.
- Compare `private/import-totals.csv` with the sevdesk figures before any
  real import.
- Send the tax-advisor questions (Q-48 and the priority-A ones first).
- Before the first real import: look at the deviations
  `closed_year_vat_payment_as_expense` and Q-66; read EStR Rz 744 to 762
  in the current Findok text (ADR-0035 read Linde and the 2009 PDF).
- Regenerate the sevdesk token (it appeared in a chat once).
- FinanzOnline test transmission.
- Put a real camt.053 statement through the bank import on the local
  server (EBICS is closed, ADR-0031; the parser read one file on
  2026-12-04).
- Bank fetch through YAXI (ADR-0032, built 2026-12-05, limits in
  docs/spikes/0040-yaxi-notes.md): ask YAXI in writing whether business
  bookkeeping on the free tier is welcome (and about the bank data and a
  data processing agreement); try connecting and fetching with the real
  account; compare a fetch with a camt.053 file of several entries.
- Guided start (ADR-0033): go through the first question and the import
  with the real export on the local server (`pnpm db:migrate` first,
  migration 0052).
- Backup key (ADR-0034): `pnpm db:migrate` (migration 0053), create the
  key on the page "Sicherung" of the local server and look at the
  printed sheet. The development installation under `deploy/` (set up
  2026-11-30) gets its key the same way after `deploy/marie update`
  (its backup before that update is not encrypted, the script says so).
- Zahlen mit Code (ADR-0039): switch it on in the company data, issue a test
  invoice on the local server and scan the code with the own banking app.
