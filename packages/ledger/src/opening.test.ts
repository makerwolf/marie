import { describe, expect, it } from 'vitest';
import { carryOverDate } from './opening.js';

describe('the carry-over date (ADR-0027, section 1)', () => {
  it('is 1 January of the year after the last closed year when an imported year is open', () => {
    expect(carryOverDate({ cutoverDate: '2026-09-01', closedThroughYear: 2024, firstImportedYear: 2022 })).toBe('2025-01-01');
    expect(carryOverDate({ cutoverDate: '2026-01-01', closedThroughYear: 2024, firstImportedYear: 2022 })).toBe('2025-01-01');
  });

  it('is the cut-over date when every imported year is closed', () => {
    expect(carryOverDate({ cutoverDate: '2026-01-01', closedThroughYear: 2025, firstImportedYear: 2022 })).toBe('2026-01-01');
    // A cut-over inside the last imported year, which is closed: the cut-over date still starts the books of MARIE.
    expect(carryOverDate({ cutoverDate: '2026-09-01', closedThroughYear: 2026, firstImportedYear: 2022 })).toBe('2026-09-01');
    expect(carryOverDate({ cutoverDate: '2026-01-01', closedThroughYear: 2030, firstImportedYear: null })).toBe('2026-01-01');
  });

  it('is 1 January of the first imported year when no year is closed', () => {
    expect(carryOverDate({ cutoverDate: '2026-09-01', closedThroughYear: null, firstImportedYear: 2025 })).toBe('2025-01-01');
  });

  it('falls back to the cut-over date when nothing was imported and no year is closed', () => {
    expect(carryOverDate({ cutoverDate: '2026-01-01', closedThroughYear: null, firstImportedYear: null })).toBe('2026-01-01');
  });
});
