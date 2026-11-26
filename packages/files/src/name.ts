/** The longest stored file name, in characters (code points). */
export const MAX_FILE_NAME_LENGTH = 200;

/**
 * The original file name is metadata for humans, never a path and never
 * trusted: directories are cut off, control and invisible formatting
 * characters (which can reverse the displayed order, as in "invoice‮fdp.exe")
 * are stripped, whitespace is collapsed, leading dots are dropped, and the
 * length is limited. The result is never empty.
 */
export function sanitizeFileName(name: string): string {
  let clean = name.normalize('NFC');
  const slash = Math.max(clean.lastIndexOf('/'), clean.lastIndexOf('\\'));
  clean = clean.slice(slash + 1);
  // Control (Cc), format (Cf: bidi overrides, zero-width), unassigned and private use, line and paragraph separators.
  clean = clean.replace(/[\p{Cc}\p{Cf}\p{Cn}\p{Co}\p{Zl}\p{Zp}]/gu, '');
  clean = clean.replace(/\s+/gu, ' ').trim().replace(/^\.+/u, '').trim();
  const characters = [...clean];
  if (characters.length > MAX_FILE_NAME_LENGTH) clean = characters.slice(0, MAX_FILE_NAME_LENGTH).join('').trim();
  return clean === '' ? 'unnamed' : clean;
}
