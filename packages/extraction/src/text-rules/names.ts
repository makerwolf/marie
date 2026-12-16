/**
 * The supplier's name: the one text run with a company legal form that is not the organization's own.
 * A guess by its nature (the customer's address block holds a company name too, then there are two and
 * the answer is none), so it has the lowest confidence and an option to switch it off for measuring.
 */
import { fold } from '../ollama-vision/labels.js';
import type { TextContext } from './context.js';
import type { OwnIdentity } from './identifiers.js';
import { onlyOne, RULE_CONFIDENCE, scored, type Fields } from './util.js';

/** Legal forms, written as the documents write them. A form ends the name. */
const LEGAL_FORM = /(?:^|[\s(])(?:GmbH(?:\s*&\s*Co\.?\s*KG)?|Ges\.?\s?m\.?\s?b\.?\s?H\.?|e\.\s?U\.|e\.\s?V\.|KG|OG|AG|SE|UG(?:\s*\(haftungsbeschr(?:ä|ae)nkt\))?|Ltd\.?|Limited|LLC|Inc\.?|Corp\.?|S\.\s?à\.\s?r\.\s?l\.?|S\.\s?A\.\s?R\.\s?L\.?|SARL|SAS|S\.A\.|B\.V\.|N\.V\.|s\.r\.o\.|sp\.\s?z\s?o\.o\.|Kft\.?|S\.r\.l\.|S\.L\.)(?=$|[\s,;.)|])/;
/** Where a name starts inside a run that holds more than a name. */
const NAME_START = /[|·•,;]\s*/g;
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
  for (const m of name.matchAll(NAME_START)) name = name.slice(m.index + m[0].length);
  name = name.replace(/^(?:Firma|Fa\.)\s+/i, '').trim();
  return name.length >= MIN_NAME_CHARS && name.length <= MAX_NAME_CHARS && !NOT_A_SUPPLIER.test(name) ? name : null;
}

export function readCompanyName(ctx: TextContext, own: OwnIdentity, fields: Fields): void {
  const ownNames = own.names.map(compact).filter((name) => name !== '');
  const isOwn = (name: string): boolean => ownNames.some((o) => compact(name).includes(o) || o.includes(compact(name)));
  const names = new Map<string, string>();
  ctx.lines.forEach((line, index) => {
    // a run of the line (items are separated by two spaces); a run that holds a label ("Kunde: Muster GmbH") is somebody else's field
    const runs = line.text.split('  ');
    const labels = ctx.labelsOf(index);
    let at = 0;
    for (const run of runs) {
      const start = at;
      at += run.length + 2;
      if (labels.some((label) => label.id === 'recipient' && label.start >= start && label.end <= start + run.length)) continue;
      const name = nameOf(run);
      if (name !== null && !isOwn(name)) names.set(compact(name), name);
    }
  });
  const key = onlyOne(names.keys());
  if (key !== undefined) fields.supplierName = scored(names.get(key) as string, RULE_CONFIDENCE.companyName);
}
