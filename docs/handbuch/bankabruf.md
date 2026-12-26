# Bankabruf

Der Bankabruf holt die gebuchten Bewegungen eines Bankkontos automatisch bei Ihrer Bank ab, statt dass Sie
Kontoauszüge als Datei hochladen. Er läuft über den Anbieter YAXI und ist optional: Das Einlesen von Dateien
funktioniert unverändert weiter ([bank.md](bank.md)). Ohne eingetragenen Schlüssel ist der Abruf ausgeschaltet.

Die Bankdaten laufen dabei von Ihrer Bank durch die Server von YAXI zu MARIE. Sie brauchen dafür ein eigenes Konto
bei YAXI; der Vertrag besteht zwischen Ihnen und YAXI, MARIE liefert keinen Schlüssel mit. Die Anmeldung bei der
Bank geschieht auf der eigenen Seite Ihrer Bank; MARIE sieht Ihre Anmeldedaten nie.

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

## Schlüssel eintragen

1. Legen Sie bei YAXI ein Konto an und erzeugen Sie dort einen Schlüssel. Beschränken Sie ihn im Portal von YAXI
   auf die Dienste Accounts, Balances und Transactions; MARIE verwendet keine anderen. Bis zu 1 000 Aufrufe im
   Monat sind bei YAXI kostenlos.
2. Öffnen Sie **Bankabruf einrichten**. Die Seite sagt unter **Dem stimmen Sie damit zu**, was das bedeutet,
   unter anderem, dass YAXI keine Datenschutzerklärung für Bankdaten und keinen Auftragsverarbeitungsvertrag
   anbietet.
3. Tragen Sie **Schlüssel-ID** und **Geheimnis (Secret)** ein (der Text aus dem Portal von YAXI, Base64) und
   klicken Sie auf **Schlüssel speichern**.
4. MARIE ruft beim Speichern einmal YAXI auf, um den Schlüssel zu prüfen. Wird er abgelehnt, wird nichts
   gespeichert. Das Geheimnis wird verschlüsselt gespeichert und nie wieder angezeigt; die Seite zeigt danach
   **Geheimnis gespeichert**, die Schlüssel-ID und das Datum **Eingetragen am**.

**Schlüssel ersetzen** tauscht ihn aus. **Schlüssel entfernen** löscht das Geheimnis (nicht wiederherstellbar);
die Verbindungen zu den Banken bleiben bestehen, aber der Abruf, auch der zeitgesteuerte, pausiert, bis wieder
ein Schlüssel eingetragen ist (auf der Bankseite steht **Der Abruf ist pausiert**). Ändern dürfen den Schlüssel
nur Personen mit Zugriff auf die Einstellungen. Eine Installation für Entwickler kann statt der echten die
Integrationsumgebung von YAXI mit Demo-Banken ansprechen; die Seite weist dann darauf hin.

## Eine Bank verbinden

Voraussetzung ist ein Bankkonto mit IBAN; die Verbindung wird über die IBAN zugeordnet. Ohne IBAN sagt die
Seite das und verweist auf die Bankkonten.

1. Auf der Seite **Bank** klicken Sie auf **Verbindung zur Bank** und im Block darunter auf **Bank verbinden**.
2. Im Dialog **Bank verbinden: …** suchen Sie die Bank (**Bank suchen**: Name, BIC oder Bankleitzahl, mindestens
   zwei Zeichen; jede Suche ist eine Anfrage an den Anbieter) und wählen sie mit **Diese Bank wählen**. Banken,
   bei denen die Anmeldedaten in der Anwendung verlangt werden, sind **Nicht verbindbar**; manche tragen den
   Hinweis **Beta**.
3. Stellen Sie **Abruf ab** ein: der erste Tag, für den der Abruf die Quelle ist. Vorgeschlagen wird der Tag nach
   dem Ende des zuletzt eingelesenen Kontoauszugs (oder das Nahtdatum, je nachdem, was später liegt), sonst heute.
   Kontoauszugsdateien gelten für die Tage davor, der Abruf für die Tage ab diesem Datum. Liegt das Datum mehr als
   90 Tage zurück, warnt der Dialog: Die Tage davor können nur als Datei kommen.
4. Klicken Sie auf **Weiter zur Bank**. Sie bestätigen den Zugriff auf der Seite Ihrer Bank und kehren
   zurück. Die Rückkehrseite wartet auf das Ergebnis (**Die Bank wird abgefragt …**, höchstens drei Minuten) und
   meldet **Bank verbunden** mit dem Beginn des Abrufs, oder **Die Verbindung ist nicht zustande gekommen** mit der
   Meldung der Bank. Verlangt die Bank noch eine Bestätigung, steht **Zur Bank**.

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

Die Zustimmung bei Ihrer Bank gilt höchstens 180 Tage (**Zustimmung bis**). Vierzehn Tage vorher warnt die Seite
(**Die Zustimmung bei Ihrer Bank endet in n Tagen**), danach steht **Die Zustimmung bei Ihrer Bank ist
abgelaufen**. Verlangt die Bank vorher Ihre Bestätigung, steht **Die Verbindung muss erneuert werden**, und der
Abruf pausiert. **Verbindung erneuern** führt wieder zur Seite der Bank; die Verbindung bleibt dieselbe.
Kontoauszüge als Datei decken die Zeit dazwischen ab.

## Verbindung beenden

**Verbindung beenden** fragt nach dem **Letzten Tag des Abrufs**; ab dem Tag danach übernehmen wieder Dateien. Das
löscht die gespeicherten Verbindungsdaten und lässt sich nicht rückgängig machen: Zum erneuten Abruf verbinden
Sie die Bank neu. Beenden geht auch ohne eingetragenen Schlüssel. Eine beendete Verbindung steht weiter als
**Verbindung beendet, Abruf bis …** auf der Seite.

## Für Agenten

Siehe [befehle/bank_connection.md](befehle/bank_connection.md) und
[befehle/bank_fetch_key.md](befehle/bank_fetch_key.md).

- `bank_connection.list`: Verbindung je Bankkonto (Stand, Bank, Zustimmung bis, letzter Abruf) und ob ein
  Schlüssel eingetragen ist.
- `bank_connection.fetch`: jetzt abrufen. Ein Agent darf das; der Abruf zählt gegen die Grenze der Bank für
  Abrufe ohne Person.
- `bank_connection.search_banks`, `bank_connection.start`, `bank_connection.continue`,
  `bank_connection.renew`, `bank_connection.end`: Bank suchen, verbinden, fortsetzen, erneuern, beenden; nur für
  Personen (`end` und `renew` sind nicht rückgängig zu machen).
- `bank_fetch_key.get`, `bank_fetch_key.set`, `bank_fetch_key.remove`: Schlüssel lesen (ohne Geheimnis), eintragen,
  entfernen; nur für Personen.

## Grenzen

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
- Nicht ausprobiert: Erneuerung gegen eine echte Bank, die Seite **Bankabruf** auf dem Telefon.

## Siehe auch

- [bank.md](bank.md), [einstellungen.md](einstellungen.md), [betrieb.md](betrieb.md) (Betrieb des Abrufs),
  [import-sevdesk.md](import-sevdesk.md).
- [ADR-0032](../adr/0032-optional-fetch-of-bank-transactions-through-yaxi.md),
  [ADR-0031](../adr/0031-no-ebics-file-import-is-the-bank-connection.md),
  [Notizen 0040](../spikes/0040-yaxi-notes.md).
