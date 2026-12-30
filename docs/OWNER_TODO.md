# Waiting for the owner

What the owner of the project has to try, read or decide. Moved out of
`CLAUDE.md` on 2026-12-26. This file is public: it names no supplier, customer,
date, amount or number of a real document, and nothing about the owner's
finances. Which document is meant, the owner knows or is told in the chat.

Before trying anything, update once; this holds for every item, which names
only what it needs beyond it:

- The local server: `pnpm install`, `pnpm db:migrate`, `pnpm web:build`,
  restart the server. Once also `pnpm ocr:models` (photos and scans).
- The VM: `deploy/proxmox/ship.sh root@<vm>` (the owner knows the address; it
  stays out of the repository).

## Items

- After the review of 2026-12-30: On the iPhone scan a page, lock the phone before saving, unlock it: the page should still be there. In the app
  for macOS download a file on a page of the bank: it should ask with the name of the site and of the file. On "Belege" the tax owed by
  the recipient without deduction becomes an expense only when the purchase is paid (ADR-0070, for the tax advisor: Q-78).

- YAXI connection (2026-12-27): After the next update press "Verbindung erneuern" on "Bank" (not "Verbindung beenden") and confirm all accounts at the
  bank. If it fails again, the line `[bank-yaxi]` in `deploy/marie logs marie` names the kind of the error. The renewal of 2026-12-27 failed with a
  technical error that YAXI reports for the bank's side (`ProviderErrorException`). From the update with the diagnostic archives on (built 2026-12-29) a
  further failure leaves an archive under "Einstellungen, Bankabruf": download it and send it to support@yaxi.tech.

- Money that comes back (2026-12-26): Take a credit that pays back an expense and book it on "Bank" with "Ohne Beleg buchen", "Eine Ausgabe
  kommt zurück", same category and tax code as the expense, or let the agent do it. Say whether the
  choice is found and the sentences are clear. Q-85 and the addition to Q-37 go to the tax advisor.

- CSV of George (2026-12-26): On "Bank" upload the CSV of one account: the columns should stand rightly without a change
  ("Partner IBAN" as "IBAN der Gegenpartei"). Then try the same file on another account: it should be refused.

- Erste Connect (ADR-0077, 2026-12-26): the sandbox works (its credentials lie in `private/erste-connect-sandbox/`). Whether
  an account other than the business account is delivered shows the first test in production (P5). Next in the portal: the check for the production environment (a description of the purpose, approved by
  the bank), the contract, the free WAC certificate ("Administration Center, Certificates, Generate a certificate";
  needs 2FA; the private key is shown once), then the credentials of the tab "Production". Then update. An account that
  is connected through YAXI: end that connection first. Read the sentences on "Bankabruf".

- Transfers between own accounts (ADR-0076, 2026-12-26): Under "Einstellungen, Bankkonten" add a second own account with
  its IBAN, its start date and its opening balance. On "Bank" the open transfers of the first one should say
  "Umbuchung auf …": book one from the panel, then the rest above the list, then switch on "Umbuchungen zwischen eigenen
  Konten automatisch buchen". Say whether interest on an account without statements should be bookable there without a statement.

- Boxes for note and inquiries, focus ring (2026-12-26): Open a receipt with a note, scroll down, then click into the
  fields on the left. Say whether the two boxes are told apart well enough.

- Notes (ADR-0075, 2026-12-26): Write a note on an invoice and on its draft, look at the sign beside the title (point at
  it, press it) on a receipt, an invoice, a booking and a bank movement, on the phone too. Do the same on an estimate.
  Say whether the place fits now, whether the note of a movement should show on the booking as well, and whether an
  invoice should show the note of the estimate it was made from.

- Totals of a receipt (2026-12-26): Open a receipt whose VAT you do not deduct: three rows should stand under the
  lines ("Vorsteuer, die Sie abziehen 0,00"), without a warning. Change the amount of a line on another receipt and try
  both buttons, then leave without saving. Q-84 goes to the tax advisor.

- Drafts of an agent (ADR-0074, 2026-12-26): The drafts the agent left should stand under "Freigaben" and, with a
  receipt, in the tab "Entwurf" of "Belege". Decline one with a word and ask the agent what became of it
  (`approval.status`). Say if a draft is missing under "Freigaben".

- Bank movement on an approval (2026-12-25): On "Freigaben" press "Kontobewegung", then "In der Bankliste öffnen": the
  row should be marked on the left and the text of the bank stand first on the right. If the panel says that no text is
  stored while the bank's own app shows one, say so.

- Approvals (2026-12-25): Open "Freigaben": the bookings that wait already show movement, receipt and what is missing,
  but no reason. Connect the agent again so that it knows the new fields, decline one booking with a word and ask the
  agent what became of it. Say whether other approvals (issuing an invoice, sending a mail) need more on their card.

- Upload by an agent (ADR-0073, 2026-12-25): In Claude Code connect MARIE (`/mcp`) and say "Lade <Datei> als Ausgabe in
  MARIE hoch", then a folder with several files. Say whether the agent took the upload address by itself or tried
  `receipt.capture`, and read "Belege hochladen lassen" in the handbook.

- Original files for an agent (ADR-0073 slice 3, 2026-12-30): Connect the agent again if its access lacks "Belegdateien
  lesen" or does not know `file.request_download`, then say "Hol mir das Original des Belegs von <Lieferant>" and the same for an
  invoice of the archive (an issued invoice it fetched can no longer be reopened). Say
  whether it took the address by itself or tried a `get_file` command, and read "Originaldateien abrufen lassen" in the
  handbook.

- "Gutschrift" as income (2026-12-24): Open an income receipt that is a credit note of the customer and use "Noch einmal lesen lassen": "Art des Belegs"
  should be "Gutschrift statt Rechnung".

- The very likely matches (2026-12-24): On "Bank" open "Beleg ansehen" in the block above the list, then "Ansehen und
  buchen" and "Beleg hier anzeigen". Say whether three matches in the block are right, and whether the match in the list
  row is still needed beside it.

- The bank list over the whole width (2026-12-24): Look at "Bank" with a wide window, then open a movement (the list
  gives way to it). If the page still jumps to narrow without that, say what you did just before.

- The next receipt after a booking (2026-12-24): Book a receipt from the tab "Bereit": the preview should offer "Buchen
  und weiter", and after "Nur buchen" the window "Gebucht" should offer "Nächster Beleg". Say whether the next one
  should follow the order of the list (newest first) instead, and whether receipts that still wait for their payment are
  in the way.

- Quick actions on a bank movement (2026-12-24): On "Bank" open an open movement: press "Als Privatentnahme buchen" on a
  private debit (it is booked at once; reverse it in the journal if it was a test), try "Umbuchung", "Finanzamt" and
  "Ohne Beleg (Kategorie)", open "Alle Angaben" and "Weitere Möglichkeiten", on the phone too. Say whether the panel is
  still too long (then the page is rebuilt around one question, the second proposal) and whether a button is missing or
  one too many.

- Sorting the bank list (2026-12-23): On "Bank" click "Datum", "Name" and "Betrag" above the rows, each twice, also with
  a movement open. Say whether "Betrag" should rather ignore the sign (largest movement first, whether in or out). The
  same steps bring the sorting of invoices (with "Archiv"), estimates, journal and contacts: click the column headers
  there, change the tab (the sort must stay), and look at the journal on the phone.

- Information block at the bottom (2026-12-23): In a layout with the "Belegdaten" at a free position choose "Vertikale
  Ausrichtung: Unten", look at the preview with few and with many facts (customer VAT id, reference) and at the title
  below; then the same without a free position and read the hint. Say whether the block in its place should grow above
  its start too.

- Alignment in the footer (2026-12-23): Under "Einstellungen, Layouts", section "Fußzeile", set "Ausrichtung" per column
  (left, centred, right), look at the preview with "PDF-Vorschau" on and off and at the page number beside a
  right-aligned right column, then "Übernehmen".

- App for macOS (ADR-0072 slice 1; sign-in, restart and the question at ⌘W tried on 2026-12-27): quit it, move
  `macos/build/MARIE.app` to `/Applications`, open it there, and delete the old "MARIE Helper.app". Go through what is
  open in "Checks by hand" in `macos/README.md`: above all a draft with unsaved input and ⌘Q, dragging a receipt from the
  Finder, a PDF download, printing, the bank and back, one command in "Server". Work a day in it instead of the browser
  and say what is missing.

- Scanning with the iPhone (ADR-0072, slice 3; it worked on 2026-12-27): the places not used yet of toolbar, "Ablage", panel and
  a shortcut of your own; several pages; one photo; from the window of the development, which must arrive there (from the panel
  over that window it went to the standard installation, as it must). Say
  whether the notice after a scan should offer "Ablehnen".

- Calculator (ADR-0079): the page is built ([handbook](handbuch/kalkulator.md)). Run `pnpm db:migrate`, `pnpm web:build` and restart the
  server, choose the model under **Einstellungen, Kalkulator**, and calculate a few real projects, on the iPhone too (`/calculator`): compare
  each quantity with what you said, above all where you corrected yourself. No real model has been asked through the page yet.
- "Projekt ansagen" in the app for iPhone (ADR-0079 slice 4, [handbook](handbuch/app-fuer-iphone.md#ein-projekt-ansagen)): install the app again from Xcode, tell a
  project and read what it wrote, above all numbers, units and names. The real microphone has not been tried by anybody. Also: a call coming in while you speak, a headset, flight mode.
- Estimates to consumers (2026-12-30): MARIE warns when nothing on the paper says "unverbindlich" (§ 5 Abs 2 KSchG). Have a lawyer read the
  warning and give you a sentence for your **Schlusstext**; MARIE offers none.
- Closing text (2026-12-30): until now the **Schlusstext** of an invoice or estimate was stored but never printed. Issued
  documents stay as they are; look whether one of them needed the sentence. Look at the PDF of a draft with a closing
  text, and read the texts you usually type there: they reach the customer from now on.
- Units (2026-12-30): in an estimate choose m² for one line and **Eigene** with a name for another, and look at the PDF.

- App for iOS (ADR-0078, 2026-12-29): scanning on the iPhone worked on the same day. If not done yet: a receipt with
  several pages, and one without a network, which has to wait and go out by itself. Say whether MARIE reads the scans well. Decide: the bundle id
  (`io.github.makerwolf.marie.ios`, fixed after the first upload to Apple), and whether the app goes to TestFlight or the App Store.

- The published app for macOS (ADR-0072, slice 2; first in `2026.12.0-alpha.8`, 2026-12-27): load the image
  from the release, drag MARIE to `/Applications` and open it: macOS should ask once and not warn. Try it on a second Mac or in
  a second account too. With `2026.12.0-alpha.9` see whether the app updates itself.

- Share menu of the app for macOS (ADR-0072; an attachment of Mail worked on 2026-12-27): share a file of the Finder and a
  picture of Photos too, and once while signed out. Say whether the income should be chosen while sharing.

- Upload on the page "Belege" (2026-12-23): Drag a PDF onto "Belege" and drop it on each of the two areas once, in
  Safari too; press "Einnahme hochladen"; with the model on answer "Wofür ist dieser Beleg?" after the upload. Say
  whether the income area is too large or too small and whether a hint for several files at once is missed.

- Contact persons (ADR-0071, 2026-12-23): Open a company under "Kontakte", add a person and a department under
  "Ansprechpersonen", fill "Adresse für E-Rechnungen" and "Referenz des Kunden", and search the list for the person's
  name. Read the sentences. Decide points 2 to 4 of "For the owner" in the ADR (who receives an invoice by default, "z.
  Hd." and "Ihre Referenz" printed by default, XRechnung as a format). Slice 2: enter "Ansprechperson für Rechnungen"
  under "Meine Firma" (an approval for an agent, a plain save for you), choose a person and a reference on an invoice
  draft and on an estimate draft, look at the preview and at the two switches of the layout, issue a test invoice on the
  local server and open its XML; a draft for a German business customer without the address or the reference should show
  the two notes. Slice 3: open "Senden" on an issued invoice and on an estimate of a contact with an address for
  e-invoices and persons, read the sentence under the recipients and add an address with the buttons; say whether the
  invoice should rather go to the person first. Slice 4 (migration 0117): under "Einstellungen, Import aus dem alten
  System", step "Import starten", press "Ansprechpersonen nachholen" (fetch the export again before, so that it holds
  the kinds of the addresses); look at a company that had persons in sevdesk, at the labels of the further addresses and
  at the list of persons that are still contacts of their own, and archive those you do not need. Say what the labels
  read and whether an address for e-invoices was recognised.

- The bank connection behind a button (2026-12-23): On "Bank" press "Verbindung zur Bank" twice and "Jetzt abrufen"
  beside it (the result should stand below the buttons with the block closed), and look at the four buttons on the
  phone.

- Asset register of sevdesk (2026-12-23): Fetch the export again (the old one has no assets), choose it, and press
  "Anlagenangaben nachholen" under "Import starten". Then open a proposal under "Anlagen": the form should be filled;
  compare the remaining values with the last E 1a. Read the sentences. Say which of the lists that are kept only
  (docs/spikes/0035) should be imported next.

- Tax code of an e-invoice (2026-12-23): Open an e-invoice of a supplier abroad in review: "Reverse Charge – Auslandsleistung" should
  stand in the tax code with "Bitte prüfen"; read the sentence behind the "i". Connect the MARIE connector of the Claude
  app again and say whether `receipt.get` then answers.

- A foreign-currency receipt and its card payment (2026-12-23): Open a receipt in US dollars whose card debit is on the
  account ("... USD ... SPESEN: ... KURS: ..."): the card "Zahlung" should name the movement with the amount in dollars
  and the bank's rate, and the preview the charges. Read the sentences.

- Charges in the bank's text (2026-12-23): read the sentences, and say whether MARIE should list the entries on a bank
  account that are linked to no movement.

- Calendar in the date fields (2026-12-23): On "Bank" choose "Benutzerdefiniert" and pick both days with the calendar;
  try it on a receipt, an invoice draft and in "Beleg buchen", on the phone too, and in Safari.

- Tax owed by the recipient (ADR-0070, 2026-12-23): Open the last periods under "Umsatzsteuer": the box "Noch nicht
  bezahlt, Steuer aber schon fällig" names unpaid purchases from abroad. On a receipt look at the new codes and choose
  "Kfz-Kosten" with an acquisition. Read the sentences. Look at earlier acquisitions (car, reduced rate, paid in a later
  month than the invoice): wrong ones are to be reversed and booked again, in a submitted period through a correction.
  Q-09 goes to the tax advisor.

- Explanations behind an "i" (2026-12-23): Open a receipt with "Bitte prüfen", press the "i" with the mouse and on the
  phone. Look at the amounts too: a category from earlier receipts says "Wie bisher".

- No VAT with reverse charge and intra-Community acquisition (2026-12-22): On a receipt in review choose
  "Innergemeinschaftlicher Erwerb": rate and tax give way to a sentence and the amount stays. Read the sentences.

- Reason of the agent (2026-12-22): Let an agent propose a reversal and look at "Freigaben": its text should stand at
  the top of the card. Say whether every waiting action should carry a reason.

- Hints as buttons (2026-12-22): Upload a receipt, press one of the buttons beside "Gleich lesen als:" (the reading
  starts at once); upload another and leave the field empty.

- Money in and out (ADR-0069, 2026-12-22): On "Übersicht" choose a year with bookings, click a month, a day, "Ganzes
  Jahr", switch "Ohne Privates" and the account. Compare one month with the bank statement. Read the sentences. Say
  whether the older table "Offene Rechnungen" can go.

- Titles of invoices (ADR-0068, 2026-12-22): Under "Einstellungen, Import aus dem alten System", step "Import starten",
  press "Titel nachholen" (or "Rechnungen und Titel nachholen"; the export must still be there). Then look at the list
  of invoices, search a word of a title, change one on an issued invoice, and look at the preview of a draft with a
  title. Read the sentences. (That the title is printed: the owner, 2026-12-22.)

- Documents of closed years (ADR-0067, 2026-12-22): Under "Einstellungen, Import aus dem alten System", step "Import
  starten", press "Rechnungen nachholen" (the export must still be there with all PDFs, else fetch it again; cut-over
  date and last closed year as in the import). Then search an old invoice under "Rechnungen", open it with its PDF, and
  look at "Belege, Übernommen" and "Alle" with a search. Say whether the archive belongs in the handover package and on
  the contact's page.

- Bold name of a line (2026-12-22): Open the preview of an invoice draft: the name should be bold. If not, look at the
  switch "Bezeichnung einer Position fett drucken" of its layout.

- Payment difference and private part (2026-12-22): Take a receipt whose debit is a few cents higher: discard its booking draft,
  open it; the card "Zahlung" should name the movement with "… € mehr abgebucht"; "Differenz übernehmen", choose the
  category, save and book. A receipt with a private item on it: "Privaten Teil abspalten" with the gross amount of
  that item, then book and look at the preview. Read the sentences; say whether 10 cents and 3 days fit.

- No duplicate ids in the information block (2026-12-21): Open the estimate draft and its preview: "UID" and "Steuernr."
  should stand only in the footer, "UID Kunde" still in the block.

- Payment of a receipt with the date in the text (2026-12-21): Open a receipt paid by card in "Beleg
  buchen": the movement whose text names the date of the receipt should stand first. Say whether a movement you expected lost its
  number hit.

- A rounding cent (2026-12-21): Open a till receipt whose printed net and tax add up to one cent more than the gross and
  use "Noch einmal lesen lassen": net and tax of the line should add up to the gross. Read the sentence of the mark.

- Fewer clicks when booking (2026-12-20): On a receipt in review press "Buchen": with a clear payment the preview opens
  at once, "Buchen und weiter" leads to the next receipt. Try "Zahlung ändern" and closing the preview (the draft is
  gone). Say whether the preview could be skipped for the clearest case. Since 2026-12-21: the card "Zahlung" above the
  buttons with "Buchen" and "Andere Zahlung", the note of the previous receipt at the top, and "Nächster Beleg" several
  times in a row; say whether the card is too tall. Then the card under the amounts, "Buchen" in the bar of a receipt
  without a clear payment, and the tag "Aus sevdesk importiert" with "Prüfsumme" in the header of an imported receipt.
  The note of the receipt recognition is one line since the same day (title, fields to look at, button; the rest under
  "Mehr dazu"), and a receipt in review that was never read offers "Dokument lesen lassen": say whether anything folded
  away should stand at once. The card is above the bar again (same day), shows already for a receipt in review (the
  payment search no longer waits for "bereit"), and all buttons of card and bar are equally wide: open a receipt in
  review whose payment is on the account; the card should stand there before any click. If the dialog or "Gebucht als
  Nr. …" still stays on the next receipt, say which button.

- Parking statements fetched later (2026-12-20): Open a parking statement whose service period lies weeks before its
  date, in "Beleg buchen": the debit of that period should stand first with "Im Leistungszeitraum des Belegs" (or "…
  Tage Abstand zum Leistungszeitraum").

- Payment reference with letters that look like digits (2026-12-20): Open a marketplace invoice with such a reference and
  use "Noch einmal lesen lassen": it should read as printed, without "Bitte prüfen".

- Lists that load by themselves (2026-12-20): Scroll down "Belege", "Rechnungen", "Bank" and "Journal" where they hold
  more than one page, on the phone too, open a row far down and go back. Say where the loading is in the way.

- One PDF with several invoices (ADR-0066, 2026-12-20): Upload a PDF that holds two invoices: the receipt should
  wait in the inbox with "Diese Datei enthält vermutlich 2 Rechnungen"; split as proposed and look at both receipts
  (pages shown, supplier, amount), then open "Beleg teilen" by hand on another PDF of several pages. Read the sentences.
  Say whether a file should be split without a click when the rules are sure, whether the receipts of one file should
  link each other, and whether a debit that pays several receipts should get a proposal on the bank page.

- Clear proposals booked by themselves (2026-12-20): Read the sentences under "Einstellungen, Bankkonten, Automatisch
  buchen" and switch it on if they fit; after the next statement or fetch look at the result line, at the mark
  "Automatisch gebucht" and at the filter of the bank page, and reverse one such booking once. With the switch on, mark
  a receipt ready whose payment is on the account already and names its number: the page should say that it was booked.
  Say whether the overview should list what the rule booked.

- Very likely matches in the bank list (2026-12-20): On "Bank" with the state "Offen" look at the rows with "Passt sehr
  wahrscheinlich", press "Zuordnen und buchen" on one, open "Alle ansehen und buchen", take one out and book the rest.
  Read the sentences. Say whether the clearest case (number in the text, equal amount, no second candidate) should be
  booked without a click, as a setting that is off by default, and whether the overview should name the count.

- Several files per receipt (ADR-0065, 2026-12-20): Upload two photos of one receipt, open the first, "Datei hinzufügen,
  Anderen Beleg übernehmen", then "Noch einmal lesen lassen"; try "Dateien ordnen"; on a booked and on an imported
  receipt use "Datei nachreichen". Read the sentences.

- Several photos as one receipt (ADR-0065 slice 2, 2026-12-20): no migration of its own. On the phone open "Belege",
  photograph a receipt of two pages ("Weitere Seite", then "Ein Beleg mit 2 Seiten") and one of a single page
  ("Fertig"); on the computer choose three files at once. Say whether the question after a single photo is worth its
  extra tap.

- Updates from the web app (ADR-0064, 2026-12-20): Look at "Einstellungen, Aktualisierung" (it shows the newest release
  and the command for the host, no button: the first real request to GitHub). The VM: `deploy/proxmox/ship.sh root@<vm>`
  (it installs the timer); then `systemctl list-timers marie-update.timer` on the VM, and the page there should offer
  the button. On that VM do not press it before a release exists that is newer than the source `ship.sh` sent: the page
  cannot compare the two, and with the confirmation it would install an older one. The safe first try is a throw-away
  VM without data, one release behind (`create-vm.sh --version v2026.12.0-alpha.8`, then the button to alpha.9): watch
  the steps and look at `/var/log/marie-update.log`. After the next `ship.sh` the folder of the service belongs to the
  server (`docker exec marie-app-marie-1 stat -c %u /data/update` says 1000). Read the sentences. Say whether updates at night without a click should follow (ADR-0064
  wants signed releases first).

- Proxmox installer (2026-12-20): on the Proxmox host download `deploy/proxmox/create-vm.sh` (or copy it), run it with
  `--dry-run`, then for real with `--source-archive` of `git archive --format=tar.gz -o /tmp/marie.tar.gz HEAD` (no
  release has the scripts yet); say what fails (the first run on real Proxmox), whether the questions and the summary
  read well, and look at `/var/log/marie-install.log` in the VM. Then delete the test VM it made, or keep it.

- Exports in the backup (2026-12-20): On "Einstellungen, Sicherung" look at the checkbox "Exporte aus dem alten System
  mitsichern", start a backup with it and one without and compare the sizes; restore from the one with exports and look
  at the import page. Read the sentences. The nightly backup leaves the exports out unless "Exporte auch im nächtlichen
  Backup mitsichern" is switched on there (migration 0105; the owner, 2026-12-20): look at the switch and, after a
  night, at the size of the archive. Keep one backup with exports outside the machine. Say whether the archive list
  should name the archives that hold exports.

- Setup link (2026-12-20): Restart the server on a database without a person (or set up a second, empty installation as
  in the next item) and click the link the server prints (Docker: `deploy/marie setup-link`): the page should show no
  token field. Open `/setup` without the link and read the hint under "Einrichtungstoken". Say whether an installation
  on this computer only should need no token at all.

- Restore during the setup (ADR-0034): say which sentences of that page and of the recovery sheet should read
  differently.

- Invoices of suppliers outside the EU (2026-12-20): Open an invoice of a supplier in the United States and use "Noch
  einmal lesen lassen" (or upload it again): one line at 0 % with "Reverse Charge – Auslandsleistung" and its mark. Read
  the sentence of the mark.

- External service for the Belegerkennung (ADR-0063): say whether a "never send this receipt" switch or a limit of
  MARIE's own should follow.

- Storage and clean-up of backups (ADR-0034, 2026-12-30): on "Einstellungen, Backup" look at the card "Speicherplatz" after
  the update and again after the first night (then it shows the nightly backups too); choose the days and save. Read the
  sentences. Say whether the nightly archives should also be listed there, to download and delete.

- Website: to publish, choose "Pages, Build and deployment, Source: GitHub Actions" in the repository settings, then
  push `main`; the address is https://makerwolf.github.io/marie/. Say whether a domain of its own is wanted, and whether
  issue templates or another way to send feedback without a GitHub account should follow.

- Receipts whose category was changed after the reading (2026-12-19): look at those on "Kfz-Kosten" with the deductible
  code; reverse and book again where that was not meant.

- Differences to the sources (2026-12-18): Under "Einstellungen, Fahrzeuge" enter a car with its acquisition cost. A
  VAT return that is prepared and not yet submitted and has an amount in line 067: discard it and prepare it again. One
  that was submitted with a negative 067 needs a corrected return (ask the tax advisor).

- Before publishing and the tax answers (2026-12-17): Read the table at the top of
  docs/TAX_ADVISOR_PROVISIONAL_ANSWERS.md and decide which differences are to be built. Look whether any VAT return that
  was filed from MARIE has an amount in line 067 (its sign would be wrong, Q-18). If a private share of telephone or
  internet was booked in 2026: the split of the input tax is to be notified to the tax office in writing by 2026-12-31
  (§ 12 Abs 2 Z 1 lit b UStG, Q-80; ask the tax advisor).

- Proposals on the review page (ADR-0057): run the benchmark over the private set once with the new prompt and compare
  with the run of 2026-12-02.

- Review fixes (2026-12-12): Decide: a tax point in a closed year, locks on documents and `account.reports_as` of a
  closed year, whether `advisor_books` may change bank accounts, and the buffer year of the bookkeeping monitor (§ 189
  UGB, tax advisor). Ask the tax advisor whether VAT of a reversal or credit note reduces its own E 1a line (9093/9233,
  C-8a part 2).

- Recapitulative statement (ADR-0051 slice 5): compare a period with invoices to EU businesses with the statement filed
  for it.

- Private share (ADR-0051 slice 3): say whether the full-assignment alternative of § 12 Abs 2 Z 1 UStG is needed.

- Closing a year (ADR-0051 slice 2): there is no way back, so do not close a year you still want to book in. Q-71 goes
  to the tax advisor before the first real close.

- E 1a report (ADR-0051 slice 1): compare an imported year with the E 1a that was filed.

- Document layouts (ADR-0050): say whether the checkbox for the statements of the business on an own letter paper is the
  right answer; read the font list of section 5 and strike or add.

- Booking file for RZL (ADR-0080): invite the tax advisor (reading is enough), ask for the upload of the office's chart and
  the assignment, and for a trial run ("Probelauf") in RZL with one month before anything is imported. Ask whether the office
  has the module "Belegverarbeitung", runs the depreciation itself, and is content with the tax keys. Q-86 goes along.

- Overpaid invoices (ADR-0047, 2026-12-10): If the rest of such a bank transaction is still open after the import, book it
  with "Ohne Beleg buchen" as income. Q-75 goes to the tax advisor.

- Receipt series (ADR-0043, ADR-0044): say whether the assumed points 3 and 4 of ADR-0044 "For the owner" hold.

- Foreign currency in the import (ADR-0041): look at one card statement of a dollar payment (is the old Euro amount the
  bank's conversion, the fee the bank's charge?).

- Private money (ADR-0040): enter the private IBANs under "Meine Firma".

- Check the standard table (`packages/import-sevdesk/src/standard-accounts-at.data.ts`, ADR-0038): set `state` to
  `checked` per entry you agree with; doubtful ones are the wage accounts, vehicle leasing/parking without a tax code,
  freight under postage, "Kleingeräte" as low-value assets.

- The owner's installation runs on a Proxmox VM behind Tailscale since 2026-12-20, open to the internet through Funnel since
  2026-12-30 for the tax advisor (`tailscale serve --bg 3950` on the VM closes it)
  (docs/spikes/0033-deployment-notes.md); the one on port 3950 of the Mac is stopped and its data kept. Open there: a
  new backup with the new key, the first nightly run, the bank fetch, the receipt recognition (address of Ollama), a
  Proxmox backup job on another storage, an agent with the new address.

- Compare `private/import-totals.csv` with the sevdesk figures (still open after the import).

- Send the tax-advisor questions (Q-48 and the priority-A ones first); none was sent as of 2026-12-26.

- Look at the deviations `closed_year_vat_payment_as_expense` and Q-66; read EStR Rz 744 to 762 in the current Findok
  text (ADR-0035 read Linde and the 2009 PDF).

- FinanzOnline test transmission (not done as of 2026-12-26).

- Put a real camt.053 statement through the bank import on the local server (EBICS is closed, ADR-0031; the parser read
  one file on 2026-12-04).

- Bank fetch through YAXI (ADR-0032, built 2026-12-05, limits in docs/spikes/0040-yaxi-notes.md): ask YAXI in writing
  whether business bookkeeping on the free tier is welcome (and about the bank data and a data processing agreement);
  compare a fetch with a camt.053 file of several entries.

- Backup key (ADR-0034): look at the printed sheet of the key (page "Sicherung").
