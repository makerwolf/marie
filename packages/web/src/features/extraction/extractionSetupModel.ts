import type { CommandOutput } from '../../api/client';

export const DEFAULT_OLLAMA_URL = 'http://127.0.0.1:11434';

export type CheckAnswer = CommandOutput<'extraction_settings.check'>;
type Reason = Extract<CheckAnswer, { status: 'failed' }>['reason'];

/** The sentence for a failed check; an unreachable loopback address also says what Docker does to it. */
export function failureKey(reason: Reason, onThisMachine: boolean): `extractionSetup.check.fail.${Reason}` | 'extractionSetup.check.fail.unreachable.local' {
  return reason === 'unreachable' && onThisMachine ? 'extractionSetup.check.fail.unreachable.local' : `extractionSetup.check.fail.${reason}`;
}
