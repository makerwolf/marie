/**
 * The standard table of the old system's built-in accounts (ADR-0038 section 3): for a booking account of sevdesk's own
 * chart (no `sevClient`), the usual target of the account mapping. Only a proposal of origin `standard`; the person decides.
 * The table is data of the old system's chart, not of a customer; nothing in it was reviewed by a tax advisor.
 */

/** One built-in account of the old system's chart and its usual target. */
export interface StandardAccountEntry {
  /** The account's `id` in the export (assumed the same for every customer; seen in one export only). */
  readonly id: string;
  /** The account's `translationCode` in the export; an entry is used only when the export's code is the same (a changed id is noticed). */
  readonly translationCode: string | null;
  /** Information only, from the export: name, number of the Austrian chart, type. */
  readonly name: string | null;
  readonly skrAt: string | null;
  readonly type: string | null;
  /** The usual target; `null`: the table proposes nothing for this account. */
  readonly target: 'receipt' | 'not_an_expense' | 'tax_office_vat' | 'private' | 'income_tax' | null;
  /** For target `receipt`: the key of a category of the country's chart template without the country prefix (`office_supplies`, matched as a suffix). */
  readonly category: string | null;
  /** Optional, for target `receipt`: the tax code without the country prefix (`vat.input.non_deductible`), proposed only when it fits the combination. */
  readonly taxCodeKey: string | null;
  /** `checked`: the owner has looked at the entry; `unchecked`: a draft. */
  readonly state: 'checked' | 'unchecked';
  /** Why the entry is as it is, when that is not obvious. */
  readonly note: string | null;
}
