/**
 * The supplier's name: the one text run with a company legal form that is not the organization's own.
 * A guess by its nature (the customer's address block holds a company name too, then there are two and
 * the answer is none), so it has the lowest confidence and an option to switch it off for measuring.
 */
import { fold } from '../ollama-vision/labels.js';
import type { TextContext } from './context.js';
import type { OwnIdentity } from './identifiers.js';
import { LEGAL_FORM } from './legal-form.js';
import { columnOf, underSeller } from './seller.js';
import { onlyOne, RULE_CONFIDENCE, scored, type Fields } from './util.js';

/** Where a name starts inside a run that holds more than a name. */
const NAME_START = /[|·•,;:]\s*/g;
const MAX_NAME_CHARS = 80;
const MIN_NAME_CHARS = 4;
/** Banks are not the supplier; so are the sender lines of mail and web addresses. */
const NOT_A_SUPPLIER = /bank|sparkasse|kreditinstitut|@|www\.|https?:/i;

const compact = (text: string): string => fold(text).replace(/\s+/g, '');

function nameOf(run: string): string | null {
  const form = LEGAL_FORM.exec(run);
  if (form === null) return null;
  // a form after a number is a unit ("5 KG"), not a form of company
  if (!/\S*\p{L}\S*$/u.test(run.slice(0, form.index).trimEnd())) return null;
  let name = run.slice(0, form.index + form[0].length).trim();
  let cut = 0;
  for (const m of name.matchAll(NAME_START)) cut = m.index + m[0].length;
  name = name.slice(cut);
  name = name.replace(/^(?:Firma|Fa\.)\s+/i, '').trim();
  return name.length >= MIN_NAME_CHARS && name.length <= MAX_NAME_CHARS && !NOT_A_SUPPLIER.test(name) ? name : null;
}

/** Where the supplier's name stands: its text, line, and the column of its run (the anchor of a block). */
export interface FoundName {
  readonly name: string;
  readonly line: number;
  readonly x0: number;
  readonly x1: number;
}

/**
 * The supplier's name. A name under a seller label ("Verkauft von", "Seller") wins over every other; else the
 * only company name of the document that is not an own name; several different ones are none.
 */
export function findSupplierName(ctx: TextContext, own: OwnIdentity): FoundName | undefined {
  const ownNames = own.names.map(compact).filter((name) => name !== '');
  const isOwn = (name: string): boolean => ownNames.some((o) => compact(name).includes(o) || o.includes(compact(name)));
  const all = new Map<string, FoundName>();
  const sellers = new Map<string, FoundName>();
  ctx.lines.forEach((line, index) => {
    // a run of the line (items are separated by two spaces); a run that holds a label of the recipient is somebody else's
    const labels = ctx.labelsOf(index);
    let at = 0;
    for (const run of line.text.split('  ')) {
      const start = at;
      at += run.length + 2;
      if (labels.some((label) => label.id === 'recipient' && label.start >= start && label.end <= start + run.length)) continue;
      const name = nameOf(run);
      if (name === null || isOwn(name)) continue;
      const nameStart = start + run.indexOf(name);
      const { x0, x1 } = columnOf(ctx, index, nameStart, nameStart + name.length);
      const found = { name, line: index, x0, x1 };
      all.set(compact(name), found);
      if (underSeller(ctx, index, nameStart, nameStart + name.length)) sellers.set(compact(name), found);
    }
  });
  const pool = sellers.size > 0 ? sellers : all;
  const key = onlyOne(pool.keys());
  return key === undefined ? undefined : pool.get(key);
}

export function readCompanyName(found: FoundName | undefined, fields: Fields): void {
  if (found !== undefined) fields.supplierName = scored(found.name, RULE_CONFIDENCE.companyName);
}
