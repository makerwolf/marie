/**
 * Every number the invoice page needs, computed from a layout (ADR-0050 slice 1). The renderer draws from this object
 * only; it has no constant of its own. The legacy page (no layout) is `LEGACY_PAGE_LAYOUT` with the two font files
 * MARIE had before layouts, and its numbers are the old constants bit for bit: the golden test of the renderer holds that.
 * Where a value is a sum or a difference, the standard case is written so that the floating-point result is the old one
 * (a shift by 0 stays exact, a scale by 1 stays exact).
 */
import { LAYOUT_FONTS, ownFontFace, type FontStyle, type FontStyleFiles } from './fonts.js';
import { BLOCK_SIZE_STANDARD_PT, LEGACY_PAGE_LAYOUT, SIZED_BLOCKS, isOwnFontRef, type InfoArrangement, type SizedBlock, type DocumentLayout, type LayoutFontId, type FreeFrame, type FreePoint, type FooterAlign, type HorizontalPlace, type TableColumn } from './layout.js';
import { FONT_BOLD, FONT_BOLD_ITALIC, FONT_ITALIC, FONT_REGULAR } from './pdf.js';

export const MM = 72 / 25.4;
export const PAGE_WIDTH = 595.28;
export const PAGE_HEIGHT = 841.89;
/** Where the footer starts when its content fits today's room. */
export const FOOTER_TOP_STD = 770;
const BODY_BOTTOM_STD = 742;
/** The first row of the head of a following page; fixed. */
export const CONTINUATION_TOP = 60;

/** The right margin of the standard layout: the x values of everything anchored on the right are given for it and shifted by the difference. */
const RIGHT_STD = PAGE_WIDTH - 20 * MM;

/** A4 in millimetres, for the checks that work in the units of the layout. */
export const PAGE_WIDTH_MM = 210;
export const PAGE_HEIGHT_MM = 297;

/** A rectangle in millimetres from the top-left corner of the page. */
export interface RectMm {
  readonly xMm: number;
  readonly yMm: number;
  readonly widthMm: number;
  readonly heightMm: number;
}

/**
 * The room free elements may use (ADR-0050 slice 4), in one place.
 *
 *  - Letterhead: the full page width, from the top of the page down to where the return address line begins (27 mm for form A, 45 mm for form B).
 *  - Footer: the band at the bottom of the page, 45 mm high (from 252 mm). Four columns of eight lines at base size 11 need about 8 x 10.4 pt = 29 mm
 *    when no line wraps; the rest is room for wrapped lines. The standard footer starts at 271.6 mm; the band reaches higher so that a column may grow upwards.
 */
export const FOOTER_AREA_HEIGHT_MM = 45;
export interface LayoutAreas {
  readonly letterhead: RectMm;
  readonly footer: RectMm;
  /** The information block: the full width, from the top of the page to 160 mm; the window is kept clear by `checkLayout`. */
  readonly infoBlock: RectMm;
}
export const INFO_AREA_HEIGHT_MM = 160;
export function layoutAreas(form: 'A' | 'B'): LayoutAreas {
  return {
    infoBlock: { xMm: 0, yMm: 0, widthMm: PAGE_WIDTH_MM, heightMm: INFO_AREA_HEIGHT_MM },
    letterhead: { xMm: 0, yMm: 0, widthMm: PAGE_WIDTH_MM, heightMm: form === 'A' ? 27 : 45 },
    footer: { xMm: 0, yMm: PAGE_HEIGHT_MM - FOOTER_AREA_HEIGHT_MM, widthMm: PAGE_WIDTH_MM, heightMm: FOOTER_AREA_HEIGHT_MM },
  };
}

/** The envelope window (DIN 5008: 45 mm high with the return address line): nothing free may stand in or above it. */
export const windowRectMm = (field: DocumentLayout['addressField']): RectMm => ({
  xMm: field.window === 'right' ? 120 : 20,
  yMm: field.form === 'A' ? 27 : 45,
  widthMm: field.window === 'right' ? 75 : 85,
  heightMm: 45,
});

/** The left edge in millimetres of a box of `widthMm` that is anchored at `xMm` on its side. */
export const leftEdgeMm = (point: Pick<FreePoint, 'anchor' | 'xMm'>, widthMm: number): number => (point.anchor === 'left' ? point.xMm : PAGE_WIDTH_MM - point.xMm - widthMm);

/** A free frame in points: the left edge, the top, the size and the alignment of its text. */
export interface FreeFrameBox {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly maxHeight: number;
  readonly align: 'left' | 'right';
}
export const freeFrameBox = (frame: FreeFrame): FreeFrameBox => ({
  x: frame.anchor === 'left' ? frame.xMm * MM : PAGE_WIDTH - frame.xMm * MM - frame.widthMm * MM,
  y: frame.yMm * MM,
  width: frame.widthMm * MM,
  maxHeight: frame.maxHeightMm * MM,
  align: frame.anchor,
});

/** A font file: the path of a shipped one, or the bytes of an own one. */
export type FontSource = string | Uint8Array;

export interface FontFiles {
  readonly regular: FontSource;
  readonly bold: FontSource;
  /** The faces of the formatted description of a line (ADR-0054). */
  readonly italic: FontSource;
  readonly boldItalic: FontSource;
  /** The font of the title and of headings; absent: the bold of the base font. */
  readonly heading?: FontSource | undefined;
  /** The shipped font with the widest coverage (Inter): a text run that holds a character the chosen font lacks is drawn and measured in it. Absent without a layout. */
  readonly fallback?: { readonly regular: string; readonly bold: string; readonly italic: string; readonly boldItalic: string } | undefined;
}

/** The files of the own fonts a layout names, by `own:<id>` (ADR-0050 slice 6): the bytes, as the renderer reads no storage. */
export type OwnFontFiles = Readonly<Record<string, FontStyleFiles<Uint8Array>>>;

export interface ColumnBox {
  readonly column: TableColumn;
  readonly x: number;
  /** The width of the text box (the slot less the gap on its right). */
  readonly width: number;
  readonly align: 'left' | 'right';
}

export interface TableGeometry {
  readonly columns: readonly ColumnBox[];
  readonly description: ColumnBox;
  readonly amount: ColumnBox;
}

export interface PageMetrics {
  /** Scale of the sizes and vertical distances of the flowing part: base size / 9. */
  readonly s: number;
  /** Scale of the sizes and vertical distances of a block: its own size over the standard one, or `s`. */
  readonly scale: Readonly<Record<SizedBlock, number>>;
  readonly fontFiles: FontFiles;
  /** ADR-0054: the name of a line is printed bold. */
  readonly nameBold: boolean;
  readonly accent: string;
  readonly left: number;
  readonly right: number;
  readonly width: number;
  /** Shift of everything anchored on the right edge (0 for the standard margin). */
  readonly shiftRight: number;
  readonly returnAddressLine: boolean;
  readonly foldMarks: ReadonlyArray<{ readonly y: number; readonly length: number }>;
  readonly window: { readonly x: number; readonly width: number };
  readonly returnY: number;
  readonly recipientY: number;
  /** The lower edge of the address field (the envelope window, `windowRectMm`). */
  readonly addressFieldBottom: number;
  /** The title stands at this y at the earliest. */
  readonly titleMinY: number;
  readonly info: { readonly x: number; readonly width: number; readonly arrangement: InfoArrangement; /** Present: the block sits at the bottom of its room. */ readonly verticalAlign?: 'bottom' | undefined; /** The size of the small caption in points as printed; absent: 7.5 times the scale of the block. */ readonly captionSizePt?: number | undefined; readonly free?: FreeFrameBox | undefined };
  readonly letterhead: {
    readonly logo: {
      readonly place: HorizontalPlace;
      readonly width: number;
      readonly height: number;
      /** Free position: the left edge and the top of the box in points, and the side its text and image align to. */
      readonly free?: { readonly x: number; readonly y: number; readonly align: 'left' | 'right' } | undefined;
    };
    readonly contact: { readonly visible: boolean; readonly x: number; readonly width: number; readonly align: 'left' | 'center' | 'right'; readonly free?: FreeFrameBox | undefined };
    readonly nameBox: (place: HorizontalPlace) => { readonly x: number; readonly align: 'left' | 'center' | 'right' };
  };
  readonly followingLogo: boolean;
  /** x of the totals block and the deduction block, right-anchored: pass the standard x. */
  readonly anchored: (standardX: number) => number;
  readonly table: TableGeometry;
  readonly scanToPayPlace: 'left' | 'right';
  readonly footer: DocumentLayout['footer'];
  /** Per footer column: its free frame or null. */
  readonly footerFrames: readonly (FreeFrameBox | null)[];
  /** Per footer column its chosen alignment; null: left in its place, the anchor side in a free frame. */
  readonly footerAligns: readonly (FooterAlign | null)[];
  /** The areas of free elements, in millimetres. */
  readonly areas: LayoutAreas;
  readonly bodyBottomStd: number;
}

/** How wide each column's slot is, and how much of it the text box leaves free on the right; the widths of the old page. */
const SLOT: Record<Exclude<TableColumn, 'description'>, { slot: number; gap: number; align: 'left' | 'right' }> = {
  position: { slot: 24, gap: 2, align: 'left' },
  quantity: { slot: 45, gap: 5, align: 'right' },
  unit: { slot: 30, gap: 2, align: 'left' },
  // The quantity with its unit behind it: as wide as the two old columns together, and a little more for "12,5 Monat(e)".
  quantityUnit: { slot: 82, gap: 6, align: 'right' },
  unitPrice: { slot: 64, gap: 4, align: 'right' },
  vatRate: { slot: 34, gap: 4, align: 'right' },
  // The amount column is the rest to the right margin on the old page; anywhere else it is as wide as there.
  amount: { slot: RIGHT_STD - 454, gap: 0, align: 'right' },
};
const DESCRIPTION_GAP = 6;
/** The x of the amount column on the standard page. */
const AMOUNT_X_STD = 454;

function tableGeometry(columns: readonly TableColumn[], left: number, right: number, shift: number, widen: number, typeScale: number): TableGeometry {
  const slotOf = (column: TableColumn): { slot: number; gap: number; align: 'left' | 'right' } => {
    const spec = SLOT[column as Exclude<TableColumn, 'description'>];
    // No issued document has the column `quantityUnit` with a fixed width, so it grows with the type, whichever size sets it.
    return { ...spec, slot: spec.slot * (column === 'quantityUnit' ? Math.max(1, typeScale) : widen) };
  };
  const at = columns.indexOf('description');
  const before = columns.slice(0, at);
  const after = columns.slice(at + 1);
  const boxes = new Map<TableColumn, ColumnBox>();
  // Left of the description: from the left margin on.
  let x = left;
  for (const column of before) {
    const spec = slotOf(column);
    boxes.set(column, { column, x, width: spec.slot - spec.gap, align: spec.align });
    x += spec.slot;
  }
  const descriptionX = x;
  // Right of the description: from the right margin leftwards. The amount column, when it is the last, keeps the x of the old page (shifted).
  let edge = right;
  for (const column of [...after].reverse()) {
    if (column === 'amount' && edge === right) {
      const amountX = AMOUNT_X_STD + shift;
      boxes.set(column, { column, x: amountX, width: right - amountX, align: 'right' });
      edge = amountX;
      continue;
    }
    const spec = slotOf(column);
    const columnX = edge - spec.slot;
    boxes.set(column, { column, x: columnX, width: spec.slot - spec.gap, align: spec.align });
    edge = columnX;
  }
  const description: ColumnBox = { column: 'description', x: descriptionX, width: edge - descriptionX - DESCRIPTION_GAP, align: 'left' };
  boxes.set('description', description);
  const ordered = columns.map((column) => boxes.get(column)).filter((box): box is ColumnBox => box !== undefined);
  return { columns: ordered, description, amount: boxes.get('amount') as ColumnBox };
}

/**
 * The files of a font a layout names. A shipped font is its paths; an own font is its bytes from `ownFonts`, with a missing style falling back to the regular file;
 * an own font that is not in `ownFonts` (a caller that only needs the geometry) is drawn in Inter.
 */
function filesOf(ref: string, ownFonts: OwnFontFiles | undefined): Readonly<Record<FontStyle, FontSource>> {
  if (isOwnFontRef(ref)) {
    const own = ownFonts?.[ref];
    return own === undefined ? LAYOUT_FONTS.inter.files : { regular: ownFontFace(own, 'regular'), bold: ownFontFace(own, 'bold'), italic: ownFontFace(own, 'italic'), boldItalic: ownFontFace(own, 'boldItalic') };
  }
  return LAYOUT_FONTS[ref as LayoutFontId].files;
}

export function pageMetrics(layout: DocumentLayout | undefined, ownFonts?: OwnFontFiles): PageMetrics {
  const source = layout ?? LEGACY_PAGE_LAYOUT;
  const s = source.type.baseSizePt / 9;
  const left = source.page.marginMm * MM;
  const right = PAGE_WIDTH - source.page.marginMm * MM;
  const shiftRight = right - RIGHT_STD;
  const base = layout === undefined ? undefined : filesOf(source.type.baseFont, ownFonts);
  const fontFiles: FontFiles =
    base === undefined
      ? { regular: FONT_REGULAR, bold: FONT_BOLD, italic: FONT_ITALIC, boldItalic: FONT_BOLD_ITALIC }
      : {
          regular: base.regular,
          bold: base.bold,
          italic: base.italic,
          boldItalic: base.boldItalic,
          ...(source.type.headingFont !== undefined && { heading: filesOf(source.type.headingFont, ownFonts).bold }),
          fallback: LAYOUT_FONTS.inter.files,
        };

  // Address field (DIN 5008). Form A stands 18 mm higher than form B. It does not follow the page margin: the envelope window does not move.
  const formA = source.addressField.form === 'A';
  const returnY = formA ? 27 * MM : 45 * MM;
  const recipientY = (formA ? 32 * MM : 50 * MM) + 2;
  const titleMinY = formA ? 80.5 * MM : 98.5 * MM;
  const foldMarks = (formA ? [87 * MM, 148.5 * MM, 192 * MM] : [105 * MM, 148.5 * MM, 210 * MM]).map((y) => ({ y, length: y === 148.5 * MM ? 8 * MM : 5 * MM }));
  // The window on the right: x = 120 mm, 75 mm wide. An assumption, not checked against a standard (ADR-0050 slice 1).
  const windowRight = source.addressField.window === 'right';
  const window = windowRight ? { x: 120 * MM, width: 75 * MM } : { x: 20 * MM, width: 85 * MM };
  const infoX = windowRight ? left : 125 * MM;
  const info = {
    x: infoX,
    width: windowRight ? 120 * MM - left - 12 : right - infoX,
    arrangement: source.infoBlock?.arrangement ?? ('above' as const),
    ...(source.infoBlock?.verticalAlign === 'bottom' && { verticalAlign: 'bottom' as const }),
    ...(source.infoBlock?.captionSizePt !== undefined && { captionSizePt: source.infoBlock.captionSizePt }),
    ...(source.infoBlock?.free !== undefined && { free: freeFrameBox(source.infoBlock.free) }),
  };

  // Letterhead. The contact block is 354 pt from the left on the standard page, as wide as the rest up to the right margin.
  const contactWidth = RIGHT_STD - 354;
  const place = source.letterhead.contact.place;
  const contact =
    place === 'right'
      ? { x: 354 + shiftRight, width: right - (354 + shiftRight), align: 'right' as const }
      : place === 'left'
        ? { x: left, width: contactWidth, align: 'left' as const }
        : { x: (PAGE_WIDTH - contactWidth) / 2, width: contactWidth, align: 'center' as const };
  const nameWidth = 250;
  const nameBox = (at: HorizontalPlace): { x: number; align: 'left' | 'center' | 'right' } =>
    at === 'left' ? { x: left, align: 'left' } : at === 'center' ? { x: (PAGE_WIDTH - nameWidth) / 2, align: 'center' } : { x: right - nameWidth, align: 'right' };

  const scale = Object.fromEntries(SIZED_BLOCKS.map((block) => {
    const size = source.type.sizes?.[block];
    return [block, size === undefined ? s : size / BLOCK_SIZE_STANDARD_PT[block]];
  })) as Record<SizedBlock, number>;

  return {
    s,
    scale,
    fontFiles,
    nameBold: source.type.nameBold === true,
    accent: source.type.accentColor,
    left,
    right,
    width: right - left,
    shiftRight,
    returnAddressLine: source.addressField.returnAddressLine,
    foldMarks: source.addressField.foldMarks ? foldMarks : [],
    window,
    returnY,
    recipientY,
    addressFieldBottom: (windowRectMm(source.addressField).yMm + windowRectMm(source.addressField).heightMm) * MM,
    titleMinY,
    info,
    letterhead: {
      logo: {
        place: source.letterhead.logo.place,
        width: source.letterhead.logo.widthMm * MM,
        height: source.letterhead.logo.heightMm * MM,
        ...(source.letterhead.logo.free !== undefined && {
          free: {
            x: source.letterhead.logo.free.anchor === 'left' ? source.letterhead.logo.free.xMm * MM : PAGE_WIDTH - source.letterhead.logo.free.xMm * MM - source.letterhead.logo.widthMm * MM,
            y: source.letterhead.logo.free.yMm * MM,
            align: source.letterhead.logo.free.anchor,
          },
        }),
      },
      contact: { visible: source.letterhead.contact.visible, ...contact, ...(source.letterhead.contact.free !== undefined && { free: freeFrameBox(source.letterhead.contact.free) }) },
      nameBox,
    },
    followingLogo: source.followingPages.logo,
    anchored: (standardX) => standardX + shiftRight,
    table: tableGeometry(
      source.table.columns,
      left,
      right,
      shiftRight,
      // A table with a type size of its own gets wider columns for larger type; one that follows the base size keeps the widths it always had (issued documents).
      source.type.sizes?.table === undefined ? 1 : Math.max(1, scale.table),
      scale.table,
    ),
    scanToPayPlace: source.payment.scanToPayPlace,
    footer: source.footer,
    footerFrames: source.footer.columns.map((_, index) => {
      const frame = source.footer.columnFrames?.[index];
      return frame === undefined || frame === null ? null : freeFrameBox(frame);
    }),
    footerAligns: source.footer.columns.map((_, index) => source.footer.columnAlign?.[index] ?? null),
    areas: layoutAreas(source.addressField.form),
    bodyBottomStd: BODY_BOTTOM_STD,
  };
}
