/**
 * Which of the three very likely proposals of a bank transaction is the one offered (ADR-0020, ADR-0025): an entry that is booked
 * already, a collective payment of several documents, or one document. The same rule as `strongView` / `entryWins` / `fitOf` of the web
 * app (packages/web/src/features/bank/strongView.ts), which still decides for the cards of the panel; keep the two alike.
 */

/** What the rule looks at of a strong candidate: its step and the reasons that carry a date. */
export interface StrongFit {
  readonly step: number | null;
  readonly reasons: readonly { readonly code: string; readonly days?: number }[];
}

export type StrongWinner = 'entry' | 'settlement' | 'document';

/** How well a strong candidate fits: a number in the remittance first, then (known IBAN or name) the closeness of the date. */
const fitOf = (candidate: StrongFit): readonly [number, number] => {
  const days = candidate.reasons.find((reason) => reason.code === 'date_distance');
  const written = candidate.reasons.some((reason) => reason.code === 'date_in_remittance');
  return [candidate.step === 1 ? 0 : 1, written ? 0 : days?.days ?? Number.MAX_SAFE_INTEGER];
};

/** Whether the entry beats the others: by number always; by IBAN or name not against a match by number, nor against a nearer date. */
function entryWins(entry: StrongFit, group: boolean, single: StrongFit | undefined): boolean {
  const [byName, days] = fitOf(entry);
  if (byName === 0) return true;
  if (group) return false;
  if (single === undefined) return true;
  const [singleByName, singleDays] = fitOf(single);
  return singleByName !== 0 && days <= singleDays;
}

/**
 * The winner among the strong entry, the strong collective payment (`group`) and the strong single document, or null when there is none.
 * The entry beats both when it fits at least as well, then the collective payment beats the single document.
 */
export function strongWinner(strong: { readonly entry?: StrongFit | undefined; readonly group: boolean; readonly single?: StrongFit | undefined }): StrongWinner | null {
  if (strong.entry !== undefined && entryWins(strong.entry, strong.group, strong.single)) return 'entry';
  if (strong.group) return 'settlement';
  return strong.single !== undefined ? 'document' : null;
}
