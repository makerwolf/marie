import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { importDe } from '../../i18n/messages-import-de';
import { importEn } from '../../i18n/messages-import-en';

/**
 * The web package does not import the import module, so the codes are read from its source text: every line of `REASONS`
 * in `packages/import-sevdesk/src/reasons.ts` has the shape `  <code>: { disposition: ...`.
 */
function reasonCodes(): string[] {
  // vitest runs from the repository root or from `packages/web`
  const path = ['packages/import-sevdesk/src/reasons.ts', '../import-sevdesk/src/reasons.ts'].map((candidate) => resolve(process.cwd(), candidate)).find((candidate) => existsSync(candidate));
  if (path === undefined) throw new Error('reasons.ts of the import module not found');
  const source = readFileSync(path, 'utf8');
  const start = source.indexOf('export const REASONS');
  const end = source.indexOf('} as const', start);
  return [...source.slice(start, end).matchAll(/^ {2}(\w+): \{ disposition:/gmu)].map((match) => match[1] as string);
}

describe('import: reason sentences', () => {
  it('finds the codes of the import module', () => {
    expect(reasonCodes().length).toBeGreaterThan(150);
  });

  it('every reason code has a German and an English sentence', () => {
    const german = importDe as Record<string, string>;
    const english = importEn as Record<string, string>;
    const missingDe = reasonCodes().filter((code) => !((`import.reason.${code}`) in german));
    const missingEn = reasonCodes().filter((code) => !((`import.reason.${code}`) in english));
    expect(missingDe, 'without a German sentence').toEqual([]);
    expect(missingEn, 'without an English sentence').toEqual([]);
  });

  it('a sentence says no internal word', () => {
    for (const code of reasonCodes()) {
      for (const text of [(importDe as Record<string, string>)[`import.reason.${code}`], (importEn as Record<string, string>)[`import.reason.${code}`]]) {
        expect(text, code).not.toMatch(/ADR-\d|Count:|\b(?:bank_transaction|receipt|asset|journal|import_draft)\.[a-z_]+/u);
      }
    }
  });
});
