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

## 7. Owner feedback, round 2: the editor (`feat/web-reopen`)

The owner called the first editor "eine Wurst" (a long sausage). What changed, and what was measured.

- **The whole work area.** The editor screen has no maximum width (`data-wide` on its root lifts the shell's cap, as the receipt
  review does); the outer padding stays.
- **Three layouts of the positions, by the width of the form pane** (a container query, so it holds with the preview shown): a
  table from 56 rem up, two lines per position from 46 rem (number, description and actions; then quantity, unit, price, tax,
  discount, amount), a card per position below that (a phone). The divider cannot take the form below 760 px (where the two
  lines start); where the work area cannot hold 760 px, the divider (12 px) and 320 px of preview (under about 1090 px) the
  preview is a second tab instead of squeezing the form. The default split gives the form 60 %, more on a wide window (up to
  1100 px, while the preview keeps 520 px); the preview is shown by default from a window width of 1500 px, hidden below.
- **Columns of the table.** Position number, description (the flexible column), quantity (right), unit (wide enough for
  "Kilometer" and "flat rate"), price (right, tabular numerals, wide enough for 1234567,89), tax (the rate only, "20 %"; the
  option list has the labels, the selected option's name is read out; a dot marks MARIE's suggestion), discount (one value
  field with a "%" / currency select, empty by default), amount (net on one line, "USt … · brutto …" on a small second line; the
  column is as wide as the longest of those lines needs), actions (up, down and a "…" menu button with duplicate, "Einzelheiten"
  for the income category and remove). The category sits in a row below when opened, and a dot on the "…" marks a changed one.
  Selects draw their own arrow (`appearance: none`), so the text has all the room inside the padding.
- **Measured** (`e2e/invoices.spec.ts`: inputs and selects are measured with canvas text against their boxes, amount lines are
  counted, the page's `scrollWidth` is compared with the window) with one draft with 7-digit amounts and one with everyday amounts:

  | Window | Preview | Layout | Description share of the table (extreme / everyday) |
  |---|---|---|---|
  | 1280 | hidden | table | 19 % / 23 % |
  | 1280 | shown | the preview is a tab; the form is the table | 19 % / 23 % |
  | 1440 | hidden | table | 31 % / 34 % |
  | 1440 | shown | split, form 760 px, two lines per position | not a table |
  | 1920 | hidden | table | 52 % / 53 % |
  | 1920 | shown | split, form about 1100 px, table | 27 % / 30 % |

  In every case no input or select clips its value, no amount takes more than two lines (in the table; in the two-line layout
  for everyday amounts), and the page never scrolls sideways. **Deviation:** the description keeps about a quarter of the table
  at 1280 px, not 35 %: the eight other columns with the required contents need about 700 px of the 960 that are there; the
  description wraps instead of cutting.
- **The bar.** One line at desktop widths (save state, errors and warnings, reason, then discard, preview and the primary action);
  the preview pane keeps its room to the end of the form; `scroll-padding` keeps focused fields clear of the bar. Mid-page the bar
  overlays the form like any sticky bar; the e2e screenshots are taken with a window as tall as the page.
- **The tax note** is one line in the common case ("Steuer: 20 % Normalsteuersatz vorgeschlagen · Inlandsleistung", with "Warum?"
  for the reason, the note and the source); the notice with its prominence stays for "no verified rule" and for suggestions that
  carry notes or are not an ordinary taxable rate (an EU business customer).
- **The header.** "Fällig am" and "in Tagen" are one framed unit; labels stay on one line; the language and the number line follow.
- **Also.** A hint that appears while typing (the "reads as" line of a date field, the "stale" line of the check) takes no room, so
  nothing moves when the field loses focus and a click lands where it was aimed. The viewer's page sits at the top of its pane
  instead of in the middle.

## 8. Advance and final invoices in the screens (ADR-0023, `feat/advance-final-web`)

Web only; the server core is described in 0024 ("advance and final invoices"). Nothing here was reviewed by a tax advisor.

- **Editor.** The kind (Rechnung, Anzahlungsrechnung, Schlussrechnung) is the first line of the sheet, three separate choices (they wrap on a phone),
  changeable while the draft has no number (disabled with a sentence on a reopened invoice). An advance invoice starts with an *empty* expected date:
  the time of supply is a decision, not today's date. The service block becomes "Voraussichtlicher Leistungszeitraum" with the option "Kein
  Leistungszeitpunkt vereinbart"; the save sends `noSupplyTimeAgreed: true` without dates (the server refuses both), dates with `noSupplyTimeAgreed:
  false`, or neither (then the server's check `expectedSupply` blocks the issue, with a link to the field). An expected period the server already
  holds cannot be emptied (the API has no way to take it back): the editor shows "nicht gespeichert" instead of saving silently.
- **Final invoice.** Below the positions: the advance invoices of the contact (`invoice.advance_candidates`) as cards with number, date, amount, what was
  received, a hint where nothing was received and a warning where a payment is still a draft entry; a chosen one that is no longer offered can be
  removed. Below: deductions per advance invoice and rate, total deducted, amount due, all from `advancePlan` of `invoice.get` (asked again after each
  save of a final invoice; shown as "erscheint nach dem Speichern" while stale). Problems of the plan are explained by their code in both languages,
  followed by the server's English message. The new warning `AT:invoice.advance_not_paid@advance:<number>` is acknowledged in the validation panel and listed
  in the issue dialog like any warning; the dialog also shows kind, the expected supply and the deduction block.
- **Issued page.** Kind tag; advance: expected supply; settled: link to the final invoice, no payment, refund, cancel or reopen, one sentence why; final:
  deduction block with links, deducted, amount due, payment pre-filled with the open amount (the server's, net of deductions). The "issued in another
  system" notes work for an imported advance invoice (kind `advance`, no expected supply: the plain "Leistung" row stays).
- **List.** The kind as a second quiet line under the number, a filter "Art" (URL parameter `kind`, kept across tabs), a tab "Abgerechnet" for `settled`.

**Limits and open points.**
- The country module knows rules until 2026-12-31: an expected date of supply later makes `invoice.tax_suggestion` and the draft save fail, and the
  editor stays at "nicht gespeichert". For advance invoices (supply usually in the future) this will bite from January 2027 on; the editor does not
  yet explain it.
- The problems of `advancePlan` carry only a code and an English message (no advance number or rate as fields), so the screen cannot name the advance invoice in
  its own words.
- The approvals page (`invoice.issue` held for an agent) does not show the kind or the deduction.
- The PDF preview of the new kinds is provisional (other work); the tests do not assert on it.
- Tests: `advance.test.tsx` (components) and `e2e/advance-final.spec.ts` (advance issued and paid, final with deduction and rest paid, settled advance with its
  link, list, keyboard, phone; axe in German/English, light/dark).
