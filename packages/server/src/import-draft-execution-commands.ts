import { COMMIT_HOOKS, defineCommand, type CommandRegistry } from '@marie/core';
import {
  applyDecisions,
  buildReport,
  companyProposal,
  COMPANY_FETCH_TIMEOUT_MS,
  fetchCompanyRecord,
  FetchExportError,
  startDateProposalOf,
  taxProfileGapMessage,
  taxProfileGapsOf,
  TAX_PROFILE_MISSING,
  type ImportDecision,
  type PlanException,
  type ProblemCount,
} from '@marie/import-sevdesk';
import { IMPORT_DRAFT_STORE, IMPORT_STORE, organizationOf, TAX_PROFILE_STORE, type NewImportDecision } from '@marie/ledger';
import { z } from 'zod';
import { ExternalCallError, externalCalls } from './external-calls.js';
import { registerImportDraftArchiveCommands } from './import-draft-archive.js';
import { registerImportDraftContactCommands } from './import-draft-contacts.js';
import type { ImportFetchJob, TokenBox } from './import-fetch-job.js';
import type { ImportRunJob } from './import-run-job.js';
import { ImportDraftError, type ImportDraftService } from './import-draft-service.js';
import {
  choice,
  companyProposalSchema,
  exceptionSchema,
  isoDate,
  mappingsSchema,
  needPlan,
  plainMappings,
  readDraft,
  reportSchema,
  service,
  sourceId,
  sourceKind,
  SOURCE_SYSTEM,
  undecidedOf,
  waitsFor,
  waitsForOf,
  type WaitsFor,
  type CompanyFetchOptions,
} from './import-draft-schemas.js';

/** The document also offers to come in as a receipt for review (besides leaving it out). */
const offersReview = (exception: PlanException): boolean => exception.choices.includes('as_receipt_for_review');

export function registerImportDraftExecutionCommands(
  registry: CommandRegistry,
  importer: ImportDraftService | undefined,
  job?: ImportRunJob,
  fetchJob?: ImportFetchJob,
  companyFetch: CompanyFetchOptions = {},
): void {
  // -- preview ----------------------------------------------------------------------------------------------------------------------
  registry.register(
    defineCommand({
      name: 'import_draft.preview',
      description:
        'The dry-run report of the import draft: what a run would import (counts of accounts, receipts, entries, years, bank, open years), the problems by reason code and record kind, the state of the mappings, ' +
        'how many documents that fall out are undecided, and how many stored decisions no longer count (stale: the reason changed or the choice is not offered) or name no document. Counts and codes only. Needs the export and the years. Read-only.',
      input: z.object({}),
      output: z.object({
        report: reportSchema,
        seal: z.enum(['ok', 'missing']),
        mappings: mappingsSchema,
        undecided: z.int(),
        decisions: z.object({ stored: z.int(), stale: z.int(), unknown: z.int() }),
        /** The start date of the organization as the export suggests it (ADR-0033, section 1): `proposed`, and `latest`, the last date the import accepts. */
        startDate: z.object({ proposed: isoDate, latest: isoDate }),
      }),
      scope: 'import:read',
      risk: 'read',
      handler: async (_input, context) => {
        const { built } = await needPlan(service(importer), context);
        // as the command line adds them: no manifest, no bank mapping
        const extra: ProblemCount[] = [];
        if (built.seal.state === 'missing') extra.push({ reason: 'manifest_missing', kind: 'resource', count: 1 });
        if (built.mappings.bank.state !== 'ok') extra.push({ reason: 'bank_mapping_missing', kind: 'resource', count: 1 });
        const periods = await context.tx.get(TAX_PROFILE_STORE).list();
        const report = buildReport(built.plan, 'dry_run', undefined, extra, taxProfileGapsOf(built.plan, periods), periods);
        return {
          report: { ...report, missingResources: [...report.missingResources], blockingResources: [...report.blockingResources], blockingTaxYears: [...report.blockingTaxYears], rowsRead: { ...report.rowsRead }, planned: { ...report.planned }, problems: report.problems.map((problem) => ({ ...problem })) },
          seal: built.seal.state,
          mappings: plainMappings(built.mappings),
          undecided: undecidedOf(built),
          decisions: { stored: built.decisions, stale: built.stale, unknown: built.unknown },
          startDate: startDateProposalOf(built.plan),
        };
      },
    }),
  );

  // -- the documents that fall out ---------------------------------------------------------------------------------------------------
  registry.register(
    defineCommand({
      name: 'import_draft.list_exceptions',
      description:
        'The documents (vouchers and issued invoices) of the export that are not imported, one entry each, in the order of the plan (year, date, kind, id): the reason code, the year, date, number, contact name, gross amount (minor units, signed), its currency (as the export names it, null if it names none), direction, whether the export has a file, ' +
        'the choices offered and the decision made, if any. Filter by reason, by sourceKind, by decided, by `alternative` (true: only documents that offer "as_receipt_for_review"; false: only those whose one choice is "leave_out" that do not wait for an input) and by `waiting` (true: only documents that wait for an input of the person, false: only the others); page with `after` (the `next` of the page before). ' +
        '`groups` counts per reason the documents in all and the undecided ones, with the choices offered, `withAlternative` (the documents of the group that offer "as_receipt_for_review": total, undecided, how many of them are issued invoices, and how many are decided `leave_out` and `as_receipt_for_review`) and `waiting` (the documents of the group that only wait: `total`, `undecided` (without the ones that wait for the foreign-currency choice, which cannot be decided) and `waitsFor`, the kinds of input). Nearly every voucher offers "as_receipt_for_review" (it comes in as a receipt in review, never booked or matched, with no payment); only the vouchers that wait for an input (`waitsFor`), duplicates by id and payments to the tax office, private money or income tax offer "leave_out" only. An issued invoice of the old system offers it too (it comes in as an INCOME receipt in review, never as an invoice of MARIE, not in the invoice list or the number series) except a draft, one that waits for an input, a duplicate by id, one with a total of zero or a negative one, a cancelled invoice and a cancellation invoice. The entries carry names and amounts of the documents: for the person who decides, never for a log. Every entry carries `waitsFor`: "foreign_currency" (a foreign-currency voucher of an open year, while the way to convert it is not chosen: `import_draft.set_foreign_currency`), "account_mapping" or "invoice_mapping" (a document of an open year while that mapping is not applied), otherwise null. Such a document does not fall out for good: it comes along or gets its exact reason once the input is given. Needs the export and the years. Read-only.',
      input: z.object({ reason: z.string().max(100).optional(), decided: z.boolean().optional(), alternative: z.boolean().optional(), waiting: z.boolean().optional(), sourceKind: sourceKind.optional(), after: z.string().max(300).optional(), limit: z.int().min(1).max(500).default(100) }),
      output: z.object({
        total: z.int(),
        items: z.array(exceptionSchema),
        next: z.string().nullable(),
        groups: z.array(
          z.object({
            reason: z.string(),
            total: z.int(),
            undecided: z.int(),
            choices: z.array(choice),
            withAlternative: z.object({ total: z.int(), undecided: z.int(), invoices: z.int(), leftOut: z.int(), forReview: z.int() }),
            waiting: z.object({ total: z.int(), undecided: z.int(), waitsFor: z.array(waitsFor) }),
          }),
        ),
      }),
      scope: 'import:read',
      risk: 'read',
      handler: async (input, context) => {
        const { built } = await needPlan(service(importer), context);
        const all = built.plan.exceptions;
        const waitsOf = (exception: PlanException): WaitsFor | null => waitsForOf(exception, built.mappings);
        let start = 0;
        if (input.after !== undefined) {
          const index = all.findIndex((exception) => `${exception.sourceKind}:${exception.sourceId}` === input.after);
          if (index < 0) throw new ImportDraftError('import_cursor_invalid', 'The page cursor does not name a document of the list any more. Start from the first page.');
          start = index + 1;
        }
        const matches = (exception: PlanException): boolean =>
          (input.reason === undefined || exception.reason === input.reason) &&
          (input.sourceKind === undefined || exception.sourceKind === input.sourceKind) &&
          (input.decided === undefined || (exception.decision !== null) === input.decided) &&
          (input.alternative === undefined || (offersReview(exception) === input.alternative && (input.alternative || waitsOf(exception) === null))) &&
          (input.waiting === undefined || (waitsOf(exception) !== null) === input.waiting);
        const filtered = all.filter(matches);
        const page: PlanException[] = [];
        let more = false;
        for (let index = start; index < all.length; index += 1) {
          const exception = all[index] as PlanException;
          if (!matches(exception)) continue;
          if (page.length === input.limit) {
            more = true;
            break;
          }
          page.push(exception);
        }
        const last = page.at(-1);
        const next = more && last !== undefined ? `${last.sourceKind}:${last.sourceId}` : null;
        const groups = new Map<string, { total: number; undecided: number; choices: Set<string>; altTotal: number; altUndecided: number; altInvoices: number; altLeftOut: number; altForReview: number; waitTotal: number; waitUndecided: number; waitsFor: Set<WaitsFor> }>();
        for (const exception of all) {
          const group = groups.get(exception.reason) ?? { total: 0, undecided: 0, choices: new Set<string>(), altTotal: 0, altUndecided: 0, altInvoices: 0, altLeftOut: 0, altForReview: 0, waitTotal: 0, waitUndecided: 0, waitsFor: new Set<WaitsFor>() };
          const waits = waitsOf(exception);
          // a document that waits for the foreign-currency choice cannot be decided: it is not undecided
          const open = exception.decision === null && waits !== 'foreign_currency';
          group.total += 1;
          if (open) group.undecided += 1;
          if (waits !== null) {
            group.waitTotal += 1;
            group.waitsFor.add(waits);
            if (open) group.waitUndecided += 1;
          }
          for (const offered of exception.choices) group.choices.add(offered);
          if (offersReview(exception)) {
            group.altTotal += 1;
            if (exception.sourceKind === 'invoice') group.altInvoices += 1;
            if (open) group.altUndecided += 1;
            if (exception.decision === 'leave_out') group.altLeftOut += 1;
            if (exception.decision === 'as_receipt_for_review') group.altForReview += 1;
          }
          groups.set(exception.reason, group);
        }
        return {
          total: filtered.length,
          items: page.map((exception) => ({ ...exception, choices: [...exception.choices], waitsFor: waitsOf(exception) })),
          next,
          groups: [...groups].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([reason, group]) => ({ reason, total: group.total, undecided: group.undecided, choices: [...group.choices].sort() as ('leave_out' | 'as_receipt_for_review')[], withAlternative: { total: group.altTotal, undecided: group.altUndecided, invoices: group.altInvoices, leftOut: group.altLeftOut, forReview: group.altForReview }, waiting: { total: group.waitTotal, undecided: group.waitUndecided, waitsFor: [...group.waitsFor].sort() } })),
        };
      },
    }),
  );

  registerImportDraftArchiveCommands(registry, importer, job);
  registerImportDraftContactCommands(registry, importer);

  // -- the run -----------------------------------------------------------------------------------------------------------------------
  const runStateSchema = z.enum(['idle', 'running', 'finished', 'failed', 'unknown_after_restart']);
  const appliedReportSchema = reportSchema.extend({ applied: z.record(z.string(), z.unknown()).optional() });
  const importRunSchema = z.object({
    id: z.uuid(),
    status: z.enum(['running', 'completed', 'failed', 'abandoned']),
    cutoverDate: isoDate,
    closedThroughYear: z.int().nullable(),
    startedAt: z.string(),
    finishedAt: z.string().nullable(),
    /** Counts by record kind and reason code, never values of the source. */
    counts: z.record(z.string(), z.unknown()),
  });
  // a plain copy (no readonly arrays) for the output
  const plain = (value: unknown): any => JSON.parse(JSON.stringify(value)); // eslint-disable-line @typescript-eslint/no-explicit-any

  registry.register(
    defineCommand({
      name: 'import_draft.start_run',
      description:
        'Start the import from the import draft: the plan (export, years, the mappings that are ok, the decisions) is applied in the background, as the person who asked, through the same commands as the command line. ' +
        'IRREVERSIBLE: a year imported as closed never opens again, so a person confirms it; `confirmClosedThroughYear` must be the last closed year of the draft (null: no year is closed) and says that the person looked at it. ' +
        'Refused while the seal of the export does not hold (it is checked again now), while an export without a manifest is not allowed with `allowUnsealed`, while a saved mapping is incomplete, while essential resources are missing, while a document of the list is undecided, and while a run of this organization is working. ' +
        'It answers at once; ask `import_draft.run_status` for the progress. A run that stops keeps what it imported, and starting again continues.',
      input: z.object({ confirmClosedThroughYear: z.int().nullable(), allowUnsealed: z.boolean().optional() }),
      output: z.object({ started: z.literal(true) }),
      scope: 'import:write',
      risk: 'irreversible',
      handler: async (input, context) => {
        const source = service(importer);
        if (job === undefined) throw new ImportDraftError('import_not_configured', 'The import is not set up on this server (MARIE_IMPORT_DIR).');
        const { draft, built } = await needPlan(source, context);
        const exportName = draft.exportName as string;
        // the seal, read from the files now and never from the cache
        const checked = await source.verifySeal(context.organizationId, exportName);
        if (checked.state === 'mismatch') throw new ImportDraftError('import_seal_mismatch', 'The files of the export are not what the manifest sealed. Fetch the export again.');
        if (checked.manifestSha256 !== draft.manifestSha256) throw new ImportDraftError('import_source_changed', 'The export is not the one that was chosen (its manifest changed). Choose it again.');
        if (checked.state === 'missing' && input.allowUnsealed !== true) {
          throw new ImportDraftError('import_run_unsealed', 'The export has no manifest, so nobody can tell whether it is unchanged. Fetch it again with the current export script, or start the run with allowUnsealed.');
        }
        const notReady = (['bank', 'account', 'invoice'] as const).filter((kind) => built.mappings[kind].state === 'incomplete' || built.mappings[kind].state === 'unchecked');
        if (notReady.length > 0) throw new ImportDraftError('import_run_mapping_not_ready', `A saved mapping is not complete or cannot be checked yet (${notReady.join(', ')}). Finish it or save an empty one first.`);
        if (built.plan.blockingResources.length > 0) {
          throw new ImportDraftError('import_run_blocking_resources', `Essential resources of the export are missing (${built.plan.blockingResources.join(', ')}).`);
        }
        const periods = await context.tx.get(TAX_PROFILE_STORE).list();
        const uncovered = taxProfileGapsOf(built.plan, periods);
        if (uncovered.length > 0) throw new ImportDraftError(TAX_PROFILE_MISSING, taxProfileGapMessage(uncovered, periods));
        if (built.plan.problems.some((problem) => (problem.reason as string) === 'currency_foreign_choice_missing')) {
          throw new ImportDraftError('import_foreign_currency_choice_missing', 'The export holds vouchers in a foreign currency in open years. Choose how they are converted first.');
        }
        const undecided = undecidedOf(built);
        if (undecided > 0) throw new ImportDraftError('import_run_undecided', `${undecided} document(s) that fall out of the import are not decided yet.`);
        if (input.confirmClosedThroughYear !== draft.closedThroughYear) {
          throw new ImportDraftError('import_run_closed_year_differs', 'The year that was confirmed is not the last closed year of the draft. Look at the draft again.');
        }
        const userId = context.actor.type === 'user' ? context.actor.id : context.actor.onBehalfOfUserId;
        if (userId === undefined) throw new ImportDraftError('import_run_needs_person', 'The import runs as a person; this caller acts for none.');
        const baseCurrency = (await organizationOf(context)).baseCurrency;
        const organizationId = context.organizationId;
        const previous = job.status(organizationId);
        if (!job.reserve(organizationId)) throw new ImportDraftError('import_run_busy', 'A run of this organization is working. Wait for it to finish.');
        // as the dry run adds them: no manifest, no bank mapping
        const extraProblems: ProblemCount[] = [];
        if (built.seal.state === 'missing') extraProblems.push({ reason: 'manifest_missing', kind: 'resource', count: 1 });
        if (built.mappings.bank.state !== 'ok') extraProblems.push({ reason: 'bank_mapping_missing', kind: 'resource', count: 1 });
        // the work starts when the transaction of this command is over, not inside it
        context.tx.get(COMMIT_HOOKS).add(
          () => void job.launch({ organizationId, userId, exportName, manifestSha256: draft.manifestSha256 ?? null, plan: built.plan, country: built.country, baseCurrency, extraProblems }),
          () => job.release(organizationId, previous),
        );
        return { started: true as const };
      },
    }),
  );

  registry.register(
    defineCommand({
      name: 'import_draft.run_status',
      description:
        'The state of the import run of this organization: idle, running, finished or failed, when it started and finished, the last progress lines of the runner (counts only), the report of a finished run and, for a failed one, a short code. ' +
        'The state is in the memory of the server process. After a restart it is answered from the newest import run of the source system in the database: `unknown_after_restart` when that run is still marked running (it was interrupted or is not known to be working), otherwise finished or failed, with its counts and without progress lines. Read-only.',
      input: z.object({}),
      output: z.object({
        state: runStateSchema,
        /** What the run shown does: the import, or the invoice archive alone (`import_draft.archive_invoices`; kept in memory only). */
        task: z.enum(['import', 'invoice_archive']),
        /** `memory`: this process ran it; `database`: answered from the newest import run; `none`: nothing was run. */
        origin: z.enum(['memory', 'database', 'none']),
        startedAt: z.string().nullable(),
        finishedAt: z.string().nullable(),
        progress: z.array(z.string()),
        report: appliedReportSchema.nullable(),
        failure: z.object({ code: z.string(), message: z.string().nullable() }).nullable(),
        /** The newest import run of the source system in the database. */
        run: importRunSchema.nullable(),
      }),
      scope: 'import:read',
      risk: 'read',
      handler: async (_input, context) => {
        service(importer);
        const newest = (await context.tx.get(IMPORT_STORE).listRuns({ sourceSystem: SOURCE_SYSTEM, limit: 1 }))[0];
        const run = newest === undefined ? null : { id: newest.id, status: newest.status, cutoverDate: newest.cutoverDate, closedThroughYear: newest.closedThroughYear, startedAt: newest.startedAt, finishedAt: newest.finishedAt, counts: plain({ ...newest.counts }) };
        const memory = job?.status(context.organizationId);
        if (memory !== undefined) {
          return { state: memory.state, task: memory.task, origin: 'memory' as const, startedAt: memory.startedAt, finishedAt: memory.finishedAt, progress: [...memory.progress], report: memory.report === null ? null : plain(memory.report), failure: memory.failure === null ? null : { ...memory.failure }, run };
        }
        if (newest === undefined) return { state: 'idle' as const, task: 'import' as const, origin: 'none' as const, startedAt: null, finishedAt: null, progress: [], report: null, failure: null, run };
        const state = newest.status === 'running' ? ('unknown_after_restart' as const) : newest.status === 'completed' ? ('finished' as const) : ('failed' as const);
        return { state, task: 'import' as const, origin: 'database' as const, startedAt: newest.startedAt, finishedAt: newest.finishedAt, progress: [], report: null, failure: null, run };
      },
    }),
  );

  // -- the fetch of the export (ADR-0024, step 4a) ------------------------------------------------------------------------------------
  const fetchStateSchema = z.enum(['idle', 'running', 'finished', 'failed', 'cancelled']);
  const needFetchJob = (): ImportFetchJob => {
    if (fetchJob === undefined || importer === undefined) throw new ImportDraftError('import_not_configured', 'The import is not set up on this server (MARIE_IMPORT_DIR).');
    return fetchJob;
  };

  registry.register(
    defineCommand({
      name: 'import_draft.fetch_export',
      description:
        'Fetch the export from the old system (sevdesk) with an API token the person types in, into the import folder of the server. The server sends the token only as the Authorization header of GET requests to the old system, ' +
        'holds it in memory for the time of the fetch and stores it nowhere (not in the audit log, not in a file). A PERSON starts it: an agent is refused, because a token must not pass through a model. ' +
        'It answers at once; ask `import_draft.fetch_status` for the progress. The export gets a new directory name (sevdesk-YYYY-MM-DD-HHMM) and is sealed with a manifest; nothing is overwritten. It does not choose the export for the draft: choose it in the source step, where the seal is checked. ' +
        'Refused without the import folder, while a fetch or an import run of this organization works, and when the server cannot write to the import folder.',
      input: z.object({ token: z.string().regex(/^[\x21-\x7e]{8,200}$/, 'The token is 8 to 200 visible characters without spaces.') }),
      output: z.object({ started: z.literal(true) }),
      scope: 'import:write',
      // It changes no books. It writes files into the import folder (like an upload: `draft`) and it sends a secret to one fixed host, but only on the
      // person's own call and never as a pending action: an agent is refused by the handler and by `preview`, so no input is ever held for confirmation.
      risk: 'draft',
      inverse: 'import_draft.cancel_fetch',
      auditInput: () => ({ tokenGiven: true }),
      preview: () => {
        throw new ImportDraftError('import_fetch_needs_person', 'A person types the token in; an agent may not start the fetch.');
      },
      handler: async (input, context) => {
        const fetching = needFetchJob();
        if (context.actor.type !== 'user') throw new ImportDraftError('import_fetch_needs_person', 'A person types the token in; an agent may not start the fetch.');
        const organizationId = context.organizationId;
        if (job?.isRunning(organizationId) === true) throw new ImportDraftError('import_fetch_busy', 'An import run of this organization is working. Wait for it to finish.');
        await fetching.checkWritable(organizationId);
        const previous = fetching.status(organizationId);
        if (!fetching.reserve(organizationId)) throw new ImportDraftError('import_fetch_busy', 'A fetch of this organization is working. Wait for it to finish.');
        const box: TokenBox = { token: input.token };
        // the work starts when the transaction of this command is over, not inside it
        context.tx.get(COMMIT_HOOKS).add(
          () => void fetching.launch(organizationId, box),
          () => {
            box.token = '';
            fetching.release(organizationId, previous);
          },
        );
        return { started: true as const };
      },
    }),
  );

  registry.register(
    defineCommand({
      name: 'import_draft.fetch_status',
      description:
        'The state of the fetch of the export of this organization: idle, running, finished, failed or cancelled; when it started and finished; the progress (the fixed name of the resource being fetched, how many resources and files are done; no names and no amounts of the account); ' +
        'the code of a failure (import_fetch_unauthorized, import_fetch_rate_limited, import_fetch_network, import_fetch_unexpected_response, import_fetch_disk) and, for a finished fetch, the name of the export in the import folder. ' +
        'The state is in the memory of the server process: after a restart it is idle. Read-only.',
      input: z.object({}),
      output: z.object({
        state: fetchStateSchema,
        startedAt: z.string().nullable(),
        finishedAt: z.string().nullable(),
        progress: z.object({ resource: z.string().nullable(), resourcesDone: z.int(), resourcesTotal: z.int(), filesDone: z.int(), filesTotal: z.int().nullable() }).nullable(),
        failureCode: z.string().nullable(),
        exportName: z.string().nullable(),
      }),
      scope: 'import:read',
      risk: 'read',
      handler: (_input, context) => {
        const status = needFetchJob().status(context.organizationId);
        return { ...status, progress: status.progress === null ? null : { ...status.progress } };
      },
    }),
  );

  registry.register(
    defineCommand({
      name: 'import_draft.cancel_fetch',
      description: 'Cancel the fetch of the export that is working: the request in flight is aborted and what was written is removed. Refused when no fetch works. The state becomes cancelled.',
      input: z.object({}),
      output: z.object({ cancelling: z.literal(true) }),
      scope: 'import:write',
      risk: 'draft',
      inverse: 'import_draft.fetch_export',
      handler: (_input, context) => {
        const fetching = needFetchJob();
        const organizationId = context.organizationId;
        if (!fetching.isRunning(organizationId)) throw new ImportDraftError('import_fetch_not_running', 'No fetch of this organization is working.');
        context.tx.get(COMMIT_HOOKS).add(() => void fetching.cancel(organizationId), () => undefined);
        return { cancelling: true as const };
      },
    }),
  );

  // -- the company data of the old system (a proposal for the company profile) -----------------------------------------------------------
  registry.register(
    defineCommand({
      name: 'import_draft.company_proposal',
      description:
        'A proposal for the company profile ("Meine Firma") from the company record of the export chosen in the import draft (the file of the old system\'s `/SevClient`): the fields it can fill (name, address, VAT and tax number, contact, IBAN and BIC, register number, days to pay, plain-text footer) ' +
        'and, per field it did not take, a code (never a value): the country and the small-business flag are never taken, a value that is empty, too long or of another shape is not. The seal of the export is checked as for the plan (a mismatch is refused). ' +
        '`available` is false with a code when no export is chosen (`import_source_missing`), the import is off (`import_not_configured`) or the export has no company record (`company_record_missing`). It changes nothing: saving is `organization_profile.set`, by a person, after looking. Read-only.',
      input: z.object({}),
      output: companyProposalSchema.extend({ available: z.boolean(), code: z.string().nullable(), exportName: z.string().nullable() }),
      scope: 'import:read',
      risk: 'read',
      handler: async (_input, context) => {
        const none = (code: string, exportName: string | null) => ({ available: false, code, exportName, proposal: {}, notTaken: [] });
        if (importer === undefined) return none('import_not_configured', null);
        const { draft } = await readDraft(context);
        if (draft === undefined || draft.exportName === null) return none('import_source_missing', null);
        const record = await importer.readCompanyRecord(context.organizationId, draft);
        if (record === undefined) return none('company_record_missing', draft.exportName);
        return { available: true, code: null, exportName: draft.exportName, ...companyProposal(record) };
      },
    }),
  );

  registry.register(
    defineCommand({
      name: 'import_draft.fetch_company_proposal',
      description:
        'The same proposal for the company profile, fetched from the old system (sevdesk) with an API token the person types in: one GET of the company record, with the network rules of the export fetch ' +
        '(fixed host, GET only, no redirect, the token only in the Authorization header). Nothing is written to disk or stored, and it works without the import folder. ' +
        'A PERSON calls it: an agent is refused, because a token must not pass through a model. It answers when the request is over (at most 15 seconds); a failure is a code (import_fetch_unauthorized, import_fetch_rate_limited, import_fetch_network, import_fetch_unexpected_response). ' +
        'It changes nothing in the books or in the profile: saving is `organization_profile.set`, by a person, after looking.',
      input: z.object({ token: z.string().regex(/^[\x21-\x7e]{8,200}$/, 'The token is 8 to 200 visible characters without spaces.') }),
      output: companyProposalSchema,
      scope: 'import:write',
      // It changes no books and writes nothing. It is `draft` (not `read`) only so that the call reaches the audit log, as "a token was given", and because it
      // sends a secret to one fixed host. An agent is refused by the handler and by `preview`, so no input is ever held for confirmation. It is its own inverse: there is nothing to undo.
      risk: 'draft',
      inverse: 'import_draft.fetch_company_proposal',
      auditInput: () => ({ tokenGiven: true }),
      // The proposal is the company's legal name, address, VAT id, tax number, e-mail, phone, IBAN and BIC: the log keeps which fields came and what was not taken.
      auditOutput: (output) => ({ proposedFields: Object.keys(output.proposal).sort(), notTaken: output.notTaken.map((item) => ({ field: item.field, code: item.code })) }),
      preview: () => {
        throw new ImportDraftError('import_fetch_needs_person', 'A person types the token in; an agent may not fetch the company data.');
      },
      handler: async (input, context) => {
        if (context.actor.type !== 'user') throw new ImportDraftError('import_fetch_needs_person', 'A person types the token in; an agent may not fetch the company data.');
        // One request inside the transaction of this command, so it holds a database connection. It runs through the gate of `external-calls.ts`: at most
        // three such calls at once in the process (a fourth fails at once with import_fetch_busy), and the gate ends the call a little after the request's own timeout.
        const timeoutMs = companyFetch.timeoutMs ?? COMPANY_FETCH_TIMEOUT_MS;
        let record: unknown;
        try {
          record = await (companyFetch.gate ?? externalCalls).run(timeoutMs + (companyFetch.deadlineMarginMs ?? 2000), (signal) =>
            fetchCompanyRecord({ token: input.token, fetch: companyFetch.fetch ?? globalThis.fetch, timeoutMs, signal }),
          );
        } catch (error) {
          if (error instanceof FetchExportError) throw new ImportDraftError(error.code, error.message);
          if (error instanceof ExternalCallError && error.code === 'busy') throw new ImportDraftError('import_fetch_busy', 'Other requests to outside servers are running. Try again in a moment.');
          throw new ImportDraftError('import_fetch_network', 'The old system could not be reached.');
        }
        return companyProposal(record);
      },
    }),
  );

  const decisionKey = z.object({ sourceKind, sourceId });
  const decisionOutput = z.object({ sourceKind, sourceId, reason: z.string(), choice });
  registry.register(
    defineCommand({
      name: 'import_draft.decide',
      description:
        'Decide what happens to documents that fall out of the import. Either `decisions` (each: sourceKind, sourceId, the reason it answers, the choice), or, for a group, `choice` ("leave_out" or "as_receipt_for_review") with at least one of `reason` (omitted: all reasons) and `alternative` ' +
        '(true: only undecided documents that offer "as_receipt_for_review"; false: only undecided documents whose one choice is "leave_out"; omitted: every undecided document of the reason). "as_receipt_for_review" is applied only to documents that offer it, whatever `alternative` says. An empty selection decides nothing and is no error. ' +
        'Every decision is checked against the current plan (the document is on the list with that reason and the choice is offered, and for "as_receipt_for_review" the plan holds a receipt for the voucher): one that does not fit refuses all of them. ' +
        '"leave_out": the document is not imported (it stays in the sealed export). "as_receipt_for_review": the voucher comes in as a receipt in review with its original file and what the export holds (a revenue voucher as an income receipt; an issued invoice as an income receipt with its number as document number and the customer as the other party), not booked, not matched, no payment taken over; a voucher held for its payment takes the categories and tax codes of the account mapping where it has them. A choice never makes a tax treatment. Replaces an earlier decision for the same document. ' +
        'Documents that only WAIT for an input of the person (`waitsFor` of `import_draft.list_exceptions`) are not part of a group by default: a group (`alternative` too) leaves them out. A document that waits for the account or the invoice mapping can be left out knowingly: name it in `decisions`, or decide the group of one `reason` with `waiting: true` (every open waiting document of it; `waiting` needs `reason`). ' +
        'A document that waits for the foreign-currency choice takes no decision (`import_decision_waiting_for_foreign_currency`; a group skips it): choose the conversion first (`import_draft.set_foreign_currency`).',
      input: z.object({
        decisions: z.array(z.object({ sourceKind, sourceId, reason: z.string().min(1).max(100), choice })).min(1).max(5000).optional(),
        reason: z.string().min(1).max(100).optional(),
        alternative: z.boolean().optional(),
        waiting: z.literal(true).optional(),
        choice: choice.optional(),
      }),
      output: z.object({ decided: z.array(decisionOutput), undecided: z.int() }),
      scope: 'import:write',
      risk: 'draft',
      inverse: 'import_draft.undecide',
      handler: async (input, context) => {
        const { draft, built } = await needPlan(service(importer), context);
        const byGroup = input.reason !== undefined || input.choice !== undefined || input.alternative !== undefined || input.waiting !== undefined;
        if ((input.decisions === undefined) === !byGroup || (byGroup && (input.choice === undefined || (input.reason === undefined && input.alternative === undefined) || (input.waiting !== undefined && input.reason === undefined)))) {
          throw new ImportDraftError('import_decision_input', 'Give either decisions, or choice with reason and/or alternative for a group.');
        }
        let proposed: NewImportDecision[];
        if (input.decisions !== undefined) {
          const last = new Map<string, NewImportDecision>();
          for (const decision of input.decisions) last.set(`${decision.sourceKind}:${decision.sourceId}`, decision);
          proposed = [...last.values()];
          // the same check as when the plan applies stored decisions, against the plan without them
          const checked = applyDecisions(built.base, proposed as ImportDecision[], built.country);
          if (checked.stale > 0 || checked.unknown > 0) {
            throw new ImportDraftError('import_decision_refused', `${checked.unknown} decision(s) name no document of the list and ${checked.stale} do not fit its reason or the choices offered. Nothing was stored.`);
          }
          const byKey = new Map(built.plan.exceptions.map((exception) => [`${exception.sourceKind}:${exception.sourceId}`, exception]));
          const waitingForCurrency = proposed.filter((decision) => {
            const exception = byKey.get(`${decision.sourceKind}:${decision.sourceId}`);
            return exception !== undefined && waitsForOf(exception, built.mappings) === 'foreign_currency';
          });
          if (waitingForCurrency.length > 0) {
            throw new ImportDraftError('import_decision_waiting_for_foreign_currency', `${waitingForCurrency.length} document(s) wait for the choice of how foreign-currency vouchers are converted and take no decision yet. Nothing was stored.`);
          }
        } else {
          const group = built.plan.exceptions.filter((exception) => input.reason === undefined || exception.reason === input.reason);
          if (input.reason !== undefined && group.length === 0) throw new ImportDraftError('import_group_unknown', 'No document of the list has that reason.');
          const chosen = input.choice as 'leave_out' | 'as_receipt_for_review';
          proposed = group
            .filter((exception) => {
              const waits = waitsForOf(exception, built.mappings);
              // a document that waits for the foreign-currency choice is never decided; one that waits for a mapping only when it is asked for
              if (waits === 'foreign_currency' || (waits !== null) !== (input.waiting === true)) return false;
              return exception.decision === null && (input.alternative === undefined || offersReview(exception) === input.alternative) && exception.choices.includes(chosen);
            })
            .map((exception) => ({ sourceKind: exception.sourceKind, sourceId: exception.sourceId, reason: exception.reason, choice: chosen }));
        }
        if (proposed.length > 0) await context.tx.get(IMPORT_DRAFT_STORE).putDecisions(draft.id, proposed);
        const touched = new Set(proposed.map((decision) => `${decision.sourceKind}:${decision.sourceId}`));
        const undecided = built.plan.exceptions.filter((exception) => exception.decision === null && !touched.has(`${exception.sourceKind}:${exception.sourceId}`) && waitsForOf(exception, built.mappings) !== 'foreign_currency').length;
        return { decided: proposed.map((decision) => ({ sourceKind: decision.sourceKind, sourceId: decision.sourceId, reason: decision.reason, choice: decision.choice })), undecided };
      },
    }),
  );

  registry.register(
    defineCommand({
      name: 'import_draft.undecide',
      description:
        'Take back decisions about documents that fall out of the import: the documents are undecided again. Either `keys`; or a group, by `reason` and/or `alternative` (true: the documents that offer "as_receipt_for_review"; false: those whose one choice is "leave_out"), optionally only the ones decided with `choice` ' +
        '(the way back of the group form of `import_draft.decide`; a group never takes back the documents that only wait for an input); or `waiting: true`: every document that waits for the account or the invoice mapping is taken back. A document without a decision is skipped. The answer lists the ones that were taken back.',
      input: z.object({ keys: z.array(decisionKey).min(1).max(5000).optional(), reason: z.string().min(1).max(100).optional(), alternative: z.boolean().optional(), choice: choice.optional(), waiting: z.literal(true).optional() }),
      output: z.object({ removed: z.array(decisionKey) }),
      scope: 'import:write',
      risk: 'draft',
      inverse: 'import_draft.decide',
      handler: async (input, context) => {
        const byGroup = input.reason !== undefined || input.alternative !== undefined || input.choice !== undefined;
        if ([input.keys !== undefined, byGroup, input.waiting !== undefined].filter(Boolean).length !== 1 || (byGroup && input.reason === undefined && input.alternative === undefined)) {
          throw new ImportDraftError('import_decision_input', 'Give either keys, or a group (reason and/or alternative, optionally choice), or waiting true.');
        }
        service(importer);
        const { draft, decisions } = await readDraft(context);
        if (draft === undefined) return { removed: [] };
        let keys = input.keys;
        if (keys === undefined) {
          const { built } = await needPlan(service(importer), context);
          keys = built.plan.exceptions
            .filter((exception) => {
              const waits = waitsForOf(exception, built.mappings);
              if (input.waiting === true) return waits !== null;
              return (
                waits === null &&
                (input.reason === undefined || exception.reason === input.reason) &&
                (input.alternative === undefined || offersReview(exception) === input.alternative) &&
                (input.choice === undefined || exception.decision === input.choice)
              );
            })
            .map((exception) => ({ sourceKind: exception.sourceKind, sourceId: exception.sourceId }));
        }
        const stored = new Set(decisions.map((decision) => `${decision.sourceKind}:${decision.sourceId}`));
        const seen = new Set<string>();
        const removed = keys.filter((key) => {
          const id = `${key.sourceKind}:${key.sourceId}`;
          if (!stored.has(id) || seen.has(id)) return false;
          seen.add(id);
          return true;
        });
        if (removed.length > 0) await context.tx.get(IMPORT_DRAFT_STORE).removeDecisions(draft.id, removed);
        return { removed: removed.map((key) => ({ sourceKind: key.sourceKind, sourceId: key.sourceId })) };
      },
    }),
  );
}
