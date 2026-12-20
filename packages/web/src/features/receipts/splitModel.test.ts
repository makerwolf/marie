import { describe, expect, it } from 'vitest';
import { rangesOf, splitsAnything, stateFromRanges, toggleCut, toggleLeft } from './splitModel';

describe('the cuts of a file', () => {
  it('takes the cuts from a proposal and gives its ranges back', () => {
    const state = stateFromRanges(1, 3, [{ pageFrom: 1, pageTo: 2 }, { pageFrom: 3, pageTo: 3 }]);
    expect([...state.cuts]).toEqual([2]);
    expect(rangesOf(state)).toEqual([{ pageFrom: 1, pageTo: 2 }, { pageFrom: 3, pageTo: 3 }]);
    expect(splitsAnything(state)).toBe(true);
  });
  it('without a proposal is one document that splits nothing', () => {
    const state = stateFromRanges(1, 3, undefined);
    expect(rangesOf(state)).toEqual([{ pageFrom: 1, pageTo: 3 }]);
    expect(splitsAnything(state)).toBe(false);
  });
  it('toggles a cut and leaves a page out, which also parts its neighbours', () => {
    let state = stateFromRanges(1, 4, undefined);
    state = toggleCut(state, 2);
    expect(rangesOf(state)).toEqual([{ pageFrom: 1, pageTo: 2 }, { pageFrom: 3, pageTo: 4 }]);
    state = toggleCut(state, 2);
    expect(rangesOf(state)).toEqual([{ pageFrom: 1, pageTo: 4 }]);
    state = toggleLeft(state, 2);
    expect(rangesOf(state)).toEqual([{ pageFrom: 1, pageTo: 1 }, { pageFrom: 3, pageTo: 4 }]);
  });
  it('counts one smaller range as a change, and a proposal that names fewer pages leaves the others out', () => {
    const state = stateFromRanges(2, 5, [{ pageFrom: 3, pageTo: 4 }]);
    expect([...state.left]).toEqual([2, 5]);
    expect(rangesOf(state)).toEqual([{ pageFrom: 3, pageTo: 4 }]);
    expect(splitsAnything(state)).toBe(true);
  });
});
