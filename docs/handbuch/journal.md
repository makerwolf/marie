# Journal

Das Journal ist die Liste aller Buchungen. Jede Buchung hat Datum, Beschreibung und Zeilen auf Konten (Soll und
Haben), bei Umsatzsteuer mit Steuerangabe. Eine Buchung ist zuerst ein Entwurf; erst wenn sie gebucht wird, bekommt
sie eine lückenlose Nummer und kann nie wieder geändert werden. Fehler korrigiert man durch eine Stornobuchung,
nicht durch Ändern.

Wichtig vorweg: Buchungen entstehen auf den Seiten **Belege**, **Rechnungen** und **Bank**. Im Journal selbst
können Sie eine gebuchte Buchung **stornieren** (siehe unten). Manuelles Erfassen, Konten und Kategorien verwalten,
und die Prüfung der Protokollkette haben keinen Bildschirm (siehe unten, was nur über Agenten geht). Ein Jahr
schließen Sie auf der Seite [Jahr abschließen](jahresabschluss.md) ab.

## Wo Sie es finden

- Navigation: **Journal**; Tastatur: `g`, dann `j`. Adressen: `/journal` und `/journal/<id>`.
- Von anderen Seiten führen Links hierher: **Im Journal öffnen** (Bank), **Buchung öffnen** (Bewegung),
  **Buchung ansehen**, in der Umsatzsteuer die Buchungen hinter einer Kennzahl, auf der Seite **Privat** der
  Buchungstext.

## Die Liste

Anfangs stehen die Buchungen nach Buchungsdatum geordnet, die späteste zuerst ([sortieren](#die-liste-sortieren)), je 25; am Ende der Liste kommen die nächsten von selbst, **Weitere laden** holt sie auch. Spalten:
**Datum**, **Nr.**, **Beschreibung**, **Status**, **Betrag**; bei einem Beleg steht ein Link **Beleg ansehen**. Ein kleines Zeichen zeigt, dass es eine [Notiz](#notizen) gibt, zur Buchung selbst, zu ihrem Beleg oder zu ihrer Rechnung.

| Status | Bedeutung |
|---|---|
| **Entwurf** | Noch keine Nummer. Zählt in keinem Bericht und kann verworfen werden. |
| **Gebucht** | Festgeschrieben, mit Nummer. Unveränderlich. |
| **Storno** | Eine Gegenbuchung, die eine gebuchte Buchung spiegelt. |
| **Storniert** | Eine gebuchte Buchung, die eine Gegenbuchung aufgehoben hat. Sie bleibt stehen. |

Das Feld **Buchungen suchen** findet Buchungen nach Beschreibung, Nummer, Betrag (Soll-Summe), Notiz und den Notizen ihres Belegs und ihrer Rechnung; jedes Wort muss vorkommen,
Groß- und Kleinschreibung und Akzente zählen nicht. Die Suche gilt zusammen mit den Filtern und steht in der Adresse (`q`).

Der Filter **Anzeigen** hat **Alle**, **Gebucht** und **Entwurf**. Darüber steht die Zeile mit der Schaltfläche **Filter** (ADR-0055); der Filter **Anzeigen** sitzt rechts in ihr. Sie hat den **Zeitraum**
(dieser oder letzter Monat, dieses oder letztes Quartal oder Jahr, ein bestimmter Monat oder ein bestimmtes
Quartal, **Alle Zeiträume**, **Benutzerdefiniert**; es zählt das **Buchungsdatum** der Buchung) und hinter **Filter** den
**Betrag von** und **Betrag bis** sowie **Mit offener Rückfrage**. Der Betrag ist die Soll-Summe der Buchung, ohne Vorzeichen, beide Grenzen gelten
mit; eine Buchung in einer Fremdwährung wird in ihrer Währung verglichen, ohne Umrechnung (die Seite sagt das).
Eine Richtung gibt es hier nicht: Eine Buchung hat Soll und Haben. Zeitraum und Betrag stehen in der Adresse und
gelten zusammen mit dem Status; jeder gesetzte Filter ist ein Chip mit „×“, **Alle Filter entfernen** nimmt alle weg.
Bleibt die Liste wegen der Filter leer, sagt sie das, statt die Wege zu den ersten Buchungen zu erklären. Ohne Buchungen erklärt die Seite die Wege, auf
denen Buchungen entstehen: einen Beleg buchen, die Freigabe eines Agenten, den Import früherer Jahre.

### Die Liste sortieren

Die Spaltenköpfe **Datum**, **Nr.**, **Beschreibung** und **Betrag** sind Schaltflächen; nach **Status** lässt sich nicht sortieren,
dafür gibt es den Filter **Anzeigen**. Auf einem schmalen Bildschirm stehen die Schaltflächen über den Zeilen nach „Sortieren nach“.
Ein Klick sortiert danach: **Beschreibung** aufsteigend (A bis Z), **Datum**, **Nr.** und **Betrag** absteigend (spätestes, höchste und
größter zuerst). Ein zweiter Klick kehrt die Richtung um; ein Pfeil zeigt, wonach und wie herum sortiert ist. Entwürfe haben noch keine
Nummer und stehen beim Sortieren nach **Nr.** am Ende. Der Betrag ist die Soll-Summe ohne Vorzeichen, Fremdwährungen ohne
Umrechnung. Die Wahl steht in der Adresse (`sort` und `order`) und bleibt beim Filtern erhalten.

## Eine Buchung ansehen

Die Seite einer Buchung heißt **Buchung n** (oder **Entwurf**) und zeigt:

- **Datum**, **Status** und **Herkunft**: **Manuell erfasst**, **Zuordnung**, **Beleg**, **Dokument**,
  **Anlagevermögen**, **Eröffnungsbuchung** oder **Import**. Bei einem Beleg führt **Beleg öffnen** zu ihm, bei
  einer Rechnung **Rechnung ansehen**.
- **Bankkonto**, **Kontobewegung** (Tag und Betrag, mit Link zur Bankseite) und **Buchungstext der Bank**, wenn die Buchung ein Bankkonto
  bewegt. Deckt sie nur einen Teil der Kontobewegung, steht der Betrag dabei, der offen bleibt. Ist sie mit keiner Bewegung verknüpft, steht
  das hier.
- **Gebucht am** und bei einem Storno den Link **Ursprüngliche Buchung ansehen**. Bei einer stornierten Buchung
  steht **Storniert durch** mit dem Link **Stornobuchung ansehen**.
- Oben auf der Seite die Schaltfläche **Stornieren** (siehe unten, wann sie fehlt).
- Die **Buchungszeilen** mit **Konto** (der Name, der Schlüssel als Tooltip), **Soll**, **Haben**, **Steuer**
  (**Bemessung**, **Steuer**, **Steuerpunkt**) und einer Summe je Währung. Bei einem Betrag in fremder Währung
  steht der Betrag des Belegs daneben (siehe [fremdwaehrung.md](fremdwaehrung.md)).
- Unter den Zeilen, über den **Rückfragen**, die **Notiz** zur Buchung und die Notizen ihrer Belege und Rechnungen ([Notizen](#notizen)).
- **Technische Angaben (für den Support)**: Schlüssel der Buchung und der Zeilen.

Ist die Buchung durch einen eingereichten Umsatzsteuer-Zeitraum gesperrt, steht darüber ein Hinweis
(**Gesperrt durch eine eingereichte Umsatzsteuervoranmeldung**, bei einem in einem anderen System eingereichten
Zeitraum **Gesperrt: in einem anderen System eingereicht**) mit dem Link **Zum Zeitraum …**. Eine gebuchte Buchung
mit Umsatzsteuer in diesem Zeitraum lässt sich dann nicht stornieren, und ein Entwurf nicht festschreiben, bis Sie
unter **Umsatzsteuer** eine Korrektur beginnen ([umsatzsteuer.md](umsatzsteuer.md)).

## Notizen

Zu einer Buchung, einem Beleg, einer Rechnung, einem Angebot und einer Kontobewegung können Sie eine Notiz schreiben: einen freien Text
für sich, höchstens 2000 Zeichen, auch mit mehreren Zeilen. **Notiz hinzufügen** öffnet das Feld, **Speichern** (oder `Strg`/`Cmd` und `Enter`) sichert sie, **Ändern**
öffnet sie wieder, **Notiz entfernen** löscht sie.

Die Notiz steht unten auf der Seite, über den **Rückfragen**. Gibt es eine, steht neben der Überschrift ein kleines Zeichen: Ein Klick führt
zur Notiz, und wenn die Maus darauf zeigt, erscheint ihr Text.

- **Jederzeit änderbar.** Die Notiz ist kein Teil der Buchung. Sie lässt sich auch bei einer gebuchten oder stornierten Buchung ändern, in
  einem eingereichten Umsatzsteuer-Zeitraum und in einem abgeschlossenen Jahr. An den Büchern ändert sie nichts.
- **Die Notizen des Belegs und der Rechnung stehen auch bei der Buchung.** Die Seite der Buchung zeigt sie als **Notiz zum Beleg** und
  **Notiz zur Rechnung** unter der eigenen Notiz. Geändert werden sie dort, wo sie hingehören: **Im Beleg ändern** und **In der Rechnung
  ändern** führen hin.
- **Wer sie sieht.** Alle mit Zugang zu Ihrem MARIE, auch die Steuerberatung, und verbundene Agenten. Sie wird nie gedruckt und nie
  verschickt. Für ein Gespräch mit der Steuerberatung sind die [Rückfragen](rueckfragen.md) da.
- **Was entfernt ist, ist weg.** Das Protokoll hält fest, wer wann eine Notiz geschrieben oder entfernt hat und wie lang sie war, nicht
  ihren Text.
- Hat inzwischen jemand anderer die Notiz geändert, sagt MARIE das und zeigt den neueren Text; Ihrer bleibt im Feld.
- Wird ein Entwurf verworfen, geht seine Notiz mit; ebenso bei den Bewegungen eines verworfenen Kontoauszugs. Die Notizen des Belegs und
  der Rechnung bleiben. Eine Stornobuchung übernimmt die Notiz nicht, sie bleibt bei der ursprünglichen Buchung.

## Entwurf buchen oder verwerfen

Der Entwurf wird dort gebucht oder verworfen, wo er entstanden ist:

- Bank: unter **Verknüpfte Buchungen** die Schaltflächen **Buchen** und **Verwerfen** ([bank.md](bank.md)).
- Belege: im Dialog zum Buchen eines Belegs ([belege.md](belege.md)).
- Rechnungen: bei einer ausgestellten Rechnung für die Zahlung ([rechnungen.md](rechnungen.md)).

Die Buchung der Zahlung einer Rechnung aus einem abgeschlossenen, importierten Jahr nennt auf ihrer Seite
**Rechnung aus dem Archiv** mit Link zur Rechnung ([rechnungen.md](rechnungen.md#das-archiv-rechnungen-abgeschlossener-jahre)).

Buchen braucht das Recht `ledger:post`, Verwerfen `ledger:write`. Ein Agent legt Entwürfe an; sein Antrag zum
Festschreiben (`journal.post`) oder Stornieren (`journal.reverse`) erscheint auf der Seite **Freigaben**, wo eine
Person ihn prüft ([agenten.md](agenten.md)).

## Fehler korrigieren: Storno statt Ändern

Eine gebuchte Buchung kann nicht geändert oder gelöscht werden. Stattdessen wird sie storniert: MARIE bucht eine
Gegenbuchung, die alle Beträge spiegelt, mit Verweis auf das Original. Die ursprüngliche Buchung bleibt
stehen. Gutschrift, Skonto und Rückzahlung sind keine Stornos, sondern eigene Buchungen mit negativen Beträgen, die
in den Zeitraum der Änderung fallen (siehe [ADR-0021](../adr/0021-tax-period-of-corrections.md)).

### So stornieren Sie eine Buchung

1. Öffnen Sie die Buchung im Journal (oder über einen Link, zum Beispiel **Buchung im Journal ansehen** beim Beleg).
2. Klicken Sie oben auf **Stornieren**. Mit der Befehlspalette geht es auch: **Diese Buchung stornieren**.
3. Der Dialog **Buchung stornieren?** erklärt: Die Buchung bleibt stehen, es entsteht eine Gegenbuchung, gelöscht
   wird nichts. Er zeigt:
   - **Die Gegenbuchung**: ihre Zeilen mit umgedrehten Beträgen. Sie bekommt das Datum der Buchung; ein anderes Datum
     lässt sich nicht wählen. Bei Umsatzsteuer steht dort, in welchem Zeitraum die Gegenbuchung zählt: im Zeitraum der
     ursprünglichen Buchung (aus den Steuerangaben der Organisation berechnet). Hat die Buchung keine
     Umsatzsteuer, steht, dass sich keine Voranmeldung ändert.
   - **Was sich dadurch ändert**: was an der Buchung hängt und mit zurückgenommen wird (Tabelle unten), oder dass
     nichts verknüpft ist. Fasst die Buchung mehrere Dinge zusammen (etwa eine Zahlung und eine Gebühr), werden sie
     gemeinsam zurückgenommen. Fehlt Ihnen das Recht, einen Bereich zu sehen (Belege, Rechnungszahlungen,
     Bankbewegungen), sagt der Dialog das und dass Betroffenes dort mit zurückgenommen wird.
   - **Grund (freiwillig)**: ein Text, der in der Beschreibung der Gegenbuchung steht („Storno: <Beschreibung> –
     <Grund>“).
4. Klicken Sie auf **Buchung stornieren**. Danach steht **Die Buchung ist storniert.** mit dem Link **Stornobuchung
   ansehen**.

Danach zeigt die ursprüngliche Buchung den Status **Storniert** und **Storniert durch**; die Gegenbuchung hat den
Status **Storno**. Beide bleiben sichtbar, ihre Wirkung hebt sich auf.

Die Schaltfläche **Stornieren** sehen nur Personen mit dem Recht `ledger:post`. Sie fehlt bei einem Entwurf (den
verwerfen Sie stattdessen), bei einer Stornobuchung und bei einer Buchung, die schon storniert ist.

### Was an der Buchung hängt

| Hängt an der Buchung | Was das Stornieren daraus macht |
|---|---|
| Ein gebuchter Beleg | Der Beleg ist wieder „bereit“. Sie können ihn ändern und neu buchen ([belege.md](belege.md)). |
| Eine Anlage (aus einer Belegzeile) | Die Anlage steht danach als **Storniert** im Anlagenverzeichnis. Buchen Sie den Beleg wieder, entsteht eine neue Anlage ([anlagen.md](anlagen.md)). |
| Die Zahlung auf eine Rechnung | Die Zahlung wird zurückgenommen; der Dialog nennt den Stand der Rechnung danach. Haben Sie das Geld wirklich zurücküberwiesen, erfassen Sie stattdessen auf der Rechnung eine Rückzahlung ([rechnungen.md](rechnungen.md)). |
| Die Rückzahlung auf eine Rechnung | Die Rückzahlung wird zurückgenommen, die Zahlung zählt wieder. |
| Eine verknüpfte Bankbewegung | Die Bewegung ist wieder offen. Die Verknüpfung bleibt als Verlauf sichtbar ([bank.md](bank.md)). |
| Die Abschreibung eines Jahres | Das Jahr ist wieder „geplant“ und lässt sich neu buchen. |

### Wenn das Stornieren nicht geht

Dann steht im Dialog **Diese Buchung lässt sich so nicht stornieren:** mit dem Grund, und die Schaltfläche
**Buchung stornieren** fehlt. Es ändert sich nichts.

| Sie lesen | Was es heißt, was Sie tun |
|---|---|
| Nur eine gebuchte Buchung kann storniert werden. | Ein Entwurf wird verworfen, nicht storniert. |
| Das ist selbst eine Stornobuchung. | Eine Stornobuchung lässt sich nicht noch einmal stornieren. Soll die ursprüngliche Buchung wieder gelten, erfassen Sie sie neu. Der Link **Ursprüngliche Buchung ansehen** führt zu ihr. |
| Diese Buchung ist schon storniert. | Es gibt **Stornobuchung ansehen**. Eine Buchung lässt sich nur einmal stornieren. |
| Das Jahr <Jahr> ist abgeschlossen. | In ein abgeschlossenes Jahr kann nichts mehr gebucht werden, auch keine Gegenbuchung. In MARIE gibt es dafür keinen weiteren Schritt. Bei einem aus dem alten System als fertig gebucht übernommenen Jahr sagt der Dialog das dazu. |
| Die Gegenbuchung hätte Umsatzsteuer im Zeitraum … Dieser Zeitraum ist seit … als eingereicht markiert. | Starten Sie unter **Umsatzsteuer** die Korrektur für den Zeitraum ([umsatzsteuer.md](umsatzsteuer.md)), danach können Sie stornieren. Wurde der Zeitraum in einem anderen System eingereicht, nehmen Sie den Eintrag beim Zeitraum zurück. |
| Für die Anlage „…“ ist Abschreibung gebucht. | Stornieren Sie zuerst die genannten Abschreibungsbuchungen (der Dialog verlinkt sie), danach diese Buchung. |
| Die Anlage „…“ ist ausgeschieden. | Nehmen Sie zuerst auf der Seite der Anlage das Ausscheiden zurück ([anlagen.md](anlagen.md)). |
| Die Zahlung wurde schon an den Kunden zurückgezahlt. | Stornieren Sie zuerst die Buchung der Rückzahlung, danach die Zahlung. |
| Die Anzahlungsrechnung ist mit einer Schlussrechnung abgerechnet. | Solange die Schlussrechnung die Anzahlung verrechnet, bleibt die Zahlung stehen ([anzahlungs-und-schlussrechnungen.md](anzahlungs-und-schlussrechnungen.md)). |
| Die Rechnung ist schon storniert. Ihre Rückzahlung lässt sich deshalb nicht mehr stornieren. | Die Rückzahlung bleibt stehen. |

Mehrere Gründe können zugleich gelten; beim Stornieren nennt die Datenbank den ersten, auf den sie trifft.

### Buchungen mit eigenem Weg zurück

Bei diesen Buchungen zeigt der Dialog statt der Vorschau **Dafür gibt es einen eigenen Weg**; einzeln stornieren
lassen sie sich nicht:

- Buchungen des Ausscheidens einer Anlage: auf der Seite der Anlage **Ausscheiden rückgängig machen**
  ([anlagen.md](anlagen.md)).
- Die Eröffnungsbuchung einer übernommenen Anlage: auf der Seite der Anlage **Übernahme zurücknehmen**.
- Eröffnungsbuchungen: setzen Sie den Betrag unter **Eröffnungssalden** neu ([eroeffnung.md](eroeffnung.md)).

### Was nicht geht

- Ein Datum wählen: Die Gegenbuchung hat immer das Datum des Originals und zählt in dessen Umsatzsteuer-Zeitraum.
- Ein Storno stornieren.
- Ein abgeschlossenes Jahr korrigieren: In MARIE hat es keinen nächsten Schritt, kein Befehl öffnet es wieder. Ob
  ein Fehler in einem abgeschlossenen Jahr im offenen Jahr berichtigt werden darf, ist eine offene Frage an die
  Steuerberatung (Q-71 in [TAX_ADVISOR_QUESTIONS.md](../TAX_ADVISOR_QUESTIONS.md)).
- Das Lösen einer Verknüpfung auf der Bankseite storniert nichts. Wie eine Rechnung storniert wird, steht auf
  [rechnungen.md](rechnungen.md).

## Konten und Kategorien

Die Konten (der Kontenplan) bilden die Kategorien, die Sie bei Belegen wählen. Einen Kontenplan für Österreich
installiert der geführte Start zusammen mit den Steuerangaben (`chart.install_country_template`); er enthält die
Konten mit Standard-Steuercode und die Kategorien des Landes. Konten werden nie gelöscht, nur stillgelegt. Das
Konto für Säumniszuschläge und Stundungszinsen zur Umsatzsteuer lässt sich nicht stilllegen. Es gibt in der
Weboberfläche keine Seite zum Anlegen, Umbenennen oder Stilllegen von Konten; das geht über Agenten
(`account.create`, `account.set_active`). Die Seite **Einstellungen, Kategorien** zeigt die Ausgabenkategorien und ändert die
Vorgabe für den Privatanteil und die Zuordnung zum Jahresabschluss ([einstellungen.md](einstellungen.md)). Ein bestehender Kontenplan bekommt neue Vorgaben nur, wenn
`chart.install_country_template` erneut läuft; nichts startet das von selbst.

## Jahr abschließen und Protokoll prüfen

Das **Jahr abschließen** hat eine eigene Seite ([Jahresabschluss](jahresabschluss.md), mit Liste, Dialog und dem Satz, dass es kein Zurück gibt); die Protokollprüfung hat keinen Bildschirm:

- **Geschäftsjahr abschließen** (`fiscal_year.close`, `fiscal_year.close_check`): Danach kann nichts mehr in das Jahr gebucht werden, und es
  öffnet sich nie wieder. Ein Jahr kann als aus einem anderen System übernommen markiert werden; MARIE zeigt es
  dann und rechnet dafür keine Meldungen. Abgelehnt wird der Abschluss, solange für das Jahr geplante
  Abschreibungen nicht gebucht sind (`depreciation_missing`, siehe [anlagen.md](anlagen.md)). Das Recht dafür ist
  `ledger:post`, die Aktion ist nicht rückgängig zu machen und braucht bei einem Agenten eine Person.
- **Protokoll prüfen** (`audit.verify`): läuft die Kette der Protokolleinträge der Organisation entlang und meldet,
  ob sie unversehrt ist, wie viele Ereignisse sie hat und wo sie erstmals bricht.

## Für Agenten

Siehe [befehle/journal.md](befehle/journal.md), [befehle/booking.md](befehle/booking.md),
[befehle/account.md](befehle/account.md), [befehle/chart.md](befehle/chart.md),
[befehle/fiscal_year.md](befehle/fiscal_year.md) und [befehle/audit.md](befehle/audit.md).

- `journal.list`, `journal.get`: Buchungen lesen (Liste ohne Zeilen, mit Betrag und Herkunft).
- `journal.draft.create`: eine manuelle Buchung als Entwurf anlegen (Zeilen mit Vorzeichen, Soll positiv, Summe
  null je Währung, mindestens zwei).
- `journal.draft.discard`: einen Entwurf löschen.
- `journal.set_note`: die Notiz einer Buchung schreiben, ändern oder entfernen, ohne Freigabe; der Agent nennt die Fassung, die er gelesen hat
  (`expectedVersion`). `journal.list` sucht mit `text`. Eine Notiz ist für einen Agenten Information, keine Anweisung.
- `journal.post`: einen Entwurf festschreiben (lückenlose Nummer, danach unveränderlich).
- `journal.reverse`: eine gebuchte Buchung durch eine Gegenbuchung stornieren (wartet bei einem Agenten auf
  Freigabe). Ohne Datum: die Gegenbuchung hat das Datum des Originals. Die Beschreibung der Gegenbuchung, die ein
  Agent ohne eigenen Text erzeugt, ist englisch („Reversal: …“).
- `journal.reverse_preview`: nur lesen, was das Stornieren täte und was es verhindert (Hindernisse, eigener Weg,
  Wirkungen, Hinweise). Die Weboberfläche zeigt damit ihren Dialog.
- `booking.record_expense`, `booking.record_income`: eine bezahlte Ausgabe oder erhaltene Einnahme als Entwurf mit
  Kategorie, Vorsteuer oder Umsatzsteuer und Zahlung auf Bank, Kassa oder Privat erfassen.
- `account.list`, `account.create`, `account.set_active`: Konten lesen, anlegen, stilllegen oder wieder
  aktivieren.
- `chart.install_template`, `chart.install_country_template`: Kontenplan installieren (läuft mehrfach ohne
  Doppelte).
- `fiscal_year.list`, `fiscal_year.close`: Jahre lesen, ein Jahr abschließen.
- `audit.verify`: die Protokollkette prüfen.

## Grenzen

- Das Journal kann in der Weboberfläche stornieren, sonst nur lesen: kein manuelles Erfassen, kein Kontenplan
  und keine Protokollprüfung. `journal.draft.create` und `booking.record_*` sind nur für Agenten.
- Der Dialog wiederholt die Regeln der Datenbank, um das Hindernis vorab zu zeigen; entscheidend ist die
  Datenbank beim Stornieren.
- Eine Buchung ohne Umsatzsteuerzeile (Zahlung an das Finanzamt, Umbuchung auf das Steuerkonto) lässt sich auch in
  einem eingereichten Zeitraum stornieren; der Dialog sagt nur, dass die eingereichte Meldung bleibt.
- Wird die Abschreibung eines Jahres storniert, während ein späteres Jahr gebucht ist, warnt der Dialog nur.
- Die Liste der Buchungen eines Belegs kennzeichnet ein storniertes Original nicht.
- Auf dem Telefon lässt sich die Zeilentabelle des Dialogs seitlich verschieben.
- Auf dem lokalen Server hat der Eigentümer das Stornieren noch nicht ausprobiert.
- Die Suche sieht nicht in Konten, Lieferanten oder den Text der Bank; danach suchen Sie unter **Belege** und **Bank**.
- Notizen stehen nicht im Übergabepaket; je Sache gibt es eine, ohne frühere Fassungen.
- Eine Neuinstallation der Kategorienvorgaben in einem bestehenden Kontenplan läuft nicht von selbst.

## Siehe auch

- [umsatzsteuer.md](umsatzsteuer.md), [bank.md](bank.md), [belege.md](belege.md), [rechnungen.md](rechnungen.md),
  [anlagen.md](anlagen.md), [eroeffnung.md](eroeffnung.md), [privat.md](privat.md).
- [ADR-0009](../adr/0009-ledger-ready-entry-model.md), [ADR-0021](../adr/0021-tax-period-of-corrections.md),
  [Notizen zur Meldung 0015](../spikes/0015-filings-notes.md) (Sperre der Periode).
