#!/usr/bin/env node
/**
 * Usage: node packages/bench/dist/src/compare.js <result.json>... [--high 0.9] [--price-in <eur/Mtok>,...] [--price-cached <eur/Mtok>,...] [--price-out <eur/Mtok>,...]
 *          [--local <result.json> --external <result.json> [--target-confidence 0.9]]
 * Prices are Euro per million tokens, one per file in the order of the files. Works from outcomes, confidences and counts: fine for the result files of a private set.
 */
import { readFile } from 'node:fs/promises';
import { basename, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { formatMix, formatSummaries, mixOf, parsePriceList, summarise, DEFAULT_HIGH_CONFIDENCE, type Prices } from './compare-report.js';
import type { BenchResult } from './run.js';

async function load(base: string, file: string): Promise<BenchResult> {
  const parsed = JSON.parse(await readFile(resolve(base, file), 'utf8')) as Partial<BenchResult>;
  if (parsed.schemaVersion !== 1 || !Array.isArray(parsed.documents)) throw new Error(`${file} is not a bench result file`);
  return parsed as BenchResult;
}

async function main(argv: string[]): Promise<void> {
  const { values, positionals } = parseArgs({
    args: argv.filter((a, i) => !(a === '--' && i === 0)),
    options: { high: { type: 'string' }, 'price-in': { type: 'string' }, 'price-cached': { type: 'string' }, 'price-out': { type: 'string' }, local: { type: 'string' }, external: { type: 'string' }, 'target-confidence': { type: 'string' } },
    allowPositionals: true,
    strict: true,
  });
  const base = process.env['INIT_CWD'] ?? process.cwd();
  if ((values.local === undefined) !== (values.external === undefined)) throw new Error('--local and --external go together');
  if (positionals.length === 0 && values.local === undefined) throw new Error('Usage: compare <result.json>... [--price-in a,b] [--price-cached a,b] [--price-out a,b] [--local <file> --external <file>]');
  const unit = (name: string, text: string | undefined, fallback: number): number => {
    const n = text === undefined ? fallback : Number(text);
    if (!(n > 0 && n <= 1)) throw new Error(`--${name} must be in (0, 1]`);
    return n;
  };
  const high = unit('high', values.high, DEFAULT_HIGH_CONFIDENCE);
  const priceIn = parsePriceList(values['price-in'], positionals.length, '--price-in');
  const priceCached = parsePriceList(values['price-cached'], positionals.length, '--price-cached');
  const priceOut = parsePriceList(values['price-out'], positionals.length, '--price-out');
  const priced = priceIn !== undefined || priceCached !== undefined || priceOut !== undefined;
  if (priced && (priceIn === undefined || priceCached === undefined || priceOut === undefined)) throw new Error('--price-in, --price-cached and --price-out go together');

  const summaries = [];
  for (const [i, file] of positionals.entries()) {
    const prices: Prices | undefined = priced ? { input: (priceIn as number[])[i] as number, cached: (priceCached as number[])[i] as number, output: (priceOut as number[])[i] as number } : undefined;
    summaries.push(summarise(await load(base, file), { name: basename(file), high, ...(prices === undefined ? {} : { prices }) }));
  }
  process.stdout.write(formatSummaries(summaries));
  if (values.local !== undefined && values.external !== undefined) {
    process.stdout.write(formatMix(mixOf(await load(base, values.local), await load(base, values.external), unit('target-confidence', values['target-confidence'], 0.9))));
  }
}

main(process.argv.slice(2)).catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
});
