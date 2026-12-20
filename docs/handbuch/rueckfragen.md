# Rückfragen an die Steuerberatung

Eine **Rückfrage** ist eine Frage zwischen Ihrem Unternehmen und Ihrer Steuerberatung, gestellt von
der einen oder der anderen Seite: zu einem Beleg, einer Rechnung, einem Angebot, einer Buchung, einer
Bankbewegung, einer Anlage oder einer Umsatzsteuervoranmeldung, oder allgemein zu keiner Sache. Jeder
Text darin heißt **Beitrag**. Eine Rückfrage hält nichts auf: Belege lassen sich buchen und
Voranmeldungen vorbereiten, auch wenn eine Rückfrage dazu offen ist. Die Entscheidung steht in
[ADR-0048](../adr/0048-tax-advisor-access.md), Abschnitte 5 und 6.

Die Seite und alle Knöpfe gibt es für jede Person mit Zugang: Inhaber, Mitglieder und beide Stufen der
Steuerberatung (Rechte `inquiries:read` und `inquiries:write`, siehe [befehle/inquiry.md](befehle/inquiry.md)).

## Wo Sie es finden

- Navigation: **Rückfragen** in der Gruppe "Täglich", Tastenkürzel `g` dann `f`. Neben dem Eintrag steht
  die Zahl der Rückfragen mit neuen Beiträgen, wenn es welche gibt; MARIE fragt sie jede Minute neu ab.
- Adresse der Seite: `/inquiries`, einer Rückfrage: `/inquiries/<Kennung>`.
- Auf der Seite der Sache selbst: der Abschnitt **Rückfragen** (siehe unten).

## Eine Rückfrage zu einer Sache stellen

Auf der Seite dieser Sachen steht ein ruhiger Abschnitt **Rückfragen**:

| Sache | Wo der Abschnitt steht |
|---|---|
| Beleg | Seite des Belegs, unter den Feldern |
| Rechnung | Seite der ausgestellten Rechnung, vor dem Verlauf der Fassungen |
| Angebot | Seite des ausgestellten Angebots, unter den Versandstationen |
| Buchung | Seite der Buchung, unter den Buchungszeilen |
| Bankbewegung | Bereich der Bankbewegung auf der Seite **Bank**, unter den Zuordnungen |
| Anlage | Seite der Anlage, unter dem Abschreibungsplan |
| Umsatzsteuervoranmeldung | Seite des Zeitraums, unter den Zahlen; nur wenn für den Zeitraum eine Voranmeldung vorbereitet oder eingereicht ist |

Der Abschnitt listet die Rückfragen zu dieser Sache: Stand in Worten (**offen**, **beantwortet**,
**erledigt**), wer gefragt hat und wann, die ersten Zeilen. **1 neuer Beitrag** und ein Balken am Rand
zeigen, was Sie noch nicht gelesen haben. Ein Klick auf **Gefragt von …** öffnet die Rückfrage.

Der Knopf trägt die Worte der eigenen Seite:

- Unternehmen (Inhaber, Mitglied): **Steuerberatung fragen**.
- Steuerberatung: **Rückfrage stellen**.

Er öffnet ein Fenster mit einem Textfeld (bis 5000 Zeichen) und **Senden**. Ein gesendeter Beitrag wird
nie geändert oder gelöscht; eine Berichtigung ist ein weiterer Beitrag. Ihre Frage geht an alle Personen
der Steuerberatung, nicht an eine bestimmte.

**Ohne Steuerberatung**: Hat Ihr Unternehmen noch keine Person der Steuerberatung eingeladen, steht
statt des Knopfes ein Satz, und wer Personen sehen darf (`members:read`), findet dort den Link **Zu
„Personen“**, um eine einzuladen (siehe [personen.md](personen.md)). Wer die Personen nicht sehen darf, sieht
den Knopf und beim Senden denselben Satz.

## Die Rückfrage lesen und beantworten

Die Seite einer Rückfrage zeigt:

- **Worum es geht**: die Sache als Link (zum Beispiel **Beleg Lieferant 2026-17** oder **Buchung …**),
  oder **Allgemeine Rückfrage**.
- **Stand**: offen (wartet auf die andere Seite), beantwortet (die andere Seite hat zuletzt
  geschrieben) oder erledigt.
- **Beiträge** in der Reihenfolge, mit Name, Seite (**Unternehmen** oder **Steuerberatung**), Datum und
  Uhrzeit. Zeilenumbrüche im Text bleiben erhalten. Eigene Beiträge sind getönt und mit **(Sie)** markiert.
- Ein Feld **Neuer Beitrag** mit **Beitrag senden**.
- **Erledigt**: nur für die Person, die gefragt hat, und für Inhaber. Eine erledigte Rückfrage sagt
  das mit einem Satz; ein neuer Beitrag öffnet sie wieder.

Das Öffnen der Seite markiert die Rückfrage als gelesen; der Satz **2 neue Beiträge seit Ihrem
letzten Besuch** bleibt stehen, solange die Seite offen ist. Die Marke gilt für Sie allein.

**Entwürfe Ihres Agenten**: Ein Agent, der für Sie arbeitet, schreibt nie selbst hinaus. Was er
verfasst, steht getrennt unter **Entwürfe Ihres Agenten** mit dem Satz, dass es der Agent geschrieben hat
und noch nichts hinausgegangen ist. **Senden** schickt den Text so, wie er ist; **Verwerfen** wirft ihn
weg. Nur Sie sehen Ihre Entwürfe.

## Marken in den Listen und der Filter

Eine Sache mit mindestens einer Rückfrage, die nicht erledigt ist (offen oder beantwortet), trägt in der Liste
ein kleines Sprechblasen-Zeichen neben ihrem Namen. Sein Name, auch für Vorlese-Programme und als Hinweistext,
sagt die Zahl: **1 offene Rückfrage**, **2 offene Rückfragen**. Es gibt die Marke in den Listen der Belege,
Rechnungen, Angebote, Buchungen, Bankbewegungen und im Anlagenverzeichnis. Sie erscheint nur mit dem Recht
`inquiries:read`; die Listen selbst bleiben, wie sie sind, MARIE fragt die Marken für die gerade gezeigten Zeilen
getrennt ab (`inquiry.for_subjects`).

Neben den anderen Filtern jeder dieser Listen steht das Kästchen **Mit offener Rückfrage**. Es zeigt nur die
Sachen mit einer nicht erledigten Rückfrage, auch wenn sie nicht unter den ersten geladenen Zeilen stehen: Der
Server nennt die Kennungen (`inquiry.open_subjects`, höchstens 500 je Art; sind es mehr, sagt ein Satz, dass die
ersten 500 gezeigt werden), und die Liste lädt genau diese. Der Filter wirkt zusammen mit dem Reiter und der
Suche der Liste. Im Anlagenverzeichnis blendet er die übrigen Zeilen des Jahres aus und lässt die Summenzeile weg.

## Hinweise beim Buchen und bei der Voranmeldung

Beides hält nichts auf:

- **Beleg buchen**: Hat der Beleg eine nicht erledigte Rückfrage, steht im Dialog oben ein Satz **Zu diesem
  Beleg ist eine Rückfrage offen.** mit dem Link **Rückfrage ansehen**. Das Buchen bleibt möglich.
- **Voranmeldung** (Seite eines Zeitraums, [umsatzsteuer.md](umsatzsteuer.md)): Vor **Vorbereiten** und
  **Als eingereicht markieren …** steht ein Satz mit der Zahl der nicht erledigten Rückfragen zu Sachen des
  Zeitraums und dem Link **Zu den Rückfragen**. Welches Datum zählt (`inquiry.open_in_period`): beim Beleg das
  Belegdatum, bei der Rechnung das Rechnungsdatum (Angebote zählen nicht), bei der Buchung das Buchungsdatum
  der Buchung, bei der Bankbewegung das Buchungsdatum der Bank; beide Grenzen des Zeitraums zählen mit.
  Allgemeine Rückfragen und solche zu Angeboten, Anlagen oder Meldungen zählen nicht; ein Beleg ohne Belegdatum
  auch nicht.

## Die Seite Rückfragen

Oben stehen **Allgemeine Rückfrage** (eine Frage zu keiner Sache) und **Jetzt benachrichtigen**. Die Liste
zeigt das Neueste zuerst, mit Stand, Sache, den ersten Zeilen und der Marke für Ungelesenes. Die
Unter den Reitern steht die Zeile mit dem **Zeitraum** der letzten Aktivität (dieser oder letzter Monat, Quartal oder Jahr, ein bestimmter Monat oder ein bestimmtes Quartal, **Alle Zeiträume**, **Benutzerdefiniert**); Betrag und Richtung gibt es hier nicht. Der Zeitraum steht in der Adresse, bleibt beim Wechsel des Reiters erhalten und gilt zusammen mit dem Reiter; ein Tag zählt von 0 Uhr bis 24 Uhr in der Zeit Ihres Browsers.

Reiter:

- **Wartet auf Sie**: nicht erledigt, und der letzte Beitrag stammt von der anderen Seite. Die Zahl steht
  im Reiter. Den Filter wendet der Server an (`inquiry.list` mit `waitingFor: 'me'`), die Liste ist also
  auch über die geladenen Zeilen hinaus vollständig.
- **Offen**: alles, was nicht erledigt ist (offen und beantwortet).
- **Erledigt**.
- **Alle**.

**Mehr laden** holt ältere nach; am Ende der Liste kommen sie auch von selbst.

### Jetzt benachrichtigen

Die andere Seite bekommt eine E-Mail mit der Zahl der neuen Beiträge und einem Link, ohne den Text
(ohne Beträge und Namen). Ohne Knopfdruck geht höchstens einmal am Tag eine E-Mail hinaus. Das Ergebnis
steht in Worten unter dem Knopf:

- **E-Mail an 2 Personen gesendet.**
- **Es gibt nichts Neues, das nicht schon gemeldet wäre.**
- **Der E-Mail-Versand ist nicht eingerichtet.** (Die andere Seite sieht die Beiträge trotzdem in der
  Anwendung; den Versand richten Sie unter [versand-per-e-mail.md](versand-per-e-mail.md) ein.)
- **Die E-Mail konnte nicht gesendet werden.**
- **Sie haben gerade erst benachrichtigt.** Der Knopf wirkt höchstens alle 10 Minuten je Seite.

## Für Agenten

Befehle `inquiry.*` ([befehle/inquiry.md](befehle/inquiry.md)): fragen (`inquiry.ask`), einen Beitrag
schreiben (`inquiry.post`), lesen (`inquiry.list`, `inquiry.get`, `inquiry.counts`,
`inquiry.for_subjects`, `inquiry.open_subjects`, `inquiry.open_in_period`). Ein Agent schreibt Beiträge nur als **Entwurf** der Person, für die er arbeitet.
Senden, Verwerfen, als gelesen markieren, auf erledigt setzen und Benachrichtigen sind Menschen
vorbehalten.

## Grenzen

- **Keine Dateien** in einem Beitrag: nur Text.
- Der Filter **Mit offener Rückfrage** gilt nur, solange Sie die Seite offen haben (er steht nicht in der
  Adresse), und zeigt höchstens 500 Sachen.
- Das Datum einer Buchung für den Hinweis bei der Voranmeldung ist das Buchungsdatum, nicht der Zeitpunkt der
  Umsatzsteuer (bei Istbesteuerung kann der später liegen); der Hinweis ist ein Wegweiser, keine Prüfung.
- **Keine Benachrichtigung auf dem Telefon** (kein Web-Push); nur der Zähler in der Anwendung und die
  E-Mail.
- Eine neu eingeladene Person der Steuerberatung sieht Beiträge, die vor ihrem Zugang gesendet wurden,
  nicht als ungelesen und bekommt dafür keine E-Mail.
- Eine Umsatzsteuervoranmeldung hat erst eine Rückfrage-Fläche, wenn sie vorbereitet ist.
- Nichts davon wurde von einer Steuerberatung im Einsatz erprobt.

Siehe auch: [personen.md](personen.md), [belege.md](belege.md), [umsatzsteuer.md](umsatzsteuer.md),
[versand-per-e-mail.md](versand-per-e-mail.md).
