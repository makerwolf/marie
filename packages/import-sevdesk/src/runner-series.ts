/**
 * The templates of recurring vouchers of the old system (docs/spikes/0017-import-sevdesk-notes.md, "Recurring vouchers"): applies `plan.receiptSeries`
 * through `receipt_series.import`, and `plan.receiptSeriesLinks` through `receipt_series.import_link`, after the receipts exist (the closed ones, those of
 * open years and the drafts; the link works on a receipt in any status). Modelled on `runner-estimate-links.ts`.
 *
 * A series is made only when at least one receipt of its links is a receipt of MARIE (found through its external reference, whether this run or an
 * earlier one made it): a series nobody joins would stay empty. Resumable in every state: a series that is there (an external reference of the kind
 * `receipt_series`) is not made again, a link that is there answers `created: false`. A refusal is counted as `rejected:<code>`. Counts only.
 */
import { encodeBase64 } from '@marie/files';
import type { ImportPlan } from './plan.js';
import { Problems, rejectedReason } from './reasons.js';
import type { AppliedReceiptSeries } from './report.js';
import { Refused, type OpenPartPorts } from './runner-open.js';

/** The kind of the external reference of a receipt series. */
export const RECEIPT_SERIES_SOURCE_KIND = 'receipt_series';

export interface ReceiptSeriesContext {
  readonly runId: string;
  readonly problems: Problems;
  /** The receipts of MARIE by the source id of the voucher (made by this run or an earlier one). */
  readonly receiptIds: ReadonlyMap<string, string>;
  /** The series of MARIE by the source id of the template (made by an earlier run). */
  readonly knownSeries: ReadonlyMap<string, string>;
  readonly log: (line: string) => void;
}

export async function applyReceiptSeries(plan: ImportPlan, ports: Pick<OpenPartPorts, 'call' | 'readFile'>, context: ReceiptSeriesContext): Promise<AppliedReceiptSeries | undefined> {
  if (plan.receiptSeries.length === 0) return undefined;
  const { problems } = context;
  const series = { created: 0, existing: 0 };
  const links = { planned: plan.receiptSeriesLinks.length, created: 0, existing: 0, skipped: 0 };
  const refusedSeries: Record<string, number> = {};
  const refusedLinks: Record<string, number> = {};
  let skipped = 0;
  let withoutFile = 0;
  for (const planned of plan.receiptSeries) {
    const mine = plan.receiptSeriesLinks.filter((link) => link.seriesSourceId === planned.sourceId);
    const receipts = mine.flatMap((link) => {
      const receiptId = context.receiptIds.get(link.voucherSourceId);
      return receiptId === undefined ? [] : [{ receiptId }];
    });
    let seriesId = context.knownSeries.get(planned.sourceId);
    if (seriesId !== undefined) {
      series.existing += 1;
    } else if (receipts.length === 0) {
      skipped += 1;
      problems.add('receipt_series_not_applied', 'voucher');
      links.skipped += mine.length;
      continue;
    } else {
      try {
        const file = planned.fileName === null ? undefined : { fileName: planned.fileName, contentBase64: encodeBase64(await ports.readFile(planned.fileName)) };
        const made = await ports.call('receipt_series.import', {
          runId: context.runId,
          sourceSystem: plan.sourceSystem,
          sourceKind: RECEIPT_SERIES_SOURCE_KIND,
          sourceId: planned.sourceId,
          name: planned.name,
          supplierName: planned.supplierName,
          description: planned.description,
          intervalMonths: planned.intervalMonths,
          startDate: planned.startDate,
          endDate: planned.endDate,
          relatesTo: planned.relatesTo,
          ...(file !== undefined && { file }),
        });
        seriesId = made['id'] as string;
        series[made['created'] === true ? 'created' : 'existing'] += 1;
        if (made['created'] === true) {
          if (made['fileStored'] !== true) withoutFile += 1;
          if (made['fileShared'] === true) problems.add('file_content_shared', 'file');
          if (made['retentionBasis'] === 'capture_date') problems.add('retention_capture_date_used', 'file');
          if (made['retentionExpired'] === true) problems.add('retention_already_expired', 'file');
        }
      } catch (error) {
        if (!(error instanceof Refused)) throw error;
        const reason = rejectedReason(error.code);
        problems.add(reason, 'voucher');
        refusedSeries[reason] = (refusedSeries[reason] ?? 0) + 1;
        links.skipped += mine.length;
        continue;
      }
    }
    for (const link of mine) {
      const receiptId = context.receiptIds.get(link.voucherSourceId);
      if (receiptId === undefined) {
        links.skipped += 1;
        continue;
      }
      try {
        const made = await ports.call('receipt_series.import_link', { runId: context.runId, seriesId, receiptId });
        links[made['created'] === true ? 'created' : 'existing'] += 1;
      } catch (error) {
        if (!(error instanceof Refused)) throw error;
        const reason = rejectedReason(error.code);
        problems.add(reason, 'receipt');
        refusedLinks[reason] = (refusedLinks[reason] ?? 0) + 1;
      }
    }
  }
  context.log(`receipt series: ${series.created} created, ${series.existing} already there, ${skipped} not made; links: ${links.created} created, ${links.existing} already there, ${links.skipped} skipped`);
  return { planned: plan.receiptSeries.length, series, skipped, withoutFile, refused: refusedSeries, links: { ...links, refused: refusedLinks } };
}
