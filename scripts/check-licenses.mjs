// Every dependency of every workspace package must have a licence that can be combined with EUPL-1.2
// (docs/adr/0003-license-eupl-1-2.md). Unknown licences fail the check and
// need an explicit decision.
import { execFileSync } from 'node:child_process';

const allowed = new Set([
  'MIT', 'MIT-0', 'ISC', '0BSD', 'BSD-2-Clause', 'BSD-3-Clause', 'Apache-2.0', 'BlueOak-1.0.0',
  'CC0-1.0', 'CC-BY-4.0', 'Unlicense', 'Python-2.0', 'Zlib',
  'MPL-2.0', 'LGPL-2.1-only', 'LGPL-2.1-or-later', 'LGPL-3.0-only', 'LGPL-3.0-or-later',
  'EUPL-1.1', 'EUPL-1.2',
  // Fonts only: the SIL Open Font License allows embedding in documents.
  'OFL-1.1',
]);

// "A OR B" is fine if one side is allowed; "A AND B" needs both.
function isAllowed(expression) {
  const cleaned = expression.replace(/[()]/g, ' ').trim();
  return cleaned.split(/\s+OR\s+/i).some((option) => option.split(/\s+AND\s+/i).every((id) => allowed.has(id.trim())));
}

// When started through a package script, npm_execpath is the running pnpm:
// a script for older versions, a native binary for newer ones.
const execPath = process.env.npm_execpath;
const viaNode = execPath !== undefined && /\.[cm]?js$/.test(execPath);
const command = execPath === undefined ? 'pnpm' : viaNode ? process.execPath : execPath;
const prefix = viaNode ? [execPath] : [];
const raw = execFileSync(command, [...prefix, 'licenses', 'list', '--recursive', '--json'], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
const byLicense = JSON.parse(raw);

const offenders = [];
let count = 0;
for (const [license, packages] of Object.entries(byLicense)) {
  count += packages.length;
  if (!isAllowed(license)) {
    for (const pkg of packages) offenders.push(`${pkg.name} (${license})`);
  }
}

if (offenders.length > 0) {
  console.error('Dependencies with a licence that is not on the allow list:\n' + offenders.join('\n'));
  process.exit(1);
}
console.log(`Licences ok: ${count} packages, all on the allow list.`);
