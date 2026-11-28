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

- A bank fee is offered with the category's default tax code, which is the
  standard rate. The Austrian module has no tax code for a purchase without
  input tax (bank fees, insurance, suppliers under the small-business
  rule); the person has to set the rate to 0 % by hand. Needs a code with a
  source; it also affects receipts.
- The CSV preview rows do not change with separator or encoding; the two
  settings only take effect at import.
- A part payment cannot be entered on the screen: matching takes the
  smaller of what is open on both sides.
- The transfer to a matching transaction on a second bank account has no
  component or end-to-end test.
- Not checked by hand: a person with `bank:read` but without `bank:write`.
