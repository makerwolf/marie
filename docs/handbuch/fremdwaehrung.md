# Fremdwährung

MARIE führt die Bücher in einer Währung, bei Ihnen in Euro. Ein Beleg darf aber in einer anderen Währung lauten, etwa
eine Rechnung in US-Dollar. Er behält seine Währung und seine Beträge, wie sie auf dem Dokument stehen. Gebucht werden
zwei Euro-Beträge, die voneinander abweichen dürfen: einer für die Umsatzsteuer (Bemessungsgrundlage, umgerechnet mit
einem Kurs) und einer für das, was tatsächlich von Ihrem Konto abgegangen ist.

Heute gilt das für zwei Arten von Belegen:

- **Ausgabebelege ohne ausgewiesene Steuer** (zum Beispiel Reverse Charge, innergemeinschaftlich, Codes ohne Steuer);
- **Einnahmebelege**, mit oder ohne ausgewiesene Steuer (siehe [Einnahmebeleg in Fremdwährung](#einnahmebeleg-in-fremdwährung)).

Ausgangsrechnungen in Fremdwährung gibt es noch nicht.

## Wo Sie es finden

Es gibt keine eigene Seite. Fremdwährung begegnet Ihnen an drei Stellen:

- auf der Prüfseite eines Belegs im Feld **Währung** ([belege.md](belege.md));
- im Dialog **Beleg buchen** und danach im Kasten **Umrechnung** auf der Prüfseite;
- auf der Bankseite, wo ein Beleg in Fremdwährung mit seiner Währung angeboten und einer Bewegung zugeordnet
  werden kann ([bank.md](bank.md)).

Die gespeicherten Kurse haben keinen eigenen Bildschirm; sie gibt es nur als Befehle (siehe unten).

## Beleg in Fremdwährung erfassen

1. Öffnen Sie den Beleg und tragen Sie im Feld **Währung** das Kürzel ein (drei Buchstaben, zum Beispiel `USD`). Ein
   ungültiges Kürzel meldet das Feld (**Das ist kein Währungskürzel. Schreiben Sie drei Buchstaben, zum Beispiel
   USD.**).
2. Geben Sie die Beträge in dieser Währung ein, wie sie auf dem Beleg stehen. Die Liste der Belege zeigt den Betrag
   mit der Währung des Belegs.
3. Wählen Sie Kategorie und einen Steuercode **ohne** Steuer auf dem Dokument.
4. Weist ein Ausgabebeleg Umsatzsteuer aus, lässt er sich noch nicht bereitmarken oder buchen. Die Seite meldet je Zeile:
   **Ein Beleg in Fremdwährung, der Umsatzsteuer ausweist, lässt sich noch nicht buchen. Nur Belege ohne
   ausgewiesene Steuer (zum Beispiel Reverse Charge) sind möglich.**

## Beleg in Fremdwährung buchen

**Buchen …** öffnet den Dialog **Beleg buchen** wie bei jedem Beleg ([belege.md](belege.md)). Bei Fremdwährung
erscheint darin der Kasten **Beleg in USD** (oder die jeweilige Währung) mit dem Satz, was gebucht wird: Als Ausgabe
gilt, was Sie bezahlt haben; die Bemessungsgrundlage für die Umsatzsteuer wird mit dem Referenzkurs der Europäischen
Zentralbank (EZB) vom Tag der Leistung umgerechnet.

1. **Bezahlter Betrag in EUR**: der Betrag, der für den ganzen Beleg von Ihrem Konto abging (laut Kontoauszug oder
   Kartenabrechnung). Pflichtfeld, größer als null; schreiben Sie mit Dezimalstellen (`1.234,00`).
   - Unter dem Feld schlägt MARIE einen Betrag vor: **Nach dem EZB-Referenzkurs vom <Tag> wären das <Betrag>.**
     **Übernehmen** setzt ihn ein. Maßgeblich bleibt der Betrag auf dem Kontoauszug; er weicht meist um die Marge der
     Bank ab.
   - Wählen Sie im Dialog eine Kontobewegung, entfällt das Feld: es gilt, was von der Bewegung offen ist, abzüglich
     der Spesen, die die Bank im Buchungstext nennt. Vorgeschlagen wird eine Bewegung, wenn die Belegnummer im
     Buchungstext steht oder der Betrag des Belegs mit dem Währungskürzel („50,00 USD“, wie bei Kartenzahlungen
     üblich; siehe [belege.md](belege.md#die-bank-nennt-den-betrag-in-fremder-währung)); sonst finden Sie sie über
     **Andere Kontobewegung suchen**.
2. **Kurs für die Umsatzsteuer**: Die Zeile zeigt den Kurs, mit dem gerechnet wird (Quelle, Tag, `1 EUR = 1,0894 USD`)
   und die daraus folgende Bemessungsgrundlage (**Nettosumme des Belegs umgerechnet**). Findet MARIE für den Tag und die
   7 Tage davor keinen Kurs, sagt es das und öffnet das Feld für den Kurs.
3. Wollen Sie einen eigenen Kurs, öffnen Sie **Kurs für die Umsatzsteuer selbst eingeben** und schreiben **Kurs
   (USD für 1 EUR)**, zum Beispiel `1,0850`, höchstens 8 Nachkommastellen, größer als null. Er ersetzt den Kurs aus
   der Tabelle und wird als von Hand eingegeben gespeichert. Das Feld ist freiwillig: Ohne Eingabe gilt der
   Referenzkurs der EZB vom Tag der Leistung.
4. Weiter wie sonst: **Entwurf erstellen und ansehen**, prüfen, **Buchen**. In der Vorschau und im Journal
   zeigt jede Zeile den Betrag auf dem Beleg (**Beleg: <Betrag>**).

Welcher Tag zählt: das **Leistungsdatum**, sonst das Ende des Leistungszeitraums, sonst das Belegdatum. Liegt es nach
dem Zahltag (Vorauszahlung), gilt der Zahltag. Ist der Kurs fixiert, ändert ihn kein späterer Kurs mehr: Die Buchung
behält, was beim Buchen galt.

## Einnahmebeleg in Fremdwährung

Ein Einnahmebeleg ([belege.md](belege.md)) darf in einer Fremdwährung lauten, etwa die Auszahlungsabrechnung einer
Plattform in US-Dollar, mit oder ohne ausgewiesene Umsatzsteuer. Erfassen und Prüfen gehen wie oben, mit dem
Steuercode für Einnahmen, der zum Beleg passt.

- **Steuerbetrag in Euro laut Dokument** (Prüfseite, nur bei einer Einnahme in Fremdwährung, freiwillig): Nennt das
  Dokument die Steuer in Euro, tragen Sie den Betrag ein. Er ist keine Buchungsgrundlage: MARIE bucht den Betrag, den
  die eigene Umrechnung ergibt, und zeigt beim Buchen die Warnung **Der Beleg nennt <Betrag> Umsatzsteuer, die
  Umrechnung ergibt <Betrag>. Gebucht wird <Betrag>. Prüfen Sie Kurs und Beträge.**, wenn beide um mehr als einen
  Cent je Zeile voneinander abweichen. Welcher der beiden Beträge geschuldet ist, ist eine offene Frage an die
  Steuerberatung (Q-72 e); bis dahin gilt der Betrag der Umrechnung (**[inferred]**, nicht geprüft).
- Im Dialog **Einnahmebeleg buchen** heißt das Feld **In EUR gutgeschriebener Betrag**: der Betrag, der für den ganzen
  Beleg auf Ihrem Konto eingegangen ist, mit der Umsatzsteuer (laut Kontoauszug oder Abrechnung). Er ist Pflicht und
  größer als null.
- Gebucht wird so: Der gutgeschriebene Betrag geht auf das Konto. Die Umsatzsteuer jeder Zeile (die auf dem Beleg
  ausgewiesene, umgerechnet mit dem Kurs) geht auf das Umsatzsteuerkonto. Der Rest ist die Einnahme und wird auf die
  Zeilen im Verhältnis ihrer Nettobeträge verteilt, auf den Cent genau. Ist der Rest nicht größer als null, bricht das
  Buchen ab (Betrag, Kurs und Steuer prüfen).
- **Welcher Tag für den Kurs zählt**, sagt der Dialog in einem Satz: Bei **Istbesteuerung** (Steuerregelung nach
  vereinnahmten Entgelten) der Tag des Zahlungseingangs, sonst der Tag der Leistung, wie bei einer Ausgabe (liegt er
  nach dem Eingang, gilt der Tag des Eingangs). Der Kurs ist der letzte Referenzkurs der EZB am Tag oder bis 7 Tage
  davor oder der von Hand eingegebene (**Kurs für die Umsatzsteuer selbst eingeben**). Er wird mit der Buchung fixiert.
- Der Kasten **Umrechnung** spricht bei einer Einnahme von **Gutgeschrieben** statt von **Bezahlt**.
- Auf der Bankseite ordnen Sie den Beleg wie einen Ausgabebeleg in Fremdwährung einer Gutschrift zu: Er wird über
  seine Nummer gefunden oder darüber, dass sein Betrag mit dem Währungskürzel im Buchungstext steht; der Betrag ist der Teil, den diese Zuordnung für den ganzen Beleg gutschreibt (Voreinstellung:
  was von der Bewegung noch offen ist). In einer Sammelabrechnung kann ein Beleg in Fremdwährung nicht stehen.

Beispiel (Kurs `1,25`, Auszahlung 120,00 USD mit 20 % Steuer auf 100,00 USD netto, 96,00 EUR gutgeschrieben): Steuer
20,00 USD sind 16,00 EUR, die Einnahme ist 80,00 EUR. Gebucht wird Bank 96,00 Soll, Umsatzsteuer 16,00 Haben, Einnahme
80,00 Haben.

## Der Kasten „Umrechnung“

Hat ein Beleg einen Entwurf oder ist er gebucht, zeigt die Prüfseite **Umrechnung**:

| Zeile | Inhalt |
|---|---|
| **Belegsumme** | Betrag in der Währung des Belegs |
| **Kurs für die Umsatzsteuer** | der Kurs, **vom** Tag, mit Quelle: **EZB-Referenzkurs**, **von Hand eingegeben** oder **aus dem alten System übernommen** |
| **Bezahlt** (Einnahme: **Gutgeschrieben**) | der bezahlte beziehungsweise gutgeschriebene Betrag in Euro |
| **Daraus abgeleiteter Kurs** | `1 EUR = x USD`, aus Belegsumme und bezahltem Betrag |

Darunter erklärt ein Satz, warum die beiden Euro-Beträge abweichen.

## Woher die Kurse kommen

- MARIE holt die Referenzkurse der EZB selbst, wenn ein Buchungstag keinen gespeicherten Kurs hat. Das gilt nur für
  eine Firma in Euro. Der Abruf schickt nichts über Ihre Installation mit. Der Betreiber kann ihn mit
  `MARIE_FX_FETCH=off` abschalten; dann tragen Sie Kurse von Hand ein ([betrieb.md](betrieb.md)).
- Gesucht wird der letzte Kurs am Tag oder höchstens 7 Tage davor; ein von Hand eingetragener Kurs geht dem der EZB am
  selben Tag vor. Findet sich keiner, bricht das Buchen ab (**Für den Tag der Leistung wurde kein Referenzkurs
  gefunden. Geben Sie den Kurs für die Umsatzsteuer von Hand ein.**); MARIE rät nicht.
- Ein Kurs gilt höchstens mit 8 Nachkommastellen und muss größer als null sein.

## Import aus dem alten System

Enthält der Export Ausgabenbelege in Fremdwährung, kommen sie als Belege in dieser Währung mit den Beträgen des
Dokuments herein. Einnahmebelege in Fremdwährung (etwa Auszahlungen in Dollar) kommen nur in abgeschlossenen Jahren
herein, wie gebucht. Eine Währung ohne dreibuchstabigen Code, Einnahmebelege offener Jahre und Rechnungen in
Fremdwährung werden nicht übernommen.

- Abgeschlossene Jahre: gebucht wie im alten System (mit den Euro-Beträgen von dort), Ausgaben- und Einnahmebelege.
- Offene Jahre: Im Schritt für den Umfang des Imports steht die Frage **Belege in fremder Währung aus offenen
  Jahren** ohne Voreinstellung; der Import startet nicht, solange sie unbeantwortet ist. Die Wahl gilt für alle
  solchen Belege und lässt sich ändern, bis der Import läuft:
  - **Wie im alten System**: Kurs und Euro-Beträge von dort bleiben (Quelle **aus dem alten System übernommen**).
  - **Nach den Regeln von MARIE**: Die Umsatzsteuer rechnet mit dem EZB-Kurs des Leistungstags, der Gewinn mit dem
    bezahlten Euro-Betrag.
- Die Bankspesen bleiben in beiden Fällen ein eigener Beleg.

Mehr dazu in [import-sevdesk.md](import-sevdesk.md) (Befehl `import_draft.set_foreign_currency`; auf der
Kommandozeile `--foreign-currency-open-years as_booked|marie`, siehe [import-kommandozeile.md](import-kommandozeile.md)).

## Für Agenten

Befehle (Details in [befehle/fx_rate.md](befehle/fx_rate.md)):

- `fx_rate.list` listet gespeicherte Kurse (geholte und von Hand eingegebene), neueste zuerst; filterbar nach
  Währung und Tagen.
- `fx_rate.find` zeigt den Kurs, den eine Buchung für Währung und Tag nähme, ohne etwas zu speichern; `null`, wenn es
  keinen gibt.
- `fx_rate.set` trägt einen Kurs für einen Tag von Hand ein (Einheiten der Währung für 1 Euro, bis 8 Nachkommastellen);
  er ersetzt einen früheren Handkurs desselben Tages. Bestehende Buchungen ändert er nie.
- `receipt.book` und `bank_transaction.match` nehmen für einen Beleg in Fremdwährung den bezahlten Betrag in Euro
  (`baseAmount`, bei der Zuordnung der Betrag des Anteils) und optional einen Kurs für die Umsatzsteuer. Bei einem
  Einnahmebeleg ist es der gutgeschriebene Betrag samt Steuer.
- `receipt.update` nimmt `statedTaxBase`, den Steuerbetrag in Euro laut Dokument, für einen Beleg in Fremdwährung
  (sonst `invalid_input`; er wird gelöscht, wenn die Währung auf Euro wechselt). Die Antwort von `receipt.book`
  nennt eine Abweichung als Warnung `stated_tax_differs`.

## Grenzen

- Ausgabebelege nur ohne ausgewiesene Steuer. Ein Ausgabebeleg in Fremdwährung mit österreichischer Steuer,
  Ausgangsrechnungen und `booking.record_expense` und `booking.record_income` in Fremdwährung fehlen.
- Einnahmebeleg: Reverse Charge bleibt bei Einnahmen verwehrt. Der Steuerbetrag in Euro laut Dokument gilt nur für
  Einnahmen; bei einem Ausgabebeleg wird er gespeichert, aber beim Buchen nicht beachtet. Die Auszahlungsabrechnung
  einer Plattform und das Verhältnis zur Umsatzsteuer sind nicht von einer Steuerberatung geprüft.
- Nicht gebaut: der Monatskurs des Ministeriums als Einstellung, ein Bildschirm für die gespeicherten Kurse, ein
  Beleg in Fremdwährung in einer Sammelabrechnung und in mehreren Zahlungen (er wird ganz mit dem Betrag einer
  Zuordnung gebucht).
- Der Abruf der EZB läuft im Buchungsvorgang (eine Anfrage, 10 Sekunden); er ist nicht gegen den echten Dienst
  beim Buchen getestet.
- Das Betragsfeld geht von einer Währung mit zwei Nachkommastellen aus.
- Wie der Bankbetrag für die Umsatzsteuer zu werten ist, ist offen (Fragen Q-59 und Q-60 in
  [ADR-0026](../adr/0026-foreign-currency.md)); MARIE folgt dort einer Lesart des Projekts, nicht einer geprüften
  Auskunft der Steuerberatung.
- Import: Ein Beleg aus der Barkassa in Fremdwährung wird vom Lauf nicht gebucht; ob der Euro-Betrag des alten
  Systems die Umrechnung der Bank ist, ist noch zu klären; nicht mit dem echten Export ausprobiert.

## Siehe auch

- [belege.md](belege.md), [bank.md](bank.md), [umsatzsteuer.md](umsatzsteuer.md), [import-sevdesk.md](import-sevdesk.md)
- [ADR-0026 Fremdwährung](../adr/0026-foreign-currency.md),
  [Notizen Belege in Fremdwährung](../spikes/0034-foreign-currency-receipts-notes.md),
  [ADR-0041 Import von Belegen in Fremdwährung](../adr/0041-import-of-foreign-currency-vouchers.md),
  [Anforderungen Österreich](../REQUIREMENTS_AT.md)
