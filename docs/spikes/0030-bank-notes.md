# Notes: bank statements and matching, server side

Date: 2026-11-28. Decision: [ADR-0020](../adr/0020-bank-statements-and-matching.md).
Screens are not built yet.

## What exists

- `@marie/bank`: parsers for camt.053.001.02 and .08 and for CSV with a
  column mapping (pure functions, hostile input: 20 MB limit, no document
  type declarations, values stay strings).
- Bank accounts (`bank_account.create | update | list`, in `@marie/ledger`,
  migration 0017). The first one books to the account with the system role
  `bank`, each further one to an asset account `bank.<n>`. Bookings,
  `receipt.book` and `invoice.record_payment` take an optional
  `bankAccountId`; without it nothing changed.
- Statements (migration 0018): `bank_statement.upload` (also
  `POST /api/files/bank-statements?bankAccountId=…`), `preview`, `import`,
  `discard`, `list`. One row per uploaded file, status `uploaded`,
  `imported`, `discarded`. The statement owns its file in the file access
  log. A camt file with a wrong IBAN, currency or balance is refused at
  upload.
- Transactions: immutable; `bank_transaction.list | get | ignore |
  unignore`. State is derived: `open`, `drafted`, `matched`, `ignored`,
  `before_start`.
- Matching (migration 0019): `bank_transaction.match` (invoice, receipt or
  an existing entry), `unmatch`, `book` (category lines, private, transfer
  to another bank account or cash), `suggest`. A link counts while its
  entry is a draft, or posted and not reversed. The database refuses links
  beyond the transaction's amount and beyond what the entry moves on the
  bank account.
- Scopes `bank:read` and `bank:write`. Matching an invoice or an entry also
  needs `ledger:write`, a receipt `receipts:write`; the handler checks it.

## Where it differs from the ADR text

- The bank account lives in `@marie/ledger`, not in `@marie/bank`: the
  booking commands resolve it there.
- A statement is uploaded first and imported in a second step, so a
  preview is possible and the file has an owner from the start.
- The key against duplicates is always a hash over account, booking date,
  amount, counterparty IBAN, remittance, the bank's reference and the
  position among identical rows. The bank's reference alone is not trusted,
  and `NtryRef` is not read.
- The IBAN of a contact is not stored: "IBAN known" is derived from earlier
  posted matches by a query.

## Payments to the tax office (Q-51)

- `bank_transaction.book` with `{kind: "tax_office", vatAmount?}` books a
  payment or a refund: the VAT part as a plain line on `vat_payable`, the
  rest on `private` (income tax and its prepayments are not deductible,
  § 20 Abs 1 Z 6 EStG), no tax lines, so no U 30 figure is touched.
- Limits: `vat_input` is not cleared (the VAT position is the balance of both
  accounts); under the gross method the VAT part is not yet taken out of any
  profit report (under the net method it is neither income nor expense,
  EStR Rz 759); one transfer that covers other taxes (for example payroll
  or social insurance contributions) lands in the private part. Not
  reviewed by a tax advisor.

## Known limits

- Not tested with a real bank file. The camt layout comes from the
  standard as remembered, not from a sample; the handling of reversals
  (`RvslInd`) in particular was not checked at a source.
- The same period uploaded as camt and as CSV gives duplicates: the texts
  differ, so the keys differ.
- A reversed link stays as history and blocks `bank_statement.discard`
  until it is removed with `unmatch`.
- `receipt.book` called directly does not check for a submitted VAT period
  before it creates the draft (matching does); `journal.post` refuses.
- The same bytes uploaded as a statement and as a receipt (either order)
  are rejected with `file_kind_conflict`; a file has one owner. The check
  is in the repositories (`findFileBySha256` says whether a statement holds
  the file; `createFromFile` finds bytes no receipt holds), so the in-memory
  repositories, which do not share files, do not show it; the database
  test does.
- `bank_statement.preview` takes `separator` and `encoding` to read a CSV
  file as chosen; every such preview is a read in the file access log.
- A template install (`chart.install_template`, `chart.install_country_template`)
  now also gives an installed account that has no default tax code the one
  the template names. It never replaces a default that is set (no command
  changes one). Nothing runs it again by itself: an organization gets a
  new default only when someone runs the install again.
- Two transfers that take the same pair of transactions in opposite order
  at the same moment could deadlock; not tested.
- The retention period of a statement file is the country's rule for
  receipts; there is no rule of its own.
- Not built (ADR-0020, open points): fees deducted from an incoming payment (Q-50), one transaction for the
  sum of several invoices, cash discounts, a receipt paid in instalments,
  the ledger balance beside the bank balance. Booking date versus value
  date is open (Q-49).
