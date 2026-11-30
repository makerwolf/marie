# ADR-0022: Years from another system come in closed or open; bank data and a sealed export come with them

- Status: Accepted
- Date: 2026-11-29
- Decided by: project owner (drafted by the main session)

Amends [ADR-0017](0017-rules-by-date-and-imported-years.md), points 5 and 6.
Points 1 to 4 and 7 stay as they are.

## Context

ADR-0017 imports every year before a cut-over on the first of January "as
booked": archived accounts, frozen receipts, entries under the neutral tax
code `imported`, the year closed at once and for good. That fits a year that
is finished in the old system.

It does not fit a person who switches while a year is still running. The
first user has years that are finished and filed, one year whose annual
return and a few bookings are missing, and the current year. Somebody who
switches must be able to go on in MARIE where the old system stopped:

- a receipt or invoice that is not paid yet must be payable by a bank
  transaction in MARIE;
- the bank transactions the old system held must belong to the same bank
  account that MARIE fills from statements afterwards;
- the finished years must stay what they were, and the export they came from
  must be provably unchanged.

Today an imported receipt is frozen (status `imported`), the bank
transactions of the old system are read only to find the account of a
payment ([spike 0017](../spikes/0017-import-sevdesk-notes.md), section 6),
and the export has no checksum.

## Decision

### 1. The person chooses per year: closed or open

- An import run names a mode for every year it touches: `closed` or `open`.
  There is no default; a run without the choice is refused.
- Closed years come first, open years after them. A closed year after an
  open one is refused.
- The dry run prints the choice per year next to its counts, because a year
  imported as closed can never be opened again.
- The cut-over is no longer bound to the first of January. It is the day up
  to which the old system was used; the year it lies in is an open year.

### 2. A closed year: unchanged

As ADR-0017 point 5 and spike 0017: imported accounts under their original
names, archived; receipts frozen; entries reconstructed per payment under
the tax code `imported`; no filings; the year closed and marked imported.

### 3. An open year is an ordinary MARIE year

- **Accounts and tax codes are mapped.** Entries of an open year are booked
  on MARIE's categories with tax codes of the country module. The run takes
  a mapping (old booking account, direction, tax type and rate → category
  and tax code). The dry run lists every combination in use; the run is
  refused while one of them has no target. The person reviews the mapping;
  nothing is guessed.
- **Receipts are ordinary receipts.** Origin `import` stays, the status is
  the normal one: booked where a payment is imported, ready where none is.
  A ready receipt is booked later by the usual commands and can be matched
  to a bank transaction ([ADR-0020](0020-bank-statements-and-matching.md)).
- **Open issued invoices come in as issued documents:** number, date,
  contact, lines, the original PDF from the export, the amount still open.
  MARIE does not render them again. The number series of MARIE continues
  after the highest number of the old system.
- **Contacts** are imported as far as documents of open years use them.
- **A document from before the country module's range, paid in an open
  year** (decided 2026-12-01): a receipt or an issued invoice dated before
  the range, not paid at all before the first open year and paid in full in
  an open year, is planned in the year of its payment. MARIE derives no rate
  from the date of the supply for it; the rate is the one the old system
  booked. The tax code of the mapping is checked on the payment date and
  must carry that rate, else the document is not planned. The entry falls
  into the month of the payment. Reverse charge and intra-Community
  acquisitions are left out: their tax arose in the month of the supply,
  not of the payment. Every such document is flagged and counted. Basis,
  for taxation by received payments: input tax needs the payment (§ 12 Abs
  1 Z 1 lit a UStG), output tax arises at the end of the month the
  consideration is received, and for tax owed by the recipient at the end
  of the month of the supply (§ 19 Abs 2 Z 1 lit b UStG; both read at RIS
  on 2026-12-01). The exception of § 12 for a turnover above 2 000 000
  Euro is not checked. That the payment year is the year of the expense or
  income rests on § 19 EStG, not read at the source. The rate of the old
  system is trusted, not verified. Not reviewed by a tax advisor.
- **Entries count.** Whether an imported entry feeds a report or a filing
  follows the mode of its year, no longer the source type alone. Entries of
  an open year count; entries of a closed year stay left out.
- **The year is closed later** by `fiscal_year.close`, like any year.

### 4. Filings in an open year

- The person states which periods of an open year were filed from the old
  system. MARIE records them as filed elsewhere, without figures, and treats
  them like its own submitted periods.
- For a period that is not filed, MARIE computes a filing only if the
  country module knows the date (ADR-0017 point 1). Otherwise it refuses as
  today. The Austrian module was verified from 2026 when this was written; a
  year before that could be open for booking, but MARIE computes no filing
  for it until that year is added to the module with its sources. Adding it
  is a separate decision. **Decided on 2026-11-30 for 2025** (see "Status of
  implementation"): the module answers for 2025 as far as booking needs it,
  and computes no periodic VAT return for it.

### 5. Bank data from the old system

- Every payment account of the old system is mapped to a MARIE bank account
  (found by IBAN, else chosen by the person, else created) or left unmapped
  (a cash box, for example). An unmapped account is handled as today.
- The transactions of a mapped account are imported as bank transactions of
  that bank account, for closed and open years. The statement they belong
  to has the new format `sevdesk`; its file is the transaction file of the
  export, kept in the write-once store.
- Entries of a mapped account move the ledger account of that bank account,
  in closed years too, so that payment links of the old system can become
  `bank_match` rows under the existing database rule.
- Transactions of closed years are stored and are not open (the bank
  account's start date is the first day of the first open year). In open
  years a transaction without a link is open and is matched or booked by the
  commands of ADR-0020 (private movements, transfers, fees).
- **One seam per bank account.** The person sets a seam date, not later than
  the last transaction the old system holds for the account. Transactions
  of the old system after it are not imported; entries of a bank file dated
  on or before it are skipped and counted. No transaction can exist twice,
  and no similarity matching is needed.
- The ledger balance of a bank account at its start date is set by one
  opening entry; the amount comes from the person's bank statement.

### 6. The export is sealed

- The export script writes a manifest: for every file its path, size,
  SHA-256, the time it was fetched and the request path it came from (never
  the token), plus the version of the script.
- The import checks the manifest before it reads anything and refuses an
  export that does not match. The hash of the manifest is stored on the
  import run and in the audit log, which is chained
  ([ADR-0010](0010-immutability-and-audit-log.md)).
- What this proves: nothing was changed since the files were fetched. It
  cannot prove what the old system sent; the old system signs nothing. A
  manifest written for an export that already exists proves the time since
  the manifest only, so the export is fetched again with the manifest.

## Consequences

- The mapping of old accounts, which ADR-0017 called optional, is required
  for open years. It is the largest piece of new work, and a wrong target
  changes reports and filings.
- The import commands gain a second path: ordinary receipts, issued
  documents and contacts, beside the frozen ones.
- `bank_statement` gains a format, bank accounts gain a seam date.
- The rule "imported entries never reach a filing" becomes "entries of
  closed imported years never reach a filing". The tests of spike 0017 that
  prove the exclusion must hold for both modes.
- A period filed elsewhere is trusted on the person's word. MARIE cannot
  check it: the old system does not export what was filed
  ([spike 0005](../spikes/0005-sevdesk-export.md)).
- Carry-over at the cut-over (ADR-0017 point 6) shrinks: open items arrive
  as open documents. Fixed assets still need their own record.

## Open

- A booking that arrives late for a period filed in the old system: whether
  [ADR-0021](0021-tax-period-of-corrections.md) applies unchanged is not
  decided.
- Whether mapping a partly filed year to new categories is acceptable for
  the tax authority is a question for the tax advisor (with Q-43 and Q-44).
  Nothing here was reviewed by a tax advisor.
- Refunds and credits, which the import skips today (spike 0017, section
  10), must be handled before an open year can be complete.
- Whether the old system's transaction file carries a balance; if not, the
  opening entry rests on the person's statement alone.

## Alternatives considered

- **Finish every year in the old system first:** no new code; forces the
  person to keep and pay the old system until the last annual return, and
  gives no path for a switch during a year.
- **Import everything open:** one path only; closed years would need
  verified rules and a mapping for each of them, and could differ from what
  was filed (rejected in ADR-0017).
- **Detect duplicate bank transactions by similarity instead of a seam:**
  lets both sources overlap; a wrong guess drops or doubles a real
  transaction.
- **Keep old bank transactions on imported accounts:** no change to the bank
  model; old and new transactions of the same bank account would live in
  two places, and open documents could not be matched to the old ones.

## Status of implementation

Nothing is built. Suggested order: manifest; choice of mode per year; bank
accounts and transactions with the seam; the mapping and ordinary receipts;
issued documents and contacts; periods filed elsewhere.
The manifest is built (export script, check before the import, hash on the import run; see the spike notes 0017, section 8).
The choice per year is built: `--closed-through <YYYY|none>` is required, `--until` is any date, and open years are recognised and counted but not imported yet (spike notes 0017, sections 3, 7 and 10).
The bank side of section 5 is built: statement format `sevdesk` and the seam date per bank account, with the rules for moving it (spike notes 0030, "Transactions from the old system and the seam"). The import of the old system's accounts and its transaction file is not.
The import side of section 5 is built: `--write-bank-mapping` and `--bank-mapping` map each check account of the old system to a bank account (found by reference or IBAN, or made, with its seam), the transaction file is stored as a statement of format `sevdesk`, the payments of mapped accounts move the bank's ledger account and are linked to the stored transactions; the opening entry is not (spike notes 0017, rule 17 and section 8).
The plan for the expense vouchers of open years is built (`--write-account-mapping` and `--account-mapping`: a mapping of booking account, tax type and rate to a category and a tax code of the country, planned receipts `unpaid` or `paid`, nothing applied yet; spike notes 0017, section 3 "Open years" and section 8 "Account mapping").
The receipts of open years are applied by the run, after the closed part: `receipt.import_open` makes ordinary receipts (origin `import`, not frozen, ready or in review), paid ones are booked through their stored bank transaction with the ordinary commands, open years are never closed (spike notes 0017, rules 31 to 38); issued documents, contacts, the periods filed elsewhere (section 4) and the opening entry are not built.
Periods filed elsewhere (section 4) are built: `vat_return.record_external` records a period as filed in another system without figures and locks it like a submitted filing, `vat_return.withdraw_external` takes a wrong record back, MARIE computes nothing for such a period, and a correction of one is refused for now (spike notes 0015, "Periods filed in another system"); the open points on corrections and late bookings stay open.
The plan for the issued invoices of open years and their contacts is built (`--write-invoice-mapping` and `--invoice-mapping`: a mapping of tax type and rate to an income category and an output tax code, planned invoices `unpaid`, `partly_paid` or `paid` with their payments, contacts, and the highest invoice numbers per number format, dry run and real run alike, nothing applied yet; spike notes 0017, section 3 "Open years: issued invoices" and section 8 "Invoice mapping"); applying them needs a command that issues a document with an old number and an old PDF.
The contacts of the export are built: every contact of the export is planned and a real run imports them as ordinary contacts with `contact.import`, independent of years and mappings; the country of an address is not guessed and a person is not linked to its organisation (spike notes 0017, section 3 "Contacts").
The issued invoices of open years are applied by the run (`invoice.import_issued`, migration 0028): issued documents of origin `import` with the old number and the original PDF, no snapshot of the seller or the buyer, payments booked the ordinary way, no reopening, the invoice number series of MARIE moved past the old numbers where it has their format (spike notes 0017, rules 63 to 72; spike notes 0024, "Invoices issued in another system"); the opening entry, cancellation and advance invoices, credits and refunds are not built.
Cancellations and advance invoices of open years are built (`invoice.import_cancellation`, migration 0029, the mark `imported_as`): a cancellation invoice and the invoice it cancels come in as a pair (an issued invoice of origin `import`, cancelled by an imported cancellation document with its old number and original PDF) when neither has a payment and the sums of the cancellation are the negated sums of the invoice; nothing is booked for a pair. An advance invoice comes in as an ordinary invoice marked as an advance invoice, and its payment is booked like any invoice payment. That rests on the tax arising when the consideration is received, both for a payment before the supply and under taxation by received payments (§ 19 Abs 2 Z 1 lit a und b UStG, read at RIS on 2026-11-30); not reviewed by a tax advisor. Not built: partial and final invoices (the export this was built against has none, their structure is not known, and MARIE has no final invoice of its own that deducts advance payments), pairs with payments or differing sums, cancellations dated in a closed year, credits and refunds, the opening entry (spike notes 0017, rules 73 to 92; spike notes 0024, "Cancellations and advance invoices issued in another system"). Not run against a real export.
The Austrian module answers for 2025 (decision of the project owner, 2026-11-30): his last closed year is 2024, and the periodic VAT returns of 2025 were filed by his tax advisor from the sums of the old system, so 2025 is an open year whose periods are filed elsewhere. Built: the knowledge range starts on 2025-01-01; tax codes, tax points, the rate date, the small-business threshold and retention answer for 2025; the chart template carries the lines of form E 1a 2025 (published, version of 24.10.2025) for a date in 2025; there is no U 30 version for 2025, a tax code carries no U 30 lines on a 2025 date, and `vat_return.compute` for a 2025 period is refused (`no_vat_return_form`; the module's `finalize` and `exportFile` refuse it too). Sources: UStG at RIS in the versions of 2025-01-01, 2025-06-01 and 2025-12-31 (§ 6 Abs 1 Z 27, § 10, § 12, § 16, § 19; Art. 19 BMR; § 132 BAO), read on 2026-11-30; the rules are the same as in 2026. Known limits: the rules for issuing invoices stay 2026 only (MARIE issues no invoice dated 2025, and § 11 Abs 12 UStG had another scope before 2025-12-24); the 0 % rate for photovoltaic modules (§ 28 Abs 62 UStG, supplies in 2025 under its conditions) has no tax code of its own; Anlage 1 and 2 UStG and the UStR were not read for 2025; an organization that installed its chart for 2026 has the E 1a lines of version 2026 on its accounts, so a profit report for 2025 must take the lines from the template of the year, not from the account; the annual VAT return of 2025 is not something MARIE makes. Whether booking a year that was reported from another system's sums on new categories is acceptable is the open question for the tax advisor above. Not reviewed by a tax advisor.
Three additions from the first fill of the mappings for a real account (2026-11-30): a row of the account mapping can say that its booking account is not an expense (`target: not_an_expense`: no receipt, the bank transaction stays open for bank matching); a check account can be mapped to the cash box (`target: cash` in the bank mapping: the system account `cash`, receipts and invoice payments booked as paid in cash, no bank transaction); and the Austrian module has the output tax code `AT:vat.out_of_scope.third_country_service` for a service whose place of supply is in a third country (§ 3a Abs 6 and Abs 14 Z 1 UStG, in no U 30 line, no EN 16931 category yet, not resolved by the rules for issuing; any other service to a non-business in a third country is taxable in Austria and must not take it, which nothing checks). The account mapping can be filled in row by row in the terminal (`--fill-account-mapping`). Spike notes 0017, sections 7 and 8. Not reviewed by a tax advisor.
A receipt or an issued invoice dated before the range of the country module and paid in full in an open year is built (section 3, "A document from before the country module's range"): it is planned in the year of its payment with the rate of the old system, its tax code is checked on the payment date, reverse charge and intra-Community codes are left out, and the booking commands take `rateByPaymentDate` (`invoice.import_issued` takes `rateDate`) for an imported document only; the reasons are `open_document_before_knowledge`, `open_document_before_knowledge_unpaid`, `_payment_unusable` and `_code_unfit` and `open_document_before_knowledge_tax_at_supply` (spike notes 0017, rules 93 to 96). Not reviewed by a tax advisor.
