import { useEffect, useRef, useState } from 'react';
import { useI18n } from '../../i18n';
import { mmToPx, pxPerMm, type Extent, type RectMm } from './frameGeometry';
import { GUIDE_STEP_BIG_MM, GUIDE_STEP_MM, extentOf, guideAtPointer, movedGuide, rulerTicks } from './guides';
import type { Guide } from './model';
import styles from './LayoutFrames.module.css';

/** The width of a ruler outside the page (px); the viewer leaves this much room at the top and on the left (`gutter`). */
export const RULER_PX = 16;
/** The width of the invisible area around a guide that takes the pointer (px). */
const HIT_PX = 9;
/** A move shorter than this (px) is a click. */
const CLICK_SLOP_PX = 4;

export interface GuideLayerProps {
  readonly width: number;
  readonly height: number;
  readonly pageMm: Extent;
  /** The frames on the page, in mm: a guide that is dragged snaps to their corners. */
  readonly frames: readonly RectMm[];
  readonly guides: readonly Guide[];
  /** The most guides a layout may carry (`layout.options`). */
  readonly max: number;
  /** The guides are shown (the check box of the panel); the rulers always are. */
  readonly visible: boolean;
  /** A layout that cannot be changed: guides can be chosen, not made, moved or deleted. */
  readonly disabled: boolean;
  /** An element is being dragged: no guide is started meanwhile. */
  readonly busy: boolean;
  readonly selected: number | undefined;
  /** The guides an element that is dragged sits on (highlighted). */
  readonly highlight: readonly number[];
  readonly onChange: (guides: readonly Guide[]) => void;
  /** A guide was chosen (`undefined`: none). `focus` is true for a click, which also moves the focus to the heading of the panel's section. */
  readonly onSelect: (index: number | undefined, focus: boolean) => void;
}

interface GuideDrag {
  readonly kind: 'new' | 'move';
  readonly axis: Guide['axis'];
  readonly index: number;
  /** Where the guide stands now (mm), or undefined off the page. */
  readonly at: number | undefined;
  readonly corner: { readonly xMm: number; readonly yMm: number } | undefined;
  readonly startX: number;
  readonly startY: number;
  readonly moved: boolean;
}

/** Whether the focus is in something one types into: a key there is for that, never for a guide. */
const typing = (target: EventTarget | null): boolean => target instanceof HTMLElement && (target.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName));

/**
 * The rulers and the guides over the page of the layout editor: a guide is made by dragging from a ruler (or by a double click on it), chosen by a
 * click, moved by dragging, and taken away by dragging it off the page. The line is drawn above the frames, its wider invisible area lies under them
 * (the chosen guide's above), so a frame keeps its handles where a guide runs along its edge. Every change is made once, on release; Escape cancels.
 */
export function GuideLayer(props: GuideLayerProps) {
  const i18n = useI18n();
  const { t } = i18n;
  const { width, height, pageMm, guides, visible, disabled, selected, highlight } = props;
  const [drag, setDrag] = useState<GuideDrag | undefined>(undefined);
  const [hover, setHover] = useState<number | undefined>(undefined);
  const dragRef = useRef<GuideDrag | undefined>(undefined);
  const root = useRef<HTMLDivElement>(null);
  const latest = useRef(props);
  latest.current = props;
  const cleanup = useRef<(() => void) | undefined>(undefined);
  useEffect(() => () => cleanup.current?.(), []);

  const pointerOf = (event: { clientX: number; clientY: number }): { x: number; y: number } => {
    const rect = root.current?.getBoundingClientRect();
    return { x: event.clientX - (rect?.left ?? 0), y: event.clientY - (rect?.top ?? 0) };
  };
  const atPointer = (axis: Guide['axis'], pointer: { x: number; y: number }, snap = true) => {
    const current = latest.current;
    return guideAtPointer({ axis, pointer, frames: snap ? current.frames : [], pageMm: current.pageMm, pagePx: { width: current.width, height: current.height } });
  };

  const begin = (event: React.PointerEvent, kind: 'new' | 'move', axis: Guide['axis'], index: number): void => {
    if (disabled || latest.current.busy || event.button !== 0 || dragRef.current !== undefined) return;
    event.preventDefault();
    event.stopPropagation();
    if (kind === 'move') latest.current.onSelect(index, false);
    const first: GuideDrag = { kind, axis, index, at: kind === 'move' ? latest.current.guides[index]?.atMm : undefined, corner: undefined, startX: event.clientX, startY: event.clientY, moved: false };
    dragRef.current = first;
    setDrag(first);

    const finish = (): void => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onCancel);
      window.removeEventListener('keydown', onKey);
      cleanup.current = undefined;
      dragRef.current = undefined;
      setDrag(undefined);
    };
    const onMove = (move: PointerEvent): void => {
      const current = dragRef.current;
      if (current === undefined) return;
      const place = atPointer(current.axis, pointerOf(move));
      const moved = current.moved || Math.abs(move.clientX - current.startX) > CLICK_SLOP_PX || Math.abs(move.clientY - current.startY) > CLICK_SLOP_PX;
      const next: GuideDrag = { ...current, at: place.atMm, corner: place.corner, moved };
      dragRef.current = next;
      setDrag(next);
    };
    const onUp = (): void => {
      const current = dragRef.current;
      finish();
      if (current === undefined) return;
      const now = latest.current;
      if (current.kind === 'move' && !current.moved) {
        // A click: the guide is chosen and the panel's section gets the focus.
        now.onSelect(current.index, true);
        return;
      }
      if (!current.moved) return;
      // What the picture showed at the last move is what the release makes.
      const place = { atMm: current.at };
      if (current.kind === 'new') {
        // Released outside the page or on the ruler: nothing is made.
        if (place.atMm === undefined || now.guides.length >= now.max) return;
        now.onChange([...now.guides, { axis: current.axis, atMm: place.atMm }]);
        now.onSelect(now.guides.length, false);
        return;
      }
      if (place.atMm === undefined) {
        // Dragged off the page, or back to its ruler: the guide is deleted.
        now.onChange(now.guides.filter((_, position) => position !== current.index));
        now.onSelect(undefined, false);
        return;
      }
      const next = movedGuide(now.guides, current.index, place.atMm, now.pageMm);
      if (next !== now.guides) now.onChange(next);
    };
    const onCancel = (): void => finish();
    const onKey = (key: KeyboardEvent): void => {
      if (key.key !== 'Escape') return;
      key.preventDefault();
      finish();
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onCancel);
    window.addEventListener('keydown', onKey);
    cleanup.current = finish;
  };

  // The keys for the chosen guide: Delete and Backspace delete it, the arrows move it (Shift: 5 mm). Never while the focus is in a field.
  useEffect(() => {
    if (selected === undefined || disabled) return;
    const onKey = (event: KeyboardEvent): void => {
      const current = latest.current;
      const guide = current.guides[selected];
      if (guide === undefined || event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey || typing(event.target) || document.querySelector('dialog[open]') !== null) return;
      if (event.key === 'Delete' || event.key === 'Backspace') {
        event.preventDefault();
        current.onChange(current.guides.filter((_, position) => position !== selected));
        current.onSelect(undefined, false);
        return;
      }
      const step = event.shiftKey ? GUIDE_STEP_BIG_MM : GUIDE_STEP_MM;
      const forward = guide.axis === 'vertical' ? 'ArrowRight' : 'ArrowDown';
      const backward = guide.axis === 'vertical' ? 'ArrowLeft' : 'ArrowUp';
      const delta = event.key === forward ? step : event.key === backward ? -step : undefined;
      if (delta === undefined) return;
      event.preventDefault();
      const next = movedGuide(current.guides, selected, guide.atMm + delta, current.pageMm);
      if (next !== current.guides) current.onChange(next);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [selected, disabled]);

  /** A double click on a ruler puts a guide at that place: on the top ruler a vertical one at that x, on the left a horizontal one at that y. */
  const doubleClick = (event: React.MouseEvent, axis: Guide['axis']): void => {
    if (disabled || latest.current.busy) return;
    const pointer = pointerOf(event);
    // The pointer is on the ruler, outside the page along the other direction: it counts as on the page there. A double click never snaps.
    const place = atPointer(axis, axis === 'vertical' ? { x: pointer.x, y: 0 } : { x: 0, y: pointer.y }, false);
    const current = latest.current;
    if (place.atMm === undefined || current.guides.length >= current.max) return;
    current.onChange([...current.guides, { axis, atMm: place.atMm }]);
    current.onSelect(current.guides.length, false);
  };

  const factor = pxPerMm(pageMm.width, width);
  const along = (axis: Guide['axis'], at: number): number => mmToPx(at, extentOf(axis, pageMm), axis === 'vertical' ? width : height);
  const dragged = drag?.kind === 'move' ? drag.index : undefined;
  const lineStyle = (axis: Guide['axis'], at: number, size: number) => (axis === 'vertical' ? { left: along(axis, at) - size / 2, top: 0, width: size, height } : { top: along(axis, at) - size / 2, left: 0, height: size, width });
  const topTicks = rulerTicks(pageMm.width, factor);
  const leftTicks = rulerTicks(pageMm.height, pxPerMm(pageMm.height, height));
  const factorY = pxPerMm(pageMm.height, height);
  const labelOf = (at: number): string => t('layouts.guides.at', { at: i18n.number(at, { maximumFractionDigits: 1 }) });

  return (
    <div ref={root} className={styles['guideRoot']} data-testid="layout-guides" data-dragging={drag === undefined ? undefined : 'true'}>
      {visible &&
        guides.map((guide, index) => {
          const isSelected = selected === index;
          return (
            <div
              key={`hit-${index}`}
              className={styles['guideHit']}
              style={lineStyle(guide.axis, guide.atMm, HIT_PX)}
              data-axis={guide.axis}
              data-selected={isSelected ? 'true' : undefined}
              data-guide-ui="true"
              data-testid={`guide-hit-${index}`}
              title={t('layouts.guides.guide')}
              aria-hidden="true"
              onPointerDown={(event) => begin(event, 'move', guide.axis, index)}
              onPointerEnter={() => setHover(index)}
              onPointerLeave={() => setHover((current) => (current === index ? undefined : current))}
              onClick={disabled ? () => props.onSelect(index, true) : undefined}
            />
          );
        })}
      {visible &&
        guides.map((guide, index) => (
          <div
            key={`line-${index}`}
            className={styles['guideLine']}
            style={lineStyle(guide.axis, guide.atMm, 1)}
            data-axis={guide.axis}
            data-selected={selected === index ? 'true' : undefined}
            data-hit={highlight.includes(index) ? 'true' : undefined}
            data-hover={hover === index && drag === undefined ? 'true' : undefined}
            data-moving={dragged === index ? 'true' : undefined}
            data-testid={`guide-${index}`}
            data-at={guide.atMm}
            aria-hidden="true"
          />
        ))}
      {drag !== undefined && (
        <div
          className={styles['guideLine']}
          style={drag.at === undefined ? { display: 'none' } : lineStyle(drag.axis, drag.at, 1)}
          data-axis={drag.axis}
          data-selected="true"
          data-off={drag.at === undefined ? 'true' : undefined}
          data-testid="guide-drag"
          aria-hidden="true"
        >
          {drag.at !== undefined && (
            <span className={styles['guideLabel']} data-testid="guide-label">
              {labelOf(drag.at)}
            </span>
          )}
        </div>
      )}
      {drag?.kind === 'move' && drag.at === undefined && drag.moved && (
        <span className={styles['guideDelete']} data-testid="guide-delete-note" aria-hidden="true">
          {t('layouts.guides.dropDeletes')}
        </span>
      )}
      {drag?.corner !== undefined && (
        <span className={styles['cornerMark']} style={{ left: drag.corner.xMm * factor, top: drag.corner.yMm * factorY }} data-testid="guide-corner" aria-hidden="true" />
      )}
      <div className={`${styles['ruler']} ${styles['rulerTop']}`} style={{ top: -RULER_PX, width, height: RULER_PX }} data-guide-ui="true" data-testid="ruler-top" data-editable={disabled ? undefined : 'true'} title={disabled ? undefined : t('layouts.guides.rulerTop')} aria-hidden="true" onPointerDown={(event) => begin(event, 'new', 'horizontal', guides.length)} onDoubleClick={(event) => doubleClick(event, 'vertical')}>
        <svg width={width} height={RULER_PX} className={styles['rulerSvg']}>
          {topTicks.ticks.map((tick) => (
            <g key={tick.atMm}>
              <line x1={tick.atMm * factor} x2={tick.atMm * factor} y1={tick.major ? 6 : 11} y2={RULER_PX} />
              {tick.major && <text x={tick.atMm * factor + 2} y={8}>{tick.atMm}</text>}
            </g>
          ))}
        </svg>
      </div>
      <div className={`${styles['ruler']} ${styles['rulerLeft']}`} style={{ left: -RULER_PX, width: RULER_PX, height }} data-guide-ui="true" data-testid="ruler-left" data-editable={disabled ? undefined : 'true'} title={disabled ? undefined : t('layouts.guides.rulerLeft')} aria-hidden="true" onPointerDown={(event) => begin(event, 'new', 'vertical', guides.length)} onDoubleClick={(event) => doubleClick(event, 'horizontal')}>
        <svg width={RULER_PX} height={height} className={styles['rulerSvg']}>
          {leftTicks.ticks.map((tick) => (
            <g key={tick.atMm}>
              <line y1={tick.atMm * factorY} y2={tick.atMm * factorY} x1={tick.major ? 6 : 11} x2={RULER_PX} />
              {tick.major && (
                <text x={8} y={tick.atMm * factorY + 2} transform={`rotate(-90 8 ${tick.atMm * factorY + 2})`} textAnchor="end">
                  {tick.atMm}
                </text>
              )}
            </g>
          ))}
        </svg>
      </div>
    </div>
  );
}
