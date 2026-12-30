# Architecture Decision Records

One file per decision, numbered, never rewritten after acceptance. A changed
decision gets a new ADR that supersedes the old one.

Status values: `Accepted` (decided by the project owner), `Proposed`
(recommended by the planning work, waiting for the owner's decision),
`Superseded by ADR-xxxx`.

| No. | Title | Status |
|---|---|---|
| [0001](0001-web-app-client-server.md) | Server-based web app | Accepted |
| [0002](0002-self-hosting-first-tenant-ready.md) | Self-hosting first, tenant-ready from day one | Accepted |
| [0003](0003-license-eupl-1-2.md) | Licence: EUPL-1.2 | Accepted |
| [0004](0004-target-platforms.md) | Target platforms: browser and PWA in the MVP, native apps after | Accepted |
| [0005](0005-vat-scope-mvp.md) | MVP covers small-business exemption and standard VAT | Accepted |
| [0006](0006-bank-connection-ebics.md) | Bank connection via EBICS and file import | Accepted (points 1 to 3 amended by ADR-0031) |
| [0007](0007-ai-provider-no-default.md) | No default AI provider; the user chooses | Accepted |
| [0008](0008-country-modules.md) | Country modules behind a fixed interface | Accepted |
| [0009](0009-ledger-ready-entry-model.md) | Entry model that can grow into double-entry | Accepted |
| [0010](0010-immutability-and-audit-log.md) | Immutable documents and entries, append-only audit log | Accepted |
| [0011](0011-one-command-layer-for-ui-and-mcp.md) | One command layer for UI, API and MCP | Accepted |
| [0012](0012-mcp-server-transport-and-auth.md) | MCP server: Streamable HTTP and OAuth | Accepted |
| [0013](0013-document-pipeline.md) | Document pipeline: structured data first, then OCR and model extraction | Accepted |
| [0014](0014-receipt-benchmark.md) | Receipt benchmark as release gate | Accepted |
| [0015](0015-tech-stack.md) | Tech stack | Accepted |
| [0016](0016-persistence.md) | Persistence on PostgreSQL with integrity rules in the database | Accepted |
| [0017](0017-rules-by-date-and-imported-years.md) | Rules by date, form mappings by form version, earlier years imported as booked | Accepted (points 5 and 6 amended by ADR-0022) |
| [0018](0018-web-app-first-slice.md) | Web app, HTTP API and human sign-in: shape of the first slice | Accepted |
| [0019](0019-reopening-issued-invoices.md) | Issued invoices can be reopened under a policy; every version is kept | Accepted |
| [0020](0020-bank-statements-and-matching.md) | Bank statements by file import, and matching them to invoices and receipts | Accepted |
| [0021](0021-tax-period-of-corrections.md) | The tax period of corrections: change of the consideration or error | Accepted |
| [0022](0022-open-years-from-another-system.md) | Years from another system come in closed or open; bank data and a sealed export come with them | Accepted |
| [0023](0023-advance-and-final-invoices.md) | Advance invoices and final invoices | Accepted |
| [0024](0024-import-in-the-web-app.md) | The import from another system in the web app, with a screen for the documents that fall out | Accepted |
| [0025](0025-settlements-on-one-bank-transaction.md) | A settlement: one bank transaction for several documents, set off against each other, in one entry | Accepted |
| [0026](0026-foreign-currency.md) | Documents in a foreign currency: two Euro amounts, one for VAT and one for the money that moved | Accepted |
| [0027](0027-carry-over-into-the-first-marie-year.md) | The carry-over into the first year MARIE keeps: opening entries, the VAT of the old time, assets taken over | Accepted |
| [0028](0028-asset-register.md) | The asset register: capitalised purchases, straight-line depreciation by year, low-value assets, disposal | Accepted |
| [0029](0029-structured-e-invoices-as-receipts.md) | Structured e-invoices as receipts: read from the file, proposed for review | Accepted |
| [0030](0030-model-extraction-and-confidence-on-review.md) | Extraction by a local model, and what the review page says about each field | Accepted; section 2 replaced by [0056](0056-extraction-set-up-in-the-web-app.md) |

## Template

```markdown
# ADR-NNNN: Title

- Status: Proposed | Accepted | Superseded by ADR-xxxx
- Date: YYYY-MM-DD
- Decided by: who

## Context
## Decision
## Consequences
## Alternatives considered
```
| [0031](0031-no-ebics-file-import-is-the-bank-connection.md) | No EBICS; the file import is the bank connection | Accepted |
| [0032](0032-optional-fetch-of-bank-transactions-through-yaxi.md) | An optional fetch of bank transactions through YAXI | Accepted |
| [0033](0033-guided-start-with-the-move-from-sevdesk-and-the-bank-connection.md) | A guided start: the move from sevdesk first, then the bank connection | Accepted |
| [0034](0034-backup-key-and-recovery-sheet-in-the-web-app.md) | The backup key and a recovery sheet in the web app | Accepted (built) |
| [0035](0035-payments-on-the-tax-account.md) | Payments on the tax account and the VAT treatment of the profit | Accepted (built) |
| [0036](0036-items-catalogue.md) | An items catalogue as a template for document lines | Accepted (built) |
| [0037](0037-discount-on-the-whole-document.md) | A discount on the whole document | Accepted, built |
| [0038](0038-proposals-for-the-import-mappings.md) | Proposals for the import mappings | Accepted, slices 1 to 3 built |
| [0039](0039-scan-to-pay-code-on-invoices.md) | "Zahlen mit Code": an optional payment QR code on invoices that a banking app reads as a transfer | Accepted, built |
| [0040](0040-private-withdrawals-deposits-and-income-tax.md) | Private withdrawals, private deposits and income tax are booked and can be evaluated | Accepted, built |
| [0041](0041-import-of-foreign-currency-vouchers.md) | Vouchers in a foreign currency come in from the old system; for open years the person chooses the conversion | Accepted, built |
| [0042](0042-draft-vouchers-come-in-as-receipts-in-review.md) | Draft vouchers of the old system come in as receipts in review | Accepted, built |
| [0043](0043-receipt-series-for-recurring-vouchers.md) | Recurring vouchers of the old system become receipt series | Accepted, built |
| [0044](0044-recurring-receipts-made-in-marie.md) | Recurring receipts made in MARIE | Accepted, slices 1 to 5 built |
| [0060](0060-reading-text-pdfs-without-a-model.md) | PDFs with a text layer are read by rules, without a model: only values the document itself confirms, also with the extraction off, the model beside them | Accepted, slices 1 to 4 built (slice 4: scans and photos through the local text recognition) |
| [0058](0058-agent-guides-served-by-the-mcp-server.md) | Agent guides (basics, booking, import) are served by the MCP server: server instructions, resources, prompts and `guide.read`, shipped with the image, checked against the registry | Accepted |
| [0059](0059-local-text-recognition-for-scans.md) | Local text recognition (PP-OCRv5 in WebAssembly) reads scans and photos a second time, to check the values of the model; since ADR-0060 slice 4 the rules read its text too, also without a model | Accepted, built, section 1 changed 2026-12-17 |
| [0057](0057-proposals-for-category-and-tax-code.md) | Proposals for the lines of a receipt: a line from the totals when the tax breakdown is missing, the category from the subject of the document before the supplier history, the tax code from the history or the category's default, never from the rate alone | Accepted, built except assigning for e-invoices |
| [0056](0056-extraction-set-up-in-the-web-app.md) | Extraction is set up in the web app, per organization: three states, changed by the owner, a check of the address before storing, a hint where it is missing; the variables of ADR-0030 are gone | Accepted, built |
| [0054](0054-name-and-formatted-description-of-a-line.md) | A line and an item have a name and a formatted description: an own stored structure (no HTML), bold, italic, underline, three sizes, colour and lists; plain text in the e-invoice; issued documents stay as they are | Accepted, built |
| [0055](0055-one-toolbar-for-search-and-filters.md) | One toolbar for search and filters over a list | Accepted, built |
| [0053](0053-period-filter-for-lists.md) | A period, amount and direction filter for lists: presets and own days in the URL, the date that decides the VAT period as a second choice, order by the chosen date; amount from–to without sign, incoming/outgoing on bank and "Privat", an amount in the search | Accepted, built 2026-12-13 |
| [0052](0052-settings-page-for-categories.md) | A settings page for categories: the default private share per expense category and the place of an own category in the annual report, in one list | Accepted, built |
| [0045](0045-income-receipts.md) | Income receipts: a receipt has a direction | Accepted, all four slices built |
| [0046](0046-exempt-supplies.md) | Tax codes for exempt supplies of § 6 Abs 1 UStG | Accepted, built |
| [0047](0047-overpayment-and-customer-credit.md) | Money received beyond an invoice: the import caps the payment, any invoice deducts an advance invoice in parts, a credit is a paid advance invoice | Accepted, built |
| [0048](0048-tax-advisor-access.md) | Tax advisor access: members by invitation, two advisor levels, inquiries as records, a handover package instead of a live interface | Accepted, slices 1 to 3 built |
| [0049](0049-vouchers-with-two-kinds-of-lines-in-the-import.md) | The import takes a purchase with a private part (receipt and private withdrawal on one bank transaction) and a tax office payment for several taxes (one booking with parts) | Accepted, built |
| [0050](0050-document-layouts.md) | Layouts of outgoing documents: areas with places and free position per element, required elements locked, the layout version in the snapshot, the real PDF as the editor's preview | Accepted, slices 1 to 5 built, slice 6 begun |
| [0051](0051-year-end-for-cash-basis-accounting.md) | The year-end of cash-basis accounting: the E 1a as a report, closing a year, private shares, monitors, the recapitulative statement | Accepted, slices 1 to 5 built |
| [0061](0061-themes-as-files-of-the-person.md) | Themes are files of colours that belong to the person: light and/or dark palette, contrast checked on upload, the choice stored with the person, routes of the person instead of commands, four built-in themes | Accepted, slice 1 built (the editor of slice 2 is open) |
| [0062](0062-duplicate-receipts.md) | Duplicate receipts: signals of different strength (same file, same number, same values, later a picture fingerprint), computed when a receipt is read, shown as a warning | Accepted, slice 1 built |
| [0063](0063-a-second-provider-for-reading-receipts.md) | A second provider for reading receipts: an OpenAI-compatible API with destinations MARIE knows, the Hetzner Inference API first; a consent of its own, a sealed token per organization, a measurement before the decision | Accepted and built (2026-12-19); never run against a real provider through the server |
| [0064](0064-updates-from-the-web-app.md) | Updates from the web app: the server looks for a release on GitHub, the owner of the installation starts it, a service on the host installs it with `update.sh`; no container gets Docker | Accepted, slice 1 built (2026-12-20); never run on a real installation |
| [0065](0065-several-files-of-a-receipt.md) | A receipt holds several files: pages (read together) and attachments, arranged, merged and split off while it is open, only added once it is booked | Accepted, slices 1 and 2 built (2026-12-20) |
| [0066](0066-one-file-with-several-documents.md) | One file with several documents: receipts share the file, each with its page range; a split by command, a proposal from page counters and document numbers, no cut PDFs | Accepted and built (2026-12-20) |
| [0067](0067-documents-of-closed-years-can-be-found.md) | Documents of closed imported years can be found: an archive of issued invoices with their original PDF in a table of its own, tabs and text search for receipts | Accepted and built (2026-12-22) |
| [0068](0068-title-of-a-document.md) | A document has a title: beside the document, changed at any time, printed below the heading when it is issued, taken over from the old system, searched and shown in the lists | Accepted and built (2026-12-22) |
| [0069](0069-money-in-and-out-on-the-overview.md) | Money in and money out on the overview: posted movements of bank and cash over a period, with filters, a chart and the year before | Accepted and built (2026-12-22) |
| [0070](0070-tax-owed-by-the-recipient-is-booked-when-it-arises.md) | Tax owed by the recipient (intra-Community acquisition, reverse charge) is booked when it arises, at its own rate, and deducted only where the law allows | Accepted and built (2026-12-23) |
| [0071](0071-contact-persons-and-electronic-addresses.md) | A company has contact persons with addresses of their own, a contact has an address for e-invoices and a buyer reference, and the e-invoice carries them | Accepted and built (2026-12-23) |
| [0072](0072-desktop-app-for-macos.md) | A desktop app for macOS: MARIE in a window with tabs beside the menu bar helper, the iPhone as document scanner, notifications, notarized with updates | Accepted (2026-12-25), slice 1 built |
| [0073](0073-files-from-an-agent-by-upload-address.md) | An agent uploads files to a short-lived address with a key of its own; the bytes do not go through the model, the route runs `receipt.capture`; the same way back for stored documents (receipts, invoices, archive, series) | Accepted, slice 1 built (2026-12-25), slice 3 (2026-12-30) |
| [0074](0074-drafts-of-an-agent-wait-under-approvals.md) | Drafts of an agent wait under approvals: every open draft entry an agent made is a card, asked for or not; declining discards it; the receipt list gets a tab for receipts with a draft | Accepted and built (2026-12-26) |
| [0075](0075-notes-on-bookings-receipts-and-movements.md) | Notes on bookings, receipts, invoices, estimates and bank movements: one note beside the thing, changed at any time, at the bottom of the page with a sign beside the title; a booking also shows the notes of its receipt and invoice; found by the search | Accepted and built (2026-12-26) |
| [0076](0076-transfers-between-own-accounts.md) | Transfers between own bank accounts are recognised by the IBAN of the other account: linked to the entry or movement of the other side, else booked against its account; by themselves behind a switch of its own, off at first | Accepted and built (2026-12-26) |
| [0077](0077-erste-connect-as-a-second-bank-fetch.md) | Erste Connect, the bank's own API for business accounts at Erste Bank and Sparkassen, as a second provider of the bank fetch beside YAXI: credentials per organization, the bank in a new tab, each connection names its provider | Accepted and built (2026-12-26), tried with the sandbox only |
| [0078](0078-app-for-ios-scans-receipts-first.md) | An app for iPhone and iPad in Swift: it scans receipts itself with an outbox, shows the rest as the web app in one session, and takes native areas (editors, a calculator) one by one | Accepted, slice 1 built (2026-12-29), scanned with by the owner |
| [0079](0079-calculator-from-a-told-project-to-an-estimate-draft.md) | A calculator: a project told in words becomes a stored calculation and then an estimate draft; the model finds lines and quantities, prices and sums come from items and code; a checkbox for each kind of data a model may see; measured before it is built | Proposed (2026-12-29), open points decided 2026-12-30; slices 0 (units), 1 (benchmark; a local model passes when it sees the items), 2 (commands, job, setting, consent), 3 (the page, the warning for estimates to consumers) and 4 (telling a project in the app for iPhone) built 2026-12-30 |
| [0080](0080-booking-file-for-rzl-with-the-advisors-own-chart.md) | The booking file for RZL: the tax advisor uploads the office's own chart of accounts and assigns MARIE's accounts to it; entries and documents go out as one ZIP, what cannot be written safely is listed | Accepted (2026-12-30), not yet read by RZL |
