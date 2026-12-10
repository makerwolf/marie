import { describe, expect, it } from 'vitest';
import { foldBankSearch } from './memory.js';

describe('in-memory search folding (as the database `unaccent`)', () => {
  it('folds case, accents and sharp s', () => {
    expect(foldBankSearch('Müller Straße')).toBe('muller strasse');
    expect(foldBankSearch('STRASSE')).toBe(foldBankSearch('Straße'));
    expect(foldBankSearch('Größe')).toContain('grosse');
  });
});
