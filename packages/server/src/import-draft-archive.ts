/**
 * The invoice archive of an import that is done already (ADR-0067, section 3): `import_draft.archive_invoices` writes the archive from the export of the
 * draft and nothing else, and `invoiceArchiveOf` says for `import_draft.get` how much there is to write.
 */
import { COMMIT_HOOKS, defineCommand, type CommandRegistry, type HandlerContext } from '@marie/core';
import { assetDetailTargets, titleTargets, type ImportPlan, type ProblemCount } from '@marie/import-sevdesk';
import { IMPORT_STORE, organizationOf, pendingAssetDetails, type ImportDraft, type ImportRun } from '@marie/ledger';
import { ARCHIVED_INVOICE_STORE, DOCUMENT_STORE } from '@marie/invoicing';
import { z } from 'zod';
import { needPlan, service, SOURCE_SYSTEM } from './import-draft-schemas.js';
import { ImportDraftError, type ImportDraftService } from './import-draft-service.js';
import type { ImportRunJob } from './import-run-job.js';

/** The newest completed import run of the source system, the one that says which years are imported. */
async function completedRun(context: HandlerContext): Promise<ImportRun | undefined> {
  return (await context.tx.get(IMPORT_STORE).listRuns({ sourceSystem: SOURCE_SYSTEM, limit: 100 })).find((run) => run.status === 'completed');
}

const sameScope = (run: ImportRun, draft: ImportDraft): boolean => run.cutoverDate === draft.cutoverDate && run.closedThroughYear === draft.closedThroughYear;

/** Source id to id in MARIE, of the references of one kind. */
export async function refTargets(context: HandlerContext, sourceKind: string): Promise<Map<string, string>> {
  const found = new Map<string, string>();
  let afterId: string | undefined;
  for (;;) {
    const page = await context.tx.get(IMPORT_STORE).listReferences({ sourceSystem: SOURCE_SYSTEM, sourceKind, limit: 1000, ...(afterId !== undefined && { afterId }) });
    for (const reference of page) found.set(reference.sourceId, reference.targetId);
    if (page.length < 1000) return found;
    afterId = page.at(-1)?.id;
  }
}

const refIds = async (context: HandlerContext, sourceKind: string): Promise<Set<string>> => new Set((await refTargets(context, sourceKind)).keys());

export const invoiceArchiveSchema = z.object({
  /** Invoices of the export the archive takes (those that are documents of MARIE left out); null without a plan. */
  planned: z.int().nullable(),
  /** How many of the planned ones are in the archive; all archived invoices of the source without a plan. */
  archived: z.int(),
  /** Planned titles (ADR-0068) whose imported record has no title and never had one removed; the archive run adds them. Null without a plan. */
  titlesMissing: z.int().nullable(),
  /** Planned details of the old asset register (ADR-0028 slice 4) that are not stored or differ, for receipts that exist; the archive run stores them. Null without a plan. */
  assetDetailsMissing: z.int().nullable(),
  /** A completed import run with the draft's cut-over date and last closed year exists: the archive can be written on its own. */
  available: z.boolean(),
});

export async function invoiceArchiveOf(context: HandlerContext, draft: ImportDraft | undefined, plan: ImportPlan | undefined): Promise<z.output<typeof invoiceArchiveSchema>> {
  const archived = await refIds(context, 'archived_invoice');
  const run = await completedRun(context);
  const available = draft !== undefined && run !== undefined && sameScope(run, draft);
  if (plan === undefined) return { planned: null, archived: archived.size, titlesMissing: null, assetDetailsMissing: null, available };
  const documents = await refIds(context, 'invoice');
  for (const invoice of plan.openInvoices) {
    documents.add(invoice.sourceId);
    if (invoice.cancellation !== null) documents.add(invoice.cancellation.sourceId);
  }
  const planned = plan.archivedInvoices.filter((invoice) => !documents.has(invoice.sourceId));
  const targets = titleTargets(plan, { invoices: await refTargets(context, 'invoice'), estimates: await refTargets(context, 'estimate'), archived: await refTargets(context, 'archived_invoice') });
  const titledDocuments = targets.documents.length === 0 ? new Set<string>() : await context.tx.get(DOCUMENT_STORE).titledIds(targets.documents.map((entry) => entry.targetId));
  const titledArchived = targets.archived.length === 0 ? new Set<string>() : await context.tx.get(ARCHIVED_INVOICE_STORE).titledIds(targets.archived.map((entry) => entry.targetId));
  const titlesMissing = targets.documents.filter((entry) => !titledDocuments.has(entry.targetId)).length + targets.archived.filter((entry) => !titledArchived.has(entry.targetId)).length;
  // the register is asked only when the export says something (the server without a database has none)
  const targetsOfAssets = assetDetailTargets(plan, await refTargets(context, 'voucher'));
  const assets = targetsOfAssets.length === 0 ? { missing: [], changed: [] } : await pendingAssetDetails(context, targetsOfAssets);
  return {
    planned: planned.length,
    archived: planned.filter((invoice) => archived.has(invoice.sourceId)).length,
    titlesMissing,
    assetDetailsMissing: assets.missing.length + assets.changed.length,
    available,
  };
}

export function registerImportDraftArchiveCommands(registry: CommandRegistry, importer: ImportDraftService | undefined, job?: ImportRunJob): void {
  registry.register(
    defineCommand({
      name: 'import_draft.archive_invoices',
      description:
        'Write the invoice archive (ADR-0067) for an import that was run already: the issued invoices of closed years from the export of the draft, with their PDFs, so that they can be found. ' +
        'It creates nothing but archive entries, missing titles (ADR-0068: invoices, estimates and archived invoices imported before get the title of the old heading, where they have none and none was removed) and what the asset register of the old system says about the asset proposals of receipts imported before (ADR-0028 slice 4; replaced while no asset was taken over): no journal entry, account or contact, and no year changes. It needs no mapping, tax profile or decision. ' +
        'IRREVERSIBLE: an archived invoice is never changed or deleted. Refused without a completed import run (import_archive_needs_run), when the cut-over date or the last closed year of the draft differ from that run ' +
        '(import_archive_scope_differs), while the seal of the export does not hold, while an export without a manifest is not allowed with `allowUnsealed`, and while a run of this organization is working. ' +
        'It answers at once; ask `import_draft.run_status` for the progress (task invoice_archive). Running it again adds only what is missing.',
      input: z.object({ allowUnsealed: z.boolean().optional() }),
      output: z.object({ started: z.literal(true) }),
      scope: 'import:write',
      risk: 'irreversible',
      handler: async (input, context) => {
        const source = service(importer);
        if (job === undefined) throw new ImportDraftError('import_not_configured', 'The import is not set up on this server (MARIE_IMPORT_DIR).');
        const { draft, built } = await needPlan(source, context);
        const exportName = draft.exportName as string;
        const run = await completedRun(context);
        if (run === undefined) throw new ImportDraftError('import_archive_needs_run', 'No import was completed yet. The import itself writes the invoice archive.');
        if (!sameScope(run, draft)) throw new ImportDraftError('import_archive_scope_differs', 'The cut-over date or the last closed year of the draft differ from the import that was run. Set them as they were.');
        // the seal, read from the files now and never from the cache
        const checked = await source.verifySeal(context.organizationId, exportName);
        if (checked.state === 'mismatch') throw new ImportDraftError('import_seal_mismatch', 'The files of the export are not what the manifest sealed. Fetch the export again.');
        if (checked.manifestSha256 !== draft.manifestSha256) throw new ImportDraftError('import_source_changed', 'The export is not the one that was chosen (its manifest changed). Choose it again.');
        if (checked.state === 'missing' && input.allowUnsealed !== true) {
          throw new ImportDraftError('import_run_unsealed', 'The export has no manifest, so nobody can tell whether it is unchanged. Fetch it again with the current export script, or start the run with allowUnsealed.');
        }
        if (built.plan.blockingResources.length > 0) {
          throw new ImportDraftError('import_run_blocking_resources', `Essential resources of the export are missing (${built.plan.blockingResources.join(', ')}).`);
        }
        const userId = context.actor.type === 'user' ? context.actor.id : context.actor.onBehalfOfUserId;
        if (userId === undefined) throw new ImportDraftError('import_run_needs_person', 'The import runs as a person; this caller acts for none.');
        const baseCurrency = (await organizationOf(context)).baseCurrency;
        const organizationId = context.organizationId;
        const previous = job.status(organizationId);
        if (!job.reserve(organizationId, 'invoice_archive')) throw new ImportDraftError('import_run_busy', 'A run of this organization is working. Wait for it to finish.');
        const extraProblems: ProblemCount[] = built.seal.state === 'missing' ? [{ reason: 'manifest_missing', kind: 'resource', count: 1 }] : [];
        context.tx.get(COMMIT_HOOKS).add(
          () => void job.launch({ organizationId, userId, exportName, manifestSha256: draft.manifestSha256 ?? null, plan: built.plan, country: built.country, baseCurrency, extraProblems, task: 'invoice_archive' }),
          () => job.release(organizationId, previous),
        );
        return { started: true as const };
      },
    }),
  );
}
