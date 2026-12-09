# ADR-0045: Income receipts: a receipt has a direction

- Status: Accepted (2026-12-10); nothing built except the reason of
  section 7
- Decided by: project owner (2026-12-09: work it out as an ADR;
  2026-12-10: one list with a filter; other income documents exist; it is
  built for all self-employed people, so a case that can exist is built,
  a foreign-currency income receipt that shows tax included)
- Date: 2026-12-09, revised 2026-12-10

Builds on [ADR-0020](0020-bank-statements-and-matching.md) (matching),
[ADR-0026](0026-foreign-currency.md) (foreign currency) and
[ADR-0041](0041-import-of-foreign-currency-vouchers.md) (foreign-currency
vouchers of the old system).

## Context

A receipt in MARIE is a document someone else issued for an expense. Its
booking is always `expense_paid` (`packages/receipts/src/commands-booking.ts`).
Money that comes in has two homes today:

- an invoice the person issued in MARIE (`invoice.record_payment`), and
- a bank transaction booked without a document to an income category
  (`bank_transaction.book`, kind `category`; on the bank page "Ohne Beleg
  buchen"). `booking.record_income` does the same without a bank
  transaction and has no screen.

What has no home is income with a document that another party issued: the
statement of a platform that pays out royalties or sales, a credit note a
customer issues instead of an invoice, a refund notice. The owner has such
documents (payout statements in US dollars). Three things follow:

- The document cannot be stored with its booking. The booking "without a
  document" takes no file.
- The old system keeps these as revenue vouchers with a file. The import
  takes them in closed years as booked (a receipt record of kind `other`,
  ADR-0041 since 2026-12-09 also in a foreign currency). In open years a
  revenue voucher is never planned: only one on a tax-office or private
  account becomes a candidate. Every other one keeps the reason
  `document_in_open_year`, whose sentence says it "comes later", and the
  exceptions page says it waits for the mappings. Neither is true for it.
- Income received in cash has no screen at all.

## Decision

### 1. A receipt has a direction

A receipt gets `direction`: `expense` (every receipt today) or `income`.
It is chosen when the receipt is captured and can be changed while the
receipt is not booked. The receipt keeps its states, its file, its
extraction, its checks and its retention. An income receipt is a document
of another party about money the organization receives.

What stays where it is: an invoice the person writes is made under
"Rechnungen" and gets its number there. An income receipt never takes a
number from an invoice series and is never sent.

### 2. Lines, categories and tax codes

The lines of an income receipt name income accounts and tax codes of the
output direction, as the bank form "without a document" already offers
them for a credit. Kinds: `invoice` is not offered for the income
direction (an invoice about income is one the organization issued);
a new kind `self_billing` is the document of section 4 and exists for
the income direction only; `till_receipt` and `credit_note` are not
offered for income either (a `credit_note` reverses an expense when it is
booked, and a document that takes income back is not part of this ADR);
`other` is the default and covers every other document about money
received (a payout statement, a grant notice, a settlement of an insurer,
an interest statement). The screen names the kinds by the direction, so
`other` reads as "other income document" there. No kind decides the tax:
the person chooses the category and the tax code, and the tax codes offered
must include those for income that is no taxable turnover (see "Open"). Assets, low-value assets and vehicles belong to
the expense direction only and are refused on an income receipt.

### 3. Booking

`receipt.book` plans an income receipt as `income_received` through the
same posting policy as `booking.record_income`: the payment date decides
the period, the tax profile decides the treatment of VAT. Nothing new is
decided about tax here; the policy is the one in use for income without a
document. The result is a draft entry linked to the receipt, as today.

`receipt.reopen`, rejection, duplicates and the reversal of the entry work
as for an expense receipt.

### 4. A credit note in place of an invoice

Austrian VAT law knows the credit note by which the recipient of a supply
settles it (§ 11 Abs 7 UStG): it counts as the invoice of the supplier
under the conditions of § 11 Abs 8 UStG (the supplier may show tax
separately, both sides agree to this way of settling, the document
carries the invoice details and is named as such, and it was sent to the
supplier). It loses that effect as far as the supplier objects to the tax
amount in it.

MARIE stores such a document as an income receipt of kind `self_billing`
and books it like any other income receipt. It is not the kind
`credit_note`: that one is a supplier's correction of an expense and is
booked with the opposite sign (decided 2026-12-10, before slice 1). It does not check the four
conditions and makes no statement about whether a given document is one.
What this means for the person's own invoice numbers and for the tax
shown in such a document is Q-72.

### 5. Bank

`bank_transaction.match` with a receipt checks the direction: an expense
receipt with a debit (as today), an income receipt with a credit. The
suggestions for a credit list income receipts that are ready next to open
invoices. A settlement (ADR-0025) may hold income receipts.

The booking "without a document" stays for movements that really have
none (interest, a small refund).

### 6. Foreign currency

An income receipt may be in a foreign currency, with or without tax. It
keeps the document's currency and amounts and carries the two conversions
of ADR-0026, section 2:

- **For the profit calculation:** the amount the bank credited in the base
  currency (ADR-0026, section 4), as an expense receipt does with
  `paidBase`; without a bank transaction the person enters it.
- **For VAT:** the tax base and the tax in Euro by the organization's
  method of § 20 Abs 6 UStG (ADR-0026, section 3; default the last ECB
  rate). The day is the one ADR-0026 names for the output side: under
  cash-basis VAT the day the consideration is received; for a tax profile
  whose VAT follows the supply, the day of the supply (for a period its
  last day). The rate is fixed with the posting.

A document that states its tax amount in Euro (a credit note of section 4
has to, § 11 Abs 1 Z 3 lit f UStG, see ADR-0026, source point 4): the
person can enter that amount, MARIE shows it next to the amount its method
gives and warns when they differ. Which of the two is the tax owed is
Q-72 (e); until it is answered the entry takes the amount of the method
`[inferred]`.

What ADR-0026 holds back for issued invoices (slice 2, Q-61) is the
wording on an invoice the organization writes. An income receipt is
written by the other party, so it does not wait for Q-61. The posting
policy refuses a foreign currency for anything but `expense_paid` today
(`packages/ledger/src/posting.ts`); this slice opens it for
`income_received`.

### 7. Import

With income receipts, a revenue voucher of an open year is planned like an
expense voucher: it needs a target per combination (an income category and
an output tax code), comes in as an income receipt and is booked and
matched by its payment. The combinations of revenue vouchers are part of
the account mapping, shown apart from the expense rows. Until this slice
is built, the voucher gets a reason of its own with a true sentence in
place of `document_in_open_year` (built 2026-12-10:
`open_revenue_voucher_not_imported`).

A foreign-currency revenue voucher of an open year follows section 6 and
the person's choice of ADR-0041, section 3.

### 8. Screens

No new page. Under "Belege": the capture offers the direction; the list
shows it and filters by it; the review form changes its category and tax
code lists with it. The page "Privat" and the VAT pages need no change
(they read entries).

## Slices

1. Model and server: `direction` on the receipt (migration, default
   `expense`), checks, `receipt.book` as `income_received`, the direction
   check of `bank_transaction.match`, suggestions. Base currency only.
2. Screens under "Belege" and the bank page; handbook.
3. Foreign currency, without and with tax (section 6).
4. Import of revenue vouchers of open years (section 7). The true reason
   and sentence for them can be done before, on its own.

Cash income (`booking.record_income` on a screen) is not part of this ADR.

## Sources

- § 11 Abs 7 and 8 UStG 1994, read on RIS on 2026-12-09 (version in force
  since 2025-12-24, last amended by BGBl. I Nr. 97/2025):
  <https://www.ris.bka.gv.at/NormDokument.wxe?Abfrage=Bundesnormen&Gesetzesnummer=10004873&Paragraf=11>
- § 132 Abs 1 BAO, read on RIS on 2026-12-09 (in force since 1999-01-13):
  books, records and the documents that belong to them are kept seven
  years. MARIE's retention of receipt files already follows this period;
  an income receipt gets the same.
  <https://www.ris.bka.gv.at/NormDokument.wxe?Abfrage=Bundesnormen&Gesetzesnummer=10003940&Paragraf=132>

The UStR were not read for this. Nothing here was reviewed by a tax
advisor.

## Answered by the owner (2026-12-10)

1. One list "Belege" with a filter for the direction.
2. There are other income documents than payout statements; section 2
   covers them with the kind `other`.
3. A foreign-currency income receipt that shows tax is built (section 6):
   MARIE is for all self-employed people, not for the owner's cases only.

## Open

1. Q-72 goes to the tax advisor, with (e) on the tax amount of a
   foreign-currency document.
2. Whether the Austrian tax codes of the output direction cover income
   that is no taxable turnover (a genuine grant, damages) was not looked
   at; the slice that builds the screens checks the list and names what is
   missing, with a source.
3. The output side of ADR-0026, section 3, names the day for cash-basis
   VAT only; the day of the supply for the other case is read from its
   source point 2 `[inferred]`.

## Alternatives considered

- **A file on the booking "without a document".** Small, and enough for
  daily use. It gives the import nothing to put a revenue voucher into
  (there is no bank transaction to hang the file on while importing), the
  document is not found under "Belege", and it gets no extraction and no
  checks.
- **A document type of its own beside receipts and invoices.** A third
  store, list, review form and matching path for something that differs
  from a receipt in one property.
- **The kind `credit_note` for the document of section 4.** The German
  word is the same ("Gutschrift"), the booking is the opposite; one kind
  with two meanings by direction would hide that in every place that reads
  the kind.
- **Treat a credit note in place of an invoice as an issued invoice.** It
  would need a number, a PDF and an e-invoice that MARIE did not make.
