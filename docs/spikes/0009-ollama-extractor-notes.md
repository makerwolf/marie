# Spike 0009: local vision extractor through Ollama (notes)

Date: 2026-11-25. Code: `packages/bench/src/extractors/ollama-vision/`. Measured on the synthetic set
(`packages/bench/fixtures/synthetic`, 20 documents) only; nothing from `bench-private/` or `private/` was read or run.

## Design

`ollama-vision` turns a document into page images, asks a local vision-language model for a **flat, printed-form
JSON** (strings only), and does all interpretation and all confidence computation in code (ADR-0013).

| Step | File | What it does |
|---|---|---|
| Render | `render.ts` | PDF pages to PNG with pdfjs-dist + `@napi-rs/canvas`, first N pages (default 3), long side capped (default 1600 px), all in memory. JPEG/PNG pass through unchanged if within the cap and upright, else re-encoded upright and scaled. |
| Guard + transport | `client.ts` | Loopback-only HTTP client, model checks (see "Locality"). |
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
