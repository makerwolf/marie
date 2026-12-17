/**
 * The guides an agent can read, and the instructions every MCP connection starts with (ADR-0058).
 *
 * The files live in `packages/mcp-server/guides/` (also linked as Claude Code skills under `.claude/skills/`).
 * They are read once, and the instructions string is built once: the SDK compiles whatever it is handed per
 * request and keeps it, so every value used by `createToolServer` must be the same object each time
 * (see `toolSchemasOf` in tools.ts).
 */
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export interface Guide {
  /** The name under which it is offered: the file name without `.md` (`basics`). */
  readonly name: string;
  /** The skill name of the frontmatter (`marie-basics`). */
  readonly skillName: string;
  /** The skill description of the frontmatter: when Claude Code loads the file as a skill. */
  readonly description: string;
  /** One line for the list in the server instructions (`summary` of the frontmatter). */
  readonly summary: string;
  /** The Markdown without its frontmatter: what an agent reads through the server. */
  readonly text: string;
}

export const GUIDE_TOOL_NAME = 'guide.read';
export const guideUri = (name: string): string => `marie://guides/${name}`;

/** `src/` and `dist/src/` both sit one or two levels under the package folder that holds `guides/`. */
function guidesDir(): string {
  const here = dirname(fileURLToPath(import.meta.url));
  for (const relative of ['../guides', '../../guides']) {
    const candidate = join(here, relative);
    if (existsSync(join(candidate, 'instructions.md'))) return candidate;
  }
  throw new Error(`MARIE agent guides not found next to ${here}`);
}

/** Splits a guide file in its frontmatter fields (single-line `key: value`) and its body. */
export function parseGuide(
  file: string,
  source: string,
): { readonly name: string; readonly description: string; readonly summary: string; readonly body: string } {
  const match = /^---\r?\n([\s\S]*?)\r?\n---\r?\n/.exec(source);
  if (match === null) throw new Error(`Guide ${file} has no frontmatter`);
  const field = (key: string): string => {
    const line = new RegExp(`^${key}:[ \\t]*(.+)$`, 'm').exec(match[1] ?? '');
    const value = line?.[1]?.trim();
    if (value === undefined || value === '') throw new Error(`Guide ${file} has no ${key} in its frontmatter`);
    return value;
  };
  return {
    name: field('name'),
    description: field('description'),
    summary: field('summary'),
    body: source.slice(match[0].length).trimStart(),
  };
}

export interface GuideSet {
  readonly guides: readonly Guide[];
  readonly byName: ReadonlyMap<string, Guide>;
  readonly names: readonly [string, ...string[]];
  /** Server `instructions`: the core rules, the list of guides and how to read them. */
  readonly instructions: string;
}

export function loadGuides(dir: string = guidesDir()): GuideSet {
  const core = readFileSync(join(dir, 'instructions.md'), 'utf8').trim();
  const guides: Guide[] = readdirSync(dir)
    .filter((file) => file.endsWith('.md') && file !== 'instructions.md')
    .sort()
    .map((file) => {
      const { name: skillName, description, summary, body } = parseGuide(file, readFileSync(join(dir, file), 'utf8'));
      return { name: file.slice(0, -'.md'.length), skillName, description, summary, text: body };
    });
  const first = guides[0];
  if (first === undefined) throw new Error(`No MARIE agent guides in ${dir}`);
  const list = guides.map((guide) => `- \`${guide.name}\`: ${guide.summary}`).join('\n');
  const instructions =
    `${core}\n\nAvailable guides:\n${list}\n\n` +
    `Read a guide as the resource \`${guideUri('<name>')}\`, as the prompt \`<name>\`, or with the tool \`${GUIDE_TOOL_NAME}\` ` +
    `(input \`name\`). They are static text of this installation, the same for everyone.`;
  return {
    guides,
    byName: new Map(guides.map((guide) => [guide.name, guide])),
    names: [first.name, ...guides.slice(1).map((guide) => guide.name)],
    instructions,
  };
}

let loaded: GuideSet | undefined;
/** Read once, on first use (the first MCP request or server start). */
export function guideSet(): GuideSet {
  loaded ??= loadGuides();
  return loaded;
}
