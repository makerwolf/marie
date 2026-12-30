# Buchungen für die Steuerberatung (RZL)

MARIE schreibt die Buchungen eines Zeitraums als Datei, die RZL FIBU und RZL EA-Rechnung einlesen können: mit
den Kontonummern der Kanzlei, den Steuerschlüsseln von RZL und den Belegen dazu. Weil jede Kanzlei ihren
eigenen Kontenplan hat, lädt die Steuerberatung ihn selbst hoch und ordnet die Konten von MARIE zu. In MARIE
wird dabei nichts gebucht und nichts geändert.

> **Noch nicht erprobt.** Das Format folgt der Beschreibung des Herstellers ("RZL FIBU Import Schnittstelle",
> Stand November 2026). Bisher hat kein RZL eine Datei aus MARIE eingelesen, und keine Steuerberatung hat die
> Zuordnung der Steuerschlüssel geprüft. Machen Sie beim ersten Mal unbedingt einen Probelauf mit einem
> kurzen Zeitraum.

Hochladen und zuordnen dürfen die Inhaberin, Mitglieder und beide Zugänge der Steuerberatung, auch der nur
lesende (Recht `booking_file:write`). Ansehen und herunterladen setzt `handover:export` voraus, wie beim
[Übergabepaket](uebergabepaket.md). Agenten haben beide Rechte nie. Die Befehle stehen unter
[befehle/booking_file.md](befehle/booking_file.md).

## Wo Sie es finden

- Die Steuerberatung findet auf der **Übersicht** den Link "Buchungen für RZL herunterladen, Kontenplan
  hochladen und zuordnen".
- Alle anderen: **Einstellungen**, Gruppe **Daten**, Zeile **Buchungen für die Steuerberatung**.

## 1. Kontenplan der Kanzlei

**Datei auswählen**: Excel (.xlsx) oder CSV mit einer Spalte für die Kontonummer und einer für die
Bezeichnung. Andere Spalten stören nicht. Oder **die Liste als Text einfügen**, ein Konto je Zeile; das geht
auch mit einer Liste, die Sie aus einem PDF kopieren. Ein PDF selbst und das alte Excel-Format (.xls) liest
MARIE nicht.

MARIE zeigt, wie viele Konten es gefunden hat, und die ersten davon. Stimmen die Spalten nicht, wählen Sie
andere. Erst **Kontenplan übernehmen** speichert ihn. Behalten werden nur Nummern und Bezeichnungen, nicht die
Datei.

Ein neuer Kontenplan ersetzt den bisherigen. Die Zuordnungen bleiben. Gibt es eine Nummer nicht mehr, steht das
beim Konto, und es gilt wieder als offen.

## 2. Konten zuordnen

Die Liste zeigt jedes Konto, auf dem in MARIE gebucht wurde. Wählen Sie rechts die Nummer der Kanzlei; suchen
können Sie nach Nummer und Bezeichnung. Jede Auswahl wird sofort gespeichert.

- **Vorschläge** macht MARIE, wenn die Bezeichnungen einander ähnlich sind. Sie gelten erst, wenn Sie sie
  übernehmen, einzeln oder alle auf einmal.
- **Eigene Nummer je Steuerfall**: Hat die Kanzlei zum Beispiel für Erlöse mit 20 % und mit 10 % verschiedene
  Konten, geben Sie sie hier an. Diese Nummer geht der allgemeinen Nummer des Kontos vor.
- **Umsatzsteuer und Vorsteuer** brauchen nur für Zahlungen ans Finanzamt und von dort eine Nummer. Die Steuer
  der einzelnen Buchungen verbucht RZL selbst.

Die Steuerschlüssel ordnen Sie nicht zu. RZL gibt sie vor, MARIE setzt sie.

## 3. Buchungen herunterladen

1. Wählen Sie den Zeitraum: einen Monat (vorgewählt ist der letzte), ein Jahr oder zwei eigene Tage.
2. Lassen Sie **Nur Buchungen, die in keiner früheren Datei waren** angehakt, damit nichts doppelt in RZL
   landet. Eine Buchung, die nachträglich in einen alten Zeitraum kam, ist dann trotzdem dabei, wenn Sie ihn
   noch einmal wählen. Ohne den Haken kommt der ganze Zeitraum noch einmal.
3. Rechnet die Kanzlei die Abschreibungen selbst, nehmen Sie den Haken bei **Auch Abschreibungen und Abgänge
   aus dem Anlageverzeichnis** weg.
4. **Vorschau anzeigen** sagt, was in der Datei wäre und was nicht. Fehlt noch eine Kontonummer, nennt sie das
   Konto; bis dahin gibt es keinen Download.
5. **ZIP mit Buchungen und Belegen herunterladen**. Der Download steht im Prüfprotokoll, jede Datei darin im
   Zugriffsprotokoll.

| Im ZIP | Inhalt |
|---|---|
| `buchungen.csv` | Die Buchungen im Format "Buchungen (Euro-Version)" |
| `Belege` | Die Dateien der Belege und Rechnungen, benannt nach der Buchungsnummer |
| `pruefen.csv` | Buchungen, die **nicht** in der Datei sind, mit Grund und Dateien, und Hinweise zu anderen |
| `LIESMICH.txt` | Kurze Anleitung zum Import |

## Import in RZL

1. Das ZIP ganz entpacken. `buchungen.csv` und der Ordner `Belege` müssen nebeneinander liegen.
2. Die Buchhaltung des Klienten sichern. Bricht ein Import mit einem Fehler ab, wird diese Sicherung gebraucht.
3. Beim Datenimport "Buchungen" die Datei wählen und zuerst den **Probelauf** machen.
4. Dann importieren, mit der Option "Buchungsdatei nach Übernahme löschen". RZL erkennt selbst nicht, ob eine
   Datei schon eingelesen wurde.

Die Belege hängen nur an den Buchungen, wenn die Kanzlei das RZL-Modul Belegverarbeitung hat. Ohne das Modul
kommen die Buchungen ohne Belege an.

## Was nicht in die Datei kommt

Diese Buchungen stehen in der Vorschau und in `pruefen.csv` und müssen von Hand gebucht werden:

- Eröffnungsbuchungen, weil die Kanzlei eigene Eröffnungssalden hat.
- Geschuldete Umsatzsteuer (Reverse Charge, innergemeinschaftlicher Erwerb), wenn sie vor der Zahlung gebucht
  wurde oder kein Vorsteuerabzug zusteht. Die Beschreibung von RZL zeigt dafür kein Beispiel. Wurde nicht abziehbare
  Steuer vor der Zahlung gebucht, bewegt die Zahlung auch das Konto **Geschuldete Umsatzsteuer unbezahlter Einkäufe**;
  es braucht dafür eine Nummer der Kanzlei.
- Leistungen und Lieferungen an Unternehmen in der EU, wenn beim Kontakt die UID-Nummer fehlt. Tragen Sie sie
  nach und laden Sie neu.
- Buchungen, bei denen beide Seiten derselben Nummer zugeordnet sind.

Ein **Hinweis** steht bei Buchungen, die in der Datei sind, aber einen Blick brauchen: Die Steuer gehört in
einen anderen Monat als das Buchungsdatum (RZL nimmt den Monat des Datums), es gibt mehr als eine Datei zum
Beleg, oder es gibt keine.

## Was es nicht gibt

- Keine anderen Programme als RZL. BMD ist geplant.
- Keine Personenkonten und keine offenen Posten: MARIE übergibt Zahlungen, wie sie gebucht sind.
- Nur eine Nummer für alle Anlagen, weil MARIE sie auf einem Konto führt.
- Kein Rückweg: Was die Kanzlei in RZL ändert, kommt nicht nach MARIE.

Siehe auch: [uebergabepaket.md](uebergabepaket.md), [personen.md](personen.md),
[umsatzsteuer.md](umsatzsteuer.md).
