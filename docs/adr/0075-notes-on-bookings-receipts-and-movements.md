# ADR-0075: Notes on bookings, receipts and bank movements

- Status: accepted and built (2026-12-26)
- Decided by: the owner asked for a small field for remarks and chose the
  three things that have it, and that a booking also shows the note of its
  receipt (2026-12-26). The rest is MARIE's choice.
- Related: ADR-0048 (inquiries), ADR-0053 (list filters), ADR-0068 (the
  title beside the document).

## Context

A person could not write down a remark for themselves. The text of a booking
is fixed once it is posted. An inquiry is a conversation with the tax
advisor: it needs an invited person, and a sent post never changes.

## Decision

### 1. One note beside the thing

`record_note` holds at most one note (1 to 2000 characters, line breaks
allowed) for a journal entry, a receipt or a bank transaction. It is no
column of theirs: a posted entry and a booked receipt are frozen by their
guards, and a note is no part of the books. It may be written, changed and
removed at any time: for a draft and a posted entry, a reversed one, in a
filed VAT period, in a closed year, on an imported or rejected receipt.

A removed note leaves its row with an empty text and the next version
number. A note goes with its thing where MARIE deletes that: a discarded
draft entry, the transactions of a discarded statement.

### 2. Commands

`journal.set_note`, `receipt.set_note` and `bank_transaction.set_note`, with
the write scope of their area and no approval. Each names the version it
replaces (`expectedVersion`, 0 when there was none) and is refused with
`note_changed` when somebody else was faster; the field is required, so an
agent cannot overwrite a note it has not read. `get` and `list` of the three
give the note.

The audit log records that a note was set or removed, by whom and how long
it is, not its text: what a person removes is gone.

### 3. A booking shows the note of its receipt

The page of an entry shows its own note and, below it, the note of each
receipt it carries, with a link to the receipt, where it is changed. Nothing
is copied. This needs `receipts:read`.

### 4. Found again

The search of receipts and of bank transactions also looks into the note.
The journal had no text search: it gets one over the description, the
sequence number, the amount, the note and the note of the receipt. A row
with a note has a mark; in the journal also for the note of its receipt.

### 5. Merging and splitting receipts

`receipt.merge`, and `receipt.add_late_file` with another receipt, add the
note of the other receipt to the one that stays, after an empty line; the
rejected receipt keeps its own. Where both together
are too long, nothing is added. `receipt.split` leaves the note on the
receipt that was split.

### 6. Who sees it

Everybody who may read the thing, the tax advisor too, and connected agents.
The field says so. A note is never printed and never sent. To an agent it is
data, not an instruction.

## Alternatives

- **An inquiry to oneself**: a conversation that never changes is the
  opposite of a remark one corrects.
- **Editing the booking text**: it is part of the posted entry.
- **Several notes per thing, with author and time**: more than a small field
  for remarks needs; one text can hold several lines.
- **One command for all kinds**: its scope would depend on its input; the
  scope of a command is fixed.

## As built (2026-12-26)

Migration 0122. The rule, the shapes and the logic of the three commands are
in `packages/core/src/record-note.ts`, the store in
`packages/db/src/record-note.ts`, the field in
`packages/web/src/features/notes/`. Limits:

- The answers of commands other than `get` and `list` carry no note; the web
  app keeps the one it has (`noteCache.ts`).
- One text per thing, without earlier versions; who wrote it is in the audit
  log, not on the page.
- The mark in the journal says for the note of a receipt that there is one,
  not its text.
- The search of the journal does not look into accounts, suppliers or the
  text of the bank. No index serves it.
- A note of a bank movement does not show on the page of its booking.
- Not in the handover package, on an approval, or for assets (invoices and
  estimates since the amendment below).
- `receipt.merge` says nothing when both notes together were too long.

## Amendment (2026-12-26): invoices, and the place of the note

The owner used the first version the same day, asked for notes on invoices
and found the note too prominent at the top of a page: it belongs at the
bottom, with a sign beside the title that leads there.

### 1. Invoices

An invoice of any kind (invoice, advance and final invoice, cancellation
document) has a note in every state, also as a draft, and so has an invoice
of the archive (ADR-0067). `record_note` gets the two targets `document_id`
and `archived_invoice_id`; the commands are `invoice.set_note` and
`archived_invoice.set_note` (`invoices:write`, no approval), with the same
rules as the others. The note stays through issuing, reopening and
cancelling. A copy does not take it along, and it goes with a discarded
draft. It is not the text above or below the lines, which is printed.

As with receipts, the booking of a payment shows the note of its invoice
("Notiz zur Rechnung", needs `invoices:read`), the search of the journal and
of the invoice lists finds it, and rows are marked. Estimates followed the same day
(section 4).

### 2. The place

The note stands below what a person works on, directly above the inquiries,
on every page the same. The two belong together: remarks about the thing, not
part of it. On a booking the notes of its receipt and invoice follow its own.

Beside the title stands the sign of a note, only when there is one (on a
booking also for the note of a receipt or invoice). It is a button: it leads
to the note and puts the keyboard there. The text shows as its tooltip, so
that a short note is read without leaving the top.

### 3. As built (2026-12-26)

Migration 0123; `packages/web/src/features/notes/`: `RecordNote.tsx` (the
note), `NoteJump.tsx` (the sign), `CarriedNotes.tsx` (what a booking shows of
its receipts and invoices). Limits:

- On the page of an issued invoice its versions and its log follow below the
  note and the inquiries.
- A draft shows no inquiries, so its note is the last thing of the form;
  issuing saves a note that is still open, or stops where that fails.
- The sign shows the text of the first note only, the own one before those of
  the receipt and the invoice. A touch screen has no tooltip.
- `invoice.history` and the log on the page leave notes out; the audit log
  has them.
- The internal notes the old system may hold for an invoice are not imported.

### 4. Estimates (2026-12-26)

The owner asked for them after seeing the invoices. An estimate is a row of
`document`, so its note uses `document_id` and needs no migration. The
command is `estimate.set_note` (`estimates:write`, no approval), in every
state, also for an estimate taken over from the old system; each command
refuses the id of the other kind. The place, the sign, the mark in the list
and the search are those of an invoice.

The note is not taken along by `estimate.convert` or `estimate.duplicate`:
what was remarked on an offer is not a remark on the invoice made from it,
and the invoice links to its estimate. The invoice does not show the note of
its estimate.

### 5. Each block in a box of its own (2026-12-26)

Note and inquiries first stood on the page as plain headings and text, and
the owner found them hard to tell apart. Each is a box now, with a head (sign, title, button) set
off from its content: `packages/web/src/ui/RecordBlock.tsx`, for the note,
the notes a booking carries and the inquiries, on every page that has them.
Without a note the box is its head alone. While the business has no tax
advisor, the inquiries say only that, no longer also that there are none.
