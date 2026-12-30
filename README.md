# MARIE

**M**oney · **A**ccounting · **R**eceipts · **I**nvoices · **E**stimates

**Deutsch** · [English](README.en.md)

Open-Source-Buchhaltung für Selbständige und Einzelunternehmen, die keine
doppelte Buchführung brauchen. Ein durchgehender Weg vom Angebot bis zum
Finanzamt:

```
Estimates → Invoices → Receipts → Accounting → Money
```

Vom Angebot (Estimate) über Rechnung (Invoice), Beleg (Receipt) und
Buchhaltung (Accounting) bis zum Geld (Money). Von hinten gelesen ergeben
die Anfangsbuchstaben den Namen: **MARIE**. Und weil MARIE aus Österreich
kommt, passt der Name doppelt: Umgangssprachlich heißt das Geld hier
„die Marie“.

Zuerst Österreich, danach Deutschland und die Schweiz, dann der Rest
Europas. KI-Agenten bedienen MARIE über einen MCP-Server, der dieselben
Befehle benutzt wie die Oberfläche.

> **Stand: Alpha, nicht für die echte Buchhaltung bereit.** Der größte Teil
> der ersten Phase (Österreich) ist gebaut und mit Testdaten geprüft. Mit
> echten Büchern gibt es erst wenig Erfahrung und noch kein ganzes
> Steuerjahr. Nichts hier wurde von einer Steuerberaterin oder einem
> Steuerberater geprüft. MARIE ist keine Steuerberatung. Aktuelle Version: siehe [CHANGELOG.md](CHANGELOG.md).

## Inhalt

- [Für wen MARIE gedacht ist](#für-wen-marie-gedacht-ist)
- [So sieht MARIE aus](#so-sieht-marie-aus)
- [Was MARIE heute kann](#was-marie-heute-kann)
- [Was noch fehlt](#was-noch-fehlt)
- [Alpha: Rückmeldungen willkommen](#alpha-rückmeldungen-willkommen)
- [Ausprobieren](#ausprobieren)
- [Dokumentation](#dokumentation)
- [Entwicklung](#entwicklung)
- [Aufbau des Repositorys](#aufbau-des-repositorys)
- [Mitmachen und Lizenz](#mitmachen-und-lizenz)

## Für wen MARIE gedacht ist

- Einzelunternehmen und Freiberufler in Österreich mit
  Einnahmen-Ausgaben-Rechnung und Umsatzsteuer nach vereinnahmten
  Entgelten (Istbesteuerung), Kleinunternehmer eingeschlossen.
- Menschen, die ihre Daten selbst halten wollen: MARIE läuft auf dem
  eigenen Rechner oder Server ([Betrieb](docs/handbuch/betrieb.md)).
- Wer von sevdesk umsteigt: der Import übernimmt abgeschlossene Jahre wie
  gebucht und offene Jahre als gewöhnliche Jahre
  ([Umstieg von sevdesk](docs/handbuch/import-sevdesk.md)).
- Wer mit einer Steuerberatung zusammenarbeitet: Zugang für die Kanzlei,
  Rückfragen und ein Übergabepaket
  ([Personen und Steuerberaterzugang](docs/handbuch/personen.md)).

Warum es MARIE gibt und nach welchen Grundsätzen es gebaut wird, steht in
der [Vision](docs/VISION.md) (englisch).

## So sieht MARIE aus

Alle Bilder zeigen Testdaten. Ein Rechnungsentwurf mit der Vorschau daneben:

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/screenshots/dark/rechnung-bearbeiten.webp">
  <img src="docs/assets/screenshots/light/rechnung-bearbeiten.webp" alt="Der Rechnungsentwurf mit den Angaben links und der Vorschau des Dokuments rechts" width="100%">
</picture>

<table>
  <tr>
    <td width="50%" valign="top">
      <picture>
        <source media="(prefers-color-scheme: dark)" srcset="docs/assets/screenshots/dark/beleg-pruefen.webp">
        <img src="docs/assets/screenshots/light/beleg-pruefen.webp" alt="Ein Beleg in der Prüfung: links das Dokument, rechts die gelesenen Angaben" width="100%">
      </picture>
      <br><b>Belege:</b> das Dokument neben den gelesenen Angaben
    </td>
    <td width="50%" valign="top">
      <picture>
        <source media="(prefers-color-scheme: dark)" srcset="docs/assets/screenshots/dark/bank-vorschlag.webp">
        <img src="docs/assets/screenshots/light/bank-vorschlag.webp" alt="Eine Bankbewegung mit dem Vorschlag, sie zwei Belegen zuzuordnen, und der Begründung dazu" width="100%">
      </picture>
      <br><b>Bank:</b> Vorschläge zum Zuordnen, mit Begründung
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <picture>
        <source media="(prefers-color-scheme: dark)" srcset="docs/assets/screenshots/dark/umsatzsteuer-zeitraum.webp">
        <img src="docs/assets/screenshots/light/umsatzsteuer-zeitraum.webp" alt="Ein vorbereiteter Meldezeitraum: die Kennzahlen der U 30 und die Schätzung der Zahllast" width="100%">
      </picture>
      <br><b>Umsatzsteuer:</b> die Kennzahlen der U 30 mit Weg zur Buchung
    </td>
    <td width="50%" valign="top">
      <picture>
        <source media="(prefers-color-scheme: dark)" srcset="docs/assets/screenshots/dark/freigabe.webp">
        <img src="docs/assets/screenshots/light/freigabe.webp" alt="Eine offene Freigabe: das Vorhaben eines Agenten mit der Buchung, die entstehen würde" width="100%">
      </picture>
      <br><b>Agenten:</b> Freigabe mit Vorschau der Buchung
    </td>
  </tr>
</table>

Mehr Bilder zeigt der [Rundgang](https://makerwolf.github.io/marie/rundgang)
auf der Website.

## Was MARIE heute kann

Jeder Punkt führt zur passenden Seite im [Handbuch](docs/handbuch/README.md).

**Verkauf**

- [Angebote](docs/handbuch/angebote.md) und
  [Rechnungen](docs/handbuch/rechnungen.md): Entwürfe mit Live-Vorschau,
  lückenlose Nummern, Prüfung der Pflichtangaben, PDF/A-3 mit eingebetteter
  E-Rechnung (EN 16931), Storno, Erstattung, Wiederöffnen, ein Titel je
  Dokument.
- [Anzahlungs- und Schlussrechnungen](docs/handbuch/anzahlungs-und-schlussrechnungen.md),
  Rabatt auf das ganze Dokument, ein [Artikelkatalog](docs/handbuch/artikel.md)
  und [Kontakte](docs/handbuch/kontakte.md) mit UID-Prüfung,
  Ansprechpersonen und einer Adresse für E-Rechnungen.
- [Layouts](docs/handbuch/layouts.md) für das Aussehen der Dokumente und
  [Versand per E-Mail](docs/handbuch/versand-per-e-mail.md).

**Einkauf**

- [Belege](docs/handbuch/belege.md): hochladen, mit dem Dokument daneben
  prüfen, mit Vorschau buchen; Ausgaben und Einnahmen, Privatanteil je
  Zeile, mehrere Dateien je Beleg, ein PDF mit mehreren Rechnungen.
- [E-Rechnungen und Auslesen](docs/handbuch/e-rechnungen-und-auslesen.md):
  CII, UBL und ebInterface ohne OCR gelesen, auf Wunsch Feldvorschläge
  durch ein lokales Modell (Ollama) oder, nach Ihrer Zustimmung, durch
  einen externen Dienst; PDFs mit Text, Scans und Fotos liest MARIE
  auch ohne Modell (Regeln, bei Bildern mit einer eigenen Texterkennung auf dem Server).
- [Fremdwährung](docs/handbuch/fremdwaehrung.md),
  [wiederkehrende Belege](docs/handbuch/wiederkehrende-belege.md) und das
  [Anlagenverzeichnis](docs/handbuch/anlagen.md) mit Abschreibung und
  Abgang.

**Geld und Buchhaltung**

- [Bank](docs/handbuch/bank.md): Auszüge als camt.053 oder CSV einlesen,
  Umsätze zuordnen, eine Zahlung über mehrere Teile verrechnen, Spesen und
  Fremdwährungsbeträge aus dem Buchungstext; eindeutige Zuordnungen auf
  Wunsch automatisch gebucht; optional der [Bankabruf](docs/handbuch/bankabruf.md) über YAXI
  oder Erste Connect.
- [Journal und Kontenplan](docs/handbuch/journal.md): österreichischer
  Kontenplan und Steuercodes, Storno statt Ändern.
- [Umsatzsteuer](docs/handbuch/umsatzsteuer.md): Voranmeldung (U 30) je
  Zeitraum mit Weg bis zur Buchung, gespeicherte Meldungen mit Sperre, die
  Datei für FinanzOnline, die Zusammenfassende Meldung, die Steuer auf
  unbezahlte Einkäufe aus dem Ausland.
- [Steuerkonto](docs/handbuch/steuerkonto.md),
  [Privat](docs/handbuch/privat.md) (Entnahmen, Einlagen,
  Einkommensteuer) und der
  [Jahresabschluss](docs/handbuch/jahresabschluss.md) mit dem Bericht zur
  E 1a.
- Die [Übersicht](docs/handbuch/uebersicht.md) zeigt, was offen ist, was
  in einem Zeitraum auf die Konten kam und davon abging, und behält
  gesetzliche Grenzen im Blick.

**Umstieg, Zusammenarbeit, Betrieb**

- [Umstieg von sevdesk](docs/handbuch/import-sevdesk.md) in der
  Web-Anwendung oder [auf der Kommandozeile](docs/handbuch/import-kommandozeile.md),
  mit [Eröffnung und Übernahme](docs/handbuch/eroeffnung.md) der
  Anfangsbestände; Dokumente abgeschlossener Jahre bleiben auffindbar.
- [Personen](docs/handbuch/personen.md),
  [Rückfragen an die Steuerberatung](docs/handbuch/rueckfragen.md), das
  [Übergabepaket](docs/handbuch/uebergabepaket.md) und die
  [Buchungsdatei für RZL](docs/handbuch/buchungsdatei.md) (dort noch nicht
  eingelesen).
- [Agenten](docs/handbuch/agenten.md): MCP-Server mit OAuth, Rechten,
  Freigaben mit Vorschau und widerrufbarem Zugang. Alle Befehle stehen in
  der [Befehlsreferenz](docs/handbuch/befehle/README.md).
- [Backup](docs/handbuch/sicherung.md) und Wiederherstellung in der
  Web-Anwendung, mit Backup-Schlüssel und Wiederherstellungsblatt;
  [Installation auf Proxmox und Aktualisierung](docs/handbuch/betrieb.md);
  Anmeldung mit Passwort und Code (TOTP),
  Zugriffsprotokoll.
- Oberfläche auf Deutsch (Österreich) und Englisch.

## Was noch fehlt

Unter anderem: ein ganzes Steuerjahr mit echten Büchern, die Prüfung durch
eine Steuerberatung, die Übermittlung an FinanzOnline per Webservice. Was gebaut ist, was offen ist und was bewusst
weggelassen wird, steht in der [Roadmap](docs/ROADMAP.md). Offene
Entscheidungen sammeln [OPEN_QUESTIONS.md](docs/OPEN_QUESTIONS.md) und die
[Fragen an die Steuerberatung](docs/TAX_ADVISOR_QUESTIONS.md). Jede
Handbuchseite nennt unter **Grenzen**, was in ihrem Bereich bekannt nicht
geht.

## Alpha: Rückmeldungen willkommen

MARIE ist eine Alpha-Version. Sie ist noch nicht ausreichend getestet, um
damit die echte Buchhaltung eines Unternehmens zu führen: Es kann Fehler
geben, die Buchungen, Rechnungen oder Steuerzahlen betreffen, und
Datenformate können sich bis zur ersten stabilen Version noch ändern.
Bitte nur mit Testdaten oder parallel zur bisherigen Buchhaltung
ausprobieren und Sicherungen anlegen.

Jede Rückmeldung hilft: was unklar ist, was fehlt, was falsch rechnet oder
anders aussieht als erwartet.

- **Fehler und Wünsche** als [Issue](https://github.com/makerwolf/marie/issues)
  melden, am besten mit den Schritten, die zum Fehler führen, und ohne
  echte Belege oder persönliche Daten.
- **Pull Requests** sind willkommen; wie man beiträgt, steht in
  [CONTRIBUTING.md](CONTRIBUTING.md) (englisch).
- Fachliche Hinweise zum österreichischen Steuerrecht bitte mit Quelle;
  die offenen Fragen stehen in den
  [Fragen an die Steuerberatung](docs/TAX_ADVISOR_QUESTIONS.md).

## Ausprobieren

Auf einem Mac mit Apple Silicon und Docker Desktop:

```bash
deploy/setup.sh
```

```bash
deploy/marie up
```

```bash
deploy/marie setup-link
```

Den Link öffnen (er führt zu <http://localhost:3950> und enthält das
einmalige Token) und den ersten Zugang anlegen. Ohne Link zeigt
`deploy/marie setup-token` das Token zum Eintippen. Weiter geht es mit den
[ersten Schritten](docs/handbuch/erste-schritte.md). Bitte nur Testdaten
verwenden.

Installation auf Proxmox, HTTPS, Aktualisierung, Sicherung und
Wiederherstellung: [Betrieb](docs/handbuch/betrieb.md) im Handbuch und
ausführlich [DEPLOYMENT.md](docs/DEPLOYMENT.md) (englisch).

## Dokumentation

Das Handbuch ist deutsch, die übrigen Dokumente sind englisch.

| Dokument | Inhalt |
|---|---|
| [Handbuch](docs/handbuch/README.md) | jede Seite der Anwendung, was man dort tut und welche Befehle ein Agent dafür hat |
| [Befehlsreferenz](docs/handbuch/befehle/README.md) | alle Befehle mit Scope, Risiko, Eingabe und Ausgabe (erzeugt) |
| [VISION.md](docs/VISION.md) | Vision, Zielgruppe, Grundsätze |
| [REQUIREMENTS_AT.md](docs/REQUIREMENTS_AT.md) | rechtliche und fachliche Anforderungen für Österreich, mit Quellen |
| [ARCHITECTURE.md](docs/ARCHITECTURE.md) | Architektur, Ländermodule, Technik |
| [DATA_MODEL.md](docs/DATA_MODEL.md) | Datenmodell |
| [AI.md](docs/AI.md) | MCP-Server, Belegverarbeitung, KI-Anbieter, Benchmark |
| [ROADMAP.md](docs/ROADMAP.md) | was gebaut ist, was offen ist, spätere Phasen |
| [DEPLOYMENT.md](docs/DEPLOYMENT.md) | Betrieb mit Docker auf macOS oder Proxmox, Sicherung und Wiederherstellung |
| [OPEN_QUESTIONS.md](docs/OPEN_QUESTIONS.md) | getroffene Entscheidungen und offene Fragen |
| [TAX_ADVISOR_QUESTIONS.md](docs/TAX_ADVISOR_QUESTIONS.md) | Fragen an eine Steuerberatung, mit dem Stand der eigenen Recherche |
| [adr/](docs/adr/README.md) | Architekturentscheidungen (ADR), warum etwas so gebaut ist |
| [spikes/](docs/spikes/) | Notizen je Ausbaustufe, mit bekannten Grenzen |
| [site/](site/README.md) | die Website (GitHub Pages): Vorstellung, Rundgang in Bildern, Handbuch und Entwicklerdokumente, gebaut aus diesem Repository |
| [CODE_REVIEW.md](docs/CODE_REVIEW.md) | offene Punkte aus den Code-Reviews |
| [CHANGELOG.md](CHANGELOG.md) | Versionen und was sie enthalten |

## Entwicklung

Voraussetzungen: Node.js 24, pnpm (über Corepack) und Docker für die
Entwicklungsdatenbank.

```bash
nvm use
```

```bash
corepack enable
```

```bash
pnpm install
```

```bash
pnpm check
```

`pnpm check` baut alle Pakete, führt die Unit-Tests aus und prüft das
Repository: der erzeugte API-Client und die Befehlsreferenz passen zur
Befehlsliste, die Links im Handbuch stimmen, der Kern kennt kein Land,
außerhalb der Ordner für Testdaten liegen keine Dokumente oder Bilder
(echte Belege und Bankdateien gehören nie hierher), und jede Abhängigkeit
hat eine mit der EUPL-1.2 verträgliche Lizenz.

| Befehl | Was er tut |
|---|---|
| `pnpm db:up` | startet die PostgreSQL der Entwicklung (Port 54329) |
| `pnpm db:migrate` | spielt die Migrationen in die Entwicklungsdatenbank ein |
| `pnpm test:db` | Datenbanktests in Wegwerf-Datenbanken; braucht `pnpm db:up` |
| `pnpm test:e2e` | baut die Web-Anwendung und führt Playwright gegen einen echten Server aus |
| `pnpm test:e2e:only <Datei> …` | nur die genannten E2E-Dateien, ohne vorher zu bauen |
| `pnpm web:build` | baut die Web-Anwendung nach `packages/web/dist` |
| `MARIE_WEB_DIR=packages/web/dist pnpm server` | Server mit Web-Anwendung auf Port 3940 |
| `deploy/smoke-test.sh` | Installation, Sicherung, Wiederherstellung und Aktualisierung in einem eigenen Compose-Projekt |

Der Server liest seine Einstellungen aus `.env`: `.env.example` kopieren
und `MARIE_SECRET_KEY` setzen. Nur Testdaten verwenden.

Versionen folgen dem Kalender, `JAHR.MONAT.N` (etwa `2026.12.0`); siehe
[CONTRIBUTING.md](CONTRIBUTING.md#versions-and-releases).

## Aufbau des Repositorys

```
packages/
  core/            länderneutraler Kern: Befehlsschicht, Prüfprotokoll, Geldbeträge
  country-api/     die Schnittstelle jedes Ländermoduls und ihre Konformitätstests
  country-at/      Ländermodul Österreich
  ledger/          Konten, Buchungen, Prüfung des Protokolls
  invoicing/       Kontakte, Firmenprofil, Angebote und Rechnungen
  einvoice/        EN-16931-Modell, CII, hybrides PDF (ZUGFeRD/Factur-X), Layouts
  receipts/        Belege erfassen, prüfen, buchen
  extraction/      Belegfelder aus Regeln, Texterkennung und Modell
  isolate/         PDF-Lesen in einem Kindprozess mit Speicher- und Zeitgrenzen
  bank/            Auszüge (camt.053, CSV), Umsätze, Verrechnungen
  bank-erste/      Bankabruf über Erste Connect
  bank-yaxi/       Bankabruf über YAXI
  files/           Dateiablage (Schnittstelle), Typerkennung, Dateinamen
  storage-disk/    Dateiablage auf der Festplatte: inhaltsadressiert, nur einmal schreibbar
  db/              PostgreSQL: Migrationen, Mandantentrennung, Repositories
  import-sevdesk/  Import eines sevdesk-Exports
  mcp-server/      MCP-Server (Streamable HTTP) über der Befehlsschicht
  auth-server/     OAuth-2.1-Server für den MCP-Zugang
  server/          setzt alles zusammen: HTTP-API, Anmeldung, MCP, Web-Anwendung
  web/             die Browser-Anwendung (React, Vite), ohne Fachlogik
  shared-ui/       Design-Tokens und Texte für Anwendung und Anmeldeseiten
  bench/           Beleg-Benchmark: Schema, Metriken, synthetische Belege
deploy/            Docker-Image, Compose-Datei, das Skript `marie`, Smoke-Test
apple/MarieKit/    Regeln, die sich die Apps für Mac und iPhone teilen
ios/               App für iPhone und iPad: Belege scannen, der Rest als Web-Anwendung (nicht nötig für den Betrieb)
macos/             App für den Mac: MARIE im eigenen Fenster, Server-Steuerung (nicht nötig für den Betrieb)
site/              die Website (GitHub Pages)
scripts/           Prüfungen des Repositorys, Generatoren
docs/              Handbuch, Planung, Entscheidungen, Notizen
```

Die Regeln dahinter: eine Befehlsschicht für Oberfläche und Agenten
([ADR-0011](docs/adr/0011-one-command-layer-for-ui-and-mcp.md)),
Ländermodule ([ADR-0008](docs/adr/0008-country-modules.md)),
unveränderliche Belege und Buchungen mit Prüfprotokoll
([ADR-0010](docs/adr/0010-immutability-and-audit-log.md)).

## Mitmachen und Lizenz

Wie man beiträgt: [CONTRIBUTING.md](CONTRIBUTING.md) (englisch).

Lizenz: [European Union Public Licence, Version 1.2](LICENSE) (EUPL-1.2),
siehe [ADR-0003](docs/adr/0003-license-eupl-1-2.md).
