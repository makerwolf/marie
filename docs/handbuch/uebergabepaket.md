# Übergabepaket

Das Übergabepaket sind die Bücher eines Zeitraums als Dateien, die kein Programm von MARIE brauchen:
Listen als Tabellen (CSV) und jedes Dokument mit einer Liste, die sagt, zu welcher Buchung es gehört. Sie
können es sich selbst herunterladen, etwa als eigene Kopie, oder es der Steuerberatung geben. Das Paket wird
erst beim Herunterladen erstellt und nirgends aufbewahrt. Wer es herunterlädt, steht im Prüfprotokoll;
jede Dokumentdatei darin steht im Zugriffsprotokoll (Art "exportiert", siehe
[einstellungen.md](einstellungen.md)).

Die Seite und das Herunterladen setzen das Recht `handover:export` voraus. Es haben die Inhaberin, Mitglieder
und beide Zugänge der Steuerberatung ([personen.md](personen.md)); Agenten haben es nie. Die Befehle stehen
unter [befehle/handover.md](befehle/handover.md).

## Wo Sie es finden

- **Einstellungen**, Gruppe **Daten**, Zeile **Übergabepaket**.
- Die Steuerberatung findet auf der **Übersicht** die Zeile "Übergabepaket für einen Zeitraum herunterladen".
  Einen Punkt in der Hauptnavigation gibt es nicht.

## So gehen Sie vor

1. Wählen Sie den **Zeitraum**: eines der letzten fünf Kalenderjahre (vorgewählt ist das letzte vollständige
   Jahr) oder **Anderer Zeitraum** mit zwei Datumsfeldern. Beide Tage gehören zum Zeitraum. Ein Paket umfasst
   höchstens zehn Kalenderjahre.
2. **Vorschau anzeigen**: Sie sehen in Worten, was im Paket wäre (so viele Buchungen, Belege, Rechnungen,
   Dokumente mit ihrer Gesamtgröße in MB), und die Hinweise.
3. **Übergabepaket herunterladen**: Ihr Browser lädt eine ZIP-Datei herunter, benannt nach dem Zeitraum
   (`uebergabepaket_2026-01-01_2026-12-31.zip`). Der Knopf erscheint erst, wenn die Vorschau für genau diesen
   Zeitraum da ist. Ändern Sie den Zeitraum, zeigen Sie die Vorschau neu an.

Eine Ablehnung sehen Sie schon bei der Vorschau, in Worten: ein Zeitraum über zehn Jahre, ein Anfang nach dem
Ende, oder eine gespeicherte Datei, die auf dem Server fehlt. Bricht erst der Download selbst ab (etwa weil die
Verbindung reißt), erhalten Sie eine unvollständige Datei, die sich nicht öffnen lässt; laden Sie dann noch
einmal herunter.

## Was im Paket ist

Die Tabellen sind CSV-Dateien (UTF-8, Strichpunkt als Trennzeichen, Dezimalkomma, Datum als JJJJ-MM-TT, Beträge
in der Basiswährung). Soll und Haben stehen in getrennten Spalten.

| Datei | Inhalt |
|---|---|
| `LIESMICH.txt` | Was das Paket ist, Zeitraum, Zahl der Zeilen je Tabelle und die Regeln unten |
| `inhalt.csv` | Jede Datei des Pakets mit Größe und SHA-256-Prüfsumme |
| `journal.csv` | Eine Zeile je Buchungszeile: Nummer, Datum, Konto, Soll, Haben, Steuer, Herkunft, Storno-Bezüge, wer gebucht hat, Pfade der Dokumente |
| `konten.csv` | Kontenplan |
| `salden.csv` | Salden je Konto: Beginn, Bewegung, Ende des Zeitraums |
| `belege.csv` | Belege des Zeitraums mit Beträgen, Status, Buchungsnummern und Pfaden der Dateien |
| `rechnungen.csv` | Ausgestellte Rechnungen (auch Stornos und Gutschriften) mit Zahlungen, Buchungsnummern und Pfaden |
| `offene-posten.csv` | Belege und Rechnungen, die am Ende des Zeitraums nicht vollständig bezahlt waren |
| `umsatzsteuer.csv` | Gespeicherte Umsatzsteuer-Meldungen, die den Zeitraum berühren, mit allen Zeilen |
| `anlagen.csv` und je ein PDF | Das Anlageverzeichnis jedes Kalenderjahres, das der Zeitraum berührt |
| `privat.csv` | Privatentnahmen, Privateinlagen, Einkommensteuer und privat bezahlte Belege |
| `rueckfragen.csv` | Gesendete Beiträge der Rückfragen zu Dingen des Pakets und allgemeine Rückfragen des Zeitraums |
| `dokumente.csv` | Jede Dokumentdatei mit Pfad, Art, Nummer der Sache und Buchungsnummern |
| `dokumente/belege`, `dokumente/rechnungen`, `dokumente/bank` | Die gespeicherten Dateien, benannt als `<Nummer oder Datum>_<ursprünglicher Name>` |

Die genaue Liste mit je einem Satz zeigt die Seite unter **Was im Paket ist**; sie kommt aus demselben Text wie
die `LIESMICH.txt`. Der Name der Dateien richtet sich nach der Sprache der Organisation (bei Englisch
`README.txt`, `documents/receipts` und so weiter).

## Was zum Zeitraum gehört

- **Buchungen:** gebuchte Buchungen mit Buchungsdatum im Zeitraum, Stornobuchungen eingeschlossen und
  gekennzeichnet. Entwürfe sind nicht dabei.
- **Belege und Rechnungen:** jene mit einer Buchung im Zeitraum und jene, deren Beleg- oder Rechnungsdatum im
  Zeitraum liegt, auch unbezahlt. Keine Angebote, keine Entwürfe, keine abgelehnten Belege, keine Duplikate.
- **Dokumente:** jede gespeicherte Datei dieser Belege und Rechnungen; bei ausgestellten Rechnungen die PDF-Datei
  und die E-Rechnung (XML) in jeder ausgestellten Fassung; dazu die Kontoauszugsdateien mit einem Umsatz im
  Zeitraum, jeweils ganz (sie können auch Tage außerhalb des Zeitraums enthalten).
- **Offene Posten:** nach den Zahlungen bis zum letzten Tag des Zeitraums gerechnet.
- **Umsatzsteuer:** nicht verworfene Meldungen, deren Zeitraum den Zeitraum des Pakets berührt.
- **Rückfragen:** gesendete Beiträge, keine Entwürfe.
- In Spalten wie "Buchungsnummern" stehen alle gebuchten Buchungen der Sache, auch solche außerhalb des Zeitraums.

## Was die Hinweise bedeuten

Unter der Vorschau stehen Hinweise mit Zahl und, wo es eine Seite gibt, einem Link dorthin:

- Belege des Zeitraums, die noch auf Prüfung warten oder bereit, aber nicht gebucht sind.
- Buchungen im Zeitraum, die noch Entwürfe sind (sie stehen nicht im Paket).
- Umsatzsteuer-Zeiträume ohne abgegebene Meldung.
- Rückfragen zu Dingen des Zeitraums, die noch nicht erledigt sind.
- Anlagen, deren Abschreibung eines Jahres noch nicht gebucht ist.
- Jahre, für die MARIE kein Anlageverzeichnis erstellen kann, weil die Regeln des Landes sie nicht abdecken
  (dieser Hinweis hat keinen Link).

Die Hinweise halten den Download nicht auf. Sie zeigen nur, was im Zeitraum noch nicht fertig ist.

## Was es nicht gibt

- Keine Listen als PDF, außer dem Anlageverzeichnis.
- Keine Buchungen im Format des Programms der Steuerberatung. Dafür gibt es eine eigene Seite, siehe
  [buchungsdatei.md](buchungsdatei.md).
- Kein gespeichertes und kein zeitgesteuertes Paket: Es entsteht nur beim Herunterladen.
- Keine Gewähr für Vollständigkeit oder Rechtsfolgen: Das Paket gibt wieder, was in MARIE steht. Ob es für einen
  bestimmten Zweck genügt, entscheidet nicht MARIE. Es ist nicht von einer Steuerberatung geprüft.
- Das Paket enthält vertrauliche und personenbezogene Daten; geben Sie es nur weiter, wo es hingehört.

Siehe auch: [buchungsdatei.md](buchungsdatei.md), [personen.md](personen.md), [rueckfragen.md](rueckfragen.md), [sicherung.md](sicherung.md)
(ein Backup ist etwas anderes: es dient der Wiederherstellung von MARIE selbst).
