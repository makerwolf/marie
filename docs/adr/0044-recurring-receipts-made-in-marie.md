# ADR-0044: Recurring receipts made in MARIE

- Status: Proposed (draft of 2026-12-08, not built; the owner decides the
  points under "For the owner")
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

Not verified: whether and under which conditions a contract serves as the
invoice for the input tax of every period (the "Dauerrechnung"), and what
a change of the tax rate or of the amount requires. No source was read for
this draft; it becomes a tax-advisor question before slice 1 books input
tax from a series without a file per period.

## Proposal

1. **Receipts appear by themselves on the due day** (the owner's decision,
   2026-12-08). A job of the server runs once a day and at every start
   and makes, per running series with a template, the receipt of every
   period that is due up to today and has none. It never makes a receipt
   dated in the future. A period has at most one receipt, so a second run
   or two servers make nothing twice, and days the server was off are
   caught up at the next start. The actor in the audit log is the system,
   with the series named.
   - The receipt is made, not booked: status as in point 4. Under
     cash-basis accounting the booking follows the payment (point 5).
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
   amounts change and old periods must keep what held then. Name, end and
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
2. Which of your running costs are "one document for all periods"? This
   decides how much the Dauerrechnung question weighs.
3. Should a confirmed bank proposal with the exact amount book without a
   further look (as proposed), also for an agent?
4. Is slice 4 needed, or do you complete the few imported series by hand?
