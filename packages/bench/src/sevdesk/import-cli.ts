#!/usr/bin/env node
/**
 * Usage: pnpm --filter @marie/bench import:sevdesk -- [--export <dir>] [--out <dir>]
 * Defaults (relative to the repository root): private/sevdesk-export -> bench-private/sevdesk.
 * Relative paths are resolved against the directory pnpm was started in.
 * Refuses to write anywhere that git does not ignore.
 */
import { resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { assertOutputIgnored, gitIgnores } from './guard.js';
import { formatSummary, runImport } from './import.js';

async function main(argv: string[]): Promise<void> {
  const args = argv.filter((a, i) => !(a === '--' && i === 0));
  const { values } = parseArgs({ args, options: { export: { type: 'string' }, out: { type: 'string' } }, strict: true });
  // packages/bench/dist/src/sevdesk -> repository root
  const repositoryRoot = resolve(import.meta.dirname, '..', '..', '..', '..', '..');
  const base = process.env['INIT_CWD'] ?? process.cwd();
  const exportDir = values.export === undefined ? resolve(repositoryRoot, 'private', 'sevdesk-export') : resolve(base, values.export);
  const outDir = values.out === undefined ? resolve(repositoryRoot, 'bench-private', 'sevdesk') : resolve(base, values.out);
  const isIgnored = (probe: string): boolean => gitIgnores(probe, repositoryRoot);
  assertOutputIgnored(outDir, isIgnored); // fail before reading anything
  process.stdout.write(formatSummary(await runImport({ exportDir, outDir, isIgnored })));
  process.stdout.write('\nlocal report: <out>/import-report.json (git-ignored)\n');
}

main(process.argv.slice(2)).catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
});
