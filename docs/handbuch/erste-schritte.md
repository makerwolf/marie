# Erste Schritte

Diese Seite führt durch den ersten Start von MARIE: die Einrichtung des Zugangs, die Anmeldung, die
ersten Fragen nach der Anmeldung und den Aufbau der Oberfläche. MARIE ist ein Programm für
Buchhaltung, Belege und Rechnungen von Einzelunternehmen in Österreich. Es läuft auf Ihrem eigenen
Server und wird im Browser bedient.

Die Installation selbst steht nicht hier: siehe [betrieb.md](betrieb.md) und
[../DEPLOYMENT.md](../DEPLOYMENT.md).

## Wo Sie es finden

| Was | Adresse |
|---|---|
| Ersteinrichtung des Zugangs | `/setup` (nur solange noch kein Zugang besteht) |
| Anmeldung | `/sign-in` |
| Erste Fragen nach der Anmeldung | `/start` (nur solange kein Steuerprofil besteht) |
| Übersicht | `/` |

Ruft jemand eine Adresse ohne Anmeldung auf, leitet MARIE zur Anmeldung weiter, oder zur
Einrichtung, wenn es noch keinen Zugang gibt. Nach der Anmeldung geht es dorthin zurück, wo Sie
hinwollten.

## Ersteinrichtung des Zugangs

Die Einrichtung läuft einmal, auf einem neuen Server. Der Fortschritt steht oben auf der Seite
("Einrichtung, Schritt 1 von 5"): **Zugang**, **Authenticator**, **Wiederherstellungscodes**,
**Anmelden**, **Start**.

1. Beim Start gibt der Server einen Link zur Einrichtung aus. Er steht im Protokoll des Servers
   unter "FIRST-RUN SETUP" (wo Sie das Protokoll finden, steht in [betrieb.md](betrieb.md)); mit der
   Docker-Installation zeigt ihn `deploy/marie setup-link`. Der Link enthält den Einrichtungstoken
   und gilt, bis der erste Zugang bestätigt ist.
2. Öffnen Sie den Link. Auf der Seite **MARIE einrichten** fehlt dann das Feld **Einrichtungstoken**;
   die Seite sagt, dass der Token aus dem Link kommt. Tragen Sie **Ihr Name**, **E-Mail-Adresse**,
   **Passwort** und **Name Ihres Unternehmens** ein. Haben Sie nur die Adresse `/setup` ohne Link
   geöffnet, tragen Sie zusätzlich den **Einrichtungstoken** ein (`deploy/marie setup-token` oder
   die Zeile unter "FIRST-RUN SETUP"). Nimmt der Server den Token aus dem Link nicht an, erscheint
   das Feld wieder. Das **Land**
   ist fest Österreich (AT). Das Passwort braucht eine Mindestlänge; weitere Regeln gibt es nicht,
   eine lange Wortfolge ist besser als ein kurzes Passwort mit Sonderzeichen. Die Seite zeigt beim
   Tippen, wie stark das Passwort ist. **Weiter zum Authenticator**.
3. **Authenticator-App verbinden**: Öffnen Sie eine Authenticator-App (zum Beispiel FreeOTP,
   Aegis oder die Ihres Passwortmanagers), scannen Sie den QR-Code oder tippen Sie den **Schlüssel
   zum Eintippen** ein (mit **Schlüssel kopieren** in die Zwischenablage). Geben Sie den
   sechsstelligen **Code aus der App** ein und wählen Sie **Code bestätigen**.
4. **Wiederherstellungscodes sichern**: MARIE zeigt Ihnen einmal eine Liste von
   Wiederherstellungscodes. Jeder gilt nur einmal und ersetzt den Code der App, wenn Sie Ihr
   Telefon verlieren. Speichern Sie die Liste (**Alle kopieren** oder **Als Textdatei speichern**),
   bestätigen Sie **Ich habe die Codes gespeichert.** und wählen Sie **Weiter zur Anmeldung**.
   Die Codes zeigt MARIE nicht ein zweites Mal; neue Codes erzeugen Sie unter
   [Einstellungen](einstellungen.md).
5. **Zum ersten Mal anmelden**: Der eben bestätigte Code der App ist verbraucht. Warten Sie auf den
   nächsten Code (höchstens 30 Sekunden) oder nehmen Sie einen Wiederherstellungscode.

Wurde die Einrichtung unterbrochen, sagt die Seite es und verlangt Ihre Angaben noch einmal; sie
geht dann an derselben Stelle weiter. Über **Zurück zu Schritt 1** kehren Sie zum ersten Schritt
zurück. Ist die Einrichtung abgeschlossen, führt `/setup` zur Anmeldung.

### Statt neu zu beginnen: aus einem Backup wiederherstellen

Hat der Server den Backup-Dienst, steht über dem Formular **Haben Sie schon ein Backup von MARIE?**
mit **Aus einem Backup wiederherstellen**. Startet der Dienst noch, sagt die Seite es und fragt von
selbst weiter. Auf dem Bildschirm wählen Sie die Backup-Datei (oder
ein Backup, das schon auf dem Server liegt; die Liste lädt erst auf Ihren Wunsch) und tippen den
**Backup-Schlüssel** und den **MARIE_SECRET_KEY** vom Wiederherstellungsblatt ein. Ohne das Blatt
lässt sich das Backup nicht öffnen. Haben Sie die Seite ohne den Link geöffnet, tragen Sie auch hier
den Einrichtungstoken ein. Ist das Backup älter als der jetzige Schlüssel, brauchen Sie einen
der früheren Schlüssel vom Blatt. MARIE prüft vorher, ob beide Schlüssel aus 32 Byte in Base64
bestehen. Die Schlüssel gehen nur an den Server und bleiben nirgends im Browser gespeichert; wird die
Seite nicht über HTTPS aufgerufen, warnt MARIE, dass sie unverschlüsselt durchs Netz gingen. Die Seite
zeigt die Schritte der Wiederherstellung und überlebt einen Neustart des Servers und ein Neuladen. Ist
ein Schlüssel falsch, kehren Sie mit der schon hochgeladenen Datei zum Formular zurück. Am Ende melden
Sie sich mit E-Mail-Adresse, Passwort und Authenticator-App **von damals** an; danach brauchen Sie
ein neues Wiederherstellungsblatt. Über **Neu beginnen, ohne Backup** geht es zurück zum Formular der
Einrichtung.

Wer die Installation einrichtet, ist danach Inhaber der Installation. Das ist wichtig für den
Backup-Schlüssel, siehe [sicherung.md](sicherung.md).

## Anmeldung mit Passwort und Code

1. Auf **Anmelden** tragen Sie **E-Mail-Adresse** und **Passwort** ein. Mit **Angemeldet bleiben**
   bleibt die Anmeldung auch nach dem Schließen des Browsers erhalten; wählen Sie das nur auf einem
   Gerät, das nur Sie benutzen. Dann **Weiter**.
2. Auf **Code eingeben** tippen Sie den **Sechsstelligen Code** Ihrer Authenticator-App ein. Er
   wechselt alle 30 Sekunden. Dann **Anmelden**.
3. Haben Sie die App nicht zur Hand, wählen Sie **Wiederherstellungscode verwenden** und geben einen
   Code der Form `abcde-fghij` ein. Jeder Code gilt einmal. **Stattdessen den Code aus der App
   verwenden** führt zurück.

Nach mehreren falschen Eingaben verlangt MARIE eine Wartezeit ("Bitte warten Sie noch … s"). Ist die
Anmeldung zwischen Passwort und Code abgelaufen, beginnen Sie von vorn.

Passwort, Authenticator, Wiederherstellungscodes und die Liste Ihrer angemeldeten Geräte ändern Sie
unter **Einstellungen**, siehe [einstellungen.md](einstellungen.md). Wer sein Gerät verliert und
keinen Wiederherstellungscode mehr hat, kommt nur über den Betreiber des Servers wieder hinein
(Befehl `pnpm auth:reset <E-Mail>`, siehe [betrieb.md](betrieb.md)).

## Die ersten Fragen: der geführte Start

Nach der ersten Anmeldung stellt MARIE auf der Seite `/start` Fragen, bevor Sie buchen können. Ohne
Steuerprofil kann MARIE nichts buchen. Hintergrund:
[ADR-0033](../adr/0033-guided-start-with-the-move-from-sevdesk-and-the-bank-connection.md).

**Woher kommen Ihre Daten?** Dazu gibt es drei Antworten:

| Antwort | Folge |
|---|---|
| **Von sevdesk umziehen** | MARIE übernimmt Belege, Rechnungen und Buchungen aus einem sevdesk-Konto. Sie gehen in den Import, siehe [import-sevdesk.md](import-sevdesk.md). Das Datum, ab dem MARIE rechnet, schlägt MARIE aus dem Export vor. |
| **Neu beginnen** | Sie legen Umsatzsteuer und Startdatum fest und beginnen ohne alte Daten (nächster Abschnitt). |
| **Später entscheiden** | Gilt nur für diese Browsersitzung; MARIE fragt beim nächsten Besuch wieder. |

Die Antwort lässt sich später ändern (auf der Übersicht, siehe unten).

### Steuerangaben festlegen (Neu beginnen)

Auf **Steuerangaben festlegen** genügen zwei Angaben:

1. **Wie versteuern Sie Ihre Umsätze?** Zur Wahl stehen die **Regelbesteuerung** (Sie weisen
   Umsatzsteuer aus und können Vorsteuer abziehen) und der **Kleinunternehmer** (keine
   Umsatzsteuer, kein Vorsteuerabzug).
2. **Gilt ab**: das Datum, ab dem Ihre Buchungen mit diesen Angaben gebucht werden. MARIE kennt die
   Steuerregeln nur für einen begrenzten Zeitraum; ein Datum außerhalb weist die Seite ab.

Darunter zeigt MARIE als **Voreinstellungen**, was es für Ihre Wahl vorläufig setzt: **Zeitpunkt der
Umsatzsteuer** (zum Beispiel Istbesteuerung), **Voranmeldungszeitraum**, **Gewinnermittlung** und
**Umsatzsteuer in der Gewinnermittlung**. Das ist keine Steuerberatung. Mit **Einrichtung
abschließen** legt MARIE den Kontenplan und das erste Steuerprofil an.

Das lässt sich nicht löschen: Steuerangaben ändern Sie später nur durch eine neue Periode. Eine
Seite dafür gibt es in der Oberfläche heute nicht; der Befehl `tax_profile.set` ist über Agenten
und Freigaben erreichbar.

Solange kein Steuerprofil besteht (etwa nach der Wahl "Von sevdesk umziehen"), zeigt jede Seite
einen Hinweis **Die Einrichtung ist nicht abgeschlossen** mit dem Link **Einrichtung fortsetzen**
oder **Steuerprofil im Import festlegen**.

## Die Einrichtungsliste auf der Übersicht

Auf der [Übersicht](uebersicht.md) zeigt MARIE die Liste **Einrichtung**, solange etwas offen ist.
Jede Zeile zeigt **Erledigt** oder **Offen** und einen Link zur passenden Seite:

- **Woher kommen Ihre Daten?** (hier lässt sich die Antwort nachholen oder ändern),
- **Steuerprofil**, **Firmendaten** ([Meine Firma](einstellungen.md)),
- **Import aus sevdesk** (nur nach der Antwort "Von sevdesk umziehen"),
- **Bankkonto**, **Bankabruf (freiwillig)**, **E-Mail-Versand**,
- **Backup-Schlüssel** (nur für den Inhaber der Installation).

Eine Zeile erscheint nur, wenn Sie den Gegenstand sehen dürfen. Mit **Ausblenden** verbergen Sie die
Liste; unter **Einstellungen** bringt **Einrichtungsliste wieder anzeigen** sie zurück.

## Der Aufbau der Oberfläche

Links steht die Hauptnavigation in drei Gruppen, oben die Organisation, Ihre Rolle und das
Benutzermenü.

| Gruppe | Bereiche (Kürzel mit `g`) |
|---|---|
| Täglich | **Übersicht** (`g u`), **Angebote** (`g o`), **Kalkulator** (`g l`), **Rechnungen** (`g i`), **Belege** (`g r`), **Bank** (`g b`), **Freigaben** (`g a`), **Rückfragen** (`g f`) |
| Aufzeichnungen | **Journal** (`g j`), **Anlagen** (`g n`), **Jahresabschluss** (`g y`), **Privat** (`g p`), **Umsatzsteuer** (`g v`), **Kontakte** (`g k`), **Artikel** (`g t`) |
| System | **Agenten** (`g c`), **Einstellungen** (`g s`) |

Neben **Freigaben** steht die Zahl der offenen Freigaben, wenn es welche gibt; MARIE fragt sie alle
30 Sekunden neu ab. Neben **Rückfragen** steht die Zahl der Rückfragen mit neuen Beiträgen (jede Minute
neu abgefragt); siehe [rueckfragen.md](rueckfragen.md).

Die Seiten der einzelnen Bereiche: [belege.md](belege.md), [bank.md](bank.md),
[rechnungen.md](rechnungen.md), [angebote.md](angebote.md), [kalkulator.md](kalkulator.md), [journal.md](journal.md),
[anlagen.md](anlagen.md), [privat.md](privat.md), [umsatzsteuer.md](umsatzsteuer.md),
[kontakte.md](kontakte.md), [artikel.md](artikel.md), [agenten.md](agenten.md),
[einstellungen.md](einstellungen.md).

### Benutzermenü, Organisation, Sprache, Darstellung

Das Benutzermenü oben rechts (Ihr Name) enthält Ihre E-Mail-Adresse und:

- **Einstellungen**,
- **Darstellung wechseln (jetzt: …)**: schaltet im Kreis zwischen **Wie das System**, **Hell** und
  **Dunkel**,
- **English** beziehungsweise **Deutsch**: wechselt die Sprache der Oberfläche,
- **Tastenkürzel**: öffnet die Liste der Tastenkürzel,
- **Abmelden**.

Sprache und Darstellung gelten nur für diesen Browser; auch **Einstellungen** hat dafür ein Feld
(**Sprache und Darstellung**). Die Oberfläche gibt es auf Deutsch (Österreich) und auf Englisch.

Gehören Sie zu mehreren Organisationen, steht oben links ein Menü **Organisation wechseln**. Beim
Wechsel öffnet MARIE die Übersicht der anderen Organisation.

### Befehlspalette

Mit `Strg K` (auf dem Mac `⌘ K`) oder der Schaltfläche **Suchen** öffnet sich die Befehlspalette, auch
während Sie in einem Feld tippen. Tippen Sie einen oder mehrere Wörter; ein Eintrag passt, wenn
alle Wörter in seinem Namen oder seinen Stichwörtern vorkommen (Groß- und Kleinschreibung und
Akzente zählen nicht). Pfeiltasten wählen, `Eingabe` öffnet, `Esc` schließt. Die Palette bietet:

- **Gehe zu**: jeden Bereich der Navigation, den Sie sehen dürfen,
- **Aktionen**: **Neues Angebot** und **Projekt kalkulieren** (mit dem Recht, Angebote zu ändern), mit dem Recht für die Bank
  **Offene Bankbewegungen ansehen**, **Bankkonten verwalten**, **Eröffnungssalden verwalten** und
  (mit Schreibrecht) **Kontoauszug hochladen**; außerdem **Hell oder dunkel umschalten**, **Sprache
  wechseln (Deutsch / English)** und **Tastenkürzel**.

### Tastenkürzel

`?` öffnet die Liste der Tastenkürzel (auch über das Benutzermenü). Die Kürzel mit einem einzelnen
Buchstaben wirken nicht, solange Sie in einem Feld tippen oder ein Dialog offen ist.

| Tasten | Wirkung |
|---|---|
| `Strg K` / `⌘ K` | Befehlspalette öffnen |
| `?` | Diese Hilfe öffnen |
| `g` dann `u` | Gehe zu Übersicht |
| `g` dann `r` | Gehe zu Belege |
| `g` dann `b` | Gehe zu Bank |
| `g` dann `i` | Gehe zu Rechnungen |
| `g` dann `o` | Gehe zu Angebote |
| `g` dann `l` | Gehe zu Kalkulator |
| `g` dann `a` | Gehe zu Freigaben |
| `g` dann `f` | Gehe zu Rückfragen |
| `g` dann `j` | Gehe zu Journal |
| `g` dann `n` | Gehe zu Anlagen |
| `g` dann `p` | Gehe zu Privat |
| `g` dann `v` | Gehe zu Umsatzsteuer |
| `g` dann `k` | Gehe zu Kontakte |
| `g` dann `t` | Gehe zu Artikel |
| `g` dann `c` | Gehe zu Agenten |
| `g` dann `s` | Gehe zu Einstellungen |
| `Esc` | Fenster schließen |
| `Tab` | Zum nächsten Element springen (`Umschalt Tab` zurück) |

Der zweite Buchstabe muss innerhalb von eineinhalb Sekunden folgen. Bereiche, die Ihre Rolle nicht
sieht, haben kein Kürzel.

Beim Prüfen eines Belegs ([belege.md](belege.md)):

| Tasten | Wirkung |
|---|---|
| `Strg S` / `⌘ S` | Speichern |
| `Strg Eingabe` / `⌘ Eingabe` | Nächster Schritt: als bereit markieren, dann buchen |
| `n` | Nächster Beleg (außerhalb von Feldern) |
| `h` | Dokument: ganze Höhe |
| `w` | Dokument: ganze Breite |
| `+` / `-` | Dokument: vergrößern und verkleinern |
| `r` | Dokument: drehen |
| `Bild auf` / `Bild ab` | Dokument: Seite zurück und vor |

In einer Rechnung ([rechnungen.md](rechnungen.md)):

| Tasten | Wirkung |
|---|---|
| `Strg S` / `⌘ S` | Jetzt speichern |
| `p` | Vorschau ein- oder ausblenden |
| `Alt ↑` / `Alt ↓` | Position nach oben oder unten schieben (in einem Feld der Position) |

In Datumsfeldern gelten mehrere Schreibweisen: zum Beispiel `15.3.2026`, `15.03.26` oder `1503` (dann
gilt das laufende Jahr). Das Symbol rechts im Feld öffnet einen Kalender: Ein Klick auf einen Tag übernimmt ihn. Mit der
Tastatur wählen die Pfeiltasten den Tag, `Bild auf` und `Bild ab` den Monat (mit `Umschalt` das Jahr), `Enter` übernimmt und
`Esc` schließt. Tage, die das Feld nicht annimmt, sind durchgestrichen.

## Rollen: was wer sieht

Jede Person hat in einer Organisation eine von drei Rollen. Sie steht unter **Einstellungen** im
Seite **Profil** (**Rolle**).

| Rolle | Was sie darf |
|---|---|
| **Inhaber** | Alles. Nur der Inhaber sieht das **Zugriffsprotokoll**, die Einstellungen für **E-Mail-Versand** und **Bankabruf**. |
| **Mitarbeit** | Alles, was Inhaber dürfen, außer dem Zugriffsprotokoll, dem E-Mail-Versand und dem Bankabruf. |
| **Nur Lesen (Steuerberatung)** | Sieht die Buchhaltung, ändert nichts. Es gibt keine **Freigaben** und keine **Agenten**, keine Buchungsfunktionen. Oben steht der Hinweis **Nur Lesen**; unter **Einstellungen** steht die Liste der Berechtigungen. |

Welche Bereiche in der Navigation erscheinen, hängt zusätzlich von den Berechtigungen ab: **Bank**
braucht das Leserecht für die Bank, **Anlagen** und **Privat** das Leserecht für das Hauptbuch,
**Artikel** das Leserecht für Artikel. Den **Kalkulator** sehen Sie mit dem Leserecht für Angebote, sobald
ein Anbieter eingerichtet ist ([kalkulator.md](kalkulator.md)); der Inhaber sieht ihn immer. Das Recht, den Backup-Schlüssel zu setzen, hat unabhängig von
der Rolle nur der Inhaber der Installation, siehe [sicherung.md](sicherung.md).

## Für Agenten

Die Einrichtungsfragen und die Steuerangaben sind auch als Befehle erreichbar:

- `setup.get` liest die Einrichtungsliste (Antwort auf die erste Frage, was offen ist).
- `setup.set_origin` beantwortet die Frage nach der Herkunft der Daten.
- `setup.set_list_dismissed` blendet die Einrichtungsliste aus oder wieder ein.
- `tax_profile.options`, `tax_profile.list`, `tax_profile.get` lesen Regelungen, Perioden und das
  geltende Steuerprofil.
- `tax_profile.set` legt eine neue Steuerperiode an (nicht umkehrbar, braucht Freigabe).
- `chart.install_country_template` legt den Kontenplan an.

Vollständig: [befehle/README.md](befehle/README.md), zum Beispiel [befehle/setup.md](befehle/setup.md)
und [befehle/tax_profile.md](befehle/tax_profile.md).

## Grenzen

- Der Weg ohne Steuerprofil (Umzug von sevdesk) hat keinen automatischen Test gegen einen echten
  Server und wurde mit einem echten Export nicht benutzt.
- Nach der Bestätigung bei der Bank landet man auf der Bankseite, nicht dort, wo man begonnen hat.
- Der Startschritt zeigt sein spätestes Datum erst beim Absenden.
- "Später entscheiden" wird nur im Browser gemerkt, nicht auf dem Server.
- Die Texte der Voreinstellungen sind keine Steuerberatung und wurden nicht von einer Steuerberatung
  geprüft.

## Siehe auch

- [uebersicht.md](uebersicht.md), [einstellungen.md](einstellungen.md), [sicherung.md](sicherung.md)
- [import-sevdesk.md](import-sevdesk.md), [betrieb.md](betrieb.md)
- [ADR-0018](../adr/0018-web-app-first-slice.md) (Oberfläche und Anmeldung),
  [ADR-0033](../adr/0033-guided-start-with-the-move-from-sevdesk-and-the-bank-connection.md)
  (geführter Start)
