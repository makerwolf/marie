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
  then it is a command. (Built 2026-12-12, see "As built".)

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

Not built then: a screen (built 2026-12-12, below); in the import, a part
payment inside a settlement and a part without a document.

Run once against the first user's export, in a later run over an
installation where an earlier run had left the documents unbooked: the
settlements whose documents were all planned were applied, none was refused.

## As built (2026-12-12): the screen

**Server.**

- `bank_transaction.settle_preview` (read, `bank:read` plus
  `invoices:read`, `receipts:read` or `ledger:read` for the kinds of parts
  given) takes the input of `settle` with one part or more and stores
  nothing. `settle` and the preview share one planner (`planSettlement`
  in `packages/bank/src/matching.ts`); `settle` throws the first problem
  with the codes of before. The preview reports per part its effect on the
  bank account (signed, money in positive) or its problem, and for the
  whole `explained`, `transactionOpen`, `left`, the problems of the sum
  (`too_few_parts`, `duplicate_document`, `settlement_dates_differ`,
  `wrong_direction`, `amount_exceeds_remaining`, `period_filed`, ...) and
  `canSettle`. Each part plans in a savepoint, and the whole preview in a
  savepoint that is always rolled back: planning may create a system
  account (fixed assets, tax-office charges) or take a row lock, and a
  preview must leave nothing behind.
- A link of `bank_transaction.get` and `.list` carries `documents`, every
  invoice and receipt of its entry in line order; `invoice` and
  `receiptId` stay the first one (an invoice before a receipt).
- `journal.documents` (read, `ledger:read`; lists are null without their
  read scope): the invoices with their payment on the entry, the receipts
  booked by it, the linked bank transactions and the movements (lines of
  no document and not on the bank account, per account). `settlement` is
  true for more than one document, or one document and a movement; a
  settlement of movements only is not recognised.

**Web** (`packages/web/src/features/bank/SettleEditor.tsx`,
`SettleSearch.tsx`, `settleModel.ts`; `features/journal/SettlementParts.tsx`).

- On an open transaction, "Mit mehreren Teilen erklären" opens the editor
  in place (not a dialog, so that a phone and a list of twenty parts
  work). A search over open invoices and ready receipts of both
  directions, with a checkbox per hit and "select all shown"; a fee
  without a document (direction, category, tax code, gross); a payment
  date. The amount of an invoice is editable (default what is open), a
  receipt is whole. A sticky summary shows open, explained and the rest
  from the preview (debounced, one call for all rows); a rest may stay
  open (Open 3). The draft is made only when `canSettle`; posting is the
  usual "Buchen". A short text says that each part is booked gross and
  only the bank account shows the difference (section 4).
- The transaction, the entry, the invoice page and the receipt page list
  every part of a settlement with links. The reversal dialog says that
  only the whole entry is reversed, names the documents and says that the
  transaction is open again.
- e2e `packages/web/e2e/bank-settle.spec.ts`: three invoices in one sum
  (keyboard only), an invoice against an expense receipt (phone), an
  invoice less a bank fee (posted and reversed), a pay-out of twenty
  invoices less a fee receipt.

Decided in this slice: proposals of a combination of open invoices for a
transaction are a later slice (built the same day, below). The screen comes first, and a pay-out of a
payment service names the service, not the customers, so a proposal by
customer would not reach the largest case.

Limits: a receipt is booked whole; a document in a foreign currency can
be added and is refused at its row; a cash discount is no settlement
(ADR-0021); section 4 is still an assumption (Q-50). A fee row of the
screen is a category only; the search shows at most 50 hits and reads at
most 100 invoices per status and 100 ready receipts; the editor keeps
nothing after closing or a reload; `canSettle` does not look at the
write scopes of the caller; no preview test of `settlement_dates_differ`
and `period_filed`; the pages were not looked at by eye.

## As built (2026-12-12): proposals of a combination

`bank_transaction.suggest_settlement` (read, `bank:read` and
`invoices:read`; rules in `packages/bank/src/settle-proposals.ts`, fixed,
no model) proposes open invoices (issued or partly paid, in the currency
of the transaction) for a credit:

- `numbers`: two or more invoices whose numbers the remittance of the
  transaction or of a batch detail names (the number search of
  `bank_transaction.suggest`), whatever their sum, with the difference.
- `customer`: per contact that `suggest` would recognise (IBAN of an
  earlier payment, name equal or contained), its open invoices (at most
  20, oldest due first), subsets of two or more that sum to exactly the
  open amount; one depth-first search capped at 100 000 nodes
  (`searchCut`); fewer invoices first, then older; `ambiguous` when more
  than one fits; never invoices of two customers together.
- At most three proposals, `numbers` first. None at all when a single
  invoice equals the open amount (the single suggestion covers it). A
  debit gets none.

The settlement section shows the proposals above "Teile festlegen";
"Vorschlag übernehmen" opens the editor with the invoices at what is open.
Nothing is booked before the person books.

Limits: invoices only (no receipts, no fee: a difference is named, the
fee is added by hand); no proposal for a pay-out whose remittance names no
numbers; the number search finds a number inside a longer one (as the
single suggestion does); the texts were not read by the owner.

## As built (2026-12-13): foreign-currency receipts

A receipt in another currency than the bank account (ADR-0026, ADR-0045
slice 3) can be a part of `bank_transaction.settle` and its preview. The
receipt part takes `amount` (positive minor units of the bank account: what
the account pays or receives for the whole document), and optionally
`vatRate` and `vatRateSource: 'import'`, exactly as `bank_transaction.match`
does, and plans through the same `planReceiptBooking` call (`baseAmount`,
`vatRate`, `vatRateSource`). The amount is required: there is no "what is
left" default because the other parts share the transaction (`amount_mismatch`
at the part, also in the preview). A receipt in the bank's currency still
refuses `amount` and the rate. The sevdesk import passes the bank amount and,
for `as_booked`, the old rate of the voucher to the part; a voucher paid in
cash stays out (settlements are bank only). The web editor shows a required
field "Betrag auf dem Konto" at the row of such a receipt.

Limits: an invoice in a foreign currency is still refused as a part; the
amount is never proposed; the entry of such a part follows the rules of a
single match (the tax is converted, not the stated one, Q-72 e); not tried
with the real export, a real payout statement or on a phone.

## As built (2026-12-16): receipts, debits and a card for the strong proposal

`bank_transaction.suggest_settlement` now proposes for a debit too, and
for receipts. A document has a `kind` (`invoice` or `receipt`); the output
field `invoices` is replaced by `documents: [{kind, id, number, name,
openAmount, date, receiptDirection?}]` and every proposal has `strong`.

- Candidates: a credit takes the invoices as before and, when the caller
  holds `receipts:read`, ready unbooked income receipts and credit notes;
  a debit takes ready unbooked expense receipts (needs `receipts:read`; a
  credit still needs `invoices:read`). Only documents in the currency of
  the transaction. The receipt loop (number, payment reference, IBAN hint,
  the direction rule) is `readyReceiptCandidates` in `matching.ts`, shared
  with `bank_transaction.suggest`.
- `numbers`: if all documents found by number add up to the open amount,
  that is the proposal. If not, the subsets of two or more that add up
  exactly are searched (a number can be contained in another one): exactly
  one is proposed with difference 0; several give the best (fewer first,
  then older) with `ambiguous`; none gives all of them with the difference
  as before. Invoices and receipts can be found together.
- `customer`: invoices per contact as before; receipts per party that
  names the transaction's IBAN (`iban_known`, source `receipt_hint`) or
  whose supplier name is equal or contained, grouped by normalised
  supplier name. Invoices and receipts are never combined.
- "One single document covers it: no proposal" stays, except that a
  `numbers` proposal that adds up exactly is always given (also beside a
  single document of the party that equals the amount; then it is the only
  proposal).
- `strong` is a hint: rule `numbers`, difference 0, not ambiguous, search
  not cut, every document found by a number of its own (not all by one
  customer number); at most one proposal, never for `customer`. Nothing is booked.
  All three searches share one node budget.

Web: the card "Sammelzahlung: passt sehr wahrscheinlich"
(`StrongSettlement.tsx`) stands in the place of the single-match card and
calls `bank_transaction.settle` with one part per document and no amounts
("Alle zuordnen"). `strongView.ts` decides in one place what stands where:
no single card while the group card shows, its document goes back into the
list "Vorschläge" unless it belongs to the group, the documents of the group
are left out of that list, the list buttons step back, and the single card
and the list wait for both queries (no flash). "Vorschläge für eine
Verrechnung" lists receipts too and is asked for debits.

Limits: the card needs `ledger:write`, `receipts:write` and `bank:write`
even for invoices only; a credit without `receipts:read` finds invoices
only; a foreign-currency receipt is not proposed; not seen on a phone, in
English, or with the real export; the sentences were not read by the owner.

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
