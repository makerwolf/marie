/** The layout data as the editor holds it, and the small pure helpers of the editor. The server decides what is valid; nothing here repeats its checks. */
import type { CommandOutput } from '../../api/client';
import type { Translator } from '../../i18n';

export type Place = 'left' | 'center' | 'right';
export type Side = 'left' | 'right';
export type FooterItem = { readonly field: string } | { readonly text: string };
/** A free position (anchor side, distances in mm) and a free frame (the same, with width and largest height); see ADR-0050 slice 4. */
export interface FreePoint {
  readonly anchor: Side;
  readonly xMm: number;
  readonly yMm: number;
}
export interface FreeFrame extends FreePoint {
  readonly widthMm: number;
  readonly maxHeightMm: number;
}

/** `DocumentLayoutV1` of the server (packages/einvoice), written out here because the web app does not import that package. */
export type ColumnAlign = 'left' | 'center' | 'right';

export interface Layout {
  readonly schemaVersion: 1;
  readonly page: { readonly marginMm: number };
  readonly type: { readonly baseFont: string; readonly headingFont?: string | undefined; readonly baseSizePt: number; readonly accentColor: string; readonly nameBold?: boolean | undefined; /** The type size of single blocks in points, as printed; a block without one follows the base size. */ readonly sizes?: Readonly<Record<string, number>> };
  readonly letterhead: {
    readonly logo: { readonly place: Place; readonly widthMm: number; readonly heightMm: number; readonly free?: FreePoint };
    readonly contact: { readonly visible: boolean; readonly place: Place; readonly free?: FreeFrame };
  };
  readonly addressField: { readonly form: 'A' | 'B'; readonly window: Side; readonly returnAddressLine: boolean; readonly foldMarks: boolean; readonly contactPerson?: boolean };
  /** The block with the number and the dates; absent: in its place, captions above the values. */
  readonly infoBlock?: InfoBlock;
  readonly table: { readonly columns: readonly string[] };
  readonly payment: { readonly scanToPayPlace: Side };
  readonly footer: { readonly columns: readonly (readonly FooterItem[])[]; readonly columnFrames?: readonly (FreeFrame | null)[]; readonly columnAlign?: readonly (ColumnAlign | null)[]; readonly onEveryPage: boolean; readonly pageNumbers: boolean };
  readonly followingPages: { readonly logo: boolean };
  /** Per document kind (invoice, estimate, cancellation, advance, final): the table columns that differ from the base (ADR-0050 slice 5). */
  readonly deviations?: Readonly<Record<string, { readonly table?: { readonly columns: readonly string[] } }>>;
  /** What a letter paper does besides covering the page (ADR-0050 slice 6); absent: the same image on the following pages, no statement of the seller. */
  readonly letterPaper?: LetterPaper;
  /** Free text fields and further images (ADR-0050 slice 6); absent: none. */
  readonly extras?: readonly Extra[];
  /** Guides of the editor (never printed); absent: none. */
  readonly guides?: readonly Guide[];
}

export type InfoArrangement = 'above' | 'beside' | 'spread';
export type InfoVerticalAlign = 'top' | 'bottom';
export interface InfoBlock {
  readonly arrangement?: InfoArrangement;
  /** Absent: `top`. */
  readonly verticalAlign?: InfoVerticalAlign;
  /** The size of the small caption in points as printed (`above` and `beside`); absent: it follows the size of the block. */
  readonly captionSizePt?: number;
  readonly free?: FreeFrame;
  /** "Ihre Referenz" (ADR-0071); absent: printed. */
  readonly buyerReference?: boolean;
}

/** The layout with a change of the information block; an object without any setting is left out, so a layout set back is the one it was. */
export function withInfoBlock(layout: Layout, change: { arrangement?: InfoArrangement | undefined; captionSizePt?: number | undefined; free?: FreeFrame | undefined; buyerReference?: boolean | undefined; verticalAlign?: InfoVerticalAlign | undefined }): Layout {
  const { infoBlock, ...rest } = layout;
  const { arrangement, captionSizePt, free, buyerReference, verticalAlign, ...others } = { ...infoBlock, ...change };
  const next: InfoBlock = { ...others, ...(buyerReference === false && { buyerReference }), ...(arrangement !== undefined && arrangement !== 'above' && { arrangement }), ...(captionSizePt !== undefined && { captionSizePt }), ...(free !== undefined && { free }), ...(verticalAlign === 'bottom' && { verticalAlign }) };
  return Object.keys(next).length === 0 ? rest : { ...rest, infoBlock: next };
}

/** The layout with the type size of a block set, or taken back (undefined: the block follows the base size again). */
export function withBlockSize(layout: Layout, block: string, sizePt: number | undefined): Layout {
  const { sizes, ...type } = layout.type;
  const others = Object.fromEntries(Object.entries(sizes ?? {}).filter(([key]) => key !== block));
  const next = sizePt === undefined ? others : { ...others, [block]: sizePt };
  return { ...layout, type: Object.keys(next).length === 0 ? type : { ...type, sizes: next } };
}

/** The size a block has when it follows the base size: in proportion to the size it has at 9 points. */
export const followedSize = (standardPt: number, baseSizePt: number): number => Math.round(((standardPt * baseSizePt) / 9) * 10) / 10;

/** The points of the sizes an older text extra names, at the base size 9. */
const EXTRA_SIZE_PT: Readonly<Record<ExtraSize, number>> = { smaller: 7.5, normal: 9, larger: 12 };
export const extraSizePt = (extra: Extra, baseSizePt: number): number => extra.sizePt ?? followedSize(EXTRA_SIZE_PT[extra.size ?? 'normal'], baseSizePt);

export type ExtraArea = 'letterhead' | 'footer' | 'bodyEnd';
export type ExtraSize = 'smaller' | 'normal' | 'larger';
/** A free text field or a further image; the fields of its area are the ones of a free frame (letterhead, footer) or of the end of the body. */
export type Extra = {
  readonly id: string;
  readonly area: ExtraArea;
  readonly kind: 'text' | 'image';
  /** Letterhead and footer: a free frame. */
  readonly anchor?: Side;
  readonly xMm?: number;
  readonly yMm?: number;
  /** Letterhead, footer and the end of the body. */
  readonly widthMm: number;
  readonly maxHeightMm: number;
  /** The end of the body. */
  readonly place?: Place;
  readonly spaceAboveMm?: number;
  /** Text. */
  readonly text?: string;
  readonly size?: ExtraSize;
  /** Points as printed; takes the place of `size`. */
  readonly sizePt?: number;
  readonly bold?: boolean;
  readonly color?: 'text' | 'accent';
  readonly align?: Place;
};

/** The id of the heading of an extra's card in the panel: a click on its frame in the preview jumps here. */
export const extraHeadingId = (id: string): string => `layout-extra-${id}`;

/** The extras of a layout (none when it has none). */
export const extrasOf = (layout: Layout): readonly Extra[] => layout.extras ?? [];

/** The layout with these extras; the key is left out for an empty list, so a layout that never had extras stays as it was. */
export function withExtras(layout: Layout, extras: readonly Extra[]): Layout {
  const { extras: _drop, ...rest } = layout;
  return extras.length === 0 ? rest : { ...rest, extras };
}

/** The id a new extra gets: short, and not used in the layout. */
export function nextExtraId(layout: Layout): string {
  const used = new Set(extrasOf(layout).map((extra) => extra.id));
  for (let n = 1; ; n += 1) if (!used.has(`e${n}`)) return `e${n}`;
}

/** An extra of the layout as a free frame (letterhead, footer), or undefined for one at the end of the body. */
export function extraFrameOf(extra: Extra): FreeFrame | undefined {
  return extra.area === 'bodyEnd' || extra.anchor === undefined || extra.xMm === undefined || extra.yMm === undefined ? undefined : { anchor: extra.anchor, xMm: extra.xMm, yMm: extra.yMm, widthMm: extra.widthMm, maxHeightMm: extra.maxHeightMm };
}

/** The extra with its image file taken out of a map of the image files: the working copy keeps the map aligned with the extras. */
export function alignedImages(extras: readonly Extra[], map: Readonly<Record<string, string>>): Record<string, string> {
  const imageIds = new Set(extras.filter((extra) => extra.kind === 'image').map((extra) => extra.id));
  return Object.fromEntries(Object.entries(map).filter(([id]) => imageIds.has(id)));
}

export type FollowingPages = 'same' | 'own' | 'none';
export interface LetterPaper {
  readonly followingPages: FollowingPages;
  readonly statesSeller: boolean;
}

/** The settings of the letter paper with their defaults. */
export const paperSettings = (layout: Layout): LetterPaper => ({ followingPages: layout.letterPaper?.followingPages ?? 'same', statesSeller: layout.letterPaper?.statesSeller ?? false });
/** The layout with new letter paper settings (written out as a whole object). */
export const withPaperSettings = (layout: Layout, change: Partial<LetterPaper>): Layout => ({ ...layout, letterPaper: { ...paperSettings(layout), ...change } });

export type LayoutSummary = CommandOutput<'layout.list'>['layouts'][number];
export type LayoutDetail = CommandOutput<'layout.get'>;
export type LayoutOptions = CommandOutput<'layout.options'>;
export type Problem = CommandOutput<'layout.preview'>['problems'][number];
export type PageFrame = CommandOutput<'layout.preview'>['frames'][number];
export type Area = { readonly xMm: number; readonly yMm: number; readonly widthMm: number; readonly heightMm: number };

export const errorsOf = (problems: readonly Problem[]): Problem[] => problems.filter((problem) => problem.severity !== 'warning');
export const warningsOf = (problems: readonly Problem[]): Problem[] => problems.filter((problem) => problem.severity === 'warning');

/** The columns a document kind deviates to, or undefined when the kind follows the base layout. */
export const deviationColumns = (layout: Layout, kind: string): readonly string[] | undefined => layout.deviations?.[kind]?.table?.columns;

/** The layout with the columns of one kind set (a list) or taken back (undefined); an empty `deviations` object is removed. */
export function withDeviation(layout: Layout, kind: string, columns: readonly string[] | undefined): Layout {
  const { deviations, ...rest } = layout;
  const others = Object.fromEntries(Object.entries(deviations ?? {}).filter(([key]) => key !== kind));
  const next = columns === undefined ? others : { ...others, [kind]: { table: { columns } } };
  return Object.keys(next).length === 0 ? rest : { ...rest, deviations: next };
}

/** The frame of a footer column, or null for a column that has its place. */
export const columnFrameOf = (footer: Layout['footer'], index: number): FreeFrame | null => footer.columnFrames?.[index] ?? null;

/**
 * The footer with new column frames, one per column (padded with null). Without any free column the key is left out, so a layout
 * that never had free columns stays as it was.
 */
export function withColumnFrames(footer: Layout['footer'], frames: readonly (FreeFrame | null)[]): Layout['footer'] {
  const { columnFrames: _drop, ...rest } = footer;
  const padded = footer.columns.map((_, index) => frames[index] ?? null);
  return padded.every((frame) => frame === null) ? rest : { ...rest, columnFrames: padded };
}

/** The alignment a column is printed with: the chosen one, else left in its place and the anchor side in a free frame. */
export const columnAlignOf = (footer: Layout['footer'], index: number): ColumnAlign => footer.columnAlign?.[index] ?? columnFrameOf(footer, index)?.anchor ?? 'left';

/** The footer with new column alignments, one per column (padded with null). Without any chosen one the key is left out. */
export function withColumnAligns(footer: Layout['footer'], aligns: readonly (ColumnAlign | null)[]): Layout['footer'] {
  const { columnAlign: _drop, ...rest } = footer;
  const padded = footer.columns.map((_, index) => aligns[index] ?? null);
  return padded.every((align) => align === null) ? rest : { ...rest, columnAlign: padded };
}

/** The footer with new columns, their frames and alignments carried along: `order` says, per new column, which old column it was (undefined: a new, empty one). */
export function withColumns(footer: Layout['footer'], columns: Layout['footer']['columns'], order: readonly (number | undefined)[]): Layout['footer'] {
  const frames = order.map((from) => (from === undefined ? null : columnFrameOf(footer, from)));
  const aligns = order.map((from) => (from === undefined ? null : (footer.columnAlign?.[from] ?? null)));
  return withColumnAligns(withColumnFrames({ ...footer, columns }, frames), aligns);
}

/** What the editor changes: the layout data and its files (stored file ids, or none): the logo and the letter paper of the first and of the following pages. */
export interface Working {
  readonly layout: Layout;
  readonly logoFileId: string | null;
  readonly letterPaperFileId: string | null;
  readonly letterPaperFollowingFileId: string | null;
  /** The image file of each image extra, by the extra's id. */
  readonly extraImageFileIds: Readonly<Record<string, string>>;
}

/** The files of a layout as the server sends them, for the working copy. */
export const workingOf = (detail: Pick<LayoutDetail, 'layout' | 'logoFileId' | 'letterPaperFileId' | 'letterPaperFollowingFileId' | 'extraImageFileIds'>): Working => ({
  layout: asLayout(detail.layout),
  logoFileId: detail.logoFileId,
  letterPaperFileId: detail.letterPaperFileId,
  letterPaperFollowingFileId: detail.letterPaperFollowingFileId,
  extraImageFileIds: detail.extraImageFileIds,
});

/** The server sends the data of schema version 1 as an open object; this is the one place that says what it is. */
export const asLayout = (data: Record<string, unknown>): Layout => data as unknown as Layout;
/** The data to send: an empty `deviations` object (and a kind without columns) is left out. */
export function layoutData(layout: Layout): Record<string, unknown> {
  const kept = Object.entries(layout.deviations ?? {}).filter(([, deviation]) => deviation.table !== undefined);
  const { deviations: _drop, ...rest } = layout;
  return (kept.length === 0 ? rest : { ...rest, deviations: Object.fromEntries(kept) }) as unknown as Record<string, unknown>;
}

/** JSON with the keys of every object sorted, so two layouts that differ only in key order (a size taken back and set again) are equal. */
function canonical(value: unknown): string {
  return JSON.stringify(value, (_key, inner: unknown) =>
    inner !== null && typeof inner === 'object' && !Array.isArray(inner) ? Object.fromEntries(Object.entries(inner).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) : inner,
  );
}

export const sameWorking = (left: Working, right: Working): boolean =>
  left.logoFileId === right.logoFileId &&
  left.letterPaperFileId === right.letterPaperFileId &&
  left.letterPaperFollowingFileId === right.letterPaperFollowingFileId &&
  canonical(left.extraImageFileIds) === canonical(right.extraImageFileIds) &&
  canonical(left.layout) === canonical(right.layout);

/** Moves the item at `index` by `delta` places (up or down); returns the list itself when it cannot move. */
export function moved<T>(list: readonly T[], index: number, delta: -1 | 1): readonly T[] {
  const target = index + delta;
  if (index < 0 || index >= list.length || target < 0 || target >= list.length) return list;
  const next = [...list];
  const [item] = next.splice(index, 1);
  next.splice(target, 0, item as T);
  return next;
}

/** The WCAG contrast ratio of `#rrggbb` against white (for showing it; the server refuses a colour that is too pale). */
export function contrastOnWhite(color: string): number | undefined {
  if (!/^#[0-9a-fA-F]{6}$/u.test(color)) return undefined;
  const channel = (offset: number): number => {
    const value = Number.parseInt(color.slice(offset, offset + 2), 16) / 255;
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  };
  const luminance = 0.2126 * channel(1) + 0.7152 * channel(3) + 0.0722 * channel(5);
  return 1.05 / (luminance + 0.05);
}

/** The words for a path of a problem: the longest known prefix (`footer.columns.2.1` is "Fußzeile"). */
export function pathWords(path: string, i18n: Translator): string {
  const parts = path.split('.');
  // `deviations.<kind>.table.columns...`: the kind is named.
  if (parts[0] === 'deviations' && parts[1] !== undefined) {
    const kind = kindName(parts[1], i18n);
    return i18n.t('layouts.path.deviation', { kind });
  }
  // `extras.<index>.<field>`: the number of the element and the field.
  if (parts[0] === 'extras' && parts[1] !== undefined && /^\d+$/u.test(parts[1])) {
    const n = Number(parts[1]) + 1;
    const field = parts[2] === undefined ? undefined : `layouts.path.extraField.${parts[2]}`;
    return field !== undefined && i18n.has(field) ? i18n.t('layouts.path.extraIn', { n, field: i18n.t(field) }) : i18n.t('layouts.path.extra', { n });
  }
  for (let length = parts.length; length > 0; length -= 1) {
    const key = `layouts.path.${parts.slice(0, length).join('.')}`;
    if (i18n.has(key)) return i18n.t(key);
  }
  return i18n.t('layouts.path.other');
}

/** A problem of the server's check in words. A required statement has a sentence of its own. */
export function problemWords(problem: Problem, i18n: Translator): string {
  const text = problemText(problem, i18n);
  const parts = problem.path.split('.');
  // A problem of a deviation names the document kind (paths of `value_out_of_range` and `unknown_value` already do through `pathWords`).
  if (parts[0] !== 'deviations' || parts[1] === undefined || (problem.code !== 'column_missing' && problem.code !== 'column_twice')) return text;
  return i18n.t('layouts.problem.inKind', { text, kind: kindName(parts[1], i18n) });
}

function problemText(problem: Problem, i18n: Translator): string {
  const { t } = i18n;
  const subject = problem.subject ?? '';
  switch (problem.code) {
    case 'schema_version_unknown':
      return t('layouts.problem.schema_version_unknown');
    case 'value_out_of_range':
      return t('layouts.problem.value_out_of_range', { where: pathWords(problem.path, i18n) });
    case 'unknown_value':
      return t('layouts.problem.unknown_value', { where: pathWords(problem.path, i18n) });
    case 'column_missing':
      return t('layouts.problem.column_missing', { subject: columnName(subject, i18n) });
    case 'column_twice':
      return t('layouts.problem.column_twice', { subject: columnName(subject, i18n) });
    case 'places_collide':
      return t('layouts.problem.places_collide');
    case 'contrast_too_low':
      return t('layouts.problem.contrast_too_low');
    case 'outside_area':
      return t(subject === 'infoBlock' ? 'layouts.problem.outside_area_info' : 'layouts.problem.outside_area');
    case 'covers_required':
      return t(subject === 'infoBlock+addressField' ? 'layouts.problem.info_in_window' : subject.split('+').includes('infoBlock') ? 'layouts.problem.info_covered' : 'layouts.problem.covers_required');
    case 'elements_overlap':
      return t('layouts.problem.elements_overlap');
    case 'content_overflows':
      return t(subject.startsWith('extra.') ? 'layouts.problem.content_overflows_extra' : 'layouts.problem.content_overflows');
    case 'content_grows':
      return t('layouts.problem.content_grows');
    case 'letter_paper_ratio':
      return t(subject === 'following' ? 'layouts.problem.letter_paper_ratio_following' : 'layouts.problem.letter_paper_ratio');
    case 'letter_paper_following_missing':
      return t('layouts.problem.letter_paper_following_missing');
    case 'extra_image_missing':
      return t('layouts.problem.extra_image_missing');
    case 'extra_id_twice':
      return t('layouts.problem.extra_id_twice');
    case 'font_style_missing':
      return t('layouts.problem.font_style_missing', { where: pathWords(problem.path, i18n) });
    case 'seller_statement_missing': {
      if (problem.path === 'letterPaper.statesSeller') return t('layouts.problem.paper_seller_missing', { subject: footerFieldName(subject, i18n) });
      const key = `layouts.problem.seller_statement_missing.${subject}`;
      return i18n.has(key) ? t(key) : t('layouts.problem.seller_statement_missing.other', { subject });
    }
    default:
      return `${problem.code} (${problem.path})`;
  }
}

/** The name of a document kind (Rechnung, Angebot, …). */
export function kindName(id: string, i18n: Translator): string {
  const key = `layouts.kind.${id}`;
  return i18n.has(key) ? i18n.t(key) : id;
}

export function columnName(id: string, i18n: Translator): string {
  const key = `layouts.table.column.${id}`;
  return i18n.has(key) ? i18n.t(key) : id;
}

export function footerFieldName(id: string, i18n: Translator): string {
  const key = `layouts.footer.field.${id}`;
  return i18n.has(key) ? i18n.t(key) : id;
}

/** The problem that belongs to exactly this field, if any (a problem deeper below it, such as an item of the footer, counts for the group). */
export function problemAt(problems: readonly Problem[], path: string): Problem | undefined {
  return problems.find((problem) => problem.path === path);
}

/** The bytes of a PDF that the server sends as base64. */
export function bytesOfBase64(base64: string): ArrayBuffer {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return bytes.buffer;
}

/** A guide of the editor (ADR-0050, guides): never printed. `vertical` lies `atMm` from the left page edge, `horizontal` from the top. */
export interface Guide {
  readonly axis: 'vertical' | 'horizontal';
  readonly atMm: number;
}

/** The guides of a layout (none when it has none). */
export const guidesOf = (layout: Layout): readonly Guide[] => layout.guides ?? [];

/** The layout with these guides; the key is left out for an empty list, so removing the last one equals the saved state again. */
export function withGuides(layout: Layout, guides: readonly Guide[]): Layout {
  const { guides: _drop, ...rest } = layout;
  return guides.length === 0 ? rest : { ...rest, guides };
}
