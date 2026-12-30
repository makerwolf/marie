# Kalkulator

Sie beschreiben ein Projekt in Ihren Worten, ein Sprachmodell zerlegt es in Zeilen, und MARIE rechnet mit Ihren Preisen. Aus dem
Ergebnis machen Sie einen Angebotsentwurf. Das Modell nennt nur Leistungen und Mengen: Jede Zahl, die Sie gesagt haben, sucht MARIE in
Ihrem Text, und Preise und Summen kommen nie vom Modell.

Eine Kalkulation ist ein Arbeitspapier. Sie gehört nicht zur Buchhaltung, der Kunde sieht sie nie, und Sie können sie jederzeit ändern
oder löschen.

> **Sehen Sie jede Zeile an, bevor Sie ein Angebot daraus machen.** Auch ein Modell, das die Messung von MARIE bestanden hat, versteht
> manches falsch, vor allem wenn Sie sich beim Ansagen verbessern. Ein Angebot bindet Sie; siehe
> [Angebote an Privatkunden](angebote.md#angebote-an-privatkunden).

## Wo Sie es finden

- Navigation: **Kalkulator** (neben **Angebote**), Pfad `/calculator`; eine einzelne Kalkulation liegt unter `/calculator/<Kennung>`.
- Tastenkürzel: `g` dann `l`. Die Befehlspalette bietet **Projekt kalkulieren**.
- Einrichten: **Einstellungen, Kalkulator** (`/settings/calculator`).

Der Eintrag erscheint, sobald ein Anbieter für die Belegerkennung eingerichtet ist. Vorher sieht ihn nur die Inhaberin oder der Inhaber,
mit dem Weg zur Einstellung.

## Ein Projekt ansagen

1. Schreiben oder diktieren Sie unter **Projekt ansagen**, was zu tun ist: Mengen, Stunden und Preise so, wie Sie sie sagen würden. Am Mac
   hilft die Mikrofontaste der Tastatur, auf dem iPhone die App mit [Projekt ansagen](app-fuer-iphone.md#ein-projekt-ansagen). Höchstens 8 000 Zeichen.
2. Der **Titel** ist freiwillig. Er wird später der Titel des Angebots.
3. Unter den Feldern steht, wohin der Text geht und was das Modell dazu sieht. Bei einem Anbieter im Internet steht dort auch, dass genannte
   Personen und Adressen mitgehen.
4. **Kalkulieren** stellt die Frage. Ein lokales Modell kann einige Minuten brauchen; Sie können die Seite verlassen.

Ist kein Modell eingeschaltet, heißt die Schaltfläche **Ohne Modell anlegen**, und Sie füllen die Zeilen selbst aus.

Ist Ihr [Artikelkatalog](artikel.md) leer, fehlen beim ersten Projekt fast alle Preise. Mit **Als Artikel speichern** wächst er bei der Arbeit.

Darunter stehen **Ihre Kalkulationen**, die neueste zuerst, mit Stand, Zahl der Zeilen und Summe. Die Suche findet Titel und Text.

## Die Kalkulation

Links steht, was Sie gesagt haben, rechts die Zeilen. **Hervorgehoben** sind die Worte, aus denen MARIE Mengen gerechnet hat. Was nicht
hervorgehoben ist, wurde nicht als Menge benutzt: So fällt eine vergessene oder verbesserte Zahl am ehesten auf.

### Rückfragen

Fehlt dem Modell etwas, fragt es, höchstens fünfmal, und nennt dazu seine Annahme. Beantworten Sie alle, einige oder keine und wählen
Sie **Antworten und neu kalkulieren**. Ohne Antwort gilt die Annahme.

### Zeilen

Jede Zeile hat Bezeichnung, Menge, Einheit, Nettopreis und Betrag. Ein Feld wird gespeichert, wenn Sie es verlassen oder `Eingabe` drücken.
In der Bezeichnung können Sie einen Artikel suchen; er bringt seine Einheit mit und seinen Preis, wenn noch keiner gesagt oder eingetragen ist.

| Was dort steht | Was es heißt |
|---|---|
| `2 Tage („zwei Tage“) × 8 h je Tag („acht Stunden“)` | So kommt die Menge zustande, mit den Worten aus Ihrem Text. |
| **angenommen** | Diese Zahl haben Sie nicht gesagt, oder MARIE findet sie nicht in Ihrem Text. |
| **aus Ihrer Regel** | Die Zahl kommt aus einer Ihrer eigenen Regeln. |
| durchgestrichen, **nicht mitgerechnet** | Die Zahl passt nicht zur Einheit der Zeile und zählt nicht. |
| Satz mit **(angenommen)** | Das hat MARIE selbst angenommen, etwa dass ein Weg hin und zurück zählt. |
| **Diese Zeile macht … % der Summe aus** | Bei drei oder mehr Zeilen und ab 60 %: Prüfen Sie die Menge. |
| **Preis vom Artikel**, **aus Ihrem Text**, **von Ihnen**, **Einkaufspreis plus Aufschlag** | Woher der Preis kommt. |
| **Im Angebot mit Reserve** | Die Menge, die im Angebot stehen wird. |

- Fehlen Menge, Einheit oder Preis, ist die Zeile **offen** und fehlt in der Summe. Einen Preis erfindet MARIE nie.
- Nennen Sie einen Preis für die ganze Zeile, der nicht auf den Cent auf die Menge aufgeht („5000 Schrauben um 15 Euro“), wird die Zeile
  eine Pauschale mit genau diesem Betrag. Ein Artikel mit anderer Einheit hängt dann nicht an ihr.
- Sieht das Modell Ihre Artikel nicht, schlägt MARIE einen nach den Worten vor. Er gilt erst mit **Artikel übernehmen**.
- **Als Artikel speichern** legt aus Bezeichnung, Einheit und Preis der Zeile einen Artikel an.
- Unter **Einkauf und Reserve** tragen Sie ein, was Sie selbst je Einheit zahlen; MARIE schlägt den Aufschlag auf. Dort nehmen Sie auch
  die Reserve von einer Zeile. MARIE rechnet sie auf Minuten, Stunden, Tage und Wochen, also auch auf eine Leiter, die Sie tageweise mieten.
- **Herausnehmen** entfernt eine Zeile; sie kommt mit der nächsten Antwort nicht zurück. **Rückgängig** holt die zuletzt entfernte wieder,
  ohne die Herleitung ihrer Menge.

### Neu kalkulieren

**Neu kalkulieren**, **Text ändern** und beantwortete Rückfragen stellen die Frage noch einmal. Zeilen, die Sie geändert haben, bleiben
stehen; die anderen werden ersetzt. Zeilen der neuen Antwort, die dasselbe sagen wie eine von Ihnen, lässt MARIE weg und nennt sie.

### Summe

**Summe netto** zählt nur vollständige Zeilen. Haben Sie einen Gesamtpreis gesagt („Fixpreis 5.800“), steht er mit dem Unterschied daneben;
er ändert keine Zeile. **Aufschlag auf Einkauf** und **Reserve auf Arbeitszeit** gelten hier nur für diese Kalkulation.

**Was das Modell gesehen hat** nennt Modell, Anbieter, die Daten, die mitgingen, und die Tokens. Bei mehr als 150 Artikeln wählt MARIE
die aus, die zu den Worten des Projekts passen, und sagt es dort.

## Den Angebotsentwurf anlegen

1. Wählen Sie den **Kunden** oder legen Sie ihn mit **Neuer Kontakt** an.
2. Wählen Sie die **Form**:
   - **Alle Zeilen mit Preisen**: Jede Zeile wird eine Position. Reserve und Aufschlag stecken in Menge und Preis und werden nicht genannt.
   - **Pauschale**: eine Position mit der Summe; die Beschreibung zählt die Leistungen auf, ohne Preise und ohne Stunden. Haben die Zeilen
     verschiedene Steuersätze oder Erlöskategorien, entsteht je eine Position.
3. **Angebotsentwurf anlegen** öffnet den Entwurf unter [Angebote](angebote.md). Solange eine Zeile offen ist, sagt MARIE, was fehlt.

Die Kalkulation verweist danach auf das Angebot. Spätere Änderungen an ihr ändern das Angebot nicht; **Noch einen Entwurf anlegen** macht
einen weiteren. **Löschen** entfernt die Kalkulation endgültig, das Angebot bleibt.

## Einrichten

Unter **Einstellungen, Kalkulator** sehen alle den Stand; ändern kann ihn nur die Inhaberin oder der Inhaber.

### Modell

Der Kalkulator benutzt den Anbieter der [Belegerkennung](e-rechnungen-und-auslesen.md), aber ein eigenes Modell; es muss keine Bilder lesen
können. Hinter einem Modell steht **Messung bestanden**, wenn es die Prüfung von MARIE mit erfundenen Projekten bestanden hat, und zwar nur mit
den Namen der Artikel und den Regeln. Mit Preisen und Prozentsätzen dazu hat dasselbe Modell knapp nicht bestanden; der **Stand** sagt, was für Ihre Haken gilt.

Wechselt die Belegerkennung zu einem anderen Anbieter, fragt der Kalkulator niemanden mehr, bis Sie ihn neu eingestellt haben. Schalten Sie nur
die Belegerkennung aus, arbeitet er weiter.

### Was das Modell sehen darf

Der Text des Projekts und Ihre Antworten gehen immer an das Modell. Alles andere entscheiden Sie mit einem Haken:

| Haken | Ohne ihn |
|---|---|
| **Namen und Einheiten der Artikel** | Das Modell lässt den Artikel offen, MARIE schlägt einen vor. |
| **Beschreibungen der Artikel** | Das Modell wählt nur nach dem Namen. |
| **Verkaufspreise der Artikel** | Den Summen fehlt nichts. |
| **Ihre Regeln in Worten** | Die Regeln werden nicht angewendet. |
| **Aufschlag und Reserve** | Den Summen fehlt nichts, MARIE rechnet beides selbst. |

Bei einem Modell auf Ihrem Rechner oder in Ihrem Netz sind am Anfang alle gesetzt, bei einem Anbieter im Internet keiner. Kontakte, Belege, Bank und
Buchungen sieht das Modell nie. Ein Haken, den Sie entfernen, gilt ab der nächsten Frage, auch für wartende.

### Zustimmung für einen Anbieter im Internet

Die Zustimmung für Belege gilt hier nicht. Sie bestätigen eigens, dass der Vertrag zur Auftragsverarbeitung (Art. 28 DSGVO) abgeschlossen ist
und welche Daten mitgehen. Ein weiterer Haken braucht eine neue Zustimmung, ein entfernter nicht. **Zustimmung widerrufen** schaltet das
Modell aus; bereits Gesendetes holt das nicht zurück.

### Kalkulationsgrundlagen

**Aufschlag auf Einkauf**, **Reserve auf Arbeitszeit** und **Eigene Regeln** (eine pro Zeile, höchstens 30) sind freiwillig, gelten für neue
Kalkulationen und brauchen bis auf die Regeln kein Modell. Stundensätze sind keine eigene Einstellung: Legen Sie sie als Artikel mit der Einheit **Stunde** an.

## Für Agenten

Rechte: `estimates:read` und `estimates:write`, für die Einstellung `calculation_settings:write`. Referenz:
[calculation](befehle/calculation.md), [calculation_settings](befehle/calculation_settings.md), [calculation_consent](befehle/calculation_consent.md).

- `calculation.create`, `calculation.get`, `calculation.list`, `calculation.update`, `calculation.answer`, `calculation.run`, `calculation.delete`.
- `calculation.to_estimate`: der Angebotsentwurf.
- `calculation_settings.get`, `calculation_settings.check`, `calculation_settings.set`: Ändern braucht die Freigabe einer Person. Eine
  Zustimmung kann ein Agent weder geben noch widerrufen.

## Grenzen

- Der Kalkulator wurde nur mit erfundenen Projekten gemessen und noch nie im echten Betrieb benutzt.
- Eine falsch verstandene Menge kann ohne jedes Zeichen falsch sein. Der Vergleich mit Ihrem Text ist die einzige Kontrolle dafür.
- Hervorgehoben werden nur Worte, die Buchstabe für Buchstabe im Text stehen, und nur für Mengen, nicht für Preise und nicht in Ihren Antworten.
- Ob zwei Zeilen dasselbe sagen, erkennt MARIE an den Worten. Heißt eine Leistung in der neuen Antwort ganz anders, steht sie doppelt da.
- Höchstens 100 Zeilen je Kalkulation.
- MARIE kennt Ihre Kosten nicht und sagt nicht, ob sich ein Preis lohnt.

## Siehe auch

- [Angebote](angebote.md), [Artikel](artikel.md), [E-Rechnungen und Auslesen](e-rechnungen-und-auslesen.md)
- Hintergrund: [ADR-0079](../adr/0079-calculator-from-a-told-project-to-an-estimate-draft.md),
  [Ergebnisse der Messung](../spikes/0048-calculator-benchmark-results/README.md)
