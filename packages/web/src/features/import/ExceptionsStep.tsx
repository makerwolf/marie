import type { Draft } from './importModel';
import { ComingStep } from './ComingStep';

/** The documents that fall out of the import, and what to do with each (ADR-0024, sections 4 and 5). The screen comes later; this is its place. */
export function ExceptionsStep({ draft }: { draft: Draft }) {
  return <ComingStep step="exceptions" draft={draft} description="import.later.exceptions" />;
}
