#!/usr/bin/env node
/**
 * Usage: pnpm --filter @marie/bench calculate -- --model <tag> [--practice] [--round 1|2] [--setting A,B,C] [--project P01,P02] [--set 1,2,3] [--think] [--all-kinds] [--out <file.json>]
 *        pnpm --filter @marie/bench calculate -- --base-url <url> --model <id> [--effort <level>] [--parallel <n>] [the choices above, without --think]
 *        pnpm --filter @marie/bench calculate -- --rescore <file.json>
 * The invented projects of `fixtures/calculate` against a model: without `--base-url` of the Ollama on this machine (loopback only; nothing is downloaded, nothing
 * leaves it), with it of an OpenAI-compatible API (`remote.ts` says which hosts). There is no way to name other projects than those of the repository. The token
 * comes from the environment variable MARIE_BENCH_TOKEN, never from an argument, and is not printed or stored.
 * It asks the second round of projects; `--round 1` the first, which only helps to write the prompt, and `--practice` the three projects for practice.
 * `--all-kinds` lets the model see the prices of the items, the surcharge and a reserve of 10 percent too, as MARIE does where a person has ticked them. The projects have no descriptions.
 * The answers are written after every call, so that a comparison that has changed can be repeated without asking again. A run that broke off goes on where it
 * stopped when it is started again with the same `--out` on the same day.
 */
import { writeFileSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { askCalculation, askCalculationOpenAi, CALCULATE_VERSION, DEFAULT_OLLAMA_URL, OllamaClient, OllamaTimeout, OpenAiChatError, verifyLocalModel, type AskResult, type CalculateInput } from '@marie/extraction';
import { allInstances, instanceOf, loadCatalogue, loadProjects, SETS, type Instance, type Setting, type SetNumber } from './fixture.js';
import { TOKEN_VARIABLE } from '../extractors/openai-vision.js';
import { remoteClient } from './remote.js';
import { formatReport, scoreRun, SETTINGS_ORDER, summarise } from './score.js';

/** The bars for the time of a project. */
const LOCAL_LIMIT_MS = 120_000;
const PUBLIC_LIMIT_MS = 30_000;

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
  /** Absent in the first runs, which were local. */
  readonly limitMs?: number;
  readonly runs: StoredRun[];
}

interface Asked {
  readonly header: string;
  readonly limitMs: number;
  ask(input: CalculateInput): Promise<AskResult>;
}

async function localModel(url: string, tag: string, think: boolean): Promise<Asked> {
  const client = new OllamaClient(url, 'loopback');
  const model = await verifyLocalModel(client, tag, { vision: false });
  // Loading the model is not part of the time of a project.
  await client.chat({ model: model.tag, messages: [{ role: 'user', content: 'ok' }], ...(model.sendThinkFalse ? { think: false } : {}), options: { num_ctx: 16_384, num_predict: 1 }, keep_alive: '10m' }, 300_000);
  return {
    header: `${model.tag} (${(model.digest ?? 'no digest').slice(0, 12)}), Ollama ${model.ollamaVersion}, prompt ${CALCULATE_VERSION}, thinking ${think ? 'on' : 'off'}`,
    limitMs: LOCAL_LIMIT_MS,
    ask: (input) => askCalculation(client, model, input, { think }),
  };
}

async function remoteModel(baseUrl: string, model: string, effort: string | undefined, parallel: number): Promise<Asked> {
  const client = remoteClient(baseUrl, process.env[TOKEN_VARIABLE]);
  const models = await client.models();
  if (!models.includes(model)) throw new Error(`"${model}" is not in the list of ${client.host}: ${models.join(', ')}`);
  return {
    header: `${model} at ${client.host}, prompt ${CALCULATE_VERSION}, reasoning effort ${effort ?? 'not sent'}, ${parallel} at a time`,
    limitMs: client.network === 'public' ? PUBLIC_LIMIT_MS : LOCAL_LIMIT_MS,
    ask: (input) => askCalculationOpenAi(client, model, input, effort === undefined ? {} : { effort }),
  };
}

const isTimeout = (error: unknown): error is Error => error instanceof OllamaTimeout || (error instanceof OpenAiChatError && error.code === 'timeout');

/** The runs of an earlier start with the same header; none when the file is another run or does not exist. */
async function earlier(file: string, header: string): Promise<StoredRun[]> {
  const text = await readFile(file, 'utf8').catch(() => null);
  if (text === null) return [];
  const stored = JSON.parse(text) as Stored;
  if (stored.header !== header) throw new Error(`${file} holds another run (${stored.header}); name another file`);
  return stored.runs;
}

const list = (value: string | undefined): string[] | undefined => value?.split(',').map((entry) => entry.trim());

async function main(argv: string[]): Promise<void> {
  const { values } = parseArgs({
    args: argv.filter((arg, index) => !(arg === '--' && index === 0)),
    options: { model: { type: 'string' }, 'ollama-url': { type: 'string' }, practice: { type: 'boolean' }, round: { type: 'string' }, setting: { type: 'string' }, project: { type: 'string' }, set: { type: 'string' }, think: { type: 'boolean' }, 'all-kinds': { type: 'boolean' }, 'base-url': { type: 'string' }, effort: { type: 'string' }, parallel: { type: 'string' }, out: { type: 'string' }, rescore: { type: 'string' } },
    strict: true,
  });
  const base = process.env['INIT_CWD'] ?? process.cwd();
  const directory = join(import.meta.dirname, '..', '..', '..', 'fixtures', 'calculate');
  const first = loadProjects(directory, 1);
  const projects = [...first, ...loadProjects(directory, 2)];
  const catalogue = loadCatalogue(directory);

  let stored: Stored;
  if (values.rescore !== undefined) stored = JSON.parse(await readFile(resolve(base, values.rescore), 'utf8')) as Stored;
  else {
    if (values.model === undefined) throw new Error('Usage: calculate --model <tag> [--base-url <url> [--effort <level>] [--parallel <n>]] [--practice] [--round 1|2] [--round 1|2] [--setting A,B,C] [--project P01] [--set 1,2,3] [--think] [--out <file.json>] | --rescore <file.json>');
    const parallel = Number(values.parallel ?? 1);
    if (!Number.isInteger(parallel) || parallel < 1 || parallel > 8) throw new Error('--parallel is a whole number from 1 to 8');
    const url = values['base-url'];
    if (url === undefined && (values.effort !== undefined || parallel > 1)) throw new Error('--effort and --parallel need --base-url');
    if (url !== undefined && values.think === true) throw new Error('--think is for Ollama; use --effort');
    const asked = url === undefined ? await localModel(values['ollama-url'] ?? DEFAULT_OLLAMA_URL, values.model, values.think === true) : await remoteModel(url, values.model, values.effort, parallel);
    const settings = list(values.setting);
    const wanted = list(values.project);
    const sets = list(values.set)?.map((entry) => Number(entry) - 1);
    if (values.round !== undefined && values.round !== '1' && values.round !== '2') throw new Error('--round is 1 or 2');
    const every: readonly Instance[] = values.practice === true ? first.filter((project) => project.practice === true).flatMap((project) => (['A', 'B'] as const).flatMap((setting) => SETS.map((set) => instanceOf(project, set, setting, catalogue)))) : allInstances(values.round === '1' ? first : projects.filter((project) => !first.includes(project)), catalogue);
    const instances = every.filter((instance) => (settings?.includes(instance.setting) ?? true) && (wanted?.includes(instance.project.id) ?? true) && (sets?.includes(instance.set) ?? true));
    const out = values.out === undefined ? undefined : resolve(base, values.out);
    const header = `${asked.header}${values['all-kinds'] === true ? ', with prices and percentages' : ''}, ${new Date().toISOString().slice(0, 10)}`;
    const place = (run: { project: string; set: SetNumber; setting: Setting }): number => instances.findIndex((instance) => instance.project.id === run.project && instance.set === run.set && instance.setting === run.setting);
    const runs = out === undefined ? [] : await earlier(out, header);
    stored = { header, limitMs: asked.limitMs, runs };
    const open = instances.filter((instance) => !runs.some((run) => run.project === instance.project.id && run.set === instance.set && run.setting === instance.setting));
    if (runs.length > 0) process.stderr.write(`${runs.length} answers are there already, ${open.length} to ask\n`);

    const askNext = async (): Promise<void> => {
      for (let instance = open.shift(); instance !== undefined; instance = open.shift()) {
        const started = performance.now();
        const { text, items, rules, surchargeBp } = instance.context;
        const further = values['all-kinds'] === true && instance.setting !== 'B' ? { itemPrices: true, percentages: { surchargeBp, reserveBp: 1000 } } : {};
        const result = await asked.ask({ text, items: instance.setting === 'B' ? null : items, rules, ...further }).catch((error: unknown) => {
          // Nobody asks on once the connection failed.
          if (!isTimeout(error)) {
            open.length = 0;
            throw error;
          }
          return { answer: null, attempts: 1, ms: performance.now() - started, tokensIn: 0, tokensOut: 0, failure: error.message };
        });
        runs.push({ project: instance.project.id, set: instance.set, setting: instance.setting, ...result, ms: Math.round(result.ms) });
        runs.sort((one, other) => place(one) - place(other));
        process.stderr.write(`${runs.length}/${instances.length} ${instance.project.id} set ${instance.set + 1} ${instance.setting} ${(result.ms / 1000).toFixed(1)} s${result.failure === null ? '' : ` (${result.failure})`}\n`);
        if (out !== undefined) {
          await mkdir(dirname(out), { recursive: true });
          writeFileSync(out, `${JSON.stringify(stored, null, 1)}\n`);
        }
      }
    };
    const ended = await Promise.allSettled(Array.from({ length: parallel }, askNext));
    const broken = ended.find((entry) => entry.status === 'rejected');
    if (broken !== undefined) throw broken.reason;
    if (runs.length > 0 && runs.every((run) => run.answer === null)) throw new Error(`no answer could be used; the last failure: ${runs.at(-1)?.failure ?? 'none named'}`);
  }

  const scores = stored.runs.map((run) => {
    const project = projects.find((entry) => entry.id === run.project);
    if (project === undefined) throw new Error(`no project ${run.project}`);
    return scoreRun({ instance: instanceOf(project, run.set, run.setting, catalogue), answer: run.answer, ms: run.ms });
  });
  const summaries = SETTINGS_ORDER.filter((setting) => scores.some((score) => score.setting === setting)).map((setting) => summarise(setting, scores, stored.limitMs ?? LOCAL_LIMIT_MS));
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
