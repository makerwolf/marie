# ADR-0062: Duplicate receipts: signals of different strength, computed when a receipt is read

- Status: Accepted (2026-12-19), slice 1 built
- Decided by: the main session, after the owner's request of 2026-12-19
  ("a duplicate check at the upload; identical files in any case, scans
  later, the architecture now")
- Date: 2026-12-19
- Builds on: [ADR-0013](0013-document-pipeline.md) (the pipeline names
  duplicate detection as a check), [ADR-0060](0060-reading-text-pdfs-without-a-model.md)
  (rules read text PDFs, scans and photos without a model)

## Context

A file is stored under its SHA-256 and the table `file` is unique per
organization and hash (migration 0007). `receipt.capture` therefore
recognises the same bytes since the first slice of receipts: nothing is
stored again, the result names the receipt that holds them
(`duplicateOf`), and the upload list says "Schon vorhanden" with a link.

What was missing is the same document in another file: the invoice a
supplier sent by mail and the one downloaded from the portal later (other
metadata, other bytes), a paper receipt that was photographed and later
scanned, a PDF and its print that went through the scanner. The status
`duplicate` of a receipt exists since migration 0007 and no command sets
it.

## Decision

### 1. A duplicate is a signal with a reason, not one test

Each way to recognise a duplicate is a signal of its own with a code. The
list is meant to grow:

| Signal | Rests on | Strength | Where |
|---|---|---|---|
| same file | SHA-256 of the bytes | certain | `receipt.capture`, before anything is stored (as before) |
| `same_number` | same supplier and same document number | strong | the values of the receipt |
| `same_values` | same issue date, gross total and currency; supplier not different; document numbers not different | weak | the values of the receipt |
| picture of the page (open) | a fingerprint of the rendered page | to be measured | a stored fingerprint per file |

Only the first is certain enough to act by itself. Every other signal is
shown to the person and decides nothing: two coffees of one day at one
shop are two receipts.

### 2. The signals from values are computed when a receipt is read

Nothing is stored. The values of a receipt change while it is reviewed
(a number is corrected, a reading is replaced), and a stored pair would
be stale after each change. `receipt.get` and the other commands that
return one receipt carry `duplicates`: the other receipts of the
organization, of the same direction, not rejected, that give a signal,
each with its reason. A list of receipts does not compute it.

The repository returns candidates by a wide condition (equal number, or
equal date, gross and currency); a pure function
(`packages/receipts/src/duplicates.ts`) decides the reason. A new signal
from values is a change of that function and, if needed, of the
candidate condition.

Supplier: two VAT ids decide alone; without both, the names are compared
after normalising; a receipt without either is "unknown", which does not
stand against `same_values` (a scan often yields date and amount only).

### 3. A warning, never a stop

A receipt with a signal has the check `possible_duplicate` as a warning.
It does not stop `receipt.mark_ready` or the booking. The review page
names the other receipts with links. The person sets a real duplicate
aside with the existing "Ablehnen" and a reason.

### 4. Scans and photos

A scan or photo is read by the rules since ADR-0060 slice 4 (date, VAT
id, amounts; no document number from recognised text). Against the PDF of
the same document it therefore gives `same_values`, once it is read. This
is the first answer for scans, and it rests on the reading being right.

A fingerprint of the picture would not need the reading. It belongs in a
table of its own beside `file` (file id, method, version, value), written
by a job after the capture as the readings are, and it becomes one more
candidate source and one more reason in the list of section 1. It is not
built: which fingerprint tells a second photo of one receipt from two
receipts of one shop has to be measured first (the benchmark set has
pairs of neither kind).

## As built (2026-12-20, recurring bills)

The owner (2026-12-20): a receipt of a recurring bill was warned as a possible
duplicate of the bill of another month. Two changes in `duplicateReason`:

- The same supplier and number count as `same_number` only when the issue
  dates are equal or one of them is missing. The bills of a contract often
  carry the same number every month; a second file of one document carries
  its date. A scan whose date was misread therefore no longer matches by its
  number.
- Two receipts of one receipt series (ADR-0043, ADR-0044) for different
  periods are never one document, whatever their values (a bill assigned to
  January and dated 1 February meets the series receipt of February).

A series receipt next to a captured bill of the same period is still
reported; the advice there says "Ablehnen", where "assign to the series"
would fit. Tested with unit tests of the pure comparison only.

## Open

- Setting `duplicate` as a status, with the receipt it is a duplicate of
  (a column and a change of the status trigger), instead of "Ablehnen":
  not wanted for now, "Ablehnen" is enough (the owner, 2026-12-19).
- "These two are not the same document": a stored pair that silences the
  signal for good. Until then the warning of a legitimate pair stays.
- A mark in the receipt list and a filter.
- A sign in the upload list once the reading has ended (the reading runs
  after the upload; today the signal shows on the review page).
- The picture fingerprint of section 4.
- An index for the candidate condition, if an organization grows large.
