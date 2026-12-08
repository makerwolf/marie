/**
 * The template of a receipt series that keeps recurring (docs/spikes/0017-import-sevdesk-notes.md, "Recurring vouchers", rule 8): what the receipts
 * of its periods hold. Supplier, VAT id and IBAN come from the template row of the old system; every position becomes a line whose category and tax
 * code are those the account mapping of the open years gives its combination (booking account, tax type, tax set, rate), the same resolution the
 * receipts of open years use. Nothing is guessed: one position without a confirmed target (no mapping, a combination the mapping does not know, an
 * asset position) and the series comes in without a template.
 */
import { combinationKey } from './account-mapping.js';
import type { ImportPlan } from './plan.js';
import type { PlannedReceiptSeries } from './receipt-series.js';

export interface ResolvedSeriesTemplateLine {
  readonly description: string;
  /** The template key of the chart (`AT:ea.rent`), resolved to an account of the organization by the runner. */
  readonly categoryKey: string;
  readonly taxCodeKey: string;
  readonly net: number;
  readonly tax: number;
  readonly rateBp: number;
}

export interface ResolvedSeriesTemplate {
  readonly supplierName: string | null;
  readonly supplierVatId: string | null;
  readonly iban: string | null;
  readonly currency: string;
  readonly lines: readonly ResolvedSeriesTemplateLine[];
}

/** The template of a running series, or `null` when it has none (not running, a foreign currency, no positions, a position without a confirmed target). */
export function resolveSeriesTemplate(series: PlannedReceiptSeries, accountTargets: ImportPlan['accountTargets']): ResolvedSeriesTemplate | null {
  const source = series.templateSource;
  if (series.running === null || source === null || source.lines.length === 0) return null;
  const lines: ResolvedSeriesTemplateLine[] = [];
  for (const line of source.lines) {
    if (line.asset) return null;
    const target = accountTargets[combinationKey(line.accountingTypeId, line.taxType, line.taxType === 'custom' ? line.taxSetId : null, line.rateBp)];
    if (target === undefined) return null;
    lines.push({ description: line.description, categoryKey: target.category, taxCodeKey: target.taxCodeKey, net: line.net, tax: line.tax, rateBp: line.rateBp });
  }
  return { supplierName: source.supplierName, supplierVatId: source.supplierVatId, iban: source.iban, currency: source.currency, lines };
}

/** Counts of the planned series (no record values): how many keep recurring, with a template, and why the others do not. */
export interface SeriesRecurringCounts {
  readonly planned: number;
  /** Still running at the cut-over: come in with kind and first period. */
  readonly running: number;
  /** Of those running: with a template (they make receipts). */
  readonly withTemplate: number;
  /** Of those running: without a template (a position without a target, a foreign currency, an unreadable position). */
  readonly incomplete: number;
  /** Ended or stale at the cut-over: come in as before. */
  readonly notRunning: number;
}

export function seriesRecurringCounts(plan: Pick<ImportPlan, 'receiptSeries' | 'accountTargets'>): SeriesRecurringCounts {
  let running = 0;
  let withTemplate = 0;
  for (const series of plan.receiptSeries) {
    if (series.running === null) continue;
    running += 1;
    if (resolveSeriesTemplate(series, plan.accountTargets) !== null) withTemplate += 1;
  }
  return { planned: plan.receiptSeries.length, running, withTemplate, incomplete: running - withTemplate, notRunning: plan.receiptSeries.length - running };
}
