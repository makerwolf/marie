# Changelog

Versions follow `YEAR.MONTH.N` ([CONTRIBUTING.md](CONTRIBUTING.md#versions-and-releases)).

## 2026.12.0-alpha.9 (2026-12-31)

The ninth alpha: scan receipts with an app for the iPhone, give the tax
advisor a booking file for RZL, and tell a project to get an estimate draft.

These notes list what got better, area by area.

**Still an alpha.** Nothing has been reviewed by a tax advisor, and many
screens were not yet tried with real books; what is open is listed in
[docs/ROADMAP.md](docs/ROADMAP.md) and
[docs/OPEN_QUESTIONS.md](docs/OPEN_QUESTIONS.md).

**Look at these before you go on:**

- The closing text ("Schlusstext") of invoices and estimates reaches your
  customers from now on. Read it in open drafts, and look at issued documents
  that needed it: it is missing on their PDF.
- Did you book owed VAT that you may not deduct before the purchase was paid?
  Those entries stay an expense of the tax point ("Receipts").

### App for the Mac

- A file from another site, for example your bank's sign-in, is loaded only
  after a question; loaded files carry the quarantine mark of macOS.
- Plain `http` works in private networks only; everywhere else the app needs
  `https`.
- Addresses with sign-in or invitation tokens are no longer stored.

### App for iPhone and iPad (new)

- Scan paper receipts page by page and send them to the inbox, also later when
  there is no network. The rest of MARIE is shown as in the browser
  (ADR-0078, [handbook](docs/handbuch/app-fuer-iphone.md), German).
- Tell a project for the calculator; speech becomes text on the device (from
  iOS 26). Not yet tried with the microphone of a real iPhone.
- The app is not in the App Store. It is built with Xcode and needs iOS 18.

### Tax advisor

- Booking file for RZL with the receipts (ADR-0080,
  [handbook](docs/handbuch/buchungsdatei.md), German): the office uploads its
  own chart of accounts and assigns the accounts, MARIE proposes some. A
  preview says what is in the file and what has to be booked by hand. No RZL
  has read such a file yet: start with a trial run.
- The deployment guide describes how a tax advisor without Tailscale reaches
  MARIE (Tailscale Funnel).

### Agents and approvals

- "Freigaben" has a search over open and decided approvals: by action, agent,
  reason, supplier, account or amount.
- Approvals show which program asks ("Claude Code") and which model it runs
  on, if the agent says so.
- "Agenten" is one line per agent; permissions fold out in three groups
  (change, prepare, view).
- An agent that can run `curl` fetches stored documents from an address that
  works for 15 minutes and once per file (`file.request_download`; permission
  "Belegdateien lesen"). Every fetch is in the access log.

### Backup and storage

- "Einstellungen, Backup" shows what is free on the disk and what backups,
  receipts and the database take.
- Old backups can be deleted after a number of days, the nightly ones too; the
  newest always stays. Until you save the setting nothing changes. By hand:
  `deploy/marie backup-cleanup`. `MARIE_BACKUP_KEEP_DAYS=0` now means "never
  delete".
- Only the owner of the installation sees a running backup, the import folder
  and the last restore.

### Calculator (new)

Tell a project in your own words, and MARIE makes lines, quantities and a sum
of it, and an estimate draft if you want one (ADR-0079,
[handbook](docs/handbuch/kalkulator.md), German).

- A language model only names services and quantities. MARIE looks up every
  number in your text and marks what is assumed; prices come from your items,
  your text or you, never from the model.
- It asks back when something is missing, keeps the lines you changed, and
  reckons a markup on what you buy and a reserve on working time.
- You decide with ticks what the model may see. A provider on the internet
  needs a consent of its own. Without a model you fill in the lines yourself.
- It uses the provider of the receipt recognition, with a model of its own. So
  far it was measured with invented projects only: check every line.

### Invoices and estimates

- The closing text is printed below the totals and stands in the e-invoice.
  Before, it was stored and never printed.
- More units: minute, week, year, metre, running metre, m², m³, gram, kg, tonne
  and litre, and units with a name of your own ("Nacht", "Palette"). Items have
  them too, and the import from sevdesk keeps unknown units by name.
- MARIE warns before an estimate to a consumer that nowhere says it is
  non-binding (§ 5 (2) KSchG). The warning stops nothing, and no lawyer has
  read it.

### Receipts

- Files can be dropped when you add them to a receipt, several at once.
- Owed VAT that you may not deduct (reverse charge, intra-Community
  acquisition) becomes an expense when the purchase is paid, no longer at the
  tax point. Entries made before stay as they are.
- A receipt can no longer have its owed tax booked twice when the tax and the
  payment are booked at the same moment, and a file added later never changes
  the pages of a booked receipt.

### Bank

- "Clear" matches and transfers are stricter: another movement that fits the
  same receipt, also on another account, or an entry that probably is the
  payment already keeps MARIE from booking by itself. Transfers respect closed
  years and submitted periods on both sides.
- When connecting through YAXI fails, you can download YAXI's encrypted
  diagnostic archive under "Einstellungen, Bankabruf" and send it to its
  support. MARIE sends it to nobody and keeps it for 30 days.

### Updates and operation

- "Einstellungen, Aktualisierung" could not start an update where the shared
  folder belonged to root. The next update on the server corrects that; until
  then the page names the command.
- If the backup or the build of an update fails, the old release stays in
  place and the update can be tried again (from the update after this one).
- The deployment guide describes the security updates of Debian.

### Receipt recognition

- Tokens billed for a failed reading count in the month's sum.
- A call that ran out of time closes its connection.

### Smaller corrections

- Going straight from one contact to another could save the fields of the first
  under the second.
- A crafted Excel file or an absurd date in a request could keep the server
  busy or use up its memory.
- An asset returned to the supplier keeps no depreciation in the year of the
  return, also on 31 December.

### When updating

- Update with `deploy/marie update`; it applies nine database migrations
  (0127 to 0135) and creates the volume `diagnostics`, which is not part of
  the backups. On a VM with the update service the page "Aktualisierung"
  offers this release, unless its folder belongs to root (see above).
- The app for the Mac updates itself from 2026.12.0-alpha.8 on. Update the
  server first.
- Agents see what is new after they connect again.
- For development: `pnpm db:migrate`, `pnpm web:build`.

## 2026.12.0-alpha.8 (2026-12-27)

The eighth alpha: an app for the Mac that scans receipts with the iPhone,
transfers between your own accounts are recognised, and bookings, receipts,
invoices, estimates and bank movements take notes.

**Still an alpha.** Nothing has been reviewed by a tax advisor, and many
screens were not yet tried with real books; what is open is listed in
[docs/ROADMAP.md](docs/ROADMAP.md) and
[docs/OPEN_QUESTIONS.md](docs/OPEN_QUESTIONS.md).

**Do you have drafts of invoices or estimates?** Look at the names and
amounts of their lines before you issue them: typed quickly, an amount could
land in the wrong field ("Fixed").

### New

- Money that comes back can be booked without a document: on an incoming
  payment "Eine Ausgabe kommt zurück" (goods sent back, a levy paid twice), on
  an outgoing one "Eine Einnahme wird zurückgezahlt", in "Ohne Beleg buchen"
  and in a settlement. Agents book it with negative lines
  (`bank_transaction.book`, `bank_transaction.settle`).
- An asset can be returned to the supplier: `asset.dispose` and "Ausscheiden"
  know the kind "Zurückgegeben". Migration 0126.
- Bank fetch through Erste Connect (ADR-0077), the bank's own API for business
  accounts at Erste Bank and Sparkassen in Austria, beside YAXI: credentials
  and client certificate per organization under "Einstellungen, Bankabruf",
  for the sandbox or production. The bank does not send the person back, so
  its page opens in a new tab and MARIE waits. Tried with the bank's
  sandbox, not yet with a real account. Commands
  `bank_erste_connect.get`, `bank_erste_connect.set`,
  `bank_erste_connect.remove`; `bank_connection.search_banks` and
  `bank_connection.start` name the provider. Migration 0125.
- Transfers between your own bank accounts are recognised by the IBAN of the
  other side (ADR-0076), also to a savings account without statements. The
  bank list names the other account, one click books the transfer or links the
  entry that is there, and "Eindeutige Umbuchungen buchen" does it for all
  clear ones. A switch
  under "Einstellungen, Bankkonten", off at first, books clear ones after a
  statement or a fetch. Commands `bank_transaction.transfer_proposals` and
  `bank_transaction.book_transfer_proposals`; `bank_settings` has
  `autoBookTransfers`. Migration 0124.
- A note on a booking, a receipt, an invoice, an estimate and a bank movement (ADR-0075):
  a free text of at most 2000 characters, changed at any time, also on a
  posted booking, an issued invoice and in a closed year. It stands at the
  bottom of the page; a sign beside the title leads to it. A booking also
  shows the notes of its receipt and invoice. The lists mark a note and their
  searches find it; the journal has a text search now. The tax advisor and
  connected agents see notes; nothing prints or sends them. Commands
  `journal.set_note`, `receipt.set_note`, `invoice.set_note`,
  `archived_invoice.set_note`, `estimate.set_note`,
  `bank_transaction.set_note`; `journal.list`
  takes `text`. Migrations 0122 and 0123.
- A booking that an agent prepared and did not ask to post stands under
  "Freigaben" too. Approving posts it in your name, also when the agent may
  not post. Declining, here and for a posting the agent asked for, now
  discards the draft: the receipt and the bank movement are open again.
  `approval.status` gives `origin`. Who posts or discards a draft on another
  page closes the request that waits for it. Migration 0121.
- The receipt list has the tab "Entwurf" for receipts whose booking is
  prepared and not posted; "Bereit" holds those still to be booked.
  `receipt.list` takes `bookingDraft`, and `receiptsToBook` of `overview.get`
  no longer counts receipts with a draft.
- The receipt list shows for a rejected receipt why it was rejected, in at most
  two lines; the receipt itself shows the whole text.
- **An app for the Mac** (ADR-0072, macOS 14 or later), as a download of this
  release: MARIE in a window of its own with the tabs of macOS, several
  installations with a sign-in each, downloads, and a question before unsaved
  drafts are closed. It shows the MARIE on your server and keeps no books
  itself. It replaces "MARIE Helper", whose server control is off until it is
  switched on, and takes over its settings once; quit and delete the old app
  by hand.
- **Scan receipts with the iPhone** (ADR-0072), with the app for the Mac: from
  the window, the menu bar or with a shortcut of your own; one scan is one
  receipt in the inbox. Files can also be put on the Dock symbol or opened
  with MARIE.
- **Share receipts from any Mac app** (ADR-0072): "MARIE" in the share menu, for
  example on an attachment in Mail, puts a PDF, a picture or an e-invoice into
  the inbox. Switch it on once in System Settings.
- The app for the Mac updates itself (ADR-0072): it looks once a day, loads a
  new version quietly and installs it when it quits; both can be switched off.
  An app you built yourself never updates itself.
- An approval of a booking shows what the booking rests on: the bank movement
  with its whole text, the receipt or invoice with its lines, and the file on
  request. The movement folds out behind the button "Kontobewegung", with a
  link to the bank list. It says when there is no receipt, no file or no movement, when a
  part of the movement stays open and when the amounts do not match.
- An agent can say why with everything that waits for approval
  (`approvalReason`), and declining takes a word to the agent, which it reads
  with the new tool `approval.status`. "Ablehnen" and the key D open that
  field first. Migration 0120.
- An agent that can run commands uploads receipts as files: with
  `receipt.request_upload` it gets an address that is valid for 15 minutes and
  sends the files there with `curl`, instead of writing them into the tool
  call as Base64 (migration 0119). `receipt.cancel_upload` ends an address
  early.
- The very likely matches on the page "Bank" are shown above the list, the
  first three with a link to the receipt or invoice and a button that books.
  The dialog for all of them shows the whole movement, the document with its
  lines, every reason, and the file on request.
  `bank_transaction.strong_proposals` gives the movement's `amount`,
  `valueDate`, `counterpartyIban`, `remittance`, `endToEndId` and
  `bankReference`.
- The list of bank movements can be sorted by date, name or amount.
  `bank_transaction.list` takes `sort`.
- The lists of invoices (with the archive), estimates, journal entries and
  contacts can be sorted by their columns. `invoice.list`, `estimate.list`,
  `archived_invoice.list`, `journal.list` and `contact.list` take `sort` and
  `order`.
- An open bank movement has quick buttons at the top of its panel: "Als
  Privatentnahme buchen" or "Als Privateinlage buchen" books and posts with
  one click, three more open "Ohne Beleg buchen" for a transfer, the tax
  office or a category. The rarely used ways stand behind "Weitere
  Möglichkeiten", the bank's further data behind "Alle Angaben".
- The page "Bank" takes the whole width of the window, and the list shows the
  text of the bank whole, on several lines if need be. In a narrow list (on a
  phone, or beside an open movement in a small window) it stays one line.

### Fixed

- Bank fetch through YAXI: confirming a second account at the same bank could
  stop the fetch of the first one. Its connection now takes over the new
  consent, also when the second account cannot be connected
  (`alsoRenewed` in `bank_connection.continue`). A failed call to YAXI leaves
  a line `[bank-yaxi]` with the kind of the error in the server log.
- CSV bank statements: the columns of the George export (Erste Bank) are
  suggested rightly, and a file whose column of the own IBAN names another
  account is refused.
- On a phone the label of a tax rate and its amounts lay over each other in
  the totals of an invoice and an estimate; the amounts now take the next line.
- The inquiries about a record stand in a box of their own, as the note above
  them, so that the two are told apart.
- The focus ring was cut at the left edge of the receipt form, on a phone at both
  sides, and in the tabs of the lists, the bar at the bottom of a phone, the
  steps of the import, the layout editor, the document view and dialogs.
- The totals under the lines of a receipt are one area that says whether what is
  recorded fits the document: it fits, an amount is missing or too much (with
  a button for the missing line and one for a misread document), or the VAT of
  the document is not deducted. Before, up to three groups of totals stood
  there, and the one for the lines showed the printed amounts. The totals read
  from a document stay stored when the lines are changed. The tax code without
  input tax is called "Ohne Vorsteuer (keine oder ausländische
  Umsatzsteuer)".
- **A bank movement opened through a link was not marked in the list.** The
  open row on the page "Bank" had lost its mark altogether, and the list
  showed the open movements only. It now changes to the state of the
  movement, loads until its row is there and brings it into view. The text of
  the bank stands first in the movement's panel.
- **A "Gutschrift" uploaded as income was read as "Sonstiges Einnahmedokument".**
  Its kind is now "Gutschrift statt Rechnung", also for words such as
  "Honorargutschrift", for a letter-spaced title and for a reference to
  § 11 (7) UStG. When the word stands only in the running text, the page
  asks for a look.
- **"Nächster Beleg" was missing after booking a receipt from the tab
  "Bereit".** Receipts that are ready now count as well, after those in
  review and in the inbox. When no other receipt waits, the window "Gebucht"
  leads back to the list.
- **Input in the editors of invoices and estimates went into the wrong
  field or was not saved.** After "Position hinzufügen" the cursor could
  jump back to the name of the line a moment later, so that an amount or a
  discount typed quickly landed in the name and was missing from the total.
  And a change of a line's description at the very moment of a save could
  be shown as saved without being stored. If you have drafts written in a
  hurry, look at the names and amounts of their lines before you issue them.
- **A document number is no longer cut when the counter outgrows its
  pattern** (migration 0118): with `{seq:4}` the number after 9999 is 10000,
  with `{seq:1}` the number after 9 is 10. Before, the counter lost its last
  digits (`RE-2026-1000` for 10000), so issuing an invoice, an estimate or a
  cancellation failed with `number_conflict`, or gave out the cut number once
  where it was still free. Documents issued before keep their number.
- The list of contacts was wider than a phone screen because of a header only
  screen readers read.

### When updating

- Update with `deploy/marie update`; it applies nine database migrations
  (0118 to 0126). On a VM with the update service the page "Aktualisierung"
  offers this release.
- The app for the Mac is separate from the server: load
  `MARIE-2026.12.0-alpha.8.dmg` from the release and drag MARIE into the
  programs. Update the server first.
- Agents see what is new after they connect again.
- For development: `pnpm db:migrate`, `pnpm web:build`.

## 2026.12.0-alpha.7 (2026-12-23)

The seventh alpha: VAT you owe yourself on purchases from abroad is booked
when it arises, foreign card payments and bank charges find their receipt,
and contacts have contact persons.

**Still an alpha.** Nothing has been reviewed by a tax advisor, and many
screens were not yet tried with real books; what is open is listed in
[docs/ROADMAP.md](docs/ROADMAP.md) and
[docs/OPEN_QUESTIONS.md](docs/OPEN_QUESTIONS.md).

**Did you book purchases from other EU countries, or services from
abroad?** Read the first two points under "Fixed": earlier bookings and
VAT returns may be wrong, and MARIE does not change them by itself.

### New

- **Tax on unpaid purchases from abroad** (ADR-0070): the page of a VAT
  period names purchases whose tax you owe yourself and which are not paid
  yet, and books their tax with one press. The later payment then books the
  net amount only.
- **Tax codes for intra-Community acquisitions at 10, 13, 4.9 and 19 %**
  (ADR-0070), and for every rate one without input tax deduction; one
  without deduction for services from abroad too, such as the leasing of a
  car. A category such as "Kfz-Kosten" takes the code without deduction by
  itself, and the page warns when you keep the other one.
- **A tax code from the tax category of an e-invoice** (ADR-0029): when the
  e-invoice of a supplier abroad states reverse charge or an
  intra-Community supply, the review page proposes the matching code,
  marked "Bitte prüfen", also for receipts captured before.
- **Bank charges in the text of a movement** (ADR-0020), such as "SPESEN:
  2,30": a receipt or invoice that adds up with them is proposed like an
  equal amount, and one entry books the document and the charges.
- **A foreign-currency receipt is found by its amount in the bank's text**
  (ADR-0020): a card payment that names "50,00 USD" is proposed for the
  receipt over that amount, and the reason says which rate the bank used.
- **Money in and money out on the overview** (ADR-0069): what came in and
  went out on bank and cash over a period, as figures and a chart, with the
  year before; by account and without private money. A click leads into the
  month and the day. Above it stand the receipts in review and the open
  invoices with their amount.
- **Contact persons** (ADR-0071): a contact holds the people and departments
  you work with, each with a function, an e-mail address and a telephone
  number, and the search of the contacts finds the company by them. An
  invoice or an estimate names its contact person ("z. Hd."), an invoice
  the customer's reference too ("Ihre Referenz"); the layout switches both
  off.
- **Data for e-invoices** (ADR-0071): a contact takes the address at which
  the customer wants e-invoices and the customer's reference, the company
  data take a contact person for invoices, and the e-invoice carries them.
  A business customer in Germany without that address or reference gets a
  note before the issue.
- **Recipients proposed when sending** (ADR-0071): an invoice goes to the
  address for e-invoices with the document's person in copy, an estimate to
  its person; the dialog offers every other address of the contact.
- **More from sevdesk:** the import brings the persons of an organization
  and further addresses as contact persons (ADR-0071), and the asset
  register of the old system fills the form "Anlage übernehmen" (ADR-0028).
  Both can be added after an import that is done. The export also keeps
  filed VAT returns, reminders, letters, discounts, emails, text templates,
  projects, units and the history of estimates; MARIE does not import these
  yet.
- **Alignment in a layout** (ADR-0050): the text of each footer column
  stands left, centred or right, and the block with the document data at
  the top or at the bottom of its frame.
- **A menu bar helper for macOS** (`macos/`, built with
  `macos/build-app.sh`): starts, stops and updates a development server, an
  installation on this Mac and one on a server reached through SSH, and
  shows whether each answers. It is not needed to operate MARIE.

### Changed

- **Uploading a receipt:** files dragged onto the page "Belege" are dropped
  on one of two areas, "Als Ausgabe ablegen" or "Als Einnahme ablegen";
  without dragging, "Einnahme hochladen" stands beside "Beleg hochladen".
  What a document is for is asked per file after the upload, where a model
  reads it; one hint for all files of an upload is gone.
- **Hints for reading a receipt:** the four used most stand as buttons, and
  after an upload one press starts the reading.
- **The fields of a receipt take less room:** what a field is for and why a
  proposed value asks for a look stand behind an "i" beside the label. A
  category or tax code taken from earlier receipts says "Wie bisher".
  Errors and warnings stay in sight.
- **Booking says what it does with the bank account:** before and after,
  MARIE shows the movement, the bank's text, what of it is the receipt,
  what the charges, and what stays open. A booking on a bank account that
  is linked to no movement is marked with a warning.
- **Every date field has a calendar,** beside typing the date; the dates of
  a custom period above a list stand in one row with the other filters.
- **The bank connection stands behind the button "Verbindung zur Bank"** and
  opens by itself when it needs you; "Jetzt abrufen" stands at the top of
  the page.
- **The navigation follows the order of the work:** estimates, invoices,
  receipts, bank, then the rest.
- **For agents:** new commands, among them `contact_person.*`,
  `receipt.owed_tax_open`, `receipt.book_owed_tax` and
  `overview.money_flow`; `bank_transaction.match` takes `charges`.
  `contact.update` clears the address for e-invoices and the buyer
  reference when they are left out.

### Fixed

- **VAT return without unpaid purchases from abroad** (ADR-0070): the tax on
  purchases from other EU countries and services from abroad arises with
  the supply and the invoice, also when you pay VAT on payments received.
  MARIE counted it only with the payment.
- **Reverse charge and intra-Community acquisitions with tax in the line:**
  the rate of the tax code was taken out of the amount, so 100.00 was
  booked as 83.33 plus 16.67, and as a payment of 83.33. Such a line now
  has tax 0, and the page says what MARIE computes for the VAT return.
- **An approval shows why the agent asks** ("Begründung des Agenten") at the
  top of the card, for reversing an entry, cancelling or reopening an
  invoice and withdrawing a VAT return recorded as filed elsewhere.
- **"Beleg buchen" after a discarded draft** no longer replaces the bank
  account you chose with an answer from before.
- **Changing a filter** no longer makes a list jump to its top.
- **A refused upload of a backup** no longer leaves a partial file behind.

### When updating

- Update with `deploy/marie update`; it applies five database migrations
  (0113 to 0117). On a VM with the update service the page "Aktualisierung"
  offers this release.
- Look at purchases from other EU countries and services from abroad booked
  before: at a line that shows tax, at purchases paid in a later period
  than the one of the invoice, and at those for a car or at a reduced rate.
  Reverse and book again what is wrong; a VAT return that was submitted
  needs a correction. If in doubt, ask your tax advisor.
- A receipt in review that has such a tax code and a tax in its line cannot
  be booked until the tax is 0 or, if the invoice does show VAT, another
  tax code is chosen.
- After an import that is done: fetch the export again, then press
  "Ansprechpersonen nachholen" and "Anlagenangaben nachholen" in its last
  step. Compare the remaining values of the assets with your last tax
  return.
- New e-invoices name the customer's e-mail address as electronic address
  when the contact has no address for e-invoices.
- For development: `pnpm db:migrate`, `pnpm web:build`.

## 2026.12.0-alpha.6 (2026-12-22)

The sixth alpha: receipts are booked in fewer steps, a receipt can have
several files, and the documents of closed imported years can be found.

**Still an alpha.** Nothing has been reviewed by a tax advisor, and many
screens were not yet tried with real books; what is open is listed in
[docs/ROADMAP.md](docs/ROADMAP.md) and
[docs/OPEN_QUESTIONS.md](docs/OPEN_QUESTIONS.md).

### New

- **Booking a receipt in fewer steps** (ADR-0020): "Buchen" marks the
  receipt ready and opens the booking in one step. When the payment is
  clear, a card on the receipt names it beforehand, the booking opens at
  its preview, and "Buchen und weiter" posts and goes to the next receipt.
- **Very likely matches in the bank list** (ADR-0020): an open transaction
  shows the one invoice, receipt, collective payment or entry that fits
  very likely, with "Zuordnen und buchen"; "Alle ansehen und buchen" books
  the chosen ones one after the other.
- **Book clear matches by themselves** (ADR-0020): a setting under
  "Einstellungen, Bankkonten", off by default. MARIE then matches and posts
  a payment without a question when the number of the receipt or invoice
  stands in its text, the amount is exactly the open amount and nothing
  else fits; after a bank import or fetch, and when a receipt is marked
  ready or an invoice is issued. Such a booking is marked and can be
  filtered; an agent never triggers it.
- **A payment that differs from the receipt by a few cents** (ADR-0020): a
  receipt takes what was really paid, and the difference is booked on a
  category of its own, without input tax. A movement up to 0.10 off that
  fits otherwise is proposed, never booked by itself.
- **Split a private part off a receipt line** (ADR-0051): a part of a line
  (a bottle of water on a fuel receipt) becomes a line that is all private;
  "Ganz privat" sets the share to 100 %.
- **Several files per receipt** (ADR-0065): up to 20 files, as pages that
  are read together or as attachments. Files are added, put in order,
  split off or taken over from another receipt; a booked or imported
  receipt takes files too, marked as added later. Whoever uploads several
  photos is asked whether they are one receipt; on a phone MARIE asks
  after a photo whether another page follows.
- **One PDF with several invoices** (ADR-0066): MARIE notices it and
  proposes the pages of each invoice; "Beleg teilen" makes a receipt per
  invoice, and the file stays whole.
- **Invoices of closed imported years can be found** (ADR-0067): they lie
  in an archive with their original PDF (tab "Archiv" under "Rechnungen").
  An import fills it; after an import that is done, "Rechnungen nachholen"
  adds them without any booking.
- **Search the receipts** (ADR-0067): by supplier, number, line text or
  amount; "Übernommen" shows the receipts of closed imported years, "Alle"
  every receipt.
- **Invoices and estimates have a title** (ADR-0068): one line that says
  what a document is about, printed below the heading, shown in the lists,
  found by the search and changeable at any time (an issued PDF keeps what
  it had). An import takes it from the old heading or adds it afterwards.
- **Invoices of suppliers outside the EU** (ADR-0057): one that shows no
  tax is read with one line and the proposed reverse-charge code, on the
  assumption that it is a service; please check it.
- **Reading again works without a model:** the rules of MARIE then read
  the document with all its pages.

### Changed

- **The name of a line is printed bold** on invoices and estimates, also
  with a layout stored before; "Bezeichnung einer Position fett drucken" in
  the layout switches it off. Issued documents do not change.
- **Your VAT id and tax number stand once** on an invoice or estimate: the
  information block leaves them out when the footer shows them.
- **The IBAN and BIC of the company data are checked:** a wrong check digit
  or shape is refused.
- **Long lists load their next rows by themselves;** the button below stays
  for the keyboard.
- **Finding the payment of a receipt:** the date of the receipt in the text
  of a transaction with the same amount makes it very likely, the service
  period counts beside the issue date, and a document number inside a
  longer number no longer counts.
- **The note of the receipt recognition is one line;** the rest stands
  under "Mehr dazu". A receipt that was never read offers a first reading.
- **Of a document with more than three pages** the first two and the last
  page are read (before: the first three), because the total stands at the
  end.
- **For agents:** new commands, among them `receipt.split`,
  `receipt.merge`, `bank_transaction.strong_proposals`,
  `archived_invoice.list` and `document.set_title`.
  `receipt.attach_file` adds a further page instead of refusing a receipt
  that has a file (the error `has_file` is gone).

### Fixed

- **Recurring bills** are no longer taken for duplicates of each other.
- **A rounding cent** between the printed net, tax and gross no longer
  makes a receipt line differ from the amount paid.
- **Payment references** with labels such as "Zahlungsreferenznummer" are
  found, and a character the model misread (l for I, O for 0) is corrected
  from the text of the PDF.
- **"Nächster Beleg"** moves forward instead of going back to the oldest.
- **An unread receipt** names the external service when one is set up,
  instead of "a local model".

### When updating

- Update with `deploy/marie update`; it applies six database migrations
  (0107 to 0112). On a VM with the update service of alpha.5 the page
  "Aktualisierung" offers this release; that way was never tried on a real
  installation.
- An IBAN or BIC in the company data that is wrong stays until the company
  data are saved again; saving is refused until it is corrected. Look at
  yours, they stand on every invoice.
- After an import that is done: fetch the old invoices with "Rechnungen
  nachholen" and the titles with "Titel nachholen" in the last step of the
  import. The export must still be there with its PDFs.
- Receipts read before keep their values until they are read again.
- For development: `pnpm db:migrate`, `pnpm web:build`.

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
  says "21.01. 10:15" is matched to the receipt of that day, although the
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
