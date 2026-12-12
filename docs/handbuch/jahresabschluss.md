# Jahresabschluss: der Bericht E 1a

Die Seite **Jahresabschluss** zeigt die Zahlen des Jahres so, wie Sie sie in FinanzOnline in die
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
- Unter der Überschrift steht eine kleine Leiste mit dem Eintrag **Bericht E 1a**; weitere Teile des
  Jahresabschlusses kommen später dazu.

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
- **Nicht abzugsfähige Vorsteuer** bleibt in der Kennzahl der Ausgabe, zu der sie gehört.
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
steht beim Konto **Zählt als …** mit dem Knopf **Zuordnung zurücknehmen**.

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

## Befehle für Agenten

[`annual_report.get`](befehle/annual_report.md), [`annual_report.lines`](befehle/annual_report.md) und
[`annual_report.export`](befehle/annual_report.md) lesen den Bericht (`ledger:read`);
`account.set_report_category` ordnet ein Konto einer Kategorie zu (`ledger:post`, siehe [journal.md](journal.md)).

Grenzen und Entscheidungen: [ADR-0051](../adr/0051-year-end-for-cash-basis-accounting.md).
