# Privat

Die Seite **Privat** zeigt, wann Geld aus dem Unternehmen zu Ihnen oder von Ihnen ins Unternehmen floss und was
die Einkommensteuer gekostet hat. Es zählt der Tag der Buchung. Die Seite liest nur: Gebucht wird anderswo (Bank,
Belege, Rechnungen, Import); hier sehen Sie das Ergebnis, ein Jahr nach dem anderen.

## Wo Sie es finden

- Navigation: **Privat** (sichtbar mit dem Recht `ledger:read`); Tastatur: `g`, dann `p`. Adresse:
  `/private`, ohne Angabe gilt **Dieses Jahr**. Ein alter Link mit `?year=2025` funktioniert weiter: Er wird zum
  Zeitraum dieses Kalenderjahres (das laufende Jahr als **Dieses Jahr**, ein anderes als **Benutzerdefiniert** von
  1. Jänner bis 31. Dezember).
- Oben steht die Zeile mit dem Zeitraum und der Schaltfläche **Filter** (ADR-0055) und ersetzt die Jahreswahl: **Zeitraum** (dieser oder letzter Monat, Quartal oder Jahr,
  ein bestimmter Monat oder ein bestimmtes Quartal, **Alle Zeiträume**, **Benutzerdefiniert**; ein Zeitraum darf über mehrere
  Jahre reichen), hinter **Filter** die **Richtung** (**Einlage** oder **Entnahme**; Einkommensteuer zählt als Entnahme) und der
  **Betrag von** und **Betrag bis** (ohne Vorzeichen, beide Grenzen gelten mit). Es zählt
  der Tag der Buchung. Abgeschlossene, aus einem anderen System übernommene Jahre sind eingeschlossen.
- Jeder gesetzte Filter steht als Chip mit „×“ da, **Alle Filter entfernen** nimmt alle weg (auch einen anderen
  Zeitraum als **Dieses Jahr**). Zeitraum, Richtung und Betrag stehen in der Adresse (`period`, `from`, `to`, `dir`,
  `min`, `max`).

## Was die Seite zeigt

Gibt es im Zeitraum keine Buchung auf dem Privatkonto, steht **Im Zeitraum „…“ gibt es keine Buchung auf dem Privatkonto.**
Leeren Richtung, Betrag oder ein anderer Zeitraum die Liste, sagt die Seite das und bietet **Alle Filter entfernen** an. Sonst zeigt die Seite zwei Tabellen mit denselben fünf Spalten:

| Spalte | Inhalt |
|---|---|
| **Entnahmen** | Geld ging aus dem Unternehmen zu Ihnen. |
| **Einlagen** | Geld kam von Ihnen ins Unternehmen. |
| **Einkommensteuer** | Zahlungen an das Finanzamt für Einkommensteuer samt Vorauszahlungen; eine Rückerstattung steht als negativer Betrag in dieser Spalte, nicht als Einlage. Aufgeklappt zeigt die Zeile **Einkommensteuer** und **Nebengebühren** getrennt (Anspruchszinsen, Zuschläge). |
| **Privat bezahlte Belege** | Ein Beleg (oder eine Rechnungszahlung, über Agenten), der aus privaten Mitteln bezahlt wurde (Zahlungskonto **Privat**), mit dem Link **Beleg öffnen** oder **Rechnung öffnen**. Das sind in den Büchern auch Einlagen oder Entnahmen, sie stehen aber getrennt, damit die Spalte der Einlagen echte Überweisungen enthält. |
| **Privatanteil einer Ausgabe** | Der private Teil einer Belegzeile, den Sie beim Buchen eines Belegs eingetragen haben ([belege.md](belege.md), „Privatanteil einer Ausgabe“). Das Unternehmen hat ihn bezahlt, er ging aber zu Ihnen: Er zählt wie eine Entnahme (positiver Betrag, wie gebucht), nicht als Betriebsausgabe. Mit dem Link **Beleg öffnen**; in der CSV-Datei steht er mit der Art **Privatanteil einer Ausgabe**. |

- **Summen pro Monat** mit der Zeile **Summe: …** für den Zeitraum; reicht der Zeitraum über mehrere Jahre, steht
  bei jedem Monat sein Jahr. Sind eine Richtung oder ein Betrag gesetzt, sind es die Summen der gezeigten Zeilen,
  und die Zeile trägt den Zusatz **(gefiltert)**.
- **Buchungen auf dem Privatkonto**: eine Zeile pro Bewegung mit Datum und **Buchungstext**, der zur Buchung im
  **Journal** führt ([journal.md](journal.md)).

Einlagen und privat bezahlte Belege stehen als positive Beträge in ihrer Spalte; sie verringern, was Sie dem
Unternehmen schulden. Summen gelten je Währung, es wird nicht umgerechnet. Die Kassa ist nicht Teil der Seite.
Hat eine Buchung mehrere Zeilen auf Privatkonten, ergibt das mehrere Zeilen in der Tabelle; Einkommensteuer und
ihre Nebengebühren in derselben Buchung stehen in einer Zeile.

**Als CSV laden** speichert die gezeigten Zeilen der Tabelle als Datei `privat-<Jahr>.csv` (ein Kalenderjahr), sonst mit den Tagen des Zeitraums (`privat-2025-11-01_2026-02-28.csv`, `privat-alle.csv`) (Spalten Datum, Art, Teil,
Buchungstext, Betrag, Währung); die Datei wird im Browser aus den Zeilen gebaut, je Buchungszeile eine Zeile.

## Woher private Buchungen kommen

- **Bank:** Auf einer offenen Bewegung bucht **Als Privatentnahme buchen** (Ausgang) oder **Als Privateinlage buchen**
  (Eingang) mit einem Klick zwischen Bankkonto und Privatkonto. Wollen Sie den Entwurf zuerst ansehen oder einen
  Buchungstext angeben, wählen Sie unter **Ohne Beleg buchen** die Art **Privat** (**Eine private Entnahme oder
  Einlage, ohne Umsatzsteuer**). Zahlungen
  an das Finanzamt für Einkommensteuer buchen Sie mit der Art **Finanzamt** ([steuerkonto.md](steuerkonto.md)).
  Siehe [bank.md](bank.md).
- **Vorschläge für private IBANs:** Tragen Sie unter **Einstellungen**, **Meine Firma** (**Private IBANs**) Ihre
  privaten Konten ein (bis zu 10; sie stehen auf keiner Rechnung, siehe [einstellungen.md](einstellungen.md)),
  markiert die Bankseite offene Bewegungen von oder zu diesen IBANs mit **Vorschlag: Privatentnahme** oder
  **Vorschlag: Privateinlage**. **Alle Privatvorschläge übernehmen (n)** legt für jede einen Entwurf an; gebucht
  wird erst, wenn Sie ihn buchen.
- **Belege und Rechnungen:** Beim Buchen eines Belegs wählen Sie als Zahlungskonto **Privat** (**Aus privaten
  Mitteln bezahlt (Einlage)**). Diese Buchungen erscheinen als **Privat bezahlte Belege**
  ([belege.md](belege.md)). Bei der Zahlung einer Rechnung bietet die Weboberfläche nur **Bank** und **Bar**
  ([rechnungen.md](rechnungen.md)).
- **Import:** Beim Übernehmen aus sevdesk kann ein Buchungskonto das Ziel **Privat** (Entnahme oder Einlage) oder
  **Einkommensteuer** bekommen; der Import bucht dann die zugehörige Bankbewegung. Konten abgeschlossener Jahre,
  die privat sind, werden als Privatkonto eingeordnet, die Beträge bleiben wie gebucht
  ([import-sevdesk.md](import-sevdesk.md)).
  Hat ein Beleg betriebliche und private Positionen und wurde mit einer einzigen Überweisung bezahlt, entsteht ein
  Beleg aus den betrieblichen Positionen und auf derselben Banktransaktion eine **Privatentnahme** über die privaten
  Positionen (eine Entnahme, kein Aufwand mit privatem Anteil).

## Für Agenten

Siehe [befehle/private.md](befehle/private.md) und [befehle/bank_transaction.md](befehle/bank_transaction.md).

- `private.list`: das private Geld eines Jahres oder eines Zeitraums (`year`, oder `from` und `to`; dazu `direction` und `amountFrom`/`amountTo`): jede gebuchte Zeile auf dem Privatkonto mit Art (Entnahme,
  Einlage, Einkommensteuer mit Teil, privat bezahlter Beleg und Privatanteil einer Ausgabe, beide mit Link zum Dokument) und Summen je Monat und Art.
- `bank_transaction.private_proposals`: offene Bewegungen mit einer privaten IBAN und der Vorschlag.
- `bank_transaction.book_private_proposals`: mehrere Vorschläge auf einmal als Entwurf bestätigen.
- `bank_transaction.book` mit der Art `private` oder `tax_office`: einzelne Bewegungen buchen.
- `organization_profile.set` ändert die privaten IBANs; sie braucht die Freigabe einer Person.

## Grenzen

- Die Seite wurde nicht von Hand angesehen und hat nur für den Privatanteil einen End-to-End-Test; es gibt keine
  Seitenaufteilung (ein Jahr eines Einzelunternehmers ist klein).
- Der Vorschlag braucht die gespeicherte IBAN der Gegenseite ohne Leerzeichen in der Bewegung gleich einer der
  privaten IBANs; steht sie mit Leerzeichen, erscheint der Vorschlag nur im Seitenfenster der Bewegung. Nur offene
  Bewegungen werden vorgeschlagen und immer ganz gebucht. Die Schaltfläche bestätigt alle Vorschläge des gezeigten
  Bankkontos (bis 200), nicht nur die geladenen Zeilen. Ihre eigene IBAN eines anderen Bankkontos der Organisation
  gilt nicht als privat.
- Import: Eine Einnahme-Buchung (Einlage, Erstattung) erreicht die Abbildung nur auf den eingebauten Konten oder
  einem Konto mit genau dem Namen Privatentnahmen, Privateinlagen oder Einkommensteuer; der Einkommensteuerteil
  bucht auf das Privatkonto. Ohne das Systemkonto **Privat** (kein Kontenplan installiert) fehlt das Konto in der
  Seite. Ein von einem früheren Lauf angelegtes Konto wird nicht nachträglich umgestuft. Nichts davon lief mit
  der echten Datei.
- Import, aufgeteilte Belege: genau eine Bankzahlung; die Teile müssen auf den Cent aufgehen; der private Eintrag
  hängt mit dem Beleg nur über die gemeinsame Banktransaktion zusammen; noch nie mit dem echten Export ausgeführt.
- Entnahmen von Waren gehören nicht dazu. Der private Anteil von Kosten steht seit dem Privatanteil einer Belegzeile
  in der eigenen Spalte; die Aufteilung wurde von keiner Steuerberatung geprüft (Q-80).

## Siehe auch

- [bank.md](bank.md), [steuerkonto.md](steuerkonto.md), [einstellungen.md](einstellungen.md),
  [journal.md](journal.md), [import-sevdesk.md](import-sevdesk.md).
- [ADR-0040](../adr/0040-private-withdrawals-deposits-and-income-tax.md).
