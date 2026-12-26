/** What the reversal dialog works out from the server's preview: the description, the VAT periods, the lines of the counter-entry. */
import type { CommandOutput } from '../../api/client';
import type { PeriodRef } from '../vat/vatModel';
import type { Entry } from './shared';

export type ReversePreview = CommandOutput<'journal.reverse_preview'>;
export type Blocker = ReversePreview['blockers'][number];
type TaxPeriod = CommandOutput<'tax_profile.list'>['periods'][number];

/** The server cuts nothing: the description of an entry is at most this long. */
export const DESCRIPTION_LIMIT = 500;

/**
 * The description the reversal is sent with: "Storno: <original>" (the translated prefix), then " – <reason>" when the person gave one,
 * cut to the limit. `prefixed` is the translated "Storno: <original>" (or "Storno" for an entry without description).
 */
export function reversalDescription(prefixed: string, reason: string): string {
  const base = prefixed.trim();
  const why = reason.trim();
  return (why === '' ? base : `${base} – ${why}`).slice(0, DESCRIPTION_LIMIT);
}

/** How many characters of a reason still fit after the prefixed description and the separator (never negative). */
export function reasonRoom(prefixed: string): number {
  return Math.max(0, DESCRIPTION_LIMIT - prefixed.trim().length - 3);
}

/** The periods in which the counter-entry counts: the tax point of each tax line (else the entry date), by the filing frequency in force then. */
export function vatPeriodsOf(entry: Pick<Entry, 'entryDate' | 'lines'>, profiles: readonly TaxPeriod[]): (PeriodRef & { from: string })[] {
  const found = new Map<string, PeriodRef & { from: string }>();
  for (const line of entry.lines) {
    if (line.tax === undefined) continue;
    const day = line.tax.pointDate ?? entry.entryDate;
    const profile = profiles.find((candidate) => candidate.validFrom <= day && (candidate.validTo === null || day < candidate.validTo));
    const year = Number(day.slice(0, 4));
    const month = Number(day.slice(5, 7));
    const ref: PeriodRef & { from: string } =
      profile?.vatFilingFrequency === 'quarterly'
        ? { kind: 'quarter', year, number: Math.ceil(month / 3), from: `${year}-${String((Math.ceil(month / 3) - 1) * 3 + 1).padStart(2, '0')}-01` }
        : { kind: 'month', year, number: month, from: `${year}-${String(month).padStart(2, '0')}-01` };
    found.set(`${ref.kind}-${ref.year}-${ref.number}`, ref);
  }
  return [...found.values()];
}

/** The counter-entry as an entry the lines table can show: every sign turned, the tax of a line turned with it, the rest as in the original. */
export function mirroredEntry(preview: ReversePreview): Entry {
  const { entry, mirroredLines } = preview;
  return {
    ...entry,
    id: `${entry.id}:reversal`,
    sourceType: entry.sourceType,
    status: 'posted',
    sequenceNo: null,
    postedAt: null,
    reversesEntryId: entry.id,
    reversedByEntryId: null,
    note: null,
    noteVersion: 0,
    lines: entry.lines.map((line, index) => ({
      ...line,
      amount: mirroredLines[index]?.amount ?? -line.amount,
      ...(line.tax !== undefined && { tax: { ...line.tax, baseAmount: -line.tax.baseAmount, amount: -line.tax.amount } }),
      ...(line.original !== undefined && { original: { ...line.original, amount: -line.original.amount } }),
    })),
  };
}

/** The scopes that decide which lists of effects the person sees: a null list means "cannot see". */
export function hiddenAreas(effects: ReversePreview['effects']): ('receipts' | 'invoices' | 'bank')[] {
  return [...(effects.receipts === null ? (['receipts'] as const) : []), ...(effects.payments === null ? (['invoices'] as const) : []), ...(effects.bankTransactions === null ? (['bank'] as const) : [])];
}

/** More than one thing hangs on the entry (a settlement): they are undone together. */
export function severalThings(effects: ReversePreview['effects']): boolean {
  return (effects.receipts?.length ?? 0) + (effects.payments?.length ?? 0) + effects.assets.length > 1;
}
