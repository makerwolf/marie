// Guards the rule that the core knows no country (docs/adr/0008-country-modules.md):
// it may import the country interface, never a country module, and it may not
// contain country-specific vocabulary or numbers. The same holds for the
// country-neutral ledger, files, receipts and invoicing packages, which also must not touch SQL, a driver
// or a storage adapter (@marie/files holds the storage port, @marie/storage-* the adapters).
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const guardedPackages = ['core', 'ledger', 'files', 'bank', 'receipts', 'invoicing', 'country-api'];
const isolatedUtilityPackages = ['einvoice', 'import-sevdesk', 'richtext'];

const NODE_IO_BUILTINS = 'fs|fs/promises|net|http|https|child_process|tls|dgram|cluster|worker_threads';
const specifierRule = (patternBody, why) => ({
  pattern: new RegExp(`(?:\\bfrom\\s+|\\bimport\\s*\\(\\s*|\\brequire\\s*\\(\\s*)(?:'|")(${patternBody})(?:'|"|/)`, 'g'),
  why,
});

const guardedImportRules = [
  specifierRule('@marie/country-(?!api(?:[\'"/]))[A-Za-z0-9_-]+', 'imports a country module'),
  specifierRule('@marie/storage-[^\\s\'"]+', 'imports a storage adapter (only @marie/server composes adapters)'),
  specifierRule('@marie/db', 'imports @marie/db (persistence belongs in @marie/db)'),
  specifierRule(`(?:node:)?(?:${NODE_IO_BUILTINS})`, 'touches the file system or the network directly (storage stays behind the port)'),
];

const isolatedUtilityImportRules = [
  specifierRule('@marie/db', 'imports @marie/db (utility package must stay DB-free)'),
  specifierRule('@marie/country-(?!api(?:[\'"/]))[A-Za-z0-9_-]+', 'imports a country module'),
  specifierRule('@marie/storage-[^\\s\'"]+', 'imports a storage adapter (only @marie/server composes adapters)'),
  specifierRule('@marie/server', 'imports @marie/server'),
];

const guardedLineRules = [
  { pattern: /['"](AT|DE|CH)['"]/, why: 'contains a country code literal' },
  { pattern: /\b(UVA|U30|E1a|E 1a|Kleinunternehmer|FinanzOnline|UStG|EStG|BAO|ELSTER)\b/, why: 'contains country-specific vocabulary' },
];

// The YAXI client libraries (routex-client, routex-models, ...) belong to the adapter package only (ADR-0032): everything else reaches a
// bank through the `BankConnection` interface of @marie/bank.
const ROUTEX_OWNER = 'bank-yaxi';
const routexImportRule = specifierRule('routex-[A-Za-z0-9_-]+', 'imports a YAXI library (only packages/bank-yaxi may)');

function lineNumberAt(text, index) {
  return text.slice(0, index).split('\n').length;
}

function stripCommentsKeepingLines(source) {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, (block) => block.replace(/[^\n]/g, ' '))
    .replace(/(^|[^:])\/\/.*$/gm, '$1');
}

export function checkSource(relFile, source) {
  const problems = [];
  const parts = relFile.split(/[\\/]/);
  const pkgIndex = parts.indexOf('packages');
  const pkgName = pkgIndex >= 0 ? parts[pkgIndex + 1] : undefined;
  const isTest = /\.(test|spec)\.[cm]?tsx?$/.test(relFile);

  if (pkgName !== undefined && guardedPackages.includes(pkgName)) {
    for (const rule of guardedImportRules) {
      rule.pattern.lastIndex = 0;
      for (const match of source.matchAll(rule.pattern)) {
        const line = lineNumberAt(source, match.index);
        problems.push(`${relFile}:${line} ${rule.why}: ${match[0].replace(/\s+/g, ' ').trim()}`);
      }
    }
    const lineSource = pkgName === 'country-api' ? stripCommentsKeepingLines(source) : source;
    const lines = lineSource.split('\n');
    lines.forEach((line, index) => {
      for (const { pattern, why } of guardedLineRules) {
        if (pattern.test(line)) problems.push(`${relFile}:${index + 1} ${why}: ${line.trim()}`);
      }
    });
  } else if (pkgName !== undefined && isolatedUtilityPackages.includes(pkgName) && !isTest) {
    for (const rule of isolatedUtilityImportRules) {
      rule.pattern.lastIndex = 0;
      for (const match of source.matchAll(rule.pattern)) {
        const line = lineNumberAt(source, match.index);
        problems.push(`${relFile}:${line} ${rule.why}: ${match[0].replace(/\s+/g, ' ').trim()}`);
      }
    }
  }
  return problems;
}

/** A source file outside packages/bank-yaxi that imports a `routex-*` package. */
export function checkRoutexImports(relFile, source) {
  const parts = relFile.split(/[\\/]/);
  const pkgIndex = parts.indexOf('packages');
  if (pkgIndex < 0 || parts[pkgIndex + 1] === ROUTEX_OWNER) return [];
  const problems = [];
  routexImportRule.pattern.lastIndex = 0;
  for (const match of source.matchAll(routexImportRule.pattern)) {
    problems.push(`${relFile}:${lineNumberAt(source, match.index)} ${routexImportRule.why}: ${match[0].replace(/\s+/g, ' ').trim()}`);
  }
  return problems;
}

function* sourceFiles(dir) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name === 'dist') continue;
    const path = join(dir, entry.name);
    if (entry.isDirectory()) yield* sourceFiles(path);
    else if (/\.(ts|tsx|json)$/.test(entry.name)) yield path;
  }
}

// The image installs production dependencies only (deploy: `pnpm install --prod`), while the workspace links
// devDependencies too: a package that runs code of a devDependency passes every test and fails at the start of the image.
// Test files and test helpers are left out, and so is the web app, which is bundled. `import type` leaves no import behind.
const TEST_FILE = /(?:\.test|\.scenario|[-/.]testing|test-run)\.ts$/;
const runtimeImport = /^(?:import|export)\s+(?!type\b)(?:[^;'"]*?\sfrom\s+)?['"]([@\w][\w@/.:-]*)['"]|\bimport\s*\(\s*['"]([@\w][\w@/.:-]*)['"]/gm;

export function checkRuntimeDependencies(relFile, source, manifest) {
  if (TEST_FILE.test(relFile)) return [];
  const problems = [];
  for (const match of source.matchAll(runtimeImport)) {
    const specifier = match[1] ?? match[2];
    if (specifier.startsWith('node:')) continue;
    const name = specifier.split('/').slice(0, specifier.startsWith('@') ? 2 : 1).join('/');
    if (name === manifest.name || name in { ...manifest.dependencies, ...manifest.peerDependencies, ...manifest.optionalDependencies }) continue;
    problems.push(`${relFile}:${lineNumberAt(source, match.index)} imports ${name}, which is not in "dependencies" of its package.json (missing in the production image)`);
  }
  return problems;
}

function main() {
  const problems = [];
  for (const entry of readdirSync(join(root, 'packages'), { withFileTypes: true })) {
    if (!entry.isDirectory() || entry.name === 'web') continue;
    const dir = join(root, 'packages', entry.name);
    const manifest = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'));
    for (const file of sourceFiles(join(dir, 'src'))) {
      if (file.endsWith('.ts')) problems.push(...checkRuntimeDependencies(relative(root, file), readFileSync(file, 'utf8'), manifest));
    }
  }
  for (const name of [...guardedPackages, ...isolatedUtilityPackages]) {
    const dir = join(root, 'packages', name);
    for (const file of sourceFiles(dir)) {
      const source = readFileSync(file, 'utf8');
      problems.push(...checkSource(relative(root, file), source));
    }

    const manifest = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'));
    const depSet = guardedPackages.includes(name) ? { ...manifest.dependencies, ...manifest.devDependencies } : (manifest.dependencies ?? {});
    for (const dependency of Object.keys(depSet)) {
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
      if (isolatedUtilityPackages.includes(name) && dependency === '@marie/server') {
        problems.push(`packages/${name}/package.json depends on @marie/server`);
      }
    }
  }
  // The dependency direction is db -> ledger -> core, never the other way round.
  const coreManifest = JSON.parse(readFileSync(join(root, 'packages/core/package.json'), 'utf8'));
  if ('@marie/ledger' in { ...coreManifest.dependencies, ...coreManifest.devDependencies }) {
    problems.push('packages/core/package.json depends on @marie/ledger');
  }

  // The YAXI client libraries: the adapter package only (every package, @marie/server included).
  for (const entry of readdirSync(join(root, 'packages'), { withFileTypes: true })) {
    if (!entry.isDirectory() || entry.name === ROUTEX_OWNER) continue;
    const manifest = JSON.parse(readFileSync(join(root, 'packages', entry.name, 'package.json'), 'utf8'));
    const routexDependencies = Object.keys({ ...manifest.dependencies, ...manifest.devDependencies, ...manifest.optionalDependencies }).filter((name) => name.startsWith('routex-'));
    if (routexDependencies.length > 0) {
      problems.push(`packages/${entry.name}/package.json depends on ${routexDependencies.join(', ')}: only packages/${ROUTEX_OWNER} uses the YAXI libraries`);
    }
    for (const file of sourceFiles(join(root, 'packages', entry.name))) {
      if (/\.(ts|tsx)$/.test(file)) problems.push(...checkRoutexImports(relative(root, file), readFileSync(file, 'utf8')));
    }
  }

  // The YAXI adapter is composed by @marie/server and nobody else (ADR-0032): `@marie/bank` and the other packages reach a bank through the interface.
  for (const entry of readdirSync(join(root, 'packages'), { withFileTypes: true })) {
    if (!entry.isDirectory() || entry.name === 'server' || entry.name === ROUTEX_OWNER) continue;
    const manifest = JSON.parse(readFileSync(join(root, 'packages', entry.name, 'package.json'), 'utf8'));
    if ('@marie/bank-yaxi' in { ...manifest.dependencies, ...manifest.devDependencies }) {
      problems.push(`packages/${entry.name}/package.json depends on @marie/bank-yaxi: only @marie/server composes the YAXI adapter`);
    }
  }

  // The Erste Connect adapter is composed by @marie/server and nobody else (ADR-0077), like the YAXI adapter.
  for (const entry of readdirSync(join(root, 'packages'), { withFileTypes: true })) {
    if (!entry.isDirectory() || entry.name === 'server' || entry.name === 'bank-erste') continue;
    const manifest = JSON.parse(readFileSync(join(root, 'packages', entry.name, 'package.json'), 'utf8'));
    if ('@marie/bank-erste' in { ...manifest.dependencies, ...manifest.devDependencies, ...manifest.optionalDependencies }) {
      problems.push(`packages/${entry.name}/package.json depends on @marie/bank-erste: only @marie/server composes the Erste Connect adapter`);
    }
  }

  // The composition root: only @marie/server wires the database package and a
  // country module to the ledger (production dependencies and non-test sources).
  // Tests of other packages may do so through devDependencies.
  const isImport = /(?:from\s+|import\s*\(\s*|require\s*\(\s*)['"]@marie\/db['"/]/;
  const isCountryImport = /(?:from\s+|import\s*\(\s*|require\s*\(\s*)['"]@marie\/country-(?!api['"/])/;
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
      if (isImport.test(source) && isCountryImport.test(source)) {
        problems.push(`${relative(root, file)} imports @marie/db and a country module: only @marie/server composes them`);
      }
    }
  }

  if (problems.length > 0) {
    console.error('The core, ledger, files, receipts and invoicing packages must stay country-neutral and free of persistence and storage adapters; only @marie/server composes the database, storage adapters and a country module:\n' + problems.join('\n'));
    process.exit(1);
  }
  console.log('Boundaries ok: core, ledger, files, receipts, invoicing and country-api are country-neutral and free of persistence and storage adapters; only @marie/server composes the database, storage and a country module.');
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  main();
}
