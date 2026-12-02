import type { CommandOutput } from '../../api/client';
import { useI18n, type Translator } from '../../i18n';

export type PeriodRow = CommandOutput<'vat_return.periods'>['periods'][number];
export type Computed = CommandOutput<'vat_return.compute'>;
export type Filing = CommandOutput<'vat_return.get'>;
export type FilingSummary = CommandOutput<'vat_return.list'>['filings'][number];
export type State = PeriodRow['state'];
export interface PeriodRef {
  readonly kind: 'month' | 'quarter';
  readonly year: number;
  readonly number: number;
}

export const refOf = (period: PeriodRow['period']): PeriodRef => ({ kind: period.kind, year: period.year, number: (period.kind === 'month' ? period.month : period.quarter) ?? 1 });

/** The period as the commands take it. */
export function commandPeriod(ref: PeriodRef): { kind: 'month'; year: number; month: number } | { kind: 'quarter'; year: number; quarter: number } {
  return ref.kind === 'month' ? { kind: 'month', year: ref.year, month: ref.number } : { kind: 'quarter', year: ref.year, quarter: ref.number };
}

/** `Juli 2026` or `3. Quartal 2026`. `from` is the first day of the period. */
export function periodName(i18n: Translator, ref: PeriodRef, from: string): string {
  return ref.kind === 'month' ? i18n.month(from) : i18n.t('vat.period.quarter', { quarter: ref.number, year: ref.year });
}

/** The first and last day of a period (ISO dates), the same days the server gives. */
export function periodRange(ref: PeriodRef): { readonly from: string; readonly to: string } {
  const firstMonth = ref.kind === 'month' ? ref.number : (ref.number - 1) * 3 + 1;
  const lastMonth = ref.kind === 'month' ? ref.number : ref.number * 3;
  const pad = (value: number): string => String(value).padStart(2, '0');
  const lastDay = new Date(Date.UTC(ref.year, lastMonth, 0)).getUTCDate();
  return { from: `${ref.year}-${pad(firstMonth)}-01`, to: `${ref.year}-${pad(lastMonth)}-${pad(lastDay)}` };
}

/** The day after an ISO date. */
export function nextDay(iso: string): string {
  const next = new Date(Date.UTC(Number(iso.slice(0, 4)), Number(iso.slice(5, 7)) - 1, Number(iso.slice(8, 10)) + 1));
  return next.toISOString().slice(0, 10);
}

export const periodParams = (ref: PeriodRef) => ({ kind: ref.kind, year: String(ref.year), number: String(ref.number) });

/** A state is a word and a shape: hollow (nothing booked, or only figures), half (prepared), filled (submitted), diamond (correction), filled diamond (filed in another system), square (not available). */
export function VatState({ state, submittedOn }: { state: State; submittedOn?: string | null }) {
  const { t, date } = useI18n();
  return (
    <span className={`status status-v-${state}`}>
      {t(`vat.state.${state}`)}
      {(state === 'submitted' || state === 'external') && submittedOn !== undefined && submittedOn !== null && <span className="muted"> {t('vat.state.submittedOn', { date: date(submittedOn) })}</span>}
    </span>
  );
}

/**
 * The wording of a form line in the person's language. The module gives the wording by locale; the first locale is the
 * form's own text, any other is the module's own translation and not official. Without wording for the locale the form's own
 * text is shown, so a line is never blank.
 */
export function lineWording(line: { readonly label?: string | undefined; readonly labels?: Readonly<Record<string, string>> | undefined }, locale: string): { readonly text: string; readonly unofficial: boolean } {
  const own = line.label ?? '';
  const chosen = line.labels?.[locale];
  if (chosen === undefined || chosen === '') return { text: own, unofficial: false };
  return { text: chosen, unofficial: chosen !== own };
}

/** The period of a carry-over row (`opening.overview`) as the VAT screens name it: the quarter is counted from the first day. */
export function refOfVatPeriod(period: { readonly kind: 'month' | 'quarter'; readonly from: string }): PeriodRef {
  const year = Number(period.from.slice(0, 4));
  const month = Number(period.from.slice(5, 7));
  return { kind: period.kind, year, number: period.kind === 'month' ? month : Math.floor((month - 1) / 3) + 1 };
}
