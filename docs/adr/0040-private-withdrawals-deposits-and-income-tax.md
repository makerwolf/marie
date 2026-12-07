# ADR-0040: Private withdrawals, private deposits and income tax are booked and can be evaluated

- Status: Accepted, built 2026-12-07
- Date: 2026-12-07
- Decided by: project owner (2026-12-07, in a design interview with the
  main session: when money went to or came from the owner as a person
  must be visible later; private invoices are not needed in the books)

Amends [ADR-0017](0017-rules-by-date-and-imported-years.md), point 5, and
the targets of the account mapping
([ADR-0038](0038-proposals-for-the-import-mappings.md)).

## Context

- MARIE already books private money:
  - `bank_transaction.book` with the kind `private` posts between a bank
    account and the system account `private` (equity), without tax lines.
  - A payment to the tax office posts its parts `income_tax` and
    `income_tax_charges` on the same account; the line carries the part as
    its purpose ([ADR-0035](0035-payments-on-the-tax-account.md); income
    tax is private under § 20 Abs 1 Z 6 EStG, source in
    [spike 0030](../spikes/0030-bank-notes.md)).
  - A receipt or an invoice payment with the payment account `private`
    posts against the same account.
- What is missing:
  - The import from sevdesk does not book them. In an open year the
    target `not_an_expense` of the account mapping makes no receipt and
    leaves the bank transaction open; the person books each by hand.
  - In a closed year a voucher on the old accounts "Privatentnahmen",
    "Privateinlagen" or "Einkommensteuer" lands on an archived account of
    the kind expense or income. Nothing marks it as private, and it would
    distort any profit computed for that year.
  - Nothing reads the private account: `journal.list` has no account
    filter and there is no page for it.
- The owner wants to see when withdrawals, deposits and income tax
  payments happened. Not wanted: a household book (what the money was
  spent on), private invoices, their files.

Terms are in [CONTEXT.md](../../CONTEXT.md), section "Private money".

## Decision

### 1. What counts

- Only money of the business that goes to or comes from the owner: a bank
  account today (the cash box is left out, see Consequences).
- Goods taken and the private share of a cost are not part of this (the
  latter waits for Q-56).
- There is no list of private purposes. The kind of a movement follows
  from what is already stored:
  - a line with the purpose `income_tax` or `income_tax_charges`: income
    tax;
  - any other line on a private account: a withdrawal when money leaves
    the business, a deposit when it comes in.
- Files of private vouchers are not taken over. The sealed export keeps
  them (ADR-0022).

### 2. Import, open years

- The target `not_an_expense` of the account mapping becomes three:
  - `private`: a private withdrawal or deposit; the direction follows
    from the amount of the payment.
  - `income_tax`: income tax or its refund.
  - `not_an_expense`: no receipt and nothing booked, as today.
- For a voucher whose lines all have the target `private` or all have the
  target `income_tax`, and that has exactly one usable payment on a bank
  transaction, the run books that transaction: kind `private`, or kind
  `tax_office` with the part `income_tax`. The pattern is the one of
  `tax_office_vat`.
- Any other such voucher (mixed lines, no or several payments, a payment
  from the cash box) is flagged and its transaction stays open, as today.
- The standard table proposes the targets: "Privatentnahmen" (9120),
  "Privateinlagen" (9150) and "Privat" get `private`, "Einkommensteuer"
  (9220) gets `income_tax`.
- Bank transactions that had no voucher in the old system stay open. They
  are caught by the proposals of section 4.

### 3. Import, closed years

- An old booking account that is private is created as an account of the
  kind equity whose parent is the system account `private` (the system
  role is unique per organization, so it cannot be given twice). A
  private account is therefore the system account `private` or a child of
  it; the evaluation reads both. Lines on an income tax account carry
  the purpose `income_tax`. This changes "imported as booked" of ADR-0017
  for these accounts only: the entries and amounts stay as they were, the
  account is classified correctly.
- Which accounts are private: the standard table for the old system's
  built-in accounts; for any other account the decision of the account
  mapping (`private`, `income_tax`), where the same account occurs there.
- An own account that occurs in closed years only stays as booked. The
  import report counts such accounts.
- No real import has run yet, so nothing has to be corrected afterwards.

### 4. Bank matching

- The organization profile holds the owner's private IBANs.
- A transaction to or from one of them gets the proposal private
  withdrawal or private deposit. A proposal is never booked by itself.
- Several proposals of this kind can be confirmed at once.
- Payments to the tax office keep their existing proposal with parts.

### 5. Evaluation

- A page "Privat", one year at a time, closed imported years included:
  - one row per movement: date, kind, amount, booking text;
  - columns: withdrawals, deposits, income tax (and the fourth below). Ancillary charges of the
    income tax count into the income tax column and can be unfolded in the
    row. A refund of income tax is a negative amount in that column, not a
    deposit;
  - a fourth column "privat bezahlte Belege": lines posted against the
    private account by a receipt or an invoice payment with the payment
    account `private` (a business receipt paid from the owner's pocket),
    each with a link to its document. They are deposits or withdrawals in
    the books but are kept apart, so that the deposits column holds real
    transfers and the page still adds up to the balance of the private
    account;
  - totals per month and per kind; a CSV download.
- A read command for agents returns the same rows.
- The year is that of the entry date (the day the money moved).

## Alternatives not taken

- A list of private purposes chosen per movement: more than the owner
  asked for; it turns the books into a household book.
- Private vouchers as receipts with a flag "private": a private document
  could end up counted as a business expense.
- Recognising the old private accounts only when the evaluation reads
  them: the accounts would stay expense and income in the books.
- Booking voucherless transactions from the old system's "private" mark:
  not known whether the export holds it; the IBAN proposals work
  regardless. To be looked at after the first test import.

## Consequences

- The rest of a tax office payment booked with the old shorthand (no
  purpose) shows as a withdrawal.
- A private withdrawal from the cash box cannot be booked (no kind
  `private` for the cash box). The owner rarely uses the cash box; it is a
  known limit.
- A voucher with private and business lines together stays flagged and
  unbooked.
- Storing private IBANs adds personal data to the organization profile;
  they must not reach the audit log in clear text (the backlog notes this
  already for `bank_account.create`).
- The account mapping file of the owner must be written again (new
  targets), as must the command-line fill dialogue and the skill
  `marie-import`.
- The private accounts of closed years no longer count as expense or
  income wherever a profit of an imported year is computed.

## As built (2026-12-07)

Four slices; their limits are in the Backlog of CLAUDE.md.

- Slice 1 (import, open years): a revenue voucher (deposit, refund of
  income tax) reaches the mapping only on the built-in accounts or an
  account named exactly Privatentnahmen, Privateinlagen or Einkommensteuer;
  an own-named account of that kind is dropped as before.
- Slice 2 (closed years): an organization without the system account
  `private` gets the private accounts as equity without a parent, and the
  evaluation misses them; accounts made by an earlier run are not
  reclassified. Profit (`packages/ledger/src/profit.ts`) counts income and
  expense accounts only, so the reclassified accounts drop out.
- Slice 3 (bank matching): migration 0063 (`private_ibans` on the
  organization profile, at most 10); the audit log keeps a count only; the
  list of proposals finds transactions through the IBAN text search, so an
  IBAN stored with spaces is proposed on its detail view only.
- Slice 4 (evaluation): `private.list` and the page `/private`; amounts are
  signed as in the ledger; totals per currency without conversion; no
  pagination; not looked at by eye.
- None of it was tried with the real export or a real bank statement; no
  e2e test of the new screens.
