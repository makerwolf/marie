# Spike 0017: import of the closed years of a sevdesk account, as booked

Status: built; not yet run against a real export. Since ADR-0022 (accepted) the person chooses per year whether it is imported closed or open (section 3, "Years"); open years are recognised and counted, not imported yet. Basis: [ADR-0017](../adr/0017-rules-by-date-and-imported-years.md) (points 5 to 7), the structure of the export in [spike 0005](0005-sevdesk-export-notes.md) and `scripts/sevdesk-export.mjs`, the ledger, receipts and file store of spikes 0010, 0012, 0015 and 0016. This file records what was built, every rule by which the import derives its records, the reason codes, what is not imported, and what is open. It holds no value and no count of any real account.

## 1. What was built

| Part | Where | What it does |
| --- | --- | --- |
| Mapping core | `packages/import-sevdesk/src/plan.ts` (pure), `allocate.ts`, `decimal.ts` | An export in memory in, a neutral import plan out: accounts, receipts with file references, entries with lines, a summary per year, problems by reason code. No file system, no clock (today is passed in), no database. |
| Export reader | `export-reader.ts` | Reads the directory `scripts/sevdesk-export.mjs` writes (one JSON per resource, `files/voucher-<id>.<ext>`), sniffs every file once (type from the bytes, size, SHA-256). |
| Runner | `runner.ts` | Applies a plan through the command layer as the importing user: accounts, receipts with files, entries, then archives the imported accounts and closes the imported years. Idempotent and resumable. |
| Report | `report.ts`, `reasons.ts` | Reason codes, record kinds, resource and field names, counts, year labels. Nothing else fits into its shapes. |
| Commands | `packages/ledger/src/imports.ts`, `receipt.import` in `packages/receipts` | `import.start_run`, `import.finish_run`, `import.list_runs`, `import.list_refs`, `import.account`, `import.entry`, `fiscal_year.close`, `fiscal_year.list`, `receipt.import`. Scope `import:write` (closing a year: `ledger:post`); all writing ones are risk `irreversible`, so an agent always needs a human's confirmation. |
| Persistence | `packages/db/migrations/0008_import.sql`, `import-repository.ts` | External references, import runs, imported accounts and years, imported receipts. |
| Command line | `packages/server/src/import-sevdesk.ts` (+ `-main.ts`) | `pnpm import:sevdesk`. It lives in `@marie/server` because only the composition root may wire the database, a storage adapter and the country module (`scripts/check-boundaries.mjs`). |
| Bank mapping | `packages/import-sevdesk/src/bank-mapping.ts` | The template of the mapping (one entry per check account of the export), its strict validation (codes and counts only) and the application of a valid mapping to a plan. |
| Bank commands | `import.bank_account` (`packages/ledger/src/imports.ts`), `import.bank_match` (`packages/bank/src/imports.ts`), migration `0024_import_bank_account_reference.sql` | Find or make the bank account of a check account and remember it by an external reference (target type `bank_account`); link a stored transaction of the old system to an imported entry. Scope `import:write`, risk `irreversible`. |
| Synthetic export | `packages/import-sevdesk/src/testing.ts` | Invented data covering every rule; tiny generated file bytes; a generator for thousands of documents. |

## 2. What the entries are

sevdesk bookkeeping system 1.0 with cash-basis accounting has **no journal**. A booking there is a voucher (expense `creditDebit = C`, revenue `D`) or an invoice with positions per booking account, marked as paid by bank transactions (`CheckAccountTransactionLog`, `amountPaid`, `bookingDate`). The entries this import creates are therefore a **reconstruction of what sevdesk reported, derived per payment, not a copy of a journal**. Where sevdesk's reports and this derivation differ (an unknown field, a semantic the export does not show), the old system's filed returns are the truth, not MARIE's imported entries. ADR-0017 point 7 keeps the unchanged export as the record of what the old system held.

## 3. The rules

`--until` is the day up to which the old system was used; it may be any calendar date, and records dated on or after it are out of scope. `--closed-through <YYYY|none>` (required, no default) names the last year imported as **closed**; its 31 December must lie before `--until`. The **boundary** is the first of January after that year (with `none`, nothing is closed and every date counts as "on or after the boundary"). Every year from the boundary up to the year of the last day before `--until` is an **open** year: recognised and counted, **not imported yet** (ADR-0022, sections 1 and 3; the account mapping that open years need is a later slice). "Closed years first, open years after" holds by construction, since there is one boundary. A year imported as closed can never be opened again, which is why there is no default. Dates are the calendar date as sevdesk printed it (first ten characters of the ISO datetime, in its own offset; converting to UTC would shift local midnight back one day). Amounts are decimal strings parsed to integer minor units without floating point (more than two significant decimals: unreadable); rates are parsed to basis points.

**Which documents.**

1. A voucher with status 50 or an invoice with status 100 is a draft: skipped. (Invoice status 100 as draft is the sevdesk API's meaning, not verified against the account: spike 0005 saw 200 and 1000 only.)
2. The date (`voucherDate`, `invoiceDate`) must be a calendar date between the year 2000 and the end of next year; otherwise skipped (`date_missing`, `date_implausible`).
3. The currency must be the base currency (EUR). A missing currency is **not guessed**: skipped, unless the run is told `--assume-eur-if-currency-missing`, which takes EUR and flags every such document. Another currency: skipped.
4. A document needs positions: a position's parent must be in the export (orphan positions are counted and ignored); a document without positions is skipped.
5. Per position `sumNet`, `sumTax`, `sumGross` must be readable with net plus tax equal to gross, and `taxRate` readable (0 to 1000 %), else the whole document is skipped. (For invoices, the accounting variants of the sums are accepted and one missing sum is taken from the identity; invoice position fields are the least verified part, see section 7.) A voucher position needs its booking account (`accountingType`). All-zero positions are left out.
6. If the header sums are all readable they must equal the sum of the positions (`sums_mismatch`).
7. A voucher must be `C` or `D`.
8. Rows that appear twice identically (the paginated export lists a record twice) are merged; different rows with the same id are all skipped.
9. A document dated on or after `--until` is skipped (`document_after_cutover`) unless a payment of it before the boundary exists. A document dated from the boundary up to before `--until` is skipped (`document_in_open_year`) unless a payment of it before the boundary exists. A document dated before the boundary is skipped (`document_open_at_boundary`) when no payment of it lies before the boundary (it is unpaid, or paid only in an open year or later, or none of its payments could be imported): imported, it would be a frozen receipt that can never be booked. The exception is a document with nothing to pay (total zero), which comes in when it is dated before the boundary. A skipped document still shows what its payments said: a payment in an open year is counted (`payment_in_open_year`) and a refused payment keeps its own reason, so nothing hides behind the document's reason (for a document on or after `--until` only the payments in an open year are kept).

**Payments become entries.** For each payment link of a voucher or invoice (log rows pointing at `Voucher` or `Invoice`; the object reference is found by its `objectName`, so the exact field name does not matter):

10. One entry per payment, dated at the booking date of the link (`bookingDate`, else the value date of the bank transaction); a missing or implausible date skips that payment. A payment dated on or after `--until` is not imported (`payment_after_cutover`: it belongs to the time after the old system). A payment dated from the boundary up to before `--until` is not imported either (`payment_in_open_year`: it belongs to an open year and waits for the later slice). Only payments before the boundary become entries. A document that is imported with a payment before the boundary and a valid payment on or after it is flagged `document_partly_paid_at_boundary` (the receipt is frozen with the early entries; the rest is left for the open years).
11. Payments are taken in date order (then link id). `amountPaid` of a link is a JSON number (a numeric string is accepted too) **signed from the bank's point of view**: negative for an expense voucher (money out), positive for a revenue voucher and for an invoice (money in); the documents' own sums are positive. A JSON number goes through a decimal text rounded to two places and is refused if more than float noise is lost. The payment is the absolute amount when its sign is the one of the document's direction. The opposite sign (money in for an expense, money out for a revenue document or invoice) is a refund or repayment: **skipped, not interpreted** (`payment_opposite_direction`). A missing, zero or unreadable amount is `payment_amount_invalid`. For a document with a negative total (a credit) the bank sign is not in the documented structure: its payment links are skipped (`payment_negative_total`); a negative document paid without a link is still imported, signed like the document. Every link is counted by the status after the link (`toStatus`): 200 as `payment_link_status_200`, anything but 200 and 400 as `payment_link_status_other`; all of them are imported.
12. **Proportional allocation.** A payment covers a share of every position, taken from what is still open of each position: gross spread in proportion to the open gross, remainders by the largest fractional part (ties to the earlier position); inside a position the tax is the open tax in the same proportion, rounded half away from zero, and the net is what remains of the gross. A payment that covers all that is open takes exactly the rest. So each entry balances, and **the parts of all payments of a document add up to the document, position by position, to the cent**. A payment larger than what is open is skipped (`payment_exceeds_document`); a partial payment of a document whose positions have different signs cannot be split (`payment_mixed_sign_partial`).
13. Lines of an expense voucher (`C`): debit each position's imported booking account with the net part (carrying rate, base and tax as the source had them), debit the technical account "input tax (imported)" with the tax, credit the check account of the bank transaction with the gross. A revenue voucher (`D`) and an invoice are the mirror image, with "output tax (imported)". Signs follow the document: a negative voucher gives negative lines. A zero line is never written.
14. Invoices: there is no booking account in the export for issued invoices, so revenue is booked on one technical account per tax type and rate (`invoice revenue (<taxType>, <rate> %), imported`).
15. A paid document without any payment link (status 1000 or 750, or `paidAmount` ≠ 0) gets one entry dated at `payDate` for `paidAmount` (the whole document if it is missing), against the technical account "payment account unknown (imported)", flagged `payment_without_link`. A link whose bank transaction or check account is not in the export uses the same account (`payment_transaction_unresolved`).
16. An unpaid document gets no entry, and nothing else of it is imported: it is skipped by its date (`document_open_at_boundary` before the boundary, `document_in_open_year` in an open year, `document_after_cutover` on or after `--until`). `document_unpaid` no longer exists. It used to flag an unpaid voucher that came in as a receipt without entries; since such a receipt is frozen and could never be booked, the case is now a skip, and every unpaid document falls under one of the three date reasons, so a separate code for "unpaid" would never be set on a record that is kept.
17. Counter-accounts: one imported MARIE account per check account (kind asset, name from the source) **that is not mapped to a bank account**. A check account with `target: "bank_account"` in the bank mapping (see "Bank" below) has no imported account: its payments move the ledger account of its bank account. Without `--bank-mapping` every check account is an imported account, as before.

**Bank (ADR-0022, section 5; needs `--bank-mapping`).** 17a. The mapping file lists every check account; the person decides per account `target`: `"bank_account"` (the account becomes a MARIE bank account, its transactions are stored) or `"none"` (the account stays an imported, archived account; nothing of its transactions is stored). `null` (the template value) means not decided and is refused for a check account that has transactions before `--until` or that a payment in scope uses. 17b. **Bank account:** by the external reference (source kind `bank_account`, source id the check account id; target type `bank_account`, migration 0024); else the existing bank account with the same IBAN (the reference is added to it, its name and start date stay); else a new one (`import.bank_account`, built on the logic of `bank_account.create`: the first bank account of an organization books to the ledger account with the system role `bank`, every further one gets an asset account of its own). Start date of a new one: 1 January after `--closed-through`, or the earliest transaction of the account in the export when no year is closed. The bank account and its ledger account are not imported accounts and are never archived by the run; the run reopens only imported accounts for the entries that need them. 17c. **Seam:** the mapped `seamDate` is set with `bank_account.update` when it differs. A refusal (for example `seam_in_use`, when stored transactions would lie on the wrong side) is counted as `rejected:<code>` and `bank_transactions_not_stored`: nothing of that check account is stored in this run; its entries are booked on the bank account all the same. 17d. **Transactions:** the transaction file of the export is uploaded once per mapped check account as a statement of format `sevdesk` (`bank_statement.upload`, then `bank_statement.import`); the counts of the result (added, duplicates, after the seam, of amount 0, unreadable by reason) go into the report. A statement that an earlier run imported (the same bytes) is counted as existing and not read again; an export with more rows is another file: the rows the bank account has are duplicates (key `sevdesk:<id>`), only the new ones are added. 17e. **Entries:** the counter line of a payment of a mapped check account names the ledger account of the bank account; everything else about the entry is as before (source type `import`, tax code `imported`, left out of the filing queries). If the bank account of a mapped check account could not be made, its entries are not imported (`dependency_failed`, the year stays open); a later run continues. 17f. **Matches:** for every entry whose payment link names a transaction of a mapped check account, `import.bank_match` links the stored transaction (by the key `sevdesk:<transaction id>` on the bank account) to the entry, with the amount of the payment signed like the transaction. It is idempotent (the same pair is `existing`), also for an entry of a closed year in a later run, and ignores the start date of the bank account (the old years are stored, not open). The database rules of migration 0019 apply (direction, not more than the transaction, not more than the entry moves on the bank account). A transaction that is not stored (after the seam, unreadable, or its account was not stored in this run) is counted as `bank_match_transaction_missing`, a refusal of the database as `rejected:<code>`; neither leaves a year open, because the entry itself is in. `bank_transaction.match` is not used: it refuses transactions before the start date and drafts the entry itself.

**Receipts.** 18. Every non-skipped voucher with a payment before the boundary (or with nothing to pay and dated before it) becomes a receipt with origin `import`, as booked: header (supplier name, VAT number, document number from the voucher description, issue date, due date, IBAN as payment hint, currency, net/tax/gross totals, kind `invoice` for expenses and `other` for revenue vouchers), one line per position on its imported account with net, tax and the rate, and its original file. Its entries carry it on their lines (`journal_line.receipt_id`), any number of them, also none. 19. Issued invoices get no receipt and no stored PDF (see section 6).

**Files.** 20. The file is the export's `files/voucher-<id>.<ext>`; its type is decided from the bytes (PDF, JPEG, PNG, XML), the name and extension are never trusted. A voucher without a file reference, with a reference but no file in the export, with an empty or unsupported or too large file, or with the same bytes as another receipt (a file belongs to one receipt) is imported **without** a file and counted. 21. Retention: `retain_until` comes from the country module for the latest date the record relates to (its own date and its imported payments). Where the module refuses for that date (`OutsideKnowledgeError`), the file keeps what a capture today would get and is counted `retention_capture_date_used`. A period that had ended before the import is counted `retention_already_expired`.

**Accounts.** 22. One MARIE account per booking account in use (per direction: a booking account used for expenses and for revenue gives two), per check account, plus the technical ones. The name is the source's, its original number (`skrAt`) is kept on the external reference; the account is created marked as imported, hidden in the simple mode, and **archived after the import**. Nothing is mapped to MARIE's categories.

**Years.** 23. After a successful run the years from the earliest imported record up to the last closed year (`--closed-through`) are closed and marked imported; open years are never closed. The run records the last closed year (`import_run.closed_through_year`, migration 0022; set at the insert, never changed; `import.start_run` takes `closedThroughYear`, `import.list_runs` returns it). A later run with a larger `--closed-through` on a fresh export imports the newly closed year: nothing of it was imported before, and what exists is found again by its external reference (a voucher paid partly in the old and partly in the new closed year gets its second entry on the frozen receipt of the first run). A year in which something could not be imported (a command refused it) stays open (`year_left_open`). The plan lists the open years and, per year in the summary, its mode (`closed` or `open`) and for an open year how many documents (`document_in_open_year`) and payments (`payment_in_open_year`) were left for later.

## 4. Choices where the brief left them open

**Keeping imports out of the filings, with the original tax information visible.** Both of the proposed mechanisms, plus a refusal:

- The lines keep rate, base and tax as the source had them (`tax_rate_bp`, `tax_base_amount`, `tax_amount`, on the category line, as MARIE's own postings do) under the tax code `imported`. The database requires a tax code with the three figures, so "no code" is not possible with the existing schema; a code no country module knows is the neutral value. The VAT lines on the technical accounts carry no tax fields, as in MARIE's own postings, so nothing is counted twice if anyone ever aggregates.
- The two queries that feed a return (`listTaxLines`, `latestTaxedPostedEntryDate`) leave out entries with `source_type = 'import'`. So an imported entry can neither be picked up by a computation nor block a later tax profile start. The in-memory repository does the same.
- `vat_return.compute`, `prepare` and `export` (from a period) answer with the typed refusal `imported_year` ("Imported year: no filings are computed ...") when the period touches a year marked imported. The check comes before anything is asked of the country module, so it holds also when the module happens to know the year (tested with 2026 and the Austrian module). Why both: the refusal says why in words and covers the figures; the query exclusion makes a filing impossible even if a future command forgets the check.

**Receipt model.** `receipt.origin` (`capture` | `import`) and a new terminal status `imported`. An imported receipt is inserted in `inbox`, filled (lines, file) and moved to `imported` in the same transaction; from then on a trigger refuses every change, and the lines and files guard refuses writes. It has no `journal_entry_id` (that link is for one booking draft of a normal receipt); its entries reference it from their lines, which already allowed any number of entries. Normal receipts keep all guarantees: the status machine is unchanged for them, and `imported` can only be reached by a receipt with origin `import`, from `inbox`, and the origin never changes. `receipt.get` shows no booking checks for an imported receipt. Cost: one new status in the output type of the receipt commands.

**Marking accounts.** `account.origin` (`native` | `import`), exposed as `imported` on the account output. Created with `visible_in_simple_mode = false`, archived (`active = false`) by the runner at the end through `account.set_active`, so nobody can book on them (`createDraft` refuses archived accounts).

**External references.** One table `external_reference` (source system, kind, id, optional number, target type and id, run) with unique indexes per organization on the source and on the target, written in the same transaction as the record by the import commands, never changed or deleted. Kinds used: `booking_account`, `check_account`, `technical_account`, `voucher`, `payment_link`, `unlinked_payment`. Entries use the payment link id as source id (`<voucher|invoice>:<id>` for a payment without a link).

**Closing years.** `fiscal_year.close` (risk `irreversible`, scope `ledger:post`), `fiscal_year.list`. A closed year is refused by the posting trigger as before. The migration adds `fiscal_period.imported` and refuses any change or deletion of an imported year; a year closed natively can still be handled with SQL as before (no command reopens a year).

**Import run.** `import_run` records start, who, source system, cut-over date, status (`running`, `completed`, `failed`, `abandoned`) and counts by kind and reason code (counts only). A new run marks earlier runs of the same system that never finished as `abandoned`.

## 5. Idempotent, resumable, audited

- Every record is created by one command in one transaction (record, external reference, audit event). The runner prefetches the external references of the system (`import.list_refs`) and only issues commands for what is missing, so a second run writes its own run record and nothing else (tested: audit events grow by two). The commands are idempotent on their own too (`created: false`).
- A run that stops half-way (the process dies, the database goes away) leaves consistent records, no closed year and a run record `failed` (or `running`, then `abandoned` by the next run). Running the same command again continues; the final state equals that of an uninterrupted run (tested with an injected failure).
- Accounts that an earlier run archived are reactivated for the entries that still need them and archived again at the end of the run.
- All commands run as the importing human user (`channel: job`); `audit.verify` is intact after an import (tested). The audit log records the command inputs; for `receipt.import` the file is replaced by its name, size and SHA-256.

## 6. What is not imported

Contacts, offers and order confirmations, parts, bank transactions as bank records **unless a bank mapping is given** (then the transactions of every check account mapped to a bank account are stored as bank transactions, up to its seam date; without it they are only read to find the check account of a payment), tags, credit notes, the carry-over into the first MARIE year (fixed assets, open items at the cut-over, the VAT of the last period), mapping old accounts to MARIE's categories, any call to sevdesk. **Issued invoices: their payment entries are imported; their PDFs are not**, because MARIE has no document model for issued documents yet. They are counted (`invoice_document_not_stored`); the unchanged export stays the archive (ADR-0017 point 7). Voucher positions marked as assets come in as booked, without depreciation or an asset record (`position_asset`). Foreign-currency documents, drafts and everything under a skip reason below are not in MARIE at all.

## 7. Reason codes

Everything a report may say besides counts, field and resource names and year labels. `skipped`: the record, or the part the code is about, is not imported. `flagged`: it is imported, look at it. `info`: a fact about the run. A command of MARIE that refuses a record is counted as `rejected:<code of the refusal>` (never its text). A refused bank mapping is not a reason code of the report: the command stops with exit code 1 and names codes and counts (`bank_mapping_undecided`, `bank_mapping_unknown_account`, `bank_mapping_seam_missing`, `bank_mapping_seam_not_before_until`, `bank_mapping_seam_after_last_transaction`, `bank_mapping_bank_account_invalid`, `bank_mapping_iban_duplicate`, `bank_mapping_no_transactions`, `bank_mapping_duplicate_account`, `bank_mapping_target_invalid`, `bank_mapping_unknown_field`, `bank_mapping_wrong_until`, `bank_mapping_unreadable`), never a name, an IBAN or a date from the file.

| Code | | Meaning |
| --- | --- | --- |
| `manifest_missing` | flagged | The export has no `manifest.json`: nobody can tell whether it is unchanged since it was fetched. A dry run reports it; a real run refuses unless `--allow-unsealed` is given. |
| `manifest_mismatch` | skipped | The files of the export do not match their manifest (counts by kind: `file_changed`, `file_missing`, `file_unlisted`, `manifest_unreadable`). The command stops before reading anything, exit code 1; never overridden by a flag. |
| `resource_missing` | flagged | A resource file of the export is not there (the import needs it for the part it feeds). |
| `resource_unreadable` | flagged | A resource file of the export is not valid JSON of the expected shape. |
| `row_unreadable` | skipped | A row has no usable id. |
| `row_conflicting_duplicate` | skipped | Two different rows claim the same id; all of them are skipped. |
| `row_duplicate_merged` | info | Identical rows with the same id (the paginated export listed a record twice) were merged. |
| `document_draft` | skipped | A draft is not a booking. |
| `document_after_cutover` | skipped | The document is dated on or after the cut-over date and no payment of it before the boundary of the closed years is known. |
| `document_in_open_year` | skipped | The document is dated in an open year (after the last closed year, before the cut-over date) and no payment of it before the open years is known: left for the open year, not imported yet. |
| `document_open_at_boundary` | skipped | The document is dated in a closed year but no payment of it lies in a closed year (unpaid, or paid in an open year or later): not imported, since a frozen receipt could never be booked afterwards. |
| `document_partly_paid_at_boundary` | flagged | The document is paid partly in a closed year and partly later: imported as a frozen receipt with the entries of the closed years; the rest is left for the open years. |
| `date_missing` | skipped | The date is missing or is not a calendar date. |
| `date_implausible` | skipped | The date lies outside the plausible range (before the year 2000 or after next year). |
| `currency_missing` | skipped | The document has no currency; it is not assumed to be the base currency unless the run is told to. |
| `currency_assumed_base_currency` | flagged | The document has no currency and the run was told to take the base currency. |
| `currency_foreign` | skipped | The document is in a currency other than the base currency; foreign currency is not imported. |
| `document_without_positions` | skipped | The document has no positions in the export, so its split over accounts is unknown. |
| `position_parent_missing` | skipped | A position refers to a voucher or invoice that is not in the export (or to none). |
| `position_empty` | info | A position with net, tax and gross all zero was left out. |
| `position_amount_unreadable` | skipped | A position amount is not a decimal number with at most two decimals; the document is skipped. |
| `position_amount_inconsistent` | skipped | On a position net plus tax is not gross; the document is skipped. |
| `position_rate_unreadable` | skipped | A position tax rate cannot be read; the document is skipped. |
| `position_account_missing` | skipped | A voucher position names no booking account; the voucher is skipped. |
| `sums_mismatch` | skipped | The totals of the document differ from the sum of its positions; the document is skipped. |
| `document_direction_unknown` | skipped | A voucher is neither an expense (C) nor a revenue (D) voucher. |
| `voucher_recurring` | flagged | The voucher is of the recurring type (RV); it is imported like any voucher. Check whether such records are bookings or templates. |
| `position_asset` | flagged | A voucher position is marked as an asset; it is imported as booked, without depreciation or an asset record. |
| `document_total_zero` | flagged | The gross total is zero: no entry can be derived. |
| `invoice_document_not_stored` | flagged | The issued invoice is imported through its payment entries only; its PDF has no home in MARIE yet (the unchanged export is the archive). |
| `field_truncated` | flagged | A text of the voucher was longer than MARIE stores and was cut. |
| `payment_link_document_missing` | skipped | A payment link points at a voucher or invoice that is not in the export (or has been skipped for another reason). |
| `payment_link_unsupported_object` | skipped | A payment link points at something other than a voucher or an invoice (a credit note, for example). |
| `payment_link_duplicate_merged` | info | Payment links with the same transaction, document, amount and date were merged. |
| `payment_amount_invalid` | skipped | The paid amount is missing, zero, or not a number with at most two decimals (or, for a payment without a link, has another sign than the document). |
| `payment_opposite_direction` | skipped | The amount of the payment link has the bank sign of a refund (money in for an expense, money out for a revenue document): not imported, not interpreted. |
| `payment_negative_total` | skipped | The document has a negative total (a credit); the bank sign of its payments is not in the documented structure, so its payment links are not imported. |
| `payment_link_status_200` | info | Payment links whose status after the link is 200 (the others are 400); imported like the rest, counted to show the difference. Meaning not known. |
| `payment_link_status_other` | info | Payment links whose status after the link is neither 400 nor 200; imported like the rest. |
| `payment_exceeds_document` | skipped | The payment is larger than what is still open of the document; it is not imported. |
| `payment_mixed_sign_partial` | skipped | A partial payment of a document whose positions have different signs cannot be split. |
| `payment_after_cutover` | skipped | The payment is dated on or after the cut-over date: it belongs to the time after the old system (open items at the cut-over). |
| `payment_in_open_year` | skipped | The payment is dated in an open year (after the last closed year, before the cut-over date): left for the open year, not imported yet. |
| `payment_without_link` | flagged | The document is marked paid but no payment link exists: the entry uses the pay date and the "payment account unknown" account. |
| `payment_transaction_unresolved` | flagged | The bank transaction of a payment link, or its check account, is not in the export: the entry uses the "payment account unknown" account. |
| `paid_amount_not_linked` | flagged | The document says more was paid than its payment links add up to; only the links are imported. |
| `account_name_missing` | flagged | An account has no name in the export; it gets a neutral label. |
| `account_unresolved` | flagged | A booking account that positions use is not in the accounting types of the export; it gets a neutral label. |
| `file_no_document_reference` | flagged | The voucher has no file reference: it is imported without a file. |
| `file_not_in_export` | flagged | The voucher refers to a file that is not in the export: it is imported without a file. |
| `file_empty` | flagged | The exported file is empty: the voucher is imported without a file. |
| `file_type_unsupported` | flagged | The exported file is not a PDF, JPEG, PNG or XML: the voucher is imported without a file. |
| `file_too_large` | flagged | The exported file is larger than the limit: the voucher is imported without a file. |
| `file_unreadable` | flagged | The exported file cannot be read: the voucher is imported without a file. |
| `file_content_shared` | flagged | Another voucher has exactly the same file; a file belongs to one receipt, so this voucher is imported without it. |
| `retention_capture_date_used` | flagged | The country module could not give a retention period for the date of the record; the file keeps the period of the day of the import. Needs the tax advisor. |
| `retention_already_expired` | flagged | The retention period given for the file had ended before the import. |
| `bank_mapping_missing` | flagged | The run has no `--bank-mapping`: the old bank transactions are not imported and payments move the imported check accounts, as before. |
| `bank_transactions_not_stored` | flagged | A command refused something while the transactions of a mapped check account were stored (the seam date or the statement; the refusal is counted next to it as `rejected:<code>`): nothing of that check account is stored in this run, its entries are booked on the bank account anyway. Run again once the cause is removed. |
| `bank_match_transaction_missing` | flagged | The bank transaction of a payment is not stored (after the seam, unreadable, or its check account was not stored in this run): the entry is imported without a link to it. |
| `year_already_closed` | skipped | The year of the entry was closed already (an earlier import closed it): nothing can be posted into it. |
| `dependency_failed` | skipped | An account or receipt the record needs was not imported. |
| `year_left_open` | flagged | A year was not closed because something in it could not be imported. |

The report text also prints a short summary of rows read per resource (counts), the plan (accounts, receipts, entries, the last closed year, and every year with its mode: `2024 closed`, `2025 open (not imported yet)` with the documents and payments left for later, and the line that a year imported as closed can never be opened again) and, after an import, how many records were created or already there.

## 8. How to run

Dry run (reads the export, builds and checks the plan, prints the report; needs no database, writes nothing):

```
pnpm import:sevdesk -- --export-dir <export dir> --until 2026-01-01 --closed-through 2025 --dry-run [--report <file>]
```

The manifest is checked first (see Manifest below); `--allow-unsealed` lets a real run apply an export that has no `manifest.json` (flagged as `manifest_missing`). `--until <YYYY-MM-DD>` is the day up to which the old system was used (any calendar date); only records dated before it are in scope. `--closed-through <YYYY|none>` is required and has no default: the last year imported as closed, which can never be opened again; the command stops with exit code 2 and says why without it, and when 31 December of that year is not before `--until`. Years after it up to the year of the last day before `--until` are open and not imported yet. `--until 2026-01-01 --closed-through 2025` imports what the command imported before this option existed, except that a document without a payment before 2026 is no longer imported as a frozen receipt (rule 9). `--report` writes the same report as JSON (counts and codes only). Add `--assume-eur-if-currency-missing` to take EUR for documents without a currency (default: they are skipped and counted). Exit code: 0 done, 1 failed or refused, 2 usage, 3 done but some records were refused or years left open.

### Bank mapping (two options, three steps)

Without `--bank-mapping` the old bank transactions are not imported. With it, each check account of the old system that the person maps becomes a bank account of MARIE with its transactions. The order:

1. **Dry run with the template.** `pnpm import:sevdesk -- --export-dir <dir> --until 2026-01-01 --closed-through 2025 --dry-run --write-bank-mapping <ignored dir>/bank-mapping.json`. The file lists every check account: id, name, IBAN, type, the number of its transactions before `--until`, the first and last date, and the fields to fill in: `target` (`"bank_account"` or `"none"`; the template has `null`), `bankAccount` (`name`, `iban`, prefilled from the export) and `seamDate` (prefilled with the last transaction before `--until`). It holds names and IBANs of a real account, so it gets the guards of `--totals`: the path must be ignored by git or lie outside any work tree (else exit code 2 before the export is read), mode 0600, an existing file is never overwritten (exit code 2), and nothing of it goes to the console (only how many check accounts there are) or the report. `--write-bank-mapping` needs `--dry-run` and cannot be combined with `--bank-mapping`.
2. **Edit.** Decide every check account; set the name and IBAN of the bank account as MARIE should have them; set the seam date: the last day of the old system's transactions on that account (bank files of the new time must start after it). For a bank account that exists already (found by IBAN or by the reference), only the seam is changed.
3. **Run.** `... --bank-mapping <file>`, with `--dry-run` first (the plan then shows how many bank accounts and entries on them), then without. The file is read strictly and refused as a whole, with exit code 1 and codes and counts only, before anything is written, when: a check account that has transactions before `--until` or that a payment in scope uses is not decided (`null`, or missing from the file); an id is not in the export; a mapped account has no seam, a seam that is not before `--until`, or one later than the last transaction of the account in the export; a bank account has no name or an invalid IBAN; two accounts have the same IBAN; a mapped account has no transaction at all; a field is unknown (a typo); the file was made for another `--until`.

The real run needs the schema of migration 0024 (`pnpm db:migrate`) and the chart installed (the first bank account books to the ledger account `bank`). The report adds the planned and applied counts of the bank part (accounts, statements, transactions added, duplicates, after the seam, unreadable by reason, matches).

Real run (after `pnpm db:migrate`; **against the owner's dev database only when the owner says so**):

```
MARIE_DATABASE_URL=<application role url> pnpm import:sevdesk -- --export-dir <dir> --until 2026-01-01 --closed-through 2025 \
  [--file-dir <file store directory>] [--organization-id <uuid>] [--user-id <uuid>] [--report <file>]
```

The database URL is the application role (`marie_app`; a superuser or a role that bypasses row-level security is refused). The file store directory defaults to `MARIE_DEV_FILE_DIR` or `.data/files`, the organization and user to the development ones; the organization must exist. The command refuses a database whose schema is not up to date (the existing schema check). Stop it any time; run the same command again to continue. Console output and report hold codes, kinds and counts only; error messages name the class of an unexpected error and never its text.

### Manifest

What is written: `scripts/sevdesk-export.mjs` records every file it writes under the export directory (the resource files, `nextCustomerNumber.json`, `summary.json`, everything under `files/`) and writes `manifest.json` last: `manifestVersion` (1), `sourceSystem` (`sevdesk`), `scriptVersion`, `createdAt` and `files`, sorted by path, each with `path` (relative, forward slashes), `size`, `sha256` (of the bytes written), `fetchedAt` and `requestPath`. `requestPath` is the API path only (`/api/v1/Invoice`; no host, no query string, never the token); for a resource assembled from several pages it is the resource path; for `summary.json` it is null. A run that ends early through the error path writes no manifest (it also removes the manifest of an earlier run in the same directory at the start), so an incomplete export never looks sealed. Export into an empty directory: a file left over from an earlier run is not listed and makes the check fail.

What is checked (`packages/import-sevdesk/src/manifest.ts`, before the import reads anything): the manifest has exactly the documented shape (unknown keys, another version, unsorted or repeated paths, a path with `..`, a backslash or an absolute path, a request path with a host or query make it unreadable); every listed file exists with the listed size and SHA-256; no other file is in the directory (a symbolic link or other non-plain entry counts as unlisted). The result is `ok` (with the SHA-256 of `manifest.json` itself), `missing`, or `mismatch` with counts by kind. Neither the report nor the console ever names a file, a hash of a single file or content. A `.DS_Store` that the macOS file manager leaves in a folder is ignored; the import never reads it.

What the command does with it:

- `mismatch`: stop with exit code 1 and `manifest_mismatch` with the counts by kind. Not overridable, in a dry run as well.
- `missing` and `--dry-run`: continue; the report flags `manifest_missing`.
- `missing` and a real run: refuse with exit code 1, unless `--allow-unsealed` is given: then it continues and flags `manifest_missing`. The run is recorded without a hash.
- `ok`: the SHA-256 of `manifest.json` is passed to `import.start_run` (`manifestSha256`), stored on `import_run.manifest_sha256` (migration 0021; set at the insert, a trigger refuses any later change, also on a running run), returned by `import.list_runs` and, as an input of the command, written to the audit log.

What it proves: the files are the bytes that were hashed when the script finished, unchanged since retrieval (and the run says which manifest that was). What it does not prove: what sevdesk sent. The old system signs nothing, and a manifest written for an export that already exists would prove the time since the manifest only, so such an export is fetched again with the manifest. The manifest is not signed either: someone who can change the files can write a new manifest; the stored hash lets a later reader notice that the manifest used at import time is not the one in the directory now.

## 9. Tests

- `packages/import-sevdesk/src/*.test.ts` (in `pnpm check`): decimal parsing, the allocation (remainders, sums over any sequence of payments, negatives, huge amounts), every rule and every reason code of the plan on the synthetic export and on single-rule exports, the export reader on a real temp directory, the runner against the command layer with in-memory stores and a toy country (idempotency, resume after an injected failure, closed years, imported receipts frozen, retention fallback, no filing from imports, refusals counted by code), and the privacy tests: a fixture full of distinctive names, IBANs, numbers, descriptions, file names and ids is imported and neither the report, nor the console, nor the run record contains any of them.
- `packages/server/src/import-sevdesk.db.test.ts` (in `pnpm test:db`, needs `MARIE_TEST_DATABASE_URL`): the whole import into PostgreSQL with the disk store in a temp directory through the command line; entries posted and balanced with source type `import`; years closed; posting into an imported year refused; `vat_return.compute`, `prepare` and `export` refused, also for 2026 which the Austrian module knows; second run imports nothing; resume after an injected failure; tenant isolation of external references; the dry run touches nothing; refusal of a database that is behind; SQL-level rules (references and finished runs immutable, imported receipts frozen, imported years never reopened); migration 0008 on top of 0007 with data in place; `audit.verify` intact.
- `packages/server/src/import-sevdesk.perf.db.test.ts`: only with `MARIE_PERF=1` (not in the default run). 1500 vouchers and 1500 invoices (3000 documents, 1500 receipts with files, 3500 entries): dry run 0.15 s, import 52 s (about 11 ms per record, each in its own transaction with its audit event), second run 0.25 s. Measured once on a laptop against the dev PostgreSQL container with a throw-away database.

## 9a. Reconciliation

`--totals <file>` (with or without `--dry-run`) writes sums computed from the plan so the owner can compare the reconstruction with what he filed. It is the one deliberate exception to "counts and codes only": **the file holds amounts of the real account.**

```
pnpm import:sevdesk -- --export-dir <export dir> --until 2026-01-01 --closed-through 2025 --dry-run --totals <ignored dir>/totals.csv
```

Layout: `<file>` is a CSV (semicolon-separated, decimal comma, UTF-8 with a byte order mark, blocks separated by an empty line, each block a `# name` line and a header line) and `<file>.json` holds the same content (amounts as strings with a decimal point). All amounts are major units with two decimals, computed from integer minor units. Blocks:

1. `header`: source system, cut-over date, the last closed year (or `none`), whether documents without a currency were taken as the base currency, date and time of the run, and the line that these are sums of bookings reconstructed per payment date (cash basis), not figures of a filed return.
2. `years`: per calendar year of the entry date (the payment date): revenue net, expenses net, output tax, input tax, number of entries.
3. `by_rate`: per year, direction (revenue/expense) and tax rate: net, tax, number of lines.
4. `by_account`: per year and imported booking account: the source's account number (`skrAt`, where present), the name from the source's list of booking accounts, direction, net, tax, number of lines.
5. `not_in_sums`: per year (empty if unknown), reason code and record kind: count and amount. Included: every skipped code. The amount is the gross total of the document (open at the boundary, in an open year, after the cut-over), or the amount of the payment (payments in an open year or after the cut-over, larger than the document, refunds, links to missing documents); for a document left for an open year the document row and the row of its own payment overlap, so do not add them; it is left empty unless it is known for every record of the row (for example foreign-currency documents, sums mismatches and unreadable positions have none).

Guards: the path (and `<file>.json`) must be ignored by git (`git check-ignore`) or outside any git work tree, else the command stops with exit code 2 before reading the export; a tracked file counts as not ignored; any other failure of git also refuses. The files are written with mode 0600. Nothing from the totals reaches the console (it says only that the files were written, and how many years and rows) or the `--report` file. Cells that a spreadsheet would read as a formula are prefixed with an apostrophe.

How to compare: only closed years are comparable with a filed return (open years are not imported yet, their documents and payments are in the not-in-sums block); which sevdesk evaluations and which returns to put next to which block is the owner's decision; this file makes no claim about which report matches. For each year, add the not-in-sums rows to see what separates the reconstruction from the account.

Limits: the sums are cash basis by payment date, as reconstructed from payment links; documents skipped under a reason code are missing from the sums (see block 5); revenue from issued invoices and from revenue vouchers are both included in revenue; positions marked as assets are booked as expenses in the year of their payment, whereas a return shows depreciation, so expenses differ from a filed E 1a in years with asset purchases for this reason alone; payments in open years and after the cut-over are not included; refunds (opposite bank sign) and credits (negative totals) are not included.

## 10. Limits and open points

- **Not run against a real export.** The export script's file names are used as documented (`vouchers.json`, `voucherPositions.json`, `invoices.json`, `invoicePositions.json`, `checkAccounts.json`, `checkAccountTransactions.json`, `undocumented_CheckAccountTransactionLog.json`, `undocumented_AccountingType.json`). Field names that are least certain, to look at in the first dry run: the invoice position sums (`sumNet`/`sumTax`/`sumGross`, or the accounting variants), `isAsset`, `taxType` on invoices, the invoice draft status 100. **Verified by the main session's structure probe on 2026-11-26** (classes and shares only): every payment link row has `object` (reference with `objectName` Voucher or Invoice), `checkAccountTransaction`, `bookingDate`, `fromStatus` (always 100) and `toStatus`; `amountPaid` is a JSON number signed from the bank's point of view (see rule 11), the documents' sums are positive strings. A wrong guess elsewhere shows up as a reason code with a large count, not as wrong entries: unreadable positions skip the document, unknown links count as `payment_link_*`.
- The semantics of the log (`fromStatus`, `toStatus`): rows are treated as payments; a payment that was unbooked and booked again would show up as a payment that exceeds the document (skipped) or as a merged duplicate. Not analysed without data.
- Payment links with the opposite bank sign (a few invoice rows were seen with a negative amount: probably a pay-out or refund) are skipped and counted, not interpreted. Credit-like documents (negative totals) get no payment entries from links.
- Transfers between check accounts, private transactions and bank transactions without a document are not booked (there is no document to derive a booking from).
- Invoice-level discounts, advance and final invoices, cancellations (`SR`, `AR`): imported by their amounts and payments only, with no special treatment; if header sums and positions disagree the document is skipped (`sums_mismatch`).
- A file belongs to one receipt in the schema (`receipt_file` unique on the file): a second voucher with identical bytes comes in without a file. If every voucher must show its document, the schema needs a different link table.
- Settled by ADR-0022: an unpaid voucher, or one paid only in an open year or later, is no longer imported as a frozen receipt (`document_open_at_boundary`, `document_in_open_year`); it waits for the open years, where it becomes an ordinary receipt. **Open:** a document paid partly before the boundary and partly after it is still imported as a frozen receipt with the early entries, and flagged (`document_partly_paid_at_boundary`); its later payment cannot be booked on the frozen receipt by a command, only by a later import run. How the open-year slice refers to such a receipt is not decided. A document partly paid before the boundary whose rest was never paid (no later payment in the export) is imported without a flag. A document dated in an open year but paid before it is imported (frozen) like any other.
- **Bank transactions (ADR-0022, section 5; not run against a real export).** No opening balance yet: the ledger account of a bank account starts at 0 on the start date, so the entries of the closed years move it without a balance to start from; the opening entry from the person's statement is a later step. Transfers between check accounts, private movements and transactions without a document are stored as bank transactions and not booked, as before. Refunds (the opposite bank sign) are still skipped (`payment_opposite_direction`). A transaction that pays several documents gets one link per entry, each with the amount of its part; if a part is skipped (for example `payment_exceeds_document`) the transaction stays partly uncovered, and before the start date nobody sees it as open. The status of a transaction of the old system is not kept (spike 0030). Which date of the old system is the bank's booking date (value date or entry date) is unverified (spike 0030), and the seam depends on it. The transaction file is uploaded as it is, so the limit `--max-file-mb` (default 20) applies to it. A refusal while the transactions of one check account are stored does not stop the run; run again after the cause is removed (everything is idempotent).
- Open years are recognised and counted, not imported: no account mapping, no ordinary receipts, no issued documents, no bank data yet (ADR-0022, sections 3 to 5).
- Reading a whole export is done in memory (rows) and file by file (bytes); an export of tens of thousands of documents is no problem, hundreds of thousands would need a streaming reader.
- The import runs one command per record; an interrupted run costs nothing but time.
- Retention of a file comes from `retention.retainUntil` of the country module for the date of the record. The Austrian module answers for any date (it does not check its knowledge range for retention), so the capture-date fallback is only exercised with a module that refuses; see the questions below.

## 11. Questions

For the tax advisor:

1. Does keeping the receipts and the entries reconstructed from payments (this import) together with the unchanged export meet the retention duty for the imported years, or must the export be kept as the primary record (ADR-0017, consequences)?
2. Which retention period applies to documents of the imported years, counted from which date (end of the year of the document, of the payment)? The module gives one answer for every date; it was not verified for the old years. Files for which the module could not answer carry the period of the day of the import and are counted (`retention_capture_date_used`).
3. Is the reconstruction by payment (cash basis, proportional for partial payments) the same split of tax that sevdesk reported to the returns for the imported years? Is it acceptable that vouchers dated before the cut-over and paid after it are not part of the imported entries (they belong to the open items at the cut-over)?
4. Are vouchers of the recurring type (`RV`) bookings or templates in this account?
5. Which side of the books do refunds and repayments (payment links with the opposite bank sign) belong to, and how are credits (documents with negative totals) paid in sevdesk's reports?

For the project owner:

0. What does the status after a payment link mean (`toStatus` 400 for the large majority, 200 for about a tenth)? Both are imported; the report shows the count of 200 (`payment_link_status_200`). Transaction status 400 means booked/linked in spike 0005; 200 is unknown.

1. Settled (ADR-0022): the cut-over may be any date; the year it lies in is an open year.
2. Documents without a currency are skipped by default. Is `--assume-eur-if-currency-missing` the right switch for the first run, after looking at their number in the dry run?
3. Should a second voucher with identical file bytes show the same file (needs a schema change), or stay without a file and counted?
4. Settled (ADR-0022): unpaid vouchers are not imported as frozen receipts any more; see section 10.
5. Real run against the owner's dev database `marie` (port 54329): only after `pnpm db:migrate` has applied 0008 to it, and with the dev server on port 3930 stopped or restarted afterwards (it checks the schema at start-up).

## Checked by the main session

On 2026-11-26: `pnpm check` (843 tests) and `pnpm test:db` (248 tests)
repeated in the worktree, both green. The dry run was executed twice against
the first user's real export (read-only, cut-over 1 January 2026, output kept
in the ignored folder; only reason codes and counts were read):

- First run: about two thirds of the payment links were skipped as
  `payment_amount_invalid`. A structure probe (field names, value classes and
  counts only) showed that `amountPaid` is a JSON number signed from the
  bank's point of view. Fixed in the second commit.
- Second run: exit code 0; nearly all payment links of documents in scope
  became entries. The largest remaining groups are links whose document was
  itself skipped, vouchers without a currency, drafts and unpaid vouchers.
- A voucher dated after the cut-over but paid before it is imported with its
  entry in the year of the payment; the per-year table therefore can show a
  receipt in the cut-over year. Intended.
- Not done: a run that writes; a comparison of the reconstructed yearly
  totals with what was filed for those years.

## Decision by the project owner (2026-11-26)

Vouchers without a currency are imported as euro
(`--assume-eur-if-currency-missing`) and stay flagged as
`currency_assumed_base_currency`. In the dry run with this switch nearly all
of them fall into the first full year of the account, which fits records
created before the source system stored a currency. The command for this
account is therefore:

```bash
pnpm import:sevdesk -- --export-dir <export directory> --until 2026-01-01 --closed-through 2025 --assume-eur-if-currency-missing --dry-run
```

`--closed-through` is required since ADR-0022; for the owner's account the years he treats as finished are the ones to name there. Which year that is, is his decision (the first run above used 2025, i.e. everything before 2026).

