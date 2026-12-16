import { useEffect, useRef, useState } from 'react';
import { useI18n } from '../../i18n';
import { FREE_STEP_BIG_MM, FREE_STEP_MM, CORNERS, clampResize, columnTargetIndex, frameToBox, freeLeftMm, moveFree, nearestPlace, placeLeftMm, pointOfRect, pxToMm, rectOfFree, reordered, mmToPx, resizeRect, type Box, type Corner } from './frameGeometry';
import { areaOf, freeBoxOf, startBox, targetOf, withFree } from './freePosition';
import { extrasOf, withColumns, type Layout, type LayoutOptions, type PageFrame, type Place, type Side, type Working } from './model';
import { frameRefOf, frameSelected, isFrameElement, type FrameRef, type Selection } from './sections';
import styles from './LayoutFrames.module.css';

const LOCKED = new Set(['returnAddress', 'addressField']);
const MOVABLE = new Set(['logo', 'contact', 'paymentCode', 'footerColumn', 'infoBlock']);
/** Elements without places to choose from: a drag (or a handle) takes them to a free position at once, without the Alt key. */
const FREE_AT_ONCE = new Set(['infoBlock']);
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
  /** No dragging (a layout that cannot be changed): the frames can still be chosen. */
  readonly disabled: boolean;
  /** `live` is true for the steps of a resize that is still going on (the preview follows at once), false for a finished change or a cancel. */
  readonly onChange: (next: Working, live: boolean) => void;
  /** A frame was chosen (a click, or the start of a drag): its section opens in the panel. `focus` is true for a click, which also moves the focus to the heading. */
  readonly onSelect: (frame: FrameRef, focus: boolean) => void;
  /** What is selected now: its frames stay highlighted. */
  readonly selection?: Selection | undefined;
}

interface Drag {
  readonly frame: PageFrame;
  readonly mode: 'move' | 'resize';
  /** The corner that is dragged (a resize): the opposite corner stays where it is. */
  readonly corner: Corner;
  readonly startX: number;
  readonly startY: number;
  readonly dx: number;
  readonly dy: number;
  readonly shift: boolean;
  /** Alt was held when the drag began: a placed element goes to a free position where it is dropped. */
  readonly alt: boolean;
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

const keyOf = (frame: PageFrame): string => `${frame.element}-${frame.index ?? frame.id ?? (frame.element === 'text' ? frame.yMm : '')}-${frame.page}`;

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

  const target = targetOf(frame);
  const free = target === undefined ? undefined : freeBoxOf(layout, target);
  if (drag.mode === 'resize' && frame.element === 'logo') {
    const { ranges } = props.options;
    const heightMax = layout.addressField.form === 'A' ? Math.min(ranges.logoHeightMm.max, ranges.logoHeightFormAMaxMm) : ranges.logoHeightMm.max;
    const heightRange = { min: ranges.logoHeightMm.min, max: heightMax };
    const logo = layout.letterhead.logo;
    const dyMm = pxToMm(drag.dy, pageMm.height, px.height);
    const { corner } = drag;
    // A placed logo stays placed when its dragged corner can follow the pointer without moving the place: it grows away from the place's edge (to both sides in the middle).
    const natural = logo.free === undefined && ((logo.place === 'left' && corner === 'se') || (logo.place === 'right' && corner === 'sw') || (logo.place === 'center' && (corner === 'se' || corner === 'sw')));
    if (natural) {
      const size = clampResize({ width: logo.widthMm, height: logo.heightMm, dxMm: (corner === 'se' ? dxMm : -dxMm) * (logo.place === 'center' ? 2 : 1), dyMm, keepAspect: !drag.shift, widthRange: ranges.logoWidthMm, heightRange });
      const same = size.width === logo.widthMm && size.height === logo.heightMm;
      const w = mmToPx(size.width, pageMm.width, px.width);
      const x = logo.place === 'left' ? box.x : logo.place === 'right' ? box.x + box.w - w : box.x + (box.w - w) / 2;
      return { ghost: { ...box, x, w, h: mmToPx(size.height, pageMm.height, px.height) }, ghostLabel: `${size.width} × ${size.height} mm`, zones: [], active: undefined, next: same ? undefined : edit({ letterhead: { ...layout.letterhead, logo: { ...logo, widthMm: size.width, heightMm: size.height } } }) };
    }
    // Any other corner takes the logo to a free position (its own, or where it is drawn now) and resizes it there.
    const logoTarget = { element: 'logo' } as const;
    const startAt = free ?? startBox(layout, props.options, [{ ...frame, page: 1 }], logoTarget, pageMm.width);
    const rect = resizeRect({ rect: rectOfFree(startAt.point, logo.widthMm, logo.heightMm, pageMm.width), corner, dxMm, dyMm, area: areaOf(props.options, layout, logoTarget), widthRange: ranges.logoWidthMm, heightRange, keepAspect: !drag.shift });
    const point = pointOfRect(rect, startAt.point.anchor, pageMm.width);
    const same = free !== undefined && rect.widthMm === logo.widthMm && rect.heightMm === logo.heightMm && point.xMm === free.point.xMm && point.yMm === free.point.yMm;
    const ghostBox = { x: mmToPx(freeLeftMm(point, rect.widthMm, pageMm.width), pageMm.width, px.width), y: mmToPx(point.yMm, pageMm.height, px.height), w: mmToPx(rect.widthMm, pageMm.width, px.width), h: mmToPx(rect.heightMm, pageMm.height, px.height) };
    return { ghost: ghostBox, ghostLabel: `${rect.widthMm} × ${rect.heightMm} mm`, zones: [], active: undefined, next: same ? undefined : edit({ letterhead: { ...layout.letterhead, logo: { ...logo, widthMm: rect.widthMm, heightMm: rect.heightMm, free: point } } }) };
  }

  if (target !== undefined && (free !== undefined || FREE_AT_ONCE.has(frame.element) || (drag.alt && drag.mode === 'move'))) {
    // A free element: it moves (or, at its corner, is resized) anywhere inside its area; the outline is clamped to the area.
    const area = areaOf(props.options, layout, target);
    const startAt = free ?? startBox(layout, props.options, [{ ...frame, page: 1 }], target, pageMm.width);
    const dyMm = pxToMm(drag.dy, pageMm.height, px.height);
    const outline = (point: { anchor: 'left' | 'right'; xMm: number; yMm: number }, widthMm: number, heightMm: number): Box => ({
      x: mmToPx(freeLeftMm(point, widthMm, pageMm.width), pageMm.width, px.width),
      y: mmToPx(point.yMm, pageMm.height, px.height),
      w: mmToPx(widthMm, pageMm.width, px.width),
      h: mmToPx(heightMm, pageMm.height, px.height),
    });
    const zones = [frameToBox({ xMm: area.xMm, yMm: area.yMm, widthMm: area.widthMm, heightMm: area.heightMm }, pageMm, px)];
    if (drag.mode === 'resize') {
      const { ranges } = props.options;
      const rect = resizeRect({ rect: rectOfFree(startAt.point, startAt.widthMm, startAt.heightMm, pageMm.width), corner: drag.corner, dxMm, dyMm, area, widthRange: ranges.frameWidthMm, heightRange: ranges.frameMaxHeightMm });
      const point = pointOfRect(rect, startAt.point.anchor, pageMm.width);
      const same = free !== undefined && rect.widthMm === startAt.widthMm && rect.heightMm === startAt.heightMm && point.xMm === startAt.point.xMm && point.yMm === startAt.point.yMm;
      return { ghost: outline(point, rect.widthMm, rect.heightMm), ghostLabel: `${rect.widthMm} × ${rect.heightMm} mm`, zones, active: undefined, next: same ? undefined : edit(withFree(layout, target, { point, widthMm: rect.widthMm, heightMm: rect.heightMm })) };
    }
    const point = moveFree({ point: startAt.point, widthMm: startAt.widthMm, heightMm: startAt.heightMm, dxMm, dyMm, area, pageWidthMm: pageMm.width });
    const same = free !== undefined && point.xMm === free.point.xMm && point.yMm === free.point.yMm;
    return { ghost: outline(point, startAt.widthMm, startAt.heightMm), ghostLabel: `${point.anchor === 'left' ? '←' : '→'} ${point.xMm} · ↓ ${point.yMm} mm`, zones, active: undefined, next: same ? undefined : edit(withFree(layout, target, { ...startAt, point })) };
  }

  if (frame.element === 'footerColumn') {
    const columns = props.frames.filter((entry) => entry.element === 'footerColumn' && entry.page === props.page).sort((a, b) => (a.index ?? 0) - (b.index ?? 0));
    const from = columns.findIndex((entry) => entry.index === frame.index);
    if (from < 0) return none;
    const centres = columns.map((entry) => entry.xMm + entry.widthMm / 2);
    const targetColumn = columnTargetIndex(centres, from, centres[from]! + dxMm);
    const fromIndex = columns[from]!.index ?? from;
    const toIndex = columns[targetColumn]?.index ?? targetColumn;
    const moved = reordered(layout.footer.columns, fromIndex, toIndex);
    const order = reordered(
      layout.footer.columns.map((_, at) => at),
      fromIndex,
      toIndex,
    );
    return {
      ...none,
      ghost: { ...box, x: box.x + drag.dx, y: box.y },
      zones: columns.map((entry) => frameToBox(entry, pageMm, px)),
      active: targetColumn,
      next: moved === layout.footer.columns ? undefined : edit({ footer: withColumns(layout.footer, moved, order) }),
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
 * on the screen now. A frame shows its name when hovered or focused, a click selects it and opens its section in the panel, and what can be moved is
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
      // Unmounted in the middle of a resize (the preview went away): end the live state the editor was told about.
      const running = dragRef.current;
      cleanup.current?.();
      if (running !== undefined && running.mode === 'resize' && liveAt.current > 0) latest.current.onChange(running.start, false);
      clearTimeout(liveTimer.current);
    },
    [],
  );

  const begin = (event: React.PointerEvent, frame: PageFrame, mode: 'move' | 'resize', corner: Corner = 'se'): void => {
    if (disabled || event.button !== 0 || dragRef.current !== undefined) return;
    if (mode === 'resize') event.stopPropagation();
    // Starting a drag selects the element too.
    latest.current.onSelect(frameRefOf(frame), false);
    const start = latest.current.working;
    const first: Drag = { frame, mode, corner, startX: event.clientX, startY: event.clientY, dx: 0, dy: 0, shift: event.shiftKey, alt: event.altKey, start };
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
      // A live step may have gone out for a movement below the click slop; the end must still reach the editor, or its preview stays "live".
      const wasMoved = swallowClick.current || (current?.mode === 'resize' && liveAt.current > 0);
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

  /** A key's step for a free element: the same move as a drag of that many millimetres, clamped to the area. */
  const nudge = (frame: PageFrame, dxMm: number, dyMm: number): void => {
    const current = latest.current;
    const target = targetOf(frame);
    const box = target === undefined ? undefined : freeBoxOf(current.working.layout, target);
    if (target === undefined || box === undefined) return;
    const area = areaOf(current.options, current.working.layout, target);
    const point = moveFree({ point: box.point, widthMm: box.widthMm, heightMm: box.heightMm, dxMm, dyMm, area, pageWidthMm: current.pageMm.width });
    if (point.xMm === box.point.xMm && point.yMm === box.point.yMm) return;
    current.onChange({ ...current.working, layout: withFree(current.working.layout, target, { ...box, point }) }, false);
  };

  const shown = frames.filter((frame) => frame.page === page && isFrameElement(frame.element));
  const outcome = drag === undefined ? undefined : outcomeOf(drag, props, drag.start);
  const style = (box: Box): React.CSSProperties => ({ left: box.x, top: box.y, width: box.w, height: box.h });
  const nameOf = (frame: PageFrame): string => {
    if (frame.element === 'footerColumn') return t('layouts.frames.name.footerColumn', { n: (frame.index ?? 0) + 1 });
    if (frame.element === 'logo' && frame.kind === 'name') return t('layouts.frames.name.name');
    if (frame.element === 'extra') return t('layouts.frames.name.extra', { n: extrasOf(working.layout).findIndex((extra) => extra.id === frame.id) + 1 });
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
        const target = targetOf(frame);
        const freeBox = target === undefined ? undefined : freeBoxOf(working.layout, target);
        const isFreeNow = freeBox !== undefined;
        // An element at the end of the body is not dragged: it flows with the document. Every other extra is a free frame.
        const movable = !disabled && (MOVABLE.has(frame.element) || (frame.element === 'extra' && isFreeNow));
        const resizable = !disabled && frame.element === 'logo' && frame.kind !== 'name';
        const freeResizable = !disabled && (isFreeNow || FREE_AT_ONCE.has(frame.element)) && frame.element !== 'logo';
        const dragged = drag !== undefined && drag.frame === frame;
        const common = {
          className: `${styles['hit']} ${movable ? styles['movable'] : ''}`,
          title: locked ? t('layouts.frames.locked') : movable ? (isFreeNow ? t('layouts.frames.draggableFree') : FREE_AT_ONCE.has(frame.element) ? t('layouts.frames.draggableToFree') : t(frame.element === 'footerColumn' ? 'layouts.frames.draggableColumn' : 'layouts.frames.draggable')) : undefined,
          'data-testid': `frame-${frame.element}${frame.index === undefined ? '' : `-${frame.index}`}${frame.id === undefined ? '' : `-${frame.id}`}`,
          onPointerDown: movable ? (event: React.PointerEvent) => begin(event, frame, 'move') : undefined,
          onClick: () => {
            if (swallowClick.current) {
              swallowClick.current = false;
              return;
            }
            props.onSelect(frameRefOf(frame), true);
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
              {frame.overflow === true && <span className={styles['lockedText']}>{t(frame.element === 'infoBlock' ? 'layouts.frames.grows' : 'layouts.frames.overflow')}</span>}
            </span>
            {frame.overflow === true && (
              <span className={styles['overflowMark']} aria-hidden="true" data-testid="frame-overflow">
                {t(frame.element === 'infoBlock' ? 'layouts.frames.growsShort' : 'layouts.frames.overflowShort')}
              </span>
            )}
          </>
        );
        const geometry = frameToBox(frame, pageMm, { width, height });
        const small = geometry.w < MIN_TARGET_PX || geometry.h < MIN_TARGET_PX;
        return (
          <div key={keyOf(frame)} className={`${styles['frame']} ${locked ? styles['locked'] : ''} ${dragged ? styles['dragged'] : ''} ${frame.overflow === true ? styles['overflow'] : ''}`} style={style(geometry)} data-element={frame.element} data-index={frame.index} data-id={frame.id} data-small={small ? 'true' : undefined} data-free={isFreeNow ? 'true' : undefined} data-overflow={frame.overflow === true ? 'true' : undefined} data-selected={frameSelected(props.selection, frameRefOf(frame)) ? 'true' : undefined}>
            {small && !(isFreeNow && !disabled) ? (
              // Too small to be a target of its own (WCAG 2.2, 24 px): a mark for the pointer; the keyboard has the panel.
              <div {...common} aria-hidden="true">
                {inner}
              </div>
            ) : (
              <button
                type="button"
                {...common}
                {...(small && { style: { minWidth: MIN_TARGET_PX, minHeight: MIN_TARGET_PX } })}
                aria-current={frameSelected(props.selection, frameRefOf(frame)) ? 'true' : undefined}
                aria-label={frame.overflow === true ? `${t('layouts.frames.jump', { name })} (${t(frame.element === 'infoBlock' ? 'layouts.frames.growsShort' : 'layouts.frames.overflowShort')})` : t('layouts.frames.jump', { name })}
                onKeyDown={
                  isFreeNow && !disabled
                    ? (event) => {
                        const step = event.shiftKey ? FREE_STEP_BIG_MM : FREE_STEP_MM;
                        const move = event.key === 'ArrowLeft' ? [-step, 0] : event.key === 'ArrowRight' ? [step, 0] : event.key === 'ArrowUp' ? [0, -step] : event.key === 'ArrowDown' ? [0, step] : undefined;
                        if (move === undefined || event.altKey || event.ctrlKey || event.metaKey) return;
                        event.preventDefault();
                        nudge(frame, move[0]!, move[1]!);
                      }
                    : undefined
                }
              >
                {inner}
              </button>
            )}
            {(resizable || freeResizable) &&
              CORNERS.map((corner) => (
                <span key={corner} className={`${styles['handle']} ${styles[corner]}`} onPointerDown={(event) => begin(event, frame, 'resize', corner)} title={t(resizable ? 'layouts.frames.resize' : 'layouts.frames.resizeFree')} data-testid={`${resizable ? 'frame-logo-resize' : 'frame-free-resize'}-${corner}`} aria-hidden="true" />
              ))}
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
