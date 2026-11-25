#!/usr/bin/env node
/**
 * Usage: pnpm --filter @marie/bench bench -- --dataset <dir> --extractor <id>
 *          [--out <file>] [--split dev|heldout|all] [--target-precision 0.995]
 * Relative paths are resolved against the directory pnpm was started in.
 */
import { mkdir, writeFile } from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { loadDataset, SPLITS, type Split } from './dataset.js';
import { createExtractor, EXTRACTOR_IDS } from './extractors/index.js';
import { formatMarkdown, formatText } from './report.js';
import { runBenchmark } from './run.js';

const USAGE = `Usage: bench --dataset <dir> --extractor <${EXTRACTOR_IDS.join('|')}> [--out <file>] [--split dev|heldout|all] [--target-precision <0..1>]`;

async function main(argv: string[]): Promise<void> {
  const args = argv.filter((a, i) => !(a === '--' && i === 0));
  const { values } = parseArgs({
    args,
    options: {
      dataset: { type: 'string' },
      extractor: { type: 'string' },
      out: { type: 'string' },
      split: { type: 'string', default: 'all' },
      'target-precision': { type: 'string' },
    },
    strict: true,
  });
  if (values.dataset === undefined || values.extractor === undefined) throw new Error(USAGE);
  const split = values.split ?? 'all';
  if (split !== 'all' && !(SPLITS as readonly string[]).includes(split)) throw new Error(`--split must be dev, heldout or all\n${USAGE}`);
  const targetPrecision = values['target-precision'] === undefined ? undefined : Number(values['target-precision']);
  if (targetPrecision !== undefined && !(targetPrecision > 0 && targetPrecision <= 1)) throw new Error('--target-precision must be in (0, 1]');

  const base = process.env['INIT_CWD'] ?? process.cwd();
  const dataset = await loadDataset(resolve(base, values.dataset));
  const extractor = createExtractor(values.extractor, dataset);
  const result = await runBenchmark({
    dataset,
    extractor,
    split: split as Split | 'all',
    date: new Date().toISOString(),
    ...(targetPrecision === undefined ? {} : { targetPrecision }),
  });

  // Default: packages/bench/results/, which is git-ignored.
  const packageRoot = join(import.meta.dirname, '..', '..');
  const defaultName = `${result.dataset.name}-${result.extractor.id}-${result.split}.json`.replace(/[^A-Za-z0-9_.-]/g, '_');
  const outPath = values.out === undefined ? join(packageRoot, 'results', defaultName) : resolve(base, values.out);
  await mkdir(dirname(outPath), { recursive: true });
  await writeFile(outPath, JSON.stringify(result, null, 2) + '\n');
  const markdownPath = join(dirname(outPath), basename(outPath).replace(/\.json$/, '') + '.md');
  await writeFile(markdownPath, formatMarkdown(result));

  process.stdout.write(formatText(result));
  process.stdout.write(`\nresult:  ${outPath}\nreport:  ${markdownPath}\n`);
}

main(process.argv.slice(2)).catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
});
