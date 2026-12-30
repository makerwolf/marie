# Layouts

Ein **Layout** bestimmt, wie Ihre Rechnungen, Angebote und Stornobelege aussehen: Schrift, Farbe, Briefkopf,
Anschriftfeld, Positionstabelle und Fußzeile. Was auf dem Beleg steht, ändert ein Layout nicht. Ausgestellte
Belege behalten das Layout, mit dem sie ausgestellt wurden; ein neues Layout betrifft nur Belege, die Sie danach
ausstellen. Die Vorschau eines Entwurfs folgt dem Standard-Layout.

Ändern dürfen Sie Layouts mit dem Recht, Rechnungen zu bearbeiten (wie bei **Meine Firma**); wer nur lesen darf,
sieht die Seiten gesperrt. Die Befehle stehen unter [befehle/layout.md](befehle/layout.md).

## Wo Sie es finden

- **Einstellungen**, Gruppe **Unternehmen**, Zeile **Layouts**.
- Adresse: `/settings/layouts`; ein Layout im Editor: `/settings/layouts/<Nummer des Layouts>`.

## Die Liste der Layouts

Die Liste zeigt das mitgelieferte Layout **MARIE Standard** und Ihre eigenen. Je Zeile stehen der Name, die
Version und der Status (**Standard**, **Mitgeliefert**). Genau ein Layout ist der Standard.

| Knopf | Was er tut |
|---|---|
| **Neues Layout** (oben) | Fragt einen **Namen** (bis 80 Zeichen) und **Kopie von** (ein vorhandenes Layout). Das neue Layout beginnt als Kopie, wird nicht zum Standard und öffnet im Editor. |
| **Bearbeiten** / **Ansehen** | Öffnet den Editor. Das mitgelieferte Layout und wer nur lesen darf, sehen **Ansehen**. |
| **Umbenennen** | Ändert den Namen. Ein Name, den schon ein anderes Layout hat, wird abgelehnt. Das mitgelieferte Layout lässt sich nicht umbenennen. |
| **Zum Standard machen** | Macht das Layout zum Standard; **MARIE Standard** kann wieder Standard werden. |
| **Als Datei speichern** | Lädt das Layout als Datei herunter (siehe [Ein Layout als Datei weitergeben](#ein-layout-als-datei-weitergeben)). Das geht auch, wenn Sie Layouts nur ansehen dürfen. |
| **Layout aus Datei anlegen** (oben) | Legt aus einer solchen Datei ein neues Layout an. |
| **Löschen** | Fragt vorher nach. Das Standard-Layout und **MARIE Standard** lassen sich nicht löschen; machen Sie zuerst ein anderes Layout zum Standard. |

## Der Editor

Auf einem breiten Bildschirm (ab 56 rem, etwa 900 Pixel) nutzt die Seite die ganze Breite des Fensters. **Links**
steht die Vorschau, sie nimmt allen übrigen Platz und reicht bis zum unteren Rand des Fensters. **Rechts** stehen die
Einstellungen in einer festen Spalte; sie blättert für sich, die Vorschau bleibt stehen. Die Leiste mit dem Stand, **Verwerfen** und
**Übernehmen** klebt unten an der Spalte und ist immer zu sehen. Auf dem Telefon stehen die Einstellungen mit der
Vorschau darunter. Jede Einstellung ist ein beschriftetes Feld und mit der Tastatur erreichbar; das Ziehen auf der
Seite ist eine zweite Möglichkeit für dieselben Einstellungen.

### Die Leiste über der Vorschau

Über der Vorschau stehen die Wahl des **Beispiels**, die **Belegart** (siehe [Abweichungen je Belegart](#abweichungen-je-belegart))
und die Schalter **PDF-Vorschau** und **Rahmen zeigen**. Wählen Sie eine andere Belegart als **Alle Belege**, öffnet sich der Bereich
**Positionstabelle** von selbst, weil nur dort etwas für die Belegart zu ändern ist.

### Die Bereiche der Einstellungen

Die Einstellungen sind in **Bereiche** geordnet, wie auf einer Ziehharmonika: Jede Überschrift steht immer da, zu
Beginn sind alle zugeklappt. Eine Überschrift ist eine Schaltfläche: Sie klappt den Bereich auf oder zu. **Es ist höchstens ein
Bereich offen**; öffnen Sie einen, klappt der vorige zu. Zuerst kommt, was das ganze Dokument betrifft (**Seite**, **Schrift
und Farbe**, **Briefpapier**, **Folgeseiten**), dann ein Bereich je Element der Seite, in der Reihenfolge der Tabelle
unten. Hat ein Bereich ein Problem (siehe [Probleme und Hinweise](#probleme-und-hinweise)), trägt seine Überschrift einen
roten Punkt (Fehler) oder einen gelben (Hinweis), auch zugeklappt; ein Screenreader liest dazu „enthält einen Fehler“ oder
„enthält einen Hinweis“.

### Auf der Seite auswählen

Vorschau und Einstellungen teilen **eine Auswahl**. Ein Klick auf einen Rahmen in der Vorschau wählt das Element aus und
öffnet seinen Bereich in der Spalte rechts (der Fokus liegt dann auf der Überschrift); auch der Beginn eines Ziehens wählt
aus. Der gewählte Rahmen bleibt hervorgehoben. Bei einer Fußzeilenspalte öffnet sich die ganze Fußzeile, und die gewählte
Spalte ist markiert. Öffnen Sie einen Bereich über seine Überschrift, ist sein Rahmen auf der Seite gewählt (hat er einen);
klappen Sie ihn zu, ist nichts mehr gewählt. Ein Klick auf eine freie Stelle der Seite oder **Escape** hebt die Auswahl auf und
klappt den Bereich zu. Die Auswahl steht nicht in der Adresse und überlebt kein Neuladen. Die Punkte in den Listen
**Dieses Layout lässt sich so nicht übernehmen** und **Hinweise zu diesem Layout** sind Schaltflächen: Sie öffnen den Bereich,
zu dem das Problem gehört, und wählen dessen Rahmen.

| Bereich | Einstellungen |
|---|---|
| **Seite** | **Seitenrand links und rechts (mm)** |
| **Schrift und Farbe** | **Grundschrift**, **Schrift der Überschriften** (oder **wie die Grundschrift**), **Schriftgröße (pt)**, **Akzentfarbe** als Farbwähler und als Farbwert `#rrggbb`. Unter der Schrift steht, für welche Schriftzeichen sie Zeichen hat (Latein, Griechisch, Kyrillisch). Unter der Farbe steht der Kontrast zu weißem Papier und der verlangte Mindestwert. |
| **Briefpapier** | Ihr eigenes Briefpapier als Bild unter dem Inhalt (siehe unten): **Briefpapier hochladen (PNG oder JPEG)**, **Briefpapier entfernen**, **Folgeseiten** (**Dasselbe Briefpapier**, **Ein eigenes Briefpapier für die Folgeseiten**, **Weißes Papier, ohne Hintergrund**) und das Kästchen **Mein Briefpapier enthält die Pflichtangaben meines Unternehmens** |
| **Logo** (ohne Logo-Datei **Firmenname**) | **Logo hochladen** (PNG oder JPEG), **Logo entfernen**, **Platz des Logos**, **Breite** und **Höhe des Logos (mm)**, die Wahl **Platz** oder **Freie Position**; ohne Logo die Schriftgröße des Firmennamens |
| **Kontaktblock** | Kontaktblock zeigen, sein **Platz** (oder **Freie Position**) und seine Schriftgröße |
| **Anschriftfeld** | **Form** (A oder B), **Fenster des Umschlags** (links oder rechts), **Absenderzeile**, **Falzmarken**, **Ansprechperson zeigen (z. Hd.)** und die Schriftgrößen von Absenderzeile und Empfänger |
| **Belegdaten (Nummer, Datum …)** | Der Block mit Nummer, Daten, Zahlungsziel und UID: **Referenz des Kunden zeigen (Ihre Referenz)**, **Platz** oder **Freie Position** mit Breite und größter Höhe, **Bezeichnung und Wert** untereinander, nebeneinander oder links und rechts, Schriftgröße der Werte und der Bezeichnung (siehe [Belegdaten](#belegdaten)) |
| **Positionstabelle** | (Für eine Belegart siehe unten.) Ob die Spalte **Position** gezeigt wird, und die Reihenfolge der Spalten mit den Knöpfen **nach vorn** und **nach hinten**. Bezeichnung (mit der Beschreibung darunter), Menge (mit der Einheit dahinter, zum Beispiel „6,5 Std.“), Einzelpreis und Gesamtpreis stehen immer in der Tabelle. Der Steuersatz steht bei den Summen; nur wenn ein Beleg mehrere Steuersätze hat, steht er auch klein unter jeder Position. Schon ausgestellte Belege behalten ihre alten Spalten. Unter **Schrift** legt **Bezeichnung einer Position fett drucken** fest, ob die Bezeichnung fett über der Beschreibung steht; das ist eingeschaltet, solange Sie es nicht ausschalten. |
| **Titel**, **Texte und Hinweise**, **Summen** | Je Bereich die Schriftgröße des Blocks. Zu **Texte und Hinweise** gehören Einleitungstext, rechtliche Hinweise und Schlusstext |
| **Zahlung** | Die Schriftgröße der Zahlungsangaben und der **Platz des Zahlungscodes** (links oder rechts). Ob der Code gedruckt wird, entscheiden Sie bei **Meine Firma** und je Rechnung. |
| **Fußzeile** | Eine bis vier Spalten. In jeder Spalte steht eine Reihe von Einträgen: eine Angabe aus Ihren Firmendaten (zum Beispiel **UID-Nummer**, **IBAN**) oder freier Text (bis 200 Zeichen). Jeder Eintrag lässt sich mit Knöpfen nach oben, nach unten, in die Spalte davor oder danach verschieben und entfernen. Dazu **Fußzeile auf jeder Seite** und **Seitenzahlen zeigen**. Je Spalte die Wahl **Platz** oder **Freie Position** und die **Ausrichtung** der Zeilen: **Links**, **Zentriert** oder **Rechts** (auch in einer freien Position; die Position selbst bleibt). Reicht eine rechtsbündige letzte Spalte bis zur Seitenzahl, rückt die Seitenzahl darunter. |
| **Folgeseiten** | **Kleines Logo im Kopf der Folgeseiten** (im Bereich vor dem Logo, denn es betrifft das ganze Dokument) |
| **Zusätzliche Elemente** | Ein Bereich je Element (**Text 1**, **Bild 1** …) und danach **Element hinzufügen** (siehe [Zusätzliche Elemente](#zusätzliche-elemente)) |
| **Versionen** | Die Liste der Versionen (siehe [Übernehmen, Verwerfen, Versionen](#übernehmen-verwerfen-versionen)) |

Alle Grenzen (Seitenrand, Schriftgröße, Logogröße, Zahl der Fußzeilenspalten) und die Liste der Schriften
liefert der Server; die Seite rechnet sie nicht selbst nach.

Das **Logo** gehört zum Layout und wird erst mit **Übernehmen** gespeichert. Ein Layout ohne Logo druckt den
Namen des Unternehmens in den Briefkopf. Das Logo bei **Meine Firma** ist das Logo von **MARIE Standard** und
das vorgewählte eines neuen Layouts. Ist ein Briefpapier gesetzt, druckt MARIE das Logo nicht.

### Schriftgröße je Block

Jeder Block der Seite kann eine eigene Schriftgröße in Punkt haben: Firmenname (wenn kein Logo gespeichert ist),
Kontaktblock, Absenderzeile, Empfänger, Belegdaten, Titel, Texte und Hinweise, Tabelle, Summen, Zahlungsangaben und
Fußzeile. Das Feld **Schriftgröße (pt)** steht im Bereich des Blocks; ein Klick auf den Block in der Vorschau öffnet
ihn.

- Ein **leeres Feld** folgt der Schriftgröße unter **Schrift und Farbe**; im Feld steht grau, wie groß das gerade ist.
- Eine **Zahl** ist die Größe auf dem Papier, auch wenn Sie die Grundgröße später ändern. Kleinere Schrift im selben
  Block (zum Beispiel die Spaltentitel) und die Zeilenabstände ändern sich im Verhältnis mit.
- Jeder Block hat Grenzen. Tabelle und Summen gehen bis 11 pt, weil ihre Spalten feste Breiten haben; der Empfänger bis
  12 pt, damit er im Fenster des Umschlags bleibt; die Fußzeile bis 9 pt.

### Belegdaten

Der Block mit Rechnungsnummer, Datum, Leistungsdatum, Zahlungsziel und UID steht neben dem Anschriftfeld. Ziehen Sie ihn
auf der Seite an eine andere Stelle oder an einer seiner vier Ecken in eine andere Größe (ohne Alt-Taste); damit hat er eine
[freie Position](#freie-position). Alles geht auch in den Feldern, **Platz** stellt ihn zurück.

Die eigene UID und die Steuernummer stehen im Block nur, wenn die Fußzeile des Layouts sie nicht schon zeigt; so steht keine Angabe doppelt,
und die UID fehlt nie auf dem Beleg. Die UID des Kunden steht immer im Block. Bereits ausgestellte Belege bleiben, wie sie waren.

- Ein **niedriger, breiter Rahmen** stellt die Angaben in Spalten nebeneinander, zum Beispiel als Streifen zwischen
  Anschriftfeld und Titel (170 mm breit, 18 mm hoch, 92 mm von oben bei Form B; eine Spalte ist mindestens 25 mm breit, nebeneinander 45 mm).
- Reicht der Rahmen nicht, wird der Block **höher**; weggelassen wird nichts, denn diese Angaben sind Pflicht. Die
  Vorschau zeigt dann einen gelben Hinweis. Ein Beleg mit mehr Angaben als das Beispiel (etwa einem Leistungszeitraum)
  braucht mehr Platz: sehen Sie sich mehrere Beispiele an.
- Titel und Tabelle beginnen immer unter dem Block.
- **Vertikale Ausrichtung**: **Oben** ist der Standard. **Unten (wächst nach oben)** setzt die letzte Angabe an die
  Unterkante des Rahmens; reicht er nicht, wächst der Block nach oben (höchstens bis zum Seitenrand oder zum Anschriftfeld
  darüber, danach nach unten). Ohne freie Position ist die Unterkante die des Anschriftfelds; ist der Block höher als der
  Platz daneben, bleibt er, wie er bei Oben steht. Titel und Tabelle bleiben dabei, wo sie bei Oben stehen: reicht der
  Rahmen tiefer als der Titel, enden die Angaben knapp über dem Titel. Jedes Layout hat seine eigene Einstellung.
- **Bezeichnung und Wert** haben drei Anordnungen: **Untereinander** (die Bezeichnung klein und grau über dem Wert),
  **Nebeneinander** (die Bezeichnung klein vor dem Wert, beide auf einer Zeile) und **Links und rechts** (die
  Bezeichnung am linken Rand, der Wert rechtsbündig am rechten Rand der Spalte, beide in der Größe der Werte; die
  Bezeichnung bleibt grau). Passen bei Links und rechts beide nicht in eine Zeile, steht der Wert rechtsbündig in der Zeile darunter.
- **Schriftgröße der Werte** ist die Schriftgröße des Blocks. **Schriftgröße der Bezeichnung (pt)** stellt die kleine
  Bezeichnung bei Untereinander und Nebeneinander ein; leer folgt sie der Größe der Werte (7,5 bei 9 pt), im Feld
  steht die Größe, der sie folgt. Bei Links und rechts gibt es das Feld nicht. Eine große Bezeichnung in einer
  schmalen Spalte bricht um, sie bekommt auch dort höchstens 55 % der Breite.
- Über und im Anschriftfeld ist kein Platz für ihn, und er darf nicht unter oder über einem anderen Element liegen; ein
  solches Layout lässt sich nicht übernehmen. Er steht höchstens bis 160 mm von oben.

### Briefpapier

Haben Sie gedrucktes Briefpapier (Briefkopf und Fußzeile schon aufgedruckt), legen Sie es als **Bild über die ganze
Seite** unter den Inhalt. Das Briefpapier gehört zum Layout und wird wie das Logo erst mit **Übernehmen** gespeichert.

- **Dateien**: PNG oder JPEG, höchstens 5 MB und 25 Millionen Bildpunkte; ein JPEG in CMYK wird abgelehnt. **Ein PDF
  als Briefpapier nimmt MARIE nicht an**; speichern Sie die Seite als PNG oder JPEG (A4 mit 150 bis 300 dpi sind
  1240 × 1754 bis 2480 × 3508 Bildpunkte).
- **Größe**: Das Bild wird auf die Seitenbreite gezogen und oben ausgerichtet. Hat es nicht das Seitenverhältnis von A4
  (210 × 297 mm; mehr als 2 % Abweichung), steht ein gelber Hinweis; unten kann dann etwas abgeschnitten werden oder
  weiß bleiben.
- **Logo, Kontaktblock und Fußzeile** druckt MARIE nicht, solange ein Briefpapier gesetzt ist: das Papier trägt sie. Die
  Bereiche **Logo**, **Kontaktblock** und **Fußzeile** nennen das und sind gesperrt; die Vorschau zeigt keine Rahmen dafür. Seitenzahlen,
  Falzmarken, Absenderzeile, Anschriftfeld, Info-Block, Tabelle und Summen bleiben, wie das Layout sie einstellt. Der
  Inhalt hält Abstand von Briefkopf- und Fußbereich, damit er nicht über den Aufdruck Ihres Papiers läuft.
- **Folgeseiten**: dasselbe Bild, ein eigenes Bild für die Folgeseiten (mit eigenem Hochladen) oder weißes Papier. Wählen
  Sie **Ein eigenes Briefpapier** und laden keines hoch, bleiben die Folgeseiten weiß (gelber Hinweis).
- **Pflichtangaben**: Was auf Ihrem Papier gedruckt ist, kann MARIE nicht lesen. Mit dem Kästchen **Mein Briefpapier
  enthält die Pflichtangaben meines Unternehmens (Name, Anschrift und was sonst verlangt ist)** bestätigen Sie, dass das
  Papier sie trägt; ohne das Kästchen prüft MARIE nur, was noch gedruckt wird (die Absenderzeile über dem Anschriftfeld).
  Fehlt dann eine Pflichtangabe, etwa die Firmenbuchnummer, lässt sich das Layout nicht übernehmen. Die UID-Nummer und die
  Steuernummer druckt MARIE im Info-Block, die Bestätigung gilt für den Rest.
- Ein ausgestellter Beleg behält sein Briefpapier, auch wenn das Layout später geändert wird; sein PDF enthält das Bild.

### Eigene Schriften

Unter der Liste der Layouts steht der Abschnitt **Eigene Schriften**. Dort laden Sie Schriftdateien (TTF oder OTF, je Datei höchstens 5 MB) hoch, die Sie dann im Editor bei **Grundschrift** und **Schrift der Überschriften** unter der Gruppe „Eigene Schriften“ wählen. Eine Schrift besteht aus bis zu vier Dateien: **Normal** (nötig), **Fett**, **Kursiv** und **Fett kursiv**. Fehlt ein Schnitt, nimmt MARIE den normalen derselben Schrift; fehlt „Fett“, sind Überschriften und Summen also nicht fett, und der Editor sagt das bei der Wahl der Schrift. Die beiden kursiven Dateien werden in der formatierten Beschreibung einer Position verwendet; überall sonst druckt MARIE „Normal“ und „Fett“.

So legen Sie eine Schrift an: Namen eintragen (bis zu 80 Zeichen, jeder nur einmal), die Dateien wählen, das Kästchen **Ich darf diese Schrift in Dokumente einbetten, die ich versende (Lizenz der Schrift)** ankreuzen und **Schrift hinzufügen** wählen. Ohne das Kästchen legt MARIE die Schrift nicht an. MARIE liest nur die technischen Einbettungsangaben der Datei; ob Ihre Lizenz das Einbetten erlaubt, prüfen Sie selbst.

MARIE prüft jede Datei und nennt bei einem Fehler die Datei und den Schnitt:

- die Datei ist keine lesbare TrueType- oder OpenType-Schrift;
- die Datei ist eine variable Schrift oder eine Schriftsammlung (TTC): MARIE braucht je Schnitt eine feste Datei;
- die Einbettungsangaben der Datei verbieten das Einbetten, erlauben nur ein Bitmap oder verbieten, nur die benutzten Zeichen einzubetten;
- der Datei fehlen Zeichen, die jeder Beleg braucht (die Buchstaben und Ziffern von A bis Z, Satzzeichen, Ä Ö Ü ä ö ü ß, €, §, °, Gedankenstrich, deutsche Anführungszeichen, Auslassungspunkte und das geschützte Leerzeichen).

Die Liste zeigt je Schrift die Schnitte, die Schriftzeichen (Latein, Latein erweitert, Griechisch, Kyrillisch), ob die Ziffern gleich breit sind (für Zahlenspalten schöner) und in welchen Layouts sie gewählt ist. Eine Schrift löschen Sie mit **Löschen** nach einer Rückfrage; solange ein Layout sie noch wählt, geht es nicht: wählen Sie dort zuerst eine andere Schrift und übernehmen Sie das Layout. Ausgestellte Belege behalten ihre Schrift auch nach dem Löschen und sehen unverändert aus: MARIE legt die verwendeten Dateien beim Ausstellen fest. Wer Layouts nur ansehen darf, sieht die Liste, aber nicht das Formular.

Kommt in einem Text ein Zeichen vor, das die gewählte Schrift nicht hat (etwa ein griechischer Buchstabe), zeichnet MARIE diesen ganzen Text in Inter, damit keine leere Stelle entsteht. Das gilt auch für die mitgelieferten Schriften.

### Zusätzliche Elemente

Bei **Element hinzufügen** legen Sie bis zu 12 weitere Elemente an: einen **Text** (zum Beispiel einen Leitspruch
oder eine Mitgliedschaft) oder ein **Bild** (zum Beispiel ein Siegel oder eine Unterschrift als Bild). Jedes Element
ist ein Bereich mit seinen Feldern (**Text 1**, **Bild 1** …); **Element hinzufügen** legt ein neues an, **Entfernen** nimmt es mit einem Klick heraus. Der Inhalt gehört zum Layout und
ist auf jedem Beleg derselbe; Platzhalter gibt es nicht.

- **Ort**: **Briefkopf** (nur erste Seite), **Fußzeile** (auf allen Seiten, die die Fußzeile haben) oder **Am Ende des
  Belegs**. Im Briefkopf und in der Fußzeile ist das Element ein freier Rahmen wie unter [Freie Position](#freie-position)
  (Bezugsseite, Abstände, Breite, größte Höhe); es liegt ganz im Briefkopf bzw. in der Fußzeile. Am Ende des Belegs
  steht es nach dem letzten Teil (nach Schlusstext und Zahlungsangaben) mit **Platz** links, Mitte oder rechts, Breite,
  größter Höhe und **Abstand nach oben** (0 bis 30 mm); es bleibt beisammen und kommt auf die nächste Seite, wenn es
  nicht mehr auf die Seite passt.
- **Text**: 1 bis 500 Zeichen, Zeilenumbrüche erlaubt; Schriftgröße in Punkt (5 bis 48), fett, Farbe (Textfarbe
  oder Akzentfarbe) und Ausrichtung. Er wird in der Grundschrift des Layouts gesetzt und im Rahmen umbrochen; Zeilen,
  die nicht in die größte Höhe passen, werden nicht gedruckt. Die Vorschau zeigt das als gelben Hinweis und der Rahmen
  trägt die Marke **Text abgeschnitten**. Beim Ausstellen fragt MARIE dazu **nicht** nach: der Inhalt ist der Ihres
  Layouts und in der Vorschau zu sehen.
- **Bild**: PNG oder JPEG mit den Grenzen eines Logos (höchstens 1 MB); es wird in den Rahmen eingepasst, sein
  Seitenverhältnis bleibt. Die Bilddatei gehört zu dieser Version des Layouts. Ein Bild ohne Datei lässt sich nicht
  übernehmen; entfernen Sie ein Element, geht auch seine Datei aus der nächsten Version.
- **Auf der Seite**: Die Rahmen der Elemente im Briefkopf und in der Fußzeile ziehen Sie wie freie Elemente (Ecken:
  Größe, Pfeiltasten: 0,5 mm). Der Rahmen eines Elements am Ende des Belegs lässt sich nicht ziehen; ein Klick wählt
  bei jedem das Element aus und öffnet seinen Bereich.
- Mit einem Briefpapier werden die Elemente weiter gedruckt (ein Text über dem Papier ist ein Anwendungsfall); ein
  Element im Briefkopf oder in der Fußzeile darf dann auch über der Stelle des Aufdrucks stehen, MARIE sieht ihn nicht.
- Ein Element im Briefkopf oder in der Fußzeile, das eine Pflichtangabe verdeckt, lässt sich nicht übernehmen; eines,
  das ein anderes Element überlappt, gibt einen Hinweis.

### Abweichungen je Belegart

In der Leiste über der Vorschau wählen Sie die **Belegart**: **Alle Belege (Grundlayout)** oder eine der Belegarten **Rechnung**,
**Angebot**, **Stornobeleg**, **Anzahlungsrechnung**, **Schlussrechnung**. Eine Belegart mit eigenen Spalten ist in der
Liste mit „(eigene Spalten)“ markiert.

- Ist eine Belegart gewählt, gilt der Bereich **Positionstabelle** (er öffnet sich mit der Wahl) nur für sie. Mit **Eigene Spalten für <Belegart>**
  schalten Sie die Abweichung ein; sie beginnt mit den Spalten des Grundlayouts, danach ändern Sie Spalten und Reihenfolge
  wie dort. Ausschalten nimmt die Abweichung zurück: Die Belegart folgt wieder dem Grundlayout.
- Alle anderen Bereiche lassen sich öffnen, sind aber gesperrt: Schrift, Farbe, Logo, Kontaktblock, Anschriftfeld, Zahlung und
  Fußzeile sind für alle Belege gleich und ändern sich unter **Alle Belege**.
- Die Vorschau zeichnet das Beispiel als diese Belegart (mit deren Titel), damit die Spalten zu sehen sind.
- Meldet der Server ein Problem in den Spalten einer Belegart, nennt der Hinweis die Belegart.
- Eine Rechnung, die Anzahlungsrechnungen abzieht, ist eine **Rechnung**.

### Layout wählen und mitgeben

Haben Sie mindestens ein eigenes Layout, hat der Entwurf einer Rechnung und eines Angebots das Feld **Layout**
(Näheres bei [Rechnungen](rechnungen.md) und [Angeboten](angebote.md)). Es wird mit dem Entwurf gespeichert; die
Vorschau zeichnet sich danach neu. Das Layout geht mit:

- vom ausgestellten Angebot in die Rechnung, die daraus entsteht, und in eine Kopie des Angebots;
- von der Rechnung in den Stornobeleg (er nimmt das Layout des Originals);
- in die Kopie einer Rechnung, solange das Layout besteht.

Ein gelöschtes Layout, das ein Entwurf noch gewählt hat, ersetzt der Standard; das Feld zeigt den Standard mit einem Hinweis.
Eine Schlussrechnung, die aus Anzahlungsrechnungen entsteht, nimmt kein Layout mit; wählen Sie es im Entwurf.

### Vorschau

Die Vorschau zeigt eine Seite mit Ihren Firmendaten und erfundenen Empfängern und Positionen, als Entwurf gekennzeichnet
(das Wort **ENTWURF** steht in einer Zeile quer über der Seite). Sie hat zwei Arten, die Sie mit dem Schalter **PDF-Vorschau** über der
Vorschau wählen (er steht neben **Rahmen zeigen** und gilt für diesen Browser):

- **Aus** (so beginnt es): die **schnelle Vorschau**. Der Server rechnet die Seite mit demselben Programmteil durch, der auch das PDF zeichnet,
  und schickt dem Browser nur die Zeichenbefehle; der Browser malt sie sofort. Zeilenumbrüche, Abstände und Schriften sind dieselben wie im PDF. Die
  Seite wird etwa 0,1 Sekunden nach der letzten Änderung neu gezeichnet, und sie flimmert beim Bearbeiten kaum.
- **An**: das **echte PDF**, so wie der Server es für den Ausdruck zeichnet. Es wird etwa 0,4 Sekunden nach der letzten Änderung neu gezeichnet
  und dauert etwas länger.

Beim Umschalten bleiben Seite und Vergrößerung stehen, und das alte Bild bleibt, bis das neue da ist. Der Knopf zum Herunterladen über der Seite gibt in beiden Arten das
echte PDF. Bis eine neue Seite da ist, und solange das Layout Probleme hat, bleibt die letzte gültige Seite stehen. Dauert das Zeichnen länger als einen Augenblick,
erscheint links unten in der Vorschau ein kleiner drehender Kreis (ein Screenreader liest „Die Vorschau wird neu gezeichnet …“); hat das Layout Probleme, steht dort ein kurzer Hinweis. Die Leiste neben **Übernehmen** ändert dabei
ihren Text nicht, und **Übernehmen** bleibt bedienbar: Der Server prüft das Layout beim Übernehmen noch einmal und sagt, was nicht stimmt. In der Leiste über der
Vorschau wählen Sie das **Beispiel**: **Kurze Rechnung**, **Mehrere Seiten**, **Mit Rabatt und Anzahlung**,
**Mit Zahlen mit Code**, **Langer Empfängername**, **Angebot**. Die Sprache der Vorschau folgt der Sprache der
Oberfläche.

### Rahmen und Ziehen

Auf einem breiten Bildschirm liegen über der Vorschau **Rahmen** um die Elemente der Seite (Schalter **Rahmen
zeigen** über der Vorschau; ausgeschaltet sehen Sie die nackte Seite). Fahren Sie mit der Maus über einen Rahmen,
erscheint sein Name; ein Klick wählt das Element aus und öffnet den passenden Bereich der Einstellungen (siehe [Auf der Seite auswählen](#auf-der-seite-auswählen)).

Gezogen werden können:

- **Logo** (bei einem Layout ohne Logo der Firmenname): waagerecht an den Platz links, Mitte oder rechts. Beim
  Ziehen zeigen gestrichelte Zonen die erlaubten Plätze, der nächste ist hervorgehoben. An jeder der vier Ecken sitzt ein
  Griff (ein kleines Quadrat, sichtbar, sobald Sie mit der Maus über den Rahmen fahren oder das Element gewählt
  ist). Die gezogene Ecke folgt der Maus, die gegenüberliegende bleibt stehen; Breite und Höhe ändern sich in
  Millimetern, innerhalb der Grenzen des Layouts (bei Form A mit der größten Logohöhe dieser Form); das
  Seitenverhältnis bleibt, mit gehaltener Umschalttaste ändern Sie beides getrennt. Die Vorschau zieht dabei mit.
  Ein Logo mit festem Platz bleibt an seinem Platz, wenn die gezogene Ecke der Maus folgen kann, ohne den Platz zu
  verlassen (links die untere rechte Ecke, rechts die untere linke, in der Mitte beide untere Ecken; dort wächst
  das Logo nach beiden Seiten). Mit jeder anderen Ecke wird es zu einem Logo mit freier Position.
- **Kontaktblock** und **Zahlungscode**: auf die andere Seite (links oder rechts).
- **Fußzeilenspalten**: waagerecht, um die Reihenfolge der Spalten zu ändern. Hat eine Spalte eine freie Position,
  wandert ihr Rahmen mit ihr, wenn Sie die Reihenfolge ändern.
- **Elemente mit freier Position** (siehe unten): überallhin im erlaubten Bereich.

**Anschriftfeld** und **Absenderzeile** tragen ein Schloss und sind nicht ziehbar: Ihre Lage folgt dem Fenster des
Kuverts; Form und Seite stellen Sie im Bereich „Anschriftfeld“ ein.

Beim Ziehen folgt ein Umriss dem Zeiger; erst beim Loslassen ändert sich das Layout, als eine Änderung (**Verwerfen**
nimmt sie zurück). **Escape** bricht das Ziehen ab. Auf dem Telefon gibt es weder Rahmen noch Ziehen.

Alles, was sich ziehen lässt, geht auch in den Feldern der Einstellungen, mit der Tastatur: Platz des Logos, Breite
und Höhe, Platz des Kontaktblocks, Platz des Zahlungscodes und bei der Fußzeile die Pfeiltasten-Schaltflächen
„Spalte nach links / rechts“. Belegen Sie den Platz des Logos mit dem Platz des Kontaktblocks, meldet das Layout
einen Konflikt; ändern Sie dann einen der beiden.

### Freie Position

Logo, Kontaktblock und jede Fußzeilenspalte haben die Wahl **Platz** oder **Freie Position**. Mit **Freie Position**
stehen sie nicht mehr an einem Platz (links, Mitte, rechts), sondern an einer Stelle, die Sie in Millimetern
angeben. Freie Positionen gibt es nur im Briefkopf und in der Fußzeile; im Hauptteil der Seite bestimmen
Reihenfolge und Plätze, weil die Summen bei 3 und bei 40 Positionen nicht an derselben Stelle stehen können.

- **Umschalten**: MARIE übernimmt die Stelle, an der das Element in der Vorschau gerade steht, damit nichts
  springt. Die **Bezugsseite** ist die Seite (links oder rechts), der es näher liegt. Zurück zu **Platz** gilt der
  alte Platz wieder; das Feld **Platz** ist gesperrt, solange die Position frei ist.
- **Felder**: **Bezugsseite**, **Abstand vom Seitenrand (mm)**, gemessen von der Bezugsseite bis zur nächsten Kante des
  Elements, und **Abstand von oben (mm)**. Bei einer rechten Bezugsseite bleibt ein kleiner werdendes Logo am
  rechten Rand stehen. Kontaktblock und Fußzeilenspalten haben dazu einen Rahmen: **Breite** und **größte Höhe**.
  Der Text bricht innerhalb des Rahmens um; ganze Zeilen, die nicht mehr hineinpassen, werden nicht gedruckt.
- **Ziehen**: Ein Element mit freier Position ziehen Sie überallhin im erlaubten Bereich (Briefkopf oder Fußzeile,
  beim Ziehen leicht eingefärbt); der Umriss bleibt im Bereich. Beim Loslassen werden die Abstände auf 0,5 mm
  gerundet. Rahmen von Kontaktblock, Fußzeilenspalten, Belegdaten und freien Elementen haben an allen vier Ecken einen Griff
  für Breite und größte Höhe: die gezogene Ecke folgt der Maus, die gegenüberliegende bleibt stehen, die Bezugsseite
  bleibt. Bei einem sehr kleinen Rahmen sitzen die Griffe außen an den Ecken, so dass er in der Mitte noch zu ziehen ist.
- **Alt-Taste**: Ziehen Sie ein Element mit festem Platz bei gehaltener Alt-Taste, wird es dort, wo Sie es
  loslassen, zu einem Element mit freier Position. Ohne Alt-Taste rastet es wie bisher an den Plätzen ein.
- **Pfeiltasten**: Ist der Rahmen eines Elements mit freier Position markiert (Tab), verschieben die Pfeiltasten es
  um 0,5 mm, mit Umschalttaste um 5 mm. Die Eingabetaste wählt das Element wie ein Klick aus und öffnet den Bereich der Einstellungen; Tab
  verlässt den Rahmen wie immer.

### Hilfslinien

**Hilfslinien** helfen beim Ausrichten, wie in einem Layoutprogramm. Sie werden nie gedruckt und ändern das Dokument
nicht; sie gehören zum Layout und werden mit ihm gespeichert, mit seinen Versionen, seiner Kopie und seiner Datei. Sie
stehen auf jeder Seite der Vorschau. Eine Hilfslinie ist senkrecht (gemessen vom linken Seitenrand) oder waagrecht
(gemessen von oben), auf 0,1 mm genau und innerhalb der Seite; es gibt höchstens 50. Ohne Hilfslinien ist das Layout, wie
es war.

Auf einem breiten Bildschirm stehen **Lineale** mit Millimeter-Strichen oben und links neben der Seite (sie decken die
Seite nicht zu, folgen dem Zoom und verschwinden mit **Rahmen zeigen**).

- **Neue Hilfslinie**: Ziehen Sie aus dem oberen Lineal nach unten (eine waagrechte) oder aus dem linken nach rechts (eine
  senkrechte). Lassen Sie außerhalb der Seite oder auf dem Lineal los, entsteht nichts. Ein Doppelklick auf das obere Lineal
  setzt eine senkrechte Hilfslinie an diese Stelle, einer auf das linke eine waagrechte.
- **Wählen, verschieben, löschen**: Ein Klick wählt eine Hilfslinie (die Linie wird kräftiger, ihr Bereich in den
  Einstellungen öffnet sich und ihre Zeile ist hervorgehoben; nur eines von Hilfslinie oder Rahmen ist gewählt). Ziehen
  verschiebt sie, ein Etikett nennt die Stelle in Millimetern; beim Loslassen ändert sich das Layout einmal, **Escape**
  bricht ab. Ziehen Sie sie von der Seite weg oder zurück auf das Lineal, wird sie gelöscht (der Hinweis „Loslassen löscht
  die Hilfslinie“ erscheint). Bei einer gewählten Hilfslinie löschen **Entf** oder **Rücktaste** sie und die Pfeiltasten
  verschieben sie um 0,5 mm (mit Umschalttaste 5 mm); in einem Eingabefeld löscht keine Taste eine Hilfslinie. Ein Klick auf
  eine freie Stelle oder Escape hebt die Wahl auf. Unter den Rahmen der Elemente liegt nur ihr breiter, unsichtbarer
  Greifbereich, so dass die Rahmen und ihre Griffe auch dort benutzbar bleiben, wo eine Hilfslinie an einer Kante läuft;
  die gewählte Hilfslinie nimmt den Zeiger vor den Rahmen.
- **Einrasten beim Ziehen einer Hilfslinie**: Nur in der Nähe einer Ecke eines Rahmens (12 Bildschirmpunkte in beide
  Richtungen) nimmt eine senkrechte Hilfslinie das x dieser Ecke, eine waagrechte ihr y (auf 0,1 mm), und die Ecke wird
  markiert. Überall sonst läuft sie frei in Schritten von 0,5 mm, auch mitten an einer Kante. Auch gesperrte Rahmen zählen.
- **Elemente rasten ein**: Ein Element, das Sie frei verschieben, rastet mit der linken oder rechten Kante an einer
  senkrechten und mit der oberen oder unteren an einer waagrechten Hilfslinie ein, wenn sie näher als 6 Bildschirmpunkte
  sind; jede Richtung für sich, die nächste gewinnt. Das Ergebnis liegt genau auf der Hilfslinie (auf 0,1 mm, nicht auf 0,5
  gerundet) und bleibt im erlaubten Bereich. Beim Ändern der Größe rastet die gezogene Ecke ebenso ein, die gegenüberliegende
  bleibt; bei gehaltenem Seitenverhältnis (Logo) führt die Richtung, die näher an ihrer Hilfslinie liegt, und die Grenzen der
  Größe gehen vor. Die Hilfslinie, an der ein Element einrastet, ist beim Ziehen hervorgehoben. Plätze wählen (Logo, Kontakt,
  Zahlungscode), Fußzeilenspalten umordnen und die Pfeiltasten am Element rasten nicht ein. Ausgeblendete Hilfslinien
  halten nichts fest.

Im Bereich **Hilfslinien** der Einstellungen geht alles auch ohne Zeiger und auch in einem schmalen Fenster: **Senkrechte
hinzufügen** und **Waagrechte hinzufügen** (in der Mitte der Seite, um 5 mm weiter, wenn dort schon eine steht), die Liste
mit einem Zahlenfeld in Millimetern und **Löschen** je Hilfslinie, **Alle löschen** ab zwei Hilfslinien und das Feld
**Hilfslinien zeigen**. Das Feld gilt nur für die Ansicht im Editor (es wird nicht gespeichert; Hinzufügen schaltet es
ein). Nach dem Löschen steht der Fokus auf **Löschen** der nächsten Zeile oder auf der Schaltfläche zum Hinzufügen. In
einem Layout, das Sie nicht ändern dürfen (oder bei gewählter Belegart), sind die Hilfslinien nur zu sehen.

### Probleme und Hinweise

Lehnt der Server das Layout ab, steht über den Einstellungen ein Hinweis **Dieses Layout lässt sich so nicht
übernehmen** mit den Punkten in Worten, und das Feld, das gemeint ist, ist markiert. Solange er offen ist, sperrt
er **Übernehmen**. Zum Beispiel:

- Die Akzentfarbe hat zu wenig Kontrast zu weißem Papier.
- Logo und Kontaktblock liegen am selben Platz, oder der Kontaktblock reicht ins Anschriftfenster (Form A).
- Eine Spalte der Tabelle fehlt oder steht doppelt.
- Ein Wert liegt außerhalb des erlaubten Bereichs.
- Eine Pflichtangabe fehlt: Der Name oder die Anschrift des Unternehmens (je nach Land auch die
  Firmenbuchnummer) muss auf dem Beleg stehen, in der Fußzeile, in der Absenderzeile oder im Briefkopf.
- Ein frei platziertes Element liegt nicht ganz im Briefkopf bzw. in der Fußzeile, oder es verdeckt eine
  Pflichtangabe. Der Briefkopf reicht von oben bis zur Absenderzeile (bei Form A 27 mm, bei Form B 45 mm), die Fußzeile
  umfasst die 45 mm über dem Seitenende.

Daneben gibt es **Hinweise** (**Hinweise zu diesem Layout**, gelb). Sie hindern **Übernehmen** nicht; sehen Sie in
der Vorschau nach, ob es so gewollt ist:

- **Zwei Elemente überlappen einander.**
- **Der Inhalt passt nicht ganz in den Rahmen**: Was nicht hineinpasst, wird nicht gedruckt. Der betroffene Rahmen
  trägt über der Vorschau die Marke **Text abgeschnitten**. Die Vorschau prüft die erfundenen Beispieltexte; welche
  Texte Ihr Beleg hat, zeigt sich erst beim Ausstellen.

**Beim Ausstellen** (Rechnung, Angebot, Neuausstellung; ein Stornobeleg übernimmt, was das Original bestätigt hat)
zeichnet MARIE den Beleg und prüft dabei, ob ein Text in einem frei platzierten Rahmen abgeschnitten würde. Ist das
so, fragt der Ausstellen-Dialog nach: **Der Text passt nicht in einen Rahmen des Layouts**. Sie können das Layout
ändern oder mit **Zur Kenntnis nehmen und ausstellen** trotzdem ausstellen; die Bestätigung steht danach wie die
anderen bestätigten Hinweise im Beleg.

### Ein Layout als Datei weitergeben

**Als Datei speichern** (je Zeile der Liste) lädt eine Datei mit dem Namen `<Name des Layouts>.marie-layout.json`
herunter: die aktuelle Version des Layouts mit ihren Bildern (Logo, Briefpapier, weitere Bilder). Bei **MARIE Standard**
ist das Logo das Ihrer Firmendaten. Die Datei enthält keine Daten Ihres Unternehmens: keine Firmendaten, Kontakte,
Personen und keine Kennungen aus Ihrer MARIE. **Eigene Schriften sind nicht Teil der Datei**, denn ob eine
Schriftdatei weitergegeben werden darf, ist eine Frage ihrer Lizenz, die MARIE nicht kennt. Die Datei nennt die Schrift
nur mit Namen und Schnitten.

**Layout aus Datei anlegen** (oben) fragt nach der Datei und, wenn Sie möchten, nach einem **Namen** (leer: der
Name aus der Datei). Das geht in derselben oder in einer anderen Firma oder MARIE-Installation:

- Es entsteht immer ein **neues** Layout als Version 1. Es wird nicht zum Standard, und kein vorhandenes Layout wird
  überschrieben. Heißt schon ein Layout so, hängt MARIE " (2)", " (3)" … an.
- Die Datei wird wie jede fremde Datei geprüft: Format und Version, jedes Bild (der Inhalt entscheidet, nicht die
  Angabe in der Datei; dieselben Grenzen für Größe und Bildpunkte wie beim Hochladen) und seine Prüfsumme, dann das
  Layout selbst mit den Pflichtangaben **Ihres** Unternehmens. Gibt es Fehler, legt MARIE nichts an und speichert
  keine Bilder; die offenen Punkte stehen im Dialog in den Worten des Editors. Hinweise (gelb) hindern das Anlegen nicht.
- Hat Ihre Firma eine eigene Schrift mit genau dem Namen aus der Datei, verwendet das Layout sie. Sonst nimmt es
  stattdessen **Inter** (eine Schrift der Überschriften entfällt, die Überschriften folgen dann der Grundschrift), und
  die Meldung nach dem Anlegen sagt es: „Die Schrift „X“ gibt es hier nicht; das Layout verwendet stattdessen Inter.“
  Laden Sie die Schrift unter **Eigene Schriften** hoch und wählen Sie sie im Layout.
- Nach dem Anlegen steht über der Liste der Name des neuen Layouts mit einem Link zum Editor.

**Das Dateiformat** (für Agenten und Werkzeuge): eine JSON-Datei in UTF-8 mit `format: "marie-layout"`,
`formatVersion: 1`, `exportedAt`, `name`, `layout` (die Layoutdaten wie `layout.get`), `files` (`logo`,
`letterPaper`, `letterPaperFollowing` und `extraImages` je Kennung des Elements; jede Datei ist
`{ mimeType, contentBase64, sha256 }`) und `fonts` (je Schrift `font:<Name>` mit `name` und `styles`; im Layout steht
`font:<Name>` statt `own:<id>`). Mehr steht nicht darin. MARIE lehnt Dateien anderer Formate oder Versionen ab
(`layout_file_unsupported`) und solche, die nicht lesbar sind, deren Aufbau nicht stimmt oder deren Bilder nicht zur
Prüfsumme passen (`layout_file_invalid`). Eine Datei darf bis zu 25 MB groß sein.

### Übernehmen, Verwerfen, Versionen

- **Übernehmen** speichert den Stand als neue **Version**. Der Knopf ist gesperrt, solange nichts geändert ist
  oder die letzte Prüfung Probleme meldet (Hinweise sperren ihn nicht). Hat das Layout inzwischen eine neuere Version (etwa weil ein Agent oder
  eine andere Person es geändert hat), meldet die Seite das; **Neu laden** holt den aktuellen Stand und verwirft
  Ihre Änderungen.
- Was Sie tippen, während **Übernehmen** oder **Wiederherstellen** noch läuft, bleibt erhalten; nur der Stand, der abgeschickt wurde, gilt danach als gespeichert. Schlägt das Speichern fehl, bleiben alle Änderungen stehen.
- **Verwerfen** setzt die Einstellungen auf die gespeicherte Version zurück.
- Wer die Seite mit nicht übernommenen Änderungen verlässt, wird vorher gefragt.
- Unter **Versionen** stehen alle Versionen mit Datum und der Angabe, ob eine Person oder ein Agent sie gemacht
  hat. **Wiederherstellen** bringt eine ältere Version als neue Version zurück; dabei prüft der Server sie noch
  einmal gegen das, was das Land heute verlangt, und kann sie ablehnen.
- Das mitgelieferte **MARIE Standard** öffnet nur zum Ansehen. **Kopie anlegen** macht daraus ein eigenes Layout
  mit dem Namen "MARIE Standard (Kopie)" und öffnet es.

## Für Agenten

`layout.list`, `layout.get`, `layout.options`, `layout.preview`, `layout.create`, `layout.update`,
`layout.rename`, `layout.set_standard`, `layout.restore_version`, `layout.delete`, `layout.export` (lesend; die Datei als `contentBase64`) und `layout.import` (legt aus einer solchen Datei ein neues Layout an; Antwort `created`, `layout`, `replacedFonts`, `problems`; bei Fehlern `created: false` und nichts angelegt). Ein Agent schreibt ohne
Freigabe, weil jede Version zurückgeholt werden kann und kein ausgestellter Beleg berührt wird. Das Logo eines
Layouts wird mit `organization_logo.store` abgelegt und mit `layout.update` (`logoFileId`) gesetzt; ein Briefpapier mit
`organization_logo.store` und `purpose: "letter_paper"` und mit `layout.update` (`letterPaperFileId`,
`letterPaperFollowingFileId`; die Einstellungen `letterPaper.followingPages` und `letterPaper.statesSeller` stehen in den
Layoutdaten). `layout.preview` nimmt die beiden Dateien ebenfalls und meldet `letterPaper: true`. Eigene Schriften:
`organization_logo.store` mit `purpose: "font"`, dann `font.create` (mit `licenceConfirmed`), `font.list`, `font.delete`; im Layout steht
die Schrift als `own:<id>` (`layout.options` listet sie). Zusätzliche Elemente stehen in den Layoutdaten unter `extras`; die Datei eines Bildes
wird mit `organization_logo.store` abgelegt und in `extraImageFileIds` (Kennung des Elements zur Datei) an `layout.update` und `layout.preview` gegeben
(ganze Liste ersetzt die der Version, weggelassen behält sie; Einträge ohne Bildelement werden verworfen); `layout.get` gibt sie zurück, Kopie und Wiederherstellen
übernehmen sie, `layout.options` nennt die Höchstzahl und die Bereiche. Hilfslinien stehen in den Layoutdaten unter `guides` (Liste von `{ axis: "vertical" | "horizontal", atMm }`, `layout.options` `ranges.guidesMax`, `guideXMm`, `guideYMm`); sie werden nicht gedruckt.

## Grenzen

- Frei positioniert werden nur Logo, Kontaktblock und Fußzeilenspalten; Absenderzeile, Anschriftfeld, Info-Block,
  Tabelle und Zahlungscode nicht. Abweichungen je Belegart gibt es nur für die Spalten der Tabelle; sichtbare Angaben im Info-Block und die Reihenfolge im Hauptteil
  sind nicht einstellbar ([ADR-0050](../adr/0050-document-layouts.md)).
- Eine Hinweis-Meldung über abgeschnittenen Text kennt die Vorschau nur für ihre Beispieltexte.
- Zusätzliche Elemente: höchstens 12; ein Text ist auf jedem Beleg gleich; ein Element am Ende des Belegs kann nur über Ort, Platz und Abstand gesetzt werden, nicht gezogen; kursiv gibt es nicht; die Vorschau prüft den Text nur gegen die Rahmengröße.
- Ein Rahmen kleiner als 24 Pixel auf dem Bildschirm ist nur für die Maus; die Tastatur hat dann die Felder.
- Hilfslinien: höchstens 50, nur A4, auf jeder Seite gleich; die Lineale gehören zur Seite und laufen beim Scrollen mit ihr mit; auf dem Telefon gibt es weder Lineale noch Ziehen (die Liste im Bereich geht).
- Die Vorschau einer Belegart ist aus erfundenen Positionen gezeichnet; sie zeigt nur, wie die Spalten stehen.
- Ein Briefpapier als PDF wird nicht angenommen; ein Bild mit mehr als 25 Millionen Bildpunkten oder mehr als 5 MB auch
  nicht. Die Prüfung der Pflichtangaben hängt an Ihrer Bestätigung; ob das Papier sie wirklich trägt, sieht MARIE nicht.
  Jeder ausgestellte Beleg enthält das Bild noch einmal in seinem PDF (die Datei wird größer).
- Eigene Schriften: variable Schriften und Sammlungen werden nicht angenommen; kursiv gibt es nur in der Beschreibung einer Position; eine Schrift lässt sich nach dem Anlegen nicht ändern (legen Sie sie neu an); MARIE prüft die Zeichen Latein, Latein erweitert, Griechisch und Kyrillisch, mehr nicht.
- Eine Layout-Datei enthält keine eigenen Schriften; ein Layout aus einer Datei kann mit Inter statt der gewünschten Schrift entstehen. Ein Layout lässt sich nur als ganze Datei weitergeben (nicht nur seine Bilder), und ein Name-Treffer bei der Schrift gilt ohne Rücksicht auf den Inhalt der Schriftdatei.
- Ein eben hochgeladenes Logo zeigt die Seite aus der gewählten Datei an; der Server liefert ein Logo erst aus,
  wenn eine gespeicherte Version es nennt.
- Die Seite wurde noch nicht von Ihnen geprüft; die Schriftenliste und die Pflichtangaben stehen im ADR zur Prüfung.

## Siehe auch

- [einstellungen.md](einstellungen.md): Meine Firma, Logo, Zahlen mit Code
- [rechnungen.md](rechnungen.md), [angebote.md](angebote.md)
- [ADR-0050](../adr/0050-document-layouts.md)

## Layout je Kontakt

Auf der Seite eines Kontakts können Sie unter **Layout für Belege an diesen Kontakt** ein eigenes Layout für alle neuen Rechnungen und Angebote an diesen Kontakt festlegen; im Beleg steht dann als erste Wahl bei **Layout** „Vom Kontakt (…)“. Die Reihenfolge: das Layout, das Sie im Beleg wählen, geht vor dem Layout, mit dem ein erneut geöffneter Beleg ausgestellt wurde, dieses vor dem Layout des Kontakts, und dieses vor dem Standard-Layout ([Kontakte](kontakte.md)).
