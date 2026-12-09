# Eröffnung: Übertrag in das erste MARIE-Jahr

Wenn MARIE Ihre Bücher ab einem bestimmten Tag führt, muss es wissen, was an diesem Tag schon da war: was
auf den Bankkonten und in der Kassa lag, welche Umsatzsteuer aus der Zeit davor noch zu zahlen war und welche
Anlagen Sie schon besaßen. Diese drei Dinge tragen Sie ein. Sie ändern weder den Gewinn noch eine
Umsatzsteuer-Erklärung in MARIE. Der Hintergrund steht in
[ADR-0027](../adr/0027-carry-over-into-the-first-marie-year.md).

## Wo Sie es finden

- **Einstellungen**, der Abschnitt **Eröffnungssalden** mit dem Knopf **Eröffnungssalden öffnen**; die Seite
  selbst liegt unter `/settings/opening-balances`. Ein Rücklink **Einstellungen** führt zurück.
- In der Befehlspalette die Aktion **Eröffnungssalden verwalten**.
- Die übernommenen Anlagen: **Anlagen**, Knopf **Anlage übernehmen** (siehe [anlagen.md](anlagen.md)).

Das Ansehen genügt mit Leserechten; Ändern braucht Schreibrechte für Bank beziehungsweise Meldungen. Wer nur
lesen darf, sieht den Hinweis "Sie dürfen Eröffnungssalden ansehen, aber nicht ändern." und keine Formulare.

## Der Stichtag

Der Stichtag (im Programm "Übernahmedatum" oder "Stichtag") ist der erste Tag des ersten Jahres, dessen Bücher MARIE
führt. Er wird nicht eingetippt, sondern aus dem Import abgeleitet: Es ist der Beginn des ersten offenen
importierten Jahres, oder, wenn alle importierten Jahre abgeschlossen sind, das Jahr danach (aus dem
neuesten abgeschlossenen Importlauf). Die Seite zeigt ihn als "Stichtag: ..., aus dem Import."

Ohne Import gibt es keinen Stichtag. Die Seite sagt das ("Es gibt noch keinen Import und damit keinen Stichtag.")
und folgt dann diesen Regeln: Bei einem Bankkonto gilt dessen Startdatum, für die Kassa geben Sie den ersten Tag
selbst an, und die Umsatzsteuer aus der Zeit davor lässt sich ohne Import gar nicht übertragen.

## Eröffnungssalden von Bankkonten und Kassa

Der Eröffnungssaldo ist der Kontostand am ersten Tag. Sie entnehmen ihn dem Kontoauszug oder dem Kassasturz.

1. Öffnen Sie die Seite **Eröffnungssalden**. Unter **Konten und Kassa** steht jedes Bankkonto und die Kassa
   mit Art (**Bankkonto** oder **Kassa**), **Eröffnungsbuchung am** (Datum, sonst "Noch kein Datum"),
   **Eröffnungssaldo** ("nicht gesetzt", solange nichts eingetragen ist) und **Saldo heute laut MARIE**.
2. Vergleichen Sie den **Saldo heute laut MARIE** mit Ihrem Kontoauszug oder Kassastand. MARIE kennt aus dem
   Export keinen Saldo und kann ihn deshalb nicht selbst vorschlagen; der heutige Buchsaldo ist nur ein
   Vergleich.
3. Tragen Sie im Feld **Neuer Eröffnungssaldo für ...** den Betrag ein, zum Beispiel `1.234,56` oder
   `-250,00` (negativ ist möglich), und wählen Sie **Speichern**.
4. Nur bei der Kassa ohne Stichtag: Tragen Sie zusätzlich **Erster Tag des ersten Jahres in MARIE (für ...)**
   ein. Er muss ein 1. Jänner sein, zum Beispiel `1.1.2026`.

Die Seite meldet das Ergebnis: **Eröffnungssaldo von ... gesetzt**, **geändert auf ...**, **entfernt** oder
"Nichts geändert", wenn schon derselbe Betrag gilt.

Was dahinter passiert: Eine Eröffnungsbuchung zwischen dem Konto und dem verborgenen Konto
`opening_balance` (Eigenkapital). Sie berührt weder Einnahmen noch Ausgaben und keine Steuerzeile. Beim
Bankkonto trägt sie das Startdatum des Kontos, bei der Kassa den Stichtag.

- Ändern: Ein neuer Betrag storniert die geltende Buchung und bucht neu, in einem Schritt. Der Verlauf
  bleibt im Journal sichtbar.
- Entfernen: Das Feld leer lassen oder `0` eintragen entfernt den Eröffnungssaldo.
- Ein stillgelegtes Bankkonto wird angezeigt, aber nicht bearbeitet; nehmen Sie es zuerst unter
  **Bankkonten** wieder in Verwendung.
- Liegt der Tag in einem abgeschlossenen Jahr, wird der Befehl abgelehnt.

## Umsatzsteuer aus der Zeit davor

Hat das alte System einen Umsatzsteuer-Zeitraum vor dem Stichtag eingereicht, der am Stichtag noch nicht
bezahlt war, übertragen Sie ihn hier. Der Abschnitt **Umsatzsteuer aus der Zeit davor** erscheint nur mit
Stichtag; ohne Import steht dort der Hinweis, dass es einen Import braucht.

1. Unter **Zeiträume mit übertragener Umsatzsteuer** stehen die Zeiträume, die MARIE kennt (zum Beispiel in
   einem früheren Import als "in der Vorgängersoftware eingereicht" markiert). Tragen Sie bei jedem im Feld
   **Betrag der eingereichten Erklärung für ...** den Betrag der Erklärung ein: eine Zahllast positiv, ein
   Guthaben negativ. Wählen Sie **Speichern**.
2. Fehlt ein Zeitraum in der Liste, fügen Sie ihn unter **Zeitraum hinzufügen** hinzu: **Art des Zeitraums**
   (**Quartal** oder **Monat**), **Jahr** (vierstellig, zum Beispiel 2025), Monat oder Quartal, **Betrag der
   eingereichten Erklärung**, dann **Zeitraum hinzufügen**. Der Betrag darf hier nicht 0 sein.
3. Ein Zeitraum, der vor dem Stichtag schon bezahlt war, bekommt den Betrag `0`. Das heißt "nichts offen" und
   wird als "nichts offen" angezeigt; es unterscheidet sich von "nicht gesetzt". Damit weiß MARIE, welche
   Zeiträume noch auf einen Betrag warten.

Den Betrag kennt MARIE nicht: Das alte System exportiert keine eingereichten Zahlen, Sie tippen ihn aus der
Erklärung ab. Ein Zeitraum, der am Stichtag noch gar nicht eingereicht war, wird zuerst im alten System
eingereicht und dann hier eingetragen.

Was dahinter passiert: Der Betrag wird bei der Umsatzsteuer-Zahllast gebucht (gegen `opening_balance`), ohne
Steuercode; keine Umsatzsteuer-Erklärung und kein Gewinn ändert sich. Kommt die Zahlung später auf dem
Bankkonto an und wird dem Finanzamt zugeordnet (siehe [steuerkonto.md](steuerkonto.md) und [bank.md](bank.md)), gleicht
sie den Betrag aus. Die Umsatzsteuer-Position der [Übersicht](uebersicht.md) zählt nur Zeiträume ab dem Stichtag plus diese
offenen Beträge. Das Verfahren entspricht dem Nettoverfahren, das MARIE heute verwendet.

Regeln, die der Befehl prüft:

- Der Zeitraum muss vor dem Stichtag enden.
- Ein Monat und ein Quartal, die sich überlappen und beide einen Betrag haben, sind nicht erlaubt.
- Eine bereits gesetzte "0" lässt sich nicht auf "nicht gesetzt" zurücknehmen, nur durch einen Betrag ersetzen;
  ein leeres Feld wird als 0 gespeichert.
- Liegt der Stichtag in einem abgeschlossenen Jahr und muss gebucht werden, wird abgelehnt.

## Übernommene Anlagen

Anlagen, die Sie vor dem Stichtag gekauft haben, führt MARIE im Anlagenverzeichnis weiter, damit es ab dem
ersten MARIE-Jahr vollständig ist. Das Übernehmen geschieht auf der Seite **Anlagen** (siehe
[anlagen.md](anlagen.md)), nicht auf dieser Seite:

- **Anlage übernehmen** öffnet das Formular (erst möglich, wenn ein Import abgeschlossen ist, weil er den
  Stichtag festlegt). Sie tragen Lieferant, Anschaffungskosten netto, den **Restwert am Stichtag** (so wie
  zuletzt erklärt) und freiwillig die **Restnutzungsdauer** in ganzen oder halben Jahren ein.
- Vorschläge kommen aus dem Import: Belegpositionen, die das alte System als Anlage markiert hat, aus den
  als gebucht übernommenen Belegen. Sie ergänzen Nutzungsdauer und Restwert oder lehnen einen Vorschlag ab
  (zum Beispiel ein geringwertiges Wirtschaftsgut, das sofort als Aufwand gebucht wurde).
- Der Restwert ist kein Aufwand: Er eröffnet nur die Anlage. MARIE schreibt den Restwert linear über die
  Restnutzungsdauer ab dem Stichtag ab; davor wird nichts abgeschrieben. Der eingetragene Restwert gilt, weil er
  so erklärt wurde; der Wert nach MARIEs Plan wird nur zum Vergleich gezeigt.
- Eine voll abgeschriebene Anlage, die Sie noch nutzen, übernehmen Sie mit dem Restwert 0.
- Eine Anlage, die Sie in einem offenen importierten Jahr gekauft haben, ist keine Übernahme: Ihr Beleg
  kommt als gewöhnlicher Beleg in die Prüfung und die Anlage läuft wie ein neuer Kauf durchs Verzeichnis.

## Offene Posten bei einem harten Schnitt

Sind alle importierten Jahre abgeschlossen, übernimmt MARIE keine unbezahlten Rechnungen und Belege zum
Stichtag. Der Importentwurf empfiehlt deshalb, das letzte alte Jahr offen zu importieren (siehe
[import-sevdesk.md](import-sevdesk.md)).

## Für Agenten

- `opening.overview` liest Stichtag, Konten, Eröffnungssalden, heutige Salden und die Zeiträume der
  übertragenen Umsatzsteuer (Scope `bank:read`).
- `opening.set_balance` setzt den Eröffnungssaldo eines Bankkontos oder der Kassa (Risiko `book`);
  `expectedEntryId` verhindert, dass ein Agent eine zwischenzeitlich geänderte Buchung überschreibt.
- `opening.set_vat_carry_over` überträgt die Umsatzsteuer eines Zeitraums (Scope `filings:write`, Risiko `book`).
- `asset.take_over_candidates`, `asset.take_over`, `asset.dismiss_candidate`, `asset.undo_dismiss_candidate`,
  `asset.remove_taken_over` für die übernommenen Anlagen.

Alle Befehle: [befehle/opening.md](befehle/opening.md), [befehle/asset.md](befehle/asset.md).

## Grenzen

- Die Version-Prüfung (`expectedEntryId`) ist optional: Ein Agent, der sie weglässt, überschreibt trotzdem.
- Keine Eröffnungssalden für Forderungen, Verbindlichkeiten oder Eigenkapital (doppelte Buchführung ist nicht
  Teil davon); das Bruttoverfahren braucht diese Zeile nicht.
- Eine Korrektur eines außerhalb eingereichten Zeitraums ist nicht vorgesehen.
- Mit einem echten Import und Kontoauszug wurde noch nichts ausprobiert; es gibt keinen e2e-Test mit
  Stichtag, weil der Test-Rahmen keinen abgeschlossenen Importlauf erzeugen kann.
- Übernommene Anlagen sind nach dem Buchen nicht mehr änderbar; ein Vorschlag in Fremdwährung wird nicht
  umgerechnet (das Formular lässt die Kosten leer); der Lieferant ist Text, kein Kontakt.
- Ob der Restwert von MARIEs Regel abweichen darf, ist eine offene Frage für die Steuerberatung
  ([../TAX_ADVISOR_QUESTIONS.md](../TAX_ADVISOR_QUESTIONS.md), Q-47 und Q-51). Nichts davon wurde von einer
  Steuerberatung geprüft.

## Siehe auch

- [anlagen.md](anlagen.md), [import-sevdesk.md](import-sevdesk.md), [bank.md](bank.md),
  [umsatzsteuer.md](umsatzsteuer.md), [steuerkonto.md](steuerkonto.md), [uebersicht.md](uebersicht.md)
- [../adr/0027-carry-over-into-the-first-marie-year.md](../adr/0027-carry-over-into-the-first-marie-year.md),
  [../adr/0028-asset-register.md](../adr/0028-asset-register.md),
  [../adr/0022-open-years-from-another-system.md](../adr/0022-open-years-from-another-system.md)
