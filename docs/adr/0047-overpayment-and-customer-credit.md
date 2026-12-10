# ADR-0047: Money received beyond an invoice: overpayment and customer credit

- Status: Accepted (2026-12-10); slice 1 (import) built, slices 2 to 4 not
  built
- Decided by: main session (2026-12-10), on the owner's decisions of that
  day: the import takes an overpaid invoice; a customer credit is built as
  one possibility; an overpayment is ordinary income with VAT
- Date: 2026-12-10

Builds on [ADR-0023](0023-advance-and-final-invoices.md) (advance and final
invoices, the table of deductions), [ADR-0025](0025-settlements-on-one-bank-transaction.md)
(a bank transaction may keep a rest) and [ADR-0021](0021-tax-period-of-corrections.md)
(the tax period of a refund).

## Context

A customer transfers more than the invoice says. Three things can be meant:

1. The customer gives more on purpose and the business keeps it (a tip).
2. The money is for later work: the customer has a credit that later
   invoices use up. The same state arises when a customer pays in advance
   on an advance invoice and the work is then invoiced in several later
   invoices (the owner had this case).
3. A mistake, and the business pays the excess back.

Before this decision:

- An invoice cannot take more than is open on it (`overpayment`, in the
  command, in the bank matching and in a database trigger).
- A bank transaction matched to an invoice takes the smaller of its rest
  and the open amount; the rest of the transaction stays open and "Ohne
  Beleg buchen" books it, for instance as income in a category. Case 1 was
  therefore possible by hand.
- The sevdesk import refused a payment larger than the open amount, and an
  invoice of an open year with such a payment was not planned at all.
- Nothing knew a credit of a customer. An advance invoice is settled as a
  whole by exactly one final invoice (ADR-0023, section 4).
- A refund is limited to what was paid on the invoice, so the excess could
  not be paid back as such.

## Decision

### 1. An invoice is never overpaid

The refusal stays. A payment covers what is open on the invoice; what the
customer paid beyond it is a booking of its own on the rest of the bank
transaction. The person says which of the three cases it is.

### 2. The import takes the payment up to the open amount (slice 1)

- A payment larger than what is open on its document counts up to the open
  amount. The document comes in as paid. The reason
  `payment_exceeds_document` is a note, no longer a refusal.
- In an open year the stored bank transaction is matched for the capped
  amount, so its rest stays open and the person books it in MARIE. The
  import does not guess which of the three cases it is.
- In a closed year the entry is planned for the capped amount. The excess
  is booked nowhere, as in the old system.
- A further payment of a document that is already paid in full is not
  imported and does not hold the document.

### 3. The rest kept as income (exists)

"Ohne Beleg buchen" on the rest, with a category and a tax code. The tax
is owed with the receipt, like any income under taxation by received
payments.

### 4. Customer credit (slices 2 and 3)

- **Tax and income at the receipt.** The owner's statement (2026-12-10): an
  overpayment is ordinary income with VAT. A credit is therefore not a
  liability account: the money is booked as income and output tax when it
  arrives, exactly as the payment of an advance invoice is (ADR-0023,
  section 2). What MARIE adds is the memory of it. Not reviewed by a tax
  advisor (Q-75).
- **A credit** belongs to a contact and a currency and has a source: the
  posted entry of a rest of a bank transaction booked as "Guthaben des
  Kunden" (category, tax code and rate chosen by the person, the
  suggestion is the invoice the transaction paid), or the posted payments
  of an advance invoice. It knows per tax rate the net and tax received
  and what later invoices have deducted.
- **Use.** An invoice to the same contact in the same currency deducts
  credit the way a final invoice deducts an advance invoice: frozen at
  the issue in the table of deductions, shown in the same block of the
  printed invoice, spread over the lines of the same rate, so income and
  tax are booked once. New against ADR-0023: the person chooses the
  amount, up to what is left of the credit and up to the lines of that
  rate; a credit can be used by several invoices; an advance invoice is
  `settled` when its credit is used up or the person says nothing more
  will be deducted.
- The rule of ADR-0023 holds: a deduction needs a line of the same rate.
  A change of the rate between the receipt and the supply is refused.

### 5. Paying a credit back (slice 4)

A debit bank transaction is matched to the credit, at most for what is
left of it. It books negative income and tax on the day of the refund, as
the refund of an invoice does (ADR-0021).

### 6. Slices

1. Import (section 2). Built 2026-12-10.
2. The credit from the rest of a bank transaction: model, command, the
   choice "Guthaben des Kunden" on the bank screen, the credits of a
   contact.
3. Deducting a credit on an invoice; part deduction of an advance invoice
   by several invoices.
4. Paying a credit back.

## Consequences

- Money a customer paid in advance is taxed when it arrives; a year's
  profit holds advance money of work done later (the nature of cash basis).
- The model of slice 2 serves only schemes where the receipt is the tax
  point. The Austrian module knows no other today.
- Section 4 loosens two rules of ADR-0023 (one final invoice per advance
  invoice; everything received is deducted). Its text is amended when
  slice 3 is built.

## Open

- Q-75 (tax advisor): the tip and the credit; whether a document is owed
  for a credit that no advance invoice names (see also Q-52, last part);
  the mistaken payment that is returned.
- Which kind of invoice deducts a credit: only `final`, or any invoice
  with a deduction block and its ordinary title. To decide with slice 3.
- The excess on a payment in cash, on an expense document (the business
  overpaid a supplier), and a credit in a foreign currency.
- A credit at the end of the business, and one that the customer never
  uses.

## Alternatives considered

- **A liability account "Kundenguthaben"**, cleared when the invoice comes.
  Refused: under cash basis and taxation by received payments the money is
  income and taxed at the receipt; a liability would move both to the later
  invoice. It would also need a new kind of booking target (a category
  booking takes income and expense accounts only).
- **Allowing an invoice to be overpaid.** Refused: income and tax of the
  excess would be spread over the lines of an invoice that does not name
  them, and every check of "paid in full" would need a second meaning.
- **The import books the excess as income by itself.** Refused: the import
  cannot know which of the three cases it is.
