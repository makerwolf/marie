/**
 * The titles of records an earlier run made (ADR-0068, section 4). A record that is made now takes its title from the command that makes it; one that was
 * there before gets it here, only where it has none and none was removed. The read is not audited, and nothing is written when nothing is missing.
 */
import type { ImportPlan } from './plan.js';
import type { AppliedTitles } from './report.js';

export interface PlannedTitle {
  readonly targetId: string;
  readonly title: string;
}

/** The planned titles whose record exists, by the kind of record. The maps are source id to id in MARIE, per reference kind. */
export function titleTargets(
  plan: ImportPlan,
  known: { readonly invoices: ReadonlyMap<string, string>; readonly estimates: ReadonlyMap<string, string>; readonly archived: ReadonlyMap<string, string> },
): { documents: PlannedTitle[]; archived: PlannedTitle[] } {
  const documents: PlannedTitle[] = [];
  const archived: PlannedTitle[] = [];
  const put = (list: PlannedTitle[], targetId: string | undefined, title: string | null): boolean => {
    if (targetId === undefined || title === null) return false;
    list.push({ targetId, title });
    return true;
  };
  for (const invoice of plan.openInvoices) put(documents, known.invoices.get(invoice.sourceId), invoice.title);
  for (const estimate of plan.estimates) put(documents, known.estimates.get(estimate.sourceId), estimate.title);
  const planned = new Set(plan.openInvoices.map((invoice) => invoice.sourceId));
  // an invoice of a closed year is a document of MARIE when an earlier run had it open, else a row of the archive
  for (const invoice of plan.archivedInvoices) {
    if (planned.has(invoice.sourceId)) continue;
    if (!put(documents, known.invoices.get(invoice.sourceId), invoice.title)) put(archived, known.archived.get(invoice.sourceId), invoice.title);
  }
  return { documents, archived };
}

const BATCH = 500;

export async function fillTitles(
  plan: ImportPlan,
  call: (name: string, input: unknown) => Promise<Record<string, any>>,
  known: Parameters<typeof titleTargets>[1],
): Promise<AppliedTitles | undefined> {
  const targets = titleTargets(plan, known);
  const total = targets.documents.length + targets.archived.length;
  if (total === 0) return undefined;
  let added = 0;
  for (let offset = 0; offset < Math.max(targets.documents.length, targets.archived.length); offset += BATCH) {
    const documents = targets.documents.slice(offset, offset + BATCH);
    const archived = targets.archived.slice(offset, offset + BATCH);
    const missing = (await call('import.titles_missing', { documentIds: documents.map((entry) => entry.targetId), archivedIds: archived.map((entry) => entry.targetId) })) as { documentIds: string[]; archivedIds: string[] };
    const pick = (entries: readonly PlannedTitle[], ids: readonly string[]) => {
      const wanted = new Set(ids);
      return entries.filter((entry) => wanted.has(entry.targetId)).map((entry) => ({ id: entry.targetId, title: entry.title }));
    };
    const write = { documents: pick(documents, missing.documentIds), archived: pick(archived, missing.archivedIds) };
    if (write.documents.length + write.archived.length > 0) added += (await call('import.set_titles', write))['added'] as number;
  }
  return { added, existing: total - added };
}
