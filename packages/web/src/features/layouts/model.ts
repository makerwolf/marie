/** The layout data as the editor holds it, and the small pure helpers of the editor. The server decides what is valid; nothing here repeats its checks. */
import type { CommandOutput } from '../../api/client';
import type { Translator } from '../../i18n';

export type Place = 'left' | 'center' | 'right';
export type Side = 'left' | 'right';
export type FooterItem = { readonly field: string } | { readonly text: string };

/** `DocumentLayoutV1` of the server (packages/einvoice), written out here because the web app does not import that package. */
export interface Layout {
  readonly schemaVersion: 1;
  readonly page: { readonly marginMm: number };
  readonly type: { readonly baseFont: string; readonly headingFont?: string | undefined; readonly baseSizePt: number; readonly accentColor: string };
  readonly letterhead: {
    readonly logo: { readonly place: Place; readonly widthMm: number; readonly heightMm: number };
    readonly contact: { readonly visible: boolean; readonly place: Place };
  };
  readonly addressField: { readonly form: 'A' | 'B'; readonly window: Side; readonly returnAddressLine: boolean; readonly foldMarks: boolean };
  readonly table: { readonly columns: readonly string[] };
  readonly payment: { readonly scanToPayPlace: Side };
  readonly footer: { readonly columns: readonly (readonly FooterItem[])[]; readonly onEveryPage: boolean; readonly pageNumbers: boolean };
  readonly followingPages: { readonly logo: boolean };
}

export type LayoutSummary = CommandOutput<'layout.list'>['layouts'][number];
export type LayoutDetail = CommandOutput<'layout.get'>;
export type LayoutOptions = CommandOutput<'layout.options'>;
export type Problem = CommandOutput<'layout.preview'>['problems'][number];
export type PageFrame = CommandOutput<'layout.preview'>['frames'][number];

/** What the editor changes: the layout data and its logo (a stored file id, or none). */
export interface Working {
  readonly layout: Layout;
  readonly logoFileId: string | null;
}

/** The server sends the data of schema version 1 as an open object; this is the one place that says what it is. */
export const asLayout = (data: Record<string, unknown>): Layout => data as unknown as Layout;
export const layoutData = (layout: Layout): Record<string, unknown> => layout as unknown as Record<string, unknown>;

export const sameWorking = (left: Working, right: Working): boolean => left.logoFileId === right.logoFileId && JSON.stringify(left.layout) === JSON.stringify(right.layout);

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
  for (let length = parts.length; length > 0; length -= 1) {
    const key = `layouts.path.${parts.slice(0, length).join('.')}`;
    if (i18n.has(key)) return i18n.t(key);
  }
  return i18n.t('layouts.path.other');
}

/** A problem of the server's check in words. A required statement has a sentence of its own. */
export function problemWords(problem: Problem, i18n: Translator): string {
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
    case 'seller_statement_missing': {
      const key = `layouts.problem.seller_statement_missing.${subject}`;
      return i18n.has(key) ? t(key) : t('layouts.problem.seller_statement_missing.other', { subject });
    }
    default:
      return `${problem.code} (${problem.path})`;
  }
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
