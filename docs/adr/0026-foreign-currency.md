# ADR-0026: Documents in a foreign currency: two Euro amounts, one for VAT and one for the money that moved

- Status: Accepted
- Date: 2026-12-01
- Decided by: project owner (drafted by the main session)

Nothing here was reviewed by a tax advisor.

## Context

MARIE refuses every document in a currency other than the base currency. A
receipt records its currency but cannot be marked ready; booking and issuing
answer `foreign_currency_unsupported`; bank accounts are in the base currency
only ([ADR-0020](0020-bank-statements-and-matching.md)); the import from
another system skips such documents (`currency_foreign`). Design rule 2 of
[DATA_MODEL.md](../DATA_MODEL.md) says that an amount in a foreign currency
also stores the base amount and the rate; no column exists for it.

The first user has such documents: mainly subscriptions of suppliers abroad,
invoiced in US dollars, paid by card from a Euro account, with the tax owed
by the recipient. Issued invoices in a foreign currency are rare.

The old system converts a document with one rate of one day. The sources
below show that one rate does not fit the first user: value added tax and
income tax ask for the Euro amount at different moments.

### What the sources say

Markers as in [REQUIREMENTS_AT.md](../REQUIREMENTS_AT.md) section 0. The
three paragraphs of the UStG were read verbatim in the RIS by the main
session on 2026-12-01; § 19 EStG by a fetch agent only. The guideline
paragraphs were read by the main session in the full text (UStR version of
10 December 2025, EStR version of 21 April 2026).

1. **Which rate for VAT.** § 20 Abs 6 UStG 1994 (version in force since
   2021-07-01) [V] gives three ways to convert values in another currency:
   - the average rate that the Federal Minister of Finance sets for the
     period;
   - instead, the last rate published by the European Central Bank;
   - the rate of the day, if each amount is proven by bank notices or rate
     slips.

   UStR 2000 Rz 2731 [G] (read by the main session): the average rates are
   published monthly as customs value rates; the ECB rate may be used since
   2013.
2. **Which moment for VAT.** The same paragraph [V] and Rz 2731 [G]: the
   period in which the supply is carried out; or, when the consideration is
   received before the supply, and under cash-basis VAT (§ 17), the period in
   which it is received.
3. **Tax owed by the recipient.** § 19 Abs 2 Z 1 lit b UStG 1994 (version in
   force since 2025-12-24) [V]: also under cash-basis VAT, the tax debt for a
   consideration not yet received arises at the end of the month of the
   supply; the shift by one month for a late invoice does not apply to
   services of a business abroad (§ 19 Abs 1 second sentence). So for the
   subscriptions above the moment is the supply, not the payment
   `[inferred]`: the statute speaks of the supplier receiving the
   consideration, and the project reads rule 2 the same way for the
   recipient.
4. **The invoice.** § 11 Abs 1 Z 3 lit f UStG 1994 (version in force since
   2025-12-24) [V]: an invoice in another currency also states the tax amount
   in Euro, converted by a method of § 20 Abs 6. If the Euro amount is not
   fixed when the invoice is issued, the invoice states traceably which
   method is used. The input tax follows the Euro amount stated, or the one
   the stated method gives. UStR 2000 Rz 1517 [G]: if the invoice has neither,
   the recipient may deduct from the lowest Euro amount the methods give,
   without a corrected invoice.
5. **Income tax, cash basis.** § 19 Abs 1 and 2 EStG 1988 [L]: income counts
   in the year it flows in, expenses in the year they are paid. EStR 2000
   Rz 671 (version of 21 April 2026, read by the main session, an
   interpretation aid): rate gains on business in a foreign currency show at
   the payment as a higher income or a lower expense. No rule was found that
   names a rate for the cash-basis calculation; the amount is what moved
   `[inferred]`. EStR Rz 2184 and 2187, written for the balance sheet: a
   price paid in cash is the foreign amount at the rate of the day of the
   payment; bank fees for getting the currency are not part of the
   acquisition cost.

Not found: of which day the "rate of the day" of point 1 is, and whether a
margin inside a bank's rate harms it; a rate for the cash-basis calculation.
Not looked for: rulings of the courts.

## Decision

### 1. The ledger stays in the base currency

Journal lines carry base-currency amounts only. A document keeps its own
currency and amounts as issued. Nothing is revalued at the end of a year:
cash-basis accounting has no open receivables or payables on the books.

### 2. A foreign-currency document carries two conversions

- **For VAT:** the tax base and the tax in Euro, by a rate of § 20 Abs 6 at
  the moment the VAT rules name (section 3).
- **For the income and expense calculation:** the Euro amount that moved on
  the bank account (section 4).

Both are stored with the posting: the amount in the document's currency, the
currency, the rate, the day of the rate and its source (`ecb`, `bmf`,
`bank`, `document`, `manual`). A difference between the two is no entry of
its own: the VAT figures go to the VAT return, the money amount goes to the
profit calculation.

### 3. The rate for VAT

- The organization has one method, a setting of the country module. Default:
  the last rate published by the ECB on or before the day in question. The
  monthly average rate of the ministry is the second choice of the setting.
  The rate of the day proven by a bank notice is not offered until Q-59 is
  answered.
- The day in question:
  - incoming, tax owed by the recipient: the day of the supply (for a
    period, its last day);
  - incoming, with Austrian VAT shown: no conversion; the Euro tax amount on
    the invoice is entered and is the input tax. Without it the person
    enters the lowest amount the methods give (UStR Rz 1517) and the receipt
    carries a warning;
  - issued, cash-basis VAT: the day the consideration is received.
- A rate is fixed with the posting and never recalculated.

### 4. The amount for the profit calculation

- The document is paid from an account in the base currency: the amount of
  the bank transaction, or the part matched to the document. The rate stored
  is derived from it (source `bank`).
- No bank transaction (paid in cash, or booked by hand): the person enters
  the Euro amount (source `manual`); the ECB rate of the payment day is the
  suggestion.
- What the bank charged on top in a line of its own is a fee with its own
  entry, as today.

### 5. Where rates come from

A table of rates per day, currency and source. The server can fetch the
reference rates of the ECB (a public file, no account, nothing about the
installation in the request); fetching is a setting that an installation
may switch off. A rate can always be entered by hand. A day without a rate
uses the last earlier one; if none is stored, booking stops with a typed
error and does not guess.

### 6. In two slices

1. **Incoming receipts** in a foreign currency, paid from a Euro account or
   booked by hand. Covers the subscriptions and the documents the import
   skips today.
2. **Issued invoices** in a foreign currency: the tax amount in Euro on the
   invoice or, under cash-basis VAT, the sentence naming the method (source
   point 4); the e-invoice; a payment in Euro for an invoice in dollars.
   Needs Q-61 first.

### 7. Not part of this decision

Bank accounts, card accounts and cash in a foreign currency; a base currency
other than the Euro; the accrual basis; estimates in a foreign currency; the
import of foreign-currency documents of closed years (they come in as
booked, in Euro, if the old system exported Euro amounts; not looked at).

## Consequences

- A receipt in dollars can be booked the moment it is matched to its bank
  transaction, without anyone looking up a rate.
- The VAT return and the profit calculation show different Euro amounts for
  the same document. The receipt screen has to show both and say why.
- With the tax owed by the recipient, tax and input tax are the same figure;
  the choice of the rate changes the lines of the return, not what is paid.
- A receipt whose supply lies in a filed period and that is booked later
  follows the existing rules for late documents; nothing new.
- Migration: columns on receipts, issued documents and journal postings, the
  table of rates, and the check `foreign_currency` on receipts turns from an
  error into the checks of section 3.

## Open

1. Q-59: may the Euro amount of the bank transaction serve for VAT as well
   (rate of the day)? It would make the two amounts one in most cases. The
   check of 2026-12-01 found the wording to cover a charge on the day of the
   supply; another day and the bank's margin stay open.
2. Q-60: the amount for the profit calculation, and a conversion fee inside
   the bank's rate.
3. Q-61: issued invoices under cash-basis VAT.
4. The moment for the recipient in source point 3 is the project's reading.
5. The publication times and the file format of the ECB rates, and where the
   ministry publishes its monthly rates in a machine-readable form, were not
   looked at.
6. What the export of the old system holds for a foreign-currency document
   (a rate, a Euro amount): looked at on 2026-12-08, see
   [ADR-0041](0041-import-of-foreign-currency-vouchers.md) (Euro and
   foreign amounts, no rate; the import is decided there).

## Status of implementation

Built 2026-12-01: the first slice for receipts that show no tax on the
document (reverse charge, intra-community, no tax), server and web
([notes](../spikes/0034-foreign-currency-receipts-notes.md)).

Beyond the decision: when the supply lies after the payment, the rate of the
payment day is used (the consideration is paid before the supply; § 20 Abs 6
first sentence, read for the recipient, `[inferred]`).

Not built: a receipt in a foreign currency that shows Austrian tax
(section 3); the monthly rate of the ministry and the setting for the method
(section 3); the stored source `bank` for the rate derived from the payment
(only the amount paid is stored); a screen for the rates; a foreign receipt
in a settlement, in several payments, and in the import from another system;
the second slice (section 6).

## Alternatives considered

- **One rate per document, at the document date** (as the old system does).
  Simple, but under cash-basis accounting the expense is the money paid,
  which differs from it; and the person would have to correct each amount to
  the bank statement by hand.
- **The bank amount for everything.** One figure, and what many small
  businesses do. Not chosen as the default because the statute lists the
  proven rate of the day as a right with a condition, and the first reading
  of it is open (Q-59). The setting of section 3 can add it.
- **A ledger in several currencies.** Needed for foreign-currency bank
  accounts; too much for documents paid from a Euro account.
