# Journal

Das Journal ist die Liste aller Buchungen. Jede Buchung hat Datum, Beschreibung und Zeilen auf Konten (Soll und
Haben), bei Umsatzsteuer mit Steuerangabe. Eine Buchung ist zuerst ein Entwurf; erst wenn sie gebucht wird, bekommt
sie eine lückenlose Nummer und kann nie wieder geändert werden. Fehler korrigiert man durch eine Stornobuchung,
nicht durch Ändern.

Wichtig vorweg: Das Journal der Weboberfläche ist eine Leseansicht. Buchungen entstehen auf den Seiten
**Belege**, **Rechnungen** und **Bank**; manuelles Erfassen, Stornieren, Konten und Kategorien verwalten, Jahr
abschließen und die Prüfung der Protokollkette haben keinen Bildschirm (siehe unten, was nur über Agenten geht).

## Wo Sie es finden

- Navigation: **Journal**; Tastatur: `g`, dann `j`. Adressen: `/journal` und `/journal/<id>`.
- Von anderen Seiten führen Links hierher: **Im Journal öffnen** (Bank), **Buchung öffnen** (Bewegung),
  **Buchung ansehen**, in der Umsatzsteuer die Buchungen hinter einer Kennzahl, auf der Seite **Privat** der
  Buchungstext.

## Die Liste

Die Buchungen stehen nach Buchungsdatum geordnet, die späteste zuerst, je 25 mit **Weitere laden**. Spalten:
**Datum**, **Nr.**, **Beschreibung**, **Status**, **Betrag**; bei einem Beleg steht ein Link **Beleg ansehen**.

| Status | Bedeutung |
|---|---|
| **Entwurf** | Noch keine Nummer. Zählt in keinem Bericht und kann verworfen werden. |
| **Gebucht** | Festgeschrieben, mit Nummer. Unveränderlich. |
| **Storno** | Eine Gegenbuchung, die eine gebuchte Buchung spiegelt. |

Der Filter **Anzeigen** hat **Alle**, **Gebucht** und **Entwurf**. Ohne Buchungen erklärt die Seite die Wege, auf
denen Buchungen entstehen: einen Beleg buchen, die Freigabe eines Agenten, den Import früherer Jahre.

## Eine Buchung ansehen

Die Seite einer Buchung heißt **Buchung n** (oder **Entwurf**) und zeigt:

- **Datum**, **Status** und **Herkunft**: **Manuell erfasst**, **Zuordnung**, **Beleg**, **Dokument**,
  **Anlagevermögen**, **Eröffnungsbuchung** oder **Import**. Bei einem Beleg führt **Beleg öffnen** zu ihm, bei
  einer Rechnung **Rechnung ansehen**.
- **Gebucht am** und bei einem Storno den Link **Ursprüngliche Buchung ansehen**.
- Die **Buchungszeilen** mit **Konto** (der Name, der Schlüssel als Tooltip), **Soll**, **Haben**, **Steuer**
  (**Bemessung**, **Steuer**, **Steuerpunkt**) und einer Summe je Währung. Bei einem Betrag in fremder Währung
  steht der Betrag des Belegs daneben (siehe [fremdwaehrung.md](fremdwaehrung.md)).
- **Technische Angaben (für den Support)**: Schlüssel der Buchung und der Zeilen.

Ist die Buchung durch einen eingereichten Umsatzsteuer-Zeitraum gesperrt, steht darüber ein Hinweis
(**Gesperrt durch eine eingereichte Umsatzsteuervoranmeldung**, bei einem in einem anderen System eingereichten
Zeitraum **Gesperrt: in einem anderen System eingereicht**) mit dem Link **Zum Zeitraum …**. Eine gebuchte Buchung
mit Umsatzsteuer in diesem Zeitraum lässt sich dann nicht stornieren, und ein Entwurf nicht festschreiben, bis Sie
unter **Umsatzsteuer** eine Korrektur beginnen ([umsatzsteuer.md](umsatzsteuer.md)).

## Entwurf buchen oder verwerfen

Der Entwurf wird dort gebucht oder verworfen, wo er entstanden ist:

- Bank: unter **Verknüpfte Buchungen** die Schaltflächen **Buchen** und **Verwerfen** ([bank.md](bank.md)).
- Belege: im Dialog zum Buchen eines Belegs ([belege.md](belege.md)).
- Rechnungen: bei einer ausgestellten Rechnung für die Zahlung ([rechnungen.md](rechnungen.md)).

Buchen braucht das Recht `ledger:post`, Verwerfen `ledger:write`. Ein Agent legt Entwürfe an; sein Antrag zum
Festschreiben (`journal.post`) oder Stornieren (`journal.reverse`) erscheint auf der Seite **Freigaben**, wo eine
Person ihn prüft ([agenten.md](agenten.md)).

## Fehler korrigieren: Storno statt Ändern

Eine gebuchte Buchung kann nicht geändert oder gelöscht werden. Stattdessen wird sie storniert: MARIE bucht eine
Gegenbuchung, die alle Beträge spiegelt, mit Verweis auf das Original. Die ursprüngliche Buchung bleibt
stehen. Eine Buchung lässt sich nur einmal stornieren. Die Gegenbuchung hat dasselbe Datum wie das Original,
sofern nichts anderes angegeben wird, und gehört zur Umsatzsteuer-Periode des Originals (ein eingereichter
Zeitraum muss vorher korrigiert werden). Gutschrift, Skonto und Rückzahlung sind keine Stornos, sondern eigene
Buchungen mit negativen Beträgen, die in den Zeitraum der Änderung fallen (siehe
[ADR-0021](../adr/0021-tax-period-of-corrections.md)).

Wichtig: Das Stornieren hat in der Weboberfläche keinen Knopf (auch wenn die Bankseite in einem Hinweis vom
„Stornieren im Journal“ spricht). Es geht nur über einen Agenten (`journal.reverse`, wartet auf Freigabe). Das Lösen einer
Verknüpfung auf der Bankseite storniert nichts. Wie eine Rechnung storniert wird, steht auf
[rechnungen.md](rechnungen.md).

## Konten und Kategorien

Die Konten (der Kontenplan) bilden die Kategorien, die Sie bei Belegen wählen. Einen Kontenplan für Österreich
installiert der geführte Start zusammen mit den Steuerangaben (`chart.install_country_template`); er enthält die
Konten mit Standard-Steuercode und die Kategorien des Landes. Konten werden nie gelöscht, nur stillgelegt. Das
Konto für Säumniszuschläge und Stundungszinsen zur Umsatzsteuer lässt sich nicht stilllegen. Es gibt in der
Weboberfläche keine Seite zum Anlegen, Umbenennen oder Stilllegen von Konten; das geht über Agenten
(`account.create`, `account.set_active`). Ein bestehender Kontenplan bekommt neue Vorgaben nur, wenn
`chart.install_country_template` erneut läuft; nichts startet das von selbst.

## Jahr abschließen und Protokoll prüfen

Zwei Funktionen haben keinen Bildschirm:

- **Geschäftsjahr abschließen** (`fiscal_year.close`): Danach kann nichts mehr in das Jahr gebucht werden, und es
  öffnet sich nie wieder. Ein Jahr kann als aus einem anderen System übernommen markiert werden; MARIE zeigt es
  dann und rechnet dafür keine Meldungen. Abgelehnt wird der Abschluss, solange für das Jahr geplante
  Abschreibungen nicht gebucht sind (`depreciation_missing`, siehe [anlagen.md](anlagen.md)). Das Recht dafür ist
  `ledger:post`, die Aktion ist nicht rückgängig zu machen und braucht bei einem Agenten eine Person.
- **Protokoll prüfen** (`audit.verify`): läuft die Kette der Protokolleinträge der Organisation entlang und meldet,
  ob sie unversehrt ist, wie viele Ereignisse sie hat und wo sie erstmals bricht.

## Für Agenten

Siehe [befehle/journal.md](befehle/journal.md), [befehle/booking.md](befehle/booking.md),
[befehle/account.md](befehle/account.md), [befehle/chart.md](befehle/chart.md),
[befehle/fiscal_year.md](befehle/fiscal_year.md) und [befehle/audit.md](befehle/audit.md).

- `journal.list`, `journal.get`: Buchungen lesen (Liste ohne Zeilen, mit Betrag und Herkunft).
- `journal.draft.create`: eine manuelle Buchung als Entwurf anlegen (Zeilen mit Vorzeichen, Soll positiv, Summe
  null je Währung, mindestens zwei).
- `journal.draft.discard`: einen Entwurf löschen.
- `journal.post`: einen Entwurf festschreiben (lückenlose Nummer, danach unveränderlich).
- `journal.reverse`: eine gebuchte Buchung durch eine Gegenbuchung stornieren.
- `booking.record_expense`, `booking.record_income`: eine bezahlte Ausgabe oder erhaltene Einnahme als Entwurf mit
  Kategorie, Vorsteuer oder Umsatzsteuer und Zahlung auf Bank, Kassa oder Privat erfassen.
- `account.list`, `account.create`, `account.set_active`: Konten lesen, anlegen, stilllegen oder wieder
  aktivieren.
- `chart.install_template`, `chart.install_country_template`: Kontenplan installieren (läuft mehrfach ohne
  Doppelte).
- `fiscal_year.list`, `fiscal_year.close`: Jahre lesen, ein Jahr abschließen.
- `audit.verify`: die Protokollkette prüfen.

## Grenzen

- Das Journal ist nur lesbar: kein manuelles Erfassen, kein Stornieren, kein Kontenplan, kein Jahresabschluss und
  keine Protokollprüfung in der Weboberfläche. `journal.draft.create` und `booking.record_*` sind nur für
  Agenten.
- Die Liste zeigt keine Suche, nur den Filter nach Status.
- Eine Neuinstallation der Kategorienvorgaben in einem bestehenden Kontenplan läuft nicht von selbst.

## Siehe auch

- [umsatzsteuer.md](umsatzsteuer.md), [bank.md](bank.md), [belege.md](belege.md), [rechnungen.md](rechnungen.md),
  [anlagen.md](anlagen.md), [eroeffnung.md](eroeffnung.md), [privat.md](privat.md).
- [ADR-0009](../adr/0009-ledger-ready-entry-model.md), [ADR-0021](../adr/0021-tax-period-of-corrections.md),
  [Notizen zur Meldung 0015](../spikes/0015-filings-notes.md) (Sperre der Periode).
