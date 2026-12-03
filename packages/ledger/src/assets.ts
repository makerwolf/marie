/**
 * The asset register (ADR-0028), slices 1 to 4: the record of a capitalised purchase, the pure depreciation plan, the register as a
 * query, `asset.post_depreciation` (one entry per asset and year), the disposal (`asset.dispose`, `asset.undo_disposal`) and the assets
 * taken over from the old system (`asset.take_over`, `asset.remove_taken_over`, the proposals of the import).
 *
 * A `fixed_asset` is made when a receipt line that carries an asset choice is booked (`receipt.book`, a bank match of the
 * receipt): it follows the entry that holds the cost, exactly as the receipt itself does. `draft` while that entry is a draft,
 * `active` once it is posted, `void` when the draft is discarded or the posted entry is reversed (the database does this, see
 * migration 0035). Rows are never deleted.
 *
 * Country-neutral (ADR-0008): the low-value limit, the asset classes with their proposed and minimum lives and the half-year
 * rule come from the country module (`CountryModule.assets`); a module without them offers no capitalising.
 *
 * Scopes: the queries need `ledger:read` (the register is a ledger report: the cost is on the journal lines an agent with that
 * scope reads anyway). Capitalising is part of `receipts:write` (the asset choice is set on the receipt line with
 * `receipt.update`); `asset.post_depreciation` is `ledger:post`, risk `book`.
 */
import { createHash } from 'node:crypto';
import { defineCommand, storeKey, type CommandRegistry, type CountryRegistry, type HandlerContext } from '@marie/core';
import { OutsideKnowledgeError, type AssetClassRule, type AssetRules, type HalfYearRule } from '@marie/country-api';
import { z } from 'zod';
import { LEDGER_STORE, LedgerError, type Account } from './repository.js';
import { ensureSystemAccount, ensureTemplateCategory } from './system-account.js';
import { carryOverDateOf } from './opening.js';
import { registerCsv, registerFileName, registerPdfDocument, type RegisterPdfRenderer } from './asset-register-export.js';
import { organizationOf } from './tax-profile.js';

export const ASSET_STATES = ['draft', 'active', 'void'] as const;
export type AssetState = (typeof ASSET_STATES)[number];

export const DEPRECIATION_METHODS = ['straight_line'] as const;
export type DepreciationMethod = (typeof DEPRECIATION_METHODS)[number];

/** What a person (or agent) says about a receipt line that is capitalised. */
export interface AssetChoice {
  readonly designation: string;
  /** Key of an asset class of the country module. */
  readonly assetClass: string;
  /** The day the asset is put into service; the year of it starts the depreciation. */
  readonly inServiceDate: string;
  /** Useful life in whole years. */
  readonly usefulLifeYears: number;
  /** Address of the supplier, if the person wants it in the register; the receipt has none. */
  readonly supplierAddress?: string | null | undefined;
}

export const DISPOSAL_KINDS = ['sold', 'scrapped', 'withdrawn'] as const;
export type DisposalKind = (typeof DISPOSAL_KINDS)[number];

/** The disposal of an asset (ADR-0028 section 4). */
export interface AssetDisposal {
  readonly date: string;
  readonly kind: DisposalKind;
  /** Recorded for the register only: the income is booked by an invoice or a bank movement on the sale proceeds category. */
  readonly proceeds: number;
  /** What was left of the cost on the disposal date, after the depreciation of the disposal year; it went to the expense category for disposed assets (`AssetRules.bookValueDisposedCategoryKey`). */
  readonly bookValue: number;
  /** The depreciation entry of the disposal year that the disposal posted; null when none was due or one already stood. */
  readonly depreciationEntryId: string | null;
  /** The entry of the book value; null when the book value was nil. */
  readonly bookValueEntryId: string | null;
}

export interface FixedAsset {
  readonly id: string;
  readonly designation: string;
  readonly assetClass: string;
  /** Copied from the receipt when the asset was made; later changes of the receipt (it is frozen) do not reach it. */
  readonly supplierName: string | null;
  readonly supplierAddress: string | null;
  readonly acquisitionDate: string;
  readonly inServiceDate: string;
  /** Minor units of the base currency: net plus input tax that is not deductible. */
  readonly cost: number;
  readonly usefulLifeYears: number;
  readonly method: DepreciationMethod;
  /** Null for an asset taken over from another system (slice 4). */
  readonly receiptId: string | null;
  /** Position of the receipt line, from 1. */
  readonly receiptLine: number | null;
  /** The entry holding the cost; null once a draft was discarded (state `void`). */
  readonly journalEntryId: string | null;
  readonly state: AssetState;
  /** Slice 3: set by `asset.dispose`, cleared by `asset.undo_disposal`. */
  readonly disposal: AssetDisposal | null;
  /** Slice 4: the carry-over date and the remaining value taken over on it (as filed), and the remaining life the person typed, in half years (null: derived). */
  readonly carriedOver: { readonly on: string; readonly value: number; readonly remainingLifeHalfYears: number | null } | null;
  /** Slice 4: the proposal of the import this asset was made from. */
  readonly importCandidateKey: string | null;
  readonly createdAt: string;
}

/** An asset of the old system, entered with its remaining value on the carry-over date (ADR-0027 section 4). */
export interface NewTakenOverAsset {
  /** Made by the caller, so that the opening entry can point at the asset before it exists. */
  readonly id: string;
  readonly designation: string;
  readonly assetClass: string;
  readonly supplierName: string | null;
  readonly supplierAddress: string | null;
  readonly acquisitionDate: string;
  readonly inServiceDate: string;
  readonly cost: number;
  readonly usefulLifeYears: number;
  readonly receiptId: string | null;
  readonly carriedOverOn: string;
  readonly carriedOverValue: number;
  readonly remainingLifeHalfYears: number | null;
  readonly importCandidateKey: string | null;
  /** The opening entry (a draft or posted); null when the remaining value is 0. */
  readonly journalEntryId: string | null;
}

/** An asset position of a voucher the old system marked as an asset (ADR-0028 slice 4): a proposal for taking over. */
export interface AssetCandidateRow {
  readonly key: string;
  readonly receiptId: string;
  readonly position: number;
  readonly description: string;
  /** Net amount of the position as the old system booked it, in the currency of the receipt. */
  readonly net: number;
  readonly currency: string | null;
  readonly date: string | null;
  readonly supplierName: string | null;
  readonly documentNumber: string | null;
}

/** The supplier of an asset by a contact of the organization. */
export interface AssetSupplier {
  readonly name: string;
  readonly address: string | null;
}

export interface NewFixedAsset {
  readonly designation: string;
  readonly assetClass: string;
  readonly supplierName: string | null;
  readonly supplierAddress: string | null;
  readonly acquisitionDate: string;
  readonly inServiceDate: string;
  readonly cost: number;
  readonly usefulLifeYears: number;
  readonly receiptId: string;
  readonly receiptLine: number;
  /** The entry that holds the cost (a draft, or posted when the booking posts at once). */
  readonly journalEntryId: string;
}

export interface AssetFilter {
  readonly states?: readonly AssetState[] | undefined;
}

/** A depreciation entry that stands on the books: posted, an entry of source `fixed_asset` for the asset, not a reversal, not reversed. */
export interface DepreciationInForce {
  readonly assetId: string;
  readonly entryId: string;
  readonly entryDate: string;
  readonly sequenceNo: number;
  /** Minor units: the debit on the depreciation category. */
  readonly amount: number;
}

export interface AssetRepository {
  /** The state of the new asset follows the entry: `draft` for a draft entry, `active` for a posted one. */
  create(input: NewFixedAsset): Promise<FixedAsset>;
  get(id: string): Promise<FixedAsset | undefined>;
  /** Oldest first. */
  list(filter: AssetFilter): Promise<readonly FixedAsset[]>;
  /** Every depreciation entry in force (all assets, all years), oldest first. */
  depreciationInForce(): Promise<readonly DepreciationInForce[]>;
  /** Sets the disposal of an active asset that has none (the database refuses any other change of the disposal fields). */
  setDisposal(id: string, disposal: AssetDisposal): Promise<FixedAsset>;
  /** Clears the disposal (asset.undo_disposal). */
  clearDisposal(id: string): Promise<FixedAsset>;
  /** Slice 4: makes an asset taken over from the old system; `active` where its remaining value is 0 (no entry), else the state follows the entry. */
  createTakenOver(input: NewTakenOverAsset): Promise<FixedAsset>;
  /** Slice 4: voids a taken-over asset without an entry (remaining value 0); one with an entry is voided by reversing the entry. */
  voidWithoutEntry(id: string): Promise<FixedAsset>;
  /** Slice 4: name and address of a contact, for the supplier of a taken-over asset. */
  supplierOfContact(contactId: string): Promise<AssetSupplier | undefined>;
  /** Slice 4: the positions the old system marked as assets, of the receipts imported as booked; oldest first. */
  candidates(): Promise<readonly AssetCandidateRow[]>;
  /** Slice 4: the keys of the proposals a person dismissed. */
  dismissedCandidates(): Promise<ReadonlySet<string>>;
  dismissCandidate(key: string): Promise<void>;
  undismissCandidate(key: string): Promise<void>;
}

/** An empty register for tests that do not look at assets. */
export class InMemoryAssetRepository implements AssetRepository {
  create(): Promise<FixedAsset> {
    return Promise.reject(new Error('InMemoryAssetRepository does not create assets.'));
  }
  get(): Promise<FixedAsset | undefined> {
    return Promise.resolve(undefined);
  }
  list(): Promise<readonly FixedAsset[]> {
    return Promise.resolve([]);
  }
  depreciationInForce(): Promise<readonly DepreciationInForce[]> {
    return Promise.resolve([]);
  }
  setDisposal(): Promise<FixedAsset> {
    return Promise.reject(new Error('InMemoryAssetRepository does not dispose of assets.'));
  }
  clearDisposal(): Promise<FixedAsset> {
    return Promise.reject(new Error('InMemoryAssetRepository does not dispose of assets.'));
  }
  createTakenOver(): Promise<FixedAsset> {
    return Promise.reject(new Error('InMemoryAssetRepository does not take over assets.'));
  }
  voidWithoutEntry(): Promise<FixedAsset> {
    return Promise.reject(new Error('InMemoryAssetRepository does not take over assets.'));
  }
  supplierOfContact(): Promise<AssetSupplier | undefined> {
    return Promise.resolve(undefined);
  }
  candidates(): Promise<readonly AssetCandidateRow[]> {
    return Promise.resolve([]);
  }
  dismissedCandidates(): Promise<ReadonlySet<string>> {
    return Promise.resolve(new Set());
  }
  dismissCandidate(): Promise<void> {
    return Promise.reject(new Error('InMemoryAssetRepository does not take over assets.'));
  }
  undismissCandidate(): Promise<void> {
    return Promise.reject(new Error('InMemoryAssetRepository does not take over assets.'));
  }
}

export const ASSET_STORE = storeKey<AssetRepository>('asset');

// ---------------------------------------------------------------------------------------------------------------------
// The plan

export interface DepreciationYear {
  readonly year: number;
  readonly amount: number;
  /** What is left of the cost at the end of the year. */
  readonly remainingValue: number;
}

export interface PlanInput {
  readonly cost: number;
  readonly inServiceDate: string;
  readonly usefulLifeYears: number;
}

/** Rounded to the nearest unit, halves up; integers only. */
const roundDiv = (a: number, b: number): number => Math.floor((2 * a + b) / (2 * b));

/** Whether an asset put into service on this day gets the full yearly amount in its first year (the half-year rule as data). */
export function fullFirstYear(inServiceDate: string, rule: Pick<HalfYearRule, 'fullYearUpToMonth' | 'fullYearUpToDay'>): boolean {
  const pad = (n: number): string => String(n).padStart(2, '0');
  return inServiceDate.slice(5, 10) <= `${pad(rule.fullYearUpToMonth)}-${pad(rule.fullYearUpToDay)}`;
}

/**
 * Straight-line depreciation by calendar year, pure.
 *
 * The yearly amount is `cost / life` rounded to a cent. The first year gets the full amount when the asset was put into service
 * on or before the day of the half-year rule, otherwise half of it (`cost / (2 * life)` rounded), which makes a plan of
 * `life + 1` years; the last year takes whatever remains, so the amounts always add up to the cost exactly. No amount is
 * negative. Nothing here knows a country: the rule arrives as data.
 */
export function depreciationPlan(asset: PlanInput, rules: { readonly halfYear: Pick<HalfYearRule, 'fullYearUpToMonth' | 'fullYearUpToDay'> }): readonly DepreciationYear[] {
  if (!Number.isSafeInteger(asset.cost) || asset.cost <= 0) throw new RangeError('The cost must be a positive integer in minor units.');
  if (!Number.isInteger(asset.usefulLifeYears) || asset.usefulLifeYears < 1) throw new RangeError('The useful life must be a whole number of years, at least 1.');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(asset.inServiceDate)) throw new RangeError('The date of putting into service must be an ISO date.');
  const first = Number(asset.inServiceDate.slice(0, 4));
  const full = fullFirstYear(asset.inServiceDate, rules.halfYear);
  const life = asset.usefulLifeYears;
  const yearly = roundDiv(asset.cost, life);
  const half = roundDiv(asset.cost, 2 * life);
  const count = full ? life : life + 1;
  const years: DepreciationYear[] = [];
  let remaining = asset.cost;
  for (let index = 0; index < count; index += 1) {
    const regular = index === 0 && !full ? half : yearly;
    const amount = index === count - 1 ? remaining : Math.min(regular, remaining);
    remaining -= amount;
    years.push({ year: first + index, amount, remainingValue: remaining });
  }
  return years;
}

type HalfYearData = { readonly halfYear: Pick<HalfYearRule, 'fullYearUpToMonth' | 'fullYearUpToDay'> };

/** What a taken-over asset adds to the plan input (ADR-0027 section 4, ADR-0028 slice 4). */
export interface CarriedOverInput {
  /** The carry-over date: nothing is depreciated before its year. */
  readonly on: string;
  /** The remaining value on that date as filed in the old system. */
  readonly value: number;
  /** The remaining life typed by the person, in half years; null or absent: MARIE derives it. */
  readonly remainingLifeHalfYears?: number | null | undefined;
}

export type TakenOverPlanInput = PlanInput & { readonly carriedOver: CarriedOverInput };

/** One year of the remaining life: how many half years it counts (2: a full year, 1: a half year). */
export interface RemainingLifeYear {
  readonly year: number;
  readonly halfYears: number;
}

/**
 * The years that MARIE's own plan of the original cost still has from the carry-over year on, each as a full year (2 half years) or a
 * half year (1): with the half-year rule the first and the last year of a plan that starts late are half years. Pure.
 */
export function ownRemainingYears(asset: PlanInput, carryOverYear: number, rules: HalfYearData): readonly RemainingLifeYear[] {
  const plan = depreciationPlan(asset, rules);
  const full = fullFirstYear(asset.inServiceDate, rules.halfYear);
  return plan
    .map((row, index) => ({ year: row.year, halfYears: !full && (index === 0 || index === plan.length - 1) ? 1 : 2 }))
    .filter((row) => row.year >= carryOverYear);
}

/**
 * The remaining life of a taken-over asset as a list of years from the carry-over year on: the typed remaining life (full years, then
 * a half year if the number of half years is odd), else the years MARIE's own plan of the original cost still has. Empty when there
 * is none (the own plan ended before the carry-over year and nothing was typed). Pure.
 */
export function remainingLifeYears(asset: TakenOverPlanInput, rules: HalfYearData): readonly RemainingLifeYear[] {
  const first = Number(asset.carriedOver.on.slice(0, 4));
  const typed = asset.carriedOver.remainingLifeHalfYears;
  if (typed === null || typed === undefined) return ownRemainingYears(asset, first, rules);
  const years: RemainingLifeYear[] = [];
  for (let left = typed, index = 0; left > 0; left -= 2, index += 1) years.push({ year: first + index, halfYears: Math.min(2, left) });
  return years;
}

/** The remaining value MARIE's own plan of the original cost gives at the carry-over date (the end of the year before it): shown beside the typed one. Pure. */
export function computedRemainingValue(asset: PlanInput & { readonly carriedOver: { readonly on: string } }, rules: HalfYearData): number {
  return planAt(depreciationPlan(asset, rules), asset.cost, Number(asset.carriedOver.on.slice(0, 4)) - 1).remainingValue;
}

/**
 * The plan of a taken-over asset, pure: nothing before the carry-over year; the remaining value is spread straight-line over the
 * remaining life by its weights (a half year gets half of a yearly amount), in cents; the last year takes the rest. A remaining value of 0 has
 * no plan.
 */
export function takenOverPlan(asset: TakenOverPlanInput, rules: HalfYearData): readonly DepreciationYear[] {
  const value = asset.carriedOver.value;
  if (!Number.isSafeInteger(value) || value < 0) throw new RangeError('The remaining value must be a non-negative integer in minor units.');
  const years = remainingLifeYears(asset, rules);
  const total = years.reduce((sum, year) => sum + year.halfYears, 0);
  if (value === 0 || total === 0) return [];
  const plan: DepreciationYear[] = [];
  let remaining = value;
  for (const [index, year] of years.entries()) {
    const amount = index === years.length - 1 ? remaining : Math.min(roundDiv(value * year.halfYears, total), remaining);
    remaining -= amount;
    plan.push({ year: year.year, amount, remainingValue: remaining });
  }
  return plan;
}

/** The full and the half yearly amount of a taken-over asset (for the disposal year); 0 where it has no remaining life. */
export function takenOverYearlyAmounts(asset: TakenOverPlanInput, rules: HalfYearData): { readonly full: number; readonly half: number } {
  const total = remainingLifeYears(asset, rules).reduce((sum, year) => sum + year.halfYears, 0);
  return total === 0 ? { full: 0, half: 0 } : { full: roundDiv(2 * asset.carriedOver.value, total), half: roundDiv(asset.carriedOver.value, total) };
}

/** The plan of an asset by its own rule: the plan of the cost, or, for a taken-over asset, the plan of the remaining value. */
export function planOf(asset: PlanInput & { readonly carriedOver?: CarriedOverInput | null | undefined }, rules: HalfYearData): readonly DepreciationYear[] {
  return asset.carriedOver === null || asset.carriedOver === undefined ? depreciationPlan(asset, rules) : takenOverPlan({ ...asset, carriedOver: asset.carriedOver }, rules);
}

/** What the asset is worth on the books before its plan starts: the cost, or the remaining value taken over. */
export function startingValue(asset: { readonly cost: number; readonly carriedOver?: { readonly value: number } | null | undefined }): number {
  return asset.carriedOver?.value ?? asset.cost;
}

/** The depreciation of one year and the remaining value at the end of it, from a plan; an asset not yet in use has its whole cost left. */
export function planAt(plan: readonly DepreciationYear[], cost: number, year: number): { readonly depreciation: number; readonly remainingValue: number } {
  const row = plan.find((candidate) => candidate.year === year);
  if (row !== undefined) return { depreciation: row.amount, remainingValue: row.remainingValue };
  let previous: DepreciationYear | undefined;
  for (const candidate of plan) {
    if (candidate.year < year) previous = candidate;
    else break;
  }
  if (previous !== undefined) return { depreciation: 0, remainingValue: previous.remainingValue };
  return { depreciation: 0, remainingValue: cost };
}

/**
 * The depreciation of the year of a disposal, pure `[uncertain]` (Q-62 a): the law names the half-year rule for the year of
 * putting into service; it does not say that it also applies in the year of disposal. MARIE applies it the same way:
 * - an asset in service since an earlier year: the full yearly amount when the disposal is after the day of the rule (for a rule
 *   up to 30 June: from 1 July on), otherwise half of it;
 * - an asset put into service in the same year: full when the disposal is on or after the day six months (the months of the
 *   rule) past the in-service date, so the same cut-off as above for an asset in service on 1 January (in service 1 January: disposed
 *   30 June, half; disposed 1 July, full; in service 10 February: disposed 9 August, half; 10 August, full);
 * capped at what is left (`remaining`). A date before the in-service date gives 0.
 */
export function disposalYearDepreciation(
  asset: PlanInput,
  disposalDate: string,
  remaining: number,
  rules: { readonly halfYear: Pick<HalfYearRule, 'fullYearUpToMonth' | 'fullYearUpToDay'> },
  /** The yearly amounts of a taken-over asset (`takenOverYearlyAmounts`); absent: from the cost and the useful life. */
  amounts?: { readonly full: number; readonly half: number },
): number {
  if (disposalDate < asset.inServiceDate || remaining <= 0) return 0;
  const sameYear = asset.inServiceDate.slice(0, 4) === disposalDate.slice(0, 4);
  let full: boolean;
  if (sameYear) {
    const month = (date: string): number => Number(date.slice(5, 7));
    const day = (date: string): number => Number(date.slice(8, 10));
    const elapsed = month(disposalDate) - month(asset.inServiceDate) - (day(disposalDate) < day(asset.inServiceDate) ? 1 : 0);
    full = elapsed >= rules.halfYear.fullYearUpToMonth;
  } else {
    full = !fullFirstYear(disposalDate, rules.halfYear);
  }
  const amount = amounts !== undefined ? (full ? amounts.full : amounts.half) : full ? roundDiv(asset.cost, asset.usefulLifeYears) : roundDiv(asset.cost, 2 * asset.usefulLifeYears);
  return Math.min(amount, remaining);
}

/**
 * The plan of an asset as the register shows it: the straight-line plan; for a disposed asset it ends with the year of the disposal,
 * whose amount is the depreciation of that year (`disposalYearDepreciation`, from what the plan leaves before it) and which leaves nothing.
 */
export function assetPlan(
  asset: PlanInput & { readonly disposal?: { readonly date: string } | null | undefined; readonly carriedOver?: CarriedOverInput | null | undefined },
  rules: { readonly halfYear: Pick<HalfYearRule, 'fullYearUpToMonth' | 'fullYearUpToDay'> },
): readonly DepreciationYear[] {
  const plan = planOf(asset, rules);
  if (asset.disposal === null || asset.disposal === undefined) return plan;
  const year = Number(asset.disposal.date.slice(0, 4));
  const before = plan.filter((row) => row.year < year);
  const remaining = before.at(-1)?.remainingValue ?? startingValue(asset);
  const amounts = asset.carriedOver === null || asset.carriedOver === undefined ? undefined : takenOverYearlyAmounts({ ...asset, carriedOver: asset.carriedOver }, rules);
  return [...before, { year, amount: disposalYearDepreciation(asset, asset.disposal.date, remaining, rules, amounts), remainingValue: 0 }];
}

// ---------------------------------------------------------------------------------------------------------------------
// Rules of the country, and the check of an asset choice

/** The asset rules of the organization's country on `on`; `assets_not_supported` where none, `outside_knowledge` outside the module's range. */
export async function assetRulesOf(context: HandlerContext, countries: CountryRegistry, on: string): Promise<AssetRules> {
  const organization = await organizationOf(context);
  const assets = countries.get(organization.country).assets;
  if (assets === undefined) {
    throw new LedgerError('assets_not_supported', `The country module of ${organization.country} has no asset rules: purchases cannot be capitalised.`);
  }
  try {
    return assets.rules(on);
  } catch (error) {
    if (error instanceof OutsideKnowledgeError) throw new LedgerError('outside_knowledge', error.message);
    throw error;
  }
}

/** Asset rules clamped to the module's knowledge range, for read-only multi-year register views. */
async function assetRulesForDisplay(context: HandlerContext, countries: CountryRegistry, on: string): Promise<AssetRules> {
  const organization = await organizationOf(context);
  const module = countries.get(organization.country);
  if (module.assets === undefined) {
    throw new LedgerError('assets_not_supported', `The country module of ${organization.country} has no asset rules: purchases cannot be capitalised.`);
  }
  const clamped = on < module.meta.knowledgeFrom ? module.meta.knowledgeFrom : on > module.meta.knowledgeUntil ? module.meta.knowledgeUntil : on;
  return module.assets.rules(clamped);
}

/** Refuses an asset choice the rules do not allow: unknown class, a life below the minimum of the class, a malformed date. */
export function checkAssetChoice(rules: AssetRules, choice: AssetChoice, at: string): AssetClassRule {
  const assetClass = rules.classes.find((candidate) => candidate.key === choice.assetClass);
  if (assetClass === undefined) {
    throw new LedgerError('unknown_asset_class', `${at}: "${choice.assetClass}" is not an asset class of the country module (${rules.classes.map((candidate) => candidate.key).join(', ')}).`);
  }
  if (assetClass.minLifeYears !== undefined && choice.usefulLifeYears < assetClass.minLifeYears) {
    throw new LedgerError(
      'asset_life_too_short',
      `${at}: the useful life of "${assetClass.key}" is at least ${assetClass.minLifeYears} years${assetClass.source !== undefined ? ` (${assetClass.source.citation})` : ''}; ${choice.usefulLifeYears} was given.`,
    );
  }
  return assetClass;
}

// ---------------------------------------------------------------------------------------------------------------------
// Depreciation of a year: what is planned, what is posted

export interface DepreciationDue {
  readonly asset: FixedAsset;
  /** The planned amount of the year (positive). */
  readonly planned: number;
  /** The depreciation in force for the asset in that year; null while there is none. `amount` adds up if (against the rules) there are several. */
  readonly posted: { readonly entryId: string; readonly amount: number; readonly entryDate: string } | null;
}

const yearOfDate = (date: string): number => Number(date.slice(0, 4));

/** The depreciation in force of one asset in one year, from the whole list. */
function postedIn(inForce: readonly DepreciationInForce[], assetId: string, year: number): DepreciationDue['posted'] {
  const found = inForce.filter((entry) => entry.assetId === assetId && yearOfDate(entry.entryDate) === year);
  const first = found[0];
  return first === undefined ? null : { entryId: first.entryId, amount: found.reduce((sum, entry) => sum + entry.amount, 0), entryDate: first.entryDate };
}

/** Every active asset that has a planned amount in the year, with what is posted for it. Oldest asset first. */
export async function depreciationDue(context: HandlerContext, rules: AssetRules, year: number): Promise<readonly DepreciationDue[]> {
  const repository = context.tx.get(ASSET_STORE);
  const assets = await repository.list({ states: ['active'] });
  const inForce = await repository.depreciationInForce();
  const due: DepreciationDue[] = [];
  for (const asset of assets) {
    // a disposed asset is depreciated by its disposal (the disposal year) and not at all after it
    if (asset.disposal !== null && yearOfDate(asset.disposal.date) <= year) continue;
    const amount = planOf(asset, rules).find((row) => row.year === year)?.amount ?? 0;
    if (amount > 0) due.push({ asset, planned: amount, posted: postedIn(inForce, asset.id, year) });
  }
  return due;
}

/**
 * The depreciation of the year that is not posted yet: `assets` how many assets it concerns and `amount` their planned depreciation.
 * `notYetInProfit` is what a profit of the year up to `on` still lacks: the plan less the posted entries dated on or before `on`
 * (the entry is dated 31 December, so between posting it and that day the profit so far does not count it yet). Zero where the
 * country has no asset rules.
 */
export async function unpostedDepreciation(
  context: HandlerContext,
  countries: CountryRegistry,
  year: number,
  on: string,
): Promise<{ readonly amount: number; readonly assets: number; readonly notYetInProfit: number }> {
  const organization = await organizationOf(context);
  const module = countries.get(organization.country);
  if (module.assets === undefined) return { amount: 0, assets: 0, notYetInProfit: 0 };
  const active = await context.tx.get(ASSET_STORE).list({ states: ['active'] });
  if (active.length === 0) return { amount: 0, assets: 0, notYetInProfit: 0 };
  const rules = await assetRulesForDisplay(context, countries, on);
  const due = await depreciationDue(context, rules, year);
  const open = due.filter((entry) => entry.posted === null);
  const counted = due.reduce((sum, entry) => sum + (entry.posted !== null && entry.posted.entryDate <= on ? entry.posted.amount : 0), 0);
  return { amount: open.reduce((sum, entry) => sum + entry.planned, 0), assets: open.length, notYetInProfit: Math.max(0, due.reduce((sum, entry) => sum + entry.planned, 0) - counted) };
}

/** The category the depreciation is booked on, by the template key of the country module; refused when the organization has no such account. */
async function depreciationAccount(context: HandlerContext, rules: AssetRules): Promise<Account> {
  const accounts = await context.tx.get(LEDGER_STORE).listAccounts({ activeOnly: false });
  const found = accounts.find((account) => account.templateKey === rules.depreciationCategoryKey);
  if (found === undefined) {
    throw new LedgerError(
      'depreciation_account_missing',
      `The organization has no account "${rules.depreciationCategoryKey}" for depreciation; install the chart template (chart.install_template) and try again.`,
    );
  }
  return found;
}

/** Refuses a year that cannot be posted yet or any more. The day comes from the clock of the command context. */
async function checkYearPostable(context: HandlerContext, year: number): Promise<void> {
  const today = context.now.toISOString().slice(0, 10);
  if (today < `${year}-12-01`) {
    throw new LedgerError('depreciation_too_early', `The depreciation of ${year} is posted from 1 December ${year} on; today is ${today}.`);
  }
  const closed = (await context.tx.get(LEDGER_STORE).listFiscalYears()).find((entry) => entry.year === year && entry.status === 'closed');
  if (closed !== undefined) throw new LedgerError('period_closed', `Fiscal year ${year} is closed; nothing can be posted into it.`);
}

// ---------------------------------------------------------------------------------------------------------------------
// Disposal

export interface DisposalInput {
  readonly id: string;
  readonly date: string;
  readonly kind: DisposalKind;
  readonly proceeds: number;
}

export interface DisposalPlan {
  readonly asset: FixedAsset;
  readonly year: number;
  /** The depreciation of the disposal year that the disposal posts (0: none is due). */
  readonly depreciation: number;
  /** True when the disposal year already has a depreciation entry in force. */
  readonly depreciationPosted: boolean;
  /** What the cost has left after it: the amount on the expense category of line 9210 (0: no entry). */
  readonly bookValue: number;
}

/** Refuses a year that is closed (the entries of a disposal are dated in it). */
async function checkYearOpen(context: HandlerContext, year: number): Promise<void> {
  const closed = (await context.tx.get(LEDGER_STORE).listFiscalYears()).find((entry) => entry.year === year && entry.status === 'closed');
  if (closed !== undefined) throw new LedgerError('period_closed', `Fiscal year ${year} is closed; nothing can be posted into it.`);
}

/** What a disposal would do, with every refusal of it; reads only. */
export async function planDisposal(context: HandlerContext, rules: AssetRules, input: DisposalInput): Promise<DisposalPlan> {
  if (input.kind === 'withdrawn') {
    throw new LedgerError('disposal_kind_not_supported', 'A withdrawal into private use at the going value is not supported yet (open question Q-56); record a sale or a scrapping.');
  }
  const repository = context.tx.get(ASSET_STORE);
  const asset = await repository.get(input.id);
  if (asset === undefined) throw new LedgerError('asset_not_found', `No asset ${input.id}.`);
  if (asset.state !== 'active') throw new LedgerError('asset_not_active', `The asset "${asset.designation}" is ${asset.state}; only an active asset can be disposed of.`);
  if (asset.disposal !== null) throw new LedgerError('asset_already_disposed', `The asset "${asset.designation}" was disposed of on ${asset.disposal.date}; take that back first (asset.undo_disposal).`);
  if (input.kind === 'scrapped' && input.proceeds > 0) throw new LedgerError('disposal_proceeds_invalid', 'A scrapped asset has no proceeds; record a sale.');
  if (input.date < asset.inServiceDate) {
    throw new LedgerError('disposal_before_in_service', `The asset was put into service on ${asset.inServiceDate}; it cannot be disposed of on ${input.date}.`);
  }
  if (asset.carriedOver !== null && input.date < asset.carriedOver.on) {
    throw new LedgerError('disposal_before_in_service', `The asset was taken over on ${asset.carriedOver.on}; a disposal before that day belongs to the books of the old system, not on ${input.date}.`);
  }
  const year = yearOfDate(input.date);
  await checkYearOpen(context, year);
  const own = (await repository.depreciationInForce()).filter((entry) => entry.assetId === asset.id);
  const after = own.find((entry) => entry.entryDate > input.date);
  if (after !== undefined) {
    throw new LedgerError('depreciation_after_disposal', `The depreciation entry of ${after.entryDate} comes after the disposal date ${input.date}; reverse it first.`);
  }
  // an earlier open year whose depreciation is not posted would be counted twice (in the book value and when it is posted later)
  const closedYears = new Set((await context.tx.get(LEDGER_STORE).listFiscalYears()).filter((entry) => entry.status === 'closed').map((entry) => entry.year));
  const missing = planOf(asset, rules).filter((row) => row.year < year && row.amount > 0 && !closedYears.has(row.year) && postedIn(own, asset.id, row.year) === null);
  if (missing.length > 0) {
    throw new LedgerError('depreciation_missing', `The depreciation of ${missing.map((row) => row.year).join(', ')} is not posted for the asset "${asset.designation}"; post it first (asset.post_depreciation).`);
  }
  const bookBefore = startingValue(asset) - own.reduce((sum, entry) => sum + entry.amount, 0);
  const amounts = asset.carriedOver === null ? undefined : takenOverYearlyAmounts({ ...asset, carriedOver: asset.carriedOver }, rules);
  const depreciationPosted = postedIn(own, asset.id, year) !== null;
  const depreciation = depreciationPosted ? 0 : disposalYearDepreciation(asset, input.date, Math.max(0, bookBefore), rules, amounts);
  return { asset, year, depreciation, depreciationPosted, bookValue: Math.max(0, bookBefore - depreciation) };
}

// ---------------------------------------------------------------------------------------------------------------------
// Assets taken over from the old system (ADR-0027 section 4)

export interface TakeOverInput {
  readonly designation: string;
  readonly assetClass: string;
  readonly supplierContactId?: string | undefined;
  readonly supplierName?: string | undefined;
  readonly supplierAddress?: string | undefined;
  readonly acquisitionDate: string;
  readonly inServiceDate: string;
  readonly cost: number;
  readonly usefulLifeYears: number;
  readonly remainingValue: number;
  readonly receiptId?: string | undefined;
  readonly remainingLifeYears?: number | undefined;
  readonly candidateKey?: string | undefined;
}

export interface TakeOverPlan {
  readonly carryOverDate: string;
  readonly remainingLifeHalfYears: number | null;
  /** The remaining life the plan uses, in half years. */
  readonly planHalfYears: number;
  readonly computedValue: number;
  readonly plan: readonly DepreciationYear[];
  readonly supplier: { readonly name: string | null; readonly address: string | null };
  readonly receiptId: string | null;
}

/** The state of a proposal of the import. */
export type CandidateStatus = 'open' | 'taken_over' | 'dismissed';

/** What a taking over would do, with every refusal of it; reads only. */
export async function planTakeOver(context: HandlerContext, rules: AssetRules, input: TakeOverInput): Promise<TakeOverPlan> {
  const carryOverDate = await carryOverDateOf(context);
  if (carryOverDate === null) {
    throw new LedgerError('carry_over_date_missing', 'There is no carry-over date yet (it comes from a completed import run); an asset of the old system cannot be taken over without one.');
  }
  checkAssetChoice(rules, { designation: input.designation, assetClass: input.assetClass, inServiceDate: input.inServiceDate, usefulLifeYears: input.usefulLifeYears }, 'asset.take_over');
  if (input.inServiceDate >= carryOverDate || input.acquisitionDate >= carryOverDate) {
    throw new LedgerError(
      'take_over_date_invalid',
      `The date of acquisition (${input.acquisitionDate}) and the date put into service (${input.inServiceDate}) must be before the carry-over date ${carryOverDate}; a later purchase is an ordinary receipt.`,
    );
  }
  if (input.remainingValue < 0 || input.remainingValue > input.cost) {
    throw new LedgerError('remaining_value_invalid', `The remaining value ${input.remainingValue} must be between 0 and the cost ${input.cost} (minor units).`);
  }
  await checkYearOpen(context, yearOfDate(carryOverDate));
  const repository = context.tx.get(ASSET_STORE);
  const remainingLifeHalfYears = input.remainingLifeYears === undefined ? null : Math.round(input.remainingLifeYears * 2);
  const subject = { cost: input.cost, inServiceDate: input.inServiceDate, usefulLifeYears: input.usefulLifeYears, carriedOver: { on: carryOverDate, value: input.remainingValue, remainingLifeHalfYears } };
  const planHalfYears = remainingLifeYears(subject, rules).reduce((sum, year) => sum + year.halfYears, 0);
  if (input.remainingValue > 0 && planHalfYears === 0) {
    throw new LedgerError(
      'remaining_life_missing',
      `MARIE's plan of the original cost has no year left from ${yearOfDate(carryOverDate)} on, so it cannot derive a remaining life for the remaining value ${input.remainingValue}; give the remaining life in years (remainingLifeYears).`,
    );
  }
  let receiptId = input.receiptId ?? null;
  if (input.candidateKey !== undefined) {
    const candidate = (await repository.candidates()).find((row) => row.key === input.candidateKey);
    if (candidate === undefined) throw new LedgerError('candidate_not_found', `No proposal "${input.candidateKey}" among the asset positions of the import.`);
    if ((await repository.list({ states: ['draft', 'active'] })).some((asset) => asset.importCandidateKey === input.candidateKey)) {
      throw new LedgerError('candidate_taken_over', `The proposal "${input.candidateKey}" was taken over already.`);
    }
    if ((await repository.dismissedCandidates()).has(input.candidateKey)) {
      throw new LedgerError('candidate_dismissed', `The proposal "${input.candidateKey}" was dismissed; take the dismissal back (asset.undo_dismiss_candidate) first.`);
    }
    receiptId = receiptId ?? candidate.receiptId;
  }
  let supplier = { name: input.supplierName ?? null, address: input.supplierAddress ?? null };
  if (input.supplierContactId !== undefined) {
    const found = await repository.supplierOfContact(input.supplierContactId);
    if (found === undefined) throw new LedgerError('not_found', `No contact ${input.supplierContactId}.`);
    supplier = { name: found.name, address: input.supplierAddress ?? found.address };
  }
  return {
    carryOverDate,
    remainingLifeHalfYears,
    planHalfYears,
    computedValue: computedRemainingValue(subject, rules),
    plan: takenOverPlan(subject, rules),
    supplier,
    receiptId,
  };
}

/** The taken-over asset that `asset.remove_taken_over` may remove, or the refusal. */
async function checkRemovable(context: HandlerContext, assetId: string): Promise<FixedAsset> {
  const repository = context.tx.get(ASSET_STORE);
  const asset = await repository.get(assetId);
  if (asset === undefined) throw new LedgerError('asset_not_found', `No asset ${assetId}.`);
  if (asset.carriedOver === null) throw new LedgerError('asset_not_taken_over', `The asset "${asset.designation}" was not taken over from another system; it is taken back by reversing its booking.`);
  if (asset.state === 'void') throw new LedgerError('asset_not_active', `The asset "${asset.designation}" is void.`);
  if (asset.disposal !== null) throw new LedgerError('asset_disposed', `The asset "${asset.designation}" was disposed of on ${asset.disposal.date}; take that back first (asset.undo_disposal).`);
  if ((await repository.depreciationInForce()).some((entry) => entry.assetId === asset.id)) {
    throw new LedgerError('asset_has_depreciation', `A depreciation of the asset "${asset.designation}" is posted; reverse it first.`);
  }
  await checkYearOpen(context, yearOfDate(asset.carriedOver.on));
  return asset;
}

const candidateStatus = (key: string, taken: ReadonlyMap<string, string>, dismissed: ReadonlySet<string>): { status: CandidateStatus; assetId: string | null } =>
  taken.has(key) ? { status: 'taken_over', assetId: taken.get(key) ?? null } : dismissed.has(key) ? { status: 'dismissed', assetId: null } : { status: 'open', assetId: null };

/** The assets that stand for a proposal of the import (not void), by key. */
async function takenOverKeys(context: HandlerContext): Promise<ReadonlyMap<string, string>> {
  const assets = await context.tx.get(ASSET_STORE).list({ states: ['draft', 'active'] });
  return new Map(assets.flatMap((asset) => (asset.importCandidateKey === null ? [] : ([[asset.importCandidateKey, asset.id]] as const))));
}

// ---------------------------------------------------------------------------------------------------------------------
// Commands

const id = z.uuid();
const isoDate = z.iso.date();
const localizedText = z.record(z.string(), z.string());

const assetOutput = z.object({
  id,
  designation: z.string(),
  assetClass: z.string(),
  supplierName: z.string().nullable(),
  supplierAddress: z.string().nullable(),
  acquisitionDate: isoDate,
  inServiceDate: isoDate,
  cost: z.int(),
  usefulLifeYears: z.int(),
  method: z.enum(DEPRECIATION_METHODS),
  receiptId: id.nullable(),
  receiptLine: z.int().nullable(),
  journalEntryId: id.nullable(),
  state: z.enum(ASSET_STATES),
  disposal: z
    .object({
      date: isoDate,
      kind: z.enum(DISPOSAL_KINDS),
      proceeds: z.int(),
      bookValue: z.int(),
      depreciationEntryId: id.nullable(),
      bookValueEntryId: id.nullable(),
    })
    .nullable(),
  /**
   * An asset taken over from the old system: the carry-over date, the remaining value as filed (`value`), the remaining value MARIE's
   * own plan of the original cost would give on that date (`computedValue`, shown beside it), the remaining life the plan uses in
   * years (`remainingLifeYears`, multiples of 0.5) and whether the person typed it (`remainingLifeTyped`) or MARIE derived it.
   */
  carriedOver: z
    .object({ on: isoDate, value: z.int(), computedValue: z.int(), remainingLifeYears: z.number(), remainingLifeTyped: z.boolean() })
    .nullable(),
  importCandidateKey: z.string().nullable(),
});

/** The depreciation entry in force for a year: what stands on the books. */
const postedOutput = z.object({ entryId: id, amount: z.int() });

const registerItem = assetOutput.extend({
  /** The depreciation of the year asked for, from the plan (planned, whether or not it is posted). */
  depreciation: z.int(),
  /** The depreciation of that year that stands on the books (asset.post_depreciation), or null. */
  posted: postedOutput.nullable(),
  /** What is left of the cost at the end of that year. */
  remainingValue: z.int(),
});

const yearOutput = z.object({ year: z.int(), amount: z.int(), remainingValue: z.int(), posted: postedOutput.nullable() });

function toAssetOutput(asset: FixedAsset, rules: AssetRules): z.input<typeof assetOutput> {
  const { createdAt: _createdAt, carriedOver, ...rest } = asset;
  if (carriedOver === null) return { ...rest, carriedOver: null };
  const halfYears = remainingLifeYears({ ...asset, carriedOver }, rules).reduce((sum, year) => sum + year.halfYears, 0);
  return {
    ...rest,
    carriedOver: {
      on: carriedOver.on,
      value: carriedOver.value,
      computedValue: computedRemainingValue({ ...asset, carriedOver }, rules),
      remainingLifeYears: halfYears / 2,
      remainingLifeTyped: carriedOver.remainingLifeHalfYears !== null,
    },
  };
}

const calendarYear = z.int().min(1900).max(2200);

export interface AssetCommandOptions {
  /** Draws the register as a PDF (ADR-0028 section 5). Without it `asset.register_export` refuses the format `pdf` with `pdf_not_available`. */
  readonly registerPdf?: RegisterPdfRenderer | undefined;
}

/** The rows and totals of `asset.list` for a year: the one place that decides what the register shows (the page and both exports). */
async function registerOf(context: HandlerContext, rules: AssetRules, input: { year: number; includeDrafts: boolean; includeVoid: boolean }) {
  const states: AssetState[] = ['active', ...(input.includeDrafts ? (['draft'] as const) : []), ...(input.includeVoid ? (['void'] as const) : [])];
  const assets = await context.tx.get(ASSET_STORE).list({ states });
  const inForce = await context.tx.get(ASSET_STORE).depreciationInForce();
  const items = assets
    .filter((asset) => Math.min(Number(asset.acquisitionDate.slice(0, 4)), Number(asset.inServiceDate.slice(0, 4))) <= input.year)
    // a taken-over asset belongs to the register from the year of the carry-over; before it the old system's books apply
    .filter((asset) => asset.carriedOver === null || yearOfDate(asset.carriedOver.on) <= input.year)
    // a disposed asset is in the register of its disposal year and not in later ones
    .filter((asset) => asset.disposal === null || yearOfDate(asset.disposal.date) >= input.year)
    .map((asset) => {
      const plan = assetPlan(asset, rules);
      return { ...toAssetOutput(asset, rules), ...planAt(plan, startingValue(asset), input.year), posted: postedIn(inForce, asset.id, input.year) };
    });
  const counted = items.filter((item) => item.state !== 'void');
  return {
    year: input.year,
    assets: items,
    totals: {
      cost: counted.reduce((sum, item) => sum + item.cost, 0),
      depreciation: counted.reduce((sum, item) => sum + item.depreciation, 0),
      posted: counted.reduce((sum, item) => sum + (item.posted?.amount ?? 0), 0),
      remainingValue: counted.reduce((sum, item) => sum + item.remainingValue, 0),
    },
  };
}

export function registerAssetCommands(registry: CommandRegistry, countries: CountryRegistry, options: AssetCommandOptions = {}): void {
  const postedEntry = z.object({
    assetId: id,
    designation: z.string(),
    amount: z.int(),
    /** `posted`: made by this run. `already_posted`: the asset had its depreciation for the year before. */
    status: z.enum(['posted', 'already_posted']),
    entryId: id.nullable(),
    sequenceNo: z.int().nullable(),
  });

  registry.register(
    defineCommand({
      name: 'asset.post_depreciation',
      description:
        'Post the depreciation of a calendar year (ADR-0028): for every active asset whose plan has an amount for the year and that has no depreciation entry in force for it, ' +
        'one entry dated 31 December of the year, debit on the depreciation category of the country module, credit on the asset account `fixed_assets`, without a tax code ' +
        '(source type fixed_asset, source id the asset). Running it again posts nothing for an asset that has its entry (an asset bought after the first run is posted by the next one). ' +
        'Allowed from 1 December of the year (depreciation_too_early before) and not for a closed year (period_closed). Refused with depreciation_account_missing where the organization has no depreciation category. ' +
        'Reports for each asset with an amount whether it was posted by this run or already had its entry. To undo it, reverse the entries with journal.reverse. ' +
        'The preview lists what a run would post now.',
      input: z.object({ year: calendarYear }),
      output: z.object({
        year: z.int(),
        entryDate: isoDate,
        /** Assets with a planned amount for the year. */
        planned: z.int(),
        posted: z.int(),
        skipped: z.int(),
        /** The sum of the entries made by this run. */
        postedAmount: z.int(),
        entries: z.array(postedEntry),
      }),
      scope: 'ledger:post',
      risk: 'book',
      inverse: 'journal.reverse',
      handler: async ({ year }, context) => {
        const ledger = context.tx.get(LEDGER_STORE);
        await ledger.lockLedger();
        await checkYearPostable(context, year);
        const entryDate = `${year}-12-31`;
        const rules = await assetRulesOf(context, countries, entryDate);
        const due = await depreciationDue(context, rules, year);
        const entries: z.output<typeof postedEntry>[] = [];
        const open = due.filter((item) => item.posted === null);
        const organization = await organizationOf(context);
        const expense = open.length > 0 ? await depreciationAccount(context, rules) : undefined;
        const assetAccount = open.length > 0 ? await ensureSystemAccount(context, countries, 'fixed_assets', entryDate, 'asset_account_missing') : undefined;
        for (const item of due) {
          if (item.posted !== null || expense === undefined || assetAccount === undefined) {
            entries.push({ assetId: item.asset.id, designation: item.asset.designation, amount: item.posted?.amount ?? 0, status: 'already_posted', entryId: item.posted?.entryId ?? null, sequenceNo: null });
            continue;
          }
          const draft = await ledger.createDraft({
            entryDate,
            description: `Depreciation ${year}: ${item.asset.designation}`,
            sourceType: 'fixed_asset',
            sourceId: item.asset.id,
            lines: [
              { accountId: expense.id, amount: item.planned, currency: organization.baseCurrency },
              { accountId: assetAccount.id, amount: -item.planned, currency: organization.baseCurrency },
            ],
          });
          const posted = await ledger.postEntry(draft.id);
          entries.push({ assetId: item.asset.id, designation: item.asset.designation, amount: item.planned, status: 'posted', entryId: posted.id, sequenceNo: posted.sequenceNo ?? null });
        }
        const made = entries.filter((entry) => entry.status === 'posted');
        return { year, entryDate, planned: due.length, posted: made.length, skipped: due.length - made.length, postedAmount: made.reduce((sum, entry) => sum + entry.amount, 0), entries };
      },
      // Read-only: what a run would post now. Throws what the run would refuse.
      preview: async ({ year }, context) => {
        await checkYearPostable(context, year);
        const rules = await assetRulesOf(context, countries, `${year}-12-31`);
        const due = await depreciationDue(context, rules, year);
        const open = due.filter((item) => item.posted === null);
        if (open.length > 0) await depreciationAccount(context, rules);
        return {
          year,
          entryDate: `${year}-12-31`,
          wouldPost: open.map((item) => ({ assetId: item.asset.id, designation: item.asset.designation, amount: item.planned })),
          skipped: due.length - open.length,
          amount: open.reduce((sum, item) => sum + item.planned, 0),
        };
      },
    }),
  );

  registry.register(
    defineCommand({
      name: 'asset.dispose',
      description:
        'Record the disposal of an active asset on a date (ADR-0028 section 4): kind `sold` or `scrapped` (`withdrawn`, a private withdrawal at the going value, is refused with disposal_kind_not_supported until the open question Q-56 is settled). ' +
        'Posts entries dated on the disposal date (source type fixed_asset, source id the asset): (1) the depreciation of the disposal year, when none is in force for that year: ' +
        'the full yearly amount when the asset was used for more than six months of the year (disposal from 1 July on for an asset in service since an earlier year; for an asset put into service in the same year the months from the ' +
        'in-service date count), otherwise half, capped at what is left [uncertain, open question Q-62 a: the law names the half-year rule for putting into service only]; ' +
        '(2) the book value that is left, debit on the expense category of the country module for disposed assets, credit `fixed_assets` (no entry when nothing is left). ' +
        '`proceeds` (sold only) is recorded for the register and posts nothing: the income of the sale is booked by an issued invoice or a bank movement on the sale proceeds category of the country module, ' +
        'which is created for an organization whose chart does not have it yet, as is the category of the book value. ' +
        'Refused: asset_not_found, asset_not_active, asset_already_disposed, disposal_before_in_service (date before the in-service date), period_closed (the year of the date is closed), ' +
        'depreciation_after_disposal (a depreciation entry of the asset dated after the disposal date stands: reverse it first), depreciation_missing (an earlier open year is not depreciated yet), ' +
        'disposal_proceeds_invalid (proceeds on a scrapping). A disposed asset has no plan after the disposal year and is not depreciated by asset.post_depreciation from the disposal year on. ' +
        'Take it back with asset.undo_disposal. The preview shows the entries a disposal would post.',
      input: z.object({ id, date: isoDate, kind: z.enum(DISPOSAL_KINDS), proceeds: z.int().min(0).optional() }),
      output: z.object({
        id,
        date: isoDate,
        kind: z.enum(DISPOSAL_KINDS),
        proceeds: z.int(),
        /** The depreciation of the disposal year posted by this disposal (0: none). */
        depreciation: z.int(),
        depreciationEntryId: id.nullable(),
        /** The remaining book value expensed on disposal (0: none). */
        bookValue: z.int(),
        bookValueEntryId: id.nullable(),
      }),
      scope: 'ledger:post',
      risk: 'book',
      inverse: 'asset.undo_disposal',
      handler: async (input, context) => {
        const ledger = context.tx.get(LEDGER_STORE);
        await ledger.lockLedger();
        const rules = await assetRulesOf(context, countries, input.date);
        const proceeds = input.proceeds ?? 0;
        const plan = await planDisposal(context, rules, { id: input.id, date: input.date, kind: input.kind, proceeds });
        const organization = await organizationOf(context);
        const asset = plan.asset;
        const assetAccount = plan.depreciation > 0 || plan.bookValue > 0 ? await ensureSystemAccount(context, countries, 'fixed_assets', input.date, 'asset_account_missing') : undefined;
        let depreciationEntryId: string | null = null;
        let bookValueEntryId: string | null = null;
        if (plan.depreciation > 0 && assetAccount !== undefined) {
          const expense = await depreciationAccount(context, rules);
          const draft = await ledger.createDraft({
            entryDate: input.date,
            description: `Depreciation ${plan.year} at disposal: ${asset.designation}`,
            sourceType: 'fixed_asset',
            sourceId: asset.id,
            lines: [
              { accountId: expense.id, amount: plan.depreciation, currency: organization.baseCurrency },
              { accountId: assetAccount.id, amount: -plan.depreciation, currency: organization.baseCurrency },
            ],
          });
          depreciationEntryId = (await ledger.postEntry(draft.id)).id;
        }
        if (plan.bookValue > 0 && assetAccount !== undefined) {
          const disposed = await ensureTemplateCategory(context, countries, rules.bookValueDisposedCategoryKey, input.date, 'disposal_account_missing');
          const draft = await ledger.createDraft({
            entryDate: input.date,
            description: `Book value of the disposed asset: ${asset.designation}`,
            sourceType: 'fixed_asset',
            sourceId: asset.id,
            lines: [
              { accountId: disposed.id, amount: plan.bookValue, currency: organization.baseCurrency },
              { accountId: assetAccount.id, amount: -plan.bookValue, currency: organization.baseCurrency },
            ],
          });
          bookValueEntryId = (await ledger.postEntry(draft.id)).id;
        }
        // the category the proceeds are booked on exists from now on, so that the invoice or the bank movement can use it
        if (input.kind === 'sold') await ensureTemplateCategory(context, countries, rules.saleProceedsCategoryKey, input.date, 'disposal_account_missing');
        await context.tx
          .get(ASSET_STORE)
          .setDisposal(asset.id, { date: input.date, kind: input.kind, proceeds, bookValue: plan.bookValue, depreciationEntryId, bookValueEntryId });
        return {
          id: asset.id,
          date: input.date,
          kind: input.kind,
          proceeds,
          depreciation: plan.depreciation,
          depreciationEntryId,
          bookValue: plan.bookValue,
          bookValueEntryId,
        };
      },
      // Read-only: what a disposal would post now. Throws what it would refuse.
      preview: async (input, context) => {
        const rules = await assetRulesOf(context, countries, input.date);
        const plan = await planDisposal(context, rules, { id: input.id, date: input.date, kind: input.kind, proceeds: input.proceeds ?? 0 });
        if (plan.depreciation > 0) await depreciationAccount(context, rules);
        return {
          id: plan.asset.id,
          designation: plan.asset.designation,
          date: input.date,
          kind: input.kind,
          proceeds: input.proceeds ?? 0,
          depreciation: plan.depreciation,
          bookValue: plan.bookValue,
        };
      },
    }),
  );

  registry.register(
    defineCommand({
      name: 'asset.dispose_preview',
      description:
        'Read-only preview of what `asset.dispose` would post for an active asset on the given date, calculated by the domain disposal plan (including taken-over assets and already-posted disposal-year depreciation).',
      input: z.object({ id, date: isoDate, kind: z.enum(DISPOSAL_KINDS).optional(), proceeds: z.int().min(0).optional() }),
      output: z.object({
        id,
        year: z.int(),
        depreciation: z.int(),
        depreciationPosted: z.boolean(),
        bookValue: z.int(),
      }),
      scope: 'ledger:read',
      risk: 'read',
      handler: async (input, context) => {
        const rules = await assetRulesOf(context, countries, input.date);
        const plan = await planDisposal(context, rules, {
          id: input.id,
          date: input.date,
          kind: input.kind ?? 'sold',
          proceeds: input.proceeds ?? 0,
        });
        return {
          id: plan.asset.id,
          year: plan.year,
          depreciation: plan.depreciation,
          depreciationPosted: plan.depreciationPosted,
          bookValue: plan.bookValue,
        };
      },
    }),
  );

  registry.register(
    defineCommand({
      name: 'asset.undo_disposal',
      description:
        'Take back the disposal of an asset while the year of the disposal is open (period_closed otherwise): reverses the entries the disposal posted ' +
        '(the depreciation of the disposal year and the book value) and clears the disposal on the asset, which is then active again. ' +
        'Refused with asset_not_found, or asset_not_disposed when the asset has no disposal. Income booked on the sale proceeds category is not touched.',
      input: z.object({ id }),
      output: z.object({ id, reversedEntryIds: z.array(id) }),
      scope: 'ledger:post',
      risk: 'book',
      inverse: 'asset.dispose',
      handler: async ({ id: assetId }, context) => {
        const ledger = context.tx.get(LEDGER_STORE);
        await ledger.lockLedger();
        const repository = context.tx.get(ASSET_STORE);
        const asset = await repository.get(assetId);
        if (asset === undefined) throw new LedgerError('asset_not_found', `No asset ${assetId}.`);
        const disposal = asset.disposal;
        if (disposal === null) throw new LedgerError('asset_not_disposed', `The asset "${asset.designation}" has not been disposed of.`);
        await checkYearOpen(context, yearOfDate(disposal.date));
        // the disposal is cleared first: the database lets the entries of a disposal be reversed only once it is gone
        await repository.clearDisposal(asset.id);
        const reversed: string[] = [];
        for (const entryId of [disposal.bookValueEntryId, disposal.depreciationEntryId]) {
          if (entryId === null) continue;
          reversed.push((await ledger.reverseEntry(entryId, { description: `Disposal taken back: ${asset.designation}` })).id);
        }
        return { id: asset.id, reversedEntryIds: reversed };
      },
      preview: async ({ id: assetId }, context) => {
        const asset = await context.tx.get(ASSET_STORE).get(assetId);
        if (asset === undefined) throw new LedgerError('asset_not_found', `No asset ${assetId}.`);
        if (asset.disposal === null) throw new LedgerError('asset_not_disposed', `The asset "${asset.designation}" has not been disposed of.`);
        await checkYearOpen(context, yearOfDate(asset.disposal.date));
        return {
          id: asset.id,
          designation: asset.designation,
          disposal: asset.disposal,
          wouldReverse: [asset.disposal.bookValueEntryId, asset.disposal.depreciationEntryId].filter((entry): entry is string => entry !== null),
        };
      },
    }),
  );

  const takeOverInput = z.object({
    designation: z.string().min(1).max(200),
    assetClass: z.string().min(1).max(100),
    /** The supplier as a contact of the organization (name and address come from it). */
    supplierContactId: id.optional(),
    /** The supplier as text where there is no contact (the receipt of an import knows a name only); ignored where `supplierContactId` gives the name. */
    supplierName: z.string().min(1).max(300).optional(),
    supplierAddress: z.string().min(1).max(300).optional(),
    acquisitionDate: isoDate,
    inServiceDate: isoDate,
    /** The original cost, minor units of the base currency. */
    cost: z.int().min(1),
    usefulLifeYears: z.int().min(1).max(100),
    /** The remaining value on the carry-over date as filed in the old system; 0: fully depreciated and still used. */
    remainingValue: z.int().min(0),
    /** An imported receipt the asset came from. */
    receiptId: id.optional(),
    /** The remaining life in years, multiples of 0.5; absent: the years MARIE's own plan of the original cost still has from the carry-over year on. */
    remainingLifeYears: z
      .number()
      .min(0.5)
      .max(200)
      .refine((years) => Number.isInteger(years * 2), 'Whole or half years.')
      .optional(),
    /** The key of the proposal this asset is made from (asset.take_over_candidates). */
    candidateKey: z.string().min(1).max(300).optional(),
  });
  const planRow = z.object({ year: z.int(), amount: z.int(), remainingValue: z.int() });

  registry.register(
    defineCommand({
      name: 'asset.take_over',
      description:
        'Take over an asset of the old system into the register (ADR-0027 section 4, ADR-0028 slice 4) with its remaining value on the carry-over date, as filed. ' +
        'Posts one opening entry dated on the carry-over date (source type opening, source id the asset): debit `fixed_assets`, credit `opening_balance`, no tax code: it is no expense and changes no profit. ' +
        'A remaining value of 0 posts nothing: the asset is listed as active (fully depreciated, still used). ' +
        'Nothing is depreciated before the year of the carry-over; from it on the remaining value is spread straight-line over the remaining life, by the half-year rule of the country, in cents, the last year takes the rest. ' +
        'The remaining life is, unless `remainingLifeYears` (multiple of 0.5) is given, the number of years (full or half) that the plan of the original cost (cost, in service date, useful life) still has from the carry-over year on. ' +
        '`asset.list` and `asset.get` show the remaining value as filed beside the one MARIE\'s own plan of the cost gives at that date. Posting depreciation, disposal, closing a year and the overview treat it like any asset. ' +
        'Refused: carry_over_date_missing, take_over_date_invalid (acquisition or in-service date not before the carry-over date), remaining_value_invalid (above the cost or negative), ' +
        'unknown_asset_class, asset_life_too_short (below the minimum of the class), remaining_life_missing (value above 0, nothing left of the own plan and no remainingLifeYears), ' +
        'period_closed (the year of the carry-over date), candidate_not_found / candidate_taken_over / candidate_dismissed (candidateKey), not_found (supplier contact). ' +
        'Undo with asset.remove_taken_over. The preview shows the plan and the entry.',
      input: takeOverInput,
      output: z.object({
        id,
        carryOverDate: isoDate,
        remainingValue: z.int(),
        /** What MARIE's own plan of the original cost gives for that date. */
        computedValue: z.int(),
        remainingLifeYears: z.number(),
        entryId: id.nullable(),
        sequenceNo: z.int().nullable(),
        plan: z.array(planRow),
      }),
      scope: 'ledger:post',
      risk: 'book',
      inverse: 'asset.remove_taken_over',
      handler: async (input, context) => {
        const ledger = context.tx.get(LEDGER_STORE);
        await ledger.lockLedger();
        const carryOverDate = (await carryOverDateOf(context)) ?? context.now.toISOString().slice(0, 10);
        const rules = await assetRulesOf(context, countries, carryOverDate);
        const planned = await planTakeOver(context, rules, input);
        const assetId = crypto.randomUUID();
        let entryId: string | null = null;
        let sequenceNo: number | null = null;
        if (input.remainingValue > 0) {
          const organization = await organizationOf(context);
          const assetAccount = await ensureSystemAccount(context, countries, 'fixed_assets', planned.carryOverDate, 'asset_account_missing');
          const counter = await ensureSystemAccount(context, countries, 'opening_balance', planned.carryOverDate, 'opening_account_missing');
          const draft = await ledger.createDraft({
            entryDate: planned.carryOverDate,
            description: `Opening balance: asset ${input.designation}`,
            sourceType: 'opening',
            sourceId: assetId,
            lines: [
              { accountId: assetAccount.id, amount: input.remainingValue, currency: organization.baseCurrency },
              { accountId: counter.id, amount: -input.remainingValue, currency: organization.baseCurrency },
            ],
          });
          const posted = await ledger.postEntry(draft.id);
          entryId = posted.id;
          sequenceNo = posted.sequenceNo ?? null;
        }
        await context.tx.get(ASSET_STORE).createTakenOver({
          id: assetId,
          designation: input.designation,
          assetClass: input.assetClass,
          supplierName: planned.supplier.name,
          supplierAddress: planned.supplier.address,
          acquisitionDate: input.acquisitionDate,
          inServiceDate: input.inServiceDate,
          cost: input.cost,
          usefulLifeYears: input.usefulLifeYears,
          receiptId: planned.receiptId,
          carriedOverOn: planned.carryOverDate,
          carriedOverValue: input.remainingValue,
          remainingLifeHalfYears: planned.remainingLifeHalfYears,
          importCandidateKey: input.candidateKey ?? null,
          journalEntryId: entryId,
        });
        return {
          id: assetId,
          carryOverDate: planned.carryOverDate,
          remainingValue: input.remainingValue,
          computedValue: planned.computedValue,
          remainingLifeYears: planned.planHalfYears / 2,
          entryId,
          sequenceNo,
          plan: [...planned.plan],
        };
      },
      // Read-only: the plan and the entry a taking over would make. Throws what it would refuse.
      preview: async (input, context) => {
        const carryOverDate = (await carryOverDateOf(context)) ?? context.now.toISOString().slice(0, 10);
        const rules = await assetRulesOf(context, countries, carryOverDate);
        const planned = await planTakeOver(context, rules, input);
        return {
          designation: input.designation,
          carryOverDate: planned.carryOverDate,
          remainingValue: input.remainingValue,
          computedValue: planned.computedValue,
          remainingLifeYears: planned.planHalfYears / 2,
          entry: input.remainingValue > 0 ? { date: planned.carryOverDate, debit: 'fixed_assets', credit: 'opening_balance', amount: input.remainingValue } : null,
          plan: [...planned.plan],
        };
      },
    }),
  );

  registry.register(
    defineCommand({
      name: 'asset.remove_taken_over',
      description:
        'Take back the taking over of an asset (asset.take_over) while the year of the carry-over date is open: reverses its opening entry and voids the asset (a remaining value of 0 has no entry, the asset is just voided). ' +
        'Refused with asset_not_found, asset_not_taken_over (an asset of a receipt), asset_not_active, asset_has_depreciation (a depreciation entry of it is in force: reverse it first), ' +
        'asset_disposed (it was disposed of: take that back first) and period_closed. The proposal it came from is open again.',
      input: z.object({ id }),
      output: z.object({ id, reversedEntryId: id.nullable() }),
      scope: 'ledger:post',
      risk: 'book',
      inverse: 'asset.take_over',
      handler: async ({ id: assetId }, context) => {
        const ledger = context.tx.get(LEDGER_STORE);
        await ledger.lockLedger();
        const repository = context.tx.get(ASSET_STORE);
        const asset = await checkRemovable(context, assetId);
        let reversedEntryId: string | null = null;
        if (asset.journalEntryId === null) {
          await repository.voidWithoutEntry(asset.id);
        } else {
          // the database voids the asset along with the reversal (and refuses it while a depreciation entry stands)
          reversedEntryId = (await ledger.reverseEntry(asset.journalEntryId, { description: `Taking over taken back: ${asset.designation}` })).id;
        }
        return { id: asset.id, reversedEntryId };
      },
      preview: async ({ id: assetId }, context) => {
        const asset = await checkRemovable(context, assetId);
        return { id: asset.id, designation: asset.designation, wouldReverse: asset.journalEntryId === null ? [] : [asset.journalEntryId] };
      },
    }),
  );

  const candidateOutput = z.object({
    /** Stable: the source system, the id of the voucher there and the position of the line. */
    key: z.string(),
    receiptId: id,
    position: z.int(),
    description: z.string(),
    /** Net amount of the position as the old system booked it, in the currency of the receipt. */
    net: z.int(),
    currency: z.string().nullable(),
    date: isoDate.nullable(),
    /** The receipt carries the name of the supplier only; a contact is not linked to it. */
    supplierName: z.string().nullable(),
    documentNumber: z.string().nullable(),
    status: z.enum(['open', 'taken_over', 'dismissed']),
    assetId: id.nullable(),
  });

  registry.register(
    defineCommand({
      name: 'asset.take_over_candidates',
      description:
        'The proposals for assets taken over from the old system (ADR-0027 section 4): the voucher positions the old system marked as assets (reason position_asset) of the receipts the import brought in as booked (closed years), ' +
        'with a stable key, description, net cost, date, the supplier name and the receipt. `status`: open, taken_over (an asset was made with this key, `assetId`) or dismissed. ' +
        'Add the useful life and the remaining value and call asset.take_over with the key, or dismiss it (asset.dismiss_candidate: a low-value asset that was expensed at once). ' +
        'Asset positions of open imported years are not here (they go through the register like a purchase). Refused with assets_not_supported where the country module has no asset rules.',
      input: z.object({}),
      output: z.object({ carryOverDate: isoDate.nullable(), candidates: z.array(candidateOutput) }),
      scope: 'ledger:read',
      risk: 'read',
      handler: async (_input, context) => {
        const carryOverDate = await carryOverDateOf(context);
        await assetRulesOf(context, countries, carryOverDate ?? context.now.toISOString().slice(0, 10));
        const repository = context.tx.get(ASSET_STORE);
        const [rows, taken, dismissed] = await Promise.all([repository.candidates(), takenOverKeys(context), repository.dismissedCandidates()]);
        return { carryOverDate, candidates: rows.map((row) => ({ ...row, ...candidateStatus(row.key, taken, dismissed) })) };
      },
    }),
  );

  registry.register(
    defineCommand({
      name: 'asset.dismiss_candidate',
      description:
        'Dismiss a proposal of asset.take_over_candidates (the position was a low-value asset that was expensed at once, or is not an asset): it is shown as dismissed and not proposed again. Posts nothing. ' +
        'Refused with candidate_not_found and candidate_taken_over. Dismissing a dismissed proposal changes nothing. Take it back with asset.undo_dismiss_candidate.',
      input: z.object({ key: z.string().min(1).max(300) }),
      output: z.object({ key: z.string(), dismissed: z.boolean() }),
      scope: 'ledger:post',
      risk: 'draft',
      inverse: 'asset.undo_dismiss_candidate',
      handler: async ({ key }, context) => {
        const repository = context.tx.get(ASSET_STORE);
        if (!(await repository.candidates()).some((row) => row.key === key)) throw new LedgerError('candidate_not_found', `No proposal "${key}" among the asset positions of the import.`);
        if ((await takenOverKeys(context)).has(key)) throw new LedgerError('candidate_taken_over', `The proposal "${key}" was taken over; it cannot be dismissed.`);
        if (!(await repository.dismissedCandidates()).has(key)) await repository.dismissCandidate(key);
        return { key, dismissed: true };
      },
    }),
  );

  registry.register(
    defineCommand({
      name: 'asset.undo_dismiss_candidate',
      description: 'Take back a dismissal (asset.dismiss_candidate): the proposal is open again. Refused with candidate_not_found where there is no such proposal. Changes nothing for a proposal that is not dismissed.',
      input: z.object({ key: z.string().min(1).max(300) }),
      output: z.object({ key: z.string(), dismissed: z.boolean() }),
      scope: 'ledger:post',
      risk: 'draft',
      inverse: 'asset.dismiss_candidate',
      handler: async ({ key }, context) => {
        const repository = context.tx.get(ASSET_STORE);
        if (!(await repository.candidates()).some((row) => row.key === key)) throw new LedgerError('candidate_not_found', `No proposal "${key}" among the asset positions of the import.`);
        await repository.undismissCandidate(key);
        return { key, dismissed: false };
      },
    }),
  );

  registry.register(
    defineCommand({
      name: 'asset.classes',
      description:
        'The asset classes of the country module with the useful life it proposes and the minimum it enforces, the low-value limit (a purchase above it must be capitalised; ' +
        'up to it the person chooses; it is compared net where the input tax of the line is deductible, gross otherwise) and the half-year rule. ' +
        'The proposed lives are suggestions without a source unless a class names one. Refused with assets_not_supported where the country module has no asset rules.',
      input: z.object({ on: isoDate.optional() }),
      output: z.object({
        lowValueLimit: z.int(),
        lowValueCitation: z.string(),
        lowValueCategoryKey: z.string(),
        halfYear: z.object({ fullYearUpToMonth: z.int(), fullYearUpToDay: z.int(), citation: z.string() }),
        classes: z.array(z.object({ key: z.string(), labels: localizedText, proposedLifeYears: z.int(), minLifeYears: z.int().nullable(), citation: z.string().nullable() })),
      }),
      scope: 'ledger:read',
      risk: 'read',
      handler: async (input, context) => {
        const rules = await assetRulesOf(context, countries, input.on ?? context.now.toISOString().slice(0, 10));
        return {
          lowValueLimit: rules.lowValueLimit,
          lowValueCitation: rules.lowValueSource.citation,
          lowValueCategoryKey: rules.lowValueCategoryKey,
          halfYear: { fullYearUpToMonth: rules.halfYear.fullYearUpToMonth, fullYearUpToDay: rules.halfYear.fullYearUpToDay, citation: rules.halfYear.source.citation },
          classes: rules.classes.map((assetClass) => ({
            key: assetClass.key,
            labels: { ...assetClass.labels },
            proposedLifeYears: assetClass.proposedLifeYears,
            minLifeYears: assetClass.minLifeYears ?? null,
            citation: assetClass.source?.citation ?? null,
          })),
        };
      },
    }),
  );

  registry.register(
    defineCommand({
      name: 'asset.list',
      description:
        'The asset register for a calendar year: per asset the acquisition date, the cost, name and address of the supplier, the useful life, the depreciation of that year ' +
        'and the remaining value at the end of it, both from the straight-line plan, and what stands on the books for that year (`posted`: the entry and its amount, null until asset.post_depreciation ran), plus designation, class, date put into service and state. ' +
        'An asset appears from the year of its acquisition or of putting into service, whichever is first (a taken-over asset from the year of the carry-over; its `carriedOver` shows the remaining value as filed beside the one MARIE\'s own plan gives);  a disposed asset (asset.dispose) is listed up to and including the year of its disposal (with the disposal: date, kind, proceeds, book value) and not in later years. Assets whose booking is still a draft (includeDrafts) and void ones ' +
        '(includeVoid: a discarded draft, a reversed booking) are left out unless asked for. Refused with assets_not_supported where the country module has no asset rules.',
      input: z.object({ year: calendarYear, includeDrafts: z.boolean().default(false), includeVoid: z.boolean().default(false) }),
      output: z.object({
        year: z.int(),
        assets: z.array(registerItem),
        totals: z.object({ cost: z.int(), depreciation: z.int(), posted: z.int(), remainingValue: z.int() }),
      }),
      scope: 'ledger:read',
      risk: 'read',
      handler: async (input, context) => registerOf(context, await assetRulesForDisplay(context, countries, `${input.year}-12-31`), input),
    }),
  );

  registry.register(
    defineCommand({
      name: 'asset.register_export',
      description:
        'The asset register of a calendar year as a file (ADR-0028 section 5): `pdf` (A4 landscape, title, organization and date of creation, the table, totals, the note that planned depreciation is not posted yet) or `csv` ' +
        '(UTF-8 with a byte order mark, semicolon, decimal comma in German and dot in English, ISO dates, amounts in the base currency with two decimals). ' +
        'The rows and totals are those of asset.list for the year with booked assets only (a draft or void asset is not part of the register). Columns: designation, class, supplier name and address, acquisition and in-service date, cost, useful life, ' +
        'taken over (date and remaining value), value at the start of the year, depreciation of the year (posted or planned), disposal (date, kind, book value), remaining value at the end of the year. ' +
        'Returns the bytes (base64); nothing is stored, every call draws again. ' +
        'Refused with assets_not_supported where the country module has no asset rules, and with pdf_not_available where this server cannot draw PDF.',
      input: z.object({ year: calendarYear, format: z.enum(['pdf', 'csv']), locale: z.enum(['de', 'en']).default('de') }),
      output: z.object({
        fileName: z.string(),
        mimeType: z.enum(['application/pdf', 'text/csv']),
        sha256: z.string(),
        size: z.int(),
        contentBase64: z.string(),
      }),
      scope: 'ledger:read',
      risk: 'read',
      handler: async (input, context) => {
        const rules = await assetRulesForDisplay(context, countries, `${input.year}-12-31`);
        if (input.format === 'pdf' && options.registerPdf === undefined) throw new LedgerError('pdf_not_available', 'This server cannot draw the register as a PDF.');
        const data = await registerOf(context, rules, { year: input.year, includeDrafts: false, includeVoid: false });
        const organization = await organizationOf(context);
        const locales = countries.get(organization.country).meta.locales;
        const language = locales.find((locale) => locale === input.locale || locale.startsWith(`${input.locale}-`)) ?? locales[0] ?? input.locale;
        const className = (key: string): string => {
          const found = rules.classes.find((candidate) => candidate.key === key);
          return found?.labels[language] ?? found?.labels['en'] ?? key;
        };
        let bytes: Uint8Array;
        if (input.format === 'csv') {
          bytes = new TextEncoder().encode(registerCsv(data, { locale: input.locale, className }));
        } else {
          const document = registerPdfDocument(data, { locale: input.locale, className, organizationName: organization.name ?? '', createdAt: context.now });
          try {
            bytes = await (options.registerPdf as RegisterPdfRenderer).render(document);
          } catch (error) {
            throw new LedgerError('render_failed', `The register could not be drawn (${error instanceof Error ? error.message : String(error)}).`);
          }
        }
        return {
          fileName: registerFileName(input.year, input.format, input.locale),
          mimeType: input.format === 'pdf' ? ('application/pdf' as const) : ('text/csv' as const),
          sha256: createHash('sha256').update(bytes).digest('hex'),
          size: bytes.length,
          contentBase64: Buffer.from(bytes).toString('base64'),
        };
      },
    }),
  );

  registry.register(
    defineCommand({
      name: 'asset.get',
      description: 'One asset, with its disposal if there is one, and its whole straight-line plan (ending with the disposal year for a disposed asset): for every year the planned amount, the remaining value at the end of it and the depreciation entry that stands on the books for it (`posted`, null until asset.post_depreciation ran).',
      input: z.object({ id }),
      output: assetOutput.extend({ plan: z.array(yearOutput) }),
      scope: 'ledger:read',
      risk: 'read',
      handler: async ({ id: assetId }, context) => {
        const rules = await assetRulesForDisplay(context, countries, context.now.toISOString().slice(0, 10));
        const asset = await context.tx.get(ASSET_STORE).get(assetId);
        if (asset === undefined) throw new LedgerError('asset_not_found', `No asset ${assetId}.`);
        const inForce = await context.tx.get(ASSET_STORE).depreciationInForce();
        return { ...toAssetOutput(asset, rules), plan: assetPlan(asset, rules).map((row) => ({ ...row, posted: postedIn(inForce, asset.id, row.year) })) };
      },
    }),
  );
}
