/**
 * Entry point of `pnpm import:sevdesk`. See `import-sevdesk.ts` for the options.
 */
import { runImportCli } from './import-sevdesk.js';

process.exitCode = await runImportCli(process.argv.slice(2), {
  env: process.env,
  out: (text) => void process.stdout.write(text),
  err: (text) => void process.stderr.write(text),
});
