# MARIE – Roadmap

Status: planning draft, 2026-11-24. Phases are ordered by dependency, not by
calendar; no dates are promised. Scope marked *proposed* depends on decisions
in [OPEN_QUESTIONS.md](OPEN_QUESTIONS.md).

## Guiding rule for scope

The MVP is done when **the first user (a photographer, sole proprietor in
Austria, coming from sevdesk) can run a full tax year in MARIE** and an agent
can do a month of his bookkeeping through MCP with him only confirming.
Anything not needed for that is after the MVP.

## Phase 0 – Foundations and spikes

Purpose: remove the biggest unknowns before feature work.

| Item | Outcome |
|---|---|
| Decisions | Open questions of priority A answered; proposed ADRs accepted or changed |
| Tax advisor review | The unverified points in REQUIREMENTS_AT.md section 12 answered, especially the first user's tax classification |
| Spike: hybrid invoice | **Done 2026-11-25, passed:** three sample invoices are valid PDF/A-3b with valid EN 16931 XML, produced in TypeScript ([spike 0001](spikes/0001-hybrid-invoice.md)) |
| Spike: EBICS | Statement download from the first user's real bank, or a clear "not available" |
| Spike: MCP | **Server side done 2026-11-25:** command layer over Streamable HTTP, revision 2026-07-28, scopes and confirmation enforced ([spike 0002](spikes/0002-mcp-server.md)); embedded OAuth authorization server with the full code + PKCE flow in tests ([spike 0003](spikes/0003-oauth-server.md)). **Open:** test against Claude Code and a client for Ollama-served models |
| Spike: sevdesk | **Done 2026-11-25:** read-only export of the first user's account through the API, kept local; all data needed for the import is readable, files proven on a sample ([spike 0005](spikes/0005-sevdesk-export.md)). **Open:** full file download |
| Spike: FinanzOnline | **File generation done 2026-11-25:** U 30 XML for periods from 07/2026, valid against the BMF XSD ([spike 0004](spikes/0004-finanzonline-uva.md)). **Open:** test transmission in FinanzOnline by the first user |
| Repository | **Done 2026-11-25:** monorepo, licence, CI definition with boundary, file and licence checks, command layer and audit log skeleton, country module interface with conformance suite, first slice of the Austrian module |
| Benchmark seed | **Harness done 2026-11-25:** schema, metrics, runner with privacy guard, 20 synthetic receipts, baseline as floor ([spike 0006](spikes/0006-bench-seed.md)). Private set built locally from the sevdesk export with unverified labels ([spike 0007](spikes/0007-bench-private.md)). Local review tool for the hand check ([spike 0008](spikes/0008-bench-review.md)). First local extractor via Ollama, measured on the synthetic set and on a sample of the private set ([spike 0009](spikes/0009-ollama-extractor.md)). **Open:** the hand check itself, dummy receipts derived from real layouts, confidence that checks the field role, OCR grounding for scans |

## Phase 1 – MVP (Austria)

Listed by EIRAM stage. "Not yet" lists what is deliberately left out.

### Foundation
- **Started 2026-11-26:** persistence slice with tenancy, audit log, ledger
  entries and pending actions on PostgreSQL ([ADR-0016](adr/0016-persistence.md),
  [notes](spikes/0010-persistence-notes.md))
- **Started 2026-11-26:** Austrian chart template for cash-basis accounting
  (every category feeds one E 1a line), tax codes with their U 30 lines
  (reverse charge, intra-community acquisition, services to EU businesses,
  non-deductible input tax) and the command that installs a template
  ([notes](spikes/0011-at-chart-tax-codes-notes.md)). Open: resolver, posting
  form computation, review by the tax advisor
- **Started 2026-11-26:** tax profile as dated history (commands, validated
  against the country module) and the cash-basis posting policy: a paid
  expense or received income becomes a balanced draft entry with its VAT
  lines and tax point ([notes](spikes/0012-cash-basis-posting-notes.md)).
  Tax codes are chosen by the supply date (§ 28 Abs 69 UStG). Open:
  correcting a profile period, advance payments and service periods across
  a rate change, guided switch
- **Started 2026-11-26:** development server that serves the real ledger
  commands over MCP with OAuth against PostgreSQL; business-rule failures
  reach agents as rejections with a stable code
  ([notes](spikes/0013-dev-server-notes.md)). A preview: one user from the
  environment, approvals through a loopback stand-in, grants in memory
- **Started 2026-11-26:** UVA (U 30) computed per month or quarter from the
  posted ledger, with drill-down to the journal lines, an estimate of the
  payable amount and the FinanzOnline XML for periods from 07/2026
  ([notes](spikes/0014-uva-report-notes.md)). Stored filings with a period
  lock: a prepared return is a snapshot, a submitted one locks its period
  against postings and reversals until a correction is started
  ([notes](spikes/0015-filings-notes.md)). Tax points after the research
  of 2026-11-29: input tax at the later of invoice and payment,
  intra-community acquisitions at the invoice date (at the latest the 15th of
  the next month), credit notes and refunds in the period of the change,
  errors in the original period
  ([ADR-0021](adr/0021-tax-period-of-corrections.md)). Due date of each
  period (§ 21 Abs 1 und 2 UStG, moved by § 108 Abs 3 BAO) in the list of
  periods, overdue periods marked. Open: a reminder, whether filing is
  mandatory, tax number on the organization
- **Started 2026-11-26:** web app, first slice ([ADR-0018](adr/0018-web-app-first-slice.md)).
  Step 1a done: HTTP API generated from the command registry, sign-in with
  password and mandatory TOTP, server-side sessions, first-run setup, upload
  and download with an access log for every document read
  ([notes](spikes/0018-http-api-sign-in-notes.md)). Step 1b done: the React
  app with first-run setup, sign-in, shell with command palette, journal and
  settings, in German (Austria) and English, light and dark, tested in a
  real browser ([notes](spikes/0019-web-shell-notes.md)). Step 2 done:
  receipt inbox with upload, review screen with the document beside the
  fields and the amount block computed on the server, booking with a preview
  ([notes](spikes/0020-web-receipts-notes.md)). MCP and OAuth for agents
  now run in the real server on the human sign-in, with stored, revocable
  grants; TOTP secrets and signing keys are encrypted at rest; the
  development server is retired
  ([notes](spikes/0022-mcp-on-real-sign-in-notes.md)). VAT screens done:
  periods of the year with their state, figures with drill-down to entries
  and receipts, prepare, export, mark as submitted, start a correction
  ([notes](spikes/0021-web-vat-notes.md)). Approvals with previews,
  connected agents with activity and revocation, and bilingual sign-in and
  consent pages for agents ([notes](spikes/0023-web-approvals-notes.md)).
  The six screens of the first slice exist. Open: passkeys, a real trial
  with an MCP host against the real server, HTTPS and reverse-proxy trial
- Organizations, users, sign-in (passkey or password with second factor)
- Read-only role for the tax advisor with an export package
- Tax profile as dated history; Kleinunternehmer and standard VAT; guided
  switch between them
- Command layer, audit log, immutability, complete export, backup and restore
- German (Austria) and English UI; command palette; keyboard navigation
- Docker Compose deployment, supported and tested on two targets: x86-64
  Linux (as a VM or container on Proxmox, or as an app on TrueNAS) and macOS
  on Apple silicon (arm64 images). **Done 2026-11-30** for Docker on macOS and
  a Debian VM on Proxmox, with backup, restore and optional HTTPS
  ([DEPLOYMENT.md](DEPLOYMENT.md), [notes](spikes/0033-deployment-notes.md)).
  Open: a trial on a real Proxmox VM, TrueNAS, images from a registry
- Encrypted backups: the archive of `deploy/marie backup` is encrypted, so
  that it can be stored away from the installation; restore reads it with a
  key kept apart from the archive. Today the archives are not encrypted

### I – Invoices (started ahead of the list below)
- **Started 2026-11-26:** server side of outgoing invoices: organization
  profile, contacts, drafts with server-computed totals, issuing with the
  mandatory contents of § 11 UStG checked by the country module, gapless
  numbers, frozen snapshot, PDF/A-3 with embedded EN 16931 XML stored
  write-once, cancellation documents, payments booked under cash basis with
  the invoice linked ([notes](spikes/0024-invoices-notes.md)). The screens:
  organization profile, contacts, invoice list, draft editor with live PDF
  preview and server-side validation, issuing, payments, cancellation
  ([notes](spikes/0025-web-invoices-notes.md)). Issued invoices can be
  reopened under a policy the organization chooses, every revision is kept,
  and views are logged separately from downloads
  ([ADR-0019](adr/0019-reopening-issued-invoices.md),
  [notes](spikes/0026-invoice-reopen-notes.md)), with the screens: reopen,
  revision history, per-invoice protocol, the policy setting and an access
  log page ([notes](spikes/0027-web-reopen-notes.md)). The editor follows
  the layout of the printed document, with a toggleable preview. Company
  logo on the page and sending issued documents by e-mail from the
  organization's own mail server, with a delivery record
  ([notes](spikes/0029-logo-mail-notes.md)). Refunds to customers in the
  period of the refund, and cancelling a fully refunded invoice
  ([ADR-0021](adr/0021-tax-period-of-corrections.md)). **Done 2026-11-30:** advance invoices and
  final invoices: a final invoice names its advance invoices, deducts what
  was received on them per tax rate, settles them, and its payments book the
  rest only; PDF with the deduction block, e-invoice data (type code 386,
  prepaid amount, preceding invoices), and the screens
  ([ADR-0023](adr/0023-advance-and-final-invoices.md),
  [notes](spikes/0024-invoices-notes.md)). For taxation by received payments
  only; a change of the tax rate between advance and supply is refused; open
  legal points in Q-52

### E – Estimates
- **Done 2026-11-28:** estimates with their own number
  series and PDF, a valid-until date, accepted or declined, converted to an
  invoice draft that links back, duplicated into a new draft; commands with
  their own scopes for agents, and the screens: list, editor with live
  preview, the issued estimate ([notes](spikes/0028-estimates-notes.md)).
  Sending by e-mail came with 0029. Open: the non-binding clause and the
  warning for estimates to consumers
- Create, edit, send as PDF, mark accepted or declined, valid-until date
- Convert to invoice draft
- Not yet: online acceptance by the customer, e-signature

### I – Invoices
- Draft → issue with numbering, mandatory-contents check from the Austrian
  module, simplified invoice rule, Kleinunternehmer and reverse-charge notes
- Hybrid PDF with embedded EN 16931 data; send by e-mail; consent note
- Cancellation and correction documents
- Reverse-charge invoices to EU business customers (customer VAT ID with
  check, mandatory note, correct UVA lines)
- Open items, due dates, manual "paid" marking
- Contacts with VAT-ID check; items catalogue
- Not yet: recurring invoices, dunning, foreign
  currency ([ADR-0026](adr/0026-foreign-currency.md): incoming receipts without tax on the document are built, [notes](spikes/0034-foreign-currency-receipts-notes.md); issued invoices are not), Peppol,
  invoices to federal agencies

### Migration
- **Started 2026-11-26:** import of closed sevdesk years as booked
  ([ADR-0017](adr/0017-rules-by-date-and-imported-years.md),
  [notes](spikes/0017-import-sevdesk-notes.md)): archived accounts, receipts
  with their original files, entries reconstructed per payment, imported
  years closed and excluded from filings; dry run with a report of reason
  codes. Open: the real run, carry-over into the first MARIE year (assets, last
  VAT period; decided in
  [ADR-0027](adr/0027-carry-over-into-the-first-marie-year.md); opening balances of
  bank accounts and the cash box, and the VAT of the old time by period, built
  2026-12-01 with a page in the settings; assets taken over built 2026-12-02 in
  the asset register, ADR-0028 slice 4)
- **Decided 2026-11-29:** years come in closed or open by the person's
  choice, open years as ordinary years with mapped accounts, the old
  system's bank transactions on MARIE's bank accounts with a seam date, a
  manifest that seals the export
  ([ADR-0022](adr/0022-open-years-from-another-system.md)). Built so far: the
  manifest, and the choice per year (`--closed-through`, open years counted but
  not imported yet). **Done 2026-11-30:** periods filed in the old system are
  recorded as filed elsewhere (no figures, locked like a submitted period,
  withdrawable); a correction of such a period is open
  ([notes](spikes/0015-filings-notes.md)). **Done 2026-11-30:** the contacts of
  the export are imported as ordinary contacts in every real run, whatever the
  years (`contact.import`; country and links between contacts are not
  carried; [notes](spikes/0017-import-sevdesk-notes.md), "Contacts").
  **Done 2026-11-30:** the issued invoices of open years are applied as issued
  documents with their original PDF and their payments booked the ordinary way
  (`invoice.import_issued`). **Done 2026-11-30:** a cancellation invoice and
  the unpaid invoice it cancels come in as a cancelled invoice with an imported
  cancellation document (`invoice.import_cancellation`), an advance invoice as
  an ordinary invoice marked as such; partial and final invoices, cancellations
  of paid invoices, credits and the opening entry are not imported
  ([notes](spikes/0017-import-sevdesk-notes.md), rules 73 to 92).
- **Open:** the import in the web app. Today it runs from the command line
  only (`pnpm import:sevdesk`), with the mappings as JSON files; the screens
  show what a run left behind, nothing starts one. **Decided 2026-12-01**
  ([ADR-0024](adr/0024-import-in-the-web-app.md)): an import draft on the
  server, everything through commands, the export from a directory on the
  server first and fetched with a token later, a list of the documents that
  fall out with a screen where a person decides each of them, and no real
  run while one is undecided. Built: the list and the decisions in the plan,
  and the whole server side (2026-12-01): the draft with its commands, the
  run as a background job (`import_draft.start_run`, `run_status`), the gate
  that refuses a run while a document is undecided, and `--decisions` and
  `--leave-out-undecided` on the command line. Screens built (step 3a,
  `/settings/import`): source and seal, years, report, run; step 3b: the
  three mapping screens (bank accounts, booking accounts, issued invoices);
  step 3c: the documents that fall out (grouped by reason, decided one by
  one or as a group, original file beside the row). All screens of step 3
  are built. **Step 4a built 2026-12-01:** the server fetches the export with
  a token a person types in (`import_draft.fetch_export`, `fetch_status`,
  `cancel_fetch`; [notes](spikes/0035-import-fetch-notes.md)), the import folder
  is a volume of the deployment. **Step 4b built 2026-12-01:** the screen for
  it in the source step; open: a real fetch and a real run on real data. **Company data built 2026-12-01:** the company page can take the company record of the
  old system (from the chosen export or fetched with a token) as a proposal for "Meine Firma", looked at field by field and saved by the person
  ([notes](spikes/0035-import-fetch-notes.md), "Company data"). Order: the screens after the first real run from the command line, so
  that they follow what that run shows.

### R – Receipts
- **Started 2026-11-26:** write-once file store (local disk, typed by
  content), receipt records with lines, duplicate detection by hash, and
  booking from a receipt so the journal entry points back to it; separate
  scope for reading document contents
  ([notes](spikes/0016-receipts-files-notes.md)). Open: extraction, intake
  channels, access log for document reads, backup of files with the database
- Intake: upload, drag and drop, phone camera (PWA),
  IMAP mailbox, MCP
- Structured e-invoices read without OCR (CII, UBL, ZUGFeRD/Factur-X,
  XRechnung, ebInterface). **First slice built 2026-12-02**
  ([ADR-0029](adr/0029-structured-e-invoices-as-receipts.md),
  [notes](spikes/0036-e-invoice-reader-notes.md)): a reader for CII, UBL 2.1
  and ebInterface 4.0 to 6.1, as XML or as the attachment of a PDF;
  `receipt.capture` proposes header, payment hints and one line per VAT
  breakdown row and keeps the run (`extraction_run`); the review page says
  where the values come from. Open: a readable view of a plain XML invoice,
  a check of the buyer, suggestions for category and tax code, a real
  e-invoice of a supplier
- OCR and extraction through provider interfaces; one local and one cloud
  profile; "no AI" mode. **Local profile built 2026-12-02**
  ([ADR-0030](adr/0030-model-extraction-and-confidence-on-review.md),
  [notes](spikes/0037-model-extraction-notes.md)): the Ollama extractor of
  spike 0009 in its own package, turned on by a setting of the
  installation, run by a job after the capture; the run and every proposed
  field are kept. Open: a first run against a real model in the product,
  OCR, a cloud provider, the choice per organization, a first run with
  Ollama on another machine and in the Docker installation
- Confidence per field, plausibility checks, duplicate detection, review
  screen with the document beside the fields. **Marks per field built
  2026-12-02** (same ADR): three levels with the reason in words, no
  number. Open: calibration, a threshold that drives anything, the place of
  a value on the document, duplicate detection by supplier and number
- Supplier rules learned from corrections
- Bank: EBICS statement retrieval; camt.053/CSV file import. **Server
  side done 2026-11-28:** bank accounts, statement upload and import
  (camt.053 and CSV), stored transactions, matching to invoices, receipts
  and entries, booking without a document, suggestions by fixed rules
  ([ADR-0020](adr/0020-bank-statements-and-matching.md),
  [notes](spikes/0030-bank-notes.md)). **Screens done 2026-11-29:** bank
  accounts, statement import with preview, transactions, matching
  ([notes](spikes/0031-web-bank-notes.md)). **Done 2026-11-29:** payments to and
  refunds from the tax office (kind `tax_office`, ADR-0020), a tax code for
  purchases without input tax (§ 12 Abs 1 Z 1 lit a UStG). Open: a real
  statement of the first user, EBICS
- Matching suggestions between bank transactions, invoices and receipts
- Not yet: watched folder, inbound mail address, card and PayPal connectors

### A – Accounting
- Cash-basis posting from confirmed matches; categories from the Austrian
  template; tax codes with resolver suggestions
- Reverse charge on purchased foreign services
- Asset register with straight-line depreciation and low-value assets
  (decided in [ADR-0028](adr/0028-asset-register.md); slice 1 built
  2026-12-02: capitalising a receipt line in the review, the register page
  `/assets` with planned depreciation; slice 2 built 2026-12-02: depreciation
  posted by year from the register, the close check, the planned
  depreciation on the overview; slice 3 built 2026-12-02: selling and
  scrapping with the disposal-year depreciation and the book value on 9210,
  undo; slice 4 built 2026-12-02: assets taken over with the remaining
  value at the carry-over date and the proposals of the import; open:
  private withdrawal (Q-56); the register as PDF and CSV built 2026-12-02
  (`asset.register_export`); asset positions of open imported years stay in
  review with a hint, built 2026-12-02)
- Private share and partly deductible expenses
- Reversal instead of edit; period closing and locks
- Not yet: flat-rate schemes, goods-received book, declining-balance
  depreciation, double-entry

### M – Money
- **Done 2026-11-29:** the overview as the first page: what waits, the VAT
  position with the unsubmitted periods and their due dates, open and
  overdue invoices, the year so far ([notes](spikes/0032-overview-notes.md)).
  Open: the position counts imported years, which have no payments to the
  tax office (comes with the carry-over); the gross method
- Dashboard: profit so far, VAT position, open items, "what belongs to the
  tax office"
- UVA per period with drill-down, internal UVA record, due-date reminder,
  XML export for FinanzOnline upload
- E 1a figures as a report with drill-down
- Monitors: Kleinunternehmer threshold, UVA frequency threshold,
  cash-register thresholds, bookkeeping threshold
- Recapitulative statement (ZM) figures as a list for manual entry in
  FinanzOnline
- Not yet: web-service submission, annual VAT return, ZM file and
  submission, income tax estimate, cash-flow forecast

### Agents
- MCP server with the MVP tool surface, scopes, propose-and-confirm,
  agent activity view, undo of agent sessions
- Interop tested with Claude Code and with a local agent running on models
  served by Ollama (which MCP-capable client that is, is settled in the
  Phase 0 spike)

### Mobile
- PWA for everything, including receipt capture with the browser camera
- Not yet: native apps

### Migration
- sevdesk import: contacts, invoices, offers, vouchers with files,
  transactions, category mapping

### Tone
- Microcopy pass in German; receipt inbox-zero state; streak for weeks with
  nothing unbooked; period progress ring. No points, no leaderboards

### Exit criteria
1. The first user's previous year, imported from sevdesk, reproduces the
   VAT returns and the E 1a figures actually filed (differences explained).
2. He runs the current year in MARIE alone for at least one full VAT period
   and files the UVA from MARIE's export.
3. An agent completes one month of receipts and matching through MCP; every
   booking was confirmed by him and appears in the audit log.
4. Benchmark report published for at least one local and one cloud profile
   on the first held-out set.
5. A tax advisor has reviewed the Austrian module's rules and form mappings.
6. Backup and restore tested on a fresh machine by someone other than the
   developer.

## Phase 2 – Austria complete

- FinanzOnline web-service submission (UVA), annual VAT return, recapitulative
  statement
- E 1a-K; flat-rate schemes (Basispauschalierung,
  Kleinunternehmerpauschalierung) with a comparison "which is better for me"
- Recurring invoices, dunning with statutory interest
- ebInterface output and invoices to federal agencies
- Watched folder; inbound mail address; more bank sources
- Second extraction pass and calibrated confidence from accumulated review
  data; benchmark comparison against commercial services
- Native capture apps for iOS and Android (scan with edge detection, offline
  queue, share-to-MARIE, inbox review, approvals, push)
- Private bookings broken down by purpose (living, insurance, tax
  payments, savings, ...), so the owner sees where private withdrawals go.
  A label on the private line, not further ledger accounts: the books and
  the tax figures stay as they are. Today a private movement is one line on
  the account with the role `private`, with the bank's text kept on the
  transaction (ADR-0020), so nothing booked until then is lost for a later
  breakdown
- Hosted offering, if decided: sign-up, billing, operator tooling,
  sub-processor documentation

## Phase 3 – Germany, then Switzerland

Germany is started early as an **interface spike** during Phase 1 (rates,
invoice rules and one form only) to prove the country module boundary. Full
module in this phase:

- Germany: cash-basis profit statement (EÜR), VAT pre-return and submission
  through the German tax interface, small-business rule, **mandatory
  e-invoice issuing** according to the German transition periods (see
  REQUIREMENTS_AT.md 10.5), retention and record-integrity rules (GoBD),
  export for tax advisors (DATEV format)
- Switzerland: VAT methods, QR-bill on invoices, Swiss franc as base
  currency, Swiss retention rules
- Requirements documents `REQUIREMENTS_DE.md` and `REQUIREMENTS_CH.md` are
  written with the same source discipline before any module code
- Multi-currency base support (needed for CH)

The German e-invoice transition dates may make an earlier start on outgoing
e-invoices for German users attractive; this is a prioritisation question for
the owner.

## Phase 4 – Europe

- Module kit: template, conformance suite and contributor guide so that
  country modules can be written by people who know the country
- Peppol sending and receiving through a service provider
- EN 16931:2026 once its syntax bindings and validation rules are available
- ViDA digital reporting for intra-EU business transactions (obligation from
  1 July 2030)
- Next countries chosen by contributor availability and e-invoicing deadlines

## Phase 5 – Double-entry

- `double_entry` posting policy, full chart templates per country, opening
  balances, balance sheet and profit-and-loss reports
- Transition assistant from cash basis
- Triggered when a real user needs it; the data model is prepared
  ([ADR-0009](adr/0009-ledger-ready-entry-model.md))

## Not planned

Payroll, inventory management, point-of-sale and cash-register functions,
payment initiation from MARIE, tax advice.
