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
| **Suchen** (Feld mit Lupe) | Sucht nach Name oder UID-Nummer des Kontakts und nach Name, Abteilung oder E-Mail-Adresse seiner [Ansprechpersonen](#ansprechpersonen) (archivierte zählen nicht); die Liste folgt dem Tippen nach einer kurzen Pause. |
| **Anzeigen**: **Alle**, **Kunden**, **Lieferanten** | Zeigt nur Kunden oder nur Lieferanten. |
| **Archivierte anzeigen** | Nimmt archivierte Kontakte mit in die Liste; sie tragen den Zusatz "archiviert". |
| **Archivieren** / **Wiederherstellen** | Pro Zeile: archiviert den Kontakt oder holt ihn zurück. |
| **Weitere laden** | Lädt die nächsten 50, wenn die Liste länger ist; am Ende der Liste kommen sie auch von selbst. |
| **Neuer Kontakt** | Öffnet das Formular (nur mit Schreibrecht). |

Findet die Liste nichts, steht **Keine Kontakte gefunden**.

### Die Liste sortieren

Die Liste ist anfangs nach dem Namen geordnet, von A bis Z. Die Spaltenköpfe **Name**, **UID-Nummer** und **Ort** sind Schaltflächen:
Ein Klick sortiert aufsteigend danach, ein zweiter Klick auf denselben Kopf kehrt die Richtung um; ein Pfeil zeigt, wonach und wie herum
sortiert ist. Kontakte ohne UID-Nummer oder ohne Ort stehen dann in jeder Richtung am Ende. Die Wahl steht in der Adresse (`sort` und
`order`); Suche und **Anzeigen** bleiben beim Sortieren, wie sie sind.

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
   | **E-Rechnung**, **Art der Adresse** | Zu welcher Art die Adresse für E-Rechnungen gehört: **E-Mail** (Voreinstellung), **Leitweg-ID**, **Österreichische UID-Nummer**, **Deutsche Umsatzsteuer-Identifikationsnummer** oder **GLN**. |
   | **E-Rechnung**, **Adresse für E-Rechnungen** | Die Adresse, an die dieser Kunde E-Rechnungen haben möchte. Bei der Art E-Mail muss es eine E-Mail-Adresse sein. Die **E-Mail-Adresse** weiter oben bleibt die allgemeine Adresse des Kontakts. |
   | **E-Rechnung**, **Referenz des Kunden** | Was der Kunde auf jeder Rechnung genannt haben möchte, etwa Leitweg-ID, Kostenstelle oder Lieferantennummer. |
   | **Notizen** | Freier Text, bis 2000 Zeichen. |

   Die Adresse und die Referenz stehen auf neuen Rechnungen und in der E-Rechnung
   ([Rechnungen](rechnungen.md#ansprechperson-und-ihre-referenz)). Ist die Adresse eine E-Mail-Adresse, schlägt der
   [Versand per E-Mail](versand-per-e-mail.md#wer-vorgeschlagen-wird) sie für Rechnungen zuerst vor.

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

## Ansprechpersonen

Ein Unternehmen hat oft mehrere Menschen, mit denen Sie arbeiten: eine Person bestellt, eine andere
bekommt die Rechnung. Sie stehen als **Ansprechpersonen** beim Kontakt und sind keine eigenen
Kontakte: Sie erscheinen nicht in der Liste und haben keine Anschrift, UID-Nummer oder
Zahlungsbedingungen. Jeder Kontakt kann Ansprechpersonen haben, auch ein Lieferant und auch eine
Person. Wer selbst Ihre Kundin oder Ihr Kunde ist, bleibt ein eigener Kontakt.

Den Abschnitt gibt es auf der Seite eines gespeicherten Kontakts, über den Stammdaten. Er zeigt je
Eintrag Name oder Abteilung, Funktion, E-Mail-Adresse, Telefon, **Standard für: …** und die Notiz.

| Bedienelement | Wirkung |
|---|---|
| **Neue Ansprechperson** | Öffnet das Formular: **Name**, **Abteilung** (eines von beiden muss ausgefüllt sein, etwa „Buchhaltung“ für ein gemeinsames Postfach), **Funktion**, **E-Mail-Adresse**, **Telefon**, **Standardmäßig verwenden für** (**Rechnungen**, **Angebote**) und **Notizen**. |
| **Bearbeiten** | Ändert den Eintrag. |
| **Archivieren** / **Wiederherstellen** | Archivierte Einträge sieht man nur mit **Archivierte anzeigen**; die Suche der Kontaktliste findet sie nicht. |
| **Löschen** | Löscht den Eintrag nach einer Rückfrage endgültig. |

Im Entwurf einer [Rechnung](rechnungen.md#ansprechperson-und-ihre-referenz) oder eines [Angebots](angebote.md)
wählen Sie eine Ansprechperson; sie steht dann als „z. Hd.“ auf dem Beleg. Die Häkchen **Rechnungen** und
**Angebote** wählen im Beleg niemanden aus; sie bestimmen, wen der
[Versand per E-Mail](versand-per-e-mail.md#wer-vorgeschlagen-wird) vorschlägt. Eine Ansprechperson, die ein Entwurf oder
ein ausgestellter Beleg nennt, lässt sich nicht löschen, nur archivieren.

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

- Personen einer Firma und weitere Adressen kommen als [Ansprechpersonen](#ansprechpersonen)
  ([Einzelheiten](import-sevdesk.md#personen-einer-firma-und-weitere-adressen)).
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
- `contact.get` liest einen Kontakt samt seinen nicht archivierten Ansprechpersonen.
- `contact_person.list` liest die Ansprechpersonen eines Kontakts, auf Wunsch auch archivierte.
- `contact_person.create`, `contact_person.update`, `contact_person.archive`, `contact_person.restore`
  und `contact_person.delete` legen an, ändern, archivieren, holen zurück und löschen. Im Protokoll
  stehen dabei nur Kennungen und die Namen der geänderten Felder.
- `contact.create` legt einen Kontakt an, `contact.update` ändert ihn.
- `contact.archive` archiviert oder stellt wieder her.
- `contact.import` legt einen Kontakt aus einem alten System an (Importlauf, nicht umkehrbar).
- `identifier.check` prüft das Format einer UID-Nummer oder Steuernummer.

Siehe [befehle/contact.md](befehle/contact.md), [befehle/contact_person.md](befehle/contact_person.md) und
[befehle/identifier.md](befehle/identifier.md).

## Grenzen

- Es gibt keine Verknüpfung zwischen Kontakten. Beim Import aus sevdesk wird eine Person eines
  Unternehmens ein eigener Kontakt, keine Ansprechperson.
- Die Formatprüfung der UID-Nummer fragt nicht online nach (kein VIES).
- Beim Import fehlt das Land (siehe oben); in der Importvorschau gibt es noch keine Zuordnung der
  Länder.
- Der Import wurde mit einem echten Export noch nicht angewendet.

## Siehe auch

- [rechnungen.md](rechnungen.md), [angebote.md](angebote.md), [artikel.md](artikel.md),
  [einstellungen.md](einstellungen.md), [import-sevdesk.md](import-sevdesk.md)
- [ADR-0022](../adr/0022-open-years-from-another-system.md) (Kontakte beim Import)
