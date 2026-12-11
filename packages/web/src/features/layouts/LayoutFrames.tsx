import { useEffect, useRef, useState } from 'react';
import { useI18n } from '../../i18n';
import { clampResize, columnTargetIndex, frameToBox, nearestPlace, placeLeftMm, pxToMm, reordered, mmToPx, type Box } from './frameGeometry';
import type { Layout, LayoutOptions, PageFrame, Place, Side, Working } from './model';
import styles from './LayoutFrames.module.css';

/** The ids of the panel's group headings (`Group` in controls.tsx) that an element belongs to. */
const GROUP_OF: Readonly<Record<string, string>> = {
  logo: 'layout-g-letterhead',
  contact: 'layout-g-letterhead',
  returnAddress: 'layout-g-address',
  addressField: 'layout-g-address',
  table: 'layout-g-table',
  paymentCode: 'layout-g-payment',
  footerColumn: 'layout-g-footer',
};
const LOCKED = new Set(['returnAddress', 'addressField']);
const MOVABLE = new Set(['logo', 'contact', 'paymentCode', 'footerColumn']);
const PLACES_OF: Readonly<Record<string, readonly Place[]>> = { logo: ['left', 'center', 'right'], contact: ['left', 'right'], paymentCode: ['left', 'right'] };
/** A move shorter than this (px) is a click. */
const CLICK_SLOP_PX = 4;
/** While a logo is resized the working copy follows the pointer at most this often (ms). */
const LIVE_EVERY_MS = 150;
/** A frame smaller than this (px) in either direction is no keyboard target (WCAG 2.2 target size). */
const MIN_TARGET_PX = 24;

export interface FramesProps {
  /** The page shown: its number and its size on the screen in pixels. */
  readonly page: number;
  readonly width: number;
  readonly height: number;
  readonly frames: readonly PageFrame[];
  readonly pageMm: { readonly width: number; readonly height: number };
  readonly working: Working;
  readonly options: LayoutOptions;
  /** No dragging (a layout that cannot be changed): the frames still jump to the settings. */
  readonly disabled: boolean;
  /** `live` is true for the steps of a resize that is still going on (the preview follows at once), false for a finished change or a cancel. */
  readonly onChange: (next: Working, live: boolean) => void;
  readonly onJump: (groupId: string) => void;
}

interface Drag {
  readonly frame: PageFrame;
  readonly mode: 'move' | 'resize';
  readonly startX: number;
  readonly startY: number;
  readonly dx: number;
  readonly dy: number;
  readonly shift: boolean;
  readonly start: Working;
}

interface Outcome {
  /** The outline that follows the pointer. */
  readonly ghost: Box;
  readonly ghostLabel?: string;
  /** The places a block can take, and the one that is nearest. */
  readonly zones: readonly Box[];
  readonly active: number | undefined;
  /** The working copy this ends in, or undefined when nothing changes. */
  readonly next: Working | undefined;
}

const keyOf = (frame: PageFrame): string => `${frame.element}-${frame.index ?? ''}-${frame.page}`;

/** What a drag in its present state means: the outline, the zones and the change it would make. Pure, so the release and the picture agree. */
function outcomeOf(drag: Drag, props: Pick<FramesProps, 'page' | 'width' | 'height' | 'frames' | 'pageMm' | 'options'>, working: Working): Outcome {
  const { frame } = drag;
  const { pageMm } = props;
  const px = { width: props.width, height: props.height };
  const box = frameToBox(frame, pageMm, px);
  const dxMm = pxToMm(drag.dx, pageMm.width, px.width);
  const layout = drag.start.layout;
  const edit = (change: Partial<Layout>): Working => ({ ...working, layout: { ...layout, ...change } });
  const none: Outcome = { ghost: { ...box, x: box.x + drag.dx, y: box.y + drag.dy }, zones: [], active: undefined, next: undefined };

  if (drag.mode === 'resize') {
    const { ranges } = props.options;
    const heightMax = layout.addressField.form === 'A' ? Math.min(ranges.logoHeightMm.max, ranges.logoHeightFormAMaxMm) : ranges.logoHeightMm.max;
    const logo = layout.letterhead.logo;
    const size = clampResize({
      width: logo.widthMm,
      height: logo.heightMm,
      dxMm,
      dyMm: pxToMm(drag.dy, pageMm.height, px.height),
      keepAspect: !drag.shift,
      widthRange: ranges.logoWidthMm,
      heightRange: { min: ranges.logoHeightMm.min, max: heightMax },
    });
    const same = size.width === logo.widthMm && size.height === logo.heightMm;
    return {
      ghost: { ...box, w: mmToPx(size.width, pageMm.width, px.width), h: mmToPx(size.height, pageMm.height, px.height) },
      ghostLabel: `${size.width} × ${size.height} mm`,
      zones: [],
      active: undefined,
      next: same ? undefined : edit({ letterhead: { ...layout.letterhead, logo: { ...logo, widthMm: size.width, heightMm: size.height } } }),
    };
  }

  if (frame.element === 'footerColumn') {
    const columns = props.frames.filter((entry) => entry.element === 'footerColumn' && entry.page === props.page).sort((a, b) => (a.index ?? 0) - (b.index ?? 0));
    const from = columns.findIndex((entry) => entry.index === frame.index);
    if (from < 0) return none;
    const centres = columns.map((entry) => entry.xMm + entry.widthMm / 2);
    const target = columnTargetIndex(centres, from, centres[from]! + dxMm);
    const fromIndex = columns[from]!.index ?? from;
    const toIndex = columns[target]?.index ?? target;
    const moved = reordered(layout.footer.columns, fromIndex, toIndex);
    return {
      ...none,
      ghost: { ...box, x: box.x + drag.dx, y: box.y },
      zones: columns.map((entry) => frameToBox(entry, pageMm, px)),
      active: target,
      next: moved === layout.footer.columns ? undefined : edit({ footer: { ...layout.footer, columns: moved } }),
    };
  }

  const places = PLACES_OF[frame.element];
  if (places === undefined) return none;
  const margin = layout.page.marginMm;
  const place = nearestPlace(frame.xMm + dxMm, frame.widthMm, pageMm.width, margin, places);
  const zones = places.map((entry) => ({ ...box, x: mmToPx(placeLeftMm(entry, frame.widthMm, pageMm.width, margin), pageMm.width, px.width) }));
  const active = place === undefined ? undefined : places.indexOf(place);
  const ghost = { ...box, x: box.x + drag.dx, y: box.y };
  if (place === undefined) return { ...none, ghost, zones };
  switch (frame.element) {
    case 'logo':
      return { ghost, zones, active, next: place === layout.letterhead.logo.place ? undefined : edit({ letterhead: { ...layout.letterhead, logo: { ...layout.letterhead.logo, place } } }) };
    case 'contact':
      return { ghost, zones, active, next: place === layout.letterhead.contact.place ? undefined : edit({ letterhead: { ...layout.letterhead, contact: { ...layout.letterhead.contact, place } } }) };
    default:
      return { ghost, zones, active, next: place === layout.payment.scanToPayPlace ? undefined : edit({ payment: { scanToPayPlace: place as Side } }) };
  }
}

/**
 * The frames of the elements over the shown page of the preview, placed from what the renderer reported (mm) and the size the page has
 * on the screen now. A frame shows its name when hovered or focused, a click jumps to its group in the panel, and what can be moved is
 * dragged with the pointer: the change is made once, on release (a logo resize also follows the pointer, throttled). Escape cancels.
 * Everything here is also a field in the panel, so no frame is needed to reach it with the keyboard.
 */
export function LayoutFrames(props: FramesProps) {
  const { t } = useI18n();
  const { frames, page, width, height, pageMm, working, disabled } = props;
  const [drag, setDrag] = useState<Drag | undefined>(undefined);
  const dragRef = useRef<Drag | undefined>(undefined);
  const latest = useRef(props);
  latest.current = props;
  const swallowClick = useRef(false);
  const liveAt = useRef(0);
  const liveTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const cleanup = useRef<(() => void) | undefined>(undefined);

  useEffect(
    () => () => {
      cleanup.current?.();
      clearTimeout(liveTimer.current);
    },
    [],
  );

  const begin = (event: React.PointerEvent, frame: PageFrame, mode: 'move' | 'resize'): void => {
    if (disabled || event.button !== 0 || dragRef.current !== undefined) return;
    if (mode === 'resize') event.stopPropagation();
    const start = latest.current.working;
    const first: Drag = { frame, mode, startX: event.clientX, startY: event.clientY, dx: 0, dy: 0, shift: event.shiftKey, start };
    dragRef.current = first;
    setDrag(first);
    swallowClick.current = false;
    liveAt.current = 0;

    const finish = (): void => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onCancel);
      window.removeEventListener('keydown', onKey);
      clearTimeout(liveTimer.current);
      liveTimer.current = undefined;
      cleanup.current = undefined;
      dragRef.current = undefined;
      setDrag(undefined);
      // The click that ends a drag comes at once; one that does not come must not swallow the next real click.
      setTimeout(() => {
        swallowClick.current = false;
      }, 0);
    };
    const sendLive = (): void => {
      const current = dragRef.current;
      if (current === undefined || current.mode !== 'resize') return;
      liveAt.current = Date.now();
      const outcome = outcomeOf(current, latest.current, current.start);
      latest.current.onChange(outcome.next ?? current.start, true);
    };
    const onMove = (move: PointerEvent): void => {
      const current = dragRef.current;
      if (current === undefined) return;
      const next: Drag = { ...current, dx: move.clientX - current.startX, dy: move.clientY - current.startY, shift: move.shiftKey };
      dragRef.current = next;
      setDrag(next);
      if (Math.abs(next.dx) > CLICK_SLOP_PX || Math.abs(next.dy) > CLICK_SLOP_PX) swallowClick.current = true;
      if (next.mode === 'resize' && liveTimer.current === undefined) {
        const wait = Math.max(0, LIVE_EVERY_MS - (Date.now() - liveAt.current));
        liveTimer.current = setTimeout(() => {
          liveTimer.current = undefined;
          sendLive();
        }, wait);
      }
    };
    const onUp = (): void => {
      const current = dragRef.current;
      const wasMoved = swallowClick.current;
      finish();
      if (current === undefined || !wasMoved) return;
      const outcome = outcomeOf(current, latest.current, current.start);
      // One change for the whole drag; a resize that went live and ended where it began is taken back.
      if (outcome.next !== undefined || current.mode === 'resize') latest.current.onChange(outcome.next ?? current.start, false);
    };
    const onCancel = (): void => {
      const current = dragRef.current;
      finish();
      if (current !== undefined && current.mode === 'resize') latest.current.onChange(current.start, false);
    };
    const onKey = (key: KeyboardEvent): void => {
      if (key.key !== 'Escape') return;
      key.preventDefault();
      swallowClick.current = true;
      onCancel();
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onCancel);
    window.addEventListener('keydown', onKey);
    cleanup.current = finish;
  };

  const shown = frames.filter((frame) => frame.page === page && GROUP_OF[frame.element] !== undefined);
  const outcome = drag === undefined ? undefined : outcomeOf(drag, props, drag.start);
  const style = (box: Box): React.CSSProperties => ({ left: box.x, top: box.y, width: box.w, height: box.h });
  const nameOf = (frame: PageFrame): string => {
    if (frame.element === 'footerColumn') return t('layouts.frames.name.footerColumn', { n: (frame.index ?? 0) + 1 });
    if (frame.element === 'logo' && frame.kind === 'name') return t('layouts.frames.name.name');
    return t(`layouts.frames.name.${frame.element}` as 'layouts.frames.name.logo');
  };

  return (
    <div className={styles['layer']} role="group" aria-label={t('layouts.frames.region')} data-testid="layout-frames" data-dragging={drag === undefined ? undefined : 'true'}>
      {outcome?.zones.map((zone, index) => (
        <div key={index} className={`${styles['zone']} ${outcome.active === index ? styles['zoneActive'] : ''}`} style={style(zone)} data-testid="layout-zone" data-active={outcome.active === index ? 'true' : undefined} aria-hidden="true" />
      ))}
      {shown.map((frame) => {
        const name = nameOf(frame);
        const locked = LOCKED.has(frame.element);
        const movable = !disabled && MOVABLE.has(frame.element);
        const resizable = !disabled && frame.element === 'logo' && frame.kind !== 'name';
        const dragged = drag !== undefined && drag.frame === frame;
        const common = {
          className: `${styles['hit']} ${movable ? styles['movable'] : ''}`,
          title: locked ? t('layouts.frames.locked') : movable ? t(frame.element === 'footerColumn' ? 'layouts.frames.draggableColumn' : 'layouts.frames.draggable') : undefined,
          'data-testid': `frame-${frame.element}${frame.index === undefined ? '' : `-${frame.index}`}`,
          onPointerDown: movable ? (event: React.PointerEvent) => begin(event, frame, 'move') : undefined,
          onClick: () => {
            if (swallowClick.current) {
              swallowClick.current = false;
              return;
            }
            props.onJump(GROUP_OF[frame.element]!);
          },
        };
        const inner = (
          <>
            {locked && (
              <svg className={styles['lock']} viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" strokeWidth="2" data-testid="frame-lock">
                <path d="M6 11h12v9H6z M8.5 11V8a3.5 3.5 0 0 1 7 0v3" />
              </svg>
            )}
            <span className={styles['label']} aria-hidden="true">
              {name}
              {locked && <span className={styles['lockedText']}>{t('layouts.frames.locked')}</span>}
            </span>
          </>
        );
        const geometry = frameToBox(frame, pageMm, { width, height });
        const small = geometry.w < MIN_TARGET_PX || geometry.h < MIN_TARGET_PX;
        return (
          <div key={keyOf(frame)} className={`${styles['frame']} ${locked ? styles['locked'] : ''} ${dragged ? styles['dragged'] : ''}`} style={style(geometry)} data-element={frame.element} data-index={frame.index}>
            {small ? (
              // Too small to be a target of its own (WCAG 2.2, 24 px): a mark for the pointer; the keyboard has the panel.
              <div {...common} aria-hidden="true">
                {inner}
              </div>
            ) : (
              <button type="button" {...common} aria-label={t('layouts.frames.jump', { name })}>
                {inner}
              </button>
            )}
            {resizable && <span className={styles['handle']} onPointerDown={(event) => begin(event, frame, 'resize')} title={t('layouts.frames.resize')} data-testid="frame-logo-resize" aria-hidden="true" />}
          </div>
        );
      })}
      {outcome !== undefined && (
        <div className={styles['ghost']} style={style(outcome.ghost)} data-testid="layout-ghost">
          {outcome.ghostLabel !== undefined && <span className={styles['ghostLabel']}>{outcome.ghostLabel}</span>}
        </div>
      )}
    </div>
  );
}
