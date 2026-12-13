import { describe, expect, it } from 'vitest';
import { clipLineName, isEmptyRichText, normalizeRichText, richTextFromPlain, richTextInput, richTextSchema, richTextToPlain, type RichText } from './index.js';

describe('richTextSchema', () => {
  it('accepts a document with every mark', () => {
    const text: RichText = {
      blocks: [
        { type: 'paragraph', runs: [{ text: 'Hello ', bold: true }, { text: 'world', italic: true, underline: true, size: 'large', color: '#ff0000' }] },
        { type: 'bulletList', items: [{ runs: [{ text: 'a' }] }] },
      ],
    };
    expect(richTextSchema.parse(text)).toEqual(text);
  });

  it('refuses unknown keys, bad colours and bad sizes', () => {
    expect(richTextSchema.safeParse({ blocks: [], extra: 1 }).success).toBe(false);
    expect(richTextSchema.safeParse({ blocks: [{ type: 'paragraph', runs: [{ text: 'a', href: 'x' }] }] }).success).toBe(false);
    expect(richTextSchema.safeParse({ blocks: [{ type: 'paragraph', runs: [{ text: 'a', color: '#FF0000' }] }] }).success).toBe(false);
    expect(richTextSchema.safeParse({ blocks: [{ type: 'paragraph', runs: [{ text: 'a', size: 'huge' }] }] }).success).toBe(false);
    expect(richTextSchema.safeParse({ blocks: [{ type: 'paragraph', runs: [{ text: 'a', bold: false }] }] }).success).toBe(false);
    expect(richTextSchema.safeParse({ blocks: [{ type: 'table', runs: [] }] }).success).toBe(false);
  });

  it('keeps its limits', () => {
    const para = (text: string) => ({ type: 'paragraph' as const, runs: [{ text }] });
    expect(richTextSchema.safeParse({ blocks: [para('x'.repeat(4000))] }).success).toBe(true);
    expect(richTextSchema.safeParse({ blocks: [para('x'.repeat(4001))] }).success).toBe(false);
    expect(richTextSchema.safeParse({ blocks: Array.from({ length: 200 }, () => para('a')) }).success).toBe(true);
    expect(richTextSchema.safeParse({ blocks: Array.from({ length: 201 }, () => para('a')) }).success).toBe(false);
    // blocks and list entries count together
    expect(richTextSchema.safeParse({ blocks: [{ type: 'numberedList', items: Array.from({ length: 201 }, () => ({ runs: [{ text: 'a' }] })) }] }).success).toBe(false);
    // many small runs with marks: under 4000 characters but above 32 KB
    const runs = Array.from({ length: 1500 }, (_, i) => ({ text: 'a', bold: true as const, color: '#aabbcc', size: i % 2 === 0 ? ('small' as const) : ('large' as const) }));
    expect(richTextSchema.safeParse({ blocks: [{ type: 'paragraph', runs }] }).success).toBe(false);
  });
});

describe('normalizeRichText', () => {
  it('merges neighbouring runs with equal marks and drops empty runs', () => {
    const result = normalizeRichText({ blocks: [{ type: 'paragraph', runs: [{ text: 'a' }, { text: '' }, { text: 'b' }, { text: 'c', bold: true }, { text: 'd', bold: true }] }] });
    expect(result).toEqual({ blocks: [{ type: 'paragraph', runs: [{ text: 'ab' }, { text: 'cd', bold: true }] }] });
  });

  it('drops empty list entries and empty lists, trims empty paragraphs at both ends and keeps one in the middle', () => {
    const result = normalizeRichText({
      blocks: [
        { type: 'paragraph', runs: [] },
        { type: 'paragraph', runs: [{ text: 'a' }] },
        { type: 'paragraph', runs: [] },
        { type: 'paragraph', runs: [{ text: 'b' }] },
        { type: 'bulletList', items: [{ runs: [{ text: '' }] }, { runs: [{ text: 'x' }] }] },
        { type: 'numberedList', items: [{ runs: [] }] },
        { type: 'paragraph', runs: [{ text: '  ' }] },
      ],
    });
    expect(result.blocks.map((block) => block.type)).toEqual(['paragraph', 'paragraph', 'paragraph', 'bulletList']);
    expect(result.blocks[3]).toEqual({ type: 'bulletList', items: [{ runs: [{ text: 'x' }] }] });
  });

  it('is idempotent and an empty document is no description', () => {
    const text = normalizeRichText({ blocks: [{ type: 'paragraph', runs: [{ text: 'a' }, { text: 'b' }] }] });
    expect(normalizeRichText(text)).toEqual(text);
    expect(isEmptyRichText({ blocks: [{ type: 'paragraph', runs: [] }] })).toBe(true);
    expect(isEmptyRichText(null)).toBe(true);
    expect(isEmptyRichText(text)).toBe(false);
  });
});

describe('plain text', () => {
  it('makes a paragraph per line and loses no text', () => {
    const text = richTextFromPlain('first\nsecond\n\nfourth\r\nfifth  ');
    expect(text.blocks).toHaveLength(5);
    expect(richTextToPlain(text)).toBe('first\nsecond\n\nfourth\nfifth');
  });

  it('gives an empty document for blank input', () => {
    expect(richTextFromPlain('  \n ').blocks).toEqual([]);
    expect(richTextToPlain(null)).toBe('');
  });

  it('writes lists with bullets and numbers and keeps soft line breaks', () => {
    const text: RichText = {
      blocks: [
        { type: 'paragraph', runs: [{ text: 'Intro', bold: true }, { text: '\nmore' }] },
        { type: 'bulletList', items: [{ runs: [{ text: 'a' }] }, { runs: [{ text: 'b', italic: true }] }] },
        { type: 'numberedList', items: [{ runs: [{ text: 'one' }] }, { runs: [{ text: 'two' }] }] },
      ],
    };
    expect(richTextToPlain(text)).toBe('Intro\nmore\n• a\n• b\n1. one\n2. two');
  });
});

describe('richTextInput', () => {
  it('takes a string or the structure, normalised, and empty is null', () => {
    expect(richTextInput.parse('a\nb')).toEqual({ blocks: [{ type: 'paragraph', runs: [{ text: 'a' }] }, { type: 'paragraph', runs: [{ text: 'b' }] }] });
    expect(richTextInput.parse('  ')).toBeNull();
    expect(richTextInput.parse(null)).toBeNull();
    expect(richTextInput.parse({ blocks: [{ type: 'paragraph', runs: [{ text: 'a' }, { text: 'b' }] }] })).toEqual({ blocks: [{ type: 'paragraph', runs: [{ text: 'ab' }] }] });
    expect(richTextInput.parse({ blocks: [{ type: 'paragraph', runs: [] }] })).toBeNull();
  });

  it('refuses a too long string and an invalid structure', () => {
    expect(richTextInput.safeParse('x'.repeat(4001)).success).toBe(false);
    expect(richTextInput.safeParse({ blocks: [], other: 1 }).success).toBe(false);
  });
});

describe('clipLineName', () => {
  it('keeps a name that fits', () => {
    expect(clipLineName('Consulting  ')).toEqual({ name: 'Consulting', overflow: '' });
  });

  it('cuts at the last word end before the limit and returns the rest', () => {
    const first = `${'word '.repeat(70)}tail`;
    const { name, overflow } = clipLineName(first);
    expect(name.length).toBeLessThanOrEqual(300);
    expect(name.endsWith('word')).toBe(true);
    expect(`${name} ${overflow}`).toBe(first);
  });

  it('cuts exactly at the limit when a space follows it and hard when there is no space', () => {
    const exact = `${'a'.repeat(300)} rest`;
    expect(clipLineName(exact)).toEqual({ name: 'a'.repeat(300), overflow: 'rest' });
    expect(clipLineName('b'.repeat(305))).toEqual({ name: 'b'.repeat(300), overflow: 'b'.repeat(5) });
  });
});
