import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type CSSProperties, type KeyboardEvent, type ReactNode } from 'react';
import { useI18n } from '../i18n';
import { formatMonth, todayIso } from '../i18n/format';
import { addDaysIso, addMonthsIso, weekdayFromMonday } from '../lib/dates';
import { useDismiss } from '../lib/hooks';
import { Icon, type IconName } from './Icon';
import styles from './DatePicker.module.css';

const EDGE = 8;
const GAP = 4;
const WEEKS = 6;
/** The years a date field reads (`parseDateText`): the calendar does not leave them. */
const inRange = (iso: string): boolean => iso >= '1900-01-01' && iso <= '2199-12-31';

/**
 * A calendar for a date field: the input it wraps stays the way to type a date, the button at its right end opens the days of a month. The week
 * begins on Monday. Keys as in the ARIA pattern: arrows move by a day and a week, Home and End within the week, Page up and down by a month (with
 * Shift by a year), Enter chooses, Escape closes; the focus then goes back to the button. The panel lies in the browser's top layer: no scrolling
 * box, dialog or container around the field cuts or moves it.
 */
export function DatePicker({ about, iso, min, max, onPick, children }: { /** The label of the field, for the name of the button. */ about: ReactNode; iso: string | undefined; /** The first and the last day the field takes. */ min?: string | undefined; max?: string | undefined; onPick: (iso: string) => void; children: ReactNode }) {
  const { t, locale, date } = useI18n();
  const panelId = useId();
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const moveFocus = useRef(false);
  const [open, setOpen] = useState(false);
  // The day the keys stand on; its month is the month shown.
  const [active, setActive] = useState(todayIso());
  const [place, setPlace] = useState<CSSProperties>({});
  const today = todayIso();
  const allowed = (day: string): boolean => (min === undefined || day >= min) && (max === undefined || day <= max);

  const close = useCallback(() => setOpen(false), []);
  useDismiss(root, open, close);
  const closeToButton = (): void => {
    trigger.current?.focus();
    close();
  };
  const pick = (day: string): void => {
    if (!allowed(day)) return;
    onPick(day);
    closeToButton();
  };
  const go = (day: string, focus: boolean): void => {
    if (!inRange(day)) return;
    moveFocus.current = focus;
    setActive(day);
  };

  useLayoutEffect(() => {
    if (!open) return;
    const element = panel.current;
    // By hand and not as an attribute: without the method (an old browser, jsdom) the panel is an ordinary box fixed to the window.
    if (element !== null && typeof element.showPopover === 'function') {
      element.popover = 'manual';
      element.showPopover();
    }
    const position = (): void => {
      const field = root.current?.getBoundingClientRect();
      const box = panel.current?.getBoundingClientRect();
      if (field === undefined || box === undefined) return;
      const below = window.innerHeight - field.bottom - GAP - EDGE;
      const up = below < box.height && field.top > window.innerHeight - field.bottom;
      const top = up ? field.top - GAP - box.height : field.bottom + GAP;
      setPlace({
        // In a window too low for either place the panel covers the field rather than leaving the window.
        top: Math.max(EDGE, Math.min(top, window.innerHeight - box.height - EDGE)),
        left: Math.max(EDGE, Math.min(field.left, window.innerWidth - box.width - EDGE)),
      });
    };
    position();
    window.addEventListener('scroll', position, true);
    window.addEventListener('resize', position);
    return () => {
      window.removeEventListener('scroll', position, true);
      window.removeEventListener('resize', position);
    };
  }, [open]);

  useEffect(() => {
    if (!open || !moveFocus.current) return;
    moveFocus.current = false;
    panel.current?.querySelector<HTMLElement>(`[data-day="${active}"]`)?.focus({ preventScroll: true });
  }, [open, active]);

  const onGridKey = (event: KeyboardEvent): void => {
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    const weekday = weekdayFromMonday(active);
    const next = {
      ArrowLeft: () => addDaysIso(active, -1),
      ArrowRight: () => addDaysIso(active, 1),
      ArrowUp: () => addDaysIso(active, -7),
      ArrowDown: () => addDaysIso(active, 7),
      Home: () => addDaysIso(active, -weekday),
      End: () => addDaysIso(active, 6 - weekday),
      PageUp: () => addMonthsIso(active, event.shiftKey ? -12 : -1),
      PageDown: () => addMonthsIso(active, event.shiftKey ? 12 : 1),
    }[event.key];
    if (next === undefined) return;
    event.preventDefault();
    go(next(), true);
  };

  const first = `${active.slice(0, 8)}01`;
  const start = addDaysIso(first, -weekdayFromMonday(first));
  const weeks = Array.from({ length: WEEKS }, (_, week) => Array.from({ length: 7 }, (_day, day) => addDaysIso(start, week * 7 + day)));
  const weekdayName = (day: string, style: 'short' | 'long'): string => new Intl.DateTimeFormat(locale, { weekday: style, timeZone: 'UTC' }).format(new Date(`${day}T00:00:00Z`));
  const step = (name: 'previousYear' | 'previousMonth' | 'nextMonth' | 'nextYear', icon: IconName, months: number) => (
    <button
      type="button"
      className={styles['step']}
      aria-label={t(`date.picker.${name}`)}
      title={t(`date.picker.${name}`)}
      onClick={(event) => {
        // The day that had the focus goes with its month; Safari does not focus a clicked button by itself.
        event.currentTarget.focus();
        go(addMonthsIso(active, months), false);
      }}
    >
      <Icon name={icon} size={18} />
    </button>
  );

  return (
    <div
      ref={root}
      className={styles['root']}
      onBlur={(event) => {
        if (event.relatedTarget instanceof Node && !event.currentTarget.contains(event.relatedTarget)) close();
      }}
    >
      {children}
      <button
        ref={trigger}
        type="button"
        className={styles['trigger']}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={open ? panelId : undefined}
        // The input keeps the focus until the click is done: what a form does when the field is left could move the button from under the pointer.
        onMouseDown={(event) => event.preventDefault()}
        // A form around the field may take Enter for itself; here it presses the button.
        onKeyDown={(event) => {
          if (event.key !== 'Enter') return;
          // With Ctrl or Cmd it is a shortcut of the page (book, mark ready) and does not press the button.
          if (event.ctrlKey || event.metaKey) event.preventDefault();
          else event.stopPropagation();
        }}
        onClick={() => {
          if (open) {
            close();
            return;
          }
          moveFocus.current = true;
          const day = iso ?? today;
          setActive(min !== undefined && day < min ? min : max !== undefined && day > max ? max : day);
          setOpen(true);
        }}
      >
        <Icon name="calendar" size={18} />
        {/* Text, not aria-label: a search for the field by its label must not find this button. */}
        <span className="visually-hidden">
          {t('date.picker.open')} {about}
        </span>
      </button>
      {open && (
        <div
          ref={panel}
          id={panelId}
          role="dialog"
          aria-label={t('date.picker.label')}
          className={styles['panel']}
          style={place}
          // A press inside leaves the focus where it is. Otherwise Safari (for a button) and every browser (for the name of the month) give it
          // to the page around the calendar, which reads as leaving the calendar and closes it before the click arrives.
          onMouseDown={(event) => event.preventDefault()}
          onKeyDown={(event) => {
            if (event.key === 'Enter') event.stopPropagation();
            if (event.key !== 'Escape') return;
            // Only the calendar closes, not a dialog around it.
            event.preventDefault();
            event.stopPropagation();
            closeToButton();
          }}
        >
          <div className={styles['head']}>
            {step('previousYear', 'chevronsLeft', -12)}
            {step('previousMonth', 'chevronLeft', -1)}
            <span className={styles['month']} aria-live="polite">
              {formatMonth(active, locale)}
            </span>
            {step('nextMonth', 'chevronRight', 1)}
            {step('nextYear', 'chevronsRight', 12)}
          </div>
          <table role="grid" className={styles['grid']} aria-label={formatMonth(active, locale)} onKeyDown={onGridKey}>
            <thead>
              <tr>
                {weeks[0]?.map((day) => (
                  <th key={day} scope="col" abbr={weekdayName(day, 'long')}>
                    {weekdayName(day, 'short')}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {weeks.map((week) => (
                <tr key={week[0]}>
                  {week.map((day) => (
                    <td key={day} role="gridcell" aria-selected={day === iso}>
                      <button
                        type="button"
                        className={`${styles['day']} ${day.slice(0, 7) === active.slice(0, 7) ? '' : styles['outside']}`}
                        data-day={day}
                        tabIndex={day === active ? 0 : -1}
                        aria-label={date(day, 'full')}
                        {...(day === today && { 'aria-current': 'date' as const })}
                        {...(!allowed(day) && { 'aria-disabled': true })}
                        onClick={() => pick(day)}
                      >
                        {Number(day.slice(8, 10))}
                      </button>
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
          <button type="button" className="btn btn-sm" disabled={!allowed(today)} onClick={() => pick(today)}>
            {t('date.picker.today')}
          </button>
        </div>
      )}
    </div>
  );
}
