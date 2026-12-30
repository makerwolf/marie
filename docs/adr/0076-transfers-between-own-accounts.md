# ADR-0076: Transfers between own bank accounts are recognised

- Status: accepted and built (2026-12-26)
- Decided by: the owner asked that the transfers between two own accounts
  of a business are booked by themselves, and chose the recognition
  with a switch that is off at first (2026-12-26). The rest is MARIE's choice.
- Related: ADR-0020 (bank statements and matching; the rule that books clear
  proposals by itself), ADR-0032 (bank fetch), ADR-0040 (private IBANs).

## Context

A transfer to another bank account of the same organization can be booked
since ADR-0020 (`bank_transaction.book`, kind `transfer`), but only by hand,
one movement at a time. A savings account is the common case: money moves
only between it and one business account, and a provider often cannot fetch
it, so its side of the transfer may never arrive in MARIE.

The bank states the IBAN of the other side for a part of the movements only
(about seven of ten in the trial of ADR-0032).

## Decision

### 1. No kind "savings account"

The IBAN of a bank account of MARIE is enough. A savings account is a bank
account with an IBAN, with or without statements. The rule therefore holds
for a second business account too.

### 2. The proposal

An open movement that was never linked is a transfer when the IBAN of its
counterparty is that of exactly one other active bank account of the
organization in the same currency, and the movement is not dated before the
start date of that account (its opening balance holds the money already). It
wins over a private IBAN, a document and an entry of another kind.

What booking it does, the first that applies:

| Kind | When | What happens |
|---|---|---|
| `entry` | An entry moves both accounts by this amount and its side on this account is not linked yet | The movement is linked to it; nothing new is booked |
| `transaction` | The other account has an open, never linked movement of the opposite amount | One entry, both movements linked |
| `account` | Neither | One entry against the other account; its movement is linked when it arrives (kind `entry`) |

Entries and movements count within 7 days of the booking date, the nearest
first. A movement on the other account that names another IBAN than this
account's is not the other side, nor is one that has a fitting entry of its
own to wait for. An entry that is a draft is linked and stays a draft.

A movement without a counterparty IBAN gets a proposal of kind `entry` only:
an entry between this account and another own one waits for exactly it.

### 3. When a proposal is clear

Only a clear proposal is booked without a click, and only clear ones by the
button above the list; any other says "please check" and is booked one by one.
Not clear is:

- a movement without a counterparty IBAN;
- more than one entry or movement that would fit;
- kind `transaction` where the other side has a second movement it could
  belong to;
- kind `entry` where the entry is a draft;
- kind `transaction` or `account` where an entry within 30 days would fit;
- kind `account` where, within 30 days, the other account has an open
  movement that would fit, or has a movement of the opposite amount that is
  ignored or linked: that money may be booked already. A linked one does not
  count when its entry moves this amount between the two accounts and nothing
  else, and is linked in full to another movement of this account (until
  2026-12-30 it did not count as soon as its entry touched this account);
- kind `account` where, within 30 days, the other side lies before the start
  date of its own or of this account: an opening balance may hold the money
  already (found in the review before 2026.12.0-alpha.8);
- a currency other than that of the books.

### 4. Booking

`bank_transaction.transfer_proposals` lists them (a pair once),
`bank_transaction.book_transfer_proposals` books the chosen ones and posts
the entries, each by itself: a refused one stays open and is reported. For an
agent the command waits for a person.

A pair is one entry with one date. When the other movement lies in a filed VAT
period or a closed fiscal year, the pair is refused (`period_filed`,
`period_closed`), by hand and by the switch (since 2026-12-30): the entry
would change the balance of the other account in a time that is finished.

`autoBookTransfers` of `bank_settings` is a switch of its own beside
`autoBookClear`, off at first. While it is on, clear proposals are booked
after `bank_statement.import` and `bank_connection.fetch`, before the
documents, and marked `automatic`. Never inside an agent's own import or
fetch.

Two fetches at once could each miss the side the other is booking. A run
takes a lock per organization first and reads after it.

## Consequences

- A savings account without statements follows the transfers, not its
  interest and the tax withheld on it. Its balance in MARIE differs from the
  bank's by them until they are booked. How they are to be treated for tax is
  not part of this decision.
- Switching the rule on books older open transfers at the next import or
  fetch too, as the rule for documents does.
- 7 and 30 days are constants.
