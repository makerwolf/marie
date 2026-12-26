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
import { defineCommand, type CommandRegistry, type CountryRegistry } from '@marie/core';
import { z } from 'zod';
import {
  ASSET_STORE,
  DISPOSAL_KINDS,
} from './assets-repository.js';
import {
  assetRulesOf,
} from './assets-schedule.js';
import {
  type AssetCommandOptions,
  assetOutput,
  calendarYear,
  checkYearOpen,
  checkYearPostable,
  depreciationAccount,
  depreciationDue,
  id,
  isoDate,
  planDisposal,
  planTakeOver,
  toAssetOutput,
  yearOfDate,
} from './assets-plans.js';
import { registerAssetImportCommands } from './assets-import.js';
import { registerAssetQueryCommands } from './assets-queries.js';
import { carryOverDateOf } from './opening.js';
import { LEDGER_STORE, LedgerError } from './repository.js';
import { ensureSystemAccount, ensureTemplateCategory } from './system-account.js';
import { organizationOf } from './tax-profile.js';

export * from './assets-repository.js';
export * from './assets-schedule.js';
export * from './assets-plans.js';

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
        'Record the disposal of an active asset on a date (ADR-0028 section 4): kind `sold`, `scrapped` or `returned` (the purchase is undone: the asset goes back to the supplier; `withdrawn`, a private withdrawal at the going value, is refused with disposal_kind_not_supported until the open question Q-56 is settled). ' +
        'Posts entries dated on the disposal date (source type fixed_asset, source id the asset): (1) the depreciation of the disposal year, when none is in force for that year: ' +
        'the full yearly amount when the asset was used for more than six months of the year (disposal from 1 July on for an asset in service since an earlier year; for an asset put into service in the same year the months from the ' +
        'in-service date count), otherwise half, capped at what is left [uncertain, open question Q-62 a: the law names the half-year rule for putting into service only]; none for a returned asset; ' +
        '(2) the book value that is left, debit on the expense category of the country module for disposed assets, credit `fixed_assets` (no entry when nothing is left). ' +
        '`proceeds` (sold: the price; returned: the net amount paid back) is recorded for the register and posts nothing. The refund of a returned asset is booked as a NEGATIVE expense on that same category for disposed assets ' +
        '(AT:ea.asset_book_value_disposed in Austria) with the tax code of the purchase, so that the input tax goes back too: a credit note of the supplier with that category (receipt.update, bank_transaction.match), or bank_transaction.book with negative lines where there is none. ' +
        'Book value and refund then cancel out; what was depreciated in earlier years becomes profit in the year of the return [uncertain, open question Q-85]. The income of a sale of the sale is booked by an issued invoice or a bank movement on the sale proceeds category of the country module, ' +
        'which is created for an organization whose chart does not have it yet, as is the category of the book value. ' +
        'Refused: asset_not_found, asset_not_active, asset_already_disposed, disposal_before_in_service (date before the in-service date), disposal_before_acquisition (a return before the date of acquisition), period_closed (the year of the date is closed), ' +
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
        // the category the proceeds or the refund are booked on exists from now on, so that the invoice, the receipt or the bank movement can use it
        if (input.kind === 'sold') await ensureTemplateCategory(context, countries, rules.saleProceedsCategoryKey, input.date, 'disposal_account_missing');
        if (input.kind === 'returned') await ensureTemplateCategory(context, countries, rules.bookValueDisposedCategoryKey, input.date, 'disposal_account_missing');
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

  registerAssetQueryCommands(registry, countries, options);
  registerAssetImportCommands(registry);
}
