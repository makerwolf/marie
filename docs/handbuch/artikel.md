# Artikel

Der Artikelstamm sammelt Ihre Leistungen und Waren als Vorlagen für Positionen in Rechnungen und
Angeboten. Eine Position übernimmt die Werte des Artikels und lässt sich danach frei ändern; ein
späterer Preis ändert keine bestehende Rechnung.

## Wo Sie es finden

- Navigation: **Artikel**, Gruppe "Aufzeichnungen" (nur mit dem Recht, Artikel zu lesen).
- Adressen: `/items` (Liste), `/items/new` (neuer Artikel), `/items/<Kennung>` (ein Artikel).
- Tastenkürzel: `g` dann `t`.

Wer Artikel nur ansehen darf, sieht die Seiten ohne die Schaltflächen zum Ändern ("Sie dürfen Artikel
ansehen, aber nicht ändern.").

## Die Liste

Die Seite **Artikel** zeigt eine Tabelle mit **Nummer**, **Bezeichnung**, **Einheit**, **Preis netto** und
den Aktionen.

| Bedienelement | Wirkung |
|---|---|
| **Suchen** (Feld mit Lupe) | Sucht in Nummer, Bezeichnung und Text der Beschreibung. |
| **Anzeigen**: **Aktive**, **Archivierte** | Zeigt entweder die aktiven oder die archivierten Artikel, nie beide zugleich. |
| **Archivieren** / **Wiederherstellen** | Pro Zeile: nimmt den Artikel aus dem Angebot oder holt ihn zurück. |
| **Mehr anzeigen** | Lädt die nächsten 50; am Ende der Liste kommen sie auch von selbst. |
| **Neuer Artikel** | Öffnet das Formular (nur mit Schreibrecht). |

Die Bezeichnung ist ein Link auf die Seite des Artikels. Ist die Liste leer, sagt die Seite **Keine Artikel
gefunden** beziehungsweise **Keine archivierten Artikel**.

## Artikel anlegen oder ändern

1. Wählen Sie **Neuer Artikel** (oder öffnen Sie einen Artikel aus der Liste).
2. Füllen Sie das Formular **Daten des Artikels**:

   | Feld | Bedeutung |
   |---|---|
   | **Bezeichnung** | Pflichtfeld, eine Zeile, bis 300 Zeichen. |
   | **Artikelnummer** | Optional, höchstens 50 Zeichen; jede Nummer gibt es nur einmal. |
   | **Beschreibung** | Optional, bis 4 000 Zeichen, gestaltbar wie in der Rechnung (fett, kursiv, unterstrichen, Größe, Farbe, Listen; siehe [Rechnungen](rechnungen.md)). Steht in der Position unter der Bezeichnung. |
   | **Einheit** | Voreinstellung: **Stück**. Die Liste und die Einheit **Eigene** mit einem selbst gewählten Namen erklärt [Rechnungen](rechnungen.md#einheiten). |
   | **Preis netto** | Pflichtfeld: der Nettopreis je Einheit. In einer Rechnung mit Bruttopreisen rechnet MARIE ihn mit dem Steuersatz der Position um. |
   | **Erlöskonto** | Optional; ohne Auswahl gilt das **Standardkonto**. Nur sichtbar mit dem Recht, das Hauptbuch zu lesen. |
   | **Bevorzugter Steuercode** | Optional. Gilt nur, wenn MARIE ihn für Kunde und Datum anbietet; sonst bestimmt MARIE den Code. Nur sichtbar mit dem Recht, das Hauptbuch zu lesen. |

3. **Speichern**. Auf der Seite eines vorhandenen Artikels meldet MARIE **Der Artikel ist
   gespeichert.**

Preise stehen immer in der Grundwährung der Organisation.

Wurde der Artikel inzwischen von jemand anderem geändert (zum Beispiel von einem Agenten), lehnt MARIE
das Speichern ab und bietet **Aktuelle Fassung laden** an; danach wiederholen Sie Ihre Änderung.

## Archivieren, wiederherstellen, löschen

- **Archivieren** nimmt den Artikel aus dem Angebot: Neue Positionen können ihn nicht mehr wählen.
  Bestehende Positionen, die ihn schon haben, bleiben unberührt. **Wiederherstellen** macht das
  rückgängig.
- Auf der Seite eines Artikels steht der Abschnitt **Löschen** mit **Artikel löschen**. Das geht nur,
  solange keine Rechnung und kein Angebot den Artikel benutzt; dann fragt MARIE nach ("Soll … endgültig
  gelöscht werden? Das lässt sich nicht rückgängig machen.") und löscht mit **Endgültig löschen**.
  Ein benutzter Artikel lässt sich nur archivieren.

## Artikel in einer Position wählen

In einer Rechnung oder einem Angebot ([rechnungen.md](rechnungen.md), [angebote.md](angebote.md))
sucht das Feld **Bezeichnung** einer Position beim Tippen in den aktiven Artikeln, nach Nummer,
Bezeichnung und Text der Beschreibung. Unter dem Feld erscheint eine Liste.

1. Tippen Sie einen Teil der Nummer, der Bezeichnung oder des Texts.
2. Mit `↓` und `↑` wählen Sie einen Eintrag, `Eingabe` übernimmt ihn, `Esc` schließt die Liste,
   `Tab` verlässt das Feld, ohne etwas zu wählen. `Eingabe` wählt nur einen Eintrag, der wirklich
   angezeigt wird; solange die Artikel noch laden, sagt die Liste es und `Eingabe` behält Ihren Text.
3. MARIE übernimmt Bezeichnung und Beschreibung, Einheit, Preis, Erlöskonto und die Verbindung zum
   Artikel. Den bevorzugten Steuercode übernimmt es nur, wenn der Steuerrechner ihn für diese
   Position vorschlägt. Bei einer Rechnung mit Bruttopreisen rechnet MARIE den Preis mit dem Satz
   der Position um; steht noch kein Satz fest, bleibt das Preisfeld, wie es ist.
4. Danach ändern Sie die Position wie jede andere.

Freier Text bleibt möglich: Passt kein Artikel, erscheint keine Liste und `Eingabe` macht einen
Zeilenumbruch wie sonst.

Ein archivierter Artikel lässt sich in einer neuen Position nicht wählen ("Dieser Artikel ist
archiviert. Stellen Sie ihn wieder her, um ihn zu verwenden."). Eine bestehende Position darf einen
Artikel behalten, der später archiviert wurde.

## Artikel aus sevdesk übernehmen

Beim [Import](import-sevdesk.md) wird jedes Teil ("Part") des Exports zu einem Artikel. Übernommen
werden Nummer, Name als Bezeichnung, Text als Beschreibung (Gestaltung aus dem alten System wird
übersetzt; was MARIE nicht kennt, etwa Links oder Bilder, wird zu Text oder entfällt), Einheit, Nettopreis und der Stand (aktiv oder
archiviert). Eine Einheit, die MARIE nicht hat, kommt mit ihrem Namen als eigene Einheit (bis 20 Zeichen, sonst **Stück**). Steuercode und Konto werden nicht gesetzt. Rechnungspositionen, die im alten System ein
Teil verwenden, bekommen die Verbindung zum Artikel. Ein Artikel, den MARIE schon angelegt hat,
bleibt unberührt; ein geändertes Teil in einem späteren Export wird gezählt, aber nicht angewendet.
Eine mehrfach vergebene Nummer behält das erste Teil; die anderen kommen ohne Nummer.

## Für Agenten

- `item.list` und `item.get` lesen Artikel (`item.get` sagt auch, ob er benutzt wird).
- `item.create` legt einen Artikel an, `item.update` ändert ihn (mit `expectedVersion`).
- `item.archive` und `item.restore` archivieren und holen zurück.
- `item.delete` löscht einen unbenutzten Artikel.
- `item.import` legt einen Artikel aus einem alten System an (Importlauf, nicht umkehrbar).

Siehe [befehle/item.md](befehle/item.md).

## Grenzen

- Die Liste in einer Position liest die ersten 200 aktiven Artikel.
- Die Liste der Seite filtert archivierte Artikel je Seite im Browser.
- Die Auswahl in einer Position wurde nicht auf einem Telefon angesehen.
- Der Import hat einen echten Export noch nicht gesehen; Steuersatz, Kategorie, Einkaufspreis und
  Bild eines Teils werden nicht übernommen, der Artikel behält später keine Verbindung zum Teil.

## Siehe auch

- [rechnungen.md](rechnungen.md), [angebote.md](angebote.md), [kontakte.md](kontakte.md),
  [import-sevdesk.md](import-sevdesk.md)
- [ADR-0036](../adr/0036-items-catalogue.md)
