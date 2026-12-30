import { describe, expect, it } from 'vitest';
import { isClearProposal, type ClearInput } from './clear-proposal.js';

const clear: ClearInput = { winner: 'document', step: 1, documentNumberInText: true, candidateCount: 1, transactionCurrency: 'EUR', baseCurrency: 'EUR', linkCount: 0, hasStrongEntry: false, needsCharges: false };

describe('isClearProposal', () => {
  it('holds for a single document found by its number and amount, alone, in the base currency, untouched', () => {
    expect(isClearProposal(clear)).toBe(true);
    expect(isClearProposal({ ...clear, documentCurrency: 'EUR' })).toBe(true);
  });

  it.each([
    ['a collective payment', { winner: 'settlement' as const }],
    ['an entry that exists', { winner: 'entry' as const }],
    ['no winner', { winner: null }],
    ['a step other than 1', { step: 3 }],
    ['a payment reference in the text without the number of the document', { documentNumberInText: false }],
    ['a second candidate', { candidateCount: 2 }],
    ['no candidate counted', { candidateCount: 0 }],
    ['a foreign-currency movement', { transactionCurrency: 'USD' }],
    ['a foreign-currency document', { documentCurrency: 'USD' }],
    ['an entry of the books that fits too', { hasStrongEntry: true }],
    ['a link already (also a reversed one)', { linkCount: 1 }],
  ])('does not hold for %s', (_name, change) => {
    expect(isClearProposal({ ...clear, ...change })).toBe(false);
  });

  it('is never clear when the amounts fit only with the charges of the bank', () => {
    expect(isClearProposal({ ...clear, needsCharges: true })).toBe(false);
  });
});
