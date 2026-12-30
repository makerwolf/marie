#!/usr/bin/env node
/**
 * Usage: pnpm --filter @marie/bench calculate -- --model <tag> [--practice] [--setting A,B,C] [--project P01,P02] [--set 1,2,3] [--think] [--out <file.json>]
 *        pnpm --filter @marie/bench calculate -- --rescore <file.json>
 * The invented projects of `fixtures/calculate` against a model of the Ollama on this machine (loopback only; nothing is downloaded, nothing leaves it).
 * The answers are written after every call, so that a comparison that has changed can be repeated without asking again.
 */
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { askCalculation, CALCULATE_VERSION, DEFAULT_OLLAMA_URL, OllamaClient, OllamaTimeout, verifyLocalModel } from '@marie/extraction';
import { allInstances, instanceOf, loadCatalogue, loadProjects, SETS, type Instance, type Setting, type SetNumber } from './fixture.js';
import { formatReport, scoreRun, SETTINGS_ORDER, summarise } from './score.js';

/** The bar for a local model. */
const LOCAL_LIMIT_MS = 120_000;

interface StoredRun {
  readonly project: string;
  readonly set: SetNumber;
  readonly setting: Setting;
  readonly answer: unknown;
  readonly attempts: number;
  readonly ms: number;
  readonly tokensIn: number;
  readonly tokensOut: number;
  readonly failure: string | null;
}
interface Stored {
  readonly header: string;
  readonly runs: StoredRun[];
}

const list = (value: string | undefined): string[] | undefined => value?.split(',').map((entry) => entry.trim());

async function main(argv: string[]): Promise<void> {
  const { values } = parseArgs({
    args: argv.filter((arg, index) => !(arg === '--' && index === 0)),
    options: { model: { type: 'string' }, 'ollama-url': { type: 'string' }, practice: { type: 'boolean' }, setting: { type: 'string' }, project: { type: 'string' }, set: { type: 'string' }, think: { type: 'boolean' }, out: { type: 'string' }, rescore: { type: 'string' } },
    strict: true,
  });
  const base = process.env['INIT_CWD'] ?? process.cwd();
  const directory = join(import.meta.dirname, '..', '..', '..', 'fixtures', 'calculate');
  const projects = loadProjects(directory);
  const catalogue = loadCatalogue(directory);

  let stored: Stored;
  if (values.rescore !== undefined) stored = JSON.parse(await readFile(resolve(base, values.rescore), 'utf8')) as Stored;
  else {
    if (values.model === undefined) throw new Error('Usage: calculate --model <tag> [--practice] [--setting A,B,C] [--project P01] [--set 1,2,3] [--think] [--out <file.json>] | --rescore <file.json>');
    const client = new OllamaClient(values['ollama-url'] ?? DEFAULT_OLLAMA_URL, 'loopback');
    const model = await verifyLocalModel(client, values.model, { vision: false });
    const settings = list(values.setting);
    const wanted = list(values.project);
    const sets = list(values.set)?.map((entry) => Number(entry) - 1);
    const every: readonly Instance[] = values.practice === true ? projects.filter((project) => project.practice === true).flatMap((project) => (['A', 'B'] as const).flatMap((setting) => SETS.map((set) => instanceOf(project, set, setting, catalogue)))) : allInstances(projects, catalogue);
    const instances = every.filter((instance) => (settings?.includes(instance.setting) ?? true) && (wanted?.includes(instance.project.id) ?? true) && (sets?.includes(instance.set) ?? true));
    stored = { header: `${model.tag} (${(model.digest ?? 'no digest').slice(0, 12)}), Ollama ${model.ollamaVersion}, prompt ${CALCULATE_VERSION}, thinking ${values.think === true ? 'on' : 'off'}, ${new Date().toISOString().slice(0, 10)}`, runs: [] };
    // Loading the model is not part of the time of a project.
    await client.chat({ model: model.tag, messages: [{ role: 'user', content: 'ok' }], ...(model.sendThinkFalse ? { think: false } : {}), options: { num_ctx: 16_384, num_predict: 1 }, keep_alive: '10m' }, 300_000);
    for (const [index, instance] of instances.entries()) {
      const started = performance.now();
      const { text, items, rules } = instance.context;
      const result = await askCalculation(client, model, { text, items: instance.setting === 'B' ? null : items, rules }, { think: values.think === true }).catch((error: unknown) => {
        if (!(error instanceof OllamaTimeout)) throw error;
        return { answer: null, attempts: 1, ms: performance.now() - started, tokensIn: 0, tokensOut: 0, failure: error.message };
      });
      stored.runs.push({ project: instance.project.id, set: instance.set, setting: instance.setting, ...result, ms: Math.round(result.ms) });
      process.stderr.write(`${index + 1}/${instances.length} ${instance.project.id} set ${instance.set + 1} ${instance.setting} ${(result.ms / 1000).toFixed(1)} s${result.failure === null ? '' : ` (${result.failure})`}\n`);
      if (values.out !== undefined) {
        const out = resolve(base, values.out);
        await mkdir(dirname(out), { recursive: true });
        await writeFile(out, `${JSON.stringify(stored, null, 1)}\n`);
      }
    }
  }

  const scores = stored.runs.map((run) => {
    const project = projects.find((entry) => entry.id === run.project);
    if (project === undefined) throw new Error(`no project ${run.project}`);
    return scoreRun({ instance: instanceOf(project, run.set, run.setting, catalogue), answer: run.answer, ms: run.ms });
  });
  const summaries = SETTINGS_ORDER.filter((setting) => scores.some((score) => score.setting === setting)).map((setting) => summarise(setting, scores, LOCAL_LIMIT_MS));
  const tokens = (of: (run: StoredRun) => number): number => Math.round(stored.runs.reduce((sum, run) => sum + of(run), 0) / Math.max(1, stored.runs.length));
  const report = `${formatReport(stored.header, summaries, scores)}\nPer call on average: ${tokens((run) => run.tokensIn)} tokens in, ${tokens((run) => run.tokensOut)} out. Repeated: ${stored.runs.filter((run) => run.attempts > 1).length}.\n`;
  process.stdout.write(report);
  const target = values.rescore ?? values.out;
  if (target !== undefined) await writeFile(resolve(base, target).replace(/\.json$/u, '.md'), report);
}

main(process.argv.slice(2)).catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
});
