# Spike 0026: Reopening issued invoices under a policy, server side

- Date: 2026-11-27
- Binding decision: [ADR-0019](../adr/0019-reopening-issued-invoices.md) (it amends ADR-0010 for issued invoices only).
- Result: an organization chooses `strict`, `until_released` (default) or `with_warning`; an issued invoice can be reopened,
  corrected and issued again under the same number; every revision is kept with its PDF; every reopening, re-issue, policy
  change and every read of an invoice file is logged. No screens yet: section 6 is the API the screens are built on.

## 1. State machine

```
 [draft] --issue--> [issued] --invoice.reopen--> [reopened] --invoice.issue (same number, revision + 1)--> [issued]
                       |                               \--invoice.reopen.cancel (the revision again, unchanged)--> [issued]
                       |--payments posted--> [partly_paid] --> [paid]      (reopening needs: no payment, posted or draft)
                       \--invoice.cancel--> [cancelled]                    (final)
```

- **How "a draft with a number" is represented.** The database status is `reopened`, a state of its own, so the guarantee "a
  draft has no number" holds for ordinary drafts exactly as before (CHECK `document_issue_fields` still demands a number only
  outside `draft`, and none inside it). A reopened document keeps its number, its sequence columns, and the snapshots, file and
  hash of the **last issued revision** until it is issued again; its header and lines are editable with the draft commands
  (`invoice.draft.update`, `invoice.validate`, `invoice.preview` work on it). It cannot be discarded (the number is consumed:
  `number_consumed`), paid, cancelled or reopened again.
- **How clients see it.** The wire `status` of a reopened invoice is **`issued`** with the new field **`reopened: true`**.
  Reason: the generated client's `invoices.state.<status>` message lookups are typed over the five states, and the screens
  are not part of this change; adding a sixth wire value would break their type check. A screen that wants the state
  reads `reopened` (and `reopenEpisode` on `invoice.get`). `invoice.list` with `status: issued` includes reopened invoices. If
  the web client later gets a message for it, `documentStatus` in `packages/invoicing/src/schemas.ts` is the one place
  to change (and `engine.ts` where the output is built).
- **Revision 1** is written by a trigger at the first issue. Every re-issue writes the next revision. Existing issued documents
  got revision 1 from the migration (tested on rows made under the schema of 0012).
- **Restoring** (`invoice.reopen.cancel`): header and lines are written back from the revision, then the status returns to
  `issued`; the trigger refuses the transition unless the content equals the revision's exactly. No revision is made, the
  episode is closed as `cancelled` and stays in the history.

## 2. The decision table

One pure function, `decideReopen` (`packages/invoicing/src/reopen.ts`), used by the commands, by `invoice.get` (the `reopen` field
the screens show) and by the tests; the database enforces the same rules by trigger, so a bug in the application cannot reopen
what the policy forbids. The first rule that applies is reported.

| Order | Condition | `reasonCode` | Error `code` |
|---|---|---|---|
| 1 | the document is a cancellation | `is_cancellation` | `wrong_status` |
| 2 | not an invoice (other types, later) | `not_invoice` | `wrong_status` |
| 3 | cancelled | `cancelled` | `already_cancelled` |
| 4 | already reopened | `already_reopened` | `already_reopened` |
| 5 | a draft | `not_issued` | `wrong_status` |
| 6 | any non-reversed payment (posted or draft), or status partly paid / paid | `has_payments` | `has_payments` |
| 7 | policy `strict` | `policy_strict` | `policy_strict` |
| 8 | policy `until_released` and the revision left MARIE | `left_marie` | `left_marie` |
| 9 | policy `with_warning`, left MARIE: allowed, `requiresReason: true`, `warning` set; a missing reason is `reason_required` | `ok` | `reason_required` |
| 10 | otherwise | `ok` | |

`reopen` on `invoice.get` is `{allowed, reasonCode, requiresReason, warning}`; `warning` is `{ "de-AT": ..., "en": ... }` or null
(MARIE's wording, a proposal, in `LEFT_MARIE_WARNING`).

## 3. What "has left MARIE" means, and its limits

Decided **on the server, per revision**, from the file access log (`document_file_left()`, used by the reopen trigger and by
`invoice.get`). The log has a `kind` per read: `view | download | agent | export | send`.

- **Left**: a file of the revision was read as `download`, `export` or `send`, or by an **agent** (any read by an actor of type
  agent counts, whatever kind it claims). The first such read (time, kind) is shown. Reads before the revision existed cannot
  exist; reads of an earlier revision never count for a later one.
- **Not left**: `view`, a read inside the application's viewer.
- **How the server tells view from download.** `GET /api/files/<id>` is a `view` and is served inline (as before). Only
  **`GET /api/files/<id>?download=1`** is a `download`: `Content-Disposition: attachment`, logged as `download`. The
  commands that hand out bytes (`invoice.get_file`, `receipt.get_file`) are a `download` for a person and `agent` for an agent.
  **The screens' explicit download button must call `?download=1`** (the invoice screen of 0025 still calls the plain URL, so
  until it is changed its "download" is recorded as a view and does not count). The complete export and the sending hook:
  `readFileContent(context, fileId, { kind: 'export' | 'send' })` exists and logs the kind; no exporter or sender uses it yet
  (the VAT return export is a computed file, not a stored one).
- **Limits.** A view response is the PDF; the browser can save it by its own means (save as, print to PDF, a copied
  URL fetched elsewhere with the session cookie). That cannot be prevented and the distinction does not pretend to: it
  separates the deliberate act (download, export, send, an agent reading it) from looking. Reading the file straight from the
  server's disk or the database is outside MARIE's log altogether (a self-hoster's own access; the audit and access logs are
  evidence for normal use, not a defence against the operator). Rows of the access log from before this migration are
  `view` (the column default); only their agent reads are recognised (by actor type). A printed or e-mailed copy made from a
  view is invisible.
- A superseded revision keeps what was true when it was reopened (`left`, `at`, `kind`), copied from the episode.

## 4. Re-issue

`invoice.issue` on a reopened invoice: the same validation as a first issue (the module's rules as of today, acknowledgements
again), **the same number** (nothing is taken from the sequence; the sequence's next value and gaplessness are untouched), the
next revision with new snapshots (organization profile and contact as they are now, tax scheme, notes, lines, totals), a new
PDF with the EN 16931 data stored write-once, the earlier revision marked superseded (when, by whom, why, the policy, whether
it had left). A failed render rolls everything back: the invoice stays reopened (tested at the database). Refused as
`nothing_changed` when nothing differs from the revision (header, lines, profile, contact, notes) or the bytes would be identical:
restore instead.

- **Printed note.** If the superseded revision **had left MARIE**, the new revision carries the note
  `AT:invoice_note.replaces_earlier_version`: de-AT "Berichtigte Rechnung. Ersetzt die Fassung vom TT.MM.JJJJ." / en "Corrected
  invoice. Replaces the version of D Month YYYY." (the issue date of the replaced revision). A MARIE proposal,
  `wordingNeedsReview: true`, kept in the country module with the other notes (`InvoiceFacts.replaces`). If it had not left, there is no
  note and the invoice looks like a first issue.
- **XML.** The EN 16931 model has a fitting element: invoice type code **384 (corrected invoice)** with the preceding invoice
  reference (BG-3: BT-25 number and BT-26 date) naming the **same number** and the date of the replaced version. It is used
  only when a released version is replaced (same condition as the note). Mustang 2.26.0 validated both revisions of such an
  invoice (the replaced one, a plain 380, and the replacing one, a 384) as PDF/A-3b and EN 16931 valid. No element is invented. Whether a corrected
  invoice with an unchanged number is the right e-invoice semantics for the Austrian tax office is open (question 3 below).
- **Issue date.** The new revision's issue date is a field like any other, editable while reopened. Default: it stays the
  original date when nothing had left MARIE (the typo case); it becomes **today** when a released version is replaced (the
  reopen command sets it, shifting the due date by the same offset). The creation date of the PDF is the day of the re-issue at 12:00 UTC (the issue
  date of a first issue), so the same snapshot re-issued on the same day gives the same bytes. Listed as a question for the tax advisor.
- Retention of the new revision's file: from its issue date, per the module (seven years). The old file keeps its own.

## 5. What is logged, and where

| Event | Audit log (hash chain) | Other |
|---|---|---|
| issue (first and each re-issue) | `invoice.issue`; output has `revision`, `number`, `contentHash`, `pdfFileId`, the notes | revision row, file row |
| reopen | `invoice.reopen`; input `reason`; output `episode` (policy in force, left MARIE with time and kind, reason, who, when) | `document_reopen` row |
| reopen cancelled | `invoice.reopen.cancel`; output `episode` with state `cancelled` | episode closed |
| re-issue | `invoice.issue` with `revision` > 1 | episode `reissued`, revision superseded (when, by whom, reason, policy, left) |
| policy change | `invoice_policy.set`; output `policy`, `previousPolicy`, `changedBy`, `changedAt` | `invoice_policy_change` row (append-only) |
| every read of an invoice or receipt file | not in the audit chain (reads never are) | **file access log**: actor, grant, channel, file, receipt or document, `kind` |

`file_access.list` has the filters `documentId`, `receiptId` and `kind` and every entry has `kind`. The policy cannot switch any
of this off: there is no setting that touches the logs, the revision rows or the triggers (tested: revisions, episodes and the
policy history cannot be updated or deleted even by the superuser, except the one supersession mark, once).

## 6. API for the frontend

Scopes: **`invoices:issue`** for `invoice.reopen`, `invoice.reopen.cancel` and `invoice_policy.set`, `invoices:read` for
`invoice_policy.get` and the new fields of `invoice.get`, `files:read` for `invoice.get_file`. No new scope: changing the policy is
as sensitive as `number_sequence.set` (which is already under `invoices:issue`) and the profile's scope `invoices:write` is a
draft-risk scope; a `settings:write` would only duplicate it. Risk: `invoice.reopen` and `invoice_policy.set` are `irreversible`
(an agent always needs a human); `invoice.reopen.cancel` is `book` (an agent needs a human unless auto-approved).

- `invoice_policy.get {historyLimit?}` returns `{policy, isDefault, history[{policy, previousPolicy, changedAt, changedBy}]}`.
  `invoice_policy.set {policy}` returns the change; `policy_unchanged` if it is the same.
- `invoice.get {id}` now also returns `policy`, `revisions[]`, `reopen`, `reopenEpisode`:
  - `revisions[]`: `{revision, isCurrent, number, issueDate, grossTotal, issuedAt, issuedBy, supersededAt, supersededBy,
    supersededByRevision, reason, policy, leftMarie{left, at, kind}, pdfFileId, structuredFileId (null: the XML is inside the PDF),
    contentHash}`. `leftMarie` of the current revision is live; of a superseded one as when it was reopened.
  - `reopen`: `{allowed, reasonCode, requiresReason, warning{de-AT, en}|null}`.
  - `reopenEpisode`: the open episode `{id, revision, reopenedAt, reopenedBy, reason, policy, leftMarie, state, ...}` or null.
  - `document.revision` (also on `invoice.list` rows), `document.reopened`.
- `invoice.reopen {id, reason?}` returns `{document, episode}`. A reason is mandatory when `reopen.requiresReason`.
  Errors: `policy_strict`, `left_marie`, `has_payments`, `already_cancelled`, `already_reopened`, `reason_required`, `wrong_status`.
  Held for an agent with `preview.wouldReopen = {documentId, number, revision, issueDate, totals, recipient, policy, leftMarie, decision, reason}`.
- `invoice.reopen.cancel {id}` returns `{document, episode}`; error `not_reopened`. Preview `wouldRestore`.
- `invoice.issue {id, acknowledgedWarnings}` on a reopened invoice: returns the document at the next revision; preview
  `wouldIssue` has `reissue`, `revision`, `replacesIssueDate`. Extra error: `nothing_changed`.
- `invoice.draft.discard` on a reopened invoice: `number_consumed`.
- `invoice.get_file {id, revision?}`: the PDF of a revision (default: the current). The HTTP byte endpoint accepts every revision's
  file id (the file locator knows them): `GET /api/files/<id>` (view) and `GET /api/files/<id>?download=1` (download).
- Texts the server supplies per locale: the reopen `warning` (de-AT, en), the replacement note (in `legalNotes[].texts` of the
  new revision), the preview consequences in English. Everything else is codes for the screen to word.

## 7. Choices

- Status representation: stored `reopened`, wire `issued` + `reopened: true` (section 1).
- Scope for the policy: `invoices:issue` (section 6). Reopen-cancel risk `book`.
- Issue date: original by default, today when a released version is replaced, editable (section 4).
- XML: type 384 with the same-number preceding-invoice reference, only for a replaced released version (section 4).
- The policy is a history table, not a column of `organization`: "default for new and existing organizations" is the absence of
  a row, and each change keeps who and when.
- The database, not the application, computes the policy in force and the left-MARIE state when a reopen is recorded; the
  caller cannot claim either.
- Command-based reads of bytes by a person count as `download`: the application's viewer uses the HTTP endpoint.

## 8. Tests

Unit: the decision table (`reopen.test.ts`). In memory with the Austrian module: policy, typo flow, download blocks, strict and
with_warning, payments, cancelled and cancellation documents, restore, nothing changed, agents held and fetching counts, audit
inputs and outputs (`invoice-reopen.test.ts`). PostgreSQL (`invoice-reopen.db.test.ts`, 17 tests): the three policies end to end;
Mustang validation of the replaced and the replacing revision (when `MARIE_TOOLS_DIR` is set); triggers (frozen columns,
a failed re-issue leaves it reopened, number constant, revisions and episodes write-once even for the superuser, forged episodes refused, issue without episode,
restore only with the revision's content); a payment (posted or draft) blocks; two parallel reopens and a reopen racing a payment
(four rounds) never both win; tenant isolation; the audit chain; the access-log filters; the migration on pre-existing rows.
HTTP and MCP (`agents.db.test.ts`): inline view versus `?download=1` in the access log, an agent's reopen held with its preview,
an agent's fetch counts, the policy change held.

## 9. Open points

- The invoice screen's download must send `?download=1`; the screens for reopening, the revisions list and the policy setting
  are to be built from section 6.
- `activitySubject` could link `invoice.reopen` to the invoice in the agent activity list (it links issue, cancel and payments).
- An export for the tax advisor and the complete export must include every revision (ADR-0019 consequences): they do not exist
  yet; the revisions and their files are reachable by `invoice.get` and the file endpoint.
- Sending by e-mail (later) must read the file with kind `send`.
- A superseded revision's `structured_file_id` is always null today.

## 10. Questions for the tax advisor (beyond Q-48)

1. A **corrected invoice with the same number** (type 384, preceding invoice = the same number and date): acceptable as the e-invoice form
   of a replacement, or must a replacing document carry a new number (and the old one be cancelled)? The statute asks that
   the number identify the invoice once (§ 11 Abs 1 Z 3 lit h UStG); two documents with one number differ in date and
   note only.
2. The **issue date** of a replacing revision: keep the original date, or today's? MARIE defaults to today when a released
   version is replaced, and to the original when nothing left. Does a different issue date on the same number matter for the
   deadline for issuing (§ 11 Abs 1 Z 1) or for the tax point?
3. Is the **definition of "left"** (a download, an export, sending, an agent's read; not a view in the application) a fair
   proxy for "reached the recipient"? A PDF saved from a view, or printed, is invisible to MARIE.
4. Must the **earlier version** be kept in a form the tax office can read without MARIE (the complete export includes all
   revisions: enough)?
