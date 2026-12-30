/**
 * The estimates of the old system (docs/spikes/0017-import-sevdesk-notes.md, "Estimates"): applies `plan.estimates` through the command layer, after the
 * issued invoices. An estimate of the old system is, afterwards, an ISSUED estimate of MARIE of origin `import` with its ORIGINAL PDF (MARIE did not render
 * it and says so), in the status the old system had (issued, accepted, declined). There is nothing to book: an estimate is no payment and no entry.
 *
 *  1. Before anything of this part is written: every category key is resolved against the chart of the organization (an active income category), every
 *     tax code is checked on the cut-over date (through the country port; the old estimates lie before what the country knows, so their own date is never
 *     asked about) and every planned number is looked up: a number that belongs to an estimate that was not imported from this source record is a
 *     collision. Any failure stops this part, with codes and counts; nothing else of the run is affected.
 *  2. `estimate.import_issued` makes the estimate (number as it is, original PDF, external reference of the kind `estimate` in the same transaction). A
 *     refusal is counted as `rejected:<code>`, the estimate stays out and the run goes on.
 *
 * Resumable in every state: an estimate that is there (an external reference of the kind `estimate`) is not made again. A second run changes nothing.
 * Counts and codes only: nothing of a record is ever put into a problem or a summary.
 */
import { encodeBase64 } from '@marie/files';
import { taxCodeFits } from './account-mapping.js';
import type { PlannedEstimate } from './estimates.js';
import type { ImportPlan } from './plan.js';
import { Problems, rejectedReason } from './reasons.js';
import type { AppliedEstimates } from './report.js';
import { Refused, type OpenPartPorts } from './runner-open.js';

type Output = Record<string, any>;

export interface EstimatesContext {
  readonly runId: string;
  readonly sourceSystem: string;
  readonly problems: Problems;
  /** The contacts of MARIE by the source id of the contact (made by this run or an earlier one). */
  readonly contactIds: ReadonlyMap<string, string>;
  /** The item of MARIE per part id of the export (the parts that were imported). */
  readonly itemIds: ReadonlyMap<string, string>;
  /** The estimate references that exist already (estimates of the earlier runs), by source id. */
  readonly knownEstimates: ReadonlyMap<string, string>;
  readonly log: (line: string) => void;
}

/** The kind of the external reference of an estimate. */
export const ESTIMATE_SOURCE_KIND = 'estimate';

/** Whether every line has a tax code that is valid for output tax on the cut-over date, with a rate that fits the line. */
function taxCodesFit(estimate: PlannedEstimate, plan: ImportPlan, ports: OpenPartPorts): boolean {
  let dates: string[];
  try {
    dates = [...new Set([plan.cutover, ports.country.rateDate({ paymentDate: plan.cutover, supplyDate: plan.cutover })])];
  } catch {
    return false;
  }
  for (const date of dates) {
    let codes;
    try {
      codes = ports.country.taxCodes(date);
    } catch {
      return false;
    }
    for (const line of estimate.lines) {
      const code = codes.find((candidate) => candidate.key === line.taxCodeKey);
      if (code === undefined || code.direction === 'input') return false;
      if (!taxCodeFits(code, { rateBp: line.rateBp, taxZero: line.tax === 0 })) return false;
    }
  }
  return true;
}

/** Step 1c: the planned numbers against the estimates that exist. A number of an estimate that this very source record made is no collision. */
async function countCollisions(estimates: readonly PlannedEstimate[], context: EstimatesContext, ports: OpenPartPorts): Promise<number> {
  const fresh = estimates.filter((estimate) => !context.knownEstimates.has(estimate.sourceId));
  const numbers = [...new Set(fresh.map((estimate) => estimate.number))];
  const taken = new Map<string, Array<{ sourceSystem: string; sourceKind: string; sourceId: string } | null>>();
  for (let offset = 0; offset < numbers.length; offset += 500) {
    const found = (await ports.call('estimate.find_by_number', { numbers: numbers.slice(offset, offset + 500) }))['found'] as Array<{ number: string; reference: { sourceSystem: string; sourceKind: string; sourceId: string } | null }>;
    for (const hit of found) taken.set(hit.number, [...(taken.get(hit.number) ?? []), hit.reference]);
  }
  let collisions = 0;
  for (const estimate of fresh) {
    const references = taken.get(estimate.number);
    if (references === undefined) continue;
    const ours = references.some((reference) => reference !== null && reference.sourceSystem === context.sourceSystem && reference.sourceKind === ESTIMATE_SOURCE_KIND && reference.sourceId === estimate.sourceId);
    if (!ours) collisions += 1;
  }
  return collisions;
}

const emptyResult = (stopped: boolean): AppliedEstimates => ({ stopped, estimates: { created: 0, existing: 0 }, issued: 0, accepted: 0, declined: 0, other: 0, withoutFile: 0, refused: {} });

export async function applyEstimates(plan: ImportPlan, ports: OpenPartPorts, context: EstimatesContext): Promise<AppliedEstimates | undefined> {
  const estimates = plan.estimates;
  const { problems } = context;
  if (estimates.length === 0) return undefined;

  // 1. nothing is written before the categories, the tax codes and the numbers are known to be usable
  const accounts = (await ports.call('account.list', { activeOnly: false }))['accounts'] as Array<{ id: string; active: boolean; kind: string; templateKey: string | null }>;
  const byTemplateKey = new Map(accounts.filter((account) => account.templateKey !== null).map((account) => [account.templateKey as string, account]));
  const accountOf = new Map<string, string>();
  let missing = 0;
  let archived = 0;
  let notIncome = 0;
  for (const key of new Set(estimates.flatMap((estimate) => estimate.lines.map((line) => line.categoryKey)))) {
    const account = byTemplateKey.get(key);
    if (account === undefined) missing += 1;
    else if (account.kind !== 'income') notIncome += 1;
    else if (!account.active) archived += 1;
    else accountOf.set(key, account.id);
  }
  problems.add('estimate_category_missing', 'account', missing);
  problems.add('estimate_category_archived', 'account', archived);
  problems.add('estimate_category_not_income', 'account', notIncome);
  const badCodes = estimates.filter((estimate) => !taxCodesFit(estimate, plan, ports)).length;
  problems.add('estimate_tax_code_invalid', 'estimate', badCodes);
  const collisions = await countCollisions(estimates, context, ports);
  problems.add('estimate_number_collision', 'estimate', collisions);
  if (missing + archived + notIncome > 0 || badCodes > 0 || collisions > 0) {
    problems.add('estimate_part_not_applied', 'estimate');
    context.log('estimates: not applied (a category, a tax code or a number cannot be used)');
    return emptyResult(true);
  }

  // 2. the estimates
  const counts = { created: 0, existing: 0 };
  const refused: Record<string, number> = {};
  const planned: Array<{ id: string; estimate: PlannedEstimate }> = [];
  let done = 0;
  for (const estimate of estimates) {
    done += 1;
    if (done % 200 === 0) context.log(`estimates: ${done} of ${estimates.length}`);
    let id = context.knownEstimates.get(estimate.sourceId);
    if (id !== undefined) {
      counts.existing += 1;
    } else {
      const contactId = estimate.contactSourceId === null ? null : (context.contactIds.get(estimate.contactSourceId) ?? null);
      if (estimate.contactSourceId !== null && contactId === null) problems.add('estimate_contact_not_imported', 'estimate');
      /** The item of a line: the one of its part; a part that was not imported leaves the line without one. */
      const itemOf = (partSourceId: string | null): string | null => (partSourceId === null ? null : (context.itemIds.get(partSourceId) ?? null));
      const itemLess = estimate.lines.filter((line) => line.partSourceId !== null && itemOf(line.partSourceId) === null).length;
      const pdf = estimate.fileName === null ? undefined : encodeBase64(await ports.readFile(estimate.fileName));
      let made: Output;
      try {
        made = await ports.call('estimate.import_issued', {
          runId: context.runId,
          sourceSystem: context.sourceSystem,
          sourceKind: ESTIMATE_SOURCE_KIND,
          sourceId: estimate.sourceId,
          number: estimate.number,
          contactId,
          buyerAddress: estimate.addressBlock,
          issueDate: estimate.date,
          currency: estimate.currency,
          headerText: estimate.headerText,
          footerText: estimate.footerText,
          title: estimate.title,
          status: estimate.status,
          lines: estimate.lines.map((line) => ({
            name: line.name,
            description: line.description,
            quantityMilli: line.quantityMilli,
            unit: line.unit,
            ...(line.unitName !== undefined && { unitName: line.unitName }),
            unitPrice: line.unitPrice,
            discountBp: line.discountBp,
            discountAmount: line.discountAmount,
            accountId: accountOf.get(line.categoryKey) as string,
            taxCodeKey: line.taxCodeKey,
            rateBp: line.rateBp,
            net: line.net,
            tax: line.tax,
            ...(itemOf(line.partSourceId) !== null && { itemId: itemOf(line.partSourceId) }),
          })),
          totals: { net: estimate.netTotal, tax: estimate.taxTotal, gross: estimate.grossTotal },
          ...(estimate.discount !== null && { discount: { amount: estimate.discount } }),
          // the tax codes of the cut-over date, not of the date of the estimate (which lies before what the country module knows)
          rateDate: plan.cutover,
          ...(pdf !== undefined && { pdfBase64: pdf }),
        });
      } catch (error) {
        if (!(error instanceof Refused)) throw error;
        const reason = rejectedReason(error.code);
        problems.add(reason, 'estimate');
        refused[reason] = (refused[reason] ?? 0) + 1;
        continue;
      }
      id = made['id'] as string;
      counts[made['created'] === true ? 'created' : 'existing'] += 1;
      if (made['created'] === true) {
        if (made['fileShared'] === true) problems.add('file_content_shared', 'file');
        if (made['retentionBasis'] === 'capture_date') problems.add('retention_capture_date_used', 'file');
        if (made['retentionExpired'] === true) problems.add('retention_already_expired', 'file');
        problems.add('estimate_item_not_imported', 'estimate', itemLess);
      }
    }
    planned.push({ id, estimate });
  }

  // what the estimates are now (a person may have changed some since an earlier run)
  const tally = { issued: 0, accepted: 0, declined: 0, other: 0, withoutFile: 0 };
  for (const { id } of planned) {
    const detail = (await ports.call('estimate.get', { id }))['document'] as { status: string; pdfFileId: string | null };
    if (detail.status === 'issued' || detail.status === 'accepted' || detail.status === 'declined') tally[detail.status] += 1;
    else tally.other += 1;
    if (detail.pdfFileId === null) {
      tally.withoutFile += 1;
      problems.add('estimate_without_file', 'estimate');
    }
  }
  context.log(`estimates: ${counts.created} created, ${counts.existing} already there; ${tally.issued} issued, ${tally.accepted} accepted, ${tally.declined} declined`);
  return { stopped: false, estimates: counts, ...tally, refused };
}
