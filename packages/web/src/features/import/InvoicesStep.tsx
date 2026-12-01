import type { Draft } from './importModel';
import { ComingStep } from './ComingStep';

/** Issued invoices of open years (ADR-0024, section 6). The screen comes later; this is its place. */
export function InvoicesStep({ draft }: { draft: Draft }) {
  return <ComingStep step="invoices" draft={draft} description="import.later.invoices" mapping="invoice" />;
}
