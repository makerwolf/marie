import { useEffect, useId, useRef, useState, type KeyboardEvent } from 'react';
import { useI18n, type Locale } from '../../i18n';
import { todayIso } from '../../i18n/format';
import { isoToInput, parseDateText } from '../../lib/dateInput';
import { minorToInput, parseMoneyText } from '../../lib/moneyInput';
import { DateField } from '../../ui/DateField';
import type { ListFilterBarOptions } from './barOptions';
import type { ListFilters, SecondDate } from './listFilters';
import { PERIOD_PRESETS, isValidYear, periodNarrows, periodRange, periodsEqual, type IsoDate, type Period } from './period';
import styles from './ListFilterBar.module.css';

/**
 * The bar over a list (ADR-0053, sections 2, 3 and 10): the period, the date it counts by (only when the tax profile offers a
 * second one), the direction, and behind "Weitere Filter" the amount. The period is one select, on a phone too: the six
 * relative choices, "Alle", a particular month or quarter (a year and a month or quarter choice appear) and "Benutzerdefiniert"
 * (two date fields, either may stay empty). Typed values (dates, amounts) are taken over when the field is left or Enter is
 * pressed, never half-typed; a reading the bar refuses is said at the field and changes nothing. The value is what the URL holds.
 */
export interface ListFilterBarProps {
  readonly value: ListFilters;
  readonly onChange: (next: ListFilters) => void;
  readonly options: ListFilterBarOptions;
  /** The second dates the period offers, from `useVatDateChoices`; undefined while not known (the bar keeps what the URL says). */
  readonly secondDates?: readonly SecondDate[] | undefined;
  /** Today, for the relative choices and the years offered; the clock when left out. */
  readonly today?: IsoDate;
}

type Choice = 'all' | (typeof PERIOD_PRESETS)[number] | 'month' | 'quarter' | 'custom';
const choiceOf = (period: Period): Choice => (period.kind === 'preset' ? period.preset : period.kind);
const YEARS_BACK = 7;

function intlTag(locale: Locale): string {
  return locale === 'de-AT' ? 'de-AT' : 'en-GB';
}

const without = <T extends object, K extends keyof T>(source: T, key: K): Omit<T, K> => {
  const copy: Partial<T> = { ...source };
  delete copy[key];
  return copy as Omit<T, K>;
};

export function ListFilterBar({ value, onChange, options, secondDates, today }: ListFilterBarProps) {
  const { t, locale } = useI18n();
  const ids = { period: useId(), date: useId(), direction: useId(), year: useId(), unit: useId(), panel: useId() };
  const now = today ?? todayIso();
  const [moreOpen, setMoreOpen] = useState(value.amountFrom !== undefined || value.amountTo !== undefined);
  // An amount arriving from outside (a link, the back button) opens its panel; closing it is the person's.
  const amountSet = value.amountFrom !== undefined || value.amountTo !== undefined;
  useEffect(() => {
    if (amountSet) setMoreOpen(true);
  }, [amountSet]);

  const choice = choiceOf(value.period);
  const choose = (next: Choice): void => {
    if (next === choice) return;
    const year = Number(now.slice(0, 4));
    const month = Number(now.slice(5, 7));
    let period: Period;
    if (next === 'month') period = { kind: 'month', year, month };
    else if (next === 'quarter') period = { kind: 'quarter', year, quarter: Math.ceil(month / 3) };
    // "Benutzerdefiniert" starts from the days the person was looking at, to be moved from there.
    else if (next === 'custom') period = { kind: 'custom', ...periodRange(value.period, now) };
    else if (next === 'all') period = { kind: 'all' };
    else period = { kind: 'preset', preset: next };
    onChange({ ...value, period });
  };

  // A second date the period no longer offers (the profile changed inside the days chosen) falls away.
  const latest = useRef({ value, onChange });
  latest.current = { value, onChange };
  useEffect(() => {
    const current = latest.current.value;
    if (secondDates !== undefined && current.dateField !== undefined && !secondDates.includes(current.dateField)) latest.current.onChange(without(current, 'dateField'));
  }, [secondDates, value.dateField]);

  const dateChoices = (secondDates ?? (value.dateField === undefined ? [] : [value.dateField])).filter((date) => options.dateFields === undefined || options.dateFields.includes(date));
  const directions = options.directions ?? [];
  const monthName = (month: number): string => new Intl.DateTimeFormat(intlTag(locale), { month: 'long', timeZone: 'UTC' }).format(new Date(Date.UTC(2000, month - 1, 1)));
  const nowYear = Number(now.slice(0, 4));
  const yearOptions = (selected: number | undefined): number[] => {
    const years = Array.from({ length: YEARS_BACK + 1 }, (_, index) => nowYear - index);
    return selected !== undefined && isValidYear(selected) && !years.includes(selected) ? [...years, selected].sort((a, b) => b - a) : years;
  };
  const named = value.period.kind === 'month' || value.period.kind === 'quarter' ? value.period : undefined;

  return (
    <section className={styles['bar']} aria-label={t('filters.bar.label')} data-testid="list-filter-bar">
      <div className={styles['row']}>
        <div className={`field ${styles['item']}`}>
          <label htmlFor={ids.period}>{t('filters.period.label')}</label>
          <select id={ids.period} className="select" value={choice} onChange={(event) => choose(event.target.value as Choice)}>
            <option value="all">{t('filters.period.all')}</option>
            {PERIOD_PRESETS.map((preset) => (
              <option key={preset} value={preset}>
                {t(`filters.period.${preset}`)}
              </option>
            ))}
            <option value="month">{t('filters.period.pickMonth')}</option>
            <option value="quarter">{t('filters.period.pickQuarter')}</option>
            <option value="custom">{t('filters.period.custom')}</option>
          </select>
        </div>
        {named !== undefined && (
          <>
            <div className={`field ${styles['item']}`}>
              <label htmlFor={ids.year}>{t('filters.period.year')}</label>
              <select
                id={ids.year}
                className="select"
                value={named.year}
                onChange={(event) => onChange({ ...value, period: { ...named, year: Number(event.target.value) } })}
              >
                {yearOptions(named.year).map((year) => (
                  <option key={year} value={year}>
                    {year}
                  </option>
                ))}
              </select>
            </div>
            <div className={`field ${styles['item']}`}>
              <label htmlFor={ids.unit}>{t(named.kind === 'month' ? 'filters.period.month' : 'filters.period.quarter')}</label>
              <select
                id={ids.unit}
                className="select"
                value={named.kind === 'month' ? named.month : named.quarter}
                onChange={(event) => {
                  const number = Number(event.target.value);
                  onChange({ ...value, period: named.kind === 'month' ? { ...named, month: number } : { ...named, quarter: number } });
                }}
              >
                {(named.kind === 'month' ? [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12] : [1, 2, 3, 4]).map((number) => (
                  <option key={number} value={number}>
                    {named.kind === 'month' ? monthName(number) : t('filters.period.quarterOption', { quarter: number })}
                  </option>
                ))}
              </select>
            </div>
          </>
        )}
        {value.period.kind === 'custom' && <CustomDays value={value} onChange={onChange} />}
        {dateChoices.length === 0 && periodNarrows(value.period) && (
          <p className={`muted ${styles['item']}`} data-testid="filter-date-name">
            {t('filters.date.by', { date: options.dateLabel })}
          </p>
        )}
        {dateChoices.length > 0 && (
          <div className={`field ${styles['item']}`}>
            <label htmlFor={ids.date}>{t('filters.date.label')}</label>
            <select
              id={ids.date}
              className="select"
              value={value.dateField ?? ''}
              onChange={(event) => onChange(event.target.value === '' ? without(value, 'dateField') : { ...value, dateField: event.target.value as SecondDate })}
            >
              <option value="">{options.dateLabel}</option>
              {dateChoices.map((date) => (
                <option key={date} value={date}>
                  {t(`filters.date.${date}`)}
                </option>
              ))}
            </select>
          </div>
        )}
        {directions.length > 0 && (
          <div className={`field ${styles['item']}`}>
            <label htmlFor={ids.direction}>{options.directionName ?? t('filters.direction.label')}</label>
            <select
              id={ids.direction}
              className="select"
              value={value.direction ?? ''}
              onChange={(event) => onChange(event.target.value === '' ? without(value, 'direction') : { ...value, direction: event.target.value })}
            >
              <option value="">{options.allDirectionsLabel ?? t('filters.direction.all')}</option>
              {directions.map((direction) => (
                <option key={direction} value={direction}>
                  {options.directionLabels?.[direction] ?? direction}
                </option>
              ))}
            </select>
          </div>
        )}
        {options.amount === true && (
          <button type="button" className={`btn btn-sm ${styles['more']}`} aria-expanded={moreOpen} aria-controls={ids.panel} onClick={() => setMoreOpen((open) => !open)}>
            {t('filters.more')}
          </button>
        )}
      </div>
      {options.amount === true && (
        <div id={ids.panel} className={styles['panelWrap']} hidden={!moreOpen}>
          <AmountFields value={value} onChange={onChange} locale={locale} />
        </div>
      )}
    </section>
  );
}

/** Two date fields, either may stay empty. A start after the end is said at the end and changes nothing. */
function CustomDays({ value, onChange }: { value: ListFilters; onChange: (next: ListFilters) => void }) {
  const { t } = useI18n();
  const period = value.period.kind === 'custom' ? value.period : { kind: 'custom' as const };
  const [fromText, setFromText] = useState(isoToInput(period.from));
  const [toText, setToText] = useState(isoToInput(period.to));
  const [seen, setSeen] = useState({ from: period.from, to: period.to });
  const readDay = (text: string): IsoDate | undefined => {
    const parsed = parseDateText(text);
    return parsed.ok ? parsed.iso : undefined;
  };
  // A period that arrives from outside (a chip removed, the back button, a link) rewrites the fields; what was typed and taken over does not.
  if (seen.from !== period.from || seen.to !== period.to) {
    setSeen({ from: period.from, to: period.to });
    if (readDay(fromText) !== period.from) setFromText(isoToInput(period.from));
    if (readDay(toText) !== period.to) setToText(isoToInput(period.to));
  }
  const from = readDay(fromText);
  const to = readDay(toText);
  const unreadable = (text: string, day: IsoDate | undefined): boolean => text.trim() !== '' && day === undefined;
  const reversed = from !== undefined && to !== undefined && to < from;
  const commit = (): void => {
    if (unreadable(fromText, from) || unreadable(toText, to) || reversed) return;
    const next: Period = { kind: 'custom', ...(from !== undefined && { from }), ...(to !== undefined && { to }) };
    if (!periodsEqual(next, value.period)) onChange({ ...value, period: next });
  };
  const onKeyDown = (event: KeyboardEvent): void => {
    if (event.key === 'Enter') {
      event.preventDefault();
      commit();
    }
  };
  return (
    <div className={styles['dates']} onBlur={commit} onKeyDown={onKeyDown}>
      <div className={styles['item']}>
        <DateField label={t('filters.period.from')} text={fromText} onTextChange={setFromText} />
      </div>
      <div className={styles['item']}>
        <DateField label={t('filters.period.to')} text={toText} onTextChange={setToText} error={reversed ? t('filters.period.error.order') : undefined} />
      </div>
    </div>
  );
}

type Reading = { readonly state: 'empty' } | { readonly state: 'ok'; readonly minor: number } | { readonly state: 'error'; readonly code: 'invalid' | 'ambiguous' | 'tooMany' | 'negative' };

/** An amount as the other amount fields read it; a sign is refused (the filter compares amounts without sign). */
export function readAmount(text: string): Reading {
  if (/^\s*[-−–]/u.test(text)) return { state: 'error', code: 'negative' };
  const parsed = parseMoneyText(text);
  if (parsed.ok) return { state: 'ok', minor: parsed.minor };
  return parsed.code === 'empty' ? { state: 'empty' } : { state: 'error', code: parsed.code };
}

const minorOf = (reading: Reading): number | undefined => (reading.state === 'ok' ? reading.minor : undefined);

/** "Betrag von" and "bis", both ends inclusive; an exact amount is the same in both. */
export function AmountFields({ value, onChange, locale }: { value: ListFilters; onChange: (next: ListFilters) => void; locale: Locale }) {
  const { t } = useI18n();
  const ids = { from: useId(), to: useId() };
  const [fromText, setFromText] = useState(value.amountFrom === undefined ? '' : minorToInput(value.amountFrom, locale));
  const [toText, setToText] = useState(value.amountTo === undefined ? '' : minorToInput(value.amountTo, locale));
  const [tried, setTried] = useState(false);
  const [seen, setSeen] = useState({ from: value.amountFrom, to: value.amountTo });
  if (seen.from !== value.amountFrom || seen.to !== value.amountTo) {
    setSeen({ from: value.amountFrom, to: value.amountTo });
    if (minorOf(readAmount(fromText)) !== value.amountFrom) setFromText(value.amountFrom === undefined ? '' : minorToInput(value.amountFrom, locale));
    if (minorOf(readAmount(toText)) !== value.amountTo) setToText(value.amountTo === undefined ? '' : minorToInput(value.amountTo, locale));
  }
  const from = readAmount(fromText);
  const to = readAmount(toText);
  const reversed = from.state === 'ok' && to.state === 'ok' && to.minor < from.minor;
  const commit = (): void => {
    setTried(true);
    if (from.state === 'error' || to.state === 'error' || reversed) return;
    const [min, max] = [minorOf(from), minorOf(to)];
    if (min === value.amountFrom && max === value.amountTo) return;
    const rest = without(without(value, 'amountFrom'), 'amountTo');
    onChange({ ...rest, ...(min !== undefined && { amountFrom: min }), ...(max !== undefined && { amountTo: max }) });
  };
  const onKeyDown = (event: KeyboardEvent): void => {
    if (event.key === 'Enter') {
      event.preventDefault();
      commit();
    }
  };
  const errorOf = (reading: Reading): string | undefined => (reading.state === 'error' ? t(`filters.amount.error.${reading.code}`) : undefined);
  const fromError = tried ? errorOf(from) : undefined;
  const toError = tried ? (errorOf(to) ?? (reversed ? t('filters.amount.error.order') : undefined)) : undefined;
  const field = (id: string, label: string, text: string, setText: (text: string) => void, error: string | undefined, hinted: boolean) => (
    <div className={`field ${styles['item']}`}>
      <label htmlFor={id}>{label}</label>
      <input
        id={id}
        className="input"
        type="text"
        inputMode="decimal"
        autoComplete="off"
        spellCheck={false}
        value={text}
        {...(error !== undefined && { 'aria-invalid': true })}
        aria-describedby={[error === undefined ? undefined : `${id}-error`, hinted ? `${ids.from}-hint` : undefined].filter(Boolean).join(' ') || undefined}
        onChange={(event) => setText(event.target.value)}
      />
      {error !== undefined && (
        <div className="field-error" id={`${id}-error`}>
          {error}
        </div>
      )}
    </div>
  );
  return (
    <div className={styles['panel']} onBlur={commit} onKeyDown={onKeyDown}>
      {field(ids.from, t('filters.amount.from'), fromText, setFromText, fromError, true)}
      {field(ids.to, t('filters.amount.to'), toText, setToText, toError, false)}
      <p className={`hint ${styles['panelHint']}`} id={`${ids.from}-hint`}>
        {t('filters.amount.hint')}
      </p>
    </div>
  );
}
