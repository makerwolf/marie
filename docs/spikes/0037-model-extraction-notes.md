# Spike 0037: extraction by a local model and marks per field (notes)

Status: built, 2026-12-02, branches `feat/extraction-package`,
`feat/receipt-extraction` and `feat/web-extraction-marks`. Decision:
[ADR-0030](../adr/0030-model-extraction-and-confidence-on-review.md) (accepted
2026-12-02). Builds on
[spike 0009](0009-ollama-extractor.md).

**Never run against a real model in the product.** Every test uses the mock
Ollama server; the browser test uses a prepared answer of `receipt.get`.

## What was built

| Package | Contents |
|---|---|
| `@marie/extraction` (new) | The Ollama vision extractor, its prediction schema and its confidence rules, moved from `packages/bench/src/extractors/ollama-vision/` without a change of behaviour. The benchmark imports from it. `@marie/extraction/testing`: the mock Ollama server |
| `@marie/receipts` | `extraction.ts`: `proposeFromPrediction`, `fieldLevel`, the problem codes; the port for the job in `ReceiptCommandOptions`; `receipt.extract`; `receipt.store_extraction`; `receipt.get` with the model run (per field: name, confidence, level, reasons, `unchanged`) and `extractionState` |
| `@marie/db` | migration `0041_model_extraction.sql`: `extraction_run` gains the method `model`, `outcome`, `provider`, `model`, `model_digest`, `pipeline_version`, `duration_ms`; new table `extraction_field` (write-once, row security) |
| `@marie/server` | settings `MARIE_EXTRACTION`, `MARIE_OLLAMA_MODEL`, `MARIE_OLLAMA_URL` (a line at start; a wrong setting warns and leaves the provider off); `extraction-job.ts`: a queue in memory, one document at a time, writes through `receipt.store_extraction` as the person, channel `job`. The extractor package is loaded only when a provider is on |
| `@marie/web` | `ExtractionNote` for a model run (who read, how many fields to check, problems, running, failed, "Dokument lesen lassen"); `FieldMark` beside the label of each proposed field; `extractionModel.ts` (which reason is said first) |

## Decisions taken while building

- Lines are taken only when the reasons of the tax breakdown contain
  `arithmetic_ok` and not `arithmetic_failed`. The description of a line is
  the rate ("20 %"). Amounts of a credit note are made positive.
- A run that found nothing still moves the receipt to `needs_review`
  (problem `nothing_found`).
- A failure is one of seven codes (`timeout`, `provider_unreachable`,
  `provider_refused`, `provider_error`, `invalid_output`, `file_unreadable`,
  `extraction_error`). The text of a provider error is neither stored nor
  logged.
- `receipt.store_extraction` answers with the outcome and a count only: the
  audit log keeps the output of a command, and a test found the proposed
  values there in a first version.
- A mark is shown while the server says `unchanged` and the text in the
  form equals what the receipt holds. The marks of the totals appear only
  when the receipt has lines (the totals are shown as sums of the lines).
- The page says one reason per field, the first of a fixed order
  (`REASON_ORDER` in `extractionModel.ts`): what contradicts the value
  before what merely does not confirm it.

## pdfjs 5 to 6

`@marie/einvoice` uses `pdfjs-dist` 6.5.438 and the extractor used 5.x. Two
versions in one process share `globalThis.pdfjsWorker` and refuse each other
("API version … does not match Worker version …"), so the extractor now uses
6.5.438 and `@napi-rs/canvas` 1.x. The tests of the extractor and of the
benchmark pass. **The numbers of spike 0009 were measured with pdfjs 5** and
were not measured again; text and layout of real documents can come out
slightly differently.

## First run over real receipts (2026-12-02)

The extractor of the product, called directly (loopback, no server, no
database), over 22 receipts the owner chose: 16 PDF and 6 JPG, model
`gemma4:12b`, pipeline `prompt2-schema1-post2`. The script printed counts
only; no value was read by the main session.

- All 22 were read, none failed. Median about 5 s per document, at most
  10.5 s (Apple silicon laptop).
- 11 of the 22 have no text layer (the 6 JPG and 5 of the PDF): every
  field is `check` there, 8 to 13 fields per receipt.
- PDF with a text layer (11): 73 of 127 proposed fields were `supported`
  under the rule of that moment. One of them had no supported field and 9
  of 14 in `doubt`; the cause is not known.
- No lines were taken for 8 receipts (`lines_not_taken`).
- The kind was never `supported`: its highest rule value is 0.80. That led
  to the addition in ADR-0030, section 6, on the same day.
- The payment reference was never `supported` either; it has no such cap.

The owner then looked at the proposed values beside the documents on a
local page (a sample, not all of them) and found them very good. That is a
judgement, not a measurement: no count of right and wrong values per level
was taken, and a value the model left out could not be judged on that
page.

## Known limits

- Ollama on this machine or in the local network (ADR-0030, section 2;
  `network: 'private'` of the client, the benchmark keeps `'loopback'`).
  The shared range 100.64.0.0/10 (Tailscale, but also carrier NAT) is
  allowed too. The connection is plain HTTP. A host name that resolves outside the
  allowed ranges is refused only when a document is read (the run fails
  with `provider_refused`), not at start. The lookup filter has tests with
  an injected resolver, none against a real one. Never tried with an
  Ollama on another machine, and never in the Docker image.
- The provider is a setting of the installation, not of the organization.
- `receipt.store_extraction` is listed for agents and refused in its
  handler (`job_only`): the command layer cannot restrict a command to a
  channel.
- The reading of the file by the job is not in the file access log; the run
  row is its record.
- The queue is in memory: after a restart a waiting receipt stays in the
  inbox and is read by hand.
- A run that ends while the person has unsaved text in the form does not
  refill the form; saving then overwrites the proposal.
- `receipt.update`, `receipt.mark_ready`, `receipt.reject` and
  `receipt.reopen` answer without `extractionState`; the page asks
  `receipt.get` again after them.
- IBAN and payment reference are proposed and stored but the review page
  has no field for them, so no mark.
- No test goes through the real HTTP server with the job, and no browser
  test with the mock Ollama (the harness would need the job exported and a
  new dependency of the web package).
- Scans and photos get "Bitte prüfen" on every field; the note says once
  that nothing could be cross-checked.

## Tests

`packages/receipts/src/extraction.test.ts`,
`packages/db/src/receipt-model-extraction.db.test.ts`,
`packages/server/src/receipt-extraction.test.ts` (mock Ollama over the
memory server: a synthetic PDF, a credit note, a failing provider, retry, a
receipt changed meanwhile, one document at a time), and in the web app
`ExtractionNote.test.tsx`, `extractionModel.test.ts`, `ReviewMarks.test.tsx`,
`ReviewPolling.test.tsx` and one test in `e2e/receipts.spec.ts` (prepared
answer; accessibility in light and dark, German and English, phone width).
