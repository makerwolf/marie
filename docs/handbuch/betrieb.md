# Betrieb

Diese Seite ist für die Person, die MARIE installiert und am Laufen hält. Sie fasst zusammen, was
im Alltag nötig ist, und verweist für die Einzelheiten auf [../DEPLOYMENT.md](../DEPLOYMENT.md).
Dort steht auch, was getestet wurde und was nicht ([../spikes/0033-deployment-notes.md](../spikes/0033-deployment-notes.md)).

## Wo Sie es finden

- Das Skript `deploy/marie` im Quellcode (auf einer Proxmox-VM unter `/opt/marie/current/deploy/marie`).
- `deploy/setup.sh` schreibt die Konfigurationsdatei `deploy/.env` (auf einer VM
  `/opt/marie/marie.env`).
- Im Programm: **Einstellungen**, Seite **Backup** (Backup-Schlüssel, Wiederherstellungsblatt,
  letztes Backup; auf einer Installation mit Backup-Dienst auch Backup starten, herunterladen
  und wiederherstellen), siehe [sicherung.md](sicherung.md). Seite **Aktualisierung**: neue Version
  suchen und einspielen, siehe den Abschnitt „Aktualisierung aus dem Programm“ unten.
- Entwicklungsbefehle (`pnpm check`, `pnpm test:e2e` und so weiter) stehen nur im
  [README des Projekts](../../README.md) und in [CONTRIBUTING.md](../../CONTRIBUTING.md).

## Was läuft

| Dienst | Aufgabe |
|---|---|
| `postgres` | die Datenbank (PostgreSQL 18) |
| `migrate` | wendet bei jedem Start neue Datenbankänderungen an und endet |
| `reseal` | prüft bei jedem Start die gespeicherten Authenticator-Geheimnisse und Mail-Passwörter gegen die Schlüssel und versiegelt sie neu; `marie` startet erst, wenn es erfolgreich war |
| `data-folders` | gibt bei jedem Start Datenordner, die `root` gehören, dem Server, damit er darin schreiben kann, und endet |
| `marie` | Web-App, API und MCP-Zugang; Port 3950 nur auf diesem Rechner (im Container 3940) |
| `caddy` | HTTPS, nur wenn mit `--domain` eingerichtet |

Die Daten liegen in zwei Docker-Volumes (`marie-app_db`, `marie-app_files`). Ein drittes
(`marie-app_import`) hält Exporte des alten Systems für den Import. Sie sind ein Teil des Backups,
den Sie abwählen können (`deploy/marie backup --no-import`; siehe [sicherung.md](sicherung.md) und
[import-sevdesk.md](import-sevdesk.md)). Das Backup, das `deploy/marie update` vorher macht, lässt sie weg.
Das nächtliche Backup einer Proxmox-VM (`deploy/marie backup --scheduled`) nimmt sie nur mit, wenn Sie
unter **Einstellungen > Sicherung** „Exporte auch im nächtlichen Backup mitsichern“ eingeschaltet haben.

## Installieren

Voraussetzung: Docker (auf dem Mac Docker Desktop mit Apple-Silicon, auf Proxmox eine Debian-VM).

1. `deploy/setup.sh` ausführen. Es erzeugt zufällige Passwörter und `MARIE_SECRET_KEY` und
   überschreibt nie eine vorhandene `.env`.
2. `deploy/marie up` starten (baut das Image, wenn es fehlt, wendet Migrationen an, startet).
3. `deploy/marie up` zeigt am Ende den Link zur Ersteinrichtung; `deploy/marie setup-link` zeigt ihn
   später noch einmal. Er enthält das einmalige Token für den ersten Start.
4. Den Link öffnen (die Adresse ist standardmäßig `http://localhost:3950`; verwenden Sie `localhost`,
   nicht `127.0.0.1`) und die erste Person anlegen. Ohne Link geht es mit dem Token:
   `deploy/marie setup-token` zeigt es, die Seite fragt danach.
5. Unter **Einstellungen > Backup** den Backup-Schlüssel anlegen und das Wiederherstellungsblatt
   aufbewahren (Passwortmanager oder Ausdruck). Es wird nur einmal angezeigt.

Optionen von `deploy/setup.sh`:

| Option | Wirkung |
|---|---|
| `--port 4000` | anderer Port auf diesem Rechner |
| `--domain marie.example.com` | HTTPS mit öffentlichem Zertifikat (Caddy) |
| `--domain marie.lan --tls internal` | HTTPS mit Caddys eigener Zertifizierungsstelle im lokalen Netz |
| `--behind-proxy https://marie.example.com` | ein eigener Reverse-Proxy beendet TLS; er muss `X-Forwarded-For` und `X-Forwarded-Proto` überschreiben |
| `--backup-dir <Ordner>` | schreibt `MARIE_BACKUP_DIR` |
| `--recovery` | Wiederherstellung auf leerem Rechner: übernimmt `MARIE_SECRET_KEY` vom Wiederherstellungsblatt, statt einen neuen zu erzeugen |

Alles jenseits von `localhost` braucht HTTPS (auch zum Installieren der Web-App und für die
Kamera am Telefon). Mehr dazu im Abschnitt "HTTPS" von [../DEPLOYMENT.md](../DEPLOYMENT.md).

**Über Tailscale** ist MARIE auf Ihren eigenen Geräten erreichbar, auch unterwegs, und nicht offen im
Internet. Jedes Gerät braucht dafür Tailscale. Auf dem Server:

1. Tailscale installieren und mit `tailscale up --hostname=marie --accept-dns=false` anmelden.
2. In der Verwaltung von Tailscale **MagicDNS** und **HTTPS Certificates** einschalten und für den Server
   **Disable key expiry** wählen, damit er nicht eines Tages aus dem Netz fällt.
3. `deploy/setup.sh --behind-proxy https://marie.<Ihr-Tailnet>.ts.net` und `deploy/marie up` ausführen, dann
   `tailscale serve --bg 3950`.

**Für eine Person ohne Tailscale**, zum Beispiel Ihre Steuerberatung, öffnen Sie dieselbe Adresse mit
`tailscale funnel --bg 3950` für das Internet. Beim ersten Mal nennt der Befehl einen Link, über den Sie Funnel in
Tailscale freigeben; danach führen Sie ihn noch einmal aus. Sie brauchen keine eigene Domain und keinen offenen Port
im Router. Die Anmeldeseite sieht dann jeder: Schließen Sie vorher die Ersteinrichtung ab und verwenden Sie starke
Passwörter. `tailscale serve --bg 3950` macht MARIE wieder nur für Ihre eigenen Geräte erreichbar.

### Auf Proxmox

Das Skript `deploy/proxmox/create-vm.sh` legt die Maschine an und installiert MARIE darin. Sie laden es auf den
Proxmox-Rechner herunter, lesen es und führen es als `root` aus (nicht per `curl | bash`):
`bash create-vm.sh --dry-run` zeigt nur den Plan, `bash create-vm.sh` fragt Name, Speicher, Netz, Zugang
(Tailscale, lokales Netz oder öffentlich) und legt erst nach Ihrem Ja etwas an. Es folgt der Installation und zeigt
den Anmeldelink von Tailscale und am Ende den Link zur Ersteinrichtung. Bricht die Verbindung ab, läuft die
Installation in der Maschine weiter: `create-vm.sh --follow <Nummer>` zeigt den Stand wieder an.
**Das Skript wurde noch nicht auf einem echten Proxmox ausprobiert.** Es braucht eine veröffentlichte Version, die
die Skripte enthält; bis dahin geben Sie mit `--source-archive` ein Archiv Ihres Quellcodes an. Aktualisieren Sie
später in der Maschine mit `/opt/marie/current/deploy/proxmox/update.sh` (`--check` zeigt, was neuer ist; es macht
vorher ein Backup). Danach bleiben drei Dinge: die erste Person anlegen (oder ein Backup einspielen), den
Backup-Schlüssel anlegen und das Wiederherstellungsblatt aufbewahren, und die Maschine in einen Backup-Job von
Proxmox auf einem anderen Speicher aufnehmen.

Von Hand: Legen Sie eine virtuelle Maschine mit Debian 13 an (2 Kerne, 4 GB Speicher, 32 GB Platte). Alle Befehle
stehen in [../DEPLOYMENT.md](../DEPLOYMENT.md), Abschnitt "Proxmox". Woran man dabei leicht hängen bleibt:

- Proxmox bringt kein Debian mit. Laden Sie zuerst das Installationsabbild (`netinst`, `amd64`) unter
  **local > ISO-Images**. Als Typ der Maschine wählen Sie **Linux**, Debian steht dort nicht zur Wahl.
- In die Konsole von Proxmox lässt sich nichts einfügen. Tippen Sie bei der Installation vorläufige
  Passwörter ohne Sonderzeichen und setzen Sie die endgültigen danach über SSH.
- Legen Sie neben `root` einen normalen Benutzer an: Debian lässt `root` über SSH nur mit einem Schlüssel herein.
- Die Frage nach GRUB beantworten Sie mit Ja und wählen die virtuelle Platte (`/dev/sda` oder `/dev/vda`).
- Reservieren Sie die Adresse der Maschine im Router, damit sie sich nicht ändert.
- Die Backups liegen auf derselben Platte. Nehmen Sie die Maschine in einen Backup-Job von Proxmox auf
  einem anderen Speicher auf.
- Schalten Sie in Debian die automatischen Sicherheitsupdates ein, vor allem wenn die Maschine aus dem Internet
  erreichbar ist. MARIE tut das nicht von selbst; die zwei Befehle stehen in [../DEPLOYMENT.md](../DEPLOYMENT.md),
  Abschnitt "Security updates of Debian". Ein neuer Kernel gilt erst nach einem Neustart der Maschine.

## Das Skript `deploy/marie`

`deploy/marie help` listet die Unterbefehle. Das Skript liest `deploy/.env` (oder die Datei aus
`MARIE_ENV_FILE`; der Compose-Projektname ist `marie-app`, änderbar mit `MARIE_PROJECT`).

| Unterbefehl | Wirkung |
|---|---|
| `up` | baut das Image, falls keines da ist, wendet Migrationen an, startet |
| `update` | macht zuerst ein Backup (wenn schon Daten da sind), baut aus dem aktuellen Quellcode neu und startet neu |
| `down` | stoppt alles; die Daten bleiben |
| `status` | Zustand der Dienste |
| `logs [Dienst]` | Protokoll mitlesen (zum Beispiel `logs marie` oder `logs reseal`). Scheitert ein Aufruf bei YAXI, nennt eine Zeile `[bank-yaxi]` in `logs marie` den Schritt, die Fehlerart sowie Ticket- und Trace-ID für den Support von YAXI |
| `yaxi-archives <Ordner>` | kopiert die Diagnosearchive gescheiterter Aufrufe bei YAXI in einen Ordner auf dem Host (siehe [bankabruf.md](bankabruf.md#wenn-das-verbinden-über-yaxi-scheitert)) |
| `setup-link` | der Link, der die Ersteinrichtung öffnet (er enthält das Token); gibt es nur, solange keine erste Person existiert |
| `setup-token` | das einmalige Token der Ersteinrichtung zum Eintippen, falls der Link nicht geht |
| `backup [Ordner] [--unencrypted]` | Datenbank und Dateien in ein verschlüsseltes Archiv (`.tar.enc`) |
| `restore <Archiv> [--yes]` | ersetzt Datenbank und Dateien durch ein Backup |
| `reset-user <E-Mail>` | neues Passwort, neuer Authenticator-Schlüssel und neue Wiederherstellungscodes |

`up` baut ein vorhandenes Image nicht neu; nach jeder Änderung am Quellcode verwenden Sie `update`.
Führen Sie auf einer Installation nie `docker compose down --volumes` aus: Das löscht die Daten.

## Aktualisierung aus dem Programm

Unter **Einstellungen > Aktualisierung** (`/settings/update`) sieht die Person, die die Installation
eingerichtet hat, ob es eine neuere Version von MARIE gibt, was in ihr neu ist, und kann sie einspielen
(ADR-0064). Andere Personen sehen dort nur einen Satz.

- **Nachsehen.** Der Server fragt beim Start, dann einmal am Tag und auf „Jetzt prüfen“ bei GitHub
  (`api.github.com`, die Veröffentlichungen von `makerwolf/marie`) nach der neuesten Version. Dabei verlässt
  den Server nur diese Anfrage: GitHub sieht die Adresse des Servers, aber keine Daten der Installation und
  nicht einmal die Versionsnummer. Mit dem Schalter „Nach neuen Versionen suchen“ schalten Sie das Nachsehen
  aus; dann fragt der Server gar nicht. Die Beschreibung der Version wird als Text angezeigt, nie als HTML.
- **Aktualisieren.** Der Knopf erscheint nur, wenn die installierte Version älter als die neueste ist (oder
  keine veröffentlichte Version ist; dann müssen Sie das bestätigen) und der Aktualisierungsdienst auf dem
  Rechner sich in den letzten Minuten gemeldet hat. Sie bestätigen mit Passwort und Code aus der App, wie bei
  einer Wiederherstellung. MARIE selbst darf den Rechner nicht verändern: Es legt nur einen Auftrag in einen
  gemeinsamen Ordner, und der Dienst auf dem Rechner (`deploy/proxmox/update-agent.sh`, jede Minute) führt
  `deploy/proxmox/update.sh` aus. **Das Backup vor der Aktualisierung macht dieses Skript von selbst**
  (dasselbe wie bei `deploy/marie update`, ohne die Exporte aus dem alten System).
- **Während es läuft** zeigt die Seite die Schritte (Herunterladen, Backup, Bauen, Neustart). MARIE ist
  einige Minuten nicht erreichbar; die Seite sagt „MARIE startet neu …“ und fragt weiter. Am Ende steht die
  neue Version und ein Knopf zum Neuladen, oder der Schritt, der gescheitert ist, mit dem Befehl, den Sie auf
  dem Rechner ausführen. Scheitert das Backup oder das Bauen, bleibt die bisherige Version eingerichtet, und
  Sie können die Aktualisierung noch einmal starten.
- **Ohne Dienst auf dem Rechner** (Entwicklung, einfache Docker-Installation, eine VM, die den Dienst noch
  nicht hat) zeigt die Seite statt des Knopfes den Befehl `sudo /opt/marie/current/deploy/proxmox/update.sh`.
- **„MARIE darf in seinem Ordner nicht schreiben“:** Der Dienst läuft, aber der gemeinsame Ordner gehört
  `root`, und MARIE kann keinen Auftrag hineinlegen. Auch dann zeigt die Seite den Befehl statt des Knopfes.
  Ein `deploy/marie up` oder das nächste Update auf dem Rechner berichtigt den Ordner;
  `deploy/marie logs data-folders` zeigt, ob es geklappt hat.
- **Kam der Quellcode mit `ship.sh`,** ist die installierte Version keine veröffentlichte. Bestätigen Sie die
  Aktualisierung nur, wenn die angebotene Version wirklich neuer ist als der übertragene Stand: Sonst spielen Sie
  einen älteren ein.
- **Zurück** gibt es nicht mit einem Knopf: Die Datenbank wird nur vorwärts migriert. Der Weg zurück ist das
  Backup, das vorher gemacht wurde, eingespielt mit der älteren Version (siehe [sicherung.md](sicherung.md)).

## Backup

- `deploy/marie backup [Ordner]` schreibt ein Archiv mit Datenbank-Abzug, Dateien und (ohne `--no-import`)
  den Exporten des alten Systems, während MARIE weiterläuft. Mit `--scheduled` (so ruft das nächtliche
  Skript es auf) nimmt es die Exporte nur mit, wenn die Einstellung der Seite „Sicherung“ an ist. Ohne Ordner gilt `MARIE_BACKUP_DIR` aus der Konfiguration, sonst der Ordner `backups`
  neben dem Quellcode. Das Skript prüft das Archiv, bevor es meldet, dass es fertig ist.
- Das Archiv ist mit dem Backup-Schlüssel verschlüsselt, den eine angemeldete Person unter
  **Einstellungen > Backup** anlegt (ADR-0034). Der Schlüssel liegt versiegelt in der Datenbank.
  Solange es keinen gibt, verweigert `backup` die Arbeit; `backup --unencrypted` schreibt ein
  unverschlüsseltes `.tar`. `update` bricht nicht ab, sagt aber, dass sein Backup unverschlüsselt ist.
- Nach jedem Backup meldet das Skript Dateiname und Fingerabdruck an den Server; die Seite
  **Backup** zeigt den letzten Lauf.
- Auf dem Mac gibt es keinen Zeitplan: Führen Sie `backup` selbst aus und bewahren Sie eine Kopie
  außerhalb dieses Rechners auf. Auf Proxmox läuft `marie-backup.timer` jede Nacht gegen 02:30 und
  entfernt danach alte Archive: nach den Tagen, die auf der Seite **Backup** unter **Speicherplatz**
  eingestellt sind; solange dort nichts gespeichert ist, nach `MARIE_BACKUP_KEEP_DAYS` Tagen (Standard 30, 0 = nie).
  Von Hand geht das mit `deploy/marie backup-cleanup`; das neueste Archiv bleibt immer. Ein
  fehlgeschlagener Lauf schickt keine Nachricht; prüfen Sie ihn mit
  `journalctl -u marie-backup.service`.
- Das Backup enthält weder die Konfigurationsdatei noch das Wiederherstellungsblatt. Ohne
  `MARIE_SECRET_KEY` sind gespeicherte Authenticator-Geheimnisse und Signaturschlüssel nach einer
  Wiederherstellung nicht lesbar, ohne Backup-Schlüssel ist ein verschlüsseltes Archiv nicht zu öffnen.
  Gehen Blatt und Installation zusammen verloren, sind die Backups verloren.

## Wiederherstellen

`deploy/marie restore <Archiv>` ersetzt Datenbank und alle Dateien. Es fragt vorher ("restore"
eintippen; `--yes` überspringt das) und prüft zuerst Prüfsummen und den Schlüssel, bevor es etwas ersetzt.
Bei einem Fehler wird zurückgerollt. Eine Wiederherstellung sichert das, was sie ersetzt, nicht
selbst; machen Sie bei Bedarf vorher `backup`.

Welcher Schlüssel das Archiv öffnet, entscheidet das Skript in dieser Reihenfolge:

1. `MARIE_BACKUP_KEY` in der Umgebung dieses einen Befehls (nicht aus der `.env`); dann wird kein
   anderer Schlüssel versucht.
2. Die in der Datenbank gespeicherten Schlüssel, falls die Datenbank läuft und einer passt.
3. Sonst fragt das Skript den Backup-Schlüssel vom Wiederherstellungsblatt ab (ohne Anzeige beim Tippen,
   nur in einem Terminal).

Auf einer neuen Maschine geht es auch im Browser: MARIE wie gewohnt installieren und starten, dann bei
der Einrichtung **Aus einem Backup wiederherstellen** wählen (siehe [erste-schritte.md](erste-schritte.md));
die `.env` behält dabei ihren neuen `MARIE_SECRET_KEY`. Auf der Kommandozeile: zuerst `deploy/setup.sh --recovery` (mit Ihren üblichen Optionen), dann
`deploy/marie restore <Archiv>`. Führen Sie dort nicht vorher `deploy/marie up` aus. In der `.env` muss
nach der Wiederherstellung der `MARIE_SECRET_KEY` vom Blatt stehen.

## Auf einen anderen Rechner umziehen

1. MARIE auf dem neuen Rechner installieren und starten, aber noch keine Person anlegen.
2. Auf dem alten Rechner unter **Einstellungen > Backup** ein Backup machen und herunterladen. Dann MARIE
   dort mit `deploy/marie down` stoppen, damit nicht zwei Buchhaltungen nebeneinander laufen und die Bank nur
   einmal abgerufen wird. Die Daten bleiben erhalten.
3. Auf dem neuen Rechner **Aus einem Backup wiederherstellen** wählen und beide Schlüssel vom
   Wiederherstellungsblatt eingeben (siehe [erste-schritte.md](erste-schritte.md)).
4. Wie bisher anmelden, einen neuen Backup-Schlüssel setzen, das neue Blatt aufbewahren und gleich ein
   neues Backup machen.
5. Einige Belege, Rechnungen und Kontostände vergleichen, bevor Sie auf dem alten Rechner etwas entfernen.

Exporte aus dem alten System ziehen nur mit um, wenn Sie sie beim Backup mitgesichert haben. Verbundene Agenten brauchen die neue Adresse und eine
neue Anmeldung. Liest ein lokales Modell Ihre Belege, prüfen Sie unter **Einstellungen, Belegerkennung** die
Adresse: `host.docker.internal` gilt nur mit Docker Desktop.

## Aktualisieren und zurückgehen

- `deploy/marie update` (auf einer VM, die das Skript angelegt hat: `/opt/marie/current/deploy/proxmox/update.sh`; sonst `deploy/proxmox/ship.sh root@marie-vm` vom Entwicklungsrechner aus).
  Legen Sie vor dem ersten Update den Backup-Schlüssel an, damit das Backup davor verschlüsselt ist.
- Zurückgehen heißt das Backup vor dem Update wiederherstellen: Eine neuere Version kann die
  Datenbank migriert haben, und älterer Code lehnt ein neueres Schema ab. **Was seither eingegeben wurde,
  geht verloren.** Die Schritte stehen unter "Going back to the previous version" in
  [../DEPLOYMENT.md](../DEPLOYMENT.md).

## Anmeldung zurücksetzen

Wer ausgesperrt ist (Passwort, Authenticator oder Wiederherstellungscodes weg):

- Docker-Installation: `deploy/marie reset-user <E-Mail>`.
- Entwicklung: `pnpm auth:reset <E-Mail>` (braucht `MARIE_DATABASE_OWNER_URL` und `MARIE_SECRET_KEY`).

Das vergibt ein neues Passwort, einen neuen Authenticator-Schlüssel und neue Wiederherstellungscodes.
Sie erscheinen im Terminal; geben Sie sie nur der betroffenen Person weiter.

## Schlüssel wechseln (`MARIE_SECRET_KEY`)

1. Neuen Schlüssel in `MARIE_SECRET_KEY` setzen, den alten in `MARIE_SECRET_KEY_PREVIOUS` (mehrere
   alte, durch Komma getrennt).
2. `deploy/marie up` (ein `update` tut dasselbe). Der Dienst `reseal` öffnet jedes gespeicherte
   Geheimnis mit diesen Schlüsseln und versiegelt es mit dem neuen. Passt ein Wert zu keinem Schlüssel,
   endet `reseal` mit Fehler, `marie` startet nicht, und `deploy/marie logs reseal` sagt warum.
3. Nach einem erfolgreichen Start `MARIE_SECRET_KEY_PREVIOUS` entfernen.
4. Das Wiederherstellungsblatt neu erzeugen und aufbewahren (ein neuer Backup-Schlüssel nimmt die
   älteren in das neue Blatt auf).

In der Entwicklung nach einem Schlüsselwechsel `pnpm secrets:reseal` ausführen.

## Einstellungen der Umgebung

Gesetzt werden sie in `deploy/.env` (Docker) beziehungsweise `.env` (Entwicklung, Vorlage `.env.example`).
In der Docker-Installation reicht `deploy/compose.yaml` nur eine feste Auswahl durch (Schlüssel,
Adresse, Sitzungen, PDF-Grenze, Bankabruf-Umgebung, Mail, Agenten); was dort nicht
steht (zum Beispiel `MARIE_FX_FETCH`), gilt nur bei einem Start ohne Docker.

### Schlüssel und Datenbank

| Variable | Bedeutung | Standard |
|---|---|---|
| `MARIE_SECRET_KEY` | Pflicht. Schlüssel für gespeicherte Geheimnisse (32 Zufallsbytes, base64; `openssl rand -base64 32`). | keiner |
| `MARIE_SECRET_KEY_PREVIOUS` | alte Schlüssel beim Wechsel, durch Komma getrennt. | leer |
| `MARIE_DATABASE_URL` | Datenbank-Verbindung der Anwendungsrolle (nicht Eigentümer, Zeilen-Sicherheit gilt) | Docker: gesetzt |
| `MARIE_DATABASE_OWNER_URL` | Verbindung der Eigentümerrolle für Migrationen, Reseal und Passwort-Reset | Docker: nur für `migrate`, `reseal` und `reset-user` |
| `MARIE_BACKUP_KEY` | nur bei `deploy/marie restore`, aus der Umgebung des Befehls (nicht aus der `.env`) | keiner |

### Server und Netz

| Variable | Bedeutung | Standard |
|---|---|---|
| `MARIE_PUBLIC_ORIGIN` | Adresse, unter der MARIE erreicht wird (Schema und Host, ohne Pfad). Mit `https` ist das Sitzungs-Cookie `Secure`. | ohne: einfacher HTTP-Start auf localhost |
| `MARIE_PORT` | Port des Servers (3920 und 3930 sind für Entwicklungswerkzeuge reserviert) | 3940 |
| `MARIE_BIND` | Adresse, auf der der Server lauscht | 127.0.0.1 |
| `MARIE_TRUSTED_PROXIES` | Anzahl der Reverse-Proxys davor (für Ratenbegrenzung und `X-Forwarded-Proto`); nie ohne überschreibenden Proxy setzen. | 0 |
| `MARIE_LISTEN_ADDRESS` | nur Docker/Compose: Adresse, auf der der Host den Port veröffentlicht | 127.0.0.1 |
| `MARIE_HTTP_PORT` | nur Docker/Compose: Port auf dem Host | 3950 |
| `MARIE_WEB_DIR` | Ordner des Web-Builds, der vom selben Ursprung ausgeliefert wird (Entwicklung; im Image gesetzt) | leer |
| `MARIE_API_ORIGIN` | nur der Vite-Entwicklungsserver: wohin `/api` weitergeleitet wird | `http://127.0.0.1:3940` |

### Sitzungen und Anmeldung

| Variable | Bedeutung | Standard |
|---|---|---|
| `MARIE_SESSION_IDLE_MINUTES` | Minuten ohne Anfrage bis zum Ende der Sitzung | 240 |
| `MARIE_SESSION_MAX_DAYS` | Tage, nach denen eine Sitzung in jedem Fall endet | 7 |
| `MARIE_SESSION_REMEMBER_DAYS` | Tage einer Sitzung mit "Angemeldet bleiben" (1 bis 90); zugleich Standard und Höchstwert, den jede Person auf der Einstellungsseite kürzen kann | 30 |
| `MARIE_TOTP_ISSUER` | Name, den Authenticator-Apps neben dem Konto zeigen | MARIE |

### Dateien und PDF

| Variable | Bedeutung | Standard |
|---|---|---|
| `MARIE_FILE_DIR` | Ordner der Originaldateien von Belegen (nur für den Start ohne Docker; im Docker-Volume festgelegt) | `.data/files` im Quellcode |
| `MARIE_MAX_FILE_MB` | größte erlaubte Datei in MB | 20 |
| `MARIE_PDF_MEMORY_MB` | Speichergrenze für den abgetrennten PDF-Prozess (64 bis 8192). Ein größeres PDF zählt beim Erfassen als "keine E-Rechnung" und scheitert beim Auslesen | 512 |
| `MARIE_OCR_MEMORY_MB` | Speichergrenze für den Prozess der Texterkennung (512 bis 8192). Darüber bleibt ein Scan oder Foto ungelesen oder ungeprüft | 1280 |
| `MARIE_OCR_DIR` | Ordner mit den Dateien der Texterkennung (nur für den Start ohne Docker; im Image festgelegt) | `.tools/ocr` im Quellcode |
| `MARIE_MEMORY_LIMIT` | nur Docker/Compose: Grenze für den ganzen Container (ein geschätzter Wert) | 2g |

### Import, Kurse, Bank, Mail

| Variable | Bedeutung | Standard |
|---|---|---|
| `MARIE_IMPORT_DIR` | Ordner mit den Exporten des alten Systems; ohne ihn werden die Importbefehle abgelehnt. Im Docker-Volume `/data/import` gesetzt. Der Ordner enthält das ganze Konto des alten Systems im Klartext: nur für den Eigentümer lesbar halten | nicht gesetzt |
| `MARIE_FX_FETCH` | `off`: nie die Referenzkurse der EZB abrufen, Kurse dann von Hand eintragen (nur für Organisationen in Euro) | an |
| `MARIE_YAXI_ENVIRONMENT` | `production` oder `integration` (Demo-Banken) für den Bankabruf | production |
| `MARIE_DIAGNOSTICS_DIR` | Ordner für die Diagnosearchive gescheiterter Aufrufe bei YAXI; ohne ihn holt MARIE keine. Im Docker-Volume `/data/diagnostics` gesetzt, nicht im Backup | nicht gesetzt |
| `MARIE_MAIL_ALLOW_PRIVATE_ADDRESSES` | `1` erlaubt SMTP-Ziele in privaten Netzen | aus |
| `MARIE_MAIL_CAPTURE_DIR` | nur für Tests: Mails als `.eml` in diesen Ordner schreiben statt senden. Nie in der Produktion setzen | nicht gesetzt |

Die Zugangsdaten für YAXI und Erste Connect trägt eine Person im Programm ein, nicht hier (siehe [bankabruf.md](bankabruf.md)).
Die Belegerkennung (Auslesen durch ein lokales Modell oder einen externen Dienst) richtet die Inhaberin oder der Inhaber im Programm ein, unter
**Einstellungen, Belegerkennung** ([e-rechnungen-und-auslesen.md](e-rechnungen-und-auslesen.md)). Die früheren Variablen
`MARIE_EXTRACTION`, `MARIE_OLLAMA_MODEL` und `MARIE_OLLAMA_URL` werden nicht mehr gelesen; der Start sagt es einmal,
wenn eine noch gesetzt ist. Wählt die Inhaberin oder der Inhaber einen externen Dienst, braucht der Server ausgehend HTTPS (Port 443) zu dessen Adresse, bei Hetzner `inference.hetzner.com`; eine Firewall oder ein Proxy muss das erlauben.
Die Variablen `MARIE_BANK_FETCH`, `MARIE_YAXI_KEY_ID` und `MARIE_YAXI_SECRET` der ersten Fassung
werden ignoriert; der Start warnt, wenn eine noch gesetzt ist.

### Agenten

| Variable | Bedeutung | Standard |
|---|---|---|
| `MARIE_AGENT_CLIENT_ID` | Kennung des vorregistrierten Clients für lokale Werkzeuge. | `marie-local-agent` |
| `MARIE_AGENT_GRANT_DAYS` | Tage, die ein Agent ohne neue Zustimmung verbunden bleibt | 90 |
| `MARIE_AGENT_DCR` | `1` schaltet die dynamische Registrierung von Clients ein | aus |
| `MARIE_AGENT_DCR_TOKEN` | Token, das ein Client bei der dynamischen Registrierung vorweisen muss | leer |

Siehe [agenten.md](agenten.md).

### Nur für Docker und Proxmox

`MARIE_IMAGE` (Name des Images, Standard `marie:local`), `MARIE_PROJECT` (Compose-Projekt,
Standard `marie-app`), `MARIE_ENV_FILE` (Pfad der Konfigurationsdatei), `MARIE_BACKUP_DIR` (Ziel der
Backups), `MARIE_BACKUP_KEEP_DAYS` (Aufbewahrung der nächtlichen Archive in Tagen, Standard 30, 0 = nie löschen; gilt
nur, solange auf der Seite **Backup** nichts eingestellt ist),
`MARIE_DOMAIN` und `MARIE_TLS` (von `setup.sh` gesetzt). Die Datenbank-Passwörter
(`MARIE_DB_ADMIN_PASSWORD`, `MARIE_DB_OWNER_PASSWORD`, `MARIE_DB_APP_PASSWORD`) erzeugt `setup.sh`.

## Speicher und PDFs

Ein PDF von außen gilt als feindliche Eingabe. MARIE liest es nie im eigenen Prozess, sondern in
einem Kindprozess (höchstens zwei gleichzeitig), den der Server bei Überschreiten von
`MARIE_PDF_MEMORY_MB` oder nach 30 Sekunden beendet. Näheres in [../DEPLOYMENT.md](../DEPLOYMENT.md)
und [../spikes/0039-pdf-isolation-notes.md](../spikes/0039-pdf-isolation-notes.md).

## Texterkennung für Scans und Fotos

Die Texterkennung (siehe [e-rechnungen-und-auslesen.md](e-rechnungen-und-auslesen.md#scans-und-fotos)) braucht drei
Dateien mit zusammen rund 13 MB, die nicht im Quellcode liegen. Sie kommen von Hugging Face und werden gegen eine
Prüfsumme geprüft.

- **Mit Docker** holt sie der Bau des Images. Dafür braucht der Rechner beim ersten Mal eine Verbindung zu
  `huggingface.co`; im Betrieb nie.
- **Ohne Docker** holen Sie sie einmal mit `pnpm ocr:models` und starten den Server neu.

Beim Start schreibt der Server, ob die Texterkennung bereit ist. Fehlen die Dateien, funktioniert alles andere;
Scans und Fotos werden dann nicht von den Regeln gelesen und die Werte eines Modells bleiben ungeprüft. Mit den Dateien
liest MARIE jedes hochgeladene Foto und jeden Scan, auch ohne Modell, in einem eigenen Prozess (bis zu rund 1 GB
Speicher, einige Sekunden); Fotos und Scans, die vor dem Einspielen der Dateien hochgeladen wurden, bleiben im Eingang,
bis sie noch einmal hochgeladen werden.

## Server-Steuerung mit der App für den Mac

Wer MARIE auf einem Mac entwickelt oder betreibt, kann die [App für den Mac](app-fuer-mac.md) bauen und darin die
**Server-Steuerung** einschalten. Sie kennt drei Umgebungen: die Entwicklung (der Server aus dem Quellordner), eine
Installation auf diesem Mac (`deploy/marie`) und eine auf einem Server, der über SSH erreichbar ist. Für jede gibt es
Start, Stopp, Neustart, Status und Logs, für die ersten beiden die Migration und für den Server "Ship", das den Stand von
`main` überträgt und dort aktualisiert. Quellordner, Adressen und der Name des Servers stehen in den Einstellungen der
App auf dem Mac, nicht im Repository. Die App führt nur aus, was auch im Terminal ginge; für den Betrieb ist sie nicht
nötig.

## Für Agenten

Der Betrieb der Installation (Skripte, Backup, Schlüssel) ist kein Befehl und für Agenten nicht
erreichbar. Befehle zum Lesen des Zustands gibt es im Programm (zum Beispiel `audit.verify`, siehe
[befehle/README.md](befehle/README.md)).

## Grenzen

- Auf einer echten Proxmox-VM läuft MARIE seit dem 20. Dezember 2026; das nächtliche Backup wurde dort noch
  nicht beobachtet.
- `cap_drop: ALL` in `compose.yaml` wurde nur mit Docker Desktop probiert.
- Ein fehlschlagender `reseal`, der `marie` am Start hindert, wurde nur im Erfolgsfall in einem echten
  Stapel getestet.
- HTTPS hinter einem Reverse-Proxy ist nur mit Tailscale überprüft.
- Die festgelegten Image-Digests werden von Hand aktualisiert.
- Das Wiederherstellungsblatt wurde im Druck nicht begutachtet; die Eingabeaufforderungen von
  `restore` und `setup.sh --recovery` wurden nie von Hand getippt (der Smoke-Test nutzt die Umgebung).
- Die Backups sagen in ihrer Liste nicht, ob sie die Exporte aus dem alten System enthalten.
- Die Server-Steuerung der App für den Mac wurde noch nicht mit einem echten Befehl gegen eine echte Installation
  ausprobiert.

## Siehe auch

- [../DEPLOYMENT.md](../DEPLOYMENT.md), [../spikes/0033-deployment-notes.md](../spikes/0033-deployment-notes.md)
- [sicherung.md](sicherung.md) (das Backup vor einer Aktualisierung), [einstellungen.md](einstellungen.md), [agenten.md](agenten.md)
- [../adr/0034-backup-key-and-recovery-sheet-in-the-web-app.md](../adr/0034-backup-key-and-recovery-sheet-in-the-web-app.md)
- [../adr/0064-updates-from-the-web-app.md](../adr/0064-updates-from-the-web-app.md)
