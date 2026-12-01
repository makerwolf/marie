# Notes: incoming receipts in a foreign currency (ADR-0026, slice 1)

2026-12-01. Decision and sources: [ADR-0026](../adr/0026-foreign-currency.md). Nothing here was reviewed by a tax advisor.

## Built

- A receipt in a currency other than the base currency can be marked ready, booked by hand (`receipt.book`) and booked by
  matching it to a bank transaction (`bank_transaction.match`). The ledger stays in the base currency.
- Only **receipts that show no tax on the document**: tax codes of the category reverse charge or intra-community, or codes
  without tax. A line with a tax amount gives the receipt check error `foreign_currency_tax_on_document`; the posting policy
  refuses the same (`foreign_currency_tax_on_document`, also for a taxable code whose tax is not shown).
- `@marie/core`: `convertToBase` and `deriveRate` (exact BigInt arithmetic, half away from zero, minor-unit digits of both
  currencies from a small ISO 4217 table, 2 by default).
- Posting (`postCashBasis`): the VAT side converts each line net with `fx.vatRate`; the money side splits `fx.paidBase` over the
  lines in proportion to their net (`apportion`, largest remainder, exact). Every journal line is in the base currency; a
  category line carries `original` (line net in the document's currency, signed as the tax base).
- Migration 0033: `journal_line.original_*`, `receipt.fx_*` (snapshot), table `fx_rate`. The snapshot is written with the link
  to the entry and cleared by the same triggers that clear the link (discard of the draft, reversal of the posted entry); a
  trigger freezes it while linked.
- Rates (`packages/ledger/src/fx-rates.ts`): commands `fx_rate.set`, `fx_rate.list`; lookup "last rate on or before the day,
  at most 7 days back, manual before ecb on the same day"; a port `FxRateSource`; when the day itself is not stored and a source is
  configured (and quotes against the organization's base currency), the window is fetched and stored as `ecb`. The server wires
  `EcbFxRateSource` (`packages/server/src/ecb-rates.ts`) unless `MARIE_FX_FETCH=off`.
- Bank: `bank_transaction.match` with a foreign receipt takes the amount of the link as what was paid; suggestions list a
  foreign receipt in step 2 only (number found), with its currency.
- Web: the review page has a field for the currency; the booking dialog asks a foreign receipt for the amount paid in the
  base currency (and, closed by default, a rate for the VAT side; it opens on `fx_rate_missing`); the draft preview and the
  booked receipt show the conversion (document total, rate with day and source, amount paid, the rate that follows from it,
  one sentence on why the two differ); a journal line shows its amount on the document; the bank screen lists a foreign
  receipt with its own currency and matches what is left of the transaction.
- Command `fx_rate.find` (`ledger:read`): the rate a booking would use for a currency and day, by the same rule as the lookup of `receipt.book` (one function, `lookupFxRate`), but storing nothing and answering `null` instead of `fx_rate_missing`; the base currency is refused (`fx_rate_invalid`).
- Web: in the booking dialog a foreign receipt shows the rate line for the VAT (source, day, `1 EUR = 1,0894 USD`, the tax base that follows, a rate typed by hand replaces it; no rate: said plainly and the field for a rate opens) and a suggestion for the amount paid from the rate of the payment day, taken over only by a click, with the note that the statement counts (`BookFxRates.tsx`, `convertToBase` in `fxModel.ts`).

## Rules

- The rate day is the supply day (`supplyDate`, else end of the service period, else issue date); when that lies after the
  payment day (a prepayment) the payment day is used. `vatRate` overrides the lookup and is stored as source `manual` with the
  rate day as `vatRateDate`.
- `baseAmount` is required for a foreign receipt and refused for a base-currency receipt. In `bank_transaction.match` it is the
  given `amount`, else what is left of the transaction; the existing checks then hold by construction.
- A rate is fixed with the booking. A later or changed rate never touches a booking.
- A reversal mirrors `original` along with the amounts.
- No rate found within 7 days: `fx_rate_missing` naming currency and day; nothing is guessed.
- `bank_transaction.settle` refuses a foreign receipt (`not_supported_yet`).

## Known limits

- Income, issued invoices, `booking.record_expense`, settlements and the sevdesk import still refuse a foreign currency.
- A receipt that shows tax in a foreign currency is not supported (the input tax would be taken from a Euro amount on the
  invoice, ADR-0026 section 3, or from the lowest amount the methods give).
- The ECB source fetches inside the transaction of the command (one GET, 10 second timeout, cached in memory for 6 hours); a
  failure yields no rate and `fx_rate_missing`. The fetched files are not stored as such, only the rows a booking asked for
  (the days of one 7-day window).
- Only the ECB (base currency Euro). The monthly rates of the ministry, the setting for the method (ADR-0026 section 3) and the
  source values `bmf`, `bank` and `document` are not built; the snapshot's source is `ecb` or `manual`. The rate derived from
  the bank amount (source `bank`) is not stored, only `paidBase`; `deriveRate` exists for the screen.
- The money side does not apply the rate to the receipt's own tax figures: a document without tax has none.
- A partly paid foreign receipt is booked whole with the amount of one link; paying it in several transactions is not
  supported (as for receipts in the base currency).
- ECB rates carry up to 6 decimals in the files read; `numeric(20,8)` and the 8-decimal strings hold more.
- Web: no screen for the stored rates (`fx_rate.list`, `fx_rate.set` are commands only); the amount field assumes a base
  currency with two decimals; matching a foreign receipt on the bank screen was tested in jsdom, not in the browser.
- Not tested: a real fetch from the ECB inside a booking; the full-history file for days older than about 80 days.
- Open questions Q-59 and Q-60 of the ADR (may the bank amount serve for VAT, the amount for the profit calculation) are the
  project's reading and unanswered.
