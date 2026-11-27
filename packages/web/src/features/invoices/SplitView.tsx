import { useCallback, useEffect, useRef, useState, type KeyboardEvent, type PointerEvent, type ReactNode } from 'react';
import { useI18n } from '../../i18n';
import { readStored, writeStored } from '../../lib/storage';
import styles from './Invoices.module.css';

const SPLIT_KEY = 'marie.invoice.split';
/** Below this width of the work area the two cannot be used side by side: the preview becomes a second tab. */
export const COMPACT_BELOW = 880;
const FORM_MIN = 540;
const PREVIEW_MIN = 320;
const KEY_STEP = 0.02;

const clampShare = (share: number, width: number): number => {
  const min = Math.min(FORM_MIN / width, 0.7);
  const max = Math.max(1 - PREVIEW_MIN / width, min);
  return Math.min(Math.max(share, min), max);
};

export function readSplit(): number {
  const stored = Number(readStored(SPLIT_KEY));
  return Number.isFinite(stored) && stored > 0.2 && stored < 0.9 ? stored : 0.6;
}

/**
 * The form and its preview. Preview shown: side by side with a divider that can be dragged or moved with the arrow keys (its
 * place is remembered in this browser); hidden: the form has the whole width; where the work area is too narrow for both, the
 * preview is a second tab instead of squeezing the form. The pane is only as wide as the browser window lets it: nothing here
 * scrolls the page sideways.
 */
export function SplitView({ form, preview, previewOn, pane, onPane }: { form: ReactNode; preview: ReactNode; previewOn: boolean; pane: 'form' | 'preview'; onPane: (pane: 'form' | 'preview') => void }) {
  const { t } = useI18n();
  const root = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(1200);
  const [share, setShare] = useState(readSplit);
  useEffect(() => {
    const element = root.current;
    if (element === null || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => setWidth(element.clientWidth));
    observer.observe(element);
    setWidth(element.clientWidth);
    return () => observer.disconnect();
  }, []);

  const compact = width < COMPACT_BELOW;
  const effective = clampShare(share, width);
  const move = useCallback(
    (next: number) => {
      const value = clampShare(next, width);
      setShare(value);
      writeStored(SPLIT_KEY, String(Math.round(value * 1000) / 1000));
    },
    [width],
  );
  const onKey = (event: KeyboardEvent<HTMLDivElement>): void => {
    const step = event.shiftKey ? KEY_STEP * 5 : KEY_STEP;
    if (event.key === 'ArrowLeft') move(effective - step);
    else if (event.key === 'ArrowRight') move(effective + step);
    else if (event.key === 'Home') move(0);
    else if (event.key === 'End') move(1);
    else return;
    event.preventDefault();
  };
  const onPointerDown = (event: PointerEvent<HTMLDivElement>): void => {
    event.preventDefault();
    const target = event.currentTarget;
    target.setPointerCapture(event.pointerId);
    const onMove = (moved: globalThis.PointerEvent): void => {
      const box = root.current?.getBoundingClientRect();
      if (box !== undefined) move((moved.clientX - box.left) / box.width);
    };
    const onUp = (): void => {
      target.removeEventListener('pointermove', onMove);
      target.removeEventListener('pointerup', onUp);
    };
    target.addEventListener('pointermove', onMove);
    target.addEventListener('pointerup', onUp);
  };

  const split = !compact && previewOn;
  const min = Math.round(Math.min(FORM_MIN / width, 0.7) * 100);
  const max = Math.round(Math.max(1 - PREVIEW_MIN / width, Math.min(FORM_MIN / width, 0.7)) * 100);
  return (
    <div ref={root} className={styles['split']} data-mode={compact ? 'tabs' : split ? 'split' : 'form'}>
      {compact && (
        <div role="tablist" aria-label={t('invoice.panes')} className={styles['paneTabs']}>
          {(['form', 'preview'] as const).map((value) => (
            <button key={value} type="button" role="tab" id={`invoice-tab-${value}`} aria-selected={pane === value} aria-controls={`invoice-pane-${value}`} tabIndex={pane === value ? 0 : -1} className={styles['paneTab']} data-active={pane === value} onClick={() => onPane(value)}>
              {t(`invoice.pane.${value}`)}
            </button>
          ))}
        </div>
      )}
      <div className={styles['splitBody']} style={split ? { gridTemplateColumns: `minmax(0, ${effective}fr) 0.75rem minmax(0, ${1 - effective}fr)` } : undefined}>
        <div id="invoice-pane-form" {...(compact && { role: 'tabpanel', 'aria-labelledby': 'invoice-tab-form' })} className={styles['formPane']} data-active={!compact || pane === 'form'}>
          {form}
        </div>
        {split && (
          <div
            role="separator"
            tabIndex={0}
            aria-orientation="vertical"
            aria-label={t('invoice.split.label')}
            aria-valuemin={min}
            aria-valuemax={max}
            aria-valuenow={Math.round(effective * 100)}
            aria-valuetext={t('invoice.split.value', { percent: Math.round(effective * 100) })}
            className={styles['divider']}
            data-testid="split-divider"
            onKeyDown={onKey}
            onPointerDown={onPointerDown}
          />
        )}
        {(compact || previewOn) && (
          <div id="invoice-pane-preview" role={compact ? 'tabpanel' : 'region'} {...(compact && { 'aria-labelledby': 'invoice-tab-preview' })} className={styles['previewPane']} data-active={!compact || pane === 'preview'} aria-label={t('invoice.pane.preview')}>
            {preview}
          </div>
        )}
      </div>
    </div>
  );
}
