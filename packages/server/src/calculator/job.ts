/**
 * Asks the model for the calculator (ADR-0079 section 8). A question is a row of `calculation_run`: it waits in the database, so a restart loses nothing, and is asked in the
 * lane of the receipts, before those that wait. `calculation.begin_run` decides at that moment what may be sent and where, and hands the question over in memory;
 * `calculation.end_run` checks the answer and stores the lines. The model is asked between the two, outside of a transaction.
 *
 * The log gets counts and codes, never a word of the text, the answer or an error of the provider.
 */
import type { CommandExecutor } from '@marie/core';
import type { AskResult, CalculateInput, CatalogueItem } from '@marie/extraction/calculation';
import { MODEL_FAILURE_CODES } from '@marie/receipts';
import { classifyFailure, classifyProbeFailure, type ExtractionJob } from '../extraction-job.js';
import { ExternalCallGate, externalCalls } from '../external-calls.js';
import type { ModelPlace, ProviderAddress } from './setting.js';

/** A question ready to be asked, and what its answer is checked against. In memory only: it holds the token and the text. */
export interface Question {
  readonly place: ModelPlace;
  readonly token: string | undefined;
  readonly input: CalculateInput;
  /** The items the numbers of the answer stand for. */
  readonly seen: readonly (CatalogueItem & { readonly id: string })[];
  /** All items, where the model was not shown them. */
  readonly unseen: readonly (CatalogueItem & { readonly id: string })[];
}

export interface OpenRun {
  readonly organizationId: string;
  readonly runId: string;
  readonly requestedBy: string;
}

export const RUN_FAILURES = [...MODEL_FAILURE_CODES, 'interrupted', 'calculation_gone', 'calculator_off', 'calculator_provider_changed', 'calculation_consent_needed', 'calculator_unavailable'] as const;

export const MODEL_LIST_FAILURES = ['address_not_allowed', 'unreachable', 'timeout', 'provider_error', 'provider_auth', 'busy'] as const;
export type ModelList = { readonly status: 'ok'; readonly models: readonly string[] } | { readonly status: 'failed'; readonly reason: (typeof MODEL_LIST_FAILURES)[number] };

export interface CalculatorJobOptions {
  /** Owns the one lane for models. */
  readonly lane: Pick<ExtractionJob, 'runFirst' | 'stopped'>;
  readonly log?: (line: string) => void;
  readonly clock?: () => Date;
  /** For tests: asks instead of a model. */
  readonly ask?: (question: Question) => Promise<AskResult>;
  readonly gate?: ExternalCallGate;
}

const SCOPES: ReadonlySet<string> = new Set(['estimates:read', 'estimates:write', 'items:read']);
const LIST_TIMEOUT_MS = 8000;

async function askModel({ place, token, input }: Question): Promise<AskResult> {
  const calculator = await import('@marie/extraction/calculation');
  if (place.provider === 'ollama') {
    const client = new calculator.OllamaClient(place.url, 'private');
    // Before every question: a tag can become a cloud model of Ollama, and then nothing is sent.
    const model = await calculator.verifyLocalModel(client, place.model, { vision: false });
    return calculator.askCalculation(client, model, input, { think: model.capabilities.includes('thinking') });
  }
  const client = new calculator.OpenAiClient({ baseUrl: place.url, network: place.network, ...(token !== undefined && { token }) });
  try {
    return await calculator.askCalculationOpenAi(client, place.model, input, place.reasoningEffort === null ? {} : { effort: place.reasoningEffort });
  } catch (error) {
    throw error instanceof calculator.OpenAiChatError ? await client.refineUnauthorised(error) : error;
  }
}

export class CalculatorJob {
  readonly #options: CalculatorJobOptions;
  readonly #questions = new Map<string, Question>();
  #executor: CommandExecutor | undefined;

  constructor(options: CalculatorJobOptions) {
    this.#options = options;
  }

  attach(executor: CommandExecutor): void {
    this.#executor = executor;
  }

  /** Called by `calculation.begin_run` with what it decided to send. */
  hand(runId: string, question: Question): void {
    this.#questions.set(runId, question);
  }

  /** The question a run asked, for the check of its answer. */
  asked(runId: string): Question | undefined {
    return this.#questions.get(runId);
  }

  /** Puts a stored run into the lane; returns at once. Call it after the transaction that stored it. */
  start(run: OpenRun): void {
    this.#options.lane.runFirst(() => this.#run(run));
  }

  /** After a start of the server: the runs that waited or were being asked. */
  resume(runs: readonly OpenRun[]): void {
    for (const run of runs) this.start(run);
    if (runs.length > 0) this.#log(`[calculator] ${runs.length} question(s) from before the start are asked now`);
  }

  async #run(run: OpenRun): Promise<void> {
    try {
      const begun = await this.#execute(run, 'calculation.begin_run', { runId: run.runId });
      const question = this.#questions.get(run.runId);
      if (begun !== 'executed' || question === undefined) return;
      let result: { status: 'answered'; answer: unknown } | { status: 'failed'; failure: string };
      let asked: AskResult | undefined;
      try {
        asked = await (this.#options.ask ?? askModel)(question);
        result = asked.answer === null ? { status: 'failed', failure: 'invalid_output' } : { status: 'answered', answer: asked.answer };
      } catch (error) {
        result = { status: 'failed', failure: classifyFailure(error) };
      }
      // A server that stops leaves the run open; it is asked again after the start.
      if (this.#options.lane.stopped) return;
      const measured = asked === undefined ? { tokensIn: 0, tokensOut: 0, durationMs: null } : { tokensIn: asked.tokensIn, tokensOut: asked.tokensOut, durationMs: Math.round(asked.ms) };
      const ended = await this.#execute(run, 'calculation.end_run', { runId: run.runId, result, ...measured }).catch(() => 'error');
      if (ended !== 'executed') await this.#execute(run, 'calculation.end_run', { runId: run.runId, result: { status: 'failed', failure: 'extraction_error' }, ...measured });
      this.#log(`[calculator] a question was ${ended === 'executed' && result.status === 'answered' ? 'answered' : `not answered (${result.status === 'failed' ? result.failure : 'could not be stored'})`}`);
    } finally {
      this.#questions.delete(run.runId);
    }
  }

  async #execute(run: OpenRun, command: string, input: unknown): Promise<string> {
    if (this.#executor === undefined) throw new Error('The calculator has no executor.');
    const now = (this.#options.clock ?? (() => new Date()))();
    return (await this.#executor.execute(command, input, { actor: { type: 'user', id: run.requestedBy, scopes: SCOPES }, channel: 'job', organizationId: run.organizationId, now })).status;
  }

  /** The models a person can choose from: of an Ollama those that run there, else the list of the provider. Sends nothing but the token. */
  async models(address: ProviderAddress, token: string | undefined): Promise<ModelList> {
    try {
      const calculator = await import('@marie/extraction/calculation');
      return await (this.#options.gate ?? externalCalls).run(LIST_TIMEOUT_MS, async (signal): Promise<ModelList> => {
        if (address.provider === 'openai_compatible') return { status: 'ok', models: await new calculator.OpenAiClient({ baseUrl: address.url, network: address.network, signal, ...(token !== undefined && { token }) }).models(LIST_TIMEOUT_MS) };
        const entries = await new calculator.OllamaClient(address.url, 'private', signal).tags(LIST_TIMEOUT_MS);
        const names = entries.filter((entry) => !calculator.hasRemoteMarker(entry) && !/cloud/iu.test(`${entry.name ?? ''} ${entry.model ?? ''}`)).flatMap((entry) => entry.name ?? entry.model ?? []);
        return { status: 'ok', models: names };
      });
    } catch (error) {
      if (error instanceof Error && error.name === 'OpenAiChatError') {
        const failure = classifyFailure(error);
        return { status: 'failed', reason: failure === 'provider_auth' || failure === 'timeout' ? failure : failure === 'provider_unreachable' ? 'unreachable' : failure === 'provider_refused' ? 'address_not_allowed' : 'provider_error' };
      }
      const reason = classifyProbeFailure(error);
      return { status: 'failed', reason: reason === 'no_vision_model' ? 'provider_error' : reason };
    }
  }

  #log(line: string): void {
    this.#options.log?.(line);
  }
}
