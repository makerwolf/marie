// Real receipts, scans and bank files must never enter the repository
// (docs/AI.md 6.3). Documents and images are only allowed in the listed
// places, which hold dummy data and documentation assets.
import { execFileSync } from 'node:child_process';

const allowedPrefixes = ['packages/bench/fixtures/synthetic/', 'docs/assets/'];
const guarded = /\.(pdf|jpe?g|png|heic|heif|tiff?|webp|bmp|gif|camt|sta|mt940)$/i;

const files = execFileSync('git', ['ls-files', '--cached', '--others', '--exclude-standard', '-z'], { encoding: 'utf8' })
  .split('\0')
  .filter(Boolean);

const offenders = files.filter((file) => guarded.test(file) && !allowedPrefixes.some((prefix) => file.startsWith(prefix)));

if (offenders.length > 0) {
  console.error(
    'Documents or images outside the allowed folders. Real receipts stay outside the repository:\n' + offenders.join('\n'),
  );
  process.exit(1);
}
console.log(`Files ok: ${files.length} files, no documents or images outside ${allowedPrefixes.join(', ')}.`);
