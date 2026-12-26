# Anlagen

Größere Anschaffungen, die Sie über mehrere Jahre nutzen (Computer, Möbel, ein Pkw), setzen Sie nicht sofort als
Ausgabe ab, sondern schreiben sie über die Nutzungsdauer ab. Das **Anlageverzeichnis** hält diese Anlagen fest: mit
Anschaffung, Kosten, Lieferant, Nutzungsdauer, Abschreibung und Restwert. Es zeigt auch, was von der Abschreibung schon
gebucht ist und was nur geplant ist.

## Wo Sie es finden

- Navigation: **Anlagen** (Gruppe der Aufzeichnungen); die Seite heißt **Anlageverzeichnis**. Sie braucht das Recht,
  das Hauptbuch zu lesen.
- Pfad: `/assets` (mit Jahr: `/assets?year=2026`), eine einzelne Anlage unter `/assets/<Nummer>`.
- Tastenkürzel: `g` und dann `n`.
- Anlegen tun Sie eine Anlage nicht hier, sondern auf der Prüfseite eines Belegs ([belege.md](belege.md)). Hier
  übernehmen Sie nur Anlagen aus dem alten System.
- Buchen, Ausscheiden und Übernehmen verlangen das Recht, Buchungen zu erfassen; ohne dieses Recht sehen Sie die
  Seiten, aber keine Knöpfe dafür.

Sinn und Grenzen der Regeln (Grenze für geringwertige Wirtschaftsgüter, Halbjahresregel, Mindestnutzungsdauer für
einen Pkw) stehen im [ADR-0028](../adr/0028-asset-register.md) und in [REQUIREMENTS_AT.md](../REQUIREMENTS_AT.md);
nichts davon wurde von einer Steuerberatung geprüft.

## Einen Einkauf als Anlage aktivieren

Auf der Prüfseite eines Belegs gibt es je Zeile den Schalter **Als Anlage aktivieren**, aber nur dort, wo er Sinn hat. Die
Anschaffung wird dann nicht sofort abgesetzt, sondern über die Nutzungsdauer abgeschrieben; die **Kategorie** darf leer
bleiben.

Wann der Schalter erscheint:

- **Über 1.000 Euro** steht er offen da, mit dem Hinweis, dass Sie einen Gegenstand, den Sie länger als ein Jahr nutzen,
  aktivieren müssen (für Dienstleistungen und Verbrauchsmaterial gilt das nicht). Maßgeblich sind die Kosten: der
  Nettobetrag, wenn die Vorsteuer abziehbar ist (Steuercode und Ihre Umsatzsteuer-Einstellung entscheiden das), sonst der
  Bruttobetrag; bei Reverse Charge und innergemeinschaftlichem Erwerb zählt die geschuldete Steuer mit, wenn sie nicht
  abziehbar ist. Solange kein Steuercode gewählt ist, nennt der Hinweis beide Fälle.
- **Bis 1.000 Euro** setzen Sie eine Anschaffung in der Regel sofort ab (§ 13 EStG), hier ist nichts zu tun. Die Zeile
  zeigt nur die ruhige Frage **Trotzdem als Anlage aktivieren?**. Sie klappt auf (auch mit der Tastatur) und führt zum
  Schalter. Aktivieren Sie nur, wenn Sie lieber über die Nutzungsdauer abschreiben, wenn die Anschaffung Teil eines
  größeren Ganzen ist (die Teile zählen zusammen) oder wenn Sie sie vermieten.
- **Gar nicht** sehen Sie ihn bei Kategorien, auf denen man nichts anschafft (zum Beispiel Miete, Versicherung, Reisen,
  Löhne), bei Gutschriften, bei einem Beleg, der nicht mehr bearbeitet werden kann, solange noch kein Betrag da ist,
  und bei der Kategorie **Geringwertige Wirtschaftsgüter** bis zur Grenze (dort haben Sie sich schon für das sofortige Absetzen
  entschieden) und bei einer Zeile mit Privatanteil bis zur Grenze.
- Ein Beleg in einer Fremdwährung zeigt den Schalter immer ohne Grenzhinweis, weil sich die Grenze dort nicht vergleichen
  lässt. Eine Zeile, die bereits als Anlage aktiviert ist oder die das alte System als Anlage markierte, behält ihren
  Schalter immer.

1. Schalten Sie bei der Zeile **Als Anlage aktivieren** ein. Eine Gutschrift lässt sich nicht aktivieren
   (**Eine Gutschrift kann nicht als Anlage aktiviert werden. …**). Ging eine Anlage zurück, siehe „Zurückgeben“ unten.
2. Füllen Sie die Gruppe **Anlage zu Zeile <Nummer>**:
   - **Bezeichnung**;
   - **Anlagenklasse**: **Computer und Zubehör**, **Kamera und Objektive**, **Büromöbel und Einrichtung**, **Pkw und
     Kombi**, **Sonstiges Wirtschaftsgut**;
   - **In Betrieb genommen am**: Bis 30. Juni gilt im ersten Jahr der volle Jahresbetrag, danach die Hälfte;
   - **Nutzungsdauer in Jahren**: ganze Zahl von 1 bis 100. Die Klasse macht einen Vorschlag. Der Vorschlag hat keine
     Quelle (**Bitte bestätigen Sie ihn.**); nur das Minimum für den Pkw (8 Jahre) ist eine gesetzliche Regel und wird
     durchgesetzt (**Mindestens 8 Jahre**);
   - **Anschrift des Lieferanten**: das Anlageverzeichnis verlangt Namen und Anschrift des Lieferanten.
3. Eine Zeile über der Grenze für geringwertige Wirtschaftsgüter muss aktiviert werden, wenn sie einen Gegenstand betrifft,
   den Sie länger als ein Jahr nutzen. Die Kategorie **Geringwertige Wirtschaftsgüter** lehnt der Server über der Grenze
   ab (**capitalise_required**). Bis zur Grenze haben Sie die Wahl (siehe oben).
4. Speichern, bereit markieren und buchen wie jeden Beleg. Beim Buchen entsteht die Anlage; die Kosten (Netto plus
   nicht abziehbare Vorsteuer) werden auf das Konto Anlagevermögen gebucht, nicht auf eine Ausgabe, und ändern den Gewinn
   nicht. Die abziehbare Vorsteuer geht den gewöhnlichen Weg.

Eine Zeile entspricht einer Anlage; mehrere Anlagen auf einem Beleg sind mehrere Zeilen. Ein Beleg, der im alten System
als Anlage markiert war und in einem offenen Jahr liegt, bleibt in Prüfung (Hinweis **Im alten System als Anlage
markiert**): Sie aktivieren ihn wie einen neuen Einkauf oder buchen ihn als geringwertiges Wirtschaftsgut.

## Das Anlageverzeichnis

Oben wählen Sie das **Jahr** (Auswahl der letzten Jahre, Pfeile **Vorjahr** und **Folgejahr**). Das Verzeichnis
bleibt ein Jahreswerk und hat keinen Zeitraum; es lässt sich nur nach den Anschaffungskosten eingrenzen: **Betrag
von** und **Betrag bis** (ohne Vorzeichen, beide Grenzen gelten mit) stehen hinter der Schaltfläche **Filter** über der Tabelle, gesetzte Grenzen
als Chip mit „×“. Die Summenzeile gilt dann für die gezeigten Anlagen und trägt den Zusatz **(gefiltert)**. Der Betrag
steht in der Adresse (`min`, `max`) zusammen mit dem Jahr. Die Tabelle **Anlagen
im Jahr <Jahr>** zeigt je Anlage:

| Spalte | Inhalt |
|---|---|
| **Bezeichnung** | Link auf die Anlage; Marken: **Entwurf** (noch nicht gebucht), **Storniert**, **übernommen**; bei einer ausgeschiedenen Anlage steht darunter, ob sie verkauft, verschrottet oder entnommen wurde, mit Datum und Buchwert |
| **Klasse** | Anlagenklasse |
| **Angeschafft**, **In Betrieb** | Daten |
| **Lieferant** | Name und Anschrift |
| **Kosten** | Anschaffungskosten in Euro |
| **Nutzungsdauer** | in Jahren |
| **Abschreibung <Jahr>** | der Betrag des Jahres, entweder **gebucht** (Link auf die Buchung im Journal) oder **geplant** |
| **Restwert 31.12.<Jahr>** | Restwert am Jahresende |
| **Öffnen** | **Beleg**: öffnet den Beleg der Anschaffung |

Unter der Tabelle steht die **Summe**; gebuchte Beträge sind gesondert ausgewiesen (**davon gebucht**). **Geplant**
heißt: laut Plan, noch nicht gebucht und daher noch nicht in der Gewinnermittlung. Entwürfe zeigt die Seite, im PDF-
und CSV-Export fehlen sie.

### Register als PDF oder CSV

Die Knöpfe **PDF** und **CSV** laden das Anlageverzeichnis des gewählten Jahres in der Sprache der Oberfläche herunter.
Sie erscheinen, sobald es mindestens eine aktive Anlage gibt. Die Datei enthält gebuchte Anlagen; Entwürfe sind nicht
dabei. Das PDF ist nicht PDF/A.

### Abschreibung buchen

Der Knopf **AfA <Jahr> buchen** erscheint, wenn Anlagen eine noch nicht gebuchte Abschreibung haben und der
1. Dezember des Jahres erreicht ist. Vorher steht der Hinweis **Die AfA <Jahr> kann ab dem 1. Dezember <Jahr> gebucht
werden.** Sind alle gebucht, steht **Die AfA <Jahr> ist für alle Anlagen gebucht.**

1. Klicken Sie auf **AfA <Jahr> buchen**. Der Dialog nennt, was gebucht würde: Zu jeder Anlage eine Buchung zum
   31. Dezember mit Abschreibungen (AfA) im Soll und Anlagevermögen im Haben, ohne Umsatzsteuer (**AfA-Betrag** je
   Anlage).
2. **Jetzt buchen**. Das Ergebnis nennt die Zahl der gebuchten Abschreibungen, die Summe und das Buchungsdatum, und
   wie viele schon vorher gebucht waren; **Buchung öffnen** geht ins Journal.
3. Eine zweite Buchung desselben Jahres macht nichts doppelt: Anlagen mit gebuchter Abschreibung werden übersprungen.

Ein geschlossenes Jahr lässt sich nicht mehr buchen. Jede dieser Buchungen können Sie auf ihrer Seite im Journal
mit **Stornieren** zurücknehmen; das Jahr ist dann wieder „geplant“ ([journal.md](journal.md)). Ist für ein späteres
Jahr der Anlage schon Abschreibung gebucht, erlaubt MARIE das und warnt nur; buchen Sie das Jahr danach wieder.
Auf der **Übersicht** erinnert ein Eintrag **AfA <Jahr> buchen** an den Schritt, und **Geplante AfA (noch nicht
gebucht)** zeigt, was im Ergebnis noch nicht steckt ([uebersicht.md](uebersicht.md)).

## Eine Anlage ansehen

Die Seite einer Anlage zeigt unter **Angaben** Anschaffung, Inbetriebnahme, Kosten, Nutzungsdauer, **Verfahren**
(**Linear, gleichmäßig über die Nutzungsdauer**), Lieferant und den Link zum Beleg (mit Zeile). Der
**Abschreibungsplan** listet je Jahr die **Abschreibung** (gebucht mit Link zur Buchung, oder geplant) und den
**Restwert am Jahresende**. Im ersten Jahr gilt die Halbjahresregel, im letzten Jahr der Rest, sodass die Summe
den Kosten entspricht.

## Ausscheiden

Verkauf, Verschrottung oder Rückgabe an den Lieferanten buchen Sie auf der Seite der Anlage mit **Ausscheiden** (nur eine aktive Anlage).

1. Im Dialog **Anlage ausscheiden: <Bezeichnung>**: **Datum des Ausscheidens** (nicht vor der Inbetriebnahme, bei
   einer Rückgabe nicht vor der Anschaffung), **Art** (**Verkauft**, **Verschrottet** oder **Zurückgegeben (Kauf
   rückgängig)**) und bei einem Verkauf **Verkaufserlös, netto**, bei einer Rückgabe **Erstattung, netto**. Der Betrag dient nur
   der Anzeige im Anlageverzeichnis; gebucht wird er nicht hier.
2. Der Dialog zeigt **Das würde gebucht**: die Abschreibung des Jahres bis zum Datum (**ist schon gebucht**, wenn sie es
   ist) und den Restwert als Aufwand (**Buchwert beim Ausscheiden**). Dazu die Annahme, dass im Jahr des Ausscheidens
   dieselbe Halbjahresregel gilt wie im Jahr der Inbetriebnahme; das Gesetz sagt dazu nichts, die Frage an die
   Steuerberatung ist offen (Q-62).
3. **Ausscheiden buchen**. Das Ergebnis nennt Abschreibung, Buchwert und die Buchungen. Die Anlage zeigt danach
   **Ausgeschieden** mit Datum, Art, Erlös und Buchwert, und ihr Plan endet im Jahr des Ausscheidens.
4. Den Erlös eines Verkaufs buchen Sie selbst, mit einer Rechnung oder einer Bankbewegung auf die Kategorie „Erlöse aus
   Anlagenverkauf“.

Eine **Entnahme** ins Privatvermögen kann MARIE noch nicht buchen. Scheitert das Ausscheiden, sagt der Dialog, was zu
tun ist: Gibt es eine Abschreibung nach dem Ausscheidungsdatum, stornieren Sie sie zuerst; fehlt die Abschreibung früherer
Jahre, buchen Sie sie zuerst im Anlageverzeichnis.

### Zurückgeben

Sie haben eine Anlage zurückgeschickt und das Geld bekommen. Das sind zwei Schritte:

1. **Ausscheiden** mit der Art **Zurückgegeben (Kauf rückgängig)**. Im Jahr der Rückgabe schreibt MARIE nichts ab; alles, was
   noch da ist, geht als **Buchwert beim Ausscheiden** in die Kategorie „Buchwert ausgeschiedener Anlagen“.
2. Die Erstattung buchen Sie **auf dieselbe Kategorie**, mit dem Steuercode des Kaufs: als Beleg mit der Art **Gutschrift** oder bei
   der Bankbewegung ohne Beleg mit **Eine Ausgabe kommt zurück** ([bank.md](bank.md), „Geld kommt zurück“). Damit geht auch die
   Vorsteuer zurück.

Kauf und Rückgabe im selben Jahr heben sich auf. Haben Sie in früheren Jahren schon abgeschrieben, bleibt dieser Teil im
Jahr der Rückgabe als Gewinn übrig. Das ist eine Annahme, die Frage an die Steuerberatung ist offen (Q-85). Ist die Abschreibung
des Jahres schon gebucht, stornieren Sie sie zuerst.

Haben Sie die Anlage behalten und nur einen Teil des Preises zurückbekommen, ist das kein Ausscheiden: Die Anschaffungskosten
werden kleiner. Das kann MARIE noch nicht.

### Ausscheiden rückgängig machen

**Ausscheiden rückgängig machen** auf der Seite einer ausgeschiedenen Anlage storniert die Buchungen des Ausscheidens;
die Anlage ist wieder aktiv, der Plan läuft weiter. Das geht, solange das Jahr offen ist.

## Anlagen aus dem alten System

Anlagen, die das alte System führte, übernehmen Sie mit ihrem Restwert zum Übernahmedatum des Imports. Das Übernahmedatum
legt ein abgeschlossener Import fest; vorher steht dort **Eine Anlage aus dem alten System lässt sich erst übernehmen,
wenn ein Import abgeschlossen ist: Er legt das Übernahmedatum fest.** ([import-sevdesk.md](import-sevdesk.md),
[eroeffnung.md](eroeffnung.md))

### Vorschläge aus dem Import

Der Import merkt sich Positionen, die das alte System als Anlage führte, in Belegen abgeschlossener Jahre. Sie stehen
im Abschnitt **Vorschläge aus dem Import** auf dem Anlageverzeichnis, mit Datum, Netto, Lieferant und dem Link
**Beleg**:

- **Übernehmen** öffnet das Formular, vorbefüllt aus dem Vorschlag. Kennt MARIE das Anlageverzeichnis des alten
  Systems (siehe unten), stehen dort auch Bezeichnung, Anschaffungsdatum, Anschaffungskosten, Nutzungsdauer und der
  Restwert zum Übernahmedatum.
- **Verwerfen**, wenn es keine Anlage ist, zum Beispiel ein geringwertiges Wirtschaftsgut, das sofort abgesetzt wurde.
  Verworfene stehen eingeklappt (**# verworfene Vorschläge**); **Verwerfen rückgängig** holt den Vorschlag zurück.
- Übernommene Vorschläge zeigen **übernommen** mit dem Link **Anlage öffnen**.

### Angaben aus dem Anlageverzeichnis des alten Systems

Ein Export aus sevdesk, der ab dem 23.12.2026 abgeholt wurde, enthält das Anlageverzeichnis des alten Systems mit
seinen Abschreibungszeilen. Der Import legt daraus zu jedem Vorschlag ab: Bezeichnung, Anlagennummer,
Anschaffungsdatum, Anschaffungskosten, Nutzungsdauer, ein Verkaufsdatum und den Restwert zum Übernahmedatum (der
letzte Restwert eines Monats vor dem Übernahmedatum; ohne Abschreibung davor die Anschaffungskosten).

- Das Formular sagt dann: **Bezeichnung, Daten, Kosten, Nutzungsdauer und Restwert stammen, soweit vorhanden, aus dem
  alten System. Bitte vergleichen Sie sie mit Ihrer letzten Steuererklärung.** Maßgeblich bleibt, was Sie erklärt
  haben; Sie können jedes Feld ändern. Die Anlagenklasse wählen Sie selbst.
- Das Anschaffungsdatum steht auch im Feld **In Betrieb genommen am**. War das ein anderer Tag, ändern Sie ihn.
- Eine Nutzungsdauer von 0 Jahren (im alten System sofort abgeschrieben) lässt das Feld leer.
- Hat das alte System einen Verkauf vermerkt, warnt das Formular mit dem Datum.
- Bei einem Beleg in Fremdwährung bleiben Kosten und Restwert leer.
- Haben Sie vor diesem Stand importiert: Holen Sie den Export neu ab und drücken Sie in Schritt 9 des Imports
  **Anlagenangaben nachholen** ([import-sevdesk.md](import-sevdesk.md#angaben-zu-anlagen-nachholen)).
- Gebucht wird aus diesen Angaben nichts. Solange eine Anlage nicht übernommen ist, ersetzt ein neuerer Export sie.

### Anlage übernehmen

Der Knopf **Anlage übernehmen** steht auf dem Anlageverzeichnis, sobald ein Übernahmedatum feststeht, und auch ohne
Vorschlag. Das Formular **Anlage aus dem alten System übernehmen** nennt das **Übernahmedatum** und fragt:

- **Bezeichnung**, **Anlagenklasse**, **Name des Lieferanten**, **Anschrift des Lieferanten**;
- **Angeschafft** und **In Betrieb genommen am**: beide müssen vor dem Übernahmedatum liegen (ein späterer Kauf ist
  ein gewöhnlicher Beleg);
- **Anschaffungskosten, netto**;
- **Restwert am <Übernahmedatum>**: so, wie er zuletzt erklärt wurde;
- **Nutzungsdauer in Jahren**;
- **Restnutzungsdauer in Jahren (freiwillig)**: ganze oder halbe Jahre; ohne Angabe leitet MARIE sie aus dem Plan der
  Anschaffungskosten ab.

Dazu die Hinweise: Der Restwert ist kein Aufwand, er wird nur als Anlage eröffnet und ändert den Gewinn nicht. Vor dem
Übernahmedatum wird nichts abgeschrieben, die Abschreibung beginnt im Jahr der Übernahme. Eine voll abgeschriebene
Anlage, die Sie weiter nutzen, übernehmen Sie mit dem Restwert 0. Lautet der Beleg des Vorschlags nicht auf Euro,
tragen Sie die Kosten in Euro selbst ein.

**Übernehmen** bucht eine Eröffnungsbuchung (Anlagevermögen im Soll, Eröffnungsbilanz im Haben, keine Umsatzsteuer). Die
Anlage zeigt dann den Abschnitt **Übernommen** mit **Übernahmedatum**, **Restwert, wie erklärt**, **Restnutzungsdauer**
(eingetragen oder abgeleitet) und der **Eröffnungsbuchung**. Weicht der eingetragene Restwert vom Wert nach MARIEs
Plan ab, steht auch **Restwert nach MARIEs Plan**: Es gilt der eingetragene Wert, der andere dient nur zum Vergleich.

**Übernahme zurücknehmen** (auf der Seite der übernommenen Anlage) storniert die Eröffnungsbuchung, die Anlage entfällt,
und ein Vorschlag aus dem Import ist wieder offen. Das geht, solange das Jahr offen ist und noch keine Abschreibung
gebucht ist.

## Für Agenten

Befehle (Details in [befehle/asset.md](befehle/asset.md)):

- `asset.classes` nennt die Klassen mit Nutzungsdauer-Vorschlag, die Grenze für geringwertige Wirtschaftsgüter und die
  Halbjahresregel des Landes.
- `asset.list` und `asset.get` lesen das Verzeichnis eines Jahres und eine Anlage mit ihrem Plan.
- `asset.post_depreciation` bucht die Abschreibung eines Jahres (Risiko `book`, zurück mit `journal.reverse`).
- `asset.dispose_preview` zeigt vorab, was `asset.dispose` buchen würde; `asset.dispose` bucht das Ausscheiden, und
  `asset.undo_disposal` nimmt es zurück.
- `asset.register_export` erzeugt das Verzeichnis als PDF oder CSV.
- `asset.take_over_candidates` listet die Vorschläge aus dem Import; `asset.take_over` übernimmt eine Anlage,
  `asset.remove_taken_over` nimmt die Übernahme zurück; `asset.dismiss_candidate` und `asset.undo_dismiss_candidate`
  verwerfen einen Vorschlag und machen das rückgängig.
- Die Anlage entsteht über `receipt.update` (Angaben je Zeile) und `receipt.book`; siehe
  [befehle/receipt.md](befehle/receipt.md).

## Grenzen

- Eine gebuchte Anlage lässt sich nicht bearbeiten; auch keine übernommene. Korrigieren heißt stornieren und neu
  erfassen: die Buchung des Belegs mit **Stornieren** ([journal.md](journal.md); die Anlage steht danach als
  **Storniert** im Verzeichnis), eine übernommene Anlage mit **Übernahme zurücknehmen**. Hat die Anlage gebuchte
  Abschreibung oder ist sie ausgeschieden, geht das erst nach deren Stornierung oder dem Rückgängigmachen des
  Ausscheidens.
- Ein Jahr schließen Sie auf der Seite [Jahr abschließen](jahresabschluss.md) ab; solange die Abschreibung des Jahres nicht gebucht ist, lässt MARIE das nicht zu (`depreciation_missing`), und die Liste dort führt hierher.
  Fehlende Abschreibungen früherer Jahre holen Sie im Verzeichnis nach.
- Eine **Entnahme** ins Privatvermögen ist nicht möglich (Q-56). Die Regel zum Ausscheidungsjahr ist eine Annahme
  (Q-62), ebenso die zur Rückgabe (Q-85). Die Zeilennummern 9060 und 9210 der Einnahmen-Ausgaben-Rechnung im Kontenplan sind nicht an der Quelle geprüft.
- Die Grenze für geringwertige Wirtschaftsgüter ist ein fester Wert ohne Datum. Die vorgeschlagenen Nutzungsdauern
  der Klassen haben keine Quelle.
- Im Formular der Prüfseite zählt der Hinweis zur Grenze Netto und Brutto der Zeile, nicht die Kosten mit nicht
  abziehbarer Vorsteuer; endgültig entscheidet der Server beim Buchen.
- Beträge nur in Euro (der Basiswährung). Ein Vorschlag in Fremdwährung wird nicht umgerechnet; die Kosten tragen
  Sie selbst ein. Ein Beleg in Fremdwährung als Anlage ist nicht geprüft.
- Eine übernommene Anlage kennt den Lieferanten nur als Text, nicht als Kontakt. Eine Restnutzungsdauer von
  Halbjahren wird nicht gegen das Minimum der Klasse geprüft. Der Hinweis „Im alten System als Anlage markiert“ folgt
  der Position der Zeile und geht verloren, wenn Sie Zeilen umordnen oder entfernen.
- Vorschläge brauchen einen Import, der nach der Einführung des Merkmals lief; ältere Belege brauchen einen neuen Lauf.
- Nicht mit einem echten Import und Kontoauszug ausprobiert; für das Formular der Übernahme gibt es keinen
  Ende-zu-Ende-Test.
- Das Anlageverzeichnis im PDF listet gebuchte Anlagen, die Seite zeigt auch Entwürfe.

## Siehe auch

- [belege.md](belege.md), [journal.md](journal.md), [eroeffnung.md](eroeffnung.md), [import-sevdesk.md](import-sevdesk.md),
  [uebersicht.md](uebersicht.md), [umsatzsteuer.md](umsatzsteuer.md)
- [ADR-0028 Anlageverzeichnis](../adr/0028-asset-register.md),
  [ADR-0027 Übernahme in das erste MARIE-Jahr](../adr/0027-carry-over-into-the-first-marie-year.md),
  [Anforderungen Österreich](../REQUIREMENTS_AT.md)
