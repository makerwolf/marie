#!/usr/bin/env node
/**
 * Usage: pnpm --filter @marie/bench bench -- --dataset <dir> --extractor <id>
 *          [--out <file>] [--split dev|heldout|all] [--labels original|reviewed|verified-only] [--target-precision 0.995]
 *          [--limit <n>]   first n documents of the split, in manifest order (smoke runs)
 *        ollama-vision: --model <tag> [--ollama-url http://127.0.0.1:11434] [--max-pages 3] [--max-long-side 1600] [--timeout <seconds>] [--num-ctx <n>] [--prompt <version>] [--ocr <folder of the model files>]
 *        joint: the options of ollama-vision and of text-rules together (rules and model read each document and are merged field by field; the supplier's name is the model's; with --ocr one recognition per document serves both)
 *        text-rules: [--own-vat <id>]... [--own-vat-from-set] [--no-company-name] [--ocr <folder of the model files>]   (reads the PDF text by rules, no model; with --ocr also the recognised text of scans and photos and of PDFs without text; the own VAT id is never taken for the supplier's)
 * Relative paths are resolved against the directory pnpm was started in.
 */
import { mkdir, writeFile } from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { LABEL_MODES, loadDataset, SPLITS, type LabelMode, type Split } from './dataset.js';
import { inProcessOcr, OCR_VERSION } from '@marie/extraction';
import { createExtractor, EXTRACTOR_IDS } from './extractors/index.js';
import { mostCommonVatId } from './extractors/text-rules.js';
import { formatMarkdown, formatText } from './report.js';
import { runBenchmark } from './run.js';

const USAGE = `Usage: bench --dataset <dir> --extractor <${EXTRACTOR_IDS.join('|')}> [--out <file>] [--split dev|heldout|all] [--labels original|reviewed|verified-only] [--target-precision <0..1>] [--limit <n>]\n  ollama-vision: --model <tag> [--ollama-url <loopback url>] [--max-pages <n>] [--max-long-side <px>] [--timeout <seconds>] [--num-ctx <n>] [--prompt <version>] [--ocr <folder>]\n  text-rules: [--own-vat <id>]... [--own-vat-from-set] [--no-company-name] [--ocr <folder>]\n  joint: the options of both (the supplier's name is the model's)`;

async function main(argv: string[]): Promise<void> {
  const args = argv.filter((a, i) => !(a === '--' && i === 0));
  const { values } = parseArgs({
    args,
    options: {
      dataset: { type: 'string' },
      extractor: { type: 'string' },
      out: { type: 'string' },
      split: { type: 'string', default: 'all' },
      labels: { type: 'string', default: 'original' },
      'target-precision': { type: 'string' },
      limit: { type: 'string' },
      model: { type: 'string' },
      'ollama-url': { type: 'string' },
      'max-pages': { type: 'string' },
      'max-long-side': { type: 'string' },
      timeout: { type: 'string' },
      'num-ctx': { type: 'string' },
      prompt: { type: 'string' },
      ocr: { type: 'string' },
      'own-vat': { type: 'string', multiple: true },
      'own-vat-from-set': { type: 'boolean' },
      'no-company-name': { type: 'boolean' },
    },
    strict: true,
  });
  if (values.dataset === undefined || values.extractor === undefined) throw new Error(USAGE);
  const split = values.split ?? 'all';
  if (split !== 'all' && !(SPLITS as readonly string[]).includes(split)) throw new Error(`--split must be dev, heldout or all\n${USAGE}`);
  const labels = values.labels ?? 'original';
  if (!(LABEL_MODES as readonly string[]).includes(labels)) throw new Error(`--labels must be ${LABEL_MODES.join(', ')}\n${USAGE}`);
  const targetPrecision = values['target-precision'] === undefined ? undefined : Number(values['target-precision']);
  if (targetPrecision !== undefined && !(targetPrecision > 0 && targetPrecision <= 1)) throw new Error('--target-precision must be in (0, 1]');

  const positive = (name: string, text: string | undefined): number | undefined => {
    if (text === undefined) return undefined;
    const n = Number(text);
    if (!Number.isInteger(n) || n < 1) throw new Error(`--${name} must be a positive integer`);
    return n;
  };
  const limit = positive('limit', values.limit);
  const maxPages = positive('max-pages', values['max-pages']);
  const maxLongSide = positive('max-long-side', values['max-long-side']);
  const numCtx = positive('num-ctx', values['num-ctx']);
  const timeoutSeconds = positive('timeout', values.timeout);

  const base = process.env['INIT_CWD'] ?? process.cwd();
  const dataset = await loadDataset(resolve(base, values.dataset), { labels: labels as LabelMode });
  // The own VAT id taken from the set stays in memory: it is neither printed nor stored.
  const ownVat = [...(values['own-vat'] ?? [])];
  if (values['own-vat-from-set'] === true) {
    const found = await mostCommonVatId(dataset, split as Split | 'all');
    if (found !== undefined) ownVat.push(found);
  }
  // one recognition object: the rules and the joint extractor read documents without text through it, the model alone checks its values against it
  const ocr = values.ocr === undefined ? undefined : inProcessOcr(resolve(base, values.ocr), OCR_VERSION);
  const extractor = createExtractor(values.extractor, dataset, {
    ...(ocr === undefined ? {} : { ocr }),
    textRules: {
      ownVat: ownVat,
      ...(values['no-company-name'] === true ? { companyName: false } : {}),
    },
    ollama: {
      ...(values.model === undefined ? {} : { model: values.model }),
      ...(values['ollama-url'] === undefined ? {} : { baseUrl: values['ollama-url'] }),
      ...(maxPages === undefined ? {} : { maxPages }),
      ...(maxLongSide === undefined ? {} : { maxLongSide }),
      ...(numCtx === undefined ? {} : { numCtx }),
      ...(ocr === undefined ? {} : { ocr }),
      ...(values.prompt === undefined ? {} : { promptVersion: values.prompt }),
      ...(timeoutSeconds === undefined ? {} : { timeoutMs: timeoutSeconds * 1000 }),
    },
  });
  const result = await runBenchmark({
    dataset,
    extractor,
    split: split as Split | 'all',
    ...(limit === undefined ? {} : { limit }),
    date: new Date().toISOString(),
    ...(targetPrecision === undefined ? {} : { targetPrecision }),
  });

  // Default: packages/bench/results/, which is git-ignored.
  const packageRoot = join(import.meta.dirname, '..', '..');
  const defaultName = `${result.dataset.name}-${result.extractor.id}-${result.split}${result.limited === undefined ? '' : `-first${result.limited.limit}`}.json`.replace(/[^A-Za-z0-9_.-]/g, '_');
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
