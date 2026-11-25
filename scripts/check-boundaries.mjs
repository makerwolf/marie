// Guards the rule that the core knows no country (docs/adr/0008-country-modules.md):
// it may import the country interface, never a country module, and it may not
// contain country-specific vocabulary or numbers.
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';

const root = new URL('..', import.meta.url).pathname;
const coreDir = join(root, 'packages/core');

const forbidden = [
  { pattern: /from\s+['"]@marie\/country-(?!api['"/])/, why: 'imports a country module' },
  { pattern: /['"](AT|DE|CH)['"]/, why: 'contains a country code literal' },
  { pattern: /\b(UVA|U30|E1a|E 1a|Kleinunternehmer|FinanzOnline|UStG|EStG|BAO|ELSTER)\b/, why: 'contains country-specific vocabulary' },
];

function* sourceFiles(dir) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name === 'dist') continue;
    const path = join(dir, entry.name);
    if (entry.isDirectory()) yield* sourceFiles(path);
    else if (/\.(ts|tsx|json)$/.test(entry.name)) yield path;
  }
}

const problems = [];
for (const file of sourceFiles(coreDir)) {
  const lines = readFileSync(file, 'utf8').split('\n');
  lines.forEach((line, index) => {
    for (const { pattern, why } of forbidden) {
      if (pattern.test(line)) problems.push(`${relative(root, file)}:${index + 1} ${why}: ${line.trim()}`);
    }
  });
}

const corePackage = JSON.parse(readFileSync(join(coreDir, 'package.json'), 'utf8'));
for (const name of Object.keys({ ...corePackage.dependencies, ...corePackage.devDependencies })) {
  if (name.startsWith('@marie/country-') && name !== '@marie/country-api') {
    problems.push(`packages/core/package.json depends on ${name}`);
  }
}

if (problems.length > 0) {
  console.error('The core must stay country-neutral:\n' + problems.join('\n'));
  process.exit(1);
}
console.log('Boundaries ok: the core is country-neutral.');
