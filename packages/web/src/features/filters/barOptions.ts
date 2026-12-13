import type { ListFilterOptions, MissingKind } from './listFilters';

/** What the bar and the chips need to know about a list: what it supports (as for the URL) and the words of its own things. */
export interface ListFilterBarOptions extends ListFilterOptions {
  /** The name of the list's own date, as the choice of the date shows it: "Belegdatum", "Rechnungsdatum". */
  readonly dateLabel: string;
  /** The label of each direction value: `{ in: 'Eingang', out: 'Ausgang' }`. */
  readonly directionLabels?: Readonly<Record<string, string>>;
  /** The name of the direction choice if the list has a better one than "Richtung". */
  readonly directionName?: string;
  /** The words of "all directions", if the list has better ones than "Alle". */
  readonly allDirectionsLabel?: string;
  /** The currency of the amount chips; the base currency of the organization. */
  readonly currency?: string;
  /** The chips of `missing`, if the list has better words than "Ohne Datum", "Noch nicht bezahlt" and "Ohne Betrag". */
  readonly missingLabels?: Readonly<Partial<Record<MissingKind | 'unpaid', string>>>;
}
