/**
 * The single page of the review tool: hand-written HTML, CSS and JavaScript,
 * served inline with a nonce. No build step, no external assets.
 * All interface text is in STRINGS (German) so it can move to i18n later.
 */
import { DOCUMENT_KINDS, FIELD_NAMES, type FieldName } from '../schema.js';
import { EXCLUDE_REASONS } from './store.js';
import { CLIENT_SCRIPT, CLIENT_STYLE } from './client.js';

export const STRINGS = {
  title: 'MARIE – Beleg-Prüfung',
  progress: 'geprüft',
  summaryLink: 'Zusammenfassung',
  reviewLink: 'Zur Prüfung',
  loading: 'Lade …',
  queueDone: 'Die Warteschlange ist abgearbeitet.',
  reviewer: 'Prüfer',
  documentOf: 'Beleg',
  of: 'von',
  tags: 'Merkmale',
  status: { verified: 'bestätigt', excluded: 'ausgeschlossen', open: 'offen' },
  buttons: {
    save: 'Bestätigen und weiter',
    saveHint: 'Enter',
    exclude: 'Ausschließen',
    excludeHint: 'x',
    skip: 'Überspringen',
    skipHint: 's',
    prev: 'Zurück',
    next: 'Weiter',
    zoomIn: 'Vergrößern',
    zoomOut: 'Verkleinern',
    rotate: 'Drehen',
    reset: 'Zurücksetzen',
    fitHeight: 'Höhe einpassen',
    fitWidth: 'Breite einpassen',
    prevPage: 'Vorherige Seite',
    nextPage: 'Nächste Seite',
    openOriginal: 'Original öffnen',
    cancel: 'Abbrechen',
    addRow: 'Zeile hinzufügen',
    removeRow: 'Zeile entfernen',
  },
  shortcuts: 'Enter oder Strg+Enter: bestätigen und weiter · x: ausschließen · s: überspringen · j/k oder Pfeiltasten: blättern (außerhalb von Eingabefeldern, Esc verlässt ein Feld) · Beleg: + / − Zoom, r drehen, [ ] oder Bild↑/Bild↓ Seite (Bild↑/↓ auch in Eingabefeldern) · Beträge: Tab springt Betrag → Satz → Steuer → nächste Zeile; Alt+G brutto/netto der Zeile, Alt+N weiterer Steuersatz, ↑/↓ im Satzfeld wählt häufige Sätze',
  state: { value: 'Wert', null: 'nicht auf dem Beleg', unchecked: 'nicht geprüft' },
  bookedValue: 'Gebuchter Wert (Original)',
  resetField: 'Auf Original zurücksetzen',
  supplierNameHelp: 'Name so, wie er auf dem Beleg gedruckt ist (juristischer Name des Ausstellers), nicht der Name im eigenen Kontaktstamm.',
  optionalGroup: 'Weitere Felder (bisher nicht geprüft, optional)',
  optionalHelp: 'Ausfüllen macht das Feld zu einem geprüften Feld.',
  dateHelp: 'TT.MM.JJJJ oder JJJJ-MM-TT',
  amounts: {
    title: 'Beträge',
    checked: 'Beträge geprüft',
    unchecked: 'nicht geprüft',
    uncheckedNote: 'Netto, Steuer, Brutto und Steueraufschlüsselung bleiben ungeprüft und zählen nicht als Label.',
    amount: 'Betrag',
    amountTitle: 'Betrag, so wie er auf dem Beleg steht (Komma oder Punkt, z. B. 12,50)',
    modeLabel: 'Betrag ist',
    gross: 'Brutto',
    net: 'Netto',
    tax: 'Steuer',
    modeTitle: { gross: 'Der Betrag ist brutto (mit Steuer) – Alt+G wechselt', net: 'Der Betrag ist netto (ohne Steuer) – Alt+G wechselt' },
    rate: 'Satz %',
    rateTitle: 'Steuersatz in Prozent – Pfeil hoch/runter wählt häufige Sätze',
    taxTitle: 'Steuerbetrag in der Zeile',
    linked: 'Satz und Steuer sind verknüpft: Was Sie in eins eintippen, berechnet das andere.',
    chips: 'Häufige Steuersätze',
    addLine: '+ weiterer Steuersatz',
    removeLine: 'Zeile entfernen',
    netTotal: 'Netto gesamt',
    taxRate: 'Steuer',
    taxTotal: 'Steuer gesamt',
    grossTotal: 'Gesamt (Brutto)',
    override: 'Summe auf dem Beleg weicht ab',
    overrideClose: 'Abweichende Summe entfernen',
    printed: 'laut Beleg',
    overrideDiff: 'Abweichung zur Summe der Zeilen',
    help: 'Eine Zeile je Steuersatz: Betrag eintippen, „Brutto“ oder „Netto“ wählen, dann Satz oder Steuer – das jeweils andere wird berechnet. Die Summen sind immer die Summen der Zeilen. Gespeichert wird, welche Werte berechnet waren.',
  },
  derived: {
    badge: 'berechnet',
    rateRounded: 'Satz gerundet',
  },
  linesTable: { description: 'Beschreibung', amount: 'Betrag', rate: 'Satz %', basis: 'netto/brutto' },
  period: { from: 'von', to: 'bis (leer = ein Tag)' },
  note: 'Notiz (optional)',
  excludeTitle: 'Beleg ausschließen – Grund wählen (Taste 1–5)',
  excludeReasons: {
    duplicate: 'Duplikat',
    not_a_receipt: 'Kein Beleg',
    unreadable: 'Nicht lesbar',
    several_documents: 'Mehrere Belege in einer Datei',
    other: 'Anderer Grund',
  },
  saved: 'Gespeichert.',
  saveFailed: 'Speichern fehlgeschlagen.',
  fixErrors: 'Bitte die markierten Felder korrigieren.',
  discard: 'Ungespeicherte Änderungen verwerfen?',
  fileMissing: 'Datei kann nicht angezeigt werden.',
  imageAlt: 'Beleg',
  documentFrame: 'Beleg als PDF',
  pdfFallback: 'Vorschau nicht möglich – das PDF wird mit dem PDF-Viewer des Browsers angezeigt (Zoom und Seitenwechsel dort).',
  pageLoadFailed: 'Seite konnte nicht geladen werden.',
  pageOf: 'Seite',
  viewerTools: 'Belegansicht',
  fields: {
    supplierName: 'Lieferant (Name auf dem Beleg)',
    supplierVatId: 'USt-IdNr. des Lieferanten',
    supplierAddress: 'Anschrift des Lieferanten',
    documentNumber: 'Belegnummer',
    issueDate: 'Belegdatum',
    serviceDate: 'Leistungsdatum / -zeitraum',
    dueDate: 'Fälligkeitsdatum',
    currency: 'Währung',
    net: 'Netto',
    tax: 'Steuer',
    gross: 'Brutto',
    taxBreakdown: 'Steueraufschlüsselung',
    iban: 'IBAN',
    paymentReference: 'Zahlungsreferenz',
    documentKind: 'Belegart',
    lines: 'Positionen',
  } satisfies Record<FieldName, string>,
  kinds: { invoice: 'Rechnung', till_receipt: 'Kassenbon', credit_note: 'Gutschrift', other: 'Sonstiges' },
  errors: {
    required: 'Wert fehlt (oder „nicht auf dem Beleg“ wählen).',
    notNullable: 'Dieses Feld kann nicht „nicht auf dem Beleg“ sein.',
    criticalUnchecked: 'Für „bestätigt“ muss dieses Feld geprüft sein.',
    invalidAmount: 'Kein gültiger Betrag.',
    ambiguousAmount: 'Mehrdeutig – bitte mit Cent-Stellen schreiben (z. B. 1234,00).',
    invalidDate: 'Kein gültiges Datum.',
    invalidRate: 'Kein gültiger Steuersatz.',
    invalidBasis: 'netto oder brutto erwartet.',
    incompleteRow: 'Zeile unvollständig.',
    rateOrTax: 'Satz oder Steuer fehlt.',
    rateUnknown: 'Satz nicht berechenbar – bitte den Satz eintragen.',
    noLine: 'Mindestens eine vollständige Zeile (Betrag und Satz oder Steuer) nötig.',
    schema: 'Wert wird vom Schema abgelehnt.',
  },
  hints: {
    title: 'Plausibilität (nur ein Hinweis, kein Hindernis)',
    ok: 'Rechnerisch stimmig.',
    baseSumNet: 'Summe der Netto-Beträge ≠ Netto',
    taxSumTax: 'Summe der Steuer ≠ Steuer',
    netPlusTaxGross: 'Netto + Steuer ≠ Brutto',
    rateTimesBase: 'Steuer weicht von Satz × Netto um mehr als 1 Cent ab',
    expected: 'erwartet',
    actual: 'gefunden',
    row: 'Zeile',
  },
  summary: {
    title: 'Zusammenfassung',
    overall: 'Gesamt',
    total: 'Belege',
    verified: 'bestätigt',
    excluded: 'ausgeschlossen',
    share: 'Anteil bestätigt',
    byTag: 'Nach Merkmal',
    bySplit: 'Nach Aufteilung (dev / heldout)',
    corrections: 'Korrekturen je Feld (gemessene Fehlerquote der Original-Labels)',
    exclusions: 'Ausschlüsse nach Grund',
    field: 'Feld',
    checked: 'geprüft',
    corrected: 'korrigiert',
    errorRate: 'Fehlerquote',
    filledIn: 'neu ausgefüllt',
    name: 'Name',
  },
} as const;

/** What the page's script needs besides the strings. */
const CLIENT_CONFIG = {
  strings: STRINGS,
  fieldOrder: FIELD_NAMES,
  documentKinds: DOCUMENT_KINDS,
  excludeReasons: EXCLUDE_REASONS,
};

function escapeAttribute(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
}

export function renderPage(parameters: { nonce: string; token: string }): string {
  // A JSON data block is not executed; `<` is escaped so it cannot close the element.
  const config = JSON.stringify(CLIENT_CONFIG).replace(/</g, '\\u003c');
  return `<!doctype html>
<html lang="de">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light dark">
<meta name="referrer" content="no-referrer">
<meta name="marie-token" content="${escapeAttribute(parameters.token)}">
<title>${STRINGS.title}</title>
<style nonce="${parameters.nonce}">${CLIENT_STYLE}</style>
</head>
<body>
<div id="app">${STRINGS.loading}</div>
<script type="application/json" id="config">${config}</script>
<script nonce="${parameters.nonce}">${CLIENT_SCRIPT}</script>
</body>
</html>
`;
}
