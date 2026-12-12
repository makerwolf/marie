/** The page "Jahresabschluss" (ADR-0051, slice 1: the report E 1a): German (Austria), formal "Sie". */
export const yearEndDe = {
  'nav.yearEnd': 'Jahresabschluss',
  'yearEnd.title': 'Einnahmen-Ausgaben-Rechnung E 1a {year}',
  'yearEnd.title.noForm': 'Einnahmen und Ausgaben {year}',
  'yearEnd.lead': 'Die Zahlen für die Erklärung, so wie Sie sie in FinanzOnline eintippen. Es zählt der Tag der Zahlung.',
  'yearEnd.tabs.label': 'Bereiche des Jahresabschlusses',
  'yearEnd.tabs.report': 'Bericht E 1a',
  'yearEnd.year': 'Jahr',
  'yearEnd.year.prev': 'Vorheriges Jahr',
  'yearEnd.year.next': 'Nächstes Jahr',
  'yearEnd.loading': 'Der Bericht wird erstellt …',
  'yearEnd.empty': 'Für {year} gibt es keine Buchungen auf Einnahmen- oder Ausgabenkonten.',

  'yearEnd.export.label': 'Bericht {year} herunterladen',
  'yearEnd.export.pdf': 'PDF',
  'yearEnd.export.csv': 'CSV',
  'yearEnd.export.note': 'Die Datei dient zum Abtippen. MARIE übermittelt nichts an das Finanzamt.',

  'yearEnd.note.figures_for_typing': 'Diese Zahlen sind zum Eintippen in FinanzOnline da. MARIE übermittelt nichts an das Finanzamt.',
  'yearEnd.note.form_assumed':
    'Das Formular E 1a {version} ist noch nicht veröffentlicht. MARIE nimmt die Kennzahlen von {assumedFrom} an. Vergleichen Sie die Kennzahlen mit dem Formular, sobald es erscheint.',
  'yearEnd.note.no_form_for_year': 'Für {year} kennt MARIE kein Formular E 1a. Alle Konten stehen deshalb unter „In keiner Kennzahl“, die Beträge zeigen nur den Gewinn.',
  'yearEnd.note.previous_year_without_form': 'Für das Vorjahr kennt MARIE kein Formular E 1a. Die Spalte „Vorjahr“ kann deshalb unvollständig sein.',
  'yearEnd.note.planned_depreciation':
    'Die geplante Abschreibung von {amount} ({count, plural, one {# Anlage} other {# Anlagen}}) ist noch nicht gebucht und steckt nicht in diesen Zahlen. Buchen Sie sie im Anlageverzeichnis.',
  'yearEnd.note.planned_depreciation.link': 'Anlageverzeichnis {year} öffnen',
  'yearEnd.note.gross_method':
    'Sie rechnen mit Umsatzsteuer in den Einnahmen und Ausgaben (Bruttomethode). Die Beträge stehen deshalb ohne Umsatzsteuer; die Umsatzsteuer erscheint in eigenen Kennzahlen.',
  'yearEnd.note.non_deductible_input_tax_in_line':
    'Vorsteuer, die Sie nicht abziehen dürfen, bleibt in der Kennzahl der Ausgabe, zu der sie gehört.',
  'yearEnd.note.non_deductible_without_correction_line':
    'Für einen nur teilweise abzugsfähigen Aufwand hat dieses Formular keine Korrekturzeile. Der nicht abzugsfähige Teil ist nicht herausgerechnet.',
  'yearEnd.note.unassigned_accounts':
    'Manche Konten stehen in keiner Kennzahl. Sie zählen im Gewinn mit; ordnen Sie sie unten einer Kategorie zu, damit sie in der richtigen Kennzahl stehen.',

  'yearEnd.col.line': 'Kennzahl',
  'yearEnd.col.label': 'Bezeichnung',
  'yearEnd.col.amount': 'Betrag',
  'yearEnd.col.previous': 'Vorjahr',
  'yearEnd.col.difference': 'Unterschied',
  'yearEnd.table.caption': '{section} {year}',
  'yearEnd.section.income': 'Einnahmen',
  'yearEnd.section.expense': 'Ausgaben',
  'yearEnd.section.result': 'Ergebnis',
  'yearEnd.section.correction': 'Korrekturen',
  'yearEnd.section.afterCorrections': 'Ergebnis nach Korrekturen',
  'yearEnd.total.income': 'Summe Einnahmen',
  'yearEnd.total.expenses': 'Summe Ausgaben',
  'yearEnd.total.result': 'Ergebnis (Einnahmen minus Ausgaben)',
  'yearEnd.total.corrections': 'Summe Korrekturen',
  'yearEnd.total.afterCorrections': 'Ergebnis nach Korrekturen',
  'yearEnd.line.mandatory': 'Pflichtfeld: 0, wenn nichts anfällt.',

  'yearEnd.part.category': 'Konto',
  'yearEnd.part.non_deductible_share': 'nicht abzugsfähiger Anteil',
  'yearEnd.part.vat_received': 'vereinnahmte Umsatzsteuer',
  'yearEnd.part.vat_paid': 'bezahlte Vorsteuer',
  'yearEnd.part.tax_office_payment': 'Zahlung an das Finanzamt',
  'yearEnd.part.tax_office_credit': 'Gutschrift vom Finanzamt',
  'yearEnd.account.countsAs': 'Zählt als {category}',
  'yearEnd.account.takeBack': 'Zuordnung zurücknehmen',
  'yearEnd.account.takeBackFor': 'Zuordnung zurücknehmen: {name}',

  'yearEnd.lines.caption': 'Buchungszeilen von {name}',
  'yearEnd.lines.loading': 'Die Buchungen werden geladen …',
  'yearEnd.lines.empty': 'Keine Buchungszeilen.',
  'yearEnd.lines.more': 'Weitere laden',
  'yearEnd.lines.count': '{shown} von {count} Buchungszeilen',
  'yearEnd.lines.shareNote': 'Gezeigt werden die ganzen Zeilen des Kontos. Der nicht abzugsfähige Anteil ist nur ein Teil davon.',
  'yearEnd.lines.receipt': 'Beleg öffnen',
  'yearEnd.lines.invoice': 'Rechnung öffnen',
  'yearEnd.lines.entry': 'Buchung öffnen',

  'yearEnd.unassigned.title': 'In keiner Kennzahl',
  'yearEnd.unassigned.lead':
    'Diese Konten haben Beträge, aber keine Kennzahl, weil sie nicht aus der Kategorienliste stammen (selbst angelegt oder aus einem abgeschlossenen Jahr übernommen). Ihre Beträge zählen im Gewinn, stehen aber in keiner Zeile oben.',
  'yearEnd.unassigned.caption': 'Konten ohne Kennzahl {year}',
  'yearEnd.unassigned.kind.income': 'Einnahme',
  'yearEnd.unassigned.kind.expense': 'Ausgabe',
  'yearEnd.unassigned.imported': 'übernommen',
  'yearEnd.unassigned.archived': 'archiviert',
  'yearEnd.unassigned.countsAs': 'Zählt als',
  'yearEnd.unassigned.choose': 'Bitte wählen',
  'yearEnd.unassigned.usual': 'übliche Wahl',
  'yearEnd.unassigned.assign': 'Zuordnen',
  'yearEnd.unassigned.assignFor': 'Zuordnen: {name}',

  'yearEnd.notKept.title': 'Nicht in MARIE geführt ({count})',
  'yearEnd.notKept.lead': 'Für diese Kennzahlen hat MARIE keine Zahlen. Wenn sie für Sie zutreffen, tragen Sie sie selbst im Formular ein.',

  'yearEnd.allowance.title': 'Vorschlag: Grundfreibetrag',
  'yearEnd.allowance.amount': 'Kennzahl {line}: {amount}',
  'yearEnd.allowance.note':
    'Der Grundfreibetrag steht Ihnen einmal pro Person und Jahr zu. MARIE kennt nur diesen einen Betrieb und kann nicht wissen, ob Sie ihn schon anderswo in Anspruch nehmen. Der Betrag ist ein Vorschlag und nicht im Ergebnis enthalten.',
  'yearEnd.allowance.none': 'Bei einem Gewinn von 0 oder weniger schlägt MARIE keinen Grundfreibetrag vor.',
} as const;
