# 0028: Estimates (Angebote)

- Date: 2026-11-28
- Branch `feat/estimates`, on top of the invoices (0024 to 0027).
- Roadmap stage E: create, edit, PDF, accepted or declined, valid-until date, convert to an invoice draft.

## 1. Decisions

| Question | Decision | Why |
|---|---|---|
| Own table? | No: `document` with type `estimate`, as the data model planned | Lines, totals, snapshots, numbering, PDF and the file store are shared |
| States | `draft` → `issued` → `accepted` / `declined`; the three issued states are switched freely | A mis-click must be correctable; nothing else on the row changes, and every switch is in the audit log |
| Expired | Not stored. `expired` is derived at read time: `issued` and `validUntil` before today | A stored state would need a job, and would be wrong between runs |
| Validity | `valid_until`, default estimate date + 30 days, may be empty | [REQUIREMENTS_AT.md](../REQUIREMENTS_AT.md) 9.1: the offer binds during the acceptance period (ABGB § 862) |
| Dates | No service period and no due date: both service dates equal the estimate date | The tax rates of an estimate are those of its date; the invoice made from it computes them again for its own date |
| Number | Own series `estimate`, default `AN-{YYYY}-{seq:4}`, yearly, gapless like the others | One mechanism; the series can be changed under "Meine Firma" |
| Changing an issued estimate | Not possible. `estimate.duplicate` makes a new draft from it; the old one is marked declined by the person | Keeps what the customer received; no reopen policy needed for a document without tax effect |
| Rules checked at issue | MARIE's technical checks only (profile, contact, currency, lines, validity, tax code hints). The invoice rules of § 11 UStG are not applied | No formal content requirements for estimates were found (REQUIREMENTS_AT.md 9.1) |
| Legal notes | The notes an invoice would need (`invoiceRules.requiredNotes`), e.g. the small-business note | An estimate without VAT should say why, like the invoice that follows |
| E-invoice data | None; the PDF is a plain PDF/A | EN 16931 describes invoices |
| Converting | `estimate.convert` makes an invoice draft (lines, texts, contact), links both (`converted_to`) and marks an `issued` estimate `accepted`. Possible again for a further invoice | Data model: both documents stay independent afterwards |
| Discarding the converted draft | Removes the link (the one link that may be deleted, and only while the invoice is a draft) | Otherwise the foreign key would keep a draft from being discarded |
| Scopes | `estimates:read`, `estimates:write`, `estimates:issue`; converting needs `invoices:write` | An agent can be allowed to prepare estimates without touching invoices |
| Risk of issuing | `irreversible`, as for an invoice: an agent needs a person | It takes a number and freezes the document |

## 2. In the database (migration 0014)

- `document.valid_until` (estimates only, not before the issue date), also on `document_revision`.
- `document_guard`: an estimate can be issued; afterwards only its status moves, among `issued`, `accepted`, `declined`.
  `accepted`/`declined` are refused on every other type. Payments and reopening stay invoice-only.
- `document_link_guard`: `converted_to` from an issued or accepted estimate to an invoice draft; deletable only while the
  target is a draft.

## 3. Commands

`estimate.draft.create|update|discard`, `estimate.get`, `estimate.list`, `estimate.preview`, `estimate.issue`,
`estimate.mark`, `estimate.convert`, `estimate.duplicate`. The issued PDF is read with `invoice.get_file`; the draft preview
is also at `GET /api/estimates/<id>/preview.pdf`. `invoice.list` lists invoices and cancellations only; `invoice.get`,
`invoice.validate` and `invoice.preview` refuse an estimate id (`not_found`), and the estimate commands refuse an invoice id.

## 4. Open

- The wording of a "non-binding" clause for estimates to consumers (KSchG § 5, ABGB § 1170a) needs a lawyer; the text is typed into
  the footer. The warning when nothing on the paper says it is built (2026-12-30, [ADR-0079](../adr/0079-calculator-from-a-told-project-to-an-estimate-draft.md), slice 3).
- Sending by e-mail (with the invoices), logo.
- Retention: the estimate PDF is kept as long as an issued invoice (`issued_invoice`); whether a shorter period would do
  is not checked.
- Online acceptance by the customer and e-signature: not in the MVP.
