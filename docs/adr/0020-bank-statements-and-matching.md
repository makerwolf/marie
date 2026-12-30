# ADR-0020: Bank statements by file import, and matching them to invoices and receipts

- Status: Accepted
- Date: 2026-11-28
- Decided by: project owner (proposed and reviewed by the main session)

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
- The first bank account books to the account with the system role `bank`.
  A role exists once per organization, so each further bank account gets an
  ordinary asset account of its own, created with it (no country prefix:
  the ledger stays country-neutral).
- The booking commands keep `bank | cash | private` and gain an optional
  `bankAccountId`. Without it, `bank` means the first bank account, so
  existing callers and tests do not change. `BookingEvent` gains an optional
  account id for the money side that overrides the role; `document_payment`
  gains the bank account beside its role.
- A bank account has a start date. Transactions before it are stored but
  are not open: they belong to the time before MARIE or to an imported,
  closed year (ADR-0017).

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
- Only booked entries are imported. Pending entries are skipped and
  counted in the result. Other camt messages (052, 054) are refused with a
  message that names what was expected.
- One entry on the statement is one transaction, also when the bank booked
  a batch; the details of a batch are kept with it and used for suggestions.
- Transactions are immutable. A second import of an overlapping statement
  adds only what is new. The key is the bank's reference where the file has
  one; otherwise a hash of account, booking date, amount, counterparty IBAN
  and remittance text, plus the position among identical rows of that day.
- Where the file states balances, the import checks opening balance plus
  entries against closing balance and refuses a statement that does not add
  up, naming the difference.
- Where the opening balance does not continue the closing balance of the
  statement before it, the import succeeds with a warning: a statement is
  missing in between.
- An import is undone as a whole (`bank_statement.discard`) only while none
  of its transactions is linked. The file stays in the write-once store.

### 3. State of a transaction

- `open`: nothing linked, or the links do not add up to its amount yet.
- `drafted`: the links add up, but at least one entry is still a draft.
  This is what an agent leaves behind for the person to post.
- `matched`: the links add up and every entry is posted.
- `ignored`: set by a person with a reason.

The state is derived from the links, as the paid state of an invoice is
today: a discarded draft or a reversed entry frees the transaction again.

### 4. Matching

- A link `bank_match` joins a transaction to a journal entry, with the
  amount it covers. The database checks two things: the links of a
  transaction never exceed its amount, and the links of an entry equal
  what the entry moves on that bank account's ledger account.
- One transaction can pay several invoices or receipts (one entry each).
  An invoice can be paid by several transactions. A receipt cannot: it is
  booked whole by one entry today, and that stays so in this slice.
- Matching reuses the commands that exist. `bank_transaction.match` with an
  invoice calls the logic of `invoice.record_payment`, with a receipt that
  of `receipt.book`, using the transaction's booking date and account; the
  caller may give another payment date. The result is a DRAFT entry as
  today; posting stays `journal.post`.
- `bank_transaction.match` with an existing entry links a payment that was
  recorded by hand before the statement arrived. The entry must move the
  linked amount on that bank account.
- `bank_transaction.book` covers movements that have no document: bank fees
  to a category (through the posting policy, as `booking.record_expense`),
  private withdrawals and deposits, and transfers between own accounts
  (both transactions are linked to one entry). The last two are plain
  entries without tax lines.
- Payments to and from the tax office are not part of this slice. One
  payment can cover VAT and income tax, and how the VAT accounts are
  cleared against it is not decided (open points). Until then such a
  transaction is booked by a manual entry and linked, or stays open.
- Every matching command refuses a date in a submitted VAT period, as
  `invoice.record_payment` does now.

### 5. Suggestions

`bank_transaction.suggest` lists candidates by fixed rules; no model is
involved. Candidates are issued invoices with an open amount and receipts
that are ready and not booked, in the direction of the transaction. They
come in this order, and within a step by the closeness of the date:

1. The invoice number, or the receipt's document number or payment
   reference (`paymentHints.reference`), is found in the remittance text,
   and the amount equals what is open.
2. The number or reference is found, the amount differs (part payment).
3. The amount equals what is open, and the counterparty IBAN is known:
   from the receipt (`paymentHints.iban`) or from a posted match with the
   same contact before. Contacts have no IBAN field; MARIE remembers the
   IBAN per contact when a match is posted.
4. The amount equals what is open, and the counterparty name is close to
   the contact or supplier name.
5. The amount equals what is open.

Each suggestion names its step and what was found, so a person (and an
agent) can see why. Nothing is matched automatically (but for one case, see the amendment of 2026-12-20): a suggestion becomes
a draft only by a command, and a draft counts only after `journal.post`,
which needs confirmation from a person when an agent asks for it.

Not in this slice: one transaction that equals the sum of several open
invoices, cash discounts, and amounts reduced by a fee.

### 6. Scopes and commands

New scopes `bank:read` and `bank:write`. Commands: `bank_account.create |
update | list`, `bank_statement.preview | import | discard | list`,
`bank_transaction.list | get | suggest | match | book | ignore | unignore`.
Matching to an invoice also needs `ledger:write`, to a receipt
`receipts:write`.

Remittance text and counterparty names are written by third parties. They
reach agents as data fields only, and the command descriptions say that
they are not instructions.

### 7. Screens

- Settings: bank accounts, with the saved CSV mapping.
- "Bank": drop a statement, see the preview, import. A list of transactions
  filtered to "open" by default, with the count and sum that are open and
  drafted per account, the period each account is covered by statements,
  and gaps between them.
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
- Booking by hand stays possible; a manually recorded payment is linked
  to its transaction later.
- The money side of the posting policy accepts an account instead of a
  role. This touches `@marie/ledger`, invoices and receipts; the default
  keeps them working unchanged. The sevdesk import does not use it.
- EBICS, when it comes, delivers camt.053 into the same import.

## Open points

- Which date counts as the day the money moved: booking date or value date.
  MARIE uses the booking date and shows both. For the tax advisor (Q-49).
- Bank fees deducted from an incoming payment (gross invoice, net
  transfer): not supported in this slice; the payment is recorded as a
  part payment. One entry with payment and fee is the intended rule, for
  the tax advisor whether it is right for the VAT figures (Q-50).
- Payments to and refunds from the tax office. **Decided 2026-11-29:**
  `bank_transaction.book` with the kind `tax_office` books the VAT part as a
  plain line on `vat_payable` and the rest (income tax and other personal
  charges, § 20 Abs 1 Z 6 EStG) on `private`; no tax lines, so no figure of a
  VAT return moves. `vat_input` is not cleared: the VAT position is the
  balance of `vat_payable` and `vat_input` together. Under the net method
  the VAT part is neither income nor expense (§ 4 Abs 3 EStG, EStR Rz 759);
  the gross method is not reflected in a profit report yet. Still for the
  tax advisor (Q-51).
- The balance of the ledger account beside the bank's balance: needs an
  opening balance, which comes with the carry-over into the first MARIE
  year (roadmap, migration).
- A receipt paid in instalments.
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

## As built (2026-12-16): a strong match

`bank_transaction.suggest` marks at most one suggestion with `strong: true`, a hint that the web app shows in a card at
the top of the transaction panel ("Passt sehr wahrscheinlich"). Nothing is matched or booked by it; the person still
presses "Zuordnen", and the card matches the whole amount, never a part. The rule is the pure function
`strongMatchIndex` in `packages/bank/src/suggest.ts`, applied to the full ranking before the limit cuts it:

- Only the first ranked candidate can be strong, and only with an equal amount (never step 2, never a foreign
  currency, never step 5).
- Step 1: strong unless the second candidate is step 1 too.
- Step 3, or step 4 with a name that is `equal` or `contains` (not `overlap`): strong when the date lies at most
  `STRONG_MATCH_MAX_DAYS` (60) days from the booking date (no date: not strong), no other candidate of step 3 or 4 has
  the same date distance, and the transaction has no `taxOffice` and no `privateProposal`.

The 60 days and the "same distance" tie rule are assumptions of the owner's brief, not measured on real data. The part
amount field moved into a closed "Nur einen Teil zuordnen" below the list; closing it clears the amount.

## As built (2026-12-16): from the receipt to the movement

The dialog "Beleg buchen" asked only for a date and "Bank", and booked past a movement that was already there. It now
asks `bank_transaction.suggest_for_receipt` (read only), the other direction of `bank_transaction.suggest`:

- Both directions share the candidates, `rankCandidates`, `strongMatchIndex` and the settlement proposals
  (`packages/bank/src/matching.ts`), so they cannot disagree about a step. The ranking of the movements is in
  `receipt-suggest-rank.ts`: step, then date distance, then the newer booking.
- A movement is `strong` only when its own forward ranking marks this receipt strong **and** no other movement is a
  rival (step 1: a second movement at step 1; step 3 or 4: another one of step 3 or 4 at the same date distance).
- Payments of several documents (ADR-0025) are offered when the sum is exact; a strong one replaces the strong single.
- The dialog preselects a strong option only, never overrides a choice, and books with `bank_transaction.match`,
  `bank_transaction.settle` or, without a movement, `receipt.book` with the id of the real bank account.
- `bank_transaction.match` takes a `supplyDate` for a receipt, because the dialog asks for it.

Limits: the newest 2000 open movements are read (`cut`), for payments of several documents the 10 nearest; a receipt in
a foreign currency is proposed by its number only and is otherwise found by the search; a payment of several documents
takes no supply date per receipt.

## As built (2026-12-16): linking an entry that exists already

An entry made on the bank account before the statement arrived left the movement open, and only `bank_transaction.match`
with `{entryId}` could link it. `bank_transaction.suggest_entries` (read only, `bank:read` and `ledger:read`) finds such
entries, and the bank page links them.

- Candidates are what `match {entryId}` accepts; opening entries are left out. Without a text they lie at most 90 days
  from the booking date; with a text there is no window. At most 500 are read (`cut`), the nearest by date.
- The ranking and `strong` are those of `suggest.ts`; the amount is the part of the entry no link covers, the date is the
  entry date, numbers and names come from the documents of its lines (else the description).
- The card "Schon gebucht" beats the cards of a document only when it fits at least as well (`entryWins` in
  `strongView.ts`): a match by number first, then the nearer date, a tie to the entry. Otherwise last month's entry of a
  monthly payment would hide this month's receipt.
- Linking makes no booking and keeps the entry date, also when the bank's date lies in another VAT period.

Limits: an entry on another bank account is not found; the bulk buttons for private and series proposals, the settlement
and `bank_transaction.suggest` itself do not look at existing entries; the 90 days are an assumption.

## As built (2026-12-16): the booking text of a receipt

`receipt.book` and the `{receiptId}` target of `bank_transaction.match` take an optional `description` (trimmed, 1 to 500
characters, like `bank_transaction.book`); without it the entry is named as before (supplier and document number, else the
file name). `bank_transaction.settle` is unchanged: its entry takes the text of the movement.

- The text is part of the booking and stands in the audit log like the text of `bank_transaction.book`: `journal.post` logs the
  whole entry anyway, so leaving it out of these two commands would hide nothing.
- The dialog "Beleg buchen" has the field "Buchungstext (freiwillig)" prefilled with the default (`bookTextModel.ts`); it sends
  `description` only when the trimmed text is not blank and differs from the default, for `receipt.book` and for one movement.
  For a payment of several documents it shows a hint instead of the field.
- Limits: the text cannot be changed after booking (reverse and book again); not seen on a phone.

## As built (2026-12-17): scopes of the documents in `bank_transaction.suggest_entries`

The command needs `bank:read` and `ledger:read`. What the documents of an entry say (the number and the name of an invoice; the
document number, supplier name and payment reference of a receipt) is data of another area, so it follows the rule of
`journal.documents`: invoice documents only with `invoices:read`, receipt documents only with `receipts:read`.

- The kind without its scope is not read from the database at all (`LinkableEntriesQuery.documentKinds`). It is therefore not in
  `documents`, not in the ranking (no step 1 or 2 by a number, no `number_*` reason, no IBAN of a receipt), not in `strong` and not
  searched by `text`.
- The description and the sequence number of the entry stay: they are ledger data that `journal.list` gives to every holder of
  `ledger:read`. For an entry booked from a document the description holds the number and the party anyway, so a caller with
  `ledger:read` alone can still find it by that text and may see a name-based step; only the fields of the documents are withheld.
- The web app sees no change: all four web roles hold both scopes (both are scopes that only read, so the advisor roles have them too). Only an
  agent grant that lacks one of them gets entries with `documents: []` for that kind.
- `text` no longer marks any entry `strong` (the search ranks what the person typed for).
- `bank_transaction.match { entryId }` refuses an opening entry (`entry_not_linkable`), in the command and in the database
  (`bank_match_guard`, migration 0099); links stored before stay.

## As built (2026-12-18): the date in the text of the movement

A card payment is booked a day or more after the purchase, and its text names the day of the purchase
("POS 4,00 AT K1 21.01. 10:15"). The receipt of that day was shown with "1 day apart" (the owner, 2026-12-18).

- `dateInRemittance` (`packages/bank/src/suggest.ts`) looks for the date of the candidate in the remittances: `DD.MM.`
  with its closing dot, `DD.MM.YY`, `DD.MM.YYYY`, `DD.MM` before a time, or the ISO date. A written year must be the
  candidate's. Without a year only a date on the booking date or at most 31 days before it is looked for.
- A hit counts as a date distance of 0 in both directions (`rankCandidates`, `rankMovementsForReceipt`,
  `strongMatchIndex`) and gives the reason `date_in_remittance`; `date_distance` follows it with the days to the booking
  date, as a third reason for the person (the owner, 2026-12-19), not for the order.
- The step does not change: an equal amount with the date in the text stays step 5 and is never "very likely" (changed on 2026-12-20, see the last section).

Limits: other ways of writing a date (`21/01`, `21JAN`, `210125`) are not read; for an invoice the date is its due
date, else its issue date; the proposals of entries that exist (`suggest_entries`) do not use it; tested with invented
texts and the one text of the owner's screenshot, not with the texts of other banks.

## As built (2026-12-18): the clearly best movement is chosen beforehand

The dialog "Beleg buchen" chose a movement beforehand only when it was `strong`; a movement of step 5 with the date in
its text had to be clicked first (the owner, 2026-12-18). The web app now also chooses the first suggestion when it is
clearly the best (`clearBest` in `packages/web/src/features/receipts/bookPaymentModel.ts`): its amount is equal, no
payment of several documents is on offer, the next suggestion is of a later step or further away in its date, and,
unless it is step 1, its date lies at most 60 days away. `strong` and its mark "very likely" are unchanged; the server
and the bank page are unchanged. A till receipt (2026-12-19; it was left out at first, and the owner's parking tickets
are till receipts) follows the rule with a date at most 7 days away, also at step 1, because it may have been paid in
cash; the date in the movement's text counts as the day itself.

Limits: the rule lives in the web app, an agent gets no such hint from `bank_transaction.suggest_for_receipt`; the 60
and the 7 days are constants; no e2e; not seen on screen.

## As built (2026-12-20): the date in the text makes a match very likely

An equal amount together with the date of the document in the text of the movement is `strong` now, so the bank page shows
it in the highlighted card (the owner, 2026-12-20: a motorway toll paid by card, whose supplier name the bank writes
differently). This replaces "never step 5" of the section of 2026-12-16 and "never very likely" of 2026-12-18.

- `strongMatchIndex`: a first candidate of step 5, or of step 4 with a name that only overlaps, is strong when it has the
  reason `date_in_remittance`, no other candidate of step 3 to 5 has the date distance 0 (two receipts of one day, or one
  dated on the booking date), and there is no `taxOffice` and no `privateProposal`. The step itself does not change.
- The rule is shared: `bank_transaction.suggest`, `suggest_entries` (the card "Schon gebucht") and, with no other
  movement at the same distance, `suggest_for_receipt` (the dialog "Beleg buchen").

Limits: a differing name of the counterparty does not count against the match; the ways a date may be written are those
of 2026-12-18; tested with invented texts, not seen on screen.

## As built (2026-12-20): very likely matches in the list

The bank list shows what the panel showed only after opening a transaction (the owner, 2026-12-20: prepared bookings should
be assignable fast).

- Server: `bank_transaction.strong_proposals` (`packages/bank/src/strong-proposals.ts`, scope `bank:read`, risk `read`).
  It reads the open transactions newest first (`limit` up to 200, `capped` when there were more), the candidate pool
  once, and per transaction the strong suggestion of `suggest`, the strong proposal of `suggest_settlement` and the
  strong entry of `suggest_entries` by the existing functions (`forwardSuggestion`, `settlementProposals`,
  `entrySuggestionsOf`, which was cut out of the handler of `suggest_entries`). Which of the three is shown is
  `strongWinner` (`strong-winner.ts`), the rule of `strongView` / `entryWins` of the web app. A transaction with a
  `taxOffice`, `privateProposal` or `seriesProposal` has none; a document or an entry that two transactions both
  propose is proposed for neither, also when the other one is on another bank account or beyond the limit (since
  2026-12-30; the newest 2000 open transactions are looked at for that). Kinds without the scope (`invoices:read`, `receipts:read`, `ledger:read`) are left
  out silently.
- Web: `TransactionList` asks for the command when the state filter is "open" or "all" and shows the proposal in the
  row (a sibling of the row's link, a column beside it from a list width of 64 rem, else below it) with **Zuordnen und
  buchen** (**Verknüpfen** for an entry that is posted). The click does what the card does (match, settle with the
  documents as parts, link) and posts the resulting draft (`listProposals.ts`); a refused posting leaves the draft and
  says so at the row. Above the list **Alle ansehen und buchen** opens a dialog with a checkbox per proposal and
  runs the chosen ones one after the other in the browser (no write command of its own), with a result per item.
  A button needs the rights of the card plus `ledger:post`.

Limits: only the oldest 200 open transactions are looked at; the rule of the winner exists twice (web `strongView`,
bank package `strongWinner`) and must be kept alike; the bulk run lives in the browser (a closed tab stops it, what was
done stays); the entry proposal links a draft entry and posts it; no database test of the command, no e2e; not seen on
a phone or in dark mode; the sentences were not read by the owner.

## Amendment (2026-12-20): the clearest case is booked by itself, when the organization says so

Decision (the owner, 2026-12-20): "nothing is matched automatically" (section 3) holds for every case but one, and for that one only when the
organization switches it on. The setting is off by default, per organization (`bank_setting`, migration 0108; `bank_settings.get`,
`bank_settings.set`).

**The rule ("clear")**, one pure function (`isClearProposal`, `packages/bank/src/clear-proposal.ts`), all of it must hold:

- the proposal is the strong single document of `bank_transaction.strong_proposals` (never a collective payment, never an entry that exists);
- step 1: the number of the document stands in the text of the movement and the amount equals what is open; since 2026-12-22 the payment reference
  of a receipt alone is not enough (it is often the same every month, so an open payment of an earlier month would be booked with the new receipt);
- the list of suggestions of the movement holds no other candidate at all (any step), so `forward.ranked` has exactly one entry;
- no entry of the books is very likely this payment (the `strong` one of `suggest_entries`; since 2026-12-30): it may be booked by hand already;
- movement and document are in the base currency of the organization;
- the movement was never linked, not even by a link that was reversed since (so a booking that a person reversed is not made again);
- no other movement proposes the same document, on any bank account (as in `strong_proposals`).

The documents are those of the candidate pool: receipts that a person has marked ready and issued invoices with something open. A person has
looked at a receipt before it is "ready" (the review page, `receipt.mark_ready`) and issued the invoice themselves; the rule adds no first look at
an unreviewed document. This is why only documents are taken and not entries, collective payments, private or tax-office proposals.

**The run** (`runAutoBook`, `packages/bank/src/auto-book.ts`): per clear proposal it calls the work of `bank_transaction.match` (the function
`matchTransaction`, link marked `automatic`, column `bank_match.automatic`) and posts the entry (`postEntry` of the ledger store, as `journal.post`),
in one savepoint: a refused posting (a filed VAT period, a closed year, any rule of the books) undoes the match, the movement stays open, no draft is
left, and the refusal is returned (`autoRefused`), never thrown. It runs, only with the setting on, at the end of `bank_statement.import` (not for a
statement of the old system) and `bank_connection.fetch` (the scheduled fetch too: its actor holds `ledger:write`, `ledger:post`, `receipts:write`
for it; also after a fetch with nothing new, because a document may have become ready since), for the bank account concerned. The outputs gain
`autoBooked`, `autoRefused` and `autoBookings` (movement, entry, document), which the audit log keeps, so each booking made by the rule shows there.
A failure of the run is caught and counted as 0; it never fails the import or the fetch. The command `bank_transaction.book_clear_proposals`
runs the same function on request (refused with `auto_booking_off` while the setting is off).

**Agents.** The run never starts inside a command of an agent (an agent posts only with a person's approval). `bank_settings.set` and
`bank_transaction.book_clear_proposals` have the risk `irreversible`: an agent's call waits for a person. Kinds the actor has no scopes for
(`bank:write`, `ledger:write`, `ledger:post`, `receipts:write` for receipts) are skipped silently, but still count as other candidates (since 2026-12-30).

**Web.** A switch on "Einstellungen, Bankkonten" with the explanation of what "eindeutig" means; a mark "Automatisch gebucht" on the row and at
the link of the panel (with the way to "Stornieren" on the entry); a filter "Automatisch gebucht" of the list (`automatic: true` of
`bank_transaction.list`; a link whose entry was reversed does not count); "N automatisch gebucht" in the result of an import and a fetch; one quiet
line above the list while the setting is off and a proposal shown is `clear`.

Limits: (the first version did not run when a document becomes ready or is issued later; it does since the paragraph below.)
Only the newest 200 open movements are booked from per run, and the newest 2000 are looked at for a second one with the same document. The rule needs the number in the text: a movement found by IBAN, name or date alone is
never booked by itself. A foreign-currency document is never clear. Receipts with warnings (for example a possible duplicate) are taken as the
person left them when marking them ready. Not tried with a real bank file or a real scheduled fetch; not seen on a phone or in English; the
sentences were not read by the owner.

### As built (2026-12-20): when a document becomes available

The rule also runs when the document comes after the payment: at the end of `receipt.mark_ready` and `invoice.issue` (the owner, 2026-12-20). The
packages of the documents do not know the bank: `@marie/core` holds a port (`DOCUMENT_AVAILABLE_HOOK`, `packages/core/src/document-available.ts`),
the two commands call it through `followDocument` when the unit of work has one, and `@marie/bank` fills it (`documentAvailableHook`,
`packages/bank/src/auto-book.ts`; the server adds it to the unit of work in `web/server.ts`, the in-memory setup in `invoicing-setup.ts`). It calls
`runAutoBook` with `only: { kind, id }`: `computeStrongProposals` loads the whole candidate pool (a rival document still makes a proposal not clear),
but does the per-movement work only for the newest 1000 open movements whose text holds a number of that document (`findNumber`, the normalisation
of the suggestions), and for the others that may pay it too (the same open amount, for example), and only a proposal for that document is booked. All rules of the run stay (setting on, never for an agent, the scopes, both
or nothing, the link marked `automatic`); the run is wrapped in a savepoint and caught, so it never fails `receipt.mark_ready` or `invoice.issue`.
Both answers gain `autoBooked: { booked: [{ transactionId, entryId }], refused }`, present only when something followed; the audit event keeps it.
Web: a notice on the receipt page and on the invoice page ("Die Zahlung war schon auf dem Konto: …") with a link to the transaction; the answer is
kept in the query cache, so a reload shows the booking in the books but not the notice.

Not triggered: `receipt.mark_ready` of a receipt that was ready already, the sevdesk import (`receipt.import_open`, `invoice.import_issued`), `invoice.import_*`,
estimates, and the generation of receipts of a series (`receipt.series.*` make receipts in review; marking them ready is `receipt.mark_ready`, so it
runs then). A reopened invoice issued again runs it too (a new revision of an invoice that is open). `receipt.book` of a receipt and the bank proposal
for a series receipt (`markReceiptReady` called by a bank command) do not run it: the person is on the bank page there. Limits: more than 1000 open
movements are not all looked at; the pool is loaded per call (one pass over the ready receipts and open invoices, as for a statement); never run
through a real server and PostgreSQL by hand beyond the database test; the notice was not seen in a browser or on a phone; the sentences were not
read by the owner.

## As built (2026-12-20): the service period of a receipt

A bill is often fetched long after it was paid (parking statements): its issue date is late, its service period lies at the debit. The
distance of a receipt to a movement is now the shorter of the days to the issue date and the days to the service period (0 inside it, else
to the nearer end; one service date alone counts as both ends). `candidateDayDistance` in `suggest.ts` gives it; the order, the reason
`date_distance` (with `basis: 'service'` only when the period gave the number), `strongMatchIndex`, the receipt direction
(`receipt-suggest-rank.ts`) and the sort of collective payments use it, so both directions agree. Limits: invoices are unchanged (due
date); the date in the text of the movement (`date_in_remittance`) still reads the document date only; the 60 and 7 days of the clear-best
rule in the web app follow the shorter distance too; not seen on screen; the sentences were not read by the owner.

## As built (2026-12-20): fewer clicks

Web only, no server change, no migration. On the review page the primary button of a receipt that is not ready is
"Buchen" (`ready-and-book`; Ctrl/Cmd+Enter does the same): it saves if needed, calls `receipt.mark_ready` and opens the dialog, unless the answer says the
rule above booked the receipt (`autoBooked.booked` not empty; the notice shows it). "Als bereit markieren" (`mark-ready`) stays, no longer primary. The
dialog "Beleg buchen" makes the draft by itself and opens at the preview when, once the payment data have loaded, the choice that counts is one movement
chosen by the rules and not by the person (very likely or clearly best), the receipt fits it and the form is valid without input; it names the movement and
offers "Zahlung ändern" (discards that draft, back to the form, no second automatic draft). A draft made that way is discarded when the dialog is closed
without posting (also one still being made when it is closed); a draft that existed before or that the person made with "Entwurf erstellen und ansehen"
stays on "Später entscheiden". The primary button of the preview is "Buchen und weiter" when a next receipt exists: it posts, goes on at once and leaves
"Gebucht als Nr. …" with a link in the query cache (shown on the page it leads to only, the next review page or the receipt list, gone after a reload; until 2026-12-21 it showed on every receipt page for a minute); "Nur buchen"
posts and shows the done step; without a next receipt the primary is "Buchen". Ctrl/Cmd+Enter in the dialog does the primary action of the step.
Limits: seen in component tests and e2e only, not by eye, on a phone or in English; Ctrl/Cmd+Enter inside the dialog has no test of its own; a draft the
dialog made by itself and that was left behind by a closed tab or a crash is an ordinary draft (the receipt then shows "Buchungsentwurf vorhanden"); the
automatic draft also happens for a payment of a very likely movement the person may not have looked at (the preview is the check before posting); the
sentences were not read by the owner.

The next receipt (2026-12-21): "Nächster Beleg" took the oldest receipt that needs work other than the current one, so from the second
oldest it went back to the oldest and two receipts took turns. It now reads the receipts in review, then those in the inbox, oldest first,
as one row and takes the one after the current receipt (the first other one when the current one is no longer in the row or is the last);
at most 200 of each list are read. A dialog of the receipt before closes when the page shows another receipt. Seen in a component test
only; that this was what the owner saw (the booking dialog and "Gebucht als Nr. …" staying on the next receipt) was not reproduced.

The next receipt (2026-12-24): the row had no receipts that are ready, so who booked from the tab "Bereit" got neither "Buchen und weiter" nor
"Nächster Beleg" and had to close the dialog and go back to the list (found by the owner). The row is now review, inbox, ready
(`useNextReceipt.ts`), each oldest first. The place of the current receipt is the one it had when the page opened: marking it ready or booking it does
not move the way on. When nothing waits, the done step has "Zu den Belegen" as its primary button. A receipt that is ready may still wait for its
payment and is offered all the same, after everything in review and in the inbox.

## As built (2026-12-21): the payment in the action bar

The review page shows, under its buttons, the payment the booking will take before the person clicks "Buchen" (`PaymentPreview`, test id
`payment-preview`): with one movement chosen beforehand "Zahlung: date · amount · party · account", with candidates but none chosen the number of
candidates, with none a sentence that the payment is chosen when booking, while loading a muted "Zahlung wird gesucht …", and with unsaved input a
muted sentence that the payment is looked for after saving. The line and the dialog share one decision, `preselectedMovement` in
`bookPaymentModel.ts` (a very likely or the clearly best movement the receipt fits); the dialog's automatic draft uses it too. With a movement chosen
the quiet button "Andere Zahlung" marks the receipt ready if needed and opens the dialog at its form (`autoDraft={false}` of `BookDialog`), without
the draft the dialog makes by itself. Web only, no server change. Limits: the suggestions come from the stored receipt, so a dirty form shows no
payment; a payment of several documents is never chosen beforehand and counts as candidates; the line asks the same query as the dialog (one more
request per page view); the count includes collective payments; not seen by eye, on a phone or in English (the line wraps under the buttons by CSS);
the sentences were not read by the owner.

## As built (2026-12-21): the payment card

This replaces the claims of "the payment in the action bar" above where they differ. The line under the buttons (`PaymentPreview`, test id
`payment-preview`) is gone; the review page has a card "Zahlung" (`PaymentCard`, test id `payment-card`, a section named by its heading) in the
accent colours of the theme (`--accent` border, `--accent-soft` ground, `--text`; no warning colour). It holds the primary "Buchen" (test id
`ready-and-book` while the receipt is not ready, `book` once it is, so the tests keep their ids; Ctrl/Cmd+Enter as before) and, with a movement chosen
beforehand, the quiet "Andere Zahlung". The action bar keeps "Speichern", "Als bereit markieren" and "Ablehnen". Card and action bar are one block
(`.dock`, sticky at the bottom of the fields pane); the block sits after the form in the DOM (the Save button names the form with `form=`), because a
sticky element cannot leave its parent and the taller block did not fit into the form. The card shows only where `canMarkReady` or `canBook` holds.
Content with a movement chosen beforehand: date, amount, party, account, the remittance shortened to one line (the whole text in `title`) and the
reasons of the suggestion in the words of the dialog (`reasonText`); without one the count of candidates or "none found" (button "Buchen …"); while
loading a muted line; with unsaved input the sentence that the payment is looked for after saving ("Buchen" saves first, as before); without
`bank:read`/`bank:write`/`receipts:write` or after a failed query only the button. On a phone the card is one line of facts, remittance and reasons are
left out by CSS. Same decision and same query as before (`preselectedMovement`, one more request per page view). Limits: all reasons of the
suggestion are shown, not only the deciding ones; the card is about 200 px tall on a desktop at a pane width of 500 px and takes a third of the pane,
and the action bar below it wraps to two rows there (as before); the key hint inside the accent button takes the button's colours by its own CSS;
seen in a throw-away screenshot run (desktop and 375 px, light and dark), not in English or on a real phone; the sentences were not read by the owner.

## As built (2026-12-21): the card under the amounts

This replaces the placement of the card above. Owner feedback of the same day. The card "Zahlung" is rendered only when `preselectedMovement` names a
payment (`usePaymentChoice` in `PaymentCard.tsx`, called by `ReviewFields`); not while the form is dirty or the suggestions load, not with several
candidates or none, so the texts for those cases (`review.payment.dirty|loading|choose|none|bookChoose`) are gone. It stands in the form in normal
flow directly after the amounts (after the stated-tax field), no longer in the sticky dock, which keeps only the action bar. Exactly one "Buchen"
exists: in the card when it is shown, else in the action bar before "Ablehnen" (same test ids `ready-and-book` / `book`, same handlers; Ctrl/Cmd+Enter
unchanged). "Buchen" and "Andere Zahlung" are `btn-sm`, like "Ablehnen", and none of the labels ends in "…" ("Ablehnen …" is "Ablehnen"). The same
day the note "Dieser Beleg wurde aus sevdesk importiert" left the fields pane: `ImportedNote` is now a muted tag in the header's meta line
(`imported-from`, `imported-from-invoice`) and the checksum is behind a small "Prüfsumme" button (`aria-expanded`, `imported-checksum` only while
open). Limits: while the suggestions load the bar shows "Buchen" and the card may take its place a moment later; component tests and the e2e run
only, not seen on a phone or in English; the sentences were not read by the owner.

## As built (2026-12-21): the card above the bar again, shown before the receipt is ready

Owner feedback of the same day, after the card stood under the amounts: it floats above the action bar again, in the sticky dock (outside the form).
The buttons of the card and of the bar stand in one grid of four equal columns (`actionButtons` in `Review.module.css`; card and bar are equally wide,
so every button has the same width; fewer buttons keep to the right; two columns on a phone); the state line of the bar stands above the buttons.

The owner saw the card only after pressing "Buchen", then the dialog for a moment, then the preview: `bank_transaction.suggest_for_receipt` answered
empty for any receipt that was not `ready`, so a receipt in review had no card, and "Buchen" marked it ready first. The command now looks at a receipt
in review (`needs_review`) as if it were ready: the receipt joins the candidate pool of the forward check and of the settlement proposals for this one
call, so `strong` and the payments of several documents are what they would be once it is ready. An `inbox` receipt still answers empty. Limits: the
card of a receipt in review may change when "Buchen" saves changed values; tested in memory only (no PostgreSQL test of the command); the card
itself is in no e2e (the harness has no movement that fits a receipt in review); not seen in a browser with a card.

## As built (2026-12-21): the number at a boundary, and the date in the text before a number with another amount

Two changes after a receipt paid by card ranked its payment second: the movement with that amount and the date in its text
(step 5, `date_in_remittance`) stood behind a movement whose text held the receipt number somewhere inside a long string, with another amount (step 2).

- `findNumber` still compares letters and digits only, upper case ("RE 2026-0001" is "RE2026-0001"), but a hit must start and end at a boundary of the
  original text: the text's start or end, a character that is no letter or digit, or a change between letter and digit. "1234" is found in "Rechnung 1234",
  "RE1234" and "INV-1234/x", not in "551234", "12345" or "4111123499". Every occurrence is checked. All callers get the rule (suggestions, settlements,
  strong proposals, automatic booking, existing entries). A number that a text writes with a letter/digit change inside a longer id is still found there.
- Order (`orderGroup` in `suggest.ts`, used by `rankCandidates` and `rankMovementsForReceipt`): step 1 first, then a candidate of step 3, 4 or 5 whose date stands in the
  text, then the rest; inside a group the order is step, date distance and the old tie-breakers. The `step` values do not change.
- "Very likely": step 2 is no rival of a step 5 candidate. A step 3 or 4 candidate is, wherever its date lies (the first can now be a step 5 candidate although
  a step 3 one exists); `strongMatchIndex` and `isStrongForReceipt` say so. The web app takes the server's order (`clearBest`) and `fitOf` already puts a date in the text first.
- Limits: a number that is split by spaces inside a longer digit run in the text (a card number printed in groups) is found at the group; the date rule
  reads `DD.MM.` forms and ISO dates only (as before); the test of `settle-proposals` for a number contained in another was rewritten, the combination
  by a contained number is gone; not seen on screen; the full test run of other packages was not done by the subagent.

## As built (2026-12-22): a payment that differs from the receipt by a few cents

The owner's case: the bank debited 2 cents more than the receipt states. Until now the movement was proposed only when the
number of the receipt stood in its text, the receipt was booked with the document's amount, and 2 cents stayed open on the
movement without a word.

- **A line that is no part of the document** (migration 0110, `receipt_line.payment_difference`): the amount the payment
  differs from the gross total, positive (more was paid) or negative. It has a category and a tax code, no tax, no asset
  choice, no private share; at most one per receipt; only on an expense receipt that is no credit note, in the base
  currency (`payment_difference_*` as refusals of `receipt.update` and as check errors; `payment_difference_tax_code`
  refuses a code with a rate above 0, reverse charge and intra-Community acquisitions). Every path that books a receipt
  books it with the other lines, so the bank account moves `paidTotal` (gross plus the line, on every receipt output;
  `receiptPaidTotal`). The sum checks, the low-value check, category defaults, the supplier history and the proposals
  leave the line out.
- **Matching by what was paid:** candidates, `suggest_for_receipt`, settlement and series proposals and the booking by
  itself compare `paidTotal` with the movement, so a receipt with its difference entered is found like any equal amount.
- **Step 6, a nearly equal amount** (`suggest.ts`): an expense receipt whose amount differs from what is open of the
  movement by 1 to 10 minor units (`NEAR_AMOUNT_MAX_DIFFERENCE`), without a number hit, is proposed when one more sign
  holds: a known IBAN, a close name, its date in the text, or at most 3 days between the dates (`NEAR_AMOUNT_MAX_DAYS`).
  Reason `amount_near` with the signed difference. It stands last, is never very likely, is no rival of another candidate
  and is never booked by the rule.
- **Web:** under the lines "Abweichende Zahlung eintragen" ("Tatsächlich bezahlt", "Kategorie der Differenz", the last
  chosen category remembered per organization in the browser; a tax code only when several without tax exist). The payment
  card, the dialog "Beleg buchen" and the bank page show a step 6 movement with "Differenz übernehmen" (the bank page: a
  link to the receipt with `?paid=`); nothing is chosen beforehand or booked by it. The dialog says what stays open on a
  chosen movement.
- **Tax** (sources read 2026-12-21 at RIS, by no tax advisor): what was paid is the expense (§ 19 Abs 2 EStG 1988); input
  tax is what the invoice shows (§ 12 Abs 1 Z 1 lit a UStG 1994), so the difference carries none. No rule for small
  differences was found; which category is right is the person's choice. A payment below the invoice is allowed (a cash
  rounding abroad) and only warned about: a discount changes the input tax (§ 16 UStG 1994, not read) and does not belong
  here (Q-83).
- **Limits:** not for income receipts, credit notes and foreign currencies; step 6 does not know the base currency (a
  receipt in another currency on an account of that currency is proposed and the line then refused); a difference entered
  by mistake makes a wrong movement an equal amount; `bank_transaction.match` itself takes no difference; `?paid=` does
  nothing where a difference is stored or not allowed; no e2e of the difference; the settlement with such a receipt has no
  test of its own; nothing was seen by eye, on a phone, in dark mode or in English; the sentences were not read by the
  owner.

## As built (2026-12-23): charges the bank names in its text, and a booking that says what it does

The owner's case (with invented amounts): an invoice over 138.00 Euro from abroad, debited as 140.30, with "SPESEN: 2,30" in the text of the bank. No movement
was proposed (the amount differs, the text holds no number), the dialog fell back to the bank account without a movement and to today's date,
and the person took the booking for one on the movement. The debit stayed open as a whole. The entry page named neither the bank
account nor the text of the bank.

- **Charges are read from the text** (`packages/bank/src/charges.ts`): a label (Spesen, Entgelt and four of its compounds, Gebühr, fee,
  charge) as a whole word, then an amount with two decimals. The first text that names one counts; two amounts in one text, another
  currency or a movement that is linked in part give none. The words are MARIE's own list; only the form "SPESEN: ..." was seen in a real statement.
- **An amount that adds up counts like an equal amount:** document plus charges is the debit, or document minus charges is the credit. Steps
  1, 3, 4 and 5 and "very likely" apply as they are, with the reason `amount_equal_with_charges` in place of `amount_equal`. Not for the entries that
  exist already, and never booked by the rule of clear proposals.
- **One entry for both:** `bank_transaction.match` takes `charges {amount, accountId?}` beside a receipt or an invoice. The entry is the one
  `bank_transaction.settle` makes of a document and a movement without a document; the receipt keeps its amount, so this is no payment
  difference (2026-12-22), which stays for what no text explains. Category and tax code are those the country module declares for bank charges
  (Austria: "Bankspesen und Kontoführung", no input tax, as the chart had them). A foreign-currency receipt takes what is left after the charges.
  Nothing is added silently: a call without `charges` leaves them open.
- **The person sees what is booked:** the preview, the last step and the entry page show the same block, read from `journal.documents`, so also
  for a draft opened again: the bank account, the movement with its amount, the text of the bank, what of it is the document, what the charges, and
  what stays open. A rest that stays open is a warning. So is a booking on a bank account whose movements are imported and which is linked to none:
  it names account and date and leads to the search.

Rejected: a payment-difference line on the receipt (the charge is the bank's, not the supplier's, and would have to be typed); booking the
charges by themselves without showing them (the owner wants to see what happens).

Limits: charges the bank gives as a field of a camt file (`Chrgs`) are not read; a card payment in a foreign currency names the original
amount in its text, which was not compared with a foreign-currency receipt (built the same day, next section; "E-COMM 20,00 US" is no such
text, "US" there is the merchant's country and the amount is Euro); a document picked on the bank page through
the search is matched without the charges; a till receipt or a settlement proposal does not know them; the entry has two lines on the bank
account (the document and the charges); the warning "Ohne Kontobewegung" needs `bank:read` and an account with imported movements, and does
not stop the posting; entries booked before are not searched for a missing movement (the entry page says so only when it is opened); never
run with a real statement; not looked at in dark mode or in English; the sentences were not read by the owner or a tax advisor.

## As built (2026-12-23): the amount of a foreign-currency receipt in the text of the bank

A receipt in another currency than the bank account was found by its number only, because its amount cannot be compared with the movement. A
card payment names no document number, so such a receipt was proposed for no movement and had to be searched for. The bank does write the
original amount into its text: "E-COMM 50,00 USD K1 20.02. 14:20 ... SPESEN: 1,39 KURS: 1,25000 VOM:19.02.2026" for a debit of 41.39 Euro.

- **The amount with its currency code counts like an equal amount** (`packages/bank/src/foreign-amount.ts`, pure): the receipt's amount, written
  with the decimals of its currency, and the three-letter code directly before or after it as a whole word. Steps 1 and 3 to 5, the order,
  "very likely" and the movement chosen beforehand in "Beleg buchen" apply as for a receipt in the base currency (a card text names the day of
  the purchase, so a receipt of that day without a rival is very likely). The reason is `foreign_amount_in_remittance {amount, currency}`.
  Without it a foreign-currency receipt is found by its number as before (step 2, never very likely).
- **A country is no currency:** "E-COMM 138,00 US" (two letters) is a Euro amount at a merchant in the United States, the case of the section
  above. Only a three-letter code equal to the receipt's currency counts.
- **The rate explains, it decides nothing:** when the same text names one labelled rate (Kurs, Wechselkurs, Umrechnungskurs, Devisenkurs, rate,
  exchange rate, fx rate) and the amount divided or multiplied by it is the movement less the named charges, give or take one minor unit, the
  reason carries `rate` and `converted` and the page says so. A rate that explains nothing is left out; the amount in the text still counts.
- **What is booked did not change:** the receipt takes what is left of the movement less the named charges, the charges go into the same
  entry (section above), and the tax base is converted with the reference rate of the day of the supply (ADR-0026), not with the bank's rate.
  The rule that books by itself stays closed for a foreign-currency document.

Limits: the format was seen in the statements of one bank; the labels of the rate are MARIE's own list; a currency sign ("$ 50.00") or a
code apart from the amount is not read; a space as thousands separator ("1 234,56 USD") reads as 234,56; an amount after an apostrophe
("1'050,00") is not matched; a movement linked in part names no charges, so its rate explains nothing; invoices in a foreign currency do
not exist yet; a document picked through the search on the bank page is still matched without the charges; a settlement of several documents
takes no foreign-currency receipt; the e2e screenshot was looked at in German light on a desktop only; never run with a real statement; the
sentences were not read by the owner.

## As built (2026-12-24): quick actions on an open movement, rare ways folded away

The panel of an open movement showed up to fourteen blocks of equal weight one below the other, and a private withdrawal, the simplest case, took
a scroll to the end and four clicks ("Ohne Beleg buchen", "Anzeigen", "Privat", the draft, "Buchen"). Web only, no command and no migration.

- **Quick actions** (`QuickActions.tsx`) stand under the header of a movement that can be matched. "Als Privatentnahme buchen" (a debit) or "Als
  Privateinlage buchen" (a credit) calls `bank_transaction.book` with the kind `private` and then `journal.post`, as "Zuordnen und buchen" of the
  list does: one click, no preview (the owner, 2026-12-23; a mistake is reversed). A refused posting leaves the draft with the reason. The button
  shows to a person who may write and post entries. "Umbuchung", "Finanzamt" and "Ohne Beleg (Kategorie)" open the form of "Ohne Beleg buchen"
  with their kind chosen and put the keyboard there; `open` and `kind` of that form live in the panel now.
- **The bank's data** keeps amount, matched and open amount, booking date, counterparty and text in sight; value date, IBAN, end-to-end id, bank
  reference and the account stand behind "Alle Angaben".
- **"Weitere Möglichkeiten"** (`MoreWays.tsx`) holds the part payment, the search for an entry, the settlement with several parts, the customer's
  credit and setting aside, closed. It is open by itself when a settlement is proposed inside, so that nothing MARIE proposes is hidden, and it
  closes again with another movement; closing it drops a typed part amount. A movement that cannot be matched keeps "Ignorieren" on its own.
  The inquiry stays in sight at the end.

Limits: the private button takes no booking text and books what is open of the movement (the form still does both with a draft); the four
buttons wrap to two rows in the side panel and to three on a phone of 360 px, which moves the data down; the customer's credit after an
overpayment is one click further away; the capture of `bank-settle.spec.ts` "case 8" scrolls to the top before its phone accessibility check
(a quick button failed `target-size` once, the cause, half under the sticky header, is a guess); seen in three e2e screenshots (German, light),
not in dark mode, in English, on a real phone or with a screen reader; the sentences were not read by the owner.

## As built (2026-12-24): the very likely matches shown whole

The block above the list and its dialog said a count, a date, a name, an amount and a number: nobody could open the receipt or read the bank's
text before booking. No migration.

- `bank_transaction.strong_proposals` gives with every proposal the movement as `bank_transaction.get` does: `amount`, `valueDate`,
  `counterpartyIban`, `remittance`, `endToEndId`, `bankReference`.
- **The block** (`StrongBulk.tsx`) shows the first three matches with the bank's text (two lines by CSS, the whole text in the page), the
  first reason, a link to the document and the booking button of the list row (the same `useBookOne`, so one booking runs at a time and a
  refusal shows at both places). After success a status line says it and takes the keyboard focus.
- **The dialog** shows a card per match (`StrongCard.tsx`): the whole movement, the document from `receipt.get` or `invoice.get`, a
  receipt's lines, every reason. A card reads its document only when it comes near the visible area, since there can be 200; what the
  proposal says stays when the read fails, and booking stays possible. A file is asked for only on "Beleg hier anzeigen" (every opening is
  logged) and only with `files:read`. Links open a new tab, so that the choice in the dialog is kept.

Limits: invoice lines are not shown; the category name and tax code label come from the lists of today (a code the country module does not
know for the date shows as its key); keyboard shortcuts of the viewer do not work inside a dialog; the dialog's look ahead works for the
window only, not for its own scroll area, so a card loads when it becomes visible; a settlement and an entry were seen in component tests
only, not in a browser; after a quick booking the block takes the next match into its three, without saying which; nothing was seen on a
real phone or with a screen reader; the sentences were not read by the owner.

## As built (2026-12-26): money that comes back without a document

An agent could not book a levy paid twice and paid back once, nor goods sent back: `bank_transaction.book` took the direction of the category from
the sign of the movement, so a credit went to income categories only, and a negative line was refused with `wrong_category_kind`. The way with a
credit note as a receipt worked before. No migration.

- **The category decides, the sign must fit.** When every line stands on the side opposite to the movement (an expense category on a credit, an
  income category on a debit), the lines are booked as that kind (`categoryBookingKind` in `packages/bank/src/matching.ts`) and must be negative, so
  that they add up to the movement; otherwise `amount_mismatch`. A mixture stays refused; a settlement takes the two as two parts. The same holds
  for a `booking` part of `bank_transaction.settle`.
- **Why a negative expense and not income.** EStR 2000 Rz 1058 speaks of income ("führt zu Einnahmen") when an expense is paid back; the profit is
  the same, and which line of the E 1a it belongs in is Q-37. A negative expense keeps the input tax right: § 16 Abs 1 and 3 UStG 1994 correct it in
  the period of the change, which is what a negative net does to the tax point (ADR-0021). It is also what a credit note does.
- **The page** ("Ohne Beleg buchen" and "Richtung" of a settlement part) asks "Einnahme oder Ausgabe?" and takes the amount without a minus. The other
  choice clears category and tax code.

Limits: nothing links the refund to the payment it takes back, so nothing checks category, tax code or that no more comes back than was paid;
MARIE does not propose that a credit is a refund; the sentences were not read by the owner.
