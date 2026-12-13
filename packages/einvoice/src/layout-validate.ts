/**
 * Checks a layout before it is stored (ADR-0050, section 3). The input is untrusted data: it may come from an agent or
 * from a file. An empty list means the layout can be drawn and leaves no required statement out.
 */
import {
  FOOTER_FIELDS,
  LAYOUT_FONT_IDS,
  DOCUMENT_KINDS,
  LOCKED_TABLE_COLUMNS,
  OPTIONAL_TABLE_COLUMNS,
  type DocumentLayout,
  type LayoutProblem,
  type RequiredSellerStatement,
} from './layout.js';
import { PAGE_HEIGHT_MM, PAGE_WIDTH_MM, layoutAreas } from './invoice-metrics.js';
import { isInside, layoutElements, overlaps } from './layout-geometry.js';

export interface LayoutCheckContext {
  /** The statements of the business the country asks for on the first page. */
  readonly requiredSellerStatements: readonly RequiredSellerStatement[];
  /** Whether the layout has a logo: without one the letterhead prints the name of the business. */
  readonly hasLogo: boolean;
  /**
   * Copying or restoring a layout that is already stored: it may carry keys that an earlier version of the check let through, and refusing it
   * would lock the person out of their own data. Never set for data that comes from a person or an agent.
   */
  readonly allowUnknownKeys?: boolean;
}

/** The most a layout may measure as JSON (characters). The largest layout the tests build is a few KB; this leaves room for any real one. */
export const MAX_LAYOUT_JSON_CHARS = 64 * 1024;

/** The smallest contrast of the accent colour against white paper (WCAG 2 contrast ratio; 4.5 is its level AA for text). */
export const MIN_ACCENT_CONTRAST = 4.5;

/** The ranges `checkLayout` enforces, for the editor to offer (millimetres, points, counts, characters). */
export const LAYOUT_RANGES = {
  marginMm: { min: 10, max: 30 },
  baseSizePt: { min: 8, max: 11 },
  logoWidthMm: { min: 10, max: 170 },
  logoHeightMm: { min: 5, max: 30 },
  /** Form A leaves the letterhead 27 mm: a logo higher than this reaches into the window. */
  logoHeightFormAMaxMm: 12,
  footerColumns: { min: 1, max: 4 },
  footerItemsPerColumn: { max: 8 },
  footerTextLength: { min: 1, max: 200 },
  /** Free positions (slice 4): the distance of the anchor-side edge, the distance of the top, the width and the largest height of a frame. */
  freeXMm: { min: 0, max: PAGE_WIDTH_MM },
  freeYMm: { min: 0, max: PAGE_HEIGHT_MM },
  frameWidthMm: { min: 20, max: PAGE_WIDTH_MM },
  frameMaxHeightMm: { min: 5, max: PAGE_HEIGHT_MM },
  minAccentContrast: MIN_ACCENT_CONTRAST,
} as const;

const HORIZONTAL = ['left', 'center', 'right'];
const SIDES = ['left', 'right'];

type Bag = Record<string, unknown>;
const isBag = (value: unknown): value is Bag => typeof value === 'object' && value !== null && !Array.isArray(value);

/** The WCAG contrast ratio of `#rrggbb` against white, or undefined when the text is no such colour. */
export function contrastOnWhite(color: string): number | undefined {
  if (!/^#[0-9a-fA-F]{6}$/.test(color)) return undefined;
  const channel = (offset: number): number => {
    const value = parseInt(color.slice(offset, offset + 2), 16) / 255;
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  };
  const luminance = 0.2126 * channel(1) + 0.7152 * channel(3) + 0.0722 * channel(5);
  return 1.05 / (luminance + 0.05);
}

export function checkLayout(input: unknown, context: LayoutCheckContext): LayoutProblem[] {
  const problems: LayoutProblem[] = [];
  const add = (code: LayoutProblem['code'], path: string, subject?: string, severity: LayoutProblem['severity'] = 'error'): void => {
    problems.push(subject === undefined ? { severity, code, path } : { severity, code, path, subject });
  };
  if (!isBag(input) || input.schemaVersion !== 1) return [{ severity: 'error', code: 'schema_version_unknown', path: 'schemaVersion' }];
  // The data is stored in every version and in the audit log, so its size is bounded before anything else is looked at.
  if (!context.allowUnknownKeys && JSON.stringify(input).length > MAX_LAYOUT_JSON_CHARS) return [{ severity: 'error', code: 'value_out_of_range', path: '' }];

  /** A key the layout does not define is refused: it would be stored and logged without ever being drawn. */
  const onlyKeys = (value: Bag, path: string, keys: readonly string[]): void => {
    if (context.allowUnknownKeys) return;
    for (const key of Object.keys(value)) if (!keys.includes(key)) add('unknown_value', path === '' ? key : `${path}.${key}`);
  };
  onlyKeys(input, '', ['schemaVersion', 'page', 'type', 'letterhead', 'addressField', 'table', 'payment', 'footer', 'followingPages', 'deviations']);

  const bag = (parent: Bag, key: string, path: string): Bag => {
    const value = parent[key];
    if (isBag(value)) return value;
    add('unknown_value', path);
    return {};
  };
  const number = (parent: Bag, key: string, path: string, min: number, max: number): void => {
    const value = parent[key];
    if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max) add('value_out_of_range', path);
  };
  const oneOf = (parent: Bag, key: string, path: string, allowed: readonly string[]): void => {
    const value = parent[key];
    if (typeof value !== 'string' || !allowed.includes(value)) add('unknown_value', path);
  };
  const flag = (parent: Bag, key: string, path: string): void => {
    if (typeof parent[key] !== 'boolean') add('unknown_value', path);
  };

  /** An optional free position (`frame`: with a width and a largest height). */
  const freeObject = (value: unknown, path: string, frame: boolean): void => {
    if (!isBag(value)) return add('unknown_value', path);
    onlyKeys(value, path, frame ? ['anchor', 'xMm', 'yMm', 'widthMm', 'maxHeightMm'] : ['anchor', 'xMm', 'yMm']);
    oneOf(value, 'anchor', `${path}.anchor`, SIDES);
    number(value, 'xMm', `${path}.xMm`, LAYOUT_RANGES.freeXMm.min, LAYOUT_RANGES.freeXMm.max);
    number(value, 'yMm', `${path}.yMm`, LAYOUT_RANGES.freeYMm.min, LAYOUT_RANGES.freeYMm.max);
    if (frame) {
      number(value, 'widthMm', `${path}.widthMm`, LAYOUT_RANGES.frameWidthMm.min, LAYOUT_RANGES.frameWidthMm.max);
      number(value, 'maxHeightMm', `${path}.maxHeightMm`, LAYOUT_RANGES.frameMaxHeightMm.min, LAYOUT_RANGES.frameMaxHeightMm.max);
    }
  };

  const page = bag(input, 'page', 'page');
  onlyKeys(page, 'page', ['marginMm']);
  number(page, 'marginMm', 'page.marginMm', LAYOUT_RANGES.marginMm.min, LAYOUT_RANGES.marginMm.max);

  const type = bag(input, 'type', 'type');
  onlyKeys(type, 'type', ['baseFont', 'headingFont', 'baseSizePt', 'accentColor', 'nameBold']);
  oneOf(type, 'baseFont', 'type.baseFont', LAYOUT_FONT_IDS);
  if (type.headingFont !== undefined) oneOf(type, 'headingFont', 'type.headingFont', LAYOUT_FONT_IDS);
  if (type.nameBold !== undefined) flag(type, 'nameBold', 'type.nameBold');
  number(type, 'baseSizePt', 'type.baseSizePt', LAYOUT_RANGES.baseSizePt.min, LAYOUT_RANGES.baseSizePt.max);
  const contrast = typeof type.accentColor === 'string' ? contrastOnWhite(type.accentColor) : undefined;
  if (contrast === undefined) add('unknown_value', 'type.accentColor');
  else if (contrast < MIN_ACCENT_CONTRAST) add('contrast_too_low', 'type.accentColor');

  const letterhead = bag(input, 'letterhead', 'letterhead');
  onlyKeys(letterhead, 'letterhead', ['logo', 'contact']);
  const logo = bag(letterhead, 'logo', 'letterhead.logo');
  onlyKeys(logo, 'letterhead.logo', ['place', 'widthMm', 'heightMm', 'free']);
  oneOf(logo, 'place', 'letterhead.logo.place', HORIZONTAL);
  number(logo, 'widthMm', 'letterhead.logo.widthMm', LAYOUT_RANGES.logoWidthMm.min, LAYOUT_RANGES.logoWidthMm.max);
  number(logo, 'heightMm', 'letterhead.logo.heightMm', LAYOUT_RANGES.logoHeightMm.min, LAYOUT_RANGES.logoHeightMm.max);
  const contact = bag(letterhead, 'contact', 'letterhead.contact');
  onlyKeys(contact, 'letterhead.contact', ['visible', 'place', 'free']);
  flag(contact, 'visible', 'letterhead.contact.visible');
  oneOf(contact, 'place', 'letterhead.contact.place', HORIZONTAL);
  if (logo.free !== undefined) freeObject(logo.free, 'letterhead.logo.free', false);
  if (contact.free !== undefined) freeObject(contact.free, 'letterhead.contact.free', true);
  // A free element is judged by its frame (below), not by its place.
  const logoPlaced = logo.free === undefined;
  const contactPlaced = contact.free === undefined;
  if (logoPlaced && contactPlaced && contact.visible === true && contact.place === logo.place) add('places_collide', 'letterhead.contact.place');

  const addressField = bag(input, 'addressField', 'addressField');
  onlyKeys(addressField, 'addressField', ['form', 'window', 'returnAddressLine', 'foldMarks']);
  oneOf(addressField, 'form', 'addressField.form', ['A', 'B']);
  oneOf(addressField, 'window', 'addressField.window', SIDES);
  flag(addressField, 'returnAddressLine', 'addressField.returnAddressLine');
  flag(addressField, 'foldMarks', 'addressField.foldMarks');
  // Form A leaves the letterhead 27 mm: a logo higher than 12 mm reaches into the window, and so does a contact block that is not on the
  // side away from the window (the information block below it gives way, the window cannot).
  if (addressField.form === 'A') {
    if (logoPlaced && typeof logo.heightMm === 'number' && logo.heightMm > LAYOUT_RANGES.logoHeightFormAMaxMm) add('value_out_of_range', 'letterhead.logo.heightMm');
    if (contactPlaced && contact.visible === true && SIDES.includes(addressField.window as string) && contact.place !== (addressField.window === 'left' ? 'right' : 'left')) {
      add('places_collide', 'letterhead.contact.place');
    }
  }

  /** The rules of a column list: every locked column once, optional ones at most once, nothing unknown. */
  const checkColumns = (value: unknown, path: string): void => {
    const columns = Array.isArray(value) ? (value as unknown[]) : undefined;
    if (columns === undefined) return add('unknown_value', path);
    const known: readonly string[] = [...LOCKED_TABLE_COLUMNS, ...OPTIONAL_TABLE_COLUMNS];
    const seen = new Set<string>();
    columns.forEach((column, index) => {
      if (typeof column !== 'string' || !known.includes(column)) add('unknown_value', `${path}.${index}`);
      else if (seen.has(column)) add('column_twice', `${path}.${index}`, column);
      else seen.add(column);
    });
    for (const column of LOCKED_TABLE_COLUMNS) if (!seen.has(column)) add('column_missing', path, column);
  };
  const table = bag(input, 'table', 'table');
  onlyKeys(table, 'table', ['columns']);
  checkColumns(table.columns, 'table.columns');
  if (input.deviations !== undefined) {
    if (!isBag(input.deviations)) add('unknown_value', 'deviations');
    else {
      for (const [kind, deviation] of Object.entries(input.deviations)) {
        if (!(DOCUMENT_KINDS as readonly string[]).includes(kind)) add('unknown_value', `deviations.${kind}`);
        else if (!isBag(deviation)) add('unknown_value', `deviations.${kind}`);
        else {
          onlyKeys(deviation, `deviations.${kind}`, ['table']);
          if (deviation.table === undefined) continue;
          if (!isBag(deviation.table)) add('unknown_value', `deviations.${kind}.table`);
          else {
            onlyKeys(deviation.table, `deviations.${kind}.table`, ['columns']);
            checkColumns(deviation.table.columns, `deviations.${kind}.table.columns`);
          }
        }
      }
    }
  }

  const payment = bag(input, 'payment', 'payment');
  onlyKeys(payment, 'payment', ['scanToPayPlace']);
  oneOf(payment, 'scanToPayPlace', 'payment.scanToPayPlace', SIDES);

  const footer = bag(input, 'footer', 'footer');
  onlyKeys(footer, 'footer', ['columns', 'onEveryPage', 'pageNumbers', 'columnFrames']);
  flag(footer, 'onEveryPage', 'footer.onEveryPage');
  flag(footer, 'pageNumbers', 'footer.pageNumbers');
  const footerFields = new Set<string>();
  if (footer.columnFrames !== undefined) {
    const frames = footer.columnFrames;
    if (!Array.isArray(frames) || (Array.isArray(footer.columns) && frames.length > footer.columns.length)) add('value_out_of_range', 'footer.columnFrames');
    else (frames as unknown[]).forEach((frame, index) => frame === null || freeObject(frame, `footer.columnFrames.${index}`, true));
  }
  const footerColumns = Array.isArray(footer.columns) ? (footer.columns as unknown[]) : undefined;
  if (footerColumns === undefined || footerColumns.length < LAYOUT_RANGES.footerColumns.min || footerColumns.length > LAYOUT_RANGES.footerColumns.max) add('value_out_of_range', 'footer.columns');
  else {
    footerColumns.forEach((column, index) => {
      const path = `footer.columns.${index}`;
      if (!Array.isArray(column) || column.length > LAYOUT_RANGES.footerItemsPerColumn.max) return add('value_out_of_range', path);
      (column as unknown[]).forEach((item, itemIndex) => {
        const itemPath = `${path}.${itemIndex}`;
        if (!isBag(item)) return add('unknown_value', itemPath);
        onlyKeys(item, itemPath, ['field', 'text']);
        if (typeof item.field === 'string' && (FOOTER_FIELDS as readonly string[]).includes(item.field) && item.text === undefined) footerFields.add(item.field);
        else if (typeof item.text === 'string' && item.field === undefined) {
          if (item.text.length < LAYOUT_RANGES.footerTextLength.min || item.text.length > LAYOUT_RANGES.footerTextLength.max) add('value_out_of_range', itemPath);
        } else add('unknown_value', itemPath);
      });
    });
  }

  const followingPages = bag(input, 'followingPages', 'followingPages');
  onlyKeys(followingPages, 'followingPages', ['logo']);
  flag(followingPages, 'logo', 'followingPages.logo');

  const sound = problems.length === 0;
  // The statements of the business on the first page. The information block always prints the VAT id and the tax number
  // when the business has them, so only what the layout can leave out is checked: the name and the address.
  const namePrinted = footerFields.has('name') || addressField.returnAddressLine === true || !context.hasLogo;
  const addressPrinted = footerFields.has('address') || addressField.returnAddressLine === true || contact.visible === true;
  for (const statement of context.requiredSellerStatements) {
    const printed = statement === 'name' ? namePrinted : statement === 'address' ? addressPrinted : statement === 'companyRegister' ? footerFields.has('companyRegister') : true;
    if (!printed) add('seller_statement_missing', 'footer.columns', statement);
  }

  // Free elements (slice 4): judged by their frames, once the data is sound enough to compute them.
  if (sound && (logo.free !== undefined || contact.free !== undefined || footer.columnFrames !== undefined)) {
    const layout = input as unknown as DocumentLayout;
    const areas = layoutAreas(layout.addressField.form);
    const elements = layoutElements(layout, { requiredSellerStatements: context.requiredSellerStatements, hasLogo: context.hasLogo });
    for (const element of elements) {
      if (element.free && !isInside(element.rect, areas[element.area])) add('outside_area', element.path, element.id);
    }
    elements.forEach((a, i) => {
      for (const b of elements.slice(i + 1)) {
        if (a.area !== b.area || !(a.free || b.free) || !overlaps(a.rect, b.rect)) continue;
        // The element that is covered, or covers, may print what the country requires; then the layout is refused.
        const required = a.carries.length > 0 || b.carries.length > 0;
        add(required ? 'covers_required' : 'elements_overlap', a.free ? a.path : b.path, `${a.id}+${b.id}`, required ? 'error' : 'warning');
      }
    });
  }
  return problems;
}

/** The problems that refuse a layout. */
export const layoutErrors = (problems: readonly LayoutProblem[]): LayoutProblem[] => problems.filter((problem) => problem.severity === 'error');

/** Narrows checked data to a layout. */
export function isLayout(input: unknown, context: LayoutCheckContext): input is DocumentLayout {
  return layoutErrors(checkLayout(input, context)).length === 0;
}
