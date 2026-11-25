# Spike 0005 – sevdesk test export

Date: 2026-11-25. Status: **passed for data; file download proven on a
sample only.**

Question: what can a migration get out of the first user's sevdesk account
through the API?

## Result

Everything the MVP import needs is readable: contacts, offers, invoices with
positions, vouchers with positions and files, bank accounts and transactions,
the booking accounts, numbering settings, and the links that say which
transaction paid which document. The export is read-only (HTTP GET only, one
host) and stays on the machine in the ignored folder `private/`.

Details, counts per resource, field notes and the first mapping table are in
[0005-sevdesk-export-notes.md](0005-sevdesk-export-notes.md).

## How to run

```bash
node scripts/sevdesk-export.mjs
```

The token is read from `private/sevdesk.env` (`SEVDESK_API_TOKEN=…`). Without
a flag only a sample of files is fetched; `--all-files` fetches every voucher
file and document PDF and has **not been run yet**.

## Findings that shape the import

- **Old bookkeeping system (1.0).** Documents carry `taxType`/`taxSet`,
  voucher positions carry `accountingType`. The import must translate these
  into MARIE tax codes; sevdesk's newer tax rules are German-centric and not
  populated here.
- **Much of what is needed is undocumented.** Booking accounts, tax sets,
  units, categories, numbering, the payment-link table
  (`CheckAccountTransactionLog`) and the per-voucher file download
  (`Document/{id}/download`) are not in the OpenAPI spec. They work today and
  may change without notice; the import must fail loudly per resource rather
  than silently skip.
- **Payment links are nearly complete.** Almost all paid invoices and
  vouchers have a row linking them to a bank transaction with amount and date,
  enough to rebuild the matching including part payments.
- **Tax rate per position only.** The rate on the document head is unusable.
- **Data quality needs a review step.** Unusual tax rates on some voucher
  positions, an implausible date, supplier references that do not resolve,
  vouchers without currency. The import needs a report of such records, not a
  silent best guess.
- **Not obtainable:** change history, e-mail log, upload metadata of voucher
  files, filed VAT returns, locked state. Exit criterion 1 of the MVP
  (reproduce the filed returns) therefore needs the filed figures from
  FinanzOnline or the tax advisor, not from sevdesk.

Checked by the main session: the script sends GET only to one host, the token
appears in no file outside `private/`, the notes contain no names, addresses
or amounts, and the export folder is ignored by git. The exported data itself
was deliberately not read by any model; only structure statistics were.

## Open

- Full file download (`--all-files`): size is an estimate, behaviour at scale
  untested.
- Credit notes: none in this account, so that path is unexercised.
- Mapping of sevdesk status codes, tax types and booking accounts to MARIE:
  first table in the notes, to be decided when the import is built.
- Benchmark seed: labelled receipts can be drawn from vouchers with files and
  positions, locally only (see AI.md section 6.3).
