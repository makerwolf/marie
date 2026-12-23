/**
 * The run of the import from the import draft (ADR-0024, step 2c): a job owned by the server process. It runs `applyPlan` exactly as the
 * command line does (the same ports: commands through the executor as the person who started the run, channel `job`, narrowed to
 * `IMPORT_RUN_SCOPES`; the files of the export; the open-year country; the hash of the manifest), one run per organization at a time.
 *
 * What it keeps in memory per organization: the state, the times, the progress lines of the runner (counts only, the last 200), the
 * final report and, for a failure, a short code. Nothing of it is written anywhere; after a restart the state is answered from the newest
 * import run in the database (`import_draft.run_status`). A run that fails or is interrupted keeps what it imported; starting again
 * continues, because the runner finds what exists.
 */
import { CommandExecutor, DomainError } from '@marie/core';
import {
  RunnerError,
  applyInvoiceArchiveOnly,
  applyPlan,
  buildReport,
  readTransactionFile,
  readVoucherFile,
  type AppliedSummary,
  type ImportPlan,
  type ImportReport,
  type OpenYearCountry,
  type ProblemCount,
  type RunnerOptions,
  type RunnerPorts,
} from '@marie/import-sevdesk';
import type { ImportDraftService } from './import-draft-service.js';

export type RunState = 'idle' | 'running' | 'finished' | 'failed';

export interface RunFailure {
  /** A short code: the code of a refusal, `runner_error` or `unexpected_error`. */
  readonly code: string;
  /** Only for an error class whose message holds no value of the source; otherwise null. */
  readonly message: string | null;
}

/** What a run does: the import, or the invoice archive alone (ADR-0067). */
export type RunTask = 'import' | 'invoice_archive';

export interface RunStatus {
  readonly state: RunState;
  readonly task: RunTask;
  readonly startedAt: string | null;
  readonly finishedAt: string | null;
  /** The last progress lines of the runner (at most 200): counts and year labels only. */
  readonly progress: readonly string[];
  readonly report: ImportReport | null;
  readonly failure: RunFailure | null;
}

/** Everything a run needs, taken from the draft when the command was accepted. */
export interface RunRequest {
  readonly organizationId: string;
  /** The person who started the run (for an agent: the user it acts for). */
  readonly userId: string;
  readonly exportName: string;
  /** The hash of the manifest that was verified when the run was accepted; null for an unsealed export. */
  readonly manifestSha256: string | null;
  readonly plan: ImportPlan;
  readonly country: OpenYearCountry;
  /** The organization's base currency (ISO 4217). */
  readonly baseCurrency?: string;
  /** Added to the problems of the report, as the dry run adds them (`manifest_missing`, `bank_mapping_missing`). */
  readonly extraProblems: readonly ProblemCount[];
  /** Default `import`. */
  readonly task?: RunTask;
}

type Apply = (plan: ImportPlan, ports: RunnerPorts, options?: RunnerOptions) => Promise<AppliedSummary>;

export interface ImportRunJobOptions {
  readonly importDraft: ImportDraftService;
  /** Server log; only counts and codes are written to it. */
  readonly log?: (line: string) => void;
  readonly clock?: () => Date;
  /** For tests: another runner than `applyPlan`. */
  readonly apply?: Apply;
}

const MAX_PROGRESS = 200;

/**
 * The exact scopes required by the commands `applyPlan` invokes:
 * - `bank:read`: `bank_account.list`, `import.find_bank_transaction`
 * - `bank:write`: `bank_account.update`, `bank_statement.upload`, `bank_statement.import`, `bank_transaction.match`, `bank_transaction.settle`
 * - `import:write`: `archived_invoice.import`, `import.start_run`, `import.account`, `import.bank_account`, `import.entry`, `import.bank_match`, `import.finish_run`, `contact.import`, `receipt.import`, `receipt.import_open`, `invoice.import_issued`, `invoice.import_cancellation`, `estimate.import_issued`, `estimate.import_link`, `receipt_series.import`, `receipt_series.import_link`, `import.set_titles`, `import.set_asset_details`, `import.add_contact_details`
 * - `invoices:read`: `archived_invoice.get`, `invoice.find_by_number`, `invoice.find_cancellation_by_number`, `invoice.get`, `number_sequence.list`
 * - `invoices:issue`: `number_sequence.set`
 * - `estimates:read`: `estimate.find_by_number`, `estimate.get`
 * - `ledger:read`: `tax_profile.list`, `import.list_refs`, `account.list`, `fiscal_year.list`, `import.titles_missing`, `import.contact_details_missing`, `import.asset_details_pending`
 * - `ledger:write`: `account.set_active`, `invoice.record_payment`, `journal.draft.discard`
 * - `ledger:post`: `fiscal_year.close`, `journal.post`
 * - `receipts:read`: `receipt.get`
 * - `receipts:write`: `receipt.book`
 */
export const IMPORT_RUN_SCOPES: ReadonlySet<string> = new Set([
  'bank:read',
  'bank:write',
  'estimates:read',
  'import:write',
  'invoices:issue',
  'invoices:read',
  'ledger:post',
  'ledger:read',
  'ledger:write',
  'receipts:read',
  'receipts:write',
]);

interface Memory {
  state: RunState;
  task: RunTask;
  startedAt: string | null;
  finishedAt: string | null;
  progress: string[];
  report: ImportReport | null;
  failure: RunFailure | null;
}

/** How many decisions of each choice a plan carries (counts only). */
export function decisionCounts(plan: ImportPlan): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const exception of plan.exceptions) if (exception.decision !== null) counts[exception.decision] = (counts[exception.decision] ?? 0) + 1;
  return counts;
}

/** What may be said about a failure: the code of a refusal or of the runner, otherwise nothing of the message (it might carry a value). */
export function describeFailure(error: unknown): RunFailure {
  if (error instanceof RunnerError) return { code: error.code ?? 'runner_error', message: error.message };
  if (error instanceof DomainError) return { code: error.code, message: null };
  const code = error instanceof Error ? (error as { code?: unknown }).code : undefined;
  return { code: typeof code === 'string' && /^[A-Za-z0-9_]{1,40}$/.test(code) ? `unexpected_error_${code}` : 'unexpected_error', message: null };
}

export class ImportRunJob {
  readonly #options: ImportRunJobOptions;
  readonly #memory = new Map<string, Memory>();
  readonly #active = new Set<Promise<void>>();
  #stopped = false;
  #executor: CommandExecutor | undefined;
  #scopes: ReadonlySet<string> = new Set();

  constructor(options: ImportRunJobOptions) {
    this.#options = options;
  }

  /** Stops accepting new import runs and waits up to `timeoutMs` for in-flight runs to finish before pool shutdown. */
  async stop(timeoutMs = 10_000): Promise<void> {
    this.#stopped = true;
    if (this.#active.size === 0) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([
      Promise.allSettled([...this.#active]),
      new Promise<void>((resolve) => {
        timer = setTimeout(resolve, timeoutMs);
        timer.unref?.();
      }),
    ]);
    if (timer !== undefined) clearTimeout(timer);
  }

  /** The executor exists only after the registry that holds the commands of this job; any passed scopes are narrowed to `IMPORT_RUN_SCOPES`. */
  attach(executor: CommandExecutor, scopes: Iterable<string> = IMPORT_RUN_SCOPES): void {
    this.#executor = executor;
    this.#scopes = new Set([...scopes].filter((scope) => IMPORT_RUN_SCOPES.has(scope)));
  }

  #now(): string {
    return (this.#options.clock?.() ?? new Date()).toISOString();
  }

  /** The state in memory; `undefined` when this process has not seen a run of the organization. */
  status(organizationId: string): RunStatus | undefined {
    const memory = this.#memory.get(organizationId);
    return memory === undefined ? undefined : { state: memory.state, task: memory.task, startedAt: memory.startedAt, finishedAt: memory.finishedAt, progress: [...memory.progress], report: memory.report, failure: memory.failure };
  }

  isRunning(organizationId: string): boolean {
    return this.#memory.get(organizationId)?.state === 'running';
  }

  /** Takes the place of the one run of the organization; false when a run is working. Synchronous, so two commands cannot both get it. */
  reserve(organizationId: string, task: RunTask = 'import'): boolean {
    if (this.#stopped || this.isRunning(organizationId)) return false;
    this.#memory.set(organizationId, { state: 'running', task, startedAt: this.#now(), finishedAt: null, progress: [], report: null, failure: null });
    return true;
  }

  /** Gives the place back when the command that reserved it was rolled back: as if nothing had been asked. */
  release(organizationId: string, previous?: RunStatus): void {
    const memory = this.#memory.get(organizationId);
    if (memory === undefined || memory.state !== 'running') return;
    if (previous === undefined) this.#memory.delete(organizationId);
    else this.#memory.set(organizationId, { ...previous, progress: [...previous.progress] });
  }

  /** Starts the run of a reserved place. Call it after the transaction of the command has committed. Returns at once; the run goes on in the background. */
  launch(request: RunRequest): Promise<void> {
    const memory = this.#memory.get(request.organizationId);
    if (memory === undefined || memory.state !== 'running') return Promise.resolve();
    const log = this.#options.log ?? (() => undefined);
    log('[import] run started');
    const tracked = this.#execute(request, memory)
      .then(
        () => {
          memory.state = 'finished';
          memory.finishedAt = this.#now();
          log(`[import] run finished (${memory.progress.length} progress lines)`);
        },
        (error: unknown) => {
          memory.failure = describeFailure(error);
          memory.state = 'failed';
          memory.finishedAt = this.#now();
          log(`[import] run failed (${memory.failure.code})`);
        },
      )
      .finally(() => {
        this.#active.delete(tracked);
      });
    this.#active.add(tracked);
    return tracked;
  }

  async #execute(request: RunRequest, memory: Memory): Promise<void> {
    const executor = this.#executor;
    if (executor === undefined) throw new RunnerError('The import job has no executor.');
    const exportDir = await this.#options.importDraft.exportDirectory(request.organizationId, request.exportName);
    const actor = { type: 'user' as const, id: request.userId, scopes: this.#scopes };
    const apply: Apply = request.task === 'invoice_archive' ? applyInvoiceArchiveOnly : (this.#options.apply ?? applyPlan);
    const applied = await apply(
      request.plan,
      {
        execute: (name, input) => executor.execute(name, input, { actor, channel: 'job', organizationId: request.organizationId, now: new Date() }),
        readFile: (name) => readVoucherFile(exportDir, name),
        readTransactionFile: () => readTransactionFile(exportDir),
        openYearCountry: request.country,
        ...(request.baseCurrency !== undefined && { baseCurrency: request.baseCurrency }),
      },
      {
        log: (line) => {
          memory.progress.push(line);
          if (memory.progress.length > MAX_PROGRESS) memory.progress.splice(0, memory.progress.length - MAX_PROGRESS);
        },
        ...(request.manifestSha256 !== null && { manifestSha256: request.manifestSha256 }),
        runCounts: { decisions: decisionCounts(request.plan) },
      },
    );
    memory.report = buildReport(request.plan, 'applied', applied, request.extraProblems);
  }
}
