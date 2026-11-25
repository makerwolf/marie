# Spike 0006: seed of the receipt benchmark (notes)

Branch `spike/bench-seed`, package `packages/bench` (`@marie/bench`). Seed of
"MARIE-Bench" from [AI.md](../AI.md) section 6 and
[ADR-0014](../adr/0014-receipt-benchmark.md). Nothing is committed yet.

## Honesty point: what the data is and is not

AI.md 6.3 wants dummy receipts **derived from the owner's real receipts**.
This seed is not that. No real receipt, no file under `private/` and nothing
under `bench-private/` was opened or read. The fixtures are generic layouts
that were written from scratch (plain invoice, two rates, EU subscription with
reverse charge, narrow till receipt, long invoice, credit note, German
invoice), with invented identities. They are digital PDFs only: no scans, no
photos. They show that the harness works; they say little about how a
pipeline copes with real documents. Real company names cannot be excluded
with certainty (names are made up from silly word parts), which is why every
page carries a visible "synthetic test document" stamp and all domains are
`example.com`.

## What exists

| File | Content |
|---|---|
| `src/schema.ts` | zod schema of the ground truth (`ReceiptSchema`) and of an extractor result (`PredictionSchema`) |
| `src/normalise.ts` | canonical form per field; text parsers for amounts and dates (used by the baseline) |
| `src/metrics.ts` | per-field scoring, weighted accuracy, document accuracy, ANLS, ECE, automation rate |
| `src/dataset.ts` | manifest schema and loader |
| `src/extractor.ts`, `src/run.ts` | `Extractor` interface, privacy guard, runner, result structure |
| `src/extractors/` | `oracle`, `pdf-text-baseline`, registry |
| `src/report.ts`, `src/cli.ts` | text table, Markdown report, CLI |
| `src/synthetic/` | PRNG, identities, arithmetic, families, PDF rendering, generator |
| `fixtures/synthetic/` | 20 generated documents, truth files, `manifest.json` |

Commands (from the repository root):

```
pnpm --filter @marie/bench bench -- --dataset packages/bench/fixtures/synthetic --extractor oracle
pnpm --filter @marie/bench bench -- --dataset packages/bench/fixtures/synthetic --extractor pdf-text-baseline --split heldout
pnpm --filter @marie/bench generate        # rebuild the fixtures
```

Needs `tsc -b` first (scripts run from `dist/`). Relative paths resolve against
the directory pnpm was started in (`INIT_CWD`). Default output is
`packages/bench/results/<dataset>-<extractor>-<split>.json` plus a `.md`
report next to it; `/packages/bench/results/` is in `.gitignore`. Configuration
errors (unknown extractor, missing data set, bad arguments) exit with 1.

## Schema decisions

- Amounts are integers in minor units, rates in basis points, dates ISO
  `YYYY-MM-DD`, all keys mandatory in a truth file, `null` = not on the
  document.
- Never null: `supplierName`, `issueDate`, `currency`, `gross`,
  `taxBreakdown` (may be an empty list), `documentKind`.
- `serviceDate` is a `{from, to}` period; a single day has `from === to`.
- "Booking-relevant line split" is interpreted as the printed lines as
  `{description, amount, rateBp, basis: 'net' | 'gross'}` (till receipts print
  gross prices). This is a guess to be settled with the labelling process.
- A prediction has `fields.<name> = { value, confidence? }`. An absent field
  means "no statement", `value: null` means "not on the document".

## Metric definitions (AI.md 6.5) and edge cases

Normalisation (`canonical()`), applied to truth and prediction alike:

| Field | Normalisation |
|---|---|
| supplier name | NFKC, lower case, whitespace collapsed |
| supplier address | as name, plus commas, semicolons and line breaks count as spaces |
| VAT ID, IBAN | NFKC, no whitespace, no `.` or `-`, upper case |
| document number, payment reference | NFKC, no whitespace, upper case (hyphens stay) |
| currency | trimmed, upper case |
| dates, amounts, document kind | exact (already typed as ISO date / integer / enum) |
| service period | `from/to` |
| tax breakdown | set of `(rateBp, base, tax)`, order irrelevant, compared as a whole |
| lines | multiset of `(rateBp, amount, basis)`; description ignored |

Outcome of one (document, field) pair, T = truth, P = prediction:

| T | P | Outcome |
|---|---|---|
| null | null or absent | correct |
| null | a value | wrong (invented value) |
| value | null or absent | missing (counts as incorrect) |
| value | equal after normalisation | correct |
| value | different | wrong |

Every pair counts in the denominator, so a rarely present field rewards silence.
For that reason each field is also reported as accuracy over the documents
where it is present (`acc. if present`).

- **Weighted field accuracy**: sum of weight times per-field accuracy over sum
  of weights. Weights (`FIELD_WEIGHTS`, total 29): supplier name 3, issue date
  3, gross 3, tax breakdown 3, VAT ID 2, document number 2, currency 2, net 2,
  tax 2, and 1 each for address, service date, due date, IBAN, payment
  reference, document kind, lines. The weights are a first guess, not
  evidence.
- **Document accuracy**: share of documents where `supplierName`, `issueDate`,
  `gross` and `taxBreakdown` are all correct. "Supplier" is the name only.
- **Tax breakdown accuracy**: share of documents whose set of tuples matches
  exactly (one wrong tuple fails the document). No partial credit.
- **ANLS** (supplier name and address): `NL = levenshtein / max length` on the
  normalised strings (code points); score `1 - NL` if `NL < 0.5`, else 0.
  Both empty: 1. Truth null and no value: 1; truth null with a value, or a
  value with no prediction: 0. Mean over documents.
- **ECE**: 10 equal-width bins on [0, 1], the last includes 1.0; `sum
  n_bin/N * |accuracy_bin - mean confidence_bin|` over (document, field) pairs
  that have a confidence. Pairs without confidence (absent fields, or values
  without confidence) are left out. Reported over all fields together, not per
  field.
- **Automation rate at fixed precision** (default target 0.995, parameter
  `targetPrecision`, CLI `--target-precision`): among the distinct stated
  confidences, the lowest threshold `t` for which the pairs with
  `confidence >= t` reach the target precision; reported share =
  accepted / all pairs. Pairs without a confidence are in the denominator and
  are never accepted. Precision is not monotone in `t`; the lowest qualifying
  `t` (largest accepted set) wins. Equal confidences are accepted together. If
  no threshold qualifies the share is 0 and the threshold null. A document
  version uses the minimum confidence of its four booking-critical fields as
  the document confidence. Thresholds are global, not per field (AI.md 3.3
  wants per-field thresholds).
- Empty groups give `null`, not 0.

## Privacy guard and result file

- `runBenchmark` calls `assertPrivacyAllowed(extractor.location, dataset.privacy)`
  before reading any document. Cloud (or any location other than `local`) on a
  data set whose privacy is not `synthetic` throws `PrivacyViolationError`.
  There is no flag to override it. Covered by tests (the extractor is never
  called).
- For `privacy: 'private'` the result file has no `truth` and no `predicted`
  values and no error text (error text can quote content). It contains ids,
  tags, splits, outcomes, confidences, ANLS similarities, durations and
  aggregated metrics. The Markdown report lists failing fields by name only.
  Covered by a test that greps the serialised result.
- Dates are a parameter (`date`); the CLI passes the current time. Durations
  use `performance.now()` unless a clock is injected.

Not guarded: a private data set could still be read by someone who writes a
local extractor that uploads files. The guard only constrains the declared
`location`; it cannot prove that a `local` extractor stays local.

## Fixture composition

20 documents, 341 kB in total (424 kB on disk), PDFs 12 to 20 kB each.
Seed `marie-bench-seed-1`; split by a seeded shuffle, 6 held out and 14 dev.

| Family | Documents | Tags besides `digital_pdf` |
|---|---|---|
| plain invoice, one rate (20 % or 13 %) | plain-1..4 | none |
| two rates (20 % and 10 %) | two-rates-1..3 | `two_rates` |
| EU software subscription, English, 0 %, reverse charge | subscription-1..3 | `reverse_charge`, `foreign_supplier` |
| same, US vendor, USD, no VAT ID | subscription-usd-1 | plus `foreign_currency` |
| till receipt, 80 mm, gross prices, rate letters | till-1..3 | `till_receipt` (`two_rates` on 2 and 3) |
| long invoice, 32 to 38 lines, totals on page 2 | long-1, long-2 | `multi_page` (`two_rates` on 2) |
| credit note, negative totals | credit-note-1, -2 | `credit_note` (`two_rates` on 2) |
| German invoice, 19 % (and 7 %) | de-invoice-1, -2 | `foreign_supplier` (`two_rates` on 2) |

Variation inside the invoice families: header left or right, accent colour,
date style (`31.12.2026`, `2026-12-31`, `31/12/2026`), label wording, number
and service-date presence, IBAN and payment reference presence. All dates are
in 2026. Truth is derived from the same spec that is rendered, so print and
truth cannot drift. A test regenerates the plan from the seed and compares the
truth JSON and the manifest with the committed files (PDF bytes are not
compared); another renders every document in memory and checks that the text
layer contains the supplier name and that the long invoices have two pages.

Rounding rule (`src/synthetic/money.ts`): tax is rounded to the nearest minor
unit, halves away from zero, once per tax rate on the sum of that rate's
lines. Net-priced: `tax = round(base * rate / 10000)`, `gross = net + tax`.
Gross-priced (till): `tax = round(G * rate / (10000 + rate))`, `base = G - tax`.

Identities: VAT IDs of the `ATU` + 8 digits format have a valid check digit
(checked against a known example); German and Irish VAT IDs are shape-only.
IBANs (AT, DE, IE) have computed check digits (checked against a known
example). Streets and towns are invented; domains are `example.com`.

## Baseline numbers on the synthetic set

`pdf-text-baseline` (pdfjs-dist text layer, regular expressions, constant
confidences 0.2 to 0.9; nothing tuned to the fixtures beyond keyword lists
for German and English labels). Run over all 20 documents:

```
marie-bench-synthetic 0.1.0 (synthetic) | pdf-text-baseline 1 (local) | split all

documents:                 20
weighted field accuracy:   84.1 %
document accuracy:         60.0 %
tax breakdown accuracy:    85.0 %
ANLS supplier name:        100.0 %
ANLS supplier address:     80.0 %
calibration error (ECE):   0.325 (239 fields with confidence)
automation, fields:        16.6 % (threshold 0.80, precision 100.0 %, target 99.5 %)
automation, documents:     0.0 % (no threshold reaches 99.5 % precision)

field             accuracy  correct  acc. if present  present
----------------  --------  -------  ---------------  -------
supplierName       100.0 %    20/20          100.0 %    20/20
supplierVatId       95.0 %    19/20          100.0 %    19/19
supplierAddress     80.0 %    16/20           80.0 %    16/20
documentNumber      85.0 %    17/20           85.0 %    17/20
issueDate           80.0 %    16/20           80.0 %    16/20
serviceDate         55.0 %    11/20            0.0 %      0/9
dueDate             90.0 %    18/20           86.7 %    13/15
currency           100.0 %    20/20          100.0 %    20/20
net                 85.0 %    17/20           85.0 %    17/20
tax                 75.0 %    15/20           75.0 %    15/20
gross               85.0 %    17/20           85.0 %    17/20
taxBreakdown        85.0 %    17/20           85.0 %    17/20
iban               100.0 %    20/20          100.0 %    15/15
paymentReference   100.0 %    20/20          100.0 %    11/11
documentKind        85.0 %    17/20           85.0 %    17/20
lines                0.0 %     0/20            0.0 %     0/20

tag               docs  weighted  doc acc.  tax breakdown
----------------  ----  --------  --------  -------------
credit_note          2    96.6 %   100.0 %        100.0 %
digital_pdf         20    84.1 %    60.0 %         85.0 %
foreign_currency     1    82.8 %   100.0 %        100.0 %
foreign_supplier     6    81.6 %    50.0 %         83.3 %
multi_page           2    87.9 %    50.0 %         50.0 %
reverse_charge       4    84.5 %    75.0 %        100.0 %
till_receipt         3    65.5 %    33.3 %         66.7 %
two_rates            8    82.8 %    62.5 %         62.5 %

split    docs  weighted  doc acc.  tax breakdown
-------  ----  --------  --------  -------------
dev        14    83.3 %    57.1 %         85.7 %
heldout     6    86.2 %    66.7 %         83.3 %
```

The oracle scores 100 % on every metric (ECE 0, automation 100 %). How to
read the baseline: the fixtures are clean, machine-generated, text-layer PDFs,
so these numbers are an upper region for this kind of method and say nothing
about scans or photos. `lines` and part of the service-date accuracy are 0
because the baseline does not try them (an absent field counts as missing, or
as correct where the truth is null). Calibration is poor by construction: the
confidences are constants. 20 documents are too few to read differences of a
few points; one document is 5 points.

The heuristics: the first text line is the supplier name; address is the
postal-code line joined with the line above; first VAT-ID-shaped token; IBAN
with a valid checksum; the date on a line with a date keyword; gross is the
largest amount on a line with a total keyword; tax breakdown from lines with
`NN %` and two amounts (larger = base). It has no notion of customer versus
supplier, which is where several of its errors come from.

## Dependencies added (all in `packages/bench`)

| Package | Licence | Use |
|---|---|---|
| `zod` ^4.6.7 | MIT | schemas (already used elsewhere) |
| `pdfkit` ^0.21.0, `@fontsource/inter` ^5.3.0, `@types/pdfkit` | MIT, OFL-1.1, MIT | PDF rendering (as in `@marie/einvoice`) |
| `pdfjs-dist` 5.7.284 | Apache-2.0 | text layer for the baseline (legacy build, no native code needed) |
| `@napi-rs/canvas` (optional, pulled in by pdfjs-dist) | MIT | prebuilt native binary, not used by this code; installed because pdfjs-dist lists it as an optional dependency |

`scripts/check-licenses.mjs` passes (125 packages).

## Shortcuts and what is missing versus AI.md section 6

- **Real data**: no private set, no derived dummy set (6.3). The generator has
  no way to take a real receipt as a template, on purpose. The private path
  (`bench-private/`, `privacy: 'private'`) exists only as a manifest value and
  the result-file rules; nothing reads `bench-private/`.
- **Scans, photos**, crumpled or faded paper, other languages than German and
  English: none. No OCR, no image inputs (the CLI sets `mimeType` from the
  extension, the baseline refuses non-PDFs).
- **Second-labeller process** and recording disagreements (6.4): none; truth
  is generated, so it is correct by construction.
- **Cost** per document: not recorded. Latency is recorded per document, but
  not summarised in the report.
- **Suggestion accuracy** (category, tax code, replay of history): not built.
- **Thumbnails report** for failures on the private set: the Markdown report
  lists failures as text only.
- **CI job**: none. `pnpm check` runs the unit tests and the end-to-end test
  on the committed set, but there is no separate benchmark job and no
  regression gate on the held-out split (ADR-0014).
- **Structured e-invoice control group** (XML or hybrid PDF): none; the
  baseline does not use embedded XML.
- **Calibration** is global, not per field; automation thresholds are global.
- **Extractor interface** takes one file and returns one prediction; no region
  output, no supplier history context (AI.md 3.2 step 5).
- **Provider adapters** and anything networked: deliberately not built.
- The weights and the ANLS threshold of 0.5 are untested choices; the
  per-tag table counts a document once per tag, so tags overlap.
- `pdfjs-dist` is loaded through the `legacy` build path; if a newer version
  changes that path the baseline needs adjusting. A 6.x release exists and was
  not tried.
