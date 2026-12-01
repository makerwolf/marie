/**
 * The asset register (ADR-0028), slice 1: the record of a capitalised purchase, the pure depreciation plan, the register as a
 * query. No depreciation is posted yet (slice 2), nothing is disposed of (slice 3), nothing is taken over (slice 4); the record
 * has the columns for them.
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
 * `receipt.update`); this module has no command that writes.
 */
import { defineCommand, storeKey, type CommandRegistry, type CountryRegistry, type HandlerContext } from '@marie/core';
import type { AssetClassRule, AssetRules, HalfYearRule } from '@marie/country-api';
import { z } from 'zod';
import { LedgerError } from './repository.js';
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
  /** Slice 3. */
  readonly disposal: { readonly date: string; readonly kind: 'sold' | 'scrapped' | 'withdrawn'; readonly proceeds: number } | null;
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

export interface AssetRepository {
  /** The state of the new asset follows the entry: `draft` for a draft entry, `active` for a posted one. */
  create(input: NewFixedAsset): Promise<FixedAsset>;
  get(id: string): Promise<FixedAsset | undefined>;
  /** Oldest first. */
  list(filter: AssetFilter): Promise<readonly FixedAsset[]>;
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
  disposal: z.object({ date: isoDate, kind: z.enum(['sold', 'scrapped', 'withdrawn']), proceeds: z.int() }).nullable(),
  carriedOver: z.object({ on: isoDate, value: z.int() }).nullable(),
});

const registerItem = assetOutput.extend({
  /** The depreciation of the year asked for, from the plan (not posted before slice 2). */
  depreciation: z.int(),
  /** What is left of the cost at the end of that year. */
  remainingValue: z.int(),
});

const yearOutput = z.object({ year: z.int(), amount: z.int(), remainingValue: z.int() });

function toAssetOutput(asset: FixedAsset): z.input<typeof assetOutput> {
  const { createdAt: _createdAt, ...rest } = asset;
  return rest;
}

const calendarYear = z.int().min(1900).max(2200);

export function registerAssetCommands(registry: CommandRegistry, countries: CountryRegistry): void {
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
        'and the remaining value at the end of it, both from the straight-line plan (the depreciation is not posted yet), plus designation, class, date put into service and state. ' +
        'An asset appears from the year of its acquisition or of putting into service, whichever is first. Assets whose booking is still a draft (includeDrafts) and void ones ' +
        '(includeVoid: a discarded draft, a reversed booking) are left out unless asked for. Refused with assets_not_supported where the country module has no asset rules.',
      input: z.object({ year: calendarYear, includeDrafts: z.boolean().default(false), includeVoid: z.boolean().default(false) }),
      output: z.object({
        year: z.int(),
        assets: z.array(registerItem),
        totals: z.object({ cost: z.int(), depreciation: z.int(), remainingValue: z.int() }),
      }),
      scope: 'ledger:read',
      risk: 'read',
      handler: async (input, context) => {
        const rules = await assetRulesOf(context, countries);
        const states: AssetState[] = ['active', ...(input.includeDrafts ? (['draft'] as const) : []), ...(input.includeVoid ? (['void'] as const) : [])];
        const assets = await context.tx.get(ASSET_STORE).list({ states });
        const items = assets
          .filter((asset) => Math.min(Number(asset.acquisitionDate.slice(0, 4)), Number(asset.inServiceDate.slice(0, 4))) <= input.year)
          .map((asset) => {
            const plan = depreciationPlan(asset, rules);
            return { ...toAssetOutput(asset), ...planAt(plan, asset.cost, input.year) };
          });
        const counted = items.filter((item) => item.state !== 'void');
        return {
          year: input.year,
          assets: items,
          totals: {
            cost: counted.reduce((sum, item) => sum + item.cost, 0),
            depreciation: counted.reduce((sum, item) => sum + item.depreciation, 0),
            remainingValue: counted.reduce((sum, item) => sum + item.remainingValue, 0),
          },
        };
      },
    }),
  );

  registry.register(
    defineCommand({
      name: 'asset.get',
      description: 'One asset with its whole straight-line plan: for every year the amount and the remaining value at the end of it (planned, not posted before slice 2 of ADR-0028).',
      input: z.object({ id }),
      output: assetOutput.extend({ plan: z.array(yearOutput) }),
      scope: 'ledger:read',
      risk: 'read',
      handler: async ({ id: assetId }, context) => {
        const rules = await assetRulesOf(context, countries);
        const asset = await context.tx.get(ASSET_STORE).get(assetId);
        if (asset === undefined) throw new LedgerError('asset_not_found', `No asset ${assetId}.`);
        return { ...toAssetOutput(asset), plan: [...depreciationPlan(asset, rules)] };
      },
    }),
  );
}
