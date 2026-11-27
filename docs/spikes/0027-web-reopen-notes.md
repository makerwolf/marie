# Spike 0027: The screens for reopening issued invoices, and the editor's second round

- Date: 2026-11-27
- Binding decision: [ADR-0019](../adr/0019-reopening-issued-invoices.md); the server side is spike [0026](0026-invoice-reopen-notes.md).
- Branch: `feat/web-reopen`. Result: the screens for reopening, the revisions, the protocol and the policy; the editor's table, widths
  and header reworked (that part is in [0025](0025-web-invoices-notes.md), section 7).

## 1. What the screens do

Everything is driven by what the server says (`invoice.get`: `policy`, `reopen {allowed, reasonCode, requiresReason, warning}`,
`revisions[]`, `reopenEpisode`); the browser decides nothing about reopening.

- **Download versus view.** The viewer only views (`GET /api/files/<id>`, a `view` in the access log). Every explicit download
  button asks for `?download=1`: the invoice's "PDF herunterladen", each revision's download, and the viewer's own download button
  (it fetches the file again for that; the preview of a draft is no stored file and is saved as it is). The e2e tests assert the
  kinds in the access log for an invoice and a receipt.
- **The sentence before a download.** Next to the button, one calm line, no dialog: under `until_released`, when the current
  revision has not left MARIE and could be reopened now: "Nach dem Herunterladen gilt die Rechnung als herausgegeben und lässt
  sich nicht mehr öffnen." Under `with_warning` the line says that afterwards only a warning and a reason open it. Derived from
  the server's `policy`, `reopen.allowed` and the current revision's `leftMarie`; no new server field was needed.
- **"Wieder öffnen".** Shown to everybody with `invoices:issue`; enabled when `reopen.allowed`; otherwise disabled and the reason
  stands in the page in plain words (strict policy; left MARIE, with when and how; payments). A cancelled invoice, a cancellation
  document and an already reopened one say it elsewhere on the page and show no extra line. The dialog lists what happens (same
  number, earlier version kept, logged, the two ways forward), shows the policy in force with a link to the setting, and under
  `with_warning` for a released invoice the server's warning in an alert, when and how it left, the duty to send the new version,
  and a mandatory reason (the button stays disabled until there is one).
- **A reopened invoice** has the wire status `issued` with `reopened: true`, so the invoice page opens the editor for it. Banner:
  "Wieder geöffnet – Fassung N wird ersetzt. Nummer bleibt 2026-00NN.", what issuing will do, and that the earlier version left
  MARIE (new date, replacement note). Two ways forward: "Als Fassung N+1 ausstellen …" (the issue dialog says it is revision N+1 of
  the same number) or "Änderungen verwerfen und Fassung N wiederherstellen" (a confirming dialog, `invoice.reopen.cancel`). Discard
  is not offered.
- **Revisions.** A table below the invoice: number (current marked), issued when and by whom, replaced when, by which revision, by
  whom and why, the policy at the time, whether and how it left MARIE, and the PDF of each revision to view (dialog with the
  viewer) and to download.
- **List.** A reopened invoice stays under "Offen" (it is `issued` on the wire) and carries the marker "Wieder geöffnet"; an
  invoice with more than one revision shows "Fassung N".
- **Wire status.** I kept `issued` + `reopened` instead of adding a sixth status: the list's tabs and the status words read well
  with a marker, nothing in the filters needs a new tab, and no server or generated-client change was needed.
- **Protocol of an invoice.** The audited events (`invoice.history`, new) merged with the file access log of the document
  (`file_access.list` with `documentId`): created, edited while reopened, issued, reopened (reason, policy), issued again as
  revision N, restored, payments, cancelled, and viewed / downloaded / exported / fetched by an agent with the revision. Who is
  "Sie" for the signed-in person, otherwise the name the server knows (a person's name, an agent's client name).
- **The setting.** Under Einstellungen → Meine Firma: the three policies as a radio group, each with what it allows and what it
  does not, the default marked ("Standard"), the one in force marked, the sentences that apply to every policy (always logged;
  payments, cancelled invoices and cancellation documents are never reopened; an agent needs a person), the note that this is not
  tax advice and that the question is with the tax advisor, a confirming dialog and the history of changes (who, when, from, to).
- **Zugriffsprotokoll.** Einstellungen → Zugriffsprotokoll: a table of every read of a file (when, who, what: invoice and
  revision or receipt, kind, channel), newest first, with filters (invoices or receipts, kind, who, period), paged by 50.
- **Approvals.** Previews for `invoice.reopen` (invoice, recipient, total, revision, policy, whether it left MARIE, reason),
  `invoice.reopen.cancel` and `invoice_policy.set` (from, to, the tax-advice note); the agent activity links `invoice.reopen` and
  `invoice.reopen.cancel` to the invoice.

## 2. Server changes (all read-only or additive)

- `invoice.history {id, limit, beforeSeq}` (scope `invoices:read`, risk read): the audited events of one invoice with actor
  (and name), revision, reason, policy. `DOCUMENT_STORE.history`; the in-memory store has no audit log and returns nothing; the
  PostgreSQL store reads `audit_event` (edits of a draft are left out, edits of a reopened invoice are kept).
- `file_access.list`: new filters `subject` (`document` | `receipt`), `actorId`, `from`, `to`; every entry now carries
  `actorName`, `documentNumber`, `documentRevision`, `receiptLabel` for display (joins in the PostgreSQL log).
- `activitySubject` links `invoice.reopen` and `invoice.reopen.cancel` to the invoice.
- No migration. The generated client is current.

## 3. Choices and limits

- Names: the server gives names for events and for the access log; the revisions and the policy history carry only `{type, id}`,
  so another person than the signed-in one reads "eine andere Person" there (an organization has one person in practice).
- Where the editor's `p`, the divider and the rest are described: 0025.
- The reopen dialog and the revision view reuse the existing `Dialog` and `DocumentViewer`.

## 4. Tests

Component: the reopen action in its states (allowed, each disabled reason, the warning policy with the mandatory reason, the
banner and the missing discard, the revision list) and the policy setting (three policies, default marked, confirmation, history).
Database: `invoice.history`, the new access-log filters and names. e2e (`reopen.spec.ts`, own server): view versus download in the
access log, the hint, reopen, edit, issue again as revision 2 with the same number and both PDFs viewable, the protocol, a
download that ends the possibility (disabled with the reason), the setting with its confirmation and history, the warning
policy with the reason and the replacement note in the PDF text (read with pdf.js), restoring, payments, the access log page with
all its filters, an agent's held reopen and policy change with previews and approval, keyboard only and a phone. axe: zero serious
or critical violations on every screen in both languages and both themes.

## 5. Open points

- A superseded revision's `issuedBy` and `supersededBy` have no names (see 3).
- The access log page filters by "me" or everyone; a list of agents to pick from would need the grants' actor ids.
- The complete export and the export for the tax advisor (ADR-0019 consequences) do not exist yet.
