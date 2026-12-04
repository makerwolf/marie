// Real receipts, scans and bank files must never enter the repository
// (docs/AI.md 6.3). Documents and images are only allowed in the listed
// places, which hold dummy data and documentation assets.
import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

const allowedPrefixes = ['packages/bench/fixtures/synthetic/', 'docs/assets/'];
const forbiddenPrefixes = ['private/', 'bench-private/'];
const guarded = /\.(pdf|jpe?g|png|heic|heif|tiff?|webp|bmp|gif|camt|sta|mt940|xml|csv)$/i;

export function findOffenders(files) {
  return files.filter(
    (file) =>
      forbiddenPrefixes.some((prefix) => file === prefix.slice(0, -1) || file.startsWith(prefix)) ||
      (guarded.test(file) && !allowedPrefixes.some((prefix) => file.startsWith(prefix))),
  );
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
  console.log(`Files ok: ${files.length} files, no documents or images outside ${allowedPrefixes.join(', ')}.`);
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  main();
}
