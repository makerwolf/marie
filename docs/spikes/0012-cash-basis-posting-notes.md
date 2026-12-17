# Spike 0012: tax profile commands and the cash-basis posting policy

- Date: 2026-11-26
- Result: built and green (`pnpm check`: 672 tests passed, 60 skipped (the PostgreSQL ones); `pnpm test:db`: 123 passed in
  10 files). No migration was needed. Nothing here is reviewed by a tax advisor; every Austrian rule used carries a
  `SourceRef` with `reviewedByTaxAdvisor: false`.
- Scope: first real bookings with VAT. Not built: tax-code resolver, allocations, documents, UVA/E 1a computation, fixed
  assets, private share, foreign currency, accrual basis, UI, MCP adapter changes.

## 1. What was built

| Package | Change |
|---|---|
| `@marie/country-api` | `VatScheme.forcedProfitVatTreatment` (value plus `SourceRef`); `tax.taxPointDate(input)` with `TaxPointInput`, `TaxPointResult` (`date`, `assumed`, `source`), `VatBasis`, `NotSupportedYetError`; new fixture kind `tax_point_date` run by `runConformance`. |
| `@marie/country-at` | `AT:small_business` forces `gross` (E 2 2025, Anm. 4, REQUIREMENTS_AT 2.3); `taxPointDate` for the cash basis; six `tax_point_date` fixtures. |
| `@marie/core` | `applyBasisPoints(amount, bp)` in `money.ts`: half away from zero, BigInt inside, no floats. |
| `@marie/ledger` | `tax-profile.ts` (commands `tax_profile.set`, `.get`, `.list`), `posting.ts` (pure policy `postCashBasis`, `PostingError`), `booking.ts` (commands `booking.record_expense`, `booking.record_income`), repository interfaces `TaxProfileRepository`, `OrganizationRepository` with store keys, `LedgerRepository.latestTaxedPostedEntryDate()`, in-memory implementations. |
| `@marie/db` | `tax-profile-repository.ts` (`PgTaxProfileRepository`, `PgOrganizationRepository`), registered in `PgUnitOfWork`; `latestTaxedPostedEntryDate` in `PgLedgerRepository`; the exclusion-constraint error (23P01) is translated to `tax_profile_overlap`. |
| Tests | `core.test.ts` (rounding), `ledger/booking.test.ts` (toy country, in memory), `db/posting.at.test.ts` (policy against the real Austrian module, no database), `db/booking.db.test.ts` (10 tests: repository, tenant isolation, end to end). |

Registration: `registerTaxProfileCommands(registry, countries)` and `registerBookingCommands(registry, countries)`, next to
`registerLedgerCommands(registry)`. Applications must put `TAX_PROFILE_STORE` and `ORGANIZATION_STORE` into their unit
of work (`PgUnitOfWork` does). The MCP server and the demo were not touched and do not register the new commands yet.

## 2. Design choices

1. **Where the code lives: `@marie/ledger`, no new package.** The policy is core code (DATA_MODEL 8), needs the ledger's
   `Account` and `JournalLine` types and the same repository ports, and a new package would only add a tsconfig
   reference, a boundary-check entry and a dependency edge. It is three files, each country-neutral.
2. **Access to the country module: `CountryRegistry` by closure.** The `register...Commands(registry, countries)`
   functions capture the registry; handlers read the organization's country from `ORGANIZATION_STORE` and call
   `countries.get(country)`. The ledger imports types, two error classes (`NotSupportedYetError`,
   `OutsideKnowledgeError`) from `@marie/country-api`, and `CountryRegistry` from `@marie/core`. For that,
   `@marie/country-api` is now a dependency of `@marie/ledger` (package.json and tsconfig reference). The boundary
   check already allows `@marie/country-api`; `scripts/check-boundaries.mjs` was **not** changed. The ledger tests use
   a toy country `XX`.
3. **Forced profit treatment as data on the scheme**, not a `validate()` function: `VatScheme.forcedProfitVatTreatment`.
   `tax_profile.set` rejects a conflicting `profitVatTreatment` (`tax_profile_invalid`) and fills the forced value when
   the input leaves it out. For a scheme without a forced value the input is required (no default is invented).
4. **`tax_profile.set` only appends.** The new period must start after the start of the latest period (and after its
   end, if closed); it closes the open period on that date. Backfilling history before the first period is not
   possible. The `tax_profile_period_no_overlap` constraint is the backstop for two concurrent commands.
5. **Rule "not before a posted entry": built.** It was cheap: `latestTaxedPostedEntryDate()` is the latest date of a
   posted entry with at least one line that has tax fields. A new period must start strictly after it. Manual entries
   without tax fields (opening balances) do not block the first profile. Drafts are ignored (they can be discarded).
6. **Risk classes.** `tax_profile.set` is `irreversible`: nothing removes a period again, and every later booking
   depends on it; agents always need a human. `booking.record_*` are `draft` (inverse `journal.draft.discard`), like
   `journal.draft.create`; posting stays `journal.post` (`book`). Scopes reuse `ledger:read` / `ledger:write`; no new
   scope was introduced.
7. **Dates used.** The tax profile period and the tax codes are those valid on the **payment date**, which is also the
   entry date. See open point 2.
8. **Tax fields.** Only the category line carries the tax snapshot (code, rate, base = net, tax, point date). The VAT
   account lines carry none, so a return that sums tax fields counts nothing twice. Snapshot amounts are signed as on
   the document (positive for a normal invoice, for income and expenses alike; negative for a credit note); the
   existing `mirror` of a reversal negates them together with the line, so a reversal cancels in a sum by code.
   Note: for income the line amount is negative while base and tax are positive.
9. **Gross or net profit is a report matter.** VAT is always posted on `vat_input` / `vat_payable`, whatever
   `profit_vat_treatment` says. The net view leaves the VAT accounts out and uses the category lines' `net`; the gross
   view uses net + tax of the category line's tax snapshot. For a non-deductible input VAT the category amount is
   already gross (net + tax) and the tax fields still show the split. `profit_vat_treatment` is therefore stored,
   validated, but not read by the policy.
10. **Entry source type** is `manual` (the existing values `allocation`, `receipt`, `document` need tables that do not
    exist yet).
11. **Warnings, never blocks.** If the tax differs from round(net x rate) by more than 1 minor unit per line, the result
    has a `tax_differs_from_rate` warning and the document's tax is booked as it stands. A reverse-charge line whose
    document shows a tax is compared the same way; the computed tax is used. A tax point that had to be assumed gives
    `tax_point_assumed`. Both are in the command output (`warnings[]`), not stored.
12. **Typed errors** (`PostingError.code`): `foreign_currency_unsupported`, `no_lines`, `invalid_amount` (net 0,
    fractional), `inconsistent_signs`, `unknown_account`, `wrong_category_kind` (expense needs an expense account,
    income an income account), `tax_code_not_valid`, `wrong_direction`, `scheme_does_not_charge_vat`, `tax_not_allowed`
    (tax on a code without tax), `reverse_charge_on_income`, `missing_system_account`, `no_tax_profile`,
    `unknown_scheme`, `unsupported_profit_method`, `not_supported_yet` (accrual basis), `outside_knowledge`. A
    `PostingError` is thrown, so the unit of work rolls back; nothing is stored.
13. **Negative amounts are allowed** (credit notes): all lines flip sign together. Net 0 is rejected; zero-amount lines
    (zero tax) are not written.

## 3. Posting table

D debit, C credit. Examples at 20 %, net 100.00, tax 20.00, paid from the bank. Account names are system roles or
categories.

| Case | Lines | Example |
|---|---|---|
| Expense, VAT deductible (scheme may deduct and code deductible) | D category net, D `vat_input` tax, C payment net + tax | D 100.00, D 20.00, C 120.00 |
| Expense, VAT not deductible (code `inputDeductible: false` or scheme may not deduct) | D category net + tax, C payment net + tax | D 120.00, C 120.00; tax fields still 100.00 / 20.00 |
| Reverse charge or intra-community acquisition, deductible | D category net, D `vat_input` tax, C `vat_payable` tax, C payment net; tax = round(net x rate), computed | D 100.00, D 20.00, C 20.00, C 100.00 |
| Same, scheme may not deduct | D category net + tax, C `vat_payable` tax, C payment net | D 120.00, C 20.00, C 100.00 |
| Income, scheme charges VAT, taxable code | D payment net + tax, C category net, C `vat_payable` tax | D 120.00, C 100.00, C 20.00 |
| Income, zero-rate / exempt / outside scope / small-business code | D payment net, C category net | D 100.00, C 100.00 |
| Income, scheme does not charge VAT, taxable code | error `scheme_does_not_charge_vat` | |
| Credit note | the same with all signs flipped | |

Several document lines: one category line per document line, one summed `vat_input` line, one summed `vat_payable`
line, one payment line. Payment role: `bank`, `cash` or `private` (the account with that system role).

Austrian tax point (`taxPointDate`, cash basis):

| Case | Date | `assumed` |
|---|---|---|
| Ordinary purchase or sale, exempt, small business, outside scope | payment date | no |
| Reverse charge, supply date given | last day of the month of the supply (2026-02-10 gives 2026-02-28) | no |
| Reverse charge, no supply date | payment date | yes |
| Intra-community acquisition | payment date | yes (see open point 3) |
| Accrual basis | `NotSupportedYetError` | |

Sources in the result: RIS UStG § 17 Abs 1 und 2 and § 12 (cash basis); U 1a note 19 (reverse charge), as recorded in
REQUIREMENTS_AT 3.3.

## 4. Deviations from the brief

- The brief allowed a field on `VatScheme` *or* `validate()`; I chose the field (item 3).
- Intra-community acquisition: the brief gave a tax point only for reverse charge. I return the payment date with
  `assumed: true` rather than encode the (different) intra-community rule, which is not in REQUIREMENTS_AT.
- `tax_profile.set` is `irreversible`, not `book` (no inverse command exists; item 6).
- The `description` of the business event is passed through the policy result, but the policy does not use it.

## 5. Open points

1. **Which date selects the tax codes.** The payment date is used for the profile and the tax codes. A purchase supplied
   on 2026-06-30 and paid on 2026-07-05 gets the code list of 2026-07-05 (the 4.9 % code exists, a rate valid on the
   supply date would not). Superseded by section 7 (Rate date): the supply date now selects the codes.
2. **The supply date does not change the profile** either: a small-business purchase and a standard-scheme payment
   falling into different periods use the period of the payment date.
3. **Intra-community acquisition tax point.** Not verified; the payment date is flagged as assumed.
4. **Rates other than 20 % for reverse charge** and the open point about non-deductible input VAT at other rates, from
   spike 0011, are unchanged.
5. **Tax profile history can only grow forward**; there is no command to correct a wrong period. A correction command,
   and backfilling earlier periods, are not built. Drafts do not block `tax_profile.set`.
6. **`vat_filing_frequency` and `vat_basis` are not cross-checked** against the scheme (a small business with
   `monthly` is accepted). No rule was encoded.
7. **The booking commands do not check that a category's default tax code was used**; the caller supplies the code
   (the resolver is out of scope). The deductibility cap (`deductibleBp`) is not applied (profit report).
8. **No contact, receipt or document reference** on the lines yet; `sourceType` is `manual`.
9. **Warnings are returned, not stored.** A later review screen will need them persisted or recomputed.
10. **Applications**: the MCP server and the demo do not register the new commands yet.
11. **Foreign-currency and negative-total cases**: foreign currency is refused; a credit note with a positive payment
    (refund received for an expense) is booked as a normal entry with flipped signs; whether that matches how refunds
    should show on a return is open.

## 6. Questions for the tax advisor

1. Under the cash basis, is the rate of a purchase determined by the supply date or by the payment date (relevant at a
   rate change such as 2026-07-01)?
2. Tax point of an intra-community acquisition for a taxpayer on the cash basis (payment date, the 15th of the month
   after the supply, invoice date?).
3. A small business that owes reverse-charge tax: is it correct to treat the tax as part of the cost (no deduction), and
   is the tax point the end of the month of the supply as for others?
4. Reverse-charge purchase paid before or long after the supply: is the end of the month of the supply the right tax
   point in both cases when the cash basis (Istbesteuerung) applies to the taxpayer's own sales?
5. Non-deductible input VAT on expenses of a standard-scheme taxpayer: any case where the non-deductible part is a
   separate expense line for the E 1a rather than part of the category amount?
6. Is the gross method (tax in income and expenses) correctly derived from the net/tax/gross split on the category
   line for a reverse-charge purchase (the supplier was paid net, the tax owed and deducted is internal)?

## 7. Rate date

Checked on 2026-11-26. Markers as in REQUIREMENTS_AT section 0.

### Findings

**Which date decides the rate (commencement of the 4.9 % rate).** UStG § 28 Abs 69, raw RIS text read in this session. **[V]**

> "treten mit 1. Juli 2026 in Kraft und sind auf Umsätze und sonstige Sachverhalte anzuwenden, die nach dem 30. Juni 2026 ausgeführt werden bzw. sich ereignen."

It names § 10 Abs 1a, 2, 3, 4 and Anlage 3 (BGBl. I Nr. 37/2026). The rate is therefore tied to the date the supply is
carried out, not to the payment date. <https://www.ris.bka.gv.at/NormDokument.wxe?Abfrage=Bundesnormen&Gesetzesnummer=10004873&Paragraf=28>

**Which date decides when the tax arises (cash basis).** UStG § 19 Abs 2 Z 1 lit b. **[V]**

> "in den Fällen der Besteuerung nach vereinnahmten Entgelten (§ 17) mit Ablauf des Kalendermonates, in dem die Entgelte vereinnahmt worden sind (Istbesteuerung)."

The payment date decides the period, not the rate. <https://www.ris.bka.gv.at/NormDokument.wxe?Abfrage=Bundesnormen&Gesetzesnummer=10004873&Paragraf=19>

**Advance payments (Anzahlungen) at the change.** BMF page "Umsatzsteuersenkung auf ausgewählte Nahrungsmittel", question 2
(read as page text in this session). **[L]** (official page, not a law; about Lieferungen of Anlage 3 goods)

> "Dabei wird grundsätzlich auf den Leistungszeitpunkt [...] abgestellt."
> "Ändert sich bis zum Leistungszeitpunkt die steuerrechtliche Lage, ist die Besteuerung der Anzahlung nach Maßgabe der Rechtslage im Zeitpunkt der Leistung zu korrigieren."

It refers to UStR Rz 1476 for details. <https://www.bmf.gv.at/rechtsnews/steuern-rechtsnews/aktuelle-infos-und-erlaesse/fachinformationen---umsatzsteuer/umsatzsteuersenkung-auf-ausgewaehlte-nahrungsmittel.html>
The USP page says the same in short form (last updated 10.07.2026): <https://www.usp.gv.at/aktuelles/newsliste/neuer_ustsatz.html> **[L]**

**Not found.** The UStR 2000 Rz 1476 itself and any statement on Istbesteuerung and rate changes were not opened (a search
did not surface the Rz text; the BMF page does not mention Istbesteuerung). Nothing from memory is relied on.

### What was encoded

- `CountryModule.tax.rateDate({ paymentDate, supplyDate? })` returns `{ date, assumed, source }`. Austria returns the supply
  date when given, otherwise the payment date with `assumed: true`; it throws `OutsideKnowledgeError` for either date outside
  2026-01-01 to 2026-12-31. Source: § 28 Abs 69 UStG and the BMF page (`reviewedByTaxAdvisor: false`).
- `booking.record_expense` / `booking.record_income` call `module.tax.codes(rateDate.date)`. The tax profile period (scheme)
  stays chosen by the payment date, consistent with § 19 Abs 2 Z 1 lit b above. An out-of-range supply date (supply in
  December 2025, payment in January 2026) returns the existing `outside_knowledge` error.
- Warning `rate_date_assumed` (per line): only when the supply date is missing **and** the line's tax code is not offered, or
  has another rate, one month before the payment date (`SUPPLY_LOOKBACK_MONTHS` in `booking.ts`, clamped to the module's
  knowledge start). A booking with `AT:vat.standard` never warns; one with `AT:vat.reduced_4_9` paid in July 2026 without
  a supply date does. The one-month look-back is a heuristic (payment typically follows the supply within a month); it
  cannot catch a supply three months before payment, and it warns only for codes that changed, never for unchanged ones.
- Conformance fixture kind `rate_date` and three Austrian fixtures, including supply 2026-06-30 / payment 2026-07-05 (no
  `AT:vat.reduced_4_9`).

### As built (2026-12-17)

- A receipt dated before `knowledgeFrom` of the country module (Austria: 2025-01-01) can be booked with `rateByPaymentDate: true`,
  whatever its origin; before, only imported receipts could. The own date is the end of the service period, else the issue date. A
  receipt whose own date the module knows is refused (the supply date decides there, § 28 Abs 69 UStG); so is the flag together with
  `supplyDate`, and a payment date before `knowledgeFrom` (`payment_date_unknown_to_country`).
- `tax_code.list` answers `knownFrom` and `knownUntil`. The review form loads the codes of a substitute day for an earlier date (the
  date of the receipt's booking entry, else `knownFrom`), says so in one sentence, and the booking dialog sends the flag and asks for
  no supply date. The header shows the date of the booking entry as "Vorläufiges Zahlungsdatum" (draft) or "Zahlungsdatum" (posted);
  nothing is stored for it.
- Limits: the rate is that of the payment day, not of the (unknown) supply day, so a supply before 2025 paid at another rate is taken
  at the rate then in force on the payment day; no source on that for a cash-basis taxpayer was read; a date after `knownUntil` has no
  substitute (booking is refused by the module); the substitute codes shown on the form are those of one day, so a code valid on the
  payment day only is not offered until a booking entry with that date exists.

### What stays open

- The supply date given to the command is "date of the supply or end of the service period". For a service period that
  spans 2026-07-01, or a continuing supply, the law text read here does not say which date counts; the module uses the
  supply date as given.
- Advance payments: by the BMF page the rate of the supply date governs after correction; a payment before the supply is
  here booked with the supply date's codes if the supply date is given (booking is by payment, so no later correction is
  modelled). A payment before 2026-07-01 for a supply after it, with the cash basis, is not covered by a source on
  Istbesteuerung.
- Reverse charge and intra-community acquisition at the change (§ 28 Abs 69 speaks of Umsätze; the BMF page says the date of
  the import or acquisition counts) are not checked.
- The BMF page is about the 4.9 % food rate; whether the same reading holds for any later rate change is assumed.

### Questions for the tax advisor

1. Confirm that for a cash-basis taxpayer the rate follows the supply date (§ 28 Abs 69 UStG) while the payment date only
   decides the period.
2. Cash-basis purchase paid before 2026-07-01 for a supply on or after it: is the input tax deductible in the payment period
   at the old rate, with a correction, or at the new rate directly (UStR Rz 1476)?
3. Which date counts for service periods spanning the change, and for continuing supplies?
4. Is a one-month look-back a reasonable trigger for the warning, or should every booking without a supply date at a
   change month be flagged?

## 8. Checked by the main session

On 2026-11-26: `pnpm check` (681 tests) and `pnpm test:db` (131 tests)
repeated, both green. § 28 Abs 69 UStG re-read at RIS; the sentence quoted in
section 7 is there word for word. The BMF and USP pages and § 19 Abs 2 were
not re-read by the main session.

## 9. Update 2026-11-29: tax points after the research of spike 0030

- `TaxPointInput` carries the side (input or output), the invoice date and
  `considerationChange` (set by the posting policy for a negative line);
  `TaxPointResult.missing` names the date a flagged result needs.
- Input tax on ordinary invoices: the later of invoice date and payment date
  (§ 12 Abs 1 Z 1 lit a, b UStG; UStR Rz 1818). Without an invoice date the
  payment date, flagged `assumed`. `booking.record_expense` and
  `bank_transaction.book` take an optional `invoiceDate`; `receipt.book`
  passes the issue date. Not modelled: the 2 000 000 EUR and Überrechnung
  exceptions.
- Intra-community acquisitions: the earlier of invoice date and the 15th of
  the month after the acquisition (Art. 19 Abs 2 Z 1 BMR); a missing date is
  flagged. This replaces the payment date of section 5 point 3.
- Changes of the consideration: see
  [ADR-0021](../adr/0021-tax-period-of-corrections.md).
- Vehicle costs: new category `vehicle_costs_zero_emission` with the standard
  rate (§ 12 Abs 2 Z 2a UStG, 0 g CO2/km); `vehicle_costs` keeps the
  non-deductible code. The new account reaches an existing organization
  when the template is installed again; an existing `vehicle_costs` account
  keeps its old name.
