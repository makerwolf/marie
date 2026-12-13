import { describe, expect, it } from 'vitest';
import { normalizeRichText, type RichText } from '@marie/richtext/plain';
import { docOfRichText, hexOfCssColor, richTextOfDoc, sizeOfCssFontSize } from './convert';

const roundTrip = (text: RichText): RichText | null => richTextOfDoc(docOfRichText(text));

describe('the editor document and the structure', () => {
  const cases: [string, RichText][] = [
    ['plain paragraphs', { blocks: [{ type: 'paragraph', runs: [{ text: 'Erster Absatz' }] }, { type: 'paragraph', runs: [{ text: 'Zweiter' }] }] }],
    ['bold', { blocks: [{ type: 'paragraph', runs: [{ text: 'a ' }, { text: 'fett', bold: true }, { text: ' b' }] }] }],
    ['italic', { blocks: [{ type: 'paragraph', runs: [{ text: 'kursiv', italic: true }] }] }],
    ['underline', { blocks: [{ type: 'paragraph', runs: [{ text: 'unterstrichen', underline: true }] }] }],
    ['small', { blocks: [{ type: 'paragraph', runs: [{ text: 'klein', size: 'small' }] }] }],
    ['large', { blocks: [{ type: 'paragraph', runs: [{ text: 'groß', size: 'large' }] }] }],
    ['colour', { blocks: [{ type: 'paragraph', runs: [{ text: 'rot', color: '#b91c1c' }] }] }],
    ['all marks together', { blocks: [{ type: 'paragraph', runs: [{ text: 'alles', bold: true, italic: true, underline: true, size: 'large', color: '#1d4ed8' }] }] }],
    ['a hard break inside a paragraph', { blocks: [{ type: 'paragraph', runs: [{ text: 'Zeile eins\nZeile zwei' }] }] }],
    ['a hard break in a bold run', { blocks: [{ type: 'paragraph', runs: [{ text: 'a\nb', bold: true }, { text: ' c' }] }] }],
    ['a bullet list', { blocks: [{ type: 'bulletList', items: [{ runs: [{ text: 'eins' }] }, { runs: [{ text: 'zwei', bold: true }] }] }] }],
    ['a numbered list', { blocks: [{ type: 'numberedList', items: [{ runs: [{ text: 'eins' }] }, { runs: [{ text: 'zwei\ndrei' }] }] }] }],
    ['an empty paragraph between two texts', { blocks: [{ type: 'paragraph', runs: [{ text: 'oben' }] }, { type: 'paragraph', runs: [] }, { type: 'paragraph', runs: [{ text: 'unten' }] }] }],
    ['text, list, text', { blocks: [{ type: 'paragraph', runs: [{ text: 'Vorher' }] }, { type: 'bulletList', items: [{ runs: [{ text: 'a' }] }] }, { type: 'paragraph', runs: [{ text: 'Nachher' }] }] }],
  ];
  it.each(cases)('keeps %s', (_name, text) => {
    expect(roundTrip(text)).toEqual(normalizeRichText(text));
  });

  it('an empty document is none', () => {
    expect(richTextOfDoc(docOfRichText(null))).toBeNull();
    expect(richTextOfDoc(docOfRichText({ blocks: [] }))).toBeNull();
    expect(richTextOfDoc({ type: 'doc', content: [{ type: 'paragraph' }, { type: 'paragraph', content: [{ type: 'text', text: '  ' }] }] })).toBeNull();
  });

  it('takes the marks of a text node and ignores what the structure does not know', () => {
    const doc = {
      type: 'doc',
      content: [
        { type: 'paragraph', content: [{ type: 'text', text: 'x', marks: [{ type: 'bold' }, { type: 'link', attrs: { href: 'https://example.org' } }, { type: 'color', attrs: { color: '#AA0000' } }, { type: 'size', attrs: { size: 'huge' } }] }] },
        { type: 'heading', content: [{ type: 'text', text: 'dropped' }] },
      ],
    };
    expect(richTextOfDoc(doc)).toEqual({ blocks: [{ type: 'paragraph', runs: [{ text: 'x', bold: true, color: '#aa0000' }] }] });
  });
});

describe('what a paste brings', () => {
  it('reads hex and rgb colours, drops names and plain black', () => {
    expect(hexOfCssColor('#B91C1C')).toBe('#b91c1c');
    expect(hexOfCssColor('#f00')).toBe('#ff0000');
    expect(hexOfCssColor('rgb(29, 78, 216)')).toBe('#1d4ed8');
    expect(hexOfCssColor('red')).toBeUndefined();
    expect(hexOfCssColor('rgb(0, 0, 0)')).toBeUndefined();
  });

  it('puts a font size on the nearest of three steps', () => {
    expect(sizeOfCssFontSize('9px')).toBe('small');
    expect(sizeOfCssFontSize('8pt')).toBe('small');
    expect(sizeOfCssFontSize('x-small')).toBe('small');
    expect(sizeOfCssFontSize('14px')).toBeUndefined();
    expect(sizeOfCssFontSize('11pt')).toBeUndefined();
    expect(sizeOfCssFontSize('1em')).toBeUndefined();
    expect(sizeOfCssFontSize('18px')).toBe('large');
    expect(sizeOfCssFontSize('24pt')).toBe('large');
    expect(sizeOfCssFontSize('150%')).toBe('large');
    expect(sizeOfCssFontSize('nonsense')).toBeUndefined();
  });
});
