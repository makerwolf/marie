# Spike 0014: computing the VAT pre-return (UVA, U 30) from the ledger

Status: built, 2026-11-26. Everything here is unreviewed by a tax advisor.

## What was built

- `@marie/ledger`
  - `LedgerRepository.listTaxLines({ from, to })`: the tax lines of **posted**
    entries whose `tax_point_date` lies in the period (inclusive), plus lines
    stored without a tax point whose entry date does (they become a problem).
    PostgreSQL and in-memory implementations; no migration.
  - `report-lines.ts`: the pure function `aggregateReportLines`. It maps each
    tax line to form lines with the country module's `TaxCode.reportLines` and
    keeps every contribution (drill-down).
  - `vat-return.ts`: commands `vat_return.compute` and `vat_return.export`,
    registered in `packages/server/src/commands.ts`. Scope `ledger:read`, risk
    `read` (the figures are a view of the ledger; a new scope would have changed
    the scope list of the dev server and every consent screen for no gain; if a
    separate `reports:read` is wanted later it is one line per command).
- `@marie/country-api`: `FormVersion.purpose` (`periodic_vat_return`, so the core
  finds the form without knowing its key), `ReturnPeriod` and
  `returnPeriodDates`, and on `forms`: `finalize(...)` and `exportFile(...)`,
  with `FormError` (`unknown_form`, `period_not_supported`, `invalid_parameters`,
  `checks_failed`). Nothing in it names a country.
- `@marie/country-at`: `uva/form.ts` implements both for `AT:U30` on top of
  `u30.ts`, `checks.ts` and `xml.ts`.
- Tests: `packages/ledger/src/report-lines.test.ts` (toy module),
  `packages/country-at/src/uva/form.test.ts`, `packages/db/src/vat-return.db.test.ts`
  (real module on PostgreSQL, XSD validation) and one end-to-end assertion in
  `packages/server/src/server.db.test.ts`.

## Mapping rules

Per tax line of a posted entry, with the tax code resolved by key:

| Line on | Contributes to |
|---|---|
| income account | the code's `output` lines |
| expense account | the code's `input` lines, only if the input tax was deducted |
| expense, reverse-charge or intra-community code | additionally the code's `output` lines, deducted or not |

`amount: 'base'` adds the stored base, `'tax'` the stored tax. A reversal entry
has the tax fields negated and the tax point date of the original, so it nets
out in the original period even when dated later. Zero contributions are not
listed. A line that nets to zero still appears with amount 0 and its journal
lines, so a reversal is visible; the export leaves such lines out.

Placement is by **tax point date**, never by entry date. For Austria that is the
payment date for ordinary sales and purchases and the end of the supply month
for reverse charge (REQUIREMENTS_AT 3.3).

Form rules applied by the Austrian module (`finalizeU30`), in addition to the
sums:

- Line 000 is always present, also at 0.
- A negative base on a rate line (022, 124, 029, 006, 037, 052, 007) is reported
  as zero, leaves line 000, and its tax (base x rate) is added to line 090
  (REQUIREMENTS_AT 4.3, U 30a). A warning says so.
- A negative line 060 becomes a correction in line 067 (as `deriveU30Lines`), as a positive amount
  since 2026-12-18 (spike 0004, section 6, "Signs").
- The BMF checks of `checks.ts` run and come back as problems of severity
  `error`; the tax number check is skipped (no number yet) and the rule that
  bars lines 124/125 before 07/2026 only fires when those lines are non-zero.
- An amount on a line the table does not know is an error (`unknown_line`).

### Worked example (July 2026, standard scheme, cash basis, all paid in July)

| Booking | Tax point | Lines |
|---|---|---|
| income 1 000,00 at 20 % (tax 200,00) | 07-03 | 000 += 1 000, 022 += 1 000 |
| income 100,00 at 4,9 %, supply 07-01 (tax 4,90) | 07-03 | 000 += 100, 124 += 100 |
| expense 300,00 at 20 % (tax 60,00) | 07-08 | 060 += 60 |
| reverse-charge service 100,00, supplied 07-15 (tax 20,00 computed) | 07-31 | 057 += 20, 066 += 20 |
| expense 50,00, input tax 10,00 not deductible | 07-09 | none |
| service 500,00 to an EU business (outside scope) | 07-11 | none |
| reverse-charge service 200,00, supplied in June, paid 07-05 | 06-30 | June: 057 += 40, 066 += 40 |

Result for 2026-07: 000 = 1 100,00; 022 = 1 000,00; 124 = 100,00; 057 = 20,00;
060 = 60,00; 066 = 20,00. Estimate: tax owed 200 + 4,90 + 20 = 224,90; input tax
60 + 20 = 80; payable 144,90. June gets 000 = 0, 057 = 40, 066 = 40, payable 0,
and no file. Reversing the 300,00 expense (reversal dated 08-03) takes line 060
to 0 and the estimate to 204,90 for July.

## How deductibility is determined

The design asked for "scheme of the profile on the entry date may deduct, and the
code is input-deductible". That rule is what the posting policy applied when it
booked, but re-deriving it is not fully reliable: the code is looked up by key
(a later change of the code table would change the answer), and a reversal can
be dated under another profile than the original. What the posting stored is
better evidence and needs no migration: a deductible expense line carries the
net on the category account (`amount == base`), a non-deductible one net plus
tax (`amount == base + tax`) (`posting.ts`). So:

1. If the tax is not zero and the amount fits one of the two postings, that tells.
2. The rule (scheme of the entry date and `inputDeductible`) is computed as well.
   If it disagrees with the stored evidence, the stored evidence is followed
   and a problem `deductibility_mismatch` (error) is raised.
3. If the tax is not zero but the amount fits neither (a hand-made entry), the
   rule is used and `deductibility_unclear` (error) is raised; with no tax
   profile for the date the line is treated as not deductible.
4. With tax zero nothing is at stake for the tax lines; the rule is used.

Remaining weakness: an entry made by `journal.draft.create` with tax fields that
mimic one posting is trusted. Storing an explicit "input tax deducted" flag on
the line would remove the inference; it needs a migration and was left out.

## Tax code resolution

Codes are looked up by key through `tax.codes(date)` on the line's tax point
date, then its entry date, then the first and last day of the period. If none
offers the key (a 4.9 % code paid in June for a July supply: the code starts
2026-07-01 and the tax point is the payment date), the module's knowledge range
is tried and a warning `tax_code_resolved_off_date` is raised. A key no date
offers is an error `unknown_tax_code`; the line is listed as a problem and left
out of the figures, and the export refuses while any error exists. Dates the
module refuses (outside its knowledge range) count as "not offered".

## What the estimate is and is not

`summary` carries `output_tax`, `input_tax` and `payable` (line 095), all flagged
`estimate: true`. FinanzOnline computes line 095 and the XML does not carry it.
The module uses `estimatePayable`: tax of rate lines (base x rate, rounded half
away from zero) plus the tax lines, minus input tax (060, 061, 083, 065, 066, 082,
087, 089, 064) less line 062. The formula, the rounding and the sign of 062 are
inferred, not stated by the BMF (spike 0004). Lines 090 and 067 count with
their sign towards the amount payable (since 2026-12-18). With a correction in
063 the effect on 095 is not verified, so there is no estimate and a warning
`estimate_unavailable` says why. It is a pre-check for the user, not a figure to
pay or file.

## Limits

- Only the XSD "ab 07/2026" exists: periods before 2026-07 get figures and
  problems, but the export refuses with `period_not_supported`. Periods outside
  the module's knowledge (2026 only) are refused with `outside_knowledge`.
- The export also applies the BMF rule "ZRBIS must be before the current month"
  literally (inferred), so a quarter that contains the current month is refused
  with `checks_failed`.
- Nothing is stored: no `filing`, no period lock, no submission. A reversal or a
  new booking with a past tax point changes an already filed period silently.
- Only what the existing tax codes list reaches the form: no lines 001, 021, 011 to
  020 other than 016, 056, 048, 044, 032, import VAT, vehicle supplies, VST.
  Lines 070/072 (intra-community acquisitions) are fed, but the tax point of
  those acquisitions is still assumed to be the payment date (spike 0012).
- Credit notes on acquisitions (negative base on 070/072) produce a BMF check
  error, there is no rule for them.
- The organization has no tax number field; `vat_return.export` takes it as input.
- The period kind is compared with `vat_filing_frequency` only as a warning
  (`period_kind_differs_from_profile`); a profile change inside the period is not
  reported.
- "Is filing mandatory" and due dates are not computed (REQUIREMENTS_AT 4.2).
- The dev container `marie-postgres-dev` did not exist on the machine of this
  session; `pnpm db:up` created a fresh one (nothing else was touched).

## Open points

- Whether stored returns should freeze the figures (and which journal state they
  reference) before a `filing` table exists.
- A deductibility flag on the journal line (needs a migration).
- Line 095 when corrections are present; whether 063/067/090 add or subtract.
- Whether a reversal dated after the filing should land in the original period
  (as now) or in the period of the reversal entry date once periods can be locked.
- A `reports:read` scope, if reports should be grantable separately from the ledger.

## Questions for the tax advisor

1. Is placing every purchase on the tax point date correct for input tax under
   the cash basis (`§ 12 UStG`, payment required), including reverse-charge input
   tax in the same period as the tax owed?
2. Negative base on a rate line: is "zero in the rate line, base out of 000, tax in
   090" right, or does 000 keep the negative base? (The BMF check formula needs
   the first.)
3. Credit notes and reversals of earlier periods: correct in the original period
   or by line 090/067 in the current one?
4. Line 095: formula, rounding, and the sign of 062, 063, 067, 090.
5. Intra-community acquisitions: tax point and the lines for credit notes.
6. Is the 4,9 % rate bound to the supply date (the 06/07 edge case above) as
   spike 0012 assumes?

## Checked by the main session

On 2026-11-26: `pnpm check` (710 tests) and `pnpm test:db` (160 tests,
including the XSD validation of two exports) repeated, both green. The
aggregation function and the worked example were read and agree with the
form lines recorded on the tax codes. No new tax rule was checked at source in
this slice; the rules used come from spike 0004 and REQUIREMENTS_AT.

## Update 2026-11-29: negative bases of acquisitions and reverse charge

- A negative acquisition base in a period is reported "analog" to a domestic
  one (BMF note "Entgeltsänderungen in der Umsatzsteuervoranmeldung"): the
  rate line is 0, line 070 stays the sum of the rate lines, the tax goes to
  line 090, a negative line 065 to 067; warnings `negative_acquisition_base`
  and `negative_acquisition_input_tax` ask to confirm it (Q-09).
- A negative line 057 or 066 has no documented rule: error problem
  `negative_reverse_charge` (Q-19). Before, it ended in an XSD range error.
