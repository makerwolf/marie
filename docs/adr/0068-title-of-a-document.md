# ADR-0068: A document has a title

- Status: accepted and built (2026-12-22)
- Decided by: the owner asked for the titles of the old system, a way to
  change them, the title in the list of invoices below the customer, and a
  search that finds it, and confirmed that it is printed (section 3)
  (2026-12-22). Section 2 is MARIE's choice.
- Changes: ADR-0067 (the archive stays append-only, its title is beside it).

## Context

In sevdesk an invoice and an estimate have a heading (`header`), by default
"Rechnung Nr. <number>", often continued by the person with what the document
is about. The import never read that field. MARIE had only the introduction
(`headerText`), a text printed above the lines.

## Decision

### 1. A title of its own, beside the document

`document_title` holds at most one title (1 to 200 characters, one line) for
a document (invoice, cancellation, estimate) or an archived invoice. It is
no column of `document`: an issued document is frozen by its guard, and the
title is a name to find it by, which may change at any time. A row with an
empty title means that a person removed it; the import never fills that again.

### 2. Changed at any time

`document.set_title` and `archived_invoice.set_title` work in every state;
the drafts also take `title` in `invoice.draft.*` and `estimate.draft.*`.
A conversion or a copy of an estimate takes its title along.

### 3. Printed when there is one

The title at the moment of issuing is printed as a line below the heading
("Rechnung 2026-0001"), as in the old system. The issued PDF never changes: a
title changed later is shown in MARIE only, and the page says so. A document
without a title looks as it did. A cancellation gets no title. The e-invoice
data does not carry it.

### 4. The import

The old heading without its standard beginning ("Rechnung Nr. <number>") is
the title. When nothing is left there is no title. A heading of another shape
is taken whole. This holds for invoices of open years, estimates and the
archive.

For an import that is done, the run "Rechnungen nachholen"
(`import_draft.archive_invoices`) also adds the missing titles. It never
replaces a title that is there or was removed.

### 5. Lists and search

The lists of invoices, of the archive and of estimates show the title in a
second line below the customer. Every word of the search may also stand in the title.

## Alternatives

- **A column `document.title`**: every guard and the revision compare whole
  rows; each would need an exception for a value that is meant to change.
- **Use the introduction (`headerText`)**: it is a text, often the same on
  every invoice, and frozen with the document.

## As built (2026-12-22)

Migration 0112; commands `document.set_title`, `archived_invoice.set_title`,
`import.titles_missing`, `import.set_titles`. `printedTitle` says what the
issued PDF carries. Limits:

- The recognition of the old heading was run over the real export (shares
  only); no import and no catch-up ran with it. About one invoice in ten has
  a heading of another shape, which is taken whole, mostly with its number.
- Restoring a reopened invoice keeps a title changed meanwhile.
- Titles are not in the handover package, on the contact's page, in the mail
  text or in the bank matching.
- A layout cannot place or hide the printed title.
