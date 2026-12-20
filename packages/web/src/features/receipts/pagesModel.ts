/**
 * The question before files go to the queue (ADR-0065 section 6): when is it asked, which files can be pages. Pure functions over `File`s.
 */

/** A receipt holds up to 20 files. */
export const MAX_PAGES = 20;

export type PageKind = 'pdf' | 'image';

/** PDF, JPEG or PNG, judged by the type the browser reports, else by the ending of the name (a phone may report none). */
export function pageKindOf(file: Pick<File, 'name' | 'type'>): PageKind | undefined {
  const type = file.type.toLowerCase();
  if (type === 'application/pdf') return 'pdf';
  if (type === 'image/jpeg' || type === 'image/png') return 'image';
  if (type !== '' && type !== 'application/octet-stream') return undefined;
  const name = file.name.toLowerCase();
  if (name.endsWith('.pdf')) return 'pdf';
  if (/\.(jpe?g|png)$/u.test(name)) return 'image';
  return undefined;
}

/**
 * Whether the person is asked: two to twenty files that can all be pages, or one photo on a device used with the finger (a phone camera hands over one photo at a time).
 * Anything else goes to the queue as it did before.
 */
export function asksAboutPages(files: readonly Pick<File, 'name' | 'type'>[], touch: boolean): boolean {
  if (files.length >= 2 && files.length <= MAX_PAGES) return files.every((file) => pageKindOf(file) !== undefined);
  return files.length === 1 && touch && pageKindOf(files[0] as File) === 'image';
}

/** A device used with the finger: the primary pointer is coarse. */
export function usesTouch(): boolean {
  return typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia('(pointer: coarse)').matches;
}
