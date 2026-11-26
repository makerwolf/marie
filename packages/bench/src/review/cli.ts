#!/usr/bin/env node
/**
 * Usage: pnpm --filter @marie/bench review -- --dataset <dir> [--port 3920] [--reviewer <name>]
 *          [--queue flagged|sample|all] [--split dev|heldout|all] [--per-tag 15] [--seed <text>]
 *          [--include-reviewed] [--page-long-side 2400]
 * Starts a local server on 127.0.0.1 only. Relative paths are resolved against
 * the directory pnpm was started in. A private data set must sit in a git-ignored folder.
 */
import { userInfo } from 'node:os';
import { resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { SPLITS, type Split } from '../dataset.js';
import { gitIgnores } from '../sevdesk/guard.js';
import { QUEUE_KINDS, type QueueKind } from './queue.js';
import { LOOPBACK_HOST, startReviewServer } from './server.js';

const USAGE = 'Usage: review --dataset <dir> [--port 3920] [--reviewer <name>] [--queue flagged|sample|all] [--split dev|heldout|all] [--per-tag <n>] [--seed <text>] [--include-reviewed] [--page-long-side <px>]';

async function main(argv: string[]): Promise<void> {
  const args = argv.filter((a, i) => !(a === '--' && i === 0));
  const { values } = parseArgs({
    args,
    options: {
      dataset: { type: 'string' },
      port: { type: 'string', default: '3920' },
      host: { type: 'string', default: LOOPBACK_HOST },
      reviewer: { type: 'string' },
      queue: { type: 'string' },
      split: { type: 'string', default: 'all' },
      'per-tag': { type: 'string' },
      seed: { type: 'string' },
      'include-reviewed': { type: 'boolean', default: false },
      'page-long-side': { type: 'string' },
    },
    strict: true,
  });
  if (values.dataset === undefined) throw new Error(USAGE);
  const port = Number(values.port);
  if (!Number.isInteger(port) || port < 0 || port > 65_535) throw new Error('--port must be an integer from 0 to 65535');
  const split = values.split ?? 'all';
  if (split !== 'all' && !(SPLITS as readonly string[]).includes(split)) throw new Error(`--split must be dev, heldout or all\n${USAGE}`);
  if (values.queue !== undefined && !(QUEUE_KINDS as readonly string[]).includes(values.queue)) throw new Error(`--queue must be ${QUEUE_KINDS.join(', ')}\n${USAGE}`);
  const perTag = values['per-tag'] === undefined ? undefined : Number(values['per-tag']);
  if (perTag !== undefined && !(Number.isInteger(perTag) && perTag > 0)) throw new Error('--per-tag must be a positive integer');

  const pageLongSide = values['page-long-side'] === undefined ? undefined : Number(values['page-long-side']);
  if (pageLongSide !== undefined && !(Number.isInteger(pageLongSide) && pageLongSide >= 400 && pageLongSide <= 6000)) throw new Error('--page-long-side must be an integer from 400 to 6000');

  // packages/bench/dist/src/review -> repository root
  const repositoryRoot = resolve(import.meta.dirname, '..', '..', '..', '..', '..');
  const base = process.env['INIT_CWD'] ?? process.cwd();
  const reviewer = values.reviewer ?? userInfo().username;
  const running = await startReviewServer({
    datasetDirectory: resolve(base, values.dataset),
    port,
    host: values.host ?? LOOPBACK_HOST,
    reviewer,
    split: split as Split | 'all',
    includeReviewed: values['include-reviewed'] === true,
    isIgnored: (probe) => gitIgnores(probe, repositoryRoot),
    ...(values.queue === undefined ? {} : { queue: values.queue as QueueKind }),
    ...(perTag === undefined ? {} : { perTag }),
    ...(pageLongSide === undefined ? {} : { pageLongSide }),
    ...(values.seed === undefined ? {} : { seed: values.seed }),
  });
  process.stdout.write(`review tool: ${running.url}\nqueue: ${running.queueLength} documents; reviews are written to <dataset>/reviews/\nStop with Ctrl+C.\n`);
  const stop = (): void => {
    void running.close().then(() => process.exit(0));
  };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
}

main(process.argv.slice(2)).catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
});
