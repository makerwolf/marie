/**
 * What the invoice screens know about a draft that the server does not: the text of the inputs, and the reading of that text
 * into what the commands take. No arithmetic on money happens here: the server computes every line and every total (the draft
 * save returns them); this file only decides which number a person typed.
 */
import type { CommandInput, CommandOutput } from '../../api/client';
import type { Locale } from '../../i18n';
import { cleanDescription, descriptionTooLong, restoreDescription } from '../../lib/descriptionText';
import { basisPointsToInput, isQuantityText, minorToInput, parseMoneyText, parsePercentText } from '../../lib/moneyInput';

/** A document as every command answers it. The note of a person (ADR-0075) comes with `invoice.get` only (`NotedDoc`): it is never copied from another answer. */
export type Doc = Omit<CommandOutput<'invoice.get'>['document'], 'note' | 'noteVersion'>;
export type NotedDoc = CommandOutput<'invoice.get'>['document'];
export type DocLine = Doc['lines'][number];
export type Issue = CommandOutput<'invoice.validate'>['issues'][number];
export type Validation = CommandOutput<'invoice.validate'>;
export type Suggestion = CommandOutput<'invoice.tax_suggestion'>;
export type LineInput = NonNullable<CommandInput<'invoice.draft.update'>['lines']>[number];
export type Unit = DocLine['unit'];
export type Kind = Doc['kind'];
export type AdvancePlan = NonNullable<CommandOutput<'invoice.get'>['advancePlan']>;
export type AdvanceCandidate = CommandOutput<'invoice.advance_candidates'>['candidates'][number];
export const KINDS: readonly Kind[] = ['regular', 'advance', 'final'];

export type DiscountMode = 'none' | 'percent' | 'amount';

/** One line as the person edits it: texts, not numbers. `key` is the identity of the row on the screen (it survives reordering). */
export interface Row {
  readonly key: string;
  /** The name of the line: one line (ADR-0054). */
  name: string;
  /** The formatted description (ADR-0054): MARIE's structure, `null` for none. The editor reports a change only when the person made one. */
  description: DocLine['description'];
  quantity: string;
  unit: Unit;
  /** The name of the unit `own` ('' = none); kept, and not sent, while another unit is chosen. */
  unitName: string;
  /** Net or gross, as the price mode of the draft says. */
  price: string;
  discountMode: DiscountMode;
  discount: string;
  /** '' = the server's default income account. */
  accountId: string;
  /** '' = the resolver's suggestion for this customer and date. */
  taxCodeKey: string;
  /** The item of the catalogue this line was started from ('' = none). It never changes an amount. */
  itemId: string;
}

let counter = 0;
export const newKey = (): string => `row-${(counter += 1)}`;

export function blankRow(): Row {
  return { key: newKey(), name: '', description: null, quantity: '1', unit: 'piece', unitName: '', price: '', discountMode: 'none', discount: '', accountId: '', taxCodeKey: '', itemId: '' };
}

/**
 * Rows kept in the browser session (unfinished lines), as they come back. A row kept before ADR-0054 has one text: its first line is the name, the rest the description.
 * Whatever is not readable is dropped.
 */
export function restoreRows(parsed: unknown): Row[] {
  if (!Array.isArray(parsed)) return [];
  const rows: Row[] = [];
  for (const entry of parsed as unknown[]) {
    if (typeof entry !== 'object' || entry === null) continue;
    const row = entry as Omit<Partial<Row>, 'description'> & { description?: unknown };
    if (typeof row.description !== 'string' && typeof row.description !== 'object') continue;
    const hasName = typeof row.name === 'string';
    const [first = '', ...rest] = typeof row.description === 'string' ? row.description.split('\n') : [];
    rows.push({
      ...(row as Row),
      key: newKey(),
      name: hasName ? (row.name as string) : first,
      description: restoreDescription(entry as { description?: unknown; descriptionBase?: unknown; descriptionRich?: unknown }, hasName ? String(row.description) : rest.join('\n')),
      unitName: typeof row.unitName === 'string' ? row.unitName : '',
      itemId: typeof row.itemId === 'string' ? row.itemId : '',
    });
  }
  return rows;
}

/** A stored line as an editable row. A tax code or account the person never chose stays automatic only if it equals the default. */
export function rowFromLine(line: DocLine, locale: Locale, defaults: { taxCodeKey: string | undefined; accountId: string | undefined }): Row {
  return {
    key: newKey(),
    name: line.name,
    description: line.description,
    // The server's quantity has a dot; German readers see a comma (both are read back).
    quantity: locale.startsWith('de') ? line.quantity.replace('.', ',') : line.quantity,
    unit: line.unit,
    unitName: line.unitName ?? '',
    price: minorToInput(line.unitPrice, locale),
    discountMode: line.discountBp !== null ? 'percent' : line.discountAmount !== null ? 'amount' : 'none',
    discount: line.discountBp !== null ? basisPointsToInput(line.discountBp, locale) : line.discountAmount !== null ? minorToInput(line.discountAmount, locale) : '',
    accountId: line.accountId === defaults.accountId ? '' : line.accountId,
    taxCodeKey: line.taxCodeKey === defaults.taxCodeKey ? '' : line.taxCodeKey,
    itemId: line.itemId ?? '',
  };
}

export type DocumentDiscountInput = NonNullable<CommandInput<'invoice.draft.update'>['discount']>;

/** The discount on the whole document as the two inputs of the editors: the unit and the text (ADR-0037). */
export function discountFieldOf(doc: Pick<Doc, 'discount'>, locale: Locale): { discountMode: DiscountMode; discountText: string } {
  if (doc.discount === null) return { discountMode: 'none', discountText: '' };
  return 'percentBp' in doc.discount ? { discountMode: 'percent', discountText: basisPointsToInput(doc.discount.percentBp, locale) } : { discountMode: 'amount', discountText: minorToInput(doc.discount.amount, locale) };
}

/** Reads the two inputs: nothing typed is no discount (`null`); `undefined` when the text cannot be read (the field is marked and nothing is saved). A value with no unit chosen is a percentage. */
export function readDocumentDiscount(mode: DiscountMode, text: string): DocumentDiscountInput | null | undefined {
  if (text.trim() === '') return null;
  if (mode === 'amount') {
    const parsed = parseMoneyText(text);
    return parsed.ok && parsed.minor >= 1 ? { amount: parsed.minor } : undefined;
  }
  const parsed = parsePercentText(text);
  return parsed.ok ? { percentBp: parsed.basisPoints } : undefined;
}

export type RowProblem = 'name' | 'descriptionTooLong' | 'quantity' | 'unitName' | 'price' | 'priceAmbiguous' | 'discount' | 'taxCode';

export interface ReadRow {
  /** What goes to the server; undefined while the row cannot be saved. */
  readonly input: LineInput | undefined;
  readonly problems: readonly RowProblem[];
  /** Nothing typed at all: such a row is dropped silently. */
  readonly blank: boolean;
}

/** Reads one row: which fields are unreadable (they are marked), and the command's line when all are fine. */
export function readRow(row: Row, suggestionDefault: string | undefined): ReadRow {
  const problems: RowProblem[] = [];
  const blank = row.name.trim() === '' && cleanDescription(row.description) === null && row.price.trim() === '' && row.taxCodeKey === '' && row.discount.trim() === '' && row.accountId === '';
  if (row.name.trim() === '') problems.push('name');
  if (descriptionTooLong(row.description)) problems.push('descriptionTooLong');
  if (!isQuantityText(row.quantity)) problems.push('quantity');
  if (row.unit === 'own' && row.unitName.trim() === '') problems.push('unitName');
  // An empty price is zero: a free item, or one whose price comes later; the validation of the server says what it thinks.
  const price = row.price.trim() === '' ? ({ ok: true, minor: 0 } as const) : parseMoneyText(row.price);
  if (!price.ok) problems.push(price.code === 'ambiguous' ? 'priceAmbiguous' : 'price');
  let discount: { bp?: number; amount?: number } = {};
  // An empty discount is no discount, whichever unit is chosen; a value with no unit chosen is a percentage.
  const discountMode = row.discount.trim() === '' ? 'none' : row.discountMode === 'none' ? 'percent' : row.discountMode;
  if (discountMode === 'percent') {
    const parsed = parsePercentText(row.discount);
    if (!parsed.ok) problems.push('discount');
    else discount = { bp: parsed.basisPoints };
  } else if (discountMode === 'amount') {
    const parsed = parseMoneyText(row.discount);
    if (!parsed.ok || parsed.minor < 1) problems.push('discount');
    else discount = { amount: parsed.minor };
  }
  if (row.taxCodeKey === '' && suggestionDefault === undefined) problems.push('taxCode');
  if (problems.length > 0 || !price.ok) return { input: undefined, problems, blank };
  // The structure goes back as it is; none is left out.
  const description = cleanDescription(row.description);
  return {
    blank,
    problems,
    input: {
      name: row.name.trim(),
      ...(description !== null && { description }),
      quantity: row.quantity.trim().replace(',', '.'),
      unit: row.unit,
      ...(row.unit === 'own' && { unitName: row.unitName.trim() }),
      unitPrice: price.minor,
      ...(discount.bp !== undefined && { discountBp: discount.bp }),
      ...(discount.amount !== undefined && { discountAmount: discount.amount }),
      ...(row.accountId !== '' && { accountId: row.accountId }),
      ...(row.taxCodeKey !== '' && { taxCodeKey: row.taxCodeKey }),
      ...(row.itemId !== '' && { itemId: row.itemId }),
    },
  };
}

export function issueText(issue: Pick<Issue, 'message'>, locale: Locale): string {
  return issue.message[locale] ?? issue.message['en'] ?? Object.values(issue.message)[0] ?? '';
}

/**
 * Where a validation issue belongs: a field of the draft (the editor focuses it), the organization's own data (Meine Firma),
 * or the contact. `path` is the server's own: `issueDate`, `service`, `lines[1].description`, `buyer.vatId`, `seller.address`.
 */
export type IssueTarget = { readonly kind: 'field'; readonly id: string } | { readonly kind: 'line'; readonly index: number; readonly field: 'name' | 'taxCode' } | { readonly kind: 'company' } | { readonly kind: 'contact' } | { readonly kind: 'none' };

export function issueTarget(path: string): IssueTarget {
  if (path === 'issueDate') return { kind: 'field', id: 'invoice-issueDate' };
  if (path === 'service' || path.startsWith('service.')) return { kind: 'field', id: 'invoice-serviceFrom' };
  if (path === 'expectedSupply') return { kind: 'field', id: 'invoice-serviceFrom' };
  if (path.startsWith('advance:') || path === 'advanceInvoiceIds') return { kind: 'field', id: 'invoice-advance' };
  if (path === 'footerText') return { kind: 'field', id: 'invoice-footerText' };
  if (path === 'dueDate') return { kind: 'field', id: 'invoice-dueDate' };
  if (path === 'contactId') return { kind: 'field', id: 'invoice-contact' };
  if (path === 'buyerReference') return { kind: 'field', id: 'invoice-buyerReference' };
  if (path.startsWith('seller.') || path === 'organization') return { kind: 'company' };
  if (path === 'buyer' || path.startsWith('buyer.')) return { kind: 'contact' };
  const line = /^lines\[(\d+)\]\.(\w+)/u.exec(path);
  if (line !== null) return { kind: 'line', index: Number(line[1]), field: line[2] === 'tax' || line[2] === 'taxCode' ? 'taxCode' : 'name' };
  if (path.startsWith('taxCode:')) return { kind: 'line', index: -1, field: 'taxCode' };
  return { kind: 'none' };
}

export const STATES = ['draft', 'issued', 'partly_paid', 'paid', 'cancelled'] as const;
