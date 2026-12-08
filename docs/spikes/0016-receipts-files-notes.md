# Spike 0016: receipts and files (notes)

Status: built, 2026-11-26, branch `feat/receipts-files`. Everything legal in here is unreviewed by a tax advisor.
Builds on `0010-persistence-notes.md` (unit of work, triggers), `0012-cash-basis-posting-notes.md` (posting policy),
`0015-filings-notes.md` (period lock) and DATA_MODEL 6 (`file`, `receipt`, `receipt_line`) and 8.

Goal: the foundation for incoming receipts. The original file is stored write-once, a receipt record holds its
booking-relevant data (entered by a human or an agent, no extraction yet), and booking a receipt makes a journal
entry that points back to it.

## What was built

### Packages

| Package | Contents | Why a package of its own |
|---|---|---|
| `@marie/files` | `FileStore` port, `InMemoryFileStore`, magic-byte sniffing, size limit, file-name sanitising, strict base64, `FileError`, sample bytes for tests (`@marie/files/testing`) | The port and the rules for hostile input are country-neutral and have no I/O. Core and ledger stay free of storage; receipts and any later intake (mail, folder) share the rules. |
| `@marie/storage-disk` | `DiskFileStore` (local directory) | The adapter touches the file system. Only `@marie/server` may depend on it; an S3 adapter would be a sibling `@marie/storage-s3`. Keeping it out of `@marie/files` lets the boundary check forbid `node:fs` in every domain package. |
| `@marie/receipts` | `receipt.*` commands, `ReceiptRepository` port (`RECEIPT_STORE`), `InMemoryReceiptRepository`, plausibility checks | Country-neutral domain package on top of `@marie/ledger` (it books through the ledger's posting policy). Not part of `@marie/ledger`, which stays about the books themselves. |
| `@marie/db` | migration `0007_receipts.sql`, `PgReceiptRepository`, `PgUnitOfWork(db, extraStores)` | The database package knows no storage: the composition root passes the file store in (`[[FILE_STORE, store]]`). |
| `@marie/server` | wiring, `MARIE_DEV_FILE_DIR`, `MARIE_DEV_MAX_FILE_MB` | The only place that names an adapter. |

`scripts/check-boundaries.mjs` now guards `files` and `receipts` like `core` and `ledger` (no country module, no country
vocabulary, no SQL driver), and forbids in all four: importing a `@marie/storage-*` adapter, `node:fs`, `node:net`,
`node:http(s)`, `node:child_process`. No package except `@marie/server` may depend on a `@marie/storage-*` package or an
S3 SDK.

Small changes elsewhere: `@marie/core` gained `CommandDefinition.auditInput` (see Audit below); `@marie/ledger` exports
`planBooking` (the posting step of `booking.record_expense`, extracted unchanged so `receipt.book` applies the same
rules), `NewDraft.sourceId`, the error code `unknown_receipt`; the ledger repositories write `source_id` and carry it
into reversals.

### Commands

| Command | Scope | Risk | Inverse | Notes |
|---|---|---|---|---|
| `receipt.capture` | `receipts:write` | draft | `receipt.reject` | `fileName`, `contentBase64`, optional `source` (default from the channel: `mcp`, `mail`, else `upload`) and `kind`. Result: `created`, `duplicateOf`, `receipt`. |
| `receipt.update` | `receipts:write` | draft | `receipt.update` | header fields (`null` clears) and, if given, all lines (replaced). |
| `receipt.mark_ready` | `receipts:write` | draft | `receipt.update` | refuses with the list of errors; records who and when. |
| `receipt.reject` / `receipt.reopen` | `receipts:write` | draft | each other | reason required; reopen goes to `needs_review` (`inbox` if nothing was entered). |
| `receipt.book` | `receipts:write` | draft | `journal.draft.discard` | `id`, `paymentDate`, `paymentAccount` (`bank`/`cash`/`private`), optional `supplyDate`. Creates a **draft** entry. Posting stays `journal.post` (`book`). |
| `receipt.list`, `receipt.get` | `receipts:read` | read | | `get`: files (metadata only), lines, checks, and every entry that carries the receipt. |
| `receipt.get_file` | `files:read` | read | | the bytes as base64, name, type, SHA-256. |

`files:read` is separate on purpose: giving an agent the document means giving it, and the model it runs on, everything on
it, including personal data of third parties (docs/AI.md). An agent with `receipts:write` can capture, enter data and
book without ever receiving the document back. Tested end to end over MCP: without `files:read` the tool is not in
`tools/list` and the endpoint refuses a direct call.

Existing OAuth grants do not contain the three new scopes; an agent connected before this change must be connected
again (same as with `filings:write`). The consent screen lists them from the registry.

## Status machine

```
            update                mark_ready                 book (draft entry)            journal.post
 inbox ----------> needs_review ------------> ready ------------------------> ready + draft ----------> booked
   \                 |  ^                      |  ^                                 |                      |
    \--reject--------+  \--update--------------+  \--- journal.draft.discard -------+                      |
        |                                       \--------------------- journal.reverse (posted reversal) --+
        v
    rejected --reopen--> needs_review | inbox
```

- `duplicate` exists in the enum and the `CHECK` (DATA_MODEL) but no command sets it; see "Duplicates".
- A receipt `ready` with `journal_entry_id` set is "has a booking draft". It is frozen (see below) but its status does not
  change until the entry is posted.
- `receipt.update` on a `ready` receipt returns it to `needs_review` and clears the review: data changed, nobody has
  looked at the new data. Marking ready is always an explicit act of a named actor.
- After a reversal the receipt is `ready` again with the link cleared. The reversal is visible in `receipt.get`
  (`entries`: the original and the reversal, found through `journal_line.receipt_id`). It can be edited and booked again;
  the second booking is a new entry, the first pair stays in the books.

## How `booked` stays in sync with the ledger

By **database triggers in the same transaction**, not by command code (`0007_receipts.sql`):

- `journal_entry_receipt_posted` (AFTER UPDATE, draft to posted): a normal entry books the receipt linked to it; a reversal
  releases the receipt the reversed entry had booked (`ready`, link cleared).
- `journal_entry_receipt_discarded` (BEFORE DELETE of a draft): clears the link; the receipt stays `ready`.
- `receipt_guard` accepts a status change to `booked` only if the linked entry is really posted, and `booked` to `ready`
  only if a posted entry reverses the linked one; it accepts a link only to a draft entry whose `source_type` is
  `receipt` and whose `source_id` is the receipt. A `CHECK` ties status, link and review fields together.

Why a trigger and not a step in `journal.post`: the ledger does not know receipts, and every path to a posted entry (a
future importer, plain SQL, a second command) goes through the same row update. The command layer cannot forget it. In
the same transaction means a failed posting (period closed, period filed) leaves the receipt untouched.

The in-memory repository (`InMemoryReceiptRepository`, given the in-memory ledger) applies the same rules **when the
receipt is read**, deriving the state from the entry: it cannot drift either. Both paths are tested: in memory
(`receipts.test.ts`) and on PostgreSQL (`receipts.db.test.ts`, including a draft deleted by plain SQL and a status set by
hand that the triggers refuse).

Immutability: while a receipt is `booked` or has a booking draft, nothing can be changed except status and link as above:
not the header, not the review fields, not lines (also not the rate snapshot), not files. Enforced by `receipt_guard` and
`receipt_child_guard`; the commands check first and answer with the typed error `frozen`. Lines are replaced wholesale
on update, so the rate snapshot is written by `receipt.book` after the draft is made and before the link is set.

## Storage layout and its guarantees and limits

`<root>/<organization id>/<first two hex of sha256>/<sha256>`, directories 0700, files 0400. `file.storage_key` is
`<2 hex>/<sha256>` and a `CHECK` forces it to equal the content address of the row's own `sha256`.

Guarantees (tested):

- **No user text in a path.** Organization ids must be UUIDs, keys must match `^[0-9a-f]{2}/[0-9a-f]{64}$` with the prefix
  equal to the hash's start, checked on every call including keys read back from the database. File names are metadata.
- **Atomic and never overwriting.** Temporary file in the target directory (exclusive create, 0600), fsync, `chmod 0400`,
  published with a hard link (fails if the name exists, unlike `rename`), then fsync of the directory. A reader sees
  nothing or the whole file. Concurrent uploads of the same bytes converge on one file.
- **Damage is reported, not repaired.** If the name exists with other content, `put` refuses (`blob_conflict`) and leaves
  it; `read` hashes what it read (`blob_corrupt`), and `receipt.get_file` compares against the hash and size recorded
  when the file came in. A symbolic link planted in place of a blob is not followed.
- The root must be an absolute path, a real directory and not accessible to group or others; otherwise the dev server
  does not start (it never `chmod`s a directory it did not create).
- The database refuses to change a file row (only `retain_until` moves, only later) and to delete or truncate (also for
  the owner and a superuser; the application role has no `DELETE`).

Limits:

- **Orphans.** Bytes are written before the transaction commits. A rolled-back command (the connection drops
  before the commit, a database error after the bytes were stored) leaves a blob no row refers to. It is harmless: content-addressed, and a later
  upload of the same bytes reuses it (tested). **Garbage collection is open**: a job that lists blobs, finds those without
  a `file` row older than some grace period, and removes them. Never delete a blob a row refers to.
- The reverse, a row without bytes (disk restored from an older backup than the database), is reported by `get_file` as
  `blob_missing`; uploading the same document again puts the bytes back (tested) without creating a second receipt.
- **Backup.** The database and the file directory are two things and must be backed up together. Neither is consistent
  without the other: a database newer than the files gives `blob_missing`, files newer than the database give orphans.
  Nothing in MARIE checks this yet (a fixity job comparing every `file` row with its blob would).
- One host, one disk, hard links needed (every common Linux and macOS file system; not some network or FAT file systems).
  No encryption at rest (use an encrypted volume), no quota, no replication.
- `read` loads the whole file (at most the size limit) into memory. Streaming is for the HTTP download slice.
- Reads of documents are not audited: the audit chain holds commands that change state, and reads go to an access log
  that does not exist yet (docs/AI.md 2.5). Handing a document to an agent is exactly the access that should be logged.
  **Open, and arguably before agents get `files:read` in real use.**

## Duplicates

Rule: the **same bytes in the same organization never create a second receipt**. `receipt.capture` hashes the content;
if the hash is known, nothing is stored, the result is the existing receipt with `created: false` and `duplicateOf`.

Chosen over "a second receipt row with status `duplicate`" because:

- `file` is unique per `(organization_id, sha256)` (DATA_MODEL: "hash is also the duplicate key") and a receipt row needs
  its file; a duplicate row would need a second file row with the same hash or a file shared by two receipts.
- The audit trail stays honest in the place that records events: the attempt **is** audited (who offered the bytes again,
  when, through which channel, with the outcome `created: false`, `duplicateOf`), so nothing is lost, and the receipt
  list does not fill up with copies someone has to dismiss.
- The status `duplicate` stays for the case where content differs but a person or later extraction decides it is the
  same document (a re-scan, a PDF and its XML twin). That needs a command and a link to the original
  (`duplicate_of_receipt_id`), which is a later slice.

Same bytes in two organizations are two files and two receipts (the key includes the organization). Concurrent captures
of the same bytes converge on one receipt (`INSERT ... ON CONFLICT DO NOTHING` waits for the first transaction); tested
with six at once.

## Retention

`file.retain_until` comes from the country module (`retention.retainUntil('receipt', date)`), never from a constant here:

- at capture: with the capture date;
- at `receipt.update` with an issue date: with the issue date;
- at `receipt.book`: with the latest of payment date, issue date and end of the service period.

It is only ever moved **later** (repository: `retain_until < new` in the `UPDATE`; database: trigger). Deleting after the
retention period is not built; the schema has no delete path.

## Hostile uploads

Decided in `@marie/files`, from the bytes, never from the name or a claimed type; nothing is parsed, rendered or run on
the server.

- Allowed: PDF (`%PDF-` at offset 0), PNG, JPEG (signature), XML (valid UTF-8 head, no NUL, optional BOM, declaration,
  comments, then a root element). Everything else: `unsupported_file_type`. So an executable, ZIP/Office file, HTML, script
  or text file named `invoice.pdf` is refused.
- XML: refused when it has a DOCTYPE or ENTITY declaration (entity expansion, external entities), an
  `xml-stylesheet` instruction, or a root element `html`, `svg`, `script`, `xsl:stylesheet`/`xsl:transform`, `xhtml`,
  `xs:schema`. E-invoice formats (CII, UBL, XRechnung) need none of these.
- Size: default 20 MB (`maxFileBytes`, `MARIE_DEV_MAX_FILE_MB`), checked on the base64 text before decoding (no allocation
  for an oversized upload); empty files refused; base64 must be strict (no whitespace, no URL alphabet).
- Name: directory part cut, control characters and invisible formatting characters (bidi overrides, zero-width) removed,
  whitespace collapsed, leading dots dropped, at most 200 characters, never empty.
- **Not covered**: a file that starts like a PDF can still be a malicious PDF; a JPEG/PNG can still have a crafted body; an
  XML file is only checked at its head. Parsers (PDF, image, XML, later OCR) belong in isolated services; that service
  is not built. Anything that later serves these bytes to a browser must send `Content-Disposition: attachment` and
  `X-Content-Type-Options: nosniff` and use the stored (sniffed) type.

## Audit

The audit chain is kept for the whole retention period and can never shrink, so a document must not be copied into it.
`CommandDefinition.auditInput` lets a command say what is recorded: `receipt.capture` records name, source, kind, size
and SHA-256, not the base64. (The pending-action store is not affected: `receipt.capture` is a `draft` command and is
never held.) Agents' `receipt.capture` is therefore auditable by hash and not replayable from the log; the bytes are in
the file store.

## Booking details

- `receipt.book` calls `planBooking` (the same code as `booking.record_expense`, kind `expense_paid`): tax profile of the
  payment date, tax codes of the date the country module names, input VAT only where the scheme and code allow,
  reverse charge posts the tax owed. Warnings are returned.
- Lines carry `receiptId`; the entry has `source_type = 'receipt'`, `source_id = receipt id`. The VAT return's drill-down
  therefore reaches the receipt through the journal line (tested with a 20 % line and a reverse-charge line).
- `rate_bp_snapshot` per receipt line is the rate the posting applied.
- Supply date: input, else end of the service period, else issue date.
- **Credit notes**: booked, with negated net and tax (the posting policy takes negative lines: sign-consistent, rounding
  symmetric). Convention: the credit note's amounts are entered **positive** (the amount credited); a negative amount on a
  `credit_note` is an error at `mark_ready`. The entry is dated by the payment date, i.e. the date the refund or credit
  settled; the credit note's own date matters for the tax point only through the supply date. Whether that is how a
  credit note must be treated for VAT is a question for the tax advisor.
  **Changed 2026-11-29 (ADR-0021):** `receipt.book` passes the issue date as invoice date. The tax point of an ordinary
  purchase is the later of invoice date and payment date (Q-04); a credit note is a change of the consideration and
  falls into the period of the change: the later of its date and the refund, for reverse charge and acquisitions its
  own date. The supply date still selects the rate (UStR Rz 2385), no longer the tax point of a credit note.
- Only the base currency can be booked; another currency is an error at `mark_ready` ("only EUR for now").
- Checks (`receipt.get` returns them): errors block `mark_ready`: no issue date, no currency, foreign currency, no lines,
  a line without category or tax code or with zero net, net and tax with different signs, negative credit note. Warnings
  never block: totals that differ from the lines by more than one minor unit per line, missing supplier or document
  number, due date before issue date.

## Security decisions, in one place

1. Document access is a separate scope (`files:read`) and `receipt.get` never returns bytes or storage keys.
2. Type from content; a small allow list; no parsing; names are metadata.
3. No user text in paths; validated hex and UUIDs; link-based publish; no overwrite; 0700/0400; root permissions checked.
4. Tenant isolation: `organization_id` on every row and in every foreign key (receipt to file, line to account, journal
   line to receipt, receipt to entry), forced row-level security; tested with attempts to cross organizations by SQL and
   by command.
5. Documents never enter the audit chain; only their hash.
6. A booked receipt and its files cannot be changed by anyone, also not by the owner role; files are never deleted.

## Not built

Extraction, OCR, any model call; e-invoice parsing (XML is only stored); contacts (supplier is text); mail or folder
intake; an HTTP upload or download endpoint and UI; sevdesk import; fixed assets and private share on lines; partial
payments (one receipt, one payment date); income-side documents; deleting files after retention; S3; a second file per
receipt (derived files, the schema allows `position` > 1); `duplicate` as a decision; garbage collection of orphans; a
fixity check; an access log for document reads.

## Open points

1. **Garbage collection** of orphan blobs (above).
2. **Backup and restore** of the file directory together with the database, and a fixity check.
3. **Access log** for `receipt.get_file` (and later downloads).
4. **Dev database**: `pnpm db:migrate` must be run once before the dev server starts again; the start-up check refuses
   a schema without 0007 (not done here: the dev database was not touched).
5. Receipt `paymentHints` are stored but not used: `alreadyPaid` could propose the payment account.
6. `receipt.update` replaces all lines; for a receipt with many lines a line-level command may be better for agents.
7. `receipt.capture` takes the document as base64 inside the call. For documents near the limit that is awkward over MCP;
   an upload endpoint (HTTP) with the same sniffing is the next intake step.
8. The in-memory receipt repository derives state per read; fine for tests, not a model for a second database adapter.
9. The foreign key `journal_line.receipt_id` is added `NOT VALID` so the migration cannot fail on a database where an
   agent had put a made-up receipt id on a draft line before this slice (it could: the column was a plain uuid and
   `journal.draft.create` accepts `receiptId`). New and changed rows are checked. A `VALIDATE CONSTRAINT` can be run once
   the data is known to be clean.
10. A receipt in `ready` with a booking draft cannot be rejected or edited; to change it the draft must be discarded first.
    That is deliberate (the draft is a promise about the figures) but could be offered as one command.

## Questions for the tax advisor (nothing here encodes a legal fact)

1. Retention: the country module's `retainUntil` takes one date. Which date starts the period for a received document:
   the document date, the end of the year of the booking, or the payment? This slice moves the end later when any of
   issue date, service end or payment date gives a later result. Is that a safe reading, or too long or too short?
   Does the extension for pending proceedings need to be modelled (a legal hold that blocks deletion)?
2. Is storing a received PDF as the original and a later derived file enough as the "scan" for the retention rules
   (REQUIREMENTS_AT 7.3/7.4), including that the original is never changed? What must be recorded about how the
   document came in (channel, who, when) beyond what the audit chain and `file` row hold?
3. Credit notes: is booking a received credit note as the reverse of the expense, at the date of refund or settlement,
   with the tax point of its own supply date, right for a cash-basis taxpayer? (Since 2026-11-29 the tax point is the
   date of the change, ADR-0021; which date that is stays open, Q-37.) What if it is settled against another
   invoice and no money moves?
4. A receipt that is "already paid by card or cash" (payment hints): is the payment date for the cash-basis entry the
   document date, or must it be the booking on the card statement?
5. Is a receipt with several lines of different tax codes (supermarket) best booked as one entry per receipt, as here, or
   one per tax rate?

## Receipt series made in MARIE (ADR-0044, slice 1, server side; migration 0069)

Built: a series can be made in MARIE (`receipt_series.create`, `update`, `set_template`, `remove_template_version`), with a kind (`per_period`,
`standing`), a first period and versions of the template valid from a date. `receipt_series.create_receipt` makes the receipt of a period
(origin `series`, no file, `needs_review` for both kinds until Q-70 is answered); the job of the server (`packages/server/src/receipt-series-job.ts`,
actor `receipt-series-job`, channel `job`) makes every due period at the start and then every hour, 24 periods per series per run at most. Periods
are computed from the first one (day of month kept, clamped), see `packages/receipts/src/series-periods.ts`.

Known limits:

- The job lists series through `receipt_series_schedule()` (SECURITY DEFINER, two ids); a run is not coordinated between servers beyond the row lock of the
  series and the unique index on (series, period): two servers at once end with one receipt per period.
- A document of a template version is logged in the file access log under its series (`receipt_series_id`), not under the version.
- Bytes that belong to a receipt, a series or a version already are not stored twice: a version then has no document (`fileShared`).
- Retention: the retention date of the documents of a series moves forward with each receipt made (to the period's date by the country module, or
  today's where the module cannot answer); it is not moved when a receipt of the series is captured or edited by hand.
- A template line is checked for an existing, active expense account when the template is saved, not when a receipt is made later (the receipt's own
  checks catch an archived account in review). Tax codes of template lines are not checked at all before the receipt is reviewed.
- `receipt.get` does not carry the period of a receipt; `receipt_series.get` does (`receipts[].seriesPeriod`, `periods[]`).
- A series whose last receipts are all unpaid is not named anywhere yet (slice 3); no bank proposal (slice 2).
