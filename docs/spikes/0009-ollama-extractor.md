# Spike 0009 – First local extractor (vision model via Ollama)

Date: 2026-11-26. Status: **works end to end on this machine; quality on real
receipts cannot be judged before the labels are checked.**

Question: how far does profile B of AI.md 4.6 (a small local vision-language
model via Ollama) get, measured with the benchmark, without any receipt
leaving the machine?

## Result

`packages/bench` has an extractor `ollama-vision`: pages are rendered locally
to images, one request per document goes to a local Ollama with a JSON schema
as output format, and all parsing, validation and confidence is done in
MARIE's code. Two models were measured: `qwen3-vl:8b-instruct` and
`gemma4:12b` (both Apache-2.0), on Ollama 0.40.18, Apple silicon with 64 GB.

Design, prompt and schema versions, the confidence rule table and the API
facts relied on are in
[0009-ollama-extractor-notes.md](0009-ollama-extractor-notes.md).

## How to run

```bash
pnpm --filter @marie/bench bench -- --dataset packages/bench/fixtures/synthetic --extractor ollama-vision --model gemma4:12b
```

The model must already be installed (`ollama pull <tag>`); the extractor
never downloads one.

## Numbers

Synthetic set (20 digital PDFs, verified truth):

| Metric | Text baseline | qwen3-vl:8b | gemma4:12b |
|---|---|---|---|
| Field accuracy (weighted) | 84.1 % | 92.9 % | 93.4 % |
| Document accuracy | 60.0 % | 95.0 % | 100.0 % |
| Tax breakdown accuracy | 85.0 % | 100 % | 100 % |
| Calibration error | 0.325 | 0.085 | 0.067 |
| Seconds per document, median | – | 10.6 | 4.9 |

Weighted accuracy is capped near 94 % because lines are not extracted yet.

Private set, first 100 documents of the development split, **unverified
labels** (booked values):

| Metric | qwen3-vl:8b | gemma4:12b |
|---|---|---|
| Field accuracy (weighted) | 67.8 % | 68.6 % |
| Document accuracy | 17.0 % | 16.0 % |
| Gross | 86 % | 90 % |
| Issue date | 92 % | 90 % |
| Supplier VAT ID (where labelled) | 76.8 % | 87.5 % |
| Document number | 72 % | 72 % |
| Net / tax | 59 % / 48 % | 52 % / 48 % |
| Supplier name | 42 % | 35 % |
| Weighted, scanned PDFs / images | 57 % / 63 % | 52 % / 64 % |
| Seconds per document, median | 11.5 | 6.5 |
| Fields accepted at 99.5 % precision | 0 % | 0 % |

The text baseline reached 23.9 % on the whole development split (not the same
sample). No document failed, timed out or produced invalid output.

## Reading

- **The local route is viable.** A model of 6 to 8 GB reads digital PDFs,
  scans and photos in seconds per document on this hardware; the two models
  are on par, the larger one is about twice as fast here.
- **The private numbers measure labels as much as models.** Gross and date
  agree in about 90 % of cases, while tax and supplier name are far lower,
  and receipts booked without tax score worst on the tax breakdown. That fits
  the hypothesis that the booking differs from the printed document (tax
  booked as zero; a contact name instead of the printed name). Only the hand
  check ([spike 0008](0008-bench-review.md)) can separate the two.
- **Confidence is not usable yet.** Grounding checks that a value occurs in
  the PDF text, not that it belongs to the field: a date copied into the
  wrong field is "grounded" and gets high confidence. On the synthetic set
  all high-confidence errors were of this kind (service date, payment
  reference). Scans and images have no text to ground against at all.
- **A sample of 100 in manifest order is not a random sample.**

## Confidence v2: role check (2026-11-26)

Added after the finding above: for PDFs with a text layer the confidence now
checks whether the field's own label stands next to or above the value, and
each field carries reason codes (`role_confirmed`, `role_conflict`,
`arithmetic_ok`, …) so that the product can show why a field is uncertain.
Two generic clarifications went into the prompt. Rule table and label
matching are in the notes.

Synthetic set, both models: wrong values with confidence of 0.8 or more fell
from 13 and 7 to 0; the highest confidence of any wrong value is 0.30. Every
role-confirmed value was correct, every role-conflict value was wrong. Not a
held-out result: the label matching was debugged on these 20 documents.

Private sample (first 100, development split, unverified labels,
`gemma4:12b`), share of fields that agree with the booked value per reason:

| Reason | Share agreeing |
|---|---|
| role_confirmed | 88.9 % |
| grounded | 82.1 % |
| role_unknown | 61.3 % |
| no text layer | 56.1 % |
| not_grounded | 15.8 % |
| arithmetic_failed | 33.3 % |
| format_invalid | 16.7 % |
| role_conflict | 96.0 % |
| role_ambiguous | 96.0 % |

- The negative signals that do not depend on layout work on real receipts:
  not grounded, failed arithmetic and invalid format mark mostly wrong
  values.
- **The role conflict signal does not carry over.** On real receipts the
  values it flags agree with the booking in 96 % of cases, so the label
  matching (word lists, distances, line reconstruction) misfires on real
  layouts and would send correct fields to review. It was designed without
  ever seeing a real receipt.
- `role_confirmed` is the best positive signal but, against unverified
  labels, far from the 99.5 % target. Accuracy and automation on the sample
  are unchanged (68.9 %, nothing accepted).
- Nearly 40 % of the fields with a confidence come from documents without a
  text layer and have no grounding at all.

Consequence: the role check stays in as a reason shown to the user, but its
penalties must be recalibrated on verified real receipts before they drive
automation. Because no model may read the private receipts, that needs a
local, aggregated analysis (which labels stand next to verified values) or
dummy receipts derived from real layouts.

## Locality

The extractor refuses any Ollama address that is not loopback, follows no
redirects, ignores proxy settings, refuses model names containing `cloud`
and models that Ollama marks as remote, and never pulls a model. Limits: what
the Ollama server itself does is outside this guarantee, and the remote-model
check was never exercised against a real cloud model.

Checked by the main session: `pnpm check`, the guard code, and the private
runs (started by the main session; only aggregated scores were read, output
kept in the ignored folder).

## Next steps

1. Hand check of the labels, then repeat the private runs on verified labels
   and on the whole development split.
2. Confidence: recalibrate the role check on verified real receipts; add a
   local OCR pass so that scans and images can be grounded (AI.md 3.3).
3. Extract lines; try a larger model once for the upper bound; measure
   run-to-run stability and memory.
