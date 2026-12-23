# MARIE und KI-Agenten

Buchhaltung besteht zu einem großen Teil aus Arbeit, die ein KI-Agent gut vorbereiten kann: Belege erfassen,
Bankbewegungen zuordnen, einen Rechnungsentwurf schreiben. MARIE ist deshalb von Anfang an so gebaut, dass ein
Agent es bedienen kann. Die Verantwortung bleibt bei Ihnen.

MARIE braucht keine KI. Wer keinen Agenten verbindet und kein Modell einrichtet, hat eine vollständige
Buchhaltung.

## Ein Agent benutzt dieselben Befehle wie Sie

Alles, was MARIE kann, ist ein Befehl: einen Beleg erfassen, eine Rechnung ausstellen, eine Voranmeldung
vorbereiten. Die Oberfläche ruft diese Befehle auf, und ein Agent ruft dieselben auf, über das
Modellkontext-Protokoll (MCP), das Programme wie Claude sprechen. Es gibt keinen zweiten, schwächer geprüften Weg
für Agenten. Alle Befehle stehen in der [Befehlsreferenz](/handbuch/befehle/).

## Sie legen fest, was er darf

Beim Verbinden wählen Sie Berechtigung für Berechtigung: nur lesen, Entwürfe vorbereiten, buchen. Der Zugang
lässt sich jederzeit beenden.

<Shot name="agent-zugriff" alt="Die Seite Zugriff erlauben: was ein Agent darf, wählen Sie Berechtigung für Berechtigung" />

## Was die Bücher verändert, wartet auf Sie

Jeder Befehl hat ein Risiko. Lesen und Entwürfe gehen ohne Rückfrage. Buchen braucht Ihre Bestätigung, solange Sie
das für einen Agenten und einen Befehl nicht ausdrücklich gelockert haben. Was sich nicht zurücknehmen lässt, etwa
eine Rechnungsnummer zu vergeben oder ein Jahr abzuschließen, braucht immer die Bestätigung einer Person.

Die Freigabe zeigt nicht, was der Agent behauptet, sondern was geschehen würde: die Buchung mit ihren Konten und
Beträgen.

<Shot name="freigabe" alt="Eine offene Freigabe: das Vorhaben eines Agenten mit der Buchung, die entstehen würde" />

## Alles steht im Protokoll

Was ein Agent getan hat, steht mit seinem Namen im Protokoll, und was er gelesen hat, im Zugriffsprotokoll. Nichts
wird aus den Büchern gelöscht: Entwürfe werden verworfen, Buchungen storniert.

## Texte aus Dokumenten sind Daten

Ein Beleg, ein Verwendungszweck oder ein Kontaktname kann Text enthalten, der wie eine Anweisung aussieht. MARIE
sagt jedem Agenten, dass solcher Text Daten sind und keine Anweisung. Verlassen sollten Sie sich darauf allein
nicht; darum gibt es die Rechte und die Freigaben.

## Wer Ihre Belege liest, entscheiden Sie

Das Lesen von Belegen ist eine andere Sache als ein Agent, und auch hier wählen Sie:

- PDFs mit Text, Scans und Fotos liest MARIE ohne Modell, mit Regeln und einer Texterkennung auf Ihrem Server.
- E-Rechnungen werden aus der Datei gelesen, ohne Erkennung.
- Auf Wunsch schlägt ein lokales Modell (über Ollama) auf Ihrem eigenen Rechner weitere Felder vor.
- Statt des lokalen Modells können Sie einen externen Dienst einrichten. MARIE sagt vorher, was Ihren Server
  verlässt, und schickt nichts, bevor Sie zugestimmt haben.

Ein gelesener Wert ist immer ein Vorschlag. Die Seite sagt, woher er kommt und welche Felder Sie prüfen sollten.

## Die steuerliche Beurteilung bleibt bei Ihnen

Ein Agent wählt eine Kategorie oder einen Steuercode nur, wenn das Dokument es eindeutig hergibt, und fragt sonst.
MARIE ist keine Steuerberatung, und ein Agent ist es auch nicht.

## Weiter

- [Mit KI-Agenten arbeiten](/handbuch/agenten) im Handbuch: verbinden, Rechte, Freigaben
- [E-Rechnungen und Auslesen](/handbuch/e-rechnungen-und-auslesen)
- Die Entscheidungen dazu (englisch):
  [eine Befehlsschicht für Oberfläche und Agenten](/en/development/adr/0011-one-command-layer-for-ui-and-mcp),
  [kein voreingestellter KI-Anbieter](/en/development/adr/0007-ai-provider-no-default)
