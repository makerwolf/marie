# Changelog

Versions follow `YEAR.MONTH.N` ([CONTRIBUTING.md](CONTRIBUTING.md#versions-and-releases)).

## Unreleased

### New

- **Invoices and estimates have a title** (ADR-0068, migration 0112): one line that says what a document is about,
  printed below the heading when the document is issued, shown below the customer in the lists, found by the search and
  changeable at any time (an issued PDF keeps what it had). An import takes it from the old heading; for one that is
  done, the last step of the import adds the missing titles.
- **Invoices of closed imported years can be found** (ADR-0067, migration 0111): they lie in an archive with number,
  customer, lines and original PDF (tab "Archiv" under "Rechnungen"); a search on another tab says when the archive has
  hits. An import writes the archive; for one that is done, "Rechnungen nachholen" in the last step of the import (or
  `--only-invoice-archive`) adds it without any booking.
- **Receipts: search and two more tabs** (ADR-0067): supplier, number, line text or amount; "Übernommen" shows the
  receipts of closed imported years, "Alle" every receipt.
- **The IBAN and BIC of the company data are checked** (no migration): `organization_profile.set` refuses an IBAN with wrong
  check digits and a BIC of the wrong shape (`iban_invalid`, `bic_invalid`). They stand on every invoice and in its payment
  code. A wrong value stored before stays until the company data are saved again, which is then refused until it is corrected.
- **The name of a line is printed bold** (ADR-0054): invoices and estimates print the name of a line in bold above its
  description, also with a layout stored before; "Bezeichnung einer Position fett drucken" in the layout switches it off.
  Issued documents do not change.
- **A payment that differs from the receipt by a few cents** (ADR-0020, migration 0110): a receipt takes what was really
  paid ("Abweichende Zahlung eintragen"); the difference is booked with the receipt on a category of its own, without
  input tax, and the bank movement is found by the amount paid. A movement up to 0,10 off that fits otherwise is proposed
  with "Differenz übernehmen"; it is never chosen or booked by itself.
- **Split a private part off a receipt line** (web only): "Privaten Teil abspalten" turns a part of a line (a bottle of
  water on a fuel receipt) into a line that is all private; "Ganz privat" sets a share to 100 %.
- **Long lists load their next rows by themselves** (web only): near the end of the list of receipts, receipt series,
  invoices, estimates, bank transactions, journal entries, contacts, items, inquiries, the access log and the member
  activity the next rows arrive without a click; the button under the list stays for the keyboard.
- **Book clear matches by themselves** (ADR-0020, amendment of 2026-12-20; migration 0108): an organization may switch on
  "Eindeutige Zuordnungen automatisch buchen" (off by default; "Einstellungen, Bankkonten"). After an import or a fetch a
  movement is matched and posted without a question when a ready receipt or an issued invoice has its number in the
  text, the amount is exactly the open amount, no other candidate exists, both are in the base currency and the
  movement was never linked. Both or nothing; a refused posting leaves the movement open. The link is marked
  ("Automatisch gebucht", list filter, `automatic` on links, `automatic: true` in `bank_transaction.list`) and the audit
  event of the import or fetch names each booking. Never triggered by an agent. New commands `bank_settings.get`,
  `bank_settings.set`, `bank_transaction.book_clear_proposals`; `bank_transaction.strong_proposals` says `clear`.
- **Clear matches are booked when the document comes later** (ADR-0020, "when a document becomes available"): with the
  switch on, marking a receipt ready or issuing an invoice books the payment that is on the account already, under the
  same rules (never for an agent, both or nothing, a refusal never fails the command). `receipt.mark_ready` and
  `invoice.issue` gain the optional field `autoBooked`; the pages of the receipt and the invoice show a notice with a link
  to the transaction.
- **Very likely matches in the bank list** (ADR-0020): a row of an open transaction shows the one very likely
  match (invoice, receipt, collective payment or entry booked already) with **Zuordnen und buchen**; **Alle
  ansehen und buchen** above the list books the chosen ones one after the other. For agents:
  `bank_transaction.strong_proposals` (read only).
- **One PDF with several invoices** (ADR-0066): MARIE notices a PDF in which several invoices follow each
  other (page counters that start again, document numbers that change) and proposes the pages of each. **Beleg
  teilen** makes a receipt per invoice; the file stays whole and every receipt shows and reads its pages only.
  For agents: `receipt.split`, `pageFrom`/`pageTo` of a file, `extraction.documentRanges`. Migration 0109.
- **Several files per receipt** (ADR-0065): a receipt holds up to 20 files,
  as pages (read together) or attachments (kept only). On the review page
  files are added, put in order, split off as a receipt of their own, or
  taken over from a receipt that exists. A booked or imported receipt takes
  files too ("Datei nachreichen"): the booking does not change, and the
  file is marked as added later. Migration 0107.
- **Several photos as one receipt** (ADR-0065): whoever uploads 2 to 20 files
  is asked whether they are one receipt or a receipt each; on a phone MARIE
  asks after a photo whether another page follows. All pages are read
  together once the last one is there.
- **Reading again works without a model**: the rules of MARIE then read the
  document with all its pages.

### Changed

- A bank movement with the same amount whose text names the date of the receipt
  (a card payment) is now highlighted as "Passt sehr wahrscheinlich".
- Of a document with more than three pages the model and the text
  recognition read the first two and the last page (before: the first
  three), because the total stands at the end.
- For agents: `receipt.capture` takes `morePages`; `receipt.attach_file` no longer refuses a receipt that has a
  file (the error `has_file` is gone) and adds the file as a further page.

## 2026.12.0-alpha.5 (2026-12-20)

The fifth alpha: backups and updates are made in the web app, an
installer sets MARIE up on Proxmox, and receipts can be read by an
external service.

**Still an alpha.** Nothing has been reviewed by a tax advisor, and many
screens were not yet tried with real books; what is open is listed in
[docs/ROADMAP.md](docs/ROADMAP.md) and
[docs/OPEN_QUESTIONS.md](docs/OPEN_QUESTIONS.md).

### New

- **Updates from the web app** (ADR-0064): MARIE asks GitHub once a day
  for the newest release (it can be switched off) and shows it on the page
  "Aktualisierung" of the settings. On a VM set up with the Proxmox
  installer the owner of the installation starts the update there, with
  password and code; a service on the host makes the backup, builds and
  restarts. Never run on a real installation.
- **Backups in the web app** (ADR-0034): on the page "Backup" of the
  settings the owner of the installation starts a backup, downloads it,
  uploads one, deletes one and restores the installation from one. A
  restore asks for the password and a code, makes a backup of the present
  state first, and MARIE restarts with the restored books.
- **Restore during the first setup:** an empty installation takes a backup
  and the keys of the recovery sheet instead of a first person. This is
  the way to move MARIE to another machine.
- **The exports of the old system in a backup:** the folder with the
  exports of the import can go into a backup (a checkbox, on by default;
  `deploy/marie backup --no-import` leaves it out). Whether the nightly
  backup holds them is a setting of its own, off by default.
- **A setup link:** the server prints a link that carries the one-time
  setup token, so nobody copies a token out of a log;
  `deploy/marie setup-link` shows it.
- **An installer for Proxmox:** `deploy/proxmox/create-vm.sh` creates a VM
  from a Debian cloud image and installs MARIE in it, reachable in the
  local network or through Tailscale; `update.sh` in the VM fetches a
  newer release. This is the first release the installer can install by
  its version.
- **An external service for reading receipts** (ADR-0063): beside a model
  on your own machine, the Belegerkennung can use a service with an
  OpenAI-compatible API. MARIE says what leaves your server and asks for
  your consent before the first document is sent; the page checks the
  service and shows the tokens used in the month, and a receipt names the
  service that read it.
- **Parking tickets:** a ticket that shows no tax is read with one line,
  vehicle costs and the tax code without input tax.

### Changed

- **The settings are an overview:** four groups of rows with a search;
  profile, appearance, sign-in and security, and sessions are pages of
  their own, and every page below the settings has the same way back.
- **The German page "Sicherung" is called "Backup".**

### Fixed

- **Receipts:** a new tax code sets the rate of a line that was loaded
  from the stored receipt, and the tax is calculated again.

### When updating

- Update with `deploy/marie update`; it builds the image with the
  PostgreSQL client, applies five database migrations (0102 to 0106) and
  starts the new service `backup`, which makes and restores the backups of
  the web app. The build fetches the client from apt.postgresql.org.
- The nightly backup of a VM leaves the exports of the old system out
  from now on, unless the setting on the page "Backup" says otherwise.
  Keep one backup with the exports outside the machine.
- A VM that was installed with `deploy/proxmox/ship.sh` needs
  `update.sh --force` once.
- Updates from the web app need the update service of the host. The
  Proxmox installer sets it up; a VM set up before gets it from
  `deploy/proxmox/ship.sh`, from `update.sh` of this release or from
  `deploy/proxmox/install-units.sh`. Elsewhere the page "Aktualisierung"
  shows the newest release and the command to run.
- MARIE asks api.github.com once a day for the newest release from now
  on; the switch on the page "Aktualisierung" turns that off.
- Who holds the setup token of an empty installation can restore any
  backup into it; treat the token and the link like a password of the
  server.
- For development: `pnpm db:migrate`, `pnpm web:build`.

## 2026.12.0-alpha.4 (2026-12-19)

The fourth alpha: MARIE has a website, receipts find their category and
their payment with less help, and the application takes a theme.

**Still an alpha.** Nothing has been reviewed by a tax advisor, and many
screens were not yet tried with real books; what is open is listed in
[docs/ROADMAP.md](docs/ROADMAP.md) and
[docs/OPEN_QUESTIONS.md](docs/OPEN_QUESTIONS.md).

### New

- **A website:** <https://makerwolf.github.io/marie/> presents MARIE, shows
  a tour in pictures, holds the handbook and explains the background; the
  documents for developers are there in English. It is built from this
  repository (`site/`), and it says how to try MARIE and how to give
  feedback.
- **Themes** (ADR-0061): under "Einstellungen, Erscheinungsbild" each
  person chooses the colours of the application. Beside the standard there
  are "Wald", "Graphit" and "Hoher Kontrast", each light and dark. A theme
  is a file: download a template, change the colours and upload it; a
  theme whose text is too pale to read is refused.
- **A receipt that may exist already** (ADR-0062): the same file is
  recognised at the upload as before. New: the same document in another
  file, a scan of an invoice that is there as PDF, is recognised from its
  values, and the review page names the other receipt.
- **Sorting the receipt list:** by name, number, date or amount, in both
  directions; the sort stays when you change the tab.
- **The payment is chosen for you:** when one bank movement clearly fits a
  receipt (the same amount, no second candidate, close in time), the dialog
  "Beleg buchen" has it chosen already.
- **The date in the text of a bank movement counts:** a card payment that
  says "21.01. 13:46" is matched to the receipt of that day, although the
  bank booked it days later.
- **Hints used before:** the field "Was ist das für ein Beleg?" offers the
  hints you used on earlier receipts.
- **Descriptions fill themselves:** a receipt with one line takes your hint
  as the description of the line; a receipt that returns with the same
  amounts (a leasing rate, a subscription) takes the descriptions of the
  last one.

### Changed

- **The category follows earlier receipts first:** what you booked for a
  supplier before decides the proposed category before the content of the
  document does. When you change a proposed category, the proposed tax
  code follows it. Parking and tolls are named as examples of vehicle
  costs.
- **More room for the lines of a booking:** the dialog "Beleg buchen" is
  wider from its preview on, and on a narrow screen every line of an entry
  is a small card instead of a table that scrolls sideways.

### Fixed

- **Reading receipts:** an invoice whose item table has several rows at
  one tax rate is read with its total, not with the first row.
- **Receipts:** the list of hints is no longer cut off by its dialog;
  Enter in the hint field starts the reading; the sort buttons stand over
  their columns.
- **Bank:** the days between a movement and a document are counted from
  the date in the movement's text where it has one.

### When updating

- Update with `deploy/marie update`; it applies one database migration
  (0101, themes).
- A receipt read before this version keeps its category and description
  until it is read again ("Noch einmal lesen lassen").
- For development: `pnpm install` once (the website brings two new
  dependencies); `pnpm check` now builds the website too.

## 2026.12.0-alpha.3 (2026-12-18)

The third alpha: receipts are read without a model, the bank page finds
what belongs together, and the layout editor was rebuilt.

**Still an alpha.** The import of a real sevdesk export and the bank fetch
ran on one installation for the first time. Nothing has been reviewed by a
tax advisor, and many screens were not yet tried with real books; what is
open is listed in [docs/ROADMAP.md](docs/ROADMAP.md) and
[docs/OPEN_QUESTIONS.md](docs/OPEN_QUESTIONS.md).

### New

- **Receipts are read without a model** (ADR-0060): MARIE reads the text of
  a PDF on your server and proposes the values the document itself confirms
  (amount, date, number, VAT id, currency). Photos and scans are read the
  same way through a text recognition on the server, with fewer values and
  more "please check". With a local model set up, both readings are
  compared: agreeing values are confirmed, differing ones are marked.
- **More help on a receipt:** you can say what a receipt is before it is
  read; a note of an intra-Community supply proposes the matching tax code;
  a line has a description, and a booking takes its own booking text. The
  asset choice shows only where it is useful.
- **Booking a receipt finds its payment:** the dialog "Beleg buchen" knows
  the bank accounts and proposes the bank movement that paid the receipt.
- **Bank:** a very likely match stands on top and stands out; one payment
  for several documents is recognised, receipts included; a movement can be
  linked to a booking that exists already.
- **Layout editor rebuilt:** the preview on the left, the settings as
  sections on the right; handles at all four corners, rulers and guides
  with snapping, a fast preview while you edit. New in layouts: an own
  letter paper (PNG or JPEG), own fonts, additional texts and images, type
  sizes per block, a free information block, a layout per contact, and
  layouts as files to save and load.
- **Three number columns on invoices and estimates:** quantity with unit,
  unit price, total price.
- **Receipts dated before 2025:** the form offers the tax codes that can be
  booked, and the booking follows the day of payment.
- **Vehicles take an acquisition cost:** for a zero-emission car MARIE
  names the band of the input tax deduction (full, self-supply above
  40 000 Euro, none above 80 000 Euro).
- **Annual report (E 1a):** under the gross method, input tax that is not
  deductible stands in line 9233.
- **For agents:** the MCP server sends its rules and three guides
  (`basics`, `booking`, `import`) as instructions, resources, prompts and
  the tool `guide.read` (ADR-0058).

### Changed

- **VAT return (U 30):** a negative input tax correction of a whole period
  stands in line 067 as a positive amount, as the form asks; the estimate
  of the amount payable counts the correction lines 090 and 067.
- **Reverse charge paid in advance:** a supply paid in a month before it
  is carried out is due with the month of the payment.
- **Private share:** the switch and the booking dialog name the written
  notice to the tax office (§ 12 Abs 2 Z 1 lit b UStG).
- **Low-value assets:** the limit is compared with the whole cost of a
  line, also with a private share.
- Documents issued before this version keep their layout and text.

### Fixed

- **Reading receipts:** "0 % Rabatt" no longer turns into an invoice without
  tax; an amount or the number of a card, terminal or customer is no longer
  taken for the document number; currencies other than EUR, USD, GBP and
  CHF are recognised; a reading with a new hint is applied; no false rate
  warning on a 0 % line under reverse charge or an intra-Community
  acquisition.
- **Layouts:** what you change while a layout is being saved stays; an
  image too large for a logo is refused when you choose it; the editor no
  longer jumps while the preview is drawn again.
- **Bank:** the page stays where it is when a movement is opened, changed
  or closed; an opening entry cannot be linked to a bank movement; agents
  see invoices and receipts in proposals only with the right to read them.
- **Installation:** the production image holds a package the database
  migrations need.
- The findings of the code review of 2026-12-17.

### When updating

- Update with `deploy/marie update`; it applies seven database migrations
  (0094 to 0100). The image carries the files of the text recognition.
  Without Docker run `pnpm ocr:models` once (13 MB); without the files
  photos and scans stay in the inbox as before.
- Reading a photo or scan starts a process of its own that takes up to
  about 1 GB of memory for a few seconds, also without a model.
- **A VAT return that is prepared and not yet submitted** and has an amount
  in line 067: discard it and prepare it again. One that was submitted
  with a negative amount in 067 needs a corrected return.
- A scan or photo uploaded before this version is read only when it is
  uploaded again.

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
