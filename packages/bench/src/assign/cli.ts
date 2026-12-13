#!/usr/bin/env node
/**
 * Usage: pnpm --filter @marie/bench assign -- --model <tag> [--ollama-url http://127.0.0.1:11434] [--batch 3] [--fixture <file>] [--out <file>]
 * The synthetic subjects of `fixtures/assign/subjects.json` against the real model, with the expense categories of the Austrian template as candidates.
 * Prints the accuracy and the misses. Never reads a real receipt.
 */
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { assignCategories, OllamaClient, verifyLocalModel, ASSIGN_VERSION } from '@marie/extraction';
import { austrianExpenseCandidates } from './candidates.js';
import { formatAssignResult, runAssignBench, SubjectFixtureSchema } from './run.js';

async function main(argv: string[]): Promise<void> {
  const { values } = parseArgs({
    args: argv.filter((arg, index) => !(arg === '--' && index === 0)),
    options: { model: { type: 'string' }, 'ollama-url': { type: 'string' }, batch: { type: 'string' }, fixture: { type: 'string' }, out: { type: 'string' } },
    strict: true,
  });
  if (values.model === undefined) throw new Error('Usage: assign --model <tag> [--ollama-url <url>] [--batch <n>] [--fixture <file>] [--out <file>]');
  const base = process.env['INIT_CWD'] ?? process.cwd();
  const packageRoot = join(import.meta.dirname, '..', '..', '..');
  const fixture = SubjectFixtureSchema.parse(JSON.parse(await readFile(values.fixture === undefined ? join(packageRoot, 'fixtures', 'assign', 'subjects.json') : resolve(base, values.fixture), 'utf8')));
  const batch = values.batch === undefined ? 3 : Number(values.batch);
  if (!Number.isInteger(batch) || batch < 1) throw new Error('--batch must be a positive integer');

  const client = new OllamaClient(values['ollama-url'] ?? 'http://127.0.0.1:11434');
  const model = await verifyLocalModel(client, values.model);
  const candidates = austrianExpenseCandidates();
  const result = await runAssignBench(
    fixture,
    candidates,
    async (subjects, list) => (await assignCategories(client, model, subjects, list.map((candidate) => ({ id: candidate.id, name: candidate.name, examples: candidate.examples })))) as (string | null)[],
    batch,
  );
  const header = `assigning benchmark: ${values.model} (${model.digest ?? 'no digest'}), assign version ${ASSIGN_VERSION}, ${candidates.length} candidates, ${batch} subjects per call, ${new Date().toISOString()}`;
  const text = formatAssignResult(result, header);
  process.stdout.write(text);
  if (values.out !== undefined) {
    const out = resolve(base, values.out);
    await mkdir(dirname(out), { recursive: true });
    await writeFile(out, text);
    await writeFile(out.replace(/\.[^.]+$/u, '') + '.json', JSON.stringify({ header, ...result }, null, 2) + '\n');
  }
}

main(process.argv.slice(2)).catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
});
