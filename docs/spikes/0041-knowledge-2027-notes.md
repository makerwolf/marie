# Spike notes 0041: the Austrian module answers for 2027

Built 2026-12-06. Not reviewed by a tax advisor.

## What was read

RIS in the version of 2027-01-01 (`FassungVom=2027-01-01`), read on
2026-12-05 by a research agent through a summarising fetch tool, not as raw
text; RIS's own version lists on those pages were inconsistent. The main
session re-read § 10 UStG (4.9 % in the 2027 version, no end date) and the
BMF form paths itself.

| Point | 2026 | 2027 | Source | Certain? |
|---|---|---|---|---|
| Rates 20 / 13 / 10 / 19 % | | unchanged | § 10 UStG | yes |
| 4.9 % (Anlage 3) | from 2026-07-01 | continues, no end date | BGBl I 37/2026; § 10 Abs 1a | yes |
| Tax point (§ 19), cash basis (§ 17) | | unchanged | §§ 17, 19 UStG | yes (§ 17 Abs 2 Z 2 not read word by word) |
| Small business | 55 000 EUR, 10 % | unchanged | § 6 Abs 1 Z 27 UStG | yes |
| Invoice contents, small invoice | 400 EUR | unchanged, no e-invoice duty | § 11 UStG | yes |
| UVA due date, quarter limit | 15th of 2nd month; 100 000 EUR | unchanged | § 21 UStG | yes |
| Low-value assets, half year, car life, degressive | 1 000 EUR, 6 months, 8 years, 30 % | unchanged | §§ 7, 8, 13 EStG | yes |
| Retention, cash register, § 108 BAO | 7 years; 15 000 / 7 500 EUR | unchanged | §§ 108, 131b, 132 BAO | yes |
| Workplace allowance § 4 Abs 4 Z 8 EStG | exists | replaced by furniture up to 300 EUR | BGBl I 62/2026 | yes (the module has no such category) |
| U 30 2027 (PDF) | version 13.03.2026 | not published on 2026-12-05 | formulare.bmf.gv.at, path `pdfs/2027/U30.pdf` serves HTML | yes |
| UVA XSD | "ab 07/2026" | no newer version; open-ended | BMF, page for software makers | yes |
| E 1a 2026 / 2027 (PDF) | not published | not published; XML structure 2026 out since 2026-11-04 | BMF | yes |

Not settled: the Abgabenänderungsgesetz 2026 (723 d.B., plenary set for
2026-12-09, no BGBl yet; the draft touches IOSS, export by tourists and the
income tax brackets, nothing the module holds); which sentence of § 21
Abs 11 UStG ends on 2027-01-01 (refund of foreign input tax, not in the
module); § 7 ARG (public holidays) and § 189 UGB were not re-read; UStR and
EStR were not opened.

## Decisions (owner, 2026-12-05)

- Knowledge until 2027-12-31. One constant, `KNOWLEDGE_UNTIL` in
  `packages/country-at/src/knowledge.ts`, ends the module and the rules for
  issuing invoices; `invoicing.ts` keeps its own start 2026-01-01.
- Forms that are not published are `assumed` (ADR-0017 point 4): U 30 2027
  from 2026, E 1a 2027 from 2025. The XML that is filed follows the XSD
  "ab 07/2026", which is open-ended; blocking the computation until the PDF
  appears could block the January return (the 2026 PDF came out on
  13.03.2026, the January return is due 2027-03-15).
- An assumed U 30 is shown on the VAT period page and in the approval cards
  of `vat_return.mark_submitted` and `vat_return.record_external`
  (`formStatus`, `assumedFrom` in the output).
- `uva/u30.ts` refuses periods after the last month of the knowledge range.
- Early warning: the test "EARLY WARNING" in
  `packages/country-at/src/knowledge.test.ts` fails on the real clock from
  1 October of the year of `KNOWLEDGE_UNTIL`; the overview page warns from
  1 November of that year (`overview.get` returns `knowledge.until` and
  `knowledge.endingSoon`, the date from the module).

## As built, known limits

- Tax codes still declare their U 30 lines for version 2026; `withKnownLines`
  copies them to 2027. The line source of a 2027 line still cites the U 30
  PDF 2026.
- A stored filing (`vat_return.get`, `vat_return.list`) does not carry the
  form status; the notice comes from the computation and the preview.
- `fallbackDates` in `packages/ledger/src/vat-return-figures.ts` uses the
  knowledge end, so a tax code found only through that fallback carries the
  2027 lines only (only codes that ended; nothing exercises it).
- The e2e specs take the year from the real clock (`YEAR = new
  Date().getFullYear()`); they were not run with a clock in 2027. The unit
  and database suites were run once with `Date` faked to 2027-01-15 before
  the module change (one timing test of `packages/isolate` failed for the
  fake only).
- Due dates and the 2027 holidays come from the existing calculation; the
  weekdays were checked by hand, not against an outside calendar.
- An expected supply date of an advance invoice after 2027-12-31 is still
  refused without an explanation in the editor.
