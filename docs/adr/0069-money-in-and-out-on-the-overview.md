# ADR-0069: Money in and money out on the overview

- Status: Accepted and built (2026-12-22)
- Decided by: the owner asked for the chart, its filters and the figures (2026-12-22); the definitions below are the main session's
- Date: 2026-12-22

## Context

The overview shows the profit of the year as three figures. The owner wants to see over a period how much came in and went out, how many
receipts were added, how many are still in review and which invoices are open with what amount.

## Decision

### 1. What counts as money

`overview.money_flow` counts what posted entries moved on the bank accounts and the cash box, VAT included, by entry date. It is the flow of
money, not the turnover of the tax law and not the profit; the page says so.

- An entry counts by its net change over all these accounts, so a transfer between two of them counts for nothing.
- Opening balances are left out.
- A reversal is taken off the side of the entry it reverses. Both sides stay as if the mistake had not happened; in another period than the
  original, a side can be negative.
- "Ohne Privates" takes the lines on the private account and the accounts below it out of an entry. A bill the owner paid privately moves no
  money of the business and never counts.
- With one account chosen, everything on that account counts, transfers too, as on its statement.

### 2. Period, steps and comparison

The period filter is the one of the lists (ADR-0053), opens at this year and stands in the address with `account` and `private=no`. The steps
follow the length: days up to 31 days, weeks up to 93, months up to three years, then years. The comparison is the same days a year before, up
to today at most, so a running year is not measured against a whole one.

### 3. The chart

Money in stands above the line, money out below it, on one scale, with the balance as a line (not for single days). Position tells the two
apart, so the chart works in every theme (ADR-0061) and without colour. It is drawn with HTML and a little SVG, no chart library. A column is a
link into its own days, a day into the journal; one tab stop, arrow keys, and a table with every value.

### 4. What is open today

Receipts in review and open invoices are figures of today and stand above the filters, which do not touch them. Receipts added follow the
period, by the day they reached MARIE and not by their date.

## Alternatives

- **Income and expenses instead of money**: that is "Jahr bisher" and the annual report.
- **Raw bank transactions**: they miss the cash box and imported years without statements, and count transfers.

## As built (2026-12-22)

No migration. Limits:

- Money not booked yet is missing; the page names the number of open bank transactions.
- Base currency only.
- A transfer booked as two entries (over "Zu klärende Buchungen", or in imported years) counts on both sides.
- After an import every receipt taken over was added on the day of the import; the figure names how many came from the old system.
- "Today" is the UTC day on the server; a negative side of a column is not drawn, only written.
- The open invoices and the receipts in review stand twice on the page (the tables further down were kept).
- Never run with the owner's books; the sentences were not read by the owner.
