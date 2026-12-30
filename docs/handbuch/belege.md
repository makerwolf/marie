# Belege

Hier landen die Eingangsbelege: Rechnungen von Lieferanten, Kassabons, Gutschriften. Auch Dokumente über Geld, das
Sie erhalten haben (Einnahmebelege, Abschnitt unten), liegen hier. Sie laden die Datei hoch,
prüfen oder tragen die Angaben ein, markieren den Beleg als bereit und buchen ihn. Die Originaldatei bleibt
unverändert gespeichert; gebucht wird erst nach einer Vorschau.

## Wo Sie es finden

- Navigation: **Belege** (Gruppe der täglichen Arbeit).
- Pfad: `/receipts`, ein einzelner Beleg unter `/receipts/<Nummer>`.
- Tastenkürzel: `g` und dann `r` (Hilfe mit `?`, Befehlspalette mit Strg/⌘ K).
- Wer Belege nur ansehen darf, sieht keinen Knopf zum Hochladen. Auf der Prüfseite steht dann der Hinweis
  **Sie dürfen Belege ansehen, aber nicht ändern.** Wer keine Dokumente ansehen darf, sieht die Felder, aber nicht
  das Dokument (**Ihre Rolle darf Dokumente nicht ansehen. Die Felder sehen Sie trotzdem.**).

## Stände eines Belegs

Die Seite zeigt Reiter nach Stand (**Eingang**, **Zu prüfen**, **Bereit**, **Entwurf**, **Gebucht**, **Übernommen**,
**Abgelehnt**) und am Ende **Alle**, mit Belegen jedes Stands; dort steht der Stand in jeder Zeile. Der neueste Beleg
steht oben. Mit den Pfeiltasten wechseln Sie zwischen den Reitern, `Pos1` und `Ende` springen zum ersten und letzten.

| Stand | Bedeutung |
|---|---|
| **Eingang** | Datei ist da, es ist noch nichts eingetragen (oder nur, was MARIE aus einer E-Rechnung las). |
| **Zu prüfen** | Es ist schon etwas eingetragen; jemand muss es ansehen. |
| **Bereit zum Buchen** | Der Beleg ist als bereit markiert und noch zu buchen. Reiter **Bereit**. |
| **Entwurf** | Die Buchung ist vorbereitet, aber noch nicht festgeschrieben; sie zählt erst danach. Der Beleg ist gesperrt und im Grunde noch bereit zum Buchen. Reiter **Entwurf**, gleich wer den Entwurf angelegt hat; Entwürfe eines Agenten finden Sie auch unter **Freigaben**. |
| **Gebucht** | Die Buchung steht im Journal. Der Beleg ist gesperrt. |
| **Abgelehnt** | Mit Begründung aus dem Weg geräumt; lässt sich wieder öffnen. |
| **Übernommen** | Aus dem alten System als bereits gebucht übernommen (Abschnitt unten). Reiter **Übernommen**. |
| **Doppelt** | Kommt in der Statusanzeige vor; MARIE setzt ihn heute von sich aus nicht. Gleiche Dateien erkennt MARIE beim Hochladen, dasselbe Dokument in einer anderen Datei beim Prüfen (siehe [Doppelte Belege](#doppelte-belege)). |

Jede Zeile der Liste zeigt die Art der Datei (PDF, PNG, JPEG, XML), den Lieferanten (ohne Lieferant den
Dateinamen), die Belegnummer, das Datum und den Bruttobetrag. Was noch fehlt, steht als Merkzettel daneben:
**Lieferant fehlt**, **Datum fehlt**, **Betrag fehlt**. Bei einem abgelehnten Beleg steht an dieser Stelle die
**Begründung** der Ablehnung, höchstens zwei Zeilen; den ganzen Text zeigt der Beleg selbst. Ein Beleg einer wiederkehrenden Serie trägt die Marke
**Wiederkehrend**, ein Einnahmebeleg die Marke **Einnahme** (Ausgaben tragen keine Marke; bei einem Einnahmebeleg
steht statt **Lieferant fehlt** **Aussteller fehlt**). Die Liste ist zunächst nach dem Belegdatum geordnet, die neuesten oben; Belege ohne Belegdatum stehen zuerst, denn sie sind unfertige Arbeit (andere Ordnungen: siehe „Die Liste sortieren“). Hinter **Filter** wählt **Anzeigen** zwischen **Alle**,
**Ausgaben** und **Einnahmen**. Unter der Liste steht die Zahl der angezeigten Belege. Die Liste lädt je 25 Belege; wenn Sie ans Ende blättern, kommen die nächsten von selbst dazu (**Weitere laden** holt sie auch; so ist es in allen langen Listen).
Mit den Pfeiltasten (auf, ab, `Pos1`, `Ende`) bewegen Sie sich zwischen den Zeilen, `Enter` öffnet den Beleg.

### Belege suchen

Das Suchfeld über der Liste sucht im Lieferanten, in der Belegnummer und in den Beschreibungen der Positionen,
ohne Rücksicht auf Groß- und Kleinschreibung und Akzente. Bei mehreren Wörtern muss jedes vorkommen. Ein Wort, das
wie ein Betrag aussieht (`49,90`, `1.234,56`, `120`), findet auch Belege mit diesem Bruttobetrag, ohne Vorzeichen.
Im Text eines PDFs oder im Dateinamen sucht es nicht. Die Suche gilt im offenen Reiter, zusammen mit den Filtern,
steht in der Adresse (`q`) und bleibt beim Wechsel der Reiter erhalten. Findet sie in einem Reiter nichts, führt
**In allen Belegen suchen** mit derselben Suche und denselben Filtern zum Reiter **Alle**.

### Die Liste sortieren

Über den Zeilen steht für jede Spalte eine Schaltfläche: **Name**, **Nummer**, das Datum (es heißt wie das Datum, nach dem die
Liste filtert: **Belegdatum**, **Zahlungsdatum** oder **Leistungsdatum**) und **Betrag**. Auf einem schmalen Bildschirm stehen sie
in einer Zeile nach „Sortieren nach“. Ein Klick sortiert nach dieser Spalte: **Name** und **Nummer** aufsteigend (A bis Z),
**Datum** und **Betrag** absteigend (neueste und größte zuerst). Ein zweiter Klick auf die gewählte Schaltfläche kehrt die
Richtung um; ein Pfeil zeigt, wonach und wie herum sortiert ist (ein Screenreader liest „aufsteigend“ oder „absteigend“ dazu).
Namen werden ohne Rücksicht auf Groß- und Kleinschreibung und auf Akzente verglichen, Beträge mit Vorzeichen und in der Währung
des Belegs ohne Umrechnung (haben die gezeigten Belege verschiedene Währungen, sagt die Seite es). Belege, denen der Name, die
Nummer oder der Betrag fehlt, stehen in jeder Richtung am Ende. Die Wahl steht in der Adresse (`sort` und `order`, ohne sie gilt
das Belegdatum, neueste oben) und bleibt beim Wechsel der Reiter und beim Filtern erhalten.

### Nach Zeitraum und Betrag filtern

Über der Liste steht eine Zeile (ADR-0053, ADR-0055): links das Suchfeld mit der Lupe, dann der **Zeitraum** (dieser und letzter Monat, dieses und letztes Quartal, dieses und letztes
Jahr, ein bestimmter Monat oder ein Quartal, **Alle Zeiträume** oder **Benutzerdefiniert** mit **von** und **bis**: tippen Sie das Datum oder öffnen Sie mit dem Symbol im Feld einen Kalender) und die Schaltfläche **Filter**, auf der die Zahl der gesetzten Filter steht („Filter · 2“). Sie öffnet ein Feld mit
allem Weiteren: dem Datum, nach dem der Zeitraum zählt, der Richtung, dem **Betrag** (**Betrag von** und **Betrag bis**, ohne Vorzeichen, in Euro und Cent; für einen genauen Betrag tragen Sie ihn in beide Felder ein)
und den Filtern der Seite selbst (hier **Mit offener Rückfrage**). Eine Eingabe gilt, sobald Sie das Feld verlassen; das Feld schließt mit **Fertig**, mit `Esc` (der Fokus geht zurück auf die Schaltfläche)
oder mit einem Klick daneben. Jeder gesetzte Filter erscheint darunter als Kennzeichen mit ×, auch die Filter der Seite; **Alle Filter entfernen** nimmt sie zusammen weg. Die Filter stehen in der Adresse der Seite,
bleiben beim Wechsel der Reiter und beim Suchen und gelten zusammen mit ihnen. Ein Betrag in anderer Währung wird in dieser Währung verglichen, ohne Umrechnung
(die Seite sagt es). Bleibt die Liste durch die Filter leer, steht das da, mit der Möglichkeit, die Filter zu entfernen.

Der Zeitraum zählt nach dem **Belegdatum**. Bietet das Steuerprofil für den gewählten Zeitraum ein zweites Datum an, wählen Sie es neben dem
Zeitraum: das **Zahlungsdatum** bei Ist-Besteuerung (der Beleg erscheint, wenn seine Buchung im Zeitraum liegt) oder das **Leistungsdatum** bei
Soll-Besteuerung. So sehen Sie, was in die Umsatzsteuervoranmeldung dieses Zeitraums gehört. Die Zeile zeigt unter dem Leistungsdatum dieses Datum; das
Zahlungsdatum steht nicht in der Zeile, es gehört zur Buchung.

Belege, die der Zeitraum oder der Betrag ausschließt, weil ihnen das Datum oder der Betrag fehlt, zählt die Seite: „3 Belege ohne Belegdatum,
anzeigen“ und „2 Belege ohne Betrag, anzeigen“. **anzeigen** zeigt genau diese Belege (ein Kennzeichen nimmt es wieder zurück). Unter dem
Zahlungsdatum heißt es „4 Belege noch nicht bezahlt erfasst“: Belege, die noch nicht gebucht sind. Die Wahl **Ausgaben** oder **Einnahmen** steht jetzt als `dir` in der Adresse (ältere
Adressen mit `direction` gelten weiter).

Ist ein Reiter leer, erklärt die Seite, was dort stehen würde. Unter den Reitern führt **Wiederkehrende Belege**
zu den Serien ([wiederkehrende-belege.md](wiederkehrende-belege.md)).

## Belege hochladen

Am Beginn steht die Datei, danach die Frage, ob sie eine **Ausgabe** oder eine **Einnahme** ist, und erst dann, wofür der
Beleg ist. Solange Sie nichts hochladen, fragt die Seite nichts davon.

1. Ziehen Sie Dateien auf die Seite. Dann füllen zwei Flächen das Fenster: **Als Ausgabe ablegen** (groß, links, auf einem
   schmalen Bildschirm oben) und **Als Einnahme ablegen** (kleiner, rechts beziehungsweise unten). Die Fläche unter dem Zeiger
   ist hervorgehoben, und wohin Sie ablegen, dafür gilt es. Was eine Einnahme ist, steht unter
   [Einnahmebelege](#einnahmebelege). Ohne Ziehen (auch auf dem Telefon) wählen Sie die Dateien mit **Beleg hochladen**
   (Ausgabe) oder **Einnahme hochladen**. Mit der App für den Mac geht es auch aus anderen Programmen, etwa aus Mail
   ([Belege teilen](app-fuer-mac.md#belege-teilen)), und [mit dem iPhone als Scanner](app-fuer-mac.md#mit-dem-iphone-scannen).
   Unterwegs scannen Sie mit der [App für das iPhone](app-fuer-iphone.md).
2. Erlaubt sind PDF, PNG, JPEG und XML. MARIE erkennt den Typ am Inhalt, nicht am Namen. Die größte Datei ist
   standardmäßig 20 MB (Einstellung des Betreibers, `MARIE_MAX_FILE_MB`, siehe [betrieb.md](betrieb.md)).
3. Wählen oder legen Sie **zwei bis zwanzig** Dateien ab (alle PDF, JPEG oder PNG), fragt MARIE zuerst, ob sie **ein Beleg**
   mit mehreren Seiten sind oder jede Datei einen eigenen Beleg bekommt ([unten](#mehrere-seiten-beim-hochladen)).
   Sonst, und bei einer Datei, geht es sofort los: Mehrere Dateien gehen nacheinander hoch. Der Kasten **Hochladen** zeigt je Datei den Fortschritt und das
   Ergebnis:
   - **Neu im Eingang**, mit dem Link **Beleg öffnen** (eine Einnahme trägt die Marke **Einnahme**);
   - **Schon vorhanden**, mit dem Link **Vorhandenen Beleg öffnen**: dieselben Bytes wurden schon einmal gespeichert,
     es entsteht kein zweiter Beleg;
   - **Abgelehnt** mit dem Grund, den der Server nennt.
   Ist die Belegerkennung eingeschaltet und würde ein Modell die Datei lesen, steht bei der Datei die Frage **Wofür
   ist dieser Beleg?** Das Modell liest erst nach **Beleg lesen lassen**
   ([e-rechnungen-und-auslesen.md](e-rechnungen-und-auslesen.md)).
   Das Feld für den Hinweis (ebenso bei „Noch einmal lesen lassen“) schlägt Hinweise vor, die Sie schon bei anderen
   Belegen verwendet haben. Die vier häufigsten stehen als Knöpfe unter dem Feld: Ein Klick trägt den Hinweis ein, ein
   zweiter nimmt ihn zurück. Bei der Frage nach dem Hochladen steht davor **Gleich lesen als:**, dort startet ein Klick das
   Lesen sofort mit diesem Hinweis. Die Liste mit allen Hinweisen öffnet sich, sobald Sie etwas schreiben (oder mit der Pfeiltaste
   nach unten), und engt sich dabei ein; Pfeiltasten und Enter oder ein Klick übernehmen einen Vorschlag, Escape schließt
   die Liste. Sie können weiter frei schreiben.
   Ist kein Vorschlag markiert, bestätigt Enter wie der Knopf daneben, im Fenster „Noch einmal lesen lassen“ also „Lesen lassen“.
4. **Fertige entfernen** räumt den Kasten auf (offene Fragen bleiben stehen), das × bei einer Zeile nimmt nur diese Datei heraus.

Ist die Datei eine strukturierte E-Rechnung oder liest ein lokales Modell sie, trägt MARIE Werte als Vorschlag ein
und setzt den Beleg auf **Zu prüfen**. Das steht in
[e-rechnungen-und-auslesen.md](e-rechnungen-und-auslesen.md). Ohne beides bleibt der Beleg im **Eingang**, und Sie
tippen die Angaben selbst ein. Weitere Wege in den Eingang sind angebundene Agenten ([agenten.md](agenten.md)).

### Mehrere Seiten beim Hochladen

Wählen oder legen Sie 2 bis 20 Dateien auf einmal ab (PDF, JPEG, PNG), öffnet sich vor dem Hochladen ein Fenster
**3 Dateien: ein Beleg oder mehrere?** (die Zahl folgt der Auswahl). Es zeigt die Dateien in ihrer Reihenfolge als **Seite 1**,
**Seite 2** …, bei Fotos mit einer kleinen Vorschau. Gesendet wird noch nichts, und keine der beiden Antworten ist
vorgewählt: Der Fokus steht zu Beginn auf der Überschrift.

- Mit **Nach oben** und **Nach unten** ordnen Sie die Seiten (der Fokus bleibt bei der verschobenen Datei),
  **Entfernen** nimmt eine Datei heraus, **Weitere Seite** fügt Dateien hinzu (PDF, JPEG, PNG; höchstens 20 insgesamt, bei 20
  sagt das Fenster es). Gleiche Dateinamen, wie ein Telefon sie vergibt („image.jpg“), sind kein Problem.
- **Ein Beleg mit 3 Seiten** lädt die erste Seite hoch und fügt die anderen als Seiten hinzu. Gelesen wird erst, wenn alle da sind,
  und dann einmal mit allen Seiten, wie unter [Mehrere Dateien eines Belegs](#mehrere-dateien-eines-belegs) beschrieben. **3 einzelne Belege** lädt jede
  Datei als eigenen Beleg hoch, wie ohne das Fenster. **Abbrechen** sendet nichts. Ein Klick
  neben das Fenster schließt es nicht, damit eben gemachte Fotos nicht verloren gehen.
- Ausgabe oder Einnahme gilt für die ganze Auswahl, so wie Sie die Dateien abgelegt oder gewählt haben. Ein Ablegen, solange das Fenster offen ist, bewirkt nichts.
- Auf einem Gerät, das mit dem Finger bedient wird (Telefon, Tablet), fragt das Fenster schon bei **einem** Foto: **Gehört noch
  eine Seite dazu?** Die Kamera liefert ein Foto nach dem anderen; **Weitere Seite** öffnet sie noch einmal. Mit **Fertig**
  geht ein einzelnes Foto hoch wie sonst.

Der Kasten **Hochladen** zeigt einen solchen Beleg als eine Zeile mit der Marke **Beleg mit 3 Seiten** und dem Namen der
ersten Datei. Was dabei schiefgehen kann, steht in der Zeile:

- Wird die **erste Seite** abgelehnt, geht nichts weiter hoch. Gehört sie schon zu einem Beleg, den es gibt (**Schon vorhanden**), werden die anderen Seiten
  nicht hochgeladen, und die Zeile sagt es mit dem Link zu diesem Beleg: Es kann ein gebuchter oder ein anderer Beleg sein.
- Misslingt eine **andere Seite**, geht der Rest weiter und wird gelesen. Die Zeile nennt die Seite mit dem Grund (zum Beispiel: gehört
  schon zu einem anderen Beleg) und sagt, dass Sie sie auf der Seite des Belegs mit **Datei hinzufügen** nachreichen können.
- Ist die erste Datei eine E-Rechnung, übernimmt MARIE ihre Werte; die anderen Dateien liegen als Anlagen beim Beleg und werden
  nicht gelesen. Die Zeile sagt es.
- Kann auf diesem Server nichts ein Foto lesen (kein Modell, keine Texterkennung), bleibt der Beleg im **Eingang**; das ist kein Fehler.
- Schließen Sie die Seite mitten im Hochladen, kann ein Beleg mit einem Teil der Seiten und ungelesen im **Eingang** liegen. Seine Seite
  bietet dann **Dokument lesen lassen** an, auch ohne Modell, wenn MARIE den Text selbst lesen kann.

## Doppelte Belege

MARIE schützt auf zwei Wegen davor, dasselbe Dokument zweimal zu verbuchen:

- **Dieselbe Datei beim Hochladen.** Sind die Bytes schon einmal gespeichert, entsteht kein zweiter Beleg; der Kasten
  **Hochladen** zeigt **Schon vorhanden** mit dem Link zum vorhandenen Beleg (siehe oben).
- **Dasselbe Dokument in einer anderen Datei.** Ein Scan, ein Foto oder eine neu heruntergeladene PDF hat andere Bytes. Das
  erkennt MARIE erst, wenn die Angaben des Belegs gelesen oder eingetippt sind, und nur an diesen Angaben, nicht am Bild.
  Dann steht oben auf der Prüfseite der Hinweis **Diesen Beleg gibt es vielleicht schon**. Er nennt jeden anderen Beleg
  mit Lieferant, Nummer, Datum, Betrag und Stand als Link und den Grund:
  - **Gleicher Lieferant und gleiche Belegnummer** (starker Hinweis);
  - **Gleiches Datum und gleicher Betrag** (schwächerer Hinweis; Datum, Brutto und Währung stimmen überein, der Lieferant
    ist nicht ein anderer und die Nummern widersprechen sich nicht).

  Verglichen werden nur Belege derselben Richtung (Ausgabe oder Einnahme); abgelehnte Belege zählen nicht. Dazu kommt die
  Prüfung **Mögliches Duplikat** als Warnung; sie hält **Als bereit markieren** nie auf.

Ist es dasselbe Dokument, öffnen Sie den anderen Beleg zum Vergleich und legen den neuen mit **Ablehnen** beiseite
(Begründung zum Beispiel „Doppelt“). Ist es ein anderes Dokument (etwa zwei gleich teure Quittungen vom selben Tag),
bearbeiten Sie den Beleg wie gewohnt. Der Stand **Doppelt** wird dabei nicht gesetzt.

## Beleg prüfen

Ein Klick auf eine Zeile öffnet die Prüfseite. Links steht das Dokument, rechts stehen die Felder. Auf einem
schmalen Bildschirm sind das zwei Reiter, **Dokument** und **Felder** (zwischen ihnen mit den Pfeiltasten links
und rechts). Oben stehen der Weg zurück (**Belege**), der Lieferant, der Stand und der Dateiname. **Nächster
Beleg** (Taste `n`) geht zum ältesten Beleg, der noch Eingaben braucht (erst **Zu prüfen**, dann **Eingang**); der
Knopf fehlt, wenn es keinen gibt, und ist gesperrt, solange Sie ungespeicherte Änderungen haben.

### Das Dokument

Das Dokument wird in der Seite gezeichnet; jeder Abruf steht im Zugriffsprotokoll, nichts bleibt im Browser
zurück. Die Leiste **Dokumentansicht** bietet **Höhe**, **Breite**, **Vergrößern**, **Verkleinern**, **Um 90 Grad
drehen**, **Vorherige Seite**, **Nächste Seite** und **Datei herunterladen**. Tasten außerhalb von Eingabefeldern:
`h` ganze Höhe, `w` ganze Breite, `+` und `-` Zoom, `r` drehen, `Bild auf` und `Bild ab` Seiten.
XML-Dateien werden gespeichert, aber nicht angezeigt; Sie können sie herunterladen. Andere Dateitypen ebenso.
Hat der Beleg mehrere Dateien, zeigt die Leiste über dem Dokument sie alle ([Mehrere Dateien eines Belegs](#mehrere-dateien-eines-belegs)).

### Notiz zum Beleg

Unter den Feldern, über den **Rückfragen**, steht **Notiz hinzufügen**: ein freier Text für Sie, in jedem Stand des Belegs, auch wenn er gebucht, übernommen oder
abgelehnt ist. Die Notiz speichert für sich, unabhängig von den Feldern darüber. Sie erscheint auch bei der Buchung des Belegs; die
Suche findet sie, und in der Liste und neben der Überschrift zeigt ein kleines Zeichen, dass es sie gibt; das
neben der Überschrift führt zu ihr. Alles Weitere, auch wer sie sieht:
[Notizen](journal.md#notizen).

### Angaben auf dem Beleg

Über den Feldern steht **Ausgabe oder Einnahme** mit der Richtung des Belegs. Siehe
[Einnahmebelege](#einnahmebelege) für die Einnahme und den Wechsel der Richtung.

Ein **i** neben dem Namen eines Feldes öffnet eine kurze Erklärung; Escape, ein Klick daneben oder Scrollen schließt sie
wieder. Hat MARIE den Wert vorgeschlagen, steht rechts in derselben Zeile, wie sicher er ist (**Im Dokument gefunden**,
**Bitte prüfen**, **Unsicher**); den Grund für „Bitte prüfen“ und „Unsicher“ nennt das **i**.
Der Block **Beträge** hält es ebenso.

| Feld | Hinweis |
|---|---|
| **Art des Belegs** | **Rechnung**, **Kassabon**, **Gutschrift**, **Sonstiger Beleg**. Beträge einer Gutschrift tragen Sie positiv ein; die Buchung kehrt sie um. |
| **Lieferant**, **UID-Nummer des Lieferanten**, **Belegnummer** | Freitext. |
| **Währung** | Dreistelliges Kürzel, zum Beispiel EUR oder USD. Eine fremde Währung hat eigene Regeln ([fremdwaehrung.md](fremdwaehrung.md)). |
| **Belegdatum** | Datumsfelder lesen `15.3.2026`, `15.03.26` oder `1503` (laufendes Jahr) und zeigen darunter, wie sie das gelesen haben. |
| **Leistungszeitraum von** / **bis** | Nur bei einem Zeitraum. Das Ende bestimmt den Steuersatz, ohne Eintrag das Belegdatum. |
| **Fällig am** | Fälligkeit laut Beleg. |
| **IBAN des Lieferanten**, **Zahlungsreferenz** | Zahlungshinweise; die Bank nutzt sie für Vorschläge ([bank.md](bank.md)). |

### Beträge, Kategorien, Steuercodes

Der Block **Beträge** hat eine Zeile je Steuersatz (**Zeile hinzufügen**, **Entfernen**). Geben Sie den Betrag ein,
wie er auf dem Beleg steht.

- **Betrag laut Beleg** mit der Wahl **Brutto** oder **Netto**.
- **Steuersatz in %** und **Steuer** sind ein verbundenes Paar: Was Sie tippen, ist die Eingabe, das andere Feld
  zeigt die Rechnung des Servers (Kennzeichnung **berechnet**). Die Knöpfe mit den Sätzen (zum Beispiel 20 und 0)
  setzen den Satz mit einem Klick und wählen den passenden Steuercode.
- **Kategorie**: Suchfeld nach Name oder Schlüssel. Eine Kategorie bringt ihren üblichen Steuercode mit, solange Sie
  keinen anderen gewählt haben.
- **Steuercode**: Auswahl der Codes, die am Leistungsdatum (sonst am Belegdatum) gelten. Nimmt MARIE einen anderen
  Satz als den des Codes, steht ein Hinweis in der Zeile. Wechseln Sie den Code einer gespeicherten Zeile auf einen
  mit anderem Satz (zum Beispiel ohne Steuer), übernimmt MARIE dessen Satz und rechnet die Steuer neu; eine von Ihnen
  getippte Steuer bleibt stehen.
- **Reverse Charge und innergemeinschaftlicher Erwerb**: Hier schulden Sie die Steuer selbst, die Rechnung enthält
  keine Umsatzsteuer. Wählen Sie einen solchen Code, setzt MARIE die Steuer der Zeile auf 0, auch wenn vorher etwas
  anderes dort stand. Betrag und Brutto oder Netto bleiben. Statt **Steuersatz in %**, **Steuer** und der Knöpfe steht
  dort, was MARIE für die UVA rechnet (zum Beispiel 20 %) und ob sie als Vorsteuer wieder abgezogen wird; sonst zählt
  sie als Kosten. Als üblicher Code einer Kategorie kommt ein solcher Code nur auf eine Zeile ohne Steuer.
  Steht in einer gespeicherten Zeile mit einem solchen Code noch Steuer, ändert MARIE nichts von selbst. Vergleichen
  Sie mit der Rechnung: Weist sie keine Umsatzsteuer aus, klicken Sie **Steuer auf 0 setzen**. Weist sie Umsatzsteuer
  aus (zum Beispiel deutsche), ist sie keine österreichische Vorsteuer, und Sie wählen einen anderen Steuercode.
  Solange die Zeile Steuer enthält, lässt sich der Beleg nicht als bereit markieren und nicht buchen.
- **Welcher Code beim Erwerb?** Für den innergemeinschaftlichen Erwerb gibt es je einen Code für 20, 10, 13, 4,9 (ab
  1.7.2026) und 19 % (Jungholz und Mittelberg), jeweils auch mit dem Zusatz **Vorsteuer nicht abziehbar**. Welcher Satz
  gilt, richtet sich nach der Ware wie im Inland (etwa Bücher und Lebensmittel zu ermäßigten Sätzen); die Rechnung
  nennt ihn nicht. Auch für Leistungen aus dem Ausland gibt es den Code ohne Vorsteuerabzug (20 %), etwa für das
  Leasing eines Pkw.
- **Vorsteuer nicht abziehbar:** Bei Personenkraftwagen und anderen Ausgaben ohne Vorsteuerabzug schulden Sie die
  Steuer trotzdem, dürfen sie aber nicht abziehen (UStR Rz 4060, 4061); sie zählt zu den Kosten. Ist die Vorsteuer bei
  der gewählten **Kategorie** üblicherweise nicht abziehbar, nimmt MARIE bei einem vorgeschlagenen Code von selbst den
  Code ohne Abzug, und zurück, wenn Sie eine andere Kategorie wählen. Einen Code, den Sie selbst gewählt haben, ändert
  MARIE nicht. Behalten Sie dort den Code mit Abzug, steht ein Hinweis in der Zeile. Er sperrt nichts, denn es gibt
  Ausnahmen (etwa ein Klein-LKW). Autos mit 0 g CO2 je km sind eine Ausnahme und haben eine eigene Kategorie. Das hat
  keine Steuerberatung geprüft.
- **Belegdatum vor dem ersten bekannten Tag**: MARIE kennt Steuercodes erst ab einem bestimmten Tag (für Österreich
  der 1.1.2025). Liegt das Belegdatum davor (etwa ein Beleg aus dem alten System, der erst 2025 bezahlt wurde), steht
  über den Beträgen der Satz „Das Belegdatum liegt vor dem …“. Die Auswahl zeigt dann die Codes eines Ersatztages:
  des Datums der Buchung des Belegs, wenn es eine gibt, sonst des ersten bekannten Tages. Der Steuersatz richtet
  sich beim Buchen nach dem Zahltag. Nach dem letzten bekannten Tag steht stattdessen „Für den … kennt MARIE keine
  Steuercodes.“
- **Beschreibung (freiwillig)**: ein kurzer Text zur Zeile, höchstens 300 Zeichen, zum Beispiel „Diesel“, wie ihn die
  Belegerkennung gelesen hat. Lassen Sie das Feld leer, speichert MARIE den Namen der Kategorie; er steht im Feld als
  Platzhalter. Wechseln Sie die Kategorie, folgt eine Beschreibung, die noch der Name der bisherigen Kategorie ist, der
  neuen; jeder andere Text bleibt. Das Feld gibt es auch in der Vorlage einer Belegserie, nicht aber beim Buchen ohne
  Beleg auf der Bankseite.
- **Summen**: Unter den Zeilen stehen **Netto**, **Umsatzsteuer** und **Brutto** untereinander. Es sind die Summen
  der Zeilen; sie werden nicht eingegeben. Kennt MARIE auch die Beträge des Belegs (weil es ihn gelesen hat oder weil
  die gespeicherten Summen von den Zeilen abweichen), sagt derselbe Bereich, ob beides zusammenpasst:
  - **Stimmt mit dem Beleg überein** (gegebenenfalls **bis auf Rundung**). Ist das Lesen unsicher, steht stattdessen
    **Bitte prüfen** oder **Unsicher** mit dem Satz **So wurde der Beleg gelesen. Vergleichen Sie den Betrag mit dem
    Dokument.**
  - Weicht etwas ab, nennt ein Kasten den Unterschied (zum Beispiel **Es fehlen 60,00 €**), und darunter stehen die
    Beträge **Auf dem Beleg** und **Erfasst** nebeneinander. **Zeile über … ergänzen** legt eine Zeile über den
    fehlenden Betrag an; wählen Sie dort die Kategorie und prüfen Sie Steuercode und Steuer. **Falsch gelesen: …
    stimmt** verwirft die Beträge des Belegs, die Summen folgen dann den Zeilen (mit **Speichern** bleibt das so). Sie
    können auch so buchen; gebucht wird der erfasste Betrag.
  - Ist noch keine Zeile erfasst, steht da **Auf dem Beleg stehen …** und der Knopf **Zeile über … anlegen**.
  - Zeigt ein Ausgabenbeleg Umsatzsteuer, die Sie nicht abziehen (Steuercode ohne Vorsteuer, zum Beispiel bei
    ausländischer Umsatzsteuer), ist das keine Abweichung: MARIE zeigt den **Betrag auf dem Beleg** mit der darin
    enthaltenen Umsatzsteuer, die **Vorsteuer, die Sie abziehen** (0,00) und **Ihre Ausgabe**. Gilt das nur für einen
    Teil der Zeilen, nennt ein Satz darunter den Rest.
- Ein reines `1.234` ist mehrdeutig; MARIE verlangt Komma und Cent (`1234,00`).
- Fehler im Format erscheinen sofort; „noch fehlt“-Fehler erst nach einem Versuch zu speichern oder als bereit zu
  markieren.
- Rechnet die Seite, steht **Wird berechnet …**. Alle Zahlen kommen vom Server; der Browser rechnet nicht.

Je Zeile gibt es bei Bedarf den Schalter **Als Anlage aktivieren** für Anschaffungen, die abgeschrieben werden
([anlagen.md](anlagen.md)): Über 1.000 Euro steht er offen da, bis 1.000 Euro nur hinter der Frage **Trotzdem als Anlage
aktivieren?**, bei Kategorien wie Miete oder Versicherung gar nicht. Bei Ausgaben gibt es außerdem den Schalter
**Privatanteil** (siehe unten).

#### Vorschlag aus früheren Belegen dieses Lieferanten

Hat MARIE von demselben Lieferanten schon gebuchte Belege der gleichen Richtung (Ausgabe oder Einnahme; auch
übernommene), schlägt es **Kategorie** und **Steuercode** der Zeilen vor. Dafür braucht es kein Modell; es genügt, dass
auf dem Beleg die UID-Nummer oder der Name des Lieferanten steht.

- **Derselbe Lieferant** ist, wer dieselbe UID-Nummer hat (Leerzeichen und Groß- und Kleinschreibung zählen nicht);
  ohne UID-Nummer auf dem Beleg entscheidet der Name ohne Groß- und Kleinschreibung, Akzente und Rechtsform am Ende
  („Muster GmbH“ und „MUSTER“ sind derselbe). Ähnlich klingende Namen zählen nicht.
- Gelesen werden die letzten fünf gebuchten Belege nach Belegdatum. Die Kategorie wird vorgeschlagen, wenn sich die
  früheren Belege einig sind: bei einem oder zwei alle, bei drei und mehr mindestens drei, darunter der neueste.
  Verglichen wird die Zeile mit demselben Steuersatz, sonst die größte Zeile des früheren Belegs. Eine Kategorie, die
  inzwischen archiviert ist, wird nicht vorgeschlagen.
- Der **Steuercode** ist der, den frühere Zeilen mit dieser Kategorie und diesem Satz hatten, wenn sie sich einig
  sind; sonst der übliche Code der Kategorie, wenn sein Satz zur Zeile passt. Bei einer Zeile ohne Steuer (0 %)
  schlägt MARIE nie einen Code vor, und aus dem Satz allein leitet es keinen ab.
- Die Vorschläge stehen nur in **leeren** Feldern und nie über einem Wert, den Sie oder das Auslesen gesetzt haben.
  Jedes vorgeschlagene Feld trägt rechts neben seinem Namen den Hinweis **Wie bisher**; er verschwindet, sobald
  Sie das Feld ändern. Eine vorgeschlagene Kategorie bringt ihren Privatanteil mit, wie eine gewählte.
- Die Vorschläge sind noch nicht gespeichert. **Speichern** und **Als bereit markieren** speichern sie wie Ihre eigenen
  Eingaben. Eine Seite, die nur Vorschläge enthält, fragt beim Verlassen nicht nach ungespeicherten Änderungen; die
  Vorschläge kommen beim nächsten Öffnen wieder.
- Waren die früheren Belege nicht einig, steht über den Zeilen: „Frühere Belege von … hatten verschiedene
  Kategorien.“ Ein Beleg einer Serie bekommt keinen Vorschlag; dort entscheidet die Vorlage.

#### Vorschlag aus dem Inhalt des Belegs

Liest ein lokales Modell den Beleg ([e-rechnungen-und-auslesen.md](e-rechnungen-und-auslesen.md)), schlägt es auch vor,
**was gekauft wurde**, und MARIE ordnet das einer **Kategorie** zu: Eine Zeile „Diesel“ kommt mit der Kategorie
„Kfz-Kosten“ und deren üblichem **Steuercode** an. Beide Felder tragen den Hinweis **Bitte
prüfen**; das **i** daneben sagt, woher der Vorschlag kommt (**Aus dem Inhalt des Belegs vorgeschlagen.**, **Aus der
Kategorie vorgeschlagen.**). Beide zählen im Kasten oben (**Bitte prüfen Sie # Felder.**). Haben frühere Belege desselben Lieferanten
dieselbe Kategorie, übernimmt MARIE diese Kategorie, auch wenn der Inhalt eine andere nahelegt (ein Parkschein, den Sie
bisher als „Kfz-Kosten“ gebucht haben, bleibt dort und landet nicht bei „Reisekosten“); die Zeile trägt dann den ruhigen
Hinweis **Wie bisher**, auch nach dem Neuladen der Seite. Stimmen die früheren Belege
nicht überein, entscheidet der Inhalt. Frühere Belege, deren Kategorie es nicht mehr gibt (archiviert), zählen dabei
nicht mit. Die Hinweise verschwinden, sobald Sie das Feld ändern.

Ändern Sie die **Kategorie** einer Zeile, folgt der **Steuercode** mit, solange er nur vorgeschlagen und nicht von Ihnen
gewählt war: Er wird durch den üblichen Code der neuen Kategorie ersetzt, wenn dieser zur Zeile passt, sonst geleert. Ein
Code, den Sie selbst gewählt haben, bleibt unverändert.

### Speichern, bereit, buchen

Unter den Feldern stehen die Aktionen:

- **Speichern** (Strg/⌘ S). Daneben zeigt die Seite **Nicht gespeicherte Änderungen**, **Wird gespeichert …**
  oder **Gespeichert.**
- **Buchen** (Strg/⌘ Enter): der Hauptknopf, solange der Beleg noch nicht gebucht ist (steht die Karte **Zahlung** über der Knopfleiste, sitzt er in der Karte, sonst in der Knopfleiste). Er speichert, wenn nötig, markiert
  den Beleg als bereit und öffnet gleich den Dialog **Beleg buchen** (unten). Fehlt etwas, bleibt die Seite stehen und
  nennt die Stelle, wie bei **Als bereit markieren**. Hat MARIE den Beleg dabei von selbst gebucht (siehe dort),
  öffnet sich kein Dialog; der Hinweis sagt es.
- **Als bereit markieren**: der zweite Knopf daneben, wenn Sie den Beleg nur vormerken und noch nicht buchen wollen.
  Er speichert, wenn nötig, und prüft den Beleg. Fehlt etwas (zum Beispiel das Belegdatum, die
  Währung oder zu einer Zeile Kategorie und Steuercode), nennt die Seite die Stelle am Feld. Ein bereiter
  Beleg, den Sie ändern, muss danach erneut als bereit markiert werden (Hinweis **Dieser Beleg ist bereit …**).
  Steht die Zahlung schon auf dem Konto und ist **Eindeutige Zuordnungen automatisch buchen** eingeschaltet
  ([bank.md](bank.md)), ordnet MARIE sie dem Beleg zu und bucht ihn gleich; ein Hinweis mit Link zur Kontobewegung sagt es.
- Die Karte **Zahlung** steht nur dann über der Knopfleiste, wenn MARIE eine Zahlung zuordnen kann, also eine
  Kontobewegung vorab wählt. Sie erscheint von selbst, sobald der Beleg geöffnet ist, auch wenn er noch in **Zu prüfen** liegt. Sie ist in der Akzentfarbe gehalten und zeigt, welche Zahlung das Buchen nimmt, bevor Sie
  klicken: Datum, Betrag, Gegenseite und Konto, den Verwendungszweck der Bewegung (gekürzt, ganz beim Daraufzeigen) und den
  Grund, warum sie passt (etwa die Nummer im Verwendungszweck oder der gleiche Betrag). **Buchen** in der Karte nimmt
  genau diese Zahlung. Daneben gibt es **Andere Zahlung**: der Dialog öffnet dann beim Formular und macht keinen Entwurf von
  selbst. Findet MARIE keine klare Zahlung (keine Bewegung, mehrere Kandidaten, noch ungespeicherte Änderungen oder kein Recht
  auf die Bankseite), gibt es keine Karte; dann steht **Buchen** in der Knopfleiste, und Sie wählen
  die Zahlung im Dialog. Es gibt immer nur ein **Buchen** auf der Seite. Alle Knöpfe in Karte und Leiste sind gleich breit.
  Karte und Knopfleiste bleiben am unteren Rand des Fensters, auch wenn Sie die Felder durchblättern. Auf dem Telefon ist die Karte schmal: eine Zeile mit den Angaben zur Zahlung,
  ohne Verwendungszweck und Grund.
- **Ablehnen** öffnet **Beleg ablehnen** mit dem Pflichtfeld **Begründung**. Ein abgelehnter Beleg wird nicht
  gebucht.
- Strg/⌘ Enter macht den jeweils nächsten Schritt: als bereit markieren und das Buchen öffnen.

Ungespeicherte Änderungen gehen nie still verloren: Beim Verlassen der Seite fragt MARIE (**Speichern und gehen**,
**Änderungen verwerfen**, **Hierbleiben**).

### Abgelehnten Beleg öffnen

Ein abgelehnter Beleg zeigt die Begründung und den Knopf **Wieder öffnen**. Er geht auf **Zu prüfen** zurück
(auf **Eingang**, wenn noch nichts eingetragen war). Ein Beleg, den eine Serie durch ein hochgeladenes Dokument
ersetzt hat, trägt einen eigenen Satz dazu ([wiederkehrende-belege.md](wiederkehrende-belege.md)). Ein Beleg, dessen Dateien ein
anderer Beleg übernommen hat, zeigt statt der Begründung **Die Dateien dieses Belegs liegen jetzt bei einem anderen
Beleg.** mit dem Link **Zum anderen Beleg** und hat keinen Knopf **Wieder öffnen** ([Mehrere Dateien eines Belegs](#mehrere-dateien-eines-belegs)).

## Privatanteil einer Ausgabe

Dient eine Ausgabe dem Betrieb und dem Haushalt zugleich (typisch: Handy, Internet), tragen Sie den privaten Teil
bei der Zeile des Belegs ein. Der private Teil ist keine Betriebsausgabe und berechtigt nicht zum
Vorsteuerabzug. Er ist nur bei **Ausgaben** möglich, nicht bei Einnahmebelegen.

**So gehen Sie vor:** Schalten Sie bei der Zeile **Privatanteil** ein (Tastatur: zur Wahl springen, Leertaste).
Tragen Sie den **Privatanteil in Prozent** ein (zum Beispiel 20 oder 12,5; größer als 0 und höchstens 100) und,
wenn Sie möchten, unter **Wie ermittelt?** einen kurzen Vermerk („geschätzt“, „laut Einzelverbindungsnachweis“).
Darunter zeigt MARIE sofort, was daraus folgt, zum Beispiel **Betrieblich: netto 80,00 €, Vorsteuer 16,00 €** und
**Privat: 24,00 € (brutto, ohne Vorsteuer)**. Das ist eine Vorschau; beim Buchen entscheidet der Server. Bei 100 %
braucht die Zeile keine Kategorie.

**Nur ein Teil des Einkaufs ist privat** (zum Beispiel eine Flasche Wasser auf der Tankrechnung): Wählen Sie bei der
Zeile **Privaten Teil abspalten**, geben Sie den **Betrag (brutto)** und auf Wunsch eine **Bezeichnung** ein und
bestätigen Sie mit **Abspalten** (Eingabetaste; Esc bricht ab). MARIE verringert die Zeile um diesen Betrag und legt
darunter eine zu 100 % private Zeile mit demselben Steuercode an; ist eine ganze Zeile privat, schalten Sie
**Privatanteil** ein und wählen Sie **Ganz privat**.

**Vorgabe je Kategorie:** Haben Sie bei einer Kategorie (zum Beispiel Telefon und Internet) immer etwa denselben
Privatanteil, speichern Sie ihn als Vorgabe. Tragen Sie den Anteil bei einer Zeile ein und wählen Sie darunter
**Als Vorgabe für diese Kategorie speichern**; der Vermerk „Wie ermittelt?“ wird mitgespeichert. Wählen Sie diese
Kategorie später bei einer Zeile, schaltet MARIE **Privatanteil** mit Prozentsatz und Vermerk der Vorgabe ein und sagt
dazu „Vorgabe der Kategorie“. Sie können beides auf der Zeile ändern; die Vorgabe selbst bleibt dabei unverändert.
Haben Sie vorher schon einen Anteil eingetippt, bleibt er; hat die Kategorie eine Vorgabe und die Zeile keine oder
eine andere, weist ein ruhiger Hinweis darauf hin, ohne etwas zu sperren. **Vorgabe entfernen** nimmt sie wieder weg.
Jede Zeile speichert ihren eigenen Anteil: Eine spätere Änderung oder das Entfernen der Vorgabe ändert keinen Beleg,
der schon erfasst ist. Eine Vorgabe gibt es nur für Ausgabenkategorien; für Einnahmen, Anlagen, Zeilen mit „Als Anlage
aktivieren“ und Steuercodes ohne Privatanteil (Reverse Charge, innergemeinschaftlicher Erwerb) wird sie nicht
angewendet. Beide Schaltflächen sind mit der Tastatur und am Telefon bedienbar und erscheinen für Personen, die
buchen dürfen. Ein Agent, der Zeilen über `receipt.update` ohne Anteil schickt, bekommt dieselbe Vorgabe
(`account.set_private_share_default` setzt sie; [befehle/account.md](befehle/account.md)); ein ausdrückliches 0 heißt
„kein Anteil“. Importierte Belege und Serienbelege bekommen keine Vorgabe. Alle Vorgaben sehen und ändern Sie unter
**Einstellungen, Kategorien** ([einstellungen.md](einstellungen.md)); die Hinweise zur Vorgabe auf der Prüfseite haben dorthin
einen Link.

**Was beim Buchen geschieht, ein Beispiel:** Eine Handyrechnung über 120,00 € brutto (100,00 € netto, 20,00 €
Umsatzsteuer) mit 20 % Privatanteil wird in der Vorschau der Buchung geteilt:

| Zeile der Buchung | Betrag |
|---|---|
| Kategorie (Telefon und Internet) | 80,00 € mit 16,00 € Steuer |
| Vorsteuer | 16,00 € |
| Privatkonto, markiert **Privatanteil** | 24,00 € |
| Bank (bezahlt) | 120,00 € |

Netto und Steuer des betrieblichen Teils werden je auf den Cent gerundet (ab 0,5 aufwärts); der private Teil ist der
Rest des Bruttobetrags, die Teile ergeben also immer die Zahlung. In der Einnahmen-Ausgaben-Rechnung steht nur
der betriebliche Teil (80,00 € in der Kennzahl der Kategorie), die Umsatzsteuervoranmeldung zieht nur 16,00 € Vorsteuer
ab, und die Seite **Privat** zeigt die 24,00 € als **Privatanteil einer Ausgabe** mit dem Link zum Beleg
([privat.md](privat.md), [jahresabschluss.md](jahresabschluss.md)). Ein gebuchter Beleg zeigt den Anteil und den Vermerk
nur noch zum Lesen.

**Was MARIE ablehnt, und warum:**

- **Zusammen mit „Als Anlage aktivieren“:** Die private Nutzung einer Anlage (zum Beispiel eines Autos) lässt sich noch
  nicht buchen. Jede der beiden Wahlen sperrt die andere und sagt den Grund dazu.
- **Bei geringwertigen Wirtschaftsgütern über der Grenze:** Ob 1.000 Euro überschritten sind, richtet sich nach den vollen
  Kosten, nicht nach dem betrieblichen Teil (EStR Rz 3894). Ein Notebook um 1.800 € netto mit 50 % Privatanteil ist also
  kein geringwertiges Wirtschaftsgut. Das Buchen lehnt es ab; als Anlage lässt es sich mit Privatanteil noch nicht
  buchen. Klären Sie so einen Fall mit Ihrer Steuerberatung.
- **Auf einer Einnahme:** Eine Einnahme hat keinen Privatanteil.
- **Bei Reverse Charge und innergemeinschaftlichem Erwerb:** Die Steuer schulden Sie dort für die ganze Lieferung, die
  Vorsteuer steht aber nur für den betrieblichen Teil zu. Das lehnt erst das Buchen ab; der Satz steht dann an der Zeile.
- In einer Fremdwährung ist ein Privatanteil nur mit einem Steuercode ohne Steuer möglich.

**Mitteilung ans Finanzamt:** Wer Vorsteuer abzieht und eine Ausgabe nur zum Teil dem Unternehmen zuordnet, muss diese
Aufteilung dem Finanzamt bis zum Ablauf des Veranlagungszeitraums (Jahresende) schriftlich mitteilen (§ 12 Abs. 2 Z 1
lit. b UStG; mindestens 10 % betriebliche Nutzung sind nötig). MARIE weist am Schalter und im Buchungsdialog darauf hin,
schreibt die Mitteilung aber nicht und merkt sich nicht, ob sie erfolgt ist. Was ohne Mitteilung gilt, klären Sie mit Ihrer
Steuerberatung.

**Wichtig:** Die Höhe des Privatanteils legen Sie fest, Schätzung und Nachweis sind Ihre Sache; halten Sie
Unterlagen bereit. Die Aufteilung der Vorsteuer und die Höhe, die das Finanzamt anerkennt, wurden von keiner Steuerberatung
geprüft (Frage Q-80 in [TAX_ADVISOR_QUESTIONS.md](../TAX_ADVISOR_QUESTIONS.md)). Das Arbeitszimmer hat eine eigene
Kategorie; die Bedingungen dafür prüft MARIE nicht.

## Beleg buchen

**Buchen** öffnet den Dialog **Beleg buchen**. Er hat drei Schritte, die nichts verbergen. Ist die Zahlung eindeutig
(MARIE hat genau eine Kontobewegung vorgewählt, und das Formular braucht keine Eingabe mehr), legt der Dialog den
Entwurf selbst an und öffnet gleich bei Schritt 2; dort steht unter **Zahlung** die Kontobewegung, und **Zahlung ändern**
verwirft diesen Entwurf und führt zum Formular zurück. Schließen Sie den Dialog dort mit **Abbrechen** oder Esc, wird
der selbst angelegte Entwurf wieder verworfen; ein Entwurf, den Sie selbst mit **Entwurf erstellen und ansehen**
angelegt haben, bleibt bei **Später entscheiden** stehen. Ist zum Beleg eine
Rückfrage offen, sagt das ein Satz oben im Dialog mit einem Link; das Buchen bleibt möglich
([rueckfragen.md](rueckfragen.md)).

1. **Angaben zur Zahlung**:
   - **Bezahlt von**: die Kontobewegung, mit der bezahlt wurde, oder ein Weg ohne Kontobewegung (siehe
     [Kontobewegung zum Beleg](#kontobewegung-zum-beleg)).
   - **Bezahlt am**: der Tag, an dem das Geld floss. Er ist das Buchungsdatum und entscheidet bei Istbesteuerung
     über den Zeitraum der Umsatzsteuer. Haben Sie eine Kontobewegung gewählt, steht ihr Datum fest da. Sonst wird
     bei Kassabons und bei Belegen, die schon als bezahlt gelten, das Belegdatum vorgeschlagen, ansonsten heute.
   - **Leistungsdatum**: Ende des Leistungszeitraums, sonst das Belegdatum; es bestimmt den Steuersatz. Liegt es vor
     dem ersten Tag, für den MARIE Steuercodes kennt, entfällt das Feld; ein Satz sagt, dass sich der Steuersatz
     dann nach dem Zahltag richtet. Liegt auch der Zahltag davor, ist das Buchen nicht möglich.
   - **Buchungstext (freiwillig)**: der Text der Buchung im Journal, höchstens 500 Zeichen. Vorgegeben sind Lieferant und
     Belegnummer, sonst der Dateiname. Ein leeres Feld gilt als der vorgegebene Text. Der Text bleibt stehen, wenn Sie in
     der Vorschau den Entwurf verwerfen und zum Formular zurückgehen. Bei einer Sammelzahlung fehlt das Feld: Die
     Buchung übernimmt dort ihren Text von der Kontobewegung.
   - Bei fremder Währung kommen Felder für den bezahlten Betrag und den Kurs dazu
     ([fremdwaehrung.md](fremdwaehrung.md)). Mit einer Kontobewegung entfällt der Betrag: es gilt, was von ihr offen ist.
   - **Entwurf erstellen und ansehen** legt einen Buchungsentwurf an. Es ist noch nichts gebucht.
2. **Vorschau der Buchung**: Der Entwurf mit seinen Zeilen. Darüber steht unter **Zahlung**, was mit dem Konto geschieht (siehe
   [Was die Vorschau zur Zahlung sagt](#was-die-vorschau-zur-zahlung-sagt)). Dazu kommt **Bitte beachten** mit Warnungen, etwa wenn die
   Steuer auf dem Beleg vom Satz des Codes abweicht, der Zeitpunkt der Steuer angenommen wurde oder der Satz sich
   nach dem Zahltag richtet. Dann:
   - **Buchen und weiter** (Strg/⌘ Enter) bucht den Entwurf und öffnet gleich den nächsten Beleg; dort steht ganz oben
     **Der vorige Beleg (<Lieferant>) wurde gebucht, Buchung Nr. <Nummer>.** mit einem Link zur Buchung und dem Knopf
     **Schließen** (beim nächsten Beleg oder nach dem Neuladen ist der Hinweis weg). Wartet kein weiterer Beleg, heißt der Knopf **Buchen** und führt zu Schritt 3.
   - **Nur buchen** bucht den Entwurf und zeigt Schritt 3 (nur wenn es einen nächsten Beleg gibt).
   - **Entwurf verwerfen** löscht ihn; der Beleg bleibt bereit.
   - **Später entscheiden** schließt den Dialog und lässt den Entwurf stehen.
3. **Gebucht**: **Gebucht als Buchung <Nummer>**, mit **Nächster Beleg** (`n`) und **Buchung im Journal ansehen**. Wartet kein
   weiterer Beleg, steht dort statt **Nächster Beleg** der Knopf **Zu den Belegen**.

Der nächste Beleg ist der, der in der Reihe nach diesem kommt: zuerst die Belege unter **Zu prüfen**, dann die im **Eingang**, dann
die unter **Bereit** und **Entwurf**, jeweils der älteste zuerst. Haben Sie den Beleg unter **Bereit** geöffnet, geht es dort weiter.

Klappt das Buchen nicht, bleibt der Entwurf bestehen (**Nicht gebucht**) und der Dialog verweist auf ihn
(**Entwurf im Journal ansehen**). Ein Beleg mit Entwurf zeigt **Buchungsentwurf vorhanden**: Seine Angaben bleiben
gesperrt; **Entwurf ansehen und buchen** öffnet die Vorschau wieder.

Die Kopfzeile der Prüfseite zeigt, wenn der Beleg eine bestehende Buchung hat, ihr Datum: **Vorläufiges
Zahlungsdatum** solange die Buchung ein Entwurf ist, **Zahlungsdatum** nach dem Buchen. Es ist nur eine Anzeige;
geändert wird es im Dialog **Beleg buchen** oder durch Stornieren.

Nach dem Buchen zeigt die Prüfseite **Gebucht: nicht mehr änderbar** mit Links auf die Buchung. Zum Ändern muss die
Buchung storniert werden: Öffnen Sie sie über den Link auf der Prüfseite und klicken Sie auf **Stornieren**
([journal.md](journal.md)). Danach ist der Beleg wieder **bereit**, und Sie können ihn ändern und neu buchen.
Die Prüfseite zeigt dann den Hinweis **Buchung storniert** mit dem Datum des Stornos und einem Link **Storno ansehen** und der Liste der Buchungen des Belegs; das stornierte Original trägt dort den Zusatz
**storniert am …** mit dem Datum des Stornos.
`receipt.reopen` ist dafür nicht gedacht; es gilt nur für abgelehnte Belege. Was das Stornieren verhindert, steht in
[journal.md](journal.md).

### Kontobewegung zum Beleg

Beim Öffnen sucht der Dialog unter den offenen Bewegungen aller aktiven Bankkonten die Zahlung zu diesem Beleg. Es
gelten dieselben festen Regeln wie auf der Bankseite ([bank.md](bank.md)): Nummer im Verwendungszweck, Betrag, IBAN,
Name, Abstand der Daten (steht das Belegdatum im Buchungstext der Bewegung, etwa bei einer Kartenzahlung, gilt das
wie derselbe Tag). Die Gründe stehen bei jeder Bewegung. Bis die Antwort da ist, ist **Entwurf erstellen und
ansehen** gesperrt.

- **Passende Kontobewegungen**: Eine Bewegung, die **sehr wahrscheinlich** passt, steht oben und ist schon gewählt.
  Schon gewählt ist auch die oberste Bewegung, wenn sie eindeutig die beste ist: Ihr Betrag stimmt überein, keine
  zweite Bewegung passt gleich gut, und ihr Datum liegt höchstens 60 Tage vom Belegdatum (steht die Belegnummer im
  Buchungstext, zählt der Abstand nicht; bei einem Kassenbon, der auch bar bezahlt sein kann, sind es immer
  höchstens 7 Tage, wobei das Belegdatum im Buchungstext wie derselbe Tag gilt). Andere Treffer müssen Sie selbst wählen. Passen zwei Bewegungen gleich gut
  oder gibt es einen Vorschlag für eine Zahlung mehrerer Belege, ist keine vorgewählt. Gebucht wird dadurch nichts:
  Sie sehen zuerst den Entwurf.
- **Sammelzahlung**: eine Zahlung, deren Betrag genau mehrere Belege oder Rechnungen ergibt, darunter diesen. Wählen
  Sie sie, werden alle genannten Dokumente in einer Buchung verrechnet. Das Feld **Leistungsdatum** entfällt dabei.
- **Andere Kontobewegung suchen**: die neuesten offenen Bewegungen der passenden Richtung, mit Suche nach Name,
  Verwendungszweck, IBAN oder Betrag. Ist von einer Bewegung weniger offen als der Belegbetrag, ist sie nicht wählbar.
- **Ohne Kontobewegung**: jedes aktive Bankkonto mit Name und IBAN, **Bar** (aus der Kassa) oder **Privat** (aus
  privaten Mitteln, als Einlage).

Wählen Sie ein Bankkonto ohne Bewegung, sagt ein Hinweis, bis wann die Bewegungen dieses Kontos importiert sind. Fehlt
der Kontoauszug für den Zahltag noch, lassen Sie den Beleg am besten **bereit**: Nach dem Import schlägt MARIE die
Bewegung vor. Buchen Sie vorher, verknüpfen Sie nach dem Import auf der Bankseite die Bewegung mit dieser Buchung
([bank.md](bank.md#schon-gebucht-mit-einer-vorhandenen-buchung-verknüpfen)), statt sie noch einmal zu buchen.

Verwerfen Sie den Entwurf, ist die Bewegung wieder offen. Die Bewegungen sieht nur, wer Bankbewegungen und Belege bearbeiten darf; die Sammelzahlung
braucht dazu das Recht, Buchungen zu bearbeiten.

Umgekehrt können Sie einen Beleg auch auf der Bankseite einer Bewegung zuordnen und so buchen ([bank.md](bank.md)).

### Die Bank hat Spesen dazugerechnet

Bei Kartenzahlungen ins Ausland bucht die Bank ihre Spesen oft mit dem Rechnungsbetrag zusammen ab und nennt sie im Buchungstext,
zum Beispiel „SPESEN: 2,30“. MARIE liest das: Ergeben Beleg und Spesen genau die Abbuchung, gilt der Betrag als gleich, und die Bewegung wird
wie jede andere passende vorgeschlagen. Der Grund nennt beide Beträge.

Gebucht wird beides in einer Buchung: der Beleg mit seinem Betrag und die Spesen auf der Kategorie **Bankspesen und Kontoführung** ohne
Vorsteuer. Am Beleg ändert sich nichts. Im Formular steht dafür das Häkchen **Spesen der Bank mitbuchen**, es ist gesetzt. Nehmen Sie es weg,
bleiben die Spesen auf der Bankseite offen. Bei einem Beleg in fremder Währung gilt als bezahlt, was nach Abzug der Spesen bleibt.

### Die Bank nennt den Betrag in fremder Währung

Bei einer Kartenzahlung in fremder Währung nennt die Bank im Buchungstext meist den ursprünglichen Betrag mit dem Kürzel der Währung,
dazu ihren Kurs und ihre Spesen, zum Beispiel „E-COMM 50,00 USD … SPESEN: 1,39 KURS: 1,25000“. Steht der Betrag Ihres Belegs so im Text,
mit demselben Währungskürzel, zählt das wie ein gleicher Betrag: Die Bewegung wird vorgeschlagen, auch wenn die Belegnummer nicht im Text
steht, und unter denselben Bedingungen vorab gewählt oder als sehr wahrscheinlich bezeichnet wie bei einem Beleg in Euro. Der Grund nennt
den Betrag und, wenn der Kurs der Bank die Abbuchung erklärt, auch die Umrechnung.

Als bezahlt gilt, was von der Abbuchung nach Abzug der Spesen bleibt. Die Spesen bucht MARIE wie oben in derselben Buchung mit. Ein
zweistelliges Kürzel wie in „138,00 US“ ist kein Währungskürzel, sondern das Land des Händlers: Der Betrag ist dann einer in Euro und wird
mit einem Beleg in Euro verglichen. Von selbst bucht MARIE einen Beleg in fremder Währung nie.

### Was die Vorschau zur Zahlung sagt

Vorschau und letzter Schritt zeigen unter **Zahlung** das **Bankkonto**, die **Kontobewegung** mit Tag und Betrag, den **Buchungstext der Bank**
und die Aufteilung: was davon auf den Beleg entfällt und was auf Spesen. Zwei Fälle hebt MARIE als Warnung hervor:

- **… dieser Kontobewegung bleiben offen** (mit dem Betrag davor): Der Beleg erklärt nicht die ganze Abbuchung. Der Rest wartet auf der Bankseite.
- **Ohne Kontobewegung**: Die Buchung liegt auf dem Bankkonto, ist aber mit keiner Bewegung verknüpft. Die Warnung nennt Konto, Datum und bis wann
  die Bewegungen importiert sind. Steht die Zahlung schon auf dem Konto, führt **Kontobewegung suchen** zurück zur Auswahl; sonst bliebe die Abbuchung
  offen. Sind für das Konto keine Bewegungen importiert, fehlt die Warnung.

## Steuer vor der Zahlung

Schulden Sie die Umsatzsteuer selbst (innergemeinschaftlicher Erwerb oder Reverse Charge), gehört sie in den
Monat von Lieferung und Rechnung, auch wenn Sie noch nicht bezahlt haben. Die Seite eines Zeitraums unter
**Umsatzsteuer** nennt solche Belege und bucht die Steuer ([umsatzsteuer.md](umsatzsteuer.md)).

Danach steht am Beleg **Die Steuer ist schon gebucht**, mit dem Link zur Buchung. Angaben, Zeilen und Dateien
sind fest. Die Zahlung buchen Sie wie gewohnt, über **Buchen** oder auf der Bankseite; bewegt wird nur der
Nettobetrag. Dürfen Sie die Steuer nicht abziehen (Kleinunternehmer, Pkw), wartet sie auf dem Konto
**Geschuldete Umsatzsteuer unbezahlter Einkäufe** und wird mit der Buchung der Zahlung zur Ausgabe, also im Jahr
der Zahlung. Ergäbe die Zahlung einen anderen Steuerzeitpunkt, weist MARIE darauf hin. Zum Ändern stornieren Sie
die Buchung der Steuer im [Journal](journal.md). Ist die Zahlung schon gebucht, stornieren Sie zuerst diese. Ein
Storno der Zahlung lässt die Steuer stehen. Steuer, die vor dem 30.12.2026 so gebucht wurde, bleibt Ausgabe des
Steuerzeitpunkts.

## Die Bank hat einen anderen Betrag abgebucht

Manchmal bucht die Bank ein paar Cent mehr oder weniger ab, als auf dem Beleg steht. Der Beleg bleibt dann, wie er
ist; MARIE führt die Differenz als eigene Zeile, die nicht zum Dokument gehört und keine Vorsteuer trägt.

1. Öffnen Sie den Beleg und klicken Sie unter den Beträgen auf **Abweichende Zahlung eintragen**.
2. Tragen Sie bei **Tatsächlich bezahlt** den abgebuchten Betrag ein. MARIE zeigt, um wie viel er vom Beleg
   abweicht.
3. Wählen Sie die **Kategorie der Differenz** (zum Beispiel für Bankspesen). Die zuletzt gewählte schlägt MARIE
   wieder vor. Einen Steuercode wählen Sie nur, wenn mehrere ohne Steuer in Frage kommen.
4. Speichern und buchen Sie wie gewohnt. Vom Bankkonto wird der bezahlte Betrag gebucht.

Passt eine Kontobewegung bis auf höchstens 0,10 € zum Beleg, nennt die Karte **Zahlung** oder der Dialog
**Beleg buchen** das und bietet **Differenz übernehmen** an. Gebucht wird dabei nichts, MARIE füllt nur den
bezahlten Betrag aus. Möglich ist die Differenz bei Ausgabenbelegen in der Währung der Buchhaltung, nicht bei
Gutschriften. Ist der bezahlte Betrag gleich dem Beleg, wird nichts gespeichert; **Entfernen** nimmt die Differenz
wieder weg.

## Einnahmebelege

Ein Einnahmebeleg ist ein Dokument eines anderen über Geld, das Sie erhalten haben: zum Beispiel die
Auszahlungsabrechnung einer Plattform, eine Gutschrift, mit der Ihr Kunde statt einer Rechnung abrechnet
(**Gutschrift statt Rechnung**), ein Förderbescheid oder eine Abrechnung einer Versicherung.

**Was nicht hierher gehört:** Ihre eigenen Rechnungen. Die schreiben Sie unter **Rechnungen**
([rechnungen.md](rechnungen.md)); sie bekommen dort ihre Nummer und werden dort versendet. Ein Einnahmebeleg nimmt
nie eine Nummer aus einer Rechnungsnummern-Reihe und wird nie versendet. Ebenso wenig gehört ein Beleg hierher,
der Geld zurückgibt, das Sie ausgegeben haben (die Gutschrift eines Lieferanten): Sie laden ihn als **Ausgabe**
mit der Art **Gutschrift** hoch. Kam das Geld ohne Dokument zurück, buchen Sie es bei der Bankbewegung ([bank.md](bank.md),
„Geld kommt zurück“).

**Hochladen.** Wählen Sie vor dem Hochladen **Einnahme** (siehe oben). Der Beleg trägt die Marke **Einnahme**.

**Prüfen.** Die Prüfseite zeigt über den Feldern die Richtung. Für eine Einnahme gilt:

- **Art des Belegs**: **Gutschrift statt Rechnung** oder **Sonstiges Einnahmedokument** (voreingestellt; für alles
  andere über Geld, das Sie erhalten haben). **Rechnung**, **Kassabon** und **Gutschrift** gibt es bei einer Einnahme
  nicht. Steht „Gutschrift“ als Titel auf dem Dokument (auch „Honorargutschrift“ und ähnliche Wörter, auch
  gesperrt geschrieben) oder verweist es auf § 11 Abs 7 oder 8 UStG, schlägt MARIE beim Lesen **Gutschrift statt Rechnung** vor; steht das Wort nur im Text, mit **Bitte prüfen**. Die Art passt, wenn
  Ihr Kunde Ihre Leistung an Ihrer Stelle abrechnet. Haben Sie dafür selbst eine Rechnung gestellt, passt sie nicht.
- Statt **Lieferant** und **UID-Nummer des Lieferanten** heißen die Felder **Aussteller** und **UID-Nummer des
  Ausstellers**.
- **Kategorie**: nur Einnahmenkategorien. **Steuercode**: nur Codes für Einnahmen. Neben den Umsatzsteuersätzen
  steht **Nicht steuerbar – kein Leistungsaustausch** für Geld, dem keine Leistung gegenübersteht, etwa ein
  echter Zuschuss oder Schadenersatz. Er steht in keiner Kennzahl der Umsatzsteuervoranmeldung. Ob eine Zahlung
  ein echter Zuschuss ist oder ein Entgelt für eine Leistung, prüft MARIE nicht: Das entscheiden Sie
  (Quelle: § 1 Abs 1 Z 1 UStG, am 2026-12-10 auf RIS gelesen; die UStR nicht; von keiner Steuerberatung geprüft).
  Für steuerfreie Umsätze nach § 6 Abs 1 UStG (zum Beispiel die Vermietung von Geschäftsräumen) gibt es die Codes **Steuerfrei …**
  ([umsatzsteuer.md](umsatzsteuer.md)); bei den Codes ohne Vorsteuerabzug erscheint ein Hinweis zur Vorsteuer.
- Es gibt keine Anlagen.
- Lautet die Einnahme auf eine **Fremdwährung** (Feld **Währung**, zum Beispiel `USD`), auch mit ausgewiesener
  Umsatzsteuer, erscheint unter den Beträgen das Feld **Steuerbetrag in Euro laut Dokument**. Es ist freiwillig:
  Nennt das Dokument die Steuer in Euro, tragen Sie sie ein. MARIE bucht den Betrag, der sich aus der eigenen
  Umrechnung ergibt, und warnt beim Buchen, wenn beide voneinander abweichen. Wechselt die Währung auf Euro,
  verschwindet das Feld und der Betrag wird gelöscht. Mehr in [fremdwaehrung.md](fremdwaehrung.md).
- Bei **Gutschrift statt Rechnung** steht hinter dem **i** neben **Art des Belegs** ein Hinweis: MARIE prüft nicht, ob das Dokument die Bedingungen nach
  § 11 Abs 7 und 8 UStG erfüllt. Das liegt bei Ihnen.

**Richtung ändern.** Solange der Beleg änderbar ist (nicht gebucht, ohne Buchungsentwurf, nicht abgelehnt), steht
bei der Richtung der Knopf **Als Einnahme behandeln** oder **Als Ausgabe behandeln**. Vor dem Wechsel sagt das
Fenster, dass Kategorie und Steuercode aller Zeilen gelöscht werden; Beträge und Texte bleiben, der Beleg geht auf
**Zu prüfen** zurück. Haben Sie ungespeicherte Änderungen, fehlt der Knopf; speichern Sie zuerst.

**Buchen.** Der Dialog heißt **Einnahmebeleg buchen** und spricht vom Eingang des Geldes: **Erhalten am** (der Tag, an
dem das Geld eingegangen ist; er ist das Buchungsdatum und entscheidet bei Istbesteuerung über den Zeitraum der
Umsatzsteuer; vorgeschlagen wird heute) und **Eingegangen auf** (**Bank**, **Bar** oder **Privat**). Vorschau und
Buchen laufen wie bei einer Ausgabe; am Ende steht **Einnahme gebucht**. Die Buchung ist ein Eingang auf Kategorie
und Umsatzsteuer, nach der Steuerregelung Ihres Betriebs. Bei einer Einnahme in Fremdwährung fragt der Dialog
zusätzlich nach dem **In EUR gutgeschriebenen Betrag** und nennt den Tag des Kurses
([fremdwaehrung.md](fremdwaehrung.md)).

**Mit der Bank.** Statt über den Dialog können Sie einen bereiten Einnahmebeleg einer Gutschrift auf dem Konto
zuordnen ([bank.md](bank.md)).

**Wiederkehrend** gibt es für Einnahmebelege nicht: Eine Belegserie ist nur für Ausgaben
(**Eine Belegserie gibt es nur für Ausgaben, nicht für Einnahmebelege.**).

Geld, das eingeht, ohne dass es ein Dokument gibt (Zinsen, eine kleine Rückerstattung), buchen Sie weiter auf der
Bankseite unter **Ohne Beleg buchen** ([bank.md](bank.md)). Bar erhaltene Einnahmen ohne Rechnung haben noch keinen
eigenen Bildschirm (`booking.record_income` für Agenten, [journal.md](journal.md)); mit einem Einnahmebeleg und
**Bar** unter **Eingegangen auf** lassen sie sich aber buchen, wenn es ein Dokument dazu gibt.

## Mehrere Dateien eines Belegs

Ein Beleg kann bis zu 20 Dateien haben (ADR-0065): zwei Fotos eines zweiseitigen Kassabons, die Seiten einer
Rechnung, dazu ein Lieferschein. Jede Datei behält ihre Bytes; MARIE macht keine gemeinsame PDF daraus, und nichts
wird gelöscht. Jede Datei hat eine Rolle:

- **Seite** (auch „weitere Seite“): gehört zum Dokument. Beim Lesen werden alle Seiten zusammen gelesen. Die erste Datei
  ist immer eine Seite.
- **Anlage**: wird nur aufbewahrt, zum Beispiel ein Lieferschein mit Preisen. MARIE liest sie nie, damit ihre Beträge das
  Lesen nicht stören.

Eine XML-Datei (E-Rechnung) ist nur an erster Stelle eine Seite, sonst immer eine Anlage. Stammen die Werte eines Belegs
aus einer E-Rechnung, bleibt deren Datei an erster Stelle und alle weiteren Dateien sind Anlagen.

### Die Dateien ansehen

Hat der Beleg mehrere Dateien, steht über dem Dokument eine Leiste mit einer Schaltfläche je Datei: **Seite 1**,
**Seite 2**, **Anlage 1** …. Der Dateiname steht als Hinweis dabei und im Namen für Screenreader; die gezeigte Datei
ist hervorgehoben. Mit Tab und den Pfeiltasten links und rechts kommen Sie hin, mit Enter zeigen Sie die Datei.
`Bild ab` auf der letzten Seite einer Datei zeigt die erste Seite der nächsten Datei, `Bild auf` auf der ersten Seite
die letzte Seite der vorigen; die Knöpfe **Vorherige Seite** und **Nächste Seite** tun dasselbe. Wer keine Dokumente
ansehen darf, sieht die Leiste trotzdem und weiß so, welche Dateien der Beleg hat. Hat der Beleg nur eine Datei, sieht
die Seite aus wie früher.

### Eine Datei hinzufügen

Bei einem offenen Beleg (Eingang, Zu prüfen, Bereit zum Buchen; nicht abgelehnt) steht neben der Leiste
**Datei hinzufügen**. Das Fenster fragt zuerst, was die Datei ist (**Weitere Seite** oder **Anlage**), dann, woher sie kommt:

- **Neue Datei.** Ziehen Sie eine oder mehrere Dateien (PDF, JPEG, PNG, XML) auf die Fläche **Dateien hierher ziehen**,
  oder wählen Sie sie mit **Dateien auswählen**. Beides geht auch mehrmals: Die Dateien sammeln sich in einer Liste, und
  **Entfernen** nimmt eine wieder heraus. Eine Datei anderer Art nimmt MARIE nicht und nennt ihren Namen. Erst
  **Hinzufügen** lädt die Dateien hoch, nacheinander in der Reihenfolge der Liste. Misslingt eine, sagt das Fenster, welche schon dabei sind und welche nicht. Gehört die Datei
  schon zu einem anderen Beleg (**Die Datei … gehört schon zu einem anderen Beleg**), nimmt sie dieser nicht ein
  zweites Mal: Wählen Sie dann **Anderen Beleg übernehmen**.
- **Anderen Beleg übernehmen.** Die zweite Seite wurde schon als eigener Beleg hochgeladen. Das Fenster zeigt die offenen
  Belege derselben Richtung (Ausgabe oder Einnahme) aus Eingang, Zu prüfen und Bereit zum Buchen, die neuesten zuerst,
  mit Lieferant (oder Dateiname), Datum und Betrag. Die Suche findet nach Lieferant, Dateiname und Belegnummer, ohne
  Rücksicht auf Groß- und Kleinschreibung und Akzente; ein abgelehnter Beleg erscheint nur, wenn die Suche ihn findet.
  Mit **Übernehmen** kommen alle seine Dateien ans Ende dieses Belegs. **Der andere Beleg wird abgelehnt** und bleibt als
  abgelehnter Beleg erhalten; **seine eingetragenen Werte (Lieferant, Beträge, Zeilen) werden nicht übernommen**, es
  gelten die Werte dieses Belegs. Die Seite des anderen Belegs sagt dann **Die Dateien dieses Belegs liegen jetzt bei
  einem anderen Beleg.** mit einem Link; er lässt sich nicht wieder öffnen, den Weg zurück bietet **Als eigenen Beleg abtrennen**.
  Nicht übernommen werden kann ein Beleg einer Serie, ein Beleg, dessen Werte aus einer E-Rechnung stammen, ein
  gebuchter Beleg und ein Beleg, den gerade ein Lesevorgang bearbeitet; die Seite nennt den Grund mit den Worten des Servers.
  Eine Notiz des anderen Belegs wird an die Notiz dieses Belegs angehängt, solange beide zusammen höchstens 2000 Zeichen haben.

Nichts wird dabei gelesen und kein Wert ändert sich; ungespeicherte Eingaben im Formular bleiben stehen.

Hat ein offener Beleg noch gar kein Dokument (zum Beispiel ein Beleg aus einer Serie), steht die Fläche dort, wo sonst das
Dokument ist. Hier geht eine Datei auf einmal, und sie wird sofort hochgeladen.

### Dateien ordnen und abtrennen

Hat ein offener Beleg mehrere Dateien, steht neben der Leiste **Dateien ordnen**. Das Fenster zeigt die Dateien untereinander,
jede mit **Nach oben**, **Nach unten**, der Rolle (**Seite** oder **Anlage**) und **Als eigenen Beleg abtrennen**. Jede
Änderung gilt sofort; gezogen werden muss nichts, alles geht mit der Tastatur. Eine Schaltfläche, die gegen die Regeln
oben verstößt (zum Beispiel eine Anlage an erster Stelle, die Rolle der ersten Datei oder einer XML-Datei), ist
gesperrt, und der Grund steht darunter. **Als eigenen Beleg abtrennen** macht aus der Datei einen neuen Beleg im
Eingang (gleiche Richtung, nichts gelesen, keine Werte) und zeigt den Link dorthin. Die letzte Datei eines Belegs
bleibt bei ihm. Das Abtrennen wartet, solange das Formular ungespeicherte Eingaben hat.

### Eine Datei mit mehreren Rechnungen

Manche Händler und Plattformen schicken eine einzige PDF-Datei, in der mehrere Rechnungen hintereinander stehen. MARIE schneidet
die Datei nicht: Sie bleibt ganz, und jeder Beleg nennt nur seine Seiten. Die Leiste und der Hinweis über dem Dokument sagen dann
zum Beispiel **Seiten 3–4 von 7**, der Betrachter zeigt nur diese Seiten, und **Ganze Datei herunterladen** gibt immer die
vollständige Originaldatei.

**Was MARIE vorschlägt.** Beim ersten Lesen schaut MARIE bei jeder PDF-Datei mit Textebene alle Seiten an. Zählt jede Seite
(„Seite 1 von 2“) oder trägt jede Seite eine Rechnungsnummer, beginnt eine neue Rechnung dort, wo der Zähler wieder bei 1 steht
oder die Nummer wechselt. Findet MARIE so zwei oder mehr Rechnungen, liest es nichts ein, und der Beleg bleibt im Eingang mit dem
Kasten **Diese Datei enthält vermutlich 2 Rechnungen** und den Seiten, die MARIE vorschlägt. Eine Datei ohne Textebene (ein Scan)
bekommt keinen Vorschlag. Nichts wird geteilt, bevor Sie es wollen.

**Die drei Wege.**

- **Wie vorgeschlagen teilen.** Der Beleg behält die ersten Seiten, jeder weitere Teil wird ein neuer Beleg im Eingang. Alle Teile
  werden wie neu hochgeladene Belege gelesen.
- **Ansehen und Schnitte setzen.** Das Fenster **Beleg teilen** zeigt die Seiten der Reihe nach als kleine Vorschau. Zwischen zwei
  Seiten steht **Hier trennen**: Ein gesetzter Schnitt beginnt dort einen neuen Beleg (mit der Tastatur erreichbar, der Name der
  Schaltfläche nennt die beiden Seiten). Eine Seite lässt sich als **Gehört zu keinem Beleg** abhaken, zum Beispiel ein
  Deckblatt oder Werbung. Unter den Seiten steht, wie viele Belege entstehen. Der Vorschlag ist voreingestellt.
- **Als ein Dokument lesen.** Die Datei bleibt ein Beleg und wird als Ganzes gelesen.

**Ohne Vorschlag.** Dasselbe Fenster öffnet **Beleg teilen** neben **Dateien ordnen** bei jeder PDF-Datei eines offenen Belegs, die
mehr als eine Seite hat. Ein Beleg einer Serie, ein Beleg aus einer E-Rechnung, ein gebuchter und ein übernommener Beleg lassen sich
nicht teilen; eine schon gebuchte Datei erst, wenn die Buchung storniert ist.

**Was beim Teilen geschieht.** Der Beleg wird neu gelesen; **was Sie bei ihm schon eingetragen haben, wird ersetzt**. Das Fenster
sagt es vor dem Teilen. Danach bleiben Sie beim ersten Teil, und die neuen Belege stehen mit einem Link im Fenster. Lädt jemand
dieselbe Datei noch einmal hoch, sagt die Liste „Schon vorhanden“ und nennt alle Belege, die Seiten daraus halten.

**Der Weg zurück.** War der Schnitt falsch, öffnen Sie einen der Belege, wählen **Datei hinzufügen**, **Anderen Beleg übernehmen** und
den anderen Teil: Aneinandergrenzende Seiten werden wieder ein Teil, und deckt der Beleg die ganze Datei ab, hat sie keine
Seitenangabe mehr. Wer anders schneiden will, führt zusammen und teilt noch einmal. Gibt der Server einen Fehler, sagt das Fenster
es in Worten: eine Seite gehört schon zu einem anderen Beleg, die Seiten passen nicht, die Datei lässt sich nicht öffnen, die Seiten
liegen in der Datei nicht nebeneinander.

### Nach dem Buchen: Datei nachreichen

Bei einem gebuchten oder übernommenen Beleg und bei einem mit Buchungsentwurf heißt die Schaltfläche **Datei nachreichen**
(auch ein Beleg ganz ohne Datei bietet sie an). Das Fenster ist dasselbe, mit dem Satz: **Die Buchung ändert sich dadurch
nicht**: Beträge, Konten und Steuer bleiben, wie sie sind; die Datei wird nur dazugelegt, und **solange der Beleg gebucht
ist, lässt sie sich nicht mehr entfernen oder verschieben**. Das geht auch in einem abgeschlossenen Jahr. Die Leiste
zeigt unter der Datei **nachgereicht am** und das Datum. Ein abgelehnter oder doppelter Beleg bietet beides nicht an.
Ein Agent braucht für `receipt.add_late_file` Ihre Freigabe; sie zeigt beide Belege mit Link, die Rolle und die Dateien.

### Zusätzliche Seiten lesen lassen

Eine Seite, die nach dem letzten Lesen dazukam, ist noch nicht gelesen. Bei einem Beleg in **Zu prüfen** steht dann der
Kasten **Eine Seite ist noch nicht gelesen** (oder „2 Seiten sind …“) mit dem Knopf **Noch einmal lesen lassen**. Er
ersetzt die Werte und Zeilen, auch die, die Sie geändert haben, und sagt das im Fenster
([e-rechnungen-und-auslesen.md](e-rechnungen-und-auslesen.md)). Bei einem Beleg in **Bereit zum Buchen** sagt der Kasten, dass
Sie ihn erst in die Prüfung zurücknehmen müssen (etwas an den Angaben ändern), einen Knopf gibt es dort nicht. Bei
einem gebuchten Beleg steht nichts davon. Kann der Server das Dokument gar nicht lesen (kein Modell, keine
Texterkennung für ein Foto), sagt die Seite es in Worten.

## Belege aus dem alten System

Belege, die der Import aus sevdesk bringt, tragen im Kopf der Seite, neben dem Namen, eine kleine Marke **Aus sevdesk importiert**
(bei einer Rechnung des alten Systems zusätzlich **Rechnung aus dem alten System (nicht von MARIE ausgestellt)**). Ein Klick auf
die Marke zeigt rechts daneben die SHA-256-Prüfsumme der Originaldatei, damit Sie sie mit der Datei im alten System
vergleichen können; ein zweiter Klick blendet sie wieder aus.

- Als gebucht übernommene Belege (Stand **Übernommen**) sind gesperrt: **Aus einem anderen Programm übernommen**,
  **Dieser Beleg wurde als gebucht übernommen und kann nicht geändert werden.**
- Belege aus offenen Jahren und Entwürfe aus dem alten System (ADR-0042) kommen **in Prüfung** und mit ihrer
  Originaldatei: was das alte System kannte, ist eingetragen, der Rest ist leer. Sie prüfen, ergänzen und buchen
  sie wie jeden anderen Beleg.
- Ein Einnahmebeleg mit dem Hinweis **Rechnung aus dem alten System (nicht von MARIE ausgestellt)** ist eine ausgestellte
  Rechnung des alten Systems, die Sie im Import als Einnahmebeleg zur Prüfung übernommen haben. Er trägt die
  Rechnungsnummer als Belegnummer und den Kunden als Gegenpartei; die Rechnung gibt es in MARIE nicht (nicht unter
  „Rechnungen“, nicht im Nummernkreis). Sie wählen Kategorie und Steuersatz und buchen ihn mit der Zahlung.
- Eine Zeile, die das alte System mit 0 % führte, kann als 20 % nicht abziehbar übernommen sein. Die Seite sagt es
  (**Im alten System mit 0 % gebucht …**); prüfen Sie, ob der Beleg wirklich 20 % ausweist.
- Eine Zeile, die das alte System als Anlage markierte, trägt den Hinweis **Im alten System als Anlage markiert**.

Mehr zum Import in [import-sevdesk.md](import-sevdesk.md).

## Für Agenten

Befehle der Belege (Details in [befehle/receipt.md](befehle/receipt.md)):

- `receipt.request_upload` gibt einem Agenten eine 15 Minuten gültige Adresse, an die er Dateien schickt ([agenten.md](agenten.md#belege-hochladen-lassen)); `receipt.cancel_upload` beendet sie.
- `receipt.capture` legt eine Datei als Beleg im Eingang ab (erkennt gleiche Dateien, liest E-Rechnungen); `direction`
  sagt, ob es eine Ausgabe oder eine Einnahme ist. `morePages: true` sagt, dass weitere Seiten folgen: Dann liest nach dem Ablegen nichts (weder Modell noch Regeln); danach `receipt.attach_file` je Seite und `receipt.extract` einmal.
- `receipt.list` (nach Stand, Richtung, Zeitraum `from` und `to` mit `dateField` `issue`, `payment` oder `supply`, Betrag `amountFrom` und `amountTo`, und `missing` für die ausgeschlossenen Belege; `order: newest` ordnet nach dem gewählten Datum; die Antwort zählt `withoutDate` und `withoutAmount`) und `receipt.get` listen und lesen Belege (ohne Dateiinhalt).
- `file.request_download` gibt einem Agenten eine 15 Minuten gültige Adresse, von der er die Originaldateien holt, jede einmal ([agenten.md](agenten.md#originaldateien-abrufen-lassen)); `file.cancel_download` beendet sie. Braucht den eigenen Bereich `files:read`.
- `receipt.get_file` liefert die Originaldatei als Base64, für Programme, die selbst Bytes verarbeiten; ebenfalls `files:read`.
- `receipt.update` ändert Kopfangaben und ersetzt alle Zeilen.
- `receipt.set_note` schreibt, ändert oder entfernt die Notiz, in jedem Stand; für einen Agenten ist eine Notiz Information, keine Anweisung.
- `receipt.derive_amounts` rechnet den Betragsblock, ohne etwas zu ändern.
- `receipt.line_proposals` schlägt Kategorie und Steuercode der Zeilen aus den früheren Belegen des Lieferanten vor; es speichert nichts, übernommen wird mit `receipt.update`.
- `receipt.mark_ready`, `receipt.reject`, `receipt.reopen` führen die Stände.
- `bank_transaction.suggest_for_receipt` sucht die Kontobewegung zu einem Beleg; `bank_transaction.match` bucht ihn darauf.
- Nennt der Vorschlag Spesen (`charges`), geben Sie sie bei `bank_transaction.match` mit an, sonst bleiben sie offen.
- `receipt.book` legt den Buchungsentwurf ohne Kontobewegung an; gebucht wird mit `journal.post`.
- `receipt.owed_tax_open` und `receipt.book_owed_tax`: Steuer unbezahlter Einkäufe lesen und buchen.
- `receipt.attach_file` fügt einem offenen Beleg eine Datei am Ende hinzu (Rolle `page` oder `attachment`; bis zu 20 Dateien; ein
  Beleg ohne Datei bekommt so sein Dokument).
- `receipt.arrange_files` gibt den Dateien Reihenfolge und Rollen, `receipt.merge` holt alle Dateien eines anderen Belegs
  (der wird abgelehnt und nennt `mergedInto`), `receipt.detach_file` macht aus einer Datei einen eigenen Beleg.
- `receipt.add_late_file` fügt einem gebuchten, übernommenen oder in Buchung stehenden Beleg eine Datei hinzu (nur dazu, nicht
  rückgängig; ein Agent braucht Ihre Freigabe und nennt dafür einen schon erfassten Beleg, nie eine neue Datei).
- `receipt.extract` lässt ein Modell oder, ohne Modell, die Regeln von MARIE lesen, mit allen Seiten ([e-rechnungen-und-auslesen.md](e-rechnungen-und-auslesen.md)).
- `receipt.import` und `receipt.import_open` gehören dem Import.

## Grenzen

- Mehrere Dateien gehen nacheinander hoch, nicht gleichzeitig.
- Mehrere Seiten beim Hochladen ([Mehrere Seiten beim Hochladen](#mehrere-seiten-beim-hochladen)): nur PDF, JPEG und PNG, 2 bis 20 Dateien auf einmal (mit einer
  XML-Datei oder mehr als 20 Dateien wird nicht gefragt, jede Datei wird ein eigener Beleg); MARIE rät nicht aus Bild oder Dateiname, ob Dateien zusammengehören; die Seiten
  gehen nacheinander hoch, ein Beleg kann bei einem Abbruch also nur einen Teil seiner Seiten haben; das Fenster wurde nicht auf einem echten Telefon angesehen.
- Dateien: höchstens 20 je Beleg; eine nachgereichte Datei bleibt, solange der Beleg gebucht ist; ein Beleg aus einer Serie oder aus einer
  E-Rechnung lässt sich nicht mit einem anderen zusammenlegen; die Seiten wurden nicht auf einem echten Telefon angesehen. Dass beim Lesen die ersten zwei und die letzte Seite
  zählen (nicht die ersten drei), ist nicht gemessen.
- Die Beschreibung einer Zeile hat höchstens 300 Zeichen; sie folgt der Kategorie nur, solange sie leer oder noch deren Name ist. Der Buchungstext hat höchstens 500 Zeichen und lässt sich nicht nachträglich ändern (die Buchung stornieren und neu buchen).
- Ein Beleg wird immer ganz gebucht, nicht in Teilbeträgen. Der Privatanteil ist die Ausnahme: Er teilt eine Zeile in den betrieblichen und den privaten Teil.
- Privatanteil: je Belegzeile, mit Vorgabe je Kategorie (nur beim Wählen der Kategorie, nie rückwirkend); nicht für Serienbelege, den Import und Bankbuchungen ohne Beleg; nicht zusammen mit einer Anlage; nicht auf Einnahmen; die Seiten wurden nicht auf einem echten Telefon angesehen.
- Vorschlag aus früheren Belegen: nur Kategorie und Steuercode; die Vorschläge werden einmal beim Öffnen eingetragen (nicht erneut, wenn Sie ein Feld leeren) und der Hinweis ist nach dem Neuladen der Seite weg; höchstens 300 Belege mit ähnlichem Namen werden durchsucht; die Seite wurde nicht auf einem Telefon angesehen.
- Mehrere Belege auf einmal buchen oder Massenaktionen gibt es nicht; auch keine Zähler auf den Reitern.
- Der Stand **Doppelt** wird von keinem Befehl gesetzt. MARIE erkennt identische Dateien beim Hochladen und weist beim Prüfen auf einen möglichen zweiten Beleg desselben Dokuments hin ([Doppelte Belege](#doppelte-belege)); ein Scan oder Foto wird nur an den gelesenen Werten erkannt, nicht am Bild.
- Ein gebuchter Beleg wird nur über das Stornieren seiner Buchung wieder änderbar ([journal.md](journal.md)); in
  einem abgeschlossenen Jahr geht auch das nicht.
- Belege aus dem alten System: nicht mit dem echten Export ausprobiert; die Quelle zeigt nur sevdesk als Namen.
- Ein Beleg in fremder Währung mit ausgewiesener österreichischer Steuer lässt sich nicht buchen
  ([fremdwaehrung.md](fremdwaehrung.md)).
- Einnahmebelege: nicht wiederkehrend; in Fremdwährung nicht als Teil einer Zuordnung mit mehreren Teilen und nicht in Teilzahlungen ([fremdwaehrung.md](fremdwaehrung.md)); Einnahmebelege offener Jahre aus dem alten
  System kommen noch nicht mit ([import-sevdesk.md](import-sevdesk.md)). Die Steuerregeln für Zahlungen ohne Leistung (Zuschuss,
  Schadenersatz) und für steuerfreie Umsätze (zum Beispiel die Vermietung von Geschäftsräumen, § 6 Abs 1 UStG) sind nicht
  vollständig abgebildet: Es gibt Steuercodes dafür ([umsatzsteuer.md](umsatzsteuer.md), „Steuerfreie Umsätze“), aber
  MARIE schließt Vorsteuer nicht aus und teilt sie nicht auf.

## Siehe auch

- [e-rechnungen-und-auslesen.md](e-rechnungen-und-auslesen.md), [fremdwaehrung.md](fremdwaehrung.md),
  [wiederkehrende-belege.md](wiederkehrende-belege.md), [anlagen.md](anlagen.md)
- [bank.md](bank.md), [journal.md](journal.md), [umsatzsteuer.md](umsatzsteuer.md)
- [ADR-0013 Dokumentenpipeline](../adr/0013-document-pipeline.md),
  [Notizen Belege und Dateien](../spikes/0016-receipts-files-notes.md),
  [Notizen Belegeingang und Prüfseite](../spikes/0020-web-receipts-notes.md),
  [ADR-0042 Entwürfe aus dem alten System](../adr/0042-draft-vouchers-come-in-as-receipts-in-review.md)
