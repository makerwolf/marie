/**
 * The words around a threshold monitor (ADR-0051 slice 4). The web app holds no limit and no rule: every number comes from the monitor (amount,
 * limit, distance, facts). This file only decides how a fact is shown (money, month, plain) and which keys have a text.
 */
import type { CommandOutput } from '../../api/client';
import type { MessageKey, MessageValues, Translator } from '../../i18n';

export type Monitor = NonNullable<CommandOutput<'overview.get'>['monitors']>[number];
export type MonitorState = Monitor['state'];

/** Facts that are amounts in minor units of the monitor's currency. */
const MONEY_FACTS: ReadonlySet<string> = new Set([
  'previous_year_amount',
  'current_year_amount',
  'tolerance_limit',
  'previous_year_net',
  'no_return_limit',
  'cash_amount',
  'cash_limit',
  'turnover_current_year',
  'turnover_previous_year',
  'turnover_two_years_back',
  'limit_single_year',
]);

/** Facts that are a month as `YYYY-MM`. */
const MONTH_FACTS: ReadonlySet<string> = new Set(['tolerance_crossed_in_month', 'limit_crossed_in_month', 'both_exceeded_in']);

/** Facts that a monitor may leave out; the sentences ask for `<key>_set` first. */
const OPTIONAL_FACTS: readonly string[] = ['tolerance_crossed_in_month', 'limit_crossed_in_month', 'both_exceeded_in'];

/** The monitor's messages whose figure is no distance to a limit (no meter): nothing of the limit is at stake. */
const NO_METER_MESSAGES: ReadonlySet<string> = new Set(['AT:vat_return_period.small_business', 'AT:vat_return_period.first_year', 'AT:vat_return_period.no_frequency']);

/** Consequences that name a change of the tax profile. */
const TAX_PROFILE_CONSEQUENCES: ReadonlySet<string> = new Set([
  'AT:small_business.taxable_from_year_start',
  'AT:small_business.taxable_from_crossing_supply',
  'AT:small_business.taxable_next_year',
  'AT:vat_return_period.file_monthly',
]);

const RANK: Readonly<Record<MonitorState, number>> = { exceeded: 0, tolerance: 0, near: 1, ok: 2, info: 2 };

/** Exceeded and tolerance first, then near, then ok and info; the order the server gave stays inside a group. */
export function sortMonitors(monitors: readonly Monitor[]): Monitor[] {
  return monitors.map((monitor, index) => ({ monitor, index })).sort((a, b) => RANK[a.monitor.state] - RANK[b.monitor.state] || a.index - b.index).map((entry) => entry.monitor);
}


/** The values every sentence of a monitor may use: its facts (money and months formatted), amount, limit, distance and the day of the consequence. */
export function monitorValues(i18n: Translator, monitor: Monitor, from: string | null = null): MessageValues {
  const values: Record<string, string | number> = {};
  for (const key of OPTIONAL_FACTS) {
    values[key] = '';
    values[`${key}_set`] = 'false';
  }
  for (const { key, value } of monitor.facts) {
    if (typeof value === 'boolean') values[key] = String(value);
    else if (typeof value === 'number' && MONEY_FACTS.has(key)) values[key] = i18n.money(value, monitor.currency);
    else if (typeof value === 'string' && MONTH_FACTS.has(key)) values[key] = i18n.month(`${value}-01`);
    else values[key] = value;
    values[`${key}_set`] = 'true';
  }
  values['amount'] = i18n.money(monitor.amount, monitor.currency);
  values['limit'] = i18n.money(monitor.limit, monitor.currency);
  values['distance'] = i18n.money(Math.abs(monitor.distance), monitor.currency);
  values['date'] = from === null ? '' : i18n.date(from, 'long');
  values['date_set'] = from === null ? 'false' : 'true';
  return values;
}

/** The message key of a sentence of a monitor, or undefined when the web app has no words for it (the screen then falls back to the label and the figures). */
export function textKey(i18n: Translator, kind: 'msg' | 'consequence' | 'unknown', key: string): MessageKey | undefined {
  const full = `overview.monitors.${kind}.${key}`;
  return i18n.has(full) ? full : undefined;
}
/** A monitor that is not over its limit but shows a figure above it: the limit that matters is a second one (the cash register needs both), so no distance and no meter. */
export const overOnlyOneLimit = (monitor: Monitor): boolean => (monitor.state === 'ok' || monitor.state === 'near') && monitor.distance < 0;
export const showsMeter = (monitor: Monitor): boolean => monitor.limit > 0 && !overOnlyOneLimit(monitor) && !(monitor.state === 'info' && NO_METER_MESSAGES.has(monitor.messageKey));
export const namesTaxProfile = (monitor: Monitor): boolean => monitor.consequence !== null && TAX_PROFILE_CONSEQUENCES.has(monitor.consequence.key);

/** Share of the limit that the figure reaches, whole percent, between 0 and 100. */
export function meterPercent(monitor: Monitor): number {
  if (monitor.limit <= 0) return 0;
  return Math.max(0, Math.min(100, Math.round((monitor.amount / monitor.limit) * 100)));
}
