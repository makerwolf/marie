# ADR-0021: The tax period of corrections: change of the consideration or error

- Status: Accepted
- Date: 2026-11-29
- Decided by: project owner (proposed by the main session after the research
  of [spike 0030](../spikes/0030-tax-advisor-research-notes.md), Q-19 and Q-37)

## Context

MARIE assumed that every correction of a booking belongs to the tax period of
the original: a reversal keeps the tax point of the entry it mirrors, a
credit note on a reverse-charge purchase takes the tax point of its own
supply date, and a refund to a customer of a paid invoice is only possible by
reversing the payment. Once a period is filed, the lock of
[spike 0015](../spikes/0015-filings-notes.md) refuses all of these until a
correction of the return is started.

The sources say otherwise for changes of the consideration (credit notes,
discounts, refunds, bad debts, a supply that is undone):

- § 16 Abs 1 UStG: "Die Berichtigungen sind für den Veranlagungszeitraum
  vorzunehmen, in dem die Änderung des Entgeltes eingetreten ist." § 16 Abs 3
  extends this to bad debts, non-performance and undoing a supply. The
  recipient corrects the input tax the same way (§ 16 Abs 1 Z 2). [L]
- UStR 2000 Rz 2386: the correction is made in the period of the change and
  "kann nicht in einem späteren Zeitraum nachgeholt werden". [L]
- BMF note "Entgeltsänderungen in der Umsatzsteuervoranmeldung" and U 30a
  2026 section 3: changes of the consideration go into the current return
  "ohne Unterscheidung zwischen laufendem oder vorangegangenem
  Voranmeldungszeitraum". [L]

Real errors (a wrong tax code, a wrong amount, a forgotten receipt) are not
changes of the consideration: they are corrected in the original period by a
corrected return (§ 21 Abs 1 UStG; up to the due date the corrected return
counts as the return). [L] What a taxpayer files for an error found after the
due date is open (Q-19).

## Decision

### 1. Two kinds of correction, told apart by how they are recorded

| Kind | Recorded as | Tax point | Period |
|---|---|---|---|
| Change of the consideration | a booking with negative lines: a received credit note (`receipt.book` of a `credit_note`), a refund to a customer (`invoice.record_refund`), a negative line in `booking.record_*` or `bank_transaction.book` | the date of the change (below) | the period of the change |
| Error | `journal.reverse` of the wrong entry, then the right booking with the original dates | the tax point of the original | the original period |

There is no new column. The tax point date on each journal line already says
which period a line belongs to; the posting policy sets it from the kind of
booking. A negative document line is a change of the consideration; a
reversal is the correction of an error. `journal.reverse` keeps the tax point
of the original, as before, and its description says so.

Rejected: a "reason" flag on `journal.reverse` that moves the tax point of a
mirrored entry. A mirrored entry is the whole original amount on the
original's rate and dates; a change of the consideration is a new document
(credit note, refund) with its own date and amount. Keeping the two apart in
the commands keeps them apart in the audit log.

### 2. The date of the change (Austrian module, cash basis)

The country module decides it in `tax.taxPointDate`, which now learns the
side (input or output), the invoice date and whether the line changes the
consideration of an earlier supply:

- Output side (sales): the payment date, for a refund the day the money went
  back to the customer (§ 19 Abs 2 Z 1 lit b with § 16 Abs 1; UStR Rz 2387:
  a change before taxation is simply part of the tax computation).
- Input side, ordinary invoices: the later of the invoice date and the
  payment date, for a credit note the later of its date and the refund
  (§ 12 Abs 1 Z 1 lit a, b UStG; UStR Rz 1818; see Q-04).
- Input side, reverse charge and intra-community acquisition: the date of
  the credit note; without it the payment date, flagged as assumed.

Which date is "the change" when a credit note, the refund and a set-off with
another invoice fall apart is still a question for the tax advisor (Q-37).
The rate of a correction stays the rate of the original supply (UStR Rz
2385): the supply date of the credit note keeps selecting the tax codes.

### 3. Effect on the lock of a filed period

The lock does not change. It refuses a tax line whose tax point lies in a
submitted period. A change of the consideration now gets the tax point of the
change and so lands in an open period; an error correction still lands in
the original period and is refused until `vat_return.start_correction`. The
refusal message names both routes.

### 4. Refunds on outgoing invoices

`invoice.record_refund` records money paid back to the customer on a paid or
partly paid invoice: a draft entry with negative income lines (their share
of each line, as a payment takes it), a payment row with a negative amount,
the tax point on the refund date. Posted, it lowers what counts as paid; the
status follows (paid, partly paid, issued). An invoice whose payments net to
zero can be cancelled. Reversing a payment stays the route for a payment that
was recorded by mistake.

## Consequences

- A received credit note on a reverse-charge or intra-community purchase no
  longer lands in the filed period of the original supply.
- A refund to a customer after the payment month no longer needs a corrected
  return.
- Negative acquisition bases in a period are reported "analog" to domestic
  ones (BMF note): the base line is zero, the tax goes to line 090, the
  deduction to line 067; a warning asks to confirm it (Q-09).
- A negative reverse-charge total in a period has no documented rule; it is
  reported as a problem (Q-19).
- Every changed rule keeps `reviewedByTaxAdvisor: false` and cites the new
  source.

## Alternatives considered

- Keep the original period and require a corrected return for every credit
  note: contradicts § 16 Abs 1 and Rz 2386.
- Book every correction into the current period, errors included: contradicts
  § 21 Abs 1 and the way the administration speaks of correcting the
  original return for errors.
