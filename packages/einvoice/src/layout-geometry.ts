/**
 * Where the elements of the letterhead and the footer stand, computed from the layout alone (ADR-0050 slice 4): free elements by their
 * box or frame, placed elements at the place the metrics give them. No content is drawn or measured, so a placed contact block and a
 * placed footer column have a nominal height (see below); the renderer's frame report has the real one.
 */
import { FOOTER_TOP_STD, MM, PAGE_WIDTH_MM, layoutAreas, leftEdgeMm, pageMetrics, type RectMm } from './invoice-metrics.js';
import { FOOTER_FIELDS, type DocumentLayout, type RequiredSellerStatement } from './layout.js';

export interface GeometryElement {
  /** `logo`, `contact`, `footerColumn.<index>`, `extra.<id>`, `infoBlock` (only when it is free). */
  readonly id: string;
  /** The path of the element in the layout, where a problem about it points. */
  readonly path: string;
  readonly area: 'letterhead' | 'footer' | 'infoBlock';
  readonly free: boolean;
  readonly rect: RectMm;
  /** The required statements of the business this element is the only one to print. */
  readonly carries: readonly RequiredSellerStatement[];
  /** The element prints what the law asks for on every document (the number, the dates): nothing may cover it. */
  readonly required?: boolean;
}

/** A placed contact block has six lines at most (three of address, phone, e-mail, web) of 8 pt with 1.5 pt between: about 24 mm. */
export const CONTACT_NOMINAL_HEIGHT_MM = 24;
/** The height of one line of a name that stands in place of a logo (13 pt). */
const NAME_HEIGHT_MM = 6;

export interface GeometryContext {
  readonly requiredSellerStatements: readonly RequiredSellerStatement[];
  readonly hasLogo: boolean;
}

/** The statements that only one element prints: the name (logo box without a logo) and the address (contact block) when nothing else prints them, and the register number (footer only). */
export function layoutElements(layout: DocumentLayout, context: GeometryContext): GeometryElement[] {
  const m = pageMetrics(layout);
  const required = new Set<RequiredSellerStatement>(context.requiredSellerStatements);
  const footerFields = new Set<string>();
  for (const column of layout.footer.columns) for (const item of column) if ('field' in item) footerFields.add(item.field);
  const returnLine = layout.addressField.returnAddressLine;
  const nameElsewhere = footerFields.has('name') || returnLine;
  const addressElsewhere = footerFields.has('address') || returnLine;
  const elements: GeometryElement[] = [];

  const { logo, contact } = layout.letterhead;
  const logoCarries: RequiredSellerStatement[] = !context.hasLogo && required.has('name') && !nameElsewhere ? ['name'] : [];
  const nameHeight = NAME_HEIGHT_MM * Math.max(1, m.scale.businessName);
  const logoHeight = context.hasLogo ? logo.heightMm : nameHeight;
  if (logo.free !== undefined) {
    elements.push({ id: 'logo', path: 'letterhead.logo.free', area: 'letterhead', free: true, rect: { xMm: leftEdgeMm(logo.free, logo.widthMm), yMm: logo.free.yMm, widthMm: logo.widthMm, heightMm: logoHeight }, carries: logoCarries });
  } else if (context.hasLogo) {
    const x = logo.place === 'left' ? m.left / MM : logo.place === 'center' ? (PAGE_WIDTH_MM - logo.widthMm) / 2 : m.right / MM - logo.widthMm;
    elements.push({ id: 'logo', path: 'letterhead.logo', area: 'letterhead', free: false, rect: { xMm: x, yMm: 36 / MM, widthMm: logo.widthMm, heightMm: logo.heightMm }, carries: [] });
  } else {
    const at = m.letterhead.nameBox(logo.place);
    elements.push({ id: 'logo', path: 'letterhead.logo', area: 'letterhead', free: false, rect: { xMm: at.x / MM, yMm: 36 / MM, widthMm: 250 / MM, heightMm: nameHeight }, carries: logoCarries });
  }
  if (contact.visible) {
    const carries: RequiredSellerStatement[] = required.has('address') && !addressElsewhere ? ['address'] : [];
    if (contact.free !== undefined) {
      elements.push({ id: 'contact', path: 'letterhead.contact.free', area: 'letterhead', free: true, rect: { xMm: leftEdgeMm(contact.free, contact.free.widthMm), yMm: contact.free.yMm, widthMm: contact.free.widthMm, heightMm: contact.free.maxHeightMm }, carries });
    } else {
      elements.push({ id: 'contact', path: 'letterhead.contact', area: 'letterhead', free: false, rect: { xMm: m.letterhead.contact.x / MM, yMm: 36 / MM, widthMm: m.letterhead.contact.width / MM, heightMm: CONTACT_NOMINAL_HEIGHT_MM * Math.max(1, m.scale.contact) }, carries });
    }
  }

  const info = layout.infoBlock?.free;
  if (info !== undefined) {
    elements.push({ id: 'infoBlock', path: 'infoBlock.free', area: 'infoBlock', free: true, rect: { xMm: leftEdgeMm(info, info.widthMm), yMm: info.yMm, widthMm: info.widthMm, heightMm: info.maxHeightMm }, carries: [], required: true });
  }

  // Footer columns. A placed column keeps the x of its slot among all columns and stands at the top of the standard footer; its height is its
  // number of items at 7 pt with 1.5 pt between (the business may lack a field, so this is the most it needs, wrapping aside).
  const count = layout.footer.columns.length;
  const slotWidth = (m.width - 6 * (count - 1)) / count;
  const s = m.scale.footer;
  layout.footer.columns.forEach((column, index) => {
    const frame = layout.footer.columnFrames?.[index] ?? null;
    const carries: RequiredSellerStatement[] = [];
    for (const item of column) {
      if (!('field' in item) || !(FOOTER_FIELDS as readonly string[]).includes(item.field)) continue;
      const field = item.field;
      if (field === 'companyRegister' && required.has('companyRegister')) carries.push('companyRegister');
      // The name and the address: a footer column is the carrier only when nothing else prints them (no business name in place of a logo, no return address line, no contact block).
      if (field === 'name' && required.has('name') && context.hasLogo && !returnLine) carries.push('name');
      if (field === 'address' && required.has('address') && !contact.visible && !returnLine) carries.push('address');
    }
    if (frame !== null) {
      elements.push({ id: `footerColumn.${index}`, path: `footer.columnFrames.${index}`, area: 'footer', free: true, rect: { xMm: leftEdgeMm(frame, frame.widthMm), yMm: frame.yMm, widthMm: frame.widthMm, heightMm: frame.maxHeightMm }, carries });
    } else {
      const heightPt = Math.max(1, column.length) * (7 * s + 1.5 * s) * 1.2;
      elements.push({ id: `footerColumn.${index}`, path: `footer.columns.${index}`, area: 'footer', free: false, rect: { xMm: (m.left + index * (slotWidth + 6)) / MM, yMm: FOOTER_TOP_STD / MM, widthMm: slotWidth / MM, heightMm: heightPt / MM }, carries });
    }
  });
  // Free text fields and images in the letterhead or the footer (ADR-0050 slice 6): always a free frame; they carry no statement the country asks for.
  (layout.extras ?? []).forEach((extra, index) => {
    if (extra.area === 'bodyEnd') return;
    elements.push({ id: `extra.${extra.id}`, path: `extras.${index}`, area: extra.area, free: true, rect: { xMm: leftEdgeMm(extra, extra.widthMm), yMm: extra.yMm, widthMm: extra.widthMm, heightMm: extra.maxHeightMm }, carries: [] });
  });
  return elements;
}

export const areasOf = layoutAreas;

/** Whether `inner` lies completely inside `outer` (a tolerance of 0.01 mm). */
export function isInside(inner: RectMm, outer: RectMm): boolean {
  const e = 0.01;
  return inner.xMm >= outer.xMm - e && inner.yMm >= outer.yMm - e && inner.xMm + inner.widthMm <= outer.xMm + outer.widthMm + e && inner.yMm + inner.heightMm <= outer.yMm + outer.heightMm + e;
}

/** Whether two rectangles share an area (touching edges do not count). */
export function overlaps(a: RectMm, b: RectMm): boolean {
  const e = 0.01;
  return a.xMm < b.xMm + b.widthMm - e && b.xMm < a.xMm + a.widthMm - e && a.yMm < b.yMm + b.heightMm - e && b.yMm < a.yMm + a.heightMm - e;
}
