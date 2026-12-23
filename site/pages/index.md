---
layout: home
title: Buchhaltung für Selbständige
titleTemplate: MARIE · Open-Source-Buchhaltung für Selbständige
---

<div class="m-home">

<section class="m-hero">

<p class="m-kicker"><b>M</b>oney · <b>A</b>ccounting · <b>R</b>eceipts · <b>I</b>nvoices · <b>E</b>stimates</p>

# Vom Angebot bis zum Finanzamt, in einem Zug.

<p class="m-lead">MARIE ist eine freie Buchhaltung für Selbständige und Einzelunternehmen, die keine doppelte Buchführung brauchen. Sie läuft auf Ihrem eigenen Rechner oder Server, und Ihre Daten bleiben dort.</p>

<div class="m-actions">

[Rundgang in Bildern](/rundgang){.m-button .m-button-primary}
[Ausprobieren](/ausprobieren){.m-button}
[Handbuch](/handbuch/){.m-button}

</div>

<p class="m-status"><strong>Stand: Alpha, nicht für die echte Buchhaltung bereit.</strong> Der größte Teil der ersten Phase (Österreich) ist gebaut und mit Testdaten geprüft. Nichts hier wurde von einer Steuerberaterin oder einem Steuerberater geprüft. MARIE ist keine Steuerberatung.</p>

<Shot name="uebersicht" alt="Die Übersicht von MARIE: was noch einzurichten ist, was zu tun ist und der Stand der Umsatzsteuer" />

</section>

<section>

## Ein Weg, fünf Stationen

<p class="m-intro">Eine Arbeit geht durch MARIE wie durch Ihr Geschäft: Sie bieten an, verrechnen, sammeln Belege, buchen und sehen am Ende, was übrig bleibt. Von hinten gelesen ergeben die Anfangsbuchstaben den Namen. Und weil MARIE aus Österreich kommt, passt er doppelt: Umgangssprachlich heißt das Geld hier „die Marie“.</p>

<Flow />

</section>

<section class="m-split">
<div>

## Rechnungen, die stimmen

Sie schreiben den Entwurf und sehen daneben das fertige Dokument. Vor dem Ausstellen prüft MARIE die Pflichtangaben, danach ist die Rechnung festgeschrieben.

- lückenlose Nummern, Storno statt Löschen
- PDF mit eingebetteter E-Rechnung (EN 16931)
- Anzahlungs- und Schlussrechnungen, Rabatte, eigene Layouts

[Mehr über Rechnungen](/handbuch/rechnungen){.m-more}

</div>
<Shot name="rechnung-bearbeiten" alt="Der Rechnungsentwurf mit Positionen links und der Vorschau des Dokuments rechts" />
</section>

<section class="m-split m-flip">
<div>

## Belege mit dem Dokument daneben

Sie laden PDFs, Scans und Fotos hoch. MARIE liest, was auf dem Beleg steht, und schlägt die Angaben vor. Sie prüfen mit dem Dokument daneben und sehen die Buchung, bevor sie entsteht.

- E-Rechnungen werden aus der Datei gelesen
- die Erkennung läuft auf Ihrem Server, auf Wunsch mit einem lokalen Modell oder, nach Ihrer Zustimmung, mit einem externen Dienst
- jeder gelesene Wert ist ein Vorschlag und so gekennzeichnet

[Mehr über Belege](/handbuch/belege){.m-more}

</div>
<Shot name="beleg-pruefen" alt="Ein Beleg in der Prüfung: links das Dokument, rechts die gelesenen Angaben" />
</section>

<section class="m-split">
<div>

## Die Bank sagt, was bezahlt ist

Sie lesen Kontoauszüge ein oder holen die Bewegungen von der Bank. MARIE schlägt vor, welche Rechnung oder welcher Beleg zu einer Bewegung gehört, und sagt, warum.

- camt.053 und CSV, auf Wunsch der Abruf über YAXI
- eine Zahlung für mehrere Dokumente in einer Buchung
- MARIE bucht nichts von selbst, außer Sie schalten es für eindeutige Fälle ein

[Mehr über die Bank](/handbuch/bank){.m-more}

</div>
<Shot name="bank-vorschlag" alt="Eine Bankbewegung mit dem Vorschlag, sie zwei Belegen zuzuordnen, und der Begründung dazu" />
</section>

<section class="m-split m-flip">
<div>

## Umsatzsteuer und Jahresabschluss

Die Voranmeldung (U 30) entsteht aus den Buchungen eines Zeitraums. Jede Kennzahl führt zurück zu den Buchungen, aus denen sie besteht. Am Jahresende steht der Bericht zur E 1a.

- Datei für FinanzOnline, gespeicherte Meldungen mit Sperre
- Zusammenfassende Meldung, Anlageverzeichnis, Privatanteile
- gesetzliche Grenzen im Blick

[Mehr über die Umsatzsteuer](/handbuch/umsatzsteuer){.m-more}

</div>
<Shot name="umsatzsteuer-zeitraum" alt="Ein vorbereiteter Meldezeitraum: die Kennzahlen der U 30 und die Schätzung der Zahllast" />
</section>

<section class="m-split">
<div>

## KI-Agenten arbeiten mit, Sie entscheiden

Ein Agent wie Claude bedient MARIE über dieselben Befehle wie die Oberfläche. Er darf nur, was Sie ihm erlauben. Was die Bücher verändert, wartet auf Ihre Freigabe, mit einer Vorschau dessen, was geschehen würde.

- Rechte je Agent, jederzeit widerrufbar
- jede Handlung steht im Protokoll
- MARIE arbeitet auch ganz ohne KI

[Mehr über Agenten](/hintergrund/ki-agenten){.m-more}

</div>
<Shot name="freigabe" alt="Eine offene Freigabe: das Vorhaben eines Agenten mit der Buchung, die entstehen würde" />
</section>

<section>

## Worauf MARIE gebaut ist

<div class="m-cards">
<div class="m-card">

### Ihre Daten bleiben bei Ihnen

MARIE läuft auf dem eigenen Rechner oder Server. Die Oberfläche lädt nichts von fremden Servern: keine Schriften, keine Statistik, keine Werbung.

</div>
<div class="m-card">

### Nichts wird überschrieben

Ausgestellte Rechnungen und gebuchte Buchungen ändern sich nicht mehr. Eine Korrektur ist ein neuer Eintrag, und ein Protokoll hält fest, wer was getan hat.

</div>
<div class="m-card">

### Jede Regel hat eine Quelle

Steuersätze, Formulare und Fristen stehen in einem Ländermodul, jede Regel mit dem Paragrafen, aus dem sie kommt, und dem Tag, an dem er gelesen wurde.

</div>
<div class="m-card">

### Freie Software

Der Quellcode ist offen und steht unter der EUPL-1.2. Sie können nachsehen, wie MARIE rechnet, und MARIE verändern.

</div>
<div class="m-card">

### Mit der Steuerberatung

Ihre Kanzlei bekommt einen eigenen Zugang, Sie stellen Rückfragen direkt am Beleg, und ein Übergabepaket enthält die Bücher eines Jahres als Dateien.

</div>
<div class="m-card">

### Umstieg von sevdesk

Der Import übernimmt abgeschlossene Jahre wie gebucht und offene Jahre als gewöhnliche Jahre. Ein Probelauf zeigt vorher, was kommen würde.

</div>
</div>

[Die Grundsätze im Einzelnen](/hintergrund/grundsaetze){.m-more}

</section>

<section>

## Für wen MARIE gedacht ist

<p class="m-intro">Für Einzelunternehmen und Freiberufler in Österreich mit Einnahmen-Ausgaben-Rechnung, mit Umsatzsteuer nach vereinnahmten Entgelten oder als Kleinunternehmer. Deutschland und die Schweiz folgen, danach der Rest Europas. Nicht gedacht ist MARIE für Unternehmen mit doppelter Buchführung, Lohnverrechnung oder Lager.</p>

<p class="m-intro">Was heute noch fehlt: die Prüfung durch eine Steuerberatung, Erfahrung mit echten Büchern über ein ganzes Jahr und die Übermittlung an FinanzOnline per Webservice. Jede Handbuchseite nennt unter „Grenzen“, was in ihrem Bereich bekannt nicht geht.</p>

</section>

<section class="m-invite">

## Machen Sie mit

<p class="m-intro">MARIE ist eine Alpha-Version und wird durch Rückmeldungen besser. Sie müssen nicht programmieren können, um zu helfen.</p>

<div class="m-cards">
<div class="m-card">

### Testen

Installieren Sie MARIE mit Testdaten oder neben Ihrer bisherigen Buchhaltung und gehen Sie Ihren Alltag durch: ein Angebot, eine Rechnung, ein paar Belege, ein Kontoauszug.

<div class="m-actions">

[Ausprobieren](/ausprobieren){.m-button .m-button-primary}

</div>
</div>
<div class="m-card">

### Rückmelden

Sagen Sie, was unklar ist, was fehlt, was falsch rechnet oder anders aussieht als erwartet. Auch ein Satz, den Sie nicht verstanden haben, ist eine gute Rückmeldung.

<div class="m-actions">

[Rückmeldung geben](/mitmachen#rückmeldung-geben){.m-button}

</div>
</div>
<div class="m-card">

### Mitentwickeln

Der Code ist TypeScript, die Entscheidungen sind dokumentiert, und ein Befehl prüft das ganze Repository. Ein zweites Ländermodul wäre ein großer Schritt.

<div class="m-actions">

[Für Entwickler](/entwicklung){.m-button}

</div>
</div>
</div>

</section>

</div>
