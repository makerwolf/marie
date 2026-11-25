# Spike 0007: private receipt benchmark set from the sevdesk export (notes)

Date: 2026-11-25.

This note holds no values from the owner's data and no record counts; only
shares, accuracy figures and structure. The set itself lives in
`bench-private/sevdesk/` (git-ignored, [AI.md](../AI.md) 6.3). No record value,
file content or extracted text was displayed, no network was used, and no
cloud extractor exists for this set (the runner refuses one on a private set).

## What was built

- **Partially labelled truth** in `packages/bench`. A truth file may carry
  `unlabelled: [field, ...]`; the manifest may carry `labelStatus`
  (`verified` is the default, so the synthetic set and its numbers are
  unchanged: 84.1 % weighted, 60.0 % document accuracy). Metrics skip an
  unlabelled (document, field) pair entirely: not correct, not wrong, not in the
  field denominators, ANLS, calibration error or automation rate. Document
  accuracy uses the labelled booking-critical fields only, over the documents
  that have at least one, and the report marks it `PARTIAL` when any such field
  is unlabelled. The CLI header and the report show the label status.
- **Converter** `packages/bench/src/sevdesk/` (`plan.ts` is pure and unit
  tested, `import.ts` does the file work, `guard.ts` the git-ignore check).
  Run: `pnpm --filter @marie/bench import:sevdesk -- [--export <dir>] [--out <dir>]`,
  defaults `private/sevdesk-export` and `bench-private/sevdesk`. It refuses to
  write unless `git check-ignore` says the output path is ignored (probed with
  `<out>/manifest.json`, so a directory rule matches before the folder exists),
  and checks before reading anything. Output: `documents/` (hard links, copy as
  fallback, opaque names `s<16 hex>`), `truth/`, `manifest.json`,
  `import-report.json` (counts, tags, label coverage, suspicious ids with the
  sevdesk voucher id for the hand check), `id-map.json` (opaque id to voucher id).
- Baseline run on the dev split only; the held-out split was not looked at.

## What was learned about the export (structure only)

- **Timestamps.** `voucherDate` is a timestamp with a UTC offset (`+01:00` or
  `+02:00`, i.e. Central European winter and summer time). About 96 % are local
  midnight; a few hold a real time of day. Converted to UTC, the calendar date
  would move back by one day for the midnight ones (the date differs in about
  96 % of rows). The converter therefore takes the **first ten characters**, the
  date in the voucher's own offset.
- **Amount fields on positions.** `sumNet + sumTax = sumGross` holds on every
  position, and the tax equals the rate times the net within one cent. The field
  `sum` and the flag `net` are **not** reliable: `net` is `0` on almost every
  position, yet `sum` holds the net amount on a large share of the taxed ones and
  the gross on the zero-rate ones, and on a small share it equals neither. The
  converter uses only `sumNet`, `sumTax`, `sumGross`, grouped by `taxRate`.
- **Voucher sums.** In all but about 0.6 % of vouchers the voucher's own
  `sumNet`/`sumTax`/`sumGross` equal the sums over its positions. The others are
  excluded (`sums_mismatch`). `showNet` does not affect the sum fields.
- **Empty positions.** A rate whose base and tax are both zero is dropped when
  another rate is present, so an empty line does not make a document "two rates".
- **Tax rates seen on positions** include rates that are not Austrian
  rates (single-digit values, 16 %, 19 %); these are flagged as suspicious,
  not removed.
- **Why the summary counts two more fetched voucher files than exist.** The
  exported voucher list contains two vouchers twice, as byte-identical rows with
  the same id. The export script names a file by voucher id and downloaded each
  of those rows, so the second download overwrote the first: two fewer files than
  downloads. No voucher with a document reference lacks a file and no file lacks
  a voucher row. Because the duplicate rows are identical, the converter merges
  them into one voucher (it would exclude them if they differed). A separate
  matter: a few document ids are referenced by several different vouchers (one of
  them by many; the files exist separately on disk, identical in content). Their
  truth is ambiguous, so all such vouchers are excluded (`shared_document`).
- **Label sources.** `supplierName` is free text, empty on a small share.
  `vatNumber` is empty on about 40 % of the included vouchers, `iban` on most.
  `description` ("Belegnummer") is non-empty for essentially all included
  vouchers, which is itself a reason to doubt it: see the limits below.

## Truth mapping

| Field | Source | Labelled |
|---|---|---|
| supplierName | `supplierName` | always (empty: voucher excluded) |
| supplierVatId | `vatNumber` | if non-empty |
| issueDate | `voucherDate`, local date | always |
| currency | EUR (only EUR is imported) | always |
| net, tax, gross, taxBreakdown | from positions, see above | always |
| iban | `iban` | if non-empty |
| documentNumber | `description` | if non-empty (**weakest label**) |
| supplierAddress, serviceDate, dueDate, paymentReference, documentKind, lines | none | never (`documentKind` holds the placeholder `invoice`) |

`description` is only a candidate for the supplier's invoice number: sevdesk
calls it "Belegnummer", but users can and do put other text there, and nothing
in the structure proves otherwise.

## Inclusion and exclusion

Included: has an exported file, not a draft (status 50), expense (`creditDebit`
C), type `VOU`, currency EUR, a file type of PDF/JPEG/PNG, positions that add up,
a supplier name, a valid date, not sharing its document with another voucher.
Share of vouchers read (identical duplicate rows merged once):

| Reason | Share |
|---|---|
| included | 73.9 % |
| no document reference | 12.0 % |
| not an expense (revenue voucher) | 3.9 % |
| currency missing | 3.5 % |
| draft | 2.5 % |
| no supplier name | 1.5 % |
| currency not EUR | 1.3 % |
| shared document | 0.7 % |
| sums mismatch | 0.6 % |
| recurring voucher type | 0.2 % |
| file missing, unsupported type, no positions, bad date or amount, conflicting duplicate rows | 0 % |

The split is a hash of the voucher id: 68.9 % dev, 31.1 % held-out of the
included set (target 70/30).

## Tags (share of included documents; a document has several)

| Tag | Share |
|---|---|
| pdf | 83.0 % |
| digital_pdf (text layer of at least 100 non-blank characters) | 63.1 % |
| scanned_pdf (no usable text layer) | 19.9 % |
| image | 17.0 % |
| zero_tax (no tax at all) | 65.8 % |
| two_rates | 1.3 % |
| asset | 0.8 % |

The digital/scanned decision is the converter's own pdfjs text check. No file
is byte-identical to another included file.

## Label coverage (share of included documents)

supplierName, documentNumber, issueDate, currency, net, tax, gross, taxBreakdown
100 %; supplierVatId 60.5 %; iban 15.6 %; supplierAddress, serviceDate, dueDate,
paymentReference, documentKind, lines 0 %. About 1.3 % of the included
documents are flagged for the hand check (impossible date, unusual tax rate,
zero gross); the tax-versus-rate check flagged none.

## Baseline on the dev split

`pdf-text-baseline` (local, regular expressions over the embedded text, written
for the synthetic layouts; images get no prediction by design):

| Metric | dev |
|---|---|
| Weighted field accuracy (labelled pairs only) | 23.9 % |
| Document accuracy (all four booking-critical fields right; none is unlabelled) | 0.0 % |
| Tax breakdown accuracy | 1.5 % |
| ANLS supplier name | 6.5 % |
| Calibration error (ECE) | 0.161 |
| Automation at 99.5 % precision (fields, documents) | 0.0 %, 0.0 % |

| Field | Accuracy |
|---|---|
| supplierName | 2.5 % |
| supplierVatId (labelled only) | 53.1 % |
| documentNumber | 30.2 % |
| issueDate | 23.7 % |
| currency | 49.7 % |
| net | 14.8 % |
| tax | 20.9 % |
| gross | 30.8 % |
| taxBreakdown | 1.5 % |
| iban (labelled only) | 37.4 % |

| Tag | Weighted | Document | Tax breakdown |
|---|---|---|---|
| digital_pdf | 34.8 % | 0.0 % | 2.3 % |
| pdf | 27.7 % | 0.0 % | 1.8 % |
| scanned_pdf | 0.0 % | 0.0 % | 0.0 % |
| image | 0.0 % | 0.0 % | 0.0 % |
| zero_tax | 24.9 % | 0.0 % | 0.2 % |
| two_rates | 20.3 % | 0.0 % | 0.0 % |
| asset | 29.6 % | 0.0 % | 14.3 % |

Reading: the baseline's first-line-is-the-supplier rule and its keyword rules
fit generated layouts and fail on real ones, as expected; the 84 % on synthetic
documents says nothing about real ones. The tax breakdown is the hardest field
because it needs every tuple right, and `zero_tax` documents usually print no
rate line at all while the label is a zero-rate tuple. The scanned and image
rows are 0 % because there is no OCR yet; they show the share a text-only
pipeline cannot touch (about 37 % of the included documents).
The result file `bench-private/sevdesk/results/baseline-dev.json` was
checked structurally: it holds opaque ids, tags and outcome/confidence/similarity
per field, no truth or predicted values.

## Limits

- **Unverified labels.** The labels are what was booked, entered by the owner
  (or a tool) and never checked against the printed document. Every metric on
  this set mixes extraction errors with label errors.
- **Booked is not printed.** A booking may deliberately differ from the document:
  one document split over several vouchers or accounts, partial deductibility,
  net/gross entered differently, a foreign document booked in euros, a voucher
  date that is the booking date rather than the invoice date, a supplier name
  shortened to a known short form, a different rate than printed. The date and
  the supplier name are the most exposed.
- **Single source, single owner.** One business, one bookkeeping style; layouts,
  suppliers and mistakes repeat. Selection bias: only vouchers that have a file
  and are EUR expense vouchers; revenue, foreign currency and drafts are out of
  scope. A supplier appears in dev and held-out alike (the split is per voucher,
  not per supplier), so a tuned extractor could learn suppliers.
- **No multi-rate truth for rate-less documents**, no address, due date, service
  period or payment reference at all, so the weighted accuracy covers fewer
  fields than the synthetic one and is not comparable with it.
- **Recurring and shared documents** are excluded rather than modelled.
- The weakest label is `documentNumber` (see above); `supplierVatId` and `iban`
  are labelled only where non-empty, so their "accuracy" says nothing about
  documents where sevdesk simply did not record them.
- The hand check below has not been done: the set stays `unverified`.

## What the hand check should look like

1. The owner (or two people, as AI.md 6.4 asks) draws a sample from
   `import-report.json`: all suspicious ids, plus a random 30 to 50 documents
   stratified over `digital_pdf`, `scanned_pdf`, `image`, `two_rates`,
   `zero_tax`, `asset`. Use `id-map.json` to find the voucher.
2. For each: open the file and the truth side by side, outside any model. Check
   the four booking-critical fields, then VAT id, IBAN and number where labelled.
3. Record per field `agree`, `disagree: label wrong` or `disagree: booking
   differs on purpose` (split, partial deduction, other), in a file under
   `bench-private/`. Correct a truth file only for a real label error, never to
   make a number better.
4. Only fields checked this way (and the documents where all are right) may be
   promoted; set `labelStatus` to `verified` for the checked subset, not the
   whole set. Report the share of "booking differs on purpose": it bounds how
   far booked values can serve as truth at all.
5. The held-out split is opened only after pipeline development is frozen.
