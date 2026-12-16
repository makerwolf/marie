# Spike 0009: local vision extractor through Ollama (notes)

Date: 2026-11-25. Code: `packages/bench/src/extractors/ollama-vision/` (since 2026-12-02 in `packages/extraction/src/ollama-vision/`, ADR-0030). Measured on the synthetic set
(`packages/bench/fixtures/synthetic`, 20 documents) only; nothing from `bench-private/` or `private/` was read or run.

## Design

`ollama-vision` turns a document into page images, asks a local vision-language model for a **flat, printed-form
JSON** (strings only), and does all interpretation and all confidence computation in code (ADR-0013).

| Step | File | What it does |
|---|---|---|
| Render | `render.ts` | PDF pages to PNG with pdfjs-dist + `@napi-rs/canvas`, first N pages (default 3), long side capped (default 1600 px), all in memory. JPEG/PNG pass through unchanged if within the cap and upright, else re-encoded upright and scaled. |
| Guard + transport | `client.ts` | Loopback-only HTTP client, model checks (see "Locality"). Since ADR-0030 the client has a second mode, `network: 'private'`, used by the server only. |
| Request | `index.ts`, `spec.ts` | One streamed `/api/chat` call per document: system prompt, page images, `format` = JSON schema, temperature 0, seed 42, `num_ctx` 16384, `num_predict` 2048, `keep_alive` 10m, `think:false` where the model has a thinking switch. Deadline per document (default 180 s) covers the whole call. |
| Parse | `parse.ts`, `convert.ts` | Amounts (comma/dot, thousands marks incl. space/apostrophe/NBSP, currency symbols/codes, leading/trailing minus, Unicode minus, parentheses, `CR`) to minor units; dates (ISO, `21.07.2026`, `21.7.26`, `21/07/2026` day first, `21. Juli 2026`, `July 21, 2026`, ...) to ISO; rates to basis points; VAT ID and IBAN normalised (labels, spaces, dots, hyphens removed); IBAN checksum (mod 97) and VAT shape checked; currency symbols to ISO. Ambiguity returns null, never a guess (`1.234` is 1234 by rule, `0,125`, `1,2345`, `1,234.567` are null). A credit note printed without minus signs is negated (MARIE stores them negative) and capped (see table). |
| Confidence | `confidence.ts` | Rule table below. |
| Validate | `index.ts` | `PredictionSchema.parse`. Invalid JSON, schema mismatch, truncated output (`done_reason: length`), timeout, HTTP error: the extractor throws; the runner records a failed document (empty prediction, error text kept for synthetic sets only) and continues. |

Versions: prompt `1`, schema `1`, post-processing `1`; extractor version string `prompt1-schema1-post1`
(`EXTRACTOR_VERSION` in `spec.ts`). Extractor id: `ollama-vision:<model tag>`.

**Schema.** 16 required string fields (`documentKind` is an enum) plus `taxLines: [{rate, base, tax}]`. "Not on the
document" is `""`, not `null`: plain `string` types are the safest subset for the llama.cpp grammar (AI.md 4.2: no
patterns, formats, nullable unions). The same shape is re-validated with zod. `lines` (line items) is **not
requested** in this version: the benchmark's `lines` field scores 0 % for the extractor (weight 1 of the weighted
mean), as for the baseline.

**Prompt** (`SYSTEM_PROMPT` in `spec.ts`): copy what is printed; do not calculate, correct or guess; `""` when absent;
supplier is the issuer, never the recipient; per-field hints (dates as printed, signs as printed, tax lines only
from the tax summary).

### Confidence rule table (set before looking at results, round numbers, not fitted)

Signals: **G** grounding (value found in the PDF's embedded text, pdfjs text as in the baseline; text, VAT ID, IBAN
compared letters-and-digits only, lower case; dates via every date form found in the text parsed to ISO; amounts via
every number-like token parsed, absolute value; address: whole string or every comma part); **A** arithmetic;
**F** format. "No text layer" = non-PDF input or fewer than 20 letters/digits of text.

| Field(s) | Rule | Confidence |
|---|---|---|
| supplierName, supplierAddress, documentNumber, paymentReference, issueDate, dueDate, serviceDate, currency | G true / G false (text layer exists) / no text layer | 0.90 / 0.25 / 0.50 |
| issueDate, dueDate | additionally: due date before issue date | cap 0.30 both |
| supplierVatId | grounded and shape valid (ATU+8 digits, DE+9 digits, else 2 letters + 2-12 alphanumerics) | 0.95; otherwise as text fields; shape invalid caps 0.20 |
| iban | grounded and checksum valid | 0.95; otherwise as text fields; **checksum invalid: 0.10 (value kept)** |
| net, tax, gross | any implicated arithmetic check failed | 0.30 |
| | G true and a check passed / G true, nothing to check | 0.97 / 0.85 |
| | G false and a check passed / nothing | 0.50 / 0.20 |
| | no text layer, a check passed / nothing | 0.70 / 0.50 |
| taxBreakdown | same table as amounts; G means every base and tax occurs; empty list: 0.2 if the text has a `%` (a tax summary probably exists), else 0.6 (0.4 without text layer) | |
| documentKind | stated kind's keyword in the text (Rechnung/invoice, Kassabon/Beleg/receipt, Gutschrift/credit note) / none or no text | 0.80 / 0.50; negative gross on a non-credit-note: 0.30 |
| any value that was a negated credit note | convention applied, not read | cap 0.50 |
| value is null ("not on the document") | text has a hint that it should exist (UID/IBAN/due/service/number/reference/net/tax keywords; for IBAN a valid IBAN anywhere in the text) / no hint / no text layer | 0.20 / 0.70 / 0.40 |
| required field null (supplierName, issueDate, currency, gross) | | 0.10 |
| unparseable value | field left out ("no statement"), reason recorded (field name only) | none |

Arithmetic checks (tolerance 1 cent): net + tax = gross; sum of bases = net; sum of tax = tax; sum of base + tax =
gross; each line tax = round(base x rate); each check marks the fields it involves. Credit notes are checked on signed
amounts. The model is never asked for a confidence and its probabilities are not used.

## Ollama API facts relied on

- `POST /api/chat`: `model`, `messages[]` with `role`, `content`, `images` (base64), `format` (`"json"` or a JSON Schema
  object), `think`, `options` (`temperature`, `num_ctx`, `seed`, `num_predict`, ...), `keep_alive`, `stream` (default
  true); streamed NDJSON, final chunk has `done`, `done_reason`, `prompt_eval_count`, `eval_count`, `total_duration`.
  <https://docs.ollama.com/api/chat>
- Structured outputs work for vision models with the same `format`; docs use temperature 0 and advise also putting the
  schema text in the prompt (we describe the fields in the prompt instead of pasting the schema). Ollama's cloud does
  not support structured outputs. <https://docs.ollama.com/capabilities/structured-outputs>
- `think: false` turns thinking off; `/api/show` `thinking.values` tells whether a model has an on/off switch.
  <https://docs.ollama.com/capabilities/thinking>
- `POST /api/show` (`model`): `capabilities` (e.g. `completion`, `vision`, `thinking`), `details`, `model_info`.
  <https://docs.ollama.com/api-reference/show-model-details>
- `GET /api/tags`: per model `name`, `model`, `digest`, `size`, `details`, and **`remote_model` / `remote_host` "if the
  model is remote"**: this is how a cloud-hosted model is marked. <https://docs.ollama.com/api/tags>
- `GET /api/version`.
- Not found in the docs: whether `/api/show` also carries `remote_host`/`remote_model`. The code checks both `/api/tags`
  and `/api/show` for the markers; the `/api/show` check is defensive and unverified against a real cloud model.
  The cloud naming (`...:cloud`, `...-cloud`) is not specified on <https://docs.ollama.com/cloud>; the name rule
  ("contains `cloud`, any case") is a conservative heuristic on top of the metadata check.

## Locality guarantees and their limits

Enforced in code, each with a unit test against a mock server (`client.test.ts`, `extractor.test.ts`):

1. Base URL must be `http://127.0.0.1`, `http://[::1]` or `http://localhost` (any port); other hosts (including
   `127.0.0.2`, `0.0.0.0`, look-alike names `127.0.0.1.evil.example`, userinfo, https, other schemes) are refused at
   construction. No override option exists.
2. Transport is `node:http`, not `fetch`: no redirects are followed (a 307 is an error, tested), proxy environment
   variables (`HTTP_PROXY`, Node 24's `NODE_USE_ENV_PROXY`) are not consulted. For the name `localhost` the connection's
   DNS lookup is filtered to loopback addresses.
3. Model names containing `cloud` are refused before any request.
4. Before the first document (`prepare()`, called by the runner right after the privacy guard): the model must be listed
   by `/api/tags` (exact tag; `name` without tag means `:latest`), must carry no `remote_host`/`remote_model` in
   `/api/tags` or `/api/show`, and must have the `vision` capability. A refusal aborts the whole run.
5. No `/api/pull`, `/api/create`, `/api/copy`, `/api/delete` call exists in the client; the mock answers 404 to anything
   else and the tests assert no such path is requested. A missing model gives an error telling the user to pull it.
6. `location: 'local'`; the existing runner guard therefore allows it on private sets.

Limits: the guarantee is about *this process's* connection. The Ollama server itself may be configured to proxy
(for example signed in to ollama.com with cloud features), may log prompts, or may run on a loopback port that is
forwarded elsewhere (SSH tunnel, container port mapping); that is outside this code. Trust in `localhost` means trust
in the machine's hosts file (the DNS filter only helps against a non-loopback answer). The `/api/show` remote markers
and the `localhost` DNS filter have no automated test against a real resolver / real cloud model.

## Measured (synthetic set, 20 documents, 2026-11-25, Ollama 0.40.18, Apple silicon laptop)

Baseline for comparison (pdf-text-baseline): 84.1 % weighted, 60.0 % document accuracy, ECE 0.325, automation fields 16.6 %, documents 0.0 %.

| | qwen3-vl:8b-instruct | gemma4:12b |
|---|---|---|
| digest | 70e58e37beb1... | c7597fc90b86... |
| weighted field accuracy | 92.9 % | 93.4 % |
| document accuracy | 95.0 % | 100.0 % |
| tax breakdown accuracy | 100.0 % | 100.0 % |
| ANLS supplier name / address | 99.8 / 99.5 % | 100.0 / 99.5 % |
| calibration error (ECE) | 0.085 | 0.067 |
| automation, fields (target precision 99.5 %) | 32.2 % (threshold 0.95) | 31.9 % (threshold 0.95) |
| automation, documents | 95.0 % (threshold 0.30) | 100.0 % (threshold 0.30) |
| seconds per document, median / p90 | 10.6 / 21.0 | 4.9 / 7.5 |
| wall time, 20 documents | 4 min 25 s (first document 34 s incl. model load) | 1 min 48 s |
| failed documents (timeout, bad JSON) | 0 | 0 |

Both models: `lines` 0 % (not requested; caps weighted accuracy at about 94 %: weight of `lines` is 1 in the weighted mean).
Result files and Markdown reports (per field, per tag, failures): `packages/bench/results/marie-bench-synthetic-ollama-vision_*-all.{json,md}` (git-ignored).

Per-field errors, excluding `lines`:

- qwen3-vl: supplierAddress 17/20 (reads "Phantasiering" as "Phantasierung", three times), paymentReference 15/20
  (puts "Kartenzahlung", "Paid by card on the issue date." or the credit-note footer sentence where the truth has none),
  serviceDate 18/20 (copies the issue date on two till receipts), net/tax 18/20 (two till receipts: wrong net, tax null),
  supplierName 19/20 (one typo, "Bürobefarf").
- gemma4:12b: serviceDate 9/20 (copies the issue date into 11 documents that print no service date; the 9 that have one
  are right), supplierAddress 17/20 (same "Phantasierung"), paymentReference 18/20 (credit-note footer sentence twice),
  net 19/20 (till receipt, 2112 instead of 2212).

Confidence: all 300 field confidences per model are in the result files. Wrong values with confidence >= 0.8: qwen 7
(serviceDate and paymentReference), gemma 13 (serviceDate 11 times, paymentReference twice). Wrong supplier addresses
(OCR-like misreads) and the wrong net values were all given low confidence by grounding/arithmetic, which is the
mechanism working as intended. The high-confidence errors share one cause, see below.

**Finding, not fixed:** grounding verifies that a value *occurs* in the text, not that it is the *right field*. A date
copied from the issue date into `serviceDate`, or a sentence copied into `paymentReference`, is "grounded" and gets 0.90.
A role check (value on a line with a service-date / reference keyword) is the obvious next rule; it was deliberately not
added here so the rule table stays what was written down before the first run.

## Failures seen

- No document failed (no timeout, no invalid JSON, no schema violation) on either model in the full runs.
- Model errors are in the list above. `think` was not sent for qwen3-vl:8b-instruct (no thinking capability); `think:false`
  was sent for gemma4:12b (thinking capability with an off switch, per `/api/show`).
- During development the models were still downloading, so everything was first built against the mock server.

## Dependencies added

- `@napi-rs/canvas` ^0.1.100 (MIT) as an explicit dependency of `@marie/bench`; it was already in the tree as pdfjs-dist's
  optional dependency (platform binary `@napi-rs/canvas-darwin-arm64` comes with it). `scripts/check-licenses.mjs`: ok
  (125 packages, all on the allow list). No other dependency; HTTP is `node:http`.

## Changes to the harness (additive)

`Extractor` gained optional `prepare()` and `describe()`; the runner calls `prepare()` after the privacy guard and
records `describe()` as `extractor.details` (model tag and digest, Ollama version, prompt/schema/post-processing
versions, options, render settings, timeout); `runBenchmark({ limit })` and CLI `--limit <n>` run the first n documents
of the selected split in manifest order and the result, text report and Markdown report then say "LIMITED RUN" (the
default result file name gets `-first<n>`); the text and Markdown reports show median and p90 seconds per document and
the number of failed documents. CLI flags: `--model`, `--ollama-url`, `--max-pages`, `--max-long-side`, `--timeout`
(seconds), `--num-ctx`.

## Shortcuts and unverified

- `lines` not extracted; `serviceDate` and `paymentReference` role problems as above; no supplier history; no second
  pass or OCR agreement signal (AI.md 3.3 lists them; only grounding, arithmetic and format are implemented).
- Grounding needs a text layer: scans and photos get at most 0.70 (amounts) / 0.50 (text). The scan/photo path (OCR
  words, AI.md 4.6 profile B) is not built. Measured only on digital synthetic PDFs: nothing is known yet about scans,
  photos, or real German/Austrian layouts; the 20 synthetic documents come from one generator.
- Images: JPEG and PNG only (no HEIC, WebP, TIFF). EXIF orientation relies on `@napi-rs/canvas` `loadImage` applying it
  (verified by unit tests with crafted EXIF JPEGs for orientations 1, 3, 6, 8; 2, 4, 5, 7 not tested) and Ollama's decoder
  ignoring it. No image-path run against a real model was made.
- First pages only (3): totals on a later page of a long document are not seen (the two long synthetic documents have more than one page; their totals were read correctly, but their page counts were not compared with the limit).
- Ambiguous amounts: `1.234` is read as 1234, `3,500` as 3500 (thousands rule); a printed `0,125` or three-decimal
  unit price is rejected. Date format `dd/mm/yyyy` is day first; US-style `mm/dd/yyyy` would be misread.
- No test of `/api/show` remote markers against a real cloud model; no run was made with `gemma4:cloud` or any cloud tag.
- `num_ctx` 16384 and `num_predict` 2048 are guesses that worked; they were not varied. Results at temperature 0 with
  a fixed seed were not repeated, so run-to-run determinism is unverified. Memory use was not measured.
- The qwen3-vl time includes one cold model load (34 s for the first document); gemma4 had the same cold start inside its
  1 min 48 s.

## Confidence v2: role check

Date: 2026-11-26. Code: `layout.ts`, `labels.ts`, `spans.ts`, `roles.ts`, `confidence.ts` in `packages/bench/src/extractors/ollama-vision/`.
Versions: post-processing `2` (rule table v2), prompt `2`, schema `1`; version string `prompt2-schema1-post2`
(`--prompt 1` selects the old prompt text, version string `prompt1-schema1-post2`). Synthetic set only; nothing from `bench-private/` or `private/` was read or run.

### Problem

Grounding (v1) says that a value occurs somewhere in the PDF text, not that it belongs to the field. On the synthetic set all
wrong values with confidence >= 0.8 were of that kind: an issue date copied into `serviceDate` (11 times for gemma, 2 for qwen)
and a footer sentence or "Kartenzahlung" in `paymentReference` (7 for qwen, 13 in total for gemma).

### Design

1. **Layout** (`layout.ts`). The pdfjs text items of each page (x, baseline y, width, height) are grouped into lines: items whose
   vertical extents `[y, y + height]` overlap by at least half of the smaller height form a line; lines run top to bottom, items left to
   right. Items closer than 0.35 line heights are merged into one text run (a label split into two items reads as one word), otherwise
   runs are separated by two spaces in the line text. The x position of every character is interpolated linearly inside its run
   (exact for monospaced text, a few points off otherwise); positions are used only for distances and column overlap.
2. **Labels** (`labels.ts`, data only). German and English labels per role: issue date, service date, due date, document number, net,
   tax, gross, payment reference, IBAN, VAT ID; plus labels of *other* roles that act as decoys: recipient ("Rechnungsempfänger",
   "Bill to", "Ihre UID"), other numbers (customer, order, contract, tax number, page, phone), other dates (order date, printed on),
   payment method ("Zahlungsart", "Paid by"). Matching: case-insensitive; every character that is not a letter or digit counts as a
   space (so "Rechnungs-Nr.:" matches); umlauts folded (so "Fällig" and "Faellig" are listed separately); a label must stand between
   non-letters ("Bestelldatum" does not contain "Datum"); the longest label wins where labels overlap ("Leistungsdatum" is not "Datum",
   "Kundennummer" is not "Nummer").
3. **Occurrences** (`spans.ts`). Where a value stands in a line: dates by the date patterns of the grounding code (year first, then day
   first, then month names; a later pattern never claims text an earlier one took), amounts as number tokens that are not part of a date,
   identifier or percentage, strings case-insensitively between non-alphanumerics, IBAN and VAT ID with optional spaces, dots and hyphens
   between characters.
4. **Role of an occurrence** (`roles.ts`):
   - *Same line, left:* the nearest label to the left, if the gap from label end to value start is at most 30 line heights and no other
     number or date lies between (percentage rates such as "20 %" are skipped). "Umsatzsteuer 20 % 20,00 € 120,00 €": the label governs
     20,00, not 120,00.
   - *Otherwise above, same column:* going up at most 3 line heights, the first line with a label that heads its text run (nothing but
     punctuation follows it in its run, so "Rechnungsdatum:" counts, "Rechnung Nr. RE-1" does not) and whose horizontal extent overlaps the
     value's; the one with the largest overlap if several. Other text in the value's column between label and value ends the search.
   - *Otherwise:* no label.
   - Own label: `role_confirmed`. Label of another role: `role_conflict` (supplier name: only the recipient labels count as conflict).
     No label: `role_unknown`.
   - Over all occurrences of a value the best counts: confirmed > unknown > conflict. A value without any occurrence span (split over
     items, other notation) is `role_unknown`.
5. **Cross-field rules.** (a) *Ambiguous:* a confirmed value that also stands under a different label whose field does not have the same
   value (or a decoy label) gets `role_ambiguous` (cap 0.70). An issue date and a service date on the same day, each with its own label,
   explain each other and are not ambiguous. (b) *Shared occurrence:* two fields whose chosen occurrence is the same literal position:
   if the other one is confirmed there the field is claimed (0.15), if neither is confirmed both are contested (cap 0.40). Because a
   position has one label, "claimed" can only arise from the label rule itself (the copy is then already a `role_conflict`); the contested
   case is the real use.
6. **Free text** (`documentNumber`, `paymentReference`) must look like an identifier (`looksLikeIdentifier`): at most 3 words, at most 40
   characters, at least one digit, none of `, ; ! ?` and no full stop followed by a space. "Kartenzahlung" and "Paid by card on the issue
   date." fail; "RE-2026-0001", "0315241578" pass.
7. **Reasons.** `PredictionSchema` has an optional `reasons` array per field: codes matching `^[a-z][a-z0-9_]{0,39}$`, so no value can
   be stored in it. The runner writes them into the result file for private sets too; the reports have a table "confidence reasons vs.
   correctness". Codes: `grounded`, `not_grounded`, `no_text_layer`, `role_confirmed`, `role_conflict`, `role_unknown`,
   `role_ambiguous`, `shared_occurrence`, `role_not_checked` (layout unreadable), `arithmetic_ok`, `arithmetic_failed`, `format_ok`,
   `format_invalid` (VAT shape, IBAN checksum, identifier shape), `date_order_broken`, `sign_inferred`, `value_absent`, `absent_hinted`,
   `absent_no_hint`, `required_missing`, `kind_keyword`, `kind_no_keyword`, `kind_sign_mismatch`, `tax_summary_expected`, `no_tax_summary`.

### Rule table v2 (fixed in code before the first measurement; round numbers, not fitted)

Everything not listed here is unchanged from the table above. "Grounded" is the v1 test. Values that are not grounded (text layer
present) or have no text layer keep the v1 numbers and get no role check. A cap is the minimum with the base value.

| Field(s) | Condition (grounded) | Confidence |
|---|---|---|
| issueDate, dueDate, serviceDate | role_confirmed / role_unknown | 0.95 / 0.60 |
| documentNumber, paymentReference | identifier-like and role_confirmed / identifier-like and role_unknown / not identifier-like | 0.95 / 0.60 / 0.30 |
| net, tax, gross | arithmetic failed (any role) | 0.30 |
| | role_confirmed, check passed / nothing to check | 0.97 / 0.90 |
| | role_unknown, check passed / nothing to check | 0.90 / 0.60 |
| supplierVatId, iban | valid shape / checksum and role_confirmed / role_unknown | 0.95 / 0.80 |
| | invalid: VAT shape caps 0.20, IBAN checksum 0.10 (as v1) | |
| supplierName | no recipient label next to it (role_confirmed is not possible) | 0.90 (as v1) |
| any role field | **role_conflict** | cap 0.15 |
| any role field | role_confirmed but role_ambiguous | cap 0.70 |
| any role field | shared occurrence, claimed by a confirmed field / contested | cap 0.15 / 0.40 |
| issueDate, dueDate | due before issue (as v1) | cap 0.30 |
| supplierAddress, currency, taxBreakdown, documentKind | no role check | as v1 |

Since 2026-12-17 (post-processing 5) three rules confirm a date or a gross without its label: [ADR-0059](../adr/0059-local-text-recognition-for-scans.md), section 6.

### Before the measurement: checks that changed code, not numbers

Before the model runs, the new code was run once with the *truth* of the 20 documents as the prediction (no model involved), to see
whether the labels and the layout rules recognise the correct value at its label. This found three defects, all fixed before the
measurement: a label line above that carries a value ("Rechnung Nr. RE-2026-0001") was taken as the header of an unlabelled value below it
(the "heads its text run" rule); "2026-02-01 - 2026-02-28" was read as the date "02-01 - 2026" (pattern priority); numbers of four or more
digits without grouping were split by the amount pattern. After the fixes all non-null fields with a label list were `role_confirmed`
except the two service dates at the end of a period line that were hit by the date defect. No number of the rule table was changed at any point.

### Measurements (synthetic set, 20 documents, 300 scored fields per run, 2026-11-26, Ollama 0.40.18)

Runs: **before** = prompt 1 with confidence v1 (the run of 2026-11-25 above); **new confidence** = prompt 1 with confidence v2; **new prompt + new
confidence** = prompt 2 with confidence v2. Comparing the first two isolates the confidence change, the last two the prompt change.

| | gemma4:12b before | new confidence | new prompt + conf. | qwen3-vl:8b before | new confidence | new prompt + conf. |
|---|---|---|---|---|---|---|
| weighted field accuracy | 93.4 % | 93.4 % | 93.8 % | 92.9 % | 92.9 % | 94.3 % |
| document accuracy | 100 % (20) | 100 % (20) | 100 % (20) | 95 % (19) | 95 % (19) | 100 % (20) |
| ECE | 0.067 | 0.097 | 0.102 | 0.085 | 0.093 | 0.099 |
| automation, fields, at 99.5 % | 31.9 % (102 of 300), thr 0.95 | 87.2 % (279), thr 0.50 | 89.4 % (286), thr 0.30, precision 99.7 % | 32.2 % (103), thr 0.95 | 88.1 % (282), thr 0.50 | 90.0 % (288), thr 0.50 |
| automation, documents, at 99.5 % | 100 % (20 of 20), thr 0.30 | 100 % (20), 0.30 | 100 % (20), 0.30 | 95 % (19 of 20), 0.30 | 95 % (19), 0.30 | 100 % (20), 0.30 |
| wrong values, confidence >= 0.8 | 13 | 0 | 0 | 7 | 0 | 0 |
| wrong values, confidence >= 0.95 | 0 | 0 | 0 | 0 | 0 | 0 |
| highest confidence of any wrong value | 0.90 | 0.30 | 0.30 | 0.90 | 0.30 | 0.30 |
| wrong labelled fields (of 300) | 17 | 17 | 14 | 15 | 15 | 9 |

Reading:

- **The confidence change** removes every high-confidence error on both models (13 and 7 to 0). Wrong values now sit at 0.30 or below:
  the copied service dates and payment-reference errors at 0.15 (`role_conflict`) or 0.30 (`format_invalid` or not identifier-like),
  the misread addresses at 0.25 (not grounded), the net/tax errors on till receipts at 0.15 to 0.30.
- **ECE got worse** (0.067 to 0.097, 0.085 to 0.093): the new numbers are deliberately not tuned to calibration; correct fields now sit at
  0.60 to 0.97 where v1 had 0.85 to 0.97, and the wrong ones far lower. It is a table of fixed numbers, not a calibrated probability.
- **"Automation, fields" is inflated by absent values.** The 300 fields include the 15 fields per document that are correctly *absent*
  (null, about 0.7 confidence); they count as accepted when correct. The share is therefore not "the share of values that need no review".
  The threshold fell from 0.95 to 0.30/0.50 only because there is now a clean gap between wrong and correct values on these 20 documents.
- **The prompt change** (new confidence held fixed): gemma serviceDate 9/20 to 11/20 and paymentReference 18/20 to 20/20, but one new
  error (plain-4 supplier VAT ID, shape invalid, confidence 0.20); qwen serviceDate 18/20 to 20/20, paymentReference 15/20 to 18/20,
  supplier name 19/20 to 20/20 (the last is not a field the prompt change touches: run-to-run variation, with temperature 0 and a fixed
  seed; determinism was not tested). Weighted accuracy +0.4 (gemma) and +1.4 points (qwen); document accuracy of qwen 95 to 100 %.
  gemma still copies the issue date into 9 of the 11 documents without a service date; the role check gives them 0.15.
- **Reasons vs. correctness, final configuration** (fields labelled and stated; a field has several codes; `value_absent` etc. count the
  correctly absent fields):

| reason | gemma, prompt 2: fields / correct | qwen, prompt 2: fields / correct |
|---|---|---|
| grounded | 244 / 235 | 240 / 236 |
| role_confirmed | 161 / 161 | 162 / 162 |
| role_unknown | 20 / 20 | 22 / 20 |
| role_conflict | 9 / 0 | 2 / 0 |
| shared_occurrence | 9 / 0 | 2 / 0 |
| arithmetic_ok | 76 / 76 | 74 / 74 |
| arithmetic_failed | 4 / 3 | 4 / 2 |
| format_ok | 64 / 64 | 65 / 65 |
| format_invalid | 1 / 0 | 2 / 0 |
| not_grounded | 14 / 9 | 9 / 6 |
| value_absent | 22 / 22 | 31 / 29 |
| absent_hinted | 1 / 1 | 3 / 1 |
| kind_keyword | 20 / 20 | 20 / 20 |

  `role_confirmed` was right in all 323 cases, `role_conflict` in none of 11. (`shared_occurrence` fires together with `role_conflict` here: both copies
  of one date on one position.)

**How much these numbers say.** 20 documents from one generator, one layout family per tag, 300 fields. Precision 100 % on 288
accepted fields is compatible with a true error rate of up to about 1 % (95 % upper bound by the rule of three: 3 / 288 = 1.0 %), so a
99.5 % precision claim cannot be made from this set. The role-confirmed group (161 / 162 correct, no errors) has the same limit. The labels
and the layout rules were written knowing the synthetic layouts exist (the truth-prediction check above), so this is not a held-out test of
the role check; the real documents are the test.

### Limits

- **Scans and images** have no text layer: no grounding, no role check (reason `no_text_layer`), confidence stays at the v1 ceilings (0.70 for amounts, 0.50 for the rest). An OCR pass with word boxes could feed the same role check.
- **Labels in other languages** (French, Italian, Czech, Hungarian ...): no label is found, so every value is `role_unknown` (0.60 for dates and identifiers; amounts 0.90 only if the arithmetic passes). Decoy labels are only the ones listed; a decoy that is not listed gives a false `role_unknown`/`role_confirmed`.
- **Layouts:** labels to the right of or below a value, and a label that is the heading of a block of several lines, are not understood. Several columns interleaved on one line (recipient address on the left, document data on the right, as on the synthetic invoices) work because items are separated by two spaces, but the nearest-label-to-the-left rule can pick a label of the neighbouring column on dense lines. A tax-summary table with several rows only confirms the first row below the header (another value in the column ends the search); the totals are usually labelled on their own line.
- **Values split across text items** (a date as "15", ".", "03.2026"; an IBAN in groups placed as separate items) are not found as one occurrence: `role_unknown`. The merge threshold (0.35 line heights) is a guess; character widths are interpolated.
- **Same value, many labels:** a correct value that also stands under an unclaimed label (an invoice number repeated as "Bestellnummer" of the same document) is capped at 0.70.
- A document that prints the issue date under the label "Datum" for both issue and service ("Datum der Leistung" is not in the list) will give the service date a conflict although it is right; the label list is the place to fix that.
- The `reasons` of a field say which checks fired, not how much each one weighed; the numbers in the table are not probabilities.
