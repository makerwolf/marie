# ADR-0041: Vouchers in a foreign currency come in from the old system; for open years the person chooses the conversion

- Status: Proposed, not built
- Date: 2026-12-08
- Decided by: project owner (2026-12-08: the person chooses for open years
  between the old system's figures and MARIE's model; the bank's fees were
  booked on their own in the old system on purpose)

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
amounts. A currency without a code of ISO 4217 keeps the skip. Issued
invoices in a foreign currency keep the skip (none in the export; ADR-0026
slice 2 is not built).

### 2. Closed years: as booked

The entry takes the Euro amounts of the old system (`sumNet`, `sumTax`,
`sumGross`), as for every other voucher of a closed year. The receipt
stores the currency, the dollar amounts and the implied rate with the
source `import` (a new source next to those of ADR-0026, section 2). The
fee voucher comes in as it does today. Nothing is converted again.

### 3. Open years: the person chooses, once per import

When the export holds foreign-currency vouchers in open years, the import
draft asks one question before the run, with no default; the run does not
start until it is answered. The answer holds for all such vouchers of the
import. A person can change it until the run starts.

- **As in the old system** (`as_booked`): VAT figures and the amount for
  the profit calculation are the Euro amounts of the old system; the rate
  is the implied one, source `import`.
- **By MARIE's rules** (`marie`): ADR-0026 applies.
  - VAT: the organization's method and day (ADR-0026, section 3; with the
    tax owed by the recipient the day of the supply, the voucher's
    `deliveryDate` or else its date). A missing rate stops the run with the
    typed error of ADR-0026, section 5, before the first write.
  - Profit calculation: the part of the bank transaction matched to the
    voucher, that is its `amountPaid` (ADR-0026, section 4, first point).

In both answers the fee voucher stays a receipt of its own on the same bank
transaction: the bank's charge is a fee with its own entry (ADR-0026,
section 4, last point), which is how the old system booked it. With
the tax owed by the recipient the tax and the input tax are one figure, so
the choice changes the lines of the VAT return (base and tax), not what is
paid.

The command-line import takes the answer as an option; the agent tools of
the import draft (ADR-0038, slice 2) can read the question but not answer
it.

### 4. The report

The import report names the foreign-currency vouchers per year with the
answer used. For `marie` it shows, per voucher, the Euro base of the old
system next to MARIE's, so the person sees what the choice changed.

## Consequences

- The skipped vouchers no longer leave a gap in the expenses of closed
  years, and their bank transactions are no longer half matched (today the
  fee voucher can come in while its dollar voucher is skipped).
- Prerequisites in open years: a foreign-currency receipt in a settlement
  (ADR-0026, "Not built") and a settlement with a fee voucher without a
  file ([ADR-0025](0025-settlements-on-one-bank-transaction.md), import limits). Until both are built, an open-year
  foreign voucher on a shared bank transaction comes in for review, unpaid,
  whatever the answer, and the report says so.
- `as_booked` keeps figures that the old system made with a rate of
  unknown source; whether that rate is one of § 20 Abs 6 UStG is not known.
- A new value of the rate source (`import`) and a field of the import
  draft (the answer and its time).

## Open

1. Whether the Euro amount of the old system is the bank's own conversion
   (bank amount less the charge named in the text) or the old system's
   rate with the rest put on the fee voucher. The export does not tell:
   the fee amount is in the bank text for 13 % only. The owner can check
   one statement. If the fee voucher holds a rate difference as well, then
   under `marie` part of it is no bank charge.
2. Q-59 and Q-60 still decide which of the two answers matches the law;
   until then both are offered, with no recommendation.
3. The 8 % of vouchers with tax type `default` were not looked at more
   closely.

## Alternatives considered

- **One fixed answer for all.** Rejected by the owner: the person decides,
  because the old figures were filed and MARIE's rules may differ.
- **A choice per voucher.** More work for a handful of vouchers, and two
  rules side by side in one year of the VAT return.
- **Folding the fee voucher into the dollar receipt** (the receipt takes
  the whole bank amount). Rejected: the bank's charge is no part of the
  price (EStR Rz 2187, cited in ADR-0026) and the old system booked it on
  its own.
