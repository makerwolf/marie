# Spike 0007 – Private benchmark set from the sevdesk export

Date: 2026-11-25. Status: **set built locally with unverified labels; first
floor measured on the development split.**

Question: can the first user's sevdesk export become the private benchmark
set of AI.md 6.2 without any model or cloud service seeing the receipts?

## Result

Yes. A converter in `packages/bench` turns the local export into a data set
in the ignored folder `bench-private/`: the receipt files, one truth file per
receipt from the booked values, a manifest marked `privacy: 'private'` and
`labelStatus: 'unverified'`. It refuses to write anywhere that git does not
ignore. No record value was shown to a model while building it; scripts
printed shares, field names and aggregated scores only.

Details and all shares are in
[0007-bench-private-notes.md](0007-bench-private-notes.md). This repository
records no counts or values of the account.

## How to run

```bash
pnpm --filter @marie/bench import:sevdesk
```

```bash
pnpm --filter @marie/bench bench -- --dataset bench-private/sevdesk --extractor pdf-text-baseline --split dev
```

## What the set looks like

- About three quarters of the vouchers qualify (expense vouchers in euro with
  a file, not drafts, sums consistent). The largest exclusion is "no file".
- About 63 % are PDFs with a text layer, 20 % scanned PDFs, 17 % images. So
  more than a third needs OCR, which the synthetic set does not cover at all.
- Labelled from the bookings: supplier name, document number, issue date,
  currency, net, tax, gross and tax breakdown for all; supplier VAT ID for
  about 60 %, IBAN for about 16 %. Address, service date, due date, payment
  reference, document kind and lines have no label and are not scored.

The bench package gained partially labelled truth for this: a truth file can
list fields as `unlabelled`, and metrics skip them instead of counting a
prediction as wrong.

## The floor on real receipts

The text-heuristic baseline on the development split:

| Metric | Synthetic set | Private set (dev) |
|---|---|---|
| Field accuracy (weighted) | 84.1 % | 23.9 % |
| Document accuracy | 60.0 % | 0.0 % |
| Tax breakdown accuracy | 85.0 % | 1.5 % |
| Fields accepted automatically at 99.5 % precision | 16.6 % | 0.0 % |

Reading:

- **The synthetic set is far easier than reality.** Even on PDFs with a text
  layer the baseline reaches only about 35 %. Results on the synthetic set
  must not be quoted as product quality.
- **Scans and images score zero** with this baseline by construction.
- **Part of the gap is label noise, not extraction error.** Supplier name
  matches in under 3 % of cases, which points to the booked name being a
  short name rather than the name printed on the document. Two thirds of the
  receipts are booked without tax; where the document shows tax that was
  booked as not deductible, the label disagrees with the document. Both are
  hypotheses: nobody has compared labels and documents yet.

## Limits

- Labels are booked values, unverified. Until the hand check is done, numbers
  on this set rank pipelines roughly; they are not accuracy figures.
- The held-out split (about 30 %) exists and has not been run.
- The split is per voucher, not per supplier, so the same supplier's layout
  appears on both sides.
- One source, one business, one person's booking habits.
- Scanned versus digital PDF is decided by a simple text-length threshold.

## Next steps

1. Hand check by the owner, starting with the flagged receipts listed in the
   local `bench-private/sevdesk/import-report.json`, then a random sample per
   tag. This needs a small local review tool; no model is involved.
2. Decide what "supplier name" means in the truth (printed legal name versus
   the user's contact name) — it also decides what the pipeline must output.
3. First real extractor: a local profile via Ollama, including OCR for scans
   and images.
