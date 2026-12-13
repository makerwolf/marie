import type { RichText } from '@marie/richtext';
import { describe, expect, it } from 'vitest';
import { layoutRichText, richTextSizes, type TextMeasurer } from './line-text.js';

/** Every character is half its size wide, bold is a tenth wider; the line is 1.2 times the size tall (ascent 0.8, descent 0.2, gap 0.2). */
const measurer: TextMeasurer = {
  width: (text, face, size) => Array.from(text).length * size * (face === 'bold' || face === 'boldItalic' ? 0.55 : 0.5),
  metrics: (_face, size) => ({ ascent: size * 0.8, descent: size * 0.2, gap: size * 0.2 }),
};
const sizes = richTextSizes(1, '#111111');
const lay = (text: RichText, width: number) => layoutRichText(text, width, sizes, measurer);
const strings = (text: RichText, width: number): string[] => lay(text, width).map((line) => line.fragments.map((fragment) => fragment.text).join(''));
const para = (...runs: RichText['blocks'][number] extends infer B ? (B extends { runs: infer R } ? R : never) : never): RichText => ({ blocks: [{ type: 'paragraph', runs }] });

describe('layoutRichText', () => {
  it('breaks a paragraph at the width and drops the spaces at the break', () => {
    // 9 pt: 4.5 pt per character, 45 pt = ten characters.
    expect(strings(para({ text: 'aaaa bbbb cccc dddd' }), 45)).toEqual(['aaaa bbbb', 'cccc dddd']);
  });

  it('takes a line break in a run as a new line, and keeps an empty paragraph as an empty line', () => {
    expect(strings(para({ text: 'one\ntwo' }), 200)).toEqual(['one', 'two']);
    const text: RichText = { blocks: [{ type: 'paragraph', runs: [{ text: 'a' }] }, { type: 'paragraph', runs: [] }, { type: 'paragraph', runs: [{ text: 'b' }] }] };
    const lines = lay(text, 200);
    expect(lines.map((line) => line.fragments.length)).toEqual([1, 0, 1]);
    expect(lines[1]?.height).toBeGreaterThan(0);
  });

  it('cuts a word wider than the column and loses no character', () => {
    const lines = strings(para({ text: 'x'.repeat(50) }), 45);
    expect(lines.join('')).toBe('x'.repeat(50));
    expect(lines.length).toBe(5);
    // A column narrower than one character still moves on.
    expect(strings(para({ text: 'abc' }), 1)).toEqual(['a', 'b', 'c']);
  });

  it('puts runs of different style on one line and measures the line by its tallest run', () => {
    const lines = lay(para({ text: 'plain ' }, { text: 'big', size: 'large', bold: true, color: '#ff0000' }, { text: ' small', size: 'small', italic: true, underline: true }), 400);
    expect(lines).toHaveLength(1);
    const [plain, big, small] = lines[0]!.fragments;
    expect([plain?.face, big?.face, small?.face]).toEqual(['regular', 'bold', 'italic']);
    expect([plain?.size, big?.size, small?.size]).toEqual([9, 11, 7.5]);
    expect(big?.color).toBe('#ff0000');
    expect(small?.underline).toBe(true);
    // Each fragment starts where the one before ends; the baseline is that of the largest.
    expect(big?.x).toBeCloseTo((plain?.width ?? 0) + (plain?.x ?? 0), 6);
    expect(lines[0]?.ascent).toBeCloseTo(11 * 0.8, 6);
    expect(lines[0]?.height).toBeCloseTo(11 * 1.2 + sizes.lineGap, 6);
    expect(measurerFace({ bold: true, italic: true })).toBe('boldItalic');
  });

  it('hangs the text of a list entry behind its marker and numbers the entries', () => {
    const text: RichText = { blocks: [{ type: 'numberedList', items: [{ runs: [{ text: 'aaaa bbbb cccc dddd' }] }, { runs: [{ text: 'two' }] }] }, { type: 'bulletList', items: [{ runs: [{ text: 'dot' }] }] }] };
    const lines = lay(text, 60);
    expect(lines.map((line) => line.marker?.text)).toEqual(['1.', undefined, '2.', '•']);
    const indent = lines[0]?.fragments[0]?.x ?? 0;
    expect(indent).toBeGreaterThan(0);
    expect(lines[1]?.fragments[0]?.x).toBe(indent);
    expect(lines[0]?.marker?.x).toBe(0);
    // Between entries and blocks there is space; inside an entry there is none.
    expect(lines.map((line) => line.pre > 0)).toEqual([false, false, true, true]);
    for (const line of lines) for (const fragment of line.fragments) expect(fragment.x + fragment.width).toBeLessThanOrEqual(60 + 1e-9);
  });
});

function measurerFace(run: { bold?: true; italic?: true }): string {
  return lay(para({ text: 'x', ...run }), 100)[0]?.fragments[0]?.face ?? '';
}
