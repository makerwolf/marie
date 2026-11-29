# Notes: bank screens

Date: 2026-11-29. Server side: [0030](0030-bank-notes.md). Decision:
[ADR-0020](../adr/0020-bank-statements-and-matching.md), section 7.

## What exists

- Settings → Bankkonten (`/settings/bank-accounts`): list, create, edit;
  shows whether a CSV mapping is saved.
- "Bank" in the navigation (`/bank`, shown with `bank:read`): head strip
  with open and prepared transactions and the period covered; upload by
  button or drop; preview (camt summary, or CSV rows with a choice per
  column); import result; list of statements with discard; list of
  transactions with state filter, search and paging.
- A transaction (side panel on wide screens, own page on narrow ones): the
  bank's data, links, suggestions with reasons, search for an invoice or
  receipt, the draft with post and discard, booking without a document
  (category, private, transfer), ignore, remove a link.
- Text from the bank is rendered as plain text; the end-to-end test feeds
  markup and a link and checks that nothing renders.
- `packages/web/e2e/bank.spec.ts` walks the whole path, keyboard only and
  at 360 px included.

## Known limits

- A bank fee is offered with the category's default tax code, which is now
  `AT:vat.input.none` (no input tax) for bank fees, insurance, interest and
  similar categories; any other category still starts with the standard rate.
  The code's source is § 12 Abs 1 Z 1 UStG; not reviewed by a tax advisor.
- Changing separator or encoding asks the server for the preview again
  (`bank_statement.preview` with both); the roles of the columns keep their
  position and new columns start as "ignore". The header-row count and the
  suggested mapping are not recomputed.
- A part payment is typed in one field above the suggestions (credits
  only); it applies to invoices, not to receipts (booked whole) and not to
  an existing entry, which the screen does not offer. The field is checked
  against what is left of the transaction, not against what is open on the
  invoice: the server refuses that case with a message.
- The transfer to a matching transaction on a second bank account has a
  component test (`bank.test.tsx`), no end-to-end test.
- The 0 % chip of the receipt review picks the purchase code of category
  `exempt`, direction `input` and rate 0, if the country offers exactly
  such a code; with none it only sets the rate.
- Not checked by hand: a person with `bank:read` but without `bank:write`.
