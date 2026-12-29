# Bankabruf

Der Bankabruf holt die gebuchten Bewegungen eines Bankkontos automatisch bei Ihrer Bank ab, statt dass Sie
Kontoauszüge als Datei hochladen. Er ist optional: Das Einlesen von Dateien funktioniert unverändert weiter
([bank.md](bank.md)). Solange nichts eingetragen ist, ist der Abruf ausgeschaltet.

Es gibt zwei Wege. Sie können einen davon einrichten oder beide; jedes Bankkonto hängt an einem.

| | YAXI | Erste Connect |
|---|---|---|
| Für wen | Konten bei vielen Banken | Geschäftskonten bei Erste Bank und Sparkassen in Österreich |
| Weg der Daten | von der Bank durch die Server von YAXI | direkt von der Bank |
| Vertrag | mit YAXI | mit der Bank |
| Kosten | bis 1 000 Aufrufe im Monat kostenlos | EUR 15 im Monat je Konto (Auskunft der Bank, Dezember 2026); zum Ausprobieren kostenlos |
| Was Sie eintragen | Schlüssel-ID und Geheimnis | Zugangsdaten und ein Zertifikat, das nach einem Jahr abläuft |

MARIE liefert keine Zugangsdaten mit. Die Anmeldung bei der Bank geschieht auf der eigenen Seite Ihrer Bank; MARIE
sieht Ihre Anmeldedaten nie.

## Wo Sie es finden

- Der Schlüssel: **Einstellungen**, Gruppe **Bank und Belege**, Zeile **Bankabruf**, Adresse
  `/settings/bank-fetch`. Die Zeile ist nur sichtbar, wenn Sie den Schlüssel lesen dürfen
  (`bank_fetch_key:read`).
- Die Verbindung und der Abruf: auf der Seite **Bank** hinter der Schaltfläche **Verbindung zur Bank** oben auf
  der Seite, für das gewählte Bankkonto ([bank.md](bank.md)). Sie öffnet und schließt den Block darunter. Von
  selbst geöffnet ist er, wenn die Verbindung Sie braucht: Sie muss erneuert werden, die Zustimmung läuft bald ab
  oder ist abgelaufen, oder der Abruf ist pausiert. **Jetzt abrufen** steht oben auf der Seite, neben dieser
  Schaltfläche; der Block muss dafür nicht offen sein.
- Zum Verbinden gibt es außerdem einen Einstieg an jedem Bankkonto mit IBAN unter **Einstellungen**,
  **Bankkonten**, und im Schritt für die Bankkonten des Imports ([import-sevdesk.md](import-sevdesk.md)); nach
  der Bestätigung der Bank landen Sie auf der Seite **Bank**.
- Die Rückkehrseite von der Bank: `/bank/connection/return`.

## Schlüssel von YAXI eintragen

Die Seite **Bankabruf** hat zwei Abschnitte, **YAXI** und **Erste Connect**.

1. Legen Sie bei YAXI ein Konto an und erzeugen Sie dort einen Schlüssel. Beschränken Sie ihn im Portal von YAXI
   auf die Dienste Accounts, Balances und Transactions; MARIE verwendet keine anderen. Bis zu 1 000 Aufrufe im
   Monat sind bei YAXI kostenlos.
2. Öffnen Sie **Bankabruf einrichten**. Der Abschnitt **YAXI** sagt unter **Dem stimmen Sie damit zu**, was das bedeutet,
   unter anderem, dass YAXI keine Datenschutzerklärung für Bankdaten und keinen Auftragsverarbeitungsvertrag
   anbietet.
3. Tragen Sie **Schlüssel-ID** und **Geheimnis (Secret)** ein (der Text aus dem Portal von YAXI, Base64) und
   klicken Sie auf **Schlüssel speichern**.
4. MARIE ruft beim Speichern einmal YAXI auf, um den Schlüssel zu prüfen. Wird er abgelehnt, wird nichts
   gespeichert. Das Geheimnis wird verschlüsselt gespeichert und nie wieder angezeigt; die Seite zeigt danach
   **Geheimnis gespeichert**, die Schlüssel-ID und das Datum **Eingetragen am**.

**Schlüssel ersetzen** tauscht ihn aus. **Schlüssel entfernen** löscht das Geheimnis (nicht wiederherstellbar);
die Verbindungen zu den Banken bleiben bestehen, aber der Abruf der YAXI-Verbindungen, auch der zeitgesteuerte,
pausiert, bis wieder ein Schlüssel eingetragen ist (auf der Bankseite steht **Der Abruf ist pausiert**). Ändern dürfen den Schlüssel
nur Personen mit Zugriff auf die Einstellungen. Eine Installation für Entwickler kann statt der echten die
Integrationsumgebung von YAXI mit Demo-Banken ansprechen; die Seite weist dann darauf hin.

## Erste Connect einrichten

Erste Connect ist eine Schnittstelle der Erste Group für Geschäftskunden. Private Konten sind ausgeschlossen. Ob ein
**Sparkonto** geliefert wird, sagt die Bank nirgends: Die Beschreibung nennt nur Girokonten. Fragen Sie vor dem
Vertrag nach. Ohne Lieferung hilft das Erkennen von Umbuchungen
([bank.md](bank.md#umbuchungen-zwischen-eigenen-konten)).

**Bei der Bank** (<https://developers.erstegroup.com>):

1. Registrieren Sie sich und legen Sie mit **Create app** eine Anwendung an. Typ, Plattform und Sprache sind für MARIE
   ohne Bedeutung.
2. Öffnen Sie die Anwendung, klicken Sie auf **Connect to a Bank** und wählen Sie **Erste Group** (auch „Erste Group
   Bank“ genannt), **nicht** „Erste Bank und Sparkassen“. Unter „Erste Bank und Sparkassen“ gibt es nur die
   PSD2-Schnittstellen für lizenzierte Anbieter; Erste Connect gehört zur Erste Group, auch wenn Ihr Konto bei einer
   Sparkasse liegt.
3. Fügen Sie mit **Add APIs** nur **ErsteConnect Account Information** und **ErsteConnect Wallet** hinzu, nicht
   **ErsteConnect Payment Initiation**: MARIE löst keine Zahlungen aus.
4. Stellen Sie im Reiter **Scopes** jeden Eintrag auf **Optional**. Schalten Sie unter **Application Settings** OAuth2 ein
   und tragen Sie als Redirect-URL für Sandbox und Production `http://localhost` ein (MARIE verwendet sie nicht).
   Speichern Sie.
5. Klicken Sie im Reiter **Sandbox** auf **Generate Credentials**: Sie bekommen **Client-ID**, **Client-Secret** und
   **API-Key**. Weiter unten auf der Seite laden Sie das Zertifikat (`public-key-….pem`) und den privaten Schlüssel
   (`private-key-….key`) herunter.
6. Damit können Sie die Testumgebung (Sandbox) verwenden.
7. Für echte Konten brauchen Sie den Vertrag mit der Bank und ein eigenes, kostenloses Zertifikat (**Erste WAC**). Sie
   erzeugen es nicht in der Anwendung, sondern in Ihrer Organisation: **Administration Center**, Reiter
   **Certificates**, dort beim Hinzufügen eines Zertifikats **Generate a certificate**. Voraussetzung sind eine bestätigte
   E-Mail-Adresse und die Zwei-Faktor-Anmeldung in Ihrem Profil. **Speichern Sie den privaten Schlüssel, bevor Sie
   weiterklicken:** Das Portal behält ihn nicht und bietet ihn kein zweites Mal an. Ist das Zertifikat nicht gleich
   fertig, kommt eine E-Mail. Je Organisation gibt es nur ein gültiges.
8. Außerdem prüft die Bank Anwendungen, die nicht unter PSD2 laufen: Sie beschreiben im **Administration Center** den
   Zweck und warten auf die Freigabe. Danach erzeugen Sie im Reiter **Production** der Anwendung eigene Zugangsdaten; die
   der Testumgebung gelten dort nicht, ihr Zertifikat auch nicht.

**In MARIE**: Öffnen Sie **Einstellungen**, **Bankabruf**, Abschnitt **Erste Connect**, wählen Sie Testumgebung oder
Echtbetrieb und tragen Sie **Client-ID**, **Client-Secret** und **API-Key** ein. Für **Zertifikat** und **Privater
Schlüssel** wählen Sie jeweils die Datei (`.pem`, `.crt`, `.key`) oder fügen den Text in das Feld darunter ein; MARIE
zeigt nur den Dateinamen oder **Text eingefügt**, nie den Inhalt. Klicken Sie auf **Zugangsdaten speichern**. Beim Speichern prüft MARIE das Zertifikat und meldet sich einmal bei der
Bank an; klappt das nicht, wird nichts gespeichert und die Seite sagt, woran es liegt. Alles Geheime wird
verschlüsselt gespeichert und nie wieder angezeigt. Die Seite zeigt danach Umgebung, Client-ID, **Zertifikat gültig
bis** und **Eingetragen am**. Mit **Zugangsdaten ersetzen** tragen Sie alles neu ein (Umgebung und Client-ID sind
vorausgefüllt, die Geheimnisse nicht), mit **Zugangsdaten entfernen** löschen Sie sie.

Das Zertifikat gilt ein Jahr. Ab 30 Tagen vor dem Ende warnt die Seite; tragen Sie dann die Zugangsdaten mit dem
neuen Zertifikat noch einmal ein. Mit derselben Client-ID bleiben die Verbindungen erhalten. Wenn Sie die Zugangsdaten
**entfernen**, muss danach jede Verbindung einmal bei der Bank erneuert werden.

Die Testumgebung liefert erfundene Bewegungen auf erfundenen Konten. Verwenden Sie sie nur mit einer
Test-Installation, nie mit Ihrer echten Buchhaltung: Eingelesene Bewegungen lassen sich nur verwerfen, solange
nichts daran hängt.

## Eine Bank verbinden

Voraussetzung ist ein Bankkonto mit IBAN; die Verbindung wird über die IBAN zugeordnet. Ohne IBAN sagt die
Seite das und verweist auf die Bankkonten.

1. Auf der Seite **Bank** klicken Sie auf **Verbindung zur Bank** und im Block darunter auf **Bank verbinden**.
2. Im Dialog **Bank verbinden: …** suchen Sie die Bank (**Bank suchen**: Name, BIC oder Bankleitzahl, mindestens
   zwei Zeichen; jede Suche ist eine Anfrage an den Anbieter) und wählen sie mit **Diese Bank wählen**. Banken,
   bei denen die Anmeldedaten in der Anwendung verlangt werden, sind **Nicht verbindbar**; manche tragen den
   Hinweis **Beta**. Sind beide Wege eingerichtet, steht bei jeder Bank, über welchen sie läuft.
3. Stellen Sie **Abruf ab** ein: der erste Tag, für den der Abruf die Quelle ist. Vorgeschlagen wird der Tag nach
   dem Ende des zuletzt eingelesenen Kontoauszugs (oder das Nahtdatum, je nachdem, was später liegt), sonst heute.
   Kontoauszugsdateien gelten für die Tage davor, der Abruf für die Tage ab diesem Datum. Liegt das Datum mehr als
   90 Tage zurück, warnt der Dialog: Die Tage davor können nur als Datei kommen.
4. Klicken Sie auf **Weiter zur Bank**. Sie bestätigen den Zugriff auf der Seite Ihrer Bank und kehren
   zurück. Die Rückkehrseite wartet auf das Ergebnis (**Die Bank wird abgefragt …**, höchstens drei Minuten) und
   meldet **Bank verbunden** mit dem Beginn des Abrufs, oder **Die Verbindung ist nicht zustande gekommen** mit der
   Meldung der Bank. Verlangt die Bank noch eine Bestätigung, steht **Zur Bank**.

**Bei Erste Connect** führt die Bank Sie nicht zu MARIE zurück. Nach **Weiter zur Bank** steht deshalb der Link **Zur Bank
(neuer Tab)** da (beim Erneuern unter dem Knopf **Verbindung erneuern**). Er öffnet die Bank in einem neuen Tab, und
MARIE wartet im alten: **Melden Sie sich im neuen Tab bei der Bank an. MARIE wartet hier.** Wenn die Bank den Erfolg
meldet, schließen Sie ihren Tab; MARIE fragt sofort nach, sobald Sie zurück sind, und wartet höchstens 15 Minuten.
Danach steht **Die Zeit ist abgelaufen**: Verbinden oder erneuern Sie auf der Seite **Bank** noch einmal. Hat die Bank
den Zugriff schon bestätigt, gelingt das meist ohne neue Anmeldung. Ein weiteres Konto, das Sie bei derselben Anmeldung schon freigegeben haben, wird ohne die Bank verbunden.
Die Bank lässt höchstens zehn neue Konten in 30 Tagen zu.

Eine begonnene Verbindung lebt 15 Minuten im Speicher des Servers und gehört der Person, die sie begonnen hat; ein
Neustart des Servers bricht sie ab (**Die Verbindung war nicht mehr gültig …**, dann neu starten). Verbinden,
erneuern und beenden können nur Personen, keine Agenten.

## Abrufen

- **Jetzt abrufen** (oben auf der Seite **Bank**, solange die Verbindung aktiv ist) holt sofort die gebuchten
  Bewegungen. MARIE fragt ab fünf Tage vor der neuesten bereits
  abgerufenen Buchung, höchstens 89 Tage zurück, und legt nur Neues an. Das Ergebnis steht unter den Schaltflächen: **n neue
  Bewegungen**, **Keine neuen Bewegungen**, dazu **schon bekannt**, **noch nicht gebucht** (noch nicht gebuchte
  Einträge der Bank werden nicht übernommen) und **vor dem ersten Tag**. Hat MARIE nach Ihrer Einstellung selbst
  gebucht, steht dort auch, wie viel (**automatisch gebucht**, **Umbuchungen automatisch gebucht**, siehe
  [bank.md](bank.md#umbuchungen-zwischen-eigenen-konten)).
- Außerdem ruft der Server jede aktive Verbindung etwa alle zwölf Stunden von selbst ab. Nach einer Ablehnung
  wegen der Abrufgrenze der Bank (meist vier Abrufe am Tag ohne Ihre Anwesenheit) wartet er bis zum nächsten Tag
  (UTC), nach anderen Fehlern eine Stunde.
- Unter **Letzter Abruf** steht, wann und mit welchem Ergebnis der letzte Abruf lief, auch bei Fehlern
  (zum Beispiel **fehlgeschlagen, die Bank verlangt Ihre Bestätigung**).

Jeder Abruf mit neuen Bewegungen erscheint auf dem Reiter **Kontoauszüge** als Kontoauszug **Abruf von der
Bank**, Format **Abruf**, mit **Abgerufen** statt Hochgeladen. Die abgerufenen Rohdaten bleiben wie jeder Beleg
unveränderlich gespeichert. Verwerfen geht wie bei Dateien, solange nichts verknüpft ist; ein früherer Abruf lässt
sich erst verwerfen, wenn der spätere verworfen ist (**Ein späterer Abruf baut darauf auf …**).

Hinweise nach einem Abruf:

- Eine neue Bewegung gleicht einer gespeicherten in Datum, Betrag, IBAN der Gegenseite und Verwendungszweck: Sie
  wurde trotzdem gespeichert, weil die Bank sie unter einer neuen Referenz gesendet hat. Prüfen Sie die Liste.
- Der Saldo der Bank weicht vom Saldo ab, den MARIE aus dem letzten Kontoauszug und den gespeicherten Bewegungen
  errechnet. Das ist nur eine Warnung; eine Bewegung kann fehlen oder noch nicht gebucht sein.

## Ein Tag, eine Quelle

Ab dem Tag **Abruf ab** stammen die Bewegungen vom Abruf. Lesen Sie danach eine Datei ein, übernimmt MARIE nur,
was vor diesem Tag liegt; Bewegungen an Abruftagen werden nicht übernommen und gezählt (**An Abruftagen**, **Vom
Abruf abgedeckt**). Liegt die ganze Datei in dieser Zeit, steht **Nichts übernommen**. MARIE versucht nicht, dieselbe
Bewegung aus Datei und Abruf wiederzuerkennen. Zum Schließen einer Lücke (abgelaufene Zustimmung, mehr als 90
Tage Pause): Verbindung beenden, Dateien bis zu einem Tag einlesen, neu verbinden ab dem Tag danach.

## Zustimmung erneuern

Die Zustimmung bei Ihrer Bank gilt höchstens 180 Tage, bei Erste Connect bis zu dem Tag, den die Bank nennt
(**Zustimmung bis**). Vierzehn Tage vorher warnt die Seite
(**Die Zustimmung bei Ihrer Bank endet in n Tagen**), danach steht **Die Zustimmung bei Ihrer Bank ist
abgelaufen**. Verlangt die Bank vorher Ihre Bestätigung, steht **Die Verbindung muss erneuert werden**, und der
Abruf pausiert. **Verbindung erneuern** führt wieder zur Seite der Bank; die Verbindung bleibt dieselbe.
Kontoauszüge als Datei decken die Zeit dazwischen ab.

**Mehrere Konten bei derselben Bank über YAXI:** Eine neue Bestätigung bei der Bank kann die frühere ersetzen. MARIE
übernimmt sie deshalb auch für Ihre anderen Verbindungen zu dieser Bank, sofern die Bank deren Konten mitmeldet, und
zwar auch dann, wenn das neue Konto selbst nicht verbunden werden kann. Bei der anderen Verbindung steht dann unter
**Letzter Abruf**, dass sie erneuert wurde. Geben Sie bei der Bank deshalb immer alle Konten frei, die MARIE abrufen soll.

## Wenn das Verbinden über YAXI scheitert

Meldet YAXI beim Verbinden oder Erneuern einen Fehler, holt MARIE im Hintergrund das Diagnosearchiv dieses Aufrufs, das der
Support von YAXI für die Suche braucht. Es steht kurz danach unter **Einstellungen, Bankabruf** im Abschnitt **YAXI** bei
**Diagnosearchive für YAXI**. Die Liste sieht nur, wer den Schlüssel ändern darf, also die Inhaberin oder der Inhaber.

1. Versuchen Sie es zuerst später noch einmal: Störungen und Wartungen der Bank gehen meist vorüber.
2. Scheitert es weiter, klicken Sie beim neuesten Archiv auf **Herunterladen**.
3. Senden Sie die Datei unverändert an den Support von YAXI (support@yaxi.tech oder der Chat im Portal).

Fehlt ein Archiv in der Liste, laden Sie die Seite nach einer Minute neu. Wer den Server betreibt, findet den Grund im
Protokoll (Zeilen `[bank-yaxi]`) und kann alle Archive mit `deploy/marie yaxi-archives <Ordner>` herauskopieren
([betrieb.md](betrieb.md)).

Nur YAXI kann ein Archiv entschlüsseln. Es kann personenbezogene Daten enthalten; MARIE sendet es deshalb niemandem und
sichert es nicht im Backup. Archive, die älter als 30 Tage sind, und alle bis auf die 20 neuesten löscht MARIE beim nächsten
Archiv oder Start. Kein Archiv gibt es für den Abruf der Bewegungen selbst, wenn YAXI gar nicht geantwortet hat und wenn
Sie bei der Bank abgebrochen haben.

## Verbindung beenden

**Verbindung beenden** fragt nach dem **Letzten Tag des Abrufs**; ab dem Tag danach übernehmen wieder Dateien. Das
löscht die gespeicherten Verbindungsdaten und lässt sich nicht rückgängig machen: Zum erneuten Abruf verbinden
Sie die Bank neu. Beenden geht auch ohne eingetragenen Schlüssel. Eine beendete Verbindung steht weiter als
**Verbindung beendet, Abruf bis …** auf der Seite.

## Für Agenten

Siehe [befehle/bank_connection.md](befehle/bank_connection.md),
[befehle/bank_fetch_key.md](befehle/bank_fetch_key.md) und
[befehle/bank_erste_connect.md](befehle/bank_erste_connect.md).

- `bank_connection.list`: Verbindung je Bankkonto (Stand, Bank, Zustimmung bis, letzter Abruf) und ob ein
  Schlüssel eingetragen ist.
- `bank_connection.fetch`: jetzt abrufen. Ein Agent darf das; der Abruf zählt gegen die Grenze der Bank für
  Abrufe ohne Person.
- `bank_connection.search_banks`, `bank_connection.start`, `bank_connection.continue`,
  `bank_connection.renew`, `bank_connection.end`: Bank suchen, verbinden, fortsetzen, erneuern, beenden; nur für
  Personen (`end` und `renew` sind nicht rückgängig zu machen).
- `bank_fetch_key.get`, `bank_fetch_key.set`, `bank_fetch_key.remove`: Schlüssel lesen (ohne Geheimnis), eintragen,
  entfernen; nur für Personen. `bank_erste_connect.get`, `bank_erste_connect.set` und
  `bank_erste_connect.remove` tun dasselbe für die Zugangsdaten von Erste Connect.

## Grenzen

- Erste Connect wurde mit der Testumgebung der Bank ausprobiert, noch nie mit einem echten Konto. Die Anmeldeseite der
  Bank wurde dabei nicht durchlaufen.
- Wechseln Sie ein Konto von YAXI zu Erste Connect: Verbindung beenden, neu verbinden, **Abruf ab** auf den Tag nach dem
  letzten Tag stellen. Beide Wege geben derselben Bewegung verschiedene Kennungen.
- Bei einem Abruf, den Sie selbst auslösen, und beim Verbinden erfährt Erste Connect die IP-Adresse, von der Ihre
  Anfrage kam: Die Bank erkennt daran, dass Sie anwesend sind.

- Nie mit einer echten Bank im laufenden Betrieb über Tage erprobt; die Anbindung wurde mit der
  Integrationsumgebung und im Versuch mit einem echten Konto geprüft. Österreichische Banken führt YAXI als
  **Beta**. Ob die Bank dieselbe Referenz an einem anderen Tag wieder liefert, zeigt sich erst im Betrieb (dann
  erscheint der Hinweis auf eine mögliche Doppelte).
- Ein Abruf fragt ab fünf Tagen vor der neuesten Buchung, höchstens 89 Tage zurück; eine längere Pause lässt eine
  Lücke, die nichts meldet.
- Die Saldowarnung kann bei täglichen Dateien und einem Abruf am selben Tag um die Einträge dieses Tages daneben
  liegen.
- Tage zählt der Server in UTC, der Dialog in Ortszeit: Eine Verbindung zwischen Mitternacht Ortszeit und UTC
  schlägt einen ersten Tag vor, den der Server „morgen“ nennt, und der erste Abruf meldet **Keine neuen Bewegungen**.
- Wer den neuesten abgerufenen Kontoauszug verwirft, holt beim nächsten Abruf diese Tage erneut.
- Die Vorschau einer CSV-Datei zeigt die vom Abruf abgedeckten Bewegungen nicht vorab; die gespeicherten
  Rohdaten des Abrufs lassen sich nicht herunterladen.
- Der Aufruf bei YAXI läuft innerhalb der Transaktion des Befehls (Frist 45 Sekunden); höchstens drei solcher
  Aufrufe zugleich, geteilt mit E-Mail-Versand und Firmenabruf. Zwei Abrufe derselben Verbindung halten sich nur
  innerhalb eines Serverprozesses auseinander.
- Mehrere Konten mit einer gemeinsamen Zustimmung sind nur mit Tests geprüft, nicht mit einer echten Bank.
- Nicht ausprobiert: Erneuerung gegen eine echte Bank, die Seite **Bankabruf** auf dem Telefon.

## Siehe auch

- [bank.md](bank.md), [einstellungen.md](einstellungen.md), [betrieb.md](betrieb.md) (Betrieb des Abrufs),
  [import-sevdesk.md](import-sevdesk.md).
- [ADR-0032](../adr/0032-optional-fetch-of-bank-transactions-through-yaxi.md),
  [ADR-0077](../adr/0077-erste-connect-as-a-second-bank-fetch.md),
  [Notizen 0047](../spikes/0047-erste-connect-notes.md),
  [ADR-0031](../adr/0031-no-ebics-file-import-is-the-bank-connection.md),
  [Notizen 0040](../spikes/0040-yaxi-notes.md).
