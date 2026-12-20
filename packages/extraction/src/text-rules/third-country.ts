/**
 * An invoice of a supplier outside the European Union that shows no tax (ADR-0057 "A supplier outside the EU without tax"): what the text of
 * such a document can say is where the supplier sits and that no tax stands anywhere. A pure function over the text; what follows for the
 * books (a service taxed at the recipient) is the country module's to say. It says nothing as soon as one of these is not clear: a tax or a
 * rate is printed, a member state stands outside the recipient's address, the supplier shows a VAT id of a member state, or the words speak
 * of goods (an import) or of a service that is taxed where it takes place (a hotel, a taxi, an event).
 */
import { overlap } from '../ollama-vision/roles.js';
import { moneyAmounts } from '../ollama-vision/spans.js';
import type { TextContext } from './context.js';
import { vatIdsInText, type OwnIdentity } from './identifiers.js';

/** Third countries as addresses write them, English and German; folded by `fold`. Not complete: a country that is missing gives no statement. */
const THIRD_COUNTRIES: readonly string[] = [
  'united states', 'united states of america', 'vereinigte staaten', 'vereinigte staaten von amerika', 'usa', 'u.s.a.',
  'united kingdom', 'great britain', 'england', 'scotland', 'wales', 'vereinigtes konigreich', 'grossbritannien',
  'switzerland', 'schweiz', 'suisse', 'svizzera', 'liechtenstein', 'norway', 'norwegen', 'norge', 'iceland', 'island',
  'canada', 'kanada', 'mexico', 'mexiko', 'brazil', 'brasilien', 'argentina', 'argentinien', 'chile', 'colombia', 'kolumbien', 'uruguay',
  'australia', 'australien', 'new zealand', 'neuseeland', 'japan', 'south korea', 'korea, republic of', 'republic of korea', 'sudkorea',
  'china', "people's republic of china", 'hong kong', 'hongkong', 'taiwan', 'singapore', 'singapur', 'india', 'indien', 'pakistan',
  'bangladesh', 'sri lanka', 'indonesia', 'indonesien', 'malaysia', 'thailand', 'vietnam', 'viet nam', 'philippines', 'philippinen',
  'israel', 'turkey', 'turkei', 'turkiye', 'united arab emirates', 'vereinigte arabische emirate', 'saudi arabia', 'saudi-arabien', 'qatar', 'katar',
  'egypt', 'agypten', 'south africa', 'sudafrika', 'nigeria', 'kenya', 'kenia', 'morocco', 'marokko', 'tunisia', 'tunesien',
  'ukraine', 'serbia', 'serbien', 'bosnia and herzegovina', 'bosnien und herzegowina', 'montenegro', 'north macedonia', 'nordmazedonien',
  'albania', 'albanien', 'kosovo', 'moldova', 'moldau', 'georgia', 'georgien', 'armenia', 'armenien', 'azerbaijan', 'aserbaidschan', 'kazakhstan', 'kasachstan',
  'gibraltar', 'guernsey', 'jersey', 'cayman islands', 'british virgin islands', 'bermuda', 'panama', 'costa rica',
];

/** The member states, and Monaco, which counts as France (§ 1 Abs 3 UStG, Art 7 of Directive 2006/112/EC). */
const MEMBER_STATES: readonly string[] = [
  'austria', 'osterreich', 'belgium', 'belgien', 'bulgaria', 'bulgarien', 'croatia', 'kroatien', 'cyprus', 'zypern', 'czech republic', 'czechia', 'tschechien',
  'tschechische republik', 'denmark', 'danemark', 'danmark', 'estonia', 'estland', 'finland', 'finnland', 'france', 'frankreich', 'germany', 'deutschland', 'greece',
  'griechenland', 'hungary', 'ungarn', 'ireland', 'irland', 'republic of ireland', 'italy', 'italien', 'italia', 'latvia', 'lettland', 'lithuania', 'litauen',
  'luxembourg', 'luxemburg', 'malta', 'netherlands', 'the netherlands', 'niederlande', 'nederland', 'poland', 'polen', 'polska', 'portugal', 'romania',
  'rumanien', 'slovakia', 'slowakei', 'slovenia', 'slowenien', 'spain', 'spanien', 'espana', 'sweden', 'schweden', 'sverige', 'monaco',
];

/** Short forms that are ordinary letters elsewhere: only behind a comma, in capitals. */
const SHORT_FORM = /,\s*(?:US|U\.S\.|UK|U\.K\.|UAE|U\.A\.E\.)$/;
/** "San Francisco, CA 94107": a United States address that names no country. */
const US_STATE_ZIP =
  /,\s*(?:A[KLRZ]|C[AOT]|D[CE]|FL|GA|HI|I[ADLN]|K[SY]|LA|M[ADEINOST]|N[CDEHJMVY]|O[HKR]|PA|RI|S[CD]|T[NX]|UT|V[AT]|W[AIVY])\s+\d{5}(?:-\d{4})?$/;

const fold = (text: string): string => text.normalize('NFKD').replace(/\p{M}/gu, '').replace(/ß/gu, 'ss').toLowerCase().trim();
const escaped = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/** The country ends an address: it is the whole run, or stands behind a comma, a bar or a postal code; a postal code may follow ("Singapore 068896"). */
const endsWith = (names: readonly string[]): RegExp =>
  new RegExp(String.raw`(?:^|[,|·•]\s*|\d\S*\s+)(?:${[...names].sort((a, b) => b.length - a.length).map(escaped).join('|')})(?:\s+\d{4,6})?[.,;]?$`, 'u');
const THIRD_COUNTRY = endsWith(THIRD_COUNTRIES);
const MEMBER_STATE = endsWith(MEMBER_STATES);

/** VAT ids a supplier outside the EU can show: that of the one-stop shop for such suppliers, and the British ones. */
export const FOREIGN_VAT_ID = /^(?:EU|GB|XI)/;

/** The head of the recipient's address, beyond the labels of the recipient the context knows. */
const RECIPIENT_HEAD = /(?<!\p{L})(?:bill(?:ed|ing)?[ -](?:to|address|details)|invoiced? to|customer|client|ship(?:ped|ping)? (?:to|address)|sold to|prepared for|rechnungsadresse|rechnung an|kunde|empf(?:ä|ae)nger)(?!\p{L})/iu;
/** How far above a line the head of its address block may stand, and the largest gap inside a block, in line heights. */
const BLOCK_LINES = 10;
const BLOCK_GAP = 3;

/** Goods: an import, whose tax the customs office charges. */
const GOODS = /(?<!\p{L})(?:shipping|shipment|shipped|ship to|tracking (?:number|no)|customs|hs[- ]code|incoterms?|country of origin|delivery address|courier|freight|lieferadresse|lieferanschrift|lieferschein\p{L}*|versand\p{L}*|zoll|zolltarif\p{L}*|ursprungsland)(?!\p{L})/iu;
/** Services taxed where they take place, not at the recipient: land and hotels, meals, passenger transport, short-term hire of vehicles, admission to events. */
const TAXED_ELSEWHERE =
  /(?<!\p{L})(?:hotel|motel|hostel|check-?in|room (?:rate|charge)|nights?|restaurant|gratuity|flight|airlines?|boarding|taxi|cab fare|trip fare|ride|rental car|car rental|vehicle rental|admission|eintritt\p{L}*|(?:conference|event) (?:pass|ticket|registration|fee)s?|parking|toll|übernachtung\p{L}*|zimmer|flug\p{L}*|mietwagen)(?!\p{L})/iu;

/** "Amount (excl. tax)": a price without tax, no sign that one is charged. */
const WITHOUT_TAX = /(?:excl(?:uding|usive of|\.)?|exkl\.?|before|without|ohne|zzgl\.?|plus|net of)\s*(?:sales\s+)?(?:tax(?:es)?|vat|gst|ust|mwst)\b\.?/giu;
const WITH_TAX = /(?<!\p{L})(?:incl(?:uding|usive of|udes?|\.)?|inkl\.?|enthält|enthaltene?)\s*(?:of\s+)?(?:\d[\d.,]*\s*%\s*)?(?:sales\s+)?(?:tax(?:es)?|vat|gst|ust|mwst)(?!\p{L})/iu;
const TAX_WORD = /(?<!\p{L})(?:sales tax|tax(?:es)?|vat|gst|hst|pst|qst|jct|iva|tva|btw|mwst|ust|umsatzsteuer|mehrwertsteuer)(?!\p{L})/iu;
const RATE = /(?<![\d.,])(\d{1,2}(?:[.,]\d{1,3})?)\s*%/g;
const DISCOUNT = /(?<!\p{L})(?:off|discount|coupon|promo\p{L}*|rabatt|skonto|nachlass|credit)(?!\p{L})/iu;
/** Money without decimals, as some currencies print it: "¥1,200", "JPY 1200". */
const CURRENCY_AMOUNT = /(?:[€$£¥₩₹]|(?<!\p{L})(?:EUR|USD|GBP|CHF|CAD|AUD|NZD|SGD|HKD|JPY|KRW|INR|CNY|TWD))\s?[\d.,]*[1-9]/u;

/** Whether a tax, or a rate that could be one, is printed. A percent sign counts unless its line speaks of a discount. */
function showsTax(ctx: TextContext): boolean {
  const pricesWithoutTax = ctx.text.match(WITHOUT_TAX) !== null;
  return ctx.lines.some((line, index) => {
    if (WITH_TAX.test(line.text)) return true;
    const text = line.text.replace(WITHOUT_TAX, ' ');
    if (!DISCOUNT.test(text) && [...text.matchAll(RATE)].some((m) => Number((m[1] as string).replace(',', '.')) > 0)) return true;
    const amounts = [...moneyAmounts([text])].filter((value) => value > 0);
    if (TAX_WORD.test(text) && (amounts.length > 0 || CURRENCY_AMOUNT.test(text))) return true;
    // a tax label above its amount; under the header "Amount (excl. tax)" the label says the opposite
    if (pricesWithoutTax || amounts.length === 0) return false;
    return [...line.text.matchAll(/\d[\d.,]*/g)].some((m) => ctx.governing(index, { start: m.index, end: m.index + m[0].length }).includes('tax'));
  });
}

interface Run {
  readonly text: string;
  readonly line: number;
  readonly start: number;
  readonly end: number;
}

/** The text runs of a line (items are separated by two spaces): the cells of its columns. */
function runsOf(ctx: TextContext, line: number): Run[] {
  const out: Run[] = [];
  let at = 0;
  for (const text of (ctx.lines[line] as { text: string }).text.split('  ')) {
    if (text.trim() !== '') out.push({ text: text.trim(), line, start: at, end: at + text.length });
    at += text.length + 2;
  }
  return out;
}

/** Whether a run stands in the address block of the recipient: a label of the recipient or the organization's own name heads it, in its column. */
function ofRecipient(ctx: TextContext, runs: readonly (readonly Run[])[], run: Run, ownNames: readonly string[]): boolean {
  const isHead = (candidate: Run): boolean => {
    const folded = fold(candidate.text);
    return (
      RECIPIENT_HEAD.test(candidate.text) ||
      ctx.labelsOf(candidate.line).some((label) => label.id === 'recipient' && label.start >= candidate.start && label.end <= candidate.end) ||
      ownNames.some((name) => folded.includes(name))
    );
  };
  if (isHead(run)) return true;
  const line = ctx.lines[run.line] as TextContext['lines'][number];
  const x0 = line.xs[run.start] ?? 0;
  const x1 = line.xs[run.end] ?? x0;
  let last = line.y;
  for (let j = run.line - 1; j >= 0 && j >= run.line - BLOCK_LINES; j--) {
    const upper = ctx.lines[j] as TextContext['lines'][number];
    if (upper.page !== line.page) return false;
    const inColumn = (runs[j] as readonly Run[]).filter((candidate) => overlap(upper.xs[candidate.start] ?? 0, upper.xs[candidate.end] ?? 0, x0, x1) > 0);
    if (inColumn.length === 0) continue;
    if (upper.y - last > BLOCK_GAP * line.height) return false;
    if (inColumn.some(isHead)) return true;
    last = upper.y;
  }
  return false;
}

/** Whether the document is an invoice of a supplier outside the European Union that shows no tax, for something that is no visible sale of goods. */
export function thirdCountryWithoutTax(ctx: TextContext, own: OwnIdentity): boolean {
  if (GOODS.test(ctx.text) || TAXED_ELSEWHERE.test(ctx.text)) return false;
  const ownNames = own.names.map(fold).filter((name) => name !== '');
  const runs = ctx.lines.map((_, index) => runsOf(ctx, index));
  let outside = false;
  for (const run of runs.flat()) {
    const address = fold(run.text);
    const third = THIRD_COUNTRY.test(address) || SHORT_FORM.test(run.text) || US_STATE_ZIP.test(run.text);
    const member = MEMBER_STATE.test(address);
    const vatIds = vatIdsInText(run.text).filter((id) => !own.vatIds.includes(id) && !FOREIGN_VAT_ID.test(id));
    if (!third && !member && vatIds.length === 0) continue;
    if (ofRecipient(ctx, runs, run, ownNames)) continue;
    if (member || vatIds.length > 0) return false;
    outside = true;
  }
  return outside && !showsTax(ctx);
}
