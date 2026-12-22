# ADR-0067: Documents of closed years can be found

- Status: accepted and built (2026-12-22)
- Decided by: the owner reported that invoices of the closed imported years
  cannot be found and chose to have both parts built (2026-12-22).
- Changes: ADR-0017 point 5 (now also true for issued invoices), spike 0017
  rule 19 ("issued invoices get no receipt and no stored PDF"), ADR-0053
  section 11 (receipts get a free-text search).

## Context

ADR-0017 says that MARIE shows and searches imported closed years with their
documents. Two things were missing:

- An issued invoice of a closed year came in as payment entries only. The
  invoice, its customer and its PDF stayed in the export.
- A voucher of a closed year is a receipt with the status `imported`, with
  its file. No tab of the receipt list shows that status, and receipts have
  no text search.

## Decision

### 1. An archive of invoices, in a table of its own

`archived_invoice` holds an invoice of the old system as it was read: number,
type of the old system, customer (text, and the contact when it is known),
address as printed, dates, currency, totals, lines as text and amounts, the
original PDF. A field that does not read is empty; the PDF is the record.

It is **not** a row of `document`. A document takes part in payments, VAT,
open items, numbering, cancellation and monitors, and its line needs an
account and a tax code. An archived invoice does none of that, and may be a
credit, a cancellation, in a foreign currency or without readable lines. A
table of its own cannot leak into a figure.

It is written once and never changed or deleted by a command. There is no
status "paid": the page lists the journal entries of its payments
(`archived_invoice_entry`), which the import made before.

### 2. Which invoices

Every invoice of the export that is not a draft and is dated before the first
open year, or has a payment entry in a closed year, **unless** it is a
document of MARIE (planned as an invoice of an open year, or imported as one
before). Also those without a payment, cancelled ones, cancellations and those
the import could not book. When such an invoice becomes a document in a later
run, the list hides the archived copy.

### 3. Filled by the import, and afterwards

The import run writes the archive at its end, so that every document and
receipt gets its file first. For an import that is
done, `import_draft.archive_invoices` writes the archive only, from the export
of the import draft, after checking its seal. It creates no entry, no account
and no contact, changes no year, and running it again adds only what is
missing. Repeating the whole import for this would touch open years.

### 4. Where a person finds them

- "Rechnungen" has a tab **Archiv**, with search, period and amount like the
  other tabs, and a page per invoice: the values, the PDF, the entries.
- A search on any other tab that has hits in the archive says so, with the
  number and a link that keeps the search.
- The page of an entry of such a payment links to the archived invoice.

### 5. Receipts

- Tabs **Übernommen** (status `imported`) and **Alle**.
- `receipt.list` takes `search`: every word must occur in the supplier, the
  document number or a line's description, without regard to case and
  accents; a word that reads as an amount also matches the gross total (as
  for invoices, ADR-0053 section 11).
- An empty result of a search on another tab offers to search in "Alle".

## Alternatives

- **A status `archived` on `document`**: one list and one search, but every
  reader of documents and every constraint would need an exception.
- **Income receipts of status `imported`**: no new table, but an issued
  invoice is no receipt, and it would stand under "Belege".
- **Search the journal text**: finds the number only, no customer and no PDF.

## As built (2026-12-22)

Migration 0111; commands `archived_invoice.import | list | get | get_file`,
`import_draft.archive_invoices`, `--only-invoice-archive` on the command
line; the archive-only run records no import run (its state lives in the
server's memory). Limits:

- Never run with a real export. Without the PDFs in the export
  (`--all-files`) the archived invoice has no file.
- An invoice without a readable date is not archived, only counted.
- A PDF whose bytes belong to another file is not stored a second time; the
  archived invoice then has no file.
- An archived invoice is never corrected or removed; a contact that is
  linked later does not reach it.
- Not in the handover package, not on the contact's page, not in the
  matching of the bank page.
- The offer in the import step stays when the archive refuses an invoice.
- A receipt of status `duplicate` shows in the tab "Alle" only.
