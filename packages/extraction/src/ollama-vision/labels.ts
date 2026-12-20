/**
 * Field labels as printed on German and English receipts and invoices, for the
 * role check (roles.ts). Data only; extend per language by adding entries.
 *
 * Matching (roles.ts): case-insensitive; every character that is not a letter or
 * digit counts as a space (so "Rechnungs-Nr.:" matches "rechnungs nr"); umlauts and
 * ß are folded to a, o, u, s (so "Fällig" is "fallig"; the transliterations "Faellig"
 * must be listed too); the longest label wins where labels overlap ("Leistungsdatum"
 * is not read as "Datum"); a label must stand between non-letters ("Bestelldatum"
 * does not contain the label "Datum").
 *
 * Besides the labels of the extracted fields there are labels that mark *other*
 * roles (`decoy`): a value standing next to one of them is not the extracted
 * field (customer number is not the document number, the recipient's VAT ID is not
 * the issuer's, a payment method is not a payment reference).
 */

export type LabelId =
  | 'issueDate'
  | 'serviceDate'
  | 'dueDate'
  | 'documentNumber'
  | 'net'
  | 'tax'
  | 'gross'
  | 'paymentReference'
  | 'iban'
  | 'vatId'
  // roles that are not extracted fields
  | 'recipient'
  | 'otherNumber'
  | 'otherDate'
  | 'paymentMethod';

export const LABELS: Readonly<Record<LabelId, readonly string[]>> = {
  issueDate: [
    'Rechnungsdatum', 'Datum', 'Belegdatum', 'Bondatum', 'Ausstellungsdatum', 'Ausstelldatum', 'Ausgestellt am',
    'Gutschriftsdatum', 'Gutschriftdatum', 'Datum der Rechnung', 'Rechnung vom', 'Gutschrift vom', 'Beleg vom',
    'Invoice date', 'Date', 'Date of issue', 'Issue date', 'Issued', 'Credit note date', 'Receipt date', 'Document date',
  ],
  serviceDate: [
    'Leistungsdatum', 'Leistungszeitraum', 'Leistungs Lieferdatum', 'Lieferdatum', 'Liefertermin', 'Abrechnungszeitraum',
    'Zeitraum', 'Leistungsmonat', 'Lieferung am', 'Leistung am', 'Servicedatum',
    'Service date', 'Service period', 'Delivery date', 'Date of service', 'Date of delivery', 'Billing period', 'Period',
  ],
  dueDate: [
    'Fälligkeitsdatum', 'Faelligkeitsdatum', 'Fälligkeit', 'Faelligkeit', 'Fällig am', 'Faellig am', 'Fällig bis', 'Faellig bis',
    'Fällig', 'Faellig', 'Zahlbar bis', 'Zahlbar bis zum', 'Zahlungsziel', 'Zahlungsfrist', 'Zahlungstermin',
    'Due date', 'Due', 'Payable by', 'Payment due', 'Pay by', 'Payment due date',
  ],
  documentNumber: [
    'Rechnungsnummer', 'Rechnungs Nr', 'Rechnung Nr', 'Rechnungsnr', 'Re Nr', 'Belegnummer', 'Beleg Nr', 'Belegnr',
    'Gutschriftnummer', 'Gutschriftsnummer', 'Gutschrift Nr', 'Bonnummer', 'Bon Nr', 'Kassabon Nr', 'Kassenbon Nr', 'Dokumentnummer', 'Dokument Nr',
    'Nummer', 'Nr',
    'Invoice number', 'Invoice no', 'Credit note number', 'Credit note no', 'Receipt number', 'Receipt no', 'Document number', 'Document no',
    'Number', 'No',
  ],
  net: [
    'Nettobetrag', 'Netto', 'Nettosumme', 'Zwischensumme', 'Summe netto', 'Betrag netto', 'Summe exkl', 'Gesamt netto', 'Netto gesamt',
    'Net amount', 'Net', 'Subtotal', 'Total net', 'Net total', 'Total excl',
  ],
  tax: [
    'Umsatzsteuer', 'USt', 'MwSt', 'Mehrwertsteuer', 'Steuer', 'Steuerbetrag', 'Mehrwertsteuerbetrag',
    'VAT', 'Tax', 'Sales tax', 'VAT amount', 'Tax amount',
  ],
  gross: [
    'Gesamtbetrag', 'Gesamt', 'Brutto', 'Bruttobetrag', 'Bruttosumme', 'Summe', 'Rechnungsbetrag', 'Endbetrag', 'Zu zahlen', 'Zahlbetrag',
    'Betrag', 'Gesamtsumme', 'Bar', 'Barzahlung', 'Kartenzahlung', 'Gutschriftbetrag', 'Gutschriftsbetrag',
    'Total', 'Amount due', 'Gross', 'Grand total', 'Total due', 'Total amount', 'Amount', 'Balance due',
    'Gesamtpreis', 'Rechnungssumme', 'Endsumme', 'Zu bezahlen', 'Invoice total', 'Order total', 'Amount paid', 'Total paid',
  ],
  paymentReference: [
    'Zahlungsreferenz', 'Verwendungszweck', 'Zahlungszweck', 'Referenz', 'Referenznummer', 'Zahlungs Referenz',
    'Payment reference', 'Reference', 'Ref', 'Payment ref', 'Reference number',
  ],
  iban: ['IBAN', 'Bankverbindung', 'Konto', 'Kontonummer', 'Bank account', 'Account number', 'Account', 'Bank details'],
  vatId: [
    'UID', 'UID Nr', 'UID Nummer', 'UST IdNr', 'UST Id', 'Umsatzsteuer ID', 'Umsatzsteuer Identifikationsnummer', 'USt Identifikationsnummer', 'MwSt Nr',
    'VAT ID', 'VAT No', 'VAT number', 'VAT reg no', 'VAT registration number', 'VAT Id No', 'Tax ID',
  ],
  recipient: [
    'Rechnungsempfänger', 'Rechnungsempfaenger', 'Empfänger', 'Empfaenger', 'Rechnung an', 'Gutschrift an', 'Kunde', 'Kundenanschrift', 'Lieferanschrift',
    'Ihre UID', 'Kunden UID', 'Ihre UST IdNr', 'Ihre Umsatzsteuer ID',
    'Bill to', 'Billed to', 'Invoice to', 'Ship to', 'Customer', 'Sold to', 'Your VAT ID', 'Customer VAT ID', 'Recipient',
  ],
  otherNumber: [
    'Kundennummer', 'Kunden Nr', 'Kundennr', 'Kunde Nr', 'Bestellnummer', 'Bestell Nr', 'Bestellnr', 'Auftragsnummer', 'Auftrag Nr', 'Lieferscheinnummer',
    'Lieferschein Nr', 'Vertragsnummer', 'Vertrag Nr', 'Steuernummer', 'Kassennummer', 'Kasse Nr', 'Tischnummer', 'Tisch Nr', 'Bestellung',
    'Seite', 'Telefon', 'Tel', 'Fax',
    'Order number', 'Order no', 'PO number', 'PO no', 'Customer number', 'Customer no', 'Customer id', 'Contract number', 'Contract no', 'Page', 'Phone', 'Tax number',
  ],
  otherDate: ['Bestelldatum', 'Auftragsdatum', 'Lieferscheindatum', 'Vertragsdatum', 'Geburtsdatum', 'Order date', 'Contract date', 'Printed', 'Gedruckt am'],
  paymentMethod: [
    'Zahlungsart', 'Zahlungsweise', 'Zahlungsmethode', 'Zahlungsmittel', 'Zahlungsbedingungen', 'Zahlungsbedingung', 'Zahlung', 'Bezahlt mit', 'Bezahlt',
    'Payment method', 'Payment terms', 'Payment', 'Paid by', 'Paid with',
  ],
};

/** One character in, one character out, so positions in the folded text are positions in the original. */
export function fold(text: string): string {
  let out = '';
  for (let i = 0; i < text.length; i++) {
    const c = (text[i] as string).toLowerCase();
    if (c === 'ä') out += 'a';
    else if (c === 'ö') out += 'o';
    else if (c === 'ü') out += 'u';
    else if (c === 'ß') out += 's';
    else out += /[\p{L}\p{N}]/u.test(c) && c.length === 1 ? c : ' ';
  }
  return out;
}

export interface LabelMatch {
  readonly id: LabelId;
  readonly start: number;
  readonly end: number;
}

interface CompiledLabel {
  readonly id: LabelId;
  readonly pattern: RegExp;
}

const BARE_NUMBER_WORDS = new Set(['nummer', 'nr', 'number', 'no']);

/**
 * A label of an identifier may be followed by a number word, glued or apart ("Zahlungsreferenz" is also "Zahlungsreferenznummer",
 * "Zahlungsreferenz-Nr.", "Reference no."), so the compounds need no entries of their own. Not for the other roles: "Kundennummer" is listed on purpose.
 */
const NUMBER_SUFFIX_IDS: ReadonlySet<LabelId> = new Set<LabelId>(['documentNumber', 'paymentReference']);
const NUMBER_SUFFIX = '(?:\\s*(?:nummer|nr|number|no))?';
const MIN_SUFFIX_BASE_CHARS = 3;

function compile(labels: Readonly<Record<LabelId, readonly string[]>>): CompiledLabel[] {
  const out: CompiledLabel[] = [];
  for (const [id, list] of Object.entries(labels) as [LabelId, readonly string[]][]) {
    for (const label of list) {
      const words = fold(label).split(/\s+/).filter((w) => w !== '');
      if (words.length === 0) continue;
      const last = words[words.length - 1] as string;
      const suffix = NUMBER_SUFFIX_IDS.has(id) && !BARE_NUMBER_WORDS.has(last) && last.length >= MIN_SUFFIX_BASE_CHARS ? NUMBER_SUFFIX : '';
      out.push({ id, pattern: new RegExp(`(?<![a-z0-9])${words.join('\\s+')}${suffix}(?![a-z0-9])`, 'g') });
    }
  }
  return out;
}

const COMPILED = compile(LABELS);

/**
 * All labels in a line, longest first where they overlap; the result is sorted by
 * position and has no overlaps.
 */
/** Words that make a bare "Nr" the number of the document itself ("Beleg-Nr", "Receipt No"); any other word before it names another thing. */
const DOCUMENT_WORDS = new Set([
  'rechnung', 'rechnungs', 're', 'rg', 'beleg', 'bon', 'kassabon', 'kassenbon', 'kassa', 'kassen', 'dokument', 'gutschrift', 'gutschrifts',
  'quittung', 'ticket', 'abrechnung', 'faktura', 'invoice', 'receipt', 'document', 'note', 'bill', 'voucher',
]);

/**
 * A bare number label ("Nummer", "Nr", "Number", "No") that follows a word of its own, joined by a hyphen, a dot or one space
 * ("Karten-Nummer", "Trans.-Nr.", "Card No"), names the number of that thing, not of the document: card, terminal, customer,
 * transaction ... unless the word is one that names a document. A bare label at the start of a line or after a column gap is untouched.
 */
function isForeignBareNumber(text: string, folded: string, m: LabelMatch): boolean {
  if (!BARE_NUMBER_WORDS.has(folded.slice(m.start, m.end))) return false;
  const before = /(\p{L}+)(?:\.?[-–]\s?|\.?\s)$/u.exec(text.slice(0, m.start));
  const word = before?.[1];
  return word !== undefined && !DOCUMENT_WORDS.has(fold(word));
}

export function findLabels(text: string, compiled: readonly CompiledLabel[] = COMPILED): LabelMatch[] {
  const folded = fold(text);
  const all: LabelMatch[] = [];
  for (const { id, pattern } of compiled) {
    pattern.lastIndex = 0;
    for (const m of folded.matchAll(pattern)) all.push({ id, start: m.index, end: m.index + m[0].length });
  }
  for (const m of all) if (m.id === 'documentNumber' && isForeignBareNumber(text, folded, m)) all[all.indexOf(m)] = { ...m, id: 'otherNumber' };
  all.sort((a, b) => b.end - b.start - (a.end - a.start) || a.start - b.start);
  const accepted: LabelMatch[] = [];
  for (const m of all) if (!accepted.some((a) => m.start < a.end && a.start < m.end)) accepted.push(m);
  return accepted.sort((a, b) => a.start - b.start);
}
