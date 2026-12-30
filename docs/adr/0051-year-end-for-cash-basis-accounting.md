# ADR-0051: The year-end of cash-basis accounting: the E 1a as a report, closing a year, private shares, monitors, the recapitulative statement

- Status: Accepted (2026-12-12); slices 1 to 5 built (2026-12-12); the share of slice 3
  stands on the receipt line, with a default per category (the owner's
  decision, 2026-12-12)
- Date: 2026-12-12
- Decided by: project owner (the scope and the order, 2026-12-12); drafted
  by the main session. The decisions of section 3 that are the owner's are
  put to him before slice 3.

Builds on [ADR-0008](0008-country-modules.md) (country modules),
[ADR-0017](0017-rules-by-date-and-imported-years.md) (rules by date, form
mappings by form version), [ADR-0022](0022-open-years-from-another-system.md)
(closed and open imported years), [ADR-0027](0027-carry-over-into-the-first-marie-year.md),
[ADR-0028](0028-asset-register.md) (depreciation before closing),
[ADR-0035](0035-payments-on-the-tax-account.md) (profit by the gross or
net method) and [ADR-0040](0040-private-withdrawals-deposits-and-income-tax.md)
(the private account).

Nothing here was reviewed by a tax advisor.

## Context

- Every category of the Austrian chart names one line of form E 1a
  (`packages/country-at/src/chart.ts`). No report reads that. The line is
  not stored on the account: it is found through the template key of the
  account and the chart template of the country module. An account a
  person made and an imported account of a closed year have no line.
- The module has no knowledge of the E 1a beyond the versions (2025
  `published`, 2026 and 2027 `assumed`): no list of lines, no labels, no
  corrections. `deductibleBasisPoints` (hospitality 50 %) is stored on the
  account and read by nothing.
- `fiscal_year.close` exists and checks one thing (`depreciation_missing`).
  No screen offers it. A closed year has no way back (Q-71). The database
  keeps an imported year closed; nothing keeps a year closed that MARIE
  closed itself.
- A cost with a private part (telephone, internet, a car) can only be
  booked whole (Q-56).
- The module declares one monitor (`AT:small_business_turnover`); nothing
  computes its amount and no screen shows it.
- Invoices for services to EU businesses are issued correctly; nothing
  lists them for the recapitulative statement.

### What the sources say

Markers as in [REQUIREMENTS_AT.md](../REQUIREMENTS_AT.md) section 0. Read
on 2026-12-11/12 by two research agents at the sources (RIS in the version
of 2026-12-12, Findok, BMF forms; their notes with URLs and quotes are
summarised in [spike notes 0043](../spikes/0043-year-end-notes.md)). The
main session checked a sample in the E 2 guide itself (notes 17.3, 24, 68
and 83; marked "checked"). Everything else was read by the agents only.

**E 1a (form 2025, guide E 2 of 14.11.2025; no 2026 form published)**

1. One of two ways to fill in the profit calculation: the tax-relevant
   values at once and no correction, or the booked values and the
   corrections in point 5 of the form [L] E 2 note 17.3 (checked).
2. Line 9200 takes advertising, representation, donations and tips; what
   § 20 Abs 1 Z 3 EStG does not allow is corrected in line 9280 [L] E 2
   notes 39 and 68 (checked: 68).
3. Gross method with net presentation: income and expenses net, VAT
   received in 9093, VAT paid on purchases ("abzugsfähige oder nicht
   abzugsfähige") in 9233, the payment to the tax office in 9230, a
   credit from it in 9090 [L] E 2 note 24 (checked).
4. A cash-basis taxpayer ticks the gross or the net method every year;
   whoever has only exempt supplies without input tax (Kleinunternehmer)
   ticks gross; line 9259 stays empty without a flat-rate scheme [L] E 2
   notes 3, 4.
5. 9040 and 9050 are mandatory (0 where nothing); every Kennzahl is typed,
   only the sums and the result are computed by the form [L] E 2.
6. Basic allowance, line 9221: 15 % of the profit, at most 4 950 Euro per
   person and year [L] E 2 note 83 (checked), § 10 Abs 1 Z 3 EStG.
7. A withdrawal of a fixed asset goes to 9060 at its going value [L] E 2
   note 20.3. No Kennzahl of its own exists for the private use of an
   asset or a cost `[?]`.

**Private shares**

8. Private use is a withdrawal that reduces the business expense by its
   share [G] EStR Rz 480, 4110. Mixed costs are not deductible at all
   (§ 20 Abs 1 Z 2 lit a EStG, Rz 4707), with exceptions: telephone (Rz
   1657: the private share is taken out, estimated without records),
   internet (Rz 1564), computer (Rz 1512), a car used more than 50 % for
   the business (Rz 479, 531, 2477; below that it is private and the
   business trips count by the kilometre, Rz 1613).
9. A work room at home: only when it is the centre of the activity,
   necessary and used (almost) only for it [L] § 20 Abs 1 Z 2 lit d EStG,
   LStR Rz 324; line 9275 [L] E 2 note 41. The flat amounts for a
   workplace at home (lines 9215, 9217) end with the business year 2026
   (BGBl. I 62/2026, § 124b Z 495 EStG) [L]; what follows was not read.
10. VAT: an item used at least 10 % for the business may be assigned to
    it in full (input tax in full, the private use taxed) or only as far
    as it serves the business [L] § 12 Abs 2 Z 1 UStG, UStR Rz 1902. No
    Rz names telephone or internet `[?]`. Input tax is excluded where the
    cost is mostly not deductible under § 20 Abs 1 Z 1 to 5 EStG [L] § 12
    Abs 2 Z 2 lit a UStG. Business meals: all of the input tax or none of
    it, whatever the 50 % of the income tax [G] UStR Rz 1925 to 1927.

**Thresholds** (unchanged for 2025, 2026 and 2027 unless said)

11. Small business: 55 000 Euro, gross, in the previous year and so far in
    the current one; counted by the date of the supply, not of the
    payment; supplies with their place abroad, auxiliary transactions and
    a list of exempt supplies do not count; up to 10 % over, the exemption
    lasts to the end of the year, beyond that it ends with the supply that
    crosses [L] § 6 Abs 1 Z 27 UStG, [G] UStR Rz 995, 996. It counts all
    activities of the person, not one business.
12. VAT return period: the quarter when the turnover of the previous year
    was at most 100 000 Euro (net, UStR Rz 2751), else the month; the
    month may be chosen [L] § 21 Abs 2 UStG. Up to 55 000 Euro in the
    previous year no return has to be filed when the payment is made in
    time [L] VO BGBl. II 206/1998 § 1 in the version of II 401/2024. The
    first year of a business was not found `[?]`.
13. Cash register: from a yearly turnover of 15 000 Euro per business
    when its cash turnover (cash, cards, vouchers) is above 7 500 Euro;
    the duty starts with the fourth month after the return period in
    which both were first exceeded [L] § 131b BAO. Net or gross is not
    said `[?]`.
14. Bookkeeping: more than 700 000 Euro of turnover (net, § 189a Z 5 UGB)
    in two years running, from the second year after; more than
    1 000 000 Euro once, from the next year; free professions are exempt
    [L] § 189 Abs 1 Z 3 and Abs 4 UGB with § 124 BAO. § 125 BAO concerns
    agriculture and forestry only. A raise to 1 000 000 is announced, not
    law `[W]`.

**Recapitulative statement**

15. Reported: intra-Community supplies and transfers of goods, triangular
    transactions, and services whose recipient owes the tax in another
    member state; per recipient VAT id and kind the sum of the bases, in
    whole Euro with the cents cut off; the month, or the quarter for
    whoever files the VAT return by quarter; due at the end of the
    following month; goods in the period of the invoice (at the latest
    the month after the supply), services in the period they were
    performed; no statement when there is nothing; a small business with
    such services files too [L] Art 21 Abs 3 to 10 UStG (Anhang
    Binnenmarkt), [G] UStR Rz 2807, 4171.

## Decision

### 1. The E 1a as a report (slice 1)

**The form in the country module.** The country interface gets an optional
annual profit form: for a year, the form version with its status, the
ordered lines (key, label in German and English, section, whether MARIE
fills it), which line a template category feeds (the `reportLines` that
exist), and the derived lines. A country without it has no such report.
Austria describes the E 1a 2025 and carries it over to 2026 and 2027 as
`assumed`; the report says so, as the VAT return does.

**What a line shows.** Amounts come from posted entries by entry date,
which is the payment date under cash-basis accounting. Per line: the
amount of the year, the amount of the year before, the accounts behind it,
and per account the single ledger lines with the entry, its date and text
and the receipt or invoice it came from.

- A category of the template feeds its line. Its expenses and income are
  net of deductible VAT, as booked.
- **Corrections.** MARIE takes the second way of source 1: lines show the
  booked values, and what the law does not allow is a correction line. An
  account with a deductible share below 100 % (hospitality) is shown in
  full in its line; the part that is not deductible is line 9280 (source
  2). It raises the profit. This way a person can compare every line with
  the receipts.
- **Gross method.** A year under the gross treatment is shown in the net
  presentation of source 3: VAT received on sales in 9093, VAT paid on
  purchases in 9233, payments to the tax office in 9230, credits from it
  in 9090. Tax the recipient owes (reverse charge, acquisitions) is left
  out on both sides. Input tax that is not deductible was left in the line
  of its category until 2026-12-18 `[uncertain]` (Q-78); it now stands in
  9233 (see "As built (2026-12-18)"). Under the net treatment these four
  additions do not exist.
- **The basic allowance** (9221) is shown as a proposal below the result,
  with the sentence that it is granted once per person. It is not part of
  the profit MARIE shows.
- **Lines MARIE does not keep** (flat amounts, donations to listed
  recipients, the other corrections) are listed with their label and
  "nicht in MARIE geführt", so the person sees what is still to be thought
  of.

**What lands in no line.** An income or expense account without a line is
listed in its own block, with its amount and drill-down, and counts in the
profit. Such an account can be given the category it reports as: a new
optional field on the account (`reportsAs`, the template key of a category
of the country), set by the person. It is the mapping ADR-0017 left open.
Nothing is assigned silently, also not to the residual lines 9090 and
9230; the screen offers them as the usual choice (E 2 note 17.5).

**The profit.** The result of the report is the profit `profitOfRange`
gives for the year, plus the corrections. A test holds both together.
Until the depreciation of the year is posted the planned amount stands as
its own line marked "geplant" (ADR-0028).

**Imported and earlier years.** The report works for every year with
posted entries. A year imported as closed has archived accounts under
their old names: they stand in the block "in no line" until the person
assigns them. For a year the country module does not know (before 2025)
the report shows accounts, sums and the profit and no form lines
(ADR-0017 point 1). The limit of ADR-0035 stays: the technical VAT
accounts of an imported closed year are not read.

**Output.** A page, a PDF and a CSV (commands that return the file, like
the asset register). The figures are for typing into FinanzOnline. No
transmission.

**Commands** (scope `ledger:read`): `annual_report.get` (lines, block
without line, profit, previous year), `annual_report.lines` (the ledger
lines of one form line or one account, paged), `annual_report.export`;
`account.set_report_category` (scope `ledger:post`, risk `draft`).

### 2. Closing a year (slice 2)

- A read command `fiscal_year.close_check` gives the list. Each item has a
  key, a count, a weight and where to go:
  - **blocks** (the close refuses): the year is not over yet by the clock
    of the command; depreciation of the year not posted (exists); an
    earlier year with entries is still open (years close in order); draft
    entries dated in the year (they could never be posted afterwards).
  - **should** (the close asks for a confirmation that names them):
    receipts in review or ready with a document date in the year; bank
    transactions of the year that are open; VAT periods of the year
    without a submitted return or a record of a filing elsewhere; open
    inquiries about things of the year; a balance on the suspense
    account; accounts with amounts in the year that feed no form line.
- `fiscal_year.close` takes the keys of the "should" items the person
  accepts and refuses with `close_check_open` when one is open and not
  named. An agent needs a person's approval as before (risk
  `irreversible`).
- The screen says in plain sentences what the close locks: no booking, no
  reversal, no depreciation, no disposal and no asset change dated in the
  year, by anyone. And that MARIE has no way back, with what to do
  about an error found later (Q-71: the tax advisor decides). The person
  types the year to confirm.
- The database keeps a closed year closed (a trigger like the one for
  imported years; one migration).
- The E 1a report of the year is linked from the screen. Closing does not
  store the report: the entries of a closed year cannot change, so the
  report is the same whenever it is made, as long as the form mapping of
  that year is not changed. The PDF carries the date it was made.

### 3. Private shares and partly deductible expenses (slice 3)

Fixed here:

- The share is applied **when the receipt is booked**, not in the report:
  the line is split into the business part (its category) and the private
  part (the private account, ADR-0040), and the input tax is deducted for
  the business part only (source 10, the second alternative of § 12 Abs 2
  Z 1). The E 1a lines then hold the tax-relevant value (source 1, first
  way) and need no correction; the VAT return is right from the start;
  the page "Privat" shows the private parts. A correction in the report
  would leave the input tax wrong.
- Hospitality keeps its way through line 9280 (section 1): its 50 % are a
  rule of the income tax for a cost that is business in full, and its
  input tax is all or nothing (source 10).
- The withdrawal of an asset stays refused (Q-56). The private use of a
  capitalised asset (a car in the register) changes its depreciation and
  is not part of this slice.

The owner's decisions, before the slice starts: whether the share hangs
on the receipt line, on the category, or on the category as a default the
line may change; whether the full-assignment alternative (all input tax,
private use taxed as a supply to oneself) is needed at all; how a car
below 50 % business use is kept (kilometres, outside the books).

### 4. Monitors (slice 4)

- A monitor is declared by the country module: its key, the measure it
  needs, the limits by date, the states and their sources. The core
  computes the measures; the module evaluates. The overview shows each
  monitor with its amount, the limit, the distance and the state, and
  says what the figure does not know.
- Measures the core offers: turnover by supply date (issued invoices and
  income receipts; gross or net; which tax codes count is the module's),
  the same for the previous year, and the cash turnover (payments
  received in cash or by card).
- Austria:
  - the small-business limit (source 11), for the small-business scheme:
    below, within the tolerance, exceeded; for a standard profile a line
    whether last year's turnover would have allowed the scheme;
  - the VAT return period (source 12): what the previous year's turnover
    means for the coming year against what the tax profile says, and
    whether a return has to be filed at all;
  - the cash register (source 13): both limits;
  - bookkeeping (source 14): the two-year rule and the single-year rule,
    with the note that free professions are exempt (MARIE does not know
    the profession).
- A monitor never changes the tax profile. It names the change the person
  should make.

### 5. The recapitulative statement (slice 5)

- A tax code can say that its supplies belong in the statement and as
  which kind (goods, service, triangular). Austria marks
  `AT:vat.out_of_scope.eu_b2b_service` as a service.
- A list per period (month or quarter, as the tax profile files the VAT
  return): per customer VAT id and kind the sum of the bases in whole
  Euro, cents cut off, with the invoices behind each row. From issued
  invoices and their cancellations by the day the service was performed,
  not from payments (source 15): the statement does not follow
  cash-basis accounting. An invoice without a VAT id of the customer is
  listed as an error to fix.
- Output: the page and a CSV for typing in. No file for FinanzOnline, no
  record that a statement was filed (phase 2).
- Intra-Community supplies of goods need a tax code of their own with
  invoice rules, a note, the U 30 line and a category for the e-invoice.
  That code is part of this slice (a trader is self-employed too);
  triangular transactions and transfers of own goods are not (section 6).

### 6. What is left out on purpose

- **Several businesses of one person.** An organization is one business
  with one E 1a. A person with two businesses keeps two organizations.
  What the law counts per person (the small-business limit, the basic
  allowance, the workplace amounts) MARIE counts per organization and
  says so beside the figure. Adding up across organizations would need a
  notion of the person as a taxpayer, which the data model does not have
  (ADR-0002 keeps organizations apart on purpose).
- **Flat-rate schemes** (Basispauschalierung, Kleinunternehmerpauschalierung;
  phase 2), the short form E 1a-K, balance-sheet lines, declining-balance
  depreciation (line 9134), the investment-based allowance (9227, 9229).
- **Year-end amounts that are not in the books**: the public-transport
  amount (9165), the workplace amounts (9215, 9217; they end with 2026),
  donations to listed recipients. They are named in the report, not
  computed.
- **A business year other than the calendar year.**
- **Transmission** of the E 1a and of the statement; the annual VAT
  return (U 1).
- **Reopening a closed year** (Q-71).
- **Triangular transactions, transfers of own goods, consignment stock**
  in the statement: each needs its own invoice rules; none has a tax code.

### 7. Order

Slices 1 to 5 as numbered, each merged on its own. Rules and limits are
data by date in the country module (ADR-0017); the web app holds none.

## Alternatives

- **Store the form line on the account.** Simple to read, but a form
  mapping belongs to a form version (ADR-0017 point 4): the same category
  can move to another line in a later year. The template key stays the
  link; `reportsAs` names a category, not a line.
- **Assign accounts without a line to 9090 and 9230 silently.** That is
  what the form says for what has no line of its own, but an own account
  "Fotomodelle" belongs to 9110. The person decides once per account.
- **Show tax-relevant values in the lines and no correction lines.** Fewer
  lines to type; the line would no longer match the receipts behind it.
- **A stored snapshot of the report at closing.** Would guard against a
  changed form mapping. The mapping of a year is data that is not changed
  once the year is known (ADR-0017 point 1); a snapshot would be a second
  truth.
- **The private share as a correction in the report.** Leaves the booked
  expense whole; the input tax would be wrong and the VAT return with it.

## Consequences

- A person can read the E 1a figures off a page and type them in, and can
  see for every figure which bookings made it.
- An account a person made has to be given a category once before its
  amounts reach a form line.
- Closing becomes a step a person can take in the web app, and the last
  one: after it nothing dated in the year can be booked.
- The country interface grows by the annual form, the monitor measures
  and the statement kind of a tax code. A second country fills them or
  leaves them out.
- New questions for the tax advisor: Q-78 to Q-82.

## Open

- Q-78: non-deductible input tax under the gross method with net
  presentation: 9233 or the line of the cost.
- Q-79: revenue under the small-business limit and the bookkeeping limit
  where it is received through documents of the payer and without an
  invoice.
- Q-80: whether the private share of telephone and internet may be split
  at booking for the input tax (no Rz names them).
- Q-81: the statement for a service invoiced in advance and for a
  cancellation in a later period.
- The E 1a 2026 is `assumed` from 2025 until the BMF publishes it.

## As built (slice 1: the E 1a as a report, 2026-12-12)

- **Country interface.** `CountryModule.annualReport.form(year)` gives the
  annual profit form: version and status, the lines in form order (key,
  section, labels, `kept`, source), the mandatory lines, the residual
  lines and the categories that feed them, the correction line of a line,
  the lines of the VAT net presentation, the basic allowance. Austria:
  `packages/country-at/src/annual-profit-form.ts`, the E 1a 2025 for
  cash-basis taxpayers, carried to 2026 and 2027 as `assumed`. German
  labels are the headings of the E 2 notes, the English ones MARIE's own
  translation. Left out: balance-sheet lines, the sale of a business, a
  partnership share, line 9259.
- **Account field `reportsAs`** (migration 0080): the template key of the
  category an account without a template key counts as;
  `account.set_report_category` (scope `ledger:post`, risk `draft`),
  refused for system accounts, template accounts, an unknown key and a
  category of the other kind.
- **Commands** (`ledger:read`): `annual_report.get`, `annual_report.lines`,
  `annual_report.export` (PDF through `renderTablePdf`, CSV like the asset
  register). `totals.result` equals `profitOfRange` of the year in every
  test scenario; `resultAfterCorrections` adds the corrections.
- **VAT under the gross method.** The VAT lines themselves carry no tax
  fields; the category lines do. Per entry that has a line with tax
  fields, the lines on `vat_payable` and `vat_input` are netted: a credit
  rest is VAT received (9093), a debit rest VAT paid (9233), so reverse
  charge with deduction nets to zero. VAT lines of an entry without tax
  fields count per line: a debit is a payment to the tax office (9230), a
  credit a credit from it (9090). Opening entries are left out.
- **Page** `/year-end?year=` ("Jahresabschluss", after "Anlagen" in the
  navigation, `g y`): notices, sections with sums, drill-down from a line
  to accounts to ledger lines (50 at a time) with the link to the receipt,
  the invoice or the entry, the block "In keiner Kennzahl" with "Zählt
  als", the basic allowance as "Vorschlag", the collapsed block "Nicht in
  MARIE geführt", PDF and CSV, a link from the overview. Handbook:
  [jahresabschluss.md](../handbuch/jahresabschluss.md).

Limits:

- The planned depreciation is a notice with a link, not a line of its own.
- Tax owed as the recipient without a deduction (a small business buying
  a service abroad) counts with its payment to the tax office (9230) only,
  since 2026-12-30 (ADR-0070 "As built (2026-12-30)"); before it stood in
  9093 and in the expense `[uncertain]` (Q-78 c).
- A previous year without a form has no previous amounts per line; its
  accounts stand in the block without a line.
- An account with a deductible share whose line has no correction line
  is not corrected (a note says so); only 9200 has one.
- The drill-down of the VAT parts is paged in memory. Planned
  depreciation is 0 where there is no asset store (memory server).
- Base currency only. No proposal of `reportsAs` for imported accounts
  from the standard table of ADR-0038.
- Not done: the page was not looked at by the owner, on a real phone or
  in English; the PDF only by a test; no real year was compared with a
  filed E 1a; the e2e does not cover a year without a form.

## As built (slice 2: closing a year, 2026-12-12)

- **`fiscal_year.close_check({ year })`** (`ledger:read`): the status of
  the year and ten items, always listed, each with `weight`, `count`,
  `open` and sometimes `detail`. Blocks: `year_not_over`,
  `depreciation_missing`, `earlier_year_open` (detail: the earliest such
  year), `draft_entries`. Should: `receipts_unbooked` (inbox, in review
  or ready, with a document date in the year), `bank_transactions_open`,
  `vat_periods_unfiled` (by the frequency of the tax profile on 31
  December; periods before the carry-over date are skipped),
  `inquiries_open`, `suspense_balance`, `accounts_without_line`. The
  ledger package computes its own items (`year-close.ts`); the server
  passes the counts of receipts, bank and inquiries in
  (`packages/server/src/year-close-items.ts`).
- **`fiscal_year.close({ year, accepted? })`** refuses with
  `depreciation_missing` (when it is the only blocker), `close_blocked`
  and `close_check_open`; the output and so the audit log name the
  accepted keys with their counts; the preview of an approval is the
  check. A close with `imported: true` (the import) is not checked, as
  before. `fiscal_year.list` carries `closedAt` and `closedBy`.
- **Migration 0081**: a closed year cannot be set back to open or deleted
  in the database (`marie:period_closed`), imported or not.
- **Page** `/year-end/close?year=` ("Jahr abschließen", second entry of
  the link row): both lists with a state in words and a link to where a
  point is solved, a checkbox per open "should" point, the sentences on
  what is locked and that there is no way back, a dialog in which the
  year is typed. A closed year shows when it was closed. The report
  marks a closed year; the overview shows "Jahr … abschließen" from 1
  January to 30 June while the previous year has entries and is open
  (`todo.yearToClose`). Handbook:
  [jahresabschluss.md](../handbuch/jahresabschluss.md).

Limits:

- A receipt without a document date is not counted; the VAT check uses
  the tax profile in force on 31 December of the year; inquiries count 0
  for an agent without a person; the depreciation item needs an asset
  store (not in the memory server).
- The links lead to the list of an area, not to the single things: the
  receipts in review (all years), the bank page, the journal for drafts
  and the suspense account.
- Who closed a year is stored and not shown.
- Tests that closed the current year now run with a clock after its end;
  two database tests that reopened a year by SQL use another year or
  assert the refusal.
- Not done: the pages were seen in e2e screenshots only (German, light,
  desktop and phone); the sentences were not read by the owner; no year
  with real data was closed.

## As built (slice 3, server core: the private share of a receipt line, 2026-12-12)

Built before the owner's decision on where a default comes from; it holds
for every answer. No screen yet.

- A line of an expense receipt carries `privateShareBp` (0 to 10000) and
  an optional `privateShareNote` (migration 0082; `receipt.update`,
  `receipt.get`). Refused on an income receipt, together with the asset
  choice, and for tax owed as the recipient (reverse charge,
  intra-Community acquisition: `private_share_not_supported_for_tax_code`,
  because the tax is owed on the whole supply while the tax fields of the
  line carry the business part only).
- Every path that books a receipt splits such a line: the business net
  and tax (rounded half up) on the category with tax fields for that part
  only, the rest of the gross as one line on the account `private` with
  the purpose `private_share` and no tax fields. The parts add up to the
  gross of the line. A line that is all private needs no category.
- `private.list` has the kind `private_share`. The E 1a line shows the
  business part; the VAT return deducts its input tax only (tests on
  PostgreSQL, with `journal.reverse`).
- New category `AT:ea.home_office` (E 1a line 9275, E 2 note 41, § 20 Abs
  1 Z 2 lit d EStG); MARIE does not check the conditions.
- Limits: no default on a category (see the section "default per category" below); series templates, the import and
  bank bookings without a receipt carry no share; a receipt in a foreign
  currency takes a share only with a code without tax; the page "Privat"
  has no words of its own for the new kind beyond its name.

## As built (slice 3, screens: the private share of a receipt line, 2026-12-12)

- Review of an expense receipt: per line the switch "Privatanteil" (percentage, note "Wie ermittelt?", the effect in figures
  computed in the browser by the server's rounding, `privateShareModel.ts`); `LineForm.privateShare` is the one place a later default
  of a category would fill. Switch and "Als Anlage aktivieren" lock each other with a sentence. A booked receipt shows share and note
  as text.
- Booking dialog: a sentence "Davon privat: …" above the entry lines; the private line is marked "Privatanteil" (also on the entry
  page). The refusal for a tax code (`private_share_not_supported_for_tax_code`) comes with `receipt.book`, so the dialog shows it
  and the review shows the sentence at the field of the line after the dialog is closed.
- Page "Privat": the kind has its own column "Privatanteil einer Ausgabe" (ledger sign, link to the receipt), in totals and CSV.
- Limits: the refusal for a tax code is shown after the attempt to book, not while choosing the code (the web app knows no reverse
  charge flag and hard-codes no tax rule); the default per category came later (next section); the page "Privat" has five amount columns, on a phone the tables
  scroll sideways; not seen on a real phone; the sentences were not read by the owner. Handbook: belege.md, privat.md.

## As built (slice 3, default per category, 2026-12-12)

The owner decided: the share is also a default of the category (expense account) that a receipt line may change.

- **Stored on the line, always.** Booking reads the line only. The default is read when a line's category is set or changed and copied onto
  the line; a later change or removal of the default changes no receipt line that exists.
- **Account** (migration 0083): `default_private_share_bp` (1 to 10000) and `default_private_share_note` (1 to 200 characters, only with a
  share); `Account.defaultPrivateShareBp` and `defaultPrivateShareNote` in `account.list`, in the in-memory and the PostgreSQL repository.
  A reinstall of the chart template (`chart.install_template`, `chart.install_country_template`) leaves the value alone (tested on
  PostgreSQL).
- **Command** `account.set_private_share_default({ accountId, shareBp: number | null, note? })`, scope `ledger:post`, risk `draft`, as
  `account.set_report_category` (audited like any command). `null` or 0 removes the default and its note. Refused with `account_is_system`
  (any system account, the private account too), `private_share_default_not_expense` (income, asset, liability, equity) and
  `private_share_note_without_share`. Allowed on template, archived and imported accounts.
- **Where the server applies it:** `receipt.update` only (the one command that takes lines with a category). `lineInput.privateShareBp` and
  `privateShareNote` no longer default to 0 and null at parsing: left out is different from given (`resolvePrivateShares` in
  `packages/receipts/src/commands-shared.ts`). A line that gives a share (also 0 or null) keeps what it gives. A line that leaves it out
  takes the default of its category (share and note; an own note replaces the default's note) when the category differs from that of the line
  at the same position before; when the category stays, the line keeps its stored share and note (an agent that sends the lines again
  without the field does not lose a share); otherwise it has none. Never for an income receipt, a line with an asset choice or a tax code of
  category `reverse_charge` or `intra_community`: those lines get none, without an error. Not applied in `receipt.capture`/`receipt.extract`
  (their proposals carry no category), the sevdesk import, receipt series and `booking.record_expense`.
- **Web (review page):** `AmountBlock.chooseAccount` fills `line.privateShare` (percentage, note, `fromDefault` = the category's id) when the
  line has no share or one that an earlier default filled and nobody edited; a typed share stays; a default-filled share goes when the new
  category has none. The line says "Vorgabe der Kategorie „…“"; a quiet hint says that the category has a default when the line has none or
  another share. "Als Vorgabe für diese Kategorie speichern" and "Vorgabe entfernen" (`PrivateShareFields.tsx`, shown to a person with
  `ledger:post`) call the command and refresh `account.list`. The web sends the share explicitly always. No tax rule in the web app.
- **Settings page:** none existed for categories, so none was built here; since [ADR-0052](0052-settings-page-for-categories.md) the page "Kategorien" lists and changes the defaults.
- **Limits:** the
  default is a copy: nobody sees from a stored line that it came from the default (the hint is gone after a reload); a category that changes
  from expense to something else cannot happen, but an archived category keeps its default; the default is not offered in the invoice
  editor, the bank page without a document (`BookWithoutDocument`) or series templates, which have no share; `receipt.update` with lines
  and an unchanged category at the same position keeps the stored share even where earlier an omitted share meant 0; positions decide
  "same line", so reordering lines with the field left out can move a share to another line; the sentences were not read by the owner;
  the account list is cached for five minutes in the browser (it is refreshed after saving).

## As built (slice 4: monitors, 2026-12-12)

- **Country interface.** `thresholds.monitors(scheme)` declares monitors
  (key, labels, sources); `thresholds.evaluate(key, input)` gets the
  measures and returns state (`ok`, `near` from 80 %, `tolerance`,
  `exceeded`, `info`), amount, limit, distance, a message key, facts,
  unknowns, a consequence with its date, and sources. Austria:
  `packages/country-at/src/monitors.ts`, limits the same for 2025 to
  2027, with `MONITOR_VOCABULARY` (every key the web app must word).
- **Measures** (`packages/server/src/monitors.ts`), for the year of the
  day asked and the two before: issued invoices by the day of the supply
  per line tax code and income category (a cancelled invoice and its
  cancellation count nothing; an advance invoice counts when issued, an
  invoice that deducts counts its lines less the deduction); income
  receipts (ready, booked, imported) by supply or document date; income
  booked without a document and the entries of years imported as closed
  by entry date (`payment` basis); money received on the cash account per
  month.
- **Austria's four monitors**: `AT:small_business_turnover` (gross, rows
  whose tax code counts for the limit; for the standard scheme an `info`
  whether the scheme would have been allowed), `AT:vat_return_period`
  (previous year net against 100 000; the fact that no return is needed
  up to 55 000), `AT:cash_register` (both limits, the duty from the
  fourth month after the return period of the crossing),
  `AT:bookkeeping` (two-year and single-year rule).
- **Commands**: `monitor.list({ on? })` (`ledger:read`); `overview.get`
  carries `monitors`.
- **Overview**: the section "Grenzen im Blick" after the VAT section: per
  monitor the state in words, the figure and the distance, a meter, one
  sentence, "Was das bedeutet" with its date, "Was diese Zahl nicht
  weiß", the sources. A test fails when a key of the vocabulary has no
  German or English sentence. Handbook: [uebersicht.md](../handbuch/uebersicht.md).

Limits:

- An advance invoice that is not paid in full is counted twice in part
  (a final invoice deducts what was received). Documents in a foreign
  currency are left out (unknown `foreign_currency_documents`).
- The cash measure includes VAT and knows no card payments; whether the
  two limits of § 131b BAO are net is not said in the law (Q-79 c).
- Asset sales count for the small-business limit (Q-79 b). The limit is
  the person's; MARIE counts one organization.
- A cash register duty that began in an earlier year is a fact, not a
  state. The bookkeeping figure is the highest of three years.
- The monitors read invoices and receipts whatever `invoices:read` or
  `receipts:read` the caller has (they show sums only).
- No screen changes the tax profile; the section says so. Source
  citations are English. In memory only 2026 and 2027 can be tested for
  invoices.
- Not done: the sentences were not read by the owner or a tax advisor;
  seen in e2e screenshots only; no real data.

## As built (slice 5: the recapitulative statement, 2026-12-12)

- **Country interface.** A tax code may carry `recapitulativeKind`
  (`goods`, `service`, `triangular`); the optional
  `recapitulativeStatement` of a country module holds the period kind for
  a tax profile, the period of a supply, the amount rule, the due date,
  the form and portal name and the sources. Austria
  (`packages/country-at/src/recapitulative.ts`): the month, or the
  quarter for whoever files the VAT return by quarter and for a small
  business; services in the period they were performed, goods in the
  period of the issue date and at the latest the period of the month
  after the supply; whole Euro, cents cut off; due at the end of the
  following month.
- **New tax code** `AT:vat.exempt.intra_community_supply` (Art 6 Abs 1
  with Art 7 UStG, read at RIS): output, 0 %, kind `goods`, U 30 lines
  000 and 017, e-invoice category K, the note on the invoice, both VAT
  ids required (Art 11 Abs 2), no simplified invoice, a warning when
  issued after the 15th of the following month. `tax.resolve` proposes it
  for goods to an EU business with a VAT id; the invoice editor asks for
  services only, so there it is in the list and never the default. Not
  offered to a small business `[uncertain]` (Q-82).
  `AT:vat.out_of_scope.eu_b2b_service` is marked `service`.
- **Commands** (`ledger:read`): `recapitulative_statement.periods`,
  `.get` (rows per VAT id and kind with their invoices, problems,
  corrections of earlier periods, totals, notes), `.export` (CSV, refused
  while an error problem stands). From issued invoices by the day of the
  supply; a cancelled invoice counts nothing in its own period, and the
  period in which the cancellation was issued shows the correction of
  the earlier one; an advance invoice counts when issued, the final
  invoice adds the rest.
- **Pages** in the VAT area: `/vat/zm?year=` (the periods) and
  `/vat/zm/$kind/$year/$number` (the list to type from, with the invoices
  behind a row, "Zu klären", "Frühere Meldungen berichtigen", CSV).
  Handbook: [umsatzsteuer.md](../handbuch/umsatzsteuer.md),
  [rechnungen.md](../handbuch/rechnungen.md).

Limits:

- Nothing records that a statement was filed; no file for the portal.
- A change of the filing frequency within a year is not followed (the
  profile at the end of the year decides). A due date on a weekend or
  holiday is not moved.
- A credit note counts in its own period and has no link to an invoice
  (MARIE issues none yet). An invoice in a foreign currency cannot be
  issued yet; the problem `foreign_currency` has no test.
- The e-invoice of a supply of goods names the buyer's country as the
  country of delivery; MARIE has no delivery address.
- Triangular transactions, transfers of own goods and consignment stock
  have no tax code (section 6).
- The UStR paragraphs were read by the research agent, not again for
  this slice. The e2e has no case with a problem or a correction.
- Not done: the sentences were not read by the owner or a tax advisor;
  seen in e2e screenshots only; never compared with a statement that was
  filed.

## As built (2026-12-18): non-deductible input tax in 9233

Source: E 2-2025 note 24, "die verausgabte (abzugsfähige oder nicht
abzugsfähige) USt in Kennzahl 9233". Not reviewed by a tax advisor.

- Under the gross treatment, inside the gross windows of the year, the input
  tax that sits in an expense line (the posting is "D category net + tax") is
  counted in the line of VAT paid, the net in the line of the account. What
  a journal line stores decides it: its amount and its tax snapshot
  (`baseAmount`, `amount`). A line whose amount equals base plus tax, with a
  tax other than 0, holds non-deductible tax, and `tax.amount` is the tax
  moved; a deductible line has its net only. Nothing is estimated from a
  rate. The ledger store has `nonDeductibleTaxLines` for it (memory and
  PostgreSQL).
- Only lines on accounts of the kind `expense` that count under a form line,
  of posted entries, in the base currency; entries of source `opening`,
  capitalised assets (cost on an asset account) and unassigned accounts are
  not touched. A reversal and a credit note carry negative amounts and tax
  and move the tax back. The business part of a line with a private share
  is what lies on the account, and so is what moves.
- No total changes: income, expenses, result, corrections and result after
  corrections are as before; the correction share of a partly deductible
  account (9280) is still taken from the whole amount of the account,
  net plus tax. Under the net treatment nothing changes.
- New part `vat_paid_non_deductible` (account: the expense account). In
  `annual_report.lines` a line of such an account shows its net under
  `category` and, once more, its tax under that part; a page does not end
  between the two rows. The summary `vat` of `annual_report.get` still holds
  the four parts of the VAT accounts only. Note code
  `non_deductible_input_tax_in_line` is now
  `non_deductible_input_tax_in_vat_paid`.
- Limits: a line of a foreign-currency receipt whose amount is not base plus
  tax stays in its line; a line that an import stored with another relation
  of amount and snapshot is not recognised. Tax owed as the recipient
  without deduction is in neither line since 2026-12-30 (ADR-0070, Q-78 c is
  open).

## As built (2026-12-22): splitting a private part off a receipt line

The case: a fuel receipt with a private item on it. The reading gives one line per rate, so both
stand in one line. Web only, no migration: the server booked a line with a share of 100 % wholly to the private account
before.

- "Privaten Teil abspalten" on a line of an expense receipt (`privateSplit.ts`, `PrivateSplitFields.tsx`): a gross amount
  and a description; the line is reduced by that amount and a line with the same tax code and a private share of 100 %
  follows it. The gross amounts add up to the cent; a net line stays one only when they do, and net and tax totals may
  move by one cent. "Ganz privat" sets a share to 100 %. A line that is all private shows "Privat: keine Kategorie nötig"
  instead of the category field and gets no category proposal.
- Limits: offered on a reverse-charge line although the booking refuses a share there; "Ganz privat" needs the switch on
  first; component tests only, no e2e; not seen by eye or on a phone; the sentences were not read by the owner.
