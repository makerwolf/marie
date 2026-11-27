# 0025: invoices, contacts, "Meine Firma" in the web app

Branch `feat/web-invoices`, on top of the invoicing server side (0024) and the approvals work (0023). What was built, every
change outside `packages/web`, and what is open.

## 1. Navigation

Eight areas in three groups, separated by a hairline on the side and scrolling horizontally on a phone (eight areas do not fit
a 360 px bar):

| Group | Areas (shortcut after `g`) |
|---|---|
| Work | Belege (`r`), Rechnungen (`i`), Freigaben (`a`) |
| Records | Journal (`j`), Umsatzsteuer (`v`), Kontakte (`k`) |
| System | Agenten (`c`), Einstellungen (`s`) |

"Meine Firma" lives at `/settings/company`, linked from the top of Einstellungen. The read-only accountant sees neither
Freigaben nor Agenten (unchanged rule).

## 2. Screens

**Meine Firma.** The profile form with a notice that the data is printed on invoices and frozen into each issued invoice.
VAT ID and tax number show the server's format check live (`identifier.check`): "Format geprüft." or "Format nicht erkannt.",
never "gültig", and a standing sentence that assignment is not checked. Below, the number series: pattern, restart rule, the
next number; "Ändern" opens a dialog with the **server's warning** (`number_sequence.preview`), a live example of the next
number and the server's reason in German or English when a pattern is not accepted. A series that has no row yet (before the first
invoice) can be set; it shows its default.

**Kontakte.** Search (server side: name, VAT ID), customer/supplier filter, archived on demand, archive and restore per row;
create/edit form (company or person, the **business flag**, address, country, VAT ID with the format hint, e-mail, phone, payment
term, language of documents, e-invoice consent with its date, notes). The contact page lists its invoices with open amounts and
their sum, and starts a new invoice.

**Rechnungen.** Tabs: Entwürfe, Offen, Teilweise bezahlt, Bezahlt, Storniert, Überfällig (the server derives it from the due date;
it is a tab of the same list, not a state). Search over number and customer, per row number, customer, date, due date, gross and
open amount, the sum of the open amounts of the rows shown (the rows' own numbers added for the eye, per currency), arrows
between rows and tabs. Cancellation documents are not listed (they are reached from their invoice).

**Draft editor.** Form left, the server's PDF right (`GET /api/invoices/:id/preview.pdf`, drawn by the viewer of the receipt
review, fetched again after every successful save), two tabs on a phone. Autosave 0.8 s after the last change with a visible state
("Gespeichert", "Speichert …", "Fehler beim Speichern", "Nicht gespeichert: eine Angabe ist unlesbar"), `Ctrl+S` at once, a save on
leaving and a `beforeunload` warning with unsaved work; rows the server cannot take yet (no description, an unreadable price, a tax
code nobody chose where there is no suggestion) stay on screen, marked, and are held back from the save. Everything computed
(line net, tax, gross, totals per rate, total) is **the server's answer to the last save**, shown as text and replaced by "erscheint
nach dem Speichern" while edits are unsaved. The browser only *reads* typed amounts (`lib/moneyInput.ts`: `12,50`, `1.234,56`,
`1,234.56`; `1.234` is refused as ambiguous) and percentages; it adds nothing up.

- Head: customer (type-to-search combobox, "Neuer Kontakt" as a dialog without leaving the draft), issue date, service date or
  period, due date and payment term (they drive each other: typing the term sends `paymentDays`, typing a date sends `dueDate`),
  language of the document (independent of the UI language), price mode with an explanation of what changes, texts.
- Lines: multi-line description, quantity, unit, unit price, discount (percent or amount), income category, tax code; reorder with
  buttons, `Alt+↑/↓` in a field of the line, or by dragging the handle; duplicate, remove.
- **Tax suggestion** (`invoice.tax_suggestion`, new): the resolver's default for this customer and service date with its reason in
  the person's language, or, where the country module has no verified rule, a warning that says so, shows the module's reason and
  tells the person to choose the tax on every line and to ask the tax advisor. A line without a choice is then marked and not
  saved: nothing is defaulted silently.
- **Validation panel** (`invoice.validate`): errors first, each with a link to the field (a line, the date, "Meine Firma" for the
  seller, the contact for the buyer), warnings acknowledged one by one, the provision (citation, URL, date read, whether a tax advisor
  reviewed it) behind a disclosure, "technical check of MARIE" where there is none, and the legal notes **as they will print**
  in the language of the invoice, marked "Textvorschlag von MARIE, steuerlich nicht geprüft" where the server says so.
- "Ausstellen …" stays closed with a stated reason (no scope, unsaved, N errors, N unacknowledged warnings, no line). The dialog
  shows the number the server announces, recipient, dates, totals per rate, the notes, the acknowledged warnings and what becomes
  unchangeable; the invoice then gets exactly that number (tested).

**Issued invoice.** Frozen data read-only, the stored PDF in the viewer, an explicit download (fetched through `/api/files/:id`, so
it is in the access log; tested through `file_access.list`), lines and totals, the legal notes, the payments with links to their
journal entries, links between invoice and cancellation, "Rechnung kopieren" (a new draft with the same lines, texts, price mode).
*Zahlung erfassen*: date, amount pre-filled with the open amount, bank or cash; `invoice.record_payment`, the entry as a draft with
the posting policy's warnings, then post or discard (as the receipt booking); partial payments; the refusal for an over-payment
and for a submitted VAT period (with a link to that period). *Stornieren*: a dialog that says what a cancellation does; refused
with the order of steps while payments exist.

**Approvals, agents, journal, VAT.** Freigaben renders `invoice.issue` (number to be, recipient, dates, total, notes, the check,
link to the draft), `invoice.cancel` (original, number of the cancellation document, total) and `number_sequence.set`. The agent
activity links to invoices and contacts (`activitySubject` extended). The connected-agents screen now uses the consent page's
words: the level most commands have plus "Enthält N Aktionen, die auf Ihre Freigabe warten". The journal entry of a payment links
to its invoice; the VAT drill-down shows a second link "Rechnung" next to each entry that is the payment of an invoice (it looks the
entry up; no server change). The plain-language names of the new scopes in `shared-ui` were read and are correct and complete.

## 3. Server changes (outside `packages/web`)

| Where | Change |
|---|---|
| `db/migrations/0012_contact_business.sql` | `contact.is_business boolean NOT NULL`; existing rows get `kind = 'company'` |
| `invoicing` | `ContactFields.isBusiness` (input optional: default from the kind; output always); the contact snapshot of an issued invoice records it (absent on older snapshots: the kind decides); the tax resolver, `invoice.validate` and the buyer party read the flag instead of the kind; `db/invoicing-repository.ts` reads and writes it |
| `invoicing` | new read commands `invoice.tax_suggestion` (suggestions with reasons per language, the notes they bring, every tax code allowed on an invoice that day), `identifier.check` (format check; `formatVerified` stays false), `number_sequence.preview` (valid?, example, the problem in German and English, and the warning to read before a change) |
| `core/agents.ts` | `ActivitySubject.kind` also `invoice` and `contact`; `activitySubject` knows `invoice.draft.*`, `invoice.issue`, `invoice.cancel` (the original), `invoice.record_payment`, `contact.create/update` |
| `server/invoicing.test.ts` | the command list test includes the three new commands |

No change to the rules, numbering or the PDF. The generated client has 74 commands (was 71).

## 4. Tests

* Component tests: line editor (server totals as text, stale state, tax options, marked fields, keyboard moves), the reading of
  rows and amounts, validation panel (order, disclosure, acknowledgement, notes), contact picker, the draft editor (autosave sends
  only readable rows, the totals shown are the server's, the "no verified rule" state, issue gating and dialog).
* Server: business flag, suggestion, identifier check, sequence preview, `activitySubject`.
* End to end (`invoices.spec.ts`, 13 tests against the real server): navigation, Meine Firma and series, contacts and the flag,
  a draft with several rates and a discount (net 10 311,99, tax 2 057,40, gross 12 369,39), an error fixed and a warning
  acknowledged, the live preview, issuing with the announced number, the PDF (a real PDF, in the access log), a partial and a rest
  payment with posted entries, an over-payment refused, the VAT period with the drill-down back to the invoice, an EU business
  customer (reason, no Austrian VAT, note), a customer without a verified rule, cancellation (unpaid: with the linked cancellation
  document; paid: refused with the order of steps), copy, the list and its tabs, an agent's `invoice.issue` held and approved in
  Freigaben with the activity linking back, a keyboard-only pass, and a phone. axe: no serious or critical violation on any screen
  in German and English, light and dark.

## 5. Deviations and open questions

* The sum of open amounts in the list and on the contact page is a display aggregation in the browser (rows added); everything
  else on the screens is the server's number.
* Autosave holds back rows the server cannot take; if the browser is closed with such a row, it is lost (the `beforeunload`
  warning says so while it exists).
* The VAT drill-down looks up each entry to find its invoice (one cached read per entry); a stored `documentId` on the contribution
  would need a migration of the filing sources.
* The "next number" in the issue dialog is the server's preview; another document issued first takes it (as the server documents).
* The new commands' English wording of number pattern problems is the library's; German is added in the server.
* No test exercises migration 0012 on pre-existing rows; the column is filled by the migration's own `UPDATE` and every database
  test runs on the migrated schema.

## 6. Owner feedback, round 1 (`feat/web-editor-layout`)

**Colour.** The purple accent is replaced everywhere by a lighter blue. Light: accent `#2563eb` (4.95:1 on the page background,
white text on it 5.17:1, hover `#1d4ed8` 6.7:1, soft fill `#eaf1ff`, focus ring `#2563eb`). Dark, tuned separately: accent
`#7ab4ff` (8.67:1 on the dark background), hover `#9cc6ff`, soft fill `#16294a`, text on the accent `#0b1a33` (8.1:1), focus
`#7ab4ff`. The same token set drives the selected navigation item, links (still underlined, so never colour alone), primary
buttons, `/oauth`, the segmented switches, `mark.svg`, `mark-maskable.svg` and the manifest `theme_color`. The "info" alert is now
a neutral sunken surface with a strong border, so it no longer looks like a selected or accent element; ok, warning and danger are
unchanged. No raster icons are generated in the repository, so there is nothing else to regenerate.

**Preview.** `DocumentViewer` takes `defaultFit`: the editor uses "fit width", the receipt review keeps "fit height". The stage
keeps `scrollbar-gutter: stable`, so fitting never oscillates around the scrollbar; the page re-fits on resize. The e2e test
asserts at 1280, 1440 and 1920 px that the canvas is never wider than its box and that no element between them scrolls sideways.

**Editor layout.** The form follows the printed document: recipient (picker, inline new contact, read-only address, link to the
contact, VAT id) beside a compact invoice-info grid (invoice date; date of supply with a "Zeitraum" switch that reveals the end
date; due date and "in N Tagen", which follow each other by calendar arithmetic in `lib/dates.ts`, as a due date is a date, not
money; language; "Die Nummer wird beim Ausstellen vergeben: ..."), full-width intro text, the positions as a table (net/gross
as a small segmented switch at its head, tax as a compact select showing the suggested rate, discount with a %/EUR switch, the
amount as server text, category behind a "Einzelheiten" disclosure with a marker when it differs from the default), the tax
reason as an info row under the table, totals right-aligned with "add line" at the left, closing text and payment terms full
width. The sticky bar at the bottom holds the save state, the error/warning counts (a button that scrolls to and focuses the
panel), the reason issuing is closed, discard and issue. Errors still link to fields. Row actions are always visible (a
hidden-until-hover control failed contrast checks and is unreachable by touch). In a form pane narrower than 56 rem (container
query) the table becomes one card per position, which is also what a phone gets.

**Preview toggle and split.** Button and the key `p` show and hide the preview; hidden: the form has the whole width; shown: split
with a divider (`role="separator"`, arrow keys 2 %, Shift 10 %, Home/End, pointer drag) with minimum widths of 540 px (form) and
320 px (preview). Default: hidden below 1400 px window width, shown above. Choice (`marie.invoice.preview`) and divider position
(`marie.invoice.split`) are remembered in localStorage. Under 880 px of work area the preview is a second tab.

**Dates.** `DateField` no longer prints a helper sentence under every field: the format is the placeholder and is in the help
overlay (`?`), and the "reads as" line appears only while the typed text differs from its normal form. That line takes no room
(`hint-float`) and the validation panel's "stale" line keeps its room (`reserve-line`): both used to shift the page when the
field lost focus, which made a click on a checkbox below land on something else (found by the e2e run).

**Also.** `ContactsPage` is split into list and `ContactPage` (the detail page), which fixes `INEFFECTIVE_DYNAMIC_IMPORT`; the
build now fails on that warning (`vite.config.ts`, `onwarn`). Rows that cannot be saved (no description) are kept in
`sessionStorage` per draft (`marie.invoice.rows.<id>`) and come back with a small note. `html` has `scroll-padding-block` so a
focused control is not left under the header or the bar (WCAG 2.4.11).

**Open.** The preview's default threshold (1400 px) and the 880 px tab threshold are judgement calls.
