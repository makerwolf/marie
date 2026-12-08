# ADR-0042: Draft vouchers of the old system come in as receipts in review

- Status: Accepted, built 2026-12-08
- Date: 2026-12-08
- Decided by: project owner (2026-12-08: vouchers that are drafts in sevdesk
  come in as receipts "in Prüfung" with their original file)

Amends [ADR-0022](0022-open-years-from-another-system.md) and
[ADR-0024](0024-import-in-the-web-app.md) where they skip drafts.

## Context

A voucher with status `50` is a draft in sevdesk: the person had started
it (often only uploaded the file) and not finished it. The import skipped
it with `document_draft` ("A draft is not a booking"). The person still
wants these documents in MARIE, where a receipt in review is the same
thing: a file with whatever was typed so far.

## Decision

1. Every draft voucher comes in, whatever its date (closed year, open year,
   after the cut-over). Draft invoices (status 100) and draft estimates stay
   skipped as before (`document_draft` for invoices).
2. It is made with `receipt.import_open`, always with `leaveInReview: true`,
   with the original file of the export where there is one. Never booked,
   never matched to a bank transaction, no payments, no entries. The
   reference is `voucher` with the voucher id, like every other voucher, so
   a second run makes nothing twice.
3. Lenient: whatever the draft holds is taken (supplier, VAT id, document
   number, voucher date, due date, currency, totals, lines, IBAN). A field
   that is missing or does not read is empty. Positions are used only when
   all of them read (net plus tax is gross); otherwise there are no lines
   and the totals come from the header, where they read. In a foreign
   currency the currency and the amounts of the document are kept, nothing
   is converted (as in ADR-0041 for the receipts of open years).
4. The draft is apart from the rest of the open part. It adds no row to the
   account mapping, no reason to stop (`open_category_*`,
   `open_tax_code_invalid`) and nothing to the tax profile check. A
   position takes the category and tax code of the confirmed target for its
   combination if there is one; without a target it comes in without
   category and tax code, like an asset line. A category that is not an
   active expense category of the chart, and a tax code that is not valid
   for input tax on the document's date or does not fit the line's rate,
   are left out of the line.
5. `relatesTo` (the retention of the file): the voucher date, else the day
   the voucher was created in the old system, else the day of the run.
6. A receipt is not an entry, so a closed or filed period does not refuse
   it (checked: no period check in the receipt tables; a draft of a
   closed year 2024 comes in on PostgreSQL in `import-sevdesk.db.test.ts`).
7. Report: the skip is replaced by the info reason `open_receipt_draft`
   (count of vouchers), `planned.draftVouchers` in the dry run and
   `applied.drafts` (`created`, `existing`, `refused`) in the applied
   report. The receipt page shows for every receipt of origin `import` a
   note and the SHA-256 of the original file (`receipt.get` gained
   `importedFrom.sourceSystem`).

## Fetch of the export

`fetch-export.ts` selects voucher files by `document.id` only, with no
status filter (the filter `status >= 200` applies to invoices, orders and
credit notes); so the files of draft vouchers are fetched. Whether sevdesk
lists drafts in `/Voucher` and gives them a `document` reference was not
tried against the real service.

## As built (limits)

- A draft of the direction `D` (revenue voucher) also comes in as a receipt
  in review (kind `other`), as the owner wanted every draft.
- A target of the account mapping is looked up by the combination of old
  account, tax type, tax set and rate. A draft whose combination is not in
  the mapping has no category; the person chooses it in the review.
- A draft with more than 100 positions comes in without lines.
- A draft whose file is the same bytes as another receipt's comes in
  without a file (`file_content_shared`), as for other vouchers; the order
  is by voucher id, the drafts after the receipts of open years.
- The draft step runs without the country module in plans that have no
  open-year receipts (no tax code is kept then).
- Not tried with the real export. The source system name on the receipt
  page is a fixed list (`sevdesk`); any other code shows the generic text.
- The decision list of the import draft no longer shows draft vouchers
  (they come in anyway), so a person cannot leave one out.
