# ADR-0053: A period, amount and direction filter for lists

- Status: Accepted (2026-12-13); built 2026-12-13 (see "As built")
- Decided by: the owner (2026-12-13, nineteen questions in three rounds;
  amount and direction, sections 8 to 12, seventeen questions in three
  more rounds the same day), written by the main session
- Date: 2026-12-13

Terms: **document date**, **payment date**, **supply date**, **period** and
**direction** as in [CONTEXT.md](../../CONTEXT.md) ("Dates of a business
event").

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
  a report. A receipt of the old system (status `imported`) has no link
  to an entry; its payments are the posted entries that carry it on a line
  (`journal_line.receipt_id`) and are neither reversed nor a reversal. It is
  dated by the latest one inside the period, without a period by the latest
  one; without such an entry it has no payment date and is not counted as
  "not booked yet".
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

### 8. Amount: which lists and which amount

Context read on 2026-12-13: no list filters or searches by amount today.
Free-text search exists on invoices and estimates (`search`) and bank
(`text`), in the server; receipts, journal and "Privat" have none.

An amount filter is one model for two uses, finding ("the 49,90") and
working through ("every receipt above 1 000"): from and to, either may
stay empty, both inclusive, to the cent; an exact amount is from = to. No
tolerance: who wants slack enters a span. The field reads what the other
amount fields read (`parseMoneyText`); "1.234" without a comma is refused
as ambiguous there too; negative input is refused.

The lists and their one amount, the one the row shows: receipts gross,
invoices gross (in the tab "Offen" too: a filter that means something else
per tab surprises), estimates gross, bank the transaction amount, journal
the debit total of the entry, "Privat" the amount of the row, the asset
register the acquisition cost (it has no period, but "assets above 1 000"
is its most useful filter). Inquiries and the access log have no amount.

The filter compares the amount **without its sign**: a debit of −49,90
shows for "40 to 50". The direction (section 9) chooses the sign.

A foreign-currency row is compared in its own currency, as shown, without
conversion (invoices carry no base amount, receipts only once booked).
With an amount set and such rows in the list, the bar says "Beträge in der
Währung des Belegs".

A record without the amount (a receipt in review without a gross total)
drops out, and the list says how many and offers to show them ("2 Belege
ohne Betrag, anzeigen"), as in section 4.

### 9. Direction

Receipts keep their choice expense / income (built). Bank gets incoming /
outgoing, "Privat" deposit / withdrawal (income tax is a withdrawal).
Invoices and estimates have none (always income; credit notes and
cancellations are the existing filter "Art"), nor the journal (an entry has
debit and credit, not a direction) or the asset register. A bank
transaction is "Eingang", not "Einnahme": a private deposit or a transfer
comes in too.

### 10. The bar, extended

The direction stands visible next to the period; the amount stands behind
"Weitere Filter". Every filter that is set (a period other than "Alle", a
direction other than "Alle", an amount) shows as a chip with "×"; with two
or more, "Alle Filter entfernen" joins them. A list left empty by its
filters says so and offers the same, instead of "Keine Einträge". On a
phone all of them are in the one filter area. Amount and direction are in
the URL, each list its own, as the period.

"Privat" shows the totals of the rows shown, marked "gefiltert" when an
amount or a direction is set.

### 11. Amount in the search

On invoices, estimates and bank, a search word that reads as an amount
("49,90", "1.234,56", "120") matches a row when its amount (section 8,
without sign) is equal **or** its text contains the word as today; every
word must still match. "Müller 49,90" finds the invoice to Müller over
49,90; nothing the search finds today drops out. "1.234" without a comma
stays text only. Receipts, journal and "Privat" get no free-text search
now (open below).

### 12. Agents

The server filters, on every list including "Privat" and the asset
register, so that paging and agents see what the page sees: `amountFrom`
and `amountTo` (minor units, without sign, both inclusive) on the commands
of section 8; `direction` on `bank_transaction.list` (`in` | `out`) and
`private.list` (`deposit` | `withdrawal`), as `receipt.list` has it.

## Consequences

- `receipt.list` and `invoice.list` must reach the payment date across
  tables (booking or payments) and the supply date with its fallback; a
  rule changed in booking must change in the filter too.
- The tax profile decides which choices the bar shows, so the bar reads
  the profiles of the period.
- Reordering by date changes the cursor of three commands; an agent that
  stored an `afterId` cursor across a release may get another page.
- The amount filter compares absolute values: `bank_transaction.list`
  and `private.list` filter on `abs(amount)`, the journal on its debit
  total; an index is not planned (the lists of a sole proprietor are
  small).
- Open: a free-text search on "Privat". (The one on receipts is built
  since 2026-12-22, ADR-0067 section 5; the one on the journal since
  2026-12-26, ADR-0075.)

## As built (2026-12-13)

Built by subagents in slices (server: receipts, invoicing, bank, ledger
with inquiries; web: the bar, then the pages), reviewed and checked by
the main session. No migration.

What the ADR left open and how it was decided:

- **Paging** stays `afterId`: the server looks up the sort key of that
  row under the same filter and continues after it. An `afterId` the
  filter does not show gives an empty page (the in-memory journal still
  returns the whole list for an unknown one, as before).
- **Records without the date** come first when the list is newest first
  (they are unfinished work), last in `receipt.list` with `order: oldest`.
  Under the payment date without a period, unpaid invoices come first.
- **Dropped records**: only receipts can lack a date or an amount
  (documents always carry issue date, supply date and totals).
  `receipt.list` returns `withoutDate` and `withoutAmount` and takes
  `missing` (`date` | `amount`) to list them. A record that lacks both
  counts in neither. Under the payment date "not booked yet" is `inbox`,
  `needs_review` and `ready`.
- **Payment date of a receipt**: the date of the entry it is booked with
  (booking dates the entry on the payment day), only while it is
  `booked`; an imported receipt as written in section 3.
- **Payment date of an invoice**: its payments in state `posted`; with a
  period it sorts by the latest payment inside it.
- **Amount word in the bank search**: a text with an amount word is
  matched word by word; without one it stays one phrase, as before.
- **`private.list`** keeps `year` for agents and takes `from`/`to`
  (not both); `byMonth` carries the year. **`inquiry.list`** takes
  instants (`to` exclusive), like the access log.
- **Invoices got a tab "Alle"** (last tab, a status label per row): the
  link from a VAT period needs a view that hides no status.
- **Receipts**: the direction moved into the bar; the URL key is `dir`,
  an old `direction` link still works. **"Privat"**: an old `year` link
  maps to that year.
- **Asset register**: the amount fields stand above the table without
  the period choice.

Known limits:

- A list names the date a period counts by ("nach Buchungsdatum") only
  while a period is set.
- The row of a receipt shows the document date (the supply date under
  that choice); there is no payment date column.
- The currency note assumes EUR as the base currency (receipts, invoices,
  estimates, journal).
- An amount field with a refused text keeps it when the filter is cleared
  from outside.
- An entry other than a payment that carries an imported receipt on a
  line (none was found in the import) would count as a payment date.
- The in-memory receipt store reads all ledger entries per imported
  receipt; no index was added for the amount or the payment date.
- `from` after `to` is not refused by the commands (the list is empty).
- "Privat" leaves an old `year=` in the address; an old link to an empty
  year shows the filtered empty state.
- The first file of the web app grew; its budget in `build.test.ts` is
  660 kB, and journal, "Privat" and the asset pages load on demand.
- No page was seen by eye, on a phone, in dark mode or in English; the
  sentences were not read by the owner; never used with real data.
