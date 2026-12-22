/**
 * From booked tax lines to the lines of a return (docs/spikes/0014-uva-report-notes.md).
 * A pure function: the country module's tax codes say which form lines a booked
 * amount feeds (`TaxCode.reportLines`); this file decides which of those lines
 * a journal line actually contributes to, and keeps every contribution so each
 * figure can be traced to the journal lines behind it.
 *
 * Rules, per tax line of a posted entry (all dates are tax point dates):
 *  - income account: the code's `output` lines;
 *  - expense account: the code's `input` lines, only if input tax was deductible
 *    for that booking;
 *  - expense with a reverse-charge or intra-community code: additionally the
 *    code's `output` lines (the tax owed), whether or not it was deductible;
 *  - the tax of an unpaid purchase (ADR-0070) sits on a liability line (`vat_payable`) with an owed code: the code's `output` lines
 *    and, if the input tax was deducted, its `input` lines;
 *  - `base` adds the stored base, `tax` the stored tax. A reversal carries the
 *    negated fields and so nets out. Zero amounts are not listed.
 *
 * Anything that cannot be placed becomes an issue, never a silent omission.
 */
import type { TaxCode, TaxReportLine } from '@marie/country-api';
import type { TaxLineRecord } from './repository.js';

export interface FormRef {
  readonly formKey: string;
  readonly formVersion: string;
}

export interface AggregationInput {
  readonly form: FormRef;
  /** Inclusive; the period the records were selected for. */
  readonly period: { readonly from: string; readonly to: string };
  readonly records: readonly TaxLineRecord[];
  /** Tax codes valid on a date. May throw for a date the country module does not cover; that counts as "not offered". */
  readonly taxCodesOn: (date: string) => readonly TaxCode[];
  /** Tried last, when no date around the line offers its code (a code that started after the line's tax point). */
  readonly fallbackDates?: readonly string[];
  /** Whether the tax profile valid on the date lets the taxpayer deduct input tax; undefined if no profile covers it. */
  readonly mayDeductInputTax: (date: string) => boolean | undefined;
}

export interface Contribution {
  readonly entryId: string;
  readonly sequenceNo: number;
  readonly entryDate: string;
  readonly entryDescription: string;
  readonly lineId: string;
  readonly position: number;
  readonly accountId: string;
  readonly accountKey: string;
  readonly taxCode: string;
  readonly taxPointDate: string;
  readonly side: TaxReportLine['side'];
  readonly amountType: TaxReportLine['amount'];
  /** What this journal line adds to the form line, minor units, signed. */
  readonly amount: number;
}

export interface AggregatedLine {
  readonly lineKey: string;
  readonly amount: number;
  readonly contributions: readonly Contribution[];
}

export type AggregationIssueCode =
  | 'unknown_tax_code'
  | 'tax_point_missing'
  | 'unsupported_account_kind'
  | 'deductibility_unclear'
  | 'deductibility_mismatch'
  | 'tax_code_resolved_off_date';

export interface AggregationIssue {
  /** `error`: the figures are incomplete or doubtful. `warning`: they are complete, but look at it. */
  readonly severity: 'error' | 'warning';
  readonly code: AggregationIssueCode;
  readonly message: string;
  readonly entryId: string;
  readonly sequenceNo: number;
  readonly lineId: string;
}

export interface Aggregation {
  /** Sorted by line key. */
  readonly lines: readonly AggregatedLine[];
  readonly issues: readonly AggregationIssue[];
}

const isReverse = (code: TaxCode): boolean => code.category === 'reverse_charge' || code.category === 'intra_community';

function unique(values: readonly (string | null)[]): string[] {
  return [...new Set(values.filter((value): value is string => value !== null))];
}

function resolve(
  record: TaxLineRecord,
  input: AggregationInput,
): { readonly code: TaxCode; readonly offDate: string | null } | undefined {
  const offered = (date: string): TaxCode | undefined => {
    try {
      return input.taxCodesOn(date).find((candidate) => candidate.key === record.taxCode);
    } catch {
      return undefined;
    }
  };
  for (const date of unique([record.taxPointDate, record.entryDate, input.period.from, input.period.to])) {
    const code = offered(date);
    if (code !== undefined) return { code, offDate: null };
  }
  for (const date of input.fallbackDates ?? []) {
    const code = offered(date);
    if (code !== undefined) return { code, offDate: date };
  }
  return undefined;
}

/**
 * Whether the input tax of an expense line was deducted. What was posted is the
 * evidence: a deductible line in the base currency carries the net on the category
 * account, one that is not carries net plus tax (`posting.ts`), so the stored amount
 * tells. On a foreign-currency line (ADR-0026) the category amount is the payment
 * share rather than the VAT base, so evidence comes from whether the entry moved
 * the `vat_input` account (`entryHasInputVat`). The scheme of the entry date and the
 * code's flag are the rule that produced it; where the two disagree the stored
 * evidence wins and the entry is reported.
 */
function deductible(record: TaxLineRecord, code: TaxCode, input: AggregationInput): { value: boolean; issue?: AggregationIssue } {
  const scheme = input.mayDeductInputTax(record.entryDate);
  const byRule = scheme === undefined ? undefined : scheme && (code.inputDeductible ?? true);
  // On a line of tax booked before the payment (a liability line) the amount is the tax itself and tells nothing either.
  const foreign = (record.originalCurrency !== undefined && record.originalCurrency !== null) || record.accountKind === 'liability';
  let stored: boolean | undefined;
  if (foreign) {
    if (record.taxAmount === 0) {
      stored = undefined;
    } else if (record.entryHasInputVat === false) {
      stored = false;
    } else if (record.entryHasInputVat === true) {
      stored = scheme === false ? true : (byRule ?? true);
    } else {
      return { value: byRule ?? false };
    }
  } else {
    stored =
      record.taxAmount === 0 ? undefined : record.amount === record.baseAmount ? true : record.amount === record.baseAmount + record.taxAmount ? false : undefined;
  }
  const where = { entryId: record.entryId, sequenceNo: record.sequenceNo, lineId: record.lineId };
  if (stored !== undefined) {
    if (byRule !== undefined && byRule !== stored) {
      return {
        value: stored,
        issue: {
          severity: 'error',
          code: 'deductibility_mismatch',
          message: `Entry ${record.sequenceNo}, line ${record.position}: the booking treats input tax as ${stored ? 'deductible' : 'not deductible'}, but the tax profile of ${record.entryDate} and the code ${record.taxCode} say ${byRule ? 'deductible' : 'not deductible'}. The booking is followed.`,
          ...where,
        },
      };
    }
    return { value: stored };
  }
  if (record.taxAmount !== 0) {
    // There is tax, but the amount fits neither posting: the booking was not made by the posting policy.
    return {
      value: byRule ?? false,
      issue: {
        severity: 'error',
        code: 'deductibility_unclear',
        message: `Entry ${record.sequenceNo}, line ${record.position}: cannot tell from the booked amounts whether the input tax was deducted; ${byRule === undefined ? `no tax profile covers ${record.entryDate}, so it is treated as not deductible` : 'the tax profile and the code are followed'}.`,
        ...where,
      },
    };
  }
  return { value: byRule ?? false };
}

export function aggregateReportLines(input: AggregationInput): Aggregation {
  const issues: AggregationIssue[] = [];
  const byLine = new Map<string, Contribution[]>();

  for (const record of input.records) {
    const where = { entryId: record.entryId, sequenceNo: record.sequenceNo, lineId: record.lineId };
    const at = `Entry ${record.sequenceNo}, line ${record.position}`;
    if (record.taxPointDate === null) {
      issues.push({ severity: 'error', code: 'tax_point_missing', message: `${at}: tax code ${record.taxCode} has no tax point date, so the line cannot be placed in a period; it is left out.`, ...where });
      continue;
    }
    const resolved = resolve(record, input);
    if (resolved === undefined) {
      issues.push({ severity: 'error', code: 'unknown_tax_code', message: `${at}: tax code ${record.taxCode} is unknown to the country module; the line is left out.`, ...where });
      continue;
    }
    if (resolved.offDate !== null) {
      issues.push({
        severity: 'warning',
        code: 'tax_code_resolved_off_date',
        message: `${at}: tax code ${record.taxCode} is not offered around its tax point date ${record.taxPointDate}; its form lines were taken from the rules of ${resolved.offDate}.`,
        ...where,
      });
    }
    const code = resolved.code;
    const lines = (code.reportLines ?? []).filter((line) => line.formKey === input.form.formKey && line.formVersion === input.form.formVersion);

    let selected: readonly TaxReportLine[];
    if (record.accountKind === 'income') {
      selected = lines.filter((line) => line.side === 'output');
    } else if (record.accountKind === 'expense' || record.accountKind === 'asset' || (record.accountKind === 'liability' && isReverse(code))) {
      // An asset account carries tax fields only on a capitalised purchase (ADR-0028): it counts for the return as an expense does.
      // A liability account carries them only on the tax of an unpaid purchase (ADR-0070).
      const decision = deductible(record, code, input);
      if (decision.issue !== undefined) issues.push(decision.issue);
      selected = lines.filter((line) => (line.side === 'input' && decision.value) || (line.side === 'output' && isReverse(code)));
    } else {
      issues.push({ severity: 'error', code: 'unsupported_account_kind', message: `${at}: account ${record.accountKey} is a ${record.accountKind} account; only income and expense accounts feed a return. The line is left out.`, ...where });
      continue;
    }

    for (const line of selected) {
      const amount = line.amount === 'base' ? record.baseAmount : record.taxAmount;
      if (amount === 0) continue;
      const list = byLine.get(line.lineKey) ?? [];
      list.push({
        entryId: record.entryId,
        sequenceNo: record.sequenceNo,
        entryDate: record.entryDate,
        entryDescription: record.entryDescription,
        lineId: record.lineId,
        position: record.position,
        accountId: record.accountId,
        accountKey: record.accountKey,
        taxCode: record.taxCode,
        taxPointDate: record.taxPointDate,
        side: line.side,
        amountType: line.amount,
        amount,
      });
      byLine.set(line.lineKey, list);
    }
  }

  const lines = [...byLine.entries()]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([lineKey, contributions]) => ({ lineKey, amount: contributions.reduce((sum, c) => sum + c.amount, 0), contributions }));
  return { lines, issues };
}
