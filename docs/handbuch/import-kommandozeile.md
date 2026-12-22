# Import aus sevdesk auf der Kommandozeile

Der Import aus sevdesk lässt sich auch im Terminal ausführen: `pnpm import:sevdesk`. Die Kommandozeile
liest denselben Export wie die Web-App, baut denselben Plan und führt ihn über dieselben Befehle aus.
Sie eignet sich für den Probelauf, für Vorlagen der Zuordnungsdateien und für Läufe ohne Browser. Den
Weg im Programm beschreibt [import-sevdesk.md](import-sevdesk.md); dort ist auch erklärt, was die einzelnen
Schritte bedeuten.

## Wo Sie es finden

- Im Quellcode-Ordner von MARIE, im Terminal (Node 24 und pnpm, siehe das [README](../../README.md)).
- Der Aufruf: `pnpm import:sevdesk -- <Optionen>` (baut vorher mit `tsc -b`). Der Einstieg ist
  `packages/server/src/import-sevdesk-main.ts`, die Optionen liest `packages/server/src/import-sevdesk.ts`.
- Den Export selbst holt `node scripts/sevdesk-export.mjs [--all-files]` (nur lesende Abrufe; das
  Token liest das Skript aus einer lokalen Datei, siehe den Kopf des Skripts). In der Web-App geht das
  auch im Schritt **Quelle** mit einem Token.
- Mit `--dry-run` brauchen Sie weder Datenbank noch Dateispeicher. Ein echter Lauf schreibt über die
  Befehlsschicht als die angegebene Person.

## Pflichtangaben

| Option | Bedeutung |
|---|---|
| `--export-dir <Ordner>` | Ordner des Exports (mit `manifest.json`) |
| `--until <JJJJ-MM-TT>` | Stichtag: der Tag, bis zu dem das alte System benutzt wurde; Datensätze ab diesem Tag liegen außerhalb |
| `--closed-through <JJJJ\|none>` | letztes Jahr, das als abgeschlossen (wie gebucht) übernommen wird. Kein Standard, weil ein so übernommenes Jahr nie wieder geöffnet werden kann. Der 31. Dezember dieses Jahres muss vor `--until` liegen; jedes spätere Jahr bis zum letzten Tag vor `--until` ist offen. `none`: kein Jahr abgeschlossen |

Für einen echten Lauf (ohne `--dry-run`) kommen hinzu:

| Option | Bedeutung |
|---|---|
| `--organization-id <uuid>` | die Organisation, in die importiert wird |
| `--user-id <uuid>` | die importierende Person |
| `--database-url <url>` | Verbindung der Anwendungsrolle (sonst `MARIE_DATABASE_URL`) |
| `--file-dir <Ordner>` | Dateispeicher (sonst `MARIE_FILE_DIR`, sonst `.data/files`) |

Die Schemaversion der Datenbank muss zum Code passen (`pnpm db:migrate` zuerst).

## Weitere Optionen

| Option | Bedeutung |
|---|---|
| `--dry-run` | Plan bauen und prüfen, den Bericht ausgeben, nichts schreiben |
| `--report <Datei>` | den Bericht zusätzlich als JSON schreiben (nur Anzahlen und Grundcodes) |
| `--totals <Datei>` | Summen je Jahr zum Abgleich als CSV und `<Datei>.json` (Dateimodus 0600). Sie enthalten Beträge: der Pfad muss von git ignoriert sein oder außerhalb jedes Repositorys liegen, sonst verweigert der Befehl |
| `--assume-eur-if-currency-missing` | Belege ohne Währung als Euro nehmen (sonst werden sie übersprungen) |
| `--foreign-currency-open-years <as_booked\|marie>` | Umrechnung von Ausgabenbelegen in Fremdwährung offener Jahre: `as_booked` mit Kurs und Euro-Betrag des alten Systems, `marie` nach den Regeln von MARIE. Ohne Angabe werden solche Belege übersprungen (`currency_foreign_choice_missing`). Belege abgeschlossener Jahre kommen so oder so wie gebucht |
| `--allow-unsealed` | einen Export ohne `manifest.json` übernehmen (wird markiert); nur der Probelauf akzeptiert ihn ohne diese Option. Ein Export, dessen Dateien nicht zum Manifest passen, wird immer abgelehnt |
| `--max-file-mb <n>` | größte Datei, die ein Beleg aufnimmt (Standard 20, höchstens 200) |
| `--decisions <Datei>` | Entscheidungen über Belege, die aus dem Import herausfallen: JSON-Liste mit `sourceKind` (`voucher` oder `invoice`), `sourceId`, `reason`, `choice` (`leave_out` oder `as_receipt_for_review`). Zählt nur, wenn der Beleg mit diesem Grund auf der Liste steht und die Wahl anbietet |
| `--leave-out-undecided` | alle Belege der Liste ohne Entscheidung auslassen (sie bleiben im versiegelten Export) |

Ohne `--decisions` oder `--leave-out-undecided` verweigert ein echter Lauf, solange Belege ohne Entscheidung
auf der Liste stehen; der Probelauf nennt ihre Anzahl nach Grund.

## Die drei Zuordnungsdateien

Der Import braucht Zuordnungen, die nur Sie treffen können. Jede hat zwei Schritte: eine Vorlage schreiben
(nur mit `--dry-run`), ausfüllen, dann mit der Option zum Lesen verwenden. Beide Optionen desselben Paars
gleichzeitig sind ein Fehler. Vorlagen enthalten Namen von Konten und IBANs: Der Pfad muss von git ignoriert
sein oder außerhalb jedes Repositorys liegen, die Datei bekommt Modus 0600, und eine vorhandene Datei wird
nicht überschrieben. In Konsole und Bericht erscheinen nur Anzahlen.

| Datei | Vorlage schreiben | Ausgefüllt lesen | Inhalt |
|---|---|---|---|
| Bankzuordnung | `--write-bank-mapping <Datei>` | `--bank-mapping <Datei>` | jedes Bankkonto des Exports mit Ziel `bank_account`, `cash` (Kassa) oder `none`, bei `bank_account` Name, IBAN und Stichtag des Übergangs. Ohne diese Datei werden alte Banktransaktionen nicht übernommen |
| Kontenzuordnung | `--write-account-mapping <Datei>` | `--account-mapping <Datei>` | jede Kombination aus Buchungskonto, Steuerart, Steuersatz und Satz der Ausgabenbelege offener Jahre mit Ziel (`receipt`, `not_an_expense`, `tax_office_vat`, `private`, `income_tax`; bei einer Zeile eines Einnahmebelegs auch `expense_refund`, die Erstattung einer Ausgabe), Kategorie und Steuercode (`taxCodeKey`); Kategorie und Steuercode nur bei `receipt` |
| Rechnungszuordnung | `--write-invoice-mapping <Datei>` | `--invoice-mapping <Datei>` | jede Kombination der ausgestellten Rechnungen offener Jahre mit Kategorie und Steuercode |

Beide Vorlagen von Konten und Rechnungen enthalten einen Hilfeblock mit den Kategorien und Steuercodes, die das Land kennt.

Was ohne Zuordnung geschieht:

- Ohne Kontenzuordnung werden offene Jahre nur gezählt. Mit ihr werden Ausgabenbelege offener Jahre
  geplant und im echten Lauf nach dem abgeschlossenen Teil als gewöhnliche Belege angelegt (bereit oder in
  Prüfung); bezahlte Belege werden über ihre gespeicherte Banktransaktion gebucht, bei Zahlung aus der Kassa
  mit `receipt.book` auf dem Kassakonto.
- Ein Beleg mit einer Zeile der Kombination `not_an_expense` wird gar nicht geplant
  (`open_receipt_not_an_expense`); seine Banktransaktion bleibt offen und wird in MARIE über die Bankzuordnung
  gebucht.
- Mit der Rechnungszuordnung werden ausgestellte Rechnungen offener Jahre als ausgestellte Rechnungen mit ihrer
  Nummer und ihrem Original-PDF angelegt (MARIE rendert sie nicht neu), Zahlungen über die gespeicherte
  Banktransaktion gebucht und die Nummernreihe von MARIE hinter die höchste alte Nummer gesetzt, wenn sie das
  Format der alten hat. Stornos, stornierte Rechnungen, Anzahlungs- und Schlussrechnungen, Gutschriften,
  Rückzahlungen und Rechnungen ohne Nummer werden nicht geplant (mit Grundcode).
- Eine Zuordnung wird als Ganzes abgelehnt, wenn eine Kombination kein Ziel hat, eine Kategorie nicht zur
  Vorlage des Landes gehört oder ein Steuercode an einem verwendeten Tag nicht gilt oder einen anderen Satz
  hat als die Quelle. Der Lauf prüft die Kategorien außerdem gegen den echten Kontenplan und hält den Teil mit
  Grundcodes an, wenn eine fehlt oder archiviert ist.

## Der Ablauf von der Vorlage bis zum Lauf

1. Probelauf mit den Pflichtangaben und den Vorlagen:
   ```bash
   pnpm import:sevdesk -- --export-dir <Ordner> --until 2026-01-01 --closed-through 2025 \
     --assume-eur-if-currency-missing --dry-run \
     --write-bank-mapping <Datei> --write-account-mapping <Datei> --write-invoice-mapping <Datei>
   ```
   Erst prüft der Befehl das Siegel: Stimmen die Dateien nicht mit dem Manifest überein, liest er nichts
   (`manifest_mismatch`).
2. Die Bankzuordnung von Hand ausfüllen. Die Kontenzuordnung füllen Sie von Hand oder mit dem Dialog
   (nächster Abschnitt) aus, die Rechnungszuordnung von Hand.
3. Probelauf mit den ausgefüllten Dateien (`--bank-mapping`, `--account-mapping`, `--invoice-mapping`),
   bis der Bericht keine Ablehnung mehr nennt. Dazu `--report` und `--totals`, wenn Sie vergleichen wollen.
4. Über die Belege auf der Liste entscheiden (`--decisions` oder `--leave-out-undecided`).
5. Echter Lauf: dasselbe ohne `--dry-run`, dazu `--organization-id`, `--user-id`, `--database-url`.

Der echte Lauf ist wiederaufnehmbar: Bricht er ab, bleibt das bisher Importierte erhalten, und derselbe Aufruf
macht weiter. Schon vorhandene Datensätze werden gezählt, nicht doppelt angelegt.

Alle Kontakte des Exports werden unabhängig von Jahren und Zuordnungen geplant und im echten Lauf als
gewöhnliche Kontakte angelegt; ein Kontakt, den ein früherer Lauf anlegte, wird nie verändert. Jedes Teil
des Exports wird zu einem Artikel des Katalogs (der Lagerbestand wird nicht übernommen).

## Nur das Rechnungsarchiv schreiben

`--only-invoice-archive` schreibt für einen abgeschlossenen Import nur das Archiv der Ausgangsrechnungen
abgeschlossener Jahre ([rechnungen.md](rechnungen.md#das-archiv-rechnungen-abgeschlossener-jahre)): keine Buchung,
kein Konto, kein Kontakt, und kein Jahr ändert sich. `--until` und `--closed-through` müssen dieselben sein wie beim
Import; Zuordnungen, Entscheidungen und Steuerprofil braucht es nicht. Dazu kommen wie bei jedem echten Lauf
`--organization-id`, `--user-id` und `--database-url`. Ein zweiter Aufruf ergänzt nur, was fehlt.

## Der Dialog zum Ausfüllen der Kontenzuordnung

`--fill-account-mapping <Datei>` fragt Zeile für Zeile nach jeder noch offenen (oder ungültig entschiedenen)
Kombination einer Vorlage, die `--write-account-mapping` geschrieben hat. Der Dialog bietet nur Kategorien an,
die an beiden Daten gelten, und nur Steuercodes, die die Prüfung bestehen. Nach jeder Zeile wird die Datei
neu geschrieben (über eine temporäre Datei und eine Umbenennung), ein Abbruch verliert nichts.

Bedingungen:

- Nur mit `--dry-run`, und stdin und stdout müssen beide ein Terminal sein: Die Namen von Buchungskonten werden
  gezeigt und dürfen nicht in einem Protokoll oder einer Pipe landen. Sonst verweigert der Befehl mit Code 2.
- Die Datei muss existieren (zuerst Vorlage schreiben) und von git ignoriert sein.
- Nicht kombinierbar mit `--write-account-mapping` oder `--account-mapping`.

Pro Zeile sehen Sie Konto, Steuerart, Steuersatz, Anzahl der Positionen und den Zeitraum. Der Dialog macht
Vorschläge (die übliche Zuordnung des Standardverzeichnisses, ein Treffer über den Namen, der einzige
passende Steuercode, die Entscheidung einer anderen Zeile desselben Kontos); sie sind keine Aussage, dass
etwas richtig ist. Antworten:

| Eingabe | Wirkung |
|---|---|
| Nummer, Schlüssel oder Teil eines Schlüssels oder Namens | Kategorie beziehungsweise Steuercode wählen |
| Eingabetaste | den Vorschlag in `[...]` annehmen |
| `n` | kein Aufwand: kein Beleg wird angelegt |
| `t` | Umsatzsteuer ans oder vom Finanzamt: kein Beleg, die Zahlung wird als Finanzamtszahlung gebucht |
| `p` | Privatentnahme oder -einlage: kein Beleg, die Zahlung wird als privat gebucht |
| `i` | Einkommensteuer oder deren Erstattung: kein Beleg, Zahlung als Finanzamtszahlung (Einkommensteuer) |
| `s` | diese Zeile überspringen |
| `b` | zurück zur vorigen Zeile |
| `q` | speichern und beenden |
| `?` | Hilfe |

Ein Vorschlag, den Sie unverändert annehmen, behält seine Herkunft und gilt als bestätigt; jede andere
Antwort ist Ihre eigene. Der Dialog kennt keine Fahrzeuge (siehe Grenzen).

## Rückgabewerte

| Code | Bedeutung |
|---|---|
| 0 | fertig, nichts abgelehnt (beim Dialog: alle Zeilen entschieden und gültig) |
| 1 | fehlgeschlagen oder verweigert (zum Beispiel Manifest passt nicht, Zuordnung abgelehnt, wesentliche Teile des Exports fehlen, Steuerprofil fehlt, Probelauf mit Lücken im Steuerprofil) |
| 2 | falscher Aufruf (fehlende oder unzulässige Option, Pfad nicht von git ignoriert, Vorlage existiert schon, kein Terminal) |
| 3 | fertig, aber einzelne Datensätze wurden abgelehnt oder Jahre blieben offen (beim Dialog: Zeilen übrig) |

## Das Steuerprofil muss vorher stimmen

Vor dem ersten Schreiben prüft der echte Lauf, ob für jedes Jahr, in das er Zahlungen bucht, ein Steuerprofil
den ganzen Zeitraum abdeckt; sonst bricht er mit `import_tax_profile_missing` ab und schreibt nichts. Der
Probelauf zeigt das nur, wenn Sie ihm Datenbank, Organisation und Person mitgeben. Legen Sie das Steuerprofil
vorher an (siehe [einstellungen.md](einstellungen.md)).

## Für Agenten

Die Kommandozeile selbst ist kein Befehl. Die Schritte der Web-App stehen Agenten als `import_draft.*`
zur Verfügung; siehe [agenten.md](agenten.md), [import-sevdesk.md](import-sevdesk.md) und
[befehle/import_draft.md](befehle/import_draft.md). Die Befehle `import.*` sind die Bausteine, die der Lauf
benutzt ([befehle/import.md](befehle/import.md)).

## Grenzen

- Der Dialog macht keine Fahrzeugvorschläge; ein 0-%-Satz wird immer zum Satz des Steuercodes (20 %)
  umgedeutet.
- Eine Zeile `private` oder `income_tax` wird nur über Konten der eingebauten Arten oder bestätigte
  Zuordnungszeilen erkannt, nicht über den Namen.
- Das Holen eines Exports in der Web-App wurde nie gegen den echten Dienst ausgeführt.
- Ein Dry-Run mit Datenbank liefert die Prüfung des Steuerprofils; ohne Datenbank nicht.
- Eine Kombination, die nur von Kostenvoranschlägen benutzt wird (EU, 0 %), braucht ein Ziel in der
  Rechnungszuordnung; eine früher ausgefüllte Datei muss dann neu geschrieben werden.
- Nicht alle Teile wurden mit dem echten Export ausprobiert (siehe die Liste in [import-sevdesk.md](import-sevdesk.md)).

## Siehe auch

- [import-sevdesk.md](import-sevdesk.md), [eroeffnung.md](eroeffnung.md), [betrieb.md](betrieb.md)
- [../adr/0022-open-years-from-another-system.md](../adr/0022-open-years-from-another-system.md),
  [../adr/0024-import-in-the-web-app.md](../adr/0024-import-in-the-web-app.md),
  [../spikes/0017-import-sevdesk-notes.md](../spikes/0017-import-sevdesk-notes.md)
