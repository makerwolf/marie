# Umsatzsteuer

Die Seite **Umsatzsteuer** zeigt die Meldezeiträume eines Jahres (Monate oder Quartale) und rechnet für jeden
die Umsatzsteuervoranmeldung (Formular U 30) aus den gebuchten Buchungen. Sie können die Zahlen bis zur einzelnen
Buchung zurückverfolgen, den Stand festhalten, eine Datei für FinanzOnline erzeugen und den Zeitraum nach dem
Einreichen sperren. MARIE reicht nichts selbst ein: Die Datei laden Sie in FinanzOnline hoch.

Alle Zahlen sind aus den Buchungen berechnet. Was gerechnet wird und welche Regel dahintersteht, steht in
[REQUIREMENTS_AT.md](../REQUIREMENTS_AT.md) und in den Notizen
[0014](../spikes/0014-uva-report-notes.md) und [0015](../spikes/0015-filings-notes.md). Nichts davon hat eine
Steuerberatung geprüft.

## Wo Sie es finden

- Navigation: **Umsatzsteuer**; Tastatur: `g`, dann `v`.
- Übersicht: `/vat?year=…&kind=…`. Ein Zeitraum: `/vat/<month|quarter>/<Jahr>/<Nummer>`.
- Von einer gesperrten Buchung im **Journal** führt der Link **Zum Zeitraum …** hierher.

## Die Übersicht

Oben wählen Sie das **Jahr** (**Vorjahr**, **Folgejahr**, Liste) und die **Zeiträume**: **Monate** oder
**Quartale**. Vorgeschlagen wird die Häufigkeit aus Ihren Steuerangaben (siehe
[einstellungen.md](einstellungen.md)); die Seite sagt dazu, was dort steht („melden Sie monatlich“,
„vierteljährlich“, „keine Voranmeldungen“, oder dass es für das Jahr keine Steuerangaben gibt). Die Tabelle
**Meldezeiträume des Jahres** hat je Zeitraum:

| Spalte | Inhalt |
|---|---|
| **Zeitraum** | Der Monat oder das Quartal, mit **Öffnen**. |
| **Stand** | Siehe unten; bei Eingereicht mit Datum. Dazu **fällig am …**, **überfällig** und **Zahlen weichen ab**, wenn die Buchungen heute andere Zahlen ergeben als der festgehaltene Stand. |
| **Zahllast (Schätzung)** | Die Schätzung der Zahllast, ein Guthaben als **Guthaben …**; bei einem in einem anderen System eingereichten Zeitraum **Betrag unbekannt**. |
| **Hinweise** | Anzahl der **Fehler** und **Hinweise** der Prüfung. |

| Stand | Bedeutung |
|---|---|
| **Nichts gebucht** | Im Zeitraum fließt nichts in die Meldung. |
| **Zahlen vorhanden** | Es gibt Zahlen, nichts ist festgehalten. |
| **Vorbereitet** | Der Stand ist festgehalten, noch nicht eingereicht. |
| **Eingereicht** | Als eingereicht markiert; der Zeitraum ist gesperrt. |
| **Korrektur begonnen** | Die eingereichte Meldung wird korrigiert; der Zeitraum ist wieder frei. |
| **In anderem System eingereicht** | Sie haben erfasst, dass der Zeitraum anderswo eingereicht wurde; MARIE rechnet nichts. |
| **Nicht verfügbar** | MARIE kennt für den Zeitraum keine Regeln (außerhalb des Bereichs des Länder-Moduls), es ist ein importiertes Jahr, oder ein Zeitraum, der diese Tage enthält, wurde in einem anderen System eingereicht. Der Grund steht dabei. |

Ein Zeitraum, den die eingereichte Meldung eines anderen Zeitraums (Monat gegen Quartal) überdeckt, ist
**Von einer eingereichten Meldung eines anderen Zeitraums gesperrt**. Fehlen für die Zeit vor einer Übernahme
noch die Beträge der alten Umsatzsteuer, weist ein Hinweis darauf hin (**Beträge eintragen**,
siehe [eroeffnung.md](eroeffnung.md)).

## Einen Zeitraum ansehen

Die Seite eines Zeitraums nennt Formular und Fassung (**Formular U 30, Fassung …**). Ist die Fassung noch nicht
vom BMF veröffentlicht, steht ein Hinweis, dass die Kennzahlen der letzten veröffentlichten Fassung
übernommen wurden (das betrifft vorerst 2027). Darunter stehen:

- **Zahlen**: der Stand, den sie zeigen: aktuell aus den Buchungen, bei einem vorbereiteten oder eingereichten
  Zeitraum der festgehaltene Stand. Die Tabelle **Zeilen der Meldung** hat die Kennzahl (**Kz**), die
  **Bezeichnung** und den **Betrag**. Die Bezeichnungen sind eine inoffizielle Übersetzung; maßgeblich ist das
  Formular.
- **Belege dieses Zeitraums** und **Rechnungen dieses Zeitraums** (unter der Überschrift): Links zu den Listen, gefiltert nach diesem Zeitraum und nach dem Datum, das nach Ihrem
  Steuerprofil entscheidet (Zahlungsdatum bei Ist-Besteuerung, Leistungsdatum bei Soll-Besteuerung; ändert sich das Profil mitten im Zeitraum, gilt das eigene Datum der Liste
  ohne zweites Datum). Die Belege öffnen im Reiter **Gebucht**; die Rechnungen im Reiter **Alle**, bei beiden Besteuerungsarten (so fehlen bei Soll-Besteuerung die bezahlten Rechnungen des Zeitraums nicht; bei Ist-Besteuerung passen ohnehin nur bezahlte; wechseln Sie den Reiter, der Zeitraum bleibt).
- **Buchungen ansehen**: Zu jeder Zeile mit Beiträgen klappt eine Liste auf (**Buchungen hinter Kz …**) mit
  Buchung (Link zum **Journal**), **Steuerzeitpunkt**, **Beschreibung**, **Konto**, **Steuercode** und **Betrag von**
  (**Umsatzsteuer** oder **Vorsteuer**, **Bemessung** oder **Steuer**). Von der Buchung kommen Sie zum Beleg.
  Es zählt der Steuerzeitpunkt der Zeile, nicht das Buchungsdatum.
- **Schätzung der Zahllast**: Umsatzsteuer, Vorsteuer und **Voraussichtliche Zahllast** (oder
  **Voraussichtliches Guthaben**), gekennzeichnet als **Schätzung**: Die Behörde rechnet die Zahllast selbst, die
  Datei enthält sie nicht, und die Formel ist abgeleitet.
- **Probleme**: **Fehler** müssen behoben sein, bevor Sie vorbereiten oder exportieren können (zum Beispiel ein
  unbekannter Steuercode oder ein Betrag in einer Zeile, die das Formular nicht kennt). Unter **Was zu tun ist**
  steht, dass Sie die Buchung prüfen und korrigieren, und ein Link **Buchung ansehen**. **Hinweise** hindern die
  Meldung nicht (zum Beispiel: der Zeitraum passt nicht zur Meldehäufigkeit, es fehlen Steuerangaben, der
  Zeitraum beginnt vor dem Umstellungstag eines Imports).
- **Seit der Vorbereitung hat sich etwas geändert**: Ergeben die Buchungen heute andere Zahlen als der
  festgehaltene Stand, zeigt eine Tabelle die abweichenden Zeilen, **Wie vorbereitet** oder **Wie eingereicht**
  gegenüber **Jetzt**.

## Noch nicht bezahlt, Steuer aber schon fällig

Bei Einkäufen aus dem EU-Ausland (innergemeinschaftlicher Erwerb) und bei Leistungen, für die Sie die Steuer
selbst schulden (Reverse Charge), entsteht die Steuer mit der Lieferung oder Leistung und der Rechnung, nicht erst
mit Ihrer Zahlung. Das gilt auch, wenn Sie sonst nach Zahlung versteuern (Ist-Besteuerung). Steht so ein Einkauf
unbezahlt in einem Zeitraum, zeigt die Seite des Zeitraums über den Zahlen den Kasten **Noch nicht bezahlt,
Steuer aber schon fällig**: Lieferant, Nummer, Netto, Steuer und Steuerzeitpunkt. In den Kasten kommen nur
erfasste Belege mit einem solchen Steuercode.

- **Steuer jetzt buchen** bucht für jeden Beleg, der bereit ist, nur die Steuer (und die Vorsteuer, wenn Sie
  abziehen dürfen) mit dem Datum des Steuerzeitpunkts, nacheinander. Die Zahlung buchen Sie später wie gewohnt;
  dann wird nur noch der Nettobetrag bewegt. Steuer, die Sie nicht abziehen dürfen, wird erst mit dieser Zahlung
  zur Ausgabe ([belege.md](belege.md#steuer-vor-der-zahlung)).
- Haben Sie einen der Belege schon bezahlt und nur noch nicht gebucht, buchen Sie ihn stattdessen wie gewohnt mit
  der Zahlung. Dann kommen Ausgabe und Steuer in einer Buchung.
- Ein Beleg, der noch zu prüfen ist, steht mit Link in der Liste: Prüfen Sie ihn zuerst.
- Steht **Datum angenommen** dabei, fehlt am Beleg ein Datum. Ergänzen Sie es vor dem Buchen.
- Ist der Zeitraum schon eingereicht, gibt es keinen Knopf: Beginnen Sie zuerst eine
  [Korrektur](#korrektur).

MARIE bucht nichts von selbst. Ein nicht erfasster Beleg oder ein Beleg ohne den passenden Steuercode fehlt im
Kasten.

## Meldung vorbereiten und einreichen

Sind zu Sachen des Zeitraums Rückfragen nicht erledigt, steht vor den Schaltflächen ein Satz mit ihrer Zahl und
einem Link zur Seite **Rückfragen**; er hält nichts auf ([rueckfragen.md](rueckfragen.md)).

Die Schaltflächen stehen nur mit dem Recht `filings:write`; sonst sagt die Seite, dass Sie die Meldung nur ansehen
dürfen.

1. **Vorbereiten** (bei einem schon vorbereiteten Zeitraum **Neu vorbereiten**): MARIE hält den heutigen Stand der
   Zahlen mit den Buchungen dahinter fest. Es wird nichts eingereicht. Mit Fehlern ist die Schaltfläche gesperrt.
   Ein vorbereiteter Stand lässt sich mit **Vorbereitung verwerfen** wieder entfernen; die Buchungen bleiben.
2. **Datei exportieren …**: Im Dialog tragen Sie die **Steuernummer** ein (neun Ziffern, Trennzeichen wie
   `12-345/6789` sind erlaubt) und klicken auf **Datei herunterladen**. Die Steuernummer wird nur für diese Datei
   verwendet und nicht gespeichert. Die Datei enthält die Zahlen des aktuellen Stands, der Vorbereitung oder wie
   eingereicht, je nach Stand des Zeitraums. Laden Sie die Datei dann selbst in FinanzOnline hoch.
3. **Als eingereicht markieren …**: Nachdem Sie eingereicht haben, tragen Sie das **Eingereicht am** ein
   (frühestens der Tag nach dem Ende des Zeitraums, höchstens heute) und optional eine **Referenz** (zum Beispiel
   die Nummer der Bestätigung). Vor dem Sperren prüft MARIE, dass sich die Zahlen seit der Vorbereitung nicht
   geändert haben; hat sich etwas geändert, bereiten Sie neu vor. Die Schaltfläche ist gesperrt, solange die
   Zahlen abweichen. MARIE kann nicht prüfen, ob Sie wirklich eingereicht haben: Es gilt Ihr Wort.

Der Export geht auch für einen Zeitraum ohne Vorbereitung (aus den aktuellen Zahlen), nicht aber mit Fehlern.

## Die Sperre des Zeitraums

Ein als eingereicht markierter Zeitraum ist gesperrt: Eine Buchung mit Umsatzsteuer in diesem Zeitraum lässt sich
weder festschreiben noch stornieren, auch ein neuer Entwurf lässt sich nicht festschreiben. Bank und Rechnungen
lehnen eine Zahlung ab, deren Tag im gesperrten Zeitraum liegt; ein Beleg lässt sich dort als Entwurf anlegen,
der Entwurf aber nicht festschreiben. Das Journal zeigt es an der Buchung
(siehe [journal.md](journal.md)). Eine Gutschrift oder Rückzahlung ist keine Stornierung und fällt in den Zeitraum
der Änderung; eine Stornierung wegen eines Fehlers gehört zum Zeitraum des Originals
([ADR-0021](../adr/0021-tax-period-of-corrections.md)).

## Korrektur

**Korrektur beginnen …** hebt die Sperre auf. Die eingereichte Meldung bleibt mit ihren Zahlen gespeichert; der
Zeitraum wird wieder frei, und Buchungen und Stornos mit Umsatzsteuer sind wieder möglich. Danach bereiten Sie
die Meldung neu vor (die neue Meldung vermerkt, welche sie korrigiert), exportieren und markieren sie erneut.
Die Aktion ist nicht rückgängig zu machen.

## In einem anderen System eingereicht

Wurde ein Zeitraum in Ihrem bisherigen System eingereicht, erfassen Sie das, statt hier Zahlen zu berechnen:
**Als in anderem System eingereicht erfassen …** (Datum, optional Referenz und **Notiz**), Schaltfläche
**Erfassen und Zeitraum sperren**. MARIE sperrt den Zeitraum, rechnet nichts, bereitet nichts vor und exportiert
nichts; es zeigt keine Zahlen. Eine falsche Erfassung nehmen Sie mit **Erfassung zurücknehmen …** zurück
(**Begründung** ist Pflicht, die Erfassung bleibt mit der Begründung gespeichert; der Zeitraum ist danach wieder
gewöhnlich). Eine Korrektur eines in einem anderen System eingereichten Zeitraums unterstützt MARIE nicht:
Korrigieren Sie dort, wo Sie eingereicht haben. Ein Quartal und seine Monate lassen sich nicht beide erfassen.

## Für Agenten

Siehe [befehle/vat_return.md](befehle/vat_return.md).

- `vat_return.periods`: die Zeiträume eines Jahres mit Stand, Abweichung, Fehlerzahlen und Schätzung.
- `vat_return.compute`: die Zahlen eines Zeitraums aus den Buchungen berechnen (nur lesen).
- `vat_return.prepare`, `vat_return.discard`: Stand festhalten und wieder verwerfen.
- `vat_return.get`, `vat_return.list`: festgehaltene Meldungen mit den Buchungen dahinter lesen.
- `vat_return.export`: die Datei erzeugen (Steuernummer als Eingabe); reicht nichts ein.
- `receipt.owed_tax_open` (nur lesen) nennt die unbezahlten Einkäufe, deren Steuer in einen Zeitraum gehört;
  `receipt.book_owed_tax` bucht die Steuer eines Belegs sofort (ein Agent braucht dafür die Rechte und, je nach
  Freigaben, Ihre Zustimmung).
- `parameters` (bei `compute`, `prepare`, `export`): zusätzliche Angaben, die ein Formular verlangt, mit den Schlüsseln,
  die das Länder-Modul erklärt (`parameterDeclarations` in der Antwort von `compute`, mit `needed`); ein unbekannter
  Schlüssel wird abgelehnt. `prepare` speichert sie mit der Meldung, `vat_return.get` und `list` geben sie zurück.
- `vat_return.mark_submitted`, `vat_return.start_correction`, `vat_return.record_external`,
  `vat_return.withdraw_external`: Sperre setzen oder aufheben; sie sind nicht rückgängig zu machen, ein Agent
  braucht dafür die Freigabe einer Person.

## Steuerfreie Umsätze

Für Umsätze, die nach § 6 Abs 1 UStG steuerfrei sind, gibt es sechs Steuercodes für Einnahmen. Sie buchen keine
Steuer; die Bemessungsgrundlage steht in Zeile 000 und in der Zeile des Codes.

| Steuercode | Zeile der U 30 |
|---|---|
| Steuerfrei – Ausfuhrlieferung | 011 |
| Steuerfrei – Lohnveredelung an Ausfuhrgegenständen | 012 |
| Steuerfrei – § 6 Abs 1 Z 2 bis 6 (z. B. grenzüberschreitende Beförderung) | 015 |
| Steuerfrei – Grundstückslieferung | 019 |
| Steuerfrei ohne Vorsteuerabzug – zählt zur Kleinunternehmergrenze (z. B. Vermietung von Geschäftsräumen, Kreditgewährung) | 020 |
| Steuerfrei ohne Vorsteuerabzug – zählt nicht zur Kleinunternehmergrenze (z. B. Privatlehrer, Versicherungsvertreter) | 020 |

- Sie wählen den Code selbst; MARIE schlägt keinen vor und prüft nicht, ob die Befreiung zu Ihrer Tätigkeit passt.
- Auf **Rechnungen** und **Angeboten** sind die drei Codes ohne Vorsteuerabzug (Grundstückslieferung und die zwei
  letzten) wählbar. Die Rechnung trägt dann den Hinweis „Für diese Leistung gilt eine Steuerbefreiung nach § 6 Abs. 1
  UStG.“ Die drei Codes mit Vorsteuerabzug (Ausfuhr, Lohnveredelung, § 6 Abs 1 Z 2 bis 6) gibt es nur für Einnahmen
  ohne Rechnung aus MARIE, etwa am Einnahmebeleg oder an einer Banktransaktion.
- **Vorsteuer:** MARIE schließt Vorsteuer nicht aus und teilt sie nicht auf (§ 12 Abs 3 bis 5 UStG). Wählen Sie einen
  der drei Codes ohne Vorsteuerabzug, erscheint am Einnahmebeleg und unter **Ohne Beleg buchen** der Hinweis, dass für
  Ausgaben, die zu solchen Umsätzen gehören, kein Vorsteuerabzug zusteht; wählen Sie dort **Vorsteuer nicht
  abziehbar**. Gemischte Ausgaben teilt MARIE nicht auf.
- Die Kleinunternehmergrenze wird noch nicht berechnet; wie ein Code dazu zählt, ist nur hinterlegt.
- **Ziffer zur Zeile 020:** Die U 30 verlangt zur Zeile 020 die Ziffer der Befreiung nach § 6 Abs. 1 UStG (Feld `VST`
  der Datei, zum Beispiel 16 für die Vermietung von Geschäftsräumen). Hat ein Zeitraum einen Betrag in Zeile 020, zeigt die Seite des
  Zeitraums das Problem als Satz und darunter das Feld **Ziffer des § 6 Abs. 1 UStG**. Tragen Sie die Ziffer ein und
  klicken Sie auf **Übernehmen** (oder verlassen Sie das Feld): Die Zahlen werden damit neu berechnet, und
  **Vorbereiten** und der Export gehen. Das Feld ist mit der Ziffer Ihrer letzten gespeicherten Meldung
  vorbelegt, wenn es eine gibt. MARIE hält die Ziffer mit der vorbereiteten Meldung fest; Export, spätere Ansicht,
  Einreichen und eine Korrektur nehmen dieselbe Ziffer. Bei einer eingereichten Meldung ist das Feld gesperrt (erst
  eine Korrektur beginnen). Ein Agent gibt sie als `parameters` mit, zum Beispiel `{ "exemptSection": "16" }`.
- **Nur eine Ziffer je Meldung:** Die Datei der U 30 hat ein einziges Feld `VST` (höchstens vier Zeichen: zuerst
  eine Ziffer, dann Ziffern, Buchstaben oder Komma). Wer im selben Zeitraum nach zwei Ziffern des § 6 Abs. 1
  steuerfrei umsetzt, kann nicht beide angeben; ob FinanzOnline eine Liste wie „16,17“ in diesem Feld annimmt, ist nicht
  geprüft. Fragen Sie in dem Fall Ihre Steuerberatung.
- Die Zuordnung zu den Zeilen und der Hinweistext wurden von keiner Steuerberatung geprüft (Q-74 in
  [TAX_ADVISOR_QUESTIONS.md](../TAX_ADVISOR_QUESTIONS.md)); Quelle: § 6 Abs 1 und 2, § 11 Abs 1 Z 3 lit e, § 12 Abs 3
  bis 5 UStG, am 2026-12-10 auf RIS gelesen; die UStR nicht gelesen. Siehe [ADR-0046](../adr/0046-exempt-supplies.md).

## Zusammenfassende Meldung

Wer Waren an Unternehmen in anderen EU-Ländern liefert (innergemeinschaftliche Lieferung) oder ihnen sonstige
Leistungen mit dem Steuercode „sonstige Leistung an EU-Unternehmer“ berechnet, meldet das in der
Zusammenfassenden Meldung (ZM). Sie finden sie über den Link **Zusammenfassende Meldung** oben auf der Seite
Umsatzsteuer (Adresse `/vat/zm`); dort führt **‹ Umsatzsteuer** zurück.

- **Liste der Zeiträume.** Je Jahr die Monate, oder die Quartale, wenn Ihr Steuerprofil das Quartal als
  Voranmeldungszeitraum hat (Kleinunternehmer melden vierteljährlich). Je Zeitraum: Abgabe bis (Ende des Folgemonats),
  Zahl der Zeilen, offene Punkte und zu berichtigende frühere Meldungen. Ein Zeitraum ohne Umsätze dieser Art sagt
  „Nichts zu melden“; eine Meldung ohne Angaben wird nicht abgegeben.
- **Welcher Zeitraum.** Sonstige Leistungen zählen nach dem Tag, an dem sie erbracht wurden, Waren nach dem
  Rechnungsdatum, spätestens im Zeitraum, in dem der Monat nach der Lieferung endet. Die Zahlung spielt keine Rolle:
  Die Meldung folgt nicht der Einnahmen-Ausgaben-Rechnung. Eine Anzahlungsrechnung zählt im Zeitraum ihrer
  Ausstellung (Annahme).
- **Die Zeilen.** Je UID des Kunden und Art (Lieferung von Waren, sonstige Leistung, Dreiecksgeschäft) eine Zeile mit
  dem Betrag in ganzen Euro, so wie man ihn in das Portal tippt: Cent werden abgeschnitten, nicht gerundet. Neben
  der UID steht **Kopieren**. **n Rechnungen** klappt die Rechnungen hinter der Zeile auf (Nummer als Link,
  Ausstellungstag, Leistungstag, Netto, die genaue Summe). Unten steht die Summe der Zeilen.
- **Zu klären.** Eine Rechnung ohne UID des Kunden fehlt in der Liste; eine UID, die nicht wie die eines anderen
  EU-Staats aussieht, und eine Rechnung in Fremdwährung sind ebenfalls Fehler. Jeder Punkt hat einen Satz und einen
  Link zur Rechnung. Eine ausgestellte Rechnung ändern Sie wie sonst: wieder öffnen, soweit Ihre Einstellung es
  erlaubt, oder stornieren und neu schreiben (siehe [rechnungen.md](rechnungen.md)). Negative Summen und Summen unter
  einem Euro sind Hinweise.
- **Frühere Meldungen berichtigen.** Stornieren Sie eine Rechnung, die in einer früheren Meldung stand, zeigt der
  Zeitraum der Stornierung, welche frühere Meldung mit welcher UID von welchem auf welchen Betrag zu berichtigen ist.
  Berichtigt wird im Portal, nach dem Gesetz innerhalb eines Monats (Art. 21 Abs. 8 Binnenmarktregelung); die Seite
  weist darauf hin, dass das nicht von einer Steuerberatung geprüft ist.
- **CSV.** Die Schaltfläche **CSV** lädt die Liste als Datei zum Abtippen. Solange ein Fehler unter „Zu klären“
  steht, ist sie ausgeschaltet; daneben steht der Grund. Ein Zeitraum ohne Zeilen hat keine Datei.
- **Was MARIE nicht tut.** MARIE übermittelt nichts an das Finanzamt und merkt sich nicht, dass eine Meldung
  abgegeben wurde. Die Regeln (Art. 21 Binnenmarktregelung, UStR Rz 2807 und 4171) wurden von keiner Steuerberatung
  geprüft (Q-81).

## Grenzen

- Nur die Voranmeldung U 30. Jahreserklärung (U 1) und Einreichen über Web-Service gibt es nicht; die
  Zusammenfassende Meldung gibt es nur als Liste zum Abtippen. Ob für Sie eine Voranmeldung Pflicht ist, prüft MARIE nicht.
- Eine Datei lässt sich erst für Zeiträume ab Juli 2026 erzeugen (nur dafür kennt MARIE das Dateiformat); ein
  Quartal, das den laufenden Monat enthält, wird abgelehnt. Frühere Zeiträume zeigen Zahlen und Probleme.
- Nur die Kennzahlen, die die vorhandenen Steuercodes speisen; nicht alle Zeilen des Formulars. Übersteigen die
  Gutschriften auf innergemeinschaftliche Erwerbe die Erwerbe eines Zeitraums (negative Bemessung), meldet MARIE die
  Kennzahl mit null, trägt die Steuer in Kennzahl 090 und eine negative Vorsteuer in 067 ein und bittet mit einem Hinweis,
  das zu prüfen (Q-09).
- Die Schätzung der Zahllast ist abgeleitet; mit einer Korrektur in Kennzahl 063 gibt es keine Schätzung.
- Ist die Vorsteuer eines ganzen Zeitraums negativ (etwa durch die Gutschrift eines Lieferanten), steht der Betrag
  mit positivem Vorzeichen in Kennzahl 067 und erhöht die Zahllast. Eine Meldung, die vor dem 18.12.2026 vorbereitet
  wurde, trägt dort noch das falsche, negative Vorzeichen: verwerfen und neu vorbereiten.
- Das Formular U 30 für 2027 ist noch nicht veröffentlicht und wird als **angenommen** geführt, bis die
  Kennzahlen verglichen sind. Das Wissen des Länder-Moduls reicht bis Ende 2027.
- Die Bestätigung der Behörde wird nicht gespeichert, nur die Referenz als Text. Ein gespeicherter Stand trägt
  den Status der Formularfassung nicht.
- Ändern sich Ihre Steuerangaben mitten in einem Zeitraum, meldet MARIE das nicht.

## Siehe auch

- [journal.md](journal.md), [bank.md](bank.md), [eroeffnung.md](eroeffnung.md),
  [import-sevdesk.md](import-sevdesk.md), [steuerkonto.md](steuerkonto.md).
- [REQUIREMENTS_AT.md](../REQUIREMENTS_AT.md), [ADR-0017](../adr/0017-rules-by-date-and-imported-years.md),
  [ADR-0021](../adr/0021-tax-period-of-corrections.md),
  [Notizen 0014](../spikes/0014-uva-report-notes.md), [0015](../spikes/0015-filings-notes.md),
  [0021](../spikes/0021-web-vat-notes.md), [0041](../spikes/0041-knowledge-2027-notes.md).
