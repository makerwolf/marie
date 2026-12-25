/**
 * Drift check of the agent guides (ADR-0058): every guide has a name and description, the names are unique, and
 * every command a guide names in backticks exists in the registry. A renamed or removed command turns this red.
 */
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { asksApprovalReason, inputSchemaFor, parseGuide } from '@marie/mcp-server';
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

  it('names only commands that exist, also in the shorthand of `a.b|c` and `a.b_*` (L-5)', () => {
    const missing: string[] = [];
    let seen = 0;
    for (const file of ['instructions.md', ...files]) {
      const text = readFileSync(join(guidesDir, file), 'utf8');
      for (const match of text.matchAll(/`([a-z][a-z_]*(?:\.[a-z_*|]+){1,2})(?:[ {(][^`]*)?`/g)) {
        const token = match[1] ?? '';
        const parts = token.split('.');
        if (!areas.has(parts[0])) continue;
        // `area.one|two` stands for two commands, `area.record_*` and `area.*` for those that start so
        const last = parts[parts.length - 1] ?? '';
        const head = parts.slice(0, -1).join('.');
        for (const alternative of last.split('|')) {
          seen += 1;
          const found = alternative.includes('*')
            ? [...commandNames].some((name) => name.startsWith(`${head}.${alternative.slice(0, alternative.indexOf('*'))}`))
            : commandNames.has(`${head}.${alternative}`);
          if (!found) missing.push(`${file}: ${head}.${alternative}`);
        }
      }
    }
    expect(seen).toBeGreaterThan(20);
    expect(missing).toEqual([]);
  });

  it('keeps the guide tool name free of commands', () => {
    expect(commandNames.has('guide.read')).toBe(false);
    expect(areas.has('guide')).toBe(false);
    expect(commandNames.has('approval.status')).toBe(false);
    expect(areas.has('approval')).toBe(false);
  });
});

describe('approval reason on the tools of every command', () => {
  it('can be added to every command that waits for a person, or the command names its own field', () => {
    for (const command of registry.list()) {
      const schema = inputSchemaFor(command);
      // `opening.set_balance` is a union at the root: each branch is looked at.
      for (const object of (schema['oneOf'] ?? schema['anyOf'] ?? [schema]) as Array<{ properties?: object }>) {
        const properties = Object.keys(object.properties ?? {});
        if (asksApprovalReason(command)) expect(properties, command.name).toContain('approvalReason');
        else expect(properties, command.name).not.toContain('approvalReason');
        if (command.approvalReasonField !== undefined) expect(properties, command.name).toContain(command.approvalReasonField);
      }
    }
    expect(registry.list().filter((command) => command.approvalReasonField !== undefined).map((command) => command.name)).toEqual([
      'invoice.cancel',
      'invoice.reopen',
      'journal.reverse',
      'vat_return.withdraw_external',
    ]);
  });
});
