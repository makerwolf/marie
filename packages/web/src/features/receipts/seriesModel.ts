import type { CommandOutput } from '../../api/client';

export type SeriesListItem = CommandOutput<'receipt_series.list'>['series'][number];
export type SeriesDetail = CommandOutput<'receipt_series.get'>;

/** The message key that words an interval in whole months; "every N months" takes the number as `count`. */
export function intervalKey(months: number): 'monthly' | 'quarterly' | 'half_yearly' | 'yearly' | 'every' {
  switch (months) {
    case 1:
      return 'monthly';
    case 3:
      return 'quarterly';
    case 6:
      return 'half_yearly';
    case 12:
      return 'yearly';
    default:
      return 'every';
  }
}

/** The bytes of a base64 text (the document of a series comes through a command, not through the file endpoint). */
export function bytesOfBase64(text: string): ArrayBuffer {
  const binary = atob(text);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return bytes.buffer;
}
