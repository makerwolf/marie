# Die App für den Mac

Mit der App "MARIE" arbeiten Sie in einem eigenen Fenster statt im Browser, und ein Symbol in der Menüleiste
zeigt, ob Ihr MARIE erreichbar ist. Die App zeigt die Weboberfläche Ihres Servers: Buchhaltung, Belege und
Rechnungen sind dieselben wie im Browser. **MARIE selbst läuft weiter auf Ihrem Server**; die App allein führt keine
Bücher und braucht eine Verbindung zu ihm. Nötig ist die App nicht, alles geht auch im Browser.

Papierbelege [scannen Sie mit dem iPhone](#mit-dem-iphone-scannen), aus anderen Programmen schicken Sie Belege über
[Teilen](#belege-teilen) in den Eingang.

Geplant sind weitere Mitteilungen, zum Beispiel über offene Freigaben; heute gibt es sie noch nicht.

## Wo Sie es finden

Sie brauchen einen Mac mit macOS 14 oder neuer.

1. Öffnen Sie die Seite [Releases](https://github.com/makerwolf/marie/releases) von MARIE und laden Sie beim obersten
   Release mit einer solchen Datei `MARIE-….dmg`. Sie steht unter **Assets**.
2. Öffnen Sie die Datei und ziehen Sie **MARIE** auf den Ordner **Applications** (Programme) daneben.
3. Öffnen Sie MARIE im Ordner **Programme**. macOS fragt beim ersten Mal, ob Sie das aus dem Internet geladene Programm
   öffnen wollen.

Neue Versionen holt sich die App danach [selbst](#updates-der-app).

Fragt macOS, ob MARIE Geräte im lokalen Netzwerk finden oder auf den Ordner **Downloads** zugreifen darf, erlauben
Sie es, wenn Ihr Server in Ihrem eigenen Netz steht und Sie Dateien aus MARIE speichern wollen.

### Selbst bauen

Statt der heruntergeladenen App können Sie eine eigene bauen. Dafür brauchen Sie den Quellcode von MARIE auf diesem Mac und
eine aktuelle Version von Xcode, dem Entwicklerprogramm von Apple.

Öffnen Sie das Programm **Terminal**, wechseln Sie in den Ordner `macos` des Quellcodes und führen Sie
`./build-app.sh` aus. Danach liegt `MARIE.app` im Ordner `macos/build`. Ziehen Sie sie in den Ordner **Programme**,
wenn sie bleiben soll, und öffnen Sie sie. Für eine neue Version beenden Sie die App und bauen sie noch einmal.

Für das [Teilen von Belegen](#belege-teilen) führen Sie stattdessen `./build-app.sh --signed` aus. Das geht nur mit einem
Zertifikat "Apple Development": Xcode legt es unter **Settings**, **Accounts** an. Fragt macOS nach dem Schlüsselbund,
erlauben Sie den Zugriff.

## Der erste Start

1. Die App fragt unter **Mit MARIE verbinden**: "Unter welcher Adresse läuft Ihr MARIE?"
2. Tragen Sie bei **Name** eine Bezeichnung ein (vorgeschlagen ist "MARIE") und bei **Adresse** die Adresse, unter
   der Sie MARIE im Browser öffnen, zum Beispiel `https://marie.example`. Ohne `https://` nimmt die App es an; für
   eine Installation auf diesem Mac nimmt sie `http://`.
3. Wählen Sie **Verbinden**. Die App prüft, ob dort ein MARIE antwortet, und öffnet dann die Anmeldung
   ([erste-schritte.md](erste-schritte.md)).

Antwortet niemand, können Sie **Trotzdem speichern** wählen, etwa wenn der Server gerade aus ist. Antwortet dort etwas
anderes als MARIE oder vertraut Ihr Mac dem Zertifikat nicht, sagt die App es und speichert nicht.

Ohne `https://` geht es nur auf diesem Mac und in privaten Netzen. Überall sonst würde Ihr Passwort lesbar übertragen.

## Fenster und Tabs

- **Neuer Tab** (⌘T) und **Neues Fenster** (⌘N) stehen im Menü **Ablage**. Ein Link, den MARIE in einem neuen Tab
  öffnet, wird ein Tab der App. Es sind die Tabs von macOS: Sie können sie ziehen und zu Fenstern machen.
- In der Symbolleiste stehen **Zurück**, **Vorwärts**, **Neu laden**, die Auswahl der Installation und
  **Im Browser öffnen**. Eine Adresszeile gibt es nicht.
- Beim nächsten Start öffnet die App die Fenster und Tabs wieder, die offen waren (höchstens 20). Seiten wie die
  Anmeldung öffnet sie nicht wieder. Eingaben kommen nicht zurück.
- Schließen Sie das letzte Fenster, läuft die App in der Menüleiste weiter. Im Dock steht sie nur, solange ein Fenster
  offen ist.

## Mehrere Installationen

Sie können mehrere MARIE eintragen, etwa die eigene Buchhaltung und eine zum Ausprobieren. Unter **Einstellungen…**
(⌘, oder das Zahnrad im Menüleisten-Fenster):

- **Installation hinzufügen**, dann **Name** und **Adresse** ausfüllen.
- **Als Entwicklung kennzeichnen** zeigt im Fenster oben einen farbigen Streifen **Entwicklung**, damit Sie eine
  Installation zum Ausprobieren nicht mit den echten Büchern verwechseln.
- **Standard-Installation** ist die, die die App ohne gemerkte Fenster öffnet.
- **Entfernen…** nimmt nur den Eintrag aus der App. MARIE und seine Daten bleiben.

Ein Fenster gehört immer zu einer Installation. Wählen Sie in der Symbolleiste eine andere, zeigt die App deren
Fenster oder öffnet eines. **Jede Installation hat eine eigene Anmeldung.** Ändern Sie die Adresse einer Installation,
melden Sie sich dort neu an.

## Anmeldung und Passwortmanager

Die Anmeldung ist die von MARIE: E-Mail-Adresse, Passwort und Code. Ihre Anmeldung im Browser gilt nicht in der App
und umgekehrt.

Passwortmanager **füllen die Felder in der App nicht von selbst aus**. Klicken Sie ins Feld und drücken Sie die
Tastenkombination Ihres Passwortmanagers; mit 1Password (⌘\) hat das geklappt. Sonst kopieren Sie Passwort und Code aus
ihm.

Setzen Sie auf einem Gerät, das nur Sie benutzen, das Häkchen **Angemeldet bleiben**. Die Anmeldung gilt dann in der
Regel 30 Tage, auch nach dem Beenden der App. Die Dauer stellen Sie unter [Einstellungen](einstellungen.md) bei
**Angemeldet bleiben für (Tage)** ein. Ohne das Häkchen müssen Sie sich viel früher wieder anmelden.

## Was im Browser aufgeht

Links zu anderen Websites öffnet Ihr Standardbrowser, E-Mail- und Telefonlinks das zugehörige Programm. Mit **Im
Browser öffnen** öffnen Sie die gezeigte Seite selbst im Browser; dort melden Sie sich eigens an.

## Anmeldung bei der Bank

Verbinden Sie ein Bankkonto ([bankabruf.md](bankabruf.md)), führt MARIE Sie zur Anmeldung Ihrer Bank und zurück. Das
geschieht **im Fenster der App**. Oben steht so lange **Fremde Seite:** mit dem Namen der Seite, und mit **Zurück zu
MARIE** brechen Sie ab. Prüfen Sie den Namen, bevor Sie Zugangsdaten eingeben. Mit einer echten Bank wurde das in der
App noch nicht ausprobiert.

## Dateien

- **Hochladen** geht wie im Browser über die Schaltflächen, zum Beispiel **Beleg hochladen**, und die Dateiauswahl.
- **Heruntergeladenes** (ein PDF, eine Datei für FinanzOnline, eine Liste) liegt im Ordner **Downloads**. Oben
  erscheint "„Name“ liegt in „Downloads“." mit **Im Finder zeigen**. Gibt es den Namen schon, bekommt die neue Datei
  eine Nummer. Klappt es nicht, steht dort "„Name“ konnte nicht geladen werden."
- **Von einer fremden Seite**, zum Beispiel der Anmeldung Ihrer Bank, lädt die App eine Datei nur, wenn Sie zustimmen: Sie fragt
  "Datei von … laden?" und nennt den Namen der Datei. "Download gesperrt: …" steht oben, wenn die Datei aus einem
  eingebetteten Teil einer fremden Seite kommt oder ohne `https` aus dem Internet. Solche Dateien lädt die App nie.
- **Drucken** mit ⌘P druckt die gezeigte Seite.

## Mit dem iPhone scannen

Das iPhone dient als Scanner, der Beleg liegt danach im Eingang von MARIE. Eine App auf dem iPhone brauchen Sie nicht.
Voraussetzung: Das iPhone liegt in der Nähe, beide Geräte sind mit demselben **Apple Account** angemeldet, und **WLAN** und
**Bluetooth** sind eingeschaltet. Mit einem iPad geht es ebenso.

1. Klicken Sie im Fenster oben rechts auf **Mit dem iPhone scannen** (das Symbol mit dem Blatt im Rahmen).
2. Wählen Sie **Vom iPhone oder iPad importieren** und bei Ihrem Gerät **Dokumente scannen**.
3. Fotografieren Sie am iPhone alle Seiten des Belegs und tippen Sie auf **Sichern**.

Der Beleg geht sofort und ohne Rückfrage als Ausgabe in den Eingang; eine Mitteilung sagt, wo er liegt.

- **Ein Scan ist ein Beleg,** auch mit mehreren Seiten. Scannen Sie verschiedene Belege also einzeln. Haben Sie mehrere in
  einem Scan, trennen Sie sie mit **Beleg teilen** ([belege.md](belege.md)). Mit **Foto aufnehmen** wird jedes Foto ein Beleg.
- **Wohin er geht,** steht im Menü: aus einem Fenster in die Installation dieses Fensters, sonst in die Standard-Installation.
- **Weitere Wege:** das Menü **Ablage**, dasselbe Symbol im Fenster der Menüleiste und ein **Kürzel**, das in jedem Programm
  gilt. Das Kürzel legen Sie in den **Einstellungen…** unter **Mit dem iPhone scannen** selbst fest, mit mindestens zwei der
  Tasten ⌃, ⌥, ⇧ und ⌘, darunter ⌃ oder ⌘. Voreingestellt ist keines.
- Ein Scan hat etwa 1 MB je Seite. Bei mehr als ungefähr 15 Seiten ist er dem Server meist zu groß; er bleibt dann auf
  diesem Mac ([unten](#wenn-ein-beleg-nicht-ankommt)).

Ist Ihr Gerät nicht in der Liste, entsperren Sie es und prüfen Sie Account, WLAN und Bluetooth.

## Belege teilen

In Mail, im Finder, in der Vorschau oder in Fotos schicken Sie einen Beleg direkt in den Eingang von MARIE.

**Einmal einschalten:** macOS zeigt ein neues Programm im Menü **Teilen** erst, wenn Sie es erlauben. Öffnen Sie die
Systemeinstellungen, dort **Allgemein**, **Anmeldeobjekte & Erweiterungen**, und schalten Sie bei den Erweiterungen zum
Teilen **MARIE** ein. Fehlt MARIE dort, starten Sie die App einmal.

**Teilen:** Klicken Sie mit der rechten Maustaste auf den Anhang oder die Datei, wählen Sie **Teilen** und dann **MARIE**.
Es geht sofort los, ohne Rückfrage. Eine Mitteilung sagt, wo der Beleg liegt; ein Klick darauf öffnet ihn. Beim ersten Mal
fragt macOS, ob MARIE Mitteilungen senden darf. Läuft die App nicht, startet sie.

- Der Beleg geht in die **Standard-Installation** ([Mehrere Installationen](#mehrere-installationen)), dort in die
  Organisation, in der Sie gerade angemeldet sind, und zwar als Ausgabe. Eine Einnahme stellen Sie auf der Prüfseite um.
- Jede Datei wird ein eigener Beleg. Möglich sind PDF, Bilder (auch HEIC vom iPhone, die App macht daraus ein JPEG) und
  E-Rechnungen als XML, in der Regel bis 20 MB je Datei.
- War dieselbe Datei schon da, entsteht kein zweiter Beleg.
- MARIE liest den Beleg gleich, wenn das eingerichtet ist ([Belegerkennung](belege.md)), und fragt nicht vorher, wofür er ist.

Ohne das Menü geht es auch: Ziehen Sie Dateien auf das Symbol von MARIE im Dock, oder wählen Sie im Finder **Öffnen mit**,
**MARIE**. Das geht genauso sofort hinaus; erst bei mehr als 20 Dateien fragt die App nach.

Eine E-Mail, deren Text selbst der Beleg ist, speichern Sie vorher als PDF (**Ablage**, **Als PDF exportieren …**).

## Wenn ein Beleg nicht ankommt

Ein gescannter oder geteilter Beleg steht dann im Fenster der Menüleiste unter **Belege an MARIE**, mit dem Grund:

- **Wartet:** Sie sind nicht angemeldet, oder der Server antwortet nicht. Der Beleg bleibt auf diesem Mac und geht von
  selbst hinaus, sobald es wieder möglich ist und die App läuft. **Anmelden** öffnet das Fenster dafür.
- **Nicht angenommen:** zum Beispiel eine andere Dateiart oder eine zu große Datei. **Erneut versuchen**, **Verwerfen**, oder
  mit dem Ordner-Symbol im Finder zeigen.

**Verwerfen** legt die Datei in den Papierkorb. Bei einem Scan ist das die einzige Kopie, bei einer geteilten Datei bleibt
Ihr Original, wo es ist.

## Ungespeicherte Eingaben

Hat ein **Rechnungs- oder Angebotsentwurf**, die **Prüfung eines Belegs**, ein **Layout** oder ein Schritt des
**Imports** ungespeicherte Eingaben und Sie schließen den Tab oder das Fenster, laden
neu, beenden die App oder ändern die Adresse der Installation, fragt die App unter **Ungespeicherte Eingaben**.
**Abbrechen** behält die Eingaben, **Verwerfen** wirft sie weg.

**Andere Seiten fragen nicht**, zum Beispiel Kontakte und die meisten Einstellungen. Speichern Sie dort, bevor Sie
schließen.

## Wenn etwas nicht geht

- **Der Server antwortet nicht:** Die App lädt die Seite von selbst, sobald er wieder antwortet. **Erneut versuchen**
  geht auch; mit Server-Steuerung gibt es zusätzlich **Starten**.
- **Zertifikat nicht vertrauenswürdig:** Die App baut die Verbindung nicht auf und bietet kein "trotzdem". Hat Ihr
  Server ein eigenes Zertifikat, importieren Sie es (oder die Stelle, die es ausgestellt hat) in der
  Schlüsselbundverwaltung und stellen Sie es auf **Immer vertrauen**. Kennen Sie das Zertifikat nicht, tun Sie das
  nicht.
- **Die Seite konnte nicht geladen werden:** **Erneut versuchen**.

## Die Menüleiste

Ein Klick auf das Symbol öffnet ein kleines Fenster mit den zuletzt [gescannten](#mit-dem-iphone-scannen)
und [geteilten](#belege-teilen) Belegen, Ihren Installationen und deren Zustand (**läuft**, **gestoppt**,
**unbekannt**). Ein Klick auf die Adresse öffnet das Fenster der Installation, **…** bietet **Im Browser öffnen**. Ein
Rechtsklick auf das Symbol öffnet ein Menü mit **MARIE öffnen** (das Fenster der Standard-Installation),
**Einstellungen…** und **Beenden**. Von selbst startet die App beim Anmelden am Mac nicht.

## Server-Steuerung

Die **Server-Steuerung** ist für Personen, die MARIE selbst betreiben ([betrieb.md](betrieb.md)). Sie ist
ausgeschaltet, bis Sie sie in den Einstellungen einschalten. **Sie führt Befehle auf diesem Mac aus** und auf Ihrem
Server, mit Ihren Rechten. Schalten Sie sie nur ein, wenn Sie das wollen; zum Buchen brauchen Sie sie nicht.

Bei jeder Installation legen Sie mit **Wird betrieben als** fest, wie sie betrieben wird:

| Wahl | Was die App steuert | Was Sie eintragen |
|---|---|---|
| **nicht von hier** | nichts | nichts |
| **Entwicklung** | den Server aus dem Quellcode auf diesem Mac | **Quellcode-Ordner** |
| **Produktion (lokal)** | eine Installation auf diesem Mac | **Installationsordner**, bei Bedarf **Compose-Projekt** und **Env-Datei** |
| **Produktion (remote)** | eine Installation auf einem Server | **Rechner (SSH)**, **Ordner auf dem Server**, **Quellcode-Ordner** |

Dann gibt es, je nach Art, **Start**, **Stopp**, **Neustart**, **Migration**, **Status**, **Logs**, **Web-App bauen**,
**Aktualisieren** und **Ship** (überträgt den Stand `main` auf den Server und aktualisiert ihn). Bevor die App eine
Installation in Produktion stoppt, neu startet, aktualisiert oder "Ship" ausführt, fragt sie nach. Die Anmeldung am
Server muss mit einem SSH-Schlüssel gehen; ein Passwort fragt die App nicht.

Die Befehle stehen im Menüleisten-Fenster und, solange die Server-Steuerung eingeschaltet ist und eine Installation
betrieben wird, im Bereich **Server** jedes Fensters: oben in der Mitte wählen Sie **Buchhaltung** oder **Server**. Die
Seite der Buchhaltung bleibt dabei geladen. Die Ausgabe der Befehle steht daneben. Läuft beim Beenden noch ein Befehl,
fragt die App (**Ein Befehl läuft noch**); ein gestarteter Entwicklungsserver läuft weiter.

## Updates der App

Eine **heruntergeladene** App aktualisiert sich selbst. Eine selbst gebaute App aktualisiert sich nie, unter **Einstellungen…** steht das bei **Updates der App**.

- Einmal am Tag sieht die App auf `makerwolf.github.io` nach, der Website von MARIE. Eine neue Version lädt sie von GitHub.
  Sie schickt keine Angaben über Sie oder Ihre Installationen mit.
- Installiert wird beim nächsten Beenden. Bis dahin steht im Fenster der Menüleiste **Neue Version …** mit **Jetzt neu
  starten**. Ihre Tabs öffnen sich danach wieder, und Sie bleiben angemeldet.
- Läuft ein Befehl der Server-Steuerung, ist der Neustart erst danach möglich. Gibt es ungespeicherte Eingaben, fragt die App wie
  beim Beenden.
- Von Hand geht es mit **MARIE**, **Nach Updates suchen …**. Beides, das Suchen und das Installieren, schalten Sie in den
  Einstellungen ab.

Das betrifft nur die App. Ihren Server aktualisieren Sie getrennt ([betrieb.md](betrieb.md)).

## Tastenkürzel

| Kürzel | Wirkung |
|---|---|
| ⌘T / ⌘N | **Neuer Tab** / **Neues Fenster** |
| ⌘W / ⇧⌘W | **Schließen** (Tab) / **Fenster schließen** |
| ⌃⇥ / ⌃⇧⇥ | nächster / vorheriger Tab |
| ⌘R | **Neu laden** |
| ⌘[ / ⌘] | **Zurück** / **Vorwärts** |
| ⌘F, ⌘G, ⇧⌘G | **Suchen…** auf der Seite, **Weitersuchen**, **Rückwärts suchen** |
| ⌘+ / ⌘− / ⌘0 | **Vergrößern** / **Verkleinern** / **Originalgröße** |
| ⌘P | **Drucken…** |
| ⌥⌘1 / ⌥⌘2 | **Buchhaltung** / **Server** |
| ⌘, | **Einstellungen…** |
| ⌘M | **Im Dock ablegen** |
| ⌘H / ⌥⌘H | **MARIE ausblenden** / **Andere ausblenden** |
| ⌘Q | **Beenden** |

Die Kürzel von MARIE selbst, etwa ⌘K, ⌘S und ⌘↩ ([erste-schritte.md](erste-schritte.md)), gelten auch in der App.

## Umstieg von "MARIE Helper"

"MARIE" ersetzt die frühere App "MARIE Helper". Beim ersten Start übernimmt sie einmal deren Einstellungen, ohne sie zu
ändern: die drei Installationen mit eingeschalteter Server-Steuerung. Läuft die alte App noch, sagt die neue es
(**„MARIE Helper“ läuft noch**). Beenden und löschen Sie die alte selbst, sonst stehen zwei Symbole in der Menüleiste.

## Für Agenten

Die App hat keine eigenen Befehle. Agenten arbeiten mit dem Server ([agenten.md](agenten.md)).

## Grenzen

- Die App ist neu. Wie sie im Alltag mit echten Büchern arbeitet, mit einer echten Bank, mit anderen Passwortmanagern als 1Password, beim
  Drucken, beim Hineinziehen von Dateien und mit VoiceOver, wurde noch nicht geprüft.
- Das Aktualisieren wurde bisher nur mit Testversionen erprobt, und nur auf einem Mac mit Apple-Prozessor.
- Die Darstellung stammt von der Technik von Safari; die Oberfläche wird vor allem in einem anderen Browser getestet.

## Siehe auch

- [erste-schritte.md](erste-schritte.md), [betrieb.md](betrieb.md), [bankabruf.md](bankabruf.md)
- [../adr/0072-desktop-app-for-macos.md](../adr/0072-desktop-app-for-macos.md) (englisch)
