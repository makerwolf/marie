// Guards the rule that the core knows no country (docs/adr/0008-country-modules.md):
// it may import the country interface, never a country module, and it may not
// contain country-specific vocabulary or numbers. The same holds for the
// country-neutral ledger, files, receipts and invoicing packages, which also must not touch SQL, a driver
// or a storage adapter (@marie/files holds the storage port, @marie/storage-* the adapters).
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';

const root = new URL('..', import.meta.url).pathname;
const guardedPackages = ['core', 'ledger', 'files', 'bank', 'receipts', 'invoicing'];

const forbidden = [
  { pattern: /from\s+['"]@marie\/country-(?!api['"/])/, why: 'imports a country module' },
  { pattern: /['"](AT|DE|CH)['"]/, why: 'contains a country code literal' },
  { pattern: /\b(UVA|U30|E1a|E 1a|Kleinunternehmer|FinanzOnline|UStG|EStG|BAO|ELSTER)\b/, why: 'contains country-specific vocabulary' },
  // Bytes of files live behind the FileStore port of @marie/files; adapters are chosen by @marie/server only.
  { pattern: /from\s+['"]@marie\/storage-/, why: 'imports a storage adapter (only @marie/server composes adapters)' },
  { pattern: /from\s+['"]node:(fs|fs\/promises|net|http|https|child_process)['"]/, why: 'touches the file system or the network directly (storage stays behind the port)' },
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
for (const name of guardedPackages) {
  const dir = join(root, 'packages', name);
  for (const file of sourceFiles(dir)) {
    const lines = readFileSync(file, 'utf8').split('\n');
    lines.forEach((line, index) => {
      for (const { pattern, why } of forbidden) {
        if (pattern.test(line)) problems.push(`${relative(root, file)}:${index + 1} ${why}: ${line.trim()}`);
      }
    });
  }

  const manifest = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'));
  for (const dependency of Object.keys({ ...manifest.dependencies, ...manifest.devDependencies })) {
    if (dependency.startsWith('@marie/country-') && dependency !== '@marie/country-api') {
      problems.push(`packages/${name}/package.json depends on ${dependency}`);
    }
    // Persistence stays behind ports: the core and the ledger know no driver and no database package.
    if (['pg', 'kysely', '@marie/db'].includes(dependency)) {
      problems.push(`packages/${name}/package.json depends on ${dependency} (persistence belongs in @marie/db)`);
    }
    // Same for file storage: the port is @marie/files, adapters (@marie/storage-*, S3 SDKs) are for the composition root.
    if (dependency.startsWith('@marie/storage-') || dependency.startsWith('@aws-sdk/') || dependency === 'minio') {
      problems.push(`packages/${name}/package.json depends on ${dependency} (file storage adapters belong to @marie/server)`);
    }
  }
}
// The dependency direction is db -> ledger -> core, never the other way round.
const coreManifest = JSON.parse(readFileSync(join(root, 'packages/core/package.json'), 'utf8'));
if ('@marie/ledger' in { ...coreManifest.dependencies, ...coreManifest.devDependencies }) {
  problems.push('packages/core/package.json depends on @marie/ledger');
}

// The composition root: only @marie/server wires the database package and a
// country module to the ledger (production dependencies and non-test sources).
// Tests of other packages may do so through devDependencies.
const isImport = (name) => new RegExp(`from\\s+['"]${name}['"/]`);
for (const entry of readdirSync(join(root, 'packages'), { withFileTypes: true })) {
  if (!entry.isDirectory() || entry.name === 'server') continue;
  const manifest = JSON.parse(readFileSync(join(root, 'packages', entry.name, 'package.json'), 'utf8'));
  const dependencies = Object.keys(manifest.dependencies ?? {});
  const countries = dependencies.filter((name) => name.startsWith('@marie/country-') && name !== '@marie/country-api');
  if (dependencies.includes('@marie/db') && countries.length > 0) {
    problems.push(`packages/${entry.name}/package.json depends on @marie/db and ${countries.join(', ')}: only @marie/server composes them`);
  }
  // A storage adapter is wired in by the composition root and by nobody else.
  const adapters = dependencies.filter((name) => name.startsWith('@marie/storage-'));
  if (adapters.length > 0) {
    problems.push(`packages/${entry.name}/package.json depends on ${adapters.join(', ')}: only @marie/server composes storage adapters`);
  }
  if (entry.name !== 'db' && dependencies.includes('@marie/db')) {
    problems.push(`packages/${entry.name}/package.json depends on @marie/db: only @marie/server uses the database package`);
  }
  for (const file of sourceFiles(join(root, 'packages', entry.name))) {
    if (/\.test\.ts$/.test(file) || !file.endsWith('.ts')) continue;
    const source = readFileSync(file, 'utf8');
    if (isImport('@marie/db').test(source) && /from\s+['"]@marie\/country-(?!api['"/])/.test(source)) {
      problems.push(`${relative(root, file)} imports @marie/db and a country module: only @marie/server composes them`);
    }
  }
}

if (problems.length > 0) {
  console.error('The core, ledger, files, receipts and invoicing packages must stay country-neutral and free of persistence and storage adapters; only @marie/server composes the database, storage adapters and a country module:\n' + problems.join('\n'));
  process.exit(1);
}
console.log('Boundaries ok: core, ledger, files, receipts and invoicing are country-neutral and free of persistence and storage adapters; only @marie/server composes the database, storage and a country module.');
