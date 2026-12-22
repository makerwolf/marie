# ADR-0070: Tax owed by the recipient is booked when it arises, at its own rate, and deducted only where the law allows

- Status: Accepted and built (2026-12-23)
- Date: 2026-12-23
- Decided by: project owner (asked for the three grave findings of the audit of 2026-12-23 to be fixed; design by the main session)
- Changes: ADR-0057 ("Austria has one acquisition code, at 20 %")

## Context

An audit of intra-Community acquisitions (ig. Erwerb) found three faults. Nothing here was reviewed by a tax advisor.

1. **Unpaid purchases are missing from the VAT return.** The tax arises with the invoice, at the latest on the 15th of the month
   after the acquisition (Art. 19 Abs 2 Z 1 BMR); for a service from abroad at the end of the month of the service, also under
   cash-basis VAT (§ 19 Abs 2 Z 1 lit b second sentence UStG). MARIE books at the payment only, so the return of the right period
   lacks the figures, without a word, and the later booking is refused once that return is submitted. That cash-basis VAT does not
   move the tax point of an acquisition is our reading of the law; no passage of the UStR says so.
2. **One rate.** Every acquisition is booked at 20 %; the lines 073 (10 %), 008 (13 %), 125 (4.9 %) and 088 (19 %) are never fed.
3. **Input tax is always deducted**, also for passenger cars and the mostly non-deductible expenses. Art. 12 Abs 4 BMR says that
   § 12 Abs 2 Z 2 UStG does not apply to acquisitions (so they are taxed), and Art. 12 Abs 1 Z 1 second sentence that this tax
   cannot be deducted (UStR Rz 4060 and 4061). Vehicles with 0 g CO2/km are the exception (§ 12 Abs 2 Z 2a).

## Decision

### 1. Codes

`AT:vat.intra_community_acquisition` keeps its key and means 20 %, deductible. New: `_10`, `_13`, `_4_9` (from 2026-07-01), `_19`,
and for each of the five rates `..._non_deductible`. A code without deduction feeds 070 and the line of its rate, never 065. The
same gap exists for services from abroad (leasing of a car): `AT:vat.reverse_charge.foreign_service_non_deductible` (20 %) feeds 057
and never 066. Labels name the rate.

A document that shows no VAT does not say which Austrian rate applies. The proposal takes the highest rate, deductible, unless
earlier receipts of the supplier agree on another acquisition code; its mark says that books and food have other rates.

### 2. Category and deduction

A category whose default tax code is not deductible says that input tax of such a purchase is not deducted. So for a line with an
owed code: the proposal and the web form take the non-deductible sibling (same tax category, same rate), and the check
`owed_tax_deducted_on_excluded_category` warns when a person keeps the deductible one. A warning, not an error: a light truck is
booked on the same category and may be deducted.

### 3. The tax of an unpaid purchase

`receipt.book_owed_tax` books, for a ready receipt that is not paid, the tax only, and posts it. The entry has the date of the tax
point and, for every line with an owed code:

| Line | Account | Tax fields |
|---|---|---|
| C tax | `vat_payable` | code, rate, base, tax, tax point |
| D tax, deductible | `vat_input` | none |
| D tax, not deductible | the category | none |

The expense itself follows at the payment (§ 4 Abs 3 EStG, cash-basis accounting): `receipt.book` and every other way to book a
receipt then book the net amount and the payment only, without tax fields on the lines whose tax is booked already. The figures
of the return come from the first entry alone, so nothing counts twice and a payment after the submission is not refused.

- The receipt holds the entry in `owed_tax_entry_id`. While it is set the receipt is frozen as with a booking draft; only the
  payment booking may follow. Reversing the tax entry releases it; that is refused while the receipt has a payment booking (reverse
  that first). Reversing the payment booking leaves the tax entry in place.
- A receipt whose lines have no owed code has nothing to book. A capitalised line without deduction is refused (its tax belongs to
  the cost of the asset). A payment on or before the tax point needs no entry of its own; nothing changes there.
- When the payment turns out to give another tax point than the one booked, the booking says so (`owed_tax_point_differs`).

### 4. The VAT return says what is missing

`receipt.owed_tax_open` lists the expense receipts, in review or ready, without a booking, whose lines carry an owed code and whose
tax point lies in the period. The page of a VAT period shows them above the figures with one button that books the tax of the ready
ones; those in review link to the receipt. `vat_return.compute` and `vat_return.prepare` carry the warning `owed_tax_not_booked`
with the count, so an agent sees it too. It never blocks: whether a receipt in review is right is for a person to say. A receipt
without the acquisition code, or one never captured, cannot be found.

## Rejected

- **Only a warning.** The figures would still be wrong, and the owner would have to add them by hand.
- **Reading unpaid receipts into the return without an entry.** The return would hold figures the ledger does not, and the payment
  booking would still be locked out of the submitted period.
- **Booking every purchase at the invoice.** That is accrual accounting; the expense counts at the payment.

## Limits

- Existing entries are not changed. An acquisition booked with the wrong code or deduction is reversed and booked again.
- The difference of a cent between line 065 (sum of the rounded lines) and the tax the form computes from the total base stays.
- A missing delivery date is still replaced by the issue date.
- Not covered: exempt acquisitions (071), 076/077, new vehicles, triangular transactions, the acquisition threshold.

## As built (2026-12-23)

Migration 0113 (`receipt.owed_tax_entry_id` and the guards around it). `receipt.book_owed_tax` takes a description, which the web app gives in
the language of the page. Limits, beside the ones above:

- The list cannot know that a receipt was paid but its payment not booked yet. The box says so: such a receipt is better booked with its payment.
- A receipt without a date of the supply is dated by its issue date and marked "Datum angenommen"; one with neither date is not listed.
- The list reads every candidate one by one and shows at most 200. A foreign-currency receipt shows amounts only when a rate is stored.
- With the net method the tax without deduction is an expense at the tax point, not at the payment to the tax office; with the gross method it
  counts there and also as VAT received (Q-78 c).
- Reverse charge at 10 or 13 % has no code without deduction: the code stays and the warning shows.
- On a category without deduction the proposal takes the code without deduction even when an earlier receipt of the supplier was booked with
  the deductible one: until now there was no other, so the old code proves no decision.
- A tax entry in a submitted period is reversed only after a correction of that period was started, as any other entry.
- The in-memory stores know the refusals but have no test of their own for this case; the change to the handover list has none either.
- Seen in screenshots of an e2e run with invented data (German light on a desktop, the VAT page also at phone width), not with real books. The
  sentences were not read by the owner, and nothing here was read by a tax advisor.
