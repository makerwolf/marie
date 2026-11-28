# ADR-0020: Bank statements by file import, and matching them to invoices and receipts

- Status: Proposed
- Date: 2026-11-28
- Decided by: main session; to be confirmed by the project owner

## Context

Under cash-basis accounting an entry arises when money moves. Today a person
records each movement by hand: `invoice.record_payment` for money received,
`receipt.book` for money paid, both with `bank | cash | private` as the
account. The chart has one bank account (`AT:sys.bank`). There is no record
of what the bank actually shows, so nothing tells the person which movements
are still missing from the books, and an agent has no list to work through
(exit criteria 2 and 3 of phase 1).

[ADR-0006](0006-bank-connection-ebics.md) settles the source: EBICS later,
camt.053 and CSV file import in the MVP, behind one `BankConnection`
interface. This ADR settles what happens after a statement arrives. EBICS
waits for the owner's offer from the Sparkasse (P4 in
[OPEN_QUESTIONS.md](../OPEN_QUESTIONS.md)).

## Decision

### 1. Bank accounts

- A new record `bank_account` per organization: name, IBAN (optional, for
  card or PayPal accounts), currency (the base currency only for now), and
  the ledger account it books to.
- The first bank account books to the existing `AT:sys.bank`. Each further
  one gets its own asset account (`AT:sys.bank.<n>`) created with it.
- The booking commands keep `bank | cash | private` and gain an optional
  `bankAccountId`. Without it, `bank` means the first bank account, so
  existing callers and tests do not change. The posting policy takes a
  concrete account id instead of only a role.

### 2. Import

- `bank_statement.import` takes a stored file (write-once file store, as
  receipts) and a bank account, and reads it with one of three parsers:
  camt.053.001.02, camt.053.001.08, CSV with a column mapping.
- The parsers live in a new package `@marie/bank` with no database access:
  file in, `ParsedStatement` out (account IBAN, period, opening and closing
  balance where the file has them, entries). Every entry carries booking
  date, value date, signed amount in minor units, currency, counterparty
  name and IBAN, remittance text, end-to-end id and the bank's reference.
- The CSV mapping (separator, encoding, date format, decimal comma, which
  column is what, one amount column or a debit/credit pair) is saved on the
  bank account after the first import. A preview of the first rows is shown
  before anything is stored.
- Transactions are immutable. A second import of an overlapping statement
  adds only what is new. The key is the bank's reference where the file has
  one; otherwise a hash of account, booking date, amount, counterparty IBAN
  and remittance text, plus the position among identical rows of that day.
- Where the file states balances, the import checks opening balance plus
  entries against closing balance and refuses a statement that does not add
  up, naming the difference.
- An import is undone as a whole (`bank_statement.discard`) only while none
  of its transactions is matched.

### 3. State of a transaction

`open` → `matched` (it is linked to one or more journal entries that add up
to its amount) or `ignored` (with a reason, for example "already booked
before MARIE"). The state is derived from the links, as the paid state of
an invoice is today: a discarded draft or a reversed entry frees the
transaction again.

### 4. Matching

- A link `bank_match` joins a transaction to a journal entry, with the
  amount it covers. One transaction can pay several invoices, and one
  invoice can be paid by several transactions.
- Matching reuses the commands that exist. `bank_transaction.match` with an
  invoice calls the logic of `invoice.record_payment`, with a receipt that
  of `receipt.book`, using the transaction's date and account. The result
  is a DRAFT entry as today; posting stays `journal.post`.
- `bank_transaction.book` covers movements that have no document: bank fees
  to a category, private withdrawals and deposits, transfers between own
  accounts (both sides are matched to one entry), and payments to or from
  the tax office against `vat_payable` / `vat_input`.
- Every matching command refuses a date in a submitted VAT period, as
  `invoice.record_payment` does now.

### 5. Suggestions

`bank_transaction.suggest` ranks candidates by fixed rules; no model is
involved:

| Signal | Weight |
|---|---|
| Invoice or receipt number found in the remittance text | strong |
| Amount equals what is open on the invoice or receipt | strong |
| Counterparty IBAN equals the contact's IBAN, or the IBAN of an earlier match with that contact | medium |
| Counterparty name close to the contact or supplier name | weak |
| Date within the due date, or within 60 days of the document | weak |

Each suggestion lists the signals that fired, so a person (and an agent)
can see why. Nothing is matched automatically: a suggestion becomes a draft
only by a command, and a draft counts only after `journal.post`, which needs
confirmation from a person when an agent asks for it.

### 6. Scopes and commands

New scopes `bank:read` and `bank:write`. Commands: `bank_account.create |
update | list`, `bank_statement.preview | import | discard | list`,
`bank_transaction.list | get | suggest | match | book | ignore | unignore`.
Matching to an invoice also needs `ledger:write`, to a receipt
`receipts:write`.

### 7. Screens

- Settings: bank accounts, with the saved CSV mapping.
- "Bank": drop a statement, see the preview, import. A list of transactions
  filtered to "open" by default, with the count and sum that are still open
  per account, and the balance of the ledger account beside the bank's
  closing balance.
- A transaction opens a side panel with the suggestions and their reasons,
  a search for any invoice or receipt, and the "book without document"
  choices.

### 8. Order of the work

1. `@marie/bank`: the parsers and the CSV mapping, tested on synthetic files
   only. No dependency on the rest; can run first and in parallel.
2. Database and commands: migration `0017_bank.sql`, repository, the
   `bankAccountId` in posting, import, matching, booking, suggestions.
3. The screens and an end-to-end test: import, suggestion, match, post,
   transaction matched, invoice paid.
4. Check with a real statement of the owner, by a script that prints only
   structure and whether it parsed (no contents, see CLAUDE.md).

## Consequences

- The UVA period can be closed against the bank: every open transaction in
  the period is visible, and an agent has a defined list to work through.
- Booking by hand stays possible; a manually recorded payment can be
  linked to its transaction later (`match` with an existing entry).
- The posting policy changes from roles to accounts for the money side.
  This touches `@marie/ledger`, invoices, receipts and the sevdesk import;
  the default keeps them working unchanged.
- EBICS, when it comes, delivers camt.053 into the same import.

## Open points

- Which date counts as the day the money moved: booking date or value date.
  MARIE uses the booking date and shows both. For the tax advisor (Q-49).
- Bank fees deducted from an incoming payment (gross invoice, net
  transfer): booked as payment plus fee in one entry. For the tax advisor
  whether this is right for the VAT figures (Q-50).
- Which formats the owner's bank delivers (camt.053 version, CSV layout).
  To be checked with a real file as in step 4.
- Foreign-currency accounts and card statements: not in this ADR.

## Alternatives considered

- **Matching without stored transactions** (a one-off upload that only
  creates entries): smaller, but loses the list of open movements, the
  duplicate check and the balance comparison.
- **Automatic matching above a score**: faster, but it would book without
  a person's look; MARIE books only on confirmation.
- **Model-based suggestions**: not needed for structured bank data; rules
  are explainable and testable. Can come later for the remittance text.
