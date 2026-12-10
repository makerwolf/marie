# Anzahlungs- und Schlussrechnungen

Verlangen Sie Geld, bevor Sie leisten, stellen Sie eine **Anzahlungsrechnung** aus. Ist die Leistung erbracht,
rechnen Sie sie mit einer **Schlussrechnung** insgesamt ab; sie zieht ab, was auf die Anzahlungsrechnungen
eingegangen ist. Beides sind Rechnungen mit eigener Art im selben Editor und derselben Nummernreihe; Zahlungen,
PDF, Versand und Protokoll arbeiten wie bei einer gewöhnlichen [Rechnung](rechnungen.md).

## Wo Sie es finden

- Im Editor eines Rechnungsentwurfs (**Rechnungen** > **Neue Rechnung**) wählen Sie unter **Art des
  Dokuments** zwischen **Rechnung**, **Anzahlungsrechnung** und **Schlussrechnung**.
- In der Liste unter **Rechnungen** filtert **Art** nach diesen drei; der Reiter **Abgerechnet** zeigt
  Anzahlungsrechnungen, die eine Schlussrechnung abgerechnet hat.
- Die Art lässt sich nur im Entwurf wählen. Mit der Nummer steht sie fest („Die Art steht fest: Die Rechnung
  hat schon eine Nummer.“).

## Anzahlungsrechnung ausstellen

1. Neue Rechnung anlegen, **Anzahlungsrechnung** wählen („Sie fordern Geld an, bevor Sie leisten. Die
   Schlussrechnung zieht später ab, was darauf eingegangen ist.“).
2. Statt des Leistungsdatums steht dort **Voraussichtlicher Leistungszeitraum**. Er beginnt leer: der
   Leistungszeitpunkt ist eine Entscheidung, nicht das heutige Datum. Tragen Sie **Voraussichtlicher
   Leistungszeitpunkt** ein, oder bei einem Zeitraum **Voraussichtlich von** und **Voraussichtlich bis**.
   Ist keiner vereinbart, wählen Sie **Kein Leistungszeitpunkt vereinbart**; die Rechnung sagt dann, dass keiner
   vereinbart ist.
3. Positionen, Prüfung und Ausstellen wie bei der [Rechnung](rechnungen.md). Der Dialog zeigt die Daten als
   „Rechnungsdatum …, voraussichtliche Leistung …, fällig …“. Die ausgestellte Seite nennt **Voraussichtliche
   Leistung** und trägt die Kennzeichnung **Anzahlungsrechnung**.
4. Die Zahlung erfassen Sie wie bei jeder Rechnung (**Zahlung erfassen**). Die Steuer entsteht, wie bei
   jeder Rechnung unter Istbesteuerung, mit der Zahlung.

Die Anzahlungsrechnung kennt keinen **Rabatt auf das ganze Dokument**. Das Länder-Modul für Österreich ist für
Istbesteuerung geschrieben und lehnt Anzahlungs- und Schlussrechnungen bei Besteuerung nach vereinbarten Entgelten ab, bis dieser
Fall geklärt ist ([ADR-0023](../adr/0023-advance-and-final-invoices.md)).

## Schlussrechnung ausstellen

1. Neue Rechnung für denselben Kunden anlegen, **Schlussrechnung** wählen („Sie rechnen die ganze Leistung ab und
   ziehen ab, was auf Anzahlungsrechnungen eingegangen ist.“).
2. Der Block **Anzahlungsrechnungen** fragt, welche Anzahlungsrechnungen dieses Kunden die Schlussrechnung
   abrechnet. Zuerst wählen Sie den Kunden („Wählen Sie zuerst den Kunden.“). Die Liste bietet ausgestellte,
   teilweise bezahlte und bezahlte Anzahlungsrechnungen desselben Kunden und derselben Währung an, die nicht
   storniert sind und nicht schon eine andere Schlussrechnung abrechnet. Jeder Eintrag zeigt „Nummer vom Datum“
   sowie „Betrag … · eingegangen …“; **Öffnen** zeigt die Anzahlungsrechnung. Gibt es keine, sagt der Block das.
3. Mit dem Häkchen **Anzahlungsrechnung <Nummer> abrechnen** wählen Sie mindestens eine. Eine Schlussrechnung
   ohne Anzahlungsrechnung wird nicht ausgestellt.
4. Der Block **Abzug und Restbetrag** zeigt, wie die Rechnung heute ausgestellt würde: **Gesamtbetrag brutto**,
   je Anzahlungsrechnung und Steuersatz Netto und Steuer, **Abzüglich Anzahlungen (brutto)** und **Noch zu
   zahlen**. Nach dem Speichern erscheint er; beim Ausstellen wird festgehalten, was bis dahin eingegangen ist.
5. Positionen, Prüfung und Ausstellen wie bei der [Rechnung](rechnungen.md).

Besonderheiten:

| Fall | Was MARIE tut |
|---|---|
| Auf der Anzahlungsrechnung ist nichts eingegangen | Es wird nichts abgezogen; die Anzahlungsrechnung gilt trotzdem als abgerechnet. Beim Ausstellen folgt ein Hinweis |
| Die Anzahlungen decken den ganzen Betrag | Die Schlussrechnung wird als bezahlt ausgestellt; es bleibt nichts zu zahlen |
| Eine Zahlung der Anzahlungsrechnung ist noch ein Buchungsentwurf | Die Schlussrechnung lässt sich nicht ausstellen; buchen oder verwerfen Sie die Zahlung zuerst |
| Steuersatz der Anzahlung kommt in den Positionen nicht vor | Nicht abrechenbar („Eine Änderung des Steuersatzes zwischen Anzahlung und Leistung kann MARIE nicht abrechnen.“) |
| Mehr eingegangen als die Positionen zu diesem Steuersatz hergeben | Nicht abrechenbar; Positionen prüfen oder die Anzahlungsrechnung aus der Auswahl nehmen |
| Eine gewählte Anzahlungsrechnung steht nicht mehr zur Verfügung | Hinweis mit **Aus der Auswahl nehmen** |

Diese Probleme stehen im Block **So lässt sich die Schlussrechnung noch nicht ausstellen**.

Auf der ausgestellten Schlussrechnung zeigt der Block **Abzug der Anzahlungen** Zeilen „vom Datum, Steuersatz“ mit
Links, **Abzüglich Anzahlungen (brutto)** und **Noch zu zahlen nach Abzug**. Die Zahlung wird mit dem Restbetrag
vorbelegt. War auf eine Anzahlungsrechnung nichts eingegangen, steht dort „es wurde nichts abgezogen“.

## Eine Anzahlung auf einer gewöhnlichen Rechnung abziehen

Nicht jede Anzahlung wird mit einer Schlussrechnung abgerechnet. Auf jeder gewöhnlichen **Rechnung** können Sie
einen Teil einer Anzahlung abziehen, oder alles, was davon übrig ist (ADR-0047). Zum Beispiel: 1.200,00 € sind auf
eine Anzahlungsrechnung eingegangen, die erste Teilrechnung zieht 300,00 € ab, die zweite zieht den Rest ab.

- Im Editor einer Rechnung (Art **Rechnung**) erscheint der Abschnitt **Anzahlung abziehen**, sobald der Kunde
  Anzahlungsrechnungen hat, von denen noch etwas übrig ist. Hat er keine, sehen Sie den Abschnitt nicht.
- Jede Anzahlungsrechnung steht mit Nummer, Datum und **Noch übrig** (was darauf eingegangen ist, abzüglich dessen,
  was andere Rechnungen schon abgezogen haben) da. Haken Sie sie an, erscheint das Feld **Abzuziehender Betrag
  (brutto)**. **Lassen Sie es leer, wird alles abgezogen, was übrig ist.** Mit der Tabulatortaste und der
  Leertaste lässt sich der Abschnitt ohne Maus bedienen.
- Darunter zeigt **Abzug und Restbetrag**, wie die Rechnung heute ausgestellt würde: die Abzüge je Steuersatz,
  **Abzüglich Anzahlungen (brutto)** und **Noch zu zahlen**. Die Beträge kommen vom Server.
- Der Abzug nimmt nur von den Steuersätzen, die die Rechnung selbst hat, und höchstens so viel, wie die Positionen mit
  diesem Satz hergeben. Ist der Betrag größer als das, was möglich ist, sagt der Block das in einem Satz, und die
  Rechnung lässt sich noch nicht ausstellen. Ist nichts mehr übrig, steht das ebenfalls dort.
- Zusammen mit einem **Rabatt auf das ganze Dokument** lässt sich keine Anzahlung abziehen: Ist ein Rabatt eingetragen,
  verschwindet die Auswahl mit einem kurzen Hinweis; entfernen Sie den Rabatt, kehrt sie zurück.
- Beim Ausstellen werden die Abzüge festgehalten. Die ausgestellte Rechnung bleibt eine **Rechnung** (Titel und
  Nummer), zeigt aber wie eine Schlussrechnung den Block **Abzug der Anzahlungen** und **Noch zu zahlen nach Abzug**.
  Im PDF steht derselbe Block, in der E-Rechnung sind die Anzahlungsrechnungen als vorangegangene Rechnungen genannt
  und der abgezogene Betrag als bereits bezahlt. Der Code zum Bezahlen (Zahlen mit Code) nennt den Restbetrag. Decken
  die Abzüge den ganzen Betrag, wird die Rechnung als bezahlt ausgestellt.
- Die Anzahlungsrechnung wird dadurch **nicht** abgerechnet; sie bleibt, wie sie ist, und kann weiter bezahlt
  werden. Auf ihrer Seite zeigt **Davon abgezogen** die Rechnungen, die abgezogen haben (mit Link und Betrag), und
  **Noch übrig**, was für eine weitere Rechnung bleibt. Nur eine Schlussrechnung rechnet ab (siehe oben); sie zieht
  ab, was dann noch übrig ist.
- Solange eine ausgestellte Rechnung von einer Anzahlungsrechnung abzieht, lässt diese sich nicht stornieren oder wieder
  öffnen („Andere Rechnungen ziehen etwas von dieser Anzahlungsrechnung ab“), und eine Rückzahlung oder das Rückgängigmachen
  einer Zahlung geht nur bis zu dem, was übrig ist. Stornieren oder öffnen Sie die abziehende Rechnung wieder, gibt sie
  ihren Abzug frei.

## Ein Guthaben nach einer Überzahlung

Hat ein Kunde mehr überwiesen, als die Rechnung offen hatte, können Sie den Rest als Anzahlungsrechnung festhalten: Bei
der Bankbewegung legt **Guthaben des Kunden anlegen** den Entwurf an, Sie stellen ihn aus und ordnen den Rest der
Bewegung zu. Dann zieht jede spätere Rechnung davon ab. Die Schritte stehen in [bank.md](bank.md), Abschnitt „Der
Kunde hat zu viel überwiesen“.

## Der Stand „Abgerechnet“

Sobald eine ausgestellte Schlussrechnung eine Anzahlungsrechnung nennt, wird diese **Abgerechnet**, ob bezahlt oder
nicht. Auf ihr sind dann keine Zahlungen oder Rückzahlungen mehr möglich, und sie lässt sich weder stornieren
noch wieder öffnen. Die Seite erklärt das und bietet **Schlussrechnung <Nummer> öffnen** an. Eine Banküberweisung,
die ihre Nummer nennt, schlägt MARIE für die Schlussrechnung vor.

## Korrigieren

- Eine Anzahlungsrechnung mit Zahlungen stornieren Sie wie jede Rechnung: erst zurückzahlen
  ([Rechnungen](rechnungen.md), Abschnitt zum Stornieren).
- Ist sie abgerechnet, ändern Sie zuerst die Schlussrechnung: stornieren, oder wieder öffnen und die Auswahl ändern.
- Stornieren Sie eine Schlussrechnung, werden ihre Anzahlungsrechnungen frei: Sie kehren in den Stand zurück, den ihre
  Zahlungen ergeben, und eine neue Schlussrechnung kann sie nennen. Das vorab eingegangene Geld bleibt dort gebucht,
  wo es ist.
- Eine wieder geöffnete Schlussrechnung nimmt die Abzüge beim nächsten Ausstellen neu.
- Eine Schlussrechnung, die ihre Abzüge ganz decken, lässt sich stornieren und wieder öffnen.

## Für Agenten

Rechte wie bei Rechnungen. Referenz: [befehle/invoice.md](befehle/invoice.md).

- `invoice.draft.create` und `invoice.draft.update`: nehmen die Art (`regular`, `advance`, `final`). Eine
  Anzahlungsrechnung braucht ihren erwarteten Zeitraum oder `noSupplyTimeAgreed`; eine Schlussrechnung nennt ihre
  Anzahlungsrechnungen mit `advanceInvoiceIds`.
- `invoice.advance_candidates`: lesen, welche Anzahlungsrechnungen eine Schlussrechnung für einen Kontakt nennen
  könnte; mit `for: 'regular'` (oder dem Entwurf einer gewöhnlichen Rechnung als `finalId`) nur die, von denen noch
  etwas übrig ist, mit `leftGross` und `leftByRate`.
- `invoice.draft.create` und `invoice.draft.update` einer gewöhnlichen Rechnung nehmen `advanceDeductions`: Liste
  aus `advanceInvoiceId` und optional `amount` (brutto, kleinste Einheit; ohne Betrag: alles, was übrig ist).
  `invoice.get` zeigt den Plan (`advancePlan`), bei einer Anzahlungsrechnung `creditLeft` und `deductedBy`.
- `invoice.validate`, `invoice.issue`, `invoice.cancel`, `invoice.record_payment`: wie bei Rechnungen. Die
  Freigabe zum Ausstellen zeigt Art und abgezogene Anzahlungsrechnungen an.

## Grenzen

- Ist auf eine Anzahlungsrechnung nichts eingegangen, warnt MARIE nur beim Ausstellen; die Frage (Q-52) liegt bei
  der Steuerberatung. Nichts hiervon ist von einer Steuerberatung geprüft.
- Eine Änderung des Steuersatzes zwischen Anzahlung und Leistung kann MARIE nicht abrechnen.
- Der Editor erklärt nicht, warum ein erwarteter Leistungszeitpunkt abgelehnt wird, wenn er hinter dem letzten Tag
  liegt, den das Länder-Modul kennt (Ende 2027).
- Ein einmal gespeicherter erwarteter Zeitraum lässt sich nicht wieder zurücknehmen; der Editor zeigt dann „nicht
  gespeichert“.
- Der Stornobeleg einer Schlussrechnung zeigt die Abzüge nicht.
- Abzug auf gewöhnlichen Rechnungen: Der Abschnitt zeigt Beträge in der Währung der Anzahlungsrechnung (sie muss die der
  Rechnung sein); die Seite der Anzahlungsrechnung zeigt „Noch übrig“ je Steuersatz nicht, nur den Gesamtbetrag. Nichts
  hiervon ist von einer Steuerberatung geprüft; das PDF und die E-Rechnung wurden nur in Tests, nicht auf Papier oder in
  einem Prüfdienst angesehen.
- Die Freigabeansicht zeigt Beträge immer in Euro.
- Aus dem alten System kommt eine Anzahlungsrechnung als gewöhnliche Rechnung mit der Kennzeichnung
  **Anzahlungsrechnung**; Schlussrechnungen aus dem alten System kommen nicht herein.
- Die PDFs wurden nur als Bild angesehen, nicht auf Papier.

## Siehe auch

- [Rechnungen](rechnungen.md), [Angebote](angebote.md), [Bank](bank.md), [Import aus sevdesk](import-sevdesk.md)
- [ADR-0023](../adr/0023-advance-and-final-invoices.md), [ADR-0021](../adr/0021-tax-period-of-corrections.md),
  [Spike-Notizen 0024](../spikes/0024-invoices-notes.md), [0025](../spikes/0025-web-invoices-notes.md)
