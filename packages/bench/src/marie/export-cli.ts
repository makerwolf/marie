#!/usr/bin/env node
/**
 * Exports the booked receipts of a running MARIE into a private bench data set, as a signed-in browser session would read them.
 *
 *   MARIE_EXPORT_COOKIE=<value of the session cookie> pnpm --filter @marie/bench export:marie -- \
 *     --server https://marie.example --out <dir> [--from 2025-01-01 --to 2025-12-31] [--limit 50] \
 *     [--direction expense|income|all] [--allow-host inference.hetzner.com] [--replace]
 *
 * - The cookie is the session cookie of the signed-in browser (`__Host-marie_session` on https, `marie_session` on plain http: copy its
 *   value from the browser's developer tools). It is read from the environment variable only: never an argument, never printed, never
 *   written. It ends with the session ("Abmelden" ends it too).
 * - `--server`: https, or http for a loopback or private address only. Only read commands run (`receipt.list`, `receipt.get`) and the
 *   file download; the download is entered in MARIE's file access log as a download.
 * - `--out` must be git-ignored and must not hold a manifest yet (`--replace` writes the set again).
 * - `--allow-host` (repeatable) is written into the manifest as `allowedHosts`: the one place that lets a non-local extractor read the set.
 * - Only counts are printed: no names, numbers, amounts or file names.
 */
import { resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { assertOutputIgnored, gitIgnores, OutputNotIgnoredError } from '../sevdesk/guard.js';
import { COOKIE_VARIABLE, ExportError, formatSummary, runExport } from './export.js';

async function main(argv: string[]): Promise<void> {
  const args = argv.filter((a, i) => !(a === '--' && i === 0));
  const { values } = parseArgs({
    args,
    options: {
      server: { type: 'string' },
      out: { type: 'string' },
      from: { type: 'string' },
      to: { type: 'string' },
      limit: { type: 'string' },
      direction: { type: 'string' },
      'allow-host': { type: 'string', multiple: true },
      replace: { type: 'boolean' },
    },
    strict: true,
  });
  if (values.server === undefined) throw new ExportError('--server <url> is needed');
  if (values.out === undefined) throw new ExportError('--out <dir> is needed');
  const direction = values.direction ?? 'expense';
  if (direction !== 'expense' && direction !== 'income' && direction !== 'all') throw new ExportError('--direction is expense, income or all');
  const cookie = process.env[COOKIE_VARIABLE];
  if (cookie === undefined || cookie === '') throw new ExportError(`the session cookie comes from the environment variable ${COOKIE_VARIABLE}`);
  // packages/bench/dist/src/marie -> repository root
  const repositoryRoot = resolve(import.meta.dirname, '..', '..', '..', '..', '..');
  const base = process.env['INIT_CWD'] ?? process.cwd();
  const outDir = resolve(base, values.out);
  const isIgnored = (probe: string): boolean => gitIgnores(probe, repositoryRoot);
  assertOutputIgnored(outDir, isIgnored); // fail before the first request
  const limit = values.limit === undefined ? undefined : Number(values.limit);
  process.stdout.write(
    formatSummary(
      await runExport({
        server: values.server,
        outDir,
        cookie,
        direction,
        isIgnored,
        ...(values.from === undefined ? {} : { from: values.from }),
        ...(values.to === undefined ? {} : { to: values.to }),
        ...(limit === undefined ? {} : { limit }),
        ...(values['allow-host'] === undefined ? {} : { allowHosts: values['allow-host'] }),
        ...(values.replace === true ? { replace: true } : {}),
      }),
    ),
  );
}

main(process.argv.slice(2)).catch((error: unknown) => {
  // an ExportError and the refusal of a path hold no value of a receipt and no cookie; anything else is reduced to its name
  console.error(error instanceof ExportError || error instanceof OutputNotIgnoredError ? error.message : error instanceof Error ? `export failed (${error.name})` : 'export failed');
  process.exit(1);
});
