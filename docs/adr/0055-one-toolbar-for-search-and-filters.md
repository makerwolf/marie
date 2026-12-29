# ADR-0055: One toolbar for search and filters over a list

- Status: Accepted (2026-12-13)
- Decided by: the owner asked for it (2026-12-13: search and filters are
  separate pieces that do not belong together on their pages and look
  clumsy); the layout was chosen by the main session after common
  practice for list toolbars
- Date: 2026-12-13

## Context

Read from the code on 2026-12-13. Above a list stand, one under the other:
the tabs, a row of fields of the page (search with a visible label, the
invoice kind, the checkbox "Mit offener Rückfrage"), the period bar of
ADR-0053 as a framed box of its own (period, date, direction, a button
"Weitere Filter" that opens the amount below it), and the chips. Each
piece has its own frame, label and spacing; the order differs per page
(receipts put the inquiry checkbox under the chips, bank puts the period
bar above the search). Master data lists (contacts, items, categories)
have a search field only, each styled by its page.

## Decision

1. **One toolbar component** (`ListToolbar`, `features/filters`) above
   every list that searches or filters: receipts, invoices, estimates,
   bank transactions, journal, "Privat", inquiries, the access log, the
   asset register, contacts, items, categories. Dialog searches (bank
   matching, settlement) keep their own field.
2. **One row, no frame.** From left: the search field (grows, a
   magnifier icon, the label for screen readers only, the placeholder
   says what it searches), the period select (only lists with a period),
   a button "Filter" with the number of filters set in it ("Filter · 2"),
   then space for the page's own view switches if any. The tabs stay
   above the toolbar as the view of the list; they are not filters.
3. **Everything else behind "Filter"**, in one panel that opens under
   the button: the date the period counts by, the direction, the amount,
   the page's own filters (invoice kind, "Mit offener Rückfrage", the
   year of the asset register stays a primary choice there instead of
   the period). The panel says nothing is applied until a field is left
   (as today) and closes with Escape, outside click, or "Fertig". The
   button "Filter" shows only when the list has something for the panel.
4. **Custom days and a named month or quarter** open their fields inline
   in the row, next to the period select, as today.
5. **Chips under the row**, for every filter set, the page's own ones
   too (invoice kind, open inquiry); "Alle Filter entfernen" with two or
   more. The search text is not a chip (it is visible in its field and
   has its own clear button).
6. **Phone** (under 40rem): the search takes the full width; period and
   "Filter" share the next row; the panel opens full width under it.
7. **Pages pass their own filters as data** (a label, a control, a chip
   text, a remove action), so the toolbar decides placement and the page
   only the meaning. URL state, debouncing and commands stay as in
   ADR-0053.

## Consequences

- Every list looks and works alike; a person learns it once.
- The amount and the second date are one click further away than today
  for the bank list (direction was visible); the count on the button and
  the chips show that something is set.
- The handbook pages of the lists describe "Filter" instead of
  "Weitere Filter".

## As built (2026-12-13)

`ListToolbar` (`packages/web/src/features/filters/ListToolbar.tsx`) replaces `ListFilterBar`; the fields live in `FilterFields.tsx`
(`PeriodFields`, `PanelFields`, `AmountFields`), the chips in `ListFilterChips.tsx`, which now also draws the chips of the
page's own filters. A page passes `search`, `filters` (value, change, options, second dates), `extras` (`ExtraFilter`: control,
chip text, remove), `views` (the right end of the row), `primary` (instead of the period) and `onClearAll`. The open-inquiry
choice is `useOpenInquiryExtra` in `features/inquiries/marks.tsx`.

On the toolbar: receipts, invoices, estimates, bank, journal, "Privat", inquiries, the access log (period only), the asset
register, contacts, items, categories.

Limits and choices to know:

- The count on the button counts what the panel holds (direction, amount, "missing" records and the page's own filters), not
  the period: the period is visible in its own select. The date choice is not a narrowing and not counted.
- The panel starts closed, also for an amount that comes from the address (before, it opened by itself); the chip and the
  count show it. The panel stays mounted while closed, so typed text is not lost. It closes with Escape (focus goes to the
  button), "Fertig", the button, or a click outside the toolbar; leaving a field does not close it.
- The invoice kind is a page filter and is in the address as before; its chip says "Art: Anzahlungsrechnung". "Alle Filter
  entfernen" on invoices uses `onClearAll` so that kind and filters leave the address in one navigation.
- The access log keeps its own form ("Filter anwenden", draft values) under the toolbar: those filters are applied on a button,
  which does not fit the panel, so only the period moved. The asset register has the year as its primary choice and only the
  amount (and the inquiry choice) behind "Filter". Journal, bank, contacts, items and categories keep their existing view
  choices (state, status, role, archived) as switches at the right end of the row; they are not counted or shown as chips.
- The note "nach {Datum}" now stands in the panel, so a list with only a period (inquiries, access log, a person without
  second dates) shows no hint of the date the period counts by.
- The search label is for screen readers only; the placeholder carries the meaning. The own clear button replaces the browsers'
  different ones.
- The period labels (and the year, month fields) are hidden labels too; the custom day fields keep a visible label (since
  2026-12-23 "von" and "bis" beside the input, so that the row keeps one height; each has a calendar, as every date field, `ui/DatePicker.tsx`).
- A change of a filter no longer scrolls the page to its top (2026-12-23, `resetScroll: false` in `navigateFilters.ts`): the jump
  took a click on the toolbar from under the pointer.
- Phone: search on its own row, period and "Filter" below, the panel full width; checked in the e2e screenshots of invoices and
  receipts. The other pages were not looked at on a phone, in dark mode or in English by eye.
- The panel hint ("Eingaben gelten, sobald Sie ein Feld verlassen") is a plain line, not a live region.
- The tab order is search, period, "Filter", the view switches, then the list; e2e tests for the bank keyboard path changed
  accordingly. e2e specs open the panel with `openFilterPanel` (fixtures); the panel closes again after a tab link is followed
  on invoices because the toolbar remounts.

## As built (2026-12-29): the search over "Freigaben"

"Freigaben" has the toolbar with a search only, over both tabs. A pending action stores ids, so the server searches
(`packages/server/src/approval-search.ts`, `POST /api/pending-actions/search`): the title in the person's language, the
agent, the reason, the word of who declined, the texts and amounts of input and preview, and for `journal.post` and
`journal.reverse` the accounts, documents and bank movements of the entry (`searchTextOf` of the ledger store), each
only with the scope to read it.

Limits:

- The list of actions was read whole before a page was cut out, and still is; a search over the decided ones also reads
  the documents of every booking among them. Not measured with thousands.
- Documents are looked up now, not as they were at the decision. A discarded draft is found by its preview only.
- An action other than a posting or a reversal is found by what its input and preview say, not by the documents its ids name.
- Dates are not searched. A whole number such as 20 finds an amount of 20,00 and every text with "20" in it.
- A new code field in a preview has to be added to `CODES`, else a search hits a word no card shows.
