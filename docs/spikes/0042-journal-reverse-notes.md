# Spike notes 0042: reversing a posted entry in the web app

Built 2026-12-09. Not reviewed by a tax advisor. Handbook page: [journal.md](../handbuch/journal.md).

## What was built

- Web: the button "Stornieren" on the page of a posted journal entry (`JournalDetail.tsx`, `ReverseDialog.tsx`,
  `reverseModel.ts`), for people with `ledger:post`; not on a draft, a reversal or an already reversed entry. A palette item
  "Diese Buchung stornieren". The dialog shows the counter-entry, the VAT periods, "Was sich dadurch ändert" and an optional
  "Grund"; afterwards the original has the status "Storniert" and "Storniert durch". e2e: `packages/web/e2e/journal.spec.ts`.
- Server: the read command `journal.reverse_preview` (`packages/server/src/journal-reverse-preview.ts`): blockers, own routes,
  effects, notes. `journal.get` and `journal.list` carry `reversedByEntryId`.
- Refusals: `reversal_not_reversible` (a reversal is not reversed again), `overrefund`, `settled_by_final_invoice`,
  `refund_of_cancelled_invoice` (migration `0071_refund_of_cancelled_invoice.sql`, trigger `document_payment_guard`).
- Texts of the bank, asset and receipt pages no longer say that reversing has no screen or goes "im Journal".

## What a reversal does to what hangs on the entry

| Hangs on the entry | Result |
|---|---|
| Receipt | Becomes `ready` again: editable and bookable again (`receipt.reopen` is for rejected receipts only). |
| Asset (capitalised receipt line) | Becomes void; rebooking the receipt makes a new asset. |
| Receipt of a series | Keeps its series and period. |
| Invoice payment | Reversed; the invoice goes back to partly paid or issued. |
| Refund | Reversed; the payment counts again. |
| Bank transaction | Open again; the link stays as history; the statement still cannot be discarded. |
| Settlement entry | Everything in it is undone together. |
| Depreciation | The year is planned again; later years are not checked. |
| Disposal entries | Refused (own route: undo disposal). |
| Taken-over asset, opening entries | Own route (`asset.remove_taken_over`, opening page); refused here. |
| Tax account transfer | Nothing hangs on it. |
| Tax-office payment from the bank | The transaction is open again. |
| Imported closed year | `period_closed`; never reopened. |
| Imported open year | Ordinary receipts and payments; a later import run leaves the receipt `ready`. |

## Decisions

- No date field. The reversal takes the date of the original and counts in the original's VAT period (ADR-0021: an error
  keeps the original tax point). A chosen date would not move the VAT period; it would only move the profit between years,
  and that is a tax question, still open (Q-71).
- A free-text reason, put into the description of the counter-entry ("Storno: <description> – <reason>", at most 500
  characters).
- The preview is a read command in the server package, because the answer comes from ledger, filings, assets, receipts,
  invoices and bank, which do not know each other. It decides nothing.

## Known limits

- The preview repeats the rules of the triggers; the database decides. The in-memory server does not refuse
  `overrefund`, `settled_by_final_invoice` and `refund_of_cancelled_invoice` on the real reversal and has no assets.
- `period_filed`: the preview names the first filing it finds.
- An entry without a tax line (tax-office payment, tax account transfer) can be reversed inside a submitted VAT period
  although booking there is checked; the dialog only says so (`untaxed_in_filed_period`).
- A later import run books a reversed tax-office payment again (read from the code, no test).
- Reversing the depreciation of a year while a later year stands is allowed; the dialog warns.
- A closed year has no way forward: no command reopens a year. Whether an error of a closed year may be corrected in
  the open year is a question to the tax advisor (Q-71).
- The receipt page marks a reversed booking with a note (date, link to the reversal) once the receipt is not frozen; it reads the posted reversal in `receipt.get`'s entries, so the reversed original in the list of a rebooked receipt is still not marked.
- A payment amount in the dialog is shown in the currency of the entry's first line; the dialog names the VAT period
  from the tax profile, not from a server field.
- On a phone the lines table of the dialog scrolls sideways.
- The default description of a reversal made by an agent is English ("Reversal: …").
- e2e covers a receipt, a filed period and the phone view only; settlement, depreciation, own routes and invoice
  payments have unit and db tests only; the statements "no test" above (series, opening entry, tax account transfer
  reversal) were read from code.
- Not tried by the owner on the local server; migration 0071 must be applied (`pnpm db:migrate`).
