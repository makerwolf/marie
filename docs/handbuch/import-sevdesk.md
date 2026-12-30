# Import aus sevdesk

Wer von sevdesk auf MARIE umsteigt, übernimmt seine bisherige Buchhaltung aus einem Export des alten Kontos.
Der Import in der Web-App geht in Schritten, die Sie jederzeit verlassen und später fortsetzen können: Die
Auswahl liegt auf dem Server (der **Importentwurf**). Vor dem Start gibt es einen Probelauf, der nichts schreibt.
Der Import ändert nichts im alten System und lässt sich nach dem Start nicht zurücknehmen, soweit er Jahre
abschließt. Dieselben Schritte gibt es auf der Kommandozeile ([import-kommandozeile.md](import-kommandozeile.md)).
Nichts davon wurde von einer Steuerberatung geprüft.

## Wo Sie es finden

- **Einstellungen**, Gruppe **Daten**, Zeile **Import aus dem alten System**
  (`/settings/import`). Dafür braucht es das Recht, den Import anzusehen; zum Ändern oder Starten das Recht,
  den Import zu ändern (sonst steht dort "Sie dürfen den Import ansehen, aber nichts ändern oder starten.").
- Beim ersten Start mit der Frage "Von sevdesk umziehen" (**Von sevdesk umziehen**) führt MARIE direkt hierher, und
  auf der Startliste steht **Import aus sevdesk** (siehe [erste-schritte.md](erste-schritte.md)).
- Ohne `MARIE_IMPORT_DIR` zeigt die Seite "Der Import ist auf diesem Server nicht eingerichtet": Wer den Server
  betreibt, muss den Ordner festlegen und neu starten ([betrieb.md](betrieb.md)).

Links in der Seitenleiste führen durch die Schritte; unter jedem Schrittnamen steht sein Zustand (zum Beispiel
"Gewählt: ...", "Vollständig", "Unvollständig", "3 offen"). Die neun Schritte in der Reihenfolge:

| Nr. | Schritt | Wozu |
|---|---|---|
| 1 | **Export** | den Export wählen oder abholen, Siegel prüfen |
| 2 | **Jahre** | Umstiegsdatum, abgeschlossene Jahre, Währungsfrage |
| 3 | **Steuerprofil** | Umsatzsteuer-Behandlung und Beginn |
| 4 | **Bankkonten** | alte Konten Bankkonten, Kassa oder keinem zuordnen |
| 5 | **Buchungskonten** | Ausgaben und Einnahmebelege offener Jahre Kategorien und Steuercodes zuordnen |
| 6 | **Ausgangsrechnungen** | Erlöskategorie und Steuercode für Rechnungen offener Jahre |
| 7 | **Probelauf-Bericht** | was der Import täte |
| 8 | **Nicht übernommene Belege** | über Belege entscheiden, die nicht automatisch mitkommen |
| 9 | **Import starten** | Bestätigung, Fortschritt, Ergebnis |

## Was zu wissen hilft

- **Geschlossene und offene Jahre.** Sie wählen, bis zu welchem Jahr alles im alten System fertig ist. Diese Jahre
  kommen **abgeschlossen** herüber ("wie gebucht"): Die Konten behalten ihre alten Namen und sind archiviert, die
  Belege sind eingefroren, die Buchungen werden je Zahlung rekonstruiert und laufen unter dem neutralen Steuercode
  "imported" in keine Meldung. Das Jahr ist danach gesperrt und lässt sich **nie wieder öffnen**. Jedes spätere Jahr
  bis zum Umstiegsdatum bleibt **offen**: Es wird zum gewöhnlichen MARIE-Jahr, mit Belegen und Rechnungen, die Sie
  weiterbearbeiten und mit Banktransaktionen bezahlen. Die Rechtsgrundlage dafür steht in
  [ADR-0022](../adr/0022-open-years-from-another-system.md). Die ausgestellten Rechnungen dieser Jahre kommen mit
  ihrem PDF ins **Archiv** unter **Rechnungen** ([rechnungen.md](rechnungen.md#das-archiv-rechnungen-abgeschlossener-jahre)),
  Belege dieser Jahre stehen unter **Belege** bei **Übernommen** und **Alle** ([belege.md](belege.md)).
- **Das Umstiegsdatum** ist der erste Tag, an dem Sie nur noch in MARIE arbeiten. Belege ab diesem Tag werden nicht
  übernommen.
- **Der versiegelte Export.** Beim Abholen schreibt MARIE ein Manifest mit Prüfsummen aller Dateien. Der Export
  bleibt unverändert als Nachweis erhalten; was nicht mitkommt, ist dort noch zu finden.
- **Ein Lauf ist wiederholbar.** Bricht er ab, bleibt das Übernommene, und ein neuer Start macht dort weiter.
  Nichts wird doppelt geschrieben.
- **Keine Beträge an Dritte.** Die Namen und Beträge der alten Belege sehen Sie nur in der Web-App, nicht im
  Bericht und nicht im Protokoll.

## Schritt 1: Export

Der Export liegt als Ordner im Importordner des Servers. Hier wählen oder holen Sie ihn.

### Einen Export wählen

1. Unter **Exporte im Importordner** stehen die Ordner, die wie ein Export aussehen, mit dem Hinweis **mit
   Manifest** oder **ohne Manifest**. Gibt es keinen, legen Sie den Export als eigenen Ordner dort ab und wählen
   **Neu laden**.
2. Wählen Sie **Diesen Export wählen**. Die Seite meldet "Der Export ... ist gewählt."
3. Unter **Prüfung des Siegels** steht das Ergebnis: "Das Siegel stimmt", "Dieser Export hat kein Manifest" (ein
   echter Import braucht dann Ihre ausdrückliche Bestätigung im letzten Schritt) oder "Das Siegel stimmt nicht"
   (Dateien geändert, fehlend oder zusätzlich: Holen Sie den Export neu ab; ein solcher Export wird nie
   gelesen).

Ein neuer Export darf gewählt werden; er schlägt für neue Kombinationen neu vor, ändert aber nie eine
Entscheidung von Ihnen.

### Den Export mit einem Token abholen

Statt den Export selbst abzulegen, kann der Server ihn abholen. Er liest das Konto im alten System nur mit
Leseanfragen (GET) und schreibt einen versiegelten Export in den Importordner.

1. Öffnen Sie den Abschnitt **Export aus dem alten System abholen**.
2. Tragen Sie bei **Token des alten Systems** den API-Token einer Administratorin oder eines Administrators des
   alten Kontos ein und wählen Sie **Abruf starten**. Der Token gilt für das ganze Konto und ist nicht auf Lesen
   beschränkt; MARIE speichert ihn nicht: Er geht einmal an den Server, wird nur für die Dauer des Abrufs im
   Arbeitsspeicher gehalten und nur im Kopf (Authorization) der Anfragen gesendet. Das Feld leert sich beim
   Abschicken. Wo der Token im alten System steht, beschreibt MARIE nicht; schauen Sie in der Hilfe des alten
   Systems unter "API-Token".
3. Wird die Seite nicht über HTTPS ausgeliefert (und ist es nicht der Rechner selbst), verweigert MARIE den
   Abruf, weil der Token unverschlüsselt übertragen würde.
4. Der Abruf kann bei einem großen Konto sehr lange dauern; er läuft auf dem Server weiter, Sie können die Seite
   verlassen. **Gerade**, **Datenbereiche** und **Dateien** zeigen den Fortschritt (Bereichsnamen wie "Belege" oder
   "Banktransaktionen", keine Beträge). **Abruf abbrechen** bricht ab und entfernt, was bis dahin geschrieben war.
5. Danach steht "Der Abruf ist fertig: Der Export ... liegt im Importordner." Wählen Sie ihn in der Liste und
   prüfen Sie das Siegel. Erzeugen Sie im alten System einen neuen Token, damit der eingegebene ungültig wird.

Schlägt der Abruf fehl, nennt die Seite den Grund (zum Beispiel ungültiger Token, Begrenzung der Abfragen, Netz);
ein Teilexport wird entfernt. Für den Abruf braucht es das Recht, den Import zu ändern. Pro Organisation läuft
nur ein Abruf gleichzeitig.

### Firmendaten aus dem alten Konto

Unabhängig vom Export gibt es unter **Meine Firma** (siehe [einstellungen.md](einstellungen.md)) den Abschnitt
**Aus dem alten System übernehmen**: aus dem gewählten Export oder per Token ein Vorschlag für Name, Anschrift,
UID, IBAN und andere Firmendaten. Sie sehen Feld für Feld, was dort steht und was in **Meine Firma** steht, und
wählen, was ins Formular kommt; gespeichert wird erst mit **Speichern**.

## Schritt 2: Jahre

1. **Umstiegsdatum**: der erste Tag, an dem Sie nur noch in MARIE arbeiten.
2. **Letztes abgeschlossenes Jahr**: Es gibt keine Voreinstellung. Tragen Sie bei **Jahr** das Jahr ein, bis zu dem
   alles im alten System erledigt ist (zum Beispiel das letzte eingereichte Steuerjahr), oder wählen Sie **Kein
   Jahr ist abgeschlossen**. Die Warnung "Ein abgeschlossenes Jahr lässt sich nie wieder öffnen" gilt: Wählen Sie
   im Zweifel ein früheres Jahr. Der 31. Dezember dieses Jahres muss vor dem Umstiegsdatum liegen.
3. **Belege ohne Währungsangabe als Euro behandeln**: ohne dieses Häkchen werden Belege ohne Währung nicht
   übernommen.
4. **Belege in fremder Währung aus offenen Jahren**: Enthält der Export solche Ausgabenbelege, erscheint eine
   Frage ohne Voreinstellung. Der Import startet erst nach der Antwort; sie gilt für alle solchen Belege und
   lässt sich bis zum Start ändern. Dieselbe Frage steht auch auf der Seite **Nicht übernommene Belege** (Schritt 8),
   wo die betroffenen Belege warten.
   - **Wie im alten System**: Kurs und Euro-Beträge von sevdesk bleiben, wie sie dort gebucht waren.
   - **Nach den Regeln von MARIE**: Die Umsatzsteuer rechnet mit dem EZB-Kurs des Leistungstags, der Gewinn mit
     dem bezahlten Euro-Betrag.
   In beiden Fällen bleiben die Bankspesen ein eigener Beleg. Belege abgeschlossener Jahre kommen so oder so
   wie gebucht, Einnahmebelege (zum Beispiel Auszahlungen in US-Dollar) abgeschlossener Jahre ebenfalls. Einnahmebelege
   in Fremdwährung offener Jahre brauchen die Frage ebenso und kommen als Einnahmebelege in Fremdwährung mit. Siehe [fremdwaehrung.md](fremdwaehrung.md) und
   [ADR-0041](../adr/0041-import-of-foreign-currency-vouchers.md).
5. **Jahre speichern.** Unter **Was in den Jahren liegt** erscheinen nach dem Speichern die Zahlen je Jahr aus der
   gespeicherten Auswahl (nicht aus dem, was Sie gerade tippen).

## Schritt 3: Steuerprofil

Das Steuerprofil legt fest, wie MARIE Umsatzsteuer behandelt und ab wann. Der Import bucht Zahlungen erst, wenn
es **alle Jahre** abdeckt, in die er bucht; sonst zeigt der Lauf "Für ... gilt kein Steuerprofil". Ist noch keines
da, schlägt MARIE nach Export und Jahren ein Startdatum aus dem Export vor; Sie können es ändern, aber nicht
später als das angegebene letzte Datum wählen (ein späterer Beginn ließe sich nachher nicht mehr korrigieren).
Wählen Sie **Steuerprofil anlegen** (nur mit Recht zu buchen). Ein vorhandenes Profil wird mit Umsatzsteuer-Art und
"Gilt ab" angezeigt. Das Profil gehört zu den Einstellungen; Näheres in [umsatzsteuer.md](umsatzsteuer.md).

## Schritt 4: Bankkonten

Ordnen Sie jedes Konto des alten Systems zu (angezeigt werden die Transaktionen vor dem Umstiegsdatum):

| Zuordnung | Bedeutung |
|---|---|
| **Bankkonto in MARIE** | Name und IBAN des Bankkontos in MARIE, dazu das **Nahtdatum** |
| **Kasse** | kein Bankkonto und keine Transaktionen; Zahlungen bewegen das Kassakonto |
| **Nicht übernehmen** | für dieses Konto wird nichts übernommen |

Das **Nahtdatum** ist der Tag, bis zu dem Transaktionen des alten Systems übernommen werden; spätere nicht. Zeilen
einer Bankdatei, die auf diesen Tag oder davor fallen, werden später übersprungen. Es liegt vor dem
Umstiegsdatum und nicht nach der letzten Transaktion des alten Systems. Ein Konto mit Transaktionen oder
Zahlungen ohne Zuordnung hält den Start auf. Ohne gespeicherte Bankzuordnung werden alte Banktransaktionen nicht
übernommen (Grund "Es gibt noch keine Zuordnung der Bankkonten"). Zum Weiterarbeiten siehe [bank.md](bank.md).

Im Schritt **Import starten** lassen sich die Bankkonten danach freiwillig mit der Bank verbinden
(**Bankkonten mit der Bank verbinden**; der Import ruft die Bank nie selbst ab, siehe [bankabruf.md](bankabruf.md)).

## Schritt 5: Buchungskonten

Hier legen Sie für jede **Kombination** aus altem Buchungskonto, Steuerart, Steuerset und Steuersatz fest, wie die
Ausgaben offener Jahre in MARIE aussehen. Jede Kombination ist ein Block mit **Steuerart**, **Steuersatz**,
**Positionen** und **Zeitraum**. Zur Wahl steht je Kombination die **Art**:

| Art | Folge |
|---|---|
| **Ausgabe: wird ein Beleg** | Sie wählen **Kategorie** und **Steuercode**; es wird ein Beleg |
| **Keine Ausgabe** | kein Beleg; die Zahlung bleibt offen und wird in MARIE über den Bankabgleich gebucht |
| **Umsatzsteuer ans Finanzamt** | kein Beleg; die Zahlung auf der Banktransaktion wird als Zahlung an das Finanzamt (Umsatzsteuer) gebucht |
| **Privatentnahme / Privateinlage** | kein Beleg; die Zahlung wird als private Entnahme oder Einlage gebucht |
| **Einkommensteuer** | kein Beleg; die Zahlung wird als Zahlung ans Finanzamt (Einkommensteuer) gebucht |

Die letzten drei wirken nur, wenn alle Positionen des Belegs so zugeordnet sind und genau eine Zahlung auf einem
Bankkonto liegt; sonst bleibt die Zahlung offen. MARIE bietet nur Kategorien und Steuercodes an, die die Prüfung
annimmt; ein gespeicherter Wert, der nicht mehr angeboten wird, steht als "gespeichert, wird nicht angeboten" mit
dem Grund dabei. Siehe [privat.md](privat.md) und [steuerkonto.md](steuerkonto.md) für das, was daraus später wird.

### Einnahmen ohne eigene Rechnung

Belege anderer über Geld, das Sie erhalten haben, etwa Auszahlungsabrechnungen oder Gutschriften anstelle einer
Rechnung, stehen im alten System als Einnahmebelege. Ihre Kombinationen stehen unter dem Abschnitt **Einnahmen ohne
eigene Rechnung**, getrennt von den Ausgaben; ein Konto, das in beiden Richtungen vorkommt, hat zwei Blöcke. Zur Wahl
stehen **Einnahme: Einnahmebeleg** (mit einer **Kategorie** aus den Einnahmenkonten und einem **Steuercode** der
Ausgangsseite, auch die steuerfreien Codes), **Keine Einnahme** (kein Beleg) und **Erstattung einer Ausgabe** (der Beleg
wird eine Gutschrift eines Lieferanten). Die Erstattung ist für einen Beleg gedacht, der eine Ausgabe zurückgibt, etwa eine
Rücksendung oder die Gutschrift eines Lieferanten auf demselben Ausgabenkonto: Sie wählen dann eine Ausgabenkategorie
und einen Vorsteuercode, und die Werte der Ausgabenzeile desselben Kontos werden vorgeschlagen. Der Beleg kommt
unter **Belege** als Gutschrift eines Lieferanten an und wird so gebucht wie jede solche Gutschrift; eine bezahlte
wird der eingegangenen Zahlung zugeordnet. Hat ein Beleg Positionen mit der Erstattung und andere mit Einnahme, wird er
nicht übernommen; ordnen Sie alle Positionen gleich zu. Für die Erstattung macht MARIE einen Vorschlag, wenn das Konto
ein Ausgabenkonto mit üblicher Zuordnung ist; für die anderen Wahlen gibt es hier keine Vorschläge. Die
Einnahmebelege kommen unter **Belege** an, bezahlte als erhaltene Einnahme auf ihrer Banktransaktion. Eine
Zuordnung, die vor dieser Änderung gespeichert wurde, kennt die neuen Blöcke nicht: Sie bleiben offen, bis Sie sie
entscheiden. Die Texte wurden nicht von einer Steuerberatung geprüft.

### Vorschläge

MARIE füllt Kombinationen mit der **üblichen Zuordnung** vor. Jede Zeile hat eine Herkunft: **Übliche Zuordnung
(Standardtabelle)** (aus der Tabelle der eingebauten Konten des alten Systems), **Übliche Zuordnung (Regel)** (zum
Beispiel nur ein Steuercode passt zum Satz, oder der Kontoname klingt nach Fahrzeug oder Finanzamt),
**Vorschlag eines Agenten** oder **Ihre Entscheidung**. Ein Vorschlag ist keine Aussage, dass er richtig ist: Es gilt
erst, was Sie übernehmen **und** speichern, und der Import ist verweigert, solange ein Vorschlag offen ist.

- Vorschläge aus geprüften Einträgen erscheinen gruppiert. **Alle ... Vorschläge übernehmen** markiert eine Gruppe
  nur auf der Seite; gespeichert wird mit **Zuordnung speichern** (unten, immer sichtbar). Eine unvollständige
  Kombination in der Gruppe braucht zuerst Kategorie und Steuercode.
- Vorschläge aus nicht angesehenen Einträgen oder von einem Agenten stehen unter **Vorschläge einzeln bestätigen**
  und werden Zeile für Zeile mit **Übernehmen** bestätigt.
- Ein Filter **Nur offene Zeilen zeigen** und der Hinweis mit **Zur ersten zeigen** helfen beim Durchgehen.
  **Ungespeicherte Änderungen** zeigt ein Hinweis am Speichernknopf.
- Zeilenzustände: **Offen**, **Vorschlag**, **Entschieden**, **Ungültig**, **Geändert**.

### Buchungen ansehen

Der Knopf **Buchungen ansehen (n)** zeigt die einzelnen Positionen hinter einer Kombination, die neuesten zuerst:
**Datum**, **Lieferant**, **Belegnummer**, **Positionstext**, **Netto**, **Steuer**, **Brutto**, **Zahlung**
(**Bezahlt**, **Teilweise bezahlt**, **Keine Zahlung bekannt**) und **Original** (**Original zeigen** blendet die
Datei des Belegs ein). Gehört ein Beleg zu einem wiederkehrenden Beleg, steht das dabei, mit dem Dokument der
Vorlage. Die Ansicht ändert nichts am Formular.

### Fahrzeuge

Treten Konten für Fahrzeugkosten auf, steht oben ein Abschnitt **Fahrzeuge**: Geben Sie an, welche Fahrzeuge Sie
wann genutzt haben (Art: Pkw, emissionsfrei, Kleinlastkraftwagen, Motorrad; auch unter **Einstellungen** >
**Fahrzeuge**). Ist im Zeitraum einer Kombination genau ein Fahrzeug in Nutzung, schlägt MARIE den Steuercode je
nach Art vor; bei keinem oder mehreren bleibt er offen, mit Hinweis. Ein im alten System mit 0 % gebuchter Satz
wird beim Fahrzeug im Satz des Steuercodes umgedeutet; der Hinweis erscheint an der Zeile. Welche Steuerregel
dahintersteht, steht in [../REQUIREMENTS_AT.md](../REQUIREMENTS_AT.md).

## Schritt 6: Ausgangsrechnungen

Wie Schritt 5, nur für ausgestellte Rechnungen offener Jahre: Je Kombination aus **Steuerart**, **Steuersatz** und
**Kleinunternehmer** (Kennzeichen "Ja, ohne Steuerausweis") wählen Sie die **Erlöskategorie** und den
**Ausgangssteuercode**. Die Vorschläge, ihre Herkunft und die Bestätigung funktionieren wie bei den
Buchungskonten. Die Zuordnung gilt auch für
Angebote des alten Systems.

## Schritt 7: Probelauf-Bericht

Der Bericht zeigt, was der Import täte; geschrieben wird nichts. Er braucht gewählten Export und gespeicherte
Jahre. Er zeigt:

- Ganz oben die Antwort auf die Frage, ob der Import starten kann: **Der Import kann so starten.** (mit einem Link zu
  **Import starten**) oder **Vor dem Import noch zu tun** mit einer Zeile je offenem Punkt (Zuordnung unvollständig,
  Belege ohne Entscheidung, fehlendes Steuerprofil, fehlende Dateien) und einem Link zum Schritt, in dem Sie ihn
  erledigen.
- Eckdaten: Umstiegsdatum, **Abgeschlossen bis**, **Siegel**.
- **Was übernommen würde**: Buchungskonten, Konten der Bank und Kasse, technische Konten, Belege (mit Datei),
  Kontakte, Artikel, Beleg-Entwürfe (kommen als Belege in Prüfung), Artikel mit Lagerführung (der Lagerstand wird
  nicht übernommen), Buchungen und Buchungszeilen.
- **Nach Jahr**: Behandlung ("wird abgeschlossen importiert" oder "bleibt offen, noch nicht importiert") und Zahlen.
- **Offene Jahre: geplante Belege**: Ausgabenbelege und Ausgangsrechnungen.
- **Was Sie wissen sollten**: die Hinweise, nach Ihrem Handeln in Gruppen sortiert (eine Gruppe ohne Hinweise fehlt;
  ohne jeden Hinweis steht dort **Keine Hinweise.**). Jede Zeile nennt Anzahl und Art und einen Satz, die größte Zahl
  zuerst:
  - **Das können Sie noch ändern**: Der Import startet auch so, dann kommt das nicht mit (etwa eine fehlende Zuordnung der Bankkonten, offene
  Vorschläge der Zuordnungen, die Umrechnung von Fremdwährungen). Jede Zeile führt zum Schritt.
  - **Kommt nicht mit**: Das wird nicht übernommen, bleibt aber im versiegelten Export; es geht nichts verloren.
    Belege und Rechnungen darunter sehen Sie einzeln über **Belege einzeln ansehen** (Schritt 8).
  - **Kommt mit, bitte nach dem Import ansehen**: Jetzt ist nichts zu tun.
  - **Zur Kenntnis**: eingeklappt, nichts zu tun.

  Hat ein Kunde mehr gezahlt, als die Rechnung oder der Beleg sagt, kommt der Beleg trotzdem mit: Die Zahlung zählt bis
  zum offenen Betrag, der Mehrbetrag wird vom Import nicht gebucht. Bei einer offenen Rechnung oder einem offenen Beleg
  bleibt der Rest der Banktransaktion in MARIE offen; Sie buchen ihn auf der Bankseite mit **Ohne Beleg buchen**, zum
  Beispiel als Einnahme. Lag die Zahlung in der Kasse, gibt es keine Banktransaktion und der Mehrbetrag wird nirgends
  gebucht. Eine weitere Zahlung auf einen Beleg, der schon voll bezahlt war, wird nicht übernommen und hält den Beleg
  nicht auf.

  Das Kästchen **Codes anzeigen** blendet hinter jedem Satz den Grundcode ein, wie ihn auch die Befehlszeile und die
  Unterstützung nennen. Fehlende Dateien des Exports werden gesondert genannt, und welche davon den Import unmöglich
  machen.
- Nach einem Lauf zusätzlich **Was der Import gemacht hat** (neu und schon vorhanden je Art).

Der Bericht enthält nur Anzahlen und Grundcodes, nie Namen oder Beträge.

## Schritt 8: Nicht übernommene Belege

Manche Belege kommen nicht automatisch mit: Entwürfe von Rechnungen, in einem geschlossenen Jahr unbezahlte Belege,
Belege in fehlenden Währungen, Rechnungen mit Storno, Anzahlungs- und Schlussrechnungen des alten Systems,
Teilzahlungen und mehr. Ein **echter Import startet erst, wenn nichts mehr offen ist**; der Probelauf geht auch so.

Die Seite zeigt oben den **Stand** (wie viele, bei wie vielen Sie die Wahl haben, wie viele noch offen sind, in einer
eigenen Zeile die Belege, die auf Ihre Angabe warten) und
Filter **Anzeigen** (**Alle**, **Offene**, **Entschiedene**) und **Art** (**Eingangsbelege**, **Ausgangsrechnungen**).
Es gibt bis zu drei Abschnitte:

- **Wartet auf Ihre Angabe** (steht oben, nur wenn etwas wartet): Diese Belege fallen nicht aus dem Import heraus. Sie
  warten auf eine Angabe von Ihnen; sobald sie da ist, kommen sie mit oder bekommen ihren genauen Grund. Die Belege stehen
  hinter **Belege zeigen** und sind nur zum Ansehen.
  - **Belege in Fremdwährung aus offenen Jahren**, solange nicht gewählt ist, wie sie umgerechnet werden: Die Frage
    aus Schritt 2 (**Wie im alten System** oder **Nach den Regeln von MARIE**) steht gleich hier und gilt dort wie hier.
    Die Belege tragen **Wartet auf die Umrechnung** und nehmen keine Entscheidung an. Ohne diese Wahl startet kein Import;
    unter **Das hält den Start noch auf** steht es mit einem Link zur Wahl.
  - **Belege eines offenen Jahres, die auf eine Zuordnung warten** (Zuordnung der Buchungskonten für Eingangsbelege,
    der Ausgangsrechnungen für Rechnungen), solange diese Zuordnung nicht angewendet ist: Die Links **Zu den
    Buchungskonten** und **Zu den Ausgangsrechnungen** führen dorthin; die Belege tragen **Wartet auf die Zuordnung**.
    Der Import darf auch ohne die Zuordnung starten. Das sagen Sie mit dem unauffälligen Knopf **Ohne Zuordnung im
    alten System lassen** ausdrücklich; die Belege tragen dann **Bleibt im alten System**, und **Zurücknehmen** nimmt es
    zurück. Wird die Zuordnung später angewendet, ändert sich der Grund der Belege und die Entscheidung gilt nicht mehr.
- **Hier haben Sie die Wahl**: Belege mit zwei Wegen, je Grund auf einmal oder Beleg für Beleg. Fast jeder
  Eingangsbeleg steht hier, gleich aus welchem Grund er nicht automatisch mitkommt (negativer Betrag, Betrag null,
  Zahlung nicht verwendbar, Fremdwährung, fehlende Angaben und mehr). Auch eine **ausgestellte Rechnung** des alten
  Systems steht hier, die nicht als Rechnung mitkommt (zum Beispiel eine Schluss- oder Teilrechnung, eine ohne Nummer,
  eine mit Teilzahlung vor dem Umstieg oder in Fremdwährung).
  - **Auslassen**: Der Beleg wird nicht übernommen und bleibt im versiegelten Export.
  - **Zur Prüfung übernehmen**: Der Beleg kommt „in Prüfung" mit seiner Originaldatei und dem, was das alte System
    dazu hält (Lieferant, Datum, Beträge, soweit lesbar). Nichts wird gebucht, keine Zahlung aus dem alten System wird
    übernommen. Sie ergänzen und buchen ihn selbst oder lehnen ihn dort ab (siehe [belege.md](belege.md)). Ein Beleg
    der Richtung Einnahme kommt als Einnahmebeleg, einer ohne erkennbare Richtung als Ausgabe (ändern Sie die Richtung
    im Beleg, wenn es anders ist). Liegt der Beleg in einem Jahr, das der Import abschließt, bucht MARIE dort nichts;
    die Übernahme lohnt sich dann, wenn seine Zahlung in ein offenes Jahr fällt.
  - **Eine Rechnung zur Prüfung übernehmen**: Eine Rechnung des alten Systems kommt als **Einnahmebeleg** in Prüfung:
    mit Original-PDF, der Rechnungsnummer als Belegnummer, dem Kunden als Gegenpartei und den Beträgen, soweit lesbar.
    Sie ist **keine Rechnung von MARIE**: Sie erscheint nicht unter „Rechnungen“ und nicht im Nummernkreis. Nichts wird
    gebucht und keine Zahlung übernommen; Sie wählen Kategorie und Steuersatz und buchen sie mit der Zahlung (siehe
    [belege.md](belege.md)). Kategorie und Steuercode stehen nur dann schon in den Zeilen, wenn die Zuordnung der
    Ausgangsrechnungen für die Kombination der Zeile einen bestätigten Eintrag hat. Bei einer Schlussrechnung steht der
    Gesamtbetrag im Beleg; zu buchen ist nur, was noch gezahlt wurde. Bei einer Rechnung, die teils vor dem Umstieg
    bezahlt wurde, nehmen Sie den bezahlten Teil im Beleg heraus, bevor Sie buchen. **Nicht angeboten** wird die Übernahme
    für Entwürfe, Rechnungen mit Betrag null oder mit negativem Betrag, stornierte Rechnungen und Stornorechnungen,
    Rechnungen mit doppelter Kennung, Rechnungen, die noch auf die Zuordnung oder die Währungswahl warten, und Rechnungen,
    aus denen sich kein Beleg lesen lässt. Gibt es dieselbe Rechnung später doch als Rechnung (die Zuordnung hat sich
    geändert), legt MARIE nicht beides an: Was schon da ist, bleibt; der Probelauf-Bericht zählt es.
  Eine Wahl lässt sich beim Beleg mit **Zurücknehmen** zurücknehmen. Unter jedem der beiden Wege steht, wie viele
  Belege des Grundes so entschieden sind (etwa „5 Belege werden ausgelassen.“); **Alle … zurücknehmen** daneben macht
  sie alle wieder offen, auch nach einem versehentlichen **Alle … offenen auslassen**. Die anders entschiedenen Belege
  bleiben, wie sie sind. Eine Wahl ist keine steuerliche Beurteilung.
- **Das bleibt im alten System**: Belege, für die MARIE keinen anderen Weg hat: Entwürfe, stornierte und Storno-Rechnungen, Rechnungen mit Betrag null oder negativem Betrag, Belege mit
  doppelter Kennung im Export, Zahlungen ans Finanzamt, private Zahlungen und Einkommensteuer sowie Einnahmebelege, die
  die Zuordnung als Ausgabe führt. Mit **... bleiben im alten System:
  bestätigen** bestätigen Sie das je Grund einmal; **Bestätigung zurücknehmen** nimmt es zurück. Pro Grund steht
  unter **Was Sie stattdessen tun können:** ein Hinweis, zum Beispiel den Beleg neu zu erfassen. Die Belege, die nur
  auf eine Angabe warten (oberer Abschnitt), gehören nicht dazu und werden von dieser Bestätigung nicht berührt.

### Belege mit Positionen auf verschiedenen Zielen

Hat ein Beleg eines offenen Jahres Positionen mit unterschiedlichen Zielen der Zuordnung, plant der Import zwei Formen
automatisch, wenn eine einzige Banküberweisung ihn bezahlt hat:

- **Betriebliche und private Positionen** (zum Beispiel ein Einkauf, der zum Teil privat war): Aus den betrieblichen
  Positionen entsteht ein Beleg, der mit seinem Bruttobetrag auf die Banktransaktion gebucht wird (die Vorsteuer kommt nur
  aus diesen Positionen). Die privaten Positionen werden auf derselben Banktransaktion als **Privatentnahme** gebucht.
  Das ist eine Entnahme, kein Aufwand mit privatem Anteil.
- **Umsatzsteuer und Einkommensteuer** in einer Überweisung ans Finanzamt: Es entsteht kein Beleg; die Überweisung wird
  in einer Buchung mit zwei Teilen gebucht (Umsatzsteuer und Einkommensteuer), je Teil die Summe der Bruttobeträge der
  Positionen. Zuschläge (zum Beispiel Säumniszuschlag) erkennt der Import nicht; was auf den Positionen steht, geht in
  den Teil des Kontos, auf dem es steht. Der Verwendungszweck wird nicht gelesen.

In beiden Fällen müssen die Teile **auf den Cent** die Zahlung ergeben (und die Banktransaktion muss genau diese Zahlung
sein). Alles andere fällt mit einem eigenen Grund heraus und bleibt im alten System (und Sie buchen es unter **Bank**
selbst): eine Position, die keine Ausgabe ist, eine andere Mischung von Zielen, mehrere oder keine Zahlungen, eine
Zahlung aus der Kassa oder von einem nicht zugeordneten Konto, Teile, die nicht aufgehen, und ein Beleg, den der Import
selbst nicht buchen würde (Fremdwährung, Anlage, 0-%-Position mit anderem Steuercode, Datum vor dem bekannten Zeitraum).
Der Importlauf bucht den privaten Teil nur, wenn von der Banktransaktion nach dem Beleg genau dieser Betrag übrig ist;
sonst bleibt er ungebucht und wird gezählt.

Zu jedem Beleg zeigt die Seite Datum, Nummer, Kontakt, Brutto (in der Währung des alten Systems, nicht Euro, bei
Fremdwährung), Richtung und Entscheidung (**Offen**, **Wird ausgelassen**, **Kommt zur Prüfung**) und **Original
zeigen** blendet die Originaldatei aus dem Export ein (nur ansehen; XML wird zum Download angeboten). Gruppen laden
50 Belege je Seite (**Weitere laden**). Ohne das Recht, den Import zu ändern, gibt es keine Knöpfe zum Entscheiden.

## Schritt 9: Import starten

1. Unter **Das hält den Start noch auf** steht, was noch fehlt: Plan nicht bildbar, Zuordnung unvollständig oder nicht
   prüfbar, Belege ohne Entscheidung, wesentliche Dateien fehlen, kein Steuerprofil für ein Jahr (mit Link
   **Steuerprofil festlegen**), ein Import läuft bereits. Zuordnungen, die nie gespeichert wurden, sind in
   Ordnung: Der Teil, den sie betreffen, wird dann nicht übernommen.
2. Hat der Export kein Manifest, bestätigen Sie ausdrücklich, dass Sie ihn trotzdem importieren wollen.
3. **Bestätigung**: Werden Jahre abgeschlossen, tippen Sie das letzte abgeschlossene Jahr ein. Ist keines
   abgeschlossen, bestätigen Sie das mit einem Häkchen.
4. Wählen Sie **Import jetzt starten**. Die Seite zeigt **Fortschritt** und die letzten Meldungen (nur Zählungen).
   Sie können sie verlassen; der Lauf geht auf dem Server weiter.
5. Am Ende steht **Der Import ist abgeschlossen** oder **Der Import ist fehlgeschlagen** (mit Fehlercode); was
   übernommen wurde, bleibt stehen, nach Behebung der Ursache macht ein neuer Start dort weiter. Nach einem
   Neustart des Servers während eines Laufs steht "Der Stand des Imports ist nach einem Neustart unklar": Starten
   Sie erneut; es wird nichts doppelt geschrieben. Das Ergebnis mit den Zahlen steht unter **Letzter Lauf** und im
   Bericht.

Danach gehen Sie mit dem Übertrag weiter: Eröffnungssalden, Umsatzsteuer der alten Zeit und Anlagen
([eroeffnung.md](eroeffnung.md)).

## Rechnungen abgeschlossener Jahre nachholen

Haben Sie importiert, bevor es das Archiv gab, oder fehlen dort Rechnungen, zeigt Schritt 9 die Karte
**Rechnungen abgeschlossener Jahre nachholen**. **Rechnungen nachholen** fragt noch einmal und legt dann die
ausgestellten Rechnungen abgeschlossener Jahre mit ihren PDFs ins Archiv. Es entsteht keine Buchung, kein Konto und
kein Kontakt, und an keinem Jahr ändert sich etwas. Was schon im Archiv ist, bleibt; ein zweiter Lauf ergänzt nur,
was fehlt. Eine Rechnung im Archiv lässt sich nicht mehr ändern oder löschen, nur ihr Titel.

### Titel aus dem alten System

Aus der Überschrift im alten System wird der [Titel](rechnungen.md#der-titel): ohne den Anfang „Rechnung Nr. …“.
Bleibt nichts übrig, gibt es keinen Titel. Das gilt für Rechnungen, Angebote und das Archiv. Fehlen Titel bei schon
importierten Datensätzen, holt dieselbe Karte sie nach (**Titel nachholen**, oder **Rechnungen und Titel
nachholen**). Ein Titel, der schon da ist oder den Sie entfernt haben, bleibt, wie er ist.

Die Karte erscheint nur, wenn ein Import abgeschlossen ist, Umstiegsdatum und letztes abgeschlossenes Jahr des
Entwurfs noch dieselben sind wie beim Import und noch Rechnungen im Archiv oder Titel fehlen. Der Export muss
gewählt und unverändert sein.

### Angaben zu Anlagen nachholen

Dieselbe Karte holt die Angaben aus dem Anlageverzeichnis des alten Systems nach (**Anlagenangaben nachholen**, oder
**Fehlendes nachholen**, wenn auch Rechnungen oder Titel fehlen): Bezeichnung, Daten, Kosten, Nutzungsdauer und
Restwert zu den Anlagenvorschlägen ([anlagen.md](anlagen.md#angaben-aus-dem-anlageverzeichnis-des-alten-systems)).
Ein Export, der vor dem 23.12.2026 abgeholt wurde, enthält das Anlageverzeichnis nicht: Holen Sie ihn neu ab und
wählen Sie ihn in Schritt 1. Gebucht wird nichts.

## Personen einer Firma und weitere Adressen

Gehört eine Person im alten System zu einer Firma, kommt sie als **Ansprechperson** dieser Firma, mit Name, E-Mail-Adresse
und Telefonnummer. Sie bleibt ein eigener Kontakt, wenn eine Rechnung oder ein Angebot, das MARIE übernimmt (auch ins
Archiv), sie als Kunden nennt, oder wenn ihre Firma nicht übernommen wird. Bei keinem Dokument ändert sich der Empfänger.

Weitere E-Mail-Adressen und Telefonnummern eines Kontakts werden Ansprechpersonen ohne Namen, benannt nach ihrer Art
(etwa „Arbeit“; ohne Angabe im Export „Weitere Adresse“). Die im alten System für Rechnungen markierte E-Mail-Adresse
wird die **Adresse für E-Rechnungen**, eine Referenz des Kunden wird **Referenz des Kunden**. Faxnummern und
Webadressen kommen nicht mit, auch nicht E-Mail-Adressen mit mehr als 200 Zeichen und je Kontakt weitere Adressen ab der 101. Der Probelauf-Bericht zählt alles davon.

### Ansprechpersonen nachholen

Haben Sie importiert, bevor es das gab, zeigt Schritt 9 die Karte **Ansprechpersonen nachholen**. Die Schaltfläche
**Ansprechpersonen nachholen** ergänzt, was fehlt. Die Adresse für E-Rechnungen und die Referenz werden nur gesetzt, wo
der Kontakt keine hat. Sonst bleibt alles, wie es ist, und ein zweiter Klick legt nichts doppelt an. Einen Eintrag, den
Sie gelöscht haben, legt MARIE nicht neu an.

Eine Person, die beim früheren Import ein eigener Kontakt wurde, steht danach in einer Liste. Nennt kein Beleg diesen
Kontakt, können Sie ihn dort mit **Archivieren** archivieren. Sonst sagt die Liste, warum er bleibt. MARIE archiviert
nichts von selbst. Der Export muss gewählt und unverändert sein.

## Was herüberkommt und wie

| Was | Wie |
|---|---|
| Geschlossene Jahre | Konten mit alten Namen (archiviert), Belege eingefroren, Buchungen je Zahlung, Jahr gesperrt |
| Geschlossene Jahre: Ausgangsrechnungen | ins **Archiv** unter **Rechnungen**, mit Angaben, Positionen und Original-PDF, auch unbezahlte und stornierte; keine Rechnungen von MARIE. Entwürfe nicht |
| Offene Jahre: Ausgabenbelege | als gewöhnliche Belege mit Original, bereit oder in Prüfung; bezahlte über ihre gespeicherte Banktransaktion gebucht (Kassa: auf dem Kassakonto) |
| Offene Jahre: Einnahmebelege (Belege anderer über Geld, das Sie erhalten haben) | als **Einnahmebelege** (Art „Sonstiges“) mit Original; bezahlte über ihre Banktransaktion als erhaltene Einnahme gebucht und abgeglichen, unbezahlte bereit oder in Prüfung; Kategorie (Einnahmenkonto) und Steuercode wählen Sie in Schritt 5 |
| Offene Jahre: Ausgangsrechnungen | als **ausgestellte** Rechnungen mit ihrer Nummer und dem **Original-PDF** (MARIE rendert nicht neu); Zahlungen gebucht; der Nummernkreis von MARIE läuft hinter der höchsten alten Nummer weiter, wenn er das Format hat |
| Angebote | als ausgestellte Angebote (Status angenommen, abgelehnt oder ausgestellt); Verweise auf Rechnungen, die aus ihnen entstanden, werden übernommen; ohne **Ablaufdatum** (das alte System hat keines) |
| Kontakte | als gewöhnliche Kontakte; Personen einer Firma und weitere Adressen als [Ansprechpersonen](#personen-einer-firma-und-weitere-adressen) |
| Artikel | jedes Teil wird ein Artikel des Katalogs ([artikel.md](artikel.md)); der Lagerstand nicht; Rechnungszeilen verweisen auf ihren Artikel |
| Beleg-Entwürfe | jeder Entwurf wird ein Beleg in Prüfung, mit Datei, nicht gebucht (Beleg-Entwürfe der Richtung Einnahme auch) |
| Wiederkehrende Belege | eine Vorlage wird eine **Belegserie**, wenn ein Beleg aus ihr herübergekommen ist; läuft sie noch, macht MARIE weiter Belege daraus ([wiederkehrende-belege.md](wiederkehrende-belege.md)) |
| Zahlung an Finanzamt, Privates | Konten der Zuordnung als Umsatzsteuer, Einkommensteuer oder privat; Zahlungen entsprechend gebucht ([privat.md](privat.md)); Privatkonten abgeschlossener Jahre werden als Privatkonten eingestuft |
| Abrechnungen mit mehreren Verknüpfungen auf einer Banktransaktion | wenn alle Belege geplant sind und am selben Tag bezahlt, mit einer Sammelbuchung ([bank.md](bank.md)) |
| Fremdwährung | Ausgabenbelege in Fremdwährung nach Ihrer Wahl (Schritt 2); Belege (Ausgabe und Einnahme) abgeschlossener Jahre wie gebucht |
| Anlageverzeichnis | zu jeder als Anlage markierten Position eines abgeschlossenen Jahres die Angaben des alten Systems, als Vorbelegung des Formulars **Anlage übernehmen** ([anlagen.md](anlagen.md)); die Anlage selbst übernehmen Sie dort |
| Nummernkreise | von Rechnungen und Angeboten, wenn MARIEs Kreis noch keine Nummer vergeben hat |
| Summen mit Rundungscent | Weichen die Summen im Kopf eines Belegs, einer Rechnung oder eines Angebots nur um Rundungscents von den Positionen ab (höchstens einen Cent je Position, je Steuersatz) (das alte System rundet einen halben Cent im Kopf und in den Positionen verschieden), gelten die Summen des Kopfes; der Cent wird auf die größte Position des Steuersatzes gelegt und im Bericht gezählt. Größere Unterschiede („Summen stimmen nicht“) lassen den Beleg weiterhin aus |
| Rabatt auf das ganze Dokument (Rechnungen) | In abgeschlossenen Jahren wird nach dem Rabatt gebucht, in offenen Jahren kommt die Rechnung mit dem Rabatt (netto) und ihren Zeilen vor dem Rabatt; bei Anzahlungsrechnungen wird der Rabatt abgelehnt |

Nicht übernommen werden: Auftragsbestätigungen und Lieferscheine, Gutschriften und Rückzahlungen, Stornos und
stornierte Rechnungen, Anzahlungs- und Schlussrechnungen des alten Systems,
Rechnungen und Belege ohne Nummer oder Positionen (als Rechnung; in Schritt 8 können Sie sie als Einnahmebeleg in Prüfung übernehmen), Schlagworte, Lagerbestände. Alles steht im Probelauf-Bericht
oder unter **Nicht übernommene Belege**.

### Im Export aufbewahrt, nicht übernommen

Diese Listen des alten Systems holt MARIE mit dem Export ab und bewahrt sie dort auf, übernimmt sie aber nicht, weil
MARIE dafür noch kein Gegenstück hat: abgegebene **Umsatzsteuermeldungen**, **Mahnungen**, **Briefe**, **Rabatte**
(mit ihrem Text; die Summe des Rabatts kommt mit der Rechnung), **E-Mails** zu Rechnungen und Angeboten,
**Textvorlagen**, **Projekte**, **Einheiten der Artikel** und Verlaufseinträge zu Angeboten und Aufträgen. Enthält Ihr
Export solche Zeilen, nennt der Probelauf-Bericht jede Liste einmal mit ihrer Anzahl.

Die Daten liegen als Dateien `undocumented_<Name>.json` im Export und gehen mit ihm ins Backup, wenn Sie die Exporte
mitsichern. Wer eine dieser Funktionen braucht, hat damit die Grundlage, sie zu bauen oder bauen zu lassen
(MARIE ist quelloffen); welche Felder die Listen haben, steht in den Entwicklernotizen
`docs/spikes/0035-import-fetch-notes.md`.

## Import begleiten (mit einem Agenten)

Die Zuordnungen von Schritt 5 und 6 kann ein Agent vorbereiten, zum Beispiel Claude Code. Er entscheidet nichts:
Seine Vorschläge erscheinen als **Vorschlag eines Agenten** mit Begründung, bis Sie sie bestätigen oder ändern.

1. Auf den Seiten **Buchungskonten** und **Ausgangsrechnungen** steht ein Kasten **Mit einem Agenten bearbeiten
   (freiwillig)**. Der Link **So verbinden Sie einen Agenten** führt zur Seite **Agent für die Zuordnungen**
   (`/settings/import/agent`).
2. Dort verbinden Sie den Agenten (die Zeile `claude mcp add ...` samt Adresse ist schon eingesetzt; danach `/mcp`
   in Claude Code), und bitten ihn mit dem vorgeschlagenen Satz, die Fertigkeit **Import begleiten** (`marie-import`)
   zu verwenden und zuerst nach Ihren Fahrzeugen zu fragen. Siehe [agenten.md](agenten.md).
3. Der Agent liest die Zeilen und fragt nach Fakten, die nicht im Export stehen (Fahrzeuge, private Nutzung,
   Lieferanten im Ausland). Er bestätigt nichts, ändert keine Ihrer Entscheidungen und startet den Import nicht.
4. Der Anbieter seines Modells sieht Namen von Buchungskonten, Lieferanten und Kunden sowie die Texte der
   Positionen der offenen Jahre, keine Beträge. Jedes Lesen steht im Zugriffsprotokoll unter **Einstellungen**.

## Für Agenten

Alle Schritte des Importentwurfs sind Befehle (`import_draft.*`; Gruppen-Seite
[befehle/import_draft.md](befehle/import_draft.md)):

- `import_draft.get`, `import_draft.preview` lesen den Entwurf und den Probelauf-Bericht;
  `import_draft.list_sources`, `import_draft.set_source` wählen den Export; `import_draft.fetch_export`,
  `import_draft.fetch_status`, `import_draft.cancel_fetch` holen ihn mit Token.
- `import_draft.set_scope` (Jahre), `import_draft.set_foreign_currency` (Fremdwährungsfrage).
- `import_draft.bank_mapping`, `import_draft.set_bank_mapping`; `import_draft.account_mapping`,
  `import_draft.account_mapping_positions`, `import_draft.account_mapping_context`,
  `import_draft.set_account_mapping`, `import_draft.propose_account_mapping`; `import_draft.invoice_mapping`,
  `import_draft.invoice_mapping_context`, `import_draft.set_invoice_mapping`,
  `import_draft.propose_invoice_mapping`.
- `import_draft.list_exceptions`, `import_draft.decide`, `import_draft.undecide` für Belege, die nicht mitkommen.
- `import_draft.start_run`, `import_draft.run_status` starten und beobachten den Lauf (Start: unumkehrbar, wartet
  auf Freigabe).
- `import_draft.company_proposal`, `import_draft.fetch_company_proposal` für die Firmendaten.
- `import.*` sind die Bausteine, die der Lauf benutzt ([befehle/import.md](befehle/import.md)); dazu kommen
  `receipt.import*`, `invoice.import_issued`, `estimate.import_*`, `contact.import`, `item.import`,
  `receipt_series.import*`.

Die Kommandozeile: [import-kommandozeile.md](import-kommandozeile.md).

## Grenzen

- Noch nie mit dem echten Export oder dem echten Dienst ausgeführt: das Abholen mit Token, die Zuordnungs-
  oberflächen und die Seite der nicht übernommenen Belege wurden nicht mit einem echten Export benutzt; die Hinweise
  unter **Was Sie stattdessen tun können** wurden noch nicht an echten Fällen gelesen.
- Aufgeteilte Belege (betrieblich plus privat, Umsatzsteuer plus Einkommensteuer): genau eine Banküberweisung, die Teile
  müssen auf den Cent aufgehen; Zuschläge auf denselben Konten gehen unerkannt in den Teil ihres Kontos; zwischen dem
  privaten Eintrag und dem Beleg besteht keine Verknüpfung außer der gemeinsamen Banktransaktion; noch nie mit dem
  echten Export ausgeführt.
- Der Stand eines Laufs und eines Abrufs liegt im Arbeitsspeicher des Servers; nach einem Neustart ist er "unklar".
  Es gibt kein Fortsetzen eines Abrufs und keine Prüfung des Plattenplatzes.
- Der Importordner ist ein Teil des Backups, den Sie auf der Seite Backup abwählen können (Häkchen „Exporte aus
  dem alten System mitsichern“, standardmäßig an; `deploy/marie backup --no-import`); ein Beleg, der nicht mitkommt,
  existiert nur im versiegelten Export, also nur dort und in einem Backup, das ihn enthält
  ([sicherung.md](sicherung.md), [betrieb.md](betrieb.md)).
- Das Lesen der Originaldatei eines Belegs, der nicht mitkommt, steht nicht im Zugriffsprotokoll der Dateien.
- Eine Zuordnung speichert die ganze Kombination; eine Änderung eines anderen Fensters dazwischen wird
  überschrieben. Der Entwurf hat eine Versionsnummer für den Entwurf als Ganzes: Jede Änderung macht ein anderes
  Speichern der Zuordnung zeitweise veraltet.
- Das Land jedes Kontakts: Das alte System liefert nur einen Verweis, die Tabelle dazu fehlt (`contact_country_unresolved`);
  MARIE rät nicht aus der Postleitzahl und stellt noch keine Zuordnung bereit.
- Das Jahr eines Steuerprofils, das mitten im ersten Jahr beginnt, wird abgelehnt, obwohl davor keine Zahlung liegt.
- Abgeschlossene Jahre haben nur Zahlungen als Buchungen; der Import bildet das alte System nach, er ist keine Kopie
  eines Journals. Maßgeblich sind für das Finanzamt die eingereichten Erklärungen, nicht die importierten Buchungen.
- Kein e2e-Test für Entwürfe, Belegserien und die Fremdwährung; Rechnungen in Fremdwährung werden nicht übernommen.
- Abgeschlossene Jahre können nicht wieder geöffnet werden.
- Anlageverzeichnis des alten Systems: nur als Vorbelegung, nur für Positionen abgeschlossener Jahre und nur, wenn
  genau ein Eintrag auf die Position zeigt; noch nie mit einem echten Export durch den Import gelaufen. Umsatzsteuermeldungen,
  Mahnungen und Briefe des alten Systems hat MARIE nie mit Inhalt gesehen (das Konto des ersten Nutzers hat keine).

## Siehe auch

- [erste-schritte.md](erste-schritte.md), [eroeffnung.md](eroeffnung.md), [import-kommandozeile.md](import-kommandozeile.md),
  [agenten.md](agenten.md), [belege.md](belege.md), [rechnungen.md](rechnungen.md), [bank.md](bank.md),
  [fremdwaehrung.md](fremdwaehrung.md), [privat.md](privat.md), [wiederkehrende-belege.md](wiederkehrende-belege.md),
  [artikel.md](artikel.md), [kontakte.md](kontakte.md), [betrieb.md](betrieb.md)
- ADR: [0022](../adr/0022-open-years-from-another-system.md), [0024](../adr/0024-import-in-the-web-app.md),
  [0038](../adr/0038-proposals-for-the-import-mappings.md), [0040](../adr/0040-private-withdrawals-deposits-and-income-tax.md),
  [0041](../adr/0041-import-of-foreign-currency-vouchers.md), [0042](../adr/0042-draft-vouchers-come-in-as-receipts-in-review.md),
  [0043](../adr/0043-receipt-series-for-recurring-vouchers.md)
- Notizen: [../spikes/0017-import-sevdesk-notes.md](../spikes/0017-import-sevdesk-notes.md),
  [../spikes/0035-import-fetch-notes.md](../spikes/0035-import-fetch-notes.md)
