# Übersicht

Die Übersicht ist die erste Seite nach der Anmeldung. Sie zeigt auf einen Blick, was auf Sie wartet,
was dem Finanzamt gehört, wer Ihnen Geld schuldet und wie das Jahr bisher läuft. Die Seite
ändert nichts an den Büchern.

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
| **Heute offen** | Belege in Prüfung und offene Rechnungen mit ihrem Betrag, Stand heute. |
| **Geld rein, Geld raus** | Was in einem Zeitraum auf Ihre Konten kam und davon abging, als Zahlen und Diagramm. |
| **Was zu tun ist** | Zähler dessen, was wartet, jeder mit einem Link auf die passende Liste. |
| **Wiederkehrende Belege** | Hinweise zu Serien wiederkehrender Belege, nur wenn es etwas zu melden gibt. |
| **Umsatzsteuer** | Der Stand der Umsatzsteuer und die Meldezeiträume, die noch nicht eingereicht sind. |
| **Offene Rechnungen** | Offene und überfällige Rechnungen mit Anzahl und Betrag. |
| **Jahr bisher** | Einnahmen, Ausgaben und Ergebnis des laufenden Jahres. |

Was Ihre Berechtigungen nicht erlauben, lässt MARIE weg: Fehlt das Recht für die Bank, fehlen die
Bankzeilen; fehlt das Recht für Rechnungen, fehlt der Abschnitt **Offene Rechnungen**.

## Heute offen

Zwei Zahlen vom heutigen Tag. Der Zeitraum weiter unten ändert sie nicht.

- **Belege in Prüfung**: Belege im Eingang und in Prüfung, darunter, wie viele bereit zum Buchen sind (Belege mit Buchungsentwurf zählen nicht mit).
- **Offene Rechnungen**: der offene Betrag, die Zahl der Rechnungen und wie viele davon überfällig sind.

## Geld rein, Geld raus

Der Abschnitt zeigt, was auf Bank und Kassa gebucht ist, samt Umsatzsteuer. **Das ist nicht der Gewinn**: Auch
Privatentnahmen, Zahlungen ans Finanzamt und Anschaffungen gehen vom Konto. Den Gewinn zeigt **Jahr bisher**.

Über dem Diagramm wählen Sie:

- den **Zeitraum**, wie in den Listen: Monat, Quartal, Jahr, alles oder eigene Tage. Am Anfang steht dieses Jahr;
- das **Konto**: alle, ein Bankkonto oder die Kassa;
- **Ohne Privates**: Privatentnahmen, Privateinlagen und die Einkommensteuer zählen dann nicht mit.

Darunter stehen **Reingekommen**, **Rausgegangen**, **Unterm Strich** und **Neue Belege**. Bei den Beträgen steht das Vorjahr:
dieselben Tage ein Jahr davor, bei einem laufenden Zeitraum nur bis heute. **Neue Belege** zählt nach dem Tag, an dem ein
Beleg in MARIE angekommen ist, nicht nach dem Belegdatum. Nach einem Import sind das alle übernommenen Belege auf einmal; die
Zahl darunter sagt, wie viele aus dem alten System kamen.

Im Diagramm steht nach oben, was hereinkam, und nach unten, was hinausging. Die Linie zeigt, was unterm Strich blieb. Zeigen
Sie auf eine Säule, um ihre Beträge zu lesen. Ein Klick öffnet diesen Monat, ein Klick auf einen einzelnen Tag das
[Journal](journal.md) dieses Tages; **Ganzes Jahr** führt zurück. Mit der Tastatur wechseln Sie mit den Pfeiltasten von Säule zu
Säule. **Als Tabelle** zeigt alle Werte.

Was nicht zählt:

- Überträge zwischen Ihren eigenen Konten. Haben Sie ein einzelnes Konto gewählt, zählen sie mit, wie auf dem Kontoauszug.
- Eröffnungssalden und Entwürfe.
- Stornierte Buchungen: Das Storno wird auf derselben Seite abgezogen.
- Kontobewegungen, die noch nicht gebucht sind. Gibt es welche, nennt ein Link ihre Zahl.
- Beträge in einer anderen Währung als der Grundwährung.

## Was zu tun ist

Die Tabelle **Was auf Sie wartet** hat eine Zeile pro Art von Arbeit. Eine Zeile mit Zähler 0 steht
blass; stehen überall Nullen, sagt die Seite **Nichts offen.**

| Zeile | Der Link führt zu |
|---|---|
| **Belege zu prüfen** | [Belege](belege.md) |
| **Belege zu buchen** | Belege, Reiter **Bereit**. Belege mit Buchungsentwurf zählen hier nicht mit, sondern bei den Buchungsentwürfen |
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

## Grenzen im Blick

Unter der Umsatzsteuer steht der Abschnitt **Grenzen im Blick**, sobald Ihr Steuerprofil eingetragen
ist. Er zeigt Grenzen des Gesetzes, die man ohne Mitteilung von irgendjemandem erreichen kann. Jede
Grenze hat eine eigene Karte mit dem Stand ("Stand 46.000,00 € von 55.000,00 €"), dem Abstand zur
Grenze, einem Balken (er füllt sich höchstens bis zur Grenze), einem Satz, der die Lage erklärt. Der Zustand steht in Worten und mit einer Form dabei: unauffällig, nahe an der Grenze
(ab 80 % der Grenze), über der Grenze in der Toleranz, Grenze überschritten oder nur zur Information.
Karten mit überschrittener Grenze stehen oben, dann die nahen, dann die übrigen.

Gibt es etwas, das sich daraus ergibt, steht es unter **Was das bedeutet**, mit dem Tag, ab dem es
gilt. Unter **Was diese Zahl nicht weiß und woher die Grenze kommt** (zugeklappt) steht, was die Zahl nicht
kennt, zum Beispiel Umsätze aus anderen Tätigkeiten oder Zahlungen mit Karte, und die Quellen der Grenze.

Die vier Grenzen für Österreich, wie sie heute im Länderbaustein stehen (die Zahlen kommen von dort
und ändern sich mit dem Gesetz; MARIE selbst kennt keine Grenzwerte):

- **Kleinunternehmergrenze** (§ 6 Abs 1 Z 27 UStG; UStR 2000 Rz 995, 996). Gezählt wird der
  Bruttoumsatz nach dem Tag der Leistung, nicht nach der Zahlung: Ausgangsrechnungen, Einnahmenbelege
  und Einnahmen ohne Beleg. Steuerfreie Umsätze, die die Grenze nicht mitzählt, Umsätze mit Ort im
  Ausland und Zuschüsse zählen nicht. Über der Grenze, aber unter der Toleranz (10 % darüber) gilt die
  Befreiung bis Jahresende; darüber endet sie mit der Leistung, die die Marke überschreitet. Die
  Toleranz gilt nicht fürs Folgejahr. Bei Regelbesteuerung steht nur, ob der Vorjahresumsatz die
  Befreiung erlaubt hätte (ein Verzicht bindet fünf Jahre, § 6 Abs 3 UStG).
- **Voranmeldungszeitraum** (§ 21 Abs 2 UStG; UStR 2000 Rz 2751; Verordnung BGBl. II 206/1998 § 1).
  Der Nettoumsatz des Vorjahres sagt, ob das Kalendervierteljahr genügt oder der Kalendermonat gilt,
  und ob überhaupt keine Umsatzsteuervoranmeldung (UVA) nötig ist. MARIE vergleicht das mit Ihrem
  Steuerprofil. Für das erste Jahr eines Unternehmens und für Kleinunternehmer ist es nur ein Hinweis.
- **Registrierkassenpflicht** (§ 131b Abs 1 Z 2, Z 3, Abs 3 BAO). Beide Grenzen müssen überschritten
  sein: der Jahresumsatz (netto) und die Bareinnahmen. Die Pflicht beginnt mit dem vierten Monat nach
  Ablauf des Voranmeldungszeitraums, in dem beide überschritten wurden. Bareinnahmen zählt MARIE aus
  Buchungen auf das Kassenkonto, die zugleich Einnahmen buchen; Kartenzahlungen kennt es nicht.
- **Buchführungspflicht** (§ 189 Abs 1 Z 3, Abs 2, Abs 4 UGB; § 189a Z 5 UGB). Der Nettoumsatz zählt
  über zwei Jahre hintereinander oder in einem Jahr. Freie Berufe sind ausgenommen; MARIE kennt Ihren
  Beruf nicht. Eine höhere Grenze ist angekündigt (Pressemeldung des BMF vom 16.04.2026), aber noch kein
  Gesetz.

Die Zahlen sind eine Hilfe, keine Feststellung. Sie wurden von keiner Steuerberatung geprüft. Es zählen
nur Beträge in der Grundwährung. **MARIE ändert dadurch nichts von selbst**: weder das Steuerprofil noch
Ihre Bücher. Eine Änderung des Steuerprofils zeigt und ändert die Oberfläche nach der ersten
Einrichtung derzeit nicht; sie geht über den Befehl `tax_profile.set`, zum Beispiel über einen
verbundenen Agenten. Der Abschnitt fehlt, wenn es kein Steuerprofil gibt oder der Länderbaustein für
den Tag keine Regeln hat.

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
  [ADR-0044](../adr/0044-recurring-receipts-made-in-marie.md) (Hinweise zu Serien),
  [ADR-0051](../adr/0051-year-end-for-cash-basis-accounting.md) (Grenzen im Blick)
