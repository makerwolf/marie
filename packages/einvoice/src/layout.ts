/**
 * The layout of an outgoing document (ADR-0050): how the page looks, apart from what it says. Plain data with a schema
 * version; the renderer draws from it, the commands store it, and a document's snapshot freezes the one it was issued
 * with. Lengths are millimetres, type sizes are points.
 *
 * Schema version 1 holds what slice 1 draws: places, type, colour, table columns, footer and switches, and since slice 4 the optional
 * free positions of the letterhead and the footer (absent: the place decides, as before). Since slice 5 a layout may carry optional
 * deviations per document kind (`deviations`: the table columns of one kind); absent: every kind takes the base. Since slice 6 a layout may carry optional
 * `letterPaper` settings (the image files belong to the layout version). Since slice 6 (free text fields and further images) it may carry optional `extras`
 * (at most 12): a text or an image in the letterhead, the footer or at the end of the body; the image files of the extras belong to the layout version too.
 * Since 2026-12-16 it may carry optional `guides` (lines of the editor that are never printed). Since 2026-12-15 it may carry optional type sizes per block (`type.sizes`), an optional `infoBlock` (arrangement and a free frame of the block with the
 * number and the dates) and an optional `sizePt` of a text extra; absent: as before.
 */

/** The fonts MARIE ships. Every one has Latin and Latin Extended in regular, bold, italic and bold italic. */
export const LAYOUT_FONT_IDS = ['inter', 'source-sans-3', 'source-serif-4', 'lora', 'ibm-plex-sans-condensed', 'ibm-plex-mono'] as const;
export type LayoutFontId = (typeof LAYOUT_FONT_IDS)[number];

/** An own font of the organization (ADR-0050 slice 6): `own:` and the id of its record. */
export const OWN_FONT_PREFIX = 'own:';
export type OwnFontRef = `own:${string}`;
/** A font a layout names: one MARIE ships or an own one. */
export type LayoutFontRef = LayoutFontId | OwnFontRef;
export const isOwnFontRef = (value: unknown): value is OwnFontRef => typeof value === 'string' && value.startsWith(OWN_FONT_PREFIX) && value.length > OWN_FONT_PREFIX.length;

export type HorizontalPlace = 'left' | 'center' | 'right';
export type SidePlace = 'left' | 'right';

/**
 * A free position (ADR-0050 slice 4): the element leaves its place. Millimetres from the top-left corner of the page; `xMm` is the
 * distance of the anchor-side edge from that page edge, `yMm` the distance of the top from the top of the page.
 */
export interface FreePoint {
  readonly anchor: SidePlace;
  readonly xMm: number;
  readonly yMm: number;
}

/** A free frame: a point and a size. Text wraps inside `widthMm`, aligns to the anchor side and is cut at `maxHeightMm` (lines that do not fit are not drawn). */
export interface FreeFrame extends FreePoint {
  readonly widthMm: number;
  readonly maxHeightMm: number;
}

/**
 * The blocks of the page that can have a type size of their own (`type.sizes`), each with the size its main text has at the base size 9. A size that is set
 * is the size on paper, whatever the base size is; the smaller and larger type inside the block and its line distances keep their proportion to it.
 */
export const BLOCK_SIZE_STANDARD_PT = {
  /** The name of the business in place of a logo. */
  businessName: 13,
  contact: 8,
  returnAddress: 6.5,
  recipient: 10,
  /** The block with the number and the dates: the size of the values, the captions are smaller in proportion. */
  infoBlock: 9,
  title: 16,
  /** Reference, introduction, note on the prices and the notes below the totals. */
  text: 9,
  table: 9,
  /** Totals, and the deduction of advance invoices. */
  totals: 9,
  payment: 8.5,
  footer: 7,
} as const;
export type SizedBlock = keyof typeof BLOCK_SIZE_STANDARD_PT;
export const SIZED_BLOCKS = Object.keys(BLOCK_SIZE_STANDARD_PT) as readonly SizedBlock[];

/** The size of the small caption of the block with the number and the dates, in points, when it has no size of its own (at the base size 9). */
export const INFO_CAPTION_STANDARD_PT = 7.5;

/**
 * How a fact of the information block stands: the caption small above its value (the standard); the caption small on the left of it; or (`spread`) the
 * caption at the left edge and the value right-aligned at the right edge, both in the size of the values.
 */
export const INFO_ARRANGEMENTS = ['above', 'beside', 'spread'] as const;
export type InfoArrangement = (typeof INFO_ARRANGEMENTS)[number];

/** Where the information block sits in its room: at the top (the standard) or at the bottom, growing upwards. */
export const INFO_VERTICAL_ALIGNS = ['top', 'bottom'] as const;
export type InfoVerticalAlign = (typeof INFO_VERTICAL_ALIGNS)[number];

/** The block with the number, the dates and the tax numbers. */
export interface InfoBlockSettings {
  /** Absent: `above`. */
  readonly arrangement?: InfoArrangement | undefined;
  /**
   * Absent: `top`. `bottom`: in a free frame the facts (each column) end at its lower edge and a block that does not fit grows upwards; in its place the
   * last fact ends at the lower edge of the address field, and a block higher than the room starts where it starts with `top` and grows down.
   */
  readonly verticalAlign?: InfoVerticalAlign | undefined;
  /** The size of the small caption in points as printed (`above`, `beside`; not used by `spread`). Absent: 7.5 points times the scale of the block. */
  readonly captionSizePt?: number | undefined;
  /**
   * 2026-12-21: the block prints the business's own VAT id and tax number only when the footer does not show that field (no duplicate). Absent or false: it
   * prints both always, as every document issued before did; a frozen layout keeps its value. A stored or imported layout without it is read with true
   * (`withCurrentColumns`); a layout made by hand through a command without it behaves as before until it is stored.
   */
  readonly sellerIdsOnce?: boolean | undefined;
  /** ADR-0071: the customer's reference ("Ihre Referenz"). Absent (also in a stored or frozen layout): printed. */
  readonly buyerReference?: boolean | undefined;
  /**
   * A free frame; absent: beside the envelope window. The facts fill `maxHeightMm` and go on in further columns side by side inside `widthMm`. Nothing is ever
   * left out (the law asks for these statements): what does not fit makes the block higher. The title stands below the block. Always set from the left.
   */
  readonly free?: FreeFrame | undefined;
}

/** The columns of the line table. The locked ones are in every layout; the optional ones can be left out. */
export const LOCKED_TABLE_COLUMNS = ['description', 'quantityUnit', 'unitPrice', 'amount'] as const;
export const OPTIONAL_TABLE_COLUMNS = ['position'] as const;
/**
 * Columns of layouts written before 2026-12-16 (ADR-0050 "Three columns for the numbers"): the quantity and its unit apart, and the tax rate. The renderer still
 * draws them, because an issued document keeps the layout it froze; no layout can be saved with them, and a stored layout is read without them (`withCurrentColumns`).
 */
export const LEGACY_TABLE_COLUMNS = ['quantity', 'unit', 'vatRate'] as const;
export type TableColumn = (typeof LOCKED_TABLE_COLUMNS)[number] | (typeof OPTIONAL_TABLE_COLUMNS)[number] | (typeof LEGACY_TABLE_COLUMNS)[number];

/** A statement of the business a footer column can show. `footerText` is the organization's own footer text. */
export const FOOTER_FIELDS = ['name', 'address', 'phone', 'email', 'web', 'vatId', 'taxNumber', 'companyRegister', 'accountHolder', 'iban', 'bic', 'footerText'] as const;
export type FooterField = (typeof FOOTER_FIELDS)[number];

export type FooterItem = { readonly field: FooterField } | { readonly text: string };

/** The text alignment of a footer column. */
export type FooterAlign = 'left' | 'center' | 'right';

export interface DocumentLayoutV1 {
  readonly schemaVersion: 1;
  readonly page: {
    /** Left and right margin of the page, 10 to 30. */
    readonly marginMm: number;
  };
  readonly type: {
    readonly baseFont: LayoutFontRef;
    /** The font of the title and of headings; absent: the base font. */
    readonly headingFont?: LayoutFontRef | undefined;
    /** The size of running text, 8 to 11; every other size follows from it in proportion. */
    readonly baseSizePt: number;
    /** `#rrggbb`: rules under headings, the title, the field of the amount due. Must be readable on white paper. */
    readonly accentColor: string;
    /** Type sizes of single blocks in points, as printed; a block without one follows `baseSizePt`. */
    readonly sizes?: { readonly [block in SizedBlock]?: number | undefined } | undefined;
    /** ADR-0054: the name of a line is printed bold (a line of the new model; a legacy line is drawn as before). Absent: regular (a frozen layout); a stored layout without it is read as bold. */
    readonly nameBold?: boolean | undefined;
  };
  readonly letterhead: {
    /** The logo, or the name of the business when the layout has no logo. */
    readonly logo: {
      readonly place: HorizontalPlace;
      readonly widthMm: number;
      readonly heightMm: number;
      /** Free position of the box; `place` stays in the data (where the logo returns to without it) and is ignored while this is set. */
      readonly free?: FreePoint | undefined;
    };
    /** The block with address, phone, e-mail and web. `place` must differ from the logo's place. */
    readonly contact: { readonly visible: boolean; readonly place: HorizontalPlace; /** Free frame; `place` is ignored while this is set. */ readonly free?: FreeFrame | undefined };
  };
  readonly addressField: {
    /** DIN 5008: form A (window from 27 mm) or form B (from 45 mm). */
    readonly form: 'A' | 'B';
    /** The side of the envelope window. The information block stands on the other side. */
    readonly window: SidePlace;
    readonly returnAddressLine: boolean;
    readonly foldMarks: boolean;
    /** ADR-0071: the line "z. Hd. …" below the name of the recipient. Absent (also in a stored or frozen layout): printed. */
    readonly contactPerson?: boolean | undefined;
  };
  /** The block with the number and the dates; absent: in its place beside the window, captions above the values. */
  readonly infoBlock?: InfoBlockSettings | undefined;
  readonly table: {
    /** The columns in their order: every locked column once, optional ones at most once. */
    readonly columns: readonly TableColumn[];
  };
  readonly payment: {
    /** The side of the payment code (ADR-0039). Whether it prints is the organization's setting. */
    readonly scanToPayPlace: SidePlace;
  };
  readonly footer: {
    /** One to four columns, each a list of fields and free texts (a text has at most 200 characters, a column at most 8 items). */
    readonly columns: readonly (readonly FooterItem[])[];
    /** False: the footer stands on the first page only. */
    readonly onEveryPage: boolean;
    readonly pageNumbers: boolean;
    /** Per footer column: a free frame, or null (or no entry) for a column that keeps its computed place. At most as many entries as columns. */
    readonly columnFrames?: readonly (FreeFrame | null)[] | undefined;
    /**
     * Per footer column: the alignment of its lines, or null (or no entry) for the alignment it has without one (left in its place, the anchor
     * side in a free frame). At most as many entries as columns.
     */
    readonly columnAlign?: readonly (FooterAlign | null)[] | undefined;
  };
  readonly followingPages: {
    /** A small logo in the head of the pages after the first. */
    readonly logo: boolean;
  };
  /**
   * Deviations per document kind (ADR-0050 section 6, slice 5): the table columns of that kind (the same rules as the base). Type, colour, letterhead and
   * footer are always the base. A kind without an entry takes the base.
   */
  readonly deviations?: { readonly [kind in DocumentKind]?: DocumentKindDeviation | undefined } | undefined;
  /** What a letter paper (the image files of the layout version) does besides covering the page; absent: followingPages `same`, no statement of the seller. */
  readonly letterPaper?: LetterPaperSettings | undefined;
  /** Further elements: free text fields and images (ADR-0050 slice 6). Absent: none. */
  readonly extras?: readonly Extra[] | undefined;
  /** Guides of the editor (ADR-0050, "As built (guides)"): never printed, only an aid for placing elements. Absent: none. */
  readonly guides?: readonly Guide[] | undefined;
}

/** A guide: `vertical` lies at `atMm` from the left page edge, `horizontal` at `atMm` from the top. The renderer ignores guides. */
export interface Guide {
  readonly axis: 'vertical' | 'horizontal';
  /** Millimetres, in steps of 0.1, inside the page. */
  readonly atMm: number;
}

/** The most guides a layout may carry. */
export const MAX_GUIDES = 50;

/** The most extras a layout may carry. */
export const MAX_EXTRAS = 12;
export const EXTRA_AREAS = ['letterhead', 'footer', 'bodyEnd'] as const;
export type ExtraArea = (typeof EXTRA_AREAS)[number];
export const EXTRA_TEXT_SIZES = ['smaller', 'normal', 'larger'] as const;
export type ExtraTextSize = (typeof EXTRA_TEXT_SIZES)[number];
/** The type size of a text extra in points at the base size 9 (it scales with the base size as running text does). */
export const EXTRA_TEXT_SIZE_PT: Readonly<Record<ExtraTextSize, number>> = { smaller: 7.5, normal: 9, larger: 12 };

/**
 * A free text field or a further image (ADR-0050 slice 6). `id` is a short stable string the editor makes, unique in the layout; the image file of an image
 * extra is not part of the data: the layout version names it (a map from `id` to a stored file), as it names the logo.
 *  - `letterhead` and `footer`: a free frame like the free position of slice 4 (`anchor`, `xMm`, `yMm`, `widthMm`, `maxHeightMm`) inside that area.
 *  - `bodyEnd`: flows after the last block of the body, kept together, on the next page when it does not fit.
 */
export type Extra = { readonly id: string } & ExtraContent & ExtraPlacement;

export type ExtraContent =
  | {
      readonly kind: 'text';
      /** 1 to 500 characters, line breaks allowed; no placeholders: it is the same on every document. Set in the base font, wrapped in the frame, whole lines cut at `maxHeightMm`. */
      readonly text: string;
      readonly size: ExtraTextSize;
      /** The size in points as printed; it takes the place of `size`. */
      readonly sizePt?: number | undefined;
      readonly bold: boolean;
      readonly color: 'text' | 'accent';
      readonly align: HorizontalPlace;
    }
  | {
      /** A PNG or JPEG of the layout version, drawn fitted inside the frame (its ratio kept). */
      readonly kind: 'image';
    };

export type ExtraPlacement =
  | ({ readonly area: 'letterhead' | 'footer' } & FreeFrame)
  | {
      readonly area: 'bodyEnd';
      readonly place: HorizontalPlace;
      readonly widthMm: number;
      readonly maxHeightMm: number;
      /** Space above the element when it follows the body, 0 to 30. */
      readonly spaceAboveMm: number;
    };

/**
 * A letter paper (ADR-0050 slice 6): the person's own stationery as a full-page background image. The image files are not part of the layout data
 * (as the logo is not): a layout version names them (`letterPaperFileId`, `letterPaperFollowingFileId`) and a frozen layout carries the ids. While a
 * first-page image is set the logo, the contact block and the footer are not printed, and this object tells what the paper does besides.
 */
export interface LetterPaperSettings {
  /** The pages after the first: the same image, an image of their own (the second file), or the white page. Absent: `same`. */
  readonly followingPages: 'same' | 'own' | 'none';
  /** The person says that the paper carries the statements of the business (name, address and what the country asks for): they cannot be read from the image. Absent: false. */
  readonly statesSeller: boolean;
}

export interface DocumentKindDeviation {
  readonly table?: { readonly columns: readonly TableColumn[] } | undefined;
}

/** Every schema version there is. A stored layout keeps the version it was written in. */
export type DocumentLayout = DocumentLayoutV1;

/** The kinds of outgoing document the renderer tells apart (named from the printable, see `documentKindOf`). */
export const DOCUMENT_KINDS = ['invoice', 'estimate', 'cancellation', 'advance', 'final'] as const;
export type DocumentKind = (typeof DOCUMENT_KINDS)[number];

/**
 * The effective layout for a kind of document: the base with the deviation of that kind laid over it. Pure, and applied by the renderer from the
 * printable's kind, so a frozen layout keeps its deviations and the same snapshot gives the same bytes. The result carries no `deviations`.
 */
export function layoutForKind(layout: DocumentLayout, kind: DocumentKind): DocumentLayout {
  const { deviations, ...base } = layout;
  const deviation = deviations?.[kind];
  if (deviation?.table === undefined) return deviations === undefined ? layout : base;
  return { ...base, table: { ...base.table, columns: deviation.table.columns } };
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

/** A table with the old columns (`quantity`) in the present ones; any other value is returned as it is. */
function currentTable(table: unknown): unknown {
  if (!isRecord(table) || !Array.isArray(table['columns'])) return table;
  const columns = table['columns'] as unknown[];
  if (!columns.includes('quantity') || columns.includes('quantityUnit')) return table;
  return { ...table, columns: columns.filter((column) => column !== 'unit' && column !== 'vatRate').map((column) => (column === 'quantity' ? 'quantityUnit' : column)) };
}

/**
 * A stored or imported layout with the present table columns, in the base and in every deviation: quantity and unit become one column in the place of the
 * quantity, the tax rate goes. For layouts new documents are drawn with, never for the layout an issued document froze. Takes any data: the check comes after it.
 */
export function withCurrentColumns<T extends object>(layout: T): T {
  const source = layout as Record<string, unknown>;
  const deviations = source['deviations'];
  const info = source['infoBlock'];
  const type = source['type'];
  return {
    ...source,
    // 2026-12-21: a layout stored before has the information block without duplicates of the footer's ids (`sellerIdsOnce`); one that says otherwise keeps it.
    ...(source['schemaVersion'] !== 1 ? {} : info === undefined ? { infoBlock: { sellerIdsOnce: true } } : isRecord(info) && info['sellerIdsOnce'] === undefined ? { infoBlock: { ...info, sellerIdsOnce: true } } : {}),
    // 2026-12-22: the name of a line is bold unless the layout says otherwise.
    ...(source['schemaVersion'] === 1 && isRecord(type) && type['nameBold'] === undefined && { type: { ...type, nameBold: true } }),
    ...(source['table'] !== undefined && { table: currentTable(source['table']) }),
    ...(isRecord(deviations) && {
      deviations: Object.fromEntries(Object.entries(deviations).map(([kind, deviation]) => [kind, isRecord(deviation) && deviation['table'] !== undefined ? { ...deviation, table: currentTable(deviation['table']) } : deviation])),
    }),
  } as T;
}

/** The key of the built-in layout: the look MARIE had before layouts. */
export const MARIE_STANDARD_LAYOUT_KEY = 'marie_standard';

/** The built-in layout "MARIE Standard": the measures the renderer had as constants until 2026-12-11, with the table columns of 2026-12-16. */
export const MARIE_STANDARD_LAYOUT: DocumentLayoutV1 = {
  schemaVersion: 1,
  page: { marginMm: 20 },
  type: { baseFont: 'inter', baseSizePt: 9, accentColor: '#111111', nameBold: true },
  letterhead: {
    logo: { place: 'left', widthMm: 60, heightMm: 20 },
    contact: { visible: true, place: 'right' },
  },
  addressField: { form: 'B', window: 'left', returnAddressLine: true, foldMarks: true },
  infoBlock: { sellerIdsOnce: true },
  table: { columns: ['position', 'description', 'quantityUnit', 'unitPrice', 'amount'] },
  payment: { scanToPayPlace: 'right' },
  footer: {
    columns: [
      [{ field: 'name' }, { field: 'address' }],
      [{ field: 'phone' }, { field: 'email' }, { field: 'web' }],
      [{ field: 'vatId' }, { field: 'taxNumber' }, { field: 'companyRegister' }, { field: 'iban' }, { field: 'bic' }],
    ],
    onEveryPage: true,
    pageNumbers: true,
  },
  followingPages: { logo: false },
};

/**
 * The page of a document whose snapshot has no layout (issued before layouts): the built-in layout with the table it had then. With the two font files of that
 * time it gives the same bytes as before. Never change it.
 */
export const LEGACY_PAGE_LAYOUT: DocumentLayoutV1 = {
  ...MARIE_STANDARD_LAYOUT,
  type: { baseFont: 'inter', baseSizePt: 9, accentColor: '#111111' },
  infoBlock: undefined,
  table: { columns: ['position', 'description', 'quantity', 'unit', 'unitPrice', 'vatRate', 'amount'] },
};

/**
 * Whether the information block prints the business's own VAT id or tax number (`facts` of the renderer, the one place that decides): always, unless the layout
 * says `sellerIdsOnce` and the footer, which is printed (not with a letter paper), already shows that field.
 */
export function infoBlockShowsSellerId(layout: DocumentLayoutV1 | undefined, field: 'vatId' | 'taxNumber', footerPrinted: boolean): boolean {
  if (layout?.infoBlock?.sellerIdsOnce !== true || !footerPrinted) return true;
  return !layout.footer.columns.some((column) => column.some((item) => 'field' in item && item.field === field));
}

/** A statement of the business that must stand on the first page; the country module names them (ADR-0050, section 3). */
export type RequiredSellerStatement = 'name' | 'address' | 'vatId' | 'taxNumber' | 'companyRegister';

/** Why a layout is refused. `path` points into the layout, e.g. `footer.columns.2`. */
export interface LayoutProblem {
  /** An error refuses the layout; a warning is shown and does not. */
  readonly severity: 'error' | 'warning';
  readonly code:
    | 'schema_version_unknown'
    | 'value_out_of_range'
    | 'unknown_value'
    | 'column_missing'
    | 'column_twice'
    | 'places_collide'
    | 'contrast_too_low'
    | 'seller_statement_missing'
    | 'outside_area'
    | 'covers_required'
    | 'elements_overlap'
    | 'content_overflows'
    | 'content_grows'
    | 'letter_paper_ratio'
    | 'letter_paper_following_missing'
    | 'font_style_missing'
    | 'extra_image_missing'
    | 'extra_id_twice';
  readonly path: string;
  /** For `seller_statement_missing`: the statement; for `column_missing` and `column_twice`: the column. */
  readonly subject?: string | undefined;
}
