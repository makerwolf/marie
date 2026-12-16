# Spike 0045: local text recognition for scans and photos (notes)

Status: built, 2026-12-16, branch `feat/local-ocr`. Decision:
[ADR-0059](../adr/0059-local-text-recognition-for-scans.md).

## How a page is read (`packages/extraction/src/ocr`)

1. The page as pixels: a PDF rendered at 2400 pixels on the longer side, a
   photo scaled down to that (`index.ts`).
2. The text finder gets the page at 1600 pixels and answers with a
   probability per pixel; connected regions become rotated boxes
   (`geometry.ts`, thresholds from the configuration file of the model).
3. Which way is up: the eight longest lines are read; when they read badly,
   the page is tried turned by 180 degrees (or 90 and 270 when the lines
   stand upright), and the best reading wins. No extra model.
4. Each box is cut out level, 48 pixels high, and read (`decode.ts`). A
   line the model is less than 50 % sure of is dropped.
5. The positions are turned back by the common slope of the long lines and
   become the same `LayoutLine` a PDF gives (`read-page.ts`).

## Measured (Apple silicon laptop, synthetic receipts)

Text recognition alone, 20 receipts of `packages/bench/fixtures/synthetic`:
does the printed value occur in what was read (names, numbers, dates,
amounts; 200 values, of which 4 are sums that are not printed)?

| Pages | Found of the 196 printed |
|---|---|
| clean | 196 |
| slanted by 2.6 degrees, blurred, uneven light, JPEG 55 | 196 |
| the same, lying sideways | 195 |
| the same, upside down | 194 |

| Runtime | Time per page (median) | Package |
|---|---|---|
| `onnxruntime-node`, 4 threads | 0.5 s | 297 MB for all platforms |
| `onnxruntime-web`, 1 thread | 2.2 s | 145 MB, 19 MB after removing the other builds |

`onnxruntime-web` with more than one thread did not run in Node and was not
looked into.

Memory of the child process at its peak: 630 MB (till receipt), 739 MB
(A4), 970 MB (photo of 36 megapixels). In the Docker image, without a
network, with all capabilities dropped and 2 GB: the till receipt in 3.0 s.

The whole chain with a real model (`gemma4:12b`), first page of each of the
20 receipts as a photo as in the second row above, 12 fields each:

| | without OCR | with OCR |
|---|---|---|
| right, "Im Dokument gefunden" | 0 | 198 |
| right, "Bitte prüfen" | 205 | 7 |
| right, "Unsicher" | 1 | 1 |
| wrong, "Im Dokument gefunden" | 0 | 0 |
| wrong, "Bitte prüfen" | 5 | 5 |
| wrong, "Unsicher" | 1 | 1 |

Three of the six wrong values are the totals of a receipt whose second page
was not in the photo. These are printed test receipts with one font; the
numbers say that the parts work together, not how real receipts fare.

## Real receipts (2026-12-16)

The 22 receipts of [spike 0037](0037-model-extraction-notes.md), `gemma4:12b`,
the extractor called directly, once with and once without the text
recognition. The script printed counts only, no value was read.

- 11 have a text layer and were not recognised; the other 11 (6 JPG, 5 PDF)
  were, none failed. Median 3.4 s per document, at most 4.3 s.
- 122 proposed values with a mark: without the recognition none `supported`,
  118 `check`, 4 `doubt`; with it 69 `supported`, 49 `check`, 4 `doubt`. The
  model read the same values both times.
- Of the 111 values other than the kind the recognition found 104; 7 it did
  not.
- 40 of the 49 `check` were found, but the rule could not confirm their role:
  mostly no known label beside them (`role_unknown`), or the same number for
  two fields (`shared_occurrence`). All 11 issue dates were found, only 2
  are `supported`: 8 have no known label beside them, and on 6 receipts the
  service date is the same date. The gross is `supported` on 3 of 11 (4
  without a known label, 3 with an ambiguous one, 1 in `doubt`).
- Whether the `supported` values are right was not counted: these receipts
  have no checked labels.

## Known limits

- Real receipts: 11 only, without a count of right and wrong. Whether
  crumpled or faded paper, handwriting and stamps were among them is not
  known.
- The thresholds of the levels were set for a text layer and are used for
  the OCR as they are; nothing is calibrated.
- A PDF with a scanned page and some digital text counts as a document with
  text: the scan in it is not read. The same holds for a text layer a
  scanner wrote, good or bad.
- The first three pages are read, as many as the model sees.
- The vision model still gets a sideways photo as it is; only the OCR turns
  it.
- A till receipt photographed from far away has small print in a large
  picture; the text finder sees 1600 pixels of it. Nothing crops the page.
- The way-up check needs lines at least three times as wide as high.
- Whether the model files are there is looked at once per process: after
  `pnpm ocr:models` the server needs a restart.
- The time on a small VM was not measured; the limit is 180 s.
- While the OCR works it takes one of the two places for child processes.
- The tests with the real models are skipped without the files
  (`packages/server/src/ocr-isolation.test.ts`).
- The text that was read cannot be seen anywhere, and no value is marked on
  the document, although the positions would allow it.
- Receipts read before are not checked afterwards; reading again does it.

## Recognised text and the tax note (ADR-0057)

A tax note ("Innergemeinschaftliche Lieferung") is read from a text layer
only. The same words in recognised text give no tax code: the text
recognition checks values, it proposes none.
