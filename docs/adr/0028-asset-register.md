# ADR-0028: The asset register: capitalised purchases, straight-line depreciation by year, low-value assets, disposal

- Status: Accepted
- Date: 2026-12-01
- Decided by: project owner (drafted by the main session)

Nothing here was reviewed by a tax advisor.

## Context

Today every purchase is an expense in the period it is paid. The category
`depreciation` (E 1a line 9130) exists in the Austrian chart, but nothing
posts to it; `low_value_assets` (also 9130) is booked like any other
expense. [DATA_MODEL.md](../DATA_MODEL.md) designs a `fixed_asset` record
and `source_type = 'fixed_asset'` on entries; neither has a table or a
command. The first user is a photographer: cameras, lenses and computers
above the low-value limit are bought every few years.

[ADR-0027](0027-carry-over-into-the-first-marie-year.md) section 4 leaves
the register itself to this decision and only fixes what an asset taken
over from the old system carries.

### What the sources say

Markers as in [REQUIREMENTS_AT.md](../REQUIREMENTS_AT.md) section 0. The
statute quotes were read at the RIS on 2026-12-01 by a fetch agent for the
main session, in the version in force on that day (§ 7 and § 8 in the
version of BGBl. I 96/2020, § 13 in the version of BGBl. I 10/2022). The
guideline paragraphs come from the research of Q-32 and Q-47
([notes](../spikes/0030-tax-advisor-research-notes.md)) and were not
re-read.

1. **Straight-line.** § 7 Abs 1 EStG [L]: the cost is spread evenly over
   the usual useful life ("gleichmäßig verteilt auf die betriebsgewöhnliche
   Nutzungsdauer").
2. **Half-year rule.** § 7 Abs 2 EStG [L]: used more than six months in the
   year → the full yearly amount, otherwise half. The paragraph does not
   speak of the year an asset leaves the business `[uncertain]`.
3. **Declining balance.** § 7 Abs 1a EStG [L]: at most 30 % of the
   remaining value, not for used assets and some other groups. Not in this
   decision.
4. **The register.** § 7 Abs 3 EStG [L]: a taxpayer under § 4 Abs 3 keeps
   a register of the depreciable fixed assets with acquisition date, cost,
   name and address of the supplier, expected useful life, yearly
   depreciation and remaining value.
5. **Cars.** § 8 Abs 6 Z 1 EStG [L]: passenger cars and combination cars at
   least eight years (a used car: eight years in total); a higher
   depreciation only when the car leaves the business. The appropriate-cost
   limit of 40 000 Euro (BGBl. II 466/2004, Q-31) is not in this decision.
6. **Low-value assets.** § 13 EStG [L]: cost up to 1 000 Euro per asset may
   be deducted at once, under § 4 Abs 3 in the year it is paid. EStR Rz 737
   and 740 [G]: deductible input tax is not part of the cost, so the limit
   is net with input-tax deduction and gross without; the choice is per
   asset (Rz 3897) [G] (Q-32).
7. **E 1a.** Line 9130 depreciation including low-value assets; 9134
   declining-balance; 9210 book value of disposed assets; 9060 income from
   fixed assets [L] (REQUIREMENTS_AT.md section 10).

## Decision

### 1. The record

A `fixed_asset` per asset: designation, supplier (contact; name and address
come from it), acquisition date, date put into service, cost in the base
currency, useful life in whole years, method (`straight_line` only for
now), the receipt line it came from, its asset account, and on disposal the
date, the kind (sold, scrapped, withdrawn) and the proceeds. A taken-over
asset (ADR-0027) also carries the carry-over date and the remaining value on
it. Cost and life are fixed once a depreciation of the asset is posted; a
mistake is corrected by reversing (section 4) and editing.

### 2. Capitalising a purchase

- A receipt line can be booked as an asset instead of an expense. Its cost
  is the net amount plus any input tax that is not deductible (EStR Rz 737);
  the deductible input tax goes the ordinary way. The cost is posted to an
  asset account (new hidden system account `fixed_assets`, kind `asset`),
  not to an expense, so the payment does not change profit.
- The country module suggests: above the low-value limit, capitalise; up to
  it, the choice between low-value asset (expense on `low_value_assets` when
  paid) and capitalising. Net or gross by the input-tax position of the line
  (source 6). The person decides; MARIE records the choice.
- The country module gives a proposed useful life per asset class (a short
  list: computer, camera and lenses, furniture, car, other) and the
  minimum of eight years for cars (source 5), which it enforces.
- One receipt line is one asset. Several assets on one receipt are several
  lines.

### 3. Depreciation

- Yearly amount: cost divided by the useful life, in cents. First year: full
  when put into service on or before 30 June, otherwise half (source 2; a
  calendar year as the business year). The last year takes what remains,
  so the sum equals the cost.
- A taken-over asset: its remaining value over its remaining life from the
  carry-over date, by the same rules.
- Posting: one command per year, `asset.post_depreciation`, posts one entry
  per asset dated 31 December, `source_type = 'fixed_asset'`, on the
  category `depreciation` against the asset account. It runs again without
  harm (an asset with its entry for the year is skipped) and is refused for
  a closed year. It is the person's step before closing the year; the
  overview reminds of it from December.
- Until it is posted, the profit report and the overview show the planned
  depreciation of the year as one separate line marked "geplant", so the
  profit so far is not too high.
- Changing an asset whose depreciation is posted for an open year reverses
  that entry; the next run posts the new amount.

### 4. Disposal

- `asset.dispose` records the date, the kind and the proceeds. The
  depreciation of the disposal year follows the half-year rule as well
  (more than six months used → full, otherwise half) `[uncertain]`: § 7
  Abs 2 does not say it, it is Q-62 below. The remaining value after that is
  posted on the expense category of E 1a line 9210 (new category
  `asset_book_value_disposed`).
- Proceeds of a sale are income: an issued invoice, or a bank movement,
  booked on a new income category for line 9060. A withdrawal into private
  use at its going value is Q-56 and not part of this decision.

### 5. Reports

- The register: every asset with the fields of § 7 Abs 3, the depreciation
  of the year and the remaining value at the end of it, for a year chosen;
  as a page and as a PDF and CSV export.
- The E 1a figures take 9130 and 9210 from the posted entries.

### 6. Country-neutral core

The record, the posting and the register live in the ledger package. The
low-value limit, the half-year rule, the useful-life proposals and minimums
and the report lines come from the country module (ADR-0008); a country
without them offers no capitalising.

### 7. In slices

1. Record, `fixed_assets` account, capitalising from a receipt line, the
   register page (no depreciation yet).
2. Depreciation: plan, `asset.post_depreciation`, planned line in profit
   and overview.
3. Disposal and the 9210 and 9060 categories.
4. Assets taken over (ADR-0027 section 4) and the proposals from the import
   draft.

### 8. Not part of this decision

Declining-balance depreciation, the investment allowance (§ 11 EStG) and the
investment-based tax-free profit allowance, buildings, own production
(Herstellungskosten), write-downs to a lower value, private use of an asset
(Q-56), the car cost limit (Q-31), a business year other than the calendar
year, double-entry asset accounting.

## Consequences

- A purchase above the limit no longer lowers profit in the year it is
  paid; the depreciation does, spread over its life. Profit so far changes
  for anyone who books such a purchase.
- MARIE keeps the register that § 7 Abs 3 EStG requires.
- A person has one more step at the end of a year. Forgetting it is caught
  before closing: closing a year is refused while an asset of it has no
  posted depreciation.
- The import of open years can apply asset positions instead of letting
  them fall out (ADR-0027 section 4), from slice 4.

## Open

- Q-62 (new): the half-year rule in the year an asset leaves the business;
  whether a car may be depreciated faster on disposal beyond the remaining
  value (§ 8 Abs 6 Z 1).
- Q-32: confirmation of net or gross and the choice per asset.
- Whether the payment date or the date put into service starts the
  depreciation when an asset is paid in one year and used from the next.
  MARIE starts from the date put into service.
- The useful-life proposals per asset class need a source (the EStR give
  ranges, not a table); until then they are suggestions the person
  confirms.

## Alternatives considered

- **Depreciation posted monthly.** The law counts by year and by half
  year; monthly entries would suggest a precision that is not there and
  make many entries. One per asset and year is what the return needs.
- **Depreciation computed on the fly, never posted.** Reports would always
  be current, but the journal would not show it, the audit log would not
  record it, and a closed year could change when the rules change. Posting
  it fixes it like every other figure; the planned line covers the time
  before.
- **Capitalising as a later reclassification.** Booking the purchase as an
  expense and moving it later would change a profit already looked at and
  maybe a period already reported. The choice is made when the receipt is
  booked.

## Status of implementation

Slice 1, server side (2026-12-02): optional asset rules in the country
interface (Austria: low-value limit 1 000 Euro, five classes with proposed
lives that have no source, passenger car minimum 8 years, the half-year rule
as data); hidden system account `fixed_assets`; table `fixed_asset`
(migration 0035) whose state follows its entry (draft, active, void); the
asset choice on a receipt line through `receipt.update`; every receipt
booking path posts such a line's cost on `fixed_assets` and refuses a line
on `low_value_assets` above the limit (`capitalise_required`); the pure
`depreciationPlan`; the queries `asset.list`, `asset.get`, `asset.classes`
(scope `ledger:read`). The VAT return counts the input tax of a capitalised
line as before. Not yet: screens, posting of depreciation, disposal, assets
taken over.

Slice 1, screens (2026-12-02): on the receipt review each line has the switch "Als Anlage aktivieren" (designation, class with its proposed life, date put into service, useful life with the minimum of the class, supplier address; the category may stay empty), with a hint from the low-value limit that is correct whatever the input-tax position (above it net: must be capitalised; within it gross: free choice; in between: depends on the deductibility, which the server decides at booking); the register page `/assets` ("Anlageverzeichnis", navigation entry next to the journal, scope `ledger:read`) shows the year with the planned depreciation marked "geplant", the remaining value, totals and a link to the receipt; `/assets/:id` shows the plan per year.

Slice 2, server side (2026-12-02): `asset.post_depreciation({ year })` (scope `ledger:post`, risk `book`, inverse `journal.reverse`, with a preview): one entry per active asset with an amount in the plan for the year and no depreciation in force for it, dated 31 December, source `fixed_asset` with the asset as source id, debit the category `AT:ea.depreciation` (new `depreciationCategoryKey` in the asset rules; E 1a line 9130), credit `fixed_assets`, no tax code. It is allowed from 1 December of the year by the clock of the command (`depreciation_too_early`), refused for a closed year (`period_closed`) and, where the organization has no depreciation category, with `depreciation_account_missing` (it does not create the category; a template install does). "In force" is a posted entry of source `fixed_asset` for the asset that is no reversal and that no posted reversal points at. `asset.list` and `asset.get` keep the planned figures and add `posted` (entry and amount) per year, `totals.posted`. Reversing the cost entry of an asset is refused with `asset_has_depreciation` while a depreciation entry of it is in force: the check is in the database (migration 0036, in the trigger of 0035 that follows the entry), so `journal.reverse` and every receipt or bank path are covered. `fiscal_year.close` is refused with `depreciation_missing` (the message names the number of assets) while an active asset has a planned amount for the year and none posted; a year closed as imported is not checked. `overview.get` adds `profit.plannedDepreciation` (the plan of the year less the posted entries already dated up to the day, so between posting and 31 December the planned line still carries them), `profit.resultAfterPlanned` and, from 1 December, `todo.depreciationToPost` (assets whose depreciation of the year is not posted). Not yet: the screens for posting, the planned line in the profit report, the posting button on the overview, disposal.

Slice 2, screens (2026-12-02): the register shows per row the depreciation of the year as "gebucht" (linked to its entry) or "geplant", the planned and the posted total, and, with `ledger:post` and from 1 December of the year, the button "AfA {year} buchen": a dialog lists what a run would post (taken from the register: active assets with an amount and no entry in force; the server has no preview call for the web), posts after the confirmation and shows posted and already posted; before December a line says when it becomes possible. The detail marks every plan year the same way. The overview shows "Geplante AfA (noch nicht gebucht)" and the result after it while `plannedDepreciation` is above zero (between posting and 31 December it stays, see above), and the waiting item "AfA {year} buchen" to `/assets?year=…`. No screen of the web app offers `fiscal_year.close` or `journal.reverse` (agents and approvals only), so `depreciation_missing` and `asset_has_depreciation` have their German and English sentences in the error messages and no own screen.

Slice 3, server side (2026-12-02): `asset.dispose({ id, date, kind: 'sold' | 'scrapped', proceeds? })` (scope `ledger:post`, risk `book`, inverse `asset.undo_disposal`, with a preview) and `asset.undo_disposal({ id })`. `kind: 'withdrawn'` is refused with `disposal_kind_not_supported` until Q-56 is settled (a private withdrawal at the going value is not built; the database column accepts the value). Refused as well: `asset_not_found`, `asset_not_active`, `asset_already_disposed`, `disposal_proceeds_invalid` (proceeds on a scrapping), `disposal_before_in_service`, `period_closed`, `depreciation_after_disposal` (a depreciation entry of the asset dated after the disposal date stands: reverse it first) and `depreciation_missing` (an earlier open year of the asset is not depreciated yet, else it would be counted twice). Entries are dated on the disposal date, source `fixed_asset` with the asset as source id: the depreciation of the disposal year when none is in force for it (full yearly amount when used more than six months, otherwise half, capped at what is left: for an asset in service since an earlier year the disposal on or after 1 July is full; for an asset put into service in the same year the disposal on or after the day six months past the in-service date is full; pure `disposalYearDepreciation`, `[uncertain]`, Q-62 (a)), then the remaining value on the new expense category `AT:ea.asset_book_value_disposed` (E 1a line 9210) against `fixed_assets` (no entry when nothing is left). `proceeds` is recorded for the register only; the income is booked by an invoice or a bank movement on the new income category `AT:ea.asset_sale_proceeds` (line 9060, standard VAT). Both categories are in the Austrian template (`AssetRules.bookValueDisposedCategoryKey`, `saleProceedsCategoryKey`) and are created on first use, visible, in an organization whose chart predates them (the proceeds category on the first sale, so that it can be chosen); a later template install finds them. Migration 0037 adds `disposal_book_value` and the two entry ids to `fixed_asset`, relaxes the write-once guard of 0035 so that the disposal fields are set once from null on an active asset and cleared again (the undo), never changed in place, and refuses reversing an entry of a disposal with `asset_disposed` (the undo clears the disposal first, then reverses). The entry on the book value is not counted as depreciation in force. A disposed asset has no plan year after the disposal year (`assetPlan`: the disposal year carries the depreciation of the disposal and leaves nothing), `asset.post_depreciation`, `fiscal_year.close` and `unpostedDepreciation` skip it from the disposal year on, `asset.list` shows it up to the disposal year with `disposal` (date, kind, proceeds, book value, entry ids) and `asset.get` shows the disposal. `asset.undo_disposal` works while the disposal year is open. Not yet: the register as PDF and CSV, withdrawal (Q-56), assets taken over (slice 4).

Slice 3, screens (2026-12-02): on the detail of an active asset, with `ledger:post`, the action "Ausscheiden" opens a dialog (date, sold or scrapped, net proceeds for a sale only, the plain sentence that a withdrawal into private assets cannot be booked yet, the sentence that the sale income is booked by an invoice or a bank movement on "Erlöse aus Anlagenverkauf"). Before the confirmation it shows the depreciation of the disposal year and the book value that becomes the expense, computed in the browser from the plan and the half-year rule of `asset.classes` (the server has no preview call for the web; the server decides at booking) and marks the disposal-year rule as an assumption (Q-62); after it, the result with links to the entries. `depreciation_after_disposal` and `depreciation_missing` get a short what-to-do beside the error. A disposed asset shows a block (date, kind, proceeds, book value, links to the entries), a plan that ends in the disposal year and the action "Ausscheiden rückgängig machen" (confirmation, refusals shown); the register marks it in its disposal year ("verkauft am", "verschrottet am") with the book value at disposal and takes its totals from the server.

Slice 4, server side (2026-12-02): `asset.take_over` (scope `ledger:post`, risk `book`, inverse `asset.remove_taken_over`, with a preview) enters an asset of the old system with its remaining value on the carry-over date as filed: designation, class, supplier (a contact, or a name and address as text), acquisition date, date put into service, cost, useful life, remaining value, optionally the imported receipt, the remaining life in years (multiple of 0.5) and the key of a proposal. It posts one entry dated on the carry-over date, debit `fixed_assets`, credit `opening_balance`, no tax code, with source type `opening` and the asset as source id (not `fixed_asset`: that source counts as a depreciation entry in `depreciationInForce`, 0036); the asset follows that entry as any asset does. A remaining value of 0 posts nothing: the asset is active without an entry (fully depreciated, still used) and listed. Refused: `carry_over_date_missing`, `take_over_date_invalid` (acquisition or in-service date not before the carry-over date), `remaining_value_invalid` (above the cost), `unknown_asset_class`, `asset_life_too_short` (car 8 years), `remaining_life_missing`, `period_closed` (year of the carry-over date), `candidate_not_found`, `candidate_taken_over`, `candidate_dismissed`. The plan (`takenOverPlan`, pure): nothing before the carry-over year; the remaining life is, unless typed, the years MARIE's own plan of the original cost still has from the carry-over year on, counted in half years (the first and the last year of a plan that started after 30 June are half years); the remaining value is spread over those weights in cents, the last year takes the rest; a derived life that is empty with a value above 0 and no typed life is refused (`remaining_life_missing`). `asset.list` and `asset.get` show `carriedOver: { on, value, computedValue, remainingLifeYears, remainingLifeTyped }`, `computedValue` being the remaining value MARIE's own plan of the cost gives at the end of the year before the carry-over (shown beside the typed one, ADR-0027); a taken-over asset is in the register from the carry-over year on. Depreciation posting, the close check, the overview and the disposal use the same plan (`planOf`); the disposal takes its yearly amounts from the remaining plan (`takenOverYearlyAmounts`), its book value starts from the remaining value, and a disposal dated before the carry-over date is refused (`disposal_before_in_service`). `asset.remove_taken_over({ id })` reverses the opening entry (the database voids the asset along with it) or, with value 0, voids the asset; refused with `asset_has_depreciation` while a depreciation entry of it stands, `asset_disposed`, `asset_not_taken_over`, `asset_not_active`, `period_closed`. Migration 0038 adds `remaining_life_half_years` and `import_candidate_key` (write-once, one living asset per key) to `fixed_asset` (`carried_over_on`/`carried_over_value` exist since 0035; the value may not exceed the cost; an asset needs an entry unless it is taken over with value 0), `imported_asset` to `receipt_line` and the table `asset_candidate_dismissal`. The proposals: the position's `isAsset` flag was counted in the import plan (reason `position_asset`) but kept nowhere, so the plan now carries it on each receipt line (`PlannedReceiptLine.asset`), `receipt.import` takes an optional `isAsset` per line and stores it on the frozen receipt line (the smallest change; receipts of open years are not touched). `asset.take_over_candidates` (scope `ledger:read`) lists these positions of the receipts imported as booked (status `imported`: all runs, not only the newest, because a receipt of an earlier run stays) with the key `<source system>:<voucher id>:<position>`, description, net cost and currency of the receipt, date, supplier name, receipt id, the status (`open`, `taken_over` with the asset, `dismissed`) and the carry-over date; `asset.dismiss_candidate({ key })` and `asset.undo_dismiss_candidate` (scope `ledger:post`, risk `draft`, post nothing) record and take back a dismissal (a low-value asset expensed at once). Not yet: screens, the register as PDF and CSV; a receipt has no link to a contact, so a proposal carries the supplier name only (the person may pick a contact when taking over); a proposal in a foreign currency is listed with its currency but its net is not converted (take-over amounts are base currency); a taken-over asset cannot be edited after the entry (remove it and take it over again); the take-over is refused while the carry-over year is closed, there is no way to take over into an earlier year; no in-memory asset store (database tests only); proposals do not yet list asset positions of open imported years (out of scope, they stay as before).

Slice 4, screens (2026-12-02): the register `/assets`, with `ledger:post` and a carry-over date (read from `asset.take_over_candidates`), has the action "Anlage übernehmen": a form with designation, class (its proposed life, a car at least eight years), supplier name and address, acquisition date, date put into service, cost, useful life, the remaining value on the carry-over date "wie zuletzt erklärt" and an optional remaining life in whole or half years; it names the carry-over date and says in plain sentences that the remaining value is no expense, that nothing is depreciated before the carry-over date and that a fully depreciated asset still in use is taken over with 0. Dates on or after the carry-over date and a remaining value above the cost are refused in the browser; `take_over_date_invalid`, `remaining_value_invalid`, `remaining_life_missing` and `asset_life_too_short` of the server appear at their field, other refusals as a message in the dialog. Without a carry-over date there is no action, a line says that an import sets it. With the date, a section "Vorschläge aus dem Import" (only when proposals exist) lists open proposals (description, date, net, supplier, link to the receipt) with "Übernehmen" (the same form, filled from the proposal, sent with the receipt and the key) and "Verwerfen" (hint: a low-value asset expensed at once); dismissed ones are in a collapsed list with their undo, taken-over ones are marked and link to their asset. A register row of a taken-over asset carries the mark "übernommen". The detail shows the block "Übernommen": carry-over date, the remaining value as filed beside the one of MARIE's plan (only when they differ, with the neutral note that the filed one counts), the remaining life (entered or derived), the link to the opening entry and the note that the plan starts in the carry-over year; "Übernahme zurücknehmen" (with `ledger:post`, confirmation, refusals shown in the dialog) is offered for an active, not disposed taken-over asset. Not yet: a proposal in a foreign currency gets a warning and an empty cost field (no conversion); the supplier cannot be picked as a contact; the form does not check the class minimum for a half-year life; no e2e test of the form (the harness cannot make a completed import run, only the state without a carry-over date is covered).

Asset positions of open imported years (2026-12-02): they are not proposals; the receipt stays in review with `imported_asset` on the line and the review screen hints at it, so the person capitalises it like a new purchase or books it as a low-value asset (ADR-0027, section 4).

The register as PDF and CSV (2026-12-02, section 5): the query command `asset.register_export({ year, format: 'pdf' | 'csv', locale?: 'de' | 'en' })` (scope `ledger:read`, risk `read`) returns the file as base64 with its name, type and SHA-256, as `invoice.preview` does; nothing is stored and the web app calls the command and saves the bytes in the browser (no new HTTP route). The rows and totals come from the same function as `asset.list` (`registerOf`), for booked assets only: a draft or void asset is not part of the register file (the page still shows drafts, marked). Columns: designation, class, supplier name and address, acquisition and in-service date, cost, useful life, taken over (date and remaining value), value at the start of the year (what is left at year end plus the depreciation of the year, plus the book value that went out in the year of a disposal), depreciation of the year (posted or planned), disposal (date, kind, book value), remaining value at year end, and a totals row. CSV: UTF-8 with a byte order mark, semicolon, CRLF, decimal comma in German and dot in English without thousands separators, dates ISO, two decimals in the base currency, fields with `;`, a quote or a line break in quotes; `anlageverzeichnis-<year>.csv` or `asset-register-<year>.csv`. PDF: A4 landscape drawn with pdfkit and the invoice font through the generic table layout `renderTablePdf` of `@marie/einvoice` (header repeated on every page, rows never split, wrapped text, totals, notes, "page i / n"); title "Anlageverzeichnis <year>", organization name (new optional `name` of `OrganizationInfo`) and the date of creation by the clock of the command; the note "Planned depreciation is not posted yet" under the table and at the foot of every page while a planned amount is in the year. The ledger package builds the cells and the CSV and has no PDF library: the server passes the renderer (`registerAssetCommands(registry, countries, { registerPdf })`); without one the PDF is refused with `pdf_not_available`. The page `/assets` has the buttons "PDF" and "CSV" for the year shown (the language of the screen). Not yet: the file is not a PDF/A, the depreciation of a year before the first posted one is not listed per asset (only the year asked for), amounts are in the base currency only, the column set is fixed, and the layout was checked by eye on a sample only.

Asset choice only where it is useful (2026-12-16, web, plus two additions to `asset.classes`): the receipt review showed the block "Als Anlage aktivieren" on every line, although up to the limit an asset is in general deducted at once. Law, checked before the work: § 13 EStG (from 2023) lets depreciable assets up to 1 000 Euro per asset be deducted at once, a choice per asset (EStR Rz 3897); parts that form a unit count as one asset (Rz 3899); assets meant for rental are excluded (Rz 3895), so they are capitalised below the limit too; deductible input tax is not part of the cost (Rz 737, 740). Below the limit capitalising is the exception, but it stays reachable. Server: `AssetRules.neverAssetCategoryKeys` (template keys of expense categories whose receipts buy no asset; Austria: wages, depreciation, book value of disposed assets, travel, rent and leasing, interest, own social insurance, insurance, training, memberships, postage, utilities, bank fees, tax office charges; MARIE's own judgement, no source, not reviewed by a tax advisor; a help for screens, the booking refuses nothing because of it; the conformance check wants the prefix, presence in every chart template and not the low-value category) and, in the output of `asset.classes`, `neverAssetCategoryKeys` and `mayDeductInputVat` (from the VAT scheme of the tax profile valid on the date asked; null without a profile). Web: one pure function (`assetChoice.ts`) decides per line, in this order: (a) an asset that is on, or a position marked by the old system on an editable receipt, is shown; (b) a receipt that cannot be edited, or a credit note: hidden; (c) a category of `neverAssetCategoryKeys`: hidden; (d) no amount yet: hidden; (e) a foreign currency: shown, with no limit hint; (f) above the limit: shown, also on the low-value category (the server refuses it there with `capitalise_required`); (g) within the limit: hidden on the low-value category or with a private share, otherwise folded behind "Trotzdem als Anlage aktivieren?" (a native `details`, rendered in one tree so the switch keeps the keyboard focus when it is turned on inside the fold); (h) otherwise (net below, gross above, deduction not known): shown. The limit hint compares the cost: with a tax code chosen and the scheme known, the net where the input tax is deductible (scheme and code), otherwise the gross; for reverse charge and intra-Community acquisition the tax owed by the recipient (net times the rate of the code) counts as cost where it is not deducted, for the comparison only and never displayed. Without a code the range from net to gross as before. Known limits: the parts of one unit and the rental case are explained, not detected (a line within the limit that is part of a larger whole stays behind the fold); the list of never-asset categories is a judgement and an own category is never in it; a category chosen by the person that is not a template category (no `templateKey`) is treated like any other; the cost basis ignores a private share and a foreign-currency tax; whether input tax may be deducted is read from the tax profile of today, not of the receipt's date (the rules are unknown before 2026), so after a change between small business and standard VAT the hint of an older receipt can be wrong, the booking is not; the fold opens by click and keyboard (Enter, Space), but the jsdom tests cannot press Enter on a summary, so that is covered in the e2e test only; not seen on a phone, in dark mode or in English by the owner.

Low-value limit with a private share (2026-12-16): `capitalise_required` compared the business part of a line on the low-value category with the limit; EStR Rz 3894 says the private use of an asset does not reduce the cost the limit is compared with. The posting result now names the `cost` of each line before the private share (net, plus the tax where it is not deductible) and the check uses it. A line that is private as a whole is not checked. Above the limit such a line can be booked neither on the low-value category nor as an asset until the private use of an asset is built (Q-56). Assumed: the input tax of the private part is not added to the cost.

As built (2026-12-23, the asset register of the old system; migration 0114): the export fetch gets the lists `Asset` and `AssetPos` of sevdesk (docs/spikes/0035, "More lists of the old system"). The plan attaches to a receipt line of a closed year that the old system marked as an asset, when exactly one `Asset` row points to its voucher position, the details `oldSystem`: designation, asset number, acquisition date, cost, useful life in whole years (0: written off at once), sale date, and the remaining value on the cut-over date, which is the `residualValue` of the latest `AssetPos` row of a month before the month of the cut-over date, the cost when no such row exists, never below 0 and never above the cost (`packages/import-sevdesk/src/asset-details.ts`). Positions with no or several rows get none and are counted (`asset_details_missing`, `asset_details_ambiguous`, only when the export has the list). The details are stored beside the proposals in the table `asset_candidate_detail`, by the key of the proposal, through `import.set_asset_details` (scope `import:write`; the audit log holds keys and counts; `import.asset_details_pending` says before which keys would change). The import run stores them, and the catch-up of the import step (`import_draft.archive_invoices`, button "Anlagenangaben nachholen") for receipts of an earlier run. A later export replaces stored details while no asset was taken over with the key. `asset.take_over_candidates` returns them as `oldSystem`, and the form "Anlage übernehmen" starts with them and says that they come from the old system and are to be compared with the last tax return; the acquisition date also fills the date put into service; a noted sale gives a warning. Nothing is booked from the details and the frozen receipt lines are unchanged. Limits: never run with a real export; the old system's remaining value is a proposal and need not be the one filed (the form asks for that one); an asset of an open imported year gets no details; a receipt in a foreign currency gets no cost and no remaining value; the old system's own class or account of the asset is not used, the class stays the person's choice; a useful life that is not a whole number of years is dropped; the dialog and the card of the import step were not seen in a browser; the sentences were not read by the owner.

As built (2026-12-26, an asset that went back to the supplier; migration 0126, the list of kinds only): `asset.dispose` takes the kind `returned`. The
purchase is undone, so the year of the return has no depreciation, and all that is left goes to `asset_book_value_disposed`. The refund is booked by
the person as a negative expense on the same category with the tax code of the purchase (a credit note, or the bank movement without a document,
ADR-0020 "As built (2026-12-26)"), which takes the input tax back. Bought and returned in one year nets to nothing; depreciation of earlier years
becomes profit in the year of the return `[uncertain]`, Q-85. `proceeds` is the net refund, for the register only. The date may lie before the date
put into service, not before the acquisition (`disposal_before_acquisition`). A depreciation already posted for the year is refused as for a sale
(`depreciation_after_disposal`) when it is dated after the return. Limits: a return dated 31 December after the depreciation of that day was posted keeps it,
while the plan shows none for the year; nothing checks that the refund was booked, or that it equals the cost; a part of a line cannot go back
(one line is one asset); a price reduction for an asset that is kept (EStR 2000 Rz 2190 f.: it lowers the acquisition cost) is not built.
