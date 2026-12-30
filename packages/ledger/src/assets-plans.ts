import type { CountryRegistry, HandlerContext } from '@marie/core';
import type { AssetRules } from '@marie/country-api';
import { z } from 'zod';
import { type RegisterPdfRenderer } from './asset-register-export.js';
import {
  ASSET_STATES,
  ASSET_STORE,
  DEPRECIATION_METHODS,
  DISPOSAL_KINDS,
  type AssetState,
  type DepreciationInForce,
  type DisposalKind,
  type FixedAsset,
} from './assets-repository.js';
import {
  type DepreciationYear,
  assetPlan,
  assetRulesForDisplay,
  checkAssetChoice,
  computedRemainingValue,
  disposalYearDepreciation,
  planAt,
  planOf,
  remainingLifeYears,
  startingValue,
  takenOverPlan,
  takenOverYearlyAmounts,
} from './assets-schedule.js';
import { carryOverDateOf } from './opening.js';
import { LEDGER_STORE, LedgerError, type Account } from './repository.js';
import { organizationOf } from './tax-profile.js';

export interface DepreciationDue {
  readonly asset: FixedAsset;
  /** The planned amount of the year (positive). */
  readonly planned: number;
  /** The depreciation in force for the asset in that year; null while there is none. `amount` adds up if (against the rules) there are several. */
  readonly posted: { readonly entryId: string; readonly amount: number; readonly entryDate: string } | null;
}

export const yearOfDate = (date: string): number => Number(date.slice(0, 4));

/** The depreciation in force of one asset in one year, from the whole list. */
export function postedIn(inForce: readonly DepreciationInForce[], assetId: string, year: number): DepreciationDue['posted'] {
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
export async function depreciationAccount(context: HandlerContext, rules: AssetRules): Promise<Account> {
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
export async function checkYearPostable(context: HandlerContext, year: number): Promise<void> {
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
export async function checkYearOpen(context: HandlerContext, year: number): Promise<void> {
  const closed = (await context.tx.get(LEDGER_STORE).listFiscalYears()).find((entry) => entry.year === year && entry.status === 'closed');
  if (closed !== undefined) throw new LedgerError('period_closed', `Fiscal year ${year} is closed; nothing can be posted into it.`);
}

/** What a disposal would do, with every refusal of it; reads only. */
export async function planDisposal(context: HandlerContext, rules: AssetRules, input: DisposalInput): Promise<DisposalPlan> {
  if (input.kind === 'withdrawn') {
    throw new LedgerError('disposal_kind_not_supported', 'A withdrawal into private use at the going value is not supported yet (open question Q-56); record a sale, a scrapping or a return to the supplier.');
  }
  const repository = context.tx.get(ASSET_STORE);
  const asset = await repository.get(input.id);
  if (asset === undefined) throw new LedgerError('asset_not_found', `No asset ${input.id}.`);
  if (asset.state !== 'active') throw new LedgerError('asset_not_active', `The asset "${asset.designation}" is ${asset.state}; only an active asset can be disposed of.`);
  if (asset.disposal !== null) throw new LedgerError('asset_already_disposed', `The asset "${asset.designation}" was disposed of on ${asset.disposal.date}; take that back first (asset.undo_disposal).`);
  if (input.kind === 'scrapped' && input.proceeds > 0) throw new LedgerError('disposal_proceeds_invalid', 'A scrapped asset has no proceeds; record a sale.');
  // goods can go back before they were ever used; a sale or a scrapping comes after putting into service
  const returned = input.kind === 'returned';
  if (returned && input.date < asset.acquisitionDate) {
    throw new LedgerError('disposal_before_acquisition', `The asset was acquired on ${asset.acquisitionDate}; it cannot be returned on ${input.date}.`);
  }
  if (!returned && input.date < asset.inServiceDate) {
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
  // Also one dated on the day itself (a return on 31 December): the register shows none for the year of a return, the books would hold one.
  if (returned && depreciationPosted) {
    throw new LedgerError('depreciation_after_disposal', `The depreciation of ${year} is posted; a return undoes the purchase and has none in its year. Reverse it first.`);
  }
  // A return undoes the purchase: no depreciation of its year, all that is left meets the refund on the category of the book value. The profit is the
  // same either way (Q-85), only the line of the form differs.
  const depreciation = depreciationPosted || returned ? 0 : disposalYearDepreciation(asset, input.date, Math.max(0, bookBefore), rules, amounts);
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
export async function checkRemovable(context: HandlerContext, assetId: string): Promise<FixedAsset> {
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

export const candidateStatus = (key: string, taken: ReadonlyMap<string, string>, dismissed: ReadonlySet<string>): { status: CandidateStatus; assetId: string | null } =>
  taken.has(key) ? { status: 'taken_over', assetId: taken.get(key) ?? null } : dismissed.has(key) ? { status: 'dismissed', assetId: null } : { status: 'open', assetId: null };

/** The assets that stand for a proposal of the import (not void), by key. */
export async function takenOverKeys(context: HandlerContext): Promise<ReadonlyMap<string, string>> {
  const assets = await context.tx.get(ASSET_STORE).list({ states: ['draft', 'active'] });
  return new Map(assets.flatMap((asset) => (asset.importCandidateKey === null ? [] : ([[asset.importCandidateKey, asset.id]] as const))));
}

export const id = z.uuid();
export const isoDate = z.iso.date();
export const localizedText = z.record(z.string(), z.string());

export const assetOutput = z.object({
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
export const postedOutput = z.object({ entryId: id, amount: z.int() });

export const registerItem = assetOutput.extend({
  /** The depreciation of the year asked for, from the plan (planned, whether or not it is posted). */
  depreciation: z.int(),
  /** The depreciation of that year that stands on the books (asset.post_depreciation), or null. */
  posted: postedOutput.nullable(),
  /** What is left of the cost at the end of that year. */
  remainingValue: z.int(),
});

export const yearOutput = z.object({ year: z.int(), amount: z.int(), remainingValue: z.int(), posted: postedOutput.nullable() });

export function toAssetOutput(asset: FixedAsset, rules: AssetRules): z.input<typeof assetOutput> {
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

export const calendarYear = z.int().min(1900).max(2200);

export interface AssetCommandOptions {
  /** Draws the register as a PDF (ADR-0028 section 5). Without it `asset.register_export` refuses the format `pdf` with `pdf_not_available`. */
  readonly registerPdf?: RegisterPdfRenderer | undefined;
}

/** The rows and totals of `asset.list` for a year: the one place that decides what the register shows (the page and both exports). */
export async function registerOf(context: HandlerContext, rules: AssetRules, input: { year: number; includeDrafts: boolean; includeVoid: boolean; amountFrom?: number | undefined; amountTo?: number | undefined }) {
  const states: AssetState[] = ['active', ...(input.includeDrafts ? (['draft'] as const) : []), ...(input.includeVoid ? (['void'] as const) : [])];
  const assets = await context.tx.get(ASSET_STORE).list({ states });
  const inForce = await context.tx.get(ASSET_STORE).depreciationInForce();
  const items = assets
    .filter((asset) => Math.min(Number(asset.acquisitionDate.slice(0, 4)), Number(asset.inServiceDate.slice(0, 4))) <= input.year)
    // a taken-over asset belongs to the register from the year of the carry-over; before it the old system's books apply
    .filter((asset) => asset.carriedOver === null || yearOfDate(asset.carriedOver.on) <= input.year)
    // a disposed asset is in the register of its disposal year and not in later ones
    .filter((asset) => asset.disposal === null || yearOfDate(asset.disposal.date) >= input.year)
    .filter((asset) => (input.amountFrom === undefined || asset.cost >= input.amountFrom) && (input.amountTo === undefined || asset.cost <= input.amountTo))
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
