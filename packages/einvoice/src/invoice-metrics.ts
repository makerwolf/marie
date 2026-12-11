/**
 * Every number the invoice page needs, computed from a layout (ADR-0050 slice 1). The renderer draws from this object
 * only; it has no constant of its own. The legacy page (no layout) is `MARIE_STANDARD_LAYOUT` with the two font files
 * MARIE had before layouts, and its numbers are the old constants bit for bit: the golden test of the renderer holds that.
 * Where a value is a sum or a difference, the standard case is written so that the floating-point result is the old one
 * (a shift by 0 stays exact, a scale by 1 stays exact).
 */
import { LAYOUT_FONTS } from './fonts.js';
import { MARIE_STANDARD_LAYOUT, type DocumentLayout, type HorizontalPlace, type TableColumn } from './layout.js';
import { FONT_BOLD, FONT_REGULAR } from './pdf.js';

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

export interface FontFiles {
  readonly regular: string;
  readonly bold: string;
  /** The font of the title and of headings; absent: the bold of the base font. */
  readonly heading?: string | undefined;
}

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
  readonly fontFiles: FontFiles;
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
  /** The title stands at this y at the earliest. */
  readonly titleMinY: number;
  readonly info: { readonly x: number; readonly width: number };
  readonly letterhead: {
    readonly logo: { readonly place: HorizontalPlace; readonly width: number; readonly height: number };
    readonly contact: { readonly visible: boolean; readonly x: number; readonly width: number; readonly align: 'left' | 'center' | 'right' };
    readonly nameBox: (place: HorizontalPlace) => { readonly x: number; readonly align: 'left' | 'center' | 'right' };
  };
  readonly followingLogo: boolean;
  /** x of the totals block and the deduction block, right-anchored: pass the standard x. */
  readonly anchored: (standardX: number) => number;
  readonly table: TableGeometry;
  readonly scanToPayPlace: 'left' | 'right';
  readonly footer: DocumentLayout['footer'];
  readonly bodyBottomStd: number;
}

/** How wide each column's slot is, and how much of it the text box leaves free on the right; the widths of the old page. */
const SLOT: Record<Exclude<TableColumn, 'description'>, { slot: number; gap: number; align: 'left' | 'right' }> = {
  position: { slot: 24, gap: 2, align: 'left' },
  quantity: { slot: 45, gap: 5, align: 'right' },
  unit: { slot: 30, gap: 2, align: 'left' },
  unitPrice: { slot: 64, gap: 4, align: 'right' },
  vatRate: { slot: 34, gap: 4, align: 'right' },
  // The amount column is the rest to the right margin on the old page; anywhere else it is as wide as there.
  amount: { slot: RIGHT_STD - 454, gap: 0, align: 'right' },
};
const DESCRIPTION_GAP = 6;
/** The x of the amount column on the standard page. */
const AMOUNT_X_STD = 454;

function tableGeometry(columns: readonly TableColumn[], left: number, right: number, shift: number): TableGeometry {
  const at = columns.indexOf('description');
  const before = columns.slice(0, at);
  const after = columns.slice(at + 1);
  const boxes = new Map<TableColumn, ColumnBox>();
  // Left of the description: from the left margin on.
  let x = left;
  for (const column of before) {
    const spec = SLOT[column as Exclude<TableColumn, 'description'>];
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
    const spec = SLOT[column as Exclude<TableColumn, 'description'>];
    const columnX = edge - spec.slot;
    boxes.set(column, { column, x: columnX, width: spec.slot - spec.gap, align: spec.align });
    edge = columnX;
  }
  const description: ColumnBox = { column: 'description', x: descriptionX, width: edge - descriptionX - DESCRIPTION_GAP, align: 'left' };
  boxes.set('description', description);
  const ordered = columns.map((column) => boxes.get(column)).filter((box): box is ColumnBox => box !== undefined);
  return { columns: ordered, description, amount: boxes.get('amount') as ColumnBox };
}

export function pageMetrics(layout: DocumentLayout | undefined): PageMetrics {
  const source = layout ?? MARIE_STANDARD_LAYOUT;
  const s = source.type.baseSizePt / 9;
  const left = source.page.marginMm * MM;
  const right = PAGE_WIDTH - source.page.marginMm * MM;
  const shiftRight = right - RIGHT_STD;
  const base = layout === undefined ? undefined : LAYOUT_FONTS[source.type.baseFont].files;
  const fontFiles: FontFiles =
    base === undefined
      ? { regular: FONT_REGULAR, bold: FONT_BOLD }
      : { regular: base.regular, bold: base.bold, ...(source.type.headingFont !== undefined && { heading: LAYOUT_FONTS[source.type.headingFont].files.bold }) };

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
  const info = { x: infoX, width: windowRight ? 120 * MM - left - 12 : right - infoX };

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

  return {
    s,
    fontFiles,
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
    titleMinY,
    info,
    letterhead: {
      logo: { place: source.letterhead.logo.place, width: source.letterhead.logo.widthMm * MM, height: source.letterhead.logo.heightMm * MM },
      contact: { visible: source.letterhead.contact.visible, ...contact },
      nameBox,
    },
    followingLogo: source.followingPages.logo,
    anchored: (standardX) => standardX + shiftRight,
    table: tableGeometry(source.table.columns, left, right, shiftRight),
    scanToPayPlace: source.payment.scanToPayPlace,
    footer: source.footer,
    bodyBottomStd: BODY_BOTTOM_STD,
  };
}
