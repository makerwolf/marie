/**
 * The checklist before a year is closed (ADR-0051, slice 2): `fiscal_year.close_check` and what `fiscal_year.close` asks of it.
 * Items of weight `blocks` refuse the close; items of weight `should` refuse it until the person names them in `accepted`.
 * The ledger package knows nothing of receipts, bank or inquiries: the composition root hands in `CloseExtras` for those three.
 */
import type { CountryRegistry, HandlerContext } from '@marie/core';
import { z } from 'zod';
import { buildYearModel } from './annual-report-model.js';
import { unpostedDepreciation } from './assets-plans.js';
import { ASSET_STORE } from './assets-repository.js';
import { carryOverDateOf } from './opening.js';
import { LEDGER_STORE, TAX_PROFILE_STORE } from './repository.js';
import { organizationOf } from './tax-profile.js';

export const BLOCKING_KEYS = ['year_not_over', 'depreciation_missing', 'earlier_year_open', 'draft_entries'] as const;
export const SHOULD_KEYS = ['receipts_unbooked', 'bank_transactions_open', 'vat_periods_unfiled', 'inquiries_open', 'suspense_balance', 'accounts_without_line'] as const;
export type BlockingKey = (typeof BLOCKING_KEYS)[number];
export type ShouldKey = (typeof SHOULD_KEYS)[number];
export const CLOSE_ITEM_KEYS = [...BLOCKING_KEYS, ...SHOULD_KEYS] as const;

export const closeItemOutput = z.object({
  key: z.enum(CLOSE_ITEM_KEYS),
  weight: z.enum(['blocks', 'should']),
  count: z.int().min(0),
  open: z.boolean(),
  detail: z.string().optional(),
});
export type CloseItem = z.output<typeof closeItemOutput>;

export const closeCheckOutput = z.object({
  year: z.int(),
  status: z.enum(['open', 'closed']),
  imported: z.boolean(),
  /** No blocking item is open and the year is not closed yet; open "should" items still need `accepted` at the close. */
  canClose: z.boolean(),
  items: z.array(closeItemOutput),
});
export type CloseCheck = z.output<typeof closeCheckOutput>;

/** The items only another area can count: receipts, bank transactions and inquiries of the year. A key it leaves out counts 0. */
export type CloseExtraKey = 'receipts_unbooked' | 'bank_transactions_open' | 'inquiries_open';
export type CloseExtras = (context: HandlerContext, year: number) => Promise<Partial<Record<CloseExtraKey, { readonly count: number; readonly detail?: string }>>>;

const PAGE = 500;

async function draftEntriesIn(context: HandlerContext, year: number): Promise<number> {
  const ledger = context.tx.get(LEDGER_STORE);
  let count = 0;
  let afterId: string | undefined;
  for (;;) {
    const page = await ledger.listEntries({ status: 'draft', from: `${year}-01-01`, to: `${year}-12-31`, limit: PAGE, ...(afterId !== undefined && { afterId }) });
    count += page.length;
    const last = page.at(-1);
    if (page.length < PAGE || last === undefined) return count;
    afterId = last.id;
  }
}

const labelOf = (period: { kind: 'month' | 'quarter'; year: number; month?: number | undefined; quarter?: number | undefined }): string =>
  period.kind === 'month' ? `${period.year}-${String(period.month).padStart(2, '0')}` : `${period.year}-Q${period.quarter}`;

/** VAT periods of the year that need a return and have neither a submitted one nor a record of a filing elsewhere. */
async function unfiledVatPeriods(context: HandlerContext, countries: CountryRegistry, year: number): Promise<string[]> {
  // Loaded when needed: vat-return.ts reaches back to the import commands, so a static import would be a cycle.
  const { vatPeriodState, vatReturnPeriodsOf } = await import('./vat-return.js');
  const carryOver = await carryOverDateOf(context);
  const module = countries.get((await organizationOf(context)).country);
  const labels = new Set<string>();
  // Every profile period that overlaps the year counts for the part of the year it covers, with its own frequency (a switch to small business in mid-year keeps the earlier returns).
  for (const profile of await context.tx.get(TAX_PROFILE_STORE).list()) {
    const frequency = profile.vatFilingFrequency;
    if (frequency !== 'monthly' && frequency !== 'quarterly') continue;
    if (profile.validFrom > `${year}-12-31` || (profile.validTo !== null && profile.validTo <= `${year}-01-01`)) continue;
    for (const period of vatReturnPeriodsOf(year, frequency === 'monthly' ? 'month' : 'quarter')) {
      const state = await vatPeriodState(period, context, countries, module);
      // A period counts when it overlaps the profile, so the one a profile starts in the middle of is not skipped. A period that two profiles reach is listed once.
      if (state.to < profile.validFrom || (profile.validTo !== null && state.from >= profile.validTo)) continue;
      if (carryOver !== null && state.to < carryOver) continue;
      if ((state.state === 'figures' || state.state === 'prepared' || state.state === 'correction') && !state.coveredByOther) labels.add(labelOf(state.period));
    }
  }
  return [...labels];
}

/** Whether the suspense account holds a balance other than 0 on 31 December of the year (in any currency). */
async function suspenseBalance(context: HandlerContext, year: number): Promise<boolean> {
  const ledger = context.tx.get(LEDGER_STORE);
  const suspense = (await ledger.listAccounts({ activeOnly: false })).find((account) => account.systemRole === 'suspense');
  if (suspense === undefined) return false;
  const sums = new Map<string, number>();
  for (const movement of await ledger.accountMovements({ to: `${year}-12-31` })) {
    if (movement.accountId === suspense.id) sums.set(movement.currency, (sums.get(movement.currency) ?? 0) + movement.balance);
  }
  return [...sums.values()].some((sum) => sum !== 0);
}

/** The full checklist of a year: every item is listed, with `open: false` and count 0 when it is fine. A closed year has nothing to do. */
export async function closeCheckOf(context: HandlerContext, countries: CountryRegistry | undefined, extras: CloseExtras | undefined, year: number): Promise<CloseCheck> {
  const ledger = context.tx.get(LEDGER_STORE);
  const stored = (await ledger.listFiscalYears()).find((entry) => entry.year === year);
  const status = stored?.status ?? 'open';
  const imported = stored?.imported ?? false;
  const item = (key: CloseItem['key'], weight: CloseItem['weight'], count: number, detail?: string): CloseItem => ({ key, weight, count, open: count > 0, ...(detail !== undefined && count > 0 && { detail }) });
  if (status === 'closed') {
    return { year, status, imported, canClose: false, items: CLOSE_ITEM_KEYS.map((key) => item(key, (BLOCKING_KEYS as readonly string[]).includes(key) ? 'blocks' : 'should', 0)) };
  }

  const today = context.now.toISOString().slice(0, 10);
  const notOver = today <= `${year}-12-31` ? 1 : 0;

  let assets = 0;
  if (countries !== undefined && context.tx.tryGet?.(ASSET_STORE) !== undefined) assets = (await unpostedDepreciation(context, countries, year, `${year}-12-31`)).assets;

  const closedYears = new Set((await ledger.listFiscalYears()).filter((entry) => entry.status === 'closed').map((entry) => entry.year));
  const earlier = (await ledger.postedEntryYears()).filter((entryYear) => entryYear < year && !closedYears.has(entryYear));

  const vatLabels = countries === undefined ? [] : await unfiledVatPeriods(context, countries, year);

  let withoutLine = 0;
  if (countries !== undefined) {
    const organization = await organizationOf(context);
    const module = countries.get(organization.country);
    if (module.annualReport?.form(year) !== undefined) withoutLine = (await buildYearModel(context, module, year, organization.baseCurrency)).unassigned.size;
  }

  const other = extras === undefined ? {} : await extras(context, year);
  const items: CloseItem[] = [
    item('year_not_over', 'blocks', notOver),
    item('depreciation_missing', 'blocks', assets),
    item('earlier_year_open', 'blocks', earlier.length, earlier[0] === undefined ? undefined : String(earlier[0])),
    item('draft_entries', 'blocks', await draftEntriesIn(context, year)),
    item('receipts_unbooked', 'should', other.receipts_unbooked?.count ?? 0, other.receipts_unbooked?.detail),
    item('bank_transactions_open', 'should', other.bank_transactions_open?.count ?? 0, other.bank_transactions_open?.detail),
    item('vat_periods_unfiled', 'should', vatLabels.length, vatLabels.join(', ')),
    item('inquiries_open', 'should', other.inquiries_open?.count ?? 0, other.inquiries_open?.detail),
    item('suspense_balance', 'should', (await suspenseBalance(context, year)) ? 1 : 0),
    item('accounts_without_line', 'should', withoutLine),
  ];
  return { year, status, imported, canClose: !items.some((entry) => entry.weight === 'blocks' && entry.open), items };
}
