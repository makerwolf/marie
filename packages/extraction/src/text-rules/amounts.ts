/**
 * Amounts: net, tax, gross and the tax breakdown. Nothing is guessed; an amount is proposed only when the
 * document confirms it (ADR-0060 section 2):
 *
 *  - A breakdown is a set of rows, one per tax rate: the base times the rate is the tax within a cent, both
 *    amounts are printed, and all rows together are an amount that stands beside the label of a total.
 *    More than one solution is none.
 *  - The rows of an item table that each print their base, rate, tax and sum on one line ("Servicepauschale  2,45
 *    20 %  0,49  2,94"): when all of them together are a total, they are the breakdown, also with several rows of one
 *    rate, and a single one of them is no invoice of its own.
 *  - A zero rate needs the document to say so (a printed 0 %, a note of an intra-Community supply or of
 *    reverse charge) and no other rate to be printed.
 *  - One amount beside the label of a total, nothing else confirmed: the gross alone.
 *
 * Search is bounded: a document with many amounts, many rates or many candidate rows gives no amounts at
 * all (hostile input must not blow up the search).
 */
import { fold } from '../ollama-vision/labels.js';
import { amountSpans, moneyAmounts, type Span } from '../ollama-vision/spans.js';
import type { TaxLine } from '../schema.js';
import type { TextContext } from './context.js';
import { statesParkingFee } from './parking.js';

/** More different amounts than any invoice carries: not read. */
export const MAX_DISTINCT_AMOUNTS = 500;
/** Different tax rates printed on a document. */
const MAX_RATES = 8;
/** Amounts that stand on the lines of one rate. */
const MAX_POOL = 24;
/** Combinations of rows that are tried. */
const MAX_COMBINATIONS = 20_000;
/** Candidate totals. */
const MAX_TOTALS = 20;
/** Rows of an item table that are added up. */
const MAX_ITEM_ROWS = 200;
/** The rates that count as printed: 1 to 27 % (the highest rate in the European Union is 27 %). */
const MIN_RATE_BP = 100;
const MAX_RATE_BP = 2700;

export type AmountsKind = 'adds_up' | 'zero_rate' | 'lone_total' | 'only_amount';

export interface AmountReading {
  readonly kind: AmountsKind;
  /** The total, positive. */
  readonly gross: number;
  /** The rows of the breakdown, positive; empty for `lone_total`. */
  readonly rows: readonly TaxLine[];
  /** Every place of the total prints it with a minus sign. */
  readonly printedNegative: boolean;
}

interface Money {
  readonly value: number;
  readonly negative: boolean;
}

/**
 * Labels of a total that name the invoice's total itself. Only a total beside one of these may stand alone; "Betrag",
 * "Amount", "Summe", "Gesamt", "Total" and a card payment line may confirm a breakdown that adds up, nothing more.
 */
const STRONG_TOTAL_LABELS = new Set([
  'gesamtbetrag', 'gesamtpreis', 'rechnungsbetrag', 'endbetrag', 'zahlbetrag', 'zu zahlen', 'gesamtsumme', 'bruttobetrag', 'rechnungssumme',
  'endsumme', 'zu bezahlen', 'grand total', 'total due', 'amount due', 'invoice total', 'order total', 'balance due', 'total amount',
]);
/**
 * Strong only on the line of the amount itself: as the header of a column of an item table ("Einzelpreis  Gesamtpreis") it
 * stands over the price of the first item, which is no total of the invoice.
 */
const STRONG_ON_LINE_ONLY = new Set(['gesamtpreis']);
/** A payment by card on a line without any label: it states what was paid, so it can confirm a total, never stand for it. */
const CARD_PAYMENT = /\b(?:mastercard|visa|maestro|amex|american express|girocard|ec[- ]?karte|kreditkarte|credit card|debit card)\b/i;

function isStrong(label: string, beforeAmount: string): boolean {
  if (!STRONG_TOTAL_LABELS.has(label)) return false;
  return !STRONG_ON_LINE_ONLY.has(label) || fold(beforeAmount).includes(label);
}

interface TotalPlace {
  /** Printed with a minus sign at every place. */
  negative: boolean;
  /** Beside a label that names the total itself at one place at least. */
  strong: boolean;
}

const RATE = /(?<![\d.,])(\d{1,2})(?:[.,](\d{1,2}))?\s*%/g;
const ZERO_RATE = /(?<![\d.,])0(?:[.,]0{1,2})?\s*%/g;
const DISCOUNT_WORD = /\b(?:rabatt|skonto|discount|nachlass)\b/i;
const REVERSE_CHARGE = /reverse.?charge|steuerschuld|autoliquidation/i;

/** Whether a `0 %` match stands beside a discount/rebate term rather than a tax rate. */
function isDiscountZero(text: string, index: number, length: number): boolean {
  const nearby = text.slice(Math.max(0, index - 20), index + length + 20);
  return DISCOUNT_WORD.test(nearby);
}

/** A number with two decimals, as the amounts of a total or a row are printed. */
function moneyIn(text: string): (Span & Money)[] {
  const out: (Span & Money)[] = [];
  for (const span of amountSpans(text)) {
    if (!/[.,]\d{2}$/.test(text.slice(span.start, span.end))) continue;
    out.push({ ...span, negative: printedNegative(text, span) });
  }
  return out;
}

const CUR = String.raw`(?:€|\$|£|EUR|USD|GBP|CHF)`;
const DASH = '[-−–]';
/** A minus right before the amount, also before its currency sign: "-12,00", "-€ 12,00". Not a dash after a word or a number. */
const MINUS_ATTACHED = new RegExp(String.raw`(?<![\p{L}\p{N}])${DASH}\s?(?:${CUR}\s*)?$`, 'iu');
/** A minus and a space, as a column prints it: "Gesamt  - 12,00", "Summe: - 12,00". A dash between two words is none. */
const MINUS_SPACED = new RegExp(String.raw`(?:^|\s{2}|[:(])\s*${DASH}\s+(?:${CUR}\s*)?$`, 'iu');
/** A minus behind the amount: "12,00-", "12,00 €-". Not the start of a range or a number ("12,00-3"). */
const MINUS_AFTER = new RegExp(String.raw`^(?:\s?${CUR})?${DASH}(?!\s?\d)`, 'iu');
/** The amount with its currency in brackets: "(12,00)", "(€ 12,00)", "(12,00 €)". */
const OPEN_BRACKET = new RegExp(String.raw`\(\s*(?:${CUR}\s*)?$`, 'iu');
const CLOSE_BRACKET = new RegExp(String.raw`^\s*(?:${CUR}\s*)?\)`, 'iu');

/** "-12,00", "−12,00", "-€ 12,00", "- 12,00" (in a column), "12,00-", "12,00 €-", "(12,00)" and "(€ 12,00)". */
function printedNegative(text: string, span: Span): boolean {
  const before = text.slice(0, span.start);
  const after = text.slice(span.end);
  if (MINUS_ATTACHED.test(before) || MINUS_SPACED.test(before) || MINUS_AFTER.test(after)) return true;
  return OPEN_BRACKET.test(before) && CLOSE_BRACKET.test(after);
}

/** The tax is the base times the rate, within a cent. Integer arithmetic: tax * 10000 against base * rate. */
function taxMatches(base: number, tax: number, rateBp: number): boolean {
  return Math.abs(tax * 10_000 - base * rateBp) <= 10_000;
}

/** Whether the text says that the supply carries no tax: a printed 0 %, a note of an intra-Community supply, reverse charge. */
export function saysZeroTax(text: string, hasTaxNote: boolean): boolean {
  if (hasTaxNote || REVERSE_CHARGE.test(text)) return true;
  for (const m of text.matchAll(ZERO_RATE)) {
    if (!isDiscountZero(text, m.index, m[0].length)) return true;
  }
  return false;
}

interface Pair {
  readonly base: number;
  readonly tax: number;
}

/** Rate rows by their key, so that the same breakdown found twice counts once. */
type Solutions = Map<string, readonly TaxLine[]>;

function keyOf(rows: readonly TaxLine[]): string {
  return rows.map((row) => `${row.rateBp}/${row.base}/${row.tax}`).join(';');
}

/** One solution per set of rows that add up to a total: one row at most per rate, as many rates as printed. */
function walkRates(unsorted: readonly { readonly rateBp: number; readonly pairs: readonly Pair[] }[], totals: ReadonlySet<number>): Solutions | null {
  const rates = [...unsorted].sort((a, b) => a.rateBp - b.rateBp);
  let combinations = 1;
  for (const rate of rates) combinations *= rate.pairs.length + 1;
  if (combinations > MAX_COMBINATIONS) return null;
  const solutions: Solutions = new Map();
  const visit = (index: number, rows: readonly TaxLine[], sum: number): void => {
    if (index === rates.length) {
      if (rows.length > 0 && totals.has(sum)) solutions.set(keyOf(rows), rows);
      return;
    }
    const rate = rates[index] as (typeof rates)[number];
    visit(index + 1, rows, sum);
    for (const pair of rate.pairs) visit(index + 1, [...rows, { rateBp: rate.rateBp, base: pair.base, tax: pair.tax }], sum + pair.base + pair.tax);
  };
  visit(0, [], 0);
  return solutions;
}

/**
 * The rows of an item table: a line with one printed rate that carries a base, its tax and their sum. Null when a line
 * can be read as two different rows, or when there are too many: the table then says nothing.
 */
function readItemRows(linesOfRate: ReadonlyMap<number, ReadonlySet<number>>, moneyOfLine: readonly (readonly Money[])[]): TaxLine[] | null {
  const rateOfLine = new Map<number, number | null>();
  for (const [rateBp, lines] of linesOfRate) for (const index of lines) rateOfLine.set(index, rateOfLine.has(index) ? null : rateBp);
  const rows: TaxLine[] = [];
  for (const [index, rateBp] of [...rateOfLine].sort((a, b) => a[0] - b[0])) {
    if (rateBp === null) continue;
    const amounts = (moneyOfLine[index] ?? []).map((m) => m.value).filter((value) => value > 0);
    if (amounts.length < 3 || amounts.length > MAX_POOL) continue;
    const found = new Map<string, TaxLine>();
    amounts.forEach((base, b) => {
      amounts.forEach((tax, t) => {
        if (t === b || tax >= base || !taxMatches(base, tax, rateBp)) return;
        if (amounts.some((sum, s) => s !== b && s !== t && sum === base + tax)) found.set(`${base}/${tax}`, { rateBp, base, tax });
      });
    });
    if (found.size > 1) return null;
    rows.push(...found.values());
    if (rows.length > MAX_ITEM_ROWS) return null;
  }
  return rows;
}

/**
 * Null when the document confirms nothing (or is too big to search): the caller then states no amount.
 * `hasTaxNote`: `taxNoteOf` found a note of an intra-Community supply. `parking`: the document is a parking ticket without any sign of a
 * tax; its fee counts as a total, and one total may stand alone whatever its label.
 */
export function readAmounts(ctx: TextContext, hasTaxNote: boolean, parking = false): AmountReading | null {
  // every amount with two decimals, per line; too many different ones is a hard stop
  const values = new Set<number>();
  const moneyOfLine: (Span & Money)[][] = ctx.lines.map((line) => moneyIn(line.text));
  for (const line of moneyOfLine) for (const m of line) values.add(m.value);
  if (values.size > MAX_DISTINCT_AMOUNTS) return null;

  // the totals: amounts beside the label of a total, and whether each is printed with a minus sign
  const totals = new Map<number, TotalPlace>();
  moneyOfLine.forEach((line, index) => {
    for (const m of line) {
      if (m.value <= 0) continue;
      const governing = ctx.governingDetail(index, m);
      const labelled = governing.filter((g) => g.id === 'gross');
      const lineText = (ctx.lines[index] as { text: string }).text;
      const byCard = governing.length === 0 && CARD_PAYMENT.test(lineText.slice(0, m.start));
      if (labelled.length === 0 && !byCard && !(parking && statesParkingFee(lineText, m.start))) continue;
      const before = totals.get(m.value);
      totals.set(m.value, { negative: (before?.negative ?? true) && m.negative, strong: (before?.strong ?? false) || labelled.some((g) => isStrong(g.text, lineText.slice(0, m.start))) });
    }
  });
  if (totals.size === 0 || totals.size > MAX_TOTALS) return null;

  // the printed rates, and the lines each one stands on
  const linesOfRate = new Map<number, Set<number>>();
  /** Lines with a printed 0 % that is no discount; `zeroStrict`: those that also carry a tax label or a 0,00. */
  const zeroLines = new Set<number>();
  const zeroStrict = new Set<number>();
  ctx.lines.forEach((line, index) => {
    const hasTaxLabel = ctx.labelsOf(index).some((label) => label.id === 'tax');
    const hasExplicitZero = (moneyOfLine[index] ?? []).some((m) => m.value === 0);
    for (const m of line.text.matchAll(RATE)) {
      const rateBp = Number(m[1]) * 100 + Number((m[2] ?? '').padEnd(2, '0') || '0');
      if (rateBp === 0) {
        if (isDiscountZero(line.text, m.index, m[0].length)) continue;
        zeroLines.add(index);
        if (hasTaxLabel || hasExplicitZero) zeroStrict.add(index);
      } else if (rateBp >= MIN_RATE_BP && rateBp <= MAX_RATE_BP) {
        linesOfRate.set(rateBp, (linesOfRate.get(rateBp) ?? new Set()).add(index));
      }
    }
  });
  if (linesOfRate.size > MAX_RATES) return null;

  const poolOf = (lines: ReadonlySet<number>): number[] => [...new Set([...lines].flatMap((i) => (moneyOfLine[i] as Money[]).map((m) => m.value)))];
  const allPools = [...linesOfRate].map(([rateBp, lines]) => ({ rateBp, pool: poolOf(lines) }));
  const ratePools = allPools.filter((r) => r.pool.length <= MAX_POOL);
  // a rate whose pool is too big to search is left out of a document with several rates: the rest could add up by chance
  if (ratePools.length < allPools.length && allPools.length > 1) return null;
  const rates = ratePools.map(({ rateBp, pool }) => ({
    rateBp,
    pairs: pool.flatMap((base) => pool.filter((tax) => tax > 0 && tax < base && taxMatches(base, tax, rateBp)).map((tax) => ({ base, tax }))),
  }));
  const zeroPool = poolOf(zeroLines);
  if (zeroPool.length > MAX_POOL && linesOfRate.size > 0) return null;
  if (zeroPool.length <= MAX_POOL) rates.push({ rateBp: 0, pairs: zeroPool.filter((base) => base > 0).map((base) => ({ base, tax: 0 })) });

  // stage 1: rows from the lines of their rate. A 0 % row beside rows of another rate needs only its printed 0 %
  // (the solution has to add up to a total); a 0 %-only solution is stricter: no other rate may be printed and
  // the line must say tax (a label or a 0,00), else "Versandkosten (0 %)  120,00" would stand for the invoice.
  // An aborted search (too many combinations) confirms nothing.
  const stage1 = walkRates(rates, new Set(totals.keys()));
  if (stage1 === null) return null;
  const strictZeroBases = new Set(poolOf(zeroStrict));
  const solutions: Solutions = new Map();
  for (const [k, rows] of stage1) {
    if (rows.every((row) => row.rateBp === 0) && (linesOfRate.size > 0 || !rows.every((row) => strictZeroBases.has(row.base)))) continue;
    solutions.set(k, rows);
  }
  // stage 2: one rate, base and tax anywhere in the document; also run before accepting a stage-1 breakdown that uses 0 %
  const hasZeroRow = [...solutions.values()].some((rows) => rows.some((row) => row.rateBp === 0));
  if (solutions.size === 0 || hasZeroRow) {
    for (const total of totals.keys()) {
      for (const rateBp of linesOfRate.keys()) {
        for (const base of values) {
          const tax = total - base;
          if (tax > 0 && tax < base && values.has(tax) && taxMatches(base, tax, rateBp)) solutions.set(keyOf([{ rateBp, base, tax }]), [{ rateBp, base, tax }]);
        }
      }
    }
  }

  const sumOf = (rows: readonly TaxLine[]): number => rows.reduce((sum, row) => sum + row.base + row.tax, 0);
  // stage 3: the rows of an item table. All of them together are a total: they are the breakdown (one row per rate),
  // and a breakdown made only of some of them (a row whose own sum stands under the header of a total) is none.
  const itemRows = readItemRows(linesOfRate, moneyOfLine);
  if (itemRows !== null && itemRows.length >= 2 && totals.has(sumOf(itemRows))) {
    const itemKeys = new Set(itemRows.map((row) => keyOf([row])));
    for (const [k, rows] of solutions) if (rows.every((row) => itemKeys.has(keyOf([row])))) solutions.delete(k);
    const perRate = new Map<number, TaxLine>();
    for (const row of itemRows) {
      const before = perRate.get(row.rateBp);
      perRate.set(row.rateBp, { rateBp: row.rateBp, base: (before?.base ?? 0) + row.base, tax: (before?.tax ?? 0) + row.tax });
    }
    const merged = [...perRate.values()].sort((a, b) => a.rateBp - b.rateBp);
    solutions.set(keyOf(merged), merged);
  }
  if (solutions.size === 1) {
    const rows = [...solutions.values()][0] as readonly TaxLine[];
    return { kind: 'adds_up', gross: sumOf(rows), rows, printedNegative: totals.get(sumOf(rows))?.negative === true };
  }
  // several breakdowns, or several totals: the document does not say which is the invoice's
  if (solutions.size > 1 || totals.size !== 1) return null;
  const [gross, place] = [...totals][0] as [number, TotalPlace];
  // nothing adds up: a total may stand alone only beside a label that names the total itself
  if (!place.strong && !parking) return null;
  if (linesOfRate.size === 0 && saysZeroTax(ctx.text, hasTaxNote)) {
    return { kind: 'zero_rate', gross, rows: [{ rateBp: 0, base: gross, tax: 0 }], printedNegative: place.negative };
  }
  return { kind: 'lone_total', gross, rows: [], printedNegative: place.negative };
}

/**
 * Recognised text only (ADR-0060 slice 4): when nothing else is confirmed and exactly one distinct amount of money (two decimals, above zero) stands on the
 * whole document, it is the gross: there is nothing else it could be. The same count as the model path's rule of the only amount (`moneyAmounts`).
 * A printed minus says nothing here: it stands on a slip that shows a debit of the payer's account, not only on a credit (measured: 11 of 77 on the development
 * split, all of them expenses). The amount is negative only when the document calls itself a credit note.
 */
export function readOnlyAmount(ctx: TextContext): AmountReading | null {
  const distinct = moneyAmounts(ctx.lines.map((line) => line.text));
  if (distinct.size !== 1) return null;
  const gross = [...distinct][0] as number;
  return { kind: 'only_amount', gross, rows: [], printedNegative: false };
}
