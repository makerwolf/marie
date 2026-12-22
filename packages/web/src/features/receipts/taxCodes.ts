import { useQuery } from '@tanstack/react-query';
import { commandQuery } from '../../api/hooks';
import type { CommandOutput } from '../../api/client';
import type { Translator } from '../../i18n';

export type TaxCodeInfo = CommandOutput<'tax_code.list'>['codes'][number];

export interface TaxCodeChoice {
  readonly codes: readonly TaxCodeInfo[];
  readonly isPending: boolean;
  /** The date the codes are valid on: `on`, or the substitute date when `on` lies before what the country module knows. */
  readonly effectiveOn: string;
  /** Set when `on` lies before the module's knowledge and the codes are those of this later date. */
  readonly substitute: { readonly date: string; readonly knownFrom: string } | null;
  /** Set when `on` lies after the module's knowledge: no codes at all. */
  readonly outsideAfter: string | null;
  /** The codes of every list loaded for this receipt (own date and substitute), for the label of a stored key. */
  readonly labelCodes: readonly TaxCodeInfo[];
}

/**
 * The codes a receipt can carry on a date: for an expense those with an input side, for an income receipt (ADR-0045) those with
 * an output side. The list comes from the country module through the server; the screen adds no tax knowledge. The date is the
 * one the booking uses to pick the code (service end or issue date).
 *
 * The module knows no codes before `knownFrom`. For such a date the codes of a substitute date are loaded, because the booking then
 * takes the rate by the payment date: the date of the receipt's booking entry (`entryDate`) if it is known, else `knownFrom`.
 */
export function useTaxCodes(on: string, direction: 'expense' | 'income' = 'expense', entryDate?: string | null): TaxCodeChoice {
  const query = useQuery({ ...commandQuery('tax_code.list', { on }, 10 * 60_000), placeholderData: (previous) => previous });
  const knownFrom = query.data?.knownFrom;
  const knownUntil = query.data?.knownUntil;
  const needsSubstitute = knownFrom !== undefined && !query.isPlaceholderData && on < knownFrom;
  const substituteDate = needsSubstitute ? (entryDate !== null && entryDate !== undefined && entryDate >= knownFrom ? entryDate : knownFrom) : on;
  const second = useQuery({ ...commandQuery('tax_code.list', { on: substituteDate }, 10 * 60_000), enabled: needsSubstitute });
  const side = direction === 'income' ? 'output' : 'input';
  const onSide = (list: readonly TaxCodeInfo[]) => list.filter((code) => code.direction === side || code.direction === 'both');
  const active = needsSubstitute ? second.data?.codes ?? [] : query.data?.codes ?? [];
  const labelCodes = [...(query.data?.codes ?? []), ...(second.data?.codes ?? [])];
  return {
    codes: onSide(active),
    isPending: query.isPending || (needsSubstitute && second.isPending),
    effectiveOn: substituteDate,
    substitute: needsSubstitute && knownFrom !== undefined ? { date: substituteDate, knownFrom } : null,
    outsideAfter: knownUntil !== undefined && !query.isPlaceholderData && on > knownUntil ? on : null,
    labelCodes,
  };
}

/** The booking entry of a receipt that stands now: not a reversal, not reversed by a posted entry; a draft first. */
export function bookingEntryOf(entries: ReadonlyArray<{ id: string; status: string; entryDate: string; reversesEntryId: string | null; owedTax?: boolean }>): { status: 'draft' | 'posted'; entryDate: string } | null {
  // The entry of a tax booked before the payment (ADR-0070) is no booking of the receipt.
  const standing = entries.filter((entry) => entry.owedTax !== true && entry.reversesEntryId === null && !entries.some((other) => other.reversesEntryId === entry.id && other.status === 'posted'));
  const entry = standing.find((candidate) => candidate.status === 'draft') ?? standing.find((candidate) => candidate.status === 'posted');
  return entry === undefined ? null : { status: entry.status === 'draft' ? 'draft' : 'posted', entryDate: entry.entryDate };
}

/**
 * The name of a code in the current language: the country module's own label (it knows what its codes are called). A module that
 * has no label for the language gets the first one it has, and a code without labels is shown by its key.
 */
export function taxCodeLabel(i18n: Pick<Translator, 'locale'>, code: Pick<TaxCodeInfo, 'key' | 'labels'>): string {
  return code.labels[i18n.locale] ?? Object.values(code.labels)[0] ?? code.key;
}

/** The rates to offer as one-click chips: the distinct rates of the codes, highest first. */
export function chipRates(codes: readonly TaxCodeInfo[]): number[] {
  const rates = new Set<number>(codes.filter((code) => code.category === 'taxable' || code.rateBp === 0).map((code) => code.rateBp));
  rates.add(0);
  return [...rates].sort((a, b) => b - a);
}

/** The label of a stored key: from any loaded list that has the code, else the key itself. */
export function taxCodeLabelOf(i18n: Pick<Translator, 'locale'>, lists: readonly Pick<TaxCodeInfo, 'key' | 'labels'>[], key: string): string {
  const found = lists.find((code) => code.key === key);
  return found === undefined ? key : taxCodeLabel(i18n, found);
}

/**
 * Does a rate (basis points) fit the amounts of a line? The rate read from rounded amounts is an interval with one cent of tolerance, as the server's
 * `rateFits` (ADR-0057 section 5); a line without a net or without tax fits no rate.
 */
export function rateFitsLine(rateBp: number, line: { readonly net: number | null; readonly tax: number | null } | undefined): boolean {
  if (line === undefined || line.net === null || line.tax === null || line.net === 0 || line.tax === 0) return false;
  const net = Math.abs(line.net);
  const tax = Math.abs(line.tax);
  return ((tax - 1) * 10000) / net <= rateBp && rateBp <= ((tax + 1) * 10000) / net;
}

/**
 * An "owed code": the recipient owes the VAT of the purchase (reverse charge, intra-Community acquisition). The document shows none, so a line
 * carries tax 0; the booking computes the owed tax from the rate of the code.
 */
export function isOwedCode(code: Pick<TaxCodeInfo, 'category'> | undefined): boolean {
  return code?.category === 'reverse_charge' || code?.category === 'intra_community';
}

/**
 * The owed code a line with this category takes in place of `code` (ADR-0070 section 2): where the category's default tax code is not deductible, the
 * sibling without deduction of the same tax category and rate, else the deductible one. Undefined: `code` fits already, or there is no sibling.
 * `categoryDefault` is the category's default code, when it has one the list knows.
 */
export function owedSiblingOf(codes: readonly TaxCodeInfo[], code: TaxCodeInfo, categoryDefault: TaxCodeInfo | undefined): TaxCodeInfo | undefined {
  const deductible = categoryDefault?.inputDeductible !== false;
  if ((code.inputDeductible !== false) === deductible) return undefined;
  return codes.find((other) => other.category === code.category && other.rateBp === code.rateBp && (other.inputDeductible !== false) === deductible);
}

/** The rate the document shows for a line with this code, basis points: 0 for an owed code, else the rate of the code. */
export function documentRateBp(code: Pick<TaxCodeInfo, 'category' | 'rateBp'>): number {
  return isOwedCode(code) ? 0 : code.rateBp;
}

/**
 * What a line says about its tax as it stands: typed values first (the calculation may still be the old one), then the server's figure.
 * `unknown`: neither.
 */
export function lineTaxState(
  line: { readonly rate: string; readonly rateTyped: boolean; readonly tax: string; readonly taxTyped: boolean },
  result: { readonly tax: number | null } | undefined,
): 'zero' | 'nonzero' | 'unknown' {
  const typed = line.taxTyped && line.tax.trim() !== '' ? line.tax : line.rateTyped && line.rate.trim() !== '' ? line.rate : null;
  if (typed !== null) return /^0+$/u.test(typed.replace(/[\s.,%€+-]|EUR/giu, '')) ? 'zero' : 'nonzero';
  if (result === undefined || result.tax === null) return 'unknown';
  return result.tax === 0 ? 'zero' : 'nonzero';
}
