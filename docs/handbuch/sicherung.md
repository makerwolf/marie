# Sicherung

Die Seite **Sicherung** zeigt, ob und wann Ihre Installation gesichert wurde, und verwaltet den
Backup-Schlüssel, mit dem die Sicherungen verschlüsselt werden. Zum Schlüssel gehört ein
Wiederherstellungsblatt, das Sie ausdrucken oder im Passwortmanager aufbewahren. Die Sicherung selbst
macht ein Skript auf dem Server, nicht diese Seite.

## Wo Sie es finden

- Navigation: **Einstellungen**, Karte **Sicherung** ("Der Backup-Schlüssel Ihrer Installation und das
  Wiederherstellungsblatt.") mit der Schaltfläche **Sicherung öffnen**.
- Adresse: `/settings/backup`.
- Solange kein Schlüssel besteht, zeigt die Einrichtungsliste der [Übersicht](uebersicht.md) dem
  Inhaber der Installation die Zeile **Backup-Schlüssel**: "Offen, Sicherungen sind nicht
  verschlüsselt", mit dem Link **Backup-Schlüssel erstellen**.

Den Status sieht jede angemeldete Person. Den Schlüssel setzen kann nur die Person, die diese
Installation eingerichtet hat (der Inhaber der Installation, siehe [erste-schritte.md](erste-schritte.md)).
Das ist nicht dasselbe wie die Rolle **Inhaber** einer Organisation; die Seite sagt es einer anderen
Person so: "Den Backup-Schlüssel setzen kann nur die Person, die diese Installation eingerichtet hat."

## Der Stand

Die Karte **Stand** zeigt:

| Zeile | Inhalt |
|---|---|
| **Backup-Schlüssel** | **Vorhanden**, oder "Noch keiner gesetzt. Sicherungen sind bis dahin nicht verschlüsselt." |
| **Gesetzt am** | Zeitpunkt des aktuellen Schlüssels |
| **Kennung** | Die ersten acht Zeichen einer Prüfsumme des Schlüssels; sie zeigt, welcher Schlüssel gemeint ist, verrät ihn aber nicht |
| **Schlüssel insgesamt** | Wie viele Schlüssel es gibt (ältere bleiben erhalten) |
| **Letzte Sicherung** | Zeitpunkt, mit "verschlüsselt" oder "nicht verschlüsselt"; oder "Noch keine Sicherung verzeichnet." |

Die Karte **So wird gesichert** erklärt: Die Sicherung macht das Skript `deploy/marie backup` auf dem
Server (auf einer VM, die mit den Proxmox-Dateien eingerichtet wurde, läuft es jede Nacht). Diese
Seite startet keine Sicherung. Solange kein Backup-Schlüssel besteht, bricht das Skript ab, außer es
wird mit `--unencrypted` aufgerufen. Sicherung und Wiederherstellung auf der Kommandozeile stehen in
[betrieb.md](betrieb.md) und [../DEPLOYMENT.md](../DEPLOYMENT.md).

## Backup-Schlüssel erstellen

Nur für den Inhaber der Installation.

1. Öffnen Sie **Sicherung**. Ist noch kein Schlüssel gesetzt, steht das Formular **Backup-Schlüssel
   erstellen** schon da; sonst wählen Sie **Neuen Backup-Schlüssel setzen** (siehe unten).
2. Lesen Sie den Kasten **Bitte vorher lesen**:
   - Das Wiederherstellungsblatt wird einmal angezeigt und kann danach nicht mehr angezeigt werden.
   - Auf dem Blatt stehen der Schlüssel, der die Sicherungen öffnet, und der Schlüssel, der die in
     MARIE gespeicherten Geheimnisse öffnet.
   - Bewahren Sie das Blatt im Passwortmanager oder auf Papier auf, getrennt von den Sicherungen.
   - Ohne das Blatt und ohne die laufende Installation öffnet nichts eine Sicherung.
   - Verlieren Sie das Blatt, hilft nur ein neuer Schlüssel, solange die Installation noch läuft.
3. MARIE fragt zur Sicherheit noch einmal nach dem **Aktuellen Passwort** und dem **Code aus der App
   oder Wiederherstellungscode**.
4. Wählen Sie **Schlüssel erstellen und Blatt anzeigen**.

## Das Wiederherstellungsblatt

Nach dem Erstellen meldet die Seite **Der Backup-Schlüssel wurde gesetzt.** und zeigt das Blatt
**MARIE – Wiederherstellungsblatt**:

- **Datum** und **Adresse der Installation**,
- **MARIE_SECRET_KEY**: öffnet die in der Datenbank gespeicherten Geheimnisse,
- **Backup-Schlüssel (aktuell)** mit **Kennung**: öffnet die Sicherungen, die ab jetzt gemacht werden,
- **Frühere Backup-Schlüssel**, wenn es welche gibt: für Sicherungen, die noch mit einem früheren
  Schlüssel gemacht wurden,
- **So stellen Sie auf einem leeren Rechner wieder her**: vier Schritte (Dateien von MARIE
  installieren, `deploy/setup.sh --recovery` mit dem `MARIE_SECRET_KEY` des Blatts, `deploy/marie
  restore <Archiv>` mit dem Backup-Schlüssel, anmelden wie bisher).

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
damit auch ältere Sicherungen offen bleiben. Neue Sicherungen verwenden den neuesten.

## Für Agenten

Die Seite hat keinen Befehl: Der Schlüssel ist Sache der Sitzung eines Menschen, nicht eines Agenten.
Der Stand und das Setzen des Schlüssels laufen über zwei Routen der Sitzung (`GET
/api/installation/backup`, `POST /api/installation/backup-key`), die ein Agent mit seinem Token nicht
erreicht; kein Befehl gibt einen Schlüssel heraus. Dem Änderungsprotokoll der Organisation fügt MARIE
den Eintrag `installation.backup_key_create` mit der Kennung hinzu. Es gibt deshalb keine Seite unter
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
  Sicherung vor dem Update nicht verschlüsselt, und das Skript sagt es.
- Nicht auf einer echten Installation ausprobiert.

## Siehe auch

- [einstellungen.md](einstellungen.md), [betrieb.md](betrieb.md), [erste-schritte.md](erste-schritte.md),
  [../DEPLOYMENT.md](../DEPLOYMENT.md)
- [ADR-0034](../adr/0034-backup-key-and-recovery-sheet-in-the-web-app.md)
