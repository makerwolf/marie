# MARIE – Roadmap

Status: 2026-12-23. Phases are ordered by dependency, not by calendar; no
dates are promised.

How to read it: every area of phase 1 lists what is **built**, what is
**open** and what is deliberately **not in this phase**. "Built" means
implemented and covered by automated tests with dummy data. One installation
with a real move from sevdesk runs since December 2026; which single
functions were never used with real data is said where it is known. Nothing
was reviewed by a tax advisor. The reasons
behind a decision are in the [decision records](adr/README.md), the limits
of each slice in the [notes](spikes/), questions still open in
[OPEN_QUESTIONS.md](OPEN_QUESTIONS.md) and
[TAX_ADVISOR_QUESTIONS.md](TAX_ADVISOR_QUESTIONS.md).

## Guiding rule for scope

The MVP is done when **the first user (a photographer, sole proprietor in
Austria, coming from sevdesk) can run a full tax year in MARIE** and an agent
can do a month of his bookkeeping through MCP with him only confirming.
Anything not needed for that is after the MVP.

## Where the project stands

Phase 0 is done except for the points that need the first user or a third
party. Phase 1 is built in large parts: estimates, invoices, receipts, bank
statements, the VAT return, the asset register, agents through MCP, the
import from sevdesk and the deployment exist, as commands and as screens.

Built in December 2026, beside the areas below:

- The guided start: every new organization is asked whether it moves from
  sevdesk, the import proposes the start date, a set-up list on the
  overview, and the way from the import and from a new bank account to
  the bank connection
  ([ADR-0033](adr/0033-guided-start-with-the-move-from-sevdesk-and-the-bank-connection.md),
  "As built" has the limits). Never used with a real export
- The backup key and a recovery sheet in the web app: the key is created
  on the page "Sicherung" and stored sealed, the sheet with both keys is
  shown once, the scripts read the key from the database, a restore on an
  empty machine asks for it
  ([ADR-0034](adr/0034-backup-key-and-recovery-sheet-in-the-web-app.md),
  "As built" has the limits). Not tried on a real installation
- Backups and restores from the web app: a service of its own makes an
  encrypted archive on request of the page "Sicherung", the owner of the
  installation downloads it, uploads one and restores the installation
  from one
  ([ADR-0034](adr/0034-backup-key-and-recovery-sheet-in-the-web-app.md),
  amendment of 2026-12-19 with its limits). Not tried on a real
  installation. The page shows how the storage is used, and old backups
  are removed after a number of days if the owner sets one (amendment of
  2026-12-30)
- Updates from the web app: the server looks for the newest release on
  GitHub, the owner of the installation starts the update on the page
  "Aktualisierung", and a service on the host installs it with `update.sh`;
  no container gets Docker
  ([ADR-0064](adr/0064-updates-from-the-web-app.md), "As built" has the
  limits). Never run on a real installation
- Several files per receipt: pages and attachments, arranged, merged and
  split off, also added after the booking; several photos uploaded as one
  receipt, page after page on a phone
  ([ADR-0065](adr/0065-several-files-of-a-receipt.md), "As built" has the
  limits). Never tried on a real phone
- One PDF with several invoices: a proposal of the pages of each, a split
  into receipts that share the file
  ([ADR-0066](adr/0066-one-file-with-several-documents.md), "As built" has
  the limits). Never tried through the server with a real file
- Documents of closed imported years can be found: an archive of issued
  invoices with their original PDF, filled by the import or afterwards;
  tabs and text search for receipts
  ([ADR-0067](adr/0067-documents-of-closed-years-can-be-found.md), "As
  built" has the limits). Never run with a real export
- Money in and money out on the overview: figures and a chart over a period,
  with filters and the year before
  ([ADR-0069](adr/0069-money-in-and-out-on-the-overview.md), "As built" has
  the limits). Never run with real books
- Tax the recipient owes (intra-Community acquisition, reverse charge): a code
  per rate and without deduction, and the tax of unpaid purchases booked in
  the period in which it arises
  ([ADR-0070](adr/0070-tax-owed-by-the-recipient-is-booked-when-it-arises.md),
  "As built" has the limits). Never run with real books
- Contact persons of a contact (a person or a department with an address of
  its own), and the contact's address for e-invoices and buyer reference
  ([ADR-0071](adr/0071-contact-persons-and-electronic-addresses.md), slices
  1 to 4): a document names its person and the customer's reference, both
  are printed and stand in the e-invoice with the buyer's electronic
  address, sending proposes the recipients from them, and the import from
  sevdesk brings persons and further addresses, with a catch-up. Never run
  with a real export
- Charges and foreign amounts in the bank's text: a receipt or invoice that
  adds up with the charges the bank names is proposed and booked with them,
  and a foreign-currency receipt is found by its amount in the text
  ([ADR-0020](adr/0020-bank-statements-and-matching.md), the parts of
  2026-12-23)
- Clear matches booked by themselves, as a setting that is off by default,
  and very likely matches in the bank list
  ([ADR-0020](adr/0020-bank-statements-and-matching.md), amendment of
  2026-12-20). Never run with a real bank file
- A title of invoices and estimates, taken over from the old system
  ([ADR-0068](adr/0068-title-of-a-document.md))
- The asset register of sevdesk fills the form that takes an asset over, and
  further lists of the old system are kept in the export
  ([ADR-0028](adr/0028-asset-register.md),
  [notes](spikes/0035-import-fetch-notes.md)). Never run with a real export
- An app for macOS: MARIE in a window with tabs, the menu bar symbol and the
  server control of the former helper ([macos/README.md](../macos/README.md),
  [ADR-0072](adr/0072-desktop-app-for-macos.md), slice 1). Tried by the owner
  (2026-12-27). Published with updates (slice 2) since `2026.12.0-alpha.8`
  (2026-12-27); an update from one version to the next was not seen yet. Scanning with the iPhone (slice 3) is built and was used
  by the owner (2026-12-27). Open: notifications (slice 4)
- "MARIE" in the share menu of the Mac: a receipt goes from Mail, the Finder or
  another app into the inbox
  ([ADR-0072](adr/0072-desktop-app-for-macos.md), "As built (share menu)"). Used
  by the owner with an attachment of Mail (2026-12-27)
- An app for iPhone and iPad: scans receipts page by page, sends them to the
  inbox also after a time without a connection, and shows the rest of MARIE
  as the web app ([ios/README.md](../ios/README.md),
  [ADR-0078](adr/0078-app-for-ios-scans-receipts-first.md), slice 1). Used by
  the owner for scanning on an iPhone (2026-12-29)
- Restore during the first-run setup of a new machine, with the two keys of
  the recovery sheet
  ([ADR-0034](adr/0034-backup-key-and-recovery-sheet-in-the-web-app.md),
  amendment of 2026-12-20). Used once to move a real installation (2026-12-20)

What stands between this state and the MVP, in this order:

1. **Real data.** The import of the real export and the bank fetch ran on
   the installation of the first user (2026-12-17); the totals were not
   compared with the filed figures, and no real statement file went
   through the import. The installation runs on a real Proxmox VM since
   2026-12-20 ([notes](spikes/0033-deployment-notes.md)).
2. **The tax advisor.** The Austrian rules and form mappings are
   unreviewed; several rules in the code are marked as assumptions.
3. **The year-end**
   ([ADR-0051](adr/0051-year-end-for-cash-basis-accounting.md), five
   slices). Built on 2026-12-12: the E 1a figures as a report (slice 1)
   the screen for closing a year with its checklist (slice 2) and the
   monitors for thresholds on the overview (slice 4); the private share
   of a receipt line (slice 3) and the recapitulative statement as a
   list (slice 5). Open: the private use of an asset (Q-56).
4. **What makes daily use comfortable.** Intake by mail and
   phone camera, supplier rules, reminders.

## Phase 0 – Foundations and spikes

Purpose: remove the biggest unknowns before feature work.

| Item | State | Open |
|---|---|---|
| Decisions | Done: ADRs 0001 to 0015 accepted | The points still to decide in [OPEN_QUESTIONS.md](OPEN_QUESTIONS.md), section 2 |
| Repository | Done 2026-11-25: monorepo, licence, checks for boundaries, files and licences, command layer, country module interface with conformance suite | |
| Hybrid invoice | Done 2026-11-25: valid PDF/A-3b with valid EN 16931 XML, produced in TypeScript ([spike 0001](spikes/0001-hybrid-invoice.md)) | |
| MCP | Done 2026-11-25: command layer over Streamable HTTP, scopes and confirmation enforced, embedded OAuth server with code + PKCE ([0002](spikes/0002-mcp-server.md), [0003](spikes/0003-oauth-server.md)) | A trial with Claude Code and with a client for Ollama-served models |
| sevdesk | Done 2026-11-25: read-only export through the API, kept local ([0005](spikes/0005-sevdesk-export.md)) | |
| FinanzOnline | File generation done 2026-11-25: U 30 XML for periods from 07/2026, valid against the BMF XSD ([0004](spikes/0004-finanzonline-uva.md)) | Test transmission by the first user |
| Benchmark seed | Harness, 20 synthetic receipts, a private set with unverified labels, a review tool, a first Ollama extractor ([0006](spikes/0006-bench-seed.md) to [0009](spikes/0009-ollama-extractor.md)) | The hand check of the labels, dummy receipts derived from real layouts, OCR grounding for scans |
| EBICS | Closed 2026-12-04: not available at a fair price (EUR 99 and EUR 34 per month at the first user's bank); the file import is the bank connection ([ADR-0031](adr/0031-no-ebics-file-import-is-the-bank-connection.md)) | |
| Tax advisor review | Not started; own research with sources done ([notes](spikes/0030-tax-advisor-research-notes.md)) | Sending the questions, the first user's tax classification |

## Phase 1 – MVP (Austria)

### Foundation

Built:
- Persistence on PostgreSQL with tenancy, audit log, ledger entries and
  pending actions ([ADR-0016](adr/0016-persistence.md),
  [notes](spikes/0010-persistence-notes.md))
- One command layer for the web app, the HTTP API and MCP; the HTTP API and
  its client are generated from the command registry
  ([notes](spikes/0018-http-api-sign-in-notes.md))
- Sign-in with password and mandatory TOTP, server-side sessions, first-run
  setup; TOTP secrets and signing keys encrypted at rest
- Write-once file store, upload and download, an access log for every
  document read ([notes](spikes/0016-receipts-files-notes.md))
- The web app ([ADR-0018](adr/0018-web-app-first-slice.md),
  [notes](spikes/0019-web-shell-notes.md)): shell with command palette,
  German (Austria) and English, light and dark, tested in a real browser
- Themes ([ADR-0061](adr/0061-themes-as-files-of-the-person.md)): a theme
  is a file of colours that belongs to the person, checked for contrast on
  upload; four built-in themes; the editor is open
- Tax profile as dated history, validated against the country module;
  rules are chosen by date ([ADR-0017](adr/0017-rules-by-date-and-imported-years.md),
  [notes](spikes/0012-cash-basis-posting-notes.md))
- The Austrian module answers for 2025 to 2027; forms not published yet
  are carried over and marked, the year end is warned of in advance
  ([notes](spikes/0041-knowledge-2027-notes.md))
- Docker Compose deployment for macOS on Apple silicon and a Debian VM on
  Proxmox, with backup, restore, update and optional HTTPS
  ([DEPLOYMENT.md](DEPLOYMENT.md), [notes](spikes/0033-deployment-notes.md))

Open:
- Passkeys
- More than one person per organization and the tax advisor access
  ([ADR-0048](adr/0048-tax-advisor-access.md)): invitations and the two
  advisor levels, the list of what a member did and inquiries with a
  counter, mail, marks in the lists and hints, the handover package and the
  booking file for RZL with the advisor's own chart of accounts
  ([ADR-0080](adr/0080-booking-file-for-rzl-with-the-advisors-own-chart.md),
  no file read by RZL yet) are built; open, in this order: a trial run in
  RZL; BMD; web push; the lists of the package as PDF
- The guided switch between Kleinunternehmer and standard VAT; correcting a
  period of the tax profile
- The complete export of an organization (the handover package of
  ADR-0048 is its first form)
- A public certificate and other reverse proxies than Tailscale, TrueNAS,
  images from a registry

### E – Estimates

Built ([notes](spikes/0028-estimates-notes.md)):
- Estimates with their own number series and PDF, a valid-until date,
  accepted or declined
- Converted to an invoice draft that links back; duplicated into a new draft
- Sending by e-mail ([notes](spikes/0029-logo-mail-notes.md))
- Screens: list, editor with live preview, the issued estimate

Open: the non-binding clause and the warning for estimates to consumers.

Not in this phase: online acceptance by the customer, e-signature.

### I – Invoices

Built ([notes](spikes/0024-invoices-notes.md),
[screens](spikes/0025-web-invoices-notes.md)):
- Organization profile with logo, contacts
- Drafts with totals computed on the server, an editor that follows the
  layout of the printed document, live PDF preview
- Issuing: mandatory contents of § 11 UStG checked by the country module,
  gapless numbers, a frozen snapshot, PDF/A-3 with embedded EN 16931 XML,
  stored write-once
- Cancellation documents; payments booked under cash basis with the invoice
  linked; refunds in the period of the refund
  ([ADR-0021](adr/0021-tax-period-of-corrections.md))
- Reopening an issued invoice under a policy the organization chooses, with
  every revision kept and a protocol per invoice
  ([ADR-0019](adr/0019-reopening-issued-invoices.md),
  [notes](spikes/0026-invoice-reopen-notes.md))
- Advance and final invoices: the final invoice deducts what was received
  per tax rate and settles its advance invoices
  ([ADR-0023](adr/0023-advance-and-final-invoices.md)). For taxation by
  received payments only
- Money beyond an invoice: an ordinary invoice deducts a part of an
  advance invoice, several invoices use one up; an overpayment is kept as
  income or as a credit of the customer (a paid advance invoice, started
  from the bank page); the sevdesk import takes an overpaid document up
  to its open amount
  ([ADR-0047](adr/0047-overpayment-and-customer-credit.md))
- The sevdesk import takes a purchase with a private part (a receipt of
  the business lines and a private withdrawal on one bank transaction)
  and a transfer to the tax office for VAT and income tax (one booking
  with parts)
  ([ADR-0049](adr/0049-vouchers-with-two-kinds-of-lines-in-the-import.md))
- Sending by e-mail from the organization's own mail server, with a
  delivery record
- Open and overdue invoices on the overview
- An items catalogue ([ADR-0036](adr/0036-items-catalogue.md))
- "Zahlen mit Code", an optional payment code on invoices
  ([ADR-0039](adr/0039-scan-to-pay-code-on-invoices.md))
- Contact persons, the address for e-invoices and the customer's reference
  ([ADR-0071](adr/0071-contact-persons-and-electronic-addresses.md))

Open:
- The VAT-ID check against the EU service (today the format only)
- A change of the tax rate between advance and supply (refused today); the
  cancellation document of a final invoice; the legal points of Q-52
- Invoices in a foreign currency
  ([ADR-0026](adr/0026-foreign-currency.md) covers incoming receipts only)
- Layouts of outgoing documents with an editor: fonts, places of the
  elements, table columns, footer, several layouts per organization; an
  issued document keeps the look of its issue day
  ([ADR-0050](adr/0050-document-layouts.md)). Built 2026-12-11 (slice 1):
  the layout as data with its check, six fonts with Latin Extended, the
  renderer drawing from a layout, the commands `layout.*`, the layout
  frozen in an issued document; (slice 2) the page "Layouts" with the
  editor: properties panel, the real PDF of a sample document as the
  preview, versions; (slice 3) frames over the page: logo, contact block,
  payment code and footer columns are dragged to their places; (slice 4)
  a free position in millimetres per element in letterhead and footer,
  with the overlap checks and a warning at issue when content does not
  fit; (slice 5) own table columns per document kind, and the layout
  chosen on the draft of an invoice or estimate; (slice 6, begun) a
  letter paper (PNG or JPEG) as the background of a layout, a default
  layout per contact, own fonts (TTF or OTF, checked at upload), free
  text fields and further images (signature, seal), a layout as a file
  (export and import, own fonts named only); since 2026-12-15 a type size
  per block and a free frame for the block with the number and the dates.
  Open in slice 6: other
  paper sizes; a letter paper as PDF

Not in this phase: recurring invoices, dunning, Peppol, invoices to federal
agencies.

### R – Receipts

Built:
- Inbox with upload and drag and drop, duplicate detection by file hash, a
  review screen with the document beside the fields and the amounts
  computed on the server, booking with a preview; the journal entry points
  back to the receipt ([notes](spikes/0020-web-receipts-notes.md))
- Structured e-invoices read without OCR: CII, UBL 2.1 and ebInterface 4.0
  to 6.1, as XML or as the attachment of a PDF
  ([ADR-0029](adr/0029-structured-e-invoices-as-receipts.md),
  [notes](spikes/0036-e-invoice-reader-notes.md))
- Extraction by a local model through Ollama, run as a job after the
  capture; a mark per field in three levels with the reason in words
  ([ADR-0030](adr/0030-model-extraction-and-confidence-on-review.md),
  [notes](spikes/0037-model-extraction-notes.md)); set up per
  organization on the page "Einstellungen, Belegerkennung", with a hint
  where it is missing
  ([ADR-0056](adr/0056-extraction-set-up-in-the-web-app.md))
- Receipts in a foreign currency without tax on the document, with stored
  exchange rates ([ADR-0026](adr/0026-foreign-currency.md),
  [notes](spikes/0034-foreign-currency-receipts-notes.md))
- Expense vouchers in a foreign currency from the old system; open years
  by the person's choice
  ([ADR-0041](adr/0041-import-of-foreign-currency-vouchers.md))
- Draft vouchers of the old system come in as receipts in review, with
  their original file ([ADR-0042](adr/0042-draft-vouchers-come-in-as-receipts-in-review.md))
- Recurring vouchers of the old system become receipt series; their
  receipts show the series and its document
  ([ADR-0043](adr/0043-receipt-series-for-recurring-vouchers.md))
- Recurring receipts made in MARIE: templates by date, receipts appear on
  the due day, running templates of the old system keep recurring
  ([ADR-0044](adr/0044-recurring-receipts-made-in-marie.md), slice 1)

- Local text recognition of scans and photos, to check what the model read
  ([ADR-0059](adr/0059-local-text-recognition-for-scans.md),
  [notes](spikes/0045-local-ocr-notes.md)); run over 11 real receipts, counts only
- PDFs with text, scans and photos read by rules, without a model or beside
  one ([ADR-0060](adr/0060-reading-text-pdfs-without-a-model.md))
- An external service with an OpenAI-compatible API, after the owner's
  consent ([ADR-0063](adr/0063-a-second-provider-for-reading-receipts.md))
- Proposals for category and tax code, from the history of the supplier, the
  document and the model ([ADR-0057](adr/0057-proposals-for-category-and-tax-code.md))
- Upload by an agent, and download of stored documents (receipts, issued and
  archived invoices, series): a short-lived address instead of Base64 through the model
  ([ADR-0073](adr/0073-files-from-an-agent-by-upload-address.md), slices 1 and 3)
- Duplicates recognised by number, date and amount
  ([ADR-0062](adr/0062-duplicate-receipts.md), slice 1)

Open:
- Calibrated confidence, the place of a value on the document
- Supplier rules a person sets
- Intake by phone camera and IMAP mailbox
- A readable view of a plain XML invoice; a real e-invoice of a supplier

Not in this phase: watched folder, inbound mail address.

### Bank

Built ([ADR-0020](adr/0020-bank-statements-and-matching.md),
[notes](spikes/0030-bank-notes.md), [screens](spikes/0031-web-bank-notes.md)):
- Bank accounts; statement import from camt.053 and CSV with a preview;
  several camt.053 files at once, imported oldest period first (2026-12-04)
- Matching of transactions to invoices, receipts and entries, with
  suggestions by fixed rules; booking without a document
- Payments to and refunds from the tax office, split into VAT, charges on
  VAT, income tax and its charges; recognised by name, IBAN and the codes
  of the remittance as a proposal; set-offs on the tax account without a
  bank movement ([ADR-0035](adr/0035-payments-on-the-tax-account.md))
- Several documents on one transaction (a settlement), as a command and
  on the bank page: several invoices in one sum, an invoice set off
  against a receipt, a deducted fee, a pay-out less fees; a preview
  before booking; every part shown on the transaction, the entry, the
  invoice and the receipt; proposals of open invoices that the
  remittance names or that sum to the amount of a customer's payment
  (2026-12-12,
  [ADR-0025](adr/0025-settlements-on-one-bank-transaction.md))

- Optional, off by default: the fetch of booked transactions through
  the organization's own YAXI account (key entered on a settings page),
  for banks with a redirect: connect,
  fetch by hand and twice a day, renew
  ([ADR-0032](adr/0032-optional-fetch-of-bank-transactions-through-yaxi.md),
  [notes](spikes/0040-yaxi-notes.md)). In use with a real account since
  December 2026
- The same fetch through Erste Connect, the bank's own API for business
  accounts at Erste Bank and Sparkassen, beside YAXI
  ([ADR-0077](adr/0077-erste-connect-as-a-second-bank-fetch.md),
  [notes](spikes/0047-erste-connect-notes.md)). Never used with the bank yet,
  not even its sandbox

Open:
- The account information of the tax account from FinanzOnline (field
  `ATEXT`: tax type and period per booking) to split payments exactly and
  to find set-offs (ADR-0035, next slice)
- A real statement file of the first user through the import (the parser read
  one camt.053 file of the real account on 2026-12-04)

Not in this phase: card and PayPal connectors.

### A – Accounting

Built:
- The Austrian chart for cash-basis accounting (every category feeds one
  E 1a line) and tax codes with their U 30 lines, among them reverse
  charge, intra-community acquisition and non-deductible input tax
  ([notes](spikes/0011-at-chart-tax-codes-notes.md))
- Cash-basis posting: a paid expense or received income becomes a balanced
  entry with its VAT lines and tax point
- Reversal instead of edit (a button and preview dialog in the web app
  since 2026-12-09, [notes](spikes/0042-journal-reverse-notes.md))
- The asset register ([ADR-0028](adr/0028-asset-register.md)):
  capitalising a receipt line, straight-line depreciation posted by year,
  low-value assets, selling and scrapping, assets taken over from the old
  system, the register as PDF and CSV

- Closing a year in the web app (ADR-0051 slice 2, built 2026-12-12): a
  checklist of what must and what should be done before (depreciation,
  drafts, receipts, bank, VAT periods, inquiries), the close with the
  year typed, and a lock in the database. A closed year has no way back
  (Q-71)

- The private share of an expense (ADR-0051 slice 3, built 2026-12-12):
  a share on a receipt line splits the line at booking into the business
  part with its input tax and the private part on the private account;
  the page "Privat" lists it; a category can carry a default share that
  fills the line and that the line may change; a category for the work
  room at home (E 1a line 9275)

- A line and an item have a name and a formatted description
  ([ADR-0054](adr/0054-name-and-formatted-description-of-a-line.md),
  built 2026-12-13): bold, italic, underline, three sizes, colour and
  lists in an own stored structure; drawn in the PDF, plain text in the
  e-invoice; the sevdesk import translates the old system's HTML.
- A period, amount and direction filter on the lists
  ([ADR-0053](adr/0053-period-filter-for-lists.md), built 2026-12-13):
  one filter bar on receipts, invoices, estimates, bank, journal,
  "Privat", inquiries and the access log, with presets, a named month or
  quarter and own days in the URL; payment or supply date as a second
  choice on receipts and invoices; order by the chosen date; amount
  from–to without sign (also on the asset register), incoming/outgoing on
  bank, deposit/withdrawal on "Privat", an amount in the search, and
  links from a VAT period to its receipts and invoices

- Settings page "Kategorien" (ADR-0052, built 2026-12-12): the expense
  categories in one list, the default private share of each to set,
  change and remove, and for an own or imported category the category it
  counts under in the annual report, to choose, change and take back

Open:
- Creating, renaming and archiving a category in the web app; income
  categories on the page "Kategorien"
- A private share for reverse-charge purchases, in receipt series and in bank bookings
  without a receipt
- Private use and private withdrawal of an asset (waits for Q-56)
- The review of chart, tax codes and tax points by the tax advisor

Not in this phase: flat-rate schemes, goods-received book,
declining-balance depreciation, double-entry.

### M – Money

Built:
- The profit by the gross or net method of the tax profile; a change of
  method only between years and before the first posting (ADR-0035)
- The overview as the first page: what waits, the VAT position with the
  unsubmitted periods and their due dates, open and overdue invoices, the
  year so far ([notes](spikes/0032-overview-notes.md))
- The VAT return (U 30) per month or quarter from the posted ledger, with
  drill-down to entries and receipts and the XML file for FinanzOnline for
  periods from 07/2026 ([notes](spikes/0014-uva-report-notes.md),
  [screens](spikes/0021-web-vat-notes.md))
- Stored filings: a prepared return is a snapshot, a submitted one locks
  its period until a correction is started
  ([notes](spikes/0015-filings-notes.md)); due dates per period, overdue
  periods marked
- Private money ([ADR-0040](adr/0040-private-withdrawals-deposits-and-income-tax.md);
  built 2026-12-07): withdrawals, deposits and income tax booked by the
  import (open and closed years) and proposed in bank matching by the
  owner's private IBANs; the page "Privat" per year with CSV

- The E 1a as a report (ADR-0051 slice 1, built 2026-12-12): the page
  "Jahresabschluss" shows every Kennzahl of a year with the year before,
  down to the single booking and its receipt or invoice; the correction
  9280 for hospitality; the net presentation under the gross method; what
  lands in no line, with a category an own or imported account can count
  as; the basic allowance as a proposal; PDF and CSV. For typing into
  FinanzOnline, nothing is transmitted. E 1a 2026 and 2027 are `assumed`
- Monitors on the overview (ADR-0051 slice 4, built 2026-12-12): the
  Kleinunternehmer limit, the VAT return period, the cash register and
  bookkeeping limits, each with its figure, the distance to the limit,
  what follows and what the figure does not know
- The recapitulative statement (ZM) as a list for typing in (ADR-0051
  slice 5, built 2026-12-12): per period the customer's VAT id, the kind
  and the sum in whole Euro with the invoices behind it, problems and
  corrections of earlier periods, CSV; the tax code for intra-Community
  supplies of goods

Open:
- Private withdrawals from the cash box
- A reminder before a due date; the tax number on the organization
- The test transmission in FinanzOnline

Not in this phase: submission by web service, annual VAT return, ZM file,
income tax estimate, cash-flow forecast.

### Agents

Built ([notes](spikes/0022-mcp-on-real-sign-in-notes.md),
[screens](spikes/0023-web-approvals-notes.md)):
- The MCP endpoint and the OAuth server in the real server, on the human
  sign-in, with stored, revocable grants and scopes per command
- Propose and confirm: approvals with previews in the web app
- Connected agents with their activity; sign-in and consent pages in
  German and English

Open:
- A trial with Claude Code against the server with real sign-in, and with
  a local agent on Ollama-served models
- Undo of an agent session

### Migration from sevdesk

Built ([notes](spikes/0017-import-sevdesk-notes.md)):
- A manifest that seals the export; a dry run with a report of reason codes
- Closed years as booked: archived accounts, receipts with their original
  files, entries reconstructed per payment; the years are closed and
  excluded from filings
  ([ADR-0017](adr/0017-rules-by-date-and-imported-years.md))
- Open years as ordinary years with mapped accounts
  ([ADR-0022](adr/0022-open-years-from-another-system.md)): issued
  invoices with their original PDF and their payments, cancellations of
  unpaid invoices, advance invoices
- Estimates of every year as issued estimates with their original PDF and
  status (issued, accepted, declined) and their link to the invoices of
  open years made from them; the estimate number series continues after
  the old numbers
- Contacts; periods filed in the old system recorded as filed elsewhere
- The carry-over into the first MARIE year
  ([ADR-0027](adr/0027-carry-over-into-the-first-marie-year.md)): opening
  balances of bank accounts and the cash box, the VAT of the old time by
  period, assets with their remaining value
- The import in the web app ([ADR-0024](adr/0024-import-in-the-web-app.md)):
  a draft on the server, source and years, the three mapping screens, the
  documents that fall out decided one by one, the run as a background job;
  the server can fetch the export with a token a person types in
  ([notes](spikes/0035-import-fetch-notes.md))
- The company record of the old system as a proposal for the company page
- Proposals in the account and invoice mappings
  ([ADR-0038](adr/0038-proposals-for-the-import-mappings.md), slice 1):
  proposal and decision with their origin, the standard table of sevdesk's
  built-in Austrian accounts (draft, not checked by the owner), grouped
  confirmation, mapping file version 2; slice 3: the vehicles of the
  organization and the tax code they decide; slice 2: an external agent
  proposes with reasons, the person confirms each row

Open:
- The owner's check of the standard table (ADR-0038); an agent helping
  with a real export
- The comparison of the totals of the real run with the filed figures
- Partial and final invoices, cancellations of paid invoices, credits and
  the opening entry of the old system
- Settlements with part payments or fees; revenue vouchers and invoices in
  a foreign currency
- The country of a contact
- Order confirmations and delivery notes
- The correction of a period filed in the old system

### Mobile

Open: the PWA, with receipt capture through the browser camera.

Not in this phase: native apps (the app for iOS came all the same, 2026-12-29).

### Tone

Open: a microcopy pass in German; the inbox-zero state of the receipt
inbox; a streak for weeks with nothing unbooked; a progress ring per
period. No points, no leaderboards.

### Exit criteria

None is met yet.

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
- The app for iOS further ([ADR-0078](adr/0078-app-for-ios-scans-receipts-first.md); slice 1,
  scanning, is built): share-to-MARIE, approvals, push; a native editor for
  invoices and estimates
- A calculator: a project told in words becomes an estimate draft, with the
  configured local model or a server of the operator's choice; a command of
  the server, for the app, the web app and agents. Proposed in
  [ADR-0079](adr/0079-calculator-from-a-told-project-to-an-estimate-draft.md);
  the units it needs (m², m, kg, own names, …) are built (2026-12-30), and
  so is the benchmark ([plan](spikes/0048-calculator-benchmark-plan.md)): with
  a changed contract between model and code a local model passes since
  2026-12-30 when it sees the items, none does without them
  ([results](spikes/0048-calculator-benchmark-results/README.md)). Tables,
  commands, job, setting and consent, the page in the web app and the warning
  for estimates to consumers and telling a project in the app for iPhone are
  built (2026-12-30); open: a try with a real microphone and a real model
- A native app for Android (scan with edge detection, offline queue)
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
