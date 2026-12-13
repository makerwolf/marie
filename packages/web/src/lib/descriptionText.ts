/**
 * The description of a line or an item is formatted text (ADR-0054): MARIE's structure, edited by the rich-text field. What the person did not touch goes back
 * to the server as it was loaded. Plain text helpers for places that only list or search a description.
 */
import { normalizeRichText, richTextFromPlain, richTextLength, richTextToPlain, RICH_TEXT_MAX_CHARS, type RichText } from '@marie/richtext/plain';

type Mutable<T> = { -readonly [K in keyof T]: T[K] extends readonly (infer U)[] ? Mutable<U>[] : T[K] extends object ? Mutable<T[K]> : T[K] };

/** The structure as the command API types it (plain JSON, mutable); `RichText` of the package is the read-only twin. */
export type Description = Mutable<RichText>;

export const plainOf = (rich: RichText | null | undefined): string => richTextToPlain(rich);

/** Two descriptions say the same (compared in normal form; none and an empty text are the same). */
export function sameRichText(a: RichText | null | undefined, b: RichText | null | undefined): boolean {
  const key = (value: RichText | null | undefined): string => (value === null || value === undefined ? '' : JSON.stringify(normalizeRichText(value)));
  return key(a) === key(b);
}

/** The structure in normal form, `null` for none. */
export function cleanDescription(rich: RichText | null | undefined): Description | null {
  if (rich === null || rich === undefined) return null;
  const clean = normalizeRichText(rich);
  return clean.blocks.length === 0 ? null : (clean as Description);
}

/** More characters than the server takes (4000 of text). */
export const descriptionTooLong = (rich: RichText | null | undefined): boolean => rich !== null && rich !== undefined && richTextLength(rich) > RICH_TEXT_MAX_CHARS;

/** A description kept in the browser session: the structure, or (before the editor) a plain text with the structure it came from. Whatever is not readable is none. */
export function restoreDescription(entry: { description?: unknown; descriptionBase?: unknown; descriptionRich?: unknown }, text: string): Description | null {
  const value = entry.description;
  if (typeof value === 'object' && value !== null && Array.isArray((value as { blocks?: unknown }).blocks)) return value as Description;
  if (typeof value === 'string') {
    const rich = entry.descriptionRich;
    if (typeof rich === 'object' && rich !== null && Array.isArray((rich as { blocks?: unknown }).blocks) && entry.descriptionBase === text) return rich as Description;
    return cleanDescription(richTextFromPlain(text));
  }
  return null;
}
