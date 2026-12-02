/**
 * The asset register (ADR-0028), slices 1 and 2: the record of a capitalised purchase, the pure depreciation plan, the register as a
 * query, and `asset.post_depreciation` (one entry per asset and year). Nothing is disposed of (slice 3), nothing is taken over (slice 4); the record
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
 * `receipt.update`); `asset.post_depreciation` is `ledger:post`, risk `book`.
 */
import { defineCommand, storeKey, type CommandRegistry, type CountryRegistry, type HandlerContext } from '@marie/core';
import type { AssetClassRule, AssetRules, HalfYearRule } from '@marie/country-api';
import { z } from 'zod';
import { LEDGER_STORE, LedgerError, type Account } from './repository.js';
import { ensureSystemAccount } from './system-account.js';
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
        'An asset appears from the year of its acquisition or of putting into service, whichever is first. Assets whose booking is still a draft (includeDrafts) and void ones ' +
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
          .map((asset) => {
            const plan = depreciationPlan(asset, rules);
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
      description: 'One asset with its whole straight-line plan: for every year the planned amount, the remaining value at the end of it and the depreciation entry that stands on the books for it (`posted`, null until asset.post_depreciation ran).',
      input: z.object({ id }),
      output: assetOutput.extend({ plan: z.array(yearOutput) }),
      scope: 'ledger:read',
      risk: 'read',
      handler: async ({ id: assetId }, context) => {
        const rules = await assetRulesOf(context, countries);
        const asset = await context.tx.get(ASSET_STORE).get(assetId);
        if (asset === undefined) throw new LedgerError('asset_not_found', `No asset ${assetId}.`);
        const inForce = await context.tx.get(ASSET_STORE).depreciationInForce();
        return { ...toAssetOutput(asset), plan: depreciationPlan(asset, rules).map((row) => ({ ...row, posted: postedIn(inForce, asset.id, row.year) })) };
      },
    }),
  );
}
