# Jahresabschluss: Bericht E 1a und Jahr abschließen

Der **Jahresabschluss** hat zwei Teile: den **Bericht E 1a** (die Zahlen zum Eintippen) und **Jahr abschließen**
(das Jahr sperren, nachdem alles gebucht ist, siehe unten). Der Bericht zeigt die Zahlen des Jahres so, wie Sie sie in FinanzOnline in die
Einnahmen-Ausgaben-Rechnung (Formular E 1a) eintippen: Kennzahl für Kennzahl, mit dem Vorjahr daneben, und
bei jeder Zahl der Weg hinunter bis zur Buchung. **MARIE übermittelt nichts an das Finanzamt.** Die Seite liest
nur; gebucht wird anderswo (Belege, Bank, Rechnungen, Import). Nichts hier wurde von einer Steuerberatung geprüft.

## Wo Sie es finden

- Navigation: **Jahresabschluss** (Gruppe der Aufzeichnungen, sichtbar mit dem Recht `ledger:read`);
  Tastatur: `g`, dann `y`. Adresse: `/year-end?year=…`.
- Ohne Angabe öffnet die Seite das **Vorjahr** bis zum 30. Juni (dann wird die Erklärung für das Vorjahr gemacht),
  danach das laufende Jahr. Oben wählen Sie das **Jahr** mit den Pfeilen (**Vorheriges Jahr**, **Nächstes Jahr**)
  oder der Liste.
- Auf der [Übersicht](uebersicht.md) führt **E 1a-Bericht <Jahr>** im Abschnitt **Jahr bisher** hierher.
- Unter der Überschrift steht eine kleine Leiste mit den Einträgen **Bericht E 1a** und **Jahr abschließen**. Beim
  Wechsel zwischen beiden bleibt das gewählte Jahr. Ist das Jahr abgeschlossen, steht neben dem Jahr die Marke
  **abgeschlossen**.

## Was die Seite zeigt

Es zählen gebuchte Buchungen nach dem Datum der Buchung, bei der Einnahmen-Ausgaben-Rechnung der Tag der
Zahlung. Die Beträge stehen in der Grundwährung.

**Hinweise** stehen ganz oben:

- **Nur zum Eintippen:** MARIE übermittelt nichts.
- **Formular noch nicht veröffentlicht:** Für 2026 und 2027 hat MARIE die Kennzahlen von 2025 angenommen. Vergleichen
  Sie sie mit dem Formular, sobald es erscheint.
- **Kein Formular für das Jahr:** Dann gibt es keine Kennzahlen; alle Konten stehen unter **In keiner Kennzahl**
  und nur das Ergebnis wird gezeigt.
- **Geplante Abschreibung nicht gebucht:** Sie steckt nicht in den Zahlen; ein Link führt ins
  Anlageverzeichnis des Jahres ([anlagen.md](anlagen.md)).
- **Bruttomethode:** Rechnen Sie mit Umsatzsteuer in Einnahmen und Ausgaben, stehen die Beträge ohne Umsatzsteuer
  (Nettodarstellung). Die Umsatzsteuer erscheint in eigenen Kennzahlen: vereinnahmte Umsatzsteuer (9093),
  bezahlte Vorsteuer (9233), Zahlung an das Finanzamt (9230) und Gutschrift vom Finanzamt (9090); sie stehen
  aufgeklappt unter ihrer Kennzahl.
- **Nicht abzugsfähige Vorsteuer:** Vorsteuer aus Ausgaben, die Sie nicht abziehen dürfen, steht bei der Bruttomethode in der Kennzahl der bezahlten Umsatzsteuer (9233) und nicht in der Kennzahl der Ausgabe; dort steht nur der Nettobetrag. Die Summen ändern sich dadurch nicht. Aufgeklappt zeigt 9233 diese Beträge als „nicht abgezogene Vorsteuer aus Ausgaben“ unter dem Konto der Ausgabe. Quelle: E 2, Anm. 24; nicht von einer Steuerberatung geprüft. Bei der Nettomethode bleibt die Steuer Teil der Ausgabe.
- **Umsatzsteuer, die Sie selbst schulden** (Reverse Charge, innergemeinschaftlicher Erwerb) und nicht abziehen dürfen: Bei der Bruttomethode zählt sie erst mit der Zahlung an das Finanzamt (9230) und steht weder in 9093 noch in 9233 oder in der Kennzahl der Ausgabe. Bei der Nettomethode ist sie Teil der Ausgabe, sobald der Einkauf bezahlt ist. Nicht von einer Steuerberatung geprüft.
- **Privatanteil einer Belegzeile:** Die Zeile enthält nur den betrieblichen Teil; der private Teil steht auf der Seite **Privat** und in keiner Kennzahl ([belege.md](belege.md), [privat.md](privat.md)).
- **Aufwand ohne Korrekturzeile** und **Konten ohne Kennzahl**: siehe unten.

**Abschnitte:** **Einnahmen**, **Ausgaben**, **Ergebnis**, **Korrekturen**, **Ergebnis nach Korrekturen**. Jede
Zeile hat **Kennzahl**, **Bezeichnung**, **Betrag**, **Vorjahr** und **Unterschied**; unter jedem Abschnitt steht
die Summe. Zeilen ohne Betrag in beiden Jahren sind blass dargestellt; 9040 und 9050 stehen immer da, weil das
Formular sie verlangt (**Pflichtfeld: 0, wenn nichts anfällt**). Auf einem Telefon rücken Vorjahr und Unterschied
unter den Betrag.

**Korrekturen** (9280): Bewirtung ist nur zur Hälfte abzugsfähig. Die ganze Rechnung steht in der Kennzahl 9200
(Werbe- und Repräsentationsaufwand), der **nicht abzugsfähige Anteil** in der Korrekturzeile 9280; das **Ergebnis
nach Korrekturen** rechnet ihn heraus. Hat ein Formular keine Korrekturzeile für einen solchen Aufwand, sagt ein
Hinweis, dass der Teil nicht herausgerechnet ist.

## Von der Kennzahl zur Buchung

Jede Zeile mit Konten hat einen Knopf mit ihrem Namen (**aufgeklappt** oder **zugeklappt**, mit der Tastatur
bedienbar). Er zeigt die Konten und Teile hinter der Zahl, jeweils mit Betrag, Vorjahr und Unterschied. Ein Konto
lässt sich weiter aufklappen und zeigt seine **Buchungszeilen** mit Datum, Text und Betrag. Daneben steht, woher die
Zeile kommt: **Beleg öffnen**, **Rechnung öffnen** oder sonst **Buchung öffnen** (das Journal). Die Zeilen kommen
50 auf einmal; **Weitere laden** holt die nächsten. Beim **nicht abzugsfähigen Anteil** werden die ganzen Zeilen
des Kontos gezeigt, der Anteil ist nur ein Teil davon.

## In keiner Kennzahl

Konten, die Sie selbst angelegt haben, und Konten, die aus einem abgeschlossenen Jahr übernommen wurden, gehören zu
keiner Kategorie der Liste und damit zu keiner Kennzahl. Ihre Beträge zählen im Gewinn, stehen aber in keiner Zeile.
Der Block **In keiner Kennzahl** zeigt jedes dieser Konten mit Art (Einnahme oder Ausgabe), den Marken
**übernommen** und **archiviert**, dem Betrag und dem Vorjahr; auch hier lassen sich die Buchungen aufklappen.

Mit dem Recht, Buchungen zu erfassen, wählen Sie unter **Zählt als** die Kategorie und bestätigen mit **Zuordnen**.
Angeboten werden die Kategorien derselben Art; die übliche Wahl (**Sonstige Betriebseinnahmen** oder **Sonstige
Betriebsausgaben**) steht oben. Das Konto rückt dann in die Kennzahl dieser Kategorie. In der aufgeklappten Zeile
steht beim Konto **Zählt als …** mit dem Knopf **Zuordnung zurücknehmen**. Eine getroffene Wahl ändern oder nehmen Sie
auch unter **Einstellungen, Kategorien** zurück ([einstellungen.md](einstellungen.md)); dort steht jede eigene Kategorie,
nicht nur die mit einem Betrag im Jahr.

## Grundfreibetrag: ein Vorschlag

Unter dem Ergebnis nach Korrekturen steht **Vorschlag: Grundfreibetrag** mit dem Betrag, den das Formular
vorsieht (15 % des Gewinns, höchstens 4.950 Euro, Kennzahl 9221). Der Betrag steht einmal pro Person und Jahr zu;
MARIE kennt nur diesen einen Betrieb und kann nicht wissen, ob Sie ihn schon anderswo verwenden. Er ist ein
Vorschlag und nicht im Ergebnis enthalten. Bei einem Gewinn von 0 oder weniger schlägt MARIE nichts vor.

## Nicht in MARIE geführt

Der zugeklappte Block **Nicht in MARIE geführt** nennt die Kennzahlen des Formulars, für die MARIE keine Zahlen
hat (zum Beispiel das Arbeitszimmer oder Spenden), mit Kennzahl und Bezeichnung. Treffen sie auf Sie zu, tragen Sie
sie selbst im Formular ein.

## Vorjahr, übernommene Jahre, leeres Jahr

- Die Spalte **Vorjahr** liest dasselbe Jahr davor. Kennt MARIE dafür kein Formular, steht ein Hinweis, dass sie
  unvollständig sein kann.
- Abgeschlossene, aus einem anderen System übernommene Jahre zeigen die Beträge wie gebucht; ihre Konten stehen meist
  unter **In keiner Kennzahl**, bis Sie sie einer Kategorie zuordnen.
- Gibt es für das Jahr keine Buchung auf Einnahmen- oder Ausgabenkonten, steht ein Satz, dass es keine Buchungen gibt.

## PDF und CSV

**PDF** und **CSV** laden den Bericht des Jahres in der Sprache der Oberfläche herunter (Befehl
`annual_report.export`): mit den Kennzahlen, Beträgen und Vorjahr, den Konten ohne Kennzahl, den Summen, den
Hinweisen als Fußnoten und am Ende den Kennzahlen, die MARIE nicht führt. Die CSV-Datei ist UTF-8 mit
Semikolon (Dezimalkomma auf Deutsch, Punkt auf Englisch). Die Dateien dienen zum Abtippen; es wird nichts
gespeichert oder übermittelt.

## Jahr abschließen

Die Seite **Jahr abschließen** (Adresse `/year-end/close?year=…`, Eintrag in der Leiste des Jahresabschlusses) führt
Sie durch das, was vor dem Abschluss erledigt sein soll, und schließt das Jahr dann ab. **Es gibt kein Zurück:** MARIE
kann ein abgeschlossenes Jahr nicht wieder öffnen. Einen Fehler, den Sie später finden, korrigieren Sie in MARIE nicht
mehr in diesem Jahr; besprechen Sie mit Ihrer Steuerberatung, wie er dann zu berichtigen ist. Wie das geht, ist
eine offene Frage (siehe `docs/TAX_ADVISOR_QUESTIONS.md`), keine Rechtsauskunft.

Ohne Jahr in der Adresse öffnet die Seite das früheste Jahr, das vorbei und noch offen ist, sonst das Vorjahr. Oben
wählen Sie das Jahr wie im Bericht. Oberhalb der Liste führt ein Link zum Bericht E 1a des Jahres: Sehen Sie ihn sich
vorher an.

**Die Liste.** Jeder Punkt hat eine Marke **erledigt** oder **offen** (in Worten, nicht nur in Farbe), einen Satz mit
der Zahl und, solange er offen ist, einen Link dorthin, wo er sich erledigt:

| Punkt | Was er bedeutet | Wo Sie ihn erledigen |
|---|---|---|
| **Das Jahr ist vorbei** (muss) | Ein Jahr lässt sich erst ab dem 1. Jänner des Folgejahres abschließen; der Satz nennt das Datum. | kein Link |
| **Abschreibung gebucht** (muss) | Für jede Anlage ist die Abschreibung des Jahres gebucht. | [Anlagenverzeichnis](anlagen.md) des Jahres |
| **Kein früheres Jahr offen** (muss) | Jahre werden der Reihe nach abgeschlossen, das früheste zuerst. | Link zu dieser Seite für das frühere Jahr |
| **Keine Entwürfe** (muss) | Ein Buchungsentwurf mit Datum im Jahr ließe sich nach dem Abschluss nicht mehr buchen. | [Journal](journal.md), gefiltert auf Entwürfe |
| **Belege** (sollte) | Belege mit Belegdatum im Jahr, die noch nicht gebucht oder abgelehnt sind. | [Belege](belege.md), Stand "Zu prüfen" |
| **Bankumsätze** (sollte) | Offene Bankumsätze des Jahres. | [Bank](bank.md) |
| **Umsatzsteuer** (sollte) | Zeiträume des Jahres ohne abgegebene oder anderswo vermerkte Meldung; die Zeiträume stehen im Satz. | [Umsatzsteuer](umsatzsteuer.md) des Jahres |
| **Rückfragen** (sollte) | Offene Rückfragen zu Dingen des Jahres. | [Rückfragen](rueckfragen.md), offene |
| **Zu klärende Buchungen** (sollte) | Auf dem Konto "Zu klärende Buchungen" steht Ende des Jahres ein Betrag. | Journal |
| **Konten ohne Kennzahl** (sollte) | Konten mit Beträgen, die in keiner Kennzahl des Berichts stehen. | Block **In keiner Kennzahl** im Bericht (oben) |

Die ersten vier Punkte stehen unter **Was vorher erledigt sein muss**: Solange einer offen ist, lässt MARIE das Jahr
nicht abschließen. Die übrigen stehen unter **Was vorher erledigt sein sollte**: Das Jahr lässt sich auch abschließen,
wenn dort etwas offen ist, aber Sie bestätigen jeden offenen Punkt mit dem Häkchen **Trotzdem abschließen: …**.

**Was der Abschluss sperrt.** Danach kann niemand mehr etwas mit einem Datum in diesem Jahr buchen, stornieren,
abschreiben oder ändern, weder Sie noch Mitglieder noch die Steuerberatung noch ein Agent. Belege und Buchungen des
Jahres bleiben les- und herunterladbar, auch der Bericht; spätere Jahre bleiben unberührt.

**Abschließen.** Mit dem Recht `ledger:post` steht unten **Jahr <Jahr> endgültig abschließen**. Der Knopf ist
gesperrt, solange ein Punkt unter "muss" offen ist oder ein offener Punkt unter "sollte" kein Häkchen hat; der Grund
steht daneben. Ein Dialog wiederholt die Punkte, bei denen Sie trotzdem abschließen, und verlangt, dass Sie zur
Bestätigung das Jahr eintippen (der Cursor steht schon im Feld). Erst das richtige Jahr schaltet den Knopf frei;
**Enter** bestätigt nur dann, **Escape** schließt den Dialog. Hat sich die Liste inzwischen geändert und der Server
lehnt ab (etwas Neues ist offen geworden), steht der Grund im Dialog und die Liste wird neu geladen. Ohne das Recht
zu buchen sehen Sie die Liste und einen Satz, dass zum Abschließen dieses Recht nötig ist.

**Ein abgeschlossenes Jahr** zeigt **Das Jahr <Jahr> ist abgeschlossen** mit dem Datum, bei einem aus dem alten System
übernommenen Jahr den Satz, dass es so übernommen wurde, was gesperrt ist und den Link zum Bericht; keine Liste.

Auf der [Übersicht](uebersicht.md) erinnert vom 1. Jänner bis 30. Juni die Zeile **Jahr <Vorjahr> abschließen** daran,
solange das Vorjahr Buchungen hat und offen ist.

## Befehle für Agenten

[`annual_report.get`](befehle/annual_report.md), [`annual_report.lines`](befehle/annual_report.md) und
[`annual_report.export`](befehle/annual_report.md) lesen den Bericht (`ledger:read`);
`account.set_report_category` ordnet ein Konto einer Kategorie zu (`ledger:post`, siehe [journal.md](journal.md)).
[`fiscal_year.close_check`](befehle/fiscal_year.md) liefert die Liste vor dem Abschluss (`ledger:read`),
[`fiscal_year.close`](befehle/fiscal_year.md) schließt das Jahr ab (`ledger:post`, nicht rückgängig zu machen, bei einem
Agenten mit Freigabe durch eine Person) und nimmt die Schlüssel der bestätigten Punkte unter "sollte" in `accepted`.

Grenzen und Entscheidungen: [ADR-0051](../adr/0051-year-end-for-cash-basis-accounting.md).
