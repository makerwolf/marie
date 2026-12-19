// Writes the screenshots of the website from a screenshot run of the end-to-end tests.
//
// The pictures show the application with the invented data of the tests, never real books. site/screenshots.json
// lists them: `name` (the file the website uses), `source` (the picture of the test run), and optionally `top` and
// `height` (the part to cut out; a picture taken of a scrolled page has its header at `top`), `phone` (a narrow
// picture), `alt` (what it shows, for people who do not see it) and `handbook` (the handbook page that shows it
// under its title). The German pictures are taken, light and dark, and written as WebP to docs/assets/screenshots.
//
//   MARIE_E2E_SCREENSHOTS=1 pnpm test:e2e          (needs pnpm db:up; writes .data/e2e-screenshots)
//   node site/scripts/screenshots.mjs [directory]  (needs cwebp, on a Mac: brew install webp)
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, openSync, readFileSync, readSync, closeSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { REPOSITORY_ROOT } from '../sources.mjs';

const site = fileURLToPath(new URL('..', import.meta.url));
const source = resolve(process.argv[2] ?? join(REPOSITORY_ROOT, '.data/e2e-screenshots'));
const target = join(REPOSITORY_ROOT, 'docs/assets/screenshots');
const shots = JSON.parse(readFileSync(join(site, 'screenshots.json'), 'utf8'));
const looks = [
  { folder: 'de-AT-light', to: 'light' },
  { folder: 'de-AT-dark', to: 'dark' },
];
/** The window of the test browser; a longer picture is cut to it unless the list says otherwise. */
const DESKTOP_HEIGHT = 800;
const PHONE_HEIGHT = 740;

/** Width and height of a PNG, from its header. */
function sizeOf(path) {
  const header = Buffer.alloc(24);
  const file = openSync(path, 'r');
  readSync(file, header, 0, 24, 0);
  closeSync(file);
  return { width: header.readUInt32BE(16), height: header.readUInt32BE(20) };
}

try {
  execFileSync('cwebp', ['-version'], { stdio: 'ignore' });
} catch {
  console.error('cwebp is not installed (on a Mac: brew install webp).');
  process.exit(1);
}

const names = new Set();
for (const shot of shots) {
  if (names.has(shot.name)) throw new Error(`Two screenshots are named ${shot.name}.`);
  names.add(shot.name);
}

rmSync(target, { recursive: true, force: true });
for (const look of looks) {
  mkdirSync(join(target, look.to), { recursive: true });
  for (const shot of shots) {
    const from = join(source, look.folder, `${shot.source}.png`);
    if (!existsSync(from)) throw new Error(`${from} is missing: run the end-to-end tests with MARIE_E2E_SCREENSHOTS=1 first.`);
    const { width, height } = sizeOf(from);
    const top = shot.top ?? 0;
    const wanted = shot.height ?? (shot.phone === true ? PHONE_HEIGHT : DESKTOP_HEIGHT);
    const cut = Math.min(wanted, height - top);
    if (cut <= 0) throw new Error(`${shot.name}: top ${top} lies below the picture (${height} high).`);
    execFileSync('cwebp', ['-quiet', '-q', '82', '-m', '6', '-crop', '0', String(top), String(width), String(cut), from, '-o', join(target, look.to, `${shot.name}.webp`)]);
  }
}
console.log(`${shots.length} screenshots, light and dark, written to docs/assets/screenshots.`);
