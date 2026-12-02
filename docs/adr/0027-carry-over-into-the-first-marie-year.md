# ADR-0027: The carry-over into the first year MARIE keeps: opening entries, the VAT of the old time, assets taken over

- Status: Accepted
- Date: 2026-12-01
- Decided by: project owner (drafted by the main session)

Nothing here was reviewed by a tax advisor.

## Context

[ADR-0017](0017-rules-by-date-and-imported-years.md) point 6 says that what
runs across the switch to MARIE is taken over explicitly: fixed assets with
cost, date and remaining value; open items at the cut-over date; the VAT of
the last period of the old year that is paid in the new one.
[ADR-0022](0022-open-years-from-another-system.md) shrank this: open items
arrive as open documents when the last old year comes in open, and the
ledger balance of a bank account at its start date is set by one opening
entry from the person's statement. None of it is built.

What is missing shows today:

- The ledger account of a bank account starts at 0. Entries of imported
  years move it without a balance to start from (spike 0017, "Bank
  transactions").
- The overview counts imported years in the VAT position, which have no
  payments to the tax office in MARIE (ROADMAP, "M – Money").
- The payment of the last old VAT period in the new year is booked on
  `vat_payable` (kind `tax_office`, ADR-0020) against nothing.
- Voucher positions the old system marked as assets come in as booked
  expenses without depreciation (reason `position_asset`). There is no
  asset register yet.

What exists: journal entries of `source_type = opening`, the system
accounts `bank`, `cash`, `private`, `suspense`, `vat_input`, `vat_payable`,
the periods filed elsewhere (spike 0015), the `fixed_asset` record in
[DATA_MODEL.md](../DATA_MODEL.md) (designed, no migration yet).

### What the sources say

Markers as in [REQUIREMENTS_AT.md](../REQUIREMENTS_AT.md) section 0. From
the research of Q-47 and Q-51
([notes](../spikes/0030-tax-advisor-research-notes.md)); read by a fetch
agent only, not checked at the source by the main session `[uncertain]`.

1. **Asset register.** § 7 Abs 3 EStG [L]: whoever determines profit under
   § 4 Abs 3 keeps a register of the depreciable fixed assets used in the
   business, with an exact designation of each asset, acquisition date,
   cost, supplier, expected useful life, yearly depreciation and remaining
   value. A carry-over of these fields is therefore content the law asks
   for, not only a design choice.
2. **Depreciation.** § 7 Abs 1 and 2 EStG [L]: straight-line over the useful
   life; half the yearly amount if the asset is used six months or less in
   the year.
3. **Cash basis.** § 19 EStG [L]: receipts count in the year they are
   received, expenses in the year they are paid. Nothing in the sources
   speaks of a change of software; § 4 Abs 10 EStG is about a change of the
   method of profit determination [L].
4. **The VAT paid to the tax office.** EStR Rz 744 [G] (second check
   2026-12-01): under the gross method the VAT paid is an expense when
   paid. Under the net method it is a pass-through item; how it is to be
   booked is Q-51 `[uncertain]`.

## Decision

### 1. One carry-over date per organization

The carry-over date is the first day of the first year whose books MARIE
keeps: the first open imported year, or, when every imported year is
closed, the first year after them. It is derived from the years of the
import (ADR-0022), not typed. Without an import there is no carry-over;
the person may still enter opening balances (section 2) for a first year
that starts in MARIE.

### 2. Opening entries with their own counter account

- A new hidden system account `opening_balance` of type `equity`. It has no
  E 1a line and no tax code, and no report of profit shows it.
- Each balance taken over is one posted entry of `source_type = opening`,
  dated on the carry-over date (for a bank account: on its start date, as
  in ADR-0022), with the account taken over on one side and
  `opening_balance` on the other. Such an entry touches no income and no
  expense account and never reaches a filing.
- Balances taken over: each bank account and the cash box (amount from the
  person's statement or cash count), and the VAT of the old time
  (section 3).
- An opening entry is corrected the ordinary way, by reversal and a new
  entry (ADR-0010). One command, `opening.set_balance`, does both, so a
  person types the new amount and does not see the reversal.
- Before the entry is posted, MARIE shows the balance it would have from
  the imported data where it has one (for a bank account: the sum of the
  stored transactions up to the seam), beside the typed amount. The typed
  amount wins; a difference is shown, not refused.

### 3. The VAT of the old time

- For every period filed elsewhere that is not paid at the carry-over date,
  the person enters the amount of the filed return: owed (positive) or a
  credit (negative). The old system does not export filed figures
  ([spike 0005](../spikes/0005-sevdesk-export.md)), so the amount is typed
  from the return. A period not filed yet at the carry-over date is filed
  in the old system first, then entered here.
- The amount goes on `vat_payable` in an opening entry that points to the
  period filed elsewhere. The payment in the new year, matched as kind
  `tax_office` (ADR-0020), clears it without touching profit. This is the
  net method, which MARIE uses today.
- The gross method needs no opening line for this: the payment is an
  expense when paid (EStR Rz 744). It comes with the gross method, not
  with this decision.
- The overview and the VAT position count only periods on or after the
  carry-over date, plus the open amount of these opening lines.
- A period that was paid before the carry-over date gets the amount 0:
  the person states that nothing was open (added 2026-12-03). The
  statement is kept as the period itself, without an entry, so "nothing
  open" and "no amount typed yet" are told apart, and the VAT overview
  can say which periods filed elsewhere still wait for an amount.

### 4. Assets taken over

- The asset register itself (straight-line, half-year rule, low-value
  assets, disposal) is part of the MVP ("A – Accounting") and gets its own
  decision. This ADR fixes only what a taken-over asset carries.
- A taken-over asset records: designation, supplier, acquisition date,
  date put into service, cost, useful life, the remaining value at the
  carry-over date as in the old register or the last filed E 1a, and the
  receipt where one was imported.
- MARIE depreciates the remaining value straight-line over the remaining
  useful life from the carry-over date. No entry is made for the time
  before, and the carry-over itself is no expense.
- MARIE computes the remaining value its own rule would give and shows it
  beside the typed one. The typed value is kept: it is what was filed.
- Assets that are fully depreciated but still used may be taken over with
  a remaining value of 0, so that the register lists them.
- Proposals: the import draft lists the voucher positions marked as assets
  (`position_asset`) of the imported years as candidates, with cost, date,
  supplier and receipt filled in. The person adds useful life and remaining
  value, or dismisses a candidate (a low-value asset expensed at once).
- An asset bought in an open imported year is no carry-over: its receipt
  comes in as an ordinary receipt, and the asset position goes through the
  register like a new purchase. Until the register exists, such a receipt
  falls out of the import (a new reason in the list of ADR-0024) instead of
  being booked as an expense.

### 5. Open items at a hard cut

When every imported year is closed, unpaid invoices and receipts at the
carry-over date are not taken over by this decision. The import draft
recommends importing the last old year as open (ADR-0022) and says why.
A hard cut with open items is left until someone needs it.

### 6. In slices

1. `opening_balance`, opening entries for bank accounts and the cash box,
   `opening.set_balance`, the carry-over date; a screen in the settings.
2. The VAT of the old time and the correction of the overview.
3. The asset register (own ADR), then taken-over assets and the proposals
   from the import draft.

### 7. Not part of this decision

- Opening balances of receivables, payables or equity for double-entry
  (Phase 5; DATA_MODEL.md section 11 names an opening-balance assistant).
- The gross method.
- A correction of a period filed elsewhere (ADR-0022, "Open").
- Income tax prepayments: they are private and not carried over.

## Consequences

- Bank accounts and the cash box have true ledger balances from the
  carry-over date; the bank screen can compare them with statements.
- The overview no longer counts imported years.
- An asset bought in the old time keeps depreciating in MARIE, and the
  register required by § 7 Abs 3 EStG is complete from the first MARIE year.
- The amounts rest on the person's word (statement, filed return, old
  register). MARIE shows its own figures beside them where it has any, and
  every opening entry is in the audit log.
- Import runs gain one more reason for a receipt that falls out (asset
  position in an open year) until slice 3.

## Open

- Q-47: whether these three items are complete, and how positions marked as
  assets in filed years are to be treated when expenses then differ from
  the filed E 1a.
- Q-51: the booking of payments to the tax office under the net method.
- Whether a VAT credit of the old time that is set off against another tax
  needs more than a negative opening line (Q-51 c).
- Whether the remaining value of a taken-over asset may differ from what
  MARIE's rule computes (for example after a different half-year choice in
  the old system), or must be recomputed.

## Alternatives considered

- **Derive the balances from the imported data.** The export carries no
  account balance (ADR-0022, "Open"), and closed-year entries start from 0.
  A derived balance would look exact and be wrong. It is shown as a check
  only.
- **Let the person book opening balances as manual entries.** The web app
  has no free manual entries, and a wrong counter account would change
  profit. A dedicated command with a fixed counter account cannot.
- **Take over assets from the old system directly.** The export has no
  asset register, only positions marked as assets without useful life or
  remaining value. They serve as proposals.
- **Recompute the depreciation of the old years in MARIE.** That would
  change figures of filed years. MARIE starts from the filed remaining
  value instead.

## Status of implementation

Slice 1, server side (2026-12-01): the hidden system account
`opening_balance` (in the template; created on first use for an
organization whose chart predates it), the carry-over date derived from the
newest completed import run, the commands `opening.set_balance` (bank
account or cash box; a change reverses the entry in force on its own date
and posts a new one) and `opening.overview`. Opening entries carry no tax
code, so a filed VAT period does not block them; a closed year does.
Section 2 changed in one point: the export carries no account balance, so
there is no balance from the imported data to show beside the typed amount;
`opening.overview` shows the ledger balance of today instead, to compare
with a statement.

Slice 1, screen (2026-12-01): `/settings/opening-balances` ("Eröffnungssalden"), linked from the settings overview: carry-over date or the note that there is no import, per bank account and for the cash box the date, the opening amount and the ledger balance today; edit with an amount (clearing or 0 removes it) and, for the cash box without a carry-over date, a 1 January. Inactive bank accounts are shown, not editable. The command palette has no entry for it yet.

Slice 2, server side (2026-12-01): `opening.set_vat_carry_over` (scope `filings:write`, like the filing commands, risk `book`) carries the VAT of a period of the old time over, **keyed by the period itself, not by a record of a filing**. Input `{ period: { kind: 'month', year, month } | { kind: 'quarter', year, quarter }, amount }` (the period shape of the filing commands); the amount is the one of the filed return, positive = owed, negative = a credit, 0 removes. Why: the Austrian module has a periodic return form from 2026 only, so `vat_return.record_external` refuses a period of 2025 (`no_vat_return_form`), and with a carry-over date of 1 January 2026 (the normal case) a link to a record would leave nothing to carry over. A period is a calendar month or quarter that ends before the carry-over date; it needs no return form and no record of a filing, and nothing links it to `vat_return.record_external` or `vat_return.withdraw_external` (a record can be withdrawn whatever the carry-over says). Table `vat_carry_over` (migration 0034: organization, kind, start, end; unique per organization, kind and start; row-level security; a row is created by the first non-zero amount and never changed or deleted). One opening entry per period (`source_id` = the id of its row) on the carry-over date: `vat_payable` against `opening_balance`, no tax code; a change reverses and re-posts through the same helper as `opening.set_balance`. Refusals: `carry_over_date_missing`, `period_not_before_carry_over`, `vat_carry_over_overlap` (a month and a quarter that overlap cannot both have an amount in force, so no day is counted twice; setting 0 is never refused), `period_closed`. `opening.overview` has `vatPeriods`: one row per period that has a carry-over row or is recorded as filed elsewhere and ends before the carry-over date (`period`, `openingAmount`, `entryId`, `filedElsewhere: { filingId, note } | null`), ordered by period start. `overview.get` sums `vat_payable` and `vat_input` from the carry-over date on and lists no period that ends before it. VAT return figures select tax lines only, so an opening line never enters them (tested for the month that contains the carry-over date).

Slice 2, screen (2026-12-01): a second section "Umsatzsteuer aus der Zeit davor" on `/settings/opening-balances` lists `vatPeriods` (period, amount, note of a record filed elsewhere), edits the amount per row and adds a month or quarter; it needs scope `filings:write` and shows no form without a carry-over date or without the scope. Covered by component tests; the e2e spec covers the state without a carry-over date only, because a carry-over date needs a completed import run.

Slice 2, "nothing open" (2026-12-03, decided by the owner): a row in `vat_carry_over` without an opening entry in force means that the person stated 0. `opening.set_vat_carry_over` with amount 0 for a period without a row creates the row and posts nothing (it needs no open year, since it books nothing); `opening.overview` shows `openingAmount: 0` for such a period and `null` only for a period without a row. No migration: the row was already created once and never changed. Consequence: a stated 0 cannot be taken back to "not stated" (a row is never deleted), only replaced by an amount; a period whose amount was removed with 0 before this change reads as "nothing open" as well, which is what 0 said. The VAT overview shows a hint for periods filed elsewhere that have no row, with a link to the opening balances page.

Asset positions of open imported years (2026-12-02): a voucher of an open year with a position marked as an asset (`isAsset`) is no longer booked as an expense. `receipt.import_open` makes it with `leaveInReview` (as for a receipt by decision) and its asset lines carry `imported_asset` (new optional `importedAsset` per line; `receipt.get` shows it per line, and saving the lines again keeps it with its position). The run does not book, match or post it: its bank transaction stays unmatched, and it is never part of a settlement. An asset line takes the category and tax code of the mapping if there is a target and comes in without a category otherwise (a plan with `categoryKey: null`; the open part does not stop for it); `receipt.mark_ready` and booking refuse a line without category that is not capitalised, as before. New reason `position_asset_open_year` (flagged, count: positions) per plan, and `position_asset` now means positions of closed years only (proposals of `asset.take_over_candidates`). The year plan counts are unchanged (the receipt is `unpaid` or `paid` as the mapping planned it). The receipt review shows "Im alten System als Anlage markiert" beside the switch "Als Anlage aktivieren" and does not switch it on. Not done: the mapping still asks for a target for every combination, so an asset-only combination is not skipped in the template; the hint follows the line position, not the line itself, when a person reorders lines.
