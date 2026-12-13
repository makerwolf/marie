import { useEffect, useId, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { useI18n } from '../../i18n';
import { Icon } from '../../ui/Icon';
import type { ListFilterBarOptions } from './barOptions';
import type { ExtraFilter } from './extraFilter';
import { PanelFields, PeriodFields, hasPanelFields, without } from './FilterFields';
import { ListFilterChips } from './ListFilterChips';
import type { ListFilters, SecondDate } from './listFilters';
import type { IsoDate } from './period';
import styles from './ListToolbar.module.css';

/**
 * The one toolbar over a list that searches or filters (ADR-0055): one unframed row (search, period, the button "Filter" with the
 * number of filters set, the page's view switches), the panel behind the button (the date the period counts by, direction,
 * amount, the page's own filters) and the chips of everything that is set. Pages pass their own filters as data (`extras`);
 * the URL, the debouncing and the command inputs stay with the page.
 */
export interface ToolbarSearch {
  readonly id: string;
  readonly testId?: string;
  /** For screen readers only; the placeholder says what is searched. */
  readonly label: string;
  readonly placeholder: string;
  readonly value: string;
  readonly onChange: (text: string) => void;
}

export interface ListToolbarProps {
  readonly search?: ToolbarSearch;
  /** The built-in filters (ADR-0053); left out for a list that has a search only (contacts, items, categories). */
  readonly filters?: {
    readonly value: ListFilters;
    readonly onChange: (next: ListFilters) => void;
    readonly options: ListFilterBarOptions;
    /** The second dates the period offers, from `useVatDateChoices`; undefined while not known. */
    readonly secondDates?: readonly SecondDate[] | undefined;
    readonly today?: IsoDate | undefined;
    /** False when the page has a primary choice of its own instead of the period (the year of the asset register). */
    readonly period?: boolean;
  };
  /** A primary choice of the page in the place of the period (see `filters.period`). */
  readonly primary?: ReactNode;
  readonly extras?: readonly (ExtraFilter | undefined)[];
  /** Replaces "Alle Filter entfernen" when the page takes its own filters out in the same step. */
  readonly onClearAll?: () => void;
  /** The page's own view switches, after the button. */
  readonly views?: ReactNode;
  /** Something between the chips and the list that belongs to the filters (a note), kept under the chips. */
  readonly children?: ReactNode;
}

export function ListToolbar({ search, filters, primary, extras: extrasIn = [], onClearAll, views, children }: ListToolbarProps) {
  const { t } = useI18n();
  const ids = { panel: useId() };
  const extras = extrasIn.filter((extra): extra is ExtraFilter => extra !== undefined);
  const root = useRef<HTMLElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);

  // A second date the period no longer offers (the profile changed inside the days chosen) falls away.
  const latest = useRef(filters);
  latest.current = filters;
  const secondDates = filters?.secondDates;
  const dateField = filters?.value.dateField;
  useEffect(() => {
    const current = latest.current;
    if (current === undefined || secondDates === undefined || current.value.dateField === undefined) return;
    if (!secondDates.includes(current.value.dateField)) current.onChange(without(current.value, 'dateField'));
  }, [secondDates, dateField]);

  // Outside click closes the panel; the click happens after the field has been left, so what was typed is taken over first.
  useEffect(() => {
    if (!open) return;
    const outside = (event: MouseEvent): void => {
      if (root.current !== null && event.target instanceof Node && !root.current.contains(event.target)) setOpen(false);
    };
    document.addEventListener('click', outside, true);
    return () => document.removeEventListener('click', outside, true);
  }, [open]);

  const panelBuiltIn = filters !== undefined && hasPanelFields(filters.value, filters.options, filters.secondDates);
  const hasPanel = panelBuiltIn || extras.length > 0;
  const count =
    filters === undefined
      ? 0
      : Number(filters.value.direction !== undefined) + Number(filters.value.amountFrom !== undefined || filters.value.amountTo !== undefined) + Number(filters.value.missing !== undefined);
  const total = count + extras.filter((extra) => extra.chip !== undefined).length;

  const onPanelKey = (event: KeyboardEvent): void => {
    if (event.key !== 'Escape') return;
    event.preventDefault();
    event.stopPropagation();
    setOpen(false);
    button.current?.focus();
  };

  return (
    <section ref={root} className={styles['toolbar']} aria-label={t('filters.bar.label')} data-testid="list-filter-bar">
      <div className={styles['row']}>
        {search !== undefined && (
          <div className={styles['search']}>
            <label htmlFor={search.id} className="visually-hidden">
              {search.label}
            </label>
            <span className={styles['searchIcon']}>
              <Icon name="search" size={18} />
            </span>
            <input
              id={search.id}
              className={`input ${styles['searchInput']}`}
              type="search"
              autoComplete="off"
              value={search.value}
              placeholder={search.placeholder}
              onChange={(event) => search.onChange(event.target.value)}
              {...(search.testId !== undefined && { 'data-testid': search.testId })}
            />
            {search.value !== '' && (
              <button
                type="button"
                className={styles['searchClear']}
                aria-label={t('filters.search.clear')}
                onClick={() => {
                  search.onChange('');
                  document.getElementById(search.id)?.focus();
                }}
              >
                <span aria-hidden="true">×</span>
              </button>
            )}
          </div>
        )}
        {filters !== undefined && filters.period !== false && (
          <div className={styles['period']}>
            <PeriodFields value={filters.value} onChange={filters.onChange} today={filters.today} />
          </div>
        )}
        {primary !== undefined && <div className={styles['period']}>{primary}</div>}
        {hasPanel && (
          <button
            ref={button}
            type="button"
            className={`btn ${styles['filterButton']}`}
            aria-expanded={open}
            aria-controls={ids.panel}
            onClick={() => setOpen((was) => !was)}
            data-testid="filter-button"
          >
            <span>{total > 0 ? t('filters.button.count', { count: total }) : t('filters.button')}</span>
          </button>
        )}
        {views !== undefined && <div className={styles['views']}>{views}</div>}
      </div>
      {hasPanel && (
        <div id={ids.panel} className={styles['panelWrap']} hidden={!open} onKeyDown={onPanelKey} data-testid="filter-panel">
          <div className={styles['panel']}>
            {filters !== undefined && <PanelFields value={filters.value} onChange={filters.onChange} options={filters.options} secondDates={filters.secondDates} />}
            {extras.map((extra) => (
              <div key={extra.key} className={styles['extra']}>
                {extra.control}
              </div>
            ))}
            <p className={`hint ${styles['panelHint']}`}>{t('filters.panel.hint')}</p>
          </div>
          <div className={styles['panelFoot']}>
            <button
              type="button"
              className="btn btn-sm"
              onClick={() => {
                setOpen(false);
                button.current?.focus();
              }}
            >
              {t('filters.done')}
            </button>
          </div>
        </div>
      )}
      <ListFilterChips
        value={filters?.value}
        onChange={filters?.onChange}
        options={filters?.options}
        extras={extras}
        {...(onClearAll !== undefined && { onClearAll })}
      />
      {children}
    </section>
  );
}
