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

export const periodParams = (ref: PeriodRef) => ({ kind: ref.kind, year: String(ref.year), number: String(ref.number) });

/** A state is a word and a shape: hollow (nothing booked, or only figures), half (prepared), filled (submitted), diamond (correction), square (not available). */
export function VatState({ state, submittedOn }: { state: State; submittedOn?: string | null }) {
  const { t, date } = useI18n();
  return (
    <span className={`status status-v-${state}`}>
      {t(`vat.state.${state}`)}
      {state === 'submitted' && submittedOn !== undefined && submittedOn !== null && <span className="muted"> {t('vat.state.submittedOn', { date: date(submittedOn) })}</span>}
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
