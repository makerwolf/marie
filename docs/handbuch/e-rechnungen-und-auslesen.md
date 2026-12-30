# E-Rechnungen und Auslesen

Zwei Wege tragen Werte in einen Beleg ein, ohne dass Sie tippen: das Lesen einer strukturierten E-Rechnung und,
wenn der Betreiber es eingeschaltet hat, das Lesen eines Dokuments durch ein Modell, das auf Ihrem eigenen Rechner
oder in Ihrem Netz läuft. In beiden Fällen sind die Werte ein Vorschlag: Der Beleg steht auf **Zu prüfen**, und Sie
vergleichen ihn mit dem Dokument. Nichts wird von selbst bereit oder gebucht.

Welche Angaben zu Empfänger und Ansprechpersonen in der E-Rechnung Ihrer Ausgangsrechnungen stehen, steht unter
[Ansprechperson und Ihre Referenz](rechnungen.md#ansprechperson-und-ihre-referenz).

## Wo Sie es finden

Es gibt keine eigene Seite. Beides erscheint auf der Prüfseite eines Belegs (**Belege**, `g` dann `r`, einen Beleg
öffnen, siehe [belege.md](belege.md)) als Hinweiskasten über den Feldern und, beim Modell, als Marke neben einzelnen
Feldern.

## E-Rechnung als Beleg

Laden Sie die Datei einer E-Rechnung wie jeden Beleg hoch (**Beleg hochladen**, PDF oder XML). MARIE erkennt
beim Speichern, ob die Datei eine strukturierte Rechnung ist oder eine enthält:

| Format | Dateien |
|---|---|
| CII (ZUGFeRD, Factur-X) | XML-Datei, oder PDF mit eingebettetem XML |
| UBL 2.1 | `Invoice` und `CreditNote`, als XML oder in einem PDF |
| ebInterface | Versionen 4.0 bis 6.1; ältere (1.x bis 3.x) werden nicht gelesen |

Was MARIE einträgt, wenn es eine E-Rechnung findet:

- Kopf: Lieferant, UID, Belegnummer, Belegdatum, Leistungszeitraum, Fälligkeit, Währung, die drei Summen, IBAN und
  Zahlungsreferenz.
- Eine Zeile je Zeile der Steuerübersicht der Rechnung, mit Basis und Steuer. **Kategorie und Steuercode werden
  dabei nicht gespeichert.** Auf der Prüfseite schlägt MARIE sie aus früheren Belegen desselben Lieferanten vor. Bei
  einem Ausgabebeleg eines Lieferanten mit ausländischer UID kommt der Steuercode einer Zeile ohne Steuer außerdem
  aus der Steuerkategorie der Datei: bei Reverse Charge (AE) und bei einer innergemeinschaftlichen Lieferung (K).
  Er ist mit **Bitte prüfen** markiert. Andere Kategorien ergeben keinen Steuercode.
- Die Art **Gutschrift** bei Typ 381, einer UBL-`CreditNote` oder einem ebInterface-`CreditMemo` (und bei einer
  Rechnung mit durchwegs negativen Beträgen, die dann positiv eingetragen werden). Bei einer Einnahme heißt die Art
  **Gutschrift statt Rechnung**, auch bei Typ 389 und 261 und bei `SelfBilling` von ebInterface.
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

## Auslesen des PDF-Textes ohne Modell

Ein PDF mit Text liest MARIE auch dann, wenn Sie **keine** Belegerkennung eingerichtet haben
(Einstellung noch nicht gewählt oder **Aus**). Dasselbe gilt für ein Foto, einen Scan und ein PDF ohne Text, **wenn auf
dem Server die Dateien der Texterkennung liegen** (siehe unten, „Scans und Fotos“); fehlen sie, bleiben diese Belege im
Eingang. Das geschieht nach dem Hochladen im Hintergrund auf Ihrem Server:
Nichts verlässt den Server, und es ist kein Modell im Einsatz. Feste Regeln suchen Betrag, Rechnungsdatum,
Rechnungsnummer, UID-Nummer, Währung und die Art des Belegs und tragen sie als Vorschlag ein. Der Beleg wandert aus dem
**Eingang** nach **Zu prüfen**; die Liste der hochgeladenen Dateien sagt dann **Gelesen, jetzt unter „Zu prüfen“**. Findet MARIE nichts Brauchbares (kein Text im PDF, nichts erkannt), bleibt der Beleg
im Eingang, und es wird nichts gespeichert.

- Der Hinweiskasten heißt **Aus dem Text des PDFs gelesen**. Jeder Wert ist ein Vorschlag; prüfen Sie ihn am Dokument.
- Bei einem Foto oder Scan heißt er **Aus dem Foto oder Scan gelesen**: MARIE hat den Text im Bild auf Ihrem Server
  erkannt, und einzelne Zeichen können falsch erkannt sein. Eine **Belegnummer** schlägt MARIE hier nie vor (sie wurde
  zu oft falsch erkannt). Datum, UID-Nummer und ein einzelner Betrag tragen die Marke **MARIE hat diesen Wert aus dem
  Bild gelesen. Einzelne Zeichen können falsch erkannt sein.** und sind nie ruhig gehalten; Beträge, die zusammen
  aufgehen, und eine gültige IBAN sind es. Steht auf dem Bild nur ein einziger Geldbetrag mit zwei Nachkommastellen,
  nimmt MARIE ihn als Bruttobetrag. Ein PDF, das schon Text hat, liest die Texterkennung nie, auch dann nicht, wenn der
  Text nichts Brauchbares hergab.
- Den **Namen des Lieferanten** schlagen die Regeln nie selbst vor. MARIE trägt ihn nur ein, wenn Ihre Kontakte oder
  früheren Belege mit derselben UID-Nummer genau einen Namen haben (Marke **Aus Ihren Kontakten oder Belegen**, ruhig),
  oder wenn der gelesene Name zu genau einem Ihrer Kontakte oder früheren Lieferanten passt (Marke **Bitte prüfen**).
- Kategorie und Steuercode kommen wie sonst aus früheren Belegen desselben Lieferanten (Marke **Wie bisher**), nicht aus dem Text.
- Ein Modell liest mehr als die Regeln (zum Beispiel die Positionen) und kann Kategorien vorschlagen. Der Hinweis
  **Belegerkennung ist nicht eingerichtet** bleibt deshalb bestehen.
- Haben Sie später ein Modell eingerichtet, lesen Sie so einen Beleg mit **Noch einmal lesen lassen** noch einmal mit dem
  Modell. Das ersetzt die Vorschläge.

## Auslesen durch ein lokales Modell

Ist die **Belegerkennung** eingeschaltet (lokal oder bei einem externen Dienst), liest ein Modell Dokumente, die keine strukturierte E-Rechnung sind (PDF,
JPEG, PNG). Das geschieht nach dem Hochladen im Hintergrund; das Hochladen wartet nicht darauf.

### Einrichten: Einstellungen, Belegerkennung

Die Belegerkennung ist eine Einstellung Ihrer Firma, kein Knopf des Betreibers und keine Zeile in einer Datei. Sie
finden sie unter **Einstellungen, Belegerkennung** (`/settings/extraction`). Jede Person, die Belege lesen darf, sieht
dort den Stand; ändern kann ihn nur die Inhaberin oder der Inhaber der Firma (alle anderen lesen einen Satz, dass die
Inhaberin oder der Inhaber das einrichtet). Es gibt drei Stände:

| Stand | Bedeutung |
|---|---|
| **Noch nicht entschieden** | Nichts wurde gewählt. MARIE liest den Text von PDFs ohne Modell, mit der Texterkennung des Servers auch den von Fotos und Scans, und weist die Inhaberin oder den Inhaber darauf hin (siehe unten). |
| **Aus** | Sie haben gewählt, ohne Modell zu arbeiten. MARIE liest wie eben beschrieben und weist nicht mehr darauf hin. |
| **Ein** | Ein Modell liest Belege, entweder ein lokales (Ollama) oder ein externer Dienst (siehe [unten](#auslesen-durch-einen-externen-dienst)). Bei PDFs mit Text liest MARIE den Text zusätzlich selbst und vergleicht beides. Die Seite zeigt Adresse und Modell. |

So richten Sie die Belegerkennung ein:

1. Wählen Sie **Mit einem lokalen Modell (Ollama)**, **Mit einem externen Dienst** (eigener Abschnitt unten) oder **Ohne Belegerkennung arbeiten**.
2. Tragen Sie bei Ollama die Adresse ein (Vorgabe `http://127.0.0.1:11434`, also dieser Rechner) und klicken Sie
   **Verbindung prüfen**. MARIE fragt Ollama dort nach seinen Modellen und schickt dabei kein Dokument.
3. Wählen Sie aus der Liste ein Modell. Angeboten werden nur Modelle, die bei Ollama lokal installiert sind und Bilder
   lesen können; ein Feld zum Eintippen gibt es nicht. Ändern Sie nach der Prüfung die Adresse, verschwindet die
   Liste, und Sie prüfen neu.
4. Klicken Sie **Speichern**. Gespeichert wird nur, was die Prüfung bestanden hat.

Erlaubt sind der eigene Rechner (`127.0.0.1`, `localhost`), Adressen im eigenen Netz (10.x, 172.16 bis 172.31,
192.168.x), der Bereich 100.64.0.0/10 (zum Beispiel Tailscale) oder ein Name, der auf eine solche Adresse zeigt.
Öffentliche Adressen, Adressen mit Benutzername und Passwort und verschlüsseltes HTTPS werden nicht angenommen.

- **Dieser Rechner:** Die Seite sagt, dass die Belege ihn nicht verlassen.
- **Ein anderer Rechner im Netz:** Die Seiten eines Belegs gehen unverschlüsselt dorthin, und Ollama hat keine
  Anmeldung, jedes Gerät in diesem Netz kann es benutzen. Darum verlangt die Seite den Haken **Das ist mein Rechner in
  einem Netz, dem ich vertraue**; ohne ihn wird nicht gespeichert.

Öffnen Sie die Seite bei eingeschalteter Belegerkennung, prüft MARIE die gespeicherte Adresse und zeigt das Ergebnis,
ohne etwas zu ändern. Schlägt eine Prüfung fehl, sagt die Seite, was zu tun ist:

| Meldung der Prüfung | Was Sie tun |
|---|---|
| Adresse nicht erlaubt | Adresse mit `http://` für diesen Rechner oder einen Rechner im eigenen Netz, ohne Benutzername und Passwort |
| Unter der Adresse antwortet nichts | Läuft Ollama dort? Adresse und Port prüfen. Läuft MARIE in Docker, ist `127.0.0.1` der Container selbst: die Adresse des Rechners eintragen, auf dem Ollama läuft. Mit Docker Desktop (Mac, Windows) ist das `http://host.docker.internal:11434`; auf einem Linux-Server die Adresse des Rechners im eigenen Netz, und Ollama muss dort auf dieser Adresse erreichbar sein (`OLLAMA_HOST=0.0.0.0`) |
| Nicht rechtzeitig geantwortet | Prüfen, ob der Rechner an ist und Ollama läuft, dann noch einmal |
| Antwortet nicht wie Ollama | Adresse und Port prüfen |
| Kein Modell, das Bilder lesen kann | Ein solches Modell selbst mit Ollama installieren; MARIE lädt keine Modelle herunter |
| Zu viele Aufrufe anderer Server | Eine Minute warten und noch einmal prüfen |

Nach dem Speichern bei **Ein** bietet die Seite an, die Belege zu lesen, die schon im Eingang liegen
(**N Belege im Eingang lesen lassen**). Gelesen wird erst nach Ihrem Klick, einer nach dem anderen; die Seite sagt,
wie viele vorgemerkt wurden und ob noch weitere warten (dann klicken Sie später noch einmal). Ändern Sie die
Einstellung, werden die noch wartenden Lesevorgänge verworfen; die Belege bleiben im Eingang.

### Auslesen durch einen externen Dienst

Statt eines Modells auf Ihrem eigenen Rechner kann ein Anbieter im Internet die Belege lesen. MARIE kennt heute einen
Anbieter, die Hetzner Inference API von Hetzner Online GmbH; außerdem gibt es **Eine andere Adresse** für jeden Dienst
mit einer OpenAI-kompatiblen Schnittstelle (öffentlich oder in Ihrem eigenen Netz). Der externe Dienst ist nur für die
Inhaberin oder den Inhaber der Firma; wer nur den Stand lesen darf, sieht Anbieter, Modell und Verbrauch, aber keine
Eingabefelder.

**Was Ihren Server verlässt.** Von jedem Beleg, den MARIE lesen lässt, gehen die Bilder der Seiten an den Anbieter. Wenn
MARIE eine Kategorie vorschlägt, gehen außerdem die Namen Ihrer Kategorien, der Betreff jeder Zeile des Belegs und Ihr
eigener Hinweis („Wofür ist dieser Beleg?“) an den Anbieter. Belege nennen Personen: Ob Sie sie an einen Dienstleister
senden, entscheiden Sie als Unternehmerin oder Unternehmer; MARIE gibt keine Rechtsauskunft.

So richten Sie ihn ein. Die Seite zeigt die Schritte in dieser Reihenfolge:

1. Wählen Sie **Mit einem externen Dienst** und dann den Anbieter (**Hetzner Online GmbH**) oder **Eine andere Adresse**.
   Für eine eigene Adresse tragen Sie die Basisadresse ein (zum Beispiel `https://api.example.com/v1`; ein öffentlicher
   Anbieter braucht `https://`).
2. **Ihre Zustimmung.** Die Seite zeigt Anbieter, Adresse, Land der Verarbeitung, die Aussage des Anbieters zur
   Speicherung (englisch, mit dem Tag, an dem MARIE sie gelesen hat) und die Quellen als Links. Das sind Aussagen des
   Anbieters; MARIE prüft sie nicht und gibt keine Gewähr, der Anbieter kann sie ändern. Mit dem Anbieter muss ein
   Vertrag zur Auftragsverarbeitung (Art. 28 DSGVO) abgeschlossen sein: MARIE kann das nicht prüfen, Sie setzen den Haken
   und klicken **Zustimmung geben**. Bei einer eigenen öffentlichen Adresse schreiben Sie Anbieter, Land und die Aussage
   zur Speicherung selbst auf. Die Zustimmung gilt für genau diese Adresse und wird mit Tag und Person gespeichert. Ein
   Agent kann sie nicht geben. Eine Adresse in Ihrem eigenen Netz braucht keine Zustimmung, aber den Haken **Das ist mein
   Rechner in einem Netz, dem ich vertraue**; bei dieser Rechner-Adresse (`127.0.0.1`) verlässt nichts den Rechner.
3. **Zugangsschlüssel (Token).** Legen Sie beim Anbieter ein Token an und tragen Sie es ein. MARIE speichert es
   verschlüsselt und zeigt es nie wieder, auch Ihnen nicht; die Seite sagt nur, seit wann eines gespeichert ist. **Token
   ersetzen** und **Token entfernen** gibt es auch.
4. **Modell und Speichern.** Bei Hetzner wählen Sie aus den Modellen, die MARIE kennt und die Bilder lesen; vorgeschlagen
   ist GLM 5.3 Flash. Wie viel das Modell nachdenkt, legt MARIE fest. Bei einer eigenen Adresse tragen Sie den Namen des
   Modells ein und, wenn der Anbieter es vorgibt, den Denkaufwand. Klicken Sie **Speichern**. Fehlt die Zustimmung für
   eine öffentliche Adresse, sagt die Seite es in einem Satz und speichert nichts.
5. **Prüfen.** **Anbieter prüfen** fragt den Anbieter nach seinen Modellen und lässt das gespeicherte Modell eine
   erfundene Seite lesen; ein Beleg wird dabei nicht gesendet. Drei Schritte werden gezeigt (Liste der Modelle,
   gewähltes Modell, Probeseite lesen), dazu die Modelle, die der Anbieter nennt. Schlägt ein Schritt fehl, steht ein Satz
   dabei, was zu tun ist (kein Token, Token nicht angenommen, Anbieter nicht erreichbar, Modell nicht mehr verfügbar,
   Modell liest keine Bilder, Limit erreicht, zu viele Anfragen).

**Kosten.** Der Anbieter berechnet nach Tokens; MARIE kennt die Preise nicht und zeigt keinen Eurobetrag. Die Seite
zeigt den Verbrauch des Monats in Tokens (Lesen und Zuordnen zusammen). Die einzige harte Grenze für die Kosten ist das
Limit, das Sie beim Anbieter für Ihr Token festlegen: Legen Sie darum ein Token nur für MARIE an und geben Sie ihm ein
niedriges Limit pro Monat. MARIE hat kein eigenes Limit.

**Wenn es nicht geht.** Nimmt der Anbieter das Token nicht an, gibt es das Modell nicht mehr oder ist das Limit
erreicht, pausiert das Lesen durch das Modell: Die Seite zeigt die Ursache und seit wann, und MARIE liest Belege nur mit
den eigenen Regeln (Text von PDFs, Texterkennung für Fotos und Scans), nichts geht verloren. Die Pause endet, wenn Sie
die Einstellung speichern, ein Token eintragen oder die Prüfung besteht. Auf der Seite eines Belegs steht bei einem
gescheiterten Lauf derselbe Grund, mit einem Link zu den Einstellungen.

**Wo ein Beleg gelesen wurde.** Der Hinweiskasten eines Belegs sagt bei einem externen Dienst „Gelesen von
(Modell) bei (Adresse)“. Das ist auch der Nachweis, an wen die Seiten gingen.

**Widerrufen.** **Zustimmung widerrufen** schaltet die Belegerkennung aus, wenn sie auf diesen Anbieter zeigt, und
verwirft wartende Lesevorgänge (die Belege bleiben im Eingang); was schon gelesen ist, bleibt. Das Token bleibt
gespeichert, bis Sie **Token entfernen** klicken. Wollen Sie ganz ohne Modell arbeiten, wählen Sie **Ohne
Belegerkennung arbeiten**.

**Qualität und Tempo.** In MARIEs eigener Messung an Belegen der Inhaberin lasen das lokale Modell und das Hetzner-Modell
ungefähr gleich gut, das externe etwa doppelt so schnell (ADR-0063). Prüfen Sie jeden Wert trotzdem wie bisher am
Dokument.

**Noch nicht gebaut.** Einen Schalter „diesen Beleg nie senden“ je Beleg oder Lieferant gibt es noch nicht: Wollen Sie
einen Beleg nicht senden, antworten Sie auf die Frage vor dem ersten Lesen mit Nein. Ein eigenes Budget von MARIE gibt es
nicht. Der Server braucht ausgehend HTTPS zum gewählten Anbieter ([betrieb.md](betrieb.md)).

### Der Hinweis, solange nichts entschieden ist

Nur die Inhaberin oder der Inhaber sieht, solange der Stand **Noch nicht entschieden** ist, einen Hinweis
(**Belegerkennung ist nicht eingerichtet**):

- über der Belegliste, beim Hochladen;
- auf der Seite eines Belegs im **Eingang**, dort, wo sonst **Das Dokument wurde noch nicht gelesen** steht (nicht bei
  einem Beleg aus einer strukturierten E-Rechnung).

Der Link **Einrichten** führt zur Seite oben; der Knopf **Ohne Erkennung arbeiten** speichert **Aus**, und der Hinweis
verschwindet. Andere Personen sehen ihn nicht.

Hintergründe: [ADR-0056](../adr/0056-extraction-set-up-in-the-web-app.md),
[ADR-0030](../adr/0030-model-extraction-and-confidence-on-review.md) und [AI.md](../AI.md).

### Was die Seite zeigt

Der Hinweiskasten ist klein: Auf den ersten Blick stehen nur die Überschrift, die Zahl der Felder, die Sie prüfen sollten, und der Knopf
zum Lesen. Welche Felder das sind (etwa „Lieferant“, „Summen“, „Kategorie von 2 Zeilen“), woher die Werte kommen, welches Modell gelesen hat, was beim Lesen aufgefallen ist und der Weg zu den Einstellungen stehen unter
**Mehr dazu** (bei Auffälligkeiten mit ihrer Zahl, etwa „Mehr dazu, eine Auffälligkeit“). Ein Klick klappt das auf, ein zweiter wieder zu.

| Lage | Hinweiskasten |
|---|---|
| Ein Modell ist an, der Beleg liegt im **Eingang** und wurde noch nicht gelesen | **Das Dokument wurde noch nicht gelesen**, Knopf **Dokument lesen lassen**. Bei einem lokalen Modell steht „Ein lokales Modell (…)“, bei einem externen Anbieter das Modell mit der Adresse des Anbieters und der Hinweis, dass die Bilder der Seiten dorthin gehen |
| Kein Modell, der Beleg liegt im **Eingang** und wurde nicht gelesen (zum Beispiel, weil die Seiten eines Belegs beim Hochladen nicht alle ankamen), und MARIE kann den Text selbst lesen (PDF; Foto oder Scan mit Texterkennung) | **Das Dokument wurde noch nicht gelesen**, „MARIE kann den Text dieses Dokuments selbst lesen“, Knopf **Dokument lesen lassen** |
| Nichts entschieden, der Beleg liegt im **Eingang** (nur für die Inhaberin oder den Inhaber) | **Das Dokument wurde noch nicht gelesen** mit dem Hinweis auf die Belegerkennung, **Einrichten** und **Ohne Erkennung arbeiten** |
| Die Regeln lesen den Text gerade (kein Modell) | **Das Dokument wird gelesen**, dazu **MARIE liest den Text des Dokuments auf Ihrem Server.** mit der Zeit (ein Moment bei einem PDF mit Text, einige Sekunden bei einem Foto oder Scan, bei viel Betrieb länger); die Liste der hochgeladenen Dateien fragt dabei bis zu zehn Minuten nach, erst oft, dann seltener, und hört auf, wenn Sie die Seite verlassen |
| Das Modell liest gerade | **Das Dokument wird gelesen**; es kann einige Minuten dauern, die Seite aktualisiert sich von selbst |
| Gelesen | **Von einem lokalen Modell gelesen**, mit Modellname, dem Satz „Jeder Wert ist ein Vorschlag“ und der Zahl der Felder, die Sie prüfen sollten (**Bitte prüfen Sie # Felder.** oder **Kein Feld ist besonders gekennzeichnet.**) |
| Aus dem Text des PDFs gelesen (ohne Modell) | **Aus dem Text des PDFs gelesen**, mit dem Satz, dass nichts den Server verlassen hat und kein Modell im Einsatz war, und der Zahl der Felder zum Prüfen |
| Aus einem Foto oder Scan gelesen (ohne Modell) | **Aus dem Foto oder Scan gelesen**, mit dem Satz, dass MARIE den Text im Bild auf Ihrem Server erkannt hat, nichts den Server verlassen hat, kein Modell im Einsatz war und einzelne Zeichen falsch erkannt sein können |
| Fehlgeschlagen | **Das Modell konnte das Dokument nicht lesen**, mit Grund und **Noch einmal versuchen** |
| Der Beleg liegt in der **Prüfung** und wurde schon gelesen, ein Modell ist an | In jedem der Kästen darüber (auch nach einem Fehlschlag) der Knopf **Noch einmal lesen lassen**, siehe unten |
| Der Beleg liegt in der **Prüfung** und wurde nie gelesen (von Hand ausgefüllt oder importiert) | **Das Dokument wurde noch nicht gelesen**, Knopf **Dokument lesen lassen**. Das Fenster davor sagt, dass das Ergebnis die eingetragenen Werte und Zeilen ersetzt |
| Beleg wurde währenddessen geändert | Die Werte wurden nicht übernommen (**Der Beleg wurde geändert, während das Dokument gelesen wurde.**) |
| Scan oder Foto | **Das Dokument ist ein Scan oder Foto. MARIE hat seinen Text zusätzlich selbst gelesen und die Werte damit verglichen.** Siehe unten, „Scans und Fotos“ |
| Scan oder Foto, vom Modell und von den Regeln gelesen | **Das Dokument ist ein Scan oder Foto. MARIE hat seinen Text selbst erkannt, die Werte daraus gelesen und beides verglichen. …** (statt des Satzes über den Text des PDFs, nie beide) |
| Scan oder Foto, dessen Text MARIE nicht lesen konnte | **Das Dokument hat keinen lesbaren Text. Die Werte konnten nicht gegengeprüft werden.** (einmal im Kasten, nicht bei jedem Feld) |

| Das Modell ist gescheitert, der PDF-Text gab aber Werte | **Aus dem Text des PDFs gelesen, das Modell konnte nicht lesen**: Die Werte stammen aus dem Text des PDFs, der Grund steht darunter, bei einem Problem mit dem Modell dazu **Einstellungen der Belegerkennung** und **Noch einmal lesen lassen** |
| Modell und PDF-Text haben beide gelesen | Zusätzlich der Satz, dass MARIE auch den Text selbst gelesen und beides verglichen hat |

Gründe eines Fehlschlags in Worten: das Modell war nicht erreichbar, hat nicht rechtzeitig geantwortet, kann nicht
verwendet werden (nicht lokal installiert, läuft nicht auf diesem Rechner oder kann keine Bilder lesen), hat mit
einem Fehler geantwortet, oder die Antwort war nicht brauchbar; auch **Die gespeicherte Datei konnte nicht gelesen
werden** und **Das Modell hat keinen Wert im Dokument gefunden**. Den Knopf zum Anstoßen sehen nur Personen, die
Belege ändern dürfen, und nur bei Belegen im **Eingang**. Liegt der Fehler beim Modell selbst (nicht erreichbar, nicht
verwendbar), sieht die Inhaberin oder der Inhaber im Kasten den Link **Einstellungen der Belegerkennung**.

### Das Modell und der Text des PDFs zusammen

Bei einem PDF mit Text liest MARIE den Text selbst, auch wenn ein Modell eingerichtet ist, und vergleicht beides Feld für
Feld. Das Modell liest weiterhin, was gekauft wurde (Kategorie, Zeilentexte); die Regeln lesen Beträge, Daten, Nummern
und UID-Nummern genau, wenn das Dokument sie bestätigt.

- Haben beide dasselbe gelesen, ist der Wert bestätigt (**Im Dokument gefunden**).
- Haben beide Verschiedenes gelesen, steht der Wert aus dem Text des PDFs im Feld, und das Feld trägt **Bitte prüfen** mit
  dem Satz „MARIE und das Modell haben hier Verschiedenes gelesen“. Beim Namen des Lieferanten steht dann der Name aus Ihren
  Kontakten oder früheren Belegen (wenn die UID-Nummer zu genau einem Namen führt), bei der Art des Belegs die Angabe des
  Modells. Was das Modell stattdessen las, zeigt die Seite nicht.
- Hat nur MARIE einen Wert gelesen, steht er im Feld; hat ihn nur das Modell gelesen, gilt dessen Wert und dessen Marke.
- Die Beträge (netto, Steuer, brutto und die Steueraufteilung) kommen immer ganz von einem von beiden, nie gemischt.
  Findet MARIE eine Steueraufteilung, die aufgeht, gilt sie, auch wenn das Modell etwas anderes las.
- Scheitert das Modell bei einem neuen Beleg, behält der Beleg die Werte aus dem Text des PDFs und kommt unter **Zu prüfen**;
  der Kasten sagt, dass das Modell nicht lesen konnte, und nennt den Grund. Beim erneuten Lesen scheitert das Modell, ohne
  dass sich am Beleg etwas ändert.

### Scans und Fotos

Ein digitales PDF enthält seinen Text; daran prüft MARIE, ob ein Wert des Modells wirklich im Dokument steht. Ein Scan
oder Foto ist nur ein Bild. Darum liest eine **Texterkennung** das Bild, unabhängig vom Modell (dem Modell wird nie
gesagt, was sie erkannt hat), und MARIE vergleicht die beiden Ergebnisse. Aus dem erkannten Text lesen auch die Regeln
Werte (siehe „Auslesen des PDF-Textes ohne Modell“); ist ein Modell an, wird beides zusammengeführt wie bei einem PDF
mit Text: Wo Regeln und Modell dasselbe lesen, ist der Wert bestätigt, wo sie sich unterscheiden, steht der Wert aus
dem erkannten Text und das Feld ist gekennzeichnet (**MARIE und das Modell haben hier Verschiedenes gelesen.
Eingetragen ist der Wert, den MARIE im Bild erkannt hat.**).

- Haben beide denselben Wert gelesen und steht er bei der passenden Bezeichnung, trägt das Feld **Im Dokument
  gefunden**.
- Das Belegdatum braucht keine Bezeichnung, wenn es das einzige Datum auf dem Bild ist, und der Bruttobetrag keine,
  wenn er der einzige Geldbetrag ist. So ist es auf vielen Kassabons.
- Hat die Texterkennung den Wert nicht gefunden, steht **Bitte prüfen** mit dem Satz „Die Texterkennung hat diesen Wert
  nicht im Bild gefunden. Vergleichen Sie ihn mit dem Dokument.“ Das heißt nicht, dass er falsch ist.

Die Texterkennung läuft auf dem Server von MARIE, nicht bei Ollama, und schickt nichts ins Netz. Sie schlägt selbst
keine Werte vor; das tun die Regeln über ihren Text, und nur sie. Sie wird für jedes Foto und jeden Scan gebraucht, auch ohne Modell, und jedes Hochladen eines Fotos kostet einen eigenen Prozess mit bis zu rund 1 GB Speicher für einige Sekunden. Schief oder quer fotografierte
Belege stellt sie selbst gerade. Gelesen werden die ersten beiden Seiten und die letzte (bei einem Dokument mit mehreren Dateien zählen alle Seiten zusammen, siehe unten „Mehrere Dateien lesen“). Ob sie bereit ist, steht unter
**Einstellungen, Belegerkennung** beim Stand; wie ihre Dateien auf den Server kommen, steht in
[betrieb.md](betrieb.md#texterkennung-für-scans-und-fotos).

Auch zwei übereinstimmende Lesungen können irren, etwa bei einer verschmierten Ziffer. Vergleichen Sie die Beträge mit
dem Bild.

### Einen Beleg noch einmal lesen lassen

Ein Beleg in der **Prüfung** lässt sich ein weiteres Mal lesen: wenn der Auftrag an das Modell besser geworden ist, ein
erster Lauf nur die Hälfte gefunden hat oder Sie ein besseres Modell gewählt haben. Der Knopf **Noch einmal lesen
lassen** steht im Hinweiskasten, wenn

- der Beleg in der **Prüfung** liegt (ein bereit gemeldeter Beleg geht zuerst, wie sonst, zurück in die Prüfung),
- ein Modell eingeschaltet ist und die Datei ein PDF, JPEG oder PNG ist, **oder** kein Modell eingerichtet ist, die Regeln von MARIE die erste
  Datei aber lesen können (ein PDF; ein Foto oder Scan, wenn der Server die Texterkennung hat),
- der Beleg nicht aus einer strukturierten E-Rechnung gelesen wurde und zu keiner Belegserie gehört,
- Sie Belege ändern dürfen.

Der Knopf fragt nach: **Beleg noch einmal lesen lassen?** – „Das Modell liest das Dokument neu. Was es liest, ersetzt
die Werte und die Zeilen dieses Belegs, auch die, die Sie geändert haben. Was es nicht liest, bleibt stehen.“ Ohne Modell steht
dort „MARIE liest das Dokument noch einmal, mit allen seinen Seiten …“; das Lesen geschieht dann durch die Regeln. Kann der Server das
Dokument gar nicht lesen, sagt die Seite: „Dieser Server kann dieses Dokument nicht lesen: Es ist kein Modell eingerichtet, und MARIE
kann den Text nicht selbst erkennen.“ Mit
**Lesen lassen** beginnt der Lauf, mit **Abbrechen** bleibt alles, wie es ist. Hat das Formular ungespeicherte
Eingaben, ist der Knopf gesperrt („Speichern oder verwerfen Sie zuerst Ihre Änderungen.“).

Was der neue Lauf tut: Jeder Kopfwert, den er liest, überschreibt den Wert des Belegs; ein Wert, den er nicht liest,
bleibt stehen. Die Zeilen des Belegs (mit Kategorie, Steuercode, Privatanteil und Anlagewahl) werden durch die Zeilen
des Laufs ersetzt, aber nur, wenn der Lauf mindestens eine Zeile vorschlägt; ohne Zeilen bleiben die vorhandenen. Der
Beleg bleibt in der **Prüfung**. Schlägt der Lauf fehl, ändert sich nichts am Beleg, der Fehlschlag steht im Kasten.
Ändern Sie den Beleg oder ändert sich sein Zustand, während das Modell liest, werden die Werte nicht übernommen. Die
Marken und die Zahl im Kasten gehören immer zum neuesten Lauf; frühere Läufe bleiben gespeichert.

### Mehrere Dateien lesen

Hat ein Beleg mehrere Dateien ([belege.md](belege.md#mehrere-dateien-eines-belegs)), lesen Modell und Regeln alle Dateien mit der Rolle **Seite**
zusammen als ein Dokument; **Anlagen** werden nie gelesen. Wo nur drei Seiten gelesen werden können (das Modell, die Texterkennung),
sind es die ersten beiden und die letzte, auch bei einem einzelnen PDF: Der Gesamtbetrag steht meist am Ende. Dokumente bis zu drei Seiten
werden wie bisher ganz gelesen. Der Text kommt aus der Textschicht jedes PDFs und aus dem erkannten Text der Fotos und Scans; wurde ein Teil erkannt,
gilt das Ganze als erkannter Text (es gelten die vorsichtigeren Regeln für Scans). Wenn Sie eine Seite hinzufügen, wird **nichts von selbst gelesen**:
ein neuer Lauf überschreibt, was Sie eingetragen haben. Stattdessen sagt der Kasten **Seite noch nicht gelesen**, dass der letzte Lauf sie nicht kannte,
und bietet **Noch einmal lesen lassen** an. Ob „erste zwei und letzte“ besser ist als „erste drei“, wurde nicht gemessen.

### Die Marken an den Feldern

Das Modell trägt Kopfangaben und, wenn die Rechnung aufgeht, je eine Zeile je Steuersatz ein. Dazu liest es, **was
gekauft wurde**: je Steuersatz einige Worte aus dem Dokument (zum Beispiel „Diesel“); sie werden die Beschreibung der
Zeile (siehe unten, „Was das Modell inhaltlich vorschlägt“). Hat es keine Steueraufteilung gefunden, aber Netto und Brutto, bildet MARIE **eine** Zeile daraus:
Netto ist die Basis, die Steuer ist Brutto minus Netto. Das geschieht nur, wenn beide Beträge gelesen wurden, dasselbe
Vorzeichen haben und eine gelesene Steuersumme zu dieser Differenz passt (auf einen Cent genau). Steht die Steuer als
ganzer Prozentsatz zur Basis, nennt die Zeile ihn (zum Beispiel **20 %**), sonst bleibt der Text leer. Nur mit dem
Brutto ohne Netto entsteht keine Zeile: Die Steuer müsste erfunden werden. Eine solche Zeile trägt nie die ruhige
Marke, sondern **Bitte prüfen** mit dem Satz „Die Zeile wurde aus den Summen des Dokuments berechnet (Steuer = Brutto
minus Netto), nicht als Zeile darin gefunden.“ Neben einem vorgeschlagenen Feld steht eine Marke mit Wort und Zeichen, nie nur eine Farbe. Eine
Zahl zeigt die Seite nicht.

| Marke | Bedeutung |
|---|---|
| **Im Dokument gefunden** | Der Wert steht im Text des Dokuments und besteht die Prüfungen. Ruhig gehalten. |
| **Bitte prüfen** | Der Wert ist nicht bestätigt; der auffälligste Grund steht hinter dem **i** neben dem Feldnamen, für die Zeilen neben **Beträge**. |
| **Unsicher** | Der Wert ist wenig verlässlich; der Grund steht an derselben Stelle. |

Die Gründe lauten zum Beispiel: Der Betrag ist negativ, die Art ist aber keine Gutschrift; die Summen gehen nicht
auf; die Schreibweise ist nicht gültig (Aufbau oder Prüfziffer); das Fälligkeitsdatum liegt vor dem Belegdatum;
nicht im Text des Dokuments gefunden; im Dokument steht der Wert bei einer anderen oder bei mehreren Bezeichnungen;
das Dokument nennt Steuersätze, aber keine Steuerübersicht; im Dokument steht kein Wort, das die Art bestätigt;
das Wort „Gutschrift“ steht bei einer Einnahme nur im Text, nicht als Titel;
das Vorzeichen wurde aus der Art abgeleitet. Die Marke gehört zum vorgeschlagenen Wert: Sobald Sie das Feld ändern,
verschwindet sie. Schreiben Sie den Vorschlag zurück, kommt sie wieder. Läuft ein Lesevorgang noch, während Sie
schon tippen, überschreibt er Ihre Eingaben nicht.

**Die Summen des Belegs.** Die Summen, die das Lesen im Dokument gefunden hat, stehen im Bereich unter den Zeilen
und werden dort mit den Summen der Zeilen verglichen (siehe [Belege](belege.md)): Passt alles, steht **Stimmt mit dem
Beleg überein**; sonst stehen **Auf dem Beleg** und **Erfasst** nebeneinander. Ohne Zeile nennt der Bereich den Betrag
des Belegs. Druckt ein Beleg Netto und Steuer so gerundet, dass sie um einen Cent über dem bezahlten Brutto liegen,
bleiben Brutto und gedruckte Steuer stehen und das Netto der Zeile gibt um den Rundungscent nach. Netto, Steuer und
Brutto haben gemeinsam eine Marke; sie bleibt, solange der Beleg den vorgeschlagenen Wert noch hält. Eine Summe aus
dem Dokument bleibt auch gespeichert, wenn Sie danach die Zeilen ändern. Bei einer strukturierten E-Rechnung gelten
die Summen der Datei als Summen des Belegs.

**Warum keine Zeilen.** Entsteht keine Zeile (ein Parkschein ohne Umsatzsteuer bekommt eine, siehe unten), sagt der Kasten oben den Grund: **Das Modell hat keine Steueraufteilung
gefunden, und aus den Summen ließ sich keine Zeile bilden** oder **Das Modell hat eine Steueraufteilung gefunden, aber
ihre Rechnung ging nicht auf**. In beiden Fällen erfassen Sie die Zeilen von Hand. Läufe aus der Zeit davor sagen noch
**Die Zeilen wurden nicht übernommen**.

Die Zahl der Felder im Kasten (**Bitte prüfen Sie # Felder.**) ist die Zahl der Marken, die die Seite zeigt; der
Leistungszeitraum zählt einmal, obwohl seine Marke an zwei Feldern steht, und die drei Summen zählen zusammen einmal
(**Summen**). Die Kategorie und der Steuercode jeder
Zeile zählen je Zeile einzeln, solange eine Marke an ihnen steht; die ruhige Marke **Wie bisher** zählt nicht.

### Was das Modell inhaltlich vorschlägt

Hat das Modell gelesen, **was gekauft wurde**, schlägt MARIE für jede Zeile eine **Kategorie** vor, die zum Inhalt
passt: Steht auf dem Beleg „Diesel“, kommt die Zeile mit der Beschreibung „Diesel“, der Kategorie „Kfz-Kosten“ und deren
üblichem Steuercode an. Der Reihe nach:

- **Lesen.** Je Steuersatz und für das ganze Dokument liest das Modell einige Worte aus dem Beleg, höchstens 80 Zeichen.
  Findet es keine, bleibt die Beschreibung der Zeile wie bisher der Steuersatz.
- **Zuordnen.** Ein zweiter, kurzer Aufruf desselben lokalen Modells bekommt nur diese Worte (kein Bild, keinen
  Lieferanten, keine Beträge) und die Kategorien Ihrer Firma für Ausgaben oder Einnahmen, mit ihren Beispielen. Es
  wählt je Zeile eine Kategorie oder keine. Systemkonten und Kategorien ohne Beispieltext werden nicht angeboten.
  MARIE prüft die Antwort noch einmal gegen die Kategorien, die der Beleg wirklich haben darf, bevor sie gespeichert wird.
- **Steuercode.** Er folgt den Regeln des Abschnitts über frühere Belege ([belege.md](belege.md)): zuerst, was frühere
  Zeilen dieses Lieferanten mit dieser Kategorie und diesem Satz hatten, sonst der übliche Code der Kategorie, wenn
  sein Satz zur Zeile passt, sonst keiner. Bei 0 % schlägt MARIE aus dem Satz allein nie einen Code vor; Ausnahmen
  sind der Hinweis auf dem Dokument, der Parkschein ohne Umsatzsteuer und der Anbieter außerhalb der EU (siehe unten).
- **Marken.** Kategorie und Steuercode tragen die Marke **Bitte prüfen**. Hinter dem **i** steht, woher der Vorschlag kommt: **Aus dem
  Inhalt des Belegs vorgeschlagen.** oder, beim üblichen Code der Kategorie, **Aus der Kategorie vorgeschlagen.** Sind frühere Belege
  desselben Lieferanten zur selben Kategorie gekommen, gilt diese Kategorie (sie geht dem Inhalt vor) und es steht die
  ruhige Marke **Wie bisher**. Ändern Sie ein Feld, verschwindet seine Marke.
- **Wenn es nicht klappt.** Antwortet das Modell zu spät oder unbrauchbar, bleibt der Lauf gültig; der Kasten sagt
  „Die Kategorien konnten nicht aus dem Inhalt des Belegs vorgeschlagen werden; die Zeilen haben keine.“ Ein Vorschlag
  steht nur in Feldern, die Sie noch nicht gesetzt haben.

### Parkscheine ohne Umsatzsteuer

Die Gebühr einer Kurzparkzone ist eine Abgabe der Gemeinde; auf dem Parkschein steht deshalb keine Umsatzsteuer. Findet
MARIE im Text eines Ausgabenbelegs ein Wort wie „Parkschein“, „Parkticket“, „Parkgebühr“, „Kurzparkzone“
oder „Handyparken“ (oder die Bitte, das Ticket hinter die Windschutzscheibe zu legen) und
**nirgends einen Hinweis auf eine Steuer** (kein Steuerwort, kein Prozentzeichen, keine UID-Nummer), legt es **eine Zeile
über den ganzen Betrag ohne Steuer** an. Vorgeschlagen werden die Kategorie **Kfz-Kosten** (außer frühere Belege desselben
Lieferanten hatten übereinstimmend eine andere) und der Steuercode **Ohne Vorsteuer (keine oder ausländische Umsatzsteuer)** mit
der Marke **Bitte prüfen** (hinter dem **i**: **Auf dem Beleg steht keine Umsatzsteuer.**). Das geht auch ohne Modell, bei PDFs mit Text ebenso wie bei
Fotos und Scans.

Grenzen: Sehen Sie auf dem Beleg doch eine Umsatzsteuer, hat die Texterkennung sie übersehen; ändern Sie dann Steuercode und
Beträge. Liest das Modell eine Steuer, legt MARIE diese Zeile nicht an. Stehen mehrere mögliche Beträge auf dem Schein, bleibt
der Betrag leer. Liegt das Belegdatum vor dem Zeitraum, dessen Steuercodes MARIE kennt, bleibt der Steuercode leer.

### Anbieter außerhalb der EU ohne Umsatzsteuer

Die Rechnung eines Anbieters aus den USA, der Schweiz, Großbritannien oder einem anderen Land außerhalb der EU zeigt meist
keine Umsatzsteuer. Bei einer Dienstleistung, zum Beispiel einem Software-Abo, schulden Sie die Steuer dann selbst (Reverse
Charge). Steht auf einem Ausgabenbeleg die Adresse eines solchen Anbieters und **nirgends eine Steuer**, legt MARIE **eine
Zeile über den ganzen Betrag ohne Steuer** an und schlägt den Steuercode **Reverse Charge – Auslandsleistung** vor, mit der Marke
**Bitte prüfen** (hinter dem **i**: **Anbieter außerhalb der EU ohne Umsatzsteuer: als Dienstleistung angenommen (Reverse Charge).**). Hatten frühere
Belege dieses Lieferanten für Zeilen ohne Steuer übereinstimmend einen anderen Code, nimmt MARIE diesen. Das geht auch ohne
Modell; die Kategorie kommt wie sonst aus früheren Belegen oder vom Modell.

Grenzen: MARIE nimmt eine Dienstleistung an. Haben Sie **Waren** gekauft (eine Einfuhr), ist der Code falsch. Spricht der Text
von Versand, Zoll, einem Hotel, einer Taxifahrt, einem Flug oder einer Eintrittskarte, schlägt MARIE nichts vor. Ebenso, wenn das
Land fehlt oder der Anbieter eine UID-Nummer eines EU-Landes zeigt. Bei Leistungen zu einem ermäßigten Satz wählen Sie den Code
mit 10 % oder 13 %. Liest das Modell doch eine Steuer, gelten seine Beträge.

### Ein Hinweis auf dem Dokument

Steht im Text eines PDF-Belegs, dass es sich um eine steuerfreie **innergemeinschaftliche Lieferung** handelt (zum
Beispiel „Steuerfrei - Innergemeinschaftliche Lieferung - Artikel 138 Richtlinie 2006/112/EC“, auch englisch,
französisch, italienisch, spanisch oder niederländisch), schlägt MARIE für die Zeilen **ohne Steuer** den Steuercode des
**innergemeinschaftlichen Erwerbs** Ihres Landes vor. Die Rechnung nennt keinen österreichischen Satz; MARIE nimmt
den höchsten (in Österreich 20 %). Haben sich die früheren Belege desselben Lieferanten auf einen Code des Erwerbs
festgelegt (zum Beispiel 10 %), nimmt MARIE diesen. Schließt die Kategorie der Zeile den Vorsteuerabzug aus, nimmt
MARIE den Code ohne Abzug. Das gilt nur für Ausgabenbelege, nicht
für einen Lieferanten mit der UID-Nummer Ihres eigenen Landes, und es braucht keine Kategorie. Der Code trägt die Marke
**Bitte prüfen** (hinter dem **i**: **Auf dem Dokument steht „innergemeinschaftliche Lieferung“: 20 % angenommen. Bücher und
Lebensmittel etwa haben andere Sätze.**); sie bleibt auch, wenn Sie eine Kategorie
wählen, und verschwindet, wenn Sie den Code ändern. Die Beträge der Zeile bleiben, wie sie gelesen wurden.
Grenzen: der Hinweis wird auch im erkannten Text eines Fotos oder Scans gefunden und trägt dann die Marke „bitte prüfen“, die Regeln lesen ihn auch ohne Modell; steht zugleich ein Hinweis auf
„Steuerschuldnerschaft des Leistungsempfängers“ (Reverse Charge) oder ein Dreiecksgeschäft auf dem Dokument, ist der
Fall nicht eindeutig und MARIE schlägt nichts vor; bei Waren zu einem ermäßigten Satz ist der Code mit 20 % falsch, bis
Sie ihn ändern (außer die früheren Belege des Lieferanten haben den ermäßigten Code); eine strukturierte E-Rechnung bekommt keinen solchen Vorschlag.

### Ein Hinweis von Ihnen

Sie können der Belegerkennung in einem Satz sagen, was für ein Beleg das ist, zum Beispiel „Tankrechnung Firmenauto“
oder „Hosting für die Website“ (höchstens 200 Zeichen, freiwillig). Der Hinweis hilft nur beim **Zuordnen**: Der zweite
Aufruf bekommt ihn als Angabe von Ihnen zu diesem Beleg, deutlich als Text und nicht als Anweisung abgesetzt; das Lesen
des Bildes kennt ihn nicht. Hat das Modell zu einem Steuersatz keine Worte gelesen, dient der Hinweis als Text dieser
Zeile, sodass die Zuordnung trotzdem läuft. Er wird nicht gebucht.

Hat der gelesene Beleg **genau eine Zeile**, trägt MARIE den Hinweis auch als **Beschreibung** dieser Zeile ein (gekürzt auf
300 Zeichen); bei mehreren Zeilen ändert der Hinweis die Beschreibungen nicht. Ohne Hinweis übernimmt MARIE die
Beschreibungen von einem früheren Beleg desselben Lieferanten, wenn er dieselbe Zahl von Zeilen mit denselben Netto- und
Steuerbeträgen hatte, etwa bei einer Leasingrate, die jeden Monat gleich kommt. Eine frühere Beschreibung, die nur „20 %“
oder „–“ lautet, zählt dabei nicht. Eine Markierung auf der Seite, woher die Beschreibung stammt, gibt es nicht; Sie können
sie im Feld **Beschreibung** der Zeile jederzeit ändern. Bereits gelesene Belege behalten ihren Text, bis Sie sie noch
einmal lesen lassen.

- Beim Hochladen auf der Seite **Belege** fragt MARIE **nach dem Hochladen und bevor das Modell liest**: Unter **Hochladen** steht bei
  der Datei **Wofür ist dieser Beleg?** mit dem Knopf **Beleg lesen lassen** (auch mit der Eingabetaste). Das Modell
  startet erst damit, auch ohne Text, oder mit einem Klick auf einen Hinweis neben **Gleich lesen als:**. Bei mehreren Dateien hat jede ihre eigene Frage; **Alle … Belege lesen lassen**
  startet alle mit dem, was jeweils eingetragen ist. Verlassen Sie die Seite ohne Antwort, bleibt der Beleg ungelesen im
  **Eingang**: Öffnen Sie ihn und wählen Sie **Dokument lesen lassen**, dann kommt dieselbe Frage. Die Frage kommt nur,
  wenn die Belegerkennung eingeschaltet ist und ein Modell die Datei lesen würde (PDF, JPEG, PNG; keine E-Rechnung).
- Auf der Seite eines Belegs heißt das Feld **Hinweis für die Belegerkennung**. Ihn zu ändern liest den Beleg nicht
  neu; wirksam wird er beim nächsten Lauf. Sie speichern ihn wie die anderen Felder der Seite.
- Im Dialog **Beleg noch einmal lesen lassen?** steht das Feld mit dem gespeicherten Hinweis; **Lesen lassen** speichert
  einen geänderten (oder geleerten) Hinweis und startet dann den Lauf.
- Für einen Beleg aus einer strukturierten E-Rechnung und für einen Beleg einer Belegserie, die kein Modell liest, gibt
  es das Feld nicht.

Der Hinweis geht nur an das lokale Modell Ihrer Firma; er steht nicht im Protokoll des Servers und im Prüfprotokoll nur
als „war vorhanden“.

Die Beschreibung („was gekauft wurde“) steht nirgends im Protokoll des Servers und nicht im Prüfprotokoll; sie gehört
nur zur Zeile des Belegs.

Die Schwellen sind Konstanten und nicht kalibriert: Sie steuern nur den Wortlaut der Marken. Eine Marke ist eine
Prüfhilfe, keine Wahrscheinlichkeit.

## Für Agenten

Befehle (Details in [befehle/receipt.md](befehle/receipt.md)):

- Ein Agent schickt die Datei besser an eine Upload-Adresse (`receipt.request_upload`, [agenten.md](agenten.md#belege-hochladen-lassen)); abgelegt und gelesen wird sie wie mit `receipt.capture`.
- `receipt.capture` legt die Datei ab und liest dabei eine strukturierte E-Rechnung; ein Modelllauf startet danach.
- `receipt.extract` stößt das Lesen für einen Beleg im Eingang an (durch das Modell, ohne Modell durch die Regeln, mit allen Seiten) (Wiederholung nach Fehlschlag
  oder Beleg, der vor dem Einschalten kam). Er kehrt sofort zurück; `receipt.get` zeigt `extractionState`.
  Ein Beleg in der **Prüfung** wird nur mit `replace: true` gelesen (sonst `replace_required`): der neue Lauf
  überschreibt die Kopfwerte, die er liest, und ersetzt die Zeilen, wenn er welche vorschlägt (Näheres oben im Abschnitt
  „Einen Beleg noch einmal lesen lassen“). Nicht für bereite, gebuchte, abgelehnte oder importierte Belege
  (`wrong_status`), nicht für Belege aus einer E-Rechnung (`structured_run`) oder einer Serie (`series_receipt`).
  Hat sich der Beleg währenddessen geändert, bleibt der Lauf gespeichert und wird nicht übernommen (`not_applied`).
- `receipt.capture` und `receipt.update` nehmen `extractionHint` (Hinweis für die Belegerkennung, höchstens 200 Zeichen,
  leer oder `null` löscht ihn); `receipt.extract` nimmt ihn ebenfalls und speichert ihn vor dem Lauf. Allein den Hinweis
  mit `receipt.update` zu ändern lässt den Status des Belegs unverändert. `receipt.update` verweigert ihn für Belege aus
  einer E-Rechnung (`structured_run`) und einer Serie (`series_receipt`); `receipt.capture` lässt ihn bei einer
  E-Rechnung weg.
- `receipt.get` zeigt eine Zusammenfassung des Laufs (Methode, Format, Probleme, je Feld Name, Stufe und Gründe),
  nicht den gelesenen Inhalt. Die Zahl je Feld ist ein Regelwert, keine Wahrscheinlichkeit.
- `receipt.request_download` gibt einem Agenten eine Adresse für die Originaldateien ([agenten.md](agenten.md#originaldateien-abrufen-lassen)), `receipt.get_file` liefert eine Datei als Base64 (beide Bereich `files:read`).

## Grenzen

- Eine reine XML-Rechnung hat keine lesbare Ansicht; ein eigener Befehl dafür fehlt noch.
- Die Empfängerprüfung kennt keinen Zustand „bestätigt“, wirkt nur im Hinweis der Prüfseite und trifft keinen
  Beleg, der vor dem 2. Dezember 2026 hochgeladen wurde oder zu einer Zeit ohne UID der Firma.
- Die inhaltlichen Vorschläge gibt es für Belege, die das Modell liest; eine strukturierte E-Rechnung bekommt keine, und
  eine eigene Zeile je Artikel (statt je Steuersatz) und Fahrzeuge gehören nicht dazu. Die Zeile aus den Summen hat keinen Text, wenn die Steuer kein ganzer
  Prozentsatz der Basis ist; mit nur dem Brutto entsteht keine Zeile. Speichern Sie Zeilen mit anderen Summen, bleiben die gelesenen
  Summen gespeichert, und der Bereich unter den Zeilen zeigt die Abweichung. Ein früher abgelegter Beleg wird nur auf Wunsch noch einmal gelesen (siehe oben); die
  E-Rechnung wird auch im Import aus dem alten System nicht gelesen.
- Die Pfade der CII-Dateien sind gegen Muster und MARIEs eigenen Schreiber geprüft, nicht gegen das Schema;
  ebInterface kennt keine Steuerkategorie in Version 4. MARIE ist kein Validator. Mit einer E-Rechnung eines echten
  Lieferanten ist es nicht ausprobiert.
- Ein PDF, das MARIE aus Speicher- oder Zeitgründen nicht lesen kann, oder eines über 5 MB, gilt als „keine
  E-Rechnung“; die Seite sagt es nicht, nur das Protokoll des Servers.
- Der externe Dienst: gegen keinen echten Anbieter über den Server ausprobiert außer in MARIEs eigener Messung; die Aussagen des Anbieters zur Speicherung hat niemand mit juristischer Ausbildung gelesen.
- Das Modell: nicht über den Server mit einer anderen Maschine oder im Docker-Abbild ausprobiert. Die Qualität auf
  echten Belegen ist nur stichprobenartig geprüft.
- Die Texterkennung für Scans und Fotos kann sich irren wie das Modell: Haben beide eine undeutliche Ziffer gleich
  falsch gelesen, steht trotzdem **Im Dokument gefunden**. Zerknittertes oder verblasstes Papier, Stempel und
  Handschrift wurden nicht eigens geprüft. Ein PDF, das neben gescannten Seiten auch echten Text enthält,
  gilt als Dokument mit Text; die gescannten Seiten werden dann nicht gelesen. Ein Foto oder Scan, das vor dieser
  Änderung hochgeladen wurde, bleibt ungelesen im Eingang, bis es noch einmal hochgeladen wird. Die Regeln für Texte
  aus Bildern lesen eine Belegnummer nie; das Datum fanden sie in einer Messung bei zwei von drei Belegen, und dann war es
  fast immer richtig. Einen Bruttobetrag fanden sie bei rund sechs von zehn Belegen. Auch Beträge, die zusammen aufgehen
  und darum keine Marke „bitte prüfen“ tragen, waren bei etwa einem von zehn Belegen falsch: Vergleichen Sie den Betrag
  bei einem Foto oder Scan immer mit dem Bild.
- Mehrere Dateien: Gelesen werden die Seiten (nicht die Anlagen), bei mehr als drei Seiten die ersten beiden und die letzte. Mehrere Fotos eines Belegs laden Sie in einem Hochladen als einen Beleg hoch
  ([Mehrere Seiten beim Hochladen](belege.md#mehrere-seiten-beim-hochladen)); gelesen wird dann einmal, nachdem alle Seiten da sind.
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
