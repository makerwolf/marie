import { describe, expect, it } from 'vitest';
import { blockersOf, stepStateKey, type Draft } from './importModel';

const draft = (scope: Partial<Draft['scope']> = {}, undecided: number | null = 0): Draft => ({
  configured: true,
  draft: { id: 'd-1', version: 1, updatedAt: '2026-12-10T08:00:00.000Z' },
  source: { exportName: 'export-1', manifestSha256: 'a'.repeat(64), seal: 'ok', sealProblems: [] },
  scope: { cutoverDate: '2026-11-30', closedThroughYear: 2025, closedThroughChosen: true, assumeBaseCurrency: false, foreignCurrencyOpenYears: null, foreignCurrencyNeeded: false, ...scope },
  plan: { state: 'ready', code: null },
  mappings: { bank: { state: 'ok', problems: [], rows: 1 }, account: { state: 'ok', problems: [], rows: 1 }, invoice: { state: 'ok', problems: [], rows: 0 } },
  undecided,
  decisions: { stored: 0, stale: 0, unknown: 0 },
  invoiceArchive: { planned: 0, archived: 0, titlesMissing: 0, assetDetailsMissing: 0, available: false },
});

describe('the missing foreign-currency choice', () => {
  it('stops the run while the question is asked and not answered, though no document is undecided', () => {
    expect(blockersOf(draft({ foreignCurrencyNeeded: true }), undefined, false)).toEqual([{ kind: 'foreignCurrency' }]);
  });

  it('stops nothing when it is not asked or already answered', () => {
    expect(blockersOf(draft(), undefined, false)).toEqual([]);
    expect(blockersOf(draft({ foreignCurrencyNeeded: true, foreignCurrencyOpenYears: 'marie' }), undefined, false)).toEqual([]);
  });

  it('comes after the undecided documents', () => {
    expect(blockersOf(draft({ foreignCurrencyNeeded: true }, 2), undefined, false).map((blocker) => blocker.kind)).toEqual(['undecided', 'foreignCurrency']);
  });

  it('names the state of the step: not "all decided" while the choice is missing', () => {
    expect(stepStateKey('exceptions', draft({ foreignCurrencyNeeded: true }), undefined).key).toBe('import.state.exceptions.currency');
    expect(stepStateKey('exceptions', draft(), undefined).key).toBe('import.state.exceptions.done');
  });
});
