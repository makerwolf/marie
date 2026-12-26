# Waiting for the owner

What the owner of the project has to try, read or decide. Moved out of
`CLAUDE.md` on 2026-12-26.

- CSV of George (2026-12-26): restart the server (no migration, no `pnpm web:build`); the VM: `deploy/proxmox/ship.sh root@<vm>`. On "Bank" upload the CSV of one account: the columns should stand rightly without a change ("Partner IBAN" as "IBAN der Gegenpartei"). Then try the same file on another account: it should be refused.

- Erste Connect (ADR-0077, 2026-12-26): the sandbox works (its credentials lie in `private/erste-connect-sandbox/`). Whether
  an account other than the business account is delivered shows the first test in production (P5). Next in the portal: the check for the production environment (a description of the
  purpose, approved by the bank), the contract, the free WAC certificate ("Administration Center, Certificates, Generate a certificate"; needs 2FA; the private key is shown once),
  then the credentials of the tab "Production". Then `pnpm db:migrate` (migration 0125), `pnpm web:build`, restart the server; the VM: `deploy/proxmox/ship.sh root@<vm>`. An account that is connected
  through YAXI: end that connection first. Read the sentences on "Bankabruf".

- Transfers between own accounts (ADR-0076, 2026-12-26): `pnpm db:migrate` (migration 0124), `pnpm web:build`, restart the server; the VM:
  `deploy/proxmox/ship.sh root@<vm>`. Under "Einstellungen, Bankkonten" add a second own account with its IBAN, its start date and its opening balance.
  On "Bank" the open transfers of the first one should say "Umbuchung auf …": book one from the panel, then the rest above the list, then switch on
  "Umbuchungen zwischen eigenen Konten automatisch buchen". Say whether interest on an account without statements should be bookable there without a statement.

- Boxes for note and inquiries, focus ring (2026-12-26): `pnpm web:build`, restart the server (no migration); the VM: `deploy/proxmox/ship.sh root@<vm>`.
  Open a receipt with a note, scroll down, then click into the fields on the left. Say whether the two boxes are told apart well enough.

- Notes (ADR-0075, 2026-12-26): `pnpm db:migrate` (migrations 0122 and 0123), `pnpm web:build`, restart the server; the VM:
  `deploy/proxmox/ship.sh root@<vm>`. Write a note on an invoice and on its draft, look at the sign beside the title (point at it, press it) on a receipt, an
  invoice, a booking and a bank movement, on the phone too. Do the same on an estimate. Say whether the place fits now, whether the note of a movement should show on the booking
  as well, and whether an invoice should show the note of the estimate it was made from.

- Totals of a receipt (2026-12-26): `pnpm web:build`, restart the server (no migration); the VM: `deploy/proxmox/ship.sh root@<vm>`. Open the
  receipt whose VAT you do not deduct: three rows should stand under the lines ("Vorsteuer, die Sie abziehen 0,00"), without a warning.
  Change the amount of a line on another receipt and try both buttons, then leave without saving. Q-84 goes to the tax advisor.

- Drafts of an agent (ADR-0074, 2026-12-26): `pnpm db:migrate` (migration 0121), `pnpm web:build`, restart the server; the VM:
  `deploy/proxmox/ship.sh root@<vm>`. The drafts the agent left should stand under "Freigaben" and, with a receipt, in the tab "Entwurf" of
  "Belege". Decline one with a word and ask the agent what became of it (`approval.status`). Say if a draft is missing under "Freigaben".

- Bank movement on an approval (2026-12-25): `pnpm web:build`, restart the server (no migration); the VM: `deploy/proxmox/ship.sh root@<vm>`. On
  "Freigaben" press "Kontobewegung", then "In der Bankliste öffnen": the row should be marked on the left and the text of the bank stand first on
  the right. If the panel says that no text is stored while the bank's own app shows one, say so.

- Approvals (2026-12-25): `pnpm db:migrate` (migration 0120), `pnpm web:build`, restart the server; the VM:
  `deploy/proxmox/ship.sh root@<vm>`. Open "Freigaben": the bookings that wait already show movement, receipt and what is missing, but no reason.
  Connect the agent again so that it knows the new fields, decline one booking with a word and ask the agent what became of it. Say whether
  other approvals (issuing an invoice, sending a mail) need more on their card.

- Upload by an agent (ADR-0073, 2026-12-25): `pnpm db:migrate` (migration 0119), `pnpm web:build`, restart the server; the VM:
  `deploy/proxmox/ship.sh root@<vm>`. In Claude Code connect MARIE (`/mcp`) and say "Lade <Datei> als Ausgabe in MARIE hoch", then a folder with several
  files. Say whether the agent took the upload address by itself or tried `receipt.capture`, and read "Belege hochladen lassen" in the handbook.

- "Gutschrift" as income (2026-12-24): `pnpm web:build`, restart the server (no migration); the VM: `deploy/proxmox/ship.sh root@<vm>`. Open an income receipt that is a credit note of the customer and use "Noch einmal lesen lassen": "Art des Belegs" should be "Gutschrift statt Rechnung".

- The very likely matches (2026-12-24): `pnpm web:build`, restart the server (no migration); the VM: `deploy/proxmox/ship.sh root@<vm>`. On "Bank"
  open "Beleg ansehen" in the block above the list, then "Ansehen und buchen" and "Beleg hier anzeigen". Say whether three matches in the block are
  right, and whether the match in the list row is still needed beside it.

- The bank list over the whole width (2026-12-24): `pnpm web:build`, restart the server (no migration); the VM:
  `deploy/proxmox/ship.sh root@<vm>`. Look at "Bank" with a wide window, then open a movement (the list gives way to it). If the page still jumps to
  narrow without that, say what you did just before.

- The next receipt after a booking (2026-12-24): `pnpm web:build`, restart the server (no migration); the VM:
  `deploy/proxmox/ship.sh root@<vm>`. Book a receipt from the tab "Bereit": the preview should offer "Buchen und weiter", and after "Nur buchen"
  the window "Gebucht" should offer "Nächster Beleg". Say whether the next one should follow the order of the list (newest first) instead, and whether
  receipts that still wait for their payment are in the way.

- Quick actions on a bank movement (2026-12-24): `pnpm web:build`, restart the server (no migration); the VM: `deploy/proxmox/ship.sh root@<vm>`.
  On "Bank" open an open movement: press "Als Privatentnahme buchen" on a private debit (it is booked at once; reverse it in the journal if it
  was a test), try "Umbuchung", "Finanzamt" and "Ohne Beleg (Kategorie)", open "Alle Angaben" and "Weitere Möglichkeiten", on the phone too. Say
  whether the panel is still too long (then the page is rebuilt around one question, the second proposal) and whether a button is missing or
  one too many.

- Sorting the bank list (2026-12-23): `pnpm web:build`, restart the server (no migration); the VM: `deploy/proxmox/ship.sh root@<vm>`. On
  "Bank" click "Datum", "Name" and "Betrag" above the rows, each twice, also with a movement open. Say whether "Betrag" should rather ignore the
  sign (largest movement first, whether in or out). The same steps bring the sorting of invoices (with "Archiv"), estimates, journal and
  contacts: click the column headers there, change the tab (the sort must stay), and look at the journal on the phone.

- Information block at the bottom (2026-12-23): `pnpm web:build`, restart the server (no migration); the VM:
  `deploy/proxmox/ship.sh root@<vm>`. In a layout with the "Belegdaten" at a free position choose "Vertikale Ausrichtung: Unten", look at the
  preview with few and with many facts (customer VAT id, reference) and at the title below; then the same without a free position and read
  the hint. Say whether the block in its place should grow above its start too.

- Alignment in the footer (2026-12-23): `pnpm web:build`, restart the server (no migration); the VM: `deploy/proxmox/ship.sh root@<vm>`.
  Under "Einstellungen, Layouts", section "Fußzeile", set "Ausrichtung" per column (left, centred, right), look at the preview with
  "PDF-Vorschau" on and off and at the page number beside a right-aligned right column, then "Übernehmen".

- App for macOS (ADR-0072 slice 1, 2026-12-26): quit "MARIE Helper", then `cd macos && ./build-app.sh`, move `macos/build/MARIE.app` to
  `/Applications`, open it, and delete the old app. Go through "Checks by hand" in `macos/README.md`: above all the sign-in with the
  shortcut of 1Password, a draft with unsaved input and ⌘Q, dragging a receipt from the Finder, a PDF download, printing, the bank and
  back, the same tabs after a restart, one command in "Server". Work a day in it instead of the browser and say what is missing.

- Upload on the page "Belege" (2026-12-23): `pnpm web:build`, restart the server (no migration); the VM: `deploy/proxmox/ship.sh root@<vm>`.
  Drag a PDF onto "Belege" and drop it on each of the two areas once, in Safari too; press "Einnahme hochladen"; with the model on answer
  "Wofür ist dieser Beleg?" after the upload. Say whether the income area is too large or too small and whether a hint for several files at
  once is missed.

- Contact persons (ADR-0071, 2026-12-23): `pnpm db:migrate` (migrations 0115 to 0117), `pnpm web:build`, restart the server; the VM:
  `deploy/proxmox/ship.sh root@<vm>`. Open a company under "Kontakte", add a person and a department under "Ansprechpersonen", fill "Adresse für
  E-Rechnungen" and "Referenz des Kunden", and search the list for the person's name. Read the sentences. Decide points 2 to 4 of "For the
  owner" in the ADR (who receives an invoice by default, "z. Hd." and "Ihre Referenz" printed by default, XRechnung as a format). Slice 2:
  enter "Ansprechperson für Rechnungen" under "Meine Firma" (an approval for an agent, a plain save for you), choose a person and a reference
  on an invoice draft and on an estimate draft, look at the preview and at the two switches of the layout, issue a test invoice on the local
  server and open its XML; a draft for a German business customer without the address or the reference should show the two notes. Slice 3:
  open "Senden" on an issued invoice and on an estimate of a contact with an address for e-invoices and persons, read the sentence under
  the recipients and add an address with the buttons; say whether the invoice should rather go to the person first. Slice 4 (migration
  0117): under "Einstellungen, Import aus dem alten System", step "Import starten", press "Ansprechpersonen nachholen" (fetch the export
  again before, so that it holds the kinds of the addresses); look at a company that had persons in sevdesk, at the labels of the further
  addresses and at the list of persons that are still contacts of their own, and archive those you do not need. Say what the labels read
  and whether an address for e-invoices was recognised.

- The bank connection behind a button (2026-12-23): `pnpm web:build`, restart the server (no migration); the VM:
  `deploy/proxmox/ship.sh root@<vm>`. On "Bank" press "Verbindung zur Bank" twice and "Jetzt abrufen" beside it (the result should stand
  below the buttons with the block closed), and look at the four buttons on the phone.

- Asset register of sevdesk (2026-12-23): `pnpm db:migrate` (migration 0114), `pnpm web:build`, restart the server; the VM:
  `deploy/proxmox/ship.sh root@<vm>`. Fetch the export again (the old one has no assets), choose it, and press "Anlagenangaben nachholen" under
  "Import starten". Then open a proposal under "Anlagen": the form should be filled; compare the remaining values with the last E 1a. Read the
  sentences. Say which of the lists that are kept only (docs/spikes/0035) should be imported next.

- Tax code of an e-invoice (2026-12-23): `pnpm web:build`, restart the server (no migration); the VM: `deploy/proxmox/ship.sh root@<vm>`. Open the
  sevdesk invoice in review: "Reverse Charge – Auslandsleistung" should stand in the tax code with "Bitte prüfen"; read the sentence behind the
  "i". Connect the MARIE connector of the Claude app again and say whether `receipt.get` then answers.

- A foreign-currency receipt and its card payment (2026-12-23): `pnpm web:build`, restart the server (no migration); the VM:
  `deploy/proxmox/ship.sh root@<vm>`. Open a receipt in US dollars whose card debit is on the account ("... USD ... SPESEN: ... KURS: ..."): the card
  "Zahlung" should name the movement with the amount in dollars and the bank's rate, and the preview the charges. Read the sentences.

- Charges in the bank's text (2026-12-23): done by the owner the same day (the receipt from abroad is booked on its debit with the charges).
  Left: read the sentences, and say whether MARIE should list the entries on a bank account that are linked to no movement.

- Calendar in the date fields (2026-12-23): `pnpm web:build`, restart the server (no migration); the VM: `deploy/proxmox/ship.sh root@<vm>`.
  On "Bank" choose "Benutzerdefiniert" and pick both days with the calendar; try it on a receipt, an invoice draft and in "Beleg buchen", on the
  phone too, and in Safari.

- Tax owed by the recipient (ADR-0070, 2026-12-23): `pnpm db:migrate` (migration 0113), `pnpm web:build`, restart the server; the VM:
  `deploy/proxmox/ship.sh root@<vm>`. Open the last periods under "Umsatzsteuer": the box "Noch nicht bezahlt, Steuer aber schon fällig" names
  unpaid purchases from abroad. On a receipt look at the new codes and choose "Kfz-Kosten" with an acquisition. Read the sentences. Look at
  earlier acquisitions (car, reduced rate, paid in a later month than the invoice): wrong ones are to be reversed and booked again, in a
  submitted period through a correction. Q-09 goes to the tax advisor.

- Explanations behind an "i" (2026-12-23): `pnpm web:build`, restart the server (no migration); the VM: `deploy/proxmox/ship.sh root@<vm>`. Open a
  receipt with "Bitte prüfen", press the "i" with the mouse and on the phone. Look at the amounts too: a category from earlier receipts says "Wie bisher".

- No VAT with reverse charge and intra-Community acquisition (2026-12-22): `pnpm web:build`, restart the server (no migration); the VM:
  `deploy/proxmox/ship.sh root@<vm>`. On a receipt in review choose "Innergemeinschaftlicher Erwerb": rate and tax give way to a sentence and
  the amount stays. Read the sentences.

- Reason of the agent (2026-12-22): `pnpm web:build`, restart the server (no migration); the VM: `deploy/proxmox/ship.sh root@<vm>`. Let an agent
  propose a reversal and look at "Freigaben": its text should stand at the top of the card. Say whether every waiting action should carry a reason.

- Hints as buttons (2026-12-22): `pnpm web:build`, restart the server (no migration); the VM: `deploy/proxmox/ship.sh root@<vm>`. Upload a
  receipt, press one of the buttons beside "Gleich lesen als:" (the reading starts at once); upload another and leave the field empty.

- Money in and out (ADR-0069, 2026-12-22): `pnpm web:build`, restart the server (no migration); the VM: `deploy/proxmox/ship.sh root@<vm>`.
  On "Übersicht" choose a year with bookings, click a month, a day, "Ganzes Jahr", switch "Ohne Privates" and the account. Compare one
  month with the bank statement. Read the sentences. Say whether the older table "Offene Rechnungen" can go.

- Titles of invoices (ADR-0068, 2026-12-22): `pnpm db:migrate` (migration 0112), `pnpm web:build`, restart the server; the VM:
  `deploy/proxmox/ship.sh root@<vm>`. Under "Einstellungen, Import aus dem alten System", step "Import starten", press "Titel nachholen" (or
  "Rechnungen und Titel nachholen"; the export must still be there). Then look at the list of invoices, search a word of a title, change one on an
  issued invoice, and look at the preview of a draft with a title. Read the sentences. (That the title is printed: the owner, 2026-12-22.)

- Documents of closed years (ADR-0067, 2026-12-22): `pnpm db:migrate` (migration 0111), `pnpm web:build`, restart the server; the VM:
  `deploy/proxmox/ship.sh root@<vm>`. Under "Einstellungen, Import aus dem alten System", step "Import starten", press "Rechnungen nachholen" (the
  export must still be there with all PDFs, else fetch it again; cut-over date and last closed year as in the import). Then search an old invoice
  under "Rechnungen", open it with its PDF, and look at "Belege, Übernommen" and "Alle" with a search. Say whether the archive belongs in the
  handover package and on the contact's page.

- Bold name of a line (2026-12-22): restart the server (no migration, no `pnpm web:build`); the VM:
  `deploy/proxmox/ship.sh root@<vm>`. Open the preview of an invoice draft: the name should be bold. If not, look at the
  switch "Bezeichnung einer Position fett drucken" of its layout.

- Payment difference and private part (2026-12-22): `pnpm db:migrate` (migration 0110), `pnpm web:build`, restart the
  server; the VM: `deploy/proxmox/ship.sh root@<vm>`. The receipt with 2 cents more debited: discard its booking draft,
  open it; the card "Zahlung" should name the movement with "0,02 € mehr abgebucht"; "Differenz übernehmen", choose the
  category, save and book. The fuel receipt with the bottle of water: "Privaten Teil abspalten" with the gross amount of
  the water, then book and look at the preview. Read the sentences; say whether 10 cents and 3 days fit.

- No duplicate ids in the information block (2026-12-21): restart the server (no migration, no `pnpm web:build`); the VM:
  `deploy/proxmox/ship.sh root@<vm>`. Open the estimate draft and its preview: "UID" and "Steuernr." should stand only in the footer,
  "UID Kunde" still in the block.

- Payment of a receipt with the date in the text (2026-12-21): restart the server (no migration, no `pnpm web:build`); the VM:
  `deploy/proxmox/ship.sh root@<vm>`. Open a receipt paid by card in "Beleg buchen": the movement whose text names the date of the receipt should stand first. Say whether a movement you expected lost its number hit.

- A rounding cent (2026-12-21): restart the server (no migration, `pnpm web:build` for the sentence); the VM:
  `deploy/proxmox/ship.sh root@<vm>`. Open a till receipt whose net and tax add up to one cent more than the gross and use "Noch einmal lesen lassen" (or set the line by hand): net and tax of the line should add up to the gross. Read the sentence of the mark.

- Fewer clicks when booking (2026-12-20): `pnpm web:build`, restart the server (no migration); the VM: `deploy/proxmox/ship.sh root@<vm>`.
  On a receipt in review press "Buchen": with a clear payment the preview opens at once, "Buchen und weiter" leads to the next receipt.
  Try "Zahlung ändern" and closing the preview (the draft is gone). Say whether the preview could be skipped for the clearest case.
  Since 2026-12-21 (`pnpm web:build`, restart; the VM: `ship.sh`): the card "Zahlung" above the buttons with "Buchen" and "Andere
  Zahlung", the note of the previous receipt at the top, and "Nächster Beleg" several times in a row; say whether the card is too tall. Then the card under the amounts, "Buchen" in the bar of a receipt without a clear
  payment, and the tag "Aus sevdesk importiert" with "Prüfsumme" in the header of an imported receipt. The note of the
  receipt recognition is one line since the same day (title, fields to look at, button; the rest under "Mehr dazu"), and a receipt in
  review that was never read offers "Dokument lesen lassen": say whether anything folded away should stand at once. The card is above the
  bar again (same day), shows already for a receipt in review (the payment search no longer waits for "bereit"), and all buttons of card
  and bar are equally wide: open a receipt in review whose payment is on the account; the card should stand there before any click. If the dialog or "Gebucht als Nr. …" still stays on the next receipt, say which button.

- Parking statements fetched later (2026-12-20): `pnpm web:build`, restart the server (no migration); the VM:
  `deploy/proxmox/ship.sh root@<vm>`. Open a parking statement whose service period lies weeks before its date, in "Beleg buchen":
  the debit of that period should stand first with "Im Leistungszeitraum des Belegs" (or "… Tage Abstand zum Leistungszeitraum").

- Payment reference of an Amazon invoice (2026-12-20): `pnpm web:build`, restart the server (no migration); the VM:
  `deploy/proxmox/ship.sh root@<vm>`. Open a marketplace invoice with such a reference and use "Noch einmal lesen lassen": the
  reference should read with a capital I, without "Bitte prüfen".

- Lists that load by themselves (2026-12-20): `pnpm web:build`, restart the server (no migration); the VM:
  `deploy/proxmox/ship.sh root@<vm>`. Scroll down "Belege", "Rechnungen", "Bank" and "Journal" where they hold more
  than one page, on the phone too, open a row far down and go back. Say where the loading is in the way.

- One PDF with several invoices (ADR-0066, 2026-12-20): `pnpm db:migrate` (migration 0109), `pnpm web:build`, restart the server; the VM:
  `deploy/proxmox/ship.sh root@<vm>`. Upload the marketplace PDF with two invoices: the receipt should wait in the inbox with "Diese Datei enthält
  vermutlich 2 Rechnungen"; split as proposed and look at both receipts (pages shown, supplier, amount), then open "Beleg teilen" by hand on
  another PDF of several pages. Read the sentences. Say whether a file should be split without a click when the rules are sure, whether the
  receipts of one file should link each other, and whether a debit that pays several receipts should get a proposal on the bank page.

- Clear proposals booked by themselves (2026-12-20): `pnpm db:migrate` (migration 0108), `pnpm web:build`, restart the server; the VM:
  `deploy/proxmox/ship.sh root@<vm>`. Read the sentences under "Einstellungen, Bankkonten, Automatisch buchen" and switch it on if they fit;
  after the next statement or fetch look at the result line, at the mark "Automatisch gebucht" and at the filter of the bank page, and reverse
  one such booking once. With the switch on, mark a receipt ready whose payment is on the account already and names its number: the page
  should say that it was booked. Say whether the overview should list what the rule booked.

- Very likely matches in the bank list (2026-12-20): `pnpm web:build`, restart the server (no migration); the VM:
  `deploy/proxmox/ship.sh root@<vm>`. On "Bank" with the state "Offen" look at the rows with "Passt sehr wahrscheinlich", press "Zuordnen und buchen"
  on one, open "Alle ansehen und buchen", take one out and book the rest. Read the sentences. Say whether the clearest case (number in the text,
  equal amount, no second candidate) should be booked without a click, as a setting that is off by default, and whether the overview should name
  the count.

- Several files per receipt (ADR-0065, 2026-12-20): `pnpm db:migrate` (migration 0107), `pnpm web:build`, restart the server; the VM:
  `deploy/proxmox/ship.sh root@<vm>`. Upload two photos of one receipt, open the first, "Datei hinzufügen, Anderen Beleg übernehmen", then "Noch
  einmal lesen lassen"; try "Dateien ordnen"; on a booked and on an imported receipt use "Datei nachreichen". Read the sentences.
- Several photos as one receipt (ADR-0065 slice 2, 2026-12-20): no migration of its own. On the phone open "Belege", photograph a receipt of two pages
  ("Weitere Seite", then "Ein Beleg mit 2 Seiten") and one of a single page ("Fertig"); on the computer choose three files at once. Say whether the
  question after a single photo is worth its extra tap.

- Updates from the web app (ADR-0064, 2026-12-20): `pnpm db:migrate` (migration 0106), `pnpm web:build`, restart the local server and
  look at "Einstellungen, Aktualisierung" (it shows the newest release and the command for the host, no button: the first real
  request to GitHub). The VM: `deploy/proxmox/ship.sh root@<vm>` (it installs the timer); then `systemctl list-timers marie-update.timer`
  on the VM, and the page there should offer the button once a release newer than the installed source exists (the VM came from
  `ship.sh`, so the page asks for the confirmation that the version cannot be compared). Press it once, watch the steps, and look at
  `/var/log/marie-update.log`. Read the sentences. Say whether updates at night without a click should follow (ADR-0064 wants signed
  releases first).

- Proxmox installer (2026-12-20): on the Proxmox host download `deploy/proxmox/create-vm.sh` (or copy it), run it with
  `--dry-run`, then for real with `--source-archive` of `git archive --format=tar.gz -o /tmp/marie.tar.gz HEAD` (no release has the
  scripts yet); say what fails (the first run on real Proxmox), whether the questions and the summary read well, and look at
  `/var/log/marie-install.log` in the VM. Then delete the test VM it made, or keep it.

- Exports in the backup (2026-12-20): the installation on port 3950: `deploy/marie update` (it gives the service `backup` the import folder and
  applies migration 0105; the local server: `pnpm db:migrate`, `pnpm web:build`). On "Einstellungen, Sicherung" look at the checkbox "Exporte aus dem alten System mitsichern", start a backup with it and one without
  and compare the sizes; restore from the one with exports and look at the import page. Read the sentences. The nightly backup leaves the
  exports out unless "Exporte auch im nächtlichen Backup mitsichern" is switched on there (migration 0105; the owner, 2026-12-20): look at the switch
  and, after a night, at the size of the archive. Keep one backup with exports outside the machine. Say whether the archive list should name the
  archives that hold exports.

- Setup link (2026-12-20): `pnpm web:build`, restart the server on a database without a person (or set up a second, empty installation as in the
  next item) and click the link the server prints (Docker: `deploy/marie setup-link`): the page should show no token field. Open `/setup` without
  the link and read the hint under "Einrichtungstoken". Say whether an installation on this computer only should need no token at all.

- Restore during the setup (ADR-0034): done on 2026-12-20 with the move to the Proxmox VM. Left: say which sentences of that page and
  of the recovery sheet should read differently.

- Invoices of suppliers outside the EU (2026-12-20): `pnpm web:build`, restart the server (no migration); the VM:
  `deploy/proxmox/ship.sh root@<vm>`. Open an invoice of a supplier in the United States and use "Noch einmal lesen lassen" (or upload it again):
  one line at 0 % with "Reverse Charge – Auslandsleistung" and its mark. Read the sentence of the mark.

- Parking tickets without tax (2026-12-19): `pnpm web:build`, restart the server (no migration); the installation on port 3950:
  `deploy/marie update`. Open a parking ticket of a city and use "Noch einmal lesen lassen" (or upload it again): one line with
  "Kfz-Kosten" and "Ohne Vorsteuer (keine Umsatzsteuer ausgewiesen)". If not, say which words stand on the ticket, above all whether it
  prints a UID.

- Tax code and rate (2026-12-19): `pnpm web:build`, restart the server (no
  migration); the installation on port 3950: `deploy/marie update`. Open a
  receipt in review whose line shows 20 % as calculated and choose a code
  without tax: rate and tax should go to 0; choose another code of the same
  rate: the tax should stay.

- Settings overview (2026-12-19): `pnpm web:build`, restart the server (no
  migration); the installation on port 3950: `deploy/marie update`. Open
  "Einstellungen", type into the search, open "Anmeldung und Sicherheit" and
  "Sitzungen", and go back with the line above the heading. Say whether the
  groups and the order fit, and read the row descriptions.

- External service for the Belegerkennung (ADR-0063, built 2026-12-19):
  `pnpm db:migrate` (migration 0103), `pnpm web:build`, restart the server;
  the installations: `deploy/marie update`. Under "Einstellungen,
  Belegerkennung" choose "Mit einem externen Dienst", Hetzner, read "Was
  Ihren Server verlässt" and the consent and give it, store a token made
  only for MARIE with a low monthly limit, save with GLM 5.3 Flash, press
  "Anbieter prüfen" (the first real check: does the model read the invented
  page?), upload a receipt and look at the note on the review page and at
  the month's tokens. Read the sentences. Say whether a "never send this
  receipt" switch or a limit of MARIE's own should follow.

- Backups in the web app (ADR-0034, 2026-12-19): the installation on port
  3950: `deploy/marie update` (it builds the image with the PostgreSQL
  client, applies migration 0102 and starts the service `backup`; the local
  server needs `pnpm db:migrate` and `pnpm web:build` and shows the page as
  before). On "Einstellungen, Sicherung" start a backup, download it, upload
  it again, delete the upload; then restore from the backup (password and
  code; MARIE restarts and asks for a new sign-in) and look at "Zuletzt
  wiederhergestellt" and the archive "Vor einer Wiederherstellung gemacht".
  Read the sentences. Say whether old archives should be removed by
  themselves and whether the nightly archives should show on the page.

- Website (2026-12-19): `pnpm install`, then `pnpm site:dev` and read the home
  page, "Rundgang", the four pages under "Hintergründe", "Ausprobieren" and
  "Mitmachen"; say what should read differently and which pictures should
  change. To publish: in the repository settings choose "Pages, Build and
  deployment, Source: GitHub Actions", then push `main`; the address is
  https://makerwolf.github.io/marie/. Say whether a domain of its own is
  wanted, and whether issue templates or another way to send feedback
  without a GitHub account should follow.

- Duplicate receipts (ADR-0062, 2026-12-19): `pnpm web:build`, restart the
  server (no migration); the installation on port 3950: `deploy/marie
  update`. Upload a file a second time ("Schon vorhanden"); upload a scan or
  a photo of a receipt that exists as PDF and open it once it is read: the
  notice "Diesen Beleg gibt es vielleicht schon" should name the other
  receipt. Read the sentences.

- Themes (ADR-0061, 2026-12-19): `pnpm install`, `pnpm db:migrate`
  (migration 0101), `pnpm web:build`, restart the server; the
  installations: `deploy/marie update`. Under "Einstellungen,
  Erscheinungsbild" choose "Wald", "Graphit" and "Hoher Kontrast" in light
  and dark and look at a few pages (receipts, an invoice draft, the bank
  page); download a template under "Vorlagen", change colours, upload it
  and choose it; upload one with a pale text colour and read the refusal.
  Say which colours of the three palettes should change, and read the
  sentences.

- Sorting the receipt list (2026-12-18): `pnpm web:build`, restart the
  server (no migration); the installation on port 3950: `deploy/marie
  update`. On "Belege" click "Name", "Nummer", the date and "Betrag" above
  the rows, each twice, and change the tab (the sort must stay).

- Category proposals (2026-12-18): `pnpm web:build`, restart the server (no
  migration); the installation on port 3950: `deploy/marie update`. Open a parking ticket of a garage in review and use "Noch einmal
  lesen lassen": "Kfz-Kosten" should stand there with "Wie bei früheren
  Belegen dieses Lieferanten" and the code "nicht abziehbar". On a receipt
  with a proposed code change the category and watch the tax code. An older parking receipt is booked on "Kfz-Kosten" with
  the deductible code: reverse it and book it again if that was not meant,
  and look at other receipts whose category was changed after the reading.

- Hints used before (2026-12-18): `pnpm web:build`, restart the server (no
  migration); the installation on port 3950: `deploy/marie update`. Open
  "Noch einmal lesen lassen" on a receipt, click into the hint field, type
  "Park" and take "Parkbeleg" with the arrow key and Enter; press Escape
  with the list open (the dialog must stay); look at the field above the
  upload on "Belege" too.

- Leasing invoice read with its total (2026-12-18): restart the server (no
  migration, no `pnpm web:build`); the installation on port 3950:
  `deploy/marie update`. Open the leasing invoice of December 2026 and use
  "Noch einmal lesen lassen": gross should be the amount the bank debited,
  and the dialog "Beleg buchen" should then propose that movement. The
  line should read as the hint says ("Was ist das für ein Beleg?"); after
  booking it, the leasing invoice of the next month should arrive with the
  same description.

- Card number as document number (2026-12-18): `pnpm web:build` is not
  needed, restart the server; the installation on port 3950: `deploy/marie
  update` (it also brings the tax code names for receipts before 2025, which
  that installation lacked on 2026-12-18). Read the parking ticket again
  ("Noch einmal lesen lassen"): the number field should stay empty; if not,
  say what stands before the number on the ticket.

- Differences to the sources (2026-12-18): `pnpm db:migrate` (migration
  0100), `pnpm web:build`, restart the server; the installations:
  `deploy/marie update`. Under "Einstellungen, Fahrzeuge" enter the acquisition cost of a car and read the sentence under it; read the new
  sentence at "Privatanteil"; with the gross method look at line 9233 of the
  "Jahresabschluss". A VAT return that is
  prepared and not yet submitted and has an amount in line 067: discard it and
  prepare it again. One that was submitted with a negative 067 needs a
  corrected return (ask the tax advisor).

- Before publishing and the tax answers (2026-12-17): no migration; `pnpm
  web:build` is not needed, restart the server; the installations:
  `deploy/marie update` (the image then carries the licence of the models).
  Read the table at the top of docs/TAX_ADVISOR_PROVISIONAL_ANSWERS.md and
  decide which differences are to be built. Look whether any VAT return that
  was filed from MARIE has an amount in line 067 (its sign would be wrong,
  Q-18). If a private share of telephone or internet was booked in 2026: the
  split of the input tax is to be notified to the tax office in writing by
  2026-12-31 (§ 12 Abs 2 Z 1 lit b UStG, Q-80; ask the tax advisor).

- Receipts dated before 2025 (2026-12-17): `pnpm web:build`, restart the
  server (no migration); the installation on port 3950: `deploy/marie
  update`. Open an imported parking ticket dated before 2025: the
  sentence above the lines, choose the tax code the document shows, mark it
  ready and book it with its payment of 2025; look at "Vorläufiges
  Zahlungsdatum" in the header. Enter a car under vehicles.

- Review of 2026-12-17: `pnpm db:migrate` (migration 0099), `pnpm web:build`,
  restart the server; the installation on port 3950: `deploy/marie update`.
  Look at the help text of "Was ist das für ein Beleg?" on "Belege" and change a
  layout while "Übernehmen" runs (the change must stay).

- PDFs read by rules without a model (ADR-0060 slice 2, 2026-12-17): `pnpm db:migrate`
  (migration 0098), `pnpm web:build`, restart the server; the installation on
  port 3950: `deploy/marie update`. With the setting "undecided" or "off" upload
  a PDF invoice with a text layer: the receipt should land in "Zu prüfen" with
  the note "Aus dem Text des PDFs gelesen"; look at the marks (name from a contact
  with the same UID, "Bitte prüfen" on a name found by search), book two receipts
  of one supplier and open a third; a photo is read since slice 4 (next item) if the
  model files are there. Read the sentences.

- Rules and model together (ADR-0060 slice 3, 2026-12-17): `pnpm web:build`, restart the server (no migration of its
  own); the installation on port 3950: `deploy/marie update`. With the model set up upload a PDF invoice with a text layer
  and look at the marks (agreeing values quiet, "Bitte prüfen" with the sentence where they differ) and at the new
  sentence in the note; switch the model off in the network (or choose a model name that is not there) and upload a PDF:
  the receipt should land in "Zu prüfen" with the values of the text and the cause.

- Photos and scans read by the rules (ADR-0060 slice 4, 2026-12-17): `pnpm ocr:models` once (the
  files are needed now also without a model), `pnpm web:build`, restart the server (no migration); the
  installation on port 3950: `deploy/marie update`. With the setting "undecided" or "off" upload a
  photographed till receipt and a scanned invoice: they should land in "Zu prüfen" with the note
  "Aus dem Foto oder Scan gelesen" (no document number; date, VAT id and a lone amount marked as read
  once); with a model set up look at the joint note and at agreeing values; read the sentences.
  Upload a photo and leave the page: the list of files should stop asking.

- Text recognition for scans (2026-12-16): `pnpm install`, `pnpm
  ocr:models`, `pnpm web:build`, restart the server (no migration); the
  installation on port 3950: `deploy/marie update`. Upload a photographed
  receipt and look at the marks.

- A tax note on the document (ADR-0057, 2026-12-16): `pnpm web:build`, restart
  the server (no migration); read a receipt (PDF with text) that says
  "Innergemeinschaftliche Lieferung" at 0 % again ("Noch einmal lesen lassen")
  and look at the tax code and its mark; read the sentence.

- Booking text and line description (2026-12-16): `pnpm web:build`,
  restart the server (no migration); on a receipt in review look at
  "Beschreibung" of a line and change the category, then book it with an
  own "Buchungstext" and look at the journal.

- Linking an existing booking (2026-12-16): `pnpm web:build`, restart the
  server (no migration); on "Bank" open a movement whose receipt was booked
  before the import and press "Verknüpfen".

- Bank movements in the dialog "Beleg buchen" (2026-12-16): `pnpm
  web:build`, restart the server (no migration); book a receipt whose payment
  is imported (it should be preselected), one whose payment is not, and one
  through "Andere Kontobewegung suchen".

- Asset choice on receipts (2026-12-16): `pnpm web:build`, restart the
  server (no migration); open a receipt below and one above 1 000 Euro,
  choose "Geringwertige Wirtschaftsgüter" and "Miete" as category, and
  read the sentences.

- Three number columns (2026-12-16): `pnpm web:build`, restart the server;
  look at the preview of an invoice and an estimate with the own layout,
  one with two tax rates, and at an invoice issued before (unchanged).

- Layout editor as panes (ADR-0050 "As built (editor panes)"): `pnpm
  web:build`, restart the server (no migration); open a layout under
  "Einstellungen, Layouts", click frames in the preview, open and close
  sections by their headings, press Escape, choose a document kind.
  Not seen on a phone, in dark mode, in English or with a screen reader.
  Since 2026-12-16: drag the logo and the "Belegdaten" at an upper corner,
  and try "Links und rechts" and "Schriftgröße der Bezeichnung". A contact
  block or a footer column in its place has no handles (only when free).
  Guides (2026-12-16, no migration): `pnpm web:build`, restart the server;
  pull a guide out of a ruler, take it to a corner of a frame (it snaps only
  near the corner), move an element onto it, delete it with Entf, and look at
  the section "Hilfslinien"; not seen on a real screen reader or in English.
  Fast preview (2026-12-16, no migration): `pnpm web:build`, restart the
  server; edit a layout with "PDF-Vorschau" off and on, with the own logo and
  the own letter paper, and compare the two pictures; look at the one-line
  "ENTWURF" on a draft too. Not seen on a phone or in English.

- Reading again and the hint (ADR-0057): `pnpm db:migrate` (migration
  0093), `pnpm web:build`, restart the server; the installation on port
  3950: `deploy/marie update`. Upload a receipt with "Was ist das für
  ein Beleg?" filled in and look at the proposed category; on a receipt
  in review use "Noch einmal lesen lassen" with a changed hint.

- Proposals on the review page (ADR-0057): `pnpm db:migrate` (migration
  0092), `pnpm web:build`, restart the server; the installation on port
  3950: `deploy/marie update`. Upload a fuel receipt: the line should
  read "Diesel" with "Kfz-Kosten" and its tax code proposed. Run the
  benchmark over the private set once with the new prompt and compare
  with the run of 2026-12-02. Upload the photo receipt again and look at the line, at "Laut
  Dokument" and at the count in the note; book two receipts of one
  supplier and open a third: category and tax code should stand there
  with "Wie bei früheren Belegen dieses Lieferanten".

- Belegerkennung (ADR-0056): `pnpm db:migrate` (migration 0091), `pnpm
  web:build`, restart the server; follow the hint above "Belege" to
  "Einstellungen, Belegerkennung", check `http://127.0.0.1:11434`, choose
  a model, save, and let the receipts in the inbox be read; look at the
  marks on one receipt with a text layer and one photo; read the
  sentences. This is also the first run of the extraction through the
  server with a real model.

- One toolbar for search and filters (ADR-0055): `pnpm web:build`,
  restart the server (no migration); look at "Belege", "Rechnungen",
  "Bank" and "Kontakte", open "Filter", set an amount and remove its chip.

- Name and description of a line (ADR-0054): `pnpm db:migrate`
  (migration 0090), `pnpm web:build`, restart the server; write an
  invoice with a formatted description (bold, a list, a colour), look at
  the preview and the PDF, open an invoice issued before (it must look as
  it did), give an item a description and choose it in a line, switch on
  "Bezeichnung einer Position fett drucken" in a layout. A connected
  agent must send `name` for a line from now on.

- List filters (ADR-0053): `pnpm web:build`, restart the server (no
  migration); on "Belege" choose "Dieser Monat" and, under "Datum",
  "Zahlungsdatum", then an amount under "Weitere Filter"; open a VAT
  period and follow "Belege dieses Zeitraums" and "Rechnungen dieses
  Zeitraums"; look at "Bank" (Eingang/Ausgang), "Privat" and the tab
  "Alle" of the invoices; read the sentences.

- Foreign-currency receipts in settlements (ADR-0025 "As built
  (2026-12-13)"): `pnpm web:build`, restart the server; on the bank page
  explain the Payoneer credit of 2025-05-07 with "Mit mehreren Teilen
  erklären" (the USD receipt with "Betrag auf dem Konto" and its counter
  part), or let a new import run apply it.

- Review fixes (2026-12-12): after the merge `pnpm db:migrate`
  (migrations 0084 to 0089), `pnpm web:build`, restart the server; look
  at one invoice preview with the own logo and download one
  "Übergabepaket". Decide: a tax point in a closed year, locks on
  documents and `account.reports_as` of a closed year, whether
  `advisor_books` may change bank accounts, and the buffer year of the
  bookkeeping monitor (§ 189 UGB, tax advisor).
  From block 3: look at "Registrierkasse" under "Grenzen im Blick" and
  at the open items of an "Übergabepaket" with a deducted advance
  invoice; ask the tax advisor whether VAT of a reversal or credit
  note reduces its own E 1a line (9093/9233, C-8a part 2).
  From block 4: nothing to migrate; on "Bank" switch between two
  accounts while an import is open, and open two layouts one after the
  other in "Einstellungen, Layouts" (unsaved changes must not travel).

- Categories (ADR-0052): `pnpm web:build`, restart the server; open
  "Einstellungen, Kategorien", set, change and remove a default private
  share, then choose that category on a receipt in review; for an own
  category choose and take back "Zählt im Jahresabschluss als".

- Recapitulative statement (ADR-0051 slice 5): `pnpm web:build`, restart
  the server; under "Umsatzsteuer, Zusammenfassende Meldung" open a
  period with invoices to EU businesses and compare it with the
  statement filed for it. Q-81 and Q-82 go to the tax advisor.

- Monitors (ADR-0051 slice 4): `pnpm web:build`, restart the server (no
  migration of its own; 0082 belongs to the private share), look at
  "Grenzen im Blick" on the overview and read the sentences. Q-79 goes
  to the tax advisor.

- Private share (ADR-0051 slice 3): `pnpm db:migrate` (migration 0082),
  `pnpm web:build`, restart the server; on the review of a telephone
  receipt switch on "Privatanteil", book it and look at the booking
  preview, the page "Privat" and the E 1a line; then (migration 0083)
  "Als Vorgabe für diese Kategorie speichern" and a second receipt of
  that category. Say whether the full-assignment alternative of § 12
  Abs 2 Z 1 UStG is needed.

- Closing a year (ADR-0051 slice 2): `pnpm db:migrate` (migration
  0081), `pnpm web:build`, restart the server; open "Jahresabschluss,
  Jahr abschließen" for 2025 and read the checklist and the sentences.
  Do not close a year on the local server that you still want to book
  in: there is no way back. Q-71 goes to the tax advisor before the
  first real close.

- E 1a report (ADR-0051 slice 1): `pnpm db:migrate` (migration 0080),
  `pnpm web:build`, restart the server; open "Jahresabschluss", expand a
  Kennzahl down to a booking, give an own account a category under "In
  keiner Kennzahl", download PDF and CSV. After a real import: compare
  an imported year with the E 1a that was filed. Q-78 goes to the tax
  advisor.

- Settlements on the bank page (ADR-0025, 2026-12-12): `pnpm web:build`,
  restart the server, then on an open credit "Mit mehreren Teilen
  erklären": a proposal ("Vorschlag übernehmen"), two invoices in one
  sum, an invoice with a fee
  without a document, post, and look at the entry, the invoice page and
  the reversal dialog. Q-50 goes to the tax advisor.

- Document layouts (ADR-0050 slices 1 to 6 begun): `pnpm install`,
  `pnpm db:migrate` (migrations 0094 to 0097), `pnpm web:build`, restart
  the server. New invoices and estimates
  are drawn with the new Inter files (names such as "Łukasz" print now);
  look at one preview. Then "Einstellungen, Layouts": make a layout,
  change font, colour, logo place and footer, look at the six sample
  documents, drag the logo and a footer column on the page, switch the
  logo to "Freie Position" and move it, give "Angebot" its own columns,
  drag the block with the invoice number, give blocks their own type size,
  "Übernehmen", choose the layout on an invoice draft and on a contact,
  upload an own font under "Eigene Schriften" and use it, add a text and
  a signature image under "Zusätzliche Elemente", save a layout as a file
  and make a new one from it, upload an own
  letter paper as PNG or JPEG (and say whether the
  checkbox for the statements of the business is the right answer),
  set it as the standard and look at a draft.
  Read the font list of ADR-0050 section 5 and strike or add.

- Split vouchers in the import (ADR-0049, 2026-12-11): `pnpm web:build`,
  `deploy/marie update` for the installation on port 3950, then look at
  the dry-run report of the import draft (the two vouchers are planned in
  a dry run by script); Q-77 goes to the tax advisor.

- Tax advisor access (ADR-0048): `pnpm db:migrate` (migrations 0075, 0076),
  `pnpm web:build`, then invite a person under "Einstellungen, Personen"
  on the local server and accept the link in another browser; then ask
  something with "Steuerberatung fragen" on a receipt and answer it as
  the invited person (migrations 0075 to 0077); download an
  "Übergabepaket" for last year under "Einstellungen" and open its lists
  in a spreadsheet. Ask the
  tax advisor which program the office uses (assumed RZL) and whether it
  would read a test file.

- Review option on "Nicht übernommene Belege" (2026-12-10): `pnpm
  web:build` (the deployment on port 3950: `deploy/marie update`), then
  look at the section "Hier haben Sie die Wahl" (vouchers and issued
  invoices); Q-76 goes to the tax advisor.

- Overpaid invoice (ADR-0047, 2026-12-10): `pnpm web:build`, then look at
  the dry-run report: the invoice with the excess should stand under
  "comes over, look at it"; after an import book the rest of its bank
  transaction with "Ohne Beleg buchen" as income (the tip).
  Q-75 goes to the tax advisor.
- Advance invoice in parts (ADR-0047 slice 2): `pnpm db:migrate`
  (migration 0074), `pnpm web:build`; issue an advance invoice, record
  its payment, then deduct a part of it on an ordinary invoice ("Anzahlung
  abziehen") and look at the PDF.
- Customer credit (ADR-0047 slice 3): on the bank page try "Guthaben des
  Kunden" on a transaction that is larger than its invoice, issue the
  advance invoice and match the rest.
- Refund of an expense in the import (2026-12-10): `pnpm web:build`, then
  in the accounts step of the import draft look at the rows under
  "Einnahmen ohne eigene Rechnung" on expense accounts: confirm or set
  "Erstattung einer Ausgabe" (and write the filled mapping file again).
- Income receipts and exempt supplies (ADR-0045 all four slices,
  ADR-0046, built 2026-12-10): `pnpm db:migrate` (migrations 0072 and
  0073), `pnpm web:build`, then upload one document as "Einnahme" under
  "Belege" and book it (one in dollars too); in the import draft decide
  the new rows "Einnahmen ohne eigene Rechnung" of the accounts step
  (and write the filled mapping file again); Q-72 to Q-74 go to the tax
  advisor.
- Reversal in the web app: `pnpm db:migrate` (migration 0071); try
  "Stornieren" once on the local server (a receipt, a bank booking); Q-71
  goes to the tax advisor.
- Receipt series (ADR-0043, ADR-0044): `pnpm db:migrate` (migrations 0068
  to 0070); in the import draft look at "Buchungen ansehen" for the two
  bookings of the recurring voucher; make one series by hand; say whether
  the assumed points 3 and 4 of ADR-0044 "For the owner" hold; Q-70 goes
  to the tax advisor; write the filled account mapping file again (the
  command line refuses it: one unknown combination).

- Foreign currency in the import (ADR-0041): look at one card statement of
  a dollar payment (is the old Euro amount the bank's conversion, the fee
  the bank's charge?), `pnpm db:migrate` (0066, 0067), then answer the
  question in the scope step of the import.

- Private money (ADR-0040): `pnpm db:migrate` (migration 0063), enter
  the private IBANs under "Meine Firma", set the targets Privatentnahme /
  Einkommensteuer in the own account mapping file again, then look at the
  page "Privat" after an import.
- Try "Import begleiten" once: connect Claude Code as on the page
  `/settings/import/agent` (`pnpm db:migrate` first, migrations 0060 and
  0061) and let it propose for the real export.
- Check the standard table
  (`packages/import-sevdesk/src/standard-accounts-at.data.ts`, ADR-0038):
  set `state` to `checked` per entry you agree with; doubtful ones are the
  wage accounts, vehicle leasing/parking without a tax code, freight under
  postage, "Kleingeräte" as low-value assets.

- The owner's installation runs on a Proxmox VM behind Tailscale since 2026-12-20 (docs/spikes/0033-deployment-notes.md); the
  one on port 3950 of the Mac is stopped and its data kept. Where an item says "the installation on port 3950: `deploy/marie
  update`", read `deploy/proxmox/ship.sh root@<vm>` (the owner knows the address; it stays out of the repository). Open there: a new
  backup with the new key, the first nightly run, the bank fetch, the receipt recognition (address of Ollama), a Proxmox backup
  job on another storage, an agent with the new address.
- Compare `private/import-totals.csv` with the sevdesk figures before any
  real import.
- Send the tax-advisor questions (Q-48 and the priority-A ones first).
- Before the first real import: look at the deviations
  `closed_year_vat_payment_as_expense` and Q-66; read EStR Rz 744 to 762
  in the current Findok text (ADR-0035 read Linde and the 2009 PDF).
- Regenerate the sevdesk token (it appeared in a chat once).
- FinanzOnline test transmission.
- Put a real camt.053 statement through the bank import on the local
  server (EBICS is closed, ADR-0031; the parser read one file on
  2026-12-04).
- Bank fetch through YAXI (ADR-0032, built 2026-12-05, limits in
  docs/spikes/0040-yaxi-notes.md): ask YAXI in writing whether business
  bookkeeping on the free tier is welcome (and about the bank data and a
  data processing agreement); try connecting and fetching with the real
  account; compare a fetch with a camt.053 file of several entries.
- Guided start (ADR-0033): go through the first question and the import
  with the real export on the local server (`pnpm db:migrate` first,
  migration 0052).
- Backup key (ADR-0034): `pnpm db:migrate` (migration 0053), create the
  key on the page "Sicherung" of the local server and look at the
  printed sheet. The development installation under `deploy/` (set up
  2026-11-30) gets its key the same way after `deploy/marie update`
  (its backup before that update is not encrypted, the script says so).
- Zahlen mit Code (ADR-0039): switch it on in the company data, issue a test
  invoice on the local server and scan the code with the own banking app.
