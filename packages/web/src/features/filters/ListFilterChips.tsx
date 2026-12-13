import { useEffect, useRef, useState } from 'react';
import { useI18n } from '../../i18n';
import type { ListFilterBarOptions } from './barOptions';
import { activeFilterCount, defaultPeriodOf, periodIsSet, type ListFilters, type MissingKind } from './listFilters';
import { periodLabel } from './period';
import styles from './ListFilterBar.module.css';

type ChipKey = 'period' | 'direction' | 'amount' | 'missing';

/** The filters without one of them; the period goes back to the list's default (the date choice stays: it is how the list is read, not a narrowing). */
function withoutFilter(value: ListFilters, key: ChipKey, options: ListFilterBarOptions): ListFilters {
  const { period, direction, amountFrom: _from, amountTo: _to, missing, ...rest } = value;
  return {
    ...rest,
    period: key === 'period' ? defaultPeriodOf(options) : period,
    ...(key !== 'direction' && direction !== undefined && { direction }),
    ...(key !== 'amount' && value.amountFrom !== undefined && { amountFrom: value.amountFrom }),
    ...(key !== 'amount' && value.amountTo !== undefined && { amountTo: value.amountTo }),
    ...(key !== 'missing' && missing !== undefined && { missing }),
  };
}

/**
 * One chip with "×" for each filter that is set: a period other than the list's default, the direction, the amount
 * ("40,00 bis 50,00 €", "ab 1.000,00 €", "genau 49,90 €") and the records without date or amount. With two or more, "Alle
 * Filter entfernen" joins them. Each is a button with the words of what it removes; after a removal the focus goes on to the next chip.
 */
export function ListFilterChips({ value, onChange, options }: { value: ListFilters; onChange: (next: ListFilters) => void; options: ListFilterBarOptions }) {
  const i18n = useI18n();
  const { t, money, amount } = i18n;
  const currency = options.currency ?? 'EUR';
  const wrap = useRef<HTMLDivElement>(null);
  const [removed, setRemoved] = useState(false);
  const count = activeFilterCount(value, options);
  // A removed chip takes the focus with it: it goes to the first chip left, or to the strip itself.
  useEffect(() => {
    if (!removed) return;
    setRemoved(false);
    const next = wrap.current?.querySelector<HTMLElement>('button');
    (next ?? wrap.current)?.focus();
  }, [removed, count]);

  const chips: { key: ChipKey; text: string }[] = [];
  if (periodIsSet(value, options)) {
    const label = periodLabel(value.period, i18n);
    chips.push({ key: 'period', text: value.dateField === undefined ? label : t('filters.chips.dateNote', { filter: label, date: t(`filters.date.${value.dateField}`) }) });
  }
  if (value.direction !== undefined) chips.push({ key: 'direction', text: options.directionLabels?.[value.direction] ?? value.direction });
  const { amountFrom: low, amountTo: high } = value;
  if (low !== undefined || high !== undefined) {
    const first = (minor: number): string => (i18n.locale === 'de-AT' ? amount(minor, currency) : money(minor, currency));
    const text =
      low !== undefined && high !== undefined
        ? low === high
          ? t('filters.chip.amount.exact', { amount: money(low, currency) })
          : t('filters.chip.amount.range', { from: first(low), to: money(high, currency) })
        : low !== undefined
          ? t('filters.chip.amount.min', { amount: money(low, currency) })
          : t('filters.chip.amount.max', { amount: money(high as number, currency) });
    chips.push({ key: 'amount', text });
  }
  if (value.missing !== undefined) chips.push({ key: 'missing', text: missingText(value.missing, value, options, t) });

  const remove = (key: ChipKey): void => {
    setRemoved(true);
    onChange(withoutFilter(value, key, options));
  };
  return (
    <div ref={wrap} className={styles['chipsWrap']} tabIndex={-1} data-testid="list-filter-chips">
      {chips.length > 0 && (
        <ul className={styles['chips']} aria-label={t('filters.chips.label')}>
          {chips.map((chip) => (
            <li key={chip.key} className={styles['chip']}>
              <span>{chip.text}</span>
              <button type="button" className={styles['chipRemove']} aria-label={t('filters.chips.remove', { filter: chip.text })} onClick={() => remove(chip.key)}>
                <span aria-hidden="true">×</span>
              </button>
            </li>
          ))}
        </ul>
      )}
      {chips.length >= 2 && (
        <button
          type="button"
          className="btn btn-quiet btn-sm"
          onClick={() => {
            setRemoved(true);
            onChange({ period: defaultPeriodOf(options) });
          }}
        >
          {t('filters.chips.removeAll')}
        </button>
      )}
    </div>
  );
}

function missingText(kind: MissingKind, value: ListFilters, options: ListFilterBarOptions, t: ReturnType<typeof useI18n>['t']): string {
  const unpaid = kind === 'date' && value.dateField === 'payment';
  const own = unpaid ? options.missingLabels?.['unpaid'] : options.missingLabels?.[kind];
  return own ?? t(unpaid ? 'filters.chip.missing.unpaid' : kind === 'date' ? 'filters.chip.missing.date' : 'filters.chip.missing.amount');
}

/** What a list left empty by its filters says, with the action that takes them away; instead of "Keine Einträge". */
export function FilteredEmpty({ onClear, message }: { onClear: () => void; message?: string }) {
  const { t } = useI18n();
  return (
    <div className={styles['empty']} data-testid="filtered-empty">
      <p>{message ?? t('filters.empty')}</p>
      <button type="button" className="btn btn-sm" onClick={onClear}>
        {t('filters.chips.removeAll')}
      </button>
    </div>
  );
}

/**
 * Records the period or the amount left out: "3 Belege ohne Belegdatum, anzeigen". `kind` picks the sentence for receipts
 * (without document date, not entered as paid yet, without amount); another list passes the counted sentence as `message`.
 * "anzeigen" sets the filter `missing` (the page's `onShow`). Nothing shows for a count of 0.
 */
export function DroppedNotice({ count, kind, onShow, message }: { count: number; kind: 'date' | 'unpaid' | 'amount'; onShow: () => void; message?: string }) {
  const { t } = useI18n();
  if (count <= 0) return null;
  const sentence = message ?? t(`filters.dropped.${kind}`, { count });
  return (
    <p className={styles['dropped']} data-testid="dropped-notice">
      {sentence},{' '}
      <button type="button" className={styles['inlineButton']} aria-label={t('filters.dropped.showLabel', { what: sentence })} onClick={onShow}>
        {t('filters.dropped.show')}
      </button>
    </p>
  );
}

/** "Beträge in der Währung des Belegs": shown while an amount is set and rows in another currency are in the list. */
export function FilterCurrencyNote({ message }: { message?: string }) {
  const { t } = useI18n();
  return (
    <p className={styles['dropped']} data-testid="filter-currency-note">
      {message ?? t('filters.currency')}
    </p>
  );
}
