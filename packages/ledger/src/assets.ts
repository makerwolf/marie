/**
 * The asset register (ADR-0028), slices 1 to 3: the record of a capitalised purchase, the pure depreciation plan, the register as a
 * query, `asset.post_depreciation` (one entry per asset and year) and the disposal (`asset.dispose`, `asset.undo_disposal`). Nothing is
 * taken over (slice 4); the record has the columns for it.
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
import { defineCommand, storeKey, type CommandRegistry, type CountryRegistry, type HandlerContext } from '@marie/core';
import type { AssetClassRule, AssetRules, HalfYearRule } from '@marie/country-api';
import { z } from 'zod';
import { LEDGER_STORE, LedgerError, type Account } from './repository.js';
import { ensureSystemAccount, ensureTemplateCategory } from './system-account.js';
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
  /** Slice 4: the carry-over date and the remaining value taken over on it. */
  readonly carriedOver: { readonly on: string; readonly value: number } | null;
  readonly createdAt: string;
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

/** The depreciation of one year and the remaining value at the end of it, from a plan; an asset not yet in use has its whole cost left. */
export function planAt(plan: readonly DepreciationYear[], cost: number, year: number): { readonly depreciation: number; readonly remainingValue: number } {
  const row = plan.find((candidate) => candidate.year === year);
  if (row !== undefined) return { depreciation: row.amount, remainingValue: row.remainingValue };
  const last = plan.at(-1);
  if (last !== undefined && year > last.year) return { depreciation: 0, remainingValue: last.remainingValue };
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
  const amount = full ? roundDiv(asset.cost, asset.usefulLifeYears) : roundDiv(asset.cost, 2 * asset.usefulLifeYears);
  return Math.min(amount, remaining);
}

/**
 * The plan of an asset as the register shows it: the straight-line plan; for a disposed asset it ends with the year of the disposal,
 * whose amount is the depreciation of that year (`disposalYearDepreciation`, from what the plan leaves before it) and which leaves nothing.
 */
export function assetPlan(
  asset: PlanInput & { readonly disposal?: { readonly date: string } | null | undefined },
  rules: { readonly halfYear: Pick<HalfYearRule, 'fullYearUpToMonth' | 'fullYearUpToDay'> },
): readonly DepreciationYear[] {
  const plan = depreciationPlan(asset, rules);
  if (asset.disposal === null || asset.disposal === undefined) return plan;
  const year = Number(asset.disposal.date.slice(0, 4));
  const before = plan.filter((row) => row.year < year);
  const remaining = before.at(-1)?.remainingValue ?? asset.cost;
  return [...before, { year, amount: disposalYearDepreciation(asset, asset.disposal.date, remaining, rules), remainingValue: 0 }];
}

// ---------------------------------------------------------------------------------------------------------------------
// Rules of the country, and the check of an asset choice

/** The asset rules of the organization's country; `assets_not_supported` where the module has none. */
export async function assetRulesOf(context: HandlerContext, countries: CountryRegistry): Promise<AssetRules> {
  const organization = await organizationOf(context);
  const rules = countries.get(organization.country).assets;
  if (rules === undefined) {
    throw new LedgerError('assets_not_supported', `The country module of ${organization.country} has no asset rules: purchases cannot be capitalised.`);
  }
  return rules;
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
    const amount = depreciationPlan(asset, rules).find((row) => row.year === year)?.amount ?? 0;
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
  const rules = countries.get(organization.country).assets;
  if (rules === undefined) return { amount: 0, assets: 0, notYetInProfit: 0 };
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
  const year = yearOfDate(input.date);
  await checkYearOpen(context, year);
  const own = (await repository.depreciationInForce()).filter((entry) => entry.assetId === asset.id);
  const after = own.find((entry) => entry.entryDate > input.date);
  if (after !== undefined) {
    throw new LedgerError('depreciation_after_disposal', `The depreciation entry of ${after.entryDate} comes after the disposal date ${input.date}; reverse it first.`);
  }
  // an earlier open year whose depreciation is not posted would be counted twice (in the book value and when it is posted later)
  const closedYears = new Set((await context.tx.get(LEDGER_STORE).listFiscalYears()).filter((entry) => entry.status === 'closed').map((entry) => entry.year));
  const missing = depreciationPlan(asset, rules).filter((row) => row.year < year && row.amount > 0 && !closedYears.has(row.year) && postedIn(own, asset.id, row.year) === null);
  if (missing.length > 0) {
    throw new LedgerError('depreciation_missing', `The depreciation of ${missing.map((row) => row.year).join(', ')} is not posted for the asset "${asset.designation}"; post it first (asset.post_depreciation).`);
  }
  const bookBefore = asset.cost - own.reduce((sum, entry) => sum + entry.amount, 0);
  const depreciation = postedIn(own, asset.id, year) !== null ? 0 : disposalYearDepreciation(asset, input.date, Math.max(0, bookBefore), rules);
  return { asset, year, depreciation, bookValue: Math.max(0, bookBefore - depreciation) };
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
  carriedOver: z.object({ on: isoDate, value: z.int() }).nullable(),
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

function toAssetOutput(asset: FixedAsset): z.input<typeof assetOutput> {
  const { createdAt: _createdAt, ...rest } = asset;
  return rest;
}

const calendarYear = z.int().min(1900).max(2200);

export function registerAssetCommands(registry: CommandRegistry, countries: CountryRegistry): void {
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
        const rules = await assetRulesOf(context, countries);
        await checkYearPostable(context, year);
        const due = await depreciationDue(context, rules, year);
        const entryDate = `${year}-12-31`;
        const entries: z.output<typeof postedEntry>[] = [];
        const open = due.filter((item) => item.posted === null);
        const ledger = context.tx.get(LEDGER_STORE);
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
        const rules = await assetRulesOf(context, countries);
        await checkYearPostable(context, year);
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
        /** The book value expensed on line 9210 (0: none). */
        bookValue: z.int(),
        bookValueEntryId: id.nullable(),
      }),
      scope: 'ledger:post',
      risk: 'book',
      inverse: 'asset.undo_disposal',
      handler: async (input, context) => {
        const rules = await assetRulesOf(context, countries);
        const proceeds = input.proceeds ?? 0;
        const plan = await planDisposal(context, rules, { id: input.id, date: input.date, kind: input.kind, proceeds });
        const ledger = context.tx.get(LEDGER_STORE);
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
        const rules = await assetRulesOf(context, countries);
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
        const repository = context.tx.get(ASSET_STORE);
        const asset = await repository.get(assetId);
        if (asset === undefined) throw new LedgerError('asset_not_found', `No asset ${assetId}.`);
        const disposal = asset.disposal;
        if (disposal === null) throw new LedgerError('asset_not_disposed', `The asset "${asset.designation}" has not been disposed of.`);
        await checkYearOpen(context, yearOfDate(disposal.date));
        // the disposal is cleared first: the database lets the entries of a disposal be reversed only once it is gone
        await repository.clearDisposal(asset.id);
        const ledger = context.tx.get(LEDGER_STORE);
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

  registry.register(
    defineCommand({
      name: 'asset.classes',
      description:
        'The asset classes of the country module with the useful life it proposes and the minimum it enforces, the low-value limit (a purchase above it must be capitalised; ' +
        'up to it the person chooses; it is compared net where the input tax of the line is deductible, gross otherwise) and the half-year rule. ' +
        'The proposed lives are suggestions without a source unless a class names one. Refused with assets_not_supported where the country module has no asset rules.',
      input: z.object({}),
      output: z.object({
        lowValueLimit: z.int(),
        lowValueCitation: z.string(),
        lowValueCategoryKey: z.string(),
        halfYear: z.object({ fullYearUpToMonth: z.int(), fullYearUpToDay: z.int(), citation: z.string() }),
        classes: z.array(z.object({ key: z.string(), labels: localizedText, proposedLifeYears: z.int(), minLifeYears: z.int().nullable(), citation: z.string().nullable() })),
      }),
      scope: 'ledger:read',
      risk: 'read',
      handler: async (_input, context) => {
        const rules = await assetRulesOf(context, countries);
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
        'An asset appears from the year of its acquisition or of putting into service, whichever is first; a disposed asset (asset.dispose) is listed up to and including the year of its disposal (with the disposal: date, kind, proceeds, book value) and not in later years. Assets whose booking is still a draft (includeDrafts) and void ones ' +
        '(includeVoid: a discarded draft, a reversed booking) are left out unless asked for. Refused with assets_not_supported where the country module has no asset rules.',
      input: z.object({ year: calendarYear, includeDrafts: z.boolean().default(false), includeVoid: z.boolean().default(false) }),
      output: z.object({
        year: z.int(),
        assets: z.array(registerItem),
        totals: z.object({ cost: z.int(), depreciation: z.int(), posted: z.int(), remainingValue: z.int() }),
      }),
      scope: 'ledger:read',
      risk: 'read',
      handler: async (input, context) => {
        const rules = await assetRulesOf(context, countries);
        const states: AssetState[] = ['active', ...(input.includeDrafts ? (['draft'] as const) : []), ...(input.includeVoid ? (['void'] as const) : [])];
        const assets = await context.tx.get(ASSET_STORE).list({ states });
        const inForce = await context.tx.get(ASSET_STORE).depreciationInForce();
        const items = assets
          .filter((asset) => Math.min(Number(asset.acquisitionDate.slice(0, 4)), Number(asset.inServiceDate.slice(0, 4))) <= input.year)
          // a disposed asset is in the register of its disposal year and not in later ones
          .filter((asset) => asset.disposal === null || yearOfDate(asset.disposal.date) >= input.year)
          .map((asset) => {
            const plan = assetPlan(asset, rules);
            return { ...toAssetOutput(asset), ...planAt(plan, asset.cost, input.year), posted: postedIn(inForce, asset.id, input.year) };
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
        const rules = await assetRulesOf(context, countries);
        const asset = await context.tx.get(ASSET_STORE).get(assetId);
        if (asset === undefined) throw new LedgerError('asset_not_found', `No asset ${assetId}.`);
        const inForce = await context.tx.get(ASSET_STORE).depreciationInForce();
        return { ...toAssetOutput(asset), plan: assetPlan(asset, rules).map((row) => ({ ...row, posted: postedIn(inForce, asset.id, row.year) })) };
      },
    }),
  );
}
