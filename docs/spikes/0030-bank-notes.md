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

## Tax account in parts (2026-12-05)

- `{kind: "tax_office", parts: [{part, amount}]}` splits a payment or a
  refund into `vat`, `vat_charges`, `income_tax`, `income_tax_charges`
  (positive minor units, at most one per part, sum equal to the amount that
  is left, else `amount_mismatch`; not together with `vatAmount`, else
  `tax_parts_invalid`). `vat` goes to `vat_payable` (a small business may
  book it too: VAT owed under reverse charge). `vat_charges` goes to the new
  expense category `AT:ea.tax_office_charges` (E 1a line 9230, E 2 note 53,
  `[uncertain]` the line; no tax code), created on first use in an
  organization whose chart predates it (`ensureTemplateCategory`, as the
  disposal categories of ADR-0028), and it cannot be archived
  (`account_cannot_be_archived`). `income_tax` and `income_tax_charges` go to
  `private`; the journal line carries them as `purpose` (migration 0054).
- `tax_account.transfer({date, amount, from, to})` (Umbuchung am
  Abgabenkonto, no bank movement): a draft entry on that date, the `to` part
  booked as a payment would be (debit), the `from` part as a refund would be
  (credit); scope `ledger:write`, risk `draft`, source type `manual`; refused
  when the VAT period of the date was submitted, and at posting in a closed
  year.
- Sources, all read through a secondary source and NOT checked in Findok:
  surcharges (Säumniszuschläge) and deferral interest on the VAT are
  business expenses (EStR 2000 Rz 755); income tax and its prepayments are
  private (§ 20 Abs 1 Z 6 EStG); ancillary charges of personal taxes
  (Säumniszuschläge, Anspruchszinsen § 205 BAO) follow the tax they belong
  to (VwGH rulings on Nebengebühren); the set-off on the tax account is
  § 215 BAO. Not checked: on which day the inflow of a set-off takes place
  for the cash basis. Not reviewed by a tax advisor.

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

## Transactions from the old system and the seam

Built for [ADR-0022](../adr/0022-open-years-from-another-system.md), section
5 (part A: the bank side; the import that creates bank accounts, uploads
the export's transaction file and links entries is part B and is not built).
Migration 0023.

**What was built**

- A fourth statement format `sevdesk` (`parseSevdeskTransactions` in
  `@marie/bank`, no database access). Input: the bytes of the export's
  transaction file (`{ total, objects: [...] }` of `CheckAccountTransaction`
  rows) and the id of one check account; output: a statement with the rows
  of that check account only. Rows of other check accounts are left out and
  not counted.
- Fields read: `checkAccount.id`, `valueDate`, `entryDate`, `amount`,
  `paymtPurpose` (remittance), `payeePayerName`, `payeePayerAcctNo`
  (counterparty IBAN only if it has the layout of an IBAN, spaces and case
  ignored; no check digits), `id`; a `currency` on a row, if there is one,
  must be the bank account's.
- Dates are the first ten characters of the ISO datetime as printed (never
  converted to UTC). Booking date = `valueDate`, else `entryDate`; value
  date = `valueDate`. **Open:** which of the two is the bank's booking date
  is not verified against a real account.
- Amounts: a JSON number or a numeric string, turned into minor units by
  string arithmetic; more than two decimals (after trailing zeros) is
  refused (`0.1 + 0.2` as a double is refused, `19.99` is read as 1999).
- The bank reference is `sevdesk:<id>` and is also the dedupe key (not a
  hash). A newer export that contains the old rows adds only the new ones;
  an id seen twice in one file counts as a duplicate.
- No balances, no period check, no balance check. The period of the
  statement is the first and last booking date of the rows that were kept.
- All statuses are imported: the row is a bank movement whatever the old
  system did with it. The status is **not kept**: a bank transaction has no
  place for it (`details` is for the parts of a batch).
- Rows that cannot be read are skipped and counted by reason in the import
  result (`counts.unreadable`: `no_id`, `no_date`, `bad_date`, `bad_amount`,
  `wrong_currency`); a row of amount 0 counts as `skippedZero` like a bank
  file. The reasons are not stored on the statement (only in the result and
  the preview). A file with no row at all for the check account is refused
  at upload (probably the wrong id).
- Commands: `bank_statement.upload` takes `format: 'sevdesk'` and
  `checkAccountId` (both or neither). The check account is stored on the
  statement (`bank_statement.source_account_ref`, never changed), so
  `preview` and `import` need only the statement id. The same file can be
  uploaded once per bank account, each for its own check account; the same
  bank account with another check account for the same bytes is refused
  (`statement_option_mismatch`).
- Upload size and type: the limit is the existing one (20 MB by default,
  `MARIE_MAX_FILE_MB`, `--max-file-mb` of the import). A generated file of
  60 000 rows and over 10 MB is parsed in under half a second, and 30 000
  rows are imported through the commands (in memory) in under two seconds;
  nothing was measured on PostgreSQL or with a real export. JSON is accepted only for this format (`checkUpload` with
  `allowJson`: an opening brace and a first key, strict UTF-8 over the head;
  the parser checks the rest). It is not part of `sniffMimeType`, so a
  stored JSON file is served as an opaque download, never inline, and the
  browser upload route (`POST /api/files/bank-statements`) cannot offer the
  format: the command line does (part B). While testing a large file,
  `decodeBase64` overflowed the stack of the regular expression engine on
  files of a few megabytes (a repeated group); it now checks length and
  alphabet without one. That also helps large camt files.

**The seam**

- `bank_account.seam_date` (nullable), set by `bank_account.create` and
  `bank_account.update` (`seamDate`, null removes it). The old system's
  transactions lie on or before it, bank files after it.
- Import of `sevdesk`: rows after the seam are skipped and counted
  (`skippedAfterSeam`); without a seam the import is refused (`seam_needed`,
  the message says to set one).
- Import of camt.053 and CSV: entries on or before the seam are skipped and
  counted (`skippedBeforeSeam`). The balance check of a camt file is made
  over all entries of the file before the filter; `entryCount` still counts
  all booked entries of the file. The preview shows what the import would
  skip now.
- `bank_statement` has `skipped_before_seam` and `skipped_after_seam` next
  to `skipped_pending` (all six counts are null together, or none; the
  migration set 0 on statements imported before it).
- A change of the seam is refused (`seam_in_use`) if a stored transaction of
  a statement that is not discarded would lie on the wrong side (an old
  system's transaction after the new seam, a file transaction on or before
  it); removing it is refused while a `sevdesk` statement that is not
  discarded exists (also one that is only uploaded). The command asks the
  repository (`seamConflicts`) and says what is in the way; the database
  refuses the same (`bank_account_guard`) and refuses an insert of a
  transaction on the wrong side, or of an old system's transaction without a
  seam (`bank_transaction_guard`, `marie:bank_transaction_seam`).
- The start date rule is unchanged: transactions before it are stored and
  not open.
- Web app: the statement list labels the format and shows the two skipped
  counts; the import preview and result show them (and unreadable rows); the
  bank account form and list show and edit the seam date with a sentence of
  explanation. Uploading a `sevdesk` file in the browser is not offered. A
  `sevdesk` statement uploaded from the command line shows in the list and
  can be continued or discarded there.

**Limits and open points**

- Booking date versus value date of the old system: see above, unverified.
- A row without a `checkAccount` reference belongs to no account and is
  ignored without a count.
- The row's own status is dropped. Whether a "private" or "transfer" status
  of the old system should mark the transaction is for part B (the links).
- The check digits of a counterparty IBAN are not tested; a wrong IBAN of
  the right layout is stored.
- Only the seam on the bank account separates the two sources. A bank file
  whose entries are all on or before the seam is imported as an empty
  statement (everything counted as skipped).
- The in-memory repositories do not enforce the transaction rule of the
  database (the commands do); the database test does.
- Not tried with a real export; the tests use rows of the shape in spike
  0005.
