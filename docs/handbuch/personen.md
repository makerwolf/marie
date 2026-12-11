# Personen und Steuerberaterzugang

Auf der Seite **Personen** laden Sie weitere Menschen in Ihre Organisation ein: Mitarbeitende
und Ihre Steuerberatung. Jede Person hat eine eigene Anmeldung mit eigenem Passwort und eigenem
Authenticator. Darum steht im Protokoll, wer was gebucht hat. Die Seite sehen und ändern nur die
Inhaber der Organisation (Rechte `members:read` und `members:write`, siehe
[befehle/member.md](befehle/member.md)).

## Wo Sie es finden

- Navigation: **Einstellungen**, Karte **Personen** ("Personen mit Zugang, Einladungen und der
  Zugang für die Steuerberatung.") mit der Schaltfläche **Personen öffnen**.
- Adresse: `/settings/members`.
- Die Seite der eingeladenen Person liegt unter `/invitation/<Kennung>` und ist ohne Anmeldung
  erreichbar (siehe unten).

## Die drei Stufen

Beim Einladen wählen Sie die Stufe. Unter dem Feld steht jeweils ein Satz, was sie darf.

| Stufe | Was sie darf |
|---|---|
| **Mitglied** | Arbeitet im Unternehmen mit: Belege, Bank, Rechnungen und Buchungen. Ändert nicht die Personen, die Bankanbindung, den Mailversand, die Sicherung und den Import. |
| **Steuerberatung, liest** | Sieht alles in allen Jahren, auch Belegdateien, Bank und Privates. Ändert nichts. Stellt keine Rechnungen aus. |
| **Steuerberatung, bucht** | Sieht alles und führt die Buchhaltung: Belege erfassen und buchen, Bank zuordnen, stornieren, Anlagen, Umsatzsteuer vorbereiten, Jahr abschließen. Stellt keine Rechnungen aus und ändert nicht Ihre Firmendaten, die Bankanbindung und die Personen. |

Die Steuerberatung bucht ohne Freigabe durch Sie: Eine Person mit fachlicher Verantwortung soll
nicht bei jedem Schritt auf Ihre Zustimmung warten. Jede Datei, die sie öffnet, steht im
Zugriffsprotokoll, das nur Sie lesen. Die Entscheidung steht in
[ADR-0048](../adr/0048-tax-advisor-access.md).

## Die Seite Personen

Oben rechts steht **Person einladen**. Darunter:

- **Personen mit Zugang**: Name und E-Mail-Adresse, Stufe in Worten, bis wann der Zugang läuft
  ("ohne Ende", wenn es kein Ende gibt) und ob die Person einen eigenen Agenten verbinden darf. Bei
  jeder Person außer Ihnen und anderen Inhabern stehen **Ändern** und **Zugang beenden**.
- **Offene Einladungen**: Name, Stufe und der Tag, bis zu dem der Link noch gilt. **Einladung
  zurückziehen** macht den Link sofort unbrauchbar.
- **Beendeter Zugang**: leiser darunter, mit dem Tag des Endes. Ein Zugang, der durch sein eigenes
  Enddatum ausgelaufen ist, steht auch hier ("abgelaufen am …").

## Eine Person einladen

1. Wählen Sie **Person einladen**.
2. Tragen Sie **Name** und **E-Mail-Adresse** ein und wählen Sie den **Zugang**.
3. Wenn der Zugang von selbst enden soll, tragen Sie das Datum bei **Zugang endet am** ein. Er endet
   am Ende dieses Tages. Leer heißt: ohne Ende. Sie können jeden Zugang auch früher beenden.
4. **Darf einen eigenen Agenten verbinden**: Bei Mitgliedern ist der Schalter an, bei der
   Steuerberatung aus. Schalten Sie ihn dort nur ein, wenn Sie wollen, dass die Daten Ihrer
   Organisation an den KI-Anbieter der Kanzlei gehen können.
5. **Einladung per E-Mail senden** gibt es nur, wenn der E-Mail-Versand eingerichtet ist (siehe
   [versand-per-e-mail.md](versand-per-e-mail.md)). Die E-Mail enthält den Link und nichts sonst.
6. **Einladung erstellen**. Danach sehen Sie den **Link zur Einladung** mit einer Schaltfläche zum
   Kopieren. Sie sehen den Link nur jetzt. Er funktioniert einmal und sieben Tage lang; der Satz
   darunter nennt den Tag. Ging die E-Mail nicht hinaus, steht der Grund da, und Sie geben den Link
   selbst weiter.

Laden Sie dieselbe Adresse noch einmal ein, gilt nur der neue Link. Eine Adresse, die schon Zugang
hat, wird abgelehnt.

## Was die eingeladene Person sieht

Die Seite **Einladung zu …** nennt die Organisation, die Stufe, die Adresse und den Tag, bis zu dem
der Link gilt.

- **Neue Person**: Sie wählt ein Passwort, richtet die Authenticator-App ein (QR-Code oder Schlüssel,
  dann ein Code), sichert die Wiederherstellungscodes und meldet sich danach auf der gewohnten
  Anmeldeseite an. Dasselbe wie bei der ersten Einrichtung, siehe
  [erste-schritte.md](erste-schritte.md).
- **Person, die schon eine Anmeldung hat**: Sie meldet sich an und bestätigt dann mit **Einladung
  annehmen**. Danach gehört sie zusätzlich zu Ihrer Organisation und wechselt mit einem Klick dorthin.
  Ist sie mit einer anderen E-Mail-Adresse angemeldet als der, für die die Einladung gilt, sagt die
  Seite es und bietet **Abmelden** an.
- **Ungültiger Link** (schon benutzt, abgelaufen, zurückgezogen): ein ruhiger Satz und der Hinweis,
  die einladende Person um eine neue Einladung zu bitten.

## Zugang ändern oder beenden

- **Ändern** öffnet die Stufe, das Enddatum und den Agenten-Schalter. Gespeichert wird nur, was Sie
  geändert haben. Leeren Sie das Datum, entfällt das Ende. Schalten Sie den Agenten-Schalter aus,
  werden die Agenten der Person sofort getrennt.
- **Zugang beenden** fragt nach. Es bleibt, was die Person gebucht und erfasst hat, mit ihrem Namen im
  Protokoll. Sofort zu Ende sind die Anmeldung in dieser Organisation, alle Sitzungen und alle
  verbundenen Agenten dieser Person. Beim nächsten Seitenaufruf landet sie auf der Anmeldeseite. Sie
  können die Person später wieder einladen.

Ihren eigenen Zugang und den eines anderen Inhabers können Sie hier nicht ändern.

## Was die Steuerberatung in der Anwendung sieht

Wer als Steuerberatung angemeldet ist, sieht oben ein Kennzeichen (**Nur Lesen** oder
**Steuerberatung**) und auf der Seite **Einstellungen** unter Zugang einen Hinweis zur eigenen Stufe.
Knöpfe, die ihr Recht ablehnen würde, zeigt die Anwendung nicht: Bei **Belege** gibt es **Belege
hochladen** nur für die Stufe, die bucht; bei **Rechnungen** gibt es keine **Neue Rechnung**; die Karte
**Personen** und das Zugriffsprotokoll gibt es nicht. **Freigaben** und **Agenten** erscheinen nur,
wenn die Person einen eigenen Agenten verbinden darf.

## Was eine Person getan hat

Die Steuerberatung bucht ohne Ihre Freigabe. Dafür sehen Sie, was sie getan hat, seit Sie zuletzt
nachgesehen haben.

- **Seite Personen**: Unter jeder anderen Person steht **Zuletzt aktiv am …** (oder **Noch nichts
  getan.**). Gibt es Neues, steht darunter ein Link wie **3 neue Einträge seit Ihrem letzten Besuch**
  (ab 99: **Mehr als 99 neue Einträge …**). Sonst steht dort ruhig **Was hat … gemacht?**.
- **Übersicht**: Hat jemand Neues hinterlassen, steht oben eine Zeile, zum Beispiel **Ihre
  Steuerberatung hat seit Ihrem letzten Besuch 3 Dinge bearbeitet**. Der Link führt zur Liste dieser
  Person, bei mehreren Personen zur Seite **Personen**. Die Zeile sehen nur die Inhaber.
- **Die Liste** (`/settings/members/<Kennung>/activity`): das Neueste zuerst, mit Zeitpunkt, in Worten,
  was getan wurde (zum Beispiel **Beleg hochgeladen**, **Beleg gebucht**, **Buchung storniert**), ob die
  Person selbst oder einer ihrer Agenten es getan hat, und mit einem Link zum Beleg, zur Buchung, zur
  Rechnung oder zum Kontakt, wenn es einen gibt. Neue Einträge tragen die Marke **neu**. **Mehr laden**
  holt ältere nach. Befehle ohne eigenen Satz zeigen ihren Namen.
- **Gesehen**: Sobald die Liste geladen ist, gilt alles bis zum neuesten Eintrag als gesehen. Die
  Marken **neu** bleiben, solange Sie auf der Seite sind. Die Marke gilt für Sie allein.

Die Liste zeigt, was verändert wurde. Lesen steht nicht darin; das Öffnen von Dateien steht im
Zugriffsprotokoll. Dass Sie die Liste geöffnet haben, steht im Protokoll unter Ihrem Namen (Befehl
`member.mark_activity_seen`), nicht in der Liste der Person. Die Befehle sind in
[befehle/member.md](befehle/member.md) beschrieben.

## Rückfragen

Fragen an die Steuerberatung und ihre Antworten stehen auf der Seite **Rückfragen**, siehe
[rueckfragen.md](rueckfragen.md). Solange keine Person der Steuerberatung eingeladen ist, führt die
Schaltfläche **Steuerberatung fragen** hierher.

## Was es noch nicht gibt

- **Kein Übergabepaket** (Journal, Salden, Anlagenverzeichnis, Umsatzsteuer und Belegdateien als Dateien
  für ein Jahr) und keine Buchungsdateien für die Programme der Kanzleien.
- **Nur ein Inhaber** pro Organisation: Eine zweite Inhaberin einzuladen oder die Inhaberschaft zu
  übertragen geht nicht.
- Eine Benachrichtigung über die Einladung gibt es nicht; die eingeladene Person erfährt nur durch den Link
  von Ihnen. (Für Rückfragen gibt es eine, siehe [rueckfragen.md](rueckfragen.md).)

Siehe auch: [einstellungen.md](einstellungen.md), [agenten.md](agenten.md),
[erste-schritte.md](erste-schritte.md).
