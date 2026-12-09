# E-Rechnungen und Auslesen

Zwei Wege tragen Werte in einen Beleg ein, ohne dass Sie tippen: das Lesen einer strukturierten E-Rechnung und,
wenn der Betreiber es eingeschaltet hat, das Lesen eines Dokuments durch ein Modell, das auf Ihrem eigenen Rechner
oder in Ihrem Netz läuft. In beiden Fällen sind die Werte ein Vorschlag: Der Beleg steht auf **Zu prüfen**, und Sie
vergleichen ihn mit dem Dokument. Nichts wird von selbst bereit oder gebucht.

## Wo Sie es finden

Es gibt keine eigene Seite. Beides erscheint auf der Prüfseite eines Belegs (**Belege**, `g` dann `r`, einen Beleg
öffnen, siehe [belege.md](belege.md)) als Hinweiskasten über den Feldern und, beim Modell, als Marke neben einzelnen
Feldern.

## E-Rechnung als Beleg

Laden Sie die Datei einer E-Rechnung wie jeden Beleg hoch (**Belege hochladen**, PDF oder XML). MARIE erkennt
beim Speichern, ob die Datei eine strukturierte Rechnung ist oder eine enthält:

| Format | Dateien |
|---|---|
| CII (ZUGFeRD, Factur-X) | XML-Datei, oder PDF mit eingebettetem XML |
| UBL 2.1 | `Invoice` und `CreditNote`, als XML oder in einem PDF |
| ebInterface | Versionen 4.0 bis 6.1; ältere (1.x bis 3.x) werden nicht gelesen |

Was MARIE einträgt, wenn es eine E-Rechnung findet:

- Kopf: Lieferant, UID, Belegnummer, Belegdatum, Leistungszeitraum, Fälligkeit, Währung, die drei Summen, IBAN und
  Zahlungsreferenz.
- Eine Zeile je Zeile der Steuerübersicht der Rechnung, mit Basis und Steuer. **Kategorie und Steuercode bleiben
  leer**; die wählen Sie.
- Die Art **Gutschrift** bei Typ 381, einer UBL-`CreditNote` oder einem ebInterface-`CreditMemo` (und bei einer
  Rechnung mit durchwegs negativen Beträgen, die dann positiv eingetragen werden).
- Den Stand **Zu prüfen**.

Die Zeilen übernimmt MARIE nur, wenn die Steuerübersicht zu den Gesamtbeträgen passt; sonst steht nur der Kopf, und
die Zeilen erfassen Sie von Hand (**Die Zeilen wurden nicht übernommen. Erfassen Sie sie von Hand.**).

### Der Hinweiskasten

Über den Feldern steht **Aus der E-Rechnung gelesen** mit dem Satz, woher die Werte stammen: aus der Datei im
Format CII / ZUGFeRD · Factur-X, UBL oder ebInterface (mit Version), oder aus der E-Rechnung, die in der PDF-Datei
steckt. Darunter stehen, wenn vorhanden, das Profil laut Datei (BT-24) und die Liste **Beim Lesen aufgefallen**:

| Hinweis | Bedeutung |
|---|---|
| Ein Betrag hat mehr als zwei Nachkommastellen / ist keine gültige Zahl | Der Wert wurde nicht übernommen. |
| Ein Steuersatz / eine Zahl / ein Datum in der Datei ist ungültig | Der Wert wurde nicht übernommen. |
| Die Summe der Steuerzeilen stimmt nicht mit den Gesamtbeträgen überein | Die Zeilen werden dann nicht übernommen. |
| Netto plus Steuer ergibt nicht den Bruttobetrag der Datei | Der Betrag ist in sich nicht stimmig (Differenz von einem Cent genügt). |
| Die UID des Empfängers in der Datei weicht von Ihrer UID ab | Prüfen Sie, ob der Beleg für Sie bestimmt ist. Die Prüfung läuft nur, wenn Ihre Firma eine UID hinterlegt hat. |

Dazu kommt beim Bereitmarkieren die Prüfung **Die E-Rechnung nennt eine andere UID des Empfängers als Ihre.** und,
bei einer Gutschrift mit negativen Beträgen, der Hinweis, Beträge einer Gutschrift positiv einzugeben.

Die Felder bleiben gewöhnliche Felder; Sie ändern sie wie jeden Wert. Hat eine PDF-Datei eine eingebettete
E-Rechnung, braucht MARIE kein Modell: Die Werte kommen aus dem XML, Sie prüfen sie am Bild daneben.

Eine reine XML-Rechnung hat keine Ansicht: Die Seite sagt, dass XML-Dateien gespeichert, aber nicht angezeigt
werden, und bietet **Datei herunterladen**.

## Auslesen durch ein lokales Modell

Ist ein Modell eingeschaltet, liest es Dokumente, die keine strukturierte E-Rechnung sind (PDF, JPEG, PNG). Das
geschieht nach dem Hochladen im Hintergrund; das Hochladen wartet nicht darauf.

### Einschalten

Das Auslesen ist aus, solange der Betreiber es nicht einschaltet. Es ist eine Einstellung der Installation, nicht
der Firma, und kein Knopf in der Weboberfläche:

| Einstellung | Bedeutung |
|---|---|
| `MARIE_EXTRACTION=ollama` | Schaltet das Auslesen ein. Ohne die Zeile (oder mit `off`) bleibt alles wie beschrieben ohne Modell. |
| `MARIE_OLLAMA_MODEL` | Name des Modells, das Bilder lesen kann. Es gibt keinen Vorgabewert; das Modell muss bei Ollama installiert sein. |
| `MARIE_OLLAMA_URL` | Adresse von Ollama; Vorgabe `http://127.0.0.1:11434`. |

Erlaubt sind der eigene Rechner, Adressen im eigenen Netz (10.x, 172.16 bis 172.31, 192.168.x), der Bereich
100.64.0.0/10 (zum Beispiel Tailscale) oder ein Name, der auf eine solche Adresse zeigt. Öffentliche Adressen
werden abgelehnt. Die Verbindung ist unverschlüsseltes HTTP; nutzen Sie sie nur in einem Netz, dem Sie vertrauen.
Ollama hat keine eigene Anmeldung. Eine falsche Einstellung meldet der Server beim Start und lässt das Auslesen aus.
Wo die Einstellungen stehen und wie Sie sie ändern, steht in [betrieb.md](betrieb.md); die Hintergründe in
[ADR-0030](../adr/0030-model-extraction-and-confidence-on-review.md) und [AI.md](../AI.md).

### Was die Seite zeigt

| Lage | Hinweiskasten |
|---|---|
| Ein Modell ist an, der Beleg liegt im **Eingang** und wurde noch nicht gelesen | **Das Dokument wurde noch nicht gelesen**, Knopf **Dokument lesen lassen** |
| Das Modell liest gerade | **Das Dokument wird gelesen**; es kann einige Minuten dauern, die Seite aktualisiert sich von selbst |
| Gelesen | **Von einem lokalen Modell gelesen**, mit Modellname, dem Satz „Jeder Wert ist ein Vorschlag“ und der Zahl der Felder, die Sie prüfen sollten (**Bitte prüfen Sie # Felder.** oder **Kein Feld ist besonders gekennzeichnet.**) |
| Fehlgeschlagen | **Das Modell konnte das Dokument nicht lesen**, mit Grund und **Noch einmal versuchen** |
| Beleg wurde währenddessen geändert | Die Werte wurden nicht übernommen (**Der Beleg wurde geändert, während das Modell las.**) |
| Dokument ohne Text (Scan, Foto) | **Das Dokument hat keinen lesbaren Text. Die Werte konnten nicht gegengeprüft werden.** (einmal im Kasten, nicht bei jedem Feld) |

Gründe eines Fehlschlags in Worten: das Modell war nicht erreichbar, hat nicht rechtzeitig geantwortet, kann nicht
verwendet werden (nicht lokal installiert, läuft nicht auf diesem Rechner oder kann keine Bilder lesen), hat mit
einem Fehler geantwortet, oder die Antwort war nicht brauchbar; auch **Die gespeicherte Datei konnte nicht gelesen
werden** und **Das Modell hat keinen Wert im Dokument gefunden**. Den Knopf zum Anstoßen sehen nur Personen, die
Belege ändern dürfen, und nur bei Belegen im **Eingang**.

### Die Marken an den Feldern

Das Modell trägt Kopfangaben und, wenn die Rechnung aufgeht, je eine Zeile je Steuersatz (ohne Kategorie und
Steuercode) ein. Neben einem vorgeschlagenen Feld steht eine Marke mit Wort und Zeichen, nie nur eine Farbe. Eine
Zahl zeigt die Seite nicht.

| Marke | Bedeutung |
|---|---|
| **Im Dokument gefunden** | Der Wert steht im Text des Dokuments und besteht die Prüfungen. Ruhig gehalten. |
| **Bitte prüfen** | Der Wert ist nicht bestätigt; ein Satz nennt den auffälligsten Grund. |
| **Unsicher** | Der Wert ist wenig verlässlich; ein Satz nennt den Grund. |

Die Gründe lauten zum Beispiel: Der Betrag ist negativ, die Art ist aber keine Gutschrift; die Summen gehen nicht
auf; die Schreibweise ist nicht gültig (Aufbau oder Prüfziffer); das Fälligkeitsdatum liegt vor dem Belegdatum;
nicht im Text des Dokuments gefunden; im Dokument steht der Wert bei einer anderen oder bei mehreren Bezeichnungen;
das Dokument nennt Steuersätze, aber keine Steuerübersicht; im Dokument steht kein Wort, das die Art bestätigt;
das Vorzeichen wurde aus der Art abgeleitet. Die Marke gehört zum vorgeschlagenen Wert: Sobald Sie das Feld ändern,
verschwindet sie. Schreiben Sie den Vorschlag zurück, kommt sie wieder. Läuft ein Lesevorgang noch, während Sie
schon tippen, überschreibt er Ihre Eingaben nicht.

Die Schwellen sind Konstanten und nicht kalibriert: Sie steuern nur den Wortlaut der Marken. Eine Marke ist eine
Prüfhilfe, keine Wahrscheinlichkeit.

## Für Agenten

Befehle (Details in [befehle/receipt.md](befehle/receipt.md)):

- `receipt.capture` legt die Datei ab und liest dabei eine strukturierte E-Rechnung; ein Modelllauf startet danach.
- `receipt.extract` stößt das Lesen durch das Modell für einen Beleg im Eingang an (Wiederholung nach Fehlschlag
  oder Beleg, der vor dem Einschalten kam). Er kehrt sofort zurück; `receipt.get` zeigt `extractionState`.
- `receipt.get` zeigt eine Zusammenfassung des Laufs (Methode, Format, Probleme, je Feld Name, Stufe und Gründe),
  nicht den gelesenen Inhalt. Die Zahl je Feld ist ein Regelwert, keine Wahrscheinlichkeit.
- `receipt.get_file` liefert die Originaldatei (Bereich `files:read`).

## Grenzen

- Eine reine XML-Rechnung hat keine lesbare Ansicht; ein eigener Befehl dafür fehlt noch.
- Die Empfängerprüfung kennt keinen Zustand „bestätigt“, wirkt nur im Hinweis der Prüfseite und trifft keinen
  Beleg, der vor dem 2. Dezember 2026 hochgeladen wurde oder zu einer Zeit ohne UID der Firma.
- Keine Vorschläge für Kategorie und Steuercode. Kein erneutes Lesen eines früher abgelegten Belegs; die
  E-Rechnung wird auch im Import aus dem alten System nicht gelesen.
- Die Pfade der CII-Dateien sind gegen Muster und MARIEs eigenen Schreiber geprüft, nicht gegen das Schema;
  ebInterface kennt keine Steuerkategorie in Version 4. MARIE ist kein Validator. Mit einer E-Rechnung eines echten
  Lieferanten ist es nicht ausprobiert.
- Ein PDF, das MARIE aus Speicher- oder Zeitgründen nicht lesen kann, oder eines über 5 MB, gilt als „keine
  E-Rechnung“; die Seite sagt es nicht, nur das Protokoll des Servers.
- Das Modell: nicht über den Server mit einer anderen Maschine oder im Docker-Abbild ausprobiert. Die Hälfte der
  Testbelege hatte keine Textebene (Texterkennung ist nicht eingebaut); Scans und Fotos bekommen deshalb auf jedem
  Feld **Bitte prüfen**. Die Qualität auf echten Belegen ist nur stichprobenartig geprüft.
- Das Auslesen ist eine Einstellung der Installation; eine Wahl je Firma gibt es nicht. Läuft ein Lesevorgang,
  während Sie ungespeicherten Text haben, füllt er das Formular nicht neu.
- Die Warteschlange liegt im Speicher: Nach einem Neustart bleibt ein wartender Beleg im Eingang; stoßen Sie das
  Lesen dann von Hand an.

## Siehe auch

- [belege.md](belege.md), [bank.md](bank.md), [betrieb.md](betrieb.md), [agenten.md](agenten.md)
- [ADR-0029 E-Rechnungen als Belege](../adr/0029-structured-e-invoices-as-receipts.md),
  [Notizen zum E-Rechnungs-Leser](../spikes/0036-e-invoice-reader-notes.md)
- [ADR-0030 Auslesen durch ein lokales Modell](../adr/0030-model-extraction-and-confidence-on-review.md),
  [Notizen zum Auslesen](../spikes/0037-model-extraction-notes.md), [AI.md](../AI.md)
