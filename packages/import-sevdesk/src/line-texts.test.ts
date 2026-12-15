import { blocksOf, richTextLength, richTextToPlain } from '@marie/richtext';
import { describe, expect, it } from 'vitest';
import { DESCRIPTION_MAX, lineTextsOf } from './open-invoices.js';

const para = (text: string, marks: Record<string, unknown> = {}) => ({ type: 'paragraph' as const, runs: [{ text, ...marks }] });

describe('lineTextsOf (ADR-0054)', () => {
  it('takes the name of a position as the name and its text as the description', () => {
    expect(lineTextsOf('Beratung', 'Zwei Stunden\nvor Ort', 'Position 1')).toEqual({
      name: 'Beratung',
      description: { blocks: [para('Zwei Stunden'), para('vor Ort')] },
      truncated: false,
      dropped: [],
    });
  });
  it('splits a position that has a text only at its first line, and falls back to a number', () => {
    expect(lineTextsOf(null, 'Foto\nStudio', 'Position 1')).toMatchObject({ name: 'Foto', description: { blocks: [para('Studio')] } });
    expect(lineTextsOf(null, 'Nur ein Name', 'Position 1')).toMatchObject({ name: 'Nur ein Name', description: null });
    expect(lineTextsOf(null, null, 'Position 3')).toMatchObject({ name: 'Position 3', description: null });
  });
  it('cuts a name above 300 characters at a word end and puts the rest in front of the description', () => {
    const long = `${'wort '.repeat(70)}ende`;
    const texts = lineTextsOf(long, 'Rest', 'Position 1');
    expect([...texts.name].length).toBeLessThanOrEqual(300);
    const plain = richTextToPlain(texts.description);
    expect(`${texts.name} ${plain.split('\n')[0]}`).toBe(long);
    expect(plain.endsWith('Rest')).toBe(true);
  });
  it('cuts a description above 4000 characters and says so', () => {
    const texts = lineTextsOf('Name', 'x'.repeat(DESCRIPTION_MAX + 10), 'Position 1');
    expect(texts.description === null ? 0 : richTextLength(texts.description)).toBe(DESCRIPTION_MAX);
    expect(texts.truncated).toBe(true);
    expect(lineTextsOf('Name', 'x'.repeat(DESCRIPTION_MAX), 'Position 1').truncated).toBe(false);
  });
});

describe('lineTextsOf: HTML in the text (ADR-0054 section 9)', () => {
  it('translates formatting into the structure and names nothing when nothing is lost', () => {
    const texts = lineTextsOf('Beratung', '<p>Zwei <b>Stunden</b> <span style="color:#F00;font-size:18px">vor Ort</span></p><ul><li>eins</li><li>zwei</li></ul>', 'Position 1');
    expect(texts.description).toEqual({
      blocks: [
        { type: 'paragraph', runs: [{ text: 'Zwei ' }, { text: 'Stunden', bold: true }, { text: ' ' }, { text: 'vor Ort', color: '#ff0000', size: 'large' }] },
        { type: 'bulletList', items: [{ runs: [{ text: 'eins' }] }, { runs: [{ text: 'zwei' }] }] },
      ],
    });
    expect(texts.dropped).toEqual([]);
  });
  it('names what was lost, and stores no markup', () => {
    const texts = lineTextsOf('Foto', '<script>alert(1)</script><a href="javascript:x()">Link</a><img src="a.png"><table><tr><td>A</td><td>B</td></tr></table>', 'Position 1');
    expect(texts.dropped).toEqual(['link', 'image', 'table']);
    expect(JSON.stringify(texts.description)).not.toMatch(/alert|javascript|href|<|>/);
    expect(richTextToPlain(texts.description)).toBe('Link\nA\nB');
  });
  it('strips tags from the name', () => {
    expect(lineTextsOf('<b>Beratung</b> &amp; Schulung<br>Zusatz', null, 'Position 1')).toMatchObject({
      name: 'Beratung & Schulung',
      description: { blocks: [para('Zusatz')] },
      dropped: [],
    });
  });
  it('takes the first line of an HTML text as the name when the position has no name', () => {
    expect(lineTextsOf(null, '<p><b>Fotoshooting</b></p><p>Studio</p><ul><li>a</li></ul>', 'Position 1')).toMatchObject({
      name: 'Fotoshooting',
      description: { blocks: [para('Studio'), { type: 'bulletList', items: [{ runs: [{ text: 'a' }] }] }] },
    });
    expect(lineTextsOf(null, 'Zeile eins<br>Zeile zwei', 'Position 1')).toMatchObject({ name: 'Zeile eins', description: { blocks: [para('Zeile zwei')] } });
    expect(lineTextsOf(null, '<ul><li>Erster</li><li>Zweiter</li></ul>', 'Position 1')).toMatchObject({
      name: 'Erster',
      description: { blocks: [{ type: 'bulletList', items: [{ runs: [{ text: 'Zweiter' }] }] }] },
    });
  });
  it('counts a cut of HTML text as truncated and keeps the limits', () => {
    const texts = lineTextsOf('Name', `<p>${'y'.repeat(5000)}</p>`, 'Position 1');
    expect(texts.truncated).toBe(true);
    expect(texts.description === null ? 0 : richTextLength(texts.description)).toBe(DESCRIPTION_MAX);
    const many = lineTextsOf('Name', '<p>x</p>'.repeat(250), 'Position 1');
    expect(many.description === null ? 0 : blocksOf(many.description).length).toBe(200);
    expect(many.truncated).toBe(true);
  });
});
