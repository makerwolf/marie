/** Free positions of the logo, the contact block and the footer columns (ADR-0050 slice 4): reading, switching and writing them in a layout. Pure. */
import { freeFromRect, type FreePoint, type RectMm } from './frameGeometry';
import { columnFrameOf, extraFrameOf, extrasOf, withColumnFrames, withExtras, withInfoBlock, type Area, type Layout, type LayoutOptions, type PageFrame } from './model';

export type FreeElement = 'logo' | 'contact' | 'footerColumn' | 'extra' | 'infoBlock';

export interface Target {
  readonly element: FreeElement;
  /** The column of a footer column. */
  readonly index?: number;
  /** The id of an `extra`. */
  readonly id?: string;
}

/** Where a free element stands and how big it is. For the logo the size is the layout's own width and height. */
export interface Box {
  readonly point: FreePoint;
  readonly widthMm: number;
  readonly heightMm: number;
}

export const isFreeElement = (element: string): element is FreeElement => element === 'logo' || element === 'contact' || element === 'footerColumn' || element === 'extra' || element === 'infoBlock';

export const targetOf = (frame: { element: string; index?: number | undefined; id?: string | undefined }): Target | undefined => {
  if (!isFreeElement(frame.element)) return undefined;
  if (frame.element === 'extra') return frame.id === undefined ? undefined : { element: 'extra', id: frame.id };
  return frame.index === undefined ? { element: frame.element } : { element: frame.element, index: frame.index };
};

/** The area a free element may use: the letterhead for the logo and the contact block, the footer for a column, the upper part of the page for the information block. */
export function areaOf(options: LayoutOptions, layout: Layout, target: Target): Area {
  const areas = options.areas[layout.addressField.form];
  if (target.element === 'infoBlock') return areas.infoBlock;
  const footer = target.element === 'footerColumn' || (target.element === 'extra' && extrasOf(layout).find((extra) => extra.id === target.id)?.area === 'footer');
  return footer ? areas.footer : areas.letterhead;
}

/** The box of an element that is free now, or undefined when it has its place. */
export function freeBoxOf(layout: Layout, target: Target): Box | undefined {
  switch (target.element) {
    case 'logo': {
      const { free, widthMm, heightMm } = layout.letterhead.logo;
      return free === undefined ? undefined : { point: free, widthMm, heightMm };
    }
    case 'contact': {
      const free = layout.letterhead.contact.free;
      return free === undefined ? undefined : { point: { anchor: free.anchor, xMm: free.xMm, yMm: free.yMm }, widthMm: free.widthMm, heightMm: free.maxHeightMm };
    }
    case 'infoBlock': {
      const free = layout.infoBlock?.free;
      return free === undefined ? undefined : { point: { anchor: free.anchor, xMm: free.xMm, yMm: free.yMm }, widthMm: free.widthMm, heightMm: free.maxHeightMm };
    }
    case 'extra': {
      const extra = extrasOf(layout).find((entry) => entry.id === target.id);
      const frame = extra === undefined ? undefined : extraFrameOf(extra);
      return frame === undefined ? undefined : { point: { anchor: frame.anchor, xMm: frame.xMm, yMm: frame.yMm }, widthMm: frame.widthMm, heightMm: frame.maxHeightMm };
    }
    default: {
      const free = columnFrameOf(layout.footer, target.index ?? 0);
      return free === null ? undefined : { point: { anchor: free.anchor, xMm: free.xMm, yMm: free.yMm }, widthMm: free.widthMm, heightMm: free.maxHeightMm };
    }
  }
}

export const isFree = (layout: Layout, target: Target): boolean => freeBoxOf(layout, target) !== undefined;

const within = (value: number, range: { min: number; max: number }): number => Math.min(Math.max(value, range.min), range.max);

/**
 * The box an element has now, as a free position would keep it: its own when it is free, else from where the renderer drew it
 * (`frames`, page 1; the anchor is the page side it is nearer to), else from its place. Sizes and distances are put into the ranges.
 */
export function startBox(layout: Layout, options: LayoutOptions, frames: readonly PageFrame[], target: Target, pageWidthMm: number): Box {
  const own = freeBoxOf(layout, target);
  if (own !== undefined) return own;
  const { ranges } = options;
  const frame = frames.find((entry) => entry.page === 1 && entry.element === target.element && (target.index === undefined || entry.index === target.index) && (target.id === undefined || entry.id === target.id));
  const logo = layout.letterhead.logo;
  const area = areaOf(options, layout, target);
  const fit = (rect: RectMm): Box => {
    const point = freeFromRect(rect, pageWidthMm);
    return {
      point: { anchor: point.anchor, xMm: within(point.xMm, ranges.freeXMm), yMm: within(point.yMm, ranges.freeYMm) },
      widthMm: target.element === 'logo' ? logo.widthMm : within(rect.widthMm, ranges.frameWidthMm),
      heightMm: target.element === 'logo' ? logo.heightMm : within(rect.heightMm, ranges.frameMaxHeightMm),
    };
  };
  // The information block goes on in a second column when its frame is too low, so the frame starts a little higher than what was drawn.
  if (frame !== undefined) return fit(target.element === 'infoBlock' ? { xMm: frame.xMm, yMm: frame.yMm, widthMm: frame.widthMm, heightMm: Math.ceil(frame.heightMm * 2 + 1) / 2 } : frame);
  if (target.element === 'infoBlock') {
    const windowRight = layout.addressField.window === 'right';
    return fit({ xMm: windowRight ? layout.page.marginMm : 125, yMm: layout.addressField.form === 'A' ? 33 : 51, widthMm: 65, heightMm: 45 });
  }
  // No page drawn yet: from the place and the margin.
  const margin = layout.page.marginMm;
  const widthMm = target.element === 'logo' ? logo.widthMm : within(60, ranges.frameWidthMm);
  const heightMm = target.element === 'logo' ? logo.heightMm : within(20, ranges.frameMaxHeightMm);
  const place = target.element === 'logo' ? logo.place : target.element === 'contact' ? layout.letterhead.contact.place : 'left';
  const left = place === 'right' ? pageWidthMm - margin - widthMm : place === 'center' ? (pageWidthMm - widthMm) / 2 : margin;
  return fit({ xMm: left, yMm: area.yMm + 5, widthMm, heightMm });
}

/** The layout with the element placed freely in `box`. */
export function withFree(layout: Layout, target: Target, box: Box): Layout {
  const { point } = box;
  switch (target.element) {
    case 'logo':
      return { ...layout, letterhead: { ...layout.letterhead, logo: { ...layout.letterhead.logo, free: point } } };
    case 'contact':
      return { ...layout, letterhead: { ...layout.letterhead, contact: { ...layout.letterhead.contact, free: { ...point, widthMm: box.widthMm, maxHeightMm: box.heightMm } } } };
    case 'infoBlock':
      return withInfoBlock(layout, { free: { ...point, widthMm: box.widthMm, maxHeightMm: box.heightMm } });
    case 'extra':
      return withExtras(layout, extrasOf(layout).map((extra) => (extra.id === target.id && extra.area !== 'bodyEnd' ? { ...extra, ...point, widthMm: box.widthMm, maxHeightMm: box.heightMm } : extra)));
    default: {
      const index = target.index ?? 0;
      const frames = layout.footer.columns.map((_, at) => (at === index ? { ...point, widthMm: box.widthMm, maxHeightMm: box.heightMm } : columnFrameOf(layout.footer, at)));
      return { ...layout, footer: withColumnFrames(layout.footer, frames) };
    }
  }
}

/** The layout with the element back at its place (its `free` removed; `place` was kept all along). */
export function withoutFree(layout: Layout, target: Target): Layout {
  switch (target.element) {
    case 'logo': {
      const { free: _free, ...logo } = layout.letterhead.logo;
      return { ...layout, letterhead: { ...layout.letterhead, logo } };
    }
    case 'contact': {
      const { free: _free, ...contact } = layout.letterhead.contact;
      return { ...layout, letterhead: { ...layout.letterhead, contact } };
    }
    case 'infoBlock':
      return withInfoBlock(layout, { free: undefined });
    case 'extra':
      // An extra has no place to return to: its frame stays.
      return layout;
    default: {
      const index = target.index ?? 0;
      const frames = layout.footer.columns.map((_, at) => (at === index ? null : columnFrameOf(layout.footer, at)));
      return { ...layout, footer: withColumnFrames(layout.footer, frames) };
    }
  }
}
