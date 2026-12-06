# ADR-0037: A discount on the whole document

- Status: Accepted (not built yet)
- Date: 2026-12-06
- Decided by: project owner (2026-12-06: a discount on the whole document
  for estimates and invoices, used by the import as well)

## Context

- MARIE knows a discount per line only (`discount_bp` or `discount_amount`
  on `document_line`, `totals.ts` step 3).
- The old system knows a discount on the whole document. In the owner's
  export one estimate carries one (the import holds it back with
  `estimate_sums_mismatch`), two invoices of closed years do. The export
  gives the amount only (`sumDiscounts`, net), not whether it was a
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
