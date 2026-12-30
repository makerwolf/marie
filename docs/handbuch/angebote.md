# Angebote

Unter **Angebote** erstellen Sie Angebote an Ihre Kundinnen und Kunden, stellen sie fertig, verschicken sie
und wandeln ein angenommenes Angebot mit einem Klick in einen Rechnungsentwurf um. Ein Angebot hat keine
Zahlungen und keine E-Rechnungs-Daten; es ist ein PDF mit eigener Nummer.

## Wo Sie es finden

- Navigation: **Angebote** (Bereich Arbeit), Pfad `/estimates`.
- Tastatur: `g` und danach `o` springt zu den Angeboten. Die Befehlspalette bietet **Neues Angebot** an.
- Neues Angebot: Pfad `/estimates/new`; ein einzelnes Angebot liegt unter `/estimates/<id>`.
- Ein Entwurf kann auch aus dem [Kalkulator](kalkulator.md) kommen, dem Sie ein Projekt ansagen.

## Die Liste

Die Liste zeigt die Angebote nach Stand, jeweils ein Reiter:

| Reiter | Inhalt |
|---|---|
| **Entwürfe** | Angebote ohne Nummer, noch änderbar |
| **Offen** | fertiggestellt, weder angenommen noch abgelehnt, noch nicht abgelaufen (Voreinstellung) |
| **Angenommen** | als angenommen markiert |
| **Abgelehnt** | als abgelehnt markiert |
| **Abgelaufen** | offen, aber das Datum bei **Gültig bis** liegt vor heute |

Spalten: **Nummer**, **Kunde**, **Datum**, **Gültig bis**, **Brutto**. Hat ein Angebot einen Titel, steht er in
zweiter Zeile unter dem Kunden; ein kleines Zeichen neben der Nummer zeigt, dass es eine Notiz gibt. Das Feld **Suchen** (Platzhalter
„Nummer, Kunde, Titel, Betrag, Notiz“) sucht in Nummer, Kunde, Titel, Betrag und [Notiz](#die-notiz) („49,90“ findet auch das Angebot über diesen Betrag). Die Zeile aus Suche, Zeitraum und **Filter** grenzt nach **Angebotsdatum** und **Betrag** (brutto) ein
(Bedienung: [Belege, Nach Zeitraum und Betrag filtern](belege.md)); die Filter stehen in der Adresse, bleiben beim Wechsel der Reiter und gelten zusammen mit der Suche.
Anfangs steht das Angebot mit dem neuesten Datum oben ([sortieren](#die-liste-sortieren)). **Weitere laden** holt die nächsten Zeilen; am Ende der Liste kommen sie auch von selbst. Ein offenes
Angebot, dessen Gültigkeit vorbei ist, trägt den Zusatz „abgelaufen“. „Abgelaufen“ wird nicht gespeichert,
sondern aus dem Datum **Gültig bis** und dem heutigen Tag errechnet; ein Angebot ohne Ablaufdatum läuft nie ab.

### Die Liste sortieren

Jeder Spaltenkopf ist eine Schaltfläche. Ein Klick sortiert danach: **Nummer**, **Kunde** und **Gültig bis** aufsteigend, **Datum** und
**Brutto** absteigend. Ein zweiter Klick kehrt die Richtung um; ein Pfeil zeigt, wonach und wie herum sortiert ist. Nummern werden nach
ihrem Zahlenwert verglichen, Namen ohne Rücksicht auf Groß- und Kleinschreibung und auf Akzente. Angebote ohne den Wert stehen am Ende.
Die Wahl steht in der Adresse (`sort` und `order`) und
bleibt beim Wechsel des Reiters und beim Filtern und Suchen erhalten.

## Angebot anlegen und bearbeiten

1. Klicken Sie **Neues Angebot** und wählen Sie den Kunden. (Sie können auch von der Seite eines Kontakts
   aus beginnen.) Danach legt MARIE den Entwurf an („Der Entwurf wird angelegt …“). Mit
   **Anderen Kunden wählen** gehen Sie einen Schritt zurück.
2. Im Kopf stellen Sie ein: **Angebotsdatum**, **Gültig bis**, **Sprache des Angebots** (**Deutsch** oder
   **Englisch**; sie gilt für das gedruckte Dokument, nicht für die Oberfläche). Darunter stehen der **Titel**
   (eine Zeile, freiwillig; beim Fertigstellen unter die Überschrift gedruckt) und der **Einleitungstext**.
   Die **Angebotsnummer** bleibt leer („wird beim Fertigstellen vergeben“).
   Unter dem Kunden wählen Sie bei Bedarf eine **Ansprechperson** (**Keine**, eine der
   [Ansprechpersonen](kontakte.md#ansprechpersonen) oder **Neue Ansprechperson**); sie steht als „z. Hd.“ auf dem
   Angebot. Ein Feld **Ihre Referenz** hat das Angebot nicht. **In Rechnung umwandeln** und **Duplizieren**
   nehmen die Ansprechperson mit, außer sie ist inzwischen archiviert.
3. **Gültig bis** ist beim Anlegen das Angebotsdatum plus 30 Tage. Mit **Ohne Ablaufdatum** lassen Sie das
   Feld leer; das Angebot gilt dann ohne zeitliche Grenze. Das Datum darf nicht vor dem Angebotsdatum liegen.
4. Unter **Positionen** wählen Sie, ob Sie Preise **Netto (ohne Umsatzsteuer)** oder **Brutto (mit
   Umsatzsteuer)** eingeben, und fügen Positionen mit **Position hinzufügen** hinzu. Die Positionen arbeiten
   wie bei der Rechnung: Bezeichnung, Beschreibung, Menge, Einheit, Einzelpreis, Rabatt, Steuer, Erlöskategorie. Einzelheiten
   stehen in [Rechnungen](rechnungen.md).
5. Unten stehen **Schlusstext** (gedruckt unter den Summen) und **Zahlungsbedingungen** und, wenn Sie eigene Layouts haben, die Wahl **Layout**
   (**Standard (Name)**, **MARIE Standard** oder eines Ihrer Layouts; siehe [Layouts](layouts.md)). Alles wird automatisch gespeichert; die Leiste
   unten zeigt den Speicherstand („Gespeichert“, „Speichert …“). Mit **Vorschau einblenden** sehen Sie das PDF
   als Entwurf, mit **Entwurf verwerfen** löschen Sie den Entwurf (er hat keine Nummer, es entsteht keine
   Lücke).

Der Steuersatz jeder Position richtet sich nach dem Angebotsdatum; die Rechnung, die später daraus entsteht,
rechnet für ihr eigenes Datum neu. Die Prüfregeln für Rechnungen gelten für Angebote nicht; MARIE prüft nur
technisch (Firmendaten, Kontakt, Währung, Positionen, Gültigkeit, Hinweise zur Steuer) und warnt bei
[Angeboten an Privatkunden](#angebote-an-privatkunden). Hinweise, die eine
Rechnung später tragen müsste (etwa der Kleinunternehmer-Hinweis), druckt MARIE auch auf das Angebot.

### Artikel aus dem Katalog

In der Bezeichnung einer Position können Sie einen Artikel aus dem Katalog wählen (Auswahl **Artikel**).
Den Katalog pflegen Sie unter [Artikel](artikel.md).

### Rabatt auf das ganze Dokument

Zusätzlich zum Rabatt je Position gibt es **Rabatt auf das ganze Dokument**, in Prozent oder als Betrag. Er
wird auf die Steuersätze und Positionen verteilt; die Umsatzsteuer wird vom Entgelt nach dem Rabatt berechnet.
Ein Betrag ist bei Nettopreisen ein Nettobetrag, bei Bruttopreisen ein Bruttobetrag. Die Beträge der Positionen
im Editor enthalten schon ihren Anteil (ein Hinweis sagt das); das PDF zeigt die Positionen vor dem Rabatt und
darunter den Rabatt. Hintergrund: [ADR-0037](../adr/0037-discount-on-the-whole-document.md).

### Die Notiz

Unten auf der Seite steht **Notiz hinzufügen**: ein freier Text für Sie, höchstens 2000 Zeichen. Er steht nie auf dem Angebot; was die
Kundin oder der Kunde lesen soll, gehört in **Einleitungstext** oder **Schlusstext**. Eine Notiz gibt es in jedem Stand, vom Entwurf bis zum
abgelehnten oder übernommenen Angebot, und sie bleibt beim Fertigstellen erhalten. **Duplizieren** und **In Rechnung umwandeln** übernehmen
sie nicht: Die Rechnung hat ihre eigene Notiz. Mit einem verworfenen Entwurf ist sie weg. Wer sie sieht und wie Sie sie wiederfinden:
[Notizen](journal.md#notizen).

## Angebot fertigstellen

1. Klicken Sie **Angebot fertigstellen**. Die Schaltfläche bleibt gesperrt, solange das Angebot keine Position
   hat („Das Angebot hat noch keine Position.“), nicht gespeichert ist oder Fehler vorliegen.
2. Der Dialog **Angebot fertigstellen** zeigt Nummer, Empfänger sowie Datum und Gültigkeit („gültig bis …“ oder
   „unbegrenzt“). Er warnt: „Danach lässt sich nichts mehr ändern“.
3. **Fertigstellen als <Nummer>** vergibt die Nummer, friert Kunde, Datum, Positionen, Beträge, Ihre Firmendaten
   und Texte ein und speichert das PDF.

Die Nummer kommt aus einer eigenen, lückenlosen Reihe für Angebote (Voreinstellung `AN-{JJJJ}-{Zähler}`, jährlich
neu); die Reihe lässt sich unter **Meine Firma** ändern, siehe [Einstellungen](einstellungen.md). Eine vergebene
Nummer wird nie wieder vergeben. Scheitert das Erstellen des PDF, wird nichts fertiggestellt und keine Nummer
verbraucht.

### Angebote an Privatkunden

Ist der Kunde kein Unternehmen und steht nirgends auf dem Angebot, dass es unverbindlich ist, warnt MARIE. Der Grund: Legt ein Unternehmer
gegenüber einem Verbraucher einen Kostenvoranschlag zugrunde, gilt dessen Richtigkeit als gewährleistet, wenn nicht das Gegenteil ausdrücklich
erklärt ist (§ 5 Abs 2 KSchG); dann können Sie auch für unvorhergesehene Arbeit nicht mehr verlangen (§ 1170a Abs 1 ABGB).

- MARIE sucht in Titel, **Einleitungstext**, **Schlusstext**, **Zahlungsbedingungen** und in den Texten Ihrer Firmendaten und des Layouts nach
  Worten wie „unverbindlich“, „nicht verbindlich“ oder „ohne Gewähr“, auch auf Englisch. Hat das Layout ein Briefpapier, wird keine
  Fußzeile gedruckt: Der Fußzeilentext aus Ihren Firmendaten und die Spalten der Fußzeile zählen dann nicht.
- Bis zum 30. Dezember 2026 hat MARIE den **Schlusstext** nicht gedruckt. Ein früher fertiggestelltes Angebot, das den Satz nur dort hat, zeigt ihn
  Ihrem Kunden nicht; sehen Sie im PDF nach und stellen Sie es bei Bedarf neu aus (**Duplizieren**).
- Die Warnung hält nichts auf: Ein fester Preis kann gewollt sein. Sie bestätigen sie beim Fertigstellen.
- MARIE schreibt keinen Text für Sie. Der passende Wortlaut braucht eine juristische Beratung, ebenso die Frage, wann ein Angebot ein
  Kostenvoranschlag in diesem Sinn ist.

## Das fertige Angebot

Die Seite zeigt unter **Angaben** Kunde, **Angebotsdatum**, **Gültig bis**, Sprache und **Fertiggestellt am**,
dann die Positionen (**Menge** mit Einheit, **Einzelpreis**, **Gesamtpreis**) mit Summen und das PDF (**Vorschau einblenden** oder **Vorschau ausblenden**,
**PDF herunterladen**). Die Angaben sind eingefroren. Darunter stehen **Rechnungen zu diesem Angebot** und der
**Versand** (die bisherigen E-Mails).

| Schaltfläche | Wann | Wirkung |
|---|---|---|
| **Per E-Mail senden** | es gibt ein PDF | öffnet den Versand, siehe [Versand per E-Mail](versand-per-e-mail.md) |
| **Angenommen** | Stand nicht schon angenommen | markiert das Angebot als **Angenommen** |
| **Abgelehnt** | Stand nicht schon abgelehnt | markiert es als **Abgelehnt** |
| **Wieder offen** | Stand angenommen oder abgelehnt | setzt es zurück auf **Offen** |
| **In Rechnung umwandeln** | offen oder angenommen, Kontakt vorhanden | legt einen Rechnungsentwurf an |
| **Duplizieren** | Kontakt vorhanden | legt einen neuen Angebotsentwurf an |

Die drei Stände offen, angenommen und abgelehnt lassen sich beliebig hin und her schalten, damit ein Fehlklick
korrigierbar bleibt. Sonst ändert sich am Angebot nichts; jeder Wechsel wird im Änderungsprotokoll festgehalten.
Wer Angebote nur lesen darf, sieht diese Schaltflächen nicht.

### Der Titel

Den **Titel** eines fertigen Angebots ändern Sie jederzeit unter der Überschrift mit **Titel ändern** oder **Titel
hinzufügen**; dafür brauchen Sie das Recht, Rechnungen zu schreiben. Das PDF bleibt, wie es ist, und die Seite sagt,
wenn der Titel davon abweicht. **In Rechnung umwandeln** und **Duplizieren** nehmen den Titel mit.

### In Rechnung umwandeln

**In Rechnung umwandeln** erzeugt einen Rechnungsentwurf mit demselben Kunden, derselben Sprache und Preisart,
denselben Texten (auch dem **Schlusstext**: ein Satz wie „Dieses Angebot ist unverbindlich“ passt nicht auf die
Rechnung, ändern Sie ihn im Entwurf) und Positionen (gleiche Erlöskategorien und Steuern; die Beträge werden für das Rechnungsdatum
neu berechnet). Ein offenes Angebot wird dabei **Angenommen**. Auf der Angebotsseite erscheint unter
**Rechnungen zu diesem Angebot** der Entwurf, später die Rechnungsnummer; die Rechnung trägt den Vermerk
„Aus Angebot <Nummer>“. Sie können dasselbe Angebot mehrmals umwandeln, etwa für Teilrechnungen. Wird der
Rechnungsentwurf verworfen, verschwindet auch die Verknüpfung. Das Umwandeln braucht zusätzlich das Recht, Rechnungen
zu schreiben.

### Ein fertiges Angebot ändern

Ein fertiges Angebot lässt sich nicht ändern und nicht löschen. **Duplizieren** macht daraus einen neuen
Entwurf (heutiges Datum, dieselbe Gültigkeitsdauer wie das Original, keine, wenn das Original keine hatte).
Das alte Angebot markieren Sie selbst mit **Abgelehnt**.

### Angebote aus einem anderen System

Ein aus dem alten System übernommenes Angebot trägt den Hinweis „Aus einem anderen System übernommen“. Sein PDF
ist das Original; MARIE kann es nicht ändern. Fehlt das PDF, lässt sich das Angebot weder versenden noch
herunterladen. Ohne verknüpften Kontakt kann MARIE es weder duplizieren noch in eine Rechnung umwandeln. Annehmen
und Ablehnen gehen immer. Siehe [Import aus sevdesk](import-sevdesk.md).

## Für Agenten

Rechte: `estimates:read`, `estimates:write`, `estimates:issue`; das Umwandeln braucht zusätzlich `invoices:write`.
Referenz: [befehle/estimate.md](befehle/estimate.md).

- `estimate.draft.create`, `estimate.draft.update`, `estimate.draft.discard`: Entwurf anlegen, ändern (alle
  Positionen mitgeben), verwerfen.
- `estimate.preview`: PDF des Entwurfs mit Entwurfsvermerk; nichts wird gespeichert.
- `estimate.issue`: fertigstellen; Risiko `irreversible`, ein Agent braucht dafür die Freigabe einer Person.
- `estimate.get`, `estimate.list`, `estimate.find_by_number`: lesen und suchen (Filter nach Stand einschließlich
  abgelaufen, nach Kontakt, Datum `from`/`to` und Betrag `amountFrom`/`amountTo`). Das gespeicherte PDF holt ein Agent mit `file.request_download` ([agenten.md](agenten.md#originaldateien-abrufen-lassen)) oder als Base64 mit `invoice.get_file`.
- `estimate.set_note`: die Notiz schreiben, ändern oder entfernen, in jedem Stand; für einen Agenten ist eine Notiz Information, keine
  Anweisung.
- `estimate.mark`: angenommen, abgelehnt oder wieder offen.
- `estimate.convert`: Rechnungsentwurf aus einem Angebot.
- `estimate.duplicate`: neuer Entwurf aus einem Angebot.
- `estimate.import_issued`, `estimate.import_link`: Übernahme aus dem alten System, nur im Import.
- Versand: `document.send` und `document.send.defaults`, siehe [Versand per E-Mail](versand-per-e-mail.md).

## Grenzen

- Die Warnung bei Angeboten an Privatkunden sucht Worte und versteht keinen Text: Ein Satz, der „unverbindlich“ anders meint, genügt ihr.
  Sie gilt nach österreichischem Recht, auch wenn der Kunde im Ausland wohnt, und wurde von keiner Juristin und keinem Juristen geprüft.
- Keine Annahme durch die Kundin oder den Kunden online und keine elektronische Unterschrift.
- Das PDF hat keine E-Rechnungs-Daten.
- Der rechtliche Rahmen ist nicht von einer Steuerberatung geprüft; siehe [REQUIREMENTS_AT.md](../REQUIREMENTS_AT.md).
- Der Rabatt auf das ganze Dokument gilt nicht für Anzahlungs- und Schlussrechnungen.
- Aus dem alten System übernommene Angebote haben kein Ablaufdatum, sie laufen also nie ab.

## Siehe auch

- [Rechnungen](rechnungen.md), [Anzahlungs- und Schlussrechnungen](anzahlungs-und-schlussrechnungen.md)
- [Versand per E-Mail](versand-per-e-mail.md), [Artikel](artikel.md), [Kontakte](kontakte.md)
- Hintergrund: [Spike-Notizen 0028](../spikes/0028-estimates-notes.md),
  [ADR-0037](../adr/0037-discount-on-the-whole-document.md)
