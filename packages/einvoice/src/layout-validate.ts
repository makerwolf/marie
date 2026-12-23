/**
 * Checks a layout before it is stored (ADR-0050, section 3). The input is untrusted data: it may come from an agent or
 * from a file. An empty list means the layout can be drawn and leaves no required statement out.
 */
import {
  FOOTER_FIELDS,
  LAYOUT_FONT_IDS,
  DOCUMENT_KINDS,
  EXTRA_AREAS,
  EXTRA_TEXT_SIZES,
  INFO_ARRANGEMENTS, INFO_VERTICAL_ALIGNS,
  SIZED_BLOCKS,
  MAX_EXTRAS,
  MAX_GUIDES,
  LOCKED_TABLE_COLUMNS,
  OPTIONAL_TABLE_COLUMNS,
  isOwnFontRef,
  type DocumentLayout,
  type LayoutProblem,
  type RequiredSellerStatement,
  type SizedBlock,
} from './layout.js';
import type { FontStyle } from './fonts.js';
import { A4_RATIO, LETTER_PAPER_RATIO_TOLERANCE } from './image-size.js';
import { PAGE_HEIGHT_MM, PAGE_WIDTH_MM, layoutAreas, windowRectMm } from './invoice-metrics.js';
import { isInside, layoutElements, overlaps } from './layout-geometry.js';

export interface LayoutCheckContext {
  /** The statements of the business the country asks for on the first page. */
  readonly requiredSellerStatements: readonly RequiredSellerStatement[];
  /** Whether the layout has a logo: without one the letterhead prints the name of the business. */
  readonly hasLogo: boolean;
  /**
   * The own fonts of the organization that are not deleted (ADR-0050 slice 6), by `own:<id>`, with the styles they have files for. A layout may name
   * `own:<id>` for a font in this list only (else `unknown_value`); a font without a bold file gives the warning `font_style_missing` (headings and totals are bold).
   */
  readonly ownFonts?: Readonly<Record<string, { readonly styles: readonly FontStyle[] }>> | undefined;
  /**
   * The letter paper of the layout version (ADR-0050 slice 6); absent: none. While a first-page image is set, logo, contact block and footer are not
   * printed, so their rules are skipped and only `statesSeller` or the return address line can carry the seller's statements. The ratios are
   * height over width of the stored images, when the caller knows them.
   */
  /** The ids of the image extras that have a file on the layout version (ADR-0050 slice 6); an image extra not in this list is `extra_image_missing`. Absent: none. */
  readonly extraImageIds?: readonly string[] | undefined;
  readonly letterPaper?: {
    readonly hasFollowing: boolean;
    readonly ratio?: number | undefined;
    readonly followingRatio?: number | undefined;
  } | undefined;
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
  /** The size of the small caption of the block with the number and the dates, in points. */
  infoCaptionSizePt: { min: 5, max: 14 },
  /**
   * The type size of a single block in points. The table and the totals stop at 11, the largest base size: their columns have fixed widths. The window
   * holds the recipient up to 12, and the footer its page number up to 9.
   */
  blockSizePt: {
    businessName: { min: 8, max: 28 },
    contact: { min: 6, max: 14 },
    returnAddress: { min: 5, max: 9 },
    recipient: { min: 8, max: 12 },
    infoBlock: { min: 6, max: 14 },
    title: { min: 9, max: 32 },
    text: { min: 7, max: 14 },
    table: { min: 7, max: 11 },
    totals: { min: 7, max: 11 },
    payment: { min: 7, max: 14 },
    footer: { min: 5, max: 9 },
  } satisfies Record<SizedBlock, { min: number; max: number }>,
  extraTextSizePt: { min: 5, max: 48 },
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
  /** Further elements (slice 6): the most, the characters of a text, the width and largest height of an element at the end of the body, the space above it. */
  extrasMax: MAX_EXTRAS,
  extraTextLength: { min: 1, max: 500 },
  extraBodyWidthMm: { min: 10, max: 190 },
  extraBodyMaxHeightMm: { min: 5, max: 100 },
  extraSpaceAboveMm: { min: 0, max: 30 },
  extraIdLength: { min: 1, max: 24 },
  /** Guides (the editor's aid, never printed): the most, and where they may lie (millimetres from the left edge / from the top, in steps of 0.1). */
  guidesMax: MAX_GUIDES,
  guideXMm: { min: 0, max: PAGE_WIDTH_MM },
  guideYMm: { min: 0, max: PAGE_HEIGHT_MM },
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
  onlyKeys(input, '', ['schemaVersion', 'page', 'type', 'letterhead', 'addressField', 'table', 'payment', 'footer', 'followingPages', 'deviations', 'infoBlock', 'extras', 'letterPaper', 'guides']);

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
  const freeObject = (value: unknown, path: string, frame: boolean, more: readonly string[] = []): void => {
    if (!isBag(value)) return add('unknown_value', path);
    onlyKeys(value, path, [...(frame ? ['anchor', 'xMm', 'yMm', 'widthMm', 'maxHeightMm'] : ['anchor', 'xMm', 'yMm']), ...more]);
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
  onlyKeys(type, 'type', ['baseFont', 'headingFont', 'baseSizePt', 'accentColor', 'nameBold', 'sizes']);
  const fontRef = (key: 'baseFont' | 'headingFont'): void => {
    const path = `type.${key}`;
    const value = type[key];
    if (isOwnFontRef(value)) {
      const own = context.ownFonts?.[value];
      if (own === undefined) add('unknown_value', path);
      else if (!own.styles.includes('bold')) add('font_style_missing', path, 'bold', 'warning');
    } else oneOf(type, key, path, LAYOUT_FONT_IDS);
  };
  fontRef('baseFont');
  if (type.headingFont !== undefined) fontRef('headingFont');
  if (type.nameBold !== undefined) flag(type, 'nameBold', 'type.nameBold');
  number(type, 'baseSizePt', 'type.baseSizePt', LAYOUT_RANGES.baseSizePt.min, LAYOUT_RANGES.baseSizePt.max);
  if (type.sizes !== undefined) {
    if (!isBag(type.sizes)) add('unknown_value', 'type.sizes');
    else {
      for (const block of Object.keys(type.sizes)) {
        if (!(SIZED_BLOCKS as readonly string[]).includes(block)) add('unknown_value', `type.sizes.${block}`);
        else if (type.sizes[block] !== undefined) number(type.sizes, block, `type.sizes.${block}`, LAYOUT_RANGES.blockSizePt[block as SizedBlock].min, LAYOUT_RANGES.blockSizePt[block as SizedBlock].max);
      }
    }
  }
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
  const paper = context.letterPaper !== undefined;
  // A letter paper replaces logo and footer: their places and frames are not drawn, so nothing of them can collide.
  if (!paper && logoPlaced && contactPlaced && contact.visible === true && contact.place === logo.place) add('places_collide', 'letterhead.contact.place');

  const addressField = bag(input, 'addressField', 'addressField');
  onlyKeys(addressField, 'addressField', ['form', 'window', 'returnAddressLine', 'foldMarks', 'contactPerson']);
  if (addressField.contactPerson !== undefined) flag(addressField, 'contactPerson', 'addressField.contactPerson');
  oneOf(addressField, 'form', 'addressField.form', ['A', 'B']);
  oneOf(addressField, 'window', 'addressField.window', SIDES);
  flag(addressField, 'returnAddressLine', 'addressField.returnAddressLine');
  flag(addressField, 'foldMarks', 'addressField.foldMarks');
  // Form A leaves the letterhead 27 mm: a logo higher than 12 mm reaches into the window, and so does a contact block that is not on the
  // side away from the window (the information block below it gives way, the window cannot).
  if (addressField.form === 'A' && !paper) {
    if (logoPlaced && typeof logo.heightMm === 'number' && logo.heightMm > LAYOUT_RANGES.logoHeightFormAMaxMm) add('value_out_of_range', 'letterhead.logo.heightMm');
    if (contactPlaced && contact.visible === true && SIDES.includes(addressField.window as string) && contact.place !== (addressField.window === 'left' ? 'right' : 'left')) {
      add('places_collide', 'letterhead.contact.place');
    }
  }

  if (input.infoBlock !== undefined) {
    if (!isBag(input.infoBlock)) add('unknown_value', 'infoBlock');
    else {
      onlyKeys(input.infoBlock, 'infoBlock', ['arrangement', 'captionSizePt', 'free', 'sellerIdsOnce', 'buyerReference', 'verticalAlign']);
      if (input.infoBlock.buyerReference !== undefined && typeof input.infoBlock.buyerReference !== 'boolean') add('unknown_value', 'infoBlock.buyerReference');
      if (input.infoBlock.arrangement !== undefined) oneOf(input.infoBlock, 'arrangement', 'infoBlock.arrangement', INFO_ARRANGEMENTS);
      if (input.infoBlock.verticalAlign !== undefined) oneOf(input.infoBlock, 'verticalAlign', 'infoBlock.verticalAlign', INFO_VERTICAL_ALIGNS);
      if (input.infoBlock.captionSizePt !== undefined) number(input.infoBlock, 'captionSizePt', 'infoBlock.captionSizePt', LAYOUT_RANGES.infoCaptionSizePt.min, LAYOUT_RANGES.infoCaptionSizePt.max);
      if (input.infoBlock.sellerIdsOnce !== undefined && typeof input.infoBlock.sellerIdsOnce !== 'boolean') add('unknown_value', 'infoBlock.sellerIdsOnce');
      if (input.infoBlock.free !== undefined) freeObject(input.infoBlock.free, 'infoBlock.free', true);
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
  onlyKeys(footer, 'footer', ['columns', 'onEveryPage', 'pageNumbers', 'columnFrames', 'columnAlign']);
  flag(footer, 'onEveryPage', 'footer.onEveryPage');
  flag(footer, 'pageNumbers', 'footer.pageNumbers');
  const footerFields = new Set<string>();
  if (footer.columnFrames !== undefined) {
    const frames = footer.columnFrames;
    if (!Array.isArray(frames) || (Array.isArray(footer.columns) && frames.length > footer.columns.length)) add('value_out_of_range', 'footer.columnFrames');
    else (frames as unknown[]).forEach((frame, index) => frame === null || freeObject(frame, `footer.columnFrames.${index}`, true));
  }
  if (footer.columnAlign !== undefined) {
    const aligns = footer.columnAlign;
    if (!Array.isArray(aligns) || (Array.isArray(footer.columns) && aligns.length > footer.columns.length)) add('value_out_of_range', 'footer.columnAlign');
    else
      (aligns as unknown[]).forEach((align, index) => {
        if (align !== null && align !== 'left' && align !== 'center' && align !== 'right') add('value_out_of_range', `footer.columnAlign.${index}`);
      });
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

  // Guides: the editor's aid, not drawn; so only their number, direction and place are checked.
  if (input.guides !== undefined) {
    const guides = input.guides;
    if (!Array.isArray(guides) || guides.length > LAYOUT_RANGES.guidesMax) add('value_out_of_range', 'guides');
    else {
      (guides as unknown[]).forEach((guide, index) => {
        const path = `guides.${index}`;
        if (!isBag(guide)) return add('unknown_value', path);
        onlyKeys(guide, path, ['axis', 'atMm']);
        oneOf(guide, 'axis', `${path}.axis`, ['vertical', 'horizontal']);
        const range = guide.axis === 'horizontal' ? LAYOUT_RANGES.guideYMm : LAYOUT_RANGES.guideXMm;
        number(guide, 'atMm', `${path}.atMm`, range.min, range.max);
        const at = guide.atMm;
        if (typeof at === 'number' && Number.isFinite(at) && Math.abs(at * 10 - Math.round(at * 10)) > 1e-6) add('value_out_of_range', `${path}.atMm`);
      });
    }
  }

  // Further elements (ADR-0050 slice 6).
  if (input.extras !== undefined) {
    const extras = input.extras;
    if (!Array.isArray(extras) || extras.length > LAYOUT_RANGES.extrasMax) add('value_out_of_range', 'extras');
    else {
      const ids = new Set<string>();
      const withFile = new Set(context.extraImageIds ?? []);
      (extras as unknown[]).forEach((extra, index) => {
        const path = `extras.${index}`;
        if (!isBag(extra)) return add('unknown_value', path);
        const extraId = extra.id;
        if (typeof extraId !== 'string' || !/^[A-Za-z0-9_-]+$/.test(extraId) || extraId.length > LAYOUT_RANGES.extraIdLength.max) add('unknown_value', `${path}.id`);
        else if (ids.has(extraId)) add('extra_id_twice', `${path}.id`, extraId);
        else ids.add(extraId);
        oneOf(extra, 'kind', `${path}.kind`, ['text', 'image']);
        oneOf(extra, 'area', `${path}.area`, EXTRA_AREAS);
        // An unknown kind is one problem, not one more for each of its settings.
        const ofKind = extra.kind === 'image' ? [] : ['text', 'size', 'sizePt', 'bold', 'color', 'align'];
        const ofAll = ['id', 'kind', 'area', ...ofKind];
        if (extra.area === 'letterhead' || extra.area === 'footer') freeObject(extra, path, true, ofAll);
        else if (extra.area === 'bodyEnd') {
          onlyKeys(extra, path, ['place', 'widthMm', 'maxHeightMm', 'spaceAboveMm', ...ofAll]);
          oneOf(extra, 'place', `${path}.place`, HORIZONTAL);
          const margin = typeof page.marginMm === 'number' && Number.isFinite(page.marginMm) ? page.marginMm : LAYOUT_RANGES.marginMm.min;
          number(extra, 'widthMm', `${path}.widthMm`, LAYOUT_RANGES.extraBodyWidthMm.min, Math.min(LAYOUT_RANGES.extraBodyWidthMm.max, PAGE_WIDTH_MM - 2 * margin));
          number(extra, 'maxHeightMm', `${path}.maxHeightMm`, LAYOUT_RANGES.extraBodyMaxHeightMm.min, LAYOUT_RANGES.extraBodyMaxHeightMm.max);
          number(extra, 'spaceAboveMm', `${path}.spaceAboveMm`, LAYOUT_RANGES.extraSpaceAboveMm.min, LAYOUT_RANGES.extraSpaceAboveMm.max);
        }
        if (extra.kind === 'text') {
          const value = extra.text;
          if (typeof value !== 'string' || value.length < LAYOUT_RANGES.extraTextLength.min || value.length > LAYOUT_RANGES.extraTextLength.max) add('value_out_of_range', `${path}.text`);
          oneOf(extra, 'size', `${path}.size`, EXTRA_TEXT_SIZES);
          if (extra.sizePt !== undefined) number(extra, 'sizePt', `${path}.sizePt`, LAYOUT_RANGES.extraTextSizePt.min, LAYOUT_RANGES.extraTextSizePt.max);
          flag(extra, 'bold', `${path}.bold`);
          oneOf(extra, 'color', `${path}.color`, ['text', 'accent']);
          oneOf(extra, 'align', `${path}.align`, HORIZONTAL);
        } else if (extra.kind === 'image' && typeof extraId === 'string' && !withFile.has(extraId)) add('extra_image_missing', path, extraId);
      });
    }
  }

  // The letter paper's own settings (ADR-0050 slice 6).
  let statesSeller = false;
  if (input.letterPaper !== undefined) {
    if (!isBag(input.letterPaper)) add('unknown_value', 'letterPaper');
    else {
      onlyKeys(input.letterPaper, 'letterPaper', ['followingPages', 'statesSeller']);
      oneOf(input.letterPaper, 'followingPages', 'letterPaper.followingPages', ['same', 'own', 'none']);
      flag(input.letterPaper, 'statesSeller', 'letterPaper.statesSeller');
      statesSeller = input.letterPaper.statesSeller === true;
    }
  }
  if (context.letterPaper !== undefined) {
    const off = (ratio: number | undefined): boolean => ratio !== undefined && Math.abs(ratio / A4_RATIO - 1) > LETTER_PAPER_RATIO_TOLERANCE;
    if (off(context.letterPaper.ratio)) add('letter_paper_ratio', 'letterPaper', 'first', 'warning');
    const following = isBag(input.letterPaper) ? input.letterPaper.followingPages : undefined;
    if (following === 'own') {
      if (!context.letterPaper.hasFollowing) add('letter_paper_following_missing', 'letterPaper.followingPages', undefined, 'warning');
      else if (off(context.letterPaper.followingRatio)) add('letter_paper_ratio', 'letterPaper', 'following', 'warning');
    }
  }

  const sound = layoutErrors(problems).length === 0;
  // The statements of the business on the first page. The information block always prints the VAT id and the tax number
  // when the business has them, so only what the layout can leave out is checked: the name and the address.
  // With a letter paper only the return address line is still printed (footer, contact block and business name are not); the person's
  // statement that the paper carries the rest (`statesSeller`) stands in for them.
  const namePrinted = paper ? false : footerFields.has('name') || addressField.returnAddressLine === true || !context.hasLogo;
  const addressPrinted = paper ? false : footerFields.has('address') || addressField.returnAddressLine === true || contact.visible === true;
  for (const statement of context.requiredSellerStatements) {
    const returnLine = addressField.returnAddressLine === true;
    const printed =
      paper && statesSeller
        ? true
        : paper
          ? statement === 'name' || statement === 'address' ? returnLine : statement === 'companyRegister' ? false : true
          : statement === 'name' ? namePrinted : statement === 'address' ? addressPrinted : statement === 'companyRegister' ? footerFields.has('companyRegister') : true;
    if (!printed) add('seller_statement_missing', paper ? 'letterPaper.statesSeller' : 'footer.columns', statement);
  }

  // Free elements (slice 4): judged by their frames, once the data is sound enough to compute them.
  // Extras in the letterhead or the footer are free frames, also on a letter paper (a text over the paper is a use case); with a paper only they are judged.
  const freeExtras = Array.isArray(input.extras) && (input.extras as unknown[]).some((extra) => isBag(extra) && (extra.area === 'letterhead' || extra.area === 'footer'));
  if (sound && ((!paper && (logo.free !== undefined || contact.free !== undefined || footer.columnFrames !== undefined)) || freeExtras || (isBag(input.infoBlock) && input.infoBlock.free !== undefined))) {
    const layout = input as unknown as DocumentLayout;
    const areas = layoutAreas(layout.addressField.form);
    const elements = layoutElements(layout, { requiredSellerStatements: context.requiredSellerStatements, hasLogo: context.hasLogo }).filter((element) => !paper || element.id.startsWith('extra.') || element.id === 'infoBlock');
    for (const element of elements) {
      if (element.free && !isInside(element.rect, areas[element.area])) add('outside_area', element.path, element.id);
    }
    // The information block grows downwards when its facts need more room, so where it shares the width of the envelope window it may only stand below it.
    const info = elements.find((element) => element.id === 'infoBlock');
    const window = windowRectMm(layout.addressField);
    if (info !== undefined && info.rect.yMm < window.yMm + window.heightMm - 0.01 && overlaps({ ...info.rect, yMm: window.yMm, heightMm: window.heightMm }, window)) {
      add('covers_required', info.path, 'infoBlock+addressField');
    }
    elements.forEach((a, i) => {
      for (const b of elements.slice(i + 1)) {
        // The information block may stand in the letterhead too, so it is compared with what stands there.
        const sameArea = a.area === b.area || (a.area !== 'footer' && b.area !== 'footer');
        if (!sameArea || !(a.free || b.free) || !overlaps(a.rect, b.rect)) continue;
        // The element that is covered, or covers, may print what the country requires; then the layout is refused.
        const required = a.carries.length > 0 || b.carries.length > 0 || a.required === true || b.required === true;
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
