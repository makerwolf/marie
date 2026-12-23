# Versand per E-Mail

MARIE kann ausgestellte Rechnungen, Stornobelege und Angebote selbst per E-Mail verschicken, mit dem gespeicherten
PDF im Anhang. Dazu hinterlegen Sie einmal die Angaben Ihres Mailservers; danach genügt in jedem Dokument ein
Klick auf **Per E-Mail senden**. Jeder Versand wird beim Dokument festgehalten.

## Wo Sie es finden

- Mailserver einrichten: **Einstellungen**, Gruppe **Bank und Belege**, Zeile **E-Mail-Versand**; Pfad
  `/settings/mail`. Die Zeile sehen nur Personen, die die Mail-Einstellungen lesen dürfen
  (Eigentümerinnen und Eigentümer). Zurück geht es mit dem Pfad **Einstellungen** über der Überschrift.
- Dokument senden: **Per E-Mail senden** oben auf der Seite einer ausgestellten Rechnung, eines Stornobelegs oder
  eines Angebots ([Rechnungen](rechnungen.md), [Angebote](angebote.md)).

## Mailserver einrichten

Solange nichts gespeichert ist, steht dort: „Der E-Mail-Versand ist noch nicht eingerichtet.“

1. Gruppe **Mailserver**: **Server**, **Port** (eine Zahl von 1 bis 65535), **Verschlüsselung**
   (**TLS (meist Port 465)**, **STARTTLS (meist Port 587)** oder **Keine Verschlüsselung**), **Benutzername**
   und **Passwort**.
2. Gruppe **Absender**: **Absendername**, **Absenderadresse**, optional **Antworten an (optional)**, und die
   Auswahl **Eine Kopie jeder Mail an die Absenderadresse senden (Blindkopie)**.
3. **Speichern**. „Die Einstellungen sind gespeichert.“
4. Prüfen Sie den Versand mit der **Testmail**: Tragen Sie eine **Empfängeradresse** ein und klicken Sie
   **Testmail senden**. MARIE schickt eine kurze Nachricht über die gespeicherten Einstellungen
   („Die Testmail an … wurde gesendet.“) oder zeigt die Meldung des Mailservers („Der Mailserver meldet: …“). Die
   Testmail geht erst, wenn die Einstellungen gespeichert sind.

Hinweise:

- Das Passwort wird nie wieder angezeigt. Ein gespeichertes Passwort steht als „Gespeichert“; mit **Passwort
  ändern** geben Sie ein **Neues Passwort** ein, mit **Passwort entfernen** wird es beim Speichern entfernt,
  mit **Passwort behalten** nehmen Sie das zurück. MARIE speichert es verschlüsselt (mit dem Schlüssel der
  Installation); es kommt in keinen Auszug und nicht in das Änderungsprotokoll.
- Ohne Verschlüsselung nimmt MARIE nur `localhost` und `127.0.0.1` an. Bei TLS und STARTTLS wird das Zertifikat des
  Servers geprüft.
- Die Einstellungen gelten je Organisation. Ein Agent kann sie nicht lesen oder ändern; nur Menschen mit dem Recht
  dazu.

## Ein Dokument senden

1. Öffnen Sie das ausgestellte Dokument und klicken Sie **Per E-Mail senden**. Der Dialog **Per E-Mail senden:
   <Nummer>** lädt zuerst den Vorschlag („Der Vorschlag wird geladen …“).
2. Ist der Mailserver nicht eingerichtet, steht dort „Der E-Mail-Versand ist noch nicht eingerichtet.“ mit dem
   Link **E-Mail-Versand einrichten**; wer das nicht darf, liest die Bitte, die Inhaberin oder den Inhaber darum zu
   bitten.
3. Prüfen und ändern Sie die Felder: **An** und **Kopie (CC)** (vorbelegt, siehe
   [Wer vorgeschlagen wird](#wer-vorgeschlagen-wird)), **Betreff**, **Text**.
   Mehrere Adressen trennen Sie mit Komma, höchstens zehn. Die Zeile „Anhang: <Name>“ nennt die PDF-Datei. Betreff
   und Text sind je nach Dokumentart und Sprache des Dokuments vorgeschlagen.
4. Stehen unter **Bitte bestätigen Sie vor dem Senden** Warnungen, haken Sie jede ab; sonst bleibt **Senden**
   gesperrt:
   - Rechnung und Stornobeleg: beim Kontakt ist keine Zustimmung zu elektronischen Rechnungen vermerkt. Das
     elektronische Versenden einer Rechnung setzt die Zustimmung des Empfängers voraus; die Zustimmung tragen Sie
     im Kontakt ein ([Kontakte](kontakte.md)). Der Wortlaut ist nicht geprüft; siehe
     [REQUIREMENTS_AT.md](../REQUIREMENTS_AT.md).
   - Angebot: es ist als abgelehnt markiert oder seit einem Datum abgelaufen.
5. Bei einer Rechnung steht darunter: „Nach dem Senden gilt das Dokument als aus MARIE hinausgegeben.“
6. **Senden**. Während des Sendens steht „Wird gesendet …“.

Was geschieht:

- MARIE hält den Versand fest (Empfänger, Betreff, Text, Fassung, Nachrichtenkennung, wer, wann) und sendet erst als
  letzten Schritt. Lehnt der Mailserver die Nachricht ab, steht im Dialog „Der Mailserver hat die Nachricht nicht
  angenommen. Es wurde nichts gesendet und nichts vermerkt.“ mit der Meldung des Servers; es bleibt nichts
  Halbes zurück.
- Das Dokument zeigt unter **Versand** jede E-Mail: **Gesendet**, **An**, **Betreff**, **Version** (nur bei
  Rechnungen) und **Von**, dazu die Kopie-Empfänger. Ohne Versand steht „Dieses Dokument wurde noch nicht per
  E-Mail versendet.“
- Für eine Rechnung zählt ein Versand als Herausgabe: das PDF hat MARIE verlassen und steht im Zugriffsprotokoll
  als Zugriff „versendet“. Bei der Stufe **Bis zur Herausgabe** lässt sich die Rechnung dann nicht mehr wieder
  öffnen; bei **Mit Warnung** nur mit Warnung und Begründung ([Rechnungen](rechnungen.md)).
- Gesendet wird eine Mail in reinem Text mit dem PDF der aktuellen Fassung. Die Rechnung trägt ihre E-Rechnungs-Daten im PDF
  selbst.

### Wer vorgeschlagen wird

Eine **Rechnung** und ein **Stornobeleg** gehen an die erste dieser Stellen, die eine E-Mail-Adresse hat:

1. die Adresse für E-Rechnungen des Kontakts, wenn ihre Art eine E-Mail-Adresse ist,
2. die [Ansprechpersonen](kontakte.md#ansprechpersonen) mit dem Häkchen **Rechnungen**,
3. die Ansprechperson des Belegs,
4. die E-Mail-Adresse des Kontakts.

Die Ansprechperson des Belegs steht in **Kopie (CC)**, wenn sie nicht schon Empfängerin ist.

Ein **Angebot** geht an die Ansprechperson des Angebots, sonst an die Ansprechpersonen mit dem Häkchen
**Angebote**, sonst an die E-Mail-Adresse des Kontakts. Niemand steht von selbst in Kopie.

Kontakt und Ansprechpersonen gelten so, wie sie heute gespeichert sind. Archivierte Personen zählen nicht, auch nicht
die Ansprechperson des Belegs: Ist sie archiviert oder hat sie heute keine Adresse mehr, wird sie nicht vorgeschlagen.
Die Adresse, die sie bei der Ausstellung hatte, verwendet MARIE dafür nicht. Keine Adresse steht zweimal da, und vorgeschlagen werden höchstens zehn je
Feld.

Kommt der Vorschlag nicht einfach aus der E-Mail-Adresse des Kontakts, sagt ein Satz unter den Feldern, woher er
kommt. Darunter stehen unter **Weitere Adressen dieses Kontakts** alle Adressen des Kontakts und seiner
Ansprechpersonen, die noch in keinem Feld stehen, mit Name und Funktion oder Abteilung. Der Knopf mit dem **+** und dem
Namen setzt die Adresse in **An**, der Knopf **Kopie** daneben in **Kopie (CC)**. Eine andere Adresse tippen Sie
wie bisher selbst. Die Zustimmung zu elektronischen Rechnungen gilt je Kontakt, nicht je Person.

### Was sich senden lässt

Rechnungen in jedem ausgestellten Stand (auch bezahlt, storniert oder abgerechnet; eine abgerechnete
Anzahlungsrechnung lässt sich wieder senden), Stornobelege und Angebote (offen, angenommen oder abgelehnt). Nicht
senden lassen sich Entwürfe und wieder geöffnete Rechnungen. Das Dokument braucht ein gespeichertes PDF; aus dem
alten System übernommene Dokumente ohne Original-PDF haben keine Senden-Schaltfläche. Eine übernommene Rechnung ohne
Kontakt lässt sich senden; die Empfängeradresse tippen Sie selbst.

## Für Agenten

Referenz: [befehle/document.md](befehle/document.md) und [befehle/mail_settings.md](befehle/mail_settings.md).

- `document.send.defaults`: lesen, was der Versand vorschlägt (Empfänger und Kopie, alle wählbaren Adressen,
  Betreff, Text, Name des Anhangs, Warnungen). Recht `invoices:read`.
- `document.send`: versenden (Recht `documents:send`, Risiko `irreversible`). Ein Agent kann nur vorbereiten: die
  Aktion wartet auf eine Person, die Empfänger, Betreff, Text und Anhang in der Freigabe sieht. Warnungen müssen
  mit ihrer Kennung in `acknowledgedWarnings` stehen. Lehnt der Server ab, scheitert der Befehl mit `mail_failed`
  und nichts wird festgehalten.
- `mail_settings.get`, `mail_settings.set`, `mail_settings.test`: Mailserver lesen, speichern, prüfen. Diese
  Befehle sind Menschen vorbehalten (Rechte `mail_settings:read` und `mail_settings:write`).

## Grenzen

- Kommt die Annahme durch den Mailserver, aber der Abschluss in der Datenbank scheitert, ist die Mail draußen und
  kein Versand festgehalten (selten).
- Der Versand endet nach spätestens 45 Sekunden; höchstens drei solche Aufrufe (Mails und Firmenabruf) laufen
  zugleich, ein vierter scheitert sofort. Ein am Zeitlimit abgebrochener Versand kann den Empfänger trotzdem
  erreicht haben; MARIE vermerkt ihn dann nicht, der Hinweistext sagt es.
- Nur reiner Text, kein HTML; keine Vorlagen, die Sie ändern könnten; keine Behandlung von Rückläufern; kein Versand
  mehrerer Dokumente auf einmal.
- Der landesspezifische Wortlaut der Zustimmungswarnung steht im allgemeinen Rechnungsmodul und gehört ins
  Länder-Modul.
- STARTTLS und TLS über die eigene Verbindung wurden nur gegen einen lokalen Server von Hand versucht, nicht gegen
  einen echten Mailserver.

## Siehe auch

- [Rechnungen](rechnungen.md), [Angebote](angebote.md), [Kontakte](kontakte.md), [Einstellungen](einstellungen.md),
  [Agenten](agenten.md)
- Hintergrund: [Spike-Notizen 0029](../spikes/0029-logo-mail-notes.md),
  [ADR-0019](../adr/0019-reopening-issued-invoices.md)
