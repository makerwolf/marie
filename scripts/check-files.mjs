// Real receipts, scans and bank files must never enter the repository
// (docs/AI.md 6.3). Documents and images are only allowed in the listed
// places, which hold dummy data and documentation assets.
import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

const allowedPrefixes = ['packages/bench/fixtures/synthetic/', 'docs/assets/'];
// The feed of the app's updates, written by macos/release.sh.
const allowedFiles = ['site/public/appcast.xml'];
const forbiddenPrefixes = ['private/', 'bench-private/'];
const guarded = /\.(pdf|jpe?g|png|heic|heif|tiff?|webp|bmp|gif|camt|sta|mt940|xml|csv)$/i;

export function findOffenders(files) {
  return files.filter(
    (file) =>
      forbiddenPrefixes.some((prefix) => file === prefix.slice(0, -1) || file.startsWith(prefix)) ||
      (guarded.test(file) && !allowedFiles.includes(file) && !allowedPrefixes.some((prefix) => file.startsWith(prefix))),
  );
}

// Vite names CSS-module classes `<FileBaseName>_<local>` (packages/web/vite.config.ts), which is unique only while no
// two `*.module.css` files share a base name.
export function findDuplicateCssModules(files) {
  const byName = new Map();
  for (const file of files.filter((f) => f.endsWith('.module.css'))) {
    const name = file.slice(file.lastIndexOf('/') + 1);
    byName.set(name, [...(byName.get(name) ?? []), file]);
  }
  return [...byName.values()].filter((paths) => paths.length > 1).flat();
}

function main() {
  const files = execFileSync('git', ['ls-files', '--cached', '--others', '--exclude-standard', '-z'], { encoding: 'utf8' })
    .split('\0')
    .filter(Boolean);

  const offenders = findOffenders(files);

  if (offenders.length > 0) {
    console.error(
      'Documents or images outside the allowed folders. Real receipts stay outside the repository:\n' + offenders.join('\n'),
    );
    process.exit(1);
  }
  const duplicates = findDuplicateCssModules(files);
  if (duplicates.length > 0) {
    console.error('CSS module files share a base name, so their class names would collide:\n' + duplicates.join('\n'));
    process.exit(1);
  }
  console.log(`Files ok: ${files.length} files, no documents or images outside ${allowedPrefixes.join(', ')}.`);
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  main();
}
