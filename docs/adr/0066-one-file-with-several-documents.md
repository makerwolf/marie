# ADR-0066: One file with several documents: receipts share the file, each with its pages

- Status: Accepted and built (the owner, 2026-12-20: the proposal "page ranges, no cut PDFs")
- Date: 2026-12-20
- Builds on: [ADR-0010](0010-immutability-and-audit-log.md) (nothing stored
  is changed), [ADR-0013](0013-document-pipeline.md) (the original stays
  unchanged), [ADR-0060](0060-reading-text-pdfs-without-a-model.md) (the
  rules read the text of a PDF), [ADR-0062](0062-duplicate-receipts.md) (the
  hash of the bytes finds the same file),
  [ADR-0065](0065-several-files-of-a-receipt.md) (a receipt holds several
  files; this is the other direction)

## Context

A marketplace hands over one PDF for an order that several sellers
fulfilled: every seller's invoice follows the other in the same file, each
with its own number, its own VAT id and its own page count ("Seite 1 von 2",
"Seite 2 von 2", "Seite 1 von 1"). The owner showed one such file on
2026-12-20: three pages, two invoices of two sellers, no signature, no
embedded file.

MARIE makes one receipt of a file. Such a file read as one document gives
values of two invoices mixed (of a longer one the first two pages and the
last are read), one supplier where there are two, and one amount that is on
no invoice. A scan of several paper invoices in one PDF is the same case.

Until now a file belongs to exactly one receipt
(`UNIQUE (organization_id, file_id)` on `receipt_file`).

## Decision

### 1. The file stays whole; a receipt names its pages

MARIE cuts no PDF. A link between a receipt and a file can carry a page
range (`page_from`, `page_to`, both 1-based and inclusive; both empty: the
whole file). The same file may be linked to several receipts, and to one
receipt more than once, when every link of it has a range and no two ranges
of the file overlap. Pages that no receipt names (a cover sheet, an
advertisement) are simply named by none.

Why not cut files: the original would no longer be the file of the
receipt, an upload of the same file would not be recognised by its hash, a
signature would not cover the parts, the bytes would be stored twice, and a
PDF written by MARIE from a foreign PDF is one more place where a document
can change without anybody seeing it.

A range is for PDF files only.

### 2. Splitting and the way back

`receipt.split` takes an open receipt, one of its PDF files and a list of
ranges inside the pages that link has now (ordered, not overlapping, at
least two, or one that is smaller than what the link has). The receipt
keeps the first range. Every further range becomes a receipt of its own:
same direction, in the inbox, no values. The receipt must be editable and
have no receipt series; the file must not be the one a structured e-invoice
was read from (its XML speaks for the whole document). Further files of the
receipt stay with it.

The values the receipt had were read from the mixed pages, so after a split
every part is read as a newly captured receipt is, the first part with
`replace`. The dialog says that what a person entered on the receipt is
replaced.

The way back is `receipt.merge` (ADR-0065): it moves the links of the other
receipt. Two links of one file in one receipt whose ranges touch become one
link; a link that covers the whole file again loses its range. To cut
elsewhere a person merges and splits again. `receipt.detach_file` and
`receipt.add_late_file` move a link with its range.

A booked or imported receipt keeps its files and therefore its ranges (the
guard of migration 0107). A file that was booked whole is split only after
the booking was reversed.

### 3. Reading

Every reader gets the pages of the range and nothing else: the text layer,
the text recognition, the pictures a model sees, and with an external
service (ADR-0063) only these pages leave the server. Page numbers are
counted through the pages of the receipt, as in ADR-0065 section 4; the
selection "first two and the last" is made among them.

### 4. Recognising such a file

The rules that read the text layer look at every page (up to the limit of
the PDF text reader) before values are read:

- the page counter of a page ("Seite 1 von 2", "Page 1 of 2", "1/2" beside
  such a word): a document starts where the counter says 1, when every
  page of the file has a counter;
- else the document number by its label, when every page has one: a
  document starts where the number changes.

A page without what the rule needs makes the rule say nothing. Two or more
documents found this way are a proposal (`documentRanges` of the run). With
a proposal the first reading stores no values: the receipt waits in the
inbox with the notice that the file probably holds several invoices, and
the person chooses to split as proposed, to look and set the cuts, or to
have it read as one document. Nothing is split without a click.

A file without a text layer gets no proposal; the dialog is reachable for
every PDF of more than one page.

### 5. What shows the file

- The review page shows the pages of the range, says "Seiten 3–4 von 7" and
  links the other receipts of the file. A download gives the whole file: it
  is the original.
- `receipt.get_file` gives the whole file; the files of a receipt carry
  `pageFrom` and `pageTo`.
- Capturing bytes that are stored already answers as before and names the
  receipts that hold the file. `receipt.attach_file` still refuses stored
  bytes.
- The handover package writes the file for each receipt that has a part of
  it, and the list of receipts names the pages.
- The export of a bench set leaves receipts with a range out.
- The file access log names the receipt through which the file was read.

## As built (2026-12-20)

Migration 0108 (`page_from`, `page_to` on `receipt_file`, the guard of the
ranges of one file, `extraction_run.document_ranges`); `receipt.split` in
`packages/receipts/src/commands-files.ts`; `detectDocuments` in
`packages/extraction/src/text-rules/documents.ts`; `asOneDocument` of
`receipt.extract`; `duplicateOfAll` of `receipt.capture`. On the review
page: the notice with the three choices, the dialog "Beleg teilen"
(`SplitDialog.tsx`), the viewer and the strip with the pages of the range.

Tried: the commands and guards on PostgreSQL, the way from the upload of an
invented three-page PDF to two receipts in a browser test, and the
recognition on the owner's file by a script that printed the ranges only
(pages 1 to 2 and page 3, as the file has them).

Differing from the decision:

- A receipt holds a file once. `receipt.merge` of two parts whose ranges do
  not touch is refused (`file_ranges_apart`); section 1 allowed two links.
- A link with a range can be deleted from an open receipt (two ranges that
  touch become one link), so the application role may delete from
  `receipt_file`; the guard refuses it for a link without a range and for a
  frozen receipt.
- The page does not link the other receipts of the file (no command gives
  them); the dialog names the new receipts once, after the split.
- The server gives no page count of a file; the browser counts.

Limits:

- Never tried through the server with a real file, with a real model, on a
  phone, in dark mode or in English; the dialog was seen in no screenshot;
  the sentences were not read by the owner.
- No proposal for a PDF above the page limit of the text reader (20) and
  none for a scan.
- A split sets a receipt that was ready back to "Zu prüfen".
- The in-memory store does not refuse a merge into a frozen receipt
  (PostgreSQL does).
- The handover list names the pages in English ("pages 3-4").

## Open

- One debit for several parts (a marketplace charges the order once): the
  settlement of ADR-0025 explains it by hand; it proposes no combination of
  receipts.
- A photo with two till receipts stays one receipt.
- A PDF with an embedded e-invoice is not split.
- Whether pages no receipt names should show somewhere.

## Alternatives considered

- **A new PDF per part, the original kept on a rejected receipt.** Nothing
  that reads or shows a file would change, which is much less work. Against
  it stand the reasons of section 1.
- **One receipt with one line group per invoice.** A receipt has one
  supplier, one number and one date; two sellers are two documents for the
  VAT return and the recapitulative logic of an acquisition.
- **Splitting without asking when the rules are sure.** The owner decides
  per installation later; first the proposal is seen with real files.
