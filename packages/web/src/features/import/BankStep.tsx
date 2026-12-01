import type { Draft } from './importModel';
import { ComingStep } from './ComingStep';

/** Bank accounts with the seam date (ADR-0024, section 6). The screen comes later; this is its place. */
export function BankStep({ draft }: { draft: Draft }) {
  return <ComingStep step="bank" draft={draft} description="import.later.bank" mapping="bank" />;
}
