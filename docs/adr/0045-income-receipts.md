# ADR-0045: Income receipts: a receipt has a direction

- Status: Proposed (written 2026-12-09 on the owner's request; nothing
  built)
- Decided by: project owner (2026-12-09: work it out as an ADR); the
  points under "For the owner" are open
- Date: 2026-12-09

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
`credit_note` on an income receipt is the document of section 4;
`other` is the default. Assets, low-value assets and vehicles belong to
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

MARIE stores such a document as an income receipt of kind `credit_note`
and books it like any other income receipt. It does not check the four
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

An income receipt may be in a foreign currency when none of its lines
carries tax. It then keeps the document's currency and amounts, and its
entry takes the amount the bank credited in the base currency, as an
expense receipt does with `paidBase`. An income receipt in a foreign
currency with a tax amount is refused until the output side of ADR-0026
(slice 2) exists: the rate for output tax is not decided there.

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
3. Foreign currency without tax (section 6).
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

## For the owner

1. One list "Belege" with a filter for the direction (assumed here), or a
   list of its own for income receipts?
2. Are the payout statements of the platforms the whole case, or are there
   other income documents (customers who settle by credit note, grants,
   insurance payments)? The kinds offered in section 2 follow from that.
3. Section 6 refuses a foreign-currency income receipt that shows tax. Is
   there such a document in practice?
4. Q-72 goes to the tax advisor.

## Alternatives considered

- **A file on the booking "without a document".** Small, and enough for
  daily use. It gives the import nothing to put a revenue voucher into
  (there is no bank transaction to hang the file on while importing), the
  document is not found under "Belege", and it gets no extraction and no
  checks.
- **A document type of its own beside receipts and invoices.** A third
  store, list, review form and matching path for something that differs
  from a receipt in one property.
- **Treat a credit note in place of an invoice as an issued invoice.** It
  would need a number, a PDF and an e-invoice that MARIE did not make.
