/**
 * Amount text handling and the automatic calculation of the review form, in one
 * place for server and page.
 *
 * Everything lives inside ONE self-contained factory function (`createMoneyKit`,
 * no imports, no template literals). The server calls it directly (`kit`); the
 * page receives the very same function text (`KIT_SOURCE`, from
 * `Function.prototype.toString`) and calls it in the browser. So there is a single
 * implementation, not two that could drift apart; a test evaluates the shipped
 * text and compares it with the module.
 *
 * Money is integers in minor units, rates are integers in basis points
 * (2000 = 20 %). Division rounds half away from zero. BigInt carries the
 * intermediate products, so no float and no overflow is involved.
 */

/** How a typed amount is to be read. */
export type AmountMode = 'gross' | 'net';

/**
 * One tax line as the page holds it (and sends it): text as typed, plus which of the
 * linked pair (rate, tax) was typed. The text of a side that is not typed is ignored
 * (it is only a display of the calculation).
 */
export interface LineInput {
  readonly amount: string;
  readonly mode: AmountMode;
  readonly rate: string;
  readonly rateTyped: boolean;
  readonly tax: string;
  readonly taxTyped: boolean;
}

export interface LineEval {
  /** Nothing typed at all: such a line is dropped when saving. */
  readonly blank: boolean;
  /** Amount and rate and tax are known and nothing is wrong. */
  readonly complete: boolean;
  /** Error codes per field. `rateOrTax` is reported on both fields of the pair. */
  readonly errors: { readonly amount?: string; readonly rate?: string; readonly tax?: string };
  /** In basis points / cents; null while not known. */
  readonly rateBp: number | null;
  readonly base: number | null;
  readonly tax: number | null;
  readonly gross: number | null;
  /** The effective typed sides (non-empty, parseable). */
  readonly rateTyped: boolean;
  readonly taxTyped: boolean;
  /** Set when a calculated rate was snapped to a whole percent: the unsnapped rate in bp (two decimals of a percent). */
  readonly snappedFromBp: number | null;
  /** Which row values were calculated, not typed (only when complete). */
  readonly derived: readonly ('base' | 'rate' | 'tax')[];
}

export interface TotalsText {
  readonly net: string;
  readonly tax: string;
  readonly gross: string;
}

export interface BlockEval {
  readonly lines: readonly LineEval[];
  /** Complete lines in order, as the truth's breakdown rows (the row index of `derived`). */
  readonly rows: readonly { readonly rateBp: number; readonly base: number; readonly tax: number }[];
  /** Index (into the input lines) of the first line with an error, with its field; null when none. */
  readonly firstError: { readonly line: number; readonly row: number; readonly column: 'amount' | 'rate' | 'tax'; readonly code: string } | null;
  /** Errors of the printed-total inputs. */
  readonly overrideErrors: { readonly net?: string; readonly tax?: string; readonly gross?: string };
  /** Sums of the complete lines; null when there is none. */
  readonly sums: { readonly net: number; readonly tax: number; readonly gross: number } | null;
  /** What is stored: the typed override where given, else the sum. Null without a complete line. */
  readonly totals: { readonly net: number; readonly tax: number; readonly gross: number } | null;
  /** Typed total minus sum, per total (0 when equal or not given). */
  readonly overrideDiff: { readonly net: number; readonly tax: number; readonly gross: number };
  /** Tax per rate (rates in order of first appearance). */
  readonly perRate: readonly { readonly rateBp: number; readonly tax: number }[];
  /** Calculated values as paths of the truth. */
  readonly derived: readonly string[];
  /** No line has an error and there is at least one complete line. */
  readonly ok: boolean;
}

/** The stored truth's amounts, as the page needs them to show a document. Unlabelled values are null / empty. */
export interface StoredAmounts {
  readonly checked: boolean;
  readonly net: number | null;
  readonly tax: number | null;
  readonly gross: number | null;
  readonly rows: readonly { readonly rateBp: number; readonly base: number; readonly tax: number }[];
  /** `derivedFields` of an earlier review of this document, if any. */
  readonly derivedFields: readonly string[];
}

export interface LoadedAmounts {
  readonly lines: readonly LineInput[];
  /** Printed totals that differ from the sums of the rows: the override opens, with the differing totals filled in. */
  readonly override: { readonly open: boolean; readonly net: string; readonly tax: string; readonly gross: string };
}

export type AmountParse = { readonly ok: true; readonly value: number } | { readonly ok: false; readonly code: string };

export interface MoneyKit {
  parseAmount(text: string): AmountParse;
  parseRate(text: string): AmountParse;
  formatAmount(cents: number): string;
  formatRate(bp: number): string;
  evalLine(line: LineInput): LineEval;
  evalBlock(input: { readonly lines: readonly LineInput[]; readonly override?: TotalsText | undefined }): BlockEval;
  linesFromStored(stored: StoredAmounts, mode: AmountMode): LoadedAmounts;
}

// eslint-disable-next-line max-lines-per-function
export function createMoneyKit(): MoneyKit {
  type Parsed = { ok: true; value: number } | { ok: false; code: string };
  const ok = (value: number): Parsed => ({ ok: true, value });
  const fail = (code: string): Parsed => ({ ok: false, code });
  const pad2 = (n: number): string => String(n).padStart(2, '0');

  // ---- text <-> integers ----

  function finishAmount(negative: boolean, integerText: string, fraction: string, thousands: string | null): Parsed {
    let digits = integerText;
    if (thousands !== null) {
      const groups = integerText.split(thousands);
      const first = groups[0] as string;
      const rest = groups.slice(1);
      if (first.length < 1 || first.length > 3 || rest.some((g) => g.length !== 3)) return fail('invalidAmount');
      digits = groups.join('');
    }
    if (!/^\d+$/.test(digits)) return fail('invalidAmount');
    const cents = Number(digits) * 100 + Number(fraction.padEnd(2, '0'));
    if (!Number.isSafeInteger(cents)) return fail('invalidAmount');
    return ok(negative && cents !== 0 ? -cents : cents);
  }

  /** "12,50", "12.50", "1.234,56", "1,234.56", "-3,5", "12" (= 12,00). Integer arithmetic only; never a float. */
  function parseAmount(text: string): Parsed {
    const cleaned = text.replace(/[\s €]/g, '').replace(/EUR$/i, '');
    const match = /^([+-])?(\d[\d.,]*)$/.exec(cleaned);
    if (match === null) return fail('invalidAmount');
    const negative = match[1] === '-';
    const body = match[2] as string;
    const decimalAt = Math.max(body.lastIndexOf('.'), body.lastIndexOf(','));
    if (decimalAt < 0) return finishAmount(negative, body, '', null);
    const separator = body[decimalAt] as string;
    const other = separator === '.' ? ',' : '.';
    const before = body.slice(0, decimalAt);
    const after = body.slice(decimalAt + 1);
    const hasOther = body.includes(other);
    if (before.includes(separator)) {
      // "1.234.567": the separator is a thousands separator and there are no cents.
      return hasOther ? fail('invalidAmount') : finishAmount(negative, body, '', separator);
    }
    if (!hasOther && after.length === 3) return fail('ambiguousAmount');
    if (after.length < 1 || after.length > 2) return fail('invalidAmount');
    return finishAmount(negative, before, after, hasOther ? other : null);
  }

  /** "20", "7,5", "20 %" to basis points. */
  function parseRate(text: string): Parsed {
    const match = /^(\d{1,3})(?:[.,](\d{1,2}))?$/.exec(text.replace(/[\s %]/g, ''));
    if (match === null) return fail('invalidRate');
    const bp = Number(match[1]) * 100 + Number((match[2] ?? '').padEnd(2, '0'));
    return bp > 10000 ? fail('invalidRate') : ok(bp);
  }

  function formatAmount(cents: number): string {
    const abs = Math.abs(cents);
    return (cents < 0 ? '-' : '') + String(Math.trunc(abs / 100)) + ',' + pad2(abs % 100);
  }

  function formatRate(bp: number): string {
    const whole = Math.trunc(bp / 100);
    const frac = bp % 100;
    return frac === 0 ? String(whole) : String(whole) + ',' + pad2(frac).replace(/0$/, '');
  }

  // ---- arithmetic ----

  /** n / d rounded half away from zero, as a BigInt. d must not be 0. */
  function divRound(n: bigint, d: bigint): bigint {
    const negative = n < 0n !== d < 0n;
    const an = n < 0n ? -n : n;
    const ad = d < 0n ? -d : d;
    const q = (2n * an + ad) / (2n * ad);
    return negative ? -q : q;
  }
  const big = (n: number): bigint => BigInt(n);
  /** Back to a number; null when the result is not a safe integer. */
  function safe(n: bigint): number | null {
    const x = Number(n);
    return Number.isSafeInteger(x) ? x : null;
  }

  /**
   * The rate in basis points from net and tax, as printed amounts. Rounded to one
   * decimal percent (10 bp). Snapped to a whole percent when within 0.15 percentage
   * points of it AND that whole rate reproduces the printed tax from the net
   * (receipts print rounded amounts, so 19.98 % means 20 %; 4.9 % stays 4.9 % when
   * 5 % would give another tax). snappedFromBp carries the unsnapped rate (two
   * decimals of a percent) whenever the result differs from it.
   */
  function rateFrom(net: number, tax: number): { rate: number; snappedFromBp: number | null } | null {
    if (net === 0) return null;
    const rawTimes = big(tax) * 10000n; // raw rate in bp = rawTimes / net
    const raw2 = divRound(rawTimes, big(net)); // bp, two decimals of a percent
    if (raw2 < 0n || raw2 > 10000n) return null;
    let rate = divRound(rawTimes, big(net) * 10n) * 10n; // one decimal percent
    const whole = divRound(rawTimes, big(net) * 100n) * 100n;
    const deviation = rawTimes - whole * big(net); // (raw - whole) * net
    const absDeviation = deviation < 0n ? -deviation : deviation;
    const absNet = big(net) < 0n ? -big(net) : big(net);
    if (absDeviation <= 15n * absNet && divRound(big(net) * whole, 10000n) === big(tax)) rate = whole;
    const result = safe(rate);
    const snappedFrom = safe(raw2);
    if (result === null || snappedFrom === null) return null;
    return { rate: result, snappedFromBp: snappedFrom === result ? null : snappedFrom };
  }

  // ---- the line model: one typed amount, how to read it, and one of the linked pair (rate, tax) ----

  type LineErrors = { amount?: string; rate?: string; tax?: string };

  /** The row values one line stands for. The typed side of the pair is authoritative; the other one is calculated. */
  function evalLine(line: LineInput): LineEval {
    const amountText = line.amount.trim();
    const rateIn = line.rateTyped && line.rate.trim() !== '';
    const taxIn = line.taxTyped && line.tax.trim() !== '';
    const blank = amountText === '' && !rateIn && !taxIn;
    const errors: LineErrors = {};
    let amount: number | null = null;
    let typedRate: number | null = null;
    let typedTax: number | null = null;
    if (amountText !== '') {
      const p = parseAmount(amountText);
      if (p.ok) amount = p.value;
      else errors.amount = p.code;
    }
    if (rateIn) {
      const p = parseRate(line.rate.trim());
      if (p.ok) typedRate = p.value;
      else errors.rate = p.code;
    }
    if (taxIn) {
      const p = parseAmount(line.tax.trim());
      if (p.ok) typedTax = p.value;
      else errors.tax = p.code;
    }
    if (!blank) {
      if (amountText === '') errors.amount = 'required';
      if (!rateIn && !taxIn) {
        errors.rate = 'rateOrTax';
        errors.tax = 'rateOrTax';
      }
    }
    let base: number | null = null;
    let tax: number | null = null;
    let rate: number | null = null;
    let snappedFromBp: number | null = null;
    if (amount !== null) {
      if (taxIn && typedTax !== null) {
        // The typed tax is authoritative; the amount is read as net or gross.
        tax = typedTax;
        base = line.mode === 'gross' ? safe(big(amount) - big(typedTax)) : amount;
        if (rateIn) rate = typedRate;
        else if (base !== null) {
          const found = rateFrom(base, typedTax);
          if (found !== null) {
            rate = found.rate;
            snappedFromBp = found.snappedFromBp;
          }
        }
      } else if (!taxIn && typedRate !== null) {
        rate = typedRate;
        if (line.mode === 'net') {
          base = amount;
          tax = safe(divRound(big(amount) * big(typedRate), 10000n));
        } else {
          base = safe(divRound(big(amount) * 10000n, 10000n + big(typedRate)));
          tax = base === null ? null : safe(big(amount) - big(base));
        }
      }
      if (base === null && tax !== null && errors.amount === undefined) errors.amount = 'invalidAmount';
    }
    const gross = base !== null && tax !== null ? safe(big(base) + big(tax)) : null;
    if (!blank && errors.amount === undefined && errors.rate === undefined && errors.tax === undefined && rate === null) errors.rate = 'rateUnknown';
    const complete = !blank && errors.amount === undefined && errors.rate === undefined && errors.tax === undefined && rate !== null && base !== null && tax !== null && gross !== null;
    const derived: ('base' | 'rate' | 'tax')[] = [];
    if (complete) {
      if (line.mode === 'gross') derived.push('base');
      if (!rateIn) derived.push('rate');
      if (!taxIn) derived.push('tax');
    }
    return { blank, complete, errors, rateBp: rate, base, tax, gross, rateTyped: rateIn, taxTyped: taxIn, snappedFromBp, derived };
  }

  function sumOf(values: readonly number[]): number | null {
    let total = 0n;
    for (const value of values) total += big(value);
    return safe(total);
  }

  /** All lines of the block: the rows, the totals (sums, or the printed totals where given), and what was calculated. */
  function evalBlock(input: { readonly lines: readonly LineInput[]; readonly override?: TotalsText | undefined }): BlockEval {
    const lines = input.lines.map(evalLine);
    const rows: { rateBp: number; base: number; tax: number }[] = [];
    const completeLines: LineInput[] = [];
    const completeEvals: LineEval[] = [];
    const derived: string[] = [];
    let firstError: BlockEval['firstError'] = null;
    let kept = 0;
    for (const [i, ev] of lines.entries()) {
      if (ev.blank) continue;
      if (firstError === null) {
        const column = (['amount', 'rate', 'tax'] as const).find((c) => ev.errors[c] !== undefined);
        if (column !== undefined) firstError = { line: i, row: kept, column, code: ev.errors[column] as string };
      }
      kept++;
      if (ev.complete) {
        const index = rows.length;
        rows.push({ rateBp: ev.rateBp as number, base: ev.base as number, tax: ev.tax as number });
        completeLines.push(input.lines[i] as LineInput);
        completeEvals.push(ev);
        for (const d of ev.derived) derived.push('taxBreakdown[' + String(index) + '].' + (d === 'rate' ? 'rateBp' : d));
      }
    }
    const overrideErrors: { net?: string; tax?: string; gross?: string } = {};
    const printed: { net?: number; tax?: number; gross?: number } = {};
    for (const key of ['net', 'tax', 'gross'] as const) {
      const text = (input.override === undefined ? '' : input.override[key]).trim();
      if (text === '') continue;
      const p = parseAmount(text);
      if (p.ok) printed[key] = p.value;
      else overrideErrors[key] = p.code;
    }
    const net = sumOf(rows.map((r) => r.base));
    const tax = sumOf(rows.map((r) => r.tax));
    const gross = sumOf(rows.map((r) => r.base + r.tax));
    const sums = rows.length > 0 && net !== null && tax !== null && gross !== null ? { net, tax, gross } : null;
    const totals = sums === null ? null : { net: printed.net ?? sums.net, tax: printed.tax ?? sums.tax, gross: printed.gross ?? sums.gross };
    const diff = (key: 'net' | 'tax' | 'gross'): number => (sums === null || totals === null ? 0 : totals[key] - sums[key]);
    const perRate: { rateBp: number; tax: number }[] = [];
    for (const row of rows) {
      const found = perRate.find((p) => p.rateBp === row.rateBp);
      if (found === undefined) perRate.push({ rateBp: row.rateBp, tax: row.tax });
      else found.tax += row.tax;
    }
    if (rows.length > 0) {
      // A total counts as read from the document when every line was typed that way, or when the printed total was typed.
      if (printed.gross === undefined && !completeLines.every((l) => l.mode === 'gross')) derived.push('gross');
      if (printed.net === undefined && !completeLines.every((l) => l.mode === 'net')) derived.push('net');
      if (printed.tax === undefined && !completeEvals.every((e) => e.taxTyped)) derived.push('tax');
    }
    const ok = firstError === null && Object.keys(overrideErrors).length === 0 && rows.length > 0 && sums !== null;
    return { lines, rows, firstError, overrideErrors, sums, totals, overrideDiff: { net: diff('net'), tax: diff('tax'), gross: diff('gross') }, perRate, derived, ok };
  }

  /**
   * The inverse: lines for a stored document. One line per stored row, shown in the given mode; amount and rate count as typed,
   * the stored tax only when it differs from what rate and amount give (or when an earlier review's derivedFields
   * say which side was typed). Whatever the choice, the line gives back exactly the stored row (checked; otherwise
   * both sides count as typed). A document without rows but with a gross total gets one line with that amount.
   */
  function linesFromStored(stored: StoredAmounts, mode: AmountMode): LoadedAmounts {
    const lines: LineInput[] = [];
    const hints = new Set(stored.derivedFields);
    stored.rows.forEach((row, i) => {
      const read = safe(big(row.base) + big(row.tax));
      const amount = mode === 'gross' && read !== null ? read : row.base;
      const effectiveMode: AmountMode = mode === 'gross' && read !== null ? 'gross' : 'net';
      const make = (rateTyped: boolean, taxTyped: boolean): LineInput => ({ amount: formatAmount(amount), mode: effectiveMode, rate: formatRate(row.rateBp), rateTyped, tax: formatAmount(row.tax), taxTyped });
      const derivedRate = hints.has('taxBreakdown[' + String(i) + '].rateBp');
      const derivedTax = hints.has('taxBreakdown[' + String(i) + '].tax');
      const candidates: LineInput[] = [];
      if (derivedRate !== derivedTax) candidates.push(derivedRate ? make(false, true) : make(true, false));
      candidates.push(make(true, false), make(true, true));
      const exact = (line: LineInput): boolean => {
        const ev = evalLine(line);
        return ev.complete && ev.rateBp === row.rateBp && ev.base === row.base && ev.tax === row.tax;
      };
      lines.push(candidates.find(exact) ?? make(true, true));
    });
    if (lines.length === 0) {
      lines.push({ amount: stored.gross === null ? '' : formatAmount(stored.gross), mode: 'gross', rate: '', rateTyped: false, tax: '', taxTyped: false });
    }
    const noOverride = { open: false, net: '', tax: '', gross: '' };
    if (stored.rows.length === 0) return { lines, override: noOverride };
    const block = evalBlock({ lines });
    const sums = block.sums;
    if (sums === null) return { lines, override: noOverride };
    // Only the totals that differ are filled in; an empty one means "the sum of the lines".
    const differing = (key: 'net' | 'tax' | 'gross'): string => (stored[key] !== null && stored[key] !== sums[key] ? formatAmount(stored[key] as number) : '');
    const override = { open: true, net: differing('net'), tax: differing('tax'), gross: differing('gross') };
    return { lines, override: override.net !== '' || override.tax !== '' || override.gross !== '' ? override : noOverride };
  }

  return { parseAmount, parseRate, formatAmount, formatRate, evalLine, evalBlock, linesFromStored };
}

export const kit: MoneyKit = createMoneyKit();

/** The factory as source text for the page: `(function createMoneyKit() {...})()` evaluates to the same kit. */
export const KIT_SOURCE = `(${createMoneyKit.toString()})()`;
