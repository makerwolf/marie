# Notes: the overview

Date: 2026-11-29. Neighbours: [0031](0031-web-bank-notes.md) (bank screens),
[0030](0030-bank-notes.md) (bank commands).

## What exists

- Command `overview.get` (`packages/server/src/overview.ts`, scope
  `ledger:read`, read-only). It lives in `@marie/server` because it reads
  across ledger, invoicing, receipts and bank. Input `{ on? }` (default: the
  day of the command). Output, all money in minor units of the organization's
  currency:
  - `profit`: income, expenses and result from 1 January of the year to `on`,
    posted entries only, net of VAT (accounts of kind income and expense). The
    deductible share of an expense is not applied: "before the corrections of
    the tax return". A reversal is a posted entry of its own and nets out; a
    draft does not count.
  - `vat`: `position` (credit balance of the system account `vat_payable` less
    the debit balance of `vat_input`, all time; negative: a credit) and
    `periods`: the running period of the tax profile's filing frequency and
    the three before it (across the turn of the year) that are neither
    submitted nor unavailable, oldest first, each with due date, state,
    estimated amount payable and `overdue` (due date before `on`, state
    `figures` or `prepared`). No profile or frequency `none`: empty list.
  - `invoices`: open and overdue count and amount of issued and partly paid
    invoices in the organization's currency; `otherCurrencies` counts the open
    ones in another currency. Null without `invoices:read`.
  - `todo`: `receiptsToReview` (inbox and needs review), `receiptsToBook`
    (ready), `bankOpen`, `bankDrafted`, `journalDrafts`. A count whose scope the
    caller lacks (`receipts:read`, `bank:read`) is null.
- New aggregate queries, each with an in-memory twin and a PostgreSQL
  implementation, one query each: `LedgerRepository.accountMovements` (signed
  sum of the lines of posted entries per account and currency, optional date
  range) and `countEntries`, `DocumentRepository.openTotals`,
  `ReceiptRepository.countByStatus`. The bank counts reuse the existing
  `coverage`.
- `vat_return.periods` and the overview share `vatPeriodState` (and
  `vatReturnPeriodsAround`) of `packages/ledger/src/vat-return.ts`.
- Web: `/` is the overview (`features/overview/`), first item of the group
  "work" (chord `g u`, palette entry like the other areas). Four sections, each
  with a heading, a table or list and a link: what to do, VAT, open invoices,
  year so far. Sections that are null are not shown. The journal accepts
  `?status=draft` so that the count of drafts links to the drafts.
- Tests: `packages/server/src/overview.test.ts` (memory stores),
  `packages/server/src/overview.db.test.ts` (PostgreSQL, the aggregates through
  the command, two organizations), `features/overview/overview.test.tsx`,
  `packages/web/e2e/overview.spec.ts` (with the accessibility check in four
  language and theme combinations and a 360 px pass). After the first-run
  set-up and after signing in without an intended page the app now lands on
  the overview, not the journal; `app.spec.ts` follows.

## Known limits

- Approvals are not in the command: a command cannot reach the store of
  pending actions, and they belong to the signed-in person (the agents acting
  for them), not to the books. The page asks `/api/pending-actions` for the
  count and leaves the row out when that request fails or for a read-only
  role.
- "Receipts to review" is one count over `inbox` and `needs_review`; its link
  opens the inbox tab, which may be empty while only receipts in review wait.
- `openAmount` and the counts of invoices are as of now (posted payments);
  only the overdue figures depend on `on`. A reopened invoice is not counted
  (it is listed as issued for clients but has no open amount in
  `invoice.list` either).
- `profit` counts imported entries of the current year like any posted entry;
  imported years are out of scope.
- The VAT periods list is computed with `vat_return.compute` per period (up to
  four per call); an organization with years of figures in the running period
  pays that cost on every visit of the page. No caching.
- A submitted period is left out, but a period in the state `correction` is
  listed. An empty period that is not submitted is listed as "nothing booked"
  without an overdue mark.
- Not tested: a prepared or submitted filing in the overview test (the
  filing flow is covered in the ledger tests); not checked by hand: the page
  with real data.
