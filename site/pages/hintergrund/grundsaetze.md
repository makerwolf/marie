# Grundsätze

Nach diesen Grundsätzen wird MARIE gebaut. Sie stammen aus der [Vision](/en/development/vision) des Projekts
(englisch); hier steht, was sie für Sie bedeuten.

## Ihre Daten gehören Ihnen

MARIE läuft auf Ihrem eigenen Rechner oder Server. Die Oberfläche lädt nichts von fremden Servern, keine
Schriften, keine Statistik. Wo MARIE nach außen geht, haben Sie es eingerichtet: der Versand Ihrer Rechnungen
über Ihr Postfach, der Abruf Ihrer Bank, ein Modell für die Belegerkennung, das Sie selbst wählen. Die
Erkennung von Belegen arbeitet auch ganz ohne Modell, auf Ihrem Server.

Ihre Bücher bekommen Sie jederzeit heraus: das [Übergabepaket](/handbuch/uebergabepaket) enthält Listen und
Dokumente als Dateien, die kein Programm brauchen. Die [Sicherung](/handbuch/sicherung) wird mit einem
Sicherungsschlüssel verschlüsselt, den Sie selbst verwahren.

## Was festgeschrieben ist, bleibt

Eine ausgestellte Rechnung und eine gebuchte Buchung ändern sich nicht mehr. Wer etwas korrigiert, storniert und
bucht neu; beides bleibt sichtbar. Das ist keine Einstellung, die man abschalten kann, sondern die Art, wie MARIE
gebaut ist. Ein Protokoll hält jede Handlung fest, und ein Zugriffsprotokoll, wer welches Dokument angesehen hat.

## Das Land ist ein Modul

Der Kern von MARIE kennt kein Steuerrecht. Steuersätze, Formulare, Pflichtangaben einer Rechnung, Fristen und
Formate kommen aus einem Ländermodul, heute dem für Österreich. Jede Regel darin hat eine Quelle, den Tag, an dem
sie gelesen wurde, und einen Zeitraum, in dem sie gilt. Regeln aus dem Gedächtnis, aus Blogs oder aus anderer
Software kommen nicht hinein.

## Keine Steuerberatung

MARIE bereitet vor und erklärt. Es berät nicht, und es sagt das dort, wo es darauf ankommt. Zahlen, die MARIE
schätzt, heißen Schätzung. Hinweise auf gesetzliche Grenzen sind eine Hilfe, keine Feststellung. Nichts in MARIE
wurde bisher von einer Steuerberaterin oder einem Steuerberater geprüft; die offenen Fragen an die Steuerberatung
sind [im Repository](https://github.com/makerwolf/marie/blob/main/docs/TAX_ADVISOR_QUESTIONS.md) aufgeschrieben.

## Wenige, saubere Begriffe

Ein Dokumentmodell für Angebote und Rechnungen, ein Buchungsmodell für alles, was gebucht wird, ein Weg für alle
eingehenden Dokumente. Ein Sonderfall braucht einen starken Grund. Lieber wenige Funktionen, die sich fertig
anfühlen, als eine lange Liste.

## Schnell, und mit der Tastatur

Jede häufige Handlung ist ohne Maus erreichbar. Die Befehlspalette ist ein vollwertiger Einstieg, jede Seite hat
ein Kürzel. Die Oberfläche ist MARIEs eigene; sie ist keinem anderen Produkt nachgebaut.

## Agenten sind Benutzer

Die Oberfläche und der Zugang für KI-Agenten rufen dieselben Befehle auf. Was ein Mensch kann, kann ein Agent mit
der passenden Erlaubnis auch, und alles, was er tut, wird protokolliert, wartet wo nötig auf eine Freigabe und
lässt sich zurücknehmen. Mehr dazu unter [MARIE und KI-Agenten](/hintergrund/ki-agenten).

## Gemessen, nicht behauptet

Wie gut die Belegerkennung ist, soll eine Zahl aus einer Messung sagen und kein Werbesatz. Dasselbe gilt für
diese Website: Sie nennt, was gebaut ist, und verschweigt nicht, was fehlt.

## Die Entscheidungen dahinter

Warum etwas so gebaut ist, steht in den [Architekturentscheidungen](/en/development/adr/) (englisch), eine Datei
je Entscheidung. Eine geänderte Entscheidung bekommt eine neue Datei; die alte bleibt stehen.
