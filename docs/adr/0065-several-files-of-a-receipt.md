# ADR-0065: A receipt holds several files: pages and attachments, also added after the booking

- Status: Accepted (the owner, 2026-12-20: the proposal "several original
  files per receipt", with files added to a booked receipt from the start)
- Date: 2026-12-20
- Builds on: [ADR-0010](0010-immutability-and-audit-log.md) (nothing stored
  is changed), [ADR-0013](0013-document-pipeline.md) (the original stays
  unchanged), [ADR-0060](0060-reading-text-pdfs-without-a-model.md) (rules
  and model read one text), [ADR-0062](0062-duplicate-receipts.md) (the
  hash of the bytes finds the same file)

## Context

A receipt of two sheets photographed with a phone gives two files, and
MARIE made two receipts of them. `receipt_file` has had a `position` since
migration 0007, but every command and page used the first file only
(`receipt.attach_file` refused a second one), and a file could not be taken
to another receipt. The model and the text recognition read the first three
pages of a document: the total of a longer scan, usually on the last page,
was never read.

The import from sevdesk takes one file per voucher because a voucher there
has one document reference; files shared by several vouchers go to the first
of them, the others come in without a file. A person must be able to add
what is missing to a receipt that is booked or imported.

## Decision

### 1. The originals stay, side by side

MARIE does not merge files into a PDF. Each file keeps its bytes, its hash
(which finds a duplicate) and its retention. A receipt holds up to 20
files, in order, each with a role:

- `page`: a part of the document. Pages are read together, as one document.
- `attachment`: kept with the receipt, never read (a delivery note, a time
  sheet; its amounts would disturb the reading).

The first file is always a page: it is the document itself. An XML file is
a page only in the first place. A receipt whose values come from a
structured e-invoice keeps that file first, and every other file of it is
an attachment.

### 2. While the receipt is open: add, arrange, merge, split off

| Command | What it does |
|---|---|
| `receipt.attach_file` | adds a new file at the end, with a role |
| `receipt.arrange_files` | gives order and roles of all files |
| `receipt.merge` | moves all files of another receipt to the end of this one; the emptied receipt is `rejected` and names the one that took them (`merged_into_id`) |
| `receipt.detach_file` | makes a receipt of its own (inbox) of one file; the last file stays |

Nothing is deleted: a wrong page is split off, and the new receipt can be
rejected. A merged receipt cannot be reopened; splitting off is the way
back. A source of a merge is open or rejected, has no series and no
structured e-invoice, and has the same direction.

No value of the receipt changes through any of these. In particular
nothing is read by itself when a page is added: a reading overwrites what
a person entered.

### 3. After the booking: add only

`receipt.add_late_file` adds a file, new or all files of another receipt,
to a receipt that is booked, imported or has a booking draft, also in a
closed year. The booking rests on values, none of which changes; a better
documented booking contradicts neither the freeze of the values nor the
period lock. The database marks each such file (`added_late`, with the time
and the actor in `added_at` and the audit log), the page shows it, and the file
cannot be moved, reordered or given another role while the receipt is
frozen. The new file always goes to the end.

It is a command of its own because its risk is another one: it cannot be
taken back, so an agent needs a person's approval (`irreversible`). An
agent names a receipt it captured before, never a new file: the person who
approves must be able to look at the document.

What an e-invoice or the law asks of a record kept on paper is not decided
here: MARIE keeps what it is given, adds to it visibly, and loses nothing.

### 4. Reading several files

- The files with the role `page` are one document, its pages counted
  through.
- Where only three pages can be read (the model, the text recognition),
  they are the first two and the last. This holds for a PDF alone, too.
  Documents of up to three pages are read as before.
- The text: the text layer of each PDF, the recognised text of photos and
  scans. If any part was recognised, the whole counts as recognised text
  (the more careful rules of ADR-0060 slice 4 apply).
- A run stores which files it read (`file_ids`). When the receipt has a
  page its newest run did not read, the page says so and offers "Noch
  einmal lesen lassen". Reading again also works without a model now: the
  rules then read, with the same conditions (`replace`).

Whether "first two and last" is better than "first three" was not measured
(the benchmark set has too few long scans to say); the reason is that the
totals stand at the end.

### 5. What uses the files

The handover package has always taken all files of a receipt. The export
of a bench set leaves receipts with several pages out (a case is one
file). The log of file access names the receipt that held the file at the
time of the access.

## Not in this slice

Uploading several photos as one receipt in one step (a question at the
upload, "weitere Seite" after each photo on a phone) is slice 2. Until
then the second photo is added on the review page, or uploaded and merged.

## As built (2026-12-20, slice 1)

Migration 0107 (roles, time and mark of a late file, `merged_into_id`,
the files a run read); the commands of sections 2 and 3 in
`packages/receipts/src/commands-files.ts`; the guards are triggers, so a
booked receipt keeps its files whoever writes. On the review page: the
strip of files, "Datei hinzufügen" or "Datei nachreichen", "Dateien
ordnen", and the notice about pages not read.

Tried: all of it on PostgreSQL, the way through the pages in a browser
test, and two drawn photos read as one receipt with the real model files
of the text recognition. An agent's late file is held for approval, and
refused when it names a new file.

Limits:

- Never tried with real receipts, a real phone, a real language model or a
  screen reader; the sentences were not read by the owner.
- "First two and last" is not measured. The version text of a model run
  does not say that the choice of pages changed; the text recognition's
  does (`-3`).
- A page that could not be read is left out of the reading and still
  counts as read (`extraction.fileIds`), without a sentence on the page.
- The notice about unread pages compares with the newest run, also when
  that run failed: the failure notice then stands there instead.
- The list to take another receipt over loads up to 200 receipts per state
  and shows 50; `receipt.list` has no text search.
- A merge carries over files only: booking hints, inquiries and values of
  the other receipt stay with it.
- The receipt list does not show that a receipt has several files.
- A receipt of a series and one with a structured e-invoice cannot be
  taken over.
- A file that was added late and then the booking reversed can be moved
  like any other; its mark `added_late` stays until it goes to another
  receipt.

## Alternatives considered

- **One PDF made of the photos.** One file to show and to read, but the
  originals change, a photo uploaded twice is no longer recognised, and a
  wrong page needs a new PDF.
- **Reversing the booking to add a page.** Correct and clumsy: two more
  entries in the journal for no change of a value, and impossible for
  imported receipts and closed years.
- **Pages and attachments without a difference.** Simpler, but a delivery
  note with prices would be read as part of the invoice.
