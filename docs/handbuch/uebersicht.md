# Übersicht

Die Übersicht ist die erste Seite nach der Anmeldung. Sie zeigt auf einen Blick, was auf Sie wartet,
was dem Finanzamt gehört, wer Ihnen Geld schuldet und wie das Jahr bisher läuft. Die Seite
entsteht aus einer einzigen Abfrage und ändert nichts an den Büchern.

## Wo Sie es finden

- Navigation: **Übersicht**, Gruppe "Täglich" (erster Eintrag).
- Adresse: `/`.
- Tastenkürzel: `g` dann `u`.

Die Seite heißt **Übersicht**, darunter steht: "Wie das Jahr läuft, was dem Finanzamt gehört, wer
Ihnen Geld schuldet und was auf Sie wartet." Sie lädt bei jedem Öffnen neu.

## Was die Seite zeigt

Von oben nach unten:

| Abschnitt | Inhalt |
|---|---|
| **Einrichtung** | Die Einrichtungsliste, solange etwas offen ist (siehe unten). |
| Hinweis zu den Steuerregeln | Wenn die Regeln des Landes bald enden: "Die Steuerregeln für Österreich reichen bis … Bitte MARIE vor dem Jahreswechsel aktualisieren." |
| **Was zu tun ist** | Zähler dessen, was wartet, jeder mit einem Link auf die passende Liste. |
| **Wiederkehrende Belege** | Hinweise zu Serien wiederkehrender Belege, nur wenn es etwas zu melden gibt. |
| **Umsatzsteuer** | Der Stand der Umsatzsteuer und die Meldezeiträume, die noch nicht eingereicht sind. |
| **Offene Rechnungen** | Offene und überfällige Rechnungen mit Anzahl und Betrag. |
| **Jahr bisher** | Einnahmen, Ausgaben und Ergebnis des laufenden Jahres. |

Was Ihre Berechtigungen nicht erlauben, lässt MARIE weg: Fehlt das Recht für die Bank, fehlen die
Bankzeilen; fehlt das Recht für Rechnungen, fehlt der Abschnitt **Offene Rechnungen**.

## Was zu tun ist

Die Tabelle **Was auf Sie wartet** hat eine Zeile pro Art von Arbeit. Eine Zeile mit Zähler 0 steht
blass; stehen überall Nullen, sagt die Seite **Nichts offen.**

| Zeile | Der Link führt zu |
|---|---|
| **Belege zu prüfen** | [Belege](belege.md) |
| **Belege zu buchen** | Belege, gefiltert auf den Stand **Bereit zum Buchen** |
| **Offene Banktransaktionen** | [Bank](bank.md) |
| **Banktransaktionen mit Buchungsentwurf** | Bank, gefiltert auf "Vorbereitet (Entwurf)" |
| **Buchungsentwürfe im Journal** | [Journal](journal.md), gefiltert auf Entwürfe |
| **AfA {Jahr} buchen** | [Anlagen](anlagen.md) im betreffenden Jahr; erscheint nur, wenn die Abschreibung des Jahres noch zu buchen ist |
| **Jahr {Jahr} abschließen** | [Jahr abschließen](jahresabschluss.md) für das Vorjahr; erscheint nur vom 1. Jänner bis 30. Juni, solange das Vorjahr Buchungen hat und offen ist |
| **Freigaben, die auf Sie warten** | [Freigaben](agenten.md); die Zeile fehlt für die Rolle "Nur Lesen" |

Die Zeilen zu Belegen und zur Bank erscheinen nur mit den entsprechenden Berechtigungen.

## Wiederkehrende Belege

Ein eigener Abschnitt **Wiederkehrende Belege** erscheint nur, wenn mindestens eine der folgenden
Zeilen zutrifft. Jede Zeile führt zur Übersicht der Serien (siehe
[wiederkehrende-belege.md](wiederkehrende-belege.md)):

- ein wiederkehrender Beleg ist seit mehr als 7 Tagen überfällig,
- ein wiederkehrender Beleg wartet auf sein Dokument,
- eine Serie häuft unbezahlte Belege an ("Läuft sie noch?").

## Umsatzsteuer

Der Abschnitt zeigt eine Zahl: **Dem Finanzamt geschuldet**, oder **Guthaben beim Finanzamt**, wenn
die Position negativ ist. Sie ergibt sich aus den gebuchten Konten für Umsatzsteuer und Vorsteuer;
Entwürfe zählen nicht.

Darunter listet eine Tabelle die **Meldezeiträume, die noch nicht eingereicht sind**, mit
**Zeitraum**, **Fällig** (bei Überschreitung mit dem Zeichen **Überfällig**), **Stand** und
**Voraussichtliche Zahllast** (ein Guthaben wird als solches benannt). Der Zeitraum ist ein Link auf
die Seite des Zeitraums unter [Umsatzsteuer](umsatzsteuer.md); **Umsatzsteuer öffnen** führt zur
Liste. Gibt es keinen offenen Zeitraum, steht **Keine offenen Meldezeiträume.**

## Offene Rechnungen

Zwei Zeilen: **Offene Rechnungen** (Link auf [Rechnungen](rechnungen.md)) und **Überfällige
Rechnungen** (Link auf die Ansicht "Überfällig"), je mit **Anzahl** und **Betrag**. Rechnungen in
einer anderen Währung als der Grundwährung zählt MARIE hier nicht mit; ein Satz darunter nennt ihre
Zahl ("… in anderen Währungen sind hier nicht enthalten").

## Jahr bisher

Zeigt den Zeitraum ("Vom … bis …") und die Tabelle **Einnahmen**, **Ausgaben** und **Ergebnis** des
Jahres bis heute. Der Hinweis darunter sagt: vor den Korrekturen der Steuererklärung, ohne
Umsatzsteuer, nur gebuchte Buchungen. **Journal öffnen** führt zum [Journal](journal.md); **E 1a-Bericht <Jahr>**
(mit dem Recht `ledger:read`) führt zum [Jahresabschluss](jahresabschluss.md).

Sind Anlagen vorhanden, deren Abschreibung noch nicht gebucht ist, kommen zwei Zeilen dazu:
**Geplante AfA (noch nicht gebucht)** und **Ergebnis nach geplanter AfA**. Die geplante Abschreibung
steckt dann noch nicht in den Ausgaben; sie wird gebucht, sobald Sie die AfA des Jahres buchen, siehe
[anlagen.md](anlagen.md).

## Die Einrichtungsliste

Solange der Einstieg nicht fertig ist, steht oben die Liste **Einrichtung** ("Was noch fehlt, bis
MARIE für Sie arbeiten kann"). Sie hat Zeilen für **Woher kommen Ihre Daten?**, **Steuerprofil**,
**Firmendaten**, **Import aus sevdesk**, **Bankkonto**, **Bankabruf (freiwillig)**, **E-Mail-Versand**
und **Backup-Schlüssel**, jede mit dem Stand **Erledigt** oder **Offen** und einem Link, der zur
passenden Seite führt. Beschrieben ist sie in [erste-schritte.md](erste-schritte.md).

Sobald alles erledigt ist, verschwindet sie von selbst. Mit **Ausblenden** verbergen Sie sie früher
(mit dem Recht, das Hauptbuch zu ändern); unter [Einstellungen](einstellungen.md) holt **Einrichtungsliste
wieder anzeigen** sie zurück.

## Für Agenten

- `overview.get` liefert dieselben Zahlen wie die Seite: Zähler dessen, was wartet, Umsatzsteuerstand
  mit den offenen Zeiträumen, offene und überfällige Rechnungen, Gewinn des Jahres, Hinweise zu
  Serien und zum Ende der Steuerregeln.
- `setup.get` liefert die Einrichtungsliste.

Siehe [befehle/overview.md](befehle/overview.md) und [befehle/setup.md](befehle/setup.md).

## Grenzen

- Die Zahlen lassen die Korrekturen der Steuererklärung weg. Die Übersicht ist kein Ersatz für die
  Umsatzsteuervoranmeldung oder die Einkommensteuererklärung.
- Rechnungen in Fremdwährung zählen im Abschnitt **Offene Rechnungen** nicht mit; es steht nur ihre
  Zahl da.
- Die 7 Tage für "überfällig" und die drei Belege für "häuft an" bei Serien sind feste Werte
  (ADR-0044, "As built").

## Siehe auch

- [erste-schritte.md](erste-schritte.md), [umsatzsteuer.md](umsatzsteuer.md),
  [rechnungen.md](rechnungen.md), [belege.md](belege.md), [bank.md](bank.md),
  [anlagen.md](anlagen.md), [wiederkehrende-belege.md](wiederkehrende-belege.md)
- [ADR-0033](../adr/0033-guided-start-with-the-move-from-sevdesk-and-the-bank-connection.md)
  (Einrichtungsliste),
  [ADR-0044](../adr/0044-recurring-receipts-made-in-marie.md) (Hinweise zu Serien)
