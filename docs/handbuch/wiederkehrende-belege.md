# Wiederkehrende Belege

Miete, Versicherung, Leasing, Abos: Belege, die im gleichen Rhythmus wiederkommen. Eine **Serie** legt für jede
Periode einen Beleg an, sobald die Periode fällig ist. Sie prüfen und buchen diesen Beleg wie jeden anderen
([belege.md](belege.md)); die Serie spart das Abtippen von Lieferant, Beträgen, Kategorie und Steuercode.

## Wo Sie es finden

- Seite **Wiederkehrende Belege**: auf der Seite **Belege** der Link unter den Reitern, oder `/receipts/series`.
- Eine Serie: `/receipts/series/<Nummer>`; eine neue: `/receipts/series/new`.
- Auf der Prüfseite eines Belegs: **Als wiederkehrend anlegen** und **Einer Serie zuordnen**.
- Auf der **Übersicht** erscheint der Kasten **Wiederkehrende Belege**, wenn es etwas zu melden gibt; seine Zeilen
  führen auf die Seite der Serien ([uebersicht.md](uebersicht.md)).
- Wer Belege nur ansehen darf, sieht alles, aber keine Knöpfe zum Anlegen oder Ändern (Hinweis **Sie dürfen Belege
  ansehen, aber keine Serien anlegen oder ändern.**).

## Die Liste der Serien

Die Seite zeigt zuerst die Hinweise (siehe unten, nur wenn welche vorliegen), dann eine Tabelle mit **Name**
(und Lieferant), **Rhythmus**, **Beginn**, **Ende**, **Zustand** und der Zahl der **Belege**. **Neue Serie** legt eine
an, **Zurück zu den Belegen** geht zurück. **Weitere laden** holt die nächsten; am Ende der Liste kommen sie auch von selbst.

| Zustand | Bedeutung |
|---|---|
| **läuft** | Es gibt eine Vorlage, das Ende liegt nicht hinter uns: MARIE legt Belege an. |
| **beendet** | Das Ende ist erreicht oder die Serie wurde beendet. |
| **ohne Vorlage** | Die Serie hat noch keine Vorlage (Serie aus dem alten System): MARIE legt keine Belege an. |

## Eine Serie anlegen

Es gibt zwei Wege.

**Aus einem Beleg** (der Beleg wird der erste der Serie): Öffnen Sie den Beleg und klicken Sie auf **Als
wiederkehrend anlegen**. Lieferant, Zahlungshinweis und Beträge der Vorlage kommen von diesem Beleg
(**Die Serie wird aus dem Beleg von <Lieferant> angelegt …**). Gehört der Beleg schon zu einer Serie, sagt die Seite
das.

**Leer**: **Neue Serie** auf der Liste. Die Seite **Neue Serie** hat diese Abschnitte:

1. **Name**: **Name der Serie** (zum Beispiel „Büromiete“, Pflicht) und **Beschreibung (freiwillig)**.
2. **Wie kommen die Dokumente?** (Pflicht):
   - **Jede Periode hat ein eigenes Dokument** (zum Beispiel eine monatliche Rechnung): Jeder Beleg wartet auf seine
     Datei.
   - **Ein Dokument gilt für alle Perioden** (zum Beispiel Mietvertrag oder Vorschreibung): Sie laden es einmal hoch.
3. **Rhythmus und Zeitraum**: **monatlich**, **vierteljährlich**, **halbjährlich**, **jährlich** oder **Andere
   Anzahl Monate** (ganze Zahl von 1 bis 1200). **Erste Periode**: ab diesem Tag legt MARIE Belege an, im gewählten
   Rhythmus am gleichen Tag des Monats; liegt er in der Vergangenheit, werden die fälligen Belege nachgeholt.
   **Ende (freiwillig)**: danach legt MARIE keine Belege mehr an.
4. **Vorlage**: Das tragen die Belege ein, die MARIE anlegt: **Lieferant**, **UID-Nummer des Lieferanten**,
   **Währung**, **IBAN des Lieferanten** (der Zahlungshinweis auf jedem Beleg), **Zahlungsreferenz**, **Zahlungsziel
   in Tagen** (0 bis 3650: Tage von der Periode bis zur Fälligkeit) und der Block **Beträge** wie auf der Prüfseite,
   mit Kategorie und Steuercode je Zeile.
5. **Dokument für alle Perioden** (nur bei „Ein Dokument gilt für alle Perioden“): **Dokument (Vertrag oder
   Vorschreibung)**. Dazu steht, was das Dokument ausweisen muss: die Umsatzsteuer und die Angaben einer Rechnung,
   und es darf nicht selbst sagen, dass es keine Rechnung ist. MARIE prüft das nicht; Sie bestätigen mit dem
   Kästchen **Das Dokument erfüllt das.** Die Quellen dazu nennt die Seite (Umsatzsteuerrichtlinien 2000, Rz 1557 und
   Rz 1524a). Ohne Datei und Bestätigung speichert MARIE nicht.
6. **Serie anlegen**.

Danach landen Sie auf der Seite der Serie.

## Die Seite einer Serie

Oben stehen die Angaben (**Lieferant**, **Rhythmus**, **Beginn**, **Ende**, **Zustand**, Art der Dokumente, **Erste
Periode**, **Beschreibung**). Die Knöpfe oben:

- **Bearbeiten**: Name, Beschreibung und **Ende** ändern. Art der Dokumente und erste Periode lassen sich nicht mehr
  ändern, sobald die Serie Belege hat (**Die Serie hat schon Belege …**). Leer gelassenes Ende: die Serie läuft weiter.
- **Serie beenden**: öffnet **Serie beenden?**. Das Ende wird auf heute gesetzt; danach legt MARIE keine Belege mehr
  an, vorhandene bleiben. Der Knopf steht nur bei einer laufenden Serie. Eine Serie lässt sich nicht löschen.
- **Alle wiederkehrenden Belege**: zurück zur Liste.

### Die Vorlage und ihre Versionen

Beträge und Konten ändern sich. Darum ist die Vorlage nach Datum versioniert (**Vorlage nach Datum**): Frühere
Perioden behalten, was damals galt.

- Eine Serie ohne Vorlage (aus dem alten System) zeigt **Diese Serie hat keine Vorlage**: **Vorlage anlegen, damit
  MARIE die Belege weiter erzeugt**. Die Vorlage ist aus dem neuesten Beleg der Serie vorbelegt; Sie wählen, wie die
  Dokumente kommen und ab welcher Periode MARIE Belege anlegt, und speichern mit **Vorlage speichern**.
- **Neue Version ab …**: **Gültig ab** (der Tag, ab dem die neuen Werte gelten), dann die Felder wie oben, speichern mit
  **Version speichern**. Ändern sich bei einer Serie mit einem Dokument für alle Perioden Betrag oder Steuer ohne
  neues Dokument, speichert MARIE trotzdem und weist darauf hin (**Prüfen Sie, ob eine neue Vorschreibung
  ausgestellt wurde.**).
- Jede Version zeigt **gültig ab <Datum>**, den Bruttobetrag und wie viele Belege aus ihr stammen. **Dokument
  ansehen** und **Dokument ausblenden** zeigen ihr Dokument (der Abruf steht im Zugriffsprotokoll).
- **entfernen** löscht eine Version, aus der noch kein Beleg entstand (**Version entfernen?**).

### Die Perioden

Die Tabelle **Perioden** zeigt je Periode, neueste zuerst, was daraus wurde:

| Anzeige | Bedeutung |
|---|---|
| **Beleg ansehen** mit Stand | Es gibt einen Beleg. Bei einer Serie „Jede Periode hat ein eigenes Dokument“ steht dabei **wartet auf das Dokument**, solange die Datei fehlt. |
| **Noch kein Beleg** | Die Periode ist fällig, hat aber keinen Beleg (zum Beispiel, wenn sie der Server ausgelassen hat). Knopf **Beleg jetzt anlegen**. |
| **nächster Beleg am <Datum>** | Die Periode kommt erst noch. |
| **Keine Vorlage für diesen Tag** | Für den Tag gibt es keine Vorlage. |

Der Knopf **Dokument hochladen** steht bei einem Beleg einer Serie mit je einem Dokument je Periode, der noch keine
Datei hat. Eine Serie aus dem alten System zeigt zusätzlich die Belege ohne Periode (**Belege dieser Serie**) und ihr
**Dokument**.

## Wie Belege entstehen

Ein Dienst des Servers läuft beim Start und danach stündlich. Er legt je laufender Serie mit Vorlage für jede fällige
Periode ohne Beleg einen Beleg an, nie für die Zukunft, höchstens 24 Perioden je Serie und Lauf. Tage, an denen der
Server aus war, holt er beim nächsten Lauf nach; eine Periode bekommt nie zwei Belege. Im Protokoll steht das System
als Urheber, mit der Serie.

- Der Beleg hat die Werte der Vorlage vom Tag der Periode und den Stand **Zu prüfen**. Er ist **nicht gebucht**:
  Sie prüfen ihn und buchen ihn wie jeden Beleg. Das gilt auch für Serien mit einem Dokument für alle Perioden;
  dort ist eine Frage an die Steuerberatung offen (Q-70, [TAX_ADVISOR_QUESTIONS](../TAX_ADVISOR_QUESTIONS.md)).
- Bei „Ein Dokument gilt für alle Perioden“ gilt das Dokument der Version für alle Belege. Hat ein Beleg keine eigene Datei, bietet die Prüfseite
  **Dokument der Serie ansehen** an.
- Ein irrtümlich entstandener Beleg wird wie jeder andere abgelehnt. Seine Periode bleibt vergeben und erscheint als
  abgelehnt; sie bekommt keinen zweiten Beleg von der Serie.
- Der Beleg trägt in der Liste die Marke **Wiederkehrend**; auf seiner Prüfseite steht **Wiederkehrender Beleg:
  <Serie>, monatlich** mit Link.

## Hochgeladenes Dokument einer Periode zuordnen

Haben Sie eine Rechnung schon hochgeladen und die Serie wartet auf ihr Dokument oder hat noch keinen Beleg für die
Periode, ordnen Sie sie zu:

1. Öffnen Sie den Beleg (ein Beleg mit Datei, ohne Serie, nicht gebucht, ohne Buchungsentwurf) und klicken Sie auf
   **Einer Serie zuordnen**.
2. Wählen Sie die **Serie** (es werden nur laufende angeboten) und die **Periode**. Jede Periode nennt, was
   geschieht: **noch kein Beleg**, **nächste Periode**, **leerer Beleg der Serie** oder **Beleg abgelehnt**.
   Darunter steht der Satz zur Wirkung; beim leeren Beleg: Er wird abgelehnt und bleibt als abgelehnter Beleg
   erhalten, Ihr Beleg nimmt seinen Platz ein, fehlende Angaben (Lieferant, Währung, IBAN, Zeilen) werden aus der
   Vorlage ergänzt, vorhandene bleiben.
3. **Zuordnen**. Das lässt sich nicht rückgängig machen.

Perioden, deren Belege schon ein Dokument haben oder gebucht sind, werden nicht angeboten (**Diese Serie hat keine
Periode, die der Beleg einnehmen kann …**).

## Hinweise

Auf der Seite **Wiederkehrende Belege** stehen bis zu drei Listen, solange sie etwas enthalten; die Übersicht fasst
sie in Zeilen zusammen:

| Hinweis | Wann |
|---|---|
| **Ein Beleg ist überfällig** (oder `#` Belege) | Fällig seit mehr als 7 Tagen und weder gebucht noch abgelehnt. Der älteste steht oben. Knopf **Beleg ansehen**. |
| **Ein Beleg wartet auf sein Dokument** | Bei Serien mit einem Dokument je Periode fehlt die Datei. |
| **Eine Serie häuft unbezahlte Belege an** | Die letzten drei Belege einer laufenden Serie sind überfällig. Knopf **Serie beenden**, der den Dialog auf der Seite der Serie öffnet. Läuft der Vertrag noch? Wenn nicht, beenden Sie die Serie. |

Je Hinweis zeigt die Tabelle **Serie**, **Periode**, **Fällig** und **Brutto**; weitere Einträge sind mit einem Zähler
vermerkt (**# weitere Einträge sind hier nicht aufgeführt.**). Ein Beleg ohne Fälligkeitsdatum zählt nie als überfällig.

## Die Bank schlägt vor

Auf der Bankseite erscheint der Block **Wiederkehrende Belege: # Vorschläge**, wenn eine offene Ausgangsbewegung zu
einem Beleg einer Serie passt: Die IBAN der Gegenseite gleicht der IBAN am Beleg (ohne Leerzeichen und
Großschreibung), die Währung gleicht, der Beleg ist ungebucht. Jeder Vorschlag nennt Serie und **Zeitraum**, dazu den
Stand:

- **Der Betrag passt.** Mit **Buchen** (oder **Alle passenden buchen**) gilt der Beleg als von Ihnen geprüft, und
  die Zahlung wird als **Entwurf** gebucht. Gebucht ist erst, wenn Sie den Entwurf buchen.
- **Der Betrag weicht ab. Öffnen Sie den Beleg.** Er wird über den Vorschlag nie gebucht; die Seite nennt die
  Differenz.
- **Der Beleg wartet noch auf seine Datei.**

Mehr dazu in [bank.md](bank.md).

## Für Agenten

Befehle (Details in [befehle/receipt_series.md](befehle/receipt_series.md)):

- `receipt_series.list` und `receipt_series.get` lesen Serien, Versionen und Perioden; `receipt_series.get_file`
  liest das Dokument einer Serie oder Version als Base64, `file.request_download` gibt einem Agenten eine Adresse dafür
  ([agenten.md](agenten.md#originaldateien-abrufen-lassen)) (beide Bereich `files:read`).
- `receipt_series.create` legt eine Serie an (Risiko `irreversible`: ein Agent wartet auf eine Person);
  `receipt_series.update` ändert Name, Beschreibung und Ende.
- `receipt_series.set_template` legt eine Vorlagenversion an; `receipt_series.remove_template_version` entfernt eine
  unbenutzte.
- `receipt_series.create_receipt` legt von Hand den Beleg einer Periode an.
- `receipt_series.assign_receipt` ordnet einen hochgeladenen Beleg einer Periode zu (Risiko `irreversible`).
- `receipt_series.hints` liefert die drei Hinweislisten.
- `receipt.attach_file` fügt einem Beleg eine Datei hinzu; bei einem Serienbeleg ohne Datei ist es sein Dokument (weitere Dateien: [belege.md](belege.md#mehrere-dateien-eines-belegs)).
- `bank_transaction.series_proposals` und `bank_transaction.book_series_proposals` für die Vorschläge der Bank.
- `receipt_series.import` und `receipt_series.import_link` gehören dem Import ([import-sevdesk.md](import-sevdesk.md)).

## Grenzen

- Jeder erzeugte Beleg bleibt **Zu prüfen**, bis Q-70 geklärt ist; auch bei einem Dokument für alle Perioden.
- Ein abgelehnter Beleg behält seine Periode für immer.
- Nach dem Hinzufügen eines Dokuments zu einem erzeugten Beleg liest nichts das Dokument aus.
- Fälligkeit „überfällig“ nach 7 Tagen und „drei Belege“ sind feste Werte. Ein hochgeladener Beleg, der durch die
  Zuordnung kommt, bekommt keine Datumsangaben von der Serie; ohne Fälligkeit zählt er nie als überfällig.
- Die Steuercodes einer Vorlage werden beim Speichern nicht geprüft; die Aufbewahrungsfrist wird nicht verlängert,
  wenn Sie einen Beleg von Hand ändern. Die Seite fragt nicht, bevor Sie das Formular mit Eingaben verlassen.
- Serien aus dem alten System: Eine Serie, die dort noch lief, kommt mit Vorlage herüber, wenn ihre Positionen eine
  bestätigte Kategorie und einen bestätigten Steuercode im Kontenabgleich haben; sonst ohne Vorlage. Mit dem echten
  Export noch nicht angewendet; Belege mit Wiederholungsdatum, aber ohne Herkunftsangabe, gehören keiner Serie an.
- Bankvorschläge: eine Bewegung mit Leerzeichen in der IBAN findet nur die Detailansicht, nicht die Liste; die Liste
  liest höchstens 200 offene Bewegungen je IBAN. Beleg in Fremdwährung nicht ausprobiert.
- Auf dem Telefon ist nur die Seite der Serie angesehen worden.

## Siehe auch

- [belege.md](belege.md), [bank.md](bank.md), [uebersicht.md](uebersicht.md), [import-sevdesk.md](import-sevdesk.md)
- [ADR-0043 Serien aus dem alten System](../adr/0043-receipt-series-for-recurring-vouchers.md),
  [ADR-0044 Wiederkehrende Belege in MARIE](../adr/0044-recurring-receipts-made-in-marie.md)
