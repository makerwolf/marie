# Steuerkonto

Zahlungen an das Finanzamt und Gutschriften davon buchen Sie in MARIE nicht als gewöhnliche Ausgabe, sondern
aufgeteilt nach den Abgaben, die sie betreffen: Umsatzsteuer, Einkommensteuer und die Zuschläge und Zinsen dazu.
Dieselbe Aufteilung gilt für eine Verrechnung am Abgabenkonto, bei der kein Geld über die Bank geht. Die Seite
beschreibt, wie MARIE solche Bewegungen erkennt, wie Sie die Teile eintragen und was daraus gebucht wird.

Nichts davon hat eine Steuerberatung geprüft; die Quellen und offenen Fragen stehen in
[ADR-0035](../adr/0035-payments-on-the-tax-account.md) und in
[TAX_ADVISOR_QUESTIONS.md](../TAX_ADVISOR_QUESTIONS.md).

## Wo Sie es finden

Es gibt keine eigene Seite. Beides liegt auf der Seite **Bank** ([bank.md](bank.md)):

- Eine Bewegung öffnen, unter **Ohne Beleg buchen** (**Öffnen**) die Art **Finanzamt** wählen.
- Oben auf der Bankseite die Schaltfläche **Umbuchung am Abgabenkonto** (sichtbar mit dem Recht `ledger:write`).

## Wie MARIE eine Bewegung als Finanzamtszahlung erkennt

Erkennen heißt vorschlagen, nie buchen. MARIE erkennt eine Finanzamtsbewegung am Namen der Gegenpartei
(enthält „Finanzamt“), an einer IBAN aus der Liste der Finanzämter des Finanzministeriums (die Liste hat für
2026 und ab 2027 verschiedene Nummern) oder an der Form der Finanzamtskonten. Aus dem Verwendungszweck liest MARIE
die Abgabenart und, wenn das Muster eindeutig ist, den Zeitraum:

- **U** schlägt **Umsatzsteuer** vor,
- **E** schlägt **Einkommensteuer (auch Vorauszahlung)** vor,
- **ZI** schlägt **Zinsen und Zuschläge zur Einkommensteuer** vor.

Säumniszuschläge und Stundungszinsen schlägt MARIE nie selbst einer Steuer zu, weil der Code nicht sagt, zu
welcher sie gehören (**Zuschläge und Zinsen: Wählen Sie die Abgabe, zu der sie gehören**). Nennt der
Verwendungszweck mehrere Abgaben oder keine, tragen Sie die Beträge selbst ein. Eine eingereichte
Umsatzsteuervoranmeldung mit genau diesem Betrag als Zahllast ist ein weiterer Hinweis. Unter **Warum dieser
Vorschlag** nennt die Seite die Gründe.

## Eine Zahlung oder Gutschrift in Teilen buchen

1. Öffnen Sie die Bewegung und wählen Sie unter **Ohne Beleg buchen** die Art **Finanzamt**.
2. Vier Felder erwarten je einen Betrag (Vorschläge sind vorbelegt):

   | Feld | Wohin gebucht |
   |---|---|
   | **Umsatzsteuer** | Auf das Umsatzsteuerkonto: weder Einnahme noch Ausgabe. |
   | **Säumniszuschläge und Stundungszinsen zur Umsatzsteuer** | Betriebsausgabe, Kategorie „Säumniszuschläge und Stundungszinsen zur Umsatzsteuer“. |
   | **Einkommensteuer (auch Vorauszahlung)** | Auf das Privatkonto, keine Betriebsausgabe. |
   | **Zinsen und Zuschläge zur Einkommensteuer** | Privat, nicht absetzbar (Anspruchszinsen, Säumniszuschläge und andere Nebengebühren). |

3. Die Teile müssen zusammen genau den offenen Betrag der Bewegung ergeben. Unter den Feldern steht, ob **Alles
   ist verteilt**, was **Noch nicht verteilt** ist oder dass die Teile **mehr** ergeben.
4. Klicken Sie auf **Als Entwurf anlegen**. Es entsteht ein Entwurf, den Sie wie jede andere Buchung prüfen und
   buchen ([bank.md](bank.md), [journal.md](journal.md)).

Bei einer Gutschrift des Finanzamts gelten dieselben Teile mit umgekehrtem Vorzeichen. Wer Kleinunternehmer ist,
darf einen Umsatzsteuerteil trotzdem buchen (etwa Umsatzsteuer aus einem Reverse-Charge-Vorgang). Die Einkommensteuer
(auch Vorauszahlungen) und ihre Nebengebühren landen auf dem Privatkonto und erscheinen auf der Seite **Privat**
([privat.md](privat.md)), jeweils mit der Zuordnung als Teil **Einkommensteuer** oder **Nebengebühren**.

Die Kategorie für Säumniszuschläge und Stundungszinsen zur Umsatzsteuer legt MARIE beim ersten Gebrauch an, wenn
Ihr Kontenplan sie noch nicht hat. Sie lässt sich nicht stilllegen.

## Umbuchung am Abgabenkonto

Ein Guthaben des einen Teils kann eine Schuld des anderen decken, ohne dass Geld über die Bank geht, zum
Beispiel ein Umsatzsteuerguthaben für die Einkommensteuer-Vorauszahlung.

1. Klicken Sie auf **Umbuchung am Abgabenkonto**.
2. Wählen Sie **Von (dieses Guthaben wird verwendet)** und **Auf (dieser Teil wird bezahlt)**, jeweils einen der
   vier Teile; sie müssen verschieden sein.
3. Tragen Sie **Betrag** und **Datum** ein: der Tag der Umbuchung laut Buchungsmitteilung des Finanzamts.
   Optional ein Buchungstext.
4. Klicken Sie auf **Umbuchen und buchen**.

Anders als sonst legt dieser Dialog die Buchung an und bucht sie sofort. Schlägt das Buchen fehl, bleibt der
Entwurf stehen, und ein neuer Versuch bucht denselben Entwurf (**Der Entwurf wurde angelegt, das Buchen ist
fehlgeschlagen.**). Rückgängig machen lässt sich die Umbuchung mit einer Stornobuchung: Öffnen Sie die Buchung im
Journal und klicken Sie auf **Stornieren** ([journal.md](journal.md)). An der Umbuchung hängt nichts weiter; ein
eingereichter Umsatzsteuer-Zeitraum steht dem nicht im Weg, weil die Buchung keine Umsatzsteuer hat. Ein Datum in einem als eingereicht markierten
Umsatzsteuer-Zeitraum wird abgelehnt, ebenso das Buchen in ein abgeschlossenes Jahr.

## Gewinn: Brutto oder Netto

Wie die Umsatzsteuerzahlungen den Gewinn auf der Übersicht berühren, richtet sich nach der Methode in Ihren
Steuerangaben (**netto** oder **brutto**, siehe [einstellungen.md](einstellungen.md)); die Methode lässt sich nur
zwischen Jahren wechseln und, sobald etwas gebucht ist, derzeit gar nicht.

## Für Agenten

Siehe [befehle/bank_transaction.md](befehle/bank_transaction.md) und
[befehle/tax_account.md](befehle/tax_account.md).

- `bank_transaction.book` mit der Art `tax_office`: eine Zahlung oder Gutschrift in Teilen (`vat`, `vat_charges`,
  `income_tax`, `income_tax_charges`) als Entwurf; die Teile müssen den offenen Betrag genau ergeben.
- `bank_transaction.suggest`: liefert neben Rechnungen und Belegen den Vorschlag für das Finanzamt mit Gründen.
- `tax_account.transfer`: die Umbuchung am Abgabenkonto als Entwurf (festschreiben mit `journal.post`).

## Grenzen

- Wechselt die Methode brutto/netto, rechnet MARIE keine Übergangskorrektur; der Wechsel wird abgelehnt, sobald
  etwas gebucht ist (Q-63).
- Eine Umsatzsteuerschuld, die im Jänner bezahlt wird, zählt MARIE im Jahr der Zahlung (Q-64). Die E-1a-Zeile
  der Zuschläge und die Behandlung einer Rückzahlung solcher Zuschläge sind Annahmen (Q-65). Welcher Tag bei einer
  Verrechnung für die Istbesteuerung zählt, ist ungeprüft.
- Das Muster des Verwendungszwecks einer Überweisung ist nicht belegt; der Zeitraum ist meist leer. Der Hinweis
  durch eine eingereichte Voranmeldung prüft nicht, ob der Zeitraum schon bezahlt ist.
- Kein End-to-End-Test für das Teilformular und den Dialog der Umbuchung.
- Der Import (Abbildung `tax_office_vat`) lief nie mit einer echten Datei oder gegen PostgreSQL im
  End-to-End-Test; Zahlungen eines abgeschlossenen Jahres bleiben, wie sie gebucht waren, und der Bericht listet
  eine Abweichung für die Steuerberatung (siehe [import-sevdesk.md](import-sevdesk.md)).
- Der Rohgewinn eines importierten, abgeschlossenen Jahres zählt dessen technische Umsatzsteuerkonten nicht.
- Der Import der Kontoinformation aus FinanzOnline (Feld `ATEXT`), der Zahlungen genau aufteilt und Verrechnungen
  findet, die nie bei der Bank ankommen, ist nicht gebaut.

## Siehe auch

- [bank.md](bank.md), [umsatzsteuer.md](umsatzsteuer.md), [privat.md](privat.md), [journal.md](journal.md).
- [ADR-0035](../adr/0035-payments-on-the-tax-account.md), [TAX_ADVISOR_QUESTIONS.md](../TAX_ADVISOR_QUESTIONS.md),
  [Notizen 0030](../spikes/0030-bank-notes.md).
