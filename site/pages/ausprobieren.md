# Ausprobieren

::: warning Bitte nur mit Testdaten
MARIE ist eine Alpha-Version und noch nicht ausreichend getestet, um damit die echte Buchhaltung eines
Unternehmens zu führen. Es kann Fehler geben, die Buchungen, Rechnungen oder Steuerzahlen betreffen, und
Datenformate können sich bis zur ersten stabilen Version noch ändern. Probieren Sie MARIE mit Testdaten oder neben
Ihrer bisherigen Buchhaltung aus, und legen Sie Sicherungen an.
:::

MARIE gibt es nicht als Dienst im Netz, bei dem man sich anmeldet. Sie installieren es auf einem eigenen Rechner
oder Server; dort bleiben auch Ihre Daten. Im Moment braucht das ein paar Zeilen im Terminal. Ein einfacherer
Weg ist noch nicht gebaut.

## Erst einmal nur ansehen

Wer nichts installieren will: Der [Rundgang in Bildern](/rundgang) zeigt die wichtigsten Seiten, und das
[Handbuch](/handbuch/) beschreibt jede Seite der Anwendung.

## Auf einem Mac

Sie brauchen einen Mac mit Apple Silicon, [Docker Desktop](https://www.docker.com/products/docker-desktop/) und
Git.

Den Quellcode holen und in den Ordner wechseln:

```bash
git clone https://github.com/makerwolf/marie.git
```

```bash
cd marie
```

Die Konfiguration anlegen (erzeugt zufällige Passwörter und überschreibt nichts Vorhandenes):

```bash
deploy/setup.sh
```

MARIE starten (baut beim ersten Mal das Image, das dauert einige Minuten):

```bash
deploy/marie up
```

Den Link zur Einrichtung anzeigen (er enthält das einmalige Token für den ersten Zugang):

```bash
deploy/marie setup-link
```

Den Link öffnen und die erste Person anlegen. Geht der Link nicht, zeigt `deploy/marie setup-token` das Token zum Eintippen. Verwenden Sie `localhost`, nicht
`127.0.0.1`.

## Die ersten zehn Minuten

1. Der geführte Start fragt nach Ihren Steuerangaben und danach, woher Ihre Daten kommen. Wählen Sie für einen
   Test „Neu beginnen“. Siehe [Erste Schritte](/handbuch/erste-schritte).
2. Legen Sie einen [Kontakt](/handbuch/kontakte) an und schreiben Sie eine [Rechnung](/handbuch/rechnungen).
3. Laden Sie unter [Belege](/handbuch/belege) ein PDF oder ein Foto hoch, prüfen und buchen Sie es.
4. Lesen Sie unter [Bank](/handbuch/bank) einen Kontoauszug ein (camt.053 oder CSV) und ordnen Sie eine Bewegung zu.
5. Sehen Sie sich die [Umsatzsteuer](/handbuch/umsatzsteuer) des Zeitraums an.

Erfundene Daten reichen dafür. Echte Belege und Kontoauszüge gehören in einen Test nur, wenn Sie wissen, wo die
Installation läuft und wer darauf zugreifen kann.

## Auf einem Server

MARIE läuft auch auf einem Linux-Server, etwa in einer virtuellen Maschine auf Proxmox, die ein Skript
anlegt und einrichtet, mit HTTPS über eine eigene Domain. Installation, Aktualisierung, Backup und Wiederherstellung beschreibt die Seite
[Betrieb](/handbuch/betrieb) im Handbuch, ausführlich das Dokument
[Deployment](/en/development/deployment) (englisch).

## Von sevdesk umziehen

Der Import liest einen Export Ihres sevdesk-Kontos und zeigt in einem Probelauf, was übernommen würde, bevor
etwas geschrieben wird: [Umstieg von sevdesk](/handbuch/import-sevdesk). Auch das bitte vorerst als Test neben
der bisherigen Buchhaltung.

## Und dann

Sagen Sie, wie es war, auch wenn es nur eine Kleinigkeit ist: [Rückmeldung geben](/mitmachen#rückmeldung-geben).
