# ADR-0043: Recurring vouchers of the old system become receipt series

- Status: Accepted, built 2026-12-08
- Date: 2026-12-08
- Decided by: project owner (2026-12-08: the imported bookings shall show
  their link to the recurring vouchers of sevdesk); the model below was
  chosen by the main session and reported to the owner

Amends [ADR-0022](0022-open-years-from-another-system.md) and
[ADR-0042](0042-draft-vouchers-come-in-as-receipts-in-review.md) where
they treat a voucher of type `RV` like any voucher.

## Context

sevdesk has "wiederkehrende Belege". In the export (structure and shares
looked at on the real export, no record values):

- A voucher of type `RV` is a template: no payment, no pay date, no paid
  amount, whatever its status. It carries the interval (ISO 8601, monthly
  and yearly seen), a start date, sometimes an end date, positions, the
  supplier and a file.
- The vouchers made from it are ordinary vouchers whose `origin` points at
  the template. Every template of the export has such vouchers. None of
  them has a file of its own; they carry the supplier and the gross of the
  template.

The import ignored `origin` and treated the template like a voucher
(flagged `voucher_recurring`, with the question whether it is a booking).
A template of an open year or in draft status could so come in as a
receipt, although nothing was ever paid on it. The receipts made from a
template showed no connection to each other and no document.

## Decision

1. MARIE gets a **receipt series**: name, supplier, description, interval
   in whole months, start, optional end, optionally one document (the file
   of the template, typically a contract). A receipt belongs to at most one
   series (`receipt.series_id`). A file belongs to one receipt or one
   series.
2. A series is a grouping and a place for the shared document. It books
   nothing and creates no receipts. Series come from the import only;
   creating one by hand and making receipts on a schedule are not part of
   this decision.
3. Import: a template is never a receipt, an open-year candidate or a
   draft. It becomes a series when at least one voucher made from it comes
   in and at least one such receipt exists in MARIE; the receipts are
   linked afterwards, also those of an earlier run. An interval that is not
   a whole number of months leaves the series out (flagged).
4. The link is set once on an imported receipt in any status and is never
   changed; a series is written once.
5. The web app shows the series on the receipt, marks receipts of a series
   in the list, and has a page per series (head, document, its receipts)
   and an overview. Reading the document of a series is written to the
   file access log.

## Alternatives not taken

- Copy the template's file onto every receipt made from it: a file belongs
  to one record, and fifty copies of a contract say less than one link.
- Keep the template as a receipt and link the others to it: it is no
  booking and would stand in lists and totals as an unpaid receipt.

## As built

Migration 0068; commands `receipt_series.import`, `.import_link`, `.list`,
`.get`, `.get_file`; rules in
[spike notes 0017](../spikes/0017-import-sevdesk-notes.md), "Recurring
vouchers". A dry run against the real export plans every template as a
series (2026-12-08).

Limits:

- Never applied to a database with the real export; the pages were not
  looked at by eye or on a phone and have unit tests only (no e2e: the
  harness cannot make a completed import run).
- A series cannot be made, edited or deleted; no receipts are made from it.
- The document of a series is read through the command (base64), not
  through the file route; the access log's subject filter has no choice
  for series.
- Vouchers that carry a recurring start date but no `origin` (a share of
  the ordinary vouchers) join no series; what they are was not looked at.
- The series name is "supplier – description" of the template.
