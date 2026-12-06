/**
 * The links from the estimates of the old system to the invoices made from them (docs/spikes/0017-import-sevdesk-notes.md, "Estimates"): applies
 * `plan.estimateLinks` through `estimate.import_link`, after the estimates and the issued invoices exist. The link is `converted_to`, the one
 * `estimate.convert` makes; the status of the estimate is not changed. Both documents are of origin `import`.
 *
 * Resumable in every state: the command answers `created: false` for a link that is there. A pair whose estimate or invoice is not a document of MARIE
 * (its import was refused or it was left out) is skipped and counted; a refusal is counted as `rejected:<code>`. Counts only.
 */
import type { ImportPlan } from './plan.js';
import { Problems, rejectedReason } from './reasons.js';
import type { AppliedEstimateLinks } from './report.js';
import { Refused, type OpenPartPorts } from './runner-open.js';

export interface EstimateLinksContext {
  readonly runId: string;
  readonly problems: Problems;
  /** The estimates of MARIE by the source id of the order (made by this run or an earlier one). */
  readonly estimateIds: ReadonlyMap<string, string>;
  /** The invoices of MARIE by the source id of the invoice. */
  readonly invoiceIds: ReadonlyMap<string, string>;
  readonly log: (line: string) => void;
}

export async function applyEstimateLinks(plan: ImportPlan, ports: Pick<OpenPartPorts, 'call'>, context: EstimateLinksContext): Promise<AppliedEstimateLinks | undefined> {
  if (plan.estimateLinks.length === 0 && plan.estimateLinksInvoiceNotImported === 0) return undefined;
  const counts = { created: 0, existing: 0, skipped: 0 };
  const refused: Record<string, number> = {};
  for (const link of plan.estimateLinks) {
    const estimateId = context.estimateIds.get(link.estimateSourceId);
    const invoiceId = context.invoiceIds.get(link.invoiceSourceId);
    if (estimateId === undefined || invoiceId === undefined) {
      counts.skipped += 1;
      continue;
    }
    try {
      const made = await ports.call('estimate.import_link', { runId: context.runId, estimateId, invoiceId });
      counts[made['created'] === true ? 'created' : 'existing'] += 1;
    } catch (error) {
      if (!(error instanceof Refused)) throw error;
      const reason = rejectedReason(error.code);
      context.problems.add(reason, 'estimate');
      refused[reason] = (refused[reason] ?? 0) + 1;
    }
  }
  context.log(`estimate links: ${counts.created} created, ${counts.existing} already there, ${counts.skipped} skipped`);
  return { planned: plan.estimateLinks.length, ...counts, invoiceNotImported: plan.estimateLinksInvoiceNotImported, refused };
}
