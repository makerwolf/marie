# Für Entwickler

MARIE ist freie Software unter der [EUPL-1.2](https://github.com/makerwolf/marie/blob/main/LICENSE). Der Code,
die Kommentare und die technischen Dokumente sind englisch; diese Seite ist der deutsche Einstieg dorthin.

[Quellcode auf GitHub](https://github.com/makerwolf/marie) ·
[Development (English)](/en/development/)

## Was Sie vorfinden

- **TypeScript durchgehend**, Node.js 24, PostgreSQL, eine Web-Anwendung in React. Ein Monorepo mit pnpm.
- **Eine Befehlsschicht.** Alles, was MARIE kann, ist ein Befehl. Die Oberfläche, die HTTP-Schnittstelle und der
  MCP-Server für KI-Agenten sind Adapter, die Befehle aufrufen.
- **Ein Kern ohne Land.** Steuerrecht steht in einem Ländermodul hinter einer festen Schnittstelle, mit
  Konformitätstests. Ein automatischer Schritt prüft, dass der Kern kein Land kennt.
- **Unveränderliche Dokumente und Buchungen**, ein Prüfprotokoll, das sich nur fortschreiben lässt, und
  Integritätsregeln in der Datenbank.
- **E-Rechnungen** nach EN 16931 (CII, UBL, ebInterface lesen; hybrides PDF/A-3 schreiben).

## Die Dokumente

| Dokument | Inhalt |
|---|---|
| [Vision](/en/development/vision) | Zielgruppe, Grundsätze, woran sich MARIE messen lässt |
| [Architecture](/en/development/architecture) | Aufbau, Ländermodule, Technik |
| [Data model](/en/development/data-model) | das Datenmodell |
| [Architecture decisions](/en/development/adr/) | eine Datei je Entscheidung: warum etwas so gebaut ist |
| [Roadmap](/en/development/roadmap) | was gebaut ist, was offen ist, spätere Phasen |
| [Deployment](/en/development/deployment) | Betrieb mit Docker, Sicherung und Wiederherstellung |
| [Contributing](/en/development/contributing) | Regeln für Beiträge, Versionen und Veröffentlichungen |
| [Befehlsreferenz](/handbuch/befehle/) | alle Befehle mit Scope, Risiko, Eingabe und Ausgabe (erzeugt) |

Nur auf GitHub liegen die Notizen je Ausbaustufe mit ihren bekannten Grenzen
([spikes](https://github.com/makerwolf/marie/tree/main/docs/spikes)), die rechtlichen und fachlichen
[Anforderungen für Österreich](https://github.com/makerwolf/marie/blob/main/docs/REQUIREMENTS_AT.md) mit ihren
Quellen und das Dokument zu [KI, Agenten und Belegerkennung](https://github.com/makerwolf/marie/blob/main/docs/AI.md).

## In fünf Minuten zum ersten Lauf

Voraussetzungen: Node.js 24, pnpm (über Corepack) und Docker für die Entwicklungsdatenbank.

```bash
git clone https://github.com/makerwolf/marie.git
```

```bash
cd marie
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

`pnpm check` baut alle Pakete, führt die Einzeltests aus und prüft das Repository: der erzeugte API-Client und die
Befehlsreferenz passen zur Befehlsliste, die Links im Handbuch stimmen, der Kern kennt kein Land, außerhalb der
Ordner für Testdaten liegen keine Dokumente oder Bilder, und jede Abhängigkeit hat eine mit der EUPL-1.2
verträgliche Lizenz. Die weiteren Befehle (Datenbank, End-to-End-Tests, Server) stehen im
[README](https://github.com/makerwolf/marie#entwicklung).

## Wo Hilfe gebraucht wird

- **Ein zweites Ländermodul.** Deutschland und die Schweiz sind die nächsten Länder. Daran zeigt sich, ob die
  Schnittstelle der Ländermodule trägt.
- **Fehler und Grenzen.** Die [Issues](https://github.com/makerwolf/marie/issues) und die Abschnitte „Grenzen“
  im Handbuch nennen, was bekannt nicht geht.
- **Tests mit echten Formaten.** Kontoauszüge anderer Banken, E-Rechnungen echter Lieferanten, immer als
  erfundene oder bereinigte Beispiele.
- **Zugänglichkeit und Übersetzung.** Die Oberfläche ist deutsch (Österreich) und englisch; die Tests prüfen
  jede Seite auf Barrierefreiheit.

## Regeln in Kürze

- Englisch für Code, Dokumente und Commits. Jeder Commit mit `Signed-off-by` (`git commit -s`).
- Eine Steuerregel braucht eine Quelle, einen Gültigkeitszeitraum und einen Testfall mit dem erwarteten Ergebnis.
- Niemals echte Belege, Bankdaten oder persönliche Daten, auch nicht in Tests oder Issues.
- Eine neue Abhängigkeit braucht eine Lizenz von der Liste in `scripts/check-licenses.mjs`.
- Vor einem Pull Request: `pnpm check`.

Vollständig: [Contributing](/en/development/contributing).

## Diese Website

Die Website entsteht aus dem Repository: das Handbuch aus `docs/handbuch`, die Entwicklerdokumente aus `docs/`,
die Seiten dazwischen aus `site/pages`. Wie sie gebaut wird, steht in
[site/README.md](https://github.com/makerwolf/marie/blob/main/site/README.md).
