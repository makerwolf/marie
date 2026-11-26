# Spike 0011: Austrian chart template, tax codes with form lines, template installation

- Date: 2026-11-26
- Result: built and green (`pnpm check`, `pnpm test:db`). Nothing here is reviewed by a tax advisor
  (`reviewedByTaxAdvisor: false` everywhere).
- Confidence marks as in REQUIREMENTS_AT section 0. **[L]** here means: read by me on 2026-11-26 in the
  official PDF (extracted with `pdftotext`) or in the RIS text, not re-checked by the main session.
  **[W]** means read through the summarising fetch tool (RIS pages were read that way, so statements from RIS
  are **[W]** unless marked otherwise: wording is paraphrased, citations by paragraph are exact).

## 1. What was built

| Area | Change |
|---|---|
| `@marie/country-api` | `ChartTemplateAccount`, `SystemRole`, `ReportLineRef`; `CountryModule.chart.template(schemeKey, on)` and `chart.systemAccounts(schemeKey)`; `TaxCode` gains `en16931Category`, `invoiceNoteKey`, `inputDeductible`, `reportLines`, `reportLinesSource`; `TaxReportLine`; four new fixture kinds; structural conformance checks for charts and tax-code lines. Test: `conformance.test.ts` (negative cases with a toy module). |
| `@marie/country-at` | `chart.ts` (template for `AT:standard` and `AT:small_business`), `sources.ts` (source helpers), four new tax codes, form lines on all codes, new fixtures and tests. |
| `@marie/ledger` | `chart.install_template` command (`chart.ts`), `Account` gains the template fields, `NewAccount`, error codes `duplicate_template_key`, `duplicate_system_role` (template inconsistencies are reported as `invalid_input` by the command layer). In-memory repository updated. |
| `@marie/db` | Migration `0005_account_template.sql`, Kysely schema, `PgLedgerRepository`, error translation, `chart.db.test.ts` (6 tests, also installs the real Austrian template). Dev dependency on `@marie/country-at` (workspace, test only) plus a tsconfig reference. |

Numbers: the standard template has 37 accounts (31 visible categories: 3 income, 28 expense; 6 hidden system
accounts); the small-business template has 36 (no `vat_input`).

## 2. Design choices and deviations from the brief

1. **Ledger does not import `@marie/country-api`.** The command's input schema is a zod schema that is
   structurally identical to `ChartTemplateAccount`; a module's template is passed as it is and the extra fields
   (report lines, sources) are dropped by the parser. No new dependency, no boundary-check change. The ledger
   never resolves a module.
2. **Account key = template key in lower case** (`AT:ea.travel` is stored with key `at:ea.travel` and
   `template_key = 'AT:ea.travel'`), because the existing `account.key` check (migration 0003, not editable)
   allows only lower case. A user account with the same lower-case key makes the installation fail as a whole
   (`duplicate_account_key`, transaction rolled back; tested).
3. **System roles.** Minimal set for cash-basis posting with VAT net: `bank`, `cash`, `vat_payable`,
   `vat_input`, `private`, `suspense`. I left out `vat_settlement`: the payment of a Zahllast is
   Dr `vat_payable` / Cr `vat_input` / Cr `bank`, so no clearing account is needed. `fixed_assets` is left out
   until the fixed-asset slice. The DB check for `system_role` is a pattern (`^[a-z][a-z0-9_]{0,39}$`), not an
   enum, so roles can grow without a migration. Uniqueness is per organization, so a second bank account
   (from `bank_account`) gets no role.
4. **Small-business profile keeps `vat_payable`** (it can owe reverse-charge tax; REQUIREMENTS_AT 13 says so, [G],
   not re-read by me) and drops `vat_input`. Its expense accounts have no default tax code; income defaults to
   `AT:vat.exempt.small_business`.
5. **`deductibleBasisPoints` semantics.** It is the cap of the deductible share (10000 = fully, stored on
   `account.deductible_bp` with default 10000). For business meals the cap is 5000 but only if its conditions are
   met (section 4, fact F1); otherwise 0. The template cannot express the condition. E 1a takes the booked amount
   in line 9200 and the non-deductible part as a correction in line 9280 (E 2 Anm. 39 and 68, [L]); the form engine
   derives 9280 from the cap, so line 9280 is not an account line.
6. **Conformance rule on form lines.** "Every income/expense account has at least one report line" is not a core
   rule. The core only checks structure (prefix, uniqueness, case-insensitive uniqueness, labels in the module's
   locales with the first locale required, parent exists/same kind/no cycle, roles unique and equal to
   `systemAccounts`, system accounts hidden, default tax code exists and has the right direction, caps in
   0..10000 and only on expense accounts, sources present where lines or caps exist). "Exactly one E 1a line per
   income and expense account" is the fixture `chart_report_coverage` of the Austrian module (both profiles).
7. **Tax-code report lines** are a flat list `{ formKey, lineKey, side: output|input, amount: base|tax }`.
   Reverse charge is one code: `output/tax -> 057`, `input/tax -> 066`. The effective deduction is
   `code.inputDeductible (default true) AND scheme.mayDeductInputVat`; conformance forbids input-side lines on a
   code with `inputDeductible: false`.
8. **Existing six codes got form lines** (000 plus the rate line, input tax 060; small business 000 and 016).
   The tax column of the rate lines (items 4.14 to 4.20) has no line number and is computed by FinanzOnline
   (spike 0004), so only bases are mapped on the output side.
9. **No `en16931Category` set on any code.** I could not verify at a primary source which category Austria uses for
   the cases at hand (see section 6). The Peppol BIS pages I opened confirm what the letters mean (S standard,
   E exempt, AE reverse charge, K intra-community supply of goods and services, O services outside scope of tax;
   rule BR-O-02: an O line carries no VAT identifiers) but not the Austrian assignment. [W]
   <https://docs.peppol.eu/poacc/billing/3.0/bis/> (section 12.1.4, read through the fetch tool).
10. **Outgoing EU B2B service code** `AT:vat.out_of_scope.eu_b2b_service`: direction `output`, category
    `outside_scope`, rate 0, **no U 30 line** (fact F7), invoice note key `AT:invoice_note.recipient_liable`
    (the text itself is not written; messages do not exist yet). Which list feeds the recapitulative statement
    is not modelled (periods and deadlines unverified, section 6); a later report can select all lines with this
    tax code.
11. **Template accounts for fixed assets are missing on purpose.** Asset sales (9060) and the book value of
    disposed assets (9210) need the fixed-asset register; depreciation (9130) and low-value assets (9130) exist
    as expense categories so that the user can already book them.
12. **No parents in the Austrian data.** Hierarchy is supported (schema, ledger, conformance, tests with a toy
    template) but the 31 categories are flat; group accounts would be accounts without a form line.
13. **Not done, as agreed:** tax-code resolver, posting policies, form engine, E 1a/U 30 computation, UI, MCP
    tools, fixed assets. `chart.install_template` is reachable through the command registry (and therefore the
    MCP adapter, if it exposes every registered command): check that this is wanted.

## 3. Form year used

Mappings are per form version: every report line carries `formVersion`, and `forms.versions(on)` of the country
module returns the versions covering a date, each `published` or `assumed`. `AT:E1a` 2026 is `assumed` from 2025
(`assumedFrom: '2025'`): it must be re-checked and switched to `published` when the BMF publishes the 2026 form.
`AT:U30` 2026 is `published`.

- **E 1a lines: guide E 2 for 2025, version of 14.11.2025.** **[L]**
  <https://formulare.bmf.gv.at/service/formulare/inter-Steuern/pdfd/2025/E2.pdf>. The same path under `2026/`
  returns HTTP 404 on 2026-11-26, and a web search found only 2025 forms (the return for 2026 is filed in 2027).
  So the line numbers are assumed stable for 2026; recheck when the 2026 forms appear.
  (I tried to confirm the listing page <https://service.bmf.gv.at/service/anwend/formulare/show_det.asp?Typ=SD&STyp=&MIdVal=46795&s=E1> but it timed out.)
- **U 30: form U 30-PDF-2026, version 13.03.2026** **[L]**
  <https://formulare.bmf.gv.at/service/formulare/inter-Steuern/pdfs/2026/U30.pdf?open=download>, with the guide
  U 30a 2026 (version 20.08.2025) <https://formulare.bmf.gv.at/service/formulare/inter-Steuern/pdfd/2026/U30a.pdf>
  and U 1a 2025 (version 03.10.2025) <https://formulare.bmf.gv.at/service/formulare/inter-Steuern/pdfd/2025/U1a.pdf>.
  Line numbers and item numbers cross-checked against `packages/country-at/src/uva/lines.ts`: all lines used
  (000, 006, 016, 022, 029, 037, 057, 060, 065, 066, 070, 072, 124) exist there, and a test enforces it.

## 4. Legal and tax facts encoded

| # | Fact | Where in the data | Source (opened 2026-11-26) | Mark |
|---|---|---|---|---|
| F1 | Representation expenses are not deductible; this includes hospitality of business contacts. Half is deductible if the taxpayer proves the hospitality serves advertising and the business reason clearly predominates. | `AT:ea.hospitality` cap 5000 | § 20 Abs 1 Z 3 EStG, <https://www.ris.bka.gv.at/NormDokument.wxe?Abfrage=Bundesnormen&Gesetzesnummer=10004570&Paragraf=20> (version shown: valid from 07.12.2022, BGBl. I 194/2022). Text says "zur Hälfte"; no percentage wording. | [W] |
| F2 | Passenger cars, combination cars and motorcycles: no input tax on acquisition, rental or operation, except driving-school and demonstration vehicles, vehicles solely for resale, vehicles used at least 80 % for commercial passenger transport or rental. Zero-emission cars (CO2 0 g/km): general rules (Abs 2 Z 2a). | `AT:vat.input.non_deductible`; default on `AT:ea.vehicle_costs` | § 12 Abs 2 Z 2 lit b and Z 2a UStG, <https://www.ris.bka.gv.at/NormDokument.wxe?Abfrage=Bundesnormen&Gesetzesnummer=10004873&Paragraf=12> (valid from 01.01.2025); U 1a Anm. 25 | [W] and [L] |
| F3 | Supplies are not treated as business-related if their costs are mostly not deductible under § 20 Abs 1 Z 1 to 5 EStG. U 1a Anm. 25: no input tax for expenses that are wholly or mostly not deductible for income tax. | same code; the VAT side of business meals is open (section 6, U2) | § 12 Abs 2 Z 2 lit a UStG (same URL); U 1a Anm. 25 | [W] and [L] |
| F4 | Foreign supplier without business seat or participating establishment in Austria, recipient a business (or a public body treated as non-business): the recipient owes the tax; the supplier is still liable. No difference between EU and third-country suppliers in the text. Tax arises at the end of the month of performance; later invoicing does not shift it. | `AT:vat.reverse_charge.foreign_service`, one code for both | § 19 Abs 1 zweiter Satz UStG, <https://www.ris.bka.gv.at/NormDokument.wxe?Abfrage=Bundesnormen&Gesetzesnummer=10004873&Paragraf=19> (valid from 24.12.2025); U 1a Anm. 19 | [W] and [L] |
| F5 | The recipient deducts the tax owed under § 19 as input tax (Abs 1 Z 3); for cash-basis taxpayers payment is an additional condition for ordinary invoices (Abs 1 Z 1 lit a). | `inputDeductible: true` | § 12 Abs 1 UStG (same URL as F2) | [W] |
| F6 | U 30 lines for reverse charge: tax owed in line 057, deducted in line 066, "Eine In-Rechnung-Stellung ... hat nicht zu erfolgen". Form items 4.22 and 5.5 carry the same wording. The base has no line. | `reportLines` of the reverse-charge code | U 1a Anm. 19 and 30; U 30-PDF-2026 items 4.22, 5.5 | [L] |
| F7 | Non-taxable supplies (place of supply abroad) are entered neither in line 000 nor in line 021. Place of supply of a service to a business is where the recipient runs the business (§ 3a Abs 6; Abs 8 to 16 and Art. 3a take precedence). | `AT:vat.out_of_scope.eu_b2b_service` has no lines | U 1a Anm. 3 [L]; § 3a Abs 6 UStG, <https://www.ris.bka.gv.at/NormDokument.wxe?Abfrage=Bundesnormen&Gesetzesnummer=10004873&Paragraf=3a> (valid from 01.01.2025) [W] | [L] / [W] |
| F8 | In reverse-charge cases the invoice must show the recipient's VAT ID and a reference to the recipient's liability; no separate tax; for services under § 3a Abs 6 the invoice is due by the 15th day of the following month. | `invoiceNoteKey` | § 11 Abs 1a UStG, <https://www.ris.bka.gv.at/NormDokument.wxe?Abfrage=Bundesnormen&Gesetzesnummer=10004873&Paragraf=11> (valid from 24.12.2025) | [W] |
| F9 | An intra-community acquisition for consideration in Austria is subject to VAT (Art. 1 Abs 1 BMR); conditions in Abs 2 (goods move between member states, buyer a business acquiring for its operations, seller a business not exempt as small business in its state); acquisition tax is deductible (Art. 12 Abs 1 BMR). | `AT:vat.intra_community_acquisition` | Binnenmarktregelung, <https://www.ris.bka.gv.at/GeltendeFassung.wxe?Abfrage=Bundesnormen&Gesetzesnummer=10004929> (the per-article path `NormDokument.wxe?...Paragraf=1` returns 404; the code cites Art. 1 and 12 without a deep link) | [W] |
| F10 | U 30 lines for acquisitions: total base 070 (item 4.26), base at 20 % 072 (4.29), input tax 065 ("Summe der Erwerbsteuerbeträge laut Kennzahlen 072 bis 088, sofern kein Ausschluss vom Vorsteuerabzug besteht"). Not an acquisition for a taxpayer with only unechte exempt supplies (small business) below the 11 000 Euro threshold. Cars: acquisition tax not deductible (§ 12 Abs 2 Z 2 lit b). | lines of the acquisition code | U 1a Anm. 21, 22, 23, 29; U 30-PDF-2026 items 4.26, 4.29, 5.4 | [L] |
| F11 | Domestic sales: base in 000 (all taxable supplies, exempt ones included) and in the rate line 022 (20 %), 124 (4,9 %), 029 (10 %), 006 (13 %), 037 (19 %); input tax from invoices in 060; small business: 000 and 016 (item 4.11, § 6 Abs 1 Z 27). The "Umsatzsteuer" column of the rate lines has no line number. | existing six codes | U 1a Anm. 1, 10, 12 to 15, 25; U 30-PDF-2026 items 4.1, 4.11, 4.14 to 4.18, 5.1 | [L] |
| F12 | E 1a line meanings and the rule that income without its own line goes to 9090 and expenses without their own line to 9230. | every category | E 2 (2025) Anm. 17.5, 18, 19, 23, 25, 26, 27, 28, 33, 34, 36, 37, 38, 39, 45, 47, 53 (cited per account in `source`) | [L] |
| F13 | Net method: VAT is neither income nor expense; not possible for taxpayers with unechte exempt supplies (small business under the threshold) or with input-tax flat rates (with one exception); VAT without pass-through character (for example passenger-car costs) is deducted as an expense when paid. | explains why `AT:vat.input.non_deductible` exists and why the small-business template has no input tax account | E 2 Anm. 18.4 | [L] |
| F14 | Low-value assets: acquisition cost per asset up to 1 000 Euro, may be written off at once or depreciated (option). | `AT:ea.low_value_assets` (line 9130) | E 2 Anm. 28.2 | [L] |
| F15 | The VAT of E 2 Anm. 18.3/24 (lines 9093 and 9233) applies only to the gross method with net presentation; not modelled (pass-through VAT is booked on system accounts). | no accounts for 9093, 9233 | E 2 Anm. 24 | [L] |

## 5. Categories and E 1a lines (standard template; the small-business template has the same, without default expense tax codes)

Source for every row: E 2 (2025, version 14.11.2025), the note named in the account's `source`. Default tax code
column: `std` = `AT:vat.standard`, `nd` = `AT:vat.input.non_deductible`, `-` none. The tax code defaults are
usability proposals, not legal claims; a code is left empty where VAT normally does not arise or where it is open.

| Key (after `AT:ea.`) | German label | E 1a | Tax | Reasoning |
|---|---|---|---|---|
| `revenue_services` | Erlöse aus Leistungen | 9040 | std | Anm. 18: revenue without § 109a notification. |
| `revenue_services_109a` | Erlöse mit Mitteilung nach § 109a EStG | 9050 | std | Anm. 19: mandatory separate line. |
| `revenue_other` | Sonstige Betriebseinnahmen | 9090 | std | Anm. 17.5, 23: every income without own line. |
| `goods_materials` | Waren, Roh- und Hilfsstoffe | 9100 | std | Anm. 25.2. |
| `external_services` | Fremdleistungen und Fremdpersonal (Subunternehmer) | 9110 | std | Anm. 26: external staff and other bought production services (Werkleistungen). |
| `wages` | Löhne, Gehälter und Lohnnebenkosten | 9120 | - | Anm. 27. |
| `depreciation` | Abschreibungen (AfA) | 9130 | - | Anm. 28.2. |
| `low_value_assets` | Geringwertige Wirtschaftsgüter (sofort abgesetzt) | 9130 | std | Anm. 28.2 (1 000 Euro, option). |
| `building_maintenance` | Instandhaltung von Betriebsräumen (Gebäude) | 9150 | std | Anm. 33.1: buildings only; other upkeep is 9230. |
| `travel` | Reisekosten, Fahrtspesen und Kilometergeld | 9160 | std | Anm. 34. Pass for public transport (9165) is not included. |
| `vehicle_costs` | Kfz-Kosten (tatsächliche Kosten) | 9170 | nd | Anm. 36; passenger-car costs carry no input tax (F2); the user changes the code for exceptions. |
| `rent_leasing` | Miete, Pacht und Leasing | 9180 | std | Anm. 37 (leasing included; note the § 4 Abs 6 prepayment spreading). |
| `commissions` | Provisionen an Dritte | 9190 | std | Anm. 38. |
| `license_fees` | Lizenzgebühren | 9190 | std | Anm. 38. |
| `advertising` | Werbung und Marketing | 9200 | std | Anm. 39. |
| `hospitality` | Bewirtung von Geschäftspartnern | 9200 | - | Anm. 39 and 68: representation; cap 5000 (F1); VAT side open (U2). |
| `interest` | Zinsen und ähnliche Aufwendungen | 9220 | - | Anm. 45. |
| `own_social_insurance` | Eigene Sozialversicherung (SVS-Beiträge) | 9225 | - | Anm. 47. |
| `office_supplies` | Büromaterial | 9230 | std | Anm. 17.5, 53: balance line. |
| `software_subscriptions` | Software und Online-Dienste | 9230 | std | Anm. 53; choice against 9190 is open (U3). |
| `telecom` | Telefon und Internet | 9230 | std | Anm. 53. |
| `insurance` | Betriebsversicherungen | 9230 | - | Anm. 53 (vehicle insurance belongs to 9170, Anm. 36). |
| `professional_services` | Steuer-, Rechts- und Beratungskosten | 9230 | std | Anm. 53. |
| `training` | Aus- und Fortbildung | 9230 | std | Anm. 53. |
| `books_media` | Fachliteratur und Zeitschriften | 9230 | - | Anm. 53; no default because reduced rates and e-books vary. |
| `memberships` | Mitgliedsbeiträge und Kammerumlagen | 9230 | - | Anm. 53. |
| `postage` | Porto und Versand | 9230 | std | Anm. 53. |
| `repairs` | Reparaturen und Wartung von Geräten | 9230 | std | Anm. 33.1: upkeep of non-building assets is not 9150, so balance line. |
| `utilities` | Betriebskosten, Energie und Reinigung | 9230 | std | Anm. 37 (heating, lighting, operating costs not in 9180) and 25.3 (energy in 9230). |
| `bank_fees` | Bankspesen und Kontoführung | 9230 | - | Not "Zinsen" (9220); Anm. 53. |
| `other_expenses` | Sonstige Betriebsausgaben | 9230 | std | Anm. 17.5, 53. |

System accounts (hidden, no form line), key `AT:sys.<role>`: `bank` (asset, "Bank"), `cash` ("Kassa"),
`vat_payable` (liability, "Umsatzsteuer (Zahllast)"), `vat_input` (asset, "Vorsteuer", standard profile only),
`private` (equity), `suspense` (asset, "Zu klärende Buchungen").

No category follows an SKR/EKR number scheme and no vendor list was used. The EKR numbers that appear in the
E 2 guide were not copied.

## 6. Tax codes and U 30 lines

| Key | Dir | Category | Rate | Input deductible | Output lines | Input lines | Invoice note | Source |
|---|---|---|---|---|---|---|---|---|
| `AT:vat.standard` | both | taxable | 20 % | yes | 000 base, 022 base | 060 tax | - | F11 |
| `AT:vat.reduced_13` | both | taxable | 13 % | yes | 000, 006 | 060 | - | F11 |
| `AT:vat.reduced_10` | both | taxable | 10 % | yes | 000, 029 | 060 | - | F11 |
| `AT:vat.reduced_4_9` (from 2026-07-01) | both | taxable | 4,9 % | yes | 000, 124 | 060 | - | F11 |
| `AT:vat.special_19` | both | taxable | 19 % | yes | 000, 037 | 060 | - | F11 |
| `AT:vat.exempt.small_business` | output | small_business | 0 | n/a | 000, 016 | - | - | F11 |
| **new** `AT:vat.input.non_deductible` | input | taxable | 20 % (default) | **no** | - | - | - | F2, F3 |
| **new** `AT:vat.reverse_charge.foreign_service` | both | reverse_charge | 20 % | yes (scheme decides) | 057 tax | 066 tax | - | F4 to F6 |
| **new** `AT:vat.intra_community_acquisition` | both | intra_community | 20 % | yes (scheme decides) | 070 base, 072 base | 065 tax | - | F9, F10 |
| **new** `AT:vat.out_of_scope.eu_b2b_service` | output | outside_scope | 0 | n/a | none (not in U 30) | - | `AT:invoice_note.recipient_liable` | F7, F8 |

Answers to the questions of the brief:

- **EU versus third country for purchased services:** no distinction in § 19 Abs 1 zweiter Satz (F4) and none in
  the U 30 (057/066 for both). One code. [W]/[L]
- **Outgoing EU B2B services:** no U 30 line at all (F7). They matter only for the recapitulative statement
  (Zusammenfassende Meldung), which is not modelled; a report can select by tax code.
- **Exports and intra-community supplies of goods:** not added (the first user supplies no goods). Lines exist
  in the verified line table (011 exports, 017 intra-community supplies; U 1a Anm. 4 and 7), but their
  conditions (§ 7 UStG, Art. 6 and 7 BMR: UID of the buyer, proof) were not read, so they are open.
- **Import VAT:** open (lines 061 and 083 exist; conditions not modelled).

## 7. Unverified, open, and questions

### Unverified (left out of the data or marked)

- **E 1a for 2026** does not exist yet; 2025 lines used (section 3).
- **Business meals, VAT side.** § 12 Abs 2 Z 2 lit a UStG excludes input tax where the costs are "mostly" not
  deductible under § 20 Abs 1 Z 1 to 5 EStG (F3), and U 1a Anm. 25 repeats it ("zur Gänze oder überwiegend").
  Whether half-deductible meals (exactly half, hence not "mostly" non-deductible) carry full input tax is not
  stated in anything I read; web snippets from advisers said the 50 % limit is an income tax rule and input tax
  is fully deductible when the conditions are met (secondary, **[S]**, not encoded). The meals account therefore
  has **no default tax code**. UStR 2000 (Rz on Bewirtung) was not opened: findok search returned no usable page.
- **EN 16931 category per tax code** (all left unset): which category an Austrian invoice uses for sales at a
  rate (S is the obvious one), for a small-business invoice (E or O), for a B2B service to an EU customer where
  the recipient owes the tax (AE, K or O; the Peppol pages say O lines carry no VAT identifiers and AE/K require the
  buyer's VAT ID, which suggests AE or K, but it is not stated for Article 196 services).
- **Recapitulative statement (ZM):** legal basis (Art. 21 BMR), reporting period, deadline, and whether services
  under § 3a Abs 6 are in it. Only secondary sources were found (month of performance, filing by the end of the
  following month, monthly or quarterly). Not encoded. RIS § 21 UStG contains no ZM rule (Abs 6 is the
  small-business filing exemption).
- **Third-country customers** (services to a non-EU business): same place-of-supply rule (§ 3a Abs 6 has no EU
  restriction) and presumably no U 30 line, but § 11 Abs 1a and the invoice text for non-EU recipients were not
  checked; no code added.
- **Reduced rates on non-deductible and reverse-charge codes:** each code has one rate (20 %); the line stores its
  own rate snapshot, but a reverse charge on a 10 % or 13 % service, or non-deductible 10 % input tax, is not
  expressed by a code. Probably rare for the first user.
- **Small business: reverse charge** (REQUIREMENTS_AT 13, UStR) was taken from the main session, not re-read.
- **Whether line 9040 covers revenue from foreign (EU) customers.** Anm. 18.2 says "im Inland erzielte
  (zugeflossene) Umsatzerlöse"; the guide has no separate line for foreign revenue, so all service revenue is
  mapped to 9040 (and 9050 for § 109a). To confirm with the advisor (U1).
- **Net or gross for the 1 000 Euro low-value limit** when input tax is not deductible: still open (REQUIREMENTS_AT 2.4).

### Questions for the tax advisor

- U1. Is revenue from EU customers (reverse-charge invoices) and from non-EU customers entered in 9040 like
  domestic revenue?
- U2. Business meals: is input VAT fully deductible when half of the expense is deductible for income tax? What
  evidence is needed for the half (Bewirtungsbeleg, advertising purpose)? Which default should the template
  offer when no evidence exists (cap 0)?
- U3. Software subscriptions (SaaS, cloud storage, Adobe-type subscriptions): balance line 9230 or "Lizenzgebühren"
  9190? The template uses 9230.
- U4. Is a photographer's equipment rental (studio, lighting) 9180 (as in the template, `rent_leasing`)?
- U5. Reverse-charge purchases under the net method: confirm that the owed tax (057) and the deducted tax (066)
  never touch the profit and that the base is the expense in the E 1a line.
- U6. Cash basis and reverse charge: tax point is the end of the month of performance (U 1a Anm. 19), but input
  deduction for foreign services needs no payment? (§ 12 Abs 1 Z 3 versus Z 1 lit a; read only as a paraphrase.)
- U7. Pass for public transport (9165, 50 %) and the working-place flat rates (9215, 9217) are year-end amounts
  and have no category; confirm that the form engine, not a category, should handle them.

### For the project owner

1. Is it acceptable that `chart.install_template` is a normal registered command (scope `ledger:write`, risk
   `draft`, inverse `account.set_active`)? An MCP agent could then install a template; it creates only missing
   accounts, but no confirmation gate applies because the risk class is `draft`.
2. Account keys are the lower-cased template keys. If you want keys in the module's spelling the account key
   check in migration 0003 must be loosened by a new migration.
3. The database stores the template fields on `account` but not the report lines; the form engine will resolve
   lines through `template_key` from the country module (as DATA_MODEL `report_mapping` intends). Organization
   overrides of the mapping are not designed here.
4. `deductible_bp` has a default of 10000 for every account, including income and assets; only the template sets
   a cap.
5. The new `AT:vat.input.non_deductible` code has rate 20 %: confirm that one-rate-per-code is acceptable.

## 8. Files

Added: `docs/spikes/0011-at-chart-tax-codes-notes.md`, `packages/country-at/src/chart.ts`,
`packages/country-at/src/sources.ts`, `packages/country-api/src/conformance.test.ts`,
`packages/ledger/src/chart.ts`, `packages/db/migrations/0005_account_template.sql`,
`packages/db/src/chart.db.test.ts`.
Changed: `packages/country-api/src/index.ts`, `packages/country-at/src/index.ts` and `index.test.ts`,
`packages/ledger/src/{commands,index,memory,repository,ledger.test}.ts`,
`packages/db/src/{schema,ledger-repository,errors}.ts`, `packages/db/package.json`, `packages/db/tsconfig.json`,
`pnpm-lock.yaml` (workspace link only).

## 9. Checked by the main session

On 2026-11-26, after the work above:

- `pnpm check` (617 tests) and `pnpm test:db` (62 tests against PostgreSQL
  18.7) repeated; both green.
- Read at source: § 19 Abs 1 zweiter Satz UStG and § 20 Abs 1 Z 3 EStG at RIS
  (wording matches what is encoded: recipient owes the tax when the supplier
  has neither seat nor involved establishment in Austria; hospitality
  deductible by half only with proof of advertising purpose).
- Compared with the local copies of form U 30-PDF-2026 and guide U 1a 2025:
  lines 000, 016, 057, 060, 065, 066, 070, 072 and their items.
- The E 1a line of every category agrees with the table in REQUIREMENTS_AT
  5.2, which was read independently on 2026-11-24. Guide E 2 itself was not
  re-opened by the main session.
- Not spot-checked: § 12 Abs 2 Z 2 UStG, the Binnenmarktregelung, § 3a and
  § 11 Abs 1a UStG.

## 10. Decisions by the project owner (2026-11-26)

- **Agents need a confirmation to install a template.** `chart.install_template`
  is therefore in risk class `book`, with a preview listing the accounts that
  would be created. This replaces `draft` in section 2 and settles question 1
  of section 7.
- **One rate per tax code stays for now** (question 5 of section 7). Reverse
  charge or non-deductible input tax at a reduced rate gets its own code when
  a case needs it.
- Rules by date, form mappings by form version, earlier years imported as
  booked: [ADR-0017](../adr/0017-rules-by-date-and-imported-years.md).

