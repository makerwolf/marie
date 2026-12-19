import type { CommandOutput } from '../../api/client';

export const DEFAULT_OLLAMA_URL = 'http://127.0.0.1:11434';

export type CheckAnswer = CommandOutput<'extraction_settings.check'>;
/** The reasons of the Ollama check. The check of an OpenAI-compatible provider (ADR-0063) has more: see `ExternalCode`. */
type Reason = Extract<CheckAnswer, { status: 'failed'; provider?: undefined }>['reason'];
const OLLAMA_REASONS: readonly string[] = ['address_not_allowed', 'unreachable', 'timeout', 'provider_error', 'no_vision_model', 'busy'];

/** The sentence for a failed check; an unreachable loopback address also says what Docker does to it. */
export function failureKey(reason: string | null, onThisMachine: boolean): `extractionSetup.check.fail.${Reason}` | 'extractionSetup.check.fail.unreachable.local' {
  const known = (reason !== null && OLLAMA_REASONS.includes(reason) ? reason : 'provider_error') as Reason;
  return known === 'unreachable' && onThisMachine ? 'extractionSetup.check.fail.unreachable.local' : `extractionSetup.check.fail.${known}`;
}

export type Setting = CommandOutput<'extraction_settings.get'>;
export type Destination = Setting['destinations'][number];
/** The answer of the check of an OpenAI-compatible provider (the one with the three steps). */
export type ExternalCheck = Extract<CheckAnswer, { provider: 'openai_compatible' }>;
export type ExternalCode = NonNullable<ExternalCheck['reason']>;
export type StepResult = ExternalCheck['steps']['models'];

/** How far an address reaches, as the server classes it; a name is judged by its look only (the server asks the person's statement). */
export type Network = 'loopback' | 'private' | 'public' | 'invalid';

const IPV4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/u;

export function parseBaseUrl(text: string): { host: string; hostname: string; protocol: string } | undefined {
  try {
    const url = new URL(text.trim());
    if (url.hostname === '') return undefined;
    return { host: url.host.toLowerCase(), hostname: url.hostname.toLowerCase(), protocol: url.protocol };
  } catch {
    return undefined;
  }
}

export function networkOfAddress(text: string): Network {
  const parsed = parseBaseUrl(text);
  if (parsed === undefined || (parsed.protocol !== 'http:' && parsed.protocol !== 'https:')) return 'invalid';
  const host = parsed.hostname;
  if (host === 'localhost' || host === '[::1]') return 'loopback';
  const v4 = IPV4.exec(host);
  if (v4 !== null) {
    const a = Number(v4[1]);
    const b = Number(v4[2]);
    if (a === 127) return 'loopback';
    if (a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 169 && b === 254) || (a === 100 && b >= 64 && b <= 127) || a === 0) return 'private';
    return 'public';
  }
  if (host.startsWith('[')) return /^\[(f[cd][0-9a-f]{2}|fe[89ab][0-9a-f]):/u.test(host) ? 'private' : 'public';
  return !host.includes('.') || /\.(local|lan|internal|home\.arpa)$/u.test(host) ? 'private' : 'public';
}

/** The destination MARIE knows for a base URL, if any. */
export const destinationOfUrl = (destinations: readonly Destination[], url: string | null): Destination | undefined => {
  const parsed = url === null ? undefined : parseBaseUrl(url);
  return parsed === undefined ? undefined : destinations.find((item) => item.host === parsed.host);
};

/** The model MARIE proposes: the first of the destination's table that reads images. */
export const proposedModel = (destination: Destination): Destination['models'][number] | undefined => destination.models.find((model) => model.readsImages);

const KNOWN_CODES: readonly string[] = ['no_token', 'provider_auth', 'unreachable', 'timeout', 'provider_error', 'model_unavailable', 'model_no_vision', 'schema_ignored', 'provider_budget', 'rate_limited', 'request_too_large', 'address_not_allowed', 'busy'];

/** The sentence for a code of the provider check or of a run; an unknown code reads as a provider error. */
export function externalCodeKey(code: string): `extractionSetup.ext.code.${ExternalCode}` {
  return `extractionSetup.ext.code.${(KNOWN_CODES.includes(code) ? code : 'provider_error') as ExternalCode}`;
}

const COUNTRY_DE: Record<string, string> = { Germany: 'Deutschland', Finland: 'Finnland', Austria: 'Österreich', France: 'Frankreich', Ireland: 'Irland', Netherlands: 'Niederlande', Sweden: 'Schweden' };

/** The countries of the table are English names: German readers get the German name where MARIE knows it. */
export const countriesText = (countries: string | readonly string[], locale: string): string =>
  (typeof countries === 'string' ? countries.split(/\s*,\s*/u) : countries).map((name) => (locale === 'en' ? name : (COUNTRY_DE[name] ?? name))).join(', ');
