// Assembles the pages of the website in site/.content (which git ignores) from three sources:
//
//   site/pages                 the pages written for the website
//   docs/handbuch, docs/...    the documents the repository keeps anyway (site/sources.mjs lists them)
//   docs/assets/screenshots    the screenshots (site/scripts/screenshots.mjs writes them)
//
// A document keeps its text. Three things change on the way: its relative links (to a page of the website where the
// target is published, to GitHub where it is not), a front matter that names the source file, and, for the handbook
// pages listed in site/screenshots.json, a screenshot under the title.
//
//   node site/scripts/prepare.mjs
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, posix } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DEFAULT_BRANCH, GENERATED_PREFIXES, REPOSITORY_ROOT, REPOSITORY_URL, publishedPages } from '../sources.mjs';

const site = fileURLToPath(new URL('..', import.meta.url));
const content = join(site, '.content');
const pages = publishedPages();
const shots = JSON.parse(readFileSync(join(site, 'screenshots.json'), 'utf8'));

/** Where a relative link of a document leads on the website. */
function rewriteLink(target, fromRepositoryPath) {
  if (/^([a-z][a-z0-9+.-]*:|#|\/\/)/i.test(target)) return target;
  const [path, anchor] = target.split('#', 2);
  const hash = anchor === undefined ? '' : `#${anchor}`;
  const resolved = posix.normalize(posix.join(posix.dirname(fromRepositoryPath), decodeURI(path)));
  if (resolved.startsWith('..')) return target;
  const clean = resolved.replace(/\/$/, '');
  const page = pages.get(clean) ?? pages.get(`${clean}/README.md`);
  if (page !== undefined) return `/${page}${hash}`;
  const onDisk = join(REPOSITORY_ROOT, clean);
  if (!existsSync(onDisk)) throw new Error(`${fromRepositoryPath} links to ${target}, which does not exist.`);
  const kind = statSync(onDisk).isDirectory() ? 'tree' : 'blob';
  return `${REPOSITORY_URL}/${kind}/${DEFAULT_BRANCH}/${encodeURI(clean)}${hash}`;
}

/**
 * A page of the website is compiled as a Vue template, a document of the repository is plain Markdown. Outside code,
 * a `<` that does not open one of the few HTML elements the documents use, and `{{`, would be read as template
 * syntax ("<organizationId>" in a sentence); they are written as characters.
 */
function asPlainText(prose) {
  return prose.replace(/<(?!\/?(?:details|summary|br|sub|sup|kbd)\b|!--|https?:\/\/)/g, '&lt;').replace(/\{\{/g, '&#123;&#123;');
}

/** Rewrites the Markdown links outside code: fenced blocks and inline code keep their text. */
function rewriteLinks(text, fromRepositoryPath) {
  const parts = text.split(/(^```[\s\S]*?^```[^\n]*$|`[^`\n]*`)/m);
  return parts
    .map((part, index) =>
      index % 2 === 1
        ? part
        : asPlainText(part).replace(/(\]\()([^)\s]+)((?:\s+"[^"]*")?\))/g, (_, open, target, close) => `${open}${rewriteLink(target, fromRepositoryPath)}${close}`),
    )
    .join('');
}

function frontMatter(fields) {
  const lines = Object.entries(fields).map(([key, value]) => `${key}: ${JSON.stringify(value)}`);
  return `---\n${lines.join('\n')}\n---\n\n`;
}

/** The screenshot of a handbook page, placed under its title. */
function withScreenshot(text, repositoryPath) {
  const shot = shots.find((entry) => entry.handbook !== undefined && `docs/handbuch/${entry.handbook}` === repositoryPath);
  if (shot === undefined) return text;
  const figure = `<Shot name="${shot.name}" alt="${shot.alt.replace(/"/g, '&quot;')}"${shot.phone === true ? ' phone' : ''} />`;
  const withFigure = text.replace(/^(#\s+.+\n)/m, `$1\n${figure}\n`);
  if (withFigure === text) throw new Error(`${repositoryPath} has no title to place the screenshot under.`);
  return withFigure;
}

rmSync(content, { recursive: true, force: true });
mkdirSync(content, { recursive: true });
cpSync(join(site, 'pages'), content, { recursive: true });

for (const [from, to] of pages) {
  const generated = GENERATED_PREFIXES.some((prefix) => from.startsWith(prefix));
  const isIndex = to.endsWith('index.md');
  const fields = { sourcePath: from, ...(generated ? { editLink: false } : {}), ...(generated && !isIndex ? { search: false } : {}) };
  const text = withScreenshot(rewriteLinks(readFileSync(join(REPOSITORY_ROOT, from), 'utf8'), from), from);
  const target = join(content, to);
  if (existsSync(target)) throw new Error(`Two sources for the page ${to}: site/pages and ${from}.`);
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, frontMatter(fields) + text);
}

const screenshots = join(REPOSITORY_ROOT, 'docs/assets/screenshots');
if (existsSync(screenshots)) cpSync(screenshots, join(content, 'public/screenshots'), { recursive: true });
cpSync(join(site, 'public'), join(content, 'public'), { recursive: true });

console.log(`Website content: ${pages.size} documents from the repository and the pages of site/pages, in site/.content.`);
