# ADR-0041: Vouchers in a foreign currency come in from the old system; for open years the person chooses the conversion

- Status: Accepted, built 2026-12-08
- Date: 2026-12-08
- Decided by: project owner (2026-12-08: the person chooses for open years
  between the old system's figures and MARIE's model; the bank's fees were
  booked on their own in the old system on purpose; accepted for building
  the same day)

Answers point 6 of "Open" in
[ADR-0026](0026-foreign-currency.md) and amends its section 7
(import of foreign-currency documents of closed years).

## Context

The sevdesk import skips every document whose currency is not the base
currency (`currency_foreign`, `packages/import-sevdesk/src/plan.ts`). On
2026-12-08 the main session looked at the owner's export by scripts that
printed field names and shares only.

What the export holds (shares of the foreign-currency vouchers):

- About 1 % of the expense vouchers are in a foreign currency, all in US
  dollars; no issued invoice is. All are paid (status 1000). By year:
  2023 4 %, 2025 75 %, 2026 21 %.
- Tax type `custom` 92 %, `default` 8 %; every position has the rate 0.
  This looks like services from abroad with the tax owed by the recipient;
  not checked per voucher.
- Every voucher and every position carries both amounts: `sumNet`,
  `sumTax`, `sumGross` (and `…Accounting`, equal) in Euro, and
  `sumNetForeignCurrency`, `sumTaxForeignCurrency`,
  `sumGrossForeignCurrency` in dollars. There is no field for the rate or
  its day; the rate is only the quotient of the two. Implied Euro per
  dollar: 0.85 to 0.90 for 54 %, the rest between 0.80 and 1.00. Where the
  old system took its rate from is not in the export.
- `paidAmount` and the `amountPaid` of the payment link equal the Euro
  `sumGross` (100 %). Every voucher has a payment link, 96 % on an online
  Euro account, 4 % on an offline one.
- The linked bank amount equals the Euro `sumGross` for 4 % only. For 92 %
  the bank transaction carries a second link: an expense voucher in Euro
  of the type `ACCOUNTING_TYPE_ACCOUNT_CARD_FEE`, with the rate 0, without
  a file, mostly of another date and supplier. Both `amountPaid` together
  are the bank amount (92 %). The fee voucher is mostly 5 % to 10 % of the
  bank amount.
- The text of the bank transaction (`paymtPurpose`) names the dollar
  amount in 88 % and a word for a fee or a rate in 92 %; the exact amount
  of the fee voucher appears in it for 13 % only.

What the owner says (2026-12-08): the bank showed one Euro amount; its
booking text named the bank's charges; these were booked on their own, as
the fee voucher.

## Decision

### 1. Foreign-currency vouchers are imported

The skip `currency_foreign` goes for expense vouchers. A voucher in a
currency the rate table knows (ADR-0026, section 5) comes in as a receipt
in that currency, with the dollar amounts of the export as its document
amounts. A currency without a code of ISO 4217 keeps the skip.
*Amended 2026-12-09:* a revenue voucher in such a currency comes in as well,
but in closed years only (section 2); in open years nothing new is imported
for revenue vouchers. Issued
invoices in a foreign currency keep the skip (none in the export; ADR-0026
slice 2 is not built).

### 2. Closed years: as booked

The entry takes the Euro amounts of the old system (`sumNet`, `sumTax`,
`sumGross`), as for every other voucher of a closed year. The imported
receipt record keeps the document's currency and its dollar amounts; no
rate is stored (it is the quotient of the record and its entries). The
fee voucher comes in as it does today. Nothing is converted again.
*Amended 2026-12-09:* the same holds for a revenue voucher (`creditDebit` D)
of a closed year in a foreign currency: its entries take the Euro amounts of
the old system, its receipt record keeps the currency and the amounts of the
document, as for an expense voucher. In an open year a revenue voucher is not
converted and needs no answer to the question of section 3: it is treated as
a Euro revenue voucher (left out, or a tax office or private payment booked in
Euro through its bank transaction).

### 3. Open years: the person chooses, once per import

When the export holds foreign-currency vouchers in open years, the import
draft asks one question before the run, with no default; the run does not
start until it is answered. The answer holds for all such vouchers of the
import. A person can change it until the run starts.

- **As in the old system** (`as_booked`): the rate for VAT is the one the
  old system used, implied by the voucher's totals (foreign gross over
  Euro gross), stored with the new source `import` (next to those of
  ADR-0026, section 2); the amount for the profit calculation is the
  voucher's `amountPaid`. Converting line by line can differ from the old
  system's Euro lines by a cent.
- **By MARIE's rules** (`marie`): ADR-0026 applies.
  - VAT: the organization's method and day (ADR-0026, section 3; with the
    tax owed by the recipient the day of the supply, the voucher's
    `deliveryDate` or else its date). Without a rate the booking is refused
    (`fx_rate_missing`): the receipt stays unbooked and the report counts
    it, as for any other refused booking of the run.
  - Profit calculation: the part of the bank transaction matched to the
    voucher, that is its `amountPaid` (ADR-0026, section 4, first point).

In both answers the voucher is matched to its bank transaction with its
`amountPaid` as the amount, never with what is left of the transaction,
and the fee voucher stays a receipt of its own on the same bank
transaction: the bank's charge is a fee with its own entry (ADR-0026,
section 4, last point), which is how the old system booked it. With
the tax owed by the recipient the tax and the input tax are one figure, so
the choice changes the lines of the VAT return (base and tax), not what is
paid.

The answer is a field of the import draft, set with the scope step
(`import_draft.set_foreign_currency`, risk `draft` like
`import_draft.set_scope`, so an agent may set it as it may set the scope).
The command-line import takes it as an option. Without an answer the plan
counts the vouchers with the reason `currency_foreign_choice_missing` and a
run refuses to start.

### 4. The report

The import report counts the foreign-currency vouchers per year and the
answer used (info reasons). A comparison per voucher of the old Euro base
with MARIE's is left for later.

## Consequences

- The skipped vouchers no longer leave a gap in the expenses of closed
  years, and their bank transactions are no longer half matched (today the
  fee voucher can come in while its dollar voucher is skipped).
- The dollar voucher and its fee voucher pay in the same direction, so
  their bank transaction is no settlement (ADR-0025 needs a link against
  the direction): each is matched on its own with its `amountPaid`, which
  `bank_transaction.match` already allows for a foreign receipt.
- `as_booked` keeps figures that the old system made with a rate of
  unknown source; whether that rate is one of § 20 Abs 6 UStG is not known.
- A new value of the rate source of the receipt's snapshot (`import`,
  accepted only for a receipt that came from an import) and a field of the
  import draft.

## Open

1. Whether the Euro amount of the old system is the bank's own conversion
   (bank amount less the charge named in the text) or the old system's
   rate with the rest put on the fee voucher. The export does not tell:
   the fee amount is in the bank text for 13 % only. The owner can check
   one statement. If the fee voucher holds a rate difference as well, then
   under `marie` part of it is no bank charge.
2. Q-59 and Q-60 still decide which of the two answers matches the law;
   until then both are offered, with no recommendation. Q-59 and Q-60 are
   taken to cover revenue vouchers the same way (closed years take them as
   booked); that is an assumption, not reviewed by a tax advisor.
3. The 8 % of vouchers with tax type `default` were not looked at more
   closely.

## As built (2026-12-08)

- Plan (`packages/import-sevdesk`): an expense voucher (`creditDebit` C)
  with a three-letter currency other than the base currency and foreign
  amounts is planned; revenue vouchers (D), issued invoices, a currency
  that is no three-letter code and a voucher without foreign amounts keep
  `currency_foreign`. Foreign amounts that do not add up give the usual
  `position_amount_*` or `sums_mismatch`. Info reasons
  `currency_foreign_closed`, `currency_foreign_as_booked`,
  `currency_foreign_marie`; skip `currency_foreign_choice_missing`.
- Open years: the receipt comes in with the foreign amounts and the service
  period from `deliveryDate` and `deliveryDateUntil` (new optional
  `serviceDateFrom`/`serviceDateTo` of `receipt.import_open`), and is matched
  with `amount` = its paid amount. `as_booked` passes `vatRate` (from
  `deriveRate`, 8 decimals) and `vatRateSource: 'import'` to
  `bank_transaction.match`; the source `import` is refused for a receipt
  that did not come from an import (migration 0066 widens the check of
  `receipt.fx_vat_rate_source`).
- Import draft: column `foreign_currency_open_years` (migration 0067),
  command `import_draft.set_foreign_currency`, the question in the scope
  step (no preselection, shown only when needed), refusal
  `import_foreign_currency_choice_missing` of `import_draft.start_run`.
  Command line: `--foreign-currency-open-years as_booked|marie`.
- Dry run against the owner's export (2026-12-08, counts in the
  conversation only): the closed-year vouchers are planned; with an open
  2026 and no answer the open ones carry `currency_foreign_choice_missing`,
  with an answer they are counted as documents of an open year (no account
  mapping was given); two foreign revenue vouchers stay skipped.

Revenue vouchers (2026-12-09): a voucher with `creditDebit` D in a foreign
currency (three-letter code, foreign amounts present) is planned in a closed
year exactly like an expense voucher: info reason `currency_foreign_closed`
(text speaks of "a voucher"), a receipt record in the document's currency
(kind `other`, as for a Euro revenue voucher), entries and payment entries
in Euro as the old system booked them, the same bank matching as any
revenue voucher. In an open year (ADR-0045 slice 4, 2026-12-10) it gets
`currency_foreign_choice_missing` like an expense voucher, unless its accounts
are tax office, private or income tax accounts (then it is a candidate in the
base currency, as before). Where the person's choice imports it, it is an
income receipt in the document's currency, booked through ADR-0045 slice 3
(`as_booked`: the rate of the old system; `marie`: the rate of the day). It
needs an income category and an output code in the account mapping like a
Euro one. `currency_foreign` stays for issued invoices, a currency without a
three-letter code and a voucher without foreign amounts. DB test:
`import-sevdesk.db.test.ts`, "vouchers in a foreign currency of a closed year".
Not tried: with a bank mapping (payments of a revenue voucher on stored bank
transactions), with the real export.

Limits:

- A foreign voucher paid from the cash box is not booked by the run
  (`dependency_failed`, the receipt stays ready).
- A voucher whose Euro gross is zero or negative has no implied rate;
  `as_booked` then falls back to the ordinary rate lookup.
- A real command-line run without the option skips the open-year vouchers
  and counts them; only the import draft refuses to start.
- No PostgreSQL test stores an imported receipt with service dates; no e2e
  test (the harness export has no foreign-currency voucher); not tried with
  a real run, an account mapping or the real export applied to a database.
- The report has no comparison per voucher (section 4).

## Alternatives considered

- **One fixed answer for all.** Rejected by the owner: the person decides,
  because the old figures were filed and MARIE's rules may differ.
- **A choice per voucher.** More work for a handful of vouchers, and two
  rules side by side in one year of the VAT return.
- **Folding the fee voucher into the dollar receipt** (the receipt takes
  the whole bank amount). Rejected: the bank's charge is no part of the
  price (EStR Rz 2187, cited in ADR-0026) and the old system booked it on
  its own.
