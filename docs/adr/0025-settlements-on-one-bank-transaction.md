# ADR-0025: A settlement: one bank transaction for several documents, set off against each other, in one entry

- Status: Accepted
- Date: 2026-12-01
- Decided by: project owner (drafted by the main session)

Nothing here was reviewed by a tax advisor.

## Context

Money arrives that is less than the invoice it pays, because the payer kept
something back: a fee, a commission, a claim of their own. The old system of
the first user records this on one bank transaction with two payment links of
opposite sign: the invoice paid in full, an expense voucher paid in full, the
transaction being the difference. The same shape occurs with a revenue
voucher instead of the invoice.

MARIE cannot express it ([ADR-0020](0020-bank-statements-and-matching.md),
section 4, and "Not in this slice"):

- A link `bank_match` joins a transaction to one journal entry. The database
  checks that the link has the direction of the transaction, that the links
  of a transaction do not exceed it, and that the links of an entry do not
  exceed what the entry moves on the ledger account of the bank account
  (migration 0019).
- Every document gets an entry of its own: `bank_transaction.match` with an
  invoice records a payment, with a receipt it books the receipt.

So the payment of the whole invoice is more than the transaction
(`amount_exceeds_remaining`), and the expense has the wrong direction
(`wrong_direction`). The first real import run met both; the documents came
in and stayed unbooked.

Three neighbours of this case are open as well: one transaction that pays
several invoices in one sum, a fee deducted by a bank or a payment service
without a document of its own (ADR-0020, open points; Q-50), and a pay-out of
a payment service that covers many invoices less its fees.

What the sources say: nothing was read for this decision. Whether an amount
that is set off counts as received and as paid on that day, for income tax
and for VAT on a cash basis, is assumed here and not checked **[?]**; it is
part of Q-50.

## Decision

### 1. A settlement is one event and one entry

A settlement is a bank transaction explained by several parts, which may go
in both directions. It is booked as **one journal entry** that holds the
lines of every part, and linked to the transaction by **one** `bank_match`
with what the entry moves on the bank account in sum. The rules of the link
in the database stay as they are.

The parts of a settlement are posted together, and reversed together. There
is no state in which one part counts and another does not.

### 2. The command

`bank_transaction.settle` takes the transaction, an optional payment date
(default: the booking date of the transaction) and a list of parts:

- an issued invoice, with an optional amount (default: what is open of it);
- a receipt (booked whole, as today);
- a movement without a document, by kind and amount, as
  `bank_transaction.book` knows them (a fee to a category).

Each part is planned by the code that plans it alone today (the payment of
an invoice, the booking of a receipt, the booking of a movement), on the
payment date and against the bank account of the transaction. The lines of
all plans form the entry. The checks:

- the entry moves something on the bank account, in the direction of the
  transaction, and not more than what the transaction has left
  (the checks of `match` today, on the sum);
- at least two parts; a document appears once;
- every period the parts touch is open, as for a single match.

The result is a draft entry; posting stays `journal.post`. The scopes are
those of `match` with an invoice and with a receipt together.

`bank_transaction.match` and `bank_transaction.book` are unchanged. A part
that goes against the direction of the transaction exists only inside a
settlement.

### 3. Documents share the entry

A receipt and a payment each point to the entry that booked them, and the
database lets an entry belong to one receipt and to one payment only
(`receipt`: unique on the entry, migration 0007; `document_payment`: "an
entry belongs to at most one payment", migration 0011). Both rules are
lifted: an entry may carry several receipts and several payments. What
follows the state of the entry today (a payment is posted with it and
reversed with it; a receipt is booked with it and ready again after its
reversal; a discarded draft frees both) then applies to every document of
the entry.

### 4. Gross, document by document

Each part is booked as if it had been paid alone on that day: the invoice is
received in full with its VAT, the expense is paid in full with its input
tax. Nothing is netted in the figures; only the bank account shows the
difference. This is the "intended rule" of ADR-0020 for a deducted fee,
widened to documents. It is an assumption (Q-50).

### 5. The import

The import groups the payment links of the old system by bank transaction.
A transaction of an open year whose links, signed, add up to the transaction
exactly, and which has a link against its direction, is applied with
`bank_transaction.settle` instead of one match per link. Every other
transaction is applied as today. A group in which one document cannot be
planned (a revenue voucher of an open year, which is not imported yet) is
not applied at all and counted under a reason code of its own.

A later run applies the settlements that an earlier run left unbooked.

### 6. Not part of this decision

- A clearing account, and booking a document "paid by set-off" without a
  bank transaction.
- Reversing one part of a settlement: the entry is reversed whole and the
  transaction matched again.
- A receipt paid in parts (still booked whole).
- A cash discount: it changes the consideration and is not a set-off
  ([ADR-0021](0021-tax-period-of-corrections.md)).
- A screen. The matching screen gets the settlement in a later slice; until
  then it is a command.

## Consequences

- The rules of `bank_match` are untouched; two uniqueness rules elsewhere
  are lifted, which needs a migration and a look at every query that reads
  "the receipt of an entry" or "the payment of an entry" as one row.
- One command covers the four cases of the context: set-off against an
  invoice, several invoices in one sum, a deducted fee, a pay-out less fees.
- A correction of one document in a settlement costs the reversal of the
  whole entry.
- A settlement of many documents is one long entry. The journal shows it as
  one event, which it is.

## Open

1. Settled 2026-12-01: the owner accepted the decision knowing that two
   uniqueness rules have to be lifted for it (section 3).
2. Q-50 (deducted fee) now carries the set-off as well. Until it is
   answered, section 4 is an assumption.
3. Whether a settlement may leave part of the transaction uncovered, or must
   explain it to the cent. The checks of section 2 allow a rest, as `match`
   does.
4. The limits of one entry (number of lines) for a pay-out with very many
   invoices were not looked at.
5. Revenue vouchers of open years are not imported; a set-off against one
   stays out until they are.

## Status of implementation

Built 2026-12-01, in two parts:

- **Command.** `bank_transaction.settle` (`packages/bank/src/matching.ts`)
  and migration 0032. Beyond section 3 the migration changes the two guards
  that link a payment and a receipt to an entry: they required the entry to
  be made from that very document, and now also accept a draft entry of
  source `manual` that has a line carrying the document. The parts of a
  settlement must plan the same entry date (`settlement_dates_differ`).
- **Import.** The plan finds settlements and the run applies each with one
  call ([notes](../spikes/0017-import-sevdesk-notes.md), rules 101 to 108).
  Beyond section 5: a settlement whose payment links are dated on several
  days is not applied (`open_settlement_dates_differ`).

Not built: a screen; a link to a settlement entry shows one of its documents
as its origin; in the import, a part payment inside a settlement and a part
without a document.

Run once against the first user's export, in a later run over an
installation where an earlier run had left the documents unbooked: the
settlements whose documents were all planned were applied, none was refused.

## Alternatives considered

- **A clearing account.** Invoice and expense are booked against an account
  in between, and a third entry moves the rest to the bank. No rule of the
  database changes, but it needs a new system account (an existing
  organization does not get new template accounts by itself), a new payment
  account in two commands, three entries per case, a balance that stays
  when one of them is missing, and the transaction no longer points to the
  documents.
- **Links against the direction.** Every document keeps its entry, and a
  transaction may carry a link of the opposite sign as long as the sum
  fits. It maps the old system one to one and is the most flexible for
  pay-outs, but it weakens the central rule of matching (a link has the
  direction of its transaction), and it has states in between: with the
  expense linked alone, more is open than the transaction holds.
