import type { CommandOutput } from '../../api/client';

export const DEFAULT_OLLAMA_URL = 'http://127.0.0.1:11434';

export type CheckAnswer = CommandOutput<'extraction_settings.check'>;
/** The reasons of the Ollama check. The check of an OpenAI-compatible provider (ADR-0063) has more; the page for it is built apart, until then they read as `provider_error`. */
type Reason = Extract<CheckAnswer, { status: 'failed'; provider?: undefined }>['reason'];
const OLLAMA_REASONS: readonly string[] = ['address_not_allowed', 'unreachable', 'timeout', 'provider_error', 'no_vision_model', 'busy'];

/** The sentence for a failed check; an unreachable loopback address also says what Docker does to it. */
export function failureKey(reason: string | null, onThisMachine: boolean): `extractionSetup.check.fail.${Reason}` | 'extractionSetup.check.fail.unreachable.local' {
  const known = (reason !== null && OLLAMA_REASONS.includes(reason) ? reason : 'provider_error') as Reason;
  return known === 'unreachable' && onThisMachine ? 'extractionSetup.check.fail.unreachable.local' : `extractionSetup.check.fail.${known}`;
}
