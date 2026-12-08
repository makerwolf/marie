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

1. **No clock makes receipts.** MARIE computes the periods a series
   expects (from start, interval and end) and shows each as booked, open or
   missing. A receipt is made only by an act: of the person, of an agent,
   or by confirming a bank proposal (point 5). No background job, no
   receipts dated in the future, nothing to clean up when a contract ends
   unnoticed.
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
4. **A receipt of a period** (`receipt_series.create_receipt`, series and
   period): a receipt with the template's values of that date, status
   `needs_review` for the kind "one per period" (it waits for its file),
   `ready` for the kind "one for all". A period has at most one receipt
   (`receipt.series_period`, unique per series). An uploaded document can
   be assigned to an open period instead of starting an empty receipt.
5. **The bank proposes.** An open bank transaction whose counterparty IBAN
   is the series' and whose amount is the template's for an open period is
   proposed as "receipt of series X, period Y": confirming makes the
   receipt, books it and matches the transaction, as the private proposals
   do (ADR-0040 slice 3). A different amount is proposed with the
   difference shown and never booked without a look.
6. **Hints.** The overview names periods that are overdue (expected, no
   receipt, a tolerance of days after the due day). A series ends by its
   end date or by "Serie beenden"; it is never deleted while it has
   receipts.
7. **Retention.** The document of a series must be kept as long as its
   latest receipt requires; the retention date of the file moves forward
   with each new receipt (never back).
8. **Agents.** `create_receipt` is reversible (the receipt can be
   rejected); creating or changing a series and confirming a proposal with
   a differing amount wait for a person.

## Slices

1. Template, making and changing a series, the periods list, a receipt of
   a period by hand.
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

1. Is point 1 right (nothing is made by the clock; periods are shown and
   confirmed), or should receipts appear by themselves on the due day?
2. Which of your running costs are "one document for all periods"? This
   decides how much the Dauerrechnung question weighs.
3. Should a confirmed bank proposal with the exact amount book without a
   further look (as proposed), also for an agent?
4. Is slice 4 needed, or do you complete the few imported series by hand?
