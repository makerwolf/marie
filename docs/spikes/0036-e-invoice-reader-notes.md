# Spike 0036: structured e-invoices as receipts (notes)

Status: built, 2026-12-02, branches `feat/einvoice-reader` and
`feat/receipt-einvoice`. Decision: [ADR-0029](../adr/0029-structured-e-invoices-as-receipts.md).
Nothing here was reviewed by a tax advisor.

## What was built

| Package | Contents |
|---|---|
| `@marie/einvoice` | `readEInvoice(bytes, mimeType)` (`read*.ts`): CII D16B, UBL 2.1 `Invoice` and `CreditNote`, ebInterface 4.0 to 6.1; an XML file or the XML attachment of a PDF. Never throws; answers `{ found: false }` or a `ReadInvoice` with `problems` |
| `@marie/receipts` | `structured.ts`: the shape the package needs (`StructuredInvoice`, no import of the reader) and `proposeFromStructured`; the port `ReceiptCommandOptions.readStructured`; `receipt.capture` proposes values; `ReceiptDetail.extraction` (summary) |
| `@marie/db` | migration `0040_extraction_run.sql` (write-once, row security), `PgReceiptRepository` |
| `@marie/server` | passes the reader (`structuredReader` in `commands.ts`, also for the memory server) |
| `@marie/web` | `ExtractionNote` above the fields of the review page; problem texts in German and English |

Libraries: `fast-xml-parser` (MIT; values stay strings, prefixes removed,
recognition by the namespace of the root) and `pdfjs-dist` (Apache-2.0,
legacy build in Node without a canvas; in version 6 `getAttachments()` lists
the files and `getAttachmentContent(id)` returns the bytes; only `.xml`
names are fetched, the preferred names first, at most eight).

## Sources of the element paths

- CII: the `*_uncefact.xml` samples of the XRechnung test suite
  (itplr-kosit/xrechnung-testsuite) and MARIE's own writer. The D16B schema
  itself was not opened.
- UBL: the UBL samples of the same test suite. It has no `CreditNote`
  sample; that path (`CreditNoteLine`, `CreditedQuantity`,
  `PaymentMeans/PaymentDueDate`) is covered by an own fixture only.
- ebInterface: the XSDs and sample instances in
  austriapro/ebinterface-standards. 4p0: `Tax/VAT/Item` with `TaxRate` or one
  `TaxExemption` for the whole invoice; 4p1 to 4p3: `Tax/VAT/VATItem` with
  `VATRate`; 5p0 and later: `Tax/TaxItem` with `TaxPercent@TaxCategoryCode`,
  `PrepaidAmount`, `RoundingAmount`.

A run over the downloaded samples (not committed; reported by the
implementing agent, not repeated by the main session): UBL 45 of 45, CII 41
of 41, ebInterface 19 of 19 across 4p0 to 6p1, no problems; the files of
ebInterface 1.x to 3.x are not read, as decided.

## Known limits

- ebInterface 4.x carries no VAT category: it is `null`, not guessed.
- ebInterface has no net and no VAT total of its own; both are sums of the
  breakdown, so the breakdown check cannot fail there. The gross check is
  skipped when the file has `OtherTax` or `OtherVATableTax`.
- ebInterface: tax number and buyer reference are always `null`; the reason
  of an exemption comes from the comment of the tax item (5p0 and later).
- CII dates in format 102 only; another format is a `date_invalid` problem.
- UBL notes keep the `#ADU#` style prefixes of XRechnung as written.
- A missing number or date is `null` without a problem.
- When every breakdown row has a basis of zero, no lines are proposed and no
  problem is added.
- Matching the item names to a breakdown row uses category and rate; a
  `null` category on either side matches on the rate alone.
- A credit note whose file carries negative amounts keeps them; the receipt
  check `credit_note_negative` then asks the person.
- The reader is not a validator, and nothing was tried with an e-invoice of
  a real supplier.

## Tests

`packages/einvoice/src/read.test.ts` (round trip of all sample invoices
through `writeCii` and the hybrid PDF; own fixtures per syntax and for bad
input), `packages/receipts/src/structured.test.ts`, capture tests in
`receipts.test.ts`, `packages/db/src/receipt-extraction.db.test.ts`,
`packages/server/src/receipt-einvoice.test.ts` (a hybrid PDF through the
real reader), `ExtractionNote.test.tsx`, and one e2e test in
`e2e/receipts.spec.ts` (a CII file uploaded, values and note on the review
page).
