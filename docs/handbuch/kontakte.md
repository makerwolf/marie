# Kontakte

Hier führen Sie Ihre Kundinnen, Kunden und Lieferanten. Ein Kontakt wird für Rechnungen und Angebote
gebraucht; wer einmal in einer Rechnung vorkommt, wird nie gelöscht, sondern nur archiviert.

## Wo Sie es finden

- Navigation: **Kontakte**, Gruppe "Aufzeichnungen".
- Adressen: `/contacts` (Liste), `/contacts/new` (neuer Kontakt), `/contacts/<Kennung>` (ein Kontakt).
- Tastenkürzel: `g` dann `k`.

Kontakte können auch direkt in einer Rechnung angelegt werden (siehe [rechnungen.md](rechnungen.md)).
Wer nur lesen darf, sieht die Liste und die Kontakte, aber ohne die Schaltflächen zum Ändern.

## Die Liste

Die Seite **Kontakte** zeigt die Liste ("Ihre Kundinnen, Kunden und Lieferanten …") mit den Spalten
**Name**, **UID-Nummer**, **Ort** (Ort und Land), **Rolle** (**Kunde**, **Lieferant** oder beides)
und, mit Schreibrecht, den Aktionen. Der Name ist ein Link auf den Kontakt.

| Bedienelement | Wirkung |
|---|---|
| **Suchen** (Feld mit Lupe) | Sucht nach Name oder UID-Nummer; die Liste folgt dem Tippen nach einer kurzen Pause. |
| **Anzeigen**: **Alle**, **Kunden**, **Lieferanten** | Zeigt nur Kunden oder nur Lieferanten. |
| **Archivierte anzeigen** | Nimmt archivierte Kontakte mit in die Liste; sie tragen den Zusatz "archiviert". |
| **Archivieren** / **Wiederherstellen** | Pro Zeile: archiviert den Kontakt oder holt ihn zurück. |
| **Weitere laden** | Lädt die nächsten 50, wenn die Liste länger ist; am Ende der Liste kommen sie auch von selbst. |
| **Neuer Kontakt** | Öffnet das Formular (nur mit Schreibrecht). |

Findet die Liste nichts, steht **Keine Kontakte gefunden**.

## Kontakt anlegen

1. Wählen Sie **Neuer Kontakt**.
2. Wählen Sie die **Art des Kontakts**: **Unternehmen** oder **Person**. MARIE merkt sich die letzte
   Wahl für den nächsten neuen Kontakt.
3. Setzen Sie **Handelt als Unternehmer**, wenn der Kontakt Unternehmer ist. Das entscheidet über die
   Steuerregeln der Rechnung. Das Feld folgt der Art (Unternehmen: ja, Person: nein), bis Sie es
   selbst ändern; ein Einzelunternehmer ist eine Person und zugleich Unternehmer.
4. Tragen Sie den **Namen** ein (Pflichtfeld), die Anschrift (**Straße und Hausnummer**,
   **Adresszusatz**, **Postleitzahl**, **Ort**, **Land**), **UID-Nummer**, **E-Mail-Adresse** und
   **Telefon**.
5. Unter **Dieser Kontakt ist** setzen Sie **Kunde** und/oder **Lieferant**.
6. Optional:

   | Feld | Bedeutung |
   |---|---|
   | **Zahlungsziel in Tagen** | Ganze Zahl von 0 bis 365, gilt für neue Rechnungen an diesen Kontakt; leer: der Wert aus [Meine Firma](einstellungen.md). |
   | **Sprache der Dokumente** | **Deutsch (Standard)**, **Deutsch** oder **Englisch**: die Sprache, in der Rechnungen an diesen Kontakt geschrieben werden. |
   | **Layout für Belege an diesen Kontakt** | Nur sichtbar, wenn Sie mindestens ein eigenes [Layout](layouts.md) haben. **Standard (…)** folgt dem Standard-Layout Ihrer Firma; sonst **MARIE Standard** oder eines Ihrer Layouts. Neue Rechnungen und Angebote für diesen Kontakt verwenden es, solange Sie im Beleg kein anderes Layout wählen. Wurde das Layout gelöscht, gilt wieder der Standard, und die Seite weist darauf hin. |
   | **Einverständnis zu elektronischen Rechnungen liegt vor** | MARIE hält das Einverständnis nur fest; ist es gesetzt, kommt ein Datum **Einverständnis seit** dazu. |
   | **Notizen** | Freier Text, bis 2000 Zeichen. |

7. **Speichern**. MARIE öffnet danach den Kontakt.

## Kontakt ansehen und ändern

Die Seite eines Kontakts zeigt oben **Rechnungen an diesen Kontakt** (Nummer, Datum, Stand, Brutto,
Offen) und darunter, was offen ist ("… Rechnungen offen: …"). Weiter unten stehen die **Stammdaten**
im selben Formular; **Speichern** meldet **Gespeichert.**

Über der Seite stehen **Neue Rechnung** (legt einen Rechnungsentwurf für diesen Kontakt an, nur für
nicht archivierte Kontakte und mit dem Recht für Rechnungen), **Archivieren** oder **Wiederherstellen**
und **Zu den Kontakten**.

Ein archivierter Kontakt bleibt in alten Rechnungen und Belegen stehen, wird aber für neue nicht mehr
angeboten. **Wiederherstellen** macht das rückgängig. Gelöscht wird ein Kontakt nie.

## Prüfung der UID-Nummer

Unter dem Feld **UID-Nummer** prüft MARIE beim Tippen das Format:

- **Format geprüft.**: Die Nummer hat die Form einer UID-Nummer des Landes. Gegebenenfalls steht ein
  weiterer Hinweis dabei.
- **Format nicht erkannt.**: Die Nummer passt nicht; MARIE sagt, woran es liegt.

MARIE prüft nur das Format. Es fragt nicht beim Amt nach, ob die Nummer vergeben ist, und sagt
deshalb nie "gültig". Der Hinweis hindert das Speichern nicht. Dasselbe gilt für die UID-Nummer und
die Steuernummer in [Meine Firma](einstellungen.md). Mit dem Befehl `identifier.check` kann ein Agent
dieselbe Prüfung machen.

## Kontakte aus sevdesk übernehmen

Beim [Import aus sevdesk](import-sevdesk.md) kommen alle Kontakte des Exports mit, unabhängig davon,
ob eine Rechnung sie benutzt. Sie sind danach gewöhnliche Kontakte: Sie können sie ändern,
archivieren und verwenden. Dazu gilt:

- Ein späterer Import mit einem neueren Export fügt neue Kontakte hinzu und überschreibt nie einen
  Kontakt, den MARIE schon angelegt hat; ein Kontakt, den Sie selbst angelegt haben, wird nie
  angetastet oder zusammengelegt.
- Das **Land** kommt nicht mit: Der Export enthält nur einen Verweis, den MARIE nicht auflöst, und
  MARIE rät das Land nicht aus der Postleitzahl. Tragen Sie das Land selbst ein, bevor eine Rechnung
  davon abhängt.
- Alle Kontakte kommen als **Kunde** an; die Kategorie des alten Systems geht nicht mit. Korrigieren
  Sie Lieferanten von Hand.
- Eine UID-Nummer, die MARIEs Formatprüfung ablehnt, wird nicht übernommen.
- Das Einverständnis zu elektronischen Rechnungen, die Sprache und die Notizen bleiben bei den
  Voreinstellungen.
- Gleiche Namen oder UID-Nummern zweier Kontakte werden nicht zusammengelegt, sondern im Bericht
  gezählt.

Der Befehl dafür heißt `contact.import`; er braucht das Recht für den Import und ist nicht
umkehrbar.

## Für Agenten

- `contact.list` liest Kontakte (Suche, Rolle, archivierte, seitenweise).
- `contact.get` liest einen Kontakt.
- `contact.create` legt einen Kontakt an, `contact.update` ändert ihn (mit `expectedVersion`).
- `contact.archive` archiviert oder stellt wieder her.
- `contact.import` legt einen Kontakt aus einem alten System an (Importlauf, nicht umkehrbar).
- `identifier.check` prüft das Format einer UID-Nummer oder Steuernummer.

Siehe [befehle/contact.md](befehle/contact.md) und [befehle/identifier.md](befehle/identifier.md).

## Grenzen

- Es gibt keine Verknüpfung zwischen Kontakten: Eine Person eines Unternehmens ist ein Kontakt für
  sich.
- Die Formatprüfung der UID-Nummer fragt nicht online nach (kein VIES).
- Beim Import fehlt das Land (siehe oben); in der Importvorschau gibt es noch keine Zuordnung der
  Länder.
- Der Import wurde mit einem echten Export noch nicht angewendet.

## Siehe auch

- [rechnungen.md](rechnungen.md), [angebote.md](angebote.md), [artikel.md](artikel.md),
  [einstellungen.md](einstellungen.md), [import-sevdesk.md](import-sevdesk.md)
- [ADR-0022](../adr/0022-open-years-from-another-system.md) (Kontakte beim Import)
