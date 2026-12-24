# ADR-0045: Income receipts: a receipt has a direction

- Status: Accepted; all four slices built 2026-12-10
- Decided by: project owner (2026-12-09: work it out as an ADR;
  2026-12-10: one list with a filter; other income documents exist; it is
  built for all self-employed people, so a case that can exist is built,
  a foreign-currency income receipt that shows tax included)
- Date: 2026-12-09, revised 2026-12-10

Builds on [ADR-0020](0020-bank-statements-and-matching.md) (matching),
[ADR-0026](0026-foreign-currency.md) (foreign currency) and
[ADR-0041](0041-import-of-foreign-currency-vouchers.md) (foreign-currency
vouchers of the old system).

## Context

A receipt in MARIE is a document someone else issued for an expense. Its
booking is always `expense_paid` (`packages/receipts/src/commands-booking.ts`).
Money that comes in has two homes today:

- an invoice the person issued in MARIE (`invoice.record_payment`), and
- a bank transaction booked without a document to an income category
  (`bank_transaction.book`, kind `category`; on the bank page "Ohne Beleg
  buchen"). `booking.record_income` does the same without a bank
  transaction and has no screen.

What has no home is income with a document that another party issued: the
statement of a platform that pays out royalties or sales, a credit note a
customer issues instead of an invoice, a refund notice. The owner has such
documents (payout statements in US dollars). Three things follow:

- The document cannot be stored with its booking. The booking "without a
  document" takes no file.
- The old system keeps these as revenue vouchers with a file. The import
  takes them in closed years as booked (a receipt record of kind `other`,
  ADR-0041 since 2026-12-09 also in a foreign currency). In open years a
  revenue voucher is never planned: only one on a tax-office or private
  account becomes a candidate. Every other one keeps the reason
  `document_in_open_year`, whose sentence says it "comes later", and the
  exceptions page says it waits for the mappings. Neither is true for it.
- Income received in cash has no screen at all.

## Decision

### 1. A receipt has a direction

A receipt gets `direction`: `expense` (every receipt today) or `income`.
It is chosen when the receipt is captured and can be changed while the
receipt is not booked. The receipt keeps its states, its file, its
extraction, its checks and its retention. An income receipt is a document
of another party about money the organization receives.

What stays where it is: an invoice the person writes is made under
"Rechnungen" and gets its number there. An income receipt never takes a
number from an invoice series and is never sent.

### 2. Lines, categories and tax codes

The lines of an income receipt name income accounts and tax codes of the
output direction, as the bank form "without a document" already offers
them for a credit. Kinds: `invoice` is not offered for the income
direction (an invoice about income is one the organization issued);
a new kind `self_billing` is the document of section 4 and exists for
the income direction only; `till_receipt` and `credit_note` are not
offered for income either (a `credit_note` reverses an expense when it is
booked, and a document that takes income back is not part of this ADR);
`other` is the default and covers every other document about money
received (a payout statement, a grant notice, a settlement of an insurer,
an interest statement). The screen names the kinds by the direction, so
`other` reads as "other income document" there. No kind decides the tax:
the person chooses the category and the tax code, and the tax codes offered
must include those for income that is no taxable turnover (see "Open"). Assets, low-value assets and vehicles belong to
the expense direction only and are refused on an income receipt.

### 3. Booking

`receipt.book` plans an income receipt as `income_received` through the
same posting policy as `booking.record_income`: the payment date decides
the period, the tax profile decides the treatment of VAT. Nothing new is
decided about tax here; the policy is the one in use for income without a
document. The result is a draft entry linked to the receipt, as today.

`receipt.reopen`, rejection, duplicates and the reversal of the entry work
as for an expense receipt.

### 4. A credit note in place of an invoice

Austrian VAT law knows the credit note by which the recipient of a supply
settles it (§ 11 Abs 7 UStG): it counts as the invoice of the supplier
under the conditions of § 11 Abs 8 UStG (the supplier may show tax
separately, both sides agree to this way of settling, the document
carries the invoice details and is named as such, and it was sent to the
supplier). It loses that effect as far as the supplier objects to the tax
amount in it.

MARIE stores such a document as an income receipt of kind `self_billing`
and books it like any other income receipt. It is not the kind
`credit_note`: that one is a supplier's correction of an expense and is
booked with the opposite sign (decided 2026-12-10, before slice 1). It does not check the four
conditions and makes no statement about whether a given document is one.
What this means for the person's own invoice numbers and for the tax
shown in such a document is Q-72.

### 5. Bank

`bank_transaction.match` with a receipt checks the direction: an expense
receipt with a debit (as today), an income receipt with a credit. The
suggestions for a credit list income receipts that are ready next to open
invoices. A settlement (ADR-0025) may hold income receipts.

The booking "without a document" stays for movements that really have
none (interest, a small refund).

### 6. Foreign currency

An income receipt may be in a foreign currency, with or without tax. It
keeps the document's currency and amounts and carries the two conversions
of ADR-0026, section 2:

- **For the profit calculation:** the amount the bank credited in the base
  currency (ADR-0026, section 4), as an expense receipt does with
  `paidBase`; without a bank transaction the person enters it.
- **For VAT:** the tax base and the tax in Euro by the organization's
  method of § 20 Abs 6 UStG (ADR-0026, section 3; default the last ECB
  rate). The day is the one ADR-0026 names for the output side: under
  cash-basis VAT the day the consideration is received; for a tax profile
  whose VAT follows the supply, the day of the supply (for a period its
  last day). The rate is fixed with the posting.

A document that states its tax amount in Euro (a credit note of section 4
has to, § 11 Abs 1 Z 3 lit f UStG, see ADR-0026, source point 4): the
person can enter that amount, MARIE shows it next to the amount its method
gives and warns when they differ. Which of the two is the tax owed is
Q-72 (e); until it is answered the entry takes the amount of the method
`[inferred]`.

What ADR-0026 holds back for issued invoices (slice 2, Q-61) is the
wording on an invoice the organization writes. An income receipt is
written by the other party, so it does not wait for Q-61. The posting
policy refuses a foreign currency for anything but `expense_paid` today
(`packages/ledger/src/posting.ts`); this slice opens it for
`income_received`.

### 7. Import

With income receipts, a revenue voucher of an open year is planned like an
expense voucher: it needs a target per combination (an income category and
an output tax code), comes in as an income receipt and is booked and
matched by its payment. The combinations of revenue vouchers are part of
the account mapping, shown apart from the expense rows (built, slice 4;
until then the voucher had the reason `open_revenue_voucher_not_imported`,
which is gone).

A foreign-currency revenue voucher of an open year follows section 6 and
the person's choice of ADR-0041, section 3.

### 8. Screens

No new page. Under "Belege": the capture offers the direction; the list
shows it and filters by it; the review form changes its category and tax
code lists with it. The page "Privat" and the VAT pages need no change
(they read entries).

## Slices

1. Model and server: `direction` on the receipt (migration, default
   `expense`), checks, `receipt.book` as `income_received`, the direction
   check of `bank_transaction.match`, suggestions. Base currency only.
2. Screens under "Belege" and the bank page; handbook.
3. Foreign currency, without and with tax (section 6).
4. Import of revenue vouchers of open years (section 7).

Cash income (`booking.record_income` on a screen) is not part of this ADR.

## Sources

- § 11 Abs 7 and 8 UStG 1994, read on RIS on 2026-12-09 (version in force
  since 2025-12-24, last amended by BGBl. I Nr. 97/2025):
  <https://www.ris.bka.gv.at/NormDokument.wxe?Abfrage=Bundesnormen&Gesetzesnummer=10004873&Paragraf=11>
- § 132 Abs 1 BAO, read on RIS on 2026-12-09 (in force since 1999-01-13):
  books, records and the documents that belong to them are kept seven
  years. MARIE's retention of receipt files already follows this period;
  an income receipt gets the same.
  <https://www.ris.bka.gv.at/NormDokument.wxe?Abfrage=Bundesnormen&Gesetzesnummer=10003940&Paragraf=132>

The UStR were not read for this. Nothing here was reviewed by a tax
advisor.

## Answered by the owner (2026-12-10)

1. One list "Belege" with a filter for the direction.
2. There are other income documents than payout statements; section 2
   covers them with the kind `other`.
3. A foreign-currency income receipt that shows tax is built (section 6):
   MARIE is for all self-employed people, not for the owner's cases only.

## Open

1. Q-72 goes to the tax advisor, with (e) on the tax amount of a
   foreign-currency document.
2. What the Austrian tax codes of the output direction cover for income
   that is no taxable turnover (checked in slice 2, 2026-12-10): the
   rates (`AT:vat.standard`, the reduced ones, `AT:vat.special_19`), the
   small-business code, the two out-of-scope codes for services to
   businesses (EU, third country) and the new
   `AT:vat.out_of_scope.no_supply` (money received without a supply in
   return: a genuine grant, damages; § 1 Abs 1 Z 1 UStG). Exempt supplies of § 6 Abs 1 UStG have
   six codes since 2026-12-10 ([ADR-0046](0046-exempt-supplies.md), Q-74);
   input tax tied to them is not excluded or apportioned.
3. The output side of ADR-0026, section 3, names the day for cash-basis
   VAT only; the day of the supply for the other case is read from its
   source point 2 `[inferred]`.

## As built (slice 1, 2026-12-10)

Model and server, base currency only. No screen, no foreign currency, no import of revenue vouchers of open years (slices 2 to 4).

- **Direction.** Migration `0072_receipt_direction.sql`: `receipt.direction` (`expense` | `income`, not null, default `expense`; every
  receipt that exists is an expense, no backfill). The kind check gains `self_billing`; a constraint ties the pair (expense: invoice,
  till_receipt, credit_note, other; income: self_billing, other), another keeps a receipt of a series an expense. The receipt guard
  freezes `direction` with the other header fields of a booked receipt or one with a booking draft. Both stores (PostgreSQL, in memory).
- **Commands.** `receipt.capture` takes `direction` (default `expense`) and `kind` (default `invoice` for an expense, `other` for
  income); a pair that does not fit is refused with `kind_not_for_direction`. `receipt.update` may change `direction` while the receipt
  is not booked and has no booking draft: the lines keep description, net and tax, lose category, tax code and asset choice, the kind
  becomes the default of the new direction unless it fits both (`other`) or the call gives one, and the receipt goes back to
  `needs_review`. (Lines can be stored without a category, so no refusal was needed.) `receipt.list` takes a `direction` filter; list
  and get carry `direction`. `receipt.import` takes `direction` (the sevdesk runner sends `income` for a revenue voucher of a closed
  year; kind stays `other`). The web upload endpoint passes `?direction=` through to `receipt.capture`.
- **Checks** (`checks.ts`, with the chart and the tax codes of the day of the receipt as context for an income receipt): the category is an
  income account (`line_account_not_income`), the tax code is not an input-only code (`line_tax_code_not_output`; a code that is not found
  for that day is left to the booking), an asset on a line is `asset_on_income_receipt` (also refused by `receipt.update`), a foreign
  currency is `income_receipt_foreign_currency`, and the buyer check of an e-invoice does not run. An expense receipt keeps every check.
- **Extraction** (structured e-invoice and model) never changes the direction; a kind the direction does not offer becomes `other`.
  A credit note found in a document of an income receipt is therefore `other` and its amounts are not turned to the opposite sign
  (the negative-amount turning of a credit note applies to the kind `credit_note` only). No seller check for income.
- **Booking.** `receipt.book` plans an income receipt as `income_received` (no `invoiceDate`; the low-value check of assets is skipped),
  a foreign currency is refused with `income_receipt_foreign_currency`. `self_billing` is booked with sign +1. Tested under the Austrian
  module with cash-basis VAT: bank debit, income credit, output tax credit, the line in the VAT return of the month of the payment;
  reopen, reject, reversal of the entry and the release of the receipt work as for an expense.
- **Bank.** `bank_transaction.match {receiptId}` for an income receipt needs a credit (`wrong_direction`, with a sentence that names
  the case); `bank_transaction.suggest` lists ready income receipts for a credit. `bank_transaction.settle` takes an income receipt as a
  part without a special case (its entry moves money received on the bank account; the sum of the parts must still have the direction
  of the transaction).
- **Series.** A series never makes or takes an income receipt: `receipt_series.assign_receipt`, `receipt_series.create` with
  `fromReceiptId` and `receipt_series.import_link` refuse it with `direction_not_for_series`.

Limits:

- The web review page, the capture on the web and the list do not know the direction yet: a receipt an agent captured as income shows
  expense categories and expense tax codes in the review form and cannot be given an income category there until slice 2.
- No backfill: a revenue voucher imported as a record before this slice stays `expense` (kind `other`).
- `receipt.import_open` always makes an expense receipt (slice 4).
- A document of an income receipt that is a supplier-style credit note keeps its positive amounts only if the document shows them so; the
  sign is not turned.
- An income receipt paid from the private account shows on the page "Privat" as `paid_receipt` with the ledger sign (as an invoice
  payment to the private account does); not looked at beyond the code.
- The checks of the tax code need the country registry; `receipt.mark_ready` called from the bank's proposals of a series (expense only)
  runs without it. A code the module does not know for the day is not judged by the check; the booking refuses it.
- The pair kind and direction and the series rule are also enforced by the database, so a wrong write fails there as a constraint
  error, not as a typed one, when it does not come through the commands.
- Nothing here was reviewed by a tax advisor; Q-72 is still open.

## As built (slice 2, 2026-12-10)

Screens under "Belege", the bank page, one new tax code, the handbook. Base currency only (slice 3 for foreign currency).

- **Capture.** `DirectionChoice` above the upload panel: two radio buttons "Ausgabe" (default) and "Einnahme", each with one sentence. The
  choice holds for the next uploads (button and drag and drop) until it is changed; each file in the queue carries the direction it was added
  with, and an income file shows the mark in the upload list. The choice is page state, not kept in the address.
- **List.** An income row carries the mark "Einnahme", an expense row none; "Aussteller fehlt" replaces "Lieferant fehlt" on an income row.
  A select "Anzeigen: Alle / Ausgaben / Einnahmen" sets `direction` in the address (absent for "Alle"), keeps the status tab, and is sent as
  the `direction` filter of `receipt.list`.
- **Review.** A line "Ausgabe oder Einnahme: ..." above the header fields with a button to change it while the receipt is editable and
  nothing typed is unsaved (while dirty the button is replaced by a sentence asking to save first; the form is rebuilt from the server after
  the change). A confirmation says that categories and tax codes of all lines are cleared; the call is `receipt.update {direction}` alone.
  For income: kinds "Gutschrift statt Rechnung" (`self_billing`) and "Sonstiges Einnahmedokument" (`other`), categories from income accounts,
  tax codes with an output side (`output` or `both`), no asset choice, "Aussteller" and "UID-Nummer des Ausstellers", and for `self_billing` a
  note that MARIE does not check the conditions of § 11 Abs 7 and 8 UStG. The checks `line_account_not_income` and `line_tax_code_not_output`
  sit at the category and tax code of their line; the other new checks and errors (`asset_on_income_receipt`, `income_receipt_foreign_currency`,
  `kind_not_for_direction`, `direction_not_for_series`) have German and English sentences, and `wrong_direction` reads for income too. The
  links to make a series and to join one are not shown for an income receipt.
- **Booking dialog.** For income: "Einnahmebeleg buchen", "Erhalten am", "Eingegangen auf" with hints for bank, cash, private, "Einnahme
  gebucht". The preview and the supply date field are the expense ones.
- **Bank.** `bank_transaction.suggest` now carries `receiptDirection` on a receipt suggestion (new optional output field, the only server
  change of this slice). Suggestions and the manual search mark an income receipt "Einnahme". The manual search showed every ready receipt
  before; it now shows, for a credit, income receipts and supplier credit notes, and for a debit the other expense receipts, the same rule as
  the server's suggestions. Matching goes through the existing `bank_transaction.match {receiptId}`.
- **Tax code.** `AT:vat.out_of_scope.no_supply`: output, `outside_scope`, rate 0, no report lines, no EN 16931 category, source § 1 Abs 1 Z 1 UStG,
  read at RIS on 2026-12-10, UStR not read, not reviewed by a tax advisor. New optional field `forInvoices` on `TaxCode` (country-api): `false`
  keeps a code out of `invoice.tax_suggestion` (`allowedCodes`) and makes the invoice and estimate engine refuse it (`tax_code_not_allowed`). The
  small-business monitor of the module is declared (`turnover_by_supply_date`) but nothing computes it yet, so the code's effect on it is not
  decided; when the monitor is built the code must stay out of the turnover as the other out-of-scope codes do.
- **Bank page "Ohne Beleg buchen"** for a credit lists all output codes, so it offers the new code too (a grant without a document).

Limits:

- Not in the import wording: the import report and exceptions page still say what they said (slice 4).
- The booking dialog starts its supply date from the receipt as it was when the page loaded (an existing behaviour for expense receipts, seen
  while testing): a date typed on the review page is taken after a reload.
- The page "Privat" and the journal name an income receipt's entry as "Beleg" and, on private accounts, "Privat bezahlte Belege"; not changed.
- Nothing about exempt supplies without input tax deduction (Open 2).
- The direction choice is page state: it starts at "Ausgabe" on every visit.
- The kind of an income receipt cannot be `invoice`/`till_receipt`/`credit_note` on the screen; an agent cannot either (slice 1).
- The e2e test of the bank page matches a credit to a ready income receipt made through the commands; the upload and review path is in
  `receipts.spec.ts`. The database tests were not run for this slice (they need `pnpm db:up`'s database; the change to the server is the one
  optional output field and the `forInvoices` filter, both covered by unit tests).
- The wording of the new sentences was not read by the owner or a tax advisor.

## As built (slice 3, 2026-12-10)

An income receipt in a foreign currency, without and with tax (section 6). Server, screens, handbook.

- **Posting** (`postCashBasis`): a foreign currency is allowed for `income_received` with `fx`. `fx.paidBase` is what arrived for the whole
  document, gross. Per line the tax base is the line net converted with `fx.vatRate`, the tax is the tax of the document line converted with the
  same rate (0 for a code without tax); the warning `tax_differs_from_rate` compares in the document's currency. Money side: debit the payment
  account `paidBase`, credit `vat_payable` the sum of the converted taxes, credit the income categories `paidBase` less that sum, split over the lines
  in proportion to their net (`apportion`, exact). A rest that is not positive, or a line whose share is 0, is refused with `invalid_amount`.
  Category lines carry `original`. Reverse charge on income stays refused; `foreign_currency_tax_on_document` stays for expenses only.
  Example (rate 1.25, 100.00 USD net, 20.00 USD tax, 96.00 EUR arrived): bank D 96.00, `vat_payable` C 16.00 (tax base 80.00), income C 80.00.
- **Rate day** (`receipt.book`): income under cash-basis VAT (the tax profile of the payment date) takes the day the money was received; any other
  income takes the supply day as an expense does (supply date if not after the payment date, else the payment date). Found or given exactly as for an
  expense (`vatRate` by hand, stored or fetched rate, `fx_rate_missing`); `baseAmount` is required. `income_receipt_foreign_currency` is gone (booking,
  checks, texts).
- **Stated tax** (migration `0073_receipt_stated_tax_base.sql`): `receipt.stated_tax_base`, nullable, minor units of the base currency, at least 0; in
  both stores, `receipt.update` (refused with `invalid_input` for a receipt whose currency is the base currency or missing; cleared when the currency
  changes to the base currency) and `receipt.get`; the receipt guard freezes it with the other header fields (the guard of 0072 plus this field). At
  booking an income receipt in a foreign currency compares it with the converted tax of the lines: more than 1 minor unit per line apart gives the
  warning `stated_tax_differs` naming both amounts, the entry takes the converted amount (`[inferred]` until Q-72 e). The warning comes from the receipt
  layer (`ReceiptBookingPlan.plan.warnings`), so a booking through the bank carries it too.
- **Bank**: no change of rules. A foreign income receipt is matched to a credit as an expense receipt in a foreign currency to a debit: the amount of the
  link is what this link received for the whole document (default what is left of the transaction); the suggestions find it by its number only
  (amount not compared, currency named). **Settlement** (`bank_transaction.settle`): a receipt in a currency other than that of the bank account is
  refused with `not_supported_yet`, income receipts too.
- **Screens**: the review form shows "Steuerbetrag in Euro laut Dokument" (label with the currency name of the base currency) with a one-line hint for an
  income receipt in a foreign currency; its text is read as an amount and sent with `receipt.update` (empty clears). The booking dialog speaks of income
  for such a receipt ("In EUR gutgeschriebener Betrag", income hints), names the rate day in a sentence (day of receipt under cash-basis VAT, otherwise
  the day of the supply; the dialog reads the tax profile of the payment date from `tax_profile.list`) and uses that day for the rate line; the preview
  shows `stated_tax_differs` with both amounts; the box "Umrechnung" says "Gutgeschrieben".

Limits:

- `booking.record_income` stays in the base currency only. `receipt.import` of closed years is untouched.
- An expense receipt may store `statedTaxBase`; booking ignores it. The review form does not offer it for expenses.
- A foreign income receipt cannot be part of a settlement; no payment in several parts for a foreign receipt.
- The tax of a line is the tax shown on the document converted; for a code that charges tax while the document shows none the posting books no tax and warns
  (`tax_differs_from_rate`), as for an income receipt in the base currency.
- The rate-day sentence in the dialog follows the tax profile of the payment date as the server does; with no tax profile covering that date the dialog
  falls back to the supply rule and the booking is refused anyway (`no_tax_profile`).
- The stated tax is compared in the base currency per receipt (sum of the lines against the number of lines as tolerance); a document with more than one
  rate that states one amount per rate is entered as one sum.
- The Austrian module does not support the accrual tax point (`not_supported_yet`), so the supply-day branch for income was tested with the toy country
  only; the cash-basis branch with the Austrian module (in-memory and PostgreSQL).
- Which of the two tax amounts is owed (stated or converted) is Q-72 e; nothing here was reviewed by a tax advisor.
- The wording of the new sentences was not read by the owner.

## As built (slice 4, 2026-12-10)

Revenue vouchers (`creditDebit` D) of open years of the sevdesk import come in as income receipts (section 7). Plan, mapping (file, dialogue, screens,
agent commands), run, tests, handbook.

- **Candidate.** A D voucher in scope (open year, or by its payment under the rule of an expense voucher) is a candidate like an expense voucher.
  `vatPaymentOnly` vouchers (tax office, ADR-0040 private and income tax) keep their expense-direction rows and their behaviour; the reason
  `open_receipt_revenue_voucher` stays for a D voucher whose mapping gives no such target. The interim reason `open_revenue_voucher_not_imported` is
  removed everywhere (reasons, plan, tests, i18n, exceptions advice, report groups); a revenue voucher waiting for its mapping is
  `document_in_open_year` again. Its positions carry no asset flag.
- **How a row carries the direction.** A combination of an expense voucher keeps its key, `[accountId, taxType, taxSetId, rateBp]`. An income
  combination has a fifth value, `'income'`, in its key and a field `direction: "income"` in its row of the mapping file and of the draft (absent or
  `"expense"` means expense). An account used in both directions has two rows; income rows are listed after the expense rows. Old mapping files and
  stored drafts stay valid: their rows are expense rows. A run whose export has revenue vouchers finds the income rows missing in such a file and
  reports `account_mapping_undecided` until they are decided (or set to `not_an_expense`), like any new combination. The agent commands
  `import_draft.account_mapping_context`, `account_mapping_positions` and `propose_account_mapping` carry `direction` in the row identity.
- **Targets.** An income row takes `receipt` (an income category and an output code) or `not_an_expense`; every other target is refused
  (`account_mapping_target_invalid`). The country's output codes are offered, exempt ones (ADR-0046 category `exempt`) and
  `AT:vat.out_of_scope.no_supply` included (`OpenYearCountry.incomeTaxCodes`; `taxCodes` is the fallback). A code must not be input-only, reverse
  charge or intra-community, and its rate must equal the source rate (a code without a rate fits a source whose tax is 0); there is no 0 % reinterpretation.
  The filter for the invoice mapping in `import-open-year-country.ts` is unchanged.
- **Proposals.** None for income rows (the standard table has no income targets); the fill dialogue and the server skip them and say so.
- **Screens.** The accounts step shows income rows apart under "Einnahmen ohne eigene Rechnung" with one sentence; the target list has two entries,
  categories are income accounts, codes are the output codes. "Buchungen ansehen" works for them. The command-line dialogue asks for them with the income
  lists and refuses the `t`, `p` and `i` answers there.
- **Run.** `receipt.import_open` takes `direction` (default `expense`); `income` makes kind `other` and an income category (checked at
  `open_category_not_expense`, one reason for both directions). A paid income receipt is booked as `income_received` by `bank_transaction.match` on a
  credit (slice 1 rules, slice 3 for a foreign currency); a cash payment goes through `receipt.book` as for an expense (the code is shared; no test of an income receipt paid from the cash box). An unpaid one is ready (or in review
  by its checks). Negative totals, part payments and opposite-direction payments hold as on the expense side.
- **Foreign currency** (ADR-0041 section 3): `currency_foreign_choice_missing` is asked for a foreign revenue voucher of an open year too (not for a
  tax-office-like one); where the person's choice imports it, booking goes through slice 3 (`as_booked` with `vatRateSource: 'import'`, `marie` by the rate day).
- **Settlements** (ADR-0025): a revenue voucher is a part of a settlement; its expected payment is `+link.amount`. DB test:
  `import-sevdesk.settlements.db.test.ts` (invoice, income receipt and expense receipt on one credit, one `bank_transaction.settle`). A foreign-currency
  income receipt cannot be part of a settlement (`not_supported_yet`, slice 3).
- **Tests.** Plan and mapping unit tests (`account-mapping.test.ts`: candidate, two-direction account, targets refused and accepted, old file, foreign
  choice), the dialogue (`import-sevdesk.fill-account-mapping.test.ts`), `import-sevdesk.db.test.ts` (an open-year revenue voucher paid on a credit is
  booked as income received, matched, in the VAT return lines 000 and 022; a second run changes nothing), a web unit test of the income section and the e2e
  `import.spec.ts` (screenshot `94-import-accounts-revenue`).

Limits:

- Never run with the real export or a real account mapping; the sentences (income section, reasons, advice) were not read by the owner.
- The fill dialogue and the file template give income rows no proposal; a person decides each.
- An income receipt of an open year takes no asset, vehicle, private or income-tax target (a revenue voucher on a private or income-tax account is the
  ADR-0040 candidate and stays so).
- A revenue voucher of a foreign currency on a tax-office-like account becomes a candidate in the base currency as before; the payment on a stored bank
  transaction of a foreign income receipt has a plan-level test only.
- A mapping saved before the change misses the income rows: the person (or the agent) must decide them before the run starts.
- A foreign-currency income receipt in a settlement stays out (the settle command refuses it); the settlement is then not applied and its documents stay
  as far as they got.

## As built (expense refund target, 2026-12-10)

Many revenue vouchers of the old system are the refund of an expense (goods sent back, a credit note of a supplier booked on the same expense account).
Such a voucher must reduce the expense and the input tax, not become revenue. An income row of the account mapping has a third target.

- **Target.** `expense_refund`, only on a row of the direction `income` (on an expense row: `account_mapping_target_invalid`). The row has an EXPENSE
  category and an INPUT tax code, checked as for an expense row with the target `receipt` (`accountMappingRowProblems(..., target)`: expense categories,
  `taxCodeFits`; an income category or an output-only code gives `account_mapping_category_unknown` / `account_mapping_tax_code_invalid`). Without both
  values the row is undecided. `AccountMapping.expenseRefund` holds the keys; the category and code are in `targets` too, `ImportPlan.accountRefunds` carries
  the keys for decisions.
- **Run.** A voucher whose lines are all on such rows is planned as an expense receipt of kind `credit_note` (no `direction`), with the positive amounts of
  the voucher credited; `receipt.import_open` needed no change (it already takes the kind for the expense direction), `receipt.book` reverses the signs. A
  0 % line is reinterpreted and kept in review as on any expense receipt. Paid on a bank credit it is matched with `bank_transaction.match` (a credit note
  matches a credit) and posted: the expense account and the input tax go down. A settlement part has the expected payment `+amount`
  (`settlements.ts`). The voucher is booked as the existing supplier credit note, nothing else.
- **Mixed lines.** A voucher with lines on refund rows and on other income rows stays open with the new flagged reason `open_receipt_refund_mixed_lines`
  (de/en texts and advice added). A decision "as receipt for review" (`decisions.ts`) follows the same rule.
- **Proposal.** An income row gets the proposal `expense_refund` where the expense side proposes a receipt with a category for the same booking account,
  tax type, tax set and rate (standard table and rules of ADR-0038, `proposeExpenseRefund`): origin `rule`, reason `rule_expense_account_refund`, not
  confirmed, never groupable. None where the expense side proposes nothing, a target other than `receipt` or no category. The form read
  (`import_draft.account_mapping`) gives an income row `refundCategories` and `refundTaxCodes` (the expense lists) and the proposal; the agent command
  `import_draft.propose_account_mapping` takes the target.
- **Screens.** The target list of an income row has a third entry "Erstattung einer Ausgabe: wird eine Gutschrift eines Lieferanten"; it switches the lists to
  the expense categories and input codes and, when category and code are empty, takes over the values of the expense row of the same account, tax type, tax
  set and rate. The command-line dialogue knows the answer `r` on a revenue row (and asks again for a row that already is a refund). The help note of the
  mapping file describes the target.
- **Tests.** `account-mapping.test.ts`, `account-proposals.test.ts`, the dialogue (`import-sevdesk.fill-account-mapping.test.ts`), the web unit test
  `import-mappings.test.tsx`, and `import-sevdesk.db.test.ts` (an open-year revenue voucher mapped to `expense_refund`, paid on a credit: credit note booked,
  expense account credited, input tax reduced, matched; a second run changes nothing).

Limits:

- Never run with the real export; the new sentences were not read by the owner.
- A refund in a foreign currency, and a refund in a settlement with a foreign currency, follow the expense rules of ADR-0041 and are not tested.
- A partly refunded or part-paid voucher holds as on the expense side (`open_receipt_part_payments`). The refund of a purchase that was not in the import
  (an earlier year) comes in as a credit note without the original; nothing links the two.
- The VAT return shows the reduced input tax on its correction line (067 in the DB test), as for any credit note of a supplier; not compared with a filed return.
- The dialogue treats a row that already is a refund as such (it goes straight to the refund questions); to make it income again edit the file or use the screen.
- The check of the target is the one of an expense row: nothing checks that the account really is an expense account (a person's choice, as everywhere in the mapping).

## An issued invoice of the old system as an income receipt (2026-12-10)

Decided by the project owner (2026-12-10, on the proposal of the main
session). An income receipt is a document of another party **or an invoice
that MARIE did not issue**: an issued invoice of the old system that falls
out of the import (ADR-0024, section 5) can come in by the person's choice
as an income receipt in review, with its PDF, its number as the document
number and the customer as text. Never booked, never matched, no payment;
not in the invoice list and not in the number series. The receipt page
says "Rechnung aus dem alten System (nicht von MARIE ausgestellt)". Its
reference kind is `invoice_receipt`, so the same invoice never exists as
an invoice of MARIE and as a receipt (`open_invoice_receipt_conflict`).

Not offered: drafts, cancellation pairs, a total of zero, a negative
total, a duplicate id, documents that only wait for an input. Limits are
in spike notes 0017, "Review for an issued invoice". Whether such an
invoice may serve as the income document is Q-76; nothing is booked by the
choice itself.

## As built (2026-12-24, a "Gutschrift" is recognised)

Reported by the owner: a reading never proposed `self_billing`; a credit note on an income receipt became `other`. Now, on an income receipt only:

- The rules say whether the text names a credit note (`creditWord` of the prediction, `text-rules-11`; the joint reading keeps it, `joint-4`): "Gutschrift"
  (compounds such as "Honorargutschrift" too), "credit note", "credit memo", "self-billing". The word as a title (it begins a text run in the first
  twelve lines) proposes `self_billing` without a mark. The word elsewhere proposes it with "Bitte prüfen" (`kind_word_in_text`): it may speak of
  something else ("Gutschrift auf Ihr Konto").
- A document the model alone takes for a credit note (no text to look in) is `self_billing` too.
- A structured e-invoice that is a credit note, or that calls itself self-billed (type 389 or 261, `SelfBilling` of ebInterface), is `self_billing`.
- A cancellation or correction without such a word ("Stornorechnung") stays `other`. An expense is read as before.

- Since `text-rules-12` (the same day, found on a real title the owner showed): a letter-spaced title ("G U T S C H R I F T") is read as one word, for
  the kind only (invoice and credit note titles of expenses too), and the provision itself ("gem. § 11 (7) UStG 1994", Abs 7 or 8) counts like the
  title, wherever it stands; in a line that says "kein" or "nicht" it only asks for a look.

The kind is a proposal by a word. It does not say that the conditions of § 11 Abs 8 UStG hold (section 4), and it does not see whether the person wrote
an invoice of their own for the same supply; the document is then no `self_billing`.

Limits: a line among the first twelve that begins with "Gutschrift auf Ihr Konto" counts as a title; a document with both "Rechnung" and
"Gutschrift" as titles gets the kind, but the rules state no amounts (ADR-0060); receipts read before keep their kind until read again; labels and names
printed letter-spaced are not read; tried with invented texts and PDFs only, no real document and no real model; the benchmark was not run again.

## Alternatives considered

- **A file on the booking "without a document".** Small, and enough for
  daily use. It gives the import nothing to put a revenue voucher into
  (there is no bank transaction to hang the file on while importing), the
  document is not found under "Belege", and it gets no extraction and no
  checks.
- **A document type of its own beside receipts and invoices.** A third
  store, list, review form and matching path for something that differs
  from a receipt in one property.
- **The kind `credit_note` for the document of section 4.** The German
  word is the same ("Gutschrift"), the booking is the opposite; one kind
  with two meanings by direction would hide that in every place that reads
  the kind.
- **Treat a credit note in place of an invoice as an issued invoice.** It
  would need a number, a PDF and an e-invoice that MARIE did not make.
