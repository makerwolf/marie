import { describe, expect, it } from 'vitest';
import { sameWorking, type Working } from './model';

const working = (layout: unknown): Working => ({ layout, logoFileId: null, letterPaperFileId: null, letterPaperFollowingFileId: null, extraImageFileIds: {} }) as unknown as Working;

describe('sameWorking', () => {
  it('ignores the order of keys, so a block size taken back and set again is not a change', () => {
    const before = working({ type: { baseSizePt: 9, sizes: { head: 12, foot: 8 } }, deviations: { quote: { table: { columns: ['a'] } }, invoice: { table: { columns: ['b'] } } } });
    const after = working({ deviations: { invoice: { table: { columns: ['b'] } }, quote: { table: { columns: ['a'] } } }, type: { sizes: { foot: 8, head: 12 }, baseSizePt: 9 } });
    expect(sameWorking(before, after)).toBe(true);
  });

  it('still sees a different value and a different list order', () => {
    expect(sameWorking(working({ type: { sizes: { head: 12 } } }), working({ type: { sizes: { head: 11 } } }))).toBe(false);
    expect(sameWorking(working({ columns: ['a', 'b'] }), working({ columns: ['b', 'a'] }))).toBe(false);
  });
});
