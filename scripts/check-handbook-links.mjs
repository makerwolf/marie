// Checks the relative links of the handbook (docs/handbuch): every linked file exists, and an anchor names a heading
// of the linked page (slugs as GitHub builds them). Links to the web are not followed.
//
//   node scripts/check-handbook-links.mjs
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const handbook = join(root, 'docs/handbuch');

function markdownFiles(dir) {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return markdownFiles(path);
    return name.endsWith('.md') ? [path] : [];
  });
}

/** Text outside fenced code blocks and inline code. */
function prose(content) {
  return content.replace(/^```[\s\S]*?^```/gm, '').replace(/`[^`\n]*`/g, (code) => code.replace(/[[\]()]/g, ' '));
}

function slug(heading) {
  return heading
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s_-]/gu, '')
    .replace(/\s/g, '-');
}

const anchorsByFile = new Map();
function anchorsOf(path) {
  if (!anchorsByFile.has(path)) {
    const seen = new Map();
    const anchors = new Set();
    const withoutFences = readFileSync(path, 'utf8').replace(/^```[\s\S]*?^```/gm, '');
    for (const match of withoutFences.matchAll(/^#{1,6}\s+(.+?)\s*$/gm)) {
      const base = slug(match[1].replace(/`/g, '').replace(/\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/\*\*/g, ''));
      const count = seen.get(base) ?? 0;
      seen.set(base, count + 1);
      anchors.add(count === 0 ? base : `${base}-${count}`);
    }
    anchorsByFile.set(path, anchors);
  }
  return anchorsByFile.get(path);
}

const problems = [];
const files = markdownFiles(handbook);
let links = 0;
for (const file of files) {
  for (const match of prose(readFileSync(file, 'utf8')).matchAll(/\[[^\]]*\]\(([^)\s]+)\)/g)) {
    const target = match[1];
    if (/^[a-z][a-z0-9+.-]*:/i.test(target)) continue;
    links += 1;
    const [pathPart, anchor] = target.split('#');
    const path = pathPart === '' ? file : resolve(dirname(file), decodeURIComponent(pathPart));
    if (!existsSync(path)) {
      problems.push(`${relative(root, file)}: ${target} (no such file)`);
      continue;
    }
    if (anchor !== undefined && anchor !== '' && path.endsWith('.md') && !anchorsOf(path).has(decodeURIComponent(anchor).toLowerCase())) {
      problems.push(`${relative(root, file)}: ${target} (no such heading)`);
    }
  }
}

if (problems.length > 0) {
  console.error(`Handbook links: ${problems.length} broken.\n${problems.join('\n')}`);
  process.exit(1);
}
console.log(`Handbook links ok: ${links} links in ${files.length} pages.`);
