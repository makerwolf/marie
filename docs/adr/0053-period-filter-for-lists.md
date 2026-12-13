# ADR-0053: A period filter for every list of business events

- Status: Accepted (2026-12-13); not built
- Decided by: the owner (2026-12-13, nineteen questions in three rounds),
  written by the main session
- Date: 2026-12-13

Terms: **document date**, **payment date**, **supply date** and **period**
as in [CONTEXT.md](../../CONTEXT.md) ("Dates of a business event").

## Context

Read from the code on 2026-12-13:

- No list of the web app narrows by date. The owner asked for it on every
  list (receipts, invoices, bank and the others).
- The server already takes `from`/`to` (calendar days, both inclusive) on
  `invoice.list` and `estimate.list` (issue date), `bank_transaction.list`
  (booking date), `journal.list` (entry date) and `vat_return.list`
  (period overlap). No page sends them.
- `receipt.list` has no date filter and sorts by id, while the list shows
  the document date. Invoices and estimates sort by id too; bank and
  journal sort by their date. Paging is by `afterId` everywhere.
- The payment date of a receipt lives in its booking (`paymentDate` of
  `receipt.book`), that of an invoice in its payments; neither is a field
  of the row.
- "Privat" and the asset register filter by calendar year. The access log
  has two date fields in browser state (instants, `to` exclusive).
- There is no shared filter bar; there is `YearChooser` and the
  month/quarter switch of the VAT overview.

The use is finding a document ("the invoice from March") and, above all,
working through a period (a month for the VAT return, a year for the
close). Handing a period over is the handover package's job (ADR-0048).

## Decision

### 1. Which lists

Receipts, invoices, estimates, bank transactions, journal, "Privat",
inquiries and the access log get one shared period bar. Master data
(contacts, items, receipt series, vehicles, layouts) has no business date
and gets none. The asset register keeps its year: it is a yearly work
(depreciation per year), and part of a year means nothing there.

### 2. The bar

Choices: this and last month, this and last quarter, this and last
calendar year, a named month or quarter ("März 2026", "Q1 2026"), "Alle",
and "Benutzerdefiniert" with from and to, either of which may stay empty.
A year is the calendar year (a business year that differs from it is not
built, ADR-0051; when it is, the bar gets "this business year"). On a
phone the choices are one select.

The list opens at "Alle", so nothing is missing by surprise; "Privat"
opens at this year, as today, and its totals are those of the period.

The period is in the URL (bookmark, back button, a link to share). Each
list has its own: a period chosen on one list does not follow the person
to another. A shared "working period" over all lists was rejected: a list
that opens with records hidden is more surprising than one more choice.

The period applies together with tabs, search and the filter "Mit offener
Rückfrage": a record shows when all of them hold.

### 3. Which date

Each list has one default date: receipts the document date, invoices and
estimates the invoice date, bank the booking date (not the value date),
journal the entry date, inquiries the last activity (the order of the
list), the access log the instant of the access.

Receipts and invoices offer a second date, the one that decides the VAT
period under the tax profile in force: the **payment date** under
cash-basis VAT, the **supply date** under accrual-basis VAT. If the
profile changes inside the chosen period, both are offered. So under
every profile the list can show what goes into the return of that period.

- **Payment date**: a record shows when any of its payments falls in the
  period (cash basis: each payment counts in its own period). Showing the
  amount paid in the period was rejected for now: it turns the list into
  a report.
- **Supply date**: the date booking takes (`commands-booking.ts`): the
  supply date, else the last day of the supply period, else the document
  date. Filter and booking give the same answer.

### 4. Records without the date

With a period set, a record without the chosen date drops out, and the
list says how many and offers to show them ("3 Belege ohne Belegdatum,
anzeigen"). Under the payment date the unpaid records drop out without
such a line (invoices have the tab "Offen"), except receipts not booked
yet: those are named ("4 Belege noch nicht bezahlt erfasst, anzeigen"),
because they are the ones a person working through a month would miss.

### 5. Order

Every list of section 1 sorts by the chosen date, newest first, with the
order of entry for equal dates. A date filter over a list in another order
looks broken. Receipts, invoices and estimates need a new paging on the
server for that (by date and id instead of id alone).

### 6. Agents

The commands take what the bar takes: `receipt.list` gets `from`/`to`;
the lists with a second date get `dateField` (`issue` | `payment` |
`supply`). `from` and `to` are calendar days, both inclusive, as on the
commands that have them today. The access log keeps instants with `to`
exclusive, because the time of day counts there; the web app turns its
days into the start of the from-day and the start of the day after the
to-day in the browser's time zone, as it does today (`dayStart` in
`AccessLogPage.tsx`; the organization has no time zone of its own).

### 7. From the VAT return

The page of a VAT period links to "Belege dieses Zeitraums" and
"Rechnungen dieses Zeitraums": the list, filtered by that period and the
date of section 3 that decides it.

## Consequences

- `receipt.list` and `invoice.list` must reach the payment date across
  tables (booking or payments) and the supply date with its fallback; a
  rule changed in booking must change in the filter too.
- The tax profile decides which choices the bar shows, so the bar reads
  the profiles of the period.
- Reordering by date changes the cursor of three commands; an agent that
  stored an `afterId` cursor across a release may get another page.
