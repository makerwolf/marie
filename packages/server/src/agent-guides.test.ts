/**
 * Drift check of the agent guides (ADR-0058): every guide has a name and description, the names are unique, and
 * every command a guide names in backticks exists in the registry. A renamed or removed command turns this red.
 */
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseGuide } from '@marie/mcp-server';
import { describe, expect, it } from 'vitest';
import { createCommandRegistry } from './commands.js';

const guidesDir = join(dirname(fileURLToPath(import.meta.url)), '../../mcp-server/guides');
const files = readdirSync(guidesDir).filter((file) => file.endsWith('.md') && file !== 'instructions.md').sort();
const { registry } = createCommandRegistry();
const commandNames = new Set(registry.list().map((command) => command.name));
const areas = new Set([...commandNames].map((name) => name.split('.')[0]));

describe('agent guides', () => {
  it('has the three guides and the core instructions', () => {
    expect(files).toEqual(['basics.md', 'booking.md', 'import.md']);
    expect(readdirSync(guidesDir)).toContain('instructions.md');
  });

  it('gives every guide a name and a description, and no name twice', () => {
    const names = files.map((file) => {
      const { name, description } = parseGuide(file, readFileSync(join(guidesDir, file), 'utf8'));
      expect(name).not.toBe('');
      expect(description.length).toBeGreaterThan(20);
      return name;
    });
    expect(new Set(names).size).toBe(names.length);
  });

  it('names only commands that exist', () => {
    const missing: string[] = [];
    for (const file of ['instructions.md', ...files]) {
      const text = readFileSync(join(guidesDir, file), 'utf8');
      for (const match of text.matchAll(/`([a-z][a-z_]*(?:\.[a-z_]+){1,2})(?:[ {][^`]*)?`/g)) {
        const token = match[1] ?? '';
        if (!areas.has(token.split('.')[0])) continue;
        if (!commandNames.has(token)) missing.push(`${file}: ${token}`);
      }
    }
    expect(missing).toEqual([]);
  });

  it('keeps the guide tool name free of commands', () => {
    expect(commandNames.has('guide.read')).toBe(false);
    expect(areas.has('guide')).toBe(false);
  });
});
