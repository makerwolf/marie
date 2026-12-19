// What the website publishes from the repository, and where. One list for the script that assembles the pages
// (scripts/prepare.mjs) and for the navigation (.vitepress/config.ts).
//
// The pages written for the website alone live in site/pages. Everything else is read from where it is kept: the
// handbook from docs/handbuch, the developer documents from docs/. Nothing is copied into the repository.
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const REPOSITORY_ROOT = fileURLToPath(new URL('..', import.meta.url));
export const REPOSITORY_URL = 'https://github.com/makerwolf/marie';
export const DEFAULT_BRANCH = 'main';

/** The path below the domain: GitHub Pages serves a project at /<repository>/. MARIE_SITE_BASE overrides it (own domain: "/"). */
export const SITE_BASE = process.env['MARIE_SITE_BASE'] ?? '/marie/';

/** Folders: every Markdown file below `from` is published below `to`; README.md becomes the index page. */
export const PUBLISHED_FOLDERS = [
  { from: 'docs/handbuch', to: 'handbuch' },
  { from: 'docs/adr', to: 'en/development/adr' },
];

/** Single documents. Documents that are not listed stay on GitHub, and a link to them leads there. */
export const PUBLISHED_FILES = [
  { from: 'docs/VISION.md', to: 'en/development/vision.md' },
  { from: 'docs/ARCHITECTURE.md', to: 'en/development/architecture.md' },
  { from: 'docs/DATA_MODEL.md', to: 'en/development/data-model.md' },
  { from: 'docs/ROADMAP.md', to: 'en/development/roadmap.md' },
  { from: 'docs/DEPLOYMENT.md', to: 'en/development/deployment.md' },
  { from: 'CONTRIBUTING.md', to: 'en/development/contributing.md' },
];

/** Generated pages: no "edit this page" link, and (being long lists) not in the search index. */
export const GENERATED_PREFIXES = ['docs/handbuch/befehle/'];

function markdownFiles(dir) {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return markdownFiles(path).map((rest) => `${name}/${rest}`);
    return name.endsWith('.md') ? [name] : [];
  });
}

/** Map of repository path -> path of the page below the content folder, for everything that is published. */
export function publishedPages() {
  const pages = new Map();
  for (const { from, to } of PUBLISHED_FOLDERS) {
    for (const file of markdownFiles(join(REPOSITORY_ROOT, from)).sort()) {
      pages.set(`${from}/${file}`, `${to}/${file.replace(/(^|\/)README\.md$/, '$1index.md')}`);
    }
  }
  for (const { from, to } of PUBLISHED_FILES) {
    if (!existsSync(join(REPOSITORY_ROOT, from))) throw new Error(`The website publishes ${from}, which does not exist.`);
    pages.set(from, to);
  }
  return pages;
}

/** The first heading of a Markdown file, without Markdown marks. */
export function titleOf(repositoryPath) {
  const match = /^#\s+(.+?)\s*$/m.exec(readFileSync(join(REPOSITORY_ROOT, repositoryPath), 'utf8'));
  if (match === null) throw new Error(`${repositoryPath} has no heading.`);
  return match[1].replace(/`/g, '').replace(/\*\*/g, '');
}

/**
 * The groups of the handbook as its own index page lists them (docs/handbuch/README.md): a heading, then a table
 * whose first column links a page. The index page is the one place that orders the handbook.
 */
export function handbookGroups() {
  const lines = readFileSync(join(REPOSITORY_ROOT, 'docs/handbuch/README.md'), 'utf8').split('\n');
  const groups = [];
  for (const line of lines) {
    const heading = /^##\s+(.+?)\s*$/.exec(line);
    if (heading !== null) {
      groups.push({ title: heading[1], pages: [] });
      continue;
    }
    const row = /^\|\s*\[([^\]]+)\]\(([^)]+\.md)\)\s*\|/.exec(line);
    if (row !== null && groups.length > 0) groups.at(-1).pages.push({ title: row[1], file: row[2] });
  }
  return groups.filter((group) => group.pages.length > 0);
}

/** The architecture decisions in their order: number and title from the first heading of each file. */
export function decisionRecords() {
  return readdirSync(join(REPOSITORY_ROOT, 'docs/adr'))
    .filter((name) => /^\d{4}-.*\.md$/.test(name))
    .sort()
    .map((name) => ({ file: name, number: name.slice(0, 4), title: titleOf(`docs/adr/${name}`).replace(/^ADR-\d{4}:\s*/, '') }));
}

/** The groups of the command reference, as its folder holds them. */
export function commandGroups() {
  return readdirSync(join(REPOSITORY_ROOT, 'docs/handbuch/befehle'))
    .filter((name) => name.endsWith('.md') && name !== 'README.md')
    .sort()
    .map((name) => ({ file: name, name: name.slice(0, -3) }));
}

/**
 * A heading as an anchor, the way GitHub builds it (the same rule as scripts/check-handbook-links.mjs), so that the
 * anchors in the documents hold on GitHub and on the website alike.
 */
export function githubSlug(heading) {
  return heading
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s_-]/gu, '')
    .replace(/\s/g, '-');
}
