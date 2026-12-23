import { describe, expect, it } from 'vitest';
import { nextInRow } from './useNextReceipt';

describe('nextInRow', () => {
  it('goes to the one behind, and from the last to the first', () => {
    const row = ['a', 'b', 'c'];
    expect(nextInRow(row, row, 'a')).toBe('b');
    expect(nextInRow(row, row, 'c')).toBe('a');
  });

  it('keeps the place of a receipt that moved to another list or was booked', () => {
    const opened = ['review-1', 'review-2', 'review-3', 'ready-1'];
    expect(nextInRow(['review-1', 'review-3', 'review-2', 'ready-1'], opened, 'review-2')).toBe('review-3');
    expect(nextInRow(['review-1', 'review-3', 'ready-1'], opened, 'review-2')).toBe('review-3');
  });

  it('skips what was dealt with meanwhile and takes a receipt that arrived later when nothing else is left', () => {
    expect(nextInRow(['c'], ['a', 'b', 'c'], 'a')).toBe('c');
    expect(nextInRow(['new'], ['a', 'b'], 'a')).toBe('new');
  });

  it('takes the first open one for a receipt without a place, and none when nothing waits', () => {
    expect(nextInRow(['a', 'b'], ['a', 'b'], 'booked')).toBe('a');
    expect(nextInRow(['a'], ['a'], 'a')).toBeNull();
    expect(nextInRow([], [], 'a')).toBeNull();
  });
});
