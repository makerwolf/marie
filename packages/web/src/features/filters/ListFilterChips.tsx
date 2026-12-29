import { useEffect, useRef, useState } from 'react';
import { useI18n } from '../../i18n';
import type { ListFilterBarOptions } from './barOptions';
import type { ExtraFilter } from './extraFilter';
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
export function ListFilterChips({
  value,
  onChange,
  options,
  extras = [],
  onClearAll,
}: {
  value?: ListFilters | undefined;
  onChange?: ((next: ListFilters) => void) | undefined;
  options?: ListFilterBarOptions | undefined;
  /** The page's own filters (ADR-0055): each one that is set (`chip`) is a chip too. */
  extras?: readonly ExtraFilter[];
  /** Replaces "remove all" when the page must take its own filters out together with these in one step (one navigation). */
  onClearAll?: (() => void) | undefined;
}) {
  const i18n = useI18n();
  const { t, money, amount } = i18n;
  const filters: ListFilters = value ?? { period: { kind: 'all' } };
  const opts: ListFilterBarOptions = options ?? { dateLabel: '' };
  const change = onChange ?? (() => undefined);
  const currency = opts.currency ?? 'EUR';
  const wrap = useRef<HTMLDivElement>(null);
  const [removed, setRemoved] = useState(false);
  const count = activeFilterCount(filters, opts) + extras.filter((extra) => extra.chip !== undefined).length;
  // A removed chip takes the focus with it: it goes to the first chip left, or to the strip itself.
  useEffect(() => {
    if (!removed) return;
    setRemoved(false);
    const next = wrap.current?.querySelector<HTMLElement>('button');
    (next ?? wrap.current)?.focus();
  }, [removed, count]);

  const chips: { key: string; text: string }[] = [];
  if (value !== undefined && periodIsSet(filters, opts)) {
    const label = periodLabel(filters.period, i18n);
    chips.push({ key: 'period', text: filters.dateField === undefined ? label : t('filters.chips.dateNote', { filter: label, date: t(`filters.date.${filters.dateField}`) }) });
  }
  if (filters.direction !== undefined) chips.push({ key: 'direction', text: opts.directionLabels?.[filters.direction] ?? filters.direction });
  const { amountFrom: low, amountTo: high } = filters;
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
  if (filters.missing !== undefined) chips.push({ key: 'missing', text: missingText(filters.missing, filters, opts, t) });
  for (const extra of extras) if (extra.chip !== undefined) chips.push({ key: `extra:${extra.key}`, text: extra.chip });

  const remove = (key: string): void => {
    setRemoved(true);
    if (key.startsWith('extra:')) extras.find((extra) => `extra:${extra.key}` === key)?.onRemove();
    else change(withoutFilter(filters, key as ChipKey, opts));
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
            if (onClearAll !== undefined) {
              onClearAll();
              return;
            }
            change({ period: defaultPeriodOf(opts) });
            for (const extra of extras) if (extra.chip !== undefined) extra.onRemove();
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
export function FilteredEmpty({ onClear, message, clearLabel }: { onClear: () => void; message?: string; clearLabel?: string }) {
  const { t } = useI18n();
  return (
    <div className={styles['empty']} data-testid="filtered-empty">
      <p>{message ?? t('filters.empty')}</p>
      <button type="button" className="btn btn-sm" onClick={onClear}>
        {clearLabel ?? t('filters.chips.removeAll')}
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
