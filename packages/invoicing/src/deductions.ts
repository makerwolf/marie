/**
 * The arithmetic of advance and final invoices (ADR-0023), in integer minor units and free of persistence:
 *
 *   - what was received on an advance invoice, per tax rate (`receivedByRate`): the posted payments less the posted refunds, each as it was allocated to the
 *     lines of the advance invoice, added up by the rate of the line;
 *   - how a deduction is spread over the lines of the final invoice that have the same rate (`spreadDeductions`): net and tax each in proportion to what is left of
 *     the lines, largest remainder, ties to the earlier line, so the result is deterministic and a line never gives more than it has;
 *   - what is left of a line once the deductions are taken (`lineDeductions`), which is what a payment of the final invoice splits.
 *
 * Where a deduction cannot be taken it is reported as a problem instead of being computed (`deduction_rate_not_in_lines`, `deduction_exceeds_lines`).
 */
import { apportion } from '@marie/core';
import type { DeductionAllocationLine, DocumentLineRecord, DocumentPayment } from './repository.js';

export interface RateAmount {
  readonly taxCodeKey: string;
  readonly rateBp: number;
  readonly net: number;
  readonly tax: number;
}

/** What was received on an advance invoice: posted payments less posted refunds, per tax code and rate of the advance invoice's lines. */
export function receivedByRate(lines: readonly Pick<DocumentLineRecord, 'position' | 'taxCodeKey' | 'rateBp'>[], payments: readonly Pick<DocumentPayment, 'state' | 'allocation'>[]): RateAmount[] {
  const rateOf = new Map(lines.map((line) => [line.position, { taxCodeKey: line.taxCodeKey, rateBp: line.rateBp }]));
  const byRate = new Map<string, { taxCodeKey: string; rateBp: number; net: number; tax: number }>();
  for (const payment of payments) {
    if (payment.state !== 'posted') continue;
    for (const part of payment.allocation) {
      const info = rateOf.get(part.position);
      if (info === undefined) continue;
      const key = `${info.taxCodeKey}|${info.rateBp}`;
      const entry = byRate.get(key) ?? { taxCodeKey: info.taxCodeKey, rateBp: info.rateBp, net: 0, tax: 0 };
      entry.net += part.net;
      entry.tax += part.tax;
      byRate.set(key, entry);
    }
  }
  return [...byRate.values()]
    .filter((amount) => amount.net !== 0 || amount.tax !== 0)
    .sort((a, b) => a.rateBp - b.rateBp || (a.taxCodeKey < b.taxCodeKey ? -1 : a.taxCodeKey > b.taxCodeKey ? 1 : 0));
}

export interface DeductionRowInput extends RateAmount {
  readonly advanceDocumentId: string;
}

export interface DeductionRow extends DeductionRowInput {
  readonly allocation: readonly DeductionAllocationLine[];
}

export type DeductionProblemCode = 'deduction_rate_not_in_lines' | 'deduction_exceeds_lines' | 'deduction_amount_too_large' | 'advance_nothing_left';

export interface DeductionProblem {
  readonly code: DeductionProblemCode;
  readonly advanceDocumentId: string;
  readonly taxCodeKey: string;
  readonly rateBp: number;
  readonly message: string;
  /** For `deduction_exceeds_lines`: what was received and what the lines at that tax code and rate still hold (minor units). For `deduction_amount_too_large`: the amount asked for (`net`) and what could be taken (`netLeft`), gross, in `net` and `netLeft`, with 0 for the tax fields. */
  readonly amounts?: { readonly net: number; readonly tax: number; readonly netLeft: number; readonly taxLeft: number };
}

type FinalLine = Pick<DocumentLineRecord, 'position' | 'taxCodeKey' | 'rateBp' | 'net' | 'tax'>;

/**
 * Spreads each row over the lines of its tax code and rate, in the order of the rows: the net in proportion to what is left of the lines' net, the tax in proportion to what is
 * left of their tax. Rows that cannot be taken (no line of that tax code and rate; negative received amounts; or more than the lines hold at that tax code and rate, net or tax) are left out of `rows` and reported.
 */
export function spreadDeductions(lines: readonly FinalLine[], inputs: readonly DeductionRowInput[]): { readonly rows: readonly DeductionRow[]; readonly problems: readonly DeductionProblem[] } {
  const left = new Map(lines.map((line) => [line.position, { net: line.net, tax: line.tax }]));
  const rows: DeductionRow[] = [];
  const problems: DeductionProblem[] = [];
  for (const input of inputs) {
    const atRate = lines.filter((line) => line.taxCodeKey === input.taxCodeKey && line.rateBp === input.rateBp);
    if (atRate.length === 0) {
      problems.push({
        code: 'deduction_rate_not_in_lines',
        advanceDocumentId: input.advanceDocumentId,
        taxCodeKey: input.taxCodeKey,
        rateBp: input.rateBp,
        message: `What was received on an advance invoice was taxed at ${rateText(input.rateBp)} (${input.taxCodeKey}), and no line of the final invoice has that tax code and rate. A change of the tax code or rate between the advance and the supply is not handled.`,
      });
      continue;
    }
    const netLeft = atRate.map((line) => (left.get(line.position) as { net: number }).net);
    const taxLeft = atRate.map((line) => (left.get(line.position) as { tax: number }).tax);
    const totalNetLeft = netLeft.reduce((a, b) => a + b, 0);
    const totalTaxLeft = taxLeft.reduce((a, b) => a + b, 0);
    if (input.net < 0 || input.tax < 0 || input.net > totalNetLeft || input.tax > totalTaxLeft) {
      problems.push({
        code: 'deduction_exceeds_lines',
        advanceDocumentId: input.advanceDocumentId,
        taxCodeKey: input.taxCodeKey,
        rateBp: input.rateBp,
        amounts: { net: input.net, tax: input.tax, netLeft: totalNetLeft, taxLeft: totalTaxLeft },
        message: `What was received at ${rateText(input.rateBp)} (${input.taxCodeKey}, net ${input.net}, tax ${input.tax}) cannot be deducted from the lines of the final invoice at that tax code and rate (net ${totalNetLeft}, tax ${totalTaxLeft}).`,
      });
      continue;
    }
    const netWeights = netLeft.map((value) => Math.max(0, value));
    const taxWeights = taxLeft.map((value) => Math.max(0, value));
    const netParts = apportion(input.net, netWeights);
    const taxParts = apportion(input.tax, taxWeights);
    const allocation: DeductionAllocationLine[] = [];
    atRate.forEach((line, index) => {
      const net = netParts[index] as number;
      const tax = taxParts[index] as number;
      if (net === 0 && tax === 0) return;
      const rest = left.get(line.position) as { net: number; tax: number };
      left.set(line.position, { net: rest.net - net, tax: rest.tax - tax });
      allocation.push({ position: line.position, net, tax });
    });
    rows.push({ ...input, allocation });
  }
  return { rows, problems };
}

const rateText = (rateBp: number): string => `${(rateBp / 100).toString().replace('.', ',')} %`;

/** What the deductions take of each line, by position. */
export function lineDeductions(rows: readonly { readonly allocation: readonly DeductionAllocationLine[] }[]): Map<number, { net: number; tax: number }> {
  const byPosition = new Map<number, { net: number; tax: number }>();
  for (const row of rows) {
    for (const part of row.allocation) {
      const entry = byPosition.get(part.position) ?? { net: 0, tax: 0 };
      entry.net += part.net;
      entry.tax += part.tax;
      byPosition.set(part.position, entry);
    }
  }
  return byPosition;
}

/** The gross of all deductions. */
export const deductedGross = (rows: readonly { readonly net: number; readonly tax: number }[]): number => rows.reduce((sum, row) => sum + row.net + row.tax, 0);

// ---------------------------------------------------------------------------------------------------------------
// What is left of an advance invoice and how an amount is taken from it (ADR-0047, section 6)
// ---------------------------------------------------------------------------------------------------------------

const rateKey = (row: { readonly taxCodeKey: string; readonly rateBp: number }): string => `${row.taxCodeKey}|${row.rateBp}`;
const byRateOrder = (a: RateAmount, b: RateAmount): number => a.rateBp - b.rateBp || (a.taxCodeKey < b.taxCodeKey ? -1 : a.taxCodeKey > b.taxCodeKey ? 1 : 0);

/**
 * What is left of an advance invoice per tax code and rate: what was received (`receivedByRate`) less what the issued, not cancelled invoices have deducted already.
 * Rows with nothing left are not listed. A row never goes below zero: the database refuses a state in which more was deducted than received, so a negative
 * difference is only a sign of a refund that the rules above never allow, and it counts as nothing left.
 */
export function leftByRate(received: readonly RateAmount[], deducted: readonly RateAmount[]): RateAmount[] {
  const taken = new Map<string, { net: number; tax: number }>();
  for (const row of deducted) {
    const entry = taken.get(rateKey(row)) ?? { net: 0, tax: 0 };
    entry.net += row.net;
    entry.tax += row.tax;
    taken.set(rateKey(row), entry);
  }
  return received
    .map((row) => {
      const used = taken.get(rateKey(row)) ?? { net: 0, tax: 0 };
      return { taxCodeKey: row.taxCodeKey, rateBp: row.rateBp, net: Math.max(0, row.net - used.net), tax: Math.max(0, row.tax - used.tax) };
    })
    .filter((row) => row.net > 0 || row.tax > 0)
    .sort(byRateOrder);
}

/** Whether what was received is less than what was deducted at some tax code and rate (net or tax; a tax code and rate with nothing received counts as 0). */
export function receivedBelow(received: readonly RateAmount[], deducted: readonly RateAmount[]): boolean {
  const have = new Map(received.map((row) => [rateKey(row), row] as const));
  const need = new Map<string, { net: number; tax: number }>();
  for (const row of deducted) {
    const entry = need.get(rateKey(row)) ?? { net: 0, tax: 0 };
    entry.net += row.net;
    entry.tax += row.tax;
    need.set(rateKey(row), entry);
  }
  return [...need.entries()].some(([key, wanted]) => (have.get(key)?.net ?? 0) < wanted.net || (have.get(key)?.tax ?? 0) < wanted.tax);
}

/** What one advance invoice contributes to an invoice that deducts: what is left of it, and optionally the gross amount the person wants taken (absent: all that is left). */
export interface DeductionRequest {
  readonly advanceDocumentId: string;
  readonly left: readonly RateAmount[];
  readonly amount?: number | undefined;
}

/** The tax share of a gross part of a row: `part * tax / gross` rounded half up, in exact integer arithmetic. */
function taxShare(part: number, tax: number, gross: number): number {
  return Number((2n * BigInt(part) * BigInt(tax) + BigInt(gross)) / (2n * BigInt(gross)));
}

/**
 * Turns the requests into the rows to spread over the lines, in the order of the requests.
 *
 *   - Without an amount a request takes all that is left of its advance invoice, every tax code and rate (a rate that no line has is then a problem of `spreadDeductions`).
 *   - With an amount it takes from what is left in the order rate, tax code, only at the tax codes and rates the lines have, each limited by what the lines of that
 *     tax code and rate still hold (net and tax), until the amount is reached. Within one tax code and rate the tax is the share of the tax left (rounded half up) and
 *     the net is the rest; a part that takes all that is left there takes its net and tax exactly. An amount that cannot be taken in full is a problem
 *     (`deduction_amount_too_large`), never a smaller deduction.
 *   - An advance invoice with nothing left is a problem of its own (`advance_nothing_left`) when `refuseNothingLeft` is set (an invoice that is not a final invoice).
 */
export function takeDeductions(
  lines: readonly FinalLine[],
  requests: readonly DeductionRequest[],
  options: { readonly refuseNothingLeft: boolean },
): { readonly rows: readonly DeductionRowInput[]; readonly problems: readonly DeductionProblem[] } {
  // what the lines hold per tax code and rate, less what the rows taken so far will take of it
  const room = new Map<string, { net: number; tax: number }>();
  for (const line of lines) {
    const entry = room.get(rateKey(line)) ?? { net: 0, tax: 0 };
    entry.net += line.net;
    entry.tax += line.tax;
    room.set(rateKey(line), entry);
  }
  const rows: DeductionRowInput[] = [];
  const problems: DeductionProblem[] = [];
  const consume = (row: RateAmount): void => {
    const entry = room.get(rateKey(row));
    if (entry !== undefined) room.set(rateKey(row), { net: entry.net - row.net, tax: entry.tax - row.tax });
  };
  for (const request of requests) {
    const left = [...request.left].filter((row) => row.net > 0 || row.tax > 0).sort(byRateOrder);
    if (left.length === 0) {
      if (options.refuseNothingLeft) {
        problems.push({ code: 'advance_nothing_left', advanceDocumentId: request.advanceDocumentId, taxCodeKey: '', rateBp: 0, message: 'Nothing is left of this advance invoice: what was received on it is deducted already.' });
      }
      continue;
    }
    if (request.amount === undefined) {
      for (const row of left) {
        rows.push({ advanceDocumentId: request.advanceDocumentId, ...row });
        consume(row);
      }
      continue;
    }
    let remaining = request.amount;
    for (const row of left) {
      if (remaining <= 0) break;
      const free = room.get(rateKey(row));
      if (free === undefined) continue; // no line of this tax code and rate: skipped when an amount is given
      const leftGross = row.net + row.tax;
      const fits = (part: number): { net: number; tax: number } | null => {
        const tax = part === leftGross ? row.tax : taxShare(part, row.tax, leftGross);
        const net = part - tax;
        return net >= 0 && tax >= 0 && net <= row.net && tax <= row.tax && net <= Math.max(0, free.net) && tax <= Math.max(0, free.tax) ? { net, tax } : null;
      };
      // the largest part not above what is wanted and what is left that the lines can take (the share function is monotone, so a binary search finds it)
      let high = Math.min(remaining, leftGross);
      let part = 0;
      if (fits(high) !== null) part = high;
      else {
        let low = 0;
        while (low < high) {
          const middle = Math.ceil((low + high) / 2);
          if (fits(middle) !== null) low = middle;
          else high = middle - 1;
        }
        part = low;
      }
      const taken = part === 0 ? null : fits(part);
      if (taken === null) continue;
      const entry: DeductionRowInput = { advanceDocumentId: request.advanceDocumentId, taxCodeKey: row.taxCodeKey, rateBp: row.rateBp, net: taken.net, tax: taken.tax };
      rows.push(entry);
      consume(entry);
      remaining -= part;
    }
    if (remaining > 0) {
      problems.push({
        code: 'deduction_amount_too_large',
        advanceDocumentId: request.advanceDocumentId,
        taxCodeKey: '',
        rateBp: 0,
        amounts: { net: request.amount, tax: 0, netLeft: request.amount - remaining, taxLeft: 0 },
        message: `${request.amount} minor units were asked to be deducted, but only ${request.amount - remaining} can be taken: what is left of the advance invoice at the tax codes and rates of this invoice, within what those lines still hold.`,
      });
    }
  }
  return { rows, problems };
}
