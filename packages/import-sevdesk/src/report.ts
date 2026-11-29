/**
 * What a run says about itself. Only reason codes, record kinds, field and resource names, counts and year labels:
 * never a name, an amount, an IBAN, a document number, a description, a file name or an id of the source. The shapes
 * below leave no room for them, and a test runs a fixture full of distinctive values and looks for any of them.
 */
import { REASONS, type ProblemCount } from './reasons.js';
import type { ImportPlan, YearSummary } from './plan.js';

export interface Created {
  readonly created: number;
  /** Already there from an earlier run; nothing was written. */
  readonly existing: number;
}

export interface AppliedSummary {
  readonly status: 'completed' | 'failed';
  readonly accounts: Created;
  readonly receipts: Created;
  readonly entries: Created;
  readonly receiptsWithFileStored: number;
  readonly accountsArchived: number;
  readonly yearsClosed: readonly number[];
  readonly yearsLeftOpen: readonly number[];
  readonly problems: readonly ProblemCount[];
}

export interface ImportReport {
  readonly sourceSystem: string;
  readonly mode: 'dry_run' | 'applied';
  readonly cutover: string;
  /** The last year imported as closed; null: none. */
  readonly closedThroughYear: number | null;
  readonly rowsRead: Readonly<Record<string, number>>;
  readonly missingResources: readonly string[];
  readonly blockingResources: readonly string[];
  readonly planned: {
    readonly accounts: { readonly booking: number; readonly check: number; readonly technical: number };
    readonly receipts: number;
    readonly receiptsWithFile: number;
    readonly entries: number;
    readonly entryLines: number;
    readonly years: readonly YearSummary[];
    readonly yearsToClose: readonly number[];
  };
  readonly problems: readonly ProblemCount[];
  readonly applied?: AppliedSummary;
}

function mergeProblems(...lists: ReadonlyArray<readonly ProblemCount[]>): ProblemCount[] {
  const merged = new Map<string, ProblemCount>();
  for (const problem of lists.flat()) {
    const key = `${problem.reason}\u0000${problem.kind}`;
    const earlier = merged.get(key);
    merged.set(key, earlier === undefined ? problem : { ...problem, count: earlier.count + problem.count });
  }
  return [...merged.values()].sort((a, b) => (a.reason < b.reason ? -1 : a.reason > b.reason ? 1 : a.kind < b.kind ? -1 : a.kind > b.kind ? 1 : 0));
}

/** `extraProblems`: findings that do not come from the plan (the manifest check), merged into the report's problems. */
export function buildReport(plan: ImportPlan, mode: ImportReport['mode'], applied?: AppliedSummary, extraProblems: readonly ProblemCount[] = []): ImportReport {
  const count = (kind: string): number => plan.accounts.filter((account) => account.ref.kind === kind).length;
  return {
    sourceSystem: plan.sourceSystem,
    mode,
    cutover: plan.cutover,
    closedThroughYear: plan.closedThroughYear,
    rowsRead: plan.stats.rows,
    missingResources: plan.missingResources,
    blockingResources: plan.blockingResources,
    planned: {
      accounts: { booking: count('booking_account'), check: count('check_account'), technical: count('technical_account') },
      receipts: plan.receipts.length,
      receiptsWithFile: plan.receipts.filter((receipt) => receipt.fileName !== null).length,
      entries: plan.entries.length,
      entryLines: plan.entries.reduce((sum, entry) => sum + entry.lines.length, 0),
      years: plan.years,
      yearsToClose: plan.closeYears,
    },
    problems: mergeProblems(plan.problems, extraProblems, applied?.problems ?? []),
    ...(applied !== undefined && { applied }),
  };
}

/** The console text. Everything in it comes from the report, which holds counts and codes only. */
export function formatReport(report: ImportReport): string {
  const lines: string[] = [];
  lines.push(`Import from ${report.sourceSystem} (${report.mode === 'dry_run' ? 'dry run: nothing was written' : 'applied'}), records dated before ${report.cutover}`);
  lines.push('');
  lines.push('Rows read:');
  for (const [resource, rows] of Object.entries(report.rowsRead)) lines.push(`  ${resource}: ${rows}`);
  if (report.missingResources.length > 0) lines.push(`Missing or unreadable resources: ${report.missingResources.join(', ')}`);
  if (report.blockingResources.length > 0) lines.push(`Essential resources missing (applying the plan is refused): ${report.blockingResources.join(', ')}`);
  lines.push('');
  const planned = report.planned;
  lines.push('Plan:');
  lines.push(`  accounts: ${planned.accounts.booking} booking, ${planned.accounts.check} check, ${planned.accounts.technical} technical`);
  lines.push(`  receipts: ${planned.receipts} (${planned.receiptsWithFile} with a file)`);
  lines.push(`  entries: ${planned.entries} (${planned.entryLines} lines)`);
  lines.push(`  closed through: ${report.closedThroughYear ?? 'none'}`);
  lines.push(`  years to close: ${planned.yearsToClose.length === 0 ? 'none' : planned.yearsToClose.join(', ')}`);
  lines.push('  per year:');
  for (const year of planned.years) {
    const later = year.mode === 'open' ? `; left for later: ${year.documentsLater} documents, ${year.paymentsLater} payments` : '';
    lines.push(
      `    ${year.year} ${year.mode === 'closed' ? 'closed' : 'open (not imported yet)'}: ${year.receipts} receipts (${year.receiptsWithFile} with a file), ${year.entries} entries${later}`,
    );
  }
  lines.push('  A year imported as closed can never be opened again.');
  if (report.applied !== undefined) {
    const applied = report.applied;
    lines.push('');
    lines.push(`Applied (${applied.status}):`);
    lines.push(`  accounts: ${applied.accounts.created} created, ${applied.accounts.existing} already there, ${applied.accountsArchived} archived`);
    lines.push(`  receipts: ${applied.receipts.created} created, ${applied.receipts.existing} already there, ${applied.receiptsWithFileStored} files stored`);
    lines.push(`  entries: ${applied.entries.created} created, ${applied.entries.existing} already there`);
    lines.push(`  years closed: ${applied.yearsClosed.length === 0 ? 'none' : applied.yearsClosed.join(', ')}${applied.yearsLeftOpen.length > 0 ? `; left open: ${applied.yearsLeftOpen.join(', ')}` : ''}`);
  }
  lines.push('');
  lines.push(report.problems.length === 0 ? 'Reason codes: none' : 'Reason codes (record kind, count):');
  for (const problem of report.problems) {
    const info = (REASONS as Record<string, { disposition: string; text: string }>)[problem.reason];
    lines.push(`  ${problem.reason} [${info?.disposition ?? 'skipped'}] ${problem.kind}: ${problem.count}`);
  }
  return `${lines.join('\n')}\n`;
}
