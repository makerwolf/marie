# ADR-0044: Recurring receipts made in MARIE

- Status: Accepted; slice 1 and the templates of imported series built
  2026-12-08, slice 2 (bank proposals) built 2026-12-09 (see "As built");
  slice 3 (documents and hints) built 2026-12-09
- Decided by: project owner (2026-12-08: build it; receipts appear by
  themselves; for all self-employed people)
- Date: 2026-12-08

Builds on [ADR-0043](0043-receipt-series-for-recurring-vouchers.md), which
brought the receipt series in from the old system as a read-only grouping.

## Context

A series today has a name, an interval, a start, an end and one document.
It cannot be made in MARIE and nothing follows from it. The person wants
the recurring costs of the business (rent, insurance, leasing,
subscriptions) to arrive in the books without typing the same receipt
every month.

Two things shape the design:

- Cash-basis accounting: an expense counts when it is paid. A receipt made
  ahead of its payment is only an expectation. The bank transaction is the
  event that makes the booking true.
- There are two kinds of recurring cost. **One document for all periods**
  (a rental or leasing contract, an insurance policy): the single receipts
  have no file of their own, the series' document and the payment are the
  proof. **One document per period** (a monthly invoice of a provider):
  each receipt needs its own file; the series only knows what to expect
  and how to book it.

What the VAT guidelines say about a document for all periods (UStR 2000
as of 10 December 2025, read in the text on 2026-12-08; the word
"Dauerrechnung" does not occur there):

- Rz 1557: any document with which a business bills a supply counts as an
  invoice if it shows the VAT and holds the particulars needed to check
  the right to deduct. A contract does not count when the contract itself
  says so.
- Rz 1524a: for rent, lease, maintenance and similar services billed for
  future periods, input tax is deducted according to the payments made;
  no deduction without payment. The service period may be given as its
  start with the note that the prescription holds until a new one is
  issued.

Read from this, not stated there in these words (Q-70): a change of the
amount or of the tax rate needs a new prescription, and the particulars
are those of § 11 Abs. 1 UStG 1994 (not read again on RIS for this draft).
Whether a cost carries VAT at all (insurance) is the tax code's matter,
not the series'.

## Proposal

1. **Receipts appear by themselves on the due day** (the owner's decision,
   2026-12-08). A job of the server runs once a day and at every start
   and makes, per running series with a template, the receipt of every
   period that is due up to today and has none. It never makes a receipt
   dated in the future. A period has at most one receipt, so a second run
   or two servers make nothing twice, and days the server was off are
   caught up at the next start. The actor in the audit log is the system,
   with the series named.
   - The receipt is made, not booked: status as in point 4. The booking
     follows the payment (point 5): under cash-basis accounting anyway,
     and for the kind "one document for all periods" input tax is
     deducted only by payment whatever the method (Rz 1524a).
   - A new series starts making receipts from a period the person chooses
     (default: the next one); earlier periods are not filled by the job.
   - An imported series makes nothing until a person gives it a template
     and a first period; a series past its end makes nothing.
   - A series whose last three receipts are all unpaid and overdue is
     named in the overview with the offer to end it, so a contract that
     ended unnoticed does not pile up receipts. A receipt made in error is
     rejected like any other; its period stays taken and is shown as
     rejected.
2. **A series gets a template**: supplier (contact or text), currency,
   payment hint (IBAN), the kind (one document for all periods, or one per
   period), and lines (description, category, tax code, amount). The
   template is versioned by date ("from 2027-01-01 the rent is …"), because
   amounts change and old periods must keep what held then. For the kind
   "one document for all periods" each version carries its own document
   (the contract, later a new prescription): a new amount or tax rate
   without a new document is saved with a hint, not refused. When such a
   series is made, MARIE names what the document must show (VAT, the
   invoice particulars, no clause that it is no invoice) and the person
   confirms; MARIE does not judge the document. Name, end and
   the document can be changed; every change is in the audit log. The
   write-once guard of `receipt_series` is relaxed accordingly.
3. **Making a series.** From a booked receipt ("Als wiederkehrend
   anlegen": the receipt becomes the first of the series and gives the
   template), or empty from the overview. For the first kind the contract
   is uploaded as the series' document. An imported series can be
   completed with a template the same way (from its newest receipt).
4. **A receipt of a period** (made by the job; `receipt_series.create_receipt`
   with series and period does the same by hand for a period the job left
   out): a receipt with the template's values of that date, status
   `needs_review` for the kind "one per period" (it waits for its file),
   `ready` for the kind "one for all". A period has at most one receipt
   (`receipt.series_period`, unique per series). An uploaded document can
   be assigned to an open period instead of starting an empty receipt.
5. **The bank proposes.** An open bank transaction whose counterparty IBAN
   is the series' and whose amount is the template's for an open period is
   proposed for the receipt of that period: confirming books the receipt
   and matches the transaction, as the private proposals do (ADR-0040
   slice 3). A different amount is proposed with the
   difference shown and never booked without a look.
6. **Hints.** The overview names receipts of a series that are overdue
   (made, not paid, a tolerance of days after the due day) and those of
   the kind "one per period" that still wait for their file. A series ends by its
   end date or by "Serie beenden"; it is never deleted while it has
   receipts.
7. **Retention.** The document of a series must be kept as long as its
   latest receipt requires; the retention date of the file moves forward
   with each new receipt (never back).
8. **Agents.** `create_receipt` is reversible (the receipt can be
   rejected); creating or changing a series and confirming a proposal with
   a differing amount wait for a person.

## Slices

1. Template, making and changing a series, the daily job, the periods
   list, a receipt of a period by hand.
2. Bank proposals for series.
3. Overdue hints on the overview; assigning an uploaded document to a
   period.
4. Templates for imported series from the positions of the old template
   (needs the account mapping).

## Not proposed

- Recurring issued invoices (revenue side): on the roadmap as its own
  topic.
- Accruals or spreading a yearly payment over months: cash basis.
- Intervals in weeks or days.

## For the owner

1. Decided 2026-12-08: receipts appear by themselves on the due day
   (point 1; the first draft proposed to show periods and wait for a
   confirmation).
2. Decided 2026-12-08: MARIE is for all self-employed people, so both
   kinds of series are built in full; nothing is cut to the owner's own
   costs.
3. Assumed until the owner says otherwise: a bank proposal with the exact
   amount is confirmed by a person with one click; an agent's
   confirmation waits for a person.
4. Assumed for the same reason as point 2: slice 4 stays (people moving
   from the old system get the templates of their running series
   proposed).

## As built (2026-12-08)

Slice 1 (migration 0069; commands `receipt_series.create`, `.update`,
`.set_template`, `.remove_template_version`, `.create_receipt`; the job
`packages/server/src/receipt-series-job.ts`; pages under
`/receipts/series`) and slice 4 in another form: the import gives a
template that was still running in the old system its kind, first period
and template version (spike notes 0017, "Recurring vouchers", rules 8 to
11). The import draft shows the document of the template for a voucher
made from one.

Differences from the proposal:

- Every receipt the job makes is `needs_review`, also for the kind "one
  document for all periods" (`ready` waits for Q-70).
- The job runs at start and every hour, at most 24 periods per series and
  run.
- A rejected receipt keeps its period taken for good.
- A version document is logged in the file access log under its series.
- "Running" in the import: no end before the cut-over and a voucher made
  from the template within two intervals before the cut-over; the first
  period follows the day of the latest voucher. A template whose positions
  have no confirmed target in the account mapping comes in without a
  template; nothing is guessed.

Limits:

- Not built: hints for overdue receipts and for a series that piles up
  unpaid receipts, assigning an uploaded document to a period (slice 3).
- Never tried with the real export and a filled account mapping: a dry
  run without mapping plans one running template, without its template.
- Tax codes of a template are not checked when it is saved; retention is
  not moved when a receipt of a series is edited by hand; identical bytes
  are stored once, so a second version with the same document has none.
- Web: the upload has no size check in the browser; no question before
  leaving the form with unsaved input; an error under a field stays until
  the form is sent again; looked at in screenshots of the e2e run (form,
  series page, phone) only.
- The full e2e run with `MARIE_E2E_SCREENSHOTS=1` failed once (not looked
  into); without screenshots all specs pass, and the series spec passes
  with them.

### Slice 2: the bank proposes (built 2026-12-09)

Commands `bank_transaction.series_proposals` (read, scope `bank:read`) and
`bank_transaction.book_series_proposals {ids}` (scope `bank:write`, risk
`irreversible`, so an agent waits for a person; it needs `ledger:write` and
`receipts:write` beside it); `bank_transaction.suggest` carries the single
proposal as `seriesProposal`. Code: `packages/bank/src/series-proposals*.ts`.
Web: the block "Wiederkehrende Belege" on the bank page and the section on
the transaction detail (`SeriesProposals.tsx`).

- Which: open outgoing transactions whose counterparty IBAN equals, without
  spaces and case, the IBAN hint of an unbooked receipt with a period
  (`needs_review` or `ready`, no booking draft, not a credit note), same
  currency. Transactions are taken oldest first; a receipt goes to one
  transaction only. Among the receipts with that IBAN one with the gross
  equal to what is left of the transaction wins (oldest period first), else
  the oldest period is proposed with the difference.
- States: `exact`, `differs` (never confirmed through the proposal),
  `waits_for_document` (series kind `per_period`, receipt without a file;
  an equal amount is the precondition, a different amount shows `differs`).
- Confirming recomputes each proposal, then (per item, in a savepoint on
  PostgreSQL) marks the receipt reviewed by the caller
  (`markReceiptReady`, the logic of `receipt.mark_ready`) and books it as
  `bank_transaction.match {receiptId}` does (`bookReceiptOnTransaction`,
  extracted from it, no second path). The entry is a DRAFT on the booking
  date of the transaction; posting it makes the receipt `booked`. An item
  that no longer qualifies or whose booking is refused is reported with its
  code and leaves nothing behind; the others go on.

Limits:

- A transaction stored with spaces in its IBAN is found by the detail
  proposal only, not by the list (the list uses the IBAN text search, as the
  private proposals do). The list reads at most 200 open transactions per
  IBAN.
- The assignment looks at every unbooked receipt with a period of every
  series (one read per series and receipt); fine for a handful of series.
- Without savepoints (the in-memory stores) a refused item restores the
  receipt's status by hand.
- A receipt in a foreign currency is proposed only when the bank account has
  that currency, and is then booked like any foreign receipt (the whole
  amount of the transaction as base amount); not tried.
- No e2e of a different amount or of a receipt that waits for its file (unit
  tests only); not looked at on a phone.

### Slice 3: documents and hints (built 2026-12-09)

Commands `receipt.attach_file {receiptId, file}` (risk `draft`, inverse
`receipt.reject`, scope as `receipt.capture`), `receipt_series.assign_receipt
{seriesId, period, receiptId}` (scope `receipts:write`, risk `irreversible`,
so an agent waits for a person: it rejects a receipt) and
`receipt_series.hints` (read, `receipts:read`); `overview.get` carries the
counts as `seriesHints` (null without `receipts:read`). Migration 0070.
Code: `packages/receipts/src/series-hints.ts`, `commands-series.ts`. Web:
`AttachDocument.tsx`, `AssignSeries.tsx`, `SeriesHints.tsx`, the card on the
overview page, `?end=true` on the series page.

- Attach: only for a receipt without a file that is not booked, rejected or
  frozen. The file is stored, checked and given retention like a captured
  one; the audit log is written as for other receipt writes. No extraction
  runs afterwards.
- Assign: the receipt needs a file and no series; the period must be on the
  grid and not later than the next upcoming one. A receipt already holding
  the period must be series-made, without a file, not booked and without a
  booking draft: it is rejected in the same transaction with the fixed
  reason "replaced by an uploaded document" (the web app shows its own
  sentence for exactly this text); otherwise `period_taken`. Without lines
  the receipt gets the template version's lines (and totals); empty
  supplier, VAT id, currency and payment hints are filled from the version,
  filled fields are never overwritten; dates are not touched.
- Migration 0070: `series_id`, `series_period` and `series_version_id` may
  be set together once on a receipt that has none, has a file, is not
  booked, imported, rejected or duplicate and has no entry; never changed or
  cleared afterwards. The unique index leaves out rejected receipts; the job
  and the period list still count a period as taken by any receipt and show
  the non-rejected one. `receipt.reopen` of a rejected receipt whose period
  is held again fails with `period_taken`.
- Hints: `overdue` (due more than 7 days ago, constant
  `OVERDUE_AFTER_DAYS`, status inbox, needs_review or ready),
  `waiting_for_document` (`per_period`, no file, waiting status) and
  `stalled` (a running series whose three newest period receipts are all
  overdue). Counts are complete, up to 20 items per kind. The series
  overview shows the lists at its top (nothing when all are empty); a
  stalled line links to the end dialog of the series page.

Limits:

- No extraction after attaching a document (`receipt.extract` works for
  inbox receipts only); the person fills the form.
- Dates are not filled on assignment, so a captured receipt without a due
  date never counts as overdue.
- The hints read the period receipts of all series (fine for a handful).
- The rejected reason is a fixed English text, not a code.
- The e2e hint case uses the real calendar (a series started months back),
  not a moved clock; the 7-day edge and "three stalled" are covered by
  server tests with a fake clock.
- Not looked at on a phone; the PDF viewer of the attached document was not
  checked beyond the e2e.
