/**
 * The check of an OpenAI-compatible provider (ADR-0063 section 5): three steps, each `ok` or a code. (1) `GET /models` with the token; (2) the model is in the
 * list; (3) one reading of a small invented page with the real prompt, the strict schema and the reasoning level of the setting, which must be valid and
 * contain the invented gross total. Nothing of the token and nothing of the provider's words is in the result: a step is a code, the usage is counts.
 */
import { createOpenAiVision, type OpenAiVisionOptions } from './index.js';
import { CHECK_PAGE_GROSS_CENTS, CHECK_PAGE_JPEG } from './check-image.js';
import { OpenAiChatError, OpenAiClient, type ChatUsage, type OpenAiNetwork } from './client.js';

export const PROVIDER_CHECK_CODES = [
  'no_token',
  'provider_auth',
  'unreachable',
  'timeout',
  'provider_error',
  'model_unavailable',
  'model_no_vision',
  'schema_ignored',
  'provider_budget',
  'rate_limited',
  'request_too_large',
  'address_not_allowed',
] as const;
export type ProviderCheckCode = (typeof PROVIDER_CHECK_CODES)[number];
export type ProviderCheckStep = 'ok' | 'skipped' | ProviderCheckCode;

export interface ProviderCheckInput {
  readonly baseUrl: string;
  readonly network: OpenAiNetwork;
  readonly token?: string | undefined;
  /** The model of the setting. */
  readonly model: string;
  readonly reasoningEffort?: string | undefined;
  /** Ids spelled the way MARIE knows them: when two ids of the list name one model, one of these is the one shown. */
  readonly preferredIds?: readonly string[];
  /** Milliseconds for the list and for the reading. */
  readonly listTimeoutMs?: number;
  readonly readTimeoutMs?: number;
  /** Aborted: the requests of the check are closed. */
  readonly signal?: AbortSignal;
  /** For tests. */
  readonly resolve?: OpenAiVisionOptions['resolve'];
  readonly sleep?: OpenAiVisionOptions['sleep'];
}

export interface ProviderCheckReport {
  readonly status: 'ok' | 'failed';
  /** The code of the first step that did not pass; null when all passed. */
  readonly reason: ProviderCheckCode | null;
  readonly steps: { readonly models: ProviderCheckStep; readonly model: ProviderCheckStep; readonly reading: ProviderCheckStep };
  /** The ids of the list, two ids of one model shown once; empty when the list could not be read. */
  readonly models: readonly string[];
  /** Whether the model of the setting is in the list; null when the list could not be read. */
  readonly modelListed: boolean | null;
  /** What the test reading cost, as the provider reported it; null when nothing was answered. */
  readonly usage: ChatUsage | null;
}

/** One id per model: ids with the same `root` are one model; the id spelled as in `preferred` is shown, else the first one. Entries without a root stand alone. */
export function collapseModelIds(entries: readonly { readonly id: string; readonly root: string | null }[], preferred: readonly string[] = []): string[] {
  const groups = new Map<string, string[]>();
  for (const entry of entries) {
    const key = entry.root === null ? `id:${entry.id}` : `root:${entry.root}`;
    const group = groups.get(key);
    if (group === undefined) groups.set(key, [entry.id]);
    else if (!group.includes(entry.id)) group.push(entry.id);
  }
  return [...groups.values()].map((ids) => ids.find((id) => preferred.includes(id)) ?? (ids[0] as string));
}

/** What a failed call means for a step. A status of 5xx is the provider's fault, no status is a connection that failed. */
export function checkCodeOf(error: unknown, step: 'list' | 'reading'): ProviderCheckCode {
  if (!(error instanceof OpenAiChatError)) return 'provider_error';
  switch (error.code) {
    case 'provider_auth':
      return 'provider_auth';
    case 'model_unavailable':
      return step === 'reading' ? 'model_unavailable' : 'provider_error';
    case 'provider_budget':
    case 'rate_limited':
    case 'request_too_large':
    case 'timeout':
    case 'address_not_allowed':
      return error.code;
    case 'provider_unavailable':
      return error.status === null ? 'unreachable' : 'provider_error';
    case 'answer_cut':
    case 'not_json':
      return step === 'reading' ? 'schema_ignored' : 'provider_error';
    default:
      return 'provider_error';
  }
}

const failed = (reason: ProviderCheckCode, steps: ProviderCheckReport['steps'], rest: Partial<Pick<ProviderCheckReport, 'models' | 'modelListed' | 'usage'>> = {}): ProviderCheckReport => ({
  status: 'failed',
  reason,
  steps,
  models: rest.models ?? [],
  modelListed: rest.modelListed ?? null,
  usage: rest.usage ?? null,
});

export async function runProviderCheck(input: ProviderCheckInput): Promise<ProviderCheckReport> {
  const skipped = { models: 'skipped', model: 'skipped', reading: 'skipped' } as const;
  if (input.network === 'public' && (input.token === undefined || input.token === '')) return failed('no_token', { ...skipped, models: 'no_token' });
  let client: OpenAiClient;
  try {
    client = new OpenAiClient({
      baseUrl: input.baseUrl,
      network: input.network,
      ...(input.token === undefined ? {} : { token: input.token }),
      ...(input.resolve === undefined ? {} : { resolve: input.resolve }),
      ...(input.sleep === undefined ? {} : { sleep: input.sleep }),
      ...(input.signal === undefined ? {} : { signal: input.signal }),
    });
  } catch {
    return failed('address_not_allowed', { ...skipped, models: 'address_not_allowed' });
  }
  let entries: { id: string; root: string | null }[];
  try {
    entries = await client.modelEntries(input.listTimeoutMs ?? 10_000);
  } catch (error) {
    const code = checkCodeOf(error, 'list');
    return failed(code, { ...skipped, models: code });
  }
  const models = collapseModelIds(entries, input.preferredIds ?? []);
  const listed = entries.some((entry) => entry.id === input.model);
  if (!listed) return failed('model_unavailable', { models: 'ok', model: 'model_unavailable', reading: 'skipped' }, { models, modelListed: false });
  const reader = createOpenAiVision({
    baseUrl: input.baseUrl,
    model: input.model,
    network: input.network,
    ...(input.token === undefined ? {} : { token: input.token }),
    ...(input.reasoningEffort === undefined ? {} : { reasoningEffort: input.reasoningEffort }),
    timeoutMs: input.readTimeoutMs ?? 45_000,
    ...(input.resolve === undefined ? {} : { resolve: input.resolve }),
    ...(input.sleep === undefined ? {} : { sleep: input.sleep }),
    ...(input.signal === undefined ? {} : { signal: input.signal }),
  });
  try {
    const reading = await reader.extractWithUsage({ bytes: CHECK_PAGE_JPEG, mimeType: 'image/jpeg' });
    if (reading.prediction.fields.gross?.value !== CHECK_PAGE_GROSS_CENTS) return failed('model_no_vision', { models: 'ok', model: 'ok', reading: 'model_no_vision' }, { models, modelListed: true, usage: reading.usage });
    return { status: 'ok', reason: null, steps: { models: 'ok', model: 'ok', reading: 'ok' }, models, modelListed: true, usage: reading.usage };
  } catch (error) {
    const code = checkCodeOf(error, 'reading');
    return failed(code, { models: 'ok', model: 'ok', reading: code }, { models, modelListed: true, usage: error instanceof OpenAiChatError ? (error.usage ?? null) : null });
  }
}
