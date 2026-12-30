# Backup

Die Seite **Backup** zeigt, ob und wann Ihre Installation gesichert wurde, und verwaltet den
Backup-Schlüssel, mit dem die Backups verschlüsselt werden. Zum Schlüssel gehört ein
Wiederherstellungsblatt, das Sie ausdrucken oder im Passwortmanager aufbewahren. Hat die Installation
einen Backup-Dienst, können Sie hier auch ein Backup starten, Backups herunterladen,
hochladen und löschen und die Installation aus einem Backup wiederherstellen (siehe unten).
Sonst macht ein Skript auf dem Server das Backup, nicht diese Seite.

## Wo Sie es finden

- Navigation: **Einstellungen**, Gruppe **Daten**, Zeile **Backup** ("Sichern, herunterladen und
  wiederherstellen").
- Adresse: `/settings/backup`.
- Solange kein Schlüssel besteht, zeigt die Einrichtungsliste der [Übersicht](uebersicht.md) dem
  Inhaber der Installation die Zeile **Backup-Schlüssel**: "Offen, Backups sind nicht
  verschlüsselt", mit dem Link **Backup-Schlüssel erstellen**.

Den Status sieht jede angemeldete Person. Den Schlüssel setzen kann nur die Person, die diese
Installation eingerichtet hat (der Inhaber der Installation, siehe [erste-schritte.md](erste-schritte.md)).
Das ist nicht dasselbe wie die Rolle **Inhaber** einer Organisation; die Seite sagt es einer anderen
Person so: "Den Backup-Schlüssel setzen kann nur die Person, die diese Installation eingerichtet hat."

## Der Stand

Die Karte **Stand** zeigt:

| Zeile | Inhalt |
|---|---|
| **Backup-Schlüssel** | **Vorhanden**, oder "Noch keiner gesetzt. Backups sind bis dahin nicht verschlüsselt." |
| **Gesetzt am** | Zeitpunkt des aktuellen Schlüssels |
| **Kennung** | Die ersten acht Zeichen einer Prüfsumme des Schlüssels; sie zeigt, welcher Schlüssel gemeint ist, verrät ihn aber nicht |
| **Schlüssel insgesamt** | Wie viele Schlüssel es gibt (ältere bleiben erhalten) |
| **Letztes Backup** | Zeitpunkt, mit "verschlüsselt" oder "nicht verschlüsselt"; oder "Noch kein Backup verzeichnet." |
| **Zuletzt wiederhergestellt** | Nur für den Inhaber der Installation, wenn sie einmal aus einem Backup wiederhergestellt wurde: Zeitpunkt und Name des Archivs |

Die Karte **So wird gesichert** erklärt: Ein Backup starten Sie auf dieser Seite; auf dem Server
macht es auch das Skript `deploy/marie backup` (auf einer VM, die mit den Proxmox-Dateien
eingerichtet wurde, läuft es jede Nacht). Die Archive des Skripts listet die Seite nicht auf; wie viel
Platz sie brauchen, steht unter **Speicherplatz**. Hat die
Installation keinen Backup-Dienst (zum Beispiel ein Entwicklungsserver), startet diese Seite kein
Backup und zeigt nur diesen Stand. Solange kein Backup-Schlüssel besteht, bricht das Skript ab, außer es
wird mit `--unencrypted` aufgerufen. Backup und Wiederherstellung auf der Kommandozeile stehen in
[betrieb.md](betrieb.md) und [../DEPLOYMENT.md](../DEPLOYMENT.md).

## Speicherplatz

Nur für den Inhaber der Installation. Die Karte **Speicherplatz** zeigt, wie viel auf dem Datenträger
frei ist, auf dem MARIE seine Daten hat, und was alle Backups zusammen brauchen. Der Balken teilt den
Datenträger in Backups (farbig), alles andere (grau) und freien Platz (leer). Die Tabelle darunter nennt
die Größen:

| Zeile | Inhalt |
|---|---|
| **Backups dieser Seite** | Die Archive der Liste **Backups auf dem Server** (während ein Backup läuft, auch dessen Zwischendateien) |
| **Nächtliche Backups** | Der Backup-Ordner des Skripts auf dem Server: Anzahl, das älteste, Größe und von wann die Angabe ist. Das Skript meldet sie nach jedem nächtlichen Backup und nach `deploy/marie backup`; vorher fehlt die Zeile, und die Seite sagt es. Liegt der Ordner auf einem anderen Datenträger, steht dort, wie viel auf diesem frei ist |
| **Belege und andere Dateien** | Alles, was in MARIE abgelegt ist |
| **Datenbank** | Die Buchhaltung selbst |
| **Exporte aus dem alten System** | Die Dateien des Imports, wenn der Server einen Importordner hat |
| **Diagnosedaten des Bankabrufs** | Nur wenn es welche gibt |
| **Anderes auf diesem Datenträger** | Betriebssystem, Programme und Dateien, die nicht zu MARIE gehören |
| **Frei** | Was noch Platz hat |

Sind weniger als ein Zehntel des Datenträgers und weniger als 20 GB frei, warnt die Karte.

### Alte Backups automatisch löschen

1. Haken Sie **Alte Backups automatisch löschen** an und geben Sie bei **Backups behalten (Tage)** eine
   Zahl von 1 bis 3650 ein.
2. Wählen Sie **Speichern**. Wären dadurch schon Backups zu alt, nennt ein Dialog Anzahl und Größe, und
   erst **Speichern und löschen lassen** speichert. Gelöschte Backups lassen sich nicht zurückholen: Laden
   Sie vorher herunter, was Sie behalten wollen.

Die Einstellung gilt für alle Backups auf dem Server: hier gemachte, hochgeladene, vor einer
Wiederherstellung gemachte und nächtliche. Das neueste hier gemachte und das neueste nächtliche Backup
bleiben immer, auch wenn sie älter sind. Backups dieser Seite löscht der Backup-Dienst innerhalb von zehn
Minuten, nächtliche das Skript nach dem nächsten nächtlichen Backup.

| Einstellung | Backups dieser Seite | Nächtliche Backups |
|---|---|---|
| Noch nichts gespeichert | bleiben | nach 30 Tagen gelöscht (oder nach `MARIE_BACKUP_KEEP_DAYS` der Konfiguration) |
| Häkchen aus, gespeichert | bleiben | bleiben |
| Häkchen an | nach den Tagen gelöscht | nach den Tagen gelöscht |

## Backups auf dem Server

Nur für den Inhaber der Installation und nur, wenn die Installation einen Backup-Dienst hat. Die
Karte **Backups auf dem Server** sagt zuerst: Diese Backups liegen auf demselben Rechner wie
MARIE. Fällt der Rechner aus, sind sie mit weg. Laden Sie darum Backups herunter und bewahren Sie
eine Kopie an einem anderen Ort auf.

- **Exporte aus dem alten System mitsichern**: Dieses Häkchen steht über der Schaltfläche, wenn der
  Server einen Importordner hat. Das sind die Dateien, die Sie für den Import abgerufen oder
  hochgeladen haben, zum Beispiel aus sevdesk. Ein Beleg, der beim Import ausgelassen wurde, liegt nur
  dort; das Backup wird dadurch größer. Das Häkchen ist standardmäßig gesetzt, und die Seite merkt sich
  Ihre Wahl in diesem Browser. Ohne Häkchen enthält das Backup nur die Datenbank und die Dateien.
- **Exporte auch im nächtlichen Backup mitsichern**: Dieser Schalter erscheint unter der Schaltfläche,
  ebenfalls nur bei einem Server mit Importordner. Er gilt für das nächtliche Backup, das ein Server
  macht, der mit den Proxmox-Dateien eingerichtet wurde. Standardmäßig ist er aus, weil sonst jedes
  nächtliche Backup eine volle Kopie der Exporte enthielte. Ein Backup, das
  Sie auf dieser Seite oder mit `deploy/marie backup` von Hand starten, ist davon nicht betroffen. Die
  Änderung wird sofort gespeichert; schlägt das fehl, sagt die Seite es und der Schalter bleibt, wie er war.
- **Backup jetzt starten**: Die Schaltfläche ist gesperrt, solange kein Backup-Schlüssel besteht
  (die Seite nennt den Grund) oder ein Auftrag läuft. Während der Arbeit steht der Schritt in Worten
  da (Datenbank, Dateien, Exporte aus dem alten System, Verschlüsseln, Prüfen); die Seite fragt alle 2 Sekunden nach. Danach steht
  das Ergebnis des letzten Auftrags dort, bei einem Fehler mit dem Grund.
- **Die Liste**: Jedes Backup zeigt Zeitpunkt, Größe und Art: **Hier gemacht**, **Vor einer
  Wiederherstellung gemacht** oder **Hochgeladen**; die neueste steht oben. **Herunterladen** lädt
  die Datei. **Löschen** fragt vorher nach und lässt sich nicht rückgängig machen.
- **Backup von einem anderen Ort hochladen**: eine Datei mit der Endung `.tar.enc`, zum Beispiel
  eine früher heruntergeladene. Ist es kein MARIE-Backup oder ist die Datei zu groß, sagt die
  Seite es und legt nichts ab.

## Aus einem Backup wiederherstellen

Nur für den Inhaber der Installation. Zu jedem Backup in der Liste gehört **Wiederherstellen**.

1. Der Dialog nennt, was geschieht: Die Datenbank und alle Dateien der ganzen Installation, mit jeder
   Organisation darin, werden durch den Stand des Backups ersetzt; alles, was Sie seitdem eingegeben
   haben, geht verloren; vorher macht MARIE ein Backup des jetzigen Stands (es erscheint in der
   Liste als **Vor einer Wiederherstellung gemacht**); alle Personen werden abgemeldet; MARIE startet
   neu und ist einige Sekunden nicht erreichbar. Enthält das Backup Exporte aus dem alten System,
   ersetzen sie die Exporte auf diesem Server; enthält es keine, bleiben die Exporte hier, wie sie sind.
   Das Backup des jetzigen Stands enthält die Exporte genau dann, wenn das Backup, das Sie
   wiederherstellen, welche enthält.
2. Geben Sie **Aktuelles Passwort** und **Code aus der App** ein und haken Sie **Ich habe verstanden**
   an. Erst dann ist **Jetzt wiederherstellen** wählbar.
3. Die Seite zeigt die Schritte als Liste (erledigt, läuft, offen): Backup öffnen, Backup des
   jetzigen Stands, Datenbank ersetzen, Datenbank auf den neuen Stand bringen, Dateien ersetzen,
   Warten auf den Server, Neustart. Lassen Sie die Seite offen. Antwortet der Server beim Neustart
   kurz nicht, sagt die Seite es und fragt weiter. Laden Sie die Seite neu, findet sie den Auftrag
   wieder.
4. Am Ende steht **Wiederhergestellt. Bitte melden Sie sich neu an.** mit einem Link zur Anmeldung:
   Alle Sitzungen sind die des Backups, Sie müssen sich neu anmelden.

Schlägt die Wiederherstellung fehl, nennt die Seite den Grund und ob etwas verändert wurde („Es wurde
nichts verändert." oder „Der Stand der Installation kann verändert sein."):

| Grund | Bedeutung |
|---|---|
| Archiv nicht zu öffnen | Kein gespeicherter Backup-Schlüssel öffnet es, oder es ist nicht verschlüsselt: Stellen Sie es mit `deploy/marie restore` auf dem Server wieder her |
| Archiv beschädigt | Die Datei ist unvollständig oder verändert |
| Neuere Version | Das Backup stammt von einer neueren MARIE-Version |
| Anderer `MARIE_SECRET_KEY` | Das Backup stammt von einer Installation mit einem anderen Schlüssel für die Geheimnisse |
| Server nicht ruhig | Es lief noch etwas; später noch einmal versuchen |
| Datenbank nicht einzuspielen | Die Datenbank des Backups ließ sich nicht einspielen |
| Importordner nicht erreichbar | Der Backup-Dienst hat den Importordner nicht (er fehlt im Dienst `backup`; `deploy/marie update` richtet ihn ein). Ein Backup ohne Exporte geht trotzdem; ein Backup mit Exporten lässt sich erst danach wiederherstellen |
| Abgebrochen | Der Vorgang wurde mittendrin gestoppt; auf dem Server nennt `deploy/marie logs backup`, wo der vorige Stand liegt, und `deploy/marie restore` stellt wieder her |

Auf einem neuen, leeren Rechner stellen Sie statt der Einrichtung aus dem Backup wieder her, siehe
[erste-schritte.md](erste-schritte.md). Ein unverschlüsseltes Archiv und ein Archiv einer anderen
Installation, wenn diese schon eingerichtet ist, brauchen die Kommandozeile (`deploy/marie restore`,
siehe [betrieb.md](betrieb.md)).

### Nach einer Wiederherstellung aus einem Backup

Wurde die Installation bei der Einrichtung aus einem Backup wiederhergestellt (siehe
[erste-schritte.md](erste-schritte.md)), passt das alte Wiederherstellungsblatt nicht mehr zu ihr. Die
Seite zeigt oben die Warnung **Das Wiederherstellungsblatt passt nicht mehr**, und die
Einrichtungsliste der Übersicht führt den Backup-Schlüssel wieder als offen. Setzen Sie einen neuen
Backup-Schlüssel: Dazu gibt es ein neues Blatt. Bewahren Sie das alte Blatt trotzdem auf, es öffnet die
alten Backups. Die Backups von vor dem Umzug lassen sich auf dieser Seite nicht mehr wiederherstellen,
weil sie zum alten `MARIE_SECRET_KEY` gehören; dafür brauchen Sie eine neue, leere Installation oder
die Kommandozeile. Machen Sie deshalb gleich ein neues Backup.

## Backup-Schlüssel erstellen

Nur für den Inhaber der Installation.

1. Öffnen Sie **Backup**. Ist noch kein Schlüssel gesetzt, steht das Formular **Backup-Schlüssel
   erstellen** schon da; sonst wählen Sie **Neuen Backup-Schlüssel setzen** (siehe unten).
2. Lesen Sie den Kasten **Bitte vorher lesen**:
   - Das Wiederherstellungsblatt wird einmal angezeigt und kann danach nicht mehr angezeigt werden.
   - Auf dem Blatt stehen der Schlüssel, der die Backups öffnet, und der Schlüssel, der die in
     MARIE gespeicherten Geheimnisse öffnet.
   - Bewahren Sie das Blatt im Passwortmanager oder auf Papier auf, getrennt von den Backups.
   - Ohne das Blatt und ohne die laufende Installation öffnet nichts ein Backup.
   - Verlieren Sie das Blatt, hilft nur ein neuer Schlüssel, solange die Installation noch läuft.
3. MARIE fragt zur Sicherheit noch einmal nach dem **Aktuellen Passwort** und dem **Code aus der App
   oder Wiederherstellungscode**.
4. Wählen Sie **Schlüssel erstellen und Blatt anzeigen**.

## Das Wiederherstellungsblatt

Nach dem Erstellen meldet die Seite **Der Backup-Schlüssel wurde gesetzt.** und zeigt das Blatt
**MARIE – Wiederherstellungsblatt**:

- **Datum** und **Adresse der Installation**,
- **MARIE_SECRET_KEY**: öffnet die in der Datenbank gespeicherten Geheimnisse,
- **Backup-Schlüssel (aktuell)** mit **Kennung**: öffnet die Backups, die ab jetzt gemacht werden,
- **Frühere Backup-Schlüssel**, wenn es welche gibt: für Backups, die noch mit einem früheren
  Schlüssel gemacht wurden,
- **So stellen Sie auf einem leeren Rechner wieder her**: MARIE installieren, bei
  der Einrichtung **Aus einem Backup wiederherstellen** wählen und beide Schlüssel eingeben, anmelden
  wie bisher und ein neues Blatt erzeugen; dazu der Weg über die Kommandozeile.

Das Blatt kann nicht noch einmal angezeigt werden; sichern Sie es sofort.

1. **Drucken** druckt nur das Blatt, **Als Text kopieren** legt es in die Zwischenablage.
2. Haken Sie **Ich habe das Blatt gesichert** an.
3. Erst dann ist **Fertig** wählbar. Die Seite wirft die Schlüssel damit aus dem Speicher.

Verlassen Sie die Seite vorher, fragt MARIE nach (**Das Blatt ist noch nicht gesichert**): **Beim
Blatt bleiben** oder **Trotzdem gehen** (dann ist das Blatt verloren und ein neuer Schlüssel nötig).

## Neuen Schlüssel setzen

Mit **Neuen Backup-Schlüssel setzen** erzeugen Sie einen weiteren Schlüssel, zum Beispiel wenn das
Blatt verloren ist. Der Ablauf ist derselbe (Warnung, Passwort und Code, **Neuen Schlüssel setzen und
Blatt anzeigen**). Ältere Schlüssel werden nie entfernt: Jedes neue Blatt führt alle Schlüssel auf,
damit auch ältere Backups offen bleiben. Neue Backups verwenden den neuesten.

## Für Agenten

Die Seite hat keinen Befehl: Schlüssel, Backup und Wiederherstellung sind Sache der Sitzung eines
Menschen, nicht eines Agenten. Sie laufen über Routen der Sitzung (`GET /api/installation/backup`,
`POST /api/installation/backup-key`, `/api/installation/backups…`, `/api/installation/restore…`),
die ein Agent mit seinem Token nicht erreicht; kein Befehl gibt einen Schlüssel heraus. Dem Änderungsprotokoll der Organisation fügt MARIE
den Eintrag `installation.backup_key_create` mit der Kennung hinzu, dazu `installation.backup_start`,
`backup_download`, `backup_delete`, `backup_upload` und `restore_start` (mit dem Namen des Archivs) und
`backup_settings_set` (mit dem neuen Wert). Der Eintrag
zum Start einer Wiederherstellung liegt in dem Stand, der ersetzt wird; er bleibt im Backup, die MARIE
davor macht. Der wiederhergestellte Stand nennt die Wiederherstellung in der Karte **Stand**. Es gibt deshalb keine Seite unter
[befehle/README.md](befehle/README.md).

## Grenzen

- Die Installation hat genau einen Inhaber (wer sie eingerichtet hat); eine Übertragung gibt es nicht.
- Ein älterer Schlüssel lässt sich nicht entfernen.
- Der Schlüssel und sein Eintrag im Änderungsprotokoll sind zwei Schritte; schlägt der zweite fehl,
  ist der Schlüssel gespeichert und aktuell, die Person sieht einen Fehler und kein Blatt und muss
  einen weiteren Schlüssel setzen. Zwei schnelle Anfragen erzeugen zwei Schlüssel.
- Die Abfragen von `deploy/marie restore` und `deploy/setup.sh --recovery` wurden nie von Hand
  getippt (der Smoke-Test nimmt die Umgebung); das Druckbild des Blatts wurde nicht angesehen.
- `deploy/marie update` sichert mit dem alten Abbild; kann es keinen Schlüssel erfragen, ist die
  Backup vor dem Update nicht verschlüsselt, und das Skript sagt es.
- Die Liste sagt nicht, welches Backup Exporte aus dem alten System enthält. Die Wahl gilt je Backup und je
  Browser. `deploy/marie backup` nimmt die Exporte standardmäßig mit
  (`--no-import` lässt sie weg); das nächtliche Backup nimmt sie nur mit, wenn der Schalter „Exporte auch
  im nächtlichen Backup mitsichern“ an ist; das Backup vor einem `deploy/marie update` lässt sie weg.
- Die Backups der Seite liegen in einem eigenen Volume auf demselben Rechner; nichts kopiert sie an einen
  anderen Ort. Die nächtlichen Backups des Skripts lassen sich auf der Seite weder herunterladen noch löschen.
- Was automatisch gelöscht wurde, steht nur im Protokoll des Servers (`deploy/marie logs backup`,
  `journalctl -u marie-backup.service`), nicht im Änderungsprotokoll.
- Eine Wiederherstellung bringt auch die Einstellung zum Löschen aus dem Backup mit.
- Bleibt der Backup-Dienst mitten in einer Wiederherstellung für immer stehen, bleibt MARIE in der Wartung,
  bis er wieder läuft.
- Nicht auf einer echten Installation ausprobiert; die neuen Teile der Seite (Backups, Wiederherstellung)
  wurden nur in Komponententests gegen einen nachgebauten Server gesehen.

## Siehe auch

- [betrieb.md](betrieb.md), Abschnitt „Aktualisierung aus dem Programm“: Vor jeder Aktualisierung aus dem Programm wird von selbst ein Backup gemacht.
- [einstellungen.md](einstellungen.md), [betrieb.md](betrieb.md), [erste-schritte.md](erste-schritte.md),
  [../DEPLOYMENT.md](../DEPLOYMENT.md)
- [ADR-0034](../adr/0034-backup-key-and-recovery-sheet-in-the-web-app.md)
