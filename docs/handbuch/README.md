# MARIE – Handbuch

Dieses Handbuch beschreibt, was MARIE heute kann: jede Seite der Web-Anwendung, was man dort tut, und welche
Befehle ein Agent dafür hat. Es ist nach Bereichen geteilt, eine Seite je Bereich.

> **Stand: in Entwicklung, nicht für die echte Buchhaltung bereit.** MARIE wurde mit Testdaten gebaut und
> geprüft; mit echten Büchern gibt es erst wenig Erfahrung und noch kein ganzes Steuerjahr. Nichts hier wurde von einer Steuerberaterin oder einem
> Steuerberater geprüft. Das Handbuch sagt, was die Anwendung tut; es ist keine Steuerberatung. Die Regeln
> dahinter und ihre Quellen stehen in [REQUIREMENTS_AT.md](../REQUIREMENTS_AT.md) (englisch).

MARIE ist für Einzelunternehmen in Österreich gebaut: Einnahmen-Ausgaben-Rechnung, Umsatzsteuer nach
vereinnahmten Entgelten (Istbesteuerung). Der Weg durch die Anwendung:

```
Angebot → Rechnung → Beleg → Buchhaltung → Geld
```

## Einstieg

| Seite | Inhalt |
|---|---|
| [Erste Schritte](erste-schritte.md) | Einrichten, Anmelden, geführter Start, Navigation, Befehlspalette, Tastenkürzel, Rollen |
| [Übersicht](uebersicht.md) | Die Startseite: was offen ist und was als Nächstes ansteht |
| [Die App für den Mac](app-fuer-mac.md) | MARIE in einem eigenen Fenster statt im Browser, mehrere Installationen, Server-Steuerung, Tastenkürzel |
| [Die App für das iPhone](app-fuer-iphone.md) | Belege scannen und in den Eingang schicken, der Rest von MARIE in der App |

## Verkauf

| Seite | Inhalt |
|---|---|
| [Kontakte](kontakte.md) | Kunden und Lieferanten, Ansprechpersonen, Adresse für E-Rechnungen, UID-Prüfung, Archivieren |
| [Artikel](artikel.md) | Der Katalog der Leistungen und Waren für Angebote und Rechnungen |
| [Angebote](angebote.md) | Entwurf, Ausstellen, Zustände, Umwandeln in eine Rechnung |
| [Kalkulator](kalkulator.md) | Ein Projekt ansagen, Zeilen prüfen, daraus einen Angebotsentwurf machen |
| [Rechnungen](rechnungen.md) | Entwurf, Prüfung, Ausstellen, PDF mit E-Rechnung, Zahlung, Storno, Wiederöffnen |
| [Anzahlungs- und Schlussrechnungen](anzahlungs-und-schlussrechnungen.md) | Anzahlungen verrechnen und in der Schlussrechnung abziehen |
| [Versand per E-Mail](versand-per-e-mail.md) | Postausgang einrichten, Dokumente senden |

## Einkauf

| Seite | Inhalt |
|---|---|
| [Belege](belege.md) | Erfassen, Prüfen mit dem Dokument daneben, Buchen, Ablehnen, Wiederöffnen |
| [E-Rechnungen und Auslesen](e-rechnungen-und-auslesen.md) | Strukturierte E-Rechnungen lesen, Felder durch ein lokales Modell vorschlagen lassen |
| [Fremdwährung](fremdwaehrung.md) | Belege in einer anderen Währung, Kurse |
| [Wiederkehrende Belege](wiederkehrende-belege.md) | Serien für Miete, Abos und Ähnliches |
| [Anlagen](anlagen.md) | Anlagenverzeichnis, Abschreibung, Abgang |

## Geld und Buchhaltung

| Seite | Inhalt |
|---|---|
| [Bank](bank.md) | Bankkonten, Auszüge einlesen, Umsätze zuordnen, Verrechnungen |
| [Bankabruf](bankabruf.md) | Umsätze über YAXI oder Erste Connect von der Bank holen |
| [Journal und Kontenplan](journal.md) | Buchungen, Kategorien, Storno statt Ändern, Geschäftsjahre |
| [Umsatzsteuer](umsatzsteuer.md) | Voranmeldung (U 30), Meldungen, Sperre, Korrektur, Datei für FinanzOnline |
| [Steuerkonto](steuerkonto.md) | Zahlungen an das und vom Finanzamt |
| [Privat](privat.md) | Privatentnahmen, Privateinlagen, Einkommensteuer |
| [Jahresabschluss](jahresabschluss.md) | Der Bericht E 1a zum Eintippen (Kennzahlen, Vorjahr, Weg zur Buchung, PDF und CSV) und das Jahr abschließen |

## Umstieg

| Seite | Inhalt |
|---|---|
| [Umstieg von sevdesk](import-sevdesk.md) | Der Import in der Web-Anwendung, Schritt für Schritt |
| [Import auf der Kommandozeile](import-kommandozeile.md) | `pnpm import:sevdesk` und die Zuordnungsdateien |
| [Eröffnung und Übernahme](eroeffnung.md) | Anfangsbestände und Umsatzsteuer der alten Zeit |

## System

| Seite | Inhalt |
|---|---|
| [Einstellungen](einstellungen.md) | Meine Firma, Steuerprofil, Nummernkreise, Fahrzeuge, Zugriffsprotokoll |
| [Layouts](layouts.md) | Wie Rechnungen und Angebote aussehen: Editor, Vorschau, Versionen, Standard |
| [Personen und Steuerberaterzugang](personen.md) | Personen einladen, Zugang der Steuerberatung, Einladungslink, Zugang beenden |
| [Übergabepaket](uebergabepaket.md) | Die Bücher eines Zeitraums als Dateien herunterladen: Vorschau, Hinweise, Inhalt |
| [Buchungen für die Steuerberatung](buchungsdatei.md) | Importdatei für RZL: Kontenplan der Kanzlei hochladen, Konten zuordnen, Buchungen mit Belegen herunterladen |
| [Rückfragen an die Steuerberatung](rueckfragen.md) | Fragen und Antworten zu einem Beleg, einer Rechnung oder einer Buchung, Zähler, Benachrichtigung |
| [Backup](sicherung.md) | Backup-Schlüssel und Wiederherstellungsblatt |
| [Agenten](agenten.md) | KI-Agenten über MCP verbinden, Rechte, Freigaben, Aktivität |
| [Befehlsreferenz](befehle/README.md) | Alle Befehle mit Scope, Risiko, Eingabe und Ausgabe (erzeugt) |
| [Betrieb](betrieb.md) | Installation, Aktualisierung, Backup und Wiederherstellung, Einstellungen des Servers |

## Wie die Seiten aufgebaut sind

Jede Seite hat dieselben Teile:

- **Wo Sie es finden**: der Eintrag in der Navigation, der Pfad und das Tastenkürzel.
- Ein Abschnitt je Aufgabe, mit den Schritten in ihrer Reihenfolge und dem, was danach gilt.
- **Für Agenten**: die Befehle des Bereichs. Die Web-Anwendung und ein Agent benutzen dieselben Befehle.
- **Grenzen**: was bekannt nicht geht oder noch nie mit echten Daten versucht wurde.
- **Siehe auch**: verwandte Seiten und die Entscheidungen (ADR), die erklären, warum es so gebaut ist.

Namen von Seiten, Schaltflächen und Feldern stehen **fett** und so, wie die deutsche Oberfläche sie schreibt.
Befehle stehen in `Schreibmaschinenschrift`.

Lange Listen laden ein Stück nach dem anderen. Wenn Sie ans Ende einer Liste blättern, kommen die nächsten Zeilen
von selbst dazu; die Schaltfläche unter der Liste (**Weitere laden**, **Mehr laden**, **Ältere Einträge laden**) holt
sie ebenfalls. Das gilt für Belege, Serien, Rechnungen, Angebote, Bank, Journal, Kontakte, Artikel, Rückfragen, das
Zugriffsprotokoll und die Tätigkeiten der Personen. In Listen, die mitten in einer Seite stehen, laden Sie mit der
Schaltfläche.

## Weitere Dokumente (englisch)

| Dokument | Inhalt |
|---|---|
| [ROADMAP.md](../ROADMAP.md) | Was gebaut ist, was offen ist, was bewusst fehlt |
| [REQUIREMENTS_AT.md](../REQUIREMENTS_AT.md) | Die österreichischen Anforderungen mit Quellen |
| [ARCHITECTURE.md](../ARCHITECTURE.md), [DATA_MODEL.md](../DATA_MODEL.md) | Aufbau und Datenmodell |
| [AI.md](../AI.md) | MCP-Server, Belegverarbeitung, Modelle |
| [DEPLOYMENT.md](../DEPLOYMENT.md) | Betrieb mit Docker im Einzelnen |
| [adr/](../adr/README.md) | Entscheidungen und ihre Gründe |

## Das Handbuch pflegen

- Die Seiten unter `befehle/` werden erzeugt: `node scripts/generate-command-reference.mjs` (auch durch
  `pnpm web:generate`). `pnpm check` schlägt fehl, wenn sie nicht zur Befehlsregistrierung passen.
- Alle anderen Seiten sind von Hand geschrieben. Wer eine Seite der Anwendung ändert, ändert die Handbuchseite
  des Bereichs im selben Zug. `node scripts/check-handbook-links.mjs` prüft die Links zwischen den Seiten.
