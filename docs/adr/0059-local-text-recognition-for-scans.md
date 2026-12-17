# ADR-0059: Local text recognition checks what the model read from a scan or photo

- Status: Accepted (2026-12-16), built 2026-12-16. Section 1 changed by [ADR-0060](0060-reading-text-pdfs-without-a-model.md) slice 4 (2026-12-17): the recognition also runs without a model and its text is read by rules.
- Decided by: the owner (that it is built, and that the model files are
  fetched at installation and not kept in the repository); the rest by the
  main session
- Date: 2026-12-16
- Builds on: [ADR-0013](0013-document-pipeline.md) (OCR and extraction are
  two things), [ADR-0030](0030-model-extraction-and-confidence-on-review.md)
  (confidence and levels), [spike 0039](../spikes/0039-pdf-isolation-notes.md)
  (hostile files in a child process)
- Measurements: [spike 0045](../spikes/0045-local-ocr-notes.md)

## Context

The vision model proposes the values of a receipt, and MARIE checks each
value against the text of the PDF. A scan or a photo has no such text, so
every field of it carries "Bitte prüfen", right or wrong. In the first run
over real receipts that was half of them. A mark that stands everywhere
says nothing.

## Decision

### 1. A second, independent reading, not a better first one

The text recognition (OCR) reads the page and gives lines of text with
their positions, in the shape of a PDF text layer. The existing rules
(does the value occur, does it stand beside the label of its field, do the
sums add up) then work on it unchanged. The model still gets the picture
alone and is not told what the OCR read: two readings that know of each
other would confirm each other's mistakes.

It runs only when extraction is on, and only for a document without usable
text. It never proposes a value and never fails a run: when it cannot read,
the document stays unchecked, as before.

**Changed by ADR-0060 slice 4 (2026-12-17).** "It never proposes a value" and
"only when extraction is on" no longer hold. The recognition now also runs
without a model, for every photo, scan and PDF without usable text, and the
rules of ADR-0060 read values from its text (with a lower confidence: no
document number, an unprotected value at most 0.8). Why the check of a model
stays independent: the model is never told what was recognised, and the
rules and the model read the same text only in the merge, not before. It
still never fails a run of a model: when it cannot read, the model's values
stand unchecked, and the rules give nothing. The rest of this ADR (what a
match and a miss mean, the models, the files) holds.

### 2. What a match and a miss mean

| The OCR | Reason code | Effect |
|---|---|---|
| read the value too | `ocr_grounded` | the same rule values as a text layer: "Im Dokument gefunden" when the label fits |
| did not read it | `ocr_not_found` | the values of an unchecked document: "Bitte prüfen", not "Unsicher" |
| read nothing, failed, or is not installed | `no_text_layer` | as before |

A miss is weaker than in a text layer. The text layer is the document
itself; the OCR makes mistakes of its own, so a value it did not find is
unconfirmed, not contradicted.

### 3. PP-OCRv5 through WebAssembly, inside the server's child process

- Models: PaddleOCR PP-OCRv5 mobile, text finder and the recognition model
  for Latin script (Apache-2.0, 4.8 MB and 8.0 MB). They know ä ö ü ß € and
  the letters of the neighbouring languages.
- Runtime: `onnxruntime-web` (MIT), its WebAssembly build, one thread. No
  native library per platform; a hostile picture meets a sandboxed runtime.
- The steps between the two networks (finding boxes, turning the page
  upright, cutting out lines, decoding) are MARIE's own code in
  `packages/extraction/src/ocr`.
- It runs in the single-use child process of spike 0039, with a memory
  limit of its own (`MARIE_OCR_MEMORY_MB`, default 1280) and 180 s.
- No service, no container, no Python, no connection while it reads.

### 4. The model files are fetched at installation

They are not in the repository (the owner's choice: 13 MB for good in the
history). `packages/extraction/ocr-models.json` names each file with a
fixed revision on Hugging Face, its size and its SHA-256;
`scripts/fetch-ocr-models.mjs` fetches and checks them. The Docker image
does it in a build stage of its own, which is repeated only when the list
changes. A development checkout runs `pnpm ocr:models` once.

Without the files everything else works. The server says so at start, and
the page "Belegerkennung" says it to the person.

### 5. What is kept

The version of a run names the OCR (`…-ocr:ppocrv5-latin-mobile-1`). The
text it read is document content: it is used in memory and neither stored
nor logged.

### 6. Without a label (2026-12-17)

A value is confirmed by the label of its own field beside it. A till receipt
prints its date without one, so on real scans most dates and totals stayed
"Bitte prüfen" although they were found. Three rules were added:

| Field | Confirmed without its label when | Where |
|---|---|---|
| Date of the document | it is the only date on the document | recognised text only |
| Gross | it is the only amount of money (two decimals) on the document | recognised text and text layer |
| Gross | it stands beside its label and also beside a tax label or a way of paying, is the largest amount, and net and tax (both printed, not zero) add up to it | recognised text and text layer |

The first two give the reason `only_on_document`, the third
`largest_amount` in place of `role_ambiguous`. A failed sum, a broken order
of dates and the label of another field still win. The measurement, and the
rules it spoke against, are in
[spike 0045](../spikes/0045-local-ocr-notes.md#without-a-label-2026-12-17).

## Consequences

- A scan is marked like a PDF: what is confirmed is quiet, and the marks
  point at what needs a look.
- "Im Dokument gefunden" on a photo rests on two readings of one picture. A
  smudged digit that both read the same wrong way is confirmed wrongly. The
  arithmetic check and the person remain.
- An image build needs Hugging Face to be reachable when the stage is not
  cached; without it the build fails after three attempts.
- The image grows by about 32 MB. The child needs up to about 1 GB while it
  reads a very large photo.

## Alternatives considered

- **The same models in a Python container with PaddleOCR** (the earlier
  plan in ARCHITECTURE.md): the original pre- and post-processing, but a
  second service with several hundred MB of dependencies for work that
  takes a few seconds per receipt.
- **`onnxruntime-node`:** about four times faster, but a native library of
  25 to 48 MB per platform in a package of about 300 MB. The reading runs
  beside the model, which takes longer anyway.
- **Tesseract (WebAssembly):** models as an npm package. Not measured; it
  expects level, evenly lit pages, and half of the cases are photos.
- **PP-OCRv6 small:** newer and more accurate by its makers' figures, but
  more than twice the size; the synthetic receipts left nothing to gain.
  Changing is a new list of files and a measurement.
- **Give the OCR text to the model as well:** may help a small model, but
  takes away the independence the check rests on.
- **Extraction from the OCR text without a vision model:** would serve
  people without a machine for Ollama. A step of its own; the port allows
  it.
