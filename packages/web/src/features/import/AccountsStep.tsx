import type { Draft } from './importModel';
import { ComingStep } from './ComingStep';

/** Booking accounts of the expense vouchers of open years (ADR-0024, section 6). The screen comes later; this is its place. */
export function AccountsStep({ draft }: { draft: Draft }) {
  return <ComingStep step="accounts" draft={draft} description="import.later.accounts" mapping="account" />;
}
