import { createHash } from 'node:crypto';
import { defineCommand, type CommandRegistry, type CountryRegistry } from '@marie/core';
import { z } from 'zod';
import { registerCsv, registerFileName, registerPdfDocument, type RegisterPdfRenderer } from './asset-register-export.js';
import { ASSET_STORE } from './assets-repository.js';
import { assetPlan, assetRulesForDisplay, assetRulesOf } from './assets-schedule.js';
import {
  type AssetCommandOptions,
  assetOutput,
  calendarYear,
  candidateStatus,
  checkRemovable,
  id,
  isoDate,
  localizedText,
  postedIn,
  registerItem,
  registerOf,
  takenOverKeys,
  toAssetOutput,
  yearOutput,
} from './assets-plans.js';
import { carryOverDateOf } from './opening.js';
import { LEDGER_STORE, LedgerError, TAX_PROFILE_STORE } from './repository.js';
import { organizationOf } from './tax-profile.js';

export function registerAssetQueryCommands(registry: CommandRegistry, countries: CountryRegistry, options: AssetCommandOptions = {}): void {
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

  const oldSystemOutput = z.object({
    designation: z.string().nullable(),
    assetNumber: z.string().nullable(),
    acquisitionDate: isoDate.nullable(),
    cost: z.int().nullable(),
    usefulLifeYears: z.int().nullable(),
    saleDate: isoDate.nullable(),
    remainingValue: z.int().nullable(),
  });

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
    /** What the old system's asset register said (designation, dates, cost, useful life, sale, remaining value on the cut-over date): to be compared with the last tax return. */
    oldSystem: oldSystemOutput.optional(),
  });

  registry.register(
    defineCommand({
      name: 'asset.take_over_candidates',
      description:
        'The proposals for assets taken over from the old system (ADR-0027 section 4): the voucher positions the old system marked as assets (reason position_asset) of the receipts the import brought in as booked (closed years), ' +
        'with a stable key, description, net cost, date, the supplier name and the receipt, and where the old system had an asset register `oldSystem` with what it said. `status`: open, taken_over (an asset was made with this key, `assetId`) or dismissed. ' +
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
        return { carryOverDate, candidates: rows.map(({ oldSystem, ...row }) => ({ ...row, ...candidateStatus(row.key, taken, dismissed), ...(oldSystem !== null && { oldSystem }) })) };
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
        '`neverAssetCategoryKeys` are template keys of expense categories whose receipts buy no asset (a help for screens, nothing is refused because of it). ' +
        '`mayDeductInputVat` says whether the VAT scheme of the tax profile valid on the date asked may deduct input tax (null without a profile). ' +
        'The proposed lives are suggestions without a source unless a class names one. Refused with assets_not_supported where the country module has no asset rules.',
      input: z.object({ on: isoDate.optional() }),
      output: z.object({
        lowValueLimit: z.int(),
        lowValueCitation: z.string(),
        lowValueCategoryKey: z.string(),
        neverAssetCategoryKeys: z.array(z.string()),
        mayDeductInputVat: z.boolean().nullable(),
        halfYear: z.object({ fullYearUpToMonth: z.int(), fullYearUpToDay: z.int(), citation: z.string() }),
        classes: z.array(z.object({ key: z.string(), labels: localizedText, proposedLifeYears: z.int(), minLifeYears: z.int().nullable(), citation: z.string().nullable() })),
      }),
      scope: 'ledger:read',
      risk: 'read',
      handler: async (input, context) => {
        const on = input.on ?? context.now.toISOString().slice(0, 10);
        const rules = await assetRulesOf(context, countries, on);
        const profile = await context.tx.get(TAX_PROFILE_STORE).at(on);
        const organization = await organizationOf(context);
        const scheme = profile === undefined ? undefined : countries.get(organization.country).taxProfile.schemes().find((candidate) => candidate.key === profile.vatScheme);
        return {
          lowValueLimit: rules.lowValueLimit,
          lowValueCitation: rules.lowValueSource.citation,
          lowValueCategoryKey: rules.lowValueCategoryKey,
          neverAssetCategoryKeys: [...rules.neverAssetCategoryKeys],
          mayDeductInputVat: scheme?.mayDeductInputVat ?? null,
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
        '(includeVoid: a discarded draft, a reversed booking) are left out unless asked for. `amountFrom`/`amountTo` (minor units, inclusive) keep assets whose acquisition cost lies in the range; `totals` are those of the assets returned. Refused with assets_not_supported where the country module has no asset rules.',
      input: z.object({
        year: calendarYear,
        includeDrafts: z.boolean().default(false),
        includeVoid: z.boolean().default(false),
        amountFrom: z.int().min(0).optional().describe('Minor units, inclusive: only assets whose acquisition cost is at least this.'),
        amountTo: z.int().min(0).optional().describe('Minor units, inclusive: only assets whose acquisition cost is at most this.'),
      }),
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
