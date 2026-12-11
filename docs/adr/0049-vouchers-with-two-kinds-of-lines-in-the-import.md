# ADR-0049: The import takes two vouchers with lines of two kinds: a purchase with a private part, and a tax office payment for several taxes

- Status: Accepted (2026-12-11), built 2026-12-11 (planned in a dry run with the real export, never applied)
- Date: 2026-12-11
- Decided by: project owner (2026-12-11: both cases, what keeps falling
  out, surcharges are not assigned); the main session chose two entries
  for case 1 (section 1)

Amends [ADR-0040](0040-private-withdrawals-deposits-and-income-tax.md),
section 2 ("any other such voucher (mixed lines …) is flagged"), and
[ADR-0035](0035-payments-on-the-tax-account.md), point 6 (one part per
voucher). Builds on [ADR-0020](0020-bank-statements-and-matching.md),
section 4 (several links on one bank transaction).

Nothing here was reviewed by a tax advisor.

## Context

- The account mapping of the import gives every booking account of the old
  system a target: a receipt target (category and tax code),
  `tax_office_vat`, `private`, `income_tax` or `not_an_expense`
  ([ADR-0038](0038-proposals-for-the-import-mappings.md), ADR-0040).
- A voucher of an open year is planned only when all its lines have the
  same kind of target. A voucher with lines on `private` or `income_tax`
  beside other lines fell out with `open_private_mixed_lines`; its bank
  transaction stayed open.
- Two such vouchers are ordinary bookkeeping, and the first user's export
  holds both:
  1. **A purchase with a private part.** One shop receipt, one card
     payment: a position for the business on an expense account, a
     position for the household on "Privatentnahmen".
  2. **A transfer to the tax office for several taxes.** One transfer with
     a remittance text that names two taxes (§ 214 Abs 4 BAO), booked in
     the old system as one voucher with a line on "bezahlte Umsatzsteuer"
     and a line on "Einkommensteuer".
- What the ledger and the bank commands can do already (looked at
  2026-12-11, nothing changed for this decision):
  - A bank transaction carries several links, one per journal entry, as
    long as they do not exceed it (migration 0019). A receipt matched to a
    transaction is booked whole and leaves the rest open;
    `bank_transaction.book` with the kind `private` books all that is left.
  - `bank_transaction.book` with the kind `tax_office` takes parts
    (`vat`, `income_tax` and the two charges), adding up to what is left.

## What the sources say

- Income tax is private: § 20 Abs 1 Z 6 EStG, read for
  [spike 0030](../spikes/0030-bank-notes.md) (ADR-0040).
- One transfer for several taxes with an instruction how to set it off:
  § 214 Abs 4 BAO, through a secondary source (ADR-0035). The codes of
  the taxes (U, E, SZA …): the BMF list read for ADR-0035.
- **Not checked** [?]: that goods bought for the household with business
  money are a withdrawal of the money and no business expense (the
  reading behind section 1; § 4 and § 20 Abs 1 Z 1 and Z 2 lit a EStG
  are where to look), and that no input tax is deducted for them because
  they are not bought for the business (§ 12 Abs 1 Z 1 UStG is where to
  look). Neither was read for this decision. Q-77.

## Decision

### 1. A purchase with a private part (case 1)

- **What it is.** An expense voucher in the base currency whose lines are
  on receipt targets and on the target `private`, at least one of each,
  and on nothing else, with exactly one payment on a bank transaction of a
  mapped bank account.
- **What becomes of it.**
  - A receipt made of the receipt lines only: their categories and tax
    codes from the mapping, the totals their sums. It is booked through
    the bank transaction for its own gross amount, as any paid receipt.
  - The gross amount of the private lines is booked on the same bank
    transaction as a private withdrawal (`bank_transaction.book`, kind
    `private`): bank account against the private account, no tax lines.
- **It is a withdrawal of the private part, not an expense with a private
  share.** The private lines never reach an expense account, and no input
  tax is deducted from them: input tax comes from the receipt lines only.
  The private share of a cost that serves both (a phone, a car) is
  another thing and still waits for Q-56.
- **The sum must fit.** Gross of the receipt lines plus gross of the
  private lines equals the payment to the cent. Before the withdrawal is
  booked, what is left of the bank transaction must equal the private
  amount exactly; otherwise it is not booked and counted.
- **Two entries, two links.** The receipt keeps an entry of its own
  (source: the receipt), the withdrawal is a second entry. A settlement
  (ADR-0025, one entry) is for parts that go against each other; here
  both go the same way, which ADR-0020 covers. The receipt can be
  reversed without the withdrawal and the other way round.
- **The file** of the voucher goes to the receipt. It shows the private
  positions too; the receipt's amounts are those of the business lines
  only, so the document total and the receipt total differ.

### 2. A tax office payment for several taxes (case 2)

- **What it is.** A voucher whose lines are on the targets
  `tax_office_vat` and `income_tax`, at least one of each, and on nothing
  else, with exactly one usable payment on a bank transaction (the test
  of ADR-0035, point 6). Payment or refund: the sign of the bank payment
  decides.
- **What becomes of it.** One booking of the transaction with the kind
  `tax_office` and two parts:

  | Lines on the target | Part | On the books |
  |---|---|---|
  | `tax_office_vat` | `vat`, the sum of these lines | `vat_payable` |
  | `income_tax` | `income_tax`, the sum of these lines | the private account, purpose `income_tax` |

  Both parts are positive and add up to the payment to the cent.
- **Surcharges and interest are not recognised.** The old system books a
  late-payment surcharge (SZA, SZB, SZC), deferral interest or interest on
  the income tax on the same accounts as the tax. The import does not
  read the remittance text: such an amount goes along in the part of its
  line (`vat` or `income_tax`), not in `vat_charges` or
  `income_tax_charges`. ADR-0035, point 5, already refuses to assign a
  surcharge from its code. A person who wants it apart reverses the entry
  and books the parts by hand.

### 3. What keeps falling out

Nothing is guessed. Each case has a reason code of its own;
`open_private_mixed_lines` is no longer raised.

| Reason | When |
|---|---|
| `open_split_not_an_expense` | a line on `not_an_expense` |
| `open_split_kinds_mixed` | any other combination of targets (case 1 and case 2 on one voucher, `private` with `income_tax`, …) |
| `open_split_several_payments` | more than one payment |
| `open_split_unpaid` | no payment |
| `open_split_payment_not_bank` | the payment is not on a mapped bank account (cash box, no bank transaction) |
| `open_split_amount_differs` | the parts do not add up to the payment, or a part is not positive |
| `open_split_receipt_not_booked` | case 1, and the run would not book the receipt part: foreign currency, a revenue voucher, an asset position, a 0 % line that is reinterpreted, a document dated before the country's range |

A voucher with lines on `tax_office_vat` and on receipt targets only
keeps `open_tax_office_mixed_lines`, unchanged.

### 4. Not part of this decision

- Any change to the ledger, the bank commands or the decisions of the
  import draft.
- A screen for the same split of a bank transaction (possible by hand
  today: match the receipt, then "Ohne Beleg buchen" for the rest).
- Closed years: imported as booked (ADR-0017, ADR-0040 section 3).
- A private deposit beside an income (a revenue voucher of case 1).

## Consequences

- The page "Privat" shows the private part as a withdrawal on the day of
  the payment. Nothing but the shared bank transaction joins it to the
  receipt.
- The input tax of case 1 is smaller than in the old system only if the
  old system deducted tax on the private line; MARIE never does.
- A surcharge that sits in a VAT line is booked on `vat_payable`, where it
  does not belong (under the net method it would be an expense, EStR
  Rz 755 as read for ADR-0035). The balance of `vat_payable` is off by it
  until a person corrects it.
- The owner's mapping file needs no new rows: the targets are the same.

## Open

1. Q-77 (the two readings marked [?] above).
2. Whether a later slice reads the remittance codes to propose
   `vat_charges` for a line: only with the account information of
   FinanzOnline (ADR-0035, Consequences).

## As built (2026-12-11)

- Plan: `splitVerdict` in `packages/import-sevdesk/src/account-mapping.ts`.
  Case 1 gives a paid receipt of the receipt lines (its payment reduced to
  their gross) and an entry in `taxOfficePayments` with the kind `private`
  and `share: true`; case 2 one entry with the kind `parts`. The reasons
  that count them: `open_receipt_split_private`,
  `open_receipt_tax_office_parts`.
- The plan now knows the amount of the bank transaction itself
  (`PlannedBankPayment.transactionAmount`). A split is planned only when
  the transaction is exactly the payment; a transaction that also pays
  another document gives `open_split_amount_differs`.
- Run (`runner-tax-office.ts`): a share is booked only while exactly its
  amount is left of the transaction; a draft of an earlier run is posted;
  if the receipt part was not booked, the share is skipped and counted
  (`open_tax_office_not_booked`).
- Beyond the table of section 3: a single payment that differs from the
  voucher total is `open_split_amount_differs`; a payment without a stored
  link is `open_split_payment_not_bank`; an asset position anywhere on the
  voucher, or a receipt line without a target, is
  `open_split_receipt_not_booked`; a negative or zero voucher and a
  payment of the opposite direction keep their older codes.
- Decisions of the import draft: the new reasons offer "leave out" only,
  as `open_private_mixed_lines` did. A "leave out" stored for that old
  reason no longer matches and has no effect: the voucher is planned now,
  or shows under its new reason without a decision.
- Limits: tested with in-memory stores only (no PostgreSQL test of a
  share or of parts); a dry run over the first user's export with the
  mappings of the import draft (2026-12-11) plans both vouchers, nothing
  was applied; the new sentences
  (German, English, handbook) were not read by the owner; the receipt of
  case 1 shows a total that differs from its file; nothing but the bank
  transaction joins the withdrawal to the receipt.
