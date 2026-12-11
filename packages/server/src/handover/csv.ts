import { csvField, plainAmount, type RegisterLocale } from '@marie/ledger';

export type { RegisterLocale as HandoverLocale };

/** The conventions of the asset register export: UTF-8 with a byte order mark, semicolon, CRLF, decimal comma in German and dot in English. */
export function renderCsv(rows: readonly (readonly string[])[]): string {
  return `﻿${rows.map((fields) => fields.map(csvField).join(';')).join('\r\n')}\r\n`;
}

export const amount = (minor: number | null, locale: RegisterLocale): string => (minor === null ? '' : plainAmount(minor, locale));

export function localeOf(organizationLocale: string): RegisterLocale {
  return organizationLocale.toLowerCase().startsWith('de') ? 'de' : 'en';
}

/** A file name made safe for an archive path: no separators or control characters, no leading dots, a bounded length that keeps the extension. */
export function safeName(name: string, max = 120): string {
  let cleaned = name
    .normalize('NFC')
    // eslint-disable-next-line no-control-regex
    .replace(/[\\/:*?"<>|\u0000-\u001f\u007f]/gu, '_')
    .replace(/\s+/gu, '_')
    .replace(/^\.+/u, '_')
    .replace(/_{2,}/gu, '_');
  if (cleaned === '' || cleaned === '_') cleaned = 'file';
  if (cleaned.length <= max) return cleaned;
  const dot = cleaned.lastIndexOf('.');
  const extension = dot > 0 && cleaned.length - dot <= 12 ? cleaned.slice(dot) : '';
  return `${cleaned.slice(0, max - extension.length)}${extension}`;
}

/** Makes paths unique ignoring case: a second `a.pdf` becomes `a-2.pdf`. */
export class PathNamer {
  readonly #used = new Set<string>();

  unique(directory: string, fileName: string): string {
    const dot = fileName.lastIndexOf('.');
    const base = dot > 0 ? fileName.slice(0, dot) : fileName;
    const extension = dot > 0 ? fileName.slice(dot) : '';
    for (let n = 1; ; n += 1) {
      const path = `${directory}/${n === 1 ? base : `${base}-${n}`}${extension}`;
      if (!this.#used.has(path.toLowerCase())) {
        this.#used.add(path.toLowerCase());
        return path;
      }
    }
  }

  reserve(path: string): void {
    this.#used.add(path.toLowerCase());
  }
}
