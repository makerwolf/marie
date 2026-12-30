# Einstellungen

Die Seite **Einstellungen** sammelt alles, was nicht zum täglichen Buchen gehört: die Daten Ihrer
Firma, wie Rechnungen nummeriert werden, Fahrzeuge, Bankkonten, das Zugriffsprotokoll und Ihren
eigenen Zugang (Passwort, Authenticator, angemeldete Geräte, Sprache und Darstellung). Einige
Bereiche haben eine eigene Seite im Handbuch; hier stehen die Verweise.

## Wo Sie es finden

- Navigation: **Einstellungen**, Gruppe "System"; auch im Benutzermenü und in der Befehlspalette (`Strg+K`: Profil, Erscheinungsbild, Passwort und Authenticator, Sitzungen).
- Adresse: `/settings`; Unterseiten `/settings/company`, `/settings/vehicles`,
  `/settings/access-log`, `/settings/bank-accounts`, `/settings/account` und weitere (siehe Tabelle).
- Tastenkürzel: `g` dann `s`.

Die Seite ist eine Übersicht: Über der Liste steht ein Suchfeld **Einstellungen durchsuchen**, darunter
vier Gruppen mit je einer Liste. Jede Zeile ist ein Link auf eine eigene Seite und zeigt Titel und einen
kurzen Satz. Eine Zeile erscheint nur, wenn Ihre Rolle den Bereich sehen darf; eine Gruppe ohne Zeile
fehlt ganz. Auf jeder Seite darunter führt oben der Pfad **Einstellungen / Name der Seite** zurück.

Das Suchfeld findet Zeilen nach Titel, Satz und einigen Stichwörtern (Groß- und Kleinschreibung und
Akzente zählen nicht); es sagt, wie viele Einstellungen es gefunden hat. Mit Escape leeren Sie es.

| Gruppe | Zeile | Seite | Beschrieben in |
|---|---|---|---|
| **Unternehmen** | **Meine Firma** | `/settings/company` | unten |
| | **Layouts** | `/settings/layouts` | [layouts.md](layouts.md) |
| | **Kalkulator** | `/settings/calculator` (Stand für alle, ändern nur Inhaber) | [kalkulator.md](kalkulator.md#einrichten) |
| | **Kategorien** | `/settings/categories` | unten |
| | **Fahrzeuge** | `/settings/vehicles` | unten |
| | **Personen** | `/settings/members` (nur Inhaber) | [personen.md](personen.md) |
| **Bank und Belege** | **Bankkonten** | `/settings/bank-accounts` | unten, [bank.md](bank.md) |
| | **Bankabruf** | `/settings/bank-fetch` (nur Inhaber) | [bankabruf.md](bankabruf.md) |
| | **Belegerkennung** | `/settings/extraction` (Stand für alle, ändern nur Inhaber) | [e-rechnungen-und-auslesen.md](e-rechnungen-und-auslesen.md) |
| | **E-Mail-Versand** | `/settings/mail` (nur Inhaber) | [versand-per-e-mail.md](versand-per-e-mail.md) |
| **Daten** | **Import aus dem alten System** | `/settings/import` | [import-sevdesk.md](import-sevdesk.md) |
| | **Eröffnungssalden** | `/settings/opening-balances` | [eroeffnung.md](eroeffnung.md) |
| | **Übergabepaket** | `/handover` | [uebergabepaket.md](uebergabepaket.md) |
| | **Buchungen für die Steuerberatung** | `/booking-file` | [buchungsdatei.md](buchungsdatei.md) |
| | **Backup** | `/settings/backup` | [sicherung.md](sicherung.md) |
| | **Zugriffsprotokoll** | `/settings/access-log` (nur Inhaber) | unten |
| | **Einrichtung** | nur wenn die Einrichtungsliste ausgeblendet ist; die Zeile hat statt des Links den Knopf **Einrichtungsliste wieder anzeigen** | [erste-schritte.md](erste-schritte.md) |
| **Mein Konto** | **Profil** (rechts Ihr Name) | `/settings/account` | [Ihr Zugang](#ihr-zugang) |
| | **Erscheinungsbild** | `/settings/appearance` | [unten](#erscheinungsbild-und-farbschemata) |
| | **Anmeldung und Sicherheit** | `/settings/security` | [Ihr Zugang](#ihr-zugang) |
| | **Sitzungen** | `/settings/sessions` | [Ihr Zugang](#ihr-zugang) |

## Meine Firma

Die Seite **Meine Firma** ("Ihre Daten, wie sie auf Rechnungen stehen, und die Nummernkreise der
Rechnungen") hat fünf Teile. Ändern dürfen Sie mit dem Recht,
Rechnungen zu bearbeiten; wer nur lesen darf, sieht die Felder gesperrt.

### Firmendaten

Alles in diesem Formular wird auf Rechnungen gedruckt. Mit dem Ausstellen friert MARIE den jeweiligen
Stand in die Rechnung ein: Spätere Änderungen betreffen nur neue Rechnungen, nie bereits ausgestellte
(der Hinweis steht oben auf der Seite). Fehlt noch etwas, nennt die Seite es unter **Für Rechnungen
fehlt noch**; ohne Firmendaten kann keine Rechnung ausgestellt werden.

| Gruppe | Felder |
|---|---|
| **Name und Anschrift** | **Name laut Firmenbuch oder Gewerbe**, **Straße und Hausnummer**, **Adresszusatz**, **Postleitzahl**, **Ort**, **Land** |
| **Steuerliche Angaben** | **UID-Nummer**, **Steuernummer**, **Firmenbuchnummer** |
| **Kontaktdaten** | **Ansprechperson für Rechnungen** (steht in der E-Rechnung als Kontakt für Rückfragen, mit Telefon und E-Mail-Adresse von hier; leer: der Name des Unternehmens), **E-Mail-Adresse**, **Telefon**, **Webseite** |
| **Bankverbindung** | **Kontoinhaber**, **IBAN**, **BIC**. Die IBAN wird auf Aufbau und Prüfziffer geprüft, der BIC auf seinen Aufbau; mit einem Fehler darin wird nicht gespeichert. |
| **Für Rechnungen** | **Zahlungsziel in Tagen** (0 bis 365; gilt für neue Rechnungen, wenn der Kontakt nichts anderes hat), **Erlöskonto für neue Zeilen** (leer: das Konto, das der Kontenplan für Dienstleistungen vorsieht), **Zahlen mit Code auf Rechnungen drucken**, **Fußzeile der Rechnung** (bis 500 Zeichen) |
| **Private IBANs** | siehe unten |

Pflichtfelder sind Name, Straße, Postleitzahl und Ort. Unter **UID-Nummer** und **Steuernummer** prüft
MARIE nur das Format, nicht ob die Nummer vergeben ist. **Speichern** meldet **Gespeichert.** und
nennt gegebenenfalls Hinweise zu einzelnen Feldern.

**Aus dem alten System übernehmen.** Über dem Formular kann MARIE die Firmendaten als Vorschlag aus
sevdesk holen: aus dem gewählten Export des Imports oder mit dem Token des alten Kontos
(**Firmendaten abrufen**; der Token wird nicht gespeichert). Der Vorschlag zeigt Feld für Feld, was in
**Meine Firma** steht und was im alten System; angekreuzt sind die Felder, die noch leer sind.
**Ausgewählte ins Formular übernehmen** füllt das Formular, ohne zu speichern: Die Felder tragen den
Vermerk **Aus dem alten System übernommen, noch nicht gespeichert.**, und erst **Speichern** ändert
**Meine Firma**. Was MARIE nicht übernimmt (zum Beispiel das Land, die Umsatzsteuer-Behandlung),
steht unter **Nicht übernommen** mit dem Grund. Siehe [import-sevdesk.md](import-sevdesk.md).

**Zahlen mit Code.** Das Feld druckt einen QR-Code unten rechts auf das PDF der Rechnung, den die
Banking-App als Überweisung liest (Betrag, IBAN und Rechnungsnummer sind eingetragen). Es braucht eine
IBAN und gilt für Rechnungen in Euro; in jeder Rechnung lässt sich die Wahl ändern. Ohne IBAN ist das
Feld gesperrt und sagt es. Siehe
[ADR-0039](../adr/0039-scan-to-pay-code-on-invoices.md).

**Private IBANs.** Unter **Private IBANs** tragen Sie Ihre privaten Konten ein (**IBAN
hinzufügen**, **Entfernen**; höchstens 10). Eine Bankbewegung von oder zu einer dieser IBANs schlägt
MARIE als Privatentnahme oder Privateinlage vor, bucht sie aber nie von selbst. Die IBANs stehen auf
keiner Rechnung. Siehe [privat.md](privat.md).

### Logo

Das Logo steht links oben auf Rechnungen, Stornos und Angeboten, die Sie danach ausstellen; bereits
ausgestellte behalten das Logo vom Tag der Ausstellung. **Logo hochladen** nimmt PNG oder JPEG
(höchstens 1 MB, kein CMYK); gedruckt wird in einem Feld von höchstens 60 × 20 mm. **Logo entfernen**
nimmt es weg. Vorher müssen die Firmendaten gespeichert sein. Das Setzen oder Entfernen ist eine neue
Fassung der Firmendaten wie jede andere Änderung.

### Nummernkreise

Jede Rechnung bekommt die nächste Nummer ihrer Reihe, lückenlos. Es gibt drei Reihen: **Rechnungen**,
**Stornobelege** und **Angebote**. Pro Reihe zeigt die Karte das **Muster**, den **Neubeginn** und die
nächste Nummer ("Die nächste Nummer ist …", oder "Die Reihe beginnt mit der ersten Rechnung.").

**Ändern** (mit dem Recht, Rechnungen auszustellen) öffnet den Dialog **Nummernkreis ändern**:

1. Lesen Sie die Warnung **Bitte lesen, bevor Sie ändern**; sie kommt vom Server und hängt vom Stand
   der Reihe ab.
2. **Muster**: Zeichen, `{YYYY}` oder `{YY}` für das Jahr und genau ein Zähler wie `{seq:4}`.
3. **Neubeginn**: **Jedes Jahr bei 1 beginnen** oder **Nie neu beginnen**.
4. **Nächster Zähler**: eine ganze Zahl, zum Beispiel um die Nummern eines früheren Systems
   fortzusetzen.
5. Die Zeile **Die nächste Nummer wäre …** zeigt eine Vorschau. **Nummernkreis ändern** wird erst
   freigegeben, wenn die Vorschau gültig ist.

Die Änderung ist nicht umkehrbar (ein Agent braucht dafür Ihre Freigabe).

### Rechnungen nach dem Ausstellen ändern

Eine Einstellung mit drei Stufen, wie streng MARIE damit ist, eine ausgestellte Rechnung wieder zu
öffnen ([ADR-0019](../adr/0019-reopening-issued-invoices.md)):

| Stufe | Wirkung |
|---|---|
| **Streng** | Eine ausgestellte Rechnung lässt sich nicht mehr ändern; ein Fehler wird mit Storno und neuer Rechnung korrigiert. |
| **Bis zur Herausgabe** (Standard) | Wiedereröffnen geht, solange die Rechnung MARIE nicht verlassen hat: als PDF heruntergeladen, exportiert, versendet oder von einem Agenten abgerufen. Nur hier ansehen zählt nicht. |
| **Mit Warnung** | Wiedereröffnen geht auch nach Herunterladen oder Versenden, nach einer Warnung und mit Begründung. |

**Gilt jetzt** kennzeichnet die aktive Stufe. Bei jeder Stufe protokolliert MARIE jede Änderung und
jeden Download; Rechnungen mit erfassten Zahlungen, stornierte Rechnungen und Stornorechnungen lassen
sich nie wieder öffnen. Eine Änderung der Stufe bestätigen Sie in einem Dialog (**Einstellung
ändern?**); der **Verlauf der Einstellung** darunter zeigt, wer wann von welcher Stufe zu welcher
wechselte. Das ist keine Steuerberatung; ob die lockereren Stufen steuerlich zulässig sind, ist noch
nicht bestätigt. Mehr in [rechnungen.md](rechnungen.md).

### Steuerprofil

Das Steuerprofil (Regelbesteuerung oder Kleinunternehmer, Istbesteuerung, Voranmeldungszeitraum, Gewinnermittlung)
legen Sie beim Start fest, siehe [erste-schritte.md](erste-schritte.md). Die Oberfläche hat keine
Seite, die es danach anzeigt oder ändert; es ist nur durch eine neue Periode mit dem Befehl
`tax_profile.set` zu ändern.

## Fahrzeuge

Unter **Fahrzeuge** halten Sie fest, welche Fahrzeuge Ihr Unternehmen wann genutzt hat. Die Art des
Fahrzeugs entscheidet, ob die Vorsteuer aus seinen Kosten abgezogen werden darf. Genutzt wird das
beim Import aus sevdesk: Wenn genau ein Fahrzeug im Zeitraum eines Kontos in Nutzung war, schlägt
MARIE den Steuercode passend zur Art vor. Gebucht wird dadurch nichts.

1. Wählen Sie **Fahrzeug anlegen** (mit dem Recht, das Hauptbuch zu ändern).
2. **Bezeichnung** (zum Beispiel Marke und Modell oder das Kennzeichen), **Art**, **Genutzt ab** und
   **Genutzt bis** (leer lassen, solange Sie das Fahrzeug nutzen).
3. Bei einem Fahrzeug mit 0 g CO2/km können Sie die **Anschaffungskosten (brutto)** angeben, den
   Preis samt Umsatzsteuer.
4. **Speichern**.

Die **Art** hat vier Werte: **Pkw oder Kombi (mit CO2-Ausstoß)**, **Fahrzeug mit 0 g CO2/km (Pkw,
Kombi oder Motorrad)**, **Kleinlastkraftwagen oder Kleinbus ("Fiskal-LKW")** und **Motorrad (mit
CO2-Ausstoß)**. Jede Zeile in der Liste hat **Ändern** und **Löschen**; Löschen fragt nach ("Gebucht
ist damit nichts …", **Ja, löschen**). Die Seite sagt selbst, dass nichts davon von einer
Steuerberatung geprüft wurde.

Für ein Fahrzeug mit 0 g CO2/km gelten Grenzen nach den Anschaffungskosten (UStR Rz 1985): bis
40.000 Euro voller Vorsteuerabzug; darüber bis 80.000 Euro bleibt der Abzug, aber auf den Teil über
40.000 Euro fällt Eigenverbrauchsbesteuerung an, die MARIE nicht bucht; über 80.000 Euro gibt es
keinen Vorsteuerabzug. Unter jedem solchen Fahrzeug steht ein Satz, in welchem Bereich es liegt
(oder dass die Kosten nicht angegeben sind und die Grenzen daher nicht geprüft werden konnten). Ob
die Grenzen auch für Leasing und Miete gelten, ist nicht geklärt: Fragen Sie Ihre Steuerberatung.
Die Grenzen wirken nur auf die Vorschläge des Imports. Hintergrund: [ADR-0038](../adr/0038-proposals-for-the-import-mappings.md).

## Kategorien

Unter **Kategorien** (`/settings/categories`; auch über die Befehlspalette, `Strg+K`) stehen die Ausgabenkategorien Ihres
Kontenplans: alle Ausgabenkonten, die keine Systemkonten sind. Einnahmenkategorien und andere Konten stehen hier nicht.
Die Zeile erscheint für alle, die das Hauptbuch lesen dürfen. Oben sagt die Seite, dass eine Vorgabe nur für künftige
Belege gilt und keinen Beleg ändert, der schon erfasst ist.

Jede Kategorie ist eine Zeile mit Name, Nummer und den Marken **Eigene** (selbst angelegt), **Importiert** und
**Archiviert**. Eine Kurzfassung steht dabei: der Privatanteil der Vorgabe ("Privatanteil 20 %" oder "Keine Vorgabe") und
bei einer eigenen Kategorie, als was sie im Jahresabschluss zählt ("zählt als …" oder "Nicht zugeordnet"). Mit dem Knopf
auf dem Namen klappt die Zeile auf (Tastatur: Eingabetaste). Eine Eingabe, die Sie noch nicht gespeichert haben, bleibt
erhalten, wenn Sie die Zeile zuklappen, solange Sie auf der Seite bleiben.

Aufgeklappt zeigt eine Zeile:

- den **üblichen Steuercode** der Kategorie, wenn sie einen hat, und den **abzugsfähigen Anteil**, wenn er unter 100 %
  liegt (nur zur Ansicht; beides ändern Sie hier nicht);
- den Abschnitt **Privatanteil**: **Privatanteil in Prozent** (zum Beispiel 20 oder 12,5; größer als 0 und höchstens 100),
  **Wie ermittelt?** (höchstens 200 Zeichen) und **Vorgabe speichern**. Hat die Kategorie eine Vorgabe, gibt es auch
  **Vorgabe entfernen**. Dieselbe Vorgabe setzen Sie auch auf der Prüfseite eines Belegs
  ([belege.md](belege.md)); hier sehen Sie alle auf einmal;
- bei einer **eigenen** Kategorie den Abschnitt **Jahresabschluss**: unter **Zählt als** wählen Sie die Kategorie des
  Jahresabschlusses und bestätigen mit **Zuordnen**; **Zuordnung zurücknehmen** nimmt die Wahl wieder weg; ein Link führt zum
  [Jahresabschluss](jahresabschluss.md). Eine Kategorie des Kontenplans zeigt diesen Abschnitt nicht: Sie ist ihre eigene
  Kategorie.

Über der Liste suchen Sie nach Name oder Nummer (Akzente und Groß- und Kleinschreibung zählen nicht) und schränken mit
**Nur mit Vorgabe** ein. Archivierte Kategorien sind zunächst ausgeblendet; gibt es welche, zeigt der Schalter
**Archivierte anzeigen** sie in derselben Liste, und die Seite sagt, wie viele archivierte Kategorien eine Vorgabe haben.
Eine archivierte Kategorie behält ihre Vorgabe; Sie können sie setzen, ändern und entfernen. Sie wirkt wieder, sobald die
Kategorie aktiv ist.

Ändern dürfen Sie mit dem Recht, Buchungen zu erfassen (Inhaber, Mitglied, Steuerberatung mit Buchungsrecht). Ohne dieses
Recht sehen Sie die Liste mit den Werten als Text, ohne Felder und Knöpfe. Jeder Knopf führt einen Befehl aus
(`account.set_private_share_default`, `account.set_report_category`); nichts wird für mehrere Kategorien auf einmal
gespeichert. Die Seite funktioniert am Telefon (die Felder stehen untereinander).

Was die Seite nicht kann: Kategorien anlegen, umbenennen oder archivieren (das geht über Agenten, siehe
[journal.md](journal.md)), die Nummer der Kennzahl im Formular zeigen (sie hängt vom Jahr ab; sie steht im
Jahresabschluss), Einnahmenkategorien oder den üblichen Steuercode ändern. Hintergrund:
[ADR-0052](../adr/0052-settings-page-for-categories.md).

## Bankkonten

Die Seite **Bankkonten** listet die Konten, für die Sie Kontoauszüge einlesen: Geschäftskonto,
Kreditkarte oder PayPal-Konto. Das erste Bankkonto bucht auf das Konto "Bank" Ihres Kontenplans, jedes
weitere bekommt ein eigenes Konto. Pro Konto zeigt die Seite **IBAN**, **Startdatum**, **Nahtdatum**,
**Stand** (**In Verwendung** oder **Stillgelegt**) und ob eine **CSV-Spaltenzuordnung** gespeichert ist.

**Bankkonto anlegen** und **Bearbeiten** (mit dem Schreibrecht für die Bank) öffnen ein Formular:
**Name**, **IBAN** (frei lassen bei einer Karte oder einem PayPal-Konto), **Startdatum**
(Bewegungen davor gelten nicht als offen), **Nahtdatum** (bis einschließlich diesem Tag stammen die
Bewegungen aus dem bisherigen System) und **In Verwendung**. Ein stillgelegtes Konto erscheint nicht
mehr bei neuen Buchungen; was darauf gebucht ist, bleibt. Wie Kontoauszüge eingelesen und zugeordnet
werden, steht in [bank.md](bank.md), der Bankabruf in [bankabruf.md](bankabruf.md).

Die Karte **Automatisch buchen** hat zwei Schalter, beide anfangs aus:
[eindeutige Zuordnungen](bank.md#eindeutige-zuordnungen-automatisch-buchen) und
[Umbuchungen zwischen eigenen Konten](bank.md#umbuchungen-zwischen-eigenen-konten). Für die Umbuchungen braucht das
andere Konto eine **IBAN**; das geht auch bei einem Sparkonto, für das Sie keine Kontoauszüge einlesen.

## Zugriffsprotokoll

Das **Zugriffsprotokoll** zeigt, wer wann den Inhalt einer Datei gelesen hat: eine Rechnung, einen
Beleg, ein Dokument einer Serie oder einen Kontoauszug. Ansehen in MARIE, Herunterladen, Export und
Abruf durch Agenten stehen getrennt. Das Protokoll lässt sich nicht abschalten und nicht ändern; das
Lesen des Protokolls steht selbst nicht darin. Es ist für den Inhaber gedacht; andere Rollen sehen
einen Hinweis. Ein Link darauf steht auch am Ende von **Meine Firma**.

Filter (**Filter anwenden**, **Zurücksetzen**):

| Filter | Werte |
|---|---|
| **Worauf** | **Rechnungen und Belege**, **Nur Rechnungen**, **Nur Rechnungen aus dem Archiv**, **Nur Belege**, **Nur wiederkehrende Belege**, **Nur Kontoauszüge** |
| **Art des Zugriffs** | **angesehen**, **heruntergeladen**, **von einem Agenten abgerufen**, **exportiert**, **versendet**, **Namen und Texte des Imports gelesen** |
| **Wer** | eine Person, oder **Ich (…)** |
| **Agent** | ein verbundener Agent |
| **Von**, **Bis (einschließlich)** | Zeitraum |

Die Tabelle hat die Spalten **Wann**, **Wer**, **Was**, **Art** und **Weg** (**in der App**,
**Programmierschnittstelle**, **Agent**, **E-Mail**, **Hintergrundauftrag**). **Ältere Einträge
laden** holt mehr.

## Ihr Zugang

Die Gruppe **Mein Konto** hat vier Seiten:

- **Profil** (`/settings/account`): Name, E-Mail-Adresse, Organisation und **Rolle** (**Inhaber**,
  **Mitarbeit**, **Nur Lesen (Steuerberatung)**). Wer nur lesen darf, sieht den Hinweis **Sie haben
  Lesezugriff** und die Liste seiner Berechtigungen.
- **Erscheinungsbild** (`/settings/appearance`): Sprache, Farbschema und Hell oder Dunkel; siehe den
  nächsten Abschnitt.
- **Anmeldung und Sicherheit** (`/settings/security`): drei Abschnitte, jeder mit einem Knopf. Das
  Formular mit **Aktuelles Passwort** und dem **Code aus der App oder Wiederherstellungscode** (MARIE
  fragt zur Sicherheit bei jeder Änderung noch einmal) erscheint erst nach dem Knopf, an Ort und Stelle;
  **Abbrechen** schließt es wieder.
  - **Passwort ändern**: mit **Neues Passwort**. Alle anderen Geräte werden abgemeldet. Danach zeigt der
    Abschnitt, dass das Passwort geändert ist.
  - **Authenticator neu verbinden**: zum Beispiel bei einem neuen Telefon. **Neuen Schlüssel erzeugen**,
    neue App einrichten, **Neue App bestätigen**. Bis dahin gilt die alte App. Danach bekommen Sie neue
    Wiederherstellungscodes, und alle anderen Geräte werden abgemeldet.
  - **Neue Wiederherstellungscodes**: **Neue Codes erzeugen**; die bisherigen werden ungültig.
- **Sitzungen** (`/settings/sessions`): die angemeldeten Geräte, mit Gerät, Adresse und letzter
  Aktivität. **Beenden** meldet ein Gerät ab, **Alle anderen beenden** alle außer diesem. Im Abschnitt
  **Angemeldet bleiben** bestimmt **Angemeldet bleiben für (Tage)**, wie lange eine Anmeldung mit
  "Angemeldet bleiben" gilt (höchstens der angezeigte Wert); es gilt ab der nächsten solchen Anmeldung.

## Erscheinungsbild und Farbschemata

Die Seite **Erscheinungsbild** hat drei Wahlfelder:

- **Sprache**: gilt nur für diesen Browser.
- **Hell / Dunkel** (**Wie das System**, **Hell**, **Dunkel**): gilt nur für diesen Browser. Auf dem Laptop
  kann es dunkel sein und auf dem Telefon hell. Die Wahl **Wie das System** folgt der Einstellung des
  Geräts.
- **Farbschema**: gehört zu Ihrer Person und gilt auf jedem Gerät, auf dem Sie sich anmelden. Es ändert
  die Farben und sonst nichts: keine Schrift, keine Abstände.

Bei **Farbschema** haben Sie die Wahl:

- **Keine Wahl**: MARIE zeigt seine Standardfarben. Wünscht das System mehr Kontrast, nimmt MARIE das
  Farbschema **Hoher Kontrast**.
- Die Farbschemata von MARIE: **Standard**, **Hoher Kontrast**, **Wald** und **Graphit**, jeweils hell
  und dunkel. Wer **Standard** wählt, behält die Standardfarben auch dann, wenn das System mehr Kontrast
  wünscht.
- Ihre eigenen Farbschemata, falls Sie welche hochgeladen haben.

Die Wahl gilt sofort. Hat ein Farbschema nur eine Variante (nur hell oder nur dunkel), ist **Hell / Dunkel**
gesperrt, und ein Satz sagt, warum. Die Anmeldeseite zeigt dieses Gerät mit den zuletzt geladenen Farben;
sie bleiben nach dem Abmelden erhalten, wie die Sprache. Die Seiten, auf denen ein Agent um Zugriff
bittet, sehen für alle gleich aus. Dokumente wie Rechnungen ändern sich nicht: dafür sind die Layouts da.

### Eigene Farbschemata

Ein Farbschema ist eine Datei mit Farben. Unter **Eigene Farbschemata** laden Sie eine `.json`-Datei hoch
(höchstens 16 KB). Jede Datei wird ein neues Farbschema; es gibt höchstens 20 pro Person. Pro Farbschema
können Sie **Umbenennen**, **Herunterladen** und **Löschen**. Vor dem Löschen fragt MARIE; war das
Farbschema gewählt, ist danach keines gewählt. Unter **Vorlagen** laden Sie die Farbschemata von MARIE als
Ausgangspunkt herunter.

Ein Beispiel:

```json
{
  "format": "marie-theme",
  "version": 1,
  "name": "Wald",
  "light": { "accent": "#1f6b3a", "bg": "#faf9f5" },
  "dark": { "accent": "#7fd39a" }
}
```

- `format` und `version` stehen immer so da. `name` hat 1 bis 60 Zeichen.
- `light`, `dark` oder beide. Fehlt eine Farbe, nimmt MARIE die Farbe des Standards für dieselbe Variante.
  Eine kurze Datei genügt also.
- Die Farben heißen `bg`, `surface`, `surface-sunken`, `line`, `line-strong`, `text`, `text-muted`,
  `accent`, `accent-hover`, `on-accent`, `accent-soft`, `danger`, `danger-soft`, `ok`, `ok-soft`, `warn`,
  `warn-soft`, `focus`, `shadow` und `backdrop`. Jedes andere Wort ist ein Fehler.
- Eine Farbe hat die Form `#rrggbb`. Nur `backdrop` darf auch `#rrggbbaa` haben. Andere Schreibweisen wie
  `red` oder `rgb(…)` gibt es nicht.

Eine Datei, die nicht stimmt, nimmt MARIE nicht auf und sagt, was fehlt. Eine Datei mit zu wenig Kontrast
nimmt MARIE ebenfalls nicht auf. MARIE bleibt bei der Stufe AA der WCAG 2.2: Text, Akzent-, Gefahr-,
Erfolgs- und Warnfarbe brauchen 4,5 : 1 gegen die Flächen, Rahmenlinie (`line-strong`) und Fokusring
(`focus`) 3 : 1. Die Meldung nennt jedes Farbpaar mit Variante, gefundenem und nötigem Verhältnis, zum
Beispiel "Hell: text-muted auf bg, gefunden 1,60 : 1, nötig 4,5 : 1". Ändern Sie die Farben und laden Sie
die Datei neu hoch.

Ein gespeichertes Farbschema bleibt in Gebrauch, auch wenn es nach einer Aktualisierung von MARIE nicht
mehr besteht (zum Beispiel weil MARIE eine neue Farbe eingeführt hat). Dann zeigt der Abschnitt eine
Warnung mit den Farbpaaren. Laden Sie die Datei herunter, ergänzen Sie sie und laden Sie sie wieder hoch.

## Für Agenten

- `organization_profile.get` und `organization_profile.set` lesen und setzen die Firmendaten (`set`
  ist nicht umkehrbar und braucht eine Freigabe, auch für IBAN und UID-Nummer);
  `organization_logo.store` speichert ein Logo.
- `number_sequence.list`, `number_sequence.preview` und `number_sequence.set` für die Nummernkreise
  (`set` ist nicht umkehrbar).
- `invoice_policy.get` und `invoice_policy.set` für die Stufe der Wiedereröffnung.
- `tax_profile.get`, `tax_profile.list`, `tax_profile.options`, `tax_profile.set` für das
  Steuerprofil.
- `vehicle.list`, `vehicle.create`, `vehicle.update`, `vehicle.delete` für Fahrzeuge.
- `bank_account.list`, `bank_account.create`, `bank_account.update` für Bankkonten.
- `file_access.list` liest das Zugriffsprotokoll.
- `audit.verify` prüft die Kette des Änderungsprotokolls.

Siehe [befehle/organization_profile.md](befehle/organization_profile.md),
[befehle/number_sequence.md](befehle/number_sequence.md),
[befehle/invoice_policy.md](befehle/invoice_policy.md), [befehle/tax_profile.md](befehle/tax_profile.md),
[befehle/vehicle.md](befehle/vehicle.md), [befehle/account.md](befehle/account.md), [befehle/bank_account.md](befehle/bank_account.md) und
[befehle/file_access.md](befehle/file_access.md).

## Grenzen

- Das Lesen der Originaldatei eines Dokuments, das beim Import herausfällt, steht nicht im
  Zugriffsprotokoll; das Protokoll kennt nur gespeicherte Dateien.
- Es gibt keine Seite, die das Steuerprofil anzeigt oder ändert.
- Farbschemata lassen sich nur als Datei anlegen; einen Editor mit Vorschau gibt es noch nicht. Sprache und
  Hell / Dunkel sind pro Browser, nicht pro Person; ein Standard für die ganze Installation fehlt.
- Eine Änderung der Fahrzeuge lädt das Formular der Zuordnung im Import neu und verwirft nicht
  gespeicherte Eingaben; die Kommandozeile des Imports kennt keine Fahrzeuge.
- Der Wechsel zwischen Brutto- und Nettoverrechnung der Umsatzsteuer ist nicht möglich, sobald
  Buchungen vorliegen.

## Siehe auch

- [erste-schritte.md](erste-schritte.md), [sicherung.md](sicherung.md), [rechnungen.md](rechnungen.md),
  [bank.md](bank.md), [bankabruf.md](bankabruf.md), [versand-per-e-mail.md](versand-per-e-mail.md),
  [eroeffnung.md](eroeffnung.md), [import-sevdesk.md](import-sevdesk.md), [privat.md](privat.md)
- [ADR-0019](../adr/0019-reopening-issued-invoices.md), [ADR-0038](../adr/0038-proposals-for-the-import-mappings.md),
  [ADR-0039](../adr/0039-scan-to-pay-code-on-invoices.md),
  [ADR-0040](../adr/0040-private-withdrawals-deposits-and-income-tax.md),
  [ADR-0061](../adr/0061-themes-as-files-of-the-person.md)
