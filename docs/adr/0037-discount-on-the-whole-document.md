# ADR-0037: A discount on the whole document

- Status: Accepted, built 2026-12-06
- Date: 2026-12-06
- Decided by: project owner (2026-12-06: a discount on the whole document
  for estimates and invoices, used by the import as well)

## Context

- MARIE knows a discount per line only (`discount_bp` or `discount_amount`
  on `document_line`, `totals.ts` step 3).
- The old system knows a discount on the whole document. In the owner's
  export one estimate carries one (the import holds it back with
  `estimate_sums_mismatch`), two invoices of closed years do. The export
  gives the amount only (`sumDiscounts`, net, stored with a negative
  sign), not whether it was a
  percentage.
- Austrian law: the tax is measured on the Entgelt (§ 4 Abs 1 UStG 1994),
  and an invoice states the Entgelt and the rate that applies
  (§ 11 Abs 1 Z 3 lit e UStG 1994; both read at RIS on 2026-12-06). A
  discount granted on the invoice lowers the Entgelt, so it must lower the
  net per rate and the tax with it. Not reviewed by a tax advisor.
- EN 16931 carries a discount on the whole document as document level
  allowances (BG-20): one per VAT category and rate, with amount (BT-92),
  optional base and percentage (BT-93, BT-94), category and rate (BT-95,
  BT-96) and a reason (BT-97 or BT-98); their sum is BT-107 and
  BT-109 = BT-106 − BT-107 (BR-CO-13). To be confirmed by the validators
  of the repository, which are the check of record.

## Decision

1. **Where.** Estimates and ordinary invoices (`invoice` of kind
   ordinary). Not on advance and final invoices (ADR-0023) for now: the
   commands refuse it (`document_discount_not_allowed`). A cancellation
   document mirrors the discount of its invoice. Convert (estimate to
   invoice) and duplicate copy it; a reopened invoice keeps it in its
   revision.
2. **What a person enters.** Either a percentage (basis points 1 to
   10 000) or an amount in minor units in the price mode of the document
   (net amount for net prices, gross amount for gross prices), or none.
   Never both. Shown and typed below the lines in the editors.
3. **Computation** (`totals.ts`, one new step between 3 and 4):
   - The lines are computed as today; their nets are grouped by tax code
     and rate.
   - Percentage: each group gets `round(group net × bp / 10 000)`.
   - Amount, net mode: the amount is spread over the groups in proportion
     to their net (largest remainder, ties to the earlier group). Gross
     mode: the gross amount is spread over the groups in proportion to
     their gross before the discount, and each part is turned into net
     with the group's rate (as a gross price is, step 2).
   - The discount may not exceed the net of the lines (`RangeError`, the
     command answers `invalid_input`).
   - The tax of a group is computed on its net after the discount (step 4
     unchanged, on the reduced sum). Within a group the group's discount is
     spread over its lines in proportion to their net (largest remainder),
     so every line has a net after the document discount; the group's tax
     is then spread as today on those nets. Payments are booked line by
     line from these reduced amounts, so the ledger needs no change.
4. **Storage.** `document.discount_bp`, `document.discount_amount` (one of
   them or none) and `document.discount_net` (the computed total, net),
   also on `document_revision`; `document_line.document_discount_net` (the
   line's share). The database checks that the document totals equal the
   lines after their shares.
5. **PDF.** Below the lines: the sum of the lines, the discount (with its
   percentage when it is one) and the net after it, then the tax per rate
   and the gross, as today.
6. **E-invoice (CII).** One document level allowance per tax group with the
   group's share as BT-92, the group's net before the discount as BT-93
   and the percentage as BT-94 when it is one, BT-95 and BT-96 of the
   group, reason "Rabatt" (German) or "Discount" (English). BT-106 is the
   sum of the line nets, BT-107 the sum of the allowances, BT-109 the
   difference. Reading received e-invoices with document allowances is not
   part of this decision.
7. **Agents.** The draft commands of estimates and invoices take
   `discount: { percentBp } | { amount } | null`; get, list and preview
   return it with the computed `discountNet`.
8. **Import.** An estimate of the old system with `sumDiscounts` comes in
   with an amount discount in net mode equal to that amount, when the
   positions minus it give the sums of the old system; else it stays out
   with `estimate_sums_mismatch` as today. Invoices of open years with a
   discount on the whole document are not changed by this decision (the
   owner's export has none).

## Consequences

- Totals, PDF, CII, editors, convert, duplicate, cancellation and reopen
  all learn one new field; the line amounts every other module reads
  (postings, VAT return) are the reduced ones, so they need no change.
- A percentage applied per group can differ by a cent from the percentage
  of the whole net; the PDF and the XML show the per-group amounts, which
  add up.

## As built (2026-12-06)

Built as decided, points 1 to 8. What differs from the text above, or was
not decided there:

- **Shares.** `spreadDiscountAndTax` in `packages/invoicing/src/totals.ts`
  is the one stage for the normal computation and for the import (line nets
  given, shares and tax worked out). A line's `net` is after its share,
  `documentDiscountNet` is the share; `net + tax = gross` per line holds.
  The sevdesk planner has its own `discountedSums` (same rule, grouped by
  rate); a test checks it against `spreadDiscountAndTax`.
- **Storage.** Migration 0059: `discount_bp`, `discount_amount`,
  `discount_net` on `document` and `document_revision`,
  `document_discount_net` on `document_line`; checks that at most one of
  percent and amount is set and that the stored net is stated; the guard
  compares the sum of the shares with `discount_net` at issue and at
  re-issue. `document_lines_json` omits the share key while it is 0, so
  revisions stored before the migration still compare equal to an
  unchanged document.
- **Refusals.** A discount above the lines is `invalid_input`; one on an
  advance or final invoice is `document_discount_not_allowed`. In the
  import a discount above the lines is `invalid_input` too, totals that are
  not what the discount gives are `validation_failed`.
- **E-invoice.** BG-20 per category and rate with BT-92, BT-93 and BT-94
  (the last two for a percentage only), reason code 95, and BT-107 in the
  totals. The Mustang validator accepted all three new cases (a percentage
  over two rates, an amount in gross mode, the credit note 381 with the
  same positive values); nothing contradicted the ADR.
- **PDF.** The lines show the amount before the discount; the totals block
  shows the sum of the lines, the discount (with its percentage), with more
  than one rate the net after it, then the rows per rate. The block is net
  always, also for a document with gross prices.
- **Screens.** A field below the lines (none, percent, amount; German and
  English) in the invoice and estimate editors; rows "sum before" and
  "discount" in the totals of the editors and the issued views; the issue
  dialogs name the discount. Copying an issued invoice into a new draft
  keeps it.
- **Import.** A negative `sumDiscounts` (the old system's sign for a
  discount, seen in the owner's export) becomes an amount discount when the
  positions less it give the header sums (flagged
  `estimate_document_discount`); a positive one (a surcharge) stays out
  with `estimate_sums_mismatch`;
  `estimate.import_issued` takes `discount: {amount}` and checks the totals.

Tests: `discount.test.ts` (totals, with a random check of the sums),
estimate and invoice command tests, `invoice-discount.db.test.ts`
(migration, guard, reopen restore, cancellation), CII and PDF tests, three
validator cases in `pnpm --filter @marie/einvoice validate`, the import
plan and command tests, and one e2e case each in the invoice and estimate
specs.

Limits:

- The line amounts in the editors and issued views are the reduced ones
  (the PDF shows them before the discount); the hint
  `invoice.docDiscount.sharesNote` below the discount rows of every totals
  list says so.
- A percentage per group can differ by a cent from the percentage of the
  whole net (as noted above). A gross amount is rounded per group when
  turned into net, so the gross of the document can differ from "gross
  before minus the amount" by up to two cents.
- There is no duplicate command for invoices; copying an issued invoice goes
  through the web app, which sends the discount with the lines.
- The import recomputes the tax of the lines when a discount is present;
  the planner groups by rate, MARIE by tax code and rate. Where two tax
  codes share a rate the results may differ by a cent, and the import would
  then refuse the estimate with `validation_failed` (not tried).
- Invoices with a discount on the whole document are imported since
  2026-12-12 (see "As built (2026-12-12)"); the grouping by rate (not by tax
  code) of the planner holds for them too.
- Not looked at: the PDF of a discounted invoice by eye, the editor on a
  real phone, the issued estimate with a discount in the sevdesk import
  against the real export.

## As built (2026-12-12): invoices and the rounding cent

Two causes made the sevdesk import skip documents with `sums_mismatch`.

**Discount on an issued invoice.** The old system stores `sumDiscounts`
(negative) on an invoice too. `discountedPositions` (next to
`discountedSums` in `estimates.ts`; `discountedSums` is its sum, no second
logic) gives each position after its share of the discount, as
`spreadDiscountAndTax` does per line (tested per position against it). When
the positions less the discount give the header exactly (no rounding
tolerance together with a discount, as for estimates), the invoice is
imported with the discount: reason `invoice_document_discount` (flagged).
- A closed year books the amounts after the discount (the positions carry
  the discounted amounts, so the payments split by them).
- An open year keeps the lines from the ORIGINAL positions (net before the
  discount), carries `discount` and totals after it; `invoice.import_issued`
  takes `discount: { amount }` like `estimate.import_issued` and checks the
  totals (`validation_failed`). With `importedAs: "advance_invoice"` it is
  refused (`document_discount_not_allowed`), as an advance invoice of MARIE.
- A positive `sumDiscounts` (a surcharge) or a discount that does not give
  the header stays `sums_mismatch`.

**The rounding cent** (`reconcileSums`, `sums-rounding.ts`). sevdesk rounds
a half cent differently in the header and in a position (header 832 / 167 /
999, position 833 / 166 / 999). The header values win: the gross must match
the sum of the positions' gross, and per tax rate the tax may move by whole
cents (at most one per position) to a value within half a cent of the exact
tax of that rate's gross (a tie counts, so 166 and 167 are both allowed for
a gross of 999 at 20 %); the sum of those taxes must be the header's tax.
With several choices the fewest rates change, then the earliest. The cent
moves to the position with the largest gross of that rate (net against tax,
gross unchanged). Applied to vouchers, invoices, the amounts in a foreign
currency (separately from the Euro amounts) and estimates (not together
with a discount); anything else (two cents on a position, another gross, a
cent into a 0 % rate or across rates) stays a mismatch. Reasons
`sums_rounding_cent` and `estimate_sums_rounding_cent` (flagged, counted
per document).

Not known: whether sevdesk's own VAT figures used the header or the
positions; the bookings and totals here follow the header.

Limits: an advance invoice with a discount fails at the import command
(counted as a refusal); one tax code per rate is assumed, as for
estimates; the spread was tested against `spreadDiscountAndTax` with
synthetic cases and two real-shaped ones (both 20 %), never run with the
real export.
