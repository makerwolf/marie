import { describe, expect, it } from 'vitest';
import { foldInvoicingSearch } from './memory.js';

describe('in-memory search folding (as the database `unaccent`)', () => {
  it('folds case, accents and sharp s', () => {
    expect(foldInvoicingSearch('Müller Straße')).toBe('muller strasse');
    expect(foldInvoicingSearch('STRASSE')).toBe(foldInvoicingSearch('Straße'));
    expect(foldInvoicingSearch('Größe')).toContain('grosse');
  });
});
