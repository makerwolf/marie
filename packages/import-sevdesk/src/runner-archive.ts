/**
 * The invoice archive (ADR-0067): applies `plan.archivedInvoices` through `archived_invoice.import`. `applyPlan` calls it at its end, and it runs on its own
 * (`applyInvoiceArchiveOnly`) for an organization whose import is done already: then it resolves contacts and payment entries through `import.list_refs` and
 * creates nothing but archive rows. It posts nothing and starts no import run.
 *
 * Left out: the planned open invoices and their cancellations, and every invoice that is a document of MARIE. Resumable: an invoice that is in the archive
 * already only gets the entry links it lacks. Counts only.
 */
import { encodeBase64 } from '@marie/files';
import { SOURCE_SYSTEM } from './plan.js';
import type { ImportPlan } from './plan.js';
import { Problems, rejectedReason } from './reasons.js';
import type { AppliedInvoiceArchive, AppliedSummary } from './report.js';
import { fillAssetDetails } from './runner-assets.js';
import { fillTitles } from './runner-titles.js';
import { Refused } from './runner-open.js';
import { RunnerError, type RunnerOptions, type RunnerPorts } from './runner.js';

export interface InvoiceArchiveContext {
  /** The import run this is part of; absent when the archive is written on its own. */
  readonly runId?: string | undefined;
  readonly problems: Problems;
  /** The contacts of MARIE by the source id of the contact. */
  readonly contactIds: ReadonlyMap<string, string>;
  /** The journal entries of MARIE by `<sourceKind>:<sourceId>` of the payment. */
  readonly entryIds: ReadonlyMap<string, string>;
  /** Source ids of invoices that are documents of MARIE. */
  readonly documentSourceIds: ReadonlySet<string>;
  /** The invoices that are in the archive already, source id to id. */
  readonly archivedIds: ReadonlyMap<string, string>;
  readonly log: (line: string) => void;
}

export const entryRefKey = (entry: { readonly sourceKind: string; readonly sourceId: string }): string => `${entry.sourceKind}:${entry.sourceId}`;

export async function applyInvoiceArchive(
  plan: ImportPlan,
  ports: { call(name: string, input: unknown): Promise<Record<string, any>>; readFile(fileName: string): Promise<Uint8Array> },
  context: InvoiceArchiveContext,
): Promise<AppliedInvoiceArchive | undefined> {
  if (plan.archivedInvoices.length === 0) return undefined;
  const becomesDocument = new Set(plan.openInvoices.flatMap((invoice) => [invoice.sourceId, ...(invoice.cancellation === null ? [] : [invoice.cancellation.sourceId])]));
  const counts = { created: 0, existing: 0 };
  const refused: Record<string, number> = {};
  let withFile = 0;
  let skipped = 0;
  let done = 0;
  for (const invoice of plan.archivedInvoices) {
    done += 1;
    if (done % 500 === 0) context.log(`invoice archive: ${done} of ${plan.archivedInvoices.length}`);
    if (becomesDocument.has(invoice.sourceId) || context.documentSourceIds.has(invoice.sourceId)) {
      skipped += 1;
      continue;
    }
    const entryIds = invoice.entries.map((entry) => context.entryIds.get(entryRefKey(entry))).filter((id): id is string => id !== undefined);
    const archivedId = context.archivedIds.get(invoice.sourceId);
    const existing = archivedId !== undefined;
    try {
      // a row that is there is written to only for an entry it does not have yet (a read is not audited, a write is)
      if (existing) {
        const linked = entryIds.length === 0 ? [] : ((await ports.call('archived_invoice.get', { id: archivedId }))['entries'] as Array<{ id: string }>).map((entry) => entry.id);
        if (entryIds.every((entryId) => linked.includes(entryId))) {
          counts.existing += 1;
          continue;
        }
      }
      const pdf = existing || invoice.fileName === null ? undefined : encodeBase64(await ports.readFile(invoice.fileName));
      const { sourceId, contactSourceId, entries: _entries, fileName: _fileName, ...fields } = invoice;
      const output = await ports.call('archived_invoice.import', {
        ...(context.runId !== undefined && { runId: context.runId }),
        sourceSystem: SOURCE_SYSTEM,
        sourceId,
        ...fields,
        contactId: contactSourceId === null ? null : (context.contactIds.get(contactSourceId) ?? null),
        entryIds,
        ...(pdf !== undefined && { pdfBase64: pdf }),
      });
      counts[output['created'] === true ? 'created' : 'existing'] += 1;
      if (output['fileStored'] === true) withFile += 1;
      if (output['fileShared'] === true) context.problems.add('file_content_shared', 'file');
      if (output['retentionBasis'] === 'capture_date') context.problems.add('retention_capture_date_used', 'file');
      if (output['retentionExpired'] === true) context.problems.add('retention_already_expired', 'file');
    } catch (error) {
      if (!(error instanceof Refused)) throw error;
      const reason = rejectedReason(error.code);
      context.problems.add(reason, 'invoice');
      refused[reason] = (refused[reason] ?? 0) + 1;
    }
  }
  context.log(`invoice archive: ${counts.created} added, ${counts.existing} already there, ${skipped} are documents`);
  return { planned: plan.archivedInvoices.length, ...counts, withFile, skipped, refused };
}

/** The archive alone, for an organization that was imported already (ADR-0067, section 3): nothing else is written. */
export async function applyInvoiceArchiveOnly(plan: ImportPlan, ports: RunnerPorts, options: RunnerOptions = {}): Promise<AppliedSummary> {
  const log = options.log ?? (() => undefined);
  if (plan.blockingResources.length > 0) {
    throw new RunnerError(`The export lacks essential resources (${plan.blockingResources.join(', ')}); refusing to import a plan built without them.`);
  }
  const call = async (name: string, input: unknown): Promise<Record<string, any>> => {
    const result = await ports.execute(name, input);
    if (result.status === 'executed') return result.output as Record<string, any>;
    if (result.status === 'rejected') throw new Refused(result.code ?? result.reason);
    throw new RunnerError(`${name} was held for confirmation; the import must run as a person.`);
  };
  const refsOf = async (kind: string): Promise<Map<string, string>> => {
    const found = new Map<string, string>();
    let afterId: string | undefined;
    for (;;) {
      const page = await call('import.list_refs', { sourceSystem: SOURCE_SYSTEM, sourceKind: kind, limit: 1000, ...(afterId !== undefined && { afterId }) });
      for (const reference of page['references'] as Array<{ sourceId: string; targetId: string }>) found.set(reference.sourceId, reference.targetId);
      afterId = (page['nextAfterId'] as string | null) ?? undefined;
      if (afterId === undefined) return found;
    }
  };
  const entryIds = new Map<string, string>();
  for (const sourceKind of ['payment_link', 'unlinked_payment']) for (const [sourceId, id] of await refsOf(sourceKind)) entryIds.set(entryRefKey({ sourceKind, sourceId }), id);
  const problems = new Problems();
  // what was there before the archive is written: new rows take their title from `archived_invoice.import`
  const invoiceRefs = await refsOf('invoice');
  const archivedRefs = await refsOf('archived_invoice');
  const titles = await fillTitles(plan, call, { invoices: invoiceRefs, estimates: await refsOf('estimate'), archived: archivedRefs });
  const assetDetails = await fillAssetDetails(plan, call, await refsOf('voucher'));
  const invoiceArchive = await applyInvoiceArchive(
    plan,
    { call, readFile: (name) => ports.readFile(name) },
    {
      problems,
      contactIds: await refsOf('contact'),
      entryIds,
      documentSourceIds: new Set(invoiceRefs.keys()),
      archivedIds: archivedRefs,
      log,
    },
  );
  const none = { created: 0, existing: 0 };
  return {
    status: 'completed',
    accounts: none,
    receipts: none,
    entries: none,
    contacts: none,
    items: none,
    receiptsWithFileStored: 0,
    accountsArchived: 0,
    yearsClosed: [],
    yearsLeftOpen: [],
    ...(invoiceArchive !== undefined && { invoiceArchive }),
    ...(titles !== undefined && { titles }),
    ...(assetDetails !== undefined && { assetDetails }),
    problems: problems.list(),
  };
}
