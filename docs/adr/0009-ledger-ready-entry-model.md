# ADR-0009: Entry model that can grow into double-entry

- Status: Accepted
- Date: 2026-11-24
- Decided by: project owner (accepted 2026-11-25)

## Context

MARIE's users keep cash-basis books today. Some will grow into double-entry
obligations. The requirement is to extend later "without rebuilding
everything".

## Decision

All bookings are stored as balanced journal entries (lines summing to zero)
from the first version. "Category" in the simple UI is an `account` of type
income or expense. Bank, cash, VAT, receivables, payables and private
accounts exist as hidden system accounts and are filled in by a **posting
policy**. The MVP ships one policy, `cash_basis`; a `double_entry` policy can
be added later and is selected per dated tax profile period.

## Consequences

- The user never sees debit and credit in cash-basis mode; they pick a
  category and confirm a payment.
- Bank account balances, the VAT position and private withdrawals are correct
  as a side effect, which also gives cheap consistency checks (the bank
  account's ledger balance must match the statement balance).
- Slightly more rows and a posting layer that a pure "income/expense list"
  would not need.
- Reports for cash basis are queries over the same lines as later balance
  sheet reports.
- VAT timing is carried separately (`tax_point_date`) because it can differ
  from profit timing.

## Alternatives considered

- **Flat income/expense records:** simplest now, but double-entry later means
  a new model and a data migration for every user.
- **Full double-entry UI from the start:** contradicts the target group and
  the product principle of few concepts.
