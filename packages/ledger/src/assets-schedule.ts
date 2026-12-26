import type { CountryRegistry, HandlerContext } from '@marie/core';
import { OutsideKnowledgeError, type AssetClassRule, type AssetRules, type HalfYearRule } from '@marie/country-api';
import type { AssetChoice } from './assets-repository.js';
import { LedgerError } from './repository.js';
import { organizationOf } from './tax-profile.js';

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

/**
 * Divides non-negative integer `numerator` by positive integer `denominator`,
 * rounded to the nearest integer with halves rounded up
 * (`floor((2 * numerator + denominator) / (2 * denominator))`).
 * Computed in `BigInt` so large safe-integer amounts never lose precision in
 * intermediate multiplications or float64 division.
 */
function roundDiv(numerator: bigint, denominator: bigint): number {
  if (denominator <= 0n) throw new RangeError('Denominator must be positive.');
  if (numerator < 0n) throw new RangeError('Numerator must be non-negative.');
  const quotient = (2n * numerator + denominator) / (2n * denominator);
  const result = Number(quotient);
  if (!Number.isSafeInteger(result)) throw new RangeError(`Quotient ${quotient} does not fit a safe integer.`);
  return result;
}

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
  const yearly = roundDiv(BigInt(asset.cost), BigInt(life));
  const half = roundDiv(BigInt(asset.cost), 2n * BigInt(life));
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

export type HalfYearData = { readonly halfYear: Pick<HalfYearRule, 'fullYearUpToMonth' | 'fullYearUpToDay'> };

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
    const amount = index === years.length - 1 ? remaining : Math.min(roundDiv(BigInt(value) * BigInt(year.halfYears), BigInt(total)), remaining);
    remaining -= amount;
    plan.push({ year: year.year, amount, remainingValue: remaining });
  }
  return plan;
}

/** The full and the half yearly amount of a taken-over asset (for the disposal year); 0 where it has no remaining life. */
export function takenOverYearlyAmounts(asset: TakenOverPlanInput, rules: HalfYearData): { readonly full: number; readonly half: number } {
  const total = remainingLifeYears(asset, rules).reduce((sum, year) => sum + year.halfYears, 0);
  return total === 0
    ? { full: 0, half: 0 }
    : { full: roundDiv(2n * BigInt(asset.carriedOver.value), BigInt(total)), half: roundDiv(BigInt(asset.carriedOver.value), BigInt(total)) };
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
  const amount =
    amounts !== undefined
      ? full
        ? amounts.full
        : amounts.half
      : full
        ? roundDiv(BigInt(asset.cost), BigInt(asset.usefulLifeYears))
        : roundDiv(BigInt(asset.cost), 2n * BigInt(asset.usefulLifeYears));
  return Math.min(amount, remaining);
}

/**
 * The plan of an asset as the register shows it: the straight-line plan; for a disposed asset it ends with the year of the disposal,
 * whose amount is the depreciation of that year (`disposalYearDepreciation`, from what the plan leaves before it; none for an asset that
 * was returned, see `planDisposal`) and which leaves nothing.
 */
export function assetPlan(
  asset: PlanInput & { readonly disposal?: { readonly date: string; readonly kind?: string | undefined } | null | undefined; readonly carriedOver?: CarriedOverInput | null | undefined },
  rules: { readonly halfYear: Pick<HalfYearRule, 'fullYearUpToMonth' | 'fullYearUpToDay'> },
): readonly DepreciationYear[] {
  const plan = planOf(asset, rules);
  if (asset.disposal === null || asset.disposal === undefined) return plan;
  const year = Number(asset.disposal.date.slice(0, 4));
  const before = plan.filter((row) => row.year < year);
  const remaining = before.at(-1)?.remainingValue ?? startingValue(asset);
  const amounts = asset.carriedOver === null || asset.carriedOver === undefined ? undefined : takenOverYearlyAmounts({ ...asset, carriedOver: asset.carriedOver }, rules);
  if (asset.disposal.kind === 'returned') return [...before, { year, amount: 0, remainingValue: 0 }];
  return [...before, { year, amount: disposalYearDepreciation(asset, asset.disposal.date, remaining, rules, amounts), remainingValue: 0 }];
}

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
export async function assetRulesForDisplay(context: HandlerContext, countries: CountryRegistry, on: string): Promise<AssetRules> {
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
