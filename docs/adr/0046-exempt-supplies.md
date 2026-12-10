# ADR-0046: Tax codes for exempt supplies of § 6 Abs 1 UStG

- Status: Accepted (2026-12-10), built
- Decided by: main session (2026-12-10), on the owner's rule that MARIE is
  built for all self-employed people; built by an agent on branch
  `feat/exempt-supplies`
- Date: 2026-12-10

Builds on [ADR-0045](0045-income-receipts.md) ("Open" point 2: the missing
code for exempt supplies without input tax deduction) and on the tax codes of
the Austrian module (`packages/country-at/src/index.ts`).

## Context

The Austrian module had one exempt output code: the small-business code
(`AT:vat.exempt.small_business`, § 6 Abs 1 Z 27 UStG). Any other exempt
supply (rent of business premises, a loan, an export, the work of a private tutor) had
no code, so a person chose a rate or a code of another case. The U 30 has
lines for these supplies: 011, 012, 015, 019 and 020.

## Decision

### 1. Six codes

All direction `output`, category `exempt`, rate 0, valid from the start of
the module's knowledge. The base goes to line 000 and to the line below.

| Key | Label (de) | Provision | U 30 |
|---|---|---|---|
| `AT:vat.exempt.export` | Steuerfrei – Ausfuhrlieferung | § 6 Abs 1 Z 1 iVm § 7 | 000, 011 |
| `AT:vat.exempt.export_processing` | Steuerfrei – Lohnveredelung an Ausfuhrgegenständen | § 6 Abs 1 Z 1 iVm § 8 | 000, 012 |
| `AT:vat.exempt.international` | Steuerfrei – § 6 Abs 1 Z 2 bis 6 (z. B. grenzüberschreitende Beförderung) | § 6 Abs 1 Z 2 bis 6 | 000, 015 |
| `AT:vat.exempt.real_estate_supply` | Steuerfrei – Grundstückslieferung | § 6 Abs 1 Z 9 lit a | 000, 019 |
| `AT:vat.exempt.no_deduction_counted` | Steuerfrei ohne Vorsteuerabzug – zählt zur Kleinunternehmergrenze (z. B. Vermietung von Geschäftsräumen, Kreditgewährung) | § 6 Abs 1 Z 7, Z 8 lit a bis c und e bis i, Z 9 lit c, Z 16 | 000, 020 |
| `AT:vat.exempt.no_deduction_not_counted` | Steuerfrei ohne Vorsteuerabzug – zählt nicht zur Kleinunternehmergrenze (z. B. Privatlehrer, Versicherungsvertreter) | § 6 Abs 1 Z 8 lit d und j, Z 9 lit b und d, Z 10 bis 15, Z 17 bis 26, Z 28 | 000, 020 |

English labels exist for all six. A new optional field of `TaxCode`,
`countsForSmallBusinessLimit` (country-api), is set on them (true for the
first five, false for the last: the list § 6 Abs 1 Z 27 leaves out of the
limit). The small-business monitor `AT:small_business_turnover` is computed
nowhere yet, so nothing reads the field. Turnover from auxiliary
transactions (Hilfsgeschäfte), which Z 27 also leaves out, is not modelled.

A second optional field, `noInputDeduction`, is set on the three codes
without input tax deduction (`real_estate_supply` and the two
`no_deduction_*`). `tax_code.list` returns it; the screens use it for the
hint of section 4. It was added because a screen must not hold tax
knowledge and had no other way to tell these codes apart.

A person chooses the code. No tax suggestion (`resolveTax`,
`invoice.tax_suggestion`) resolves to one of them (tested). The module does
not check that an exemption fits the activity.

### 2. Invoices and estimates

The three codes without input tax deduction may be used on an invoice or an
estimate. They have EN 16931 category `E` and the invoice note
`AT:invoice_note.exemption` (§ 11 Abs 1 Z 3 lit e UStG asks for a note that
an exemption applies): "Für diese Leistung gilt eine Steuerbefreiung nach
§ 6 Abs. 1 UStG." / "A tax exemption under § 6 (1) of the Austrian VAT Act
applies to this supply." The note is also the e-invoice's exemption reason
(the same way the small-business code does it: the snapshot takes the text of
the note named by the code's `invoiceNoteKey`). The wording is MARIE's
proposal and is marked `wordingNeedsReview`.

The three codes with deduction (export, export processing, international)
have `forInvoices: false` for now: an export invoice needs proof of export
and its own e-invoice category (a limit to name, not built).

### 3. Booking

Booking needs no new rule: an exempt code posts no tax (the posting policy
refuses a tax amount other than 0 for category `exempt`). Tested on
PostgreSQL with `booking.record_income` for all six codes and
`vat_return.compute`: the base is in line 000 and in the code's line, tax
and payable are 0. The paths of an income receipt and `bank_transaction.book`
go through the same policy.

**Line 020 and the number of the provision (built 2026-12-10).** The U 30 requires the number of the § 6 Abs 1 provision
(field `VST`) together with line 020 (rule "KZ020 nur zusammen mit VST"). Country-neutral: a form module may declare extra
parameters (`forms.parameters(formKey, formVersion)`, `FormParameter`: key, labels and hints by locale, and
`neededWhenLine`); the U 30 declares `exemptSection`, needed when line 020 is not zero. `vat_return.compute`, `prepare` and
`export` take an optional `parameters` record of strings, refuse a key the form does not declare (`invalid_parameters`; the
tax number stays its own input), and pass the values to `finalize` and `exportFile`; the module validates the value (1 to 4
characters, the first a digit). `vat_return.compute` lists the declarations with `needed` (whether these figures need the
parameter) and the values it used. `prepare` stores the parameters in the `diagnostics` JSON of the filing (no migration);
`vat_return.get` and `list` return them as `parameters`. A stored filing is exported and re-checked (`mark_submitted`) with
its own values, a later `compute` of a period with a prepared or submitted filing and `vat_return.periods` use them when none
are given, and a `prepare` without parameters keeps those of the prepared filing it replaces. After a correction was
started the new `prepare` takes the value the caller gives (the web page prefills it from the newest stored return that has
one). `export` with a `filingId` takes no `parameters`. The VAT page shows the field (label and hint from the declaration)
when line 020 is not zero.

Under the small-business scheme the codes are not refused: they post and
report in 000 and their own line (019 or 020), not in 016. Nothing checks the
code against the scheme (precedence of Z 7 to 26 over Z 27 is not decided,
see "Limits").

### 4. Input tax

MARIE does not exclude or apportion input tax for exempt supplies (§ 12
Abs 3 to 5 UStG). Where a person chooses a tax code for income, a hint shows
when a code with `noInputDeduction` is chosen: "Für Ausgaben, die zu
steuerfreien Umsätzen ohne Vorsteuerabzug gehören, steht kein Vorsteuerabzug
zu. Wählen Sie dort „Vorsteuer nicht abziehbar“; gemischte Ausgaben teilt
MARIE nicht auf." The amount block of the receipt review (income receipts)
and the bank booking "Ohne Beleg buchen" share one component, so both show
it. The invoice editor does not (not built).

### 5. Import

The six codes are not offered as targets of the invoice mapping of the
sevdesk import (`openYearCountryOf` leaves out the exempt output codes): an
imported invoice would need the exemption note and a check of the code
against the activity, which the import does not do.

## Sources

Read by the main session at RIS on 2026-12-10 (version in force since
2025-12-24): § 6 Abs 1 and 2, § 11 Abs 1 Z 3 lit e, § 12 Abs 3 to 5 UStG
<https://www.ris.bka.gv.at/NormDokument.wxe?Abfrage=Bundesnormen&Gesetzesnummer=10004873&Paragraf=6>.
The U 30 line texts come from the U 30-PDF-2026 (items 4.5 to 4.12) already
used by the module. The UStR were not read. Nothing here was reviewed by a
tax advisor (Q-74).

## Limits

- No apportionment or exclusion of input tax (§ 12 Abs 3 to 5): MARIE only
  hints, and a person chooses "Vorsteuer nicht abziehbar".
- Intra-community delivery (Art. 6 BMR, recapitulative statement) is not
  built.
- The option to tax (§ 6 Abs 2) is just the rate code and is not checked.
- Exemptions are not validated against the activity.
- The export codes are not offered on invoices.
- Precedence between an exemption of Z 7 to 26 and the small-business
  exemption Z 27 is not decided; a small business uses its own code today.
- The small-business monitor is not computed; `countsForSmallBusinessLimit`
  is data only.
- The U 30 takes ONE `VST` per return: the XSD (`BMF_ERKLAERUNGS_UEBERMITTLUNG_U30_07_2026.xsd`) has one optional element
  `VST` (type `vst`, 1 to 4 characters, the first a digit, the others digits, letters or a comma) in `STEUERFREI`. A business with
  exempt supplies of two provisions in one period cannot state both; whether FinanzOnline accepts a list such as "16,17" is not
  documented in the files read and not tried. The web field has no check of the number against the provisions of § 6 Abs 1.
- The prefill of the web field reads the newest 200 stored returns; a return stored before 2026-12-10 has no parameters.
- A sevdesk invoice cannot be mapped to these codes (section 5).
- Not tried with a real export or a real invoice; the PDF and the note were
  not looked at by eye.
