import { describe, expect, it } from 'vitest';
import { describeRisk, describeScope, negotiateLocale, readTokensCss } from './index.js';

describe('negotiateLocale', () => {
  it('takes the first listed language we speak, by quality, and falls back to German', () => {
    expect(negotiateLocale(undefined)).toBe('de-AT');
    expect(negotiateLocale('')).toBe('de-AT');
    expect(negotiateLocale('en-US,en;q=0.9')).toBe('en');
    expect(negotiateLocale('de-DE,de;q=0.9,en;q=0.8')).toBe('de-AT');
    expect(negotiateLocale('fr-CH, en;q=0.8, de;q=0.9')).toBe('de-AT');
    expect(negotiateLocale('fr, en;q=0.4')).toBe('en');
    expect(negotiateLocale('fr-FR, it;q=0.8')).toBe('de-AT');
    expect(negotiateLocale('en;q=0, de;q=0.1')).toBe('de-AT');
    expect(negotiateLocale('*')).toBe('de-AT');
  });
});

describe('scope and risk wording', () => {
  it('has a title and a sentence in both languages, and says plainly when it knows no wording', () => {
    for (const scope of ['ledger:read', 'ledger:write', 'ledger:post', 'receipts:read', 'receipts:write', 'bank:read', 'bank:write', 'files:read', 'filings:write', 'import:write', 'audit:read']) {
      for (const locale of ['de-AT', 'en'] as const) {
        const words = describeScope(scope, locale);
        expect(words.title).not.toBe(scope);
        expect(words.text.length).toBeGreaterThan(20);
      }
    }
    expect(describeScope('made:up', 'en')).toMatchObject({ title: 'made:up' });
    expect(describeScope('made:up', 'de-AT').text).toContain('noch keine Beschreibung');
    expect(describeRisk('irreversible', 'de-AT').title).toBe('Nicht rückgängig');
    expect(describeRisk('book', 'en').text).toContain('approval');
  });
});

describe('the tokens stylesheet', () => {
  it('is the one design stylesheet, with a light and a dark theme', () => {
    const css = readTokensCss();
    expect(css).toContain('--accent');
    expect(css).toContain('prefers-color-scheme: dark');
  });
});
