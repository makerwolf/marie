# Changelog

Versions follow `YEAR.MONTH.N` ([CONTRIBUTING.md](CONTRIBUTING.md#versions-and-releases)).

## Unreleased

### New

- **PDFs, photos and scans are read without a model** (ADR-0060): MARIE reads the
  text of a PDF on your server and proposes the values the document itself
  confirms (amount, date, number, VAT id, currency). With a model both
  readings are compared and agreeing values are confirmed. Photos and scans
  are read the same way through the text recognition of the server, with
  fewer values and more "please check" (no document number; a date, a VAT id or a
  lone amount is marked as read once). Run `pnpm ocr:models` once; without the
  files photos and scans stay in the inbox as before.
- **Scans and photos are checked too:** a text recognition on the server reads
  them a second time, and MARIE marks which values of the model it confirms.
  Without Docker run `pnpm ocr:models` once.
- **Fewer fields to check on till receipts:** the only date on a scan and the
  only amount on a document count as found without a label beside them.

### Fixed

- **Reading receipts:** "0 % Rabatt" no longer turns into an invoice without
  tax, an amount is no longer taken for a document number, currencies other
  than EUR, USD, GBP and CHF are recognised, and a reading with a new hint is
  applied.
- **Layouts:** what you change while a layout is being saved stays; an image
  too large for a logo is refused when you choose it.
- **Bank:** an opening entry cannot be linked to a bank movement; agents see
  invoices and receipts in proposals only with the right to read them.

## 2026.12.0-alpha.2 (2026-12-14)

The second alpha: better receipt recognition, finding things in lists, and
formatted line descriptions. In first tries with a local model (Qwen 4
through Ollama) the new receipt recognition gave promising results.

**Still not ready for real bookkeeping.** MARIE has not been run with real
books, and nothing has been reviewed by a tax advisor.

### New

- **Receipt recognition is set up in the web app** ("Einstellungen,
  Belegerkennung"), per organization: enter the address of your Ollama,
  check it, choose a model. Receipts waiting in the inbox can then be read.
- **Better proposals on a receipt:** the model names what a line is about and
  proposes a category; category and tax code are also proposed from earlier
  receipts of the same supplier. A receipt without a tax breakdown gets a
  line from its totals. You still check and book it yourself.
- **A hint and a second try:** tell the recognition what the receipt is when
  you upload it ("Was ist das für ein Beleg?"), or have a receipt in review
  read again ("Noch einmal lesen lassen"). Reading again replaces your own
  changes to that receipt; the dialog says so.
- **One toolbar over every list** for search and filters, with new filters
  for period, amount and direction.
- **Name and description on every line** of estimates, invoices and items.
  The description can be formatted (bold, lists, colour) and is printed so
  in the PDF; the sevdesk import takes it over.

### Changed

- Documents issued before this version keep their layout and text.

### Fixed

- The amount fields of a receipt line stand on one line, and a calculated
  amount is no longer shown in black like an entered one.

### When updating

- Update with `deploy/marie update`; it applies four database migrations
  (0090 to 0093).
- `MARIE_EXTRACTION`, `MARIE_OLLAMA_MODEL` and `MARIE_OLLAMA_URL` are **no
  longer read**. Set up receipt recognition in the web app instead.
- **For connected agents and API clients:** every line now needs `name`; the
  single `description` alone is refused.

## 2026.12.0-alpha.1 (2026-12-13)

The first tagged version: an alpha for trying MARIE with test data.

**Not ready for real bookkeeping.** Most of phase 1 (Austria, cash-basis
accounting, taxation by received payments) is built and tested with dummy
data, but it was never run with real books, and nothing has been reviewed
by a tax advisor. What is open and not verified is listed in
[docs/ROADMAP.md](docs/ROADMAP.md) and [docs/OPEN_QUESTIONS.md](docs/OPEN_QUESTIONS.md).

What is in it (details in the [README](README.md) and the handbook
[docs/handbuch/](docs/handbuch/README.md)):

- Estimates and invoices: gapless numbers, PDF/A-3 with EN 16931 data,
  cancellation, refunds, advance and final invoices, document layouts,
  sending by e-mail.
- Receipts: upload and review, structured e-invoices (CII, UBL,
  ebInterface), optional extraction through a local model, income receipts,
  foreign currencies, private shares, receipt series.
- Bank: camt.053 and CSV import, fetch through YAXI, matching and
  settlements with several parts.
- Accounting: Austrian chart and tax codes, reversal instead of edit, asset
  register with depreciation and disposal, tax account, closing a year.
- Money: overview, VAT return (U 30) with the FinanzOnline file,
  recapitulative statement, E 1a report, monitors of legal limits, the page
  "Privat".
- Import from sevdesk: import draft with mappings, dry-run report and the
  documents that fall out.
- People and agents: members and tax-advisor access with inquiries and a
  handover package; an MCP server with OAuth on the same commands as the
  web app.
- Operation: Docker Compose installation with backup, encrypted backup key,
  restore and update (`deploy/marie`).
