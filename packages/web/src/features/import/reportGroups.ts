import type { ImportStep, Report } from './importModel';

/** One line of the report's reasons, as the server sends it (`disposition` says what the import does with the record). */
export type ReportProblem = Report['problems'][number];

/**
 * The reasons a person can still change before the import starts, and the step where they do it. Only these: every other
 * reason is a fact about the export or about what a run does, and nothing on the screens changes it.
 * `document_in_open_year`: the document waits for the account mapping (the exceptions step says so as well).
 * `estimate_combination_unmapped`: the invoice mapping lists the combinations of the estimates too, a target there plans the estimate.
 * `payment_in_open_year` is not here on purpose: the payment waits for the open year by design and no mapping makes it go away.
 */
export const TODO_STEP: Readonly<Record<string, ImportStep>> = {
  currency_foreign_choice_missing: 'scope',
  bank_mapping_missing: 'bank',
  account_mapping_proposal_open: 'accounts',
  account_mapping_undecided: 'accounts',
  document_in_open_year: 'accounts',
  invoice_mapping_proposal_open: 'invoices',
  invoice_mapping_undecided: 'invoices',
  estimate_combination_unmapped: 'invoices',
};

export type ProblemGroupKey = 'todo' | 'skipped' | 'flagged' | 'info';
const GROUP_ORDER: readonly ProblemGroupKey[] = ['todo', 'skipped', 'flagged', 'info'];

export interface ProblemRow extends ReportProblem {
  readonly step: ImportStep | null;
}
export interface ProblemGroup {
  readonly key: ProblemGroupKey;
  readonly rows: readonly ProblemRow[];
  /** Skipped group only: some row is a voucher or an invoice, which the step "exceptions" lists one by one. */
  readonly hasDocuments: boolean;
}

/**
 * Sorts the problems into the four groups of the report page, rows by count (highest first), empty groups left out.
 * `dry` is the dry run: the group "to do before" exists there only (a finished run has nothing left to do before it).
 */
export function groupProblems(problems: readonly ReportProblem[], dry: boolean): readonly ProblemGroup[] {
  const buckets: Record<ProblemGroupKey, ProblemRow[]> = { todo: [], skipped: [], flagged: [], info: [] };
  for (const problem of problems) {
    const step = TODO_STEP[problem.reason] ?? null;
    if (dry && step !== null) buckets.todo.push({ ...problem, step });
    else buckets[problem.disposition].push({ ...problem, step: null });
  }
  return GROUP_ORDER.map((key) => ({
    key,
    rows: [...buckets[key]].sort((a, b) => b.count - a.count || (a.reason < b.reason ? -1 : a.reason > b.reason ? 1 : 0)),
    hasDocuments: key === 'skipped' && buckets.skipped.some((row) => row.kind === 'voucher' || row.kind === 'invoice'),
  })).filter((group) => group.rows.length > 0);
}
