import { useCallback, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { useI18n } from '../i18n';
import { useDismiss } from '../lib/hooks';
import { Icon } from './Icon';

const EDGE = 8;
const GAP = 4;
const WIDTH = 320;
/** Below this much room under the button the bubble opens above it. */
const MIN_BELOW = 160;
const SCROLL_AWAY = 48;

/** True for a mark or an explanation that is really there. */
export const isShown = (node: ReactNode): boolean => node !== undefined && node !== null && node !== false && node !== '';

/**
 * A small "i" that shows an explanation nobody needs to read every time. The text is always in the document (visually hidden while closed), so
 * a control names it in `aria-describedby` and a screen reader hears it without opening anything. The open bubble is fixed to the window, so a
 * scrolling pane does not cut it; scrolling, Escape, a click elsewhere and leaving it with Tab close it.
 * Errors and warnings do not belong here: they stay in sight.
 */
export function InfoTip({ id, about, children }: { id: string; /** What the explanation is about, for the name of the button. */ about: ReactNode; children: ReactNode }) {
  const { t } = useI18n();
  const root = useRef<HTMLSpanElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const [place, setPlace] = useState<CSSProperties>({});

  const close = useCallback(() => setOpen(false), []);
  useDismiss(root, open, close);

  useLayoutEffect(() => {
    if (!open) return;
    const position = (): void => {
      const box = trigger.current?.getBoundingClientRect();
      if (box === undefined) return;
      const width = Math.min(WIDTH, window.innerWidth - 2 * EDGE);
      const up = window.innerHeight - box.bottom < MIN_BELOW && box.top > window.innerHeight - box.bottom;
      setPlace({
        maxWidth: width,
        left: Math.max(EDGE, Math.min(box.left, window.innerWidth - width - EDGE)),
        ...(up ? { bottom: window.innerHeight - box.top + GAP } : { top: box.bottom + GAP }),
      });
    };
    position();
    // A few pixels (a browser bringing the button into view) move the bubble along; scrolling away closes it.
    const from = trigger.current?.getBoundingClientRect().top ?? 0;
    const onScroll = (): void => {
      if (Math.abs((trigger.current?.getBoundingClientRect().top ?? from) - from) > SCROLL_AWAY) close();
      else position();
    };
    window.addEventListener('scroll', onScroll, true);
    window.addEventListener('resize', position);
    return () => {
      window.removeEventListener('scroll', onScroll, true);
      window.removeEventListener('resize', position);
    };
  }, [open, close]);

  return (
    <span
      ref={root}
      className="info-tip"
      onKeyDown={(event) => {
        // Only the bubble closes, not a dialog around it.
        if (!open || event.key !== 'Escape') return;
        event.preventDefault();
        event.stopPropagation();
        close();
      }}
      onBlur={(event) => {
        if (event.relatedTarget instanceof Node && !event.currentTarget.contains(event.relatedTarget)) close();
      }}
    >
      <button ref={trigger} type="button" className="info-tip-button" aria-expanded={open} aria-controls={id} onClick={() => setOpen((value) => !value)}>
        <Icon name="info" size={18} />
        {/* Text, not aria-label: a search for the field by its label must not find this button. */}
        <span className="visually-hidden">
          {t('field.info')} {about}
        </span>
      </button>
      <span id={id} className={open ? 'info-tip-bubble' : 'visually-hidden'} style={open ? place : undefined}>
        {children}
      </span>
    </span>
  );
}

/** The row above a control: the label, the "i" with its explanation, and at the right edge the mark of a proposal. */
export function FieldHead({ htmlFor, label, info, infoId, mark, markId }: { htmlFor: string; label: ReactNode; info?: ReactNode; infoId: string; mark?: ReactNode; markId: string }) {
  if (!isShown(info) && !isShown(mark)) return <label htmlFor={htmlFor}>{label}</label>;
  return (
    <div className="field-head">
      <span className="field-title">
        <label htmlFor={htmlFor}>{label}</label>
        {isShown(info) && (
          <InfoTip id={infoId} about={label}>
            {info}
          </InfoTip>
        )}
      </span>
      {isShown(mark) && (
        <span id={markId} className="field-head-mark">
          {mark}
        </span>
      )}
    </div>
  );
}
