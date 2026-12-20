import { describe, expect, it } from 'vitest';
import { strongWinner, type StrongFit } from './strong-winner.js';

const fit = (step: number, days: number): StrongFit => ({ step, reasons: [{ code: 'date_distance', days }] });

describe('strongWinner (the rule of strongView in the web app)', () => {
  it('is none without a strong candidate', () => {
    expect(strongWinner({ group: false })).toBeNull();
  });

  it('a single document alone, and the collective payment beats it', () => {
    expect(strongWinner({ group: false, single: fit(1, 2) })).toBe('document');
    expect(strongWinner({ group: true, single: fit(1, 2) })).toBe('settlement');
  });

  it('the entry wins by number against everything', () => {
    expect(strongWinner({ entry: fit(1, 20), group: false, single: fit(1, 2) })).toBe('entry');
    expect(strongWinner({ entry: fit(1, 20), group: true, single: fit(1, 2) })).toBe('entry');
  });

  it('the entry wins by name or IBAN when it fits at least as well as the document', () => {
    expect(strongWinner({ entry: fit(4, 3), group: false, single: fit(4, 10) })).toBe('entry');
    expect(strongWinner({ entry: fit(4, 3), group: false, single: fit(3, 3) })).toBe('entry');
    expect(strongWinner({ entry: fit(4, 3), group: false })).toBe('entry');
  });

  it('does not hide a better document, nor a collective payment, with last month\'s entry', () => {
    expect(strongWinner({ entry: fit(4, 30), group: false, single: fit(1, 2) })).toBe('document');
    expect(strongWinner({ entry: fit(4, 30), group: false, single: fit(4, 2) })).toBe('document');
    expect(strongWinner({ entry: fit(4, 1), group: true })).toBe('settlement');
  });

  it('a date in the text counts as the day itself', () => {
    const written: StrongFit = { step: 5, reasons: [{ code: 'date_in_remittance' }] };
    expect(strongWinner({ entry: written, group: false, single: fit(4, 1) })).toBe('entry');
  });
});
