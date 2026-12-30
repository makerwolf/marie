/**
 * The booking file for RZL FIBU and RZL EA (ADR-0080): the import "Buchungen (Euro-Version)" with separators.
 *
 * Source: RZL Software GmbH, "RZL FIBU Import Schnittstelle" (Handbuch Datenimport), state November 2026,
 * https://rzlsoftware.at/fileadmin/user_upload/PDF_Schnittstelle/RZL_FIBU_Import_Schnittstelle.pdf, read on 2026-12-30: chapter 1.2 (format), 2.2.1 (fields),
 * 2.2.2 (tax keys, Buchungsart, Belegpfad), 2.3 (examples; the numbers below are theirs). No file written here was read by RZL yet, and no tax advisor
 * reviewed the table of tax keys.
 */
import type { BookingFileEntry, BookingFileLine, BookingFileProgram, BookingFileResult, BookingFileSkipReason } from '@marie/country-api';

export const RZL_SOURCE_URL = 'https://rzlsoftware.at/fileadmin/user_upload/PDF_Schnittstelle/RZL_FIBU_Import_Schnittstelle.pdf';

const DOCUMENT_FOLDER = 'Belege';
/** The file goes up to field 37 (Belegpfad); no separator after the last field. */
const FIELD_COUNT = 37;

/** USt-Schlüssel (field 17), USt-Code (18), USt-Sondercode (19). */
interface TaxKey {
  readonly key: number;
  readonly code: number;
  readonly special?: number;
  /** The customer's UID must be in the file (field 26). */
  readonly needsVatId?: true;
}

/** The tax stands on the document: the same key for income (code 2, MwSt) and expenses (code 1, Vorsteuer). */
const RATE_KEYS: Readonly<Record<string, number>> = {
  'AT:vat.standard': 20,
  'AT:vat.reduced_13': 13,
  'AT:vat.reduced_10': 10,
  'AT:vat.reduced_4_9': 49,
  'AT:vat.special_19': 19,
};

const OUTPUT_KEYS: Readonly<Record<string, TaxKey>> = {
  'AT:vat.exempt.export': { key: 1, code: 2 },
  'AT:vat.exempt.intra_community_supply': { key: 2, code: 2, needsVatId: true },
  'AT:vat.out_of_scope.eu_b2b_service': { key: 3, code: 2, needsVatId: true },
  'AT:vat.exempt.no_deduction_counted': { key: 1, code: 2, special: 13 },
  'AT:vat.exempt.no_deduction_not_counted': { key: 1, code: 2, special: 13 },
  'AT:vat.exempt.export_processing': { key: 1, code: 2, special: 19 },
  'AT:vat.exempt.international': { key: 1, code: 2, special: 20 },
  'AT:vat.exempt.real_estate_supply': { key: 1, code: 2, special: 21 },
  'AT:vat.exempt.small_business': { key: 1, code: 2, special: 22 },
};

/** The recipient owes the tax and deducts it (examples 28 and 30). Without deduction the manual names keys but shows no example, so those stay out. */
const OWED_KEYS: Readonly<Record<string, TaxKey>> = {
  'AT:vat.reverse_charge.foreign_service': { key: 20, code: 1, special: 5 },
  'AT:vat.reverse_charge.foreign_service_13': { key: 13, code: 1, special: 5 },
  'AT:vat.reverse_charge.foreign_service_10': { key: 10, code: 1, special: 5 },
  'AT:vat.intra_community_acquisition': { key: 20, code: 3 },
  'AT:vat.intra_community_acquisition_13': { key: 13, code: 3 },
  'AT:vat.intra_community_acquisition_10': { key: 10, code: 3 },
  // The manual allows every code for the keys 19 and 49 ("jeder"); it has no example of an acquisition with them.
  'AT:vat.intra_community_acquisition_19': { key: 19, code: 3 },
  'AT:vat.intra_community_acquisition_4_9': { key: 49, code: 3 },
};

/** Codes without any tax key: nothing for the VAT return. */
const WITHOUT_KEY: ReadonlySet<string> = new Set(['AT:vat.input.none', 'AT:vat.input.non_deductible', 'AT:vat.out_of_scope.third_country_service', 'AT:vat.out_of_scope.no_supply']);

/** Whether the file has a place for a tax code on a side (a test holds the table against the codes of the module). */
export const rzlKnowsTaxCode = (codeKey: string, side: 'input' | 'output'): boolean =>
  WITHOUT_KEY.has(codeKey) || RATE_KEYS[codeKey] !== undefined || (side === 'output' ? OUTPUT_KEYS[codeKey] : OWED_KEYS[codeKey]) !== undefined;

interface Resolved {
  readonly line: BookingFileLine;
  readonly index: number;
  readonly taxKey: TaxKey | null;
  /** Field 9. */
  readonly tax: number;
  /** What the tax adds to the gross amount, signed like the line: 0 where it is not part of what was paid. */
  readonly effect: number;
}

type LineOutcome = Resolved | BookingFileSkipReason;

function resolveLine(line: BookingFileLine, index: number): LineOutcome {
  const plain: Resolved = { line, index, taxKey: null, tax: 0, effect: 0 };
  if (line.tax === null || WITHOUT_KEY.has(line.tax.codeKey)) return plain;
  const { codeKey, amount, base } = line.tax;
  const rate = RATE_KEYS[codeKey];
  if (rate !== undefined) {
    if (line.side === 'output') return { line, index, taxKey: { key: rate, code: 2 }, tax: amount, effect: -amount };
    // Input tax that was not deducted (a small business, for example) is part of the cost already: the gross amount without a key.
    if (amount !== 0 && line.amount === base + amount) return plain;
    return { line, index, taxKey: { key: rate, code: 1 }, tax: amount, effect: amount };
  }
  const output = OUTPUT_KEYS[codeKey];
  if (output !== undefined) return line.side === 'output' ? { line, index, taxKey: output, tax: 0, effect: 0 } : 'tax_code_not_supported';
  const owed = OWED_KEYS[codeKey];
  if (owed !== undefined && line.side === 'input') return { line, index, taxKey: owed, tax: amount, effect: 0 };
  return 'tax_code_not_supported';
}

const sumOf = (values: readonly number[]): number => values.reduce((total, value) => total + value, 0);

interface Planned {
  readonly hub: Resolved;
  readonly others: readonly Resolved[];
}

function planEntry(entry: BookingFileEntry): Planned | BookingFileSkipReason {
  if (entry.opening) return 'opening_entry';
  const indexed = entry.lines.map((line, index) => ({ line, index })).filter(({ line }) => line.amount !== 0);
  // The tax of an unpaid purchase (ADR-0070) hangs on the tax account itself.
  if (indexed.some(({ line }) => line.role === 'vat' && line.tax !== null)) return 'owed_tax_before_payment';
  const withTax = indexed.some(({ line }) => line.tax !== null);
  const vat = withTax ? indexed.filter(({ line }) => line.role === 'vat') : [];
  const rest: Resolved[] = [];
  for (const { line, index } of indexed) {
    if (withTax && line.role === 'vat') continue;
    const outcome = resolveLine(line, index);
    if (typeof outcome === 'string') return outcome;
    rest.push(outcome);
  }
  // RZL makes the lines of the tax accounts from the tax fields: both must say the same.
  if (sumOf(vat.map(({ line }) => line.amount)) !== sumOf(rest.map((item) => item.effect))) return 'tax_does_not_add_up';
  if (rest.some((item) => item.taxKey?.needsVatId === true) && entry.partnerVatId === null) return 'vat_id_missing';
  if (rest.length < 2) return 'no_counter_line';
  const hub = rest.find((item) => item.taxKey === null && item.line.role === 'money') ?? rest.find((item) => item.taxKey === null);
  if (hub === undefined) return 'no_counter_line';
  const others = rest.filter((item) => item !== hub);
  if (hub.line.accountNumber !== null && others.some((item) => item.line.accountNumber === hub.line.accountNumber)) return 'same_account';
  return { hub, others };
}

/** `-1234,56`. */
function money(minor: number): string {
  const absolute = Math.abs(minor);
  return `${minor < 0 ? '-' : ''}${Math.floor(absolute / 100)},${String(absolute % 100).padStart(2, '0')}`;
}

const rzlDate = (iso: string): string => `${iso.slice(8, 10)}${iso.slice(5, 7)}${iso.slice(0, 4)}`;

const SPECIAL_1252 = '€\u0081‚ƒ„…†‡ˆ‰Š‹Œ\u008dŽ\u008f\u0090‘’“”•–—˜™š›œ\u009džŸ';

const byteOf = (char: string): number | undefined => {
  const code = char.codePointAt(0) as number;
  if (code < 0x80 || (code >= 0xa0 && code <= 0xff)) return code;
  const special = code > 0xff ? SPECIAL_1252.indexOf(char) : -1;
  return special < 0 ? undefined : 0x80 + special;
};

/** The text as Windows-1252 can say it: what it does not have loses its accent or becomes a question mark. A fullwidth `；` or `＝` becomes the plain one here. */
function inCharset(text: string): string {
  let out = '';
  for (const char of text) {
    if (byteOf(char) !== undefined) out += char;
    else {
      const plain = [...char.normalize('NFKD').replace(/\p{M}/gu, '')];
      out += plain.length > 0 && plain.every((part) => byteOf(part) !== undefined) ? plain.join('') : '?';
    }
  }
  return out;
}

/**
 * No separator, no line break, no quotation mark in a text field, and nothing at its start that a spreadsheet would take for a formula. The text is
 * put into the character set of the file first: what that turns into a separator or a quotation mark is caught too.
 */
const clean = (text: string): string => inCharset(text).replace(/;/gu, ',').replace(/"/gu, "'").replace(/[\p{Cc}\s]+/gu, ' ').replace(/^[=+@\- ]+/u, '').trim();

/** The booking text in two lines of 40 characters, broken between words where possible. */
export function textLines(text: string): readonly [string, string] {
  const whole = clean(text);
  if (whole.length <= 40) return [whole, ''];
  const space = whole.lastIndexOf(' ', 40);
  const cut = space >= 20 ? space : 40;
  // The second line is a field of its own: its start is checked like that of the first.
  return [whole.slice(0, cut).trim(), clean(whole.slice(cut)).slice(0, 40).trim()];
}

/** Windows-1252 (chapter "Arten des Datenimports"), with the substitutes of `inCharset`. */
export function windows1252(text: string): Uint8Array {
  return Uint8Array.from([...inCharset(text)], (char) => byteOf(char) as number);
}

const BELEGKREIS = { bank: 'BA', cash: 'KA', none: 'SO' } as const;

function rowsOf(entry: BookingFileEntry, { hub, others }: Planned): string[] {
  const [text1, text2] = textLines(entry.text);
  const row = (item: Resolved, amount: number, counter: number, taxKey: TaxKey | null, kind: 1 | 3 | 4): string => {
    const fields = Array<string>(FIELD_COUNT).fill('');
    const set = (field: number, value: string | number): void => {
      fields[field - 1] = String(value);
    };
    set(1, item.line.accountNumber ?? 0);
    set(2, counter);
    set(3, 0);
    set(4, rzlDate(entry.date));
    set(6, 'EUR');
    set(7, money(amount > 0 ? amount : 0));
    set(8, money(amount < 0 ? -amount : 0));
    set(9, money(item === hub ? 0 : item.tax));
    set(14, BELEGKREIS[entry.money ?? 'none']);
    set(15, entry.number);
    set(16, 1);
    if (taxKey !== null) {
      set(17, taxKey.key);
      set(18, taxKey.code);
      set(19, taxKey.special ?? 0);
    }
    set(20, kind);
    set(24, text1);
    set(25, text2);
    if (taxKey?.needsVatId === true && entry.partnerVatId !== null) set(26, clean(entry.partnerVatId).replace(/ /gu, ''));
    if (entry.reference !== null) set(32, clean(entry.reference).slice(0, 19).trim());
    if (entry.documentName !== null) set(37, `${DOCUMENT_FOLDER}\\${clean(entry.documentName)}`);
    return fields.join(';');
  };
  const hubNumber = hub.line.accountNumber ?? 0;
  const single = others.length === 1 ? (others[0] as Resolved) : undefined;
  if (single !== undefined) {
    return [row(single, single.line.amount, hubNumber, single.taxKey, 1), row(hub, hub.line.amount, single.line.accountNumber ?? 0, single.taxKey, 1)];
  }
  // The collecting line carries the key only when every split line has the same one (examples 14a and 14b, 32a and 32b).
  const first = others[0]?.taxKey ?? null;
  const same = first !== null && others.every(({ taxKey }) => taxKey?.key === first.key && taxKey.code === first.code && taxKey.special === first.special);
  return [row(hub, hub.line.amount, 0, same ? first : null, 4), ...others.map((item) => row(item, item.line.amount, hubNumber, item.taxKey, 3))];
}

function build(entries: readonly BookingFileEntry[]): BookingFileResult {
  const rows: string[] = [];
  const written: number[] = [];
  const skipped: { number: number; reason: BookingFileSkipReason }[] = [];
  const unassigned: { number: number; line: number }[] = [];
  for (const entry of entries) {
    const plan = planEntry(entry);
    if (typeof plan === 'string') {
      skipped.push({ number: entry.number, reason: plan });
      continue;
    }
    const open = [plan.hub, ...plan.others].filter((item) => item.line.accountNumber === null);
    if (open.length > 0) {
      unassigned.push(...open.map((item) => ({ number: entry.number, line: item.index })));
      continue;
    }
    rows.push(...rowsOf(entry, plan));
    written.push(entry.number);
  }
  return { content: windows1252(rows.map((row) => `${row}\r\n`).join('')), written, lineCount: rows.length, skipped, unassigned };
}

export const rzl: BookingFileProgram = {
  key: 'rzl',
  name: 'RZL',
  fileName: 'buchungen.csv',
  documentFolder: DOCUMENT_FOLDER,
  accountNumbers: { min: 1, max: 999_999_999 },
  build,
};
