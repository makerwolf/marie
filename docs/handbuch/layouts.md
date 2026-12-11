# Layouts

Ein **Layout** bestimmt, wie Ihre Rechnungen, Angebote und Stornobelege aussehen: Schrift, Farbe, Briefkopf,
Anschriftfeld, Positionstabelle und Fußzeile. Was auf dem Beleg steht, ändert ein Layout nicht. Ausgestellte
Belege behalten das Layout, mit dem sie ausgestellt wurden; ein neues Layout betrifft nur Belege, die Sie danach
ausstellen. Die Vorschau eines Entwurfs folgt dem Standard-Layout.

Ändern dürfen Sie Layouts mit dem Recht, Rechnungen zu bearbeiten (wie bei **Meine Firma**); wer nur lesen darf,
sieht die Seiten gesperrt. Die Befehle stehen unter [befehle/layout.md](befehle/layout.md).

## Wo Sie es finden

- **Einstellungen**, Karte **Layouts**, Schaltfläche **Layouts öffnen**.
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
| **Löschen** | Fragt vorher nach. Das Standard-Layout und **MARIE Standard** lassen sich nicht löschen; machen Sie zuerst ein anderes Layout zum Standard. |

## Der Editor

Auf einem breiten Bildschirm stehen die Einstellungen links und die Vorschau rechts, auf dem Telefon die
Einstellungen mit der Vorschau darunter. Jede Einstellung ist ein beschriftetes Feld und mit der Tastatur
erreichbar; gezogen wird nichts.

Die Einstellungen sind in Gruppen geordnet:

| Gruppe | Einstellungen |
|---|---|
| **Seite** | **Seitenrand links und rechts (mm)** |
| **Schrift und Farbe** | **Grundschrift**, **Schrift der Überschriften** (oder **wie die Grundschrift**), **Schriftgröße (pt)**, **Akzentfarbe** als Farbwähler und als Farbwert `#rrggbb`. Unter der Schrift steht, für welche Schriftzeichen sie Zeichen hat (Latein, Griechisch, Kyrillisch). Unter der Farbe steht der Kontrast zu weißem Papier und der verlangte Mindestwert. |
| **Briefkopf** | **Logo hochladen** (PNG oder JPEG), **Logo entfernen**, **Platz des Logos**, **Breite** und **Höhe des Logos (mm)**, Kontaktblock zeigen und sein **Platz** |
| **Anschriftfeld** | **Form** (A oder B), **Fenster des Umschlags** (links oder rechts), **Absenderzeile**, **Falzmarken** |
| **Positionstabelle** | Welche der Spalten **Position** und **Einheit** gezeigt werden, und die Reihenfolge der Spalten mit den Knöpfen **nach vorn** und **nach hinten**. Beschreibung, Menge, Einzelpreis, Steuersatz und Betrag stehen immer in der Tabelle. |
| **Zahlen mit Code** | **Platz des Zahlungscodes** (links oder rechts). Ob der Code gedruckt wird, entscheiden Sie bei **Meine Firma** und je Rechnung. |
| **Fußzeile** | Eine bis vier Spalten. In jeder Spalte steht eine Reihe von Einträgen: eine Angabe aus Ihren Firmendaten (zum Beispiel **UID-Nummer**, **IBAN**) oder freier Text (bis 200 Zeichen). Jeder Eintrag lässt sich mit Knöpfen nach oben, nach unten, in die Spalte davor oder danach verschieben und entfernen. Dazu **Fußzeile auf jeder Seite** und **Seitenzahlen zeigen**. |
| **Folgeseiten** | **Kleines Logo im Kopf der Folgeseiten** |

Alle Grenzen (Seitenrand, Schriftgröße, Logogröße, Zahl der Fußzeilenspalten) und die Liste der Schriften
liefert der Server; die Seite rechnet sie nicht selbst nach.

Das **Logo** gehört zum Layout und wird erst mit **Übernehmen** gespeichert. Ein Layout ohne Logo druckt den
Namen des Unternehmens in den Briefkopf. Das Logo bei **Meine Firma** ist das Logo von **MARIE Standard** und
das vorgewählte eines neuen Layouts.

### Vorschau

Die Vorschau ist das echte PDF, so wie der Server es zeichnet, mit Ihren Firmendaten und erfundenen Empfängern
und Positionen, als Entwurf gekennzeichnet. Sie wird kurz (etwa 0,4 Sekunden) nach der letzten Änderung neu
gezeichnet; bis dahin und solange das Layout Probleme hat, bleibt die letzte gültige Seite stehen. Über der
Vorschau wählen Sie das **Beispiel**: **Kurze Rechnung**, **Mehrere Seiten**, **Mit Rabatt und Anzahlung**,
**Mit Zahlen mit Code**, **Langer Empfängername**, **Angebot**. Die Sprache der Vorschau folgt der Sprache der
Oberfläche.

### Rahmen und Ziehen

Auf einem breiten Bildschirm liegen über der Vorschau **Rahmen** um die Elemente der Seite (Schalter **Rahmen
zeigen** über der Vorschau; ausgeschaltet sehen Sie die nackte Seite). Fahren Sie mit der Maus über einen Rahmen,
erscheint sein Name; ein Klick springt zur passenden Gruppe der Einstellungen.

Gezogen werden können:

- **Logo** (bei einem Layout ohne Logo der Firmenname): waagerecht an den Platz links, Mitte oder rechts. Beim
  Ziehen zeigen gestrichelte Zonen die erlaubten Plätze, der nächste ist hervorgehoben. Der Griff an der unteren
  rechten Ecke ändert Breite und Höhe in Millimetern, innerhalb der Grenzen des Layouts (bei Form A mit der
  größten Logohöhe dieser Form); das Seitenverhältnis bleibt, mit gehaltener Umschalttaste ändern Sie beides
  getrennt. Die Vorschau zieht dabei mit.
- **Kontaktblock** und **Zahlungscode**: auf die andere Seite (links oder rechts).
- **Fußzeilenspalten**: waagerecht, um die Reihenfolge der Spalten zu ändern.

**Anschriftfeld** und **Absenderzeile** tragen ein Schloss und sind nicht ziehbar: Ihre Lage folgt dem Fenster des
Kuverts; Form und Seite stellen Sie in der Gruppe „Anschriftfeld“ ein.

Beim Ziehen folgt ein Umriss dem Zeiger; erst beim Loslassen ändert sich das Layout, als eine Änderung (**Verwerfen**
nimmt sie zurück). **Escape** bricht das Ziehen ab. Auf dem Telefon gibt es weder Rahmen noch Ziehen.

Alles, was sich ziehen lässt, geht auch in den Feldern der Einstellungen, mit der Tastatur: Platz des Logos, Breite
und Höhe, Platz des Kontaktblocks, Platz des Zahlungscodes und bei der Fußzeile die Pfeiltasten-Schaltflächen
„Spalte nach links / rechts“. Belegen Sie den Platz des Logos mit dem Platz des Kontaktblocks, meldet das Layout
einen Konflikt; ändern Sie dann einen der beiden.

### Probleme

Lehnt der Server das Layout ab, steht über den Einstellungen ein Hinweis **Dieses Layout lässt sich so nicht
übernehmen** mit den Punkten in Worten, und das Feld, das gemeint ist, ist markiert. Zum Beispiel:

- Die Akzentfarbe hat zu wenig Kontrast zu weißem Papier.
- Logo und Kontaktblock liegen am selben Platz, oder der Kontaktblock reicht ins Anschriftfenster (Form A).
- Eine Spalte der Tabelle fehlt oder steht doppelt.
- Ein Wert liegt außerhalb des erlaubten Bereichs.
- Eine Pflichtangabe fehlt: Der Name oder die Anschrift des Unternehmens (je nach Land auch die
  Firmenbuchnummer) muss auf dem Beleg stehen, in der Fußzeile, in der Absenderzeile oder im Briefkopf.

### Übernehmen, Verwerfen, Versionen

- **Übernehmen** speichert den Stand als neue **Version**. Der Knopf ist gesperrt, solange nichts geändert ist
  oder die letzte Prüfung Probleme meldet. Hat das Layout inzwischen eine neuere Version (etwa weil ein Agent oder
  eine andere Person es geändert hat), meldet die Seite das; **Neu laden** holt den aktuellen Stand und verwirft
  Ihre Änderungen.
- **Verwerfen** setzt die Einstellungen auf die gespeicherte Version zurück.
- Wer die Seite mit nicht übernommenen Änderungen verlässt, wird vorher gefragt.
- Unter **Versionen** stehen alle Versionen mit Datum und der Angabe, ob eine Person oder ein Agent sie gemacht
  hat. **Wiederherstellen** bringt eine ältere Version als neue Version zurück; dabei prüft der Server sie noch
  einmal gegen das, was das Land heute verlangt, und kann sie ablehnen.
- Das mitgelieferte **MARIE Standard** öffnet nur zum Ansehen. **Kopie anlegen** macht daraus ein eigenes Layout
  mit dem Namen "MARIE Standard (Kopie)" und öffnet es.

## Für Agenten

`layout.list`, `layout.get`, `layout.options`, `layout.preview`, `layout.create`, `layout.update`,
`layout.rename`, `layout.set_standard`, `layout.restore_version`, `layout.delete`. Ein Agent schreibt ohne
Freigabe, weil jede Version zurückgeholt werden kann und kein ausgestellter Beleg berührt wird. Das Logo eines
Layouts wird mit `organization_logo.store` abgelegt und mit `layout.update` (`logoFileId`) gesetzt.

## Grenzen

- Nichts wird frei positioniert; gezogen wird an Plätze (links, Mitte, rechts) und Zahlen in Millimetern. Freie Positionen und Abweichungen je Belegart sind spätere Schritte
  ([ADR-0050](../adr/0050-document-layouts.md)).
- Ein Entwurf kann kein Layout wählen; er folgt dem Standard.
- Ein eben hochgeladenes Logo zeigt die Seite aus der gewählten Datei an; der Server liefert ein Logo erst aus,
  wenn eine gespeicherte Version es nennt.
- Die Seite wurde noch nicht von Ihnen geprüft; die Schriftenliste und die Pflichtangaben stehen im ADR zur Prüfung.

## Siehe auch

- [einstellungen.md](einstellungen.md): Meine Firma, Logo, Zahlen mit Code
- [rechnungen.md](rechnungen.md), [angebote.md](angebote.md)
- [ADR-0050](../adr/0050-document-layouts.md)
