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

## Without a label (2026-12-17)

Three rules of ADR-0059 section 6, measured without a model on the private
set of receipts with the booked values as labels (mostly not checked by
hand). A script took every date and every amount printed on a document as a
candidate, the wrong ones too, and counted how often a candidate that a rule
confirms is the booked value: the case of a model that names any value of
the page. The rules were chosen on the development part and then looked at
once on the held-out part. The finished code was run the same way and gave
the same shares.

| Rule | Text | Development | Held-out | Applies to (documents) |
|---|---|---|---|---|
| The only date | recognised | 98.6 % | 97.1 % | 67 % |
| The only amount | recognised | 100 % | 100 % | 20 to 22 % |
| The only amount | text layer | 98.1 % | 100 % | 4 to 9 % |
| The largest total | recognised | 100 % | 100 % | 9 to 15 % |
| The largest total | text layer | 100 % | 100 % | 5 to 6 % |

Not taken:

- The only date in a text layer: right in about three of four cases, few
  documents.
- The largest amount without a label: 53 %; printed twice as well: 94 %
  on scans, 86 % in a text layer.
- A total that also stands beside the label of the net amount: 90 % in a
  text layer.

On the 11 real scans above, with the new rules: 80 of 122 values
`supported` instead of 69, the issue date on 8 of 11 instead of 2, the gross
on 8 of 11 instead of 3. The service date stays `check` everywhere: a model
likes to copy the date of the receipt into it. Document numbers without a
label (6 of 11) are untouched.

The same run showed that the rules of before are weaker than their names: a
date beside the label "Datum" was the booked one in 69 to 76 % of the
candidates in a text layer, an amount beside a label of the gross in about
half. A model names the right candidate more often than that; how often
was not measured here.

## Known limits

- Real receipts through the model: 11 only, without a count of right and
  wrong. Whether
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

Changed by ADR-0060 slice 4 (2026-12-17): the rules state a tax note from recognised text too. The text recognition alone still proposes nothing; the rules over its
text do, with the confidence 0.8 and the reason `recognised_once`, so the mark on the tax code asks for a look as it did for a text layer. The earlier reason for leaving
it out ("the recognition checks values, it proposes none") no longer holds, because ADR-0059 section 1 changed with slice 4. Older text of this section, kept for the
record: a tax note was read from a text layer only, and the same words in recognised text gave no tax code.

## Rules over the recognised text (ADR-0060 slice 4, 2026-12-17)

The rules of ADR-0060 over the recognised text of 315 scans and photos of the development split (reviewed labels, shares only):

| Field | Right | Wrong |
|---|---|---|
| Issue date | 66 % | 0.3 % |
| Gross without the only-amount rule | 30 % | 4.4 % |
| Gross with it | 54 % | 4.8 % (the rule alone: right in 99 % of its cases) |
| Document number | 33 % | 15 % (not stated: limit 12 %) |
| VAT id of the labelled ones | 87 % | 4.5 % |

Net and tax could not be judged (where the gross was right and the net differed, the label holds no tax at all). Beside `gemma4:12b` on 100 scans the gross is the same in
53 of 54 cases and the date in 63 of 63. On the 152 scans of the held-out split (finished code): issue date 66 % right and 1.3 % wrong, gross 59 % and 4.6 %, VAT id 82 % and
13 % of the few labelled ones; the sign of an only amount was corrected in between. The decisions that follow are in ADR-0060 "As built (2026-12-17, slice 4)".

## Scaling of the boxes (2026-12-17)

Finding M-9 of the review: the page was given to the text finder with each side rounded to a multiple of 32, so x and y were scaled by different
factors (about 1 % on A4, 3 to 6 % on a long narrow till receipt), and the boxes were scaled back by width and height whatever their angle. Since this
change (`OCR_VERSION` ends in `-2`) the page is scaled by one factor, padded with white on the right and at the bottom to the next multiple of 32, and
a box whose centre lies in the padding is dropped. A unit test with fake networks checks a slanted (30 degrees) and an upright box on a page of 330 x 170
pixels: place, size and angle (the test fails with the old code).

Measured on synthetic pages only, with the real models and the box geometry of the old code ("before"), the new one ("one scale") and an exact
transformation of every box of the stretched map ("exact", corner points scaled, smallest rectangle taken again):

| Pages | Before | One scale | Exact |
|---|---|---|---|
| 20 receipts of `packages/bench/fixtures/synthetic` as PDF, clean and slanted 3, 8, 15 degrees and sideways: of 180 printed values found, in each of the 5 variants | 166 | 166 | 166 |
| 24 generated till receipts (aspect 1:4, 1:6, 1:8; slant 0, 3, 8, 15 degrees; upright and sideways): of 1104 printed lines found | 1099 | 1096 | 1100 |
| the same, upright only: mean distance of a box centre from the true one, in text heights | 0.040 | 0.034 | 0.040 |
| 1:8 upright, no slant: the same distance | 0.093 | 0.045 | 0.093 |
| the same, upright: mean error of the angle of a box | below 0.6 degrees | below 0.5 degrees | below 0.6 degrees |

Reading the table: the effect is small. On the 20 receipts nothing changes (the stretch is about 1 %). On narrow upright receipts the centres of the
boxes get closer, most for the narrowest page. The angle was already good in the old code (the model's boxes are nearly level), so the exact
transformation changes almost nothing and is no better than one scale. Sideways pages differ by a few lines in both directions (the boxes found of
vertical text change with the shape of the input, 3 of 63 lines lost at 1:8 slant 8, 1 more found at slant 15): this is noise of the finder, not a trend
that was shown. The pages are synthetic (a generated till receipt in one monospace font); real photos were not used here. The benchmark of the rules over
`synthetic` reads no image (all 20 documents have a text layer), so it does not show this change.

On real documents (the main session, 2026-12-17): the rules over the development split of the private set (reviewed labels, shares only), once with the
old and once with the new geometry. No field moved by more than 0.1 percentage points (supplier's name and currency up by that much, all others the
same), the weighted accuracy of the scanned PDFs rose by 0.2 points, and nothing fell. So the change removes the cause and neither helps nor harms the
values read from real scans in a way that can be measured.
