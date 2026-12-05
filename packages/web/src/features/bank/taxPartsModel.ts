/**
 * The tax-office booking in parts, as a form: four amounts, prefilled from the proposal of `bank_transaction.suggest`, and the reading of
 * what a person typed. No arithmetic on money beyond adding the parts up to compare with the open amount (the server checks again).
 */
import type { CommandOutput } from '../../api/client';
import { minorToInput, parseMoneyText } from '../../lib/moneyInput';

export const TAX_PARTS = ['vat', 'vat_charges', 'income_tax', 'income_tax_charges'] as const;
export type TaxPart = (typeof TAX_PARTS)[number];
export type PartTexts = Readonly<Record<TaxPart, string>>;
export type TaxOfficeProposal = NonNullable<CommandOutput<'bank_transaction.suggest'>['taxOffice']>;

/** A reason of the proposal. The generated type puts the array brackets on the last member of the union only. */
export type TaxOfficeReason = Exclude<TaxOfficeProposal['reasons'], readonly unknown[]> | Extract<TaxOfficeProposal['reasons'], readonly unknown[]>[number];
export const taxReasonsOf = (proposal: TaxOfficeProposal): readonly TaxOfficeReason[] => proposal.reasons as unknown as readonly TaxOfficeReason[];

const EMPTY: PartTexts = { vat: '', vat_charges: '', income_tax: '', income_tax_charges: '' };

/**
 * What the form shows before the person types. With a proposal: its parts that have an amount (one part only; several are left empty).
 * Without one: the whole amount as VAT, as before. A small business gets no VAT part prefilled for a refund (a credit): it has no
 * input tax to be refunded, so that would be a guess.
 */
export function initialPartTexts(proposal: TaxOfficeProposal | null | undefined, wanted: number, credit: boolean, smallBusiness: boolean, locale: string): PartTexts {
  const skipVat = credit && smallBusiness;
  if (proposal === null || proposal === undefined) return skipVat ? EMPTY : { ...EMPTY, vat: minorToInput(wanted, locale) };
  const texts: Record<TaxPart, string> = { ...EMPTY };
  for (const entry of proposal.parts as readonly { part: TaxPart | null; amount: number | null }[]) {
    if (entry.part === null || entry.amount === null) continue;
    if (entry.part === 'vat' && skipVat) continue;
    texts[entry.part] = minorToInput(entry.amount, locale);
  }
  return texts;
}

export type PartError = 'ambiguous' | 'invalid';

export interface ReadParts {
  readonly parts: ReadonlyArray<{ part: TaxPart; amount: number }>;
  readonly errors: Readonly<Partial<Record<TaxPart, PartError>>>;
  /** Minor units: what the parts add up to. */
  readonly sum: number;
  /** What is not distributed yet; negative when the parts come to more. */
  readonly rest: number;
  /** Every field readable, at least one part, and the sum is exactly the open amount. */
  readonly ready: boolean;
}

/** Empty is "not this part"; a zero is the same; anything else must be a clear amount. */
export function readParts(texts: PartTexts, wanted: number): ReadParts {
  const parts: Array<{ part: TaxPart; amount: number }> = [];
  const errors: Partial<Record<TaxPart, PartError>> = {};
  for (const part of TAX_PARTS) {
    const read = parseMoneyText(texts[part]);
    if (read.ok) {
      if (read.minor > 0) parts.push({ part, amount: read.minor });
    } else if (read.code !== 'empty') {
      errors[part] = read.code === 'ambiguous' ? 'ambiguous' : 'invalid';
    }
  }
  const sum = parts.reduce((total, { amount }) => total + amount, 0);
  return { parts, errors, sum, rest: wanted - sum, ready: Object.keys(errors).length === 0 && parts.length > 0 && sum === wanted };
}
