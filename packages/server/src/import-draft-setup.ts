/**
 * Shared setup of the tests of the import draft: a folder of synthetic exports, an in-memory draft store, and an executor over the real
 * command registry. The data is invented (packages/import-sevdesk/src/testing.ts).
 */
import { ARCHIVED_INVOICE_STORE, CONTACT_STORE, DOCUMENT_STORE, createInMemoryArchive, createInMemoryInvoicing } from '@marie/invoicing';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { COMMIT_HOOKS, CommandExecutor, CommitHookList, InMemoryAuditLog, InMemoryPendingActionStore, StoreRegistryHandle, type Actor, type CommandContext, type UnitOfWork } from '@marie/core';
import { FILE_ACCESS_LOG, InMemoryFileAccessLog } from '@marie/files';
import { openYearExport, syntheticExport, writeExport } from '@marie/import-sevdesk/testing';
import { IMPORT_DRAFT_STORE, IMPORT_STORE, InMemoryImportRepository, InMemoryOrganizationRepository, InMemoryTaxProfileRepository, InMemoryVehicleRepository, ORGANIZATION_STORE, TAX_PROFILE_STORE, VEHICLE_STORE, type ImportDecisionKey, type ImportDraft, type ImportDraftPatch, type ImportDraftRepository, type NewImportDecision, type StoredImportDecision } from '@marie/ledger';
import { createCommandRegistry } from './commands.js';
import type { ExternalCallGate } from './external-calls.js';
import { ImportDraftService, type ImportDraftServiceOptions } from './import-draft-service.js';
import { ImportFetchJob, type ImportFetchJobOptions } from './import-fetch-job.js';
import { ImportRunJob, type ImportRunJobOptions } from './import-run-job.js';

export const ORG = '00000000-0000-7000-8000-000000000001';
export const TODAY = '2026-11-29';

/** The draft store in memory, with the semantics of the database one: a version for every change, a decision replaced by its key. */
export class InMemoryImportDraftRepository implements ImportDraftRepository {
  #draft: ImportDraft | undefined;
  readonly #decisions = new Map<string, StoredImportDecision>();

  async find(): Promise<ImportDraft | undefined> {
    return this.#draft;
  }

  async save(sourceSystem: string, patch: ImportDraftPatch): Promise<ImportDraft> {
    const base: ImportDraft = this.#draft ?? {
      id: randomUUID(),
      sourceSystem,
      exportName: null,
      manifestSha256: null,
      cutoverDate: null,
      closedThroughYear: null,
      closedThroughChosen: false,
      assumeBaseCurrency: false,
      foreignCurrencyOpenYears: null,
      bankMapping: null,
      accountMapping: null,
      invoiceMapping: null,
      version: 0,
      updatedAt: new Date().toISOString(),
    };
    const next = { ...base } as { -readonly [K in keyof ImportDraft]: ImportDraft[K] };
    for (const [key, value] of Object.entries(patch)) if (value !== undefined) (next as Record<string, unknown>)[key] = value;
    next.version = base.version + 1;
    this.#draft = next;
    return next;
  }

  async listDecisions(): Promise<readonly StoredImportDecision[]> {
    return [...this.#decisions.values()].sort((a, b) => (`${a.sourceKind}:${a.sourceId}` < `${b.sourceKind}:${b.sourceId}` ? -1 : 1));
  }

  async putDecisions(_draftId: string, decisions: readonly NewImportDecision[]): Promise<void> {
    for (const decision of decisions) this.#decisions.set(`${decision.sourceKind}:${decision.sourceId}`, { ...decision, decidedBy: { type: 'user', id: 'tester' }, decidedAt: new Date().toISOString() });
    if (this.#draft !== undefined) this.#draft = { ...this.#draft, version: this.#draft.version + 1 };
  }

  async removeDecisions(_draftId: string, keys: readonly ImportDecisionKey[]): Promise<void> {
    for (const key of keys) this.#decisions.delete(`${key.sourceKind}:${key.sourceId}`);
    if (this.#draft !== undefined) this.#draft = { ...this.#draft, version: this.#draft.version + 1 };
  }
}

export interface ImportDraftEnv {
  readonly work: string;
  readonly root: string;
  readonly orgRoot: string;
  readonly service: ImportDraftService;
  readonly job: ImportRunJob;
  readonly fetchJob: ImportFetchJob;
  readonly pending: InMemoryPendingActionStore;
  /** True while the unit of work of a command is open (between the start of its work and the commit). */
  readonly transaction: { open: boolean };
  readonly repository: InMemoryImportDraftRepository;
  readonly audit: InMemoryAuditLog;
  /** The file access log of the organization (the reads of the import context land here). */
  readonly accessLog: InMemoryFileAccessLog;
  readonly executor: CommandExecutor;
  readonly registry: ReturnType<typeof createCommandRegistry>['registry'];
  run(name: string, input?: unknown, actor?: Actor): Promise<Record<string, any>>;
  /** The result of the executor as it is (a refusal is not thrown). */
  attempt(name: string, input?: unknown, actor?: Actor): ReturnType<CommandExecutor['execute']>;
  dispose(): Promise<void>;
}

/**
 * The export `open-year`: the open-year export with one issued invoice without a number (it offers "as a receipt for review") and one draft invoice. The draft
 * is no issued document: it offers "leave out" only (so there is always a document with one choice).
 */
export const openYearSource = () =>
  openYearExport((b) => b.invoice({ id: 8090, date: '2026-04-02', status: '200', number: null, positions: [{ rate: 20, net: 10000 }] }).invoice({ id: 8091, date: '2026-04-03', status: '100', number: 'RE-8091', positions: [{ rate: 20, net: 10000 }] }));

/** `open-year`: the export with the open year; `plain`: the small export of closed years. Both sealed. */
export async function importDraftEnv(options: { readonly configured?: boolean; readonly apply?: ImportRunJobOptions['apply']; readonly log?: (line: string) => void; readonly fetching?: Pick<ImportFetchJobOptions, 'fetch' | 'delayMs' | 'sleep'>; readonly companyTimeoutMs?: number; readonly companyGate?: ExternalCallGate; readonly companyDeadlineMarginMs?: number; readonly taxProfile?: boolean; readonly standardAccounts?: ImportDraftServiceOptions['standardAccounts'] } = {}): Promise<ImportDraftEnv> {
  const work = await mkdtemp(join(tmpdir(), 'marie-import-draft-'));
  const root = join(work, 'imports');
  const orgRoot = join(root, ORG);
  await mkdir(orgRoot, { recursive: true });
  await writeExport(join(orgRoot, 'open-year'), openYearSource());
  await writeExport(join(orgRoot, 'plain'), syntheticExport());
  await writeExport(join(orgRoot, 'invoices'), openYearExport((b) => b.invoice({ id: 8001, date: '2026-03-01', status: '200', positions: [{ rate: 20, net: 10000 }] }).invoice({ id: 8002, date: '2026-04-01', status: '1000', positions: [{ rate: 10, net: 5000 }] })));
  const service = new ImportDraftService({ root, today: () => TODAY, ...(options.standardAccounts !== undefined && { standardAccounts: options.standardAccounts }) });
  const job = new ImportRunJob({ importDraft: service, ...(options.apply !== undefined && { apply: options.apply }), ...(options.log !== undefined && { log: options.log }) });
  const fetchJob = new ImportFetchJob({ importDraft: service, clock: () => new Date('2026-11-29T10:15:00Z'), delayMs: 0, sleep: async () => undefined, ...(options.log !== undefined && { log: options.log }), ...options.fetching });
  const { registry } = createCommandRegistry({ ...(options.fetching?.fetch !== undefined && { companyFetch: { fetch: options.fetching.fetch, ...(options.companyTimeoutMs !== undefined && { timeoutMs: options.companyTimeoutMs }), ...(options.companyGate !== undefined && { gate: options.companyGate }), ...(options.companyDeadlineMarginMs !== undefined && { deadlineMarginMs: options.companyDeadlineMarginMs }) } }), ...(options.configured === false ? {} : { importDraft: service, importRun: job, importFetch: fetchJob }) });
  const repository = new InMemoryImportDraftRepository();
  const audit = new InMemoryAuditLog();
  const pending = new InMemoryPendingActionStore();
  const transaction = { open: false };
  const imports = new InMemoryImportRepository();
  const accessLog = new InMemoryFileAccessLog(ORG);
  const vehicles = new InMemoryVehicleRepository();
  const invoicing = createInMemoryInvoicing({ entryState: async () => 'gone', constraints: {} as never });
  const archive = createInMemoryArchive();
  // a tax profile for the open year of the exports (the run is refused without one); `taxProfile: false` leaves the organization without
  const taxProfiles = new InMemoryTaxProfileRepository();
  if (options.taxProfile !== false) {
    await taxProfiles.insert({ validFrom: '2026-01-01', vatScheme: 'AT:standard', vatBasis: 'cash', vatFilingFrequency: 'monthly', profitMethod: 'cash_basis', profitVatTreatment: 'net', flatRateScheme: null });
  }
  const unit: UnitOfWork = {
    run: async (_context, work) => {
      const hooks = new CommitHookList();
      transaction.open = true;
      let result: Awaited<ReturnType<typeof work>>;
      try {
        result = await work({ audit, pending, tx: new StoreRegistryHandle([[IMPORT_DRAFT_STORE, repository], [IMPORT_STORE, imports], [ORGANIZATION_STORE, new InMemoryOrganizationRepository({ id: ORG, country: 'AT', baseCurrency: 'EUR' })], [TAX_PROFILE_STORE, taxProfiles], [VEHICLE_STORE, vehicles], [FILE_ACCESS_LOG, accessLog], [CONTACT_STORE, invoicing.contacts], [DOCUMENT_STORE, invoicing.documents], [ARCHIVED_INVOICE_STORE, archive], [COMMIT_HOOKS, hooks]]), newId: () => randomUUID(), actAs: () => undefined });
      } catch (error) {
        transaction.open = false;
        hooks.rolledBack();
        throw error;
      }
      transaction.open = false;
      hooks.committed();
      return result;
    },
  };
  const executor = new CommandExecutor({ registry, unitOfWork: unit });
  const scopes = new Set(registry.list().map((command) => command.scope));
  job.attach(executor);
  const user: Actor = { type: 'user', id: 'tester', scopes };
  const context = (actor: Actor): CommandContext => ({ actor, channel: 'api', organizationId: ORG, now: new Date('2026-11-29T10:00:00Z') });
  const attempt = (name: string, input: unknown = {}, actor: Actor = user) => executor.execute(name, input, context(actor));
  return {
    work,
    root,
    orgRoot,
    service,
    job,
    fetchJob,
    pending,
    transaction,
    repository,
    audit,
    accessLog,
    executor,
    registry,
    attempt,
    run: async (name, input = {}, actor = user) => {
      const result = await attempt(name, input, actor);
      if (result.status !== 'executed') throw new Error(`${name}: ${JSON.stringify(result)}`);
      return result.output as Record<string, any>;
    },
    dispose: () => rm(work, { recursive: true, force: true }),
  };
}

/**
 * Leaves out every document of the list that can be decided: each group of its reason, and the documents that wait for a mapping by their own call (`waiting: true`).
 * What waits for the foreign-currency choice takes no decision.
 */
export async function leaveOutAll(run: (name: string, input?: Record<string, unknown>) => Promise<Record<string, any>>): Promise<void> {
  const groups = (await run('import_draft.list_exceptions', { limit: 1 }))['groups'] as Array<{ reason: string; waiting: { total: number } }>;
  for (const group of groups) {
    await run('import_draft.decide', { reason: group.reason, choice: 'leave_out' });
    if (group.waiting.total > 0) await run('import_draft.decide', { reason: group.reason, choice: 'leave_out', waiting: true });
  }
}
