# Die App für das iPhone

Mit der App "MARIE" scannen Sie Papierbelege dort, wo Sie sie bekommen, und schicken sie in den **Eingang** Ihres MARIE.
Außerdem sagen Sie ihr ein Projekt an, aus dem MARIE eine [Kalkulation](kalkulator.md) macht. Alles andere, von der Rechnung bis zur Bank, zeigt die App so wie der Browser. **MARIE selbst läuft weiter auf Ihrem
Server**; die App führt keine Bücher. Sie läuft auch auf dem iPad.

> Die App ist neu und erst wenig erprobt. Heben Sie das Papier auf, bis Sie
> den Beleg in MARIE gesehen haben.

Eigene Seiten für Angebote und Rechnungen sind geplant; bis dahin zeigt die App dafür die Web-Anwendung.

## Wo Sie es finden

Sie brauchen ein iPhone oder iPad mit iOS 18 oder neuer. Im App Store gibt es die App noch nicht. Man baut sie heute
selbst, auf einem Mac mit Xcode, dem Entwicklerprogramm von Apple; die Schritte stehen in
[ios/README.md](../../ios/README.md) (englisch).

## Der erste Start

1. Die App fragt unter **Mit MARIE verbinden**: "Unter welcher Adresse läuft Ihr MARIE?" Tragen Sie die Adresse ein, unter der
   Sie MARIE im Browser öffnen, zum Beispiel `https://marie.example`, und wählen Sie **Verbinden**.
2. Fragt das iPhone, ob MARIE Geräte im lokalen Netzwerk finden darf, erlauben Sie es, wenn Ihr Server in Ihrem eigenen
   Netz steht.
3. Tippen Sie auf **Anmelden** und melden Sie sich an ([erste-schritte.md](erste-schritte.md)). Der Eintrag heißt danach
   **Buchhaltung**. Setzen Sie das Häkchen
   **Angemeldet bleiben**, damit Belege auch später ohne neue Anmeldung ankommen.

Ohne `https://` geht es nur in privaten Netzen. Überall sonst wäre Ihr Passwort unterwegs lesbar.

### Der Code aus dem Passwortmanager

E-Mail-Adresse und Passwort schlägt das iPhone über der Tastatur vor, **den Code auf der zweiten Seite nicht**. In Safari
tut es das; in einer App, die eine Webseite zeigt, bietet iOS ihn nicht an. So kommt er trotzdem ins Feld:

1. Halten Sie den Finger auf dem leeren Codefeld, bis das Menü erscheint.
2. Wählen Sie **Automatisch ausfüllen**, dann **Passwörter**.
3. Öffnen Sie Ihren Eintrag für MARIE und tippen Sie auf den **Code**.

Mit der App "Passwörter" von Apple geht das. Mit anderen Passwortmanagern ist es nicht erprobt; kopieren Sie den Code dort
sonst und wählen Sie im selben Menü **Einsetzen**. Mit **Angemeldet bleiben** brauchen Sie ihn selten.

## Einen Beleg scannen

1. Tippen Sie auf **Beleg scannen**. Beim ersten Mal fragt das iPhone nach der Kamera.
2. Halten Sie das iPhone über den Beleg. Der Scanner von Apple findet den Rand und begradigt die Seite. Schließen Sie ihn mit
   seiner Schaltfläche zum Sichern ab.
3. Die App zeigt den Beleg. Ziehen Sie die Seite mit zwei Fingern größer, um zu prüfen, ob alles lesbar ist.
4. Wählen Sie:
   - **Speichern**: Der Beleg geht als eine PDF in den **Eingang** von MARIE.
   - **Weitere Seite**: Der Scanner öffnet sich noch einmal, und die Seite kommt zum selben Beleg.

Über das Menü mit den drei Punkten ordnen oder löschen Sie Seiten und fügen mit **Foto als Seite hinzufügen** ein Bild aus Ihren
Fotos an. Mit **Foto wählen** auf der ersten Seite beginnen Sie gleich mit einem Foto. Fotos schneidet die App nicht zu.

Unterbricht Sie etwas, bleibt der Scan auf dem iPhone, bis Sie ihn speichern oder verwerfen.

## Belege auf dem Weg

Unter **Belege an MARIE** steht, wo Ihre Belege sind:

| Anzeige | Bedeutung |
|---|---|
| **Wird übertragen …** | Der Beleg ist unterwegs. |
| **Im Eingang von MARIE** | Er ist da. **Beleg öffnen** zeigt ihn zum Prüfen und Buchen ([belege.md](belege.md)). |
| **War schon da** | MARIE hat genau diese Datei schon. |
| **Wartet: …** | Kein Netz, Server nicht erreichbar oder nicht angemeldet. Der Beleg geht von selbst hinaus, sobald es wieder geht. |
| **Nicht angenommen: …** | MARIE nimmt ihn nicht, etwa weil er zu groß ist. Mit **Teilen** sichern Sie ihn anderswo. |

**Verwerfen** löscht einen wartenden Beleg vom iPhone. Er ist dann noch nicht bei MARIE; die App fragt deshalb nach.

Öffnen Sie die App noch einmal, wenn ein Beleg gewartet hat: Im Hintergrund lässt das iPhone sie nur kurz weiterarbeiten.

## Ein Projekt ansagen

1. Tippen Sie auf der ersten Seite auf **Projekt ansagen** und dann auf **Ansagen**. Beim ersten Mal fragt das iPhone nach dem Mikrofon.
2. Beschreiben Sie das Projekt: Mengen, Stunden und Preise so, wie Sie sie einem Kollegen sagen würden. Die Worte erscheinen beim Sprechen;
   blasse können sich noch ändern. Mit **Fertig** hören Sie auf, mit **Weiter ansagen** sprechen Sie weiter.
3. **Lesen Sie den Text nach, vor allem die Zahlen**, und bessern Sie ihn aus. Haben Sie sich beim Ansagen verbessert, streichen Sie die falsche Stelle.
4. Unter dem Text steht, wohin er geht und was das Modell dazu sieht. **Kalkulieren** schickt ihn an Ihr MARIE, und die App öffnet die
   [Kalkulation](kalkulator.md#die-kalkulation). Ist dort kein Modell eingeschaltet, heißt die Schaltfläche **Ohne Modell anlegen**.

**Ihre Sprache wird auf dem iPhone zu Text.** Nach Angabe von Apple geht dabei kein Ton an Apple, und MARIE speichert keine Aufnahme. Fehlt dem iPhone
die Sprache noch, fragt die App, ob sie sie einmal von Apple laden darf.

Das geht ab iOS 26 und nicht auf jedem Gerät. Sonst sagt es die App; tippen Sie dann in das Feld und diktieren Sie mit der Mikrofontaste der
Tastatur. Ob Apple dieses Diktat auf dem Gerät verarbeitet, hängt von den Einstellungen des iPhones ab.

Der Text bleibt auf dem iPhone, bis MARIE ihn hat, auch ohne Netz und nach einem Neustart der App. Der Papierkorb oben rechts löscht ihn.
Wer keine Angebote schreiben darf, sieht den Eintrag nicht.

## Der Rest von MARIE

**Buchhaltung** öffnet MARIE wie im Browser. Oben links kommen Sie mit **Start** zurück zur ersten Seite, oben rechts stehen **Zurück** und
**Neu laden**.

Eine heruntergeladene Datei zeigt die App gleich an. Mit **Teilen** sichern Sie sie; schließen Sie die Vorschau, löscht die App ihre Kopie. Von
einer fremden Seite, zum Beispiel der Anmeldung Ihrer Bank, lädt sie eine Datei nur, wenn Sie "Datei von … laden?" bestätigen. "Download
gesperrt: …" heißt: Die Datei kam aus einem eingebetteten Teil einer fremden Seite oder ohne `https` aus dem Internet.

## Den Server wechseln

Das Zahnrad auf der ersten Seite öffnet die **Einstellungen** mit der Adresse. Ein anderer Server hat eine eigene Anmeldung. Belege, die
noch auf den alten warten, bleiben auf dem iPhone und gehen **nicht** von selbst an den neuen; Sie können sie dort
hinschicken oder verwerfen.

## Grenzen

- Jeder Scan kommt als **Ausgabe** an. Für eine Einnahme wählen Sie auf der Seite des Belegs **Als Einnahme behandeln**.
- Die App kennt einen Server auf einmal.
- Was noch nicht bei MARIE ist (Belege, ein angesagtes Projekt), liegt nur auf diesem iPhone und in keinem Backup.
- Das Ansagen ist mit dem Mikrofon eines echten iPhones noch nicht erprobt. Es versteht Deutsch und Englisch, je nachdem, welche der beiden Sprachen
  auf dem iPhone zuerst eingestellt ist, und endet, wenn Sie die App verlassen oder ein Anruf kommt. Was bis dahin verstanden wurde, bleibt.
- Bricht die Verbindung genau beim Abschicken ab, kann eine Kalkulation doppelt entstehen. Löschen Sie die überzählige.
- Mitteilungen und das Teilen aus anderen Apps gibt es noch nicht. Am Mac geht das [Teilen](app-fuer-mac.md#belege-teilen).
