# ADR-0024: The import from another system in the web app, with a screen for the documents that fall out

- Status: Accepted
- Date: 2026-12-01
- Decided by: project owner (drafted by the main session)

Builds on [ADR-0017](0017-rules-by-date-and-imported-years.md) and
[ADR-0022](0022-open-years-from-another-system.md). Both stay as they are.
Nothing here was reviewed by a tax advisor.

## Context

The import of the old system runs from the command line only
(`pnpm import:sevdesk`). The choice of years is a flag, the three mappings
(bank, booking accounts, issued invoices) are JSON files a person fills in,
and the dry-run report is printed to the console. The web app shows what a
run left behind; nothing in it starts one.

The logic is ready for more than a command line. `@marie/import-sevdesk`
builds the plan as a pure function of the export and the options, applies
the mappings as pure steps, and the runner applies the plan through the
command layer and finds what an earlier run made by its external reference.

One thing is missing for a person who wants to decide. The plan says why a
document is not imported with a reason code and a count
(`plan.problems`), never with the document. That rule was made for the
console and the report, which must hold no value of the account. A person
who has to decide what happens to a document has to see the document.

## Decision

### 1. An import draft on the server

- One draft per organization and source system holds what the command line
  takes as flags and files today: the cut-over date, the last closed year,
  the bank mapping, the account mapping, the invoice mapping, the switch for
  a missing currency, and the decisions of section 5.
- The mappings keep the shape of the JSON files, so a file filled in for the
  command line can be read into a draft.
- The plan is never stored. It is built from the export and the draft every
  time it is asked for; the server may keep it in memory for the hash of the
  manifest and the version of the draft.
- The draft is ordinary data of the organization (row-level security) and is
  changed by commands only.

### 2. Everything through the command layer

- Commands open a draft, set the years, set each mapping, decide a document
  and start a run; queries give the preview (the report of a dry run), the
  options a mapping row may take, and the list of section 4. The web app and
  an agent over MCP use the same ones
  ([ADR-0011](0011-one-command-layer-for-ui-and-mcp.md)).
- The rules of the command line hold unchanged: no default for closed or
  open, a mapping is refused as a whole while a combination has no target,
  an export that does not match its manifest is refused before anything is
  read.
- A run is started by a command and works in the background. Its progress
  is the counts on `import_run`; the web app asks for them. A run that is
  repeated writes nothing twice, as today.
- Starting a run that closes a year needs the last closed year typed in by
  the person, because a year imported as closed never opens again
  (ADR-0022, section 1).
- The command line stays. It is the same commands with files as input.

### 3. How the export reaches the server

- **First: a directory on the server.** The server reads a sealed export
  from a directory named in its configuration (`MARIE_IMPORT_DIR`). The
  person puts the export there; the web app lists what it finds and shows
  the result of the manifest check. No upload path and no token on the
  server.
- **Later: the server fetches the export** with a token the person enters.
  The token is used for that fetch only, in the `Authorization` header, GET
  only, and is not stored or logged. This is a slice of its own and gets its
  own notes before it is built.

### 4. The documents that fall out

- The plan gains a list beside the counts: every voucher and issued invoice
  that is skipped (disposition `skipped`) or not planned (the `open_*` holds
  and the "not planned" reasons), with its source kind and id, its reason
  code, its year, and what a person needs to recognise it: date, number,
  contact name, gross amount, direction, and whether the export has a file
  for it.
- A document that is imported and only flagged is not on this list. Its
  flag is shown on the record after the run.
- A document dated on or after the cut-over date is not on the list either:
  the person put it out of scope with that date.
- The list is served to a signed-in person of the organization and to
  nothing else. The rule of `reasons.ts` stands for everything else: the
  console, the report, the log and `import_run.counts` hold codes, kinds,
  counts and year labels only.
- The web app has a screen of its own for the list: grouped by reason, with
  the original file from the export, the data of the old system and the
  reason in the person's language.

### 5. Decisions

- A decision belongs to one source document and is stored in the draft:
  source kind, source id, the reason it answers, the choice, who and when.
  Every decision is in the audit log
  ([ADR-0010](0010-immutability-and-audit-log.md)).
- A decision is input of the plan, like a mapping. The plan with the same
  export and the same draft is the same plan.
- If the reason of a document changes (another mapping, another export), a
  decision made for the old reason no longer counts and the document is
  undecided again.
- **Choices of the first version:**
  - `leave_out`: the document is not imported. It stays in the sealed
    export, which is kept. Possible for every reason, and for a whole group
    at once.
  - `as_receipt_for_review`: an expense voucher in scope for an open year
    comes in as an ordinary receipt of origin `import` with its file, in
    review and not booked. The person completes and books it with the
    ordinary commands. Offered only where the hold is about the payment
    (`open_receipt_part_payments`, `open_receipt_payment_unresolved`).
- **A choice never makes a tax treatment.** It selects between paths MARIE
  already has. Where MARIE has no path (foreign currency, a credit, a
  partial or final invoice of the old system) the only choice is
  `leave_out`, until that path is built by its own decision.
- **Widened 2026-12-10 (the owner: documents on the page had nothing to
  decide).** `as_receipt_for_review` is offered for a voucher of nearly
  every reason, whatever its year: it comes in as a receipt in review by the
  lenient reading of [ADR-0042](0042-draft-vouchers-come-in-as-receipts-in-review.md)
  (original file, whatever reads from the export, an income voucher as an
  income receipt), never booked, never matched, no payment. This is still a
  path MARIE already has and no tax treatment. Not offered: documents that
  only wait for an input, `row_conflicting_duplicate`, and payments to the
  tax office, private money and income tax (payments, not receipts).
  An issued invoice comes in the same way as an income receipt in review
  (the owner's decision of the same day,
  [ADR-0045](0045-income-receipts.md), "An issued invoice of the old
  system as an income receipt"); not a draft, a cancellation pair, or a
  zero or negative total.
- **A real run needs every document on the list decided.** A dry run does
  not. This follows ADR-0022: nothing is guessed, and nothing is left out
  without somebody having said so.

### 6. The screens

Under the settings, as steps a person can leave and come back to: source
and seal; cut-over date and closed or open per year, with the counts per
year; bank accounts with the seam date; booking accounts; issued invoices;
the dry-run report; the documents that fall out; the run with its
confirmation, progress and result. The mapping steps offer only targets the
check accepts (the logic of `account-mapping-fill.ts`). The interface is
MARIE's own ([ADR-0018](0018-web-app-first-slice.md)).

### 7. Order

1. The plan: the list of section 4 and decisions as input.
2. The server: draft, commands, queries, API and MCP catalogue, the export
   from the directory.
3. The screens, after the first real run from the command line, so that the
   groups of the list follow what a real export shows: first source, years,
   report and run; then the three mappings; then the documents that fall
   out.
4. The fetch with a token; further choices.

## Consequences

- The plan holds names and amounts of documents in one more place. The test
  that looks for distinctive values in the report must stay green, and the
  new list needs the same kind of test for the log and the run counts.
- One table and a group of commands are new. The command line moves onto
  them, so there is one path, not two.
- A person with many old documents that fall out for the same reason decides
  them as a group; without the group choice the rule of section 5 would not
  be usable.
- A receipt brought in for review has no payment from the old system. Its
  bank transaction, where the bank mapping stored one, stays open and is
  matched by hand.
- An installation whose person cannot reach the server's disk cannot import
  until the fetch of section 3 is built.

## Open

- Whether `receipt.import_open` takes a voucher with a negative total. Until
  that is checked, `as_receipt_for_review` is not offered for
  `open_receipt_negative`.
- Further choices: giving a payment its bank transaction by hand, credits
  and refunds, keeping an issued invoice as a document without a booking,
  partial and final invoices of the old system.
- Whether a decision can be taken back after a real run. In the first
  version it cannot change what a run made; `leave_out` can be changed
  before the next run.
- What the list shows for a run on real data has not been seen; the reasons
  were built against one export.

## Status of implementation

Step 1 of section 7 is built (2026-12-01): `ImportPlan.exceptions`, the
choices, `applyDecisions` and `undecidedExceptions` in
`@marie/import-sevdesk`, and the runner leaves a receipt by decision in
review. The rule that a real run needs every document
decided is enforced since step 2c (see below), together with decisions for
the command line. Rules as built and known limits:
[spike notes 0017](../spikes/0017-import-sevdesk-notes.md), "Documents that
fall out".

Step 2 is built up to the commands and the run (2026-12-01); the screens are
open. The gate "every document decided" is enforced now: by
`import_draft.start_run` and by the command line (a real run is refused while
a document is undecided, unless `--leave-out-undecided` says that all of them
are left out). Rules as built: spike notes 0017, "Run (step 2c)". What step
2b built: `import_draft.*` in
`packages/server` (source and seal, years, the three mappings as forms with
the targets a row may take, the preview, the list of documents that fall out
with paging and groups, decisions for single documents and whole groups) and
the route of the original file, on the draft storage of step 2a. The export
folder is `MARIE_IMPORT_DIR`. The file route does not write the file access
log. Details: spike notes 0017, "Server (step
2b)".

Step 3a is built: the page `/settings/import` with the eight steps (the
current one in the search param `step`), and the screens for source and seal,
years, dry-run report and run with its confirmation and progress. The four
other steps (bank accounts, booking accounts, issued invoices, documents that
fall out) are in the navigation with their state and a short page that says
the screen comes next. Details and limits: spike notes 0017, "Screens (step
3a)".

Step 3b is built: the three mapping screens (bank accounts, booking accounts,
issued invoices) read their form with `import_draft.bank_mapping`,
`account_mapping` and `invoice_mapping` and save the whole form with the
`set_*_mapping` commands, which store an incomplete mapping too. The screens
make no tax decision: no default for category or tax code, only what the
server offers per row. Details and limits: spike notes 0017, "Screens (step 3b)".

Step 3c is built, so step 3 is complete: the screen for the documents that
fall out (grouped by reason, a decision per document or for a whole group
after a question, take back, the original file beside the row, filters, a
way to the run step when nothing is undecided). No server command was
changed. Details and limits: spike notes 0017, "Screens (step 3c)".

Step 4a is built: the server side of the fetch with a token (2026-12-01),
without a screen. `import_draft.fetch_export` (a person only; the token is
replaced in the audit log and never held as a pending action),
`fetch_status` and `cancel_fetch`; the job writes a new sealed directory into
`MARIE_IMPORT_DIR` and does not choose it for the draft. The fetching and the
sealing of `scripts/sevdesk-export.mjs` are one module in
`@marie/import-sevdesk`, which the script now calls. `deploy/compose.yaml`
mounts the import folder as a volume. Rules, what the token can reach and
limits: spike notes 0035.

Step 4b is built: the screen for it (2026-12-01), a section in the source
step: explanation, token field (password, emptied on submit, never in a
query key, cache or storage), progress, cancel, end states, a warning and a
disabled start on a page that is neither HTTPS nor local. No server command
was changed. Details and limits: spike notes 0035, "Screen (step 4b)". Open: a
real fetch against the real service.

Company data is built (2026-12-01): `import_draft.company_proposal` and
`import_draft.fetch_company_proposal` give a proposal for the company profile
from the company record of the old system, which a person looks at on the
company page and saves by hand; the country and the VAT scheme are never
taken. Spike notes 0035, "Company data".

Vehicle accounts (2026-12-06): an account whose name speaks of fuel or a
vehicle (`isVehicleCostAccount`; not insurance or a tax) is proposed with
the category `vehicle_costs` and the code for input tax that is not
deducted, as the tax office account is proposed with its target. A source
at 0 % with no tax may take such a code (`taxCodeFits`): the receipt keeps
its gross amount, net and tax are split off it at the code's rate
(`splitGross`), and it stays in review with a note (not booked, its bank
transaction open), as a receipt with an asset position does. Q-68.

Since the same day: names with "Inspektion", or a repair, service or
maintenance word together with a vehicle word, are vehicle cost accounts
too; a vehicle insurance (a vehicle word and "Versicherung") is proposed
with `vehicle_costs` and the code for no input tax (`vehicleAccountKind`);
a name with "Steuer" gets no proposal. In both mapping screens a category
chosen by hand brings its default tax code (`defaultTaxCodeKey` of the
chart) when the row offers it and the tax field is empty or still holds
the default of the category chosen before.

## Alternatives considered

- **Upload of the export through the browser:** works without access to the
  server; an export is many files and large, the upload needs a resumable
  path and a check per file against the manifest. More to build and to
  secure than a directory, and the fetch serves the same person better.
- **Let a run go ahead with undecided documents:** fewer clicks; documents
  would be left out without anybody having looked, and the screen would be a
  report, not a decision.
- **Store the plan:** the screens would read rows instead of building the
  plan; a stored plan can differ from the export and the draft it came
  from, and holds the whole account a second time.
- **Decisions as a fourth mapping file only:** fits the command line; a
  person cannot decide about a document from an id in a file.
