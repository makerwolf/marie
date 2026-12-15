import { describe, expect, it } from 'vitest';
import { splitLegacyText } from './line-text.js';

describe('splitLegacyText', () => {
  it('takes the first line as the name and the rest as unformatted paragraphs', () => {
    expect(splitLegacyText('Foto')).toEqual({ name: 'Foto', description: null });
    expect(splitLegacyText('Foto\n')).toEqual({ name: 'Foto', description: null });
    expect(splitLegacyText('Foto\nStudio\nzwei Stunden').description?.blocks).toHaveLength(2);
    expect(splitLegacyText('Foto\nStudio').name).toBe('Foto');
  });
});
