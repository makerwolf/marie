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
