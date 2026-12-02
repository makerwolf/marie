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
  readonly rateBp: number;
  readonly net: number;
  readonly tax: number;
}

/** What was received on an advance invoice: posted payments less posted refunds, per rate of the advance invoice's lines (ascending). */
export function receivedByRate(lines: readonly Pick<DocumentLineRecord, 'position' | 'rateBp'>[], payments: readonly Pick<DocumentPayment, 'state' | 'allocation'>[]): RateAmount[] {
  const rateOf = new Map(lines.map((line) => [line.position, line.rateBp]));
  const byRate = new Map<number, { net: number; tax: number }>();
  for (const payment of payments) {
    if (payment.state !== 'posted') continue;
    for (const part of payment.allocation) {
      const rateBp = rateOf.get(part.position);
      if (rateBp === undefined) continue;
      const entry = byRate.get(rateBp) ?? { net: 0, tax: 0 };
      entry.net += part.net;
      entry.tax += part.tax;
      byRate.set(rateBp, entry);
    }
  }
  return [...byRate.entries()]
    .filter(([, amount]) => amount.net !== 0 || amount.tax !== 0)
    .sort(([a], [b]) => a - b)
    .map(([rateBp, amount]) => ({ rateBp, net: amount.net, tax: amount.tax }));
}

export interface DeductionRowInput extends RateAmount {
  readonly advanceDocumentId: string;
}

export interface DeductionRow extends DeductionRowInput {
  readonly allocation: readonly DeductionAllocationLine[];
}

export type DeductionProblemCode = 'deduction_rate_not_in_lines' | 'deduction_exceeds_lines';

export interface DeductionProblem {
  readonly code: DeductionProblemCode;
  readonly advanceDocumentId: string;
  readonly rateBp: number;
  readonly message: string;
  /** For `deduction_exceeds_lines`: what was received and what the lines at that rate still hold (minor units). */
  readonly amounts?: { readonly net: number; readonly tax: number; readonly netLeft: number; readonly taxLeft: number };
}

type FinalLine = Pick<DocumentLineRecord, 'position' | 'rateBp' | 'net' | 'tax'>;

/**
 * Spreads each row over the lines of its rate, in the order of the rows: the net in proportion to what is left of the lines' net, the tax in proportion to what is
 * left of their tax. Rows that cannot be taken (no line of the rate; more than the lines hold at that rate, net or tax) are left out of `rows` and reported.
 */
export function spreadDeductions(lines: readonly FinalLine[], inputs: readonly DeductionRowInput[]): { readonly rows: readonly DeductionRow[]; readonly problems: readonly DeductionProblem[] } {
  const left = new Map(lines.map((line) => [line.position, { net: line.net, tax: line.tax }]));
  const rows: DeductionRow[] = [];
  const problems: DeductionProblem[] = [];
  for (const input of inputs) {
    const atRate = lines.filter((line) => line.rateBp === input.rateBp);
    if (atRate.length === 0) {
      problems.push({
        code: 'deduction_rate_not_in_lines',
        advanceDocumentId: input.advanceDocumentId,
        rateBp: input.rateBp,
        message: `What was received on an advance invoice was taxed at ${rateText(input.rateBp)}, and no line of the final invoice has that rate. A change of the rate between the advance and the supply is not handled.`,
      });
      continue;
    }
    const netLeft = atRate.map((line) => (left.get(line.position) as { net: number }).net);
    const taxLeft = atRate.map((line) => (left.get(line.position) as { tax: number }).tax);
    if (input.net > netLeft.reduce((a, b) => a + b, 0) || input.tax > taxLeft.reduce((a, b) => a + b, 0)) {
      problems.push({
        code: 'deduction_exceeds_lines',
        advanceDocumentId: input.advanceDocumentId,
        rateBp: input.rateBp,
        amounts: { net: input.net, tax: input.tax, netLeft: netLeft.reduce((a, b) => a + b, 0), taxLeft: taxLeft.reduce((a, b) => a + b, 0) },
        message: `What was received at ${rateText(input.rateBp)} (net ${input.net}, tax ${input.tax}) is more than the lines of the final invoice at that rate still hold (net ${netLeft.reduce((a, b) => a + b, 0)}, tax ${taxLeft.reduce((a, b) => a + b, 0)}).`,
      });
      continue;
    }
    const netParts = apportion(input.net, netLeft);
    const taxParts = apportion(input.tax, taxLeft);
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
