import { describe, expect, it } from 'vitest';
import { DESCRIPTION_MAX, lineTextsOf } from './open-invoices.js';

describe('lineTextsOf (ADR-0054)', () => {
  it('takes the name of a position as the name and its text as the description', () => {
    expect(lineTextsOf('Beratung', 'Zwei Stunden\nvor Ort', 'Position 1')).toEqual({ name: 'Beratung', description: 'Zwei Stunden\nvor Ort', truncated: false });
  });
  it('splits a position that has a text only at its first line, and falls back to a number', () => {
    expect(lineTextsOf(null, 'Foto\nStudio', 'Position 1')).toMatchObject({ name: 'Foto', description: 'Studio' });
    expect(lineTextsOf(null, null, 'Position 3')).toMatchObject({ name: 'Position 3', description: null });
  });
  it('cuts a name above 300 characters at a word end and puts the rest in front of the description', () => {
    const long = `${'wort '.repeat(70)}ende`;
    const texts = lineTextsOf(long, 'Rest', 'Position 1');
    expect([...texts.name].length).toBeLessThanOrEqual(300);
    expect(`${texts.name} ${texts.description?.split('\n')[0]}`).toBe(long);
    expect(texts.description?.endsWith('Rest')).toBe(true);
  });
  it('cuts a description above 4000 characters and says so', () => {
    const texts = lineTextsOf('Name', 'x'.repeat(DESCRIPTION_MAX + 10), 'Position 1');
    expect([...(texts.description ?? '')]).toHaveLength(DESCRIPTION_MAX);
    expect(texts.truncated).toBe(true);
  });
});
