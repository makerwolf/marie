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
import { taxCodeFits, type OpenYearCountry } from './account-mapping.js';
import type { ImportPlan } from './plan.js';
import { Problems, rejectedReason } from './reasons.js';
import type { AppliedReceiptSeries } from './report.js';
import { Refused, type OpenPartPorts } from './runner-open.js';
import { resolveSeriesTemplate, type ResolvedSeriesTemplate } from './series-template.js';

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

/** The ports of the series part; without a country module a tax code of a template is not checked again (the account mapping checked it). */
export type ReceiptSeriesPorts = Pick<OpenPartPorts, 'call' | 'readFile'> & { readonly country?: OpenYearCountry | undefined };

/**
 * The template as `receipt_series.import` takes it, with the accounts of the organization; `null` when the chart cannot carry it (a category that is
 * not an active expense category of the chart, or a tax code that is not valid for input tax on the first period or does not fit the line).
 */
function commandTemplate(template: ResolvedSeriesTemplate, firstPeriod: string, accounts: ReadonlyMap<string, string>, country: OpenYearCountry | undefined): Record<string, unknown> | null {
  let codes: ReturnType<OpenYearCountry['taxCodes']> | null = null;
  if (country !== undefined) {
    try {
      codes = country.taxCodes(firstPeriod);
    } catch {
      // outside the range the module answers for: the mapping's codes were checked on the dates of the open years, nothing more can be checked here
    }
  }
  const lines = [];
  for (const line of template.lines) {
    const accountId = accounts.get(line.categoryKey);
    if (accountId === undefined) return null;
    if (codes !== null) {
      const code = codes.find((candidate) => candidate.key === line.taxCodeKey);
      if (code === undefined || code.direction === 'output' || !taxCodeFits(code, { rateBp: line.rateBp, taxZero: line.tax === 0 })) return null;
    }
    lines.push({ description: line.description, accountId, taxCodeKey: line.taxCodeKey, net: line.net, tax: line.tax });
  }
  return { supplierName: template.supplierName, supplierVatId: template.supplierVatId, currency: template.currency, paymentHints: template.iban === null ? {} : { iban: template.iban }, dueDays: 0, lines };
}

export async function applyReceiptSeries(plan: ImportPlan, ports: ReceiptSeriesPorts, context: ReceiptSeriesContext): Promise<AppliedReceiptSeries | undefined> {
  if (plan.receiptSeries.length === 0) return undefined;
  const { problems } = context;
  const series = { created: 0, existing: 0 };
  const links = { planned: plan.receiptSeriesLinks.length, created: 0, existing: 0, skipped: 0 };
  const refusedSeries: Record<string, number> = {};
  const refusedLinks: Record<string, number> = {};
  let skipped = 0;
  let withoutFile = 0;
  const recurring = { templateSet: 0, withoutTemplate: 0 };
  // the templates that keep recurring need the chart to turn a category into an account
  const templates = new Map(plan.receiptSeries.flatMap((planned) => {
    const resolved = resolveSeriesTemplate(planned, plan.accountTargets);
    return resolved === null ? [] : [[planned.sourceId, resolved] as const];
  }));
  const accounts = new Map<string, string>();
  if (templates.size > 0) {
    const listed = (await ports.call('account.list', { activeOnly: false }))['accounts'] as Array<{ id: string; active: boolean; kind: string; templateKey: string | null }>;
    for (const account of listed) if (account.templateKey !== null && account.kind === 'expense' && account.active) accounts.set(account.templateKey, account.id);
  }
  const linksOf = new Map<string, typeof plan.receiptSeriesLinks>();
  for (const link of plan.receiptSeriesLinks) linksOf.set(link.seriesSourceId, [...(linksOf.get(link.seriesSourceId) ?? []), link]);
  for (const planned of plan.receiptSeries) {
    const mine = linksOf.get(planned.sourceId) ?? [];
    const receipts = mine.flatMap((link) => {
      const receiptId = context.receiptIds.get(link.voucherSourceId);
      return receiptId === undefined ? [] : [{ receiptId }];
    });
    let seriesId = context.knownSeries.get(planned.sourceId);
    // a series of a running template: kind, first period and template, when the chart can carry them
    let recurringInput: Record<string, unknown> = {};
    if (planned.running !== null) {
      const resolved = templates.get(planned.sourceId);
      const template = resolved === undefined ? null : commandTemplate(resolved, planned.running.firstPeriod, accounts, ports.country);
      // without a resolved template the plan counted it (`receipt_series_template_incomplete`); one the chart cannot carry is counted here
      if (resolved !== undefined && template === null) problems.add('receipt_series_template_incomplete', 'voucher');
      if (template === null) recurring.withoutTemplate += 1;
      else recurringInput = { kind: planned.running.kind, firstPeriod: planned.running.firstPeriod, template };
    }
    const completes = Object.keys(recurringInput).length > 0;
    if (seriesId !== undefined && !completes) {
      series.existing += 1;
    } else if (seriesId === undefined && receipts.length === 0) {
      skipped += 1;
      problems.add('receipt_series_not_applied', 'voucher');
      links.skipped += mine.length;
      continue;
    } else {
      try {
        const file = seriesId !== undefined || planned.fileName === null ? undefined : { fileName: planned.fileName, contentBase64: encodeBase64(await ports.readFile(planned.fileName)) };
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
          ...recurringInput,
        });
        seriesId = made['id'] as string;
        series[made['created'] === true ? 'created' : 'existing'] += 1;
        if (made['templateSet'] === true) recurring.templateSet += 1;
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
  context.log(`receipt series: ${series.created} created, ${series.existing} already there, ${skipped} not made; links: ${links.created} created, ${links.existing} already there, ${links.skipped} skipped; recurring: ${recurring.templateSet} given kind and template, ${recurring.withoutTemplate} without a template`);
  return { planned: plan.receiptSeries.length, series, skipped, withoutFile, recurring, refused: refusedSeries, links: { ...links, refused: refusedLinks } };
}
