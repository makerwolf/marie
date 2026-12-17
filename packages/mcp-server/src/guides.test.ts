import { describe, expect, it } from 'vitest';
import { guideSet, parseGuide } from './guides.js';

describe('guides', () => {
  const set = guideSet();

  it('loads the three guides with the names of the skills', () => {
    expect(set.names).toEqual(['basics', 'booking', 'import']);
    expect(set.guides.map((guide) => guide.skillName)).toEqual(['marie-basics', 'marie-booking', 'marie-import']);
  });

  it('builds the instructions once, short, with the core rules and the guide list', () => {
    expect(guideSet().instructions).toBe(set.instructions);
    expect(set.instructions.length).toBeLessThan(5000);
    expect(set.instructions).toContain('Freigaben');
    for (const guide of set.guides) expect(set.instructions).toContain(guide.summary);
  });

  it('serves the text without the skill frontmatter', () => {
    for (const guide of set.guides) {
      expect(guide.text.startsWith('---')).toBe(false);
      expect(guide.text).not.toContain(`name: ${guide.skillName}`);
      expect(guide.text.startsWith('#')).toBe(true);
    }
  });

  it('refuses a guide without frontmatter or description', () => {
    expect(() => parseGuide('x.md', '# no frontmatter')).toThrow(/frontmatter/);
    expect(() => parseGuide('x.md', '---\nname: a\n---\nbody')).toThrow(/description/);
    expect(() => parseGuide('x.md', '---\nname: a\ndescription: b\n---\nbody')).toThrow(/summary/);
  });
});
