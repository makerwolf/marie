# Wie MARIE entsteht

MARIE ist ein offenes Projekt in einem frühen Stand. Diese Seite sagt, wie daran gearbeitet wird und was Sie
daraus für Ihr Vertrauen ableiten können und was nicht.

## Offen, von Anfang an

Der Quellcode liegt auf [GitHub](https://github.com/makerwolf/marie) und steht unter der
[EUPL-1.2](https://github.com/makerwolf/marie/blob/main/LICENSE), der freien Lizenz der Europäischen Union. Offen
sind auch die Entscheidungen, die offenen Fragen und die bekannten Grenzen. Wer wissen will, wie MARIE eine
Voranmeldung rechnet, kann nachsehen.

## Mit KI-Agenten gebaut, von einem Menschen entschieden

MARIE wird zu einem großen Teil mit KI-Agenten geschrieben. Der Initiator des Projekts entscheidet, was gebaut
wird und wie; die Agenten recherchieren, programmieren und prüfen. Das steht hier, weil Sie es wissen sollten,
bevor Sie einer Buchhaltung vertrauen. Die Arbeitsregeln für die Agenten liegen
[im Repository](https://github.com/makerwolf/marie/blob/main/CLAUDE.md).

Was diese Arbeitsweise absichert:

- **Jede Entscheidung ist aufgeschrieben**, eine Datei je Entscheidung, mit Zusammenhang, Alternativen und Folgen:
  die [Architekturentscheidungen](/en/development/adr/) (englisch).
- **Jede Steuerregel braucht eine Quelle**, den Paragrafen oder die amtliche Seite, und wird an der Quelle
  nachgelesen. Was unsicher ist, wird so gekennzeichnet.
- **Tests auf mehreren Ebenen**: Einzeltests, Tests gegen eine echte Datenbank und Tests, die die Anwendung im
  Browser bedienen wie ein Mensch. Aus diesen Tests stammen die Bilder im [Rundgang](/rundgang).
- **Bekannte Grenzen werden mitgeschrieben.** Zu jedem Ausbauschritt steht, was nicht geht und was nie mit echten
  Daten versucht wurde. Im Handbuch finden Sie das auf jeder Seite unter „Grenzen“.
- **Keine echten Daten im Projekt.** Echte Belege, Bankdaten und Exporte kommen nie ins Repository; ein
  automatischer Schritt prüft das.

## Was das nicht ersetzt

- **Keine Prüfung durch eine Steuerberatung.** Die Regeln sind aus den Quellen gelesen, aber keine Steuerberaterin
  und kein Steuerberater hat sie bisher geprüft.
- **Wenig Erfahrung mit echten Büchern.** MARIE ist mit Testdaten gebaut und geprüft. Ob es ein ganzes Steuerjahr
  trägt, muss sich erst zeigen.
- **Eine Alpha-Version.** Es kann Fehler geben, die Buchungen, Rechnungen oder Steuerzahlen betreffen, und
  Datenformate können sich bis zur ersten stabilen Version ändern.

Darum die Bitte: nur mit Testdaten oder neben der bisherigen Buchhaltung ausprobieren, und Sicherungen anlegen.

## Wohin es geht

Zuerst Österreich, vollständig genug für ein Steuerjahr. Danach Deutschland und die Schweiz als eigene
Ländermodule, dann der Rest Europas. Was gebaut ist, was offen ist und was bewusst weggelassen wird, steht in der
[Roadmap](/en/development/roadmap) (englisch); die Versionen und ihr Inhalt im
[Änderungsprotokoll](https://github.com/makerwolf/marie/blob/main/CHANGELOG.md).

## Sie können mitmachen

Am meisten helfen im Moment Menschen, die MARIE ausprobieren und sagen, was sie erlebt haben. Wie das geht, steht
unter [Mitmachen](/mitmachen).
