/**
 * Tax profile commands: the organization's tax status as a dated history
 * (docs/DATA_MODEL.md, `tax_profile_period`). Country-neutral: which schemes
 * exist, and which presentation of VAT a scheme forces, comes from the
 * organization's country module through the `CountryRegistry`; the ledger
 * imports no module.
 *
 * Scopes: `ledger:read`, `ledger:write`.
 */
import { defineCommand, type CommandRegistry, type CountryRegistry, type HandlerContext } from '@marie/core';
import { z } from 'zod';
import {
  LEDGER_STORE,
  LedgerError,
  ORGANIZATION_STORE,
  TAX_PROFILE_STORE,
  type OrganizationInfo,
  type TaxProfilePeriod,
} from './repository.js';

const isoDate = z.iso.date();
const vatBasis = z.enum(['cash', 'accrual']);
const vatFilingFrequency = z.enum(['monthly', 'quarterly', 'none']);
const profitMethod = z.enum(['cash_basis', 'double_entry']);
const profitVatTreatment = z.enum(['gross', 'net']);

export const taxProfilePeriodOutput = z.object({
  id: z.uuid(),
  validFrom: isoDate,
  /** Exclusive: the new period starts on this date. Null: open end. */
  validTo: isoDate.nullable(),
  vatScheme: z.string(),
  vatBasis,
  vatFilingFrequency,
  profitMethod,
  profitVatTreatment,
  flatRateScheme: z.string().nullable(),
});

/** The organization of the unit of work; every tax command needs it to find the country module. */
export async function organizationOf(context: HandlerContext): Promise<OrganizationInfo> {
  const organization = await context.tx.get(ORGANIZATION_STORE).get();
  if (organization === undefined) throw new LedgerError('organization_missing', 'The organization does not exist.');
  return organization;
}

export function registerTaxProfileCommands(registry: CommandRegistry, countries: CountryRegistry): void {
  registry.register(
    defineCommand({
      name: 'tax_profile.set',
      description:
        'Start a new tax profile period on a date: it closes the open period on that date. Periods are only appended: ' +
        'the date must be after the start of the latest period and after any posted entry that carries tax. ' +
        'The VAT scheme must be one of the organization\'s country module; a scheme that forces the gross or net ' +
        'presentation of VAT in the profit calculation sets it (profitVatTreatment may then be left out).',
      input: z.object({
        validFrom: isoDate,
        vatScheme: z.string().min(1).max(100),
        vatBasis,
        vatFilingFrequency,
        profitMethod: profitMethod.default('cash_basis'),
        profitVatTreatment: profitVatTreatment.optional(),
      }),
      output: taxProfilePeriodOutput,
      scope: 'ledger:write',
      // There is no command that removes a period again, and every later booking depends on it.
      risk: 'irreversible',
      handler: async (input, context) => {
        const organization = await organizationOf(context);
        const scheme = countries
          .get(organization.country)
          .taxProfile.schemes()
          .find((candidate) => candidate.key === input.vatScheme);
        if (scheme === undefined) {
          throw new LedgerError('tax_profile_invalid', `"${input.vatScheme}" is not a VAT scheme of country ${organization.country}.`);
        }
        const forced = scheme.forcedProfitVatTreatment?.value;
        if (forced !== undefined && input.profitVatTreatment !== undefined && input.profitVatTreatment !== forced) {
          throw new LedgerError(
            'tax_profile_invalid',
            `Scheme ${scheme.key} requires the ${forced} treatment of VAT in the profit calculation (${scheme.forcedProfitVatTreatment?.source.citation}).`,
          );
        }
        const treatment = forced ?? input.profitVatTreatment;
        if (treatment === undefined) {
          throw new LedgerError('tax_profile_invalid', `Scheme ${scheme.key} leaves the choice open: profitVatTreatment is required.`);
        }

        const profiles = context.tx.get(TAX_PROFILE_STORE);
        const periods = await profiles.list();
        const latest = periods.at(-1);
        if (latest !== undefined && input.validFrom <= latest.validFrom) {
          throw new LedgerError('tax_profile_overlap', `A period starting ${latest.validFrom} exists; a new period must start after it.`);
        }
        if (latest?.validTo != null && input.validFrom < latest.validTo) {
          throw new LedgerError('tax_profile_overlap', `The latest period runs until ${latest.validTo}.`);
        }
        const lastTaxed = await context.tx.get(LEDGER_STORE).latestTaxedPostedEntryDate();
        if (lastTaxed !== null && input.validFrom <= lastTaxed) {
          throw new LedgerError(
            'tax_profile_invalid',
            `An entry with tax dated ${lastTaxed} is already posted; a new period must start after it.`,
          );
        }

        if (latest !== undefined && latest.validTo === null) await profiles.close(latest.id, input.validFrom);
        return profiles.insert({
          validFrom: input.validFrom,
          vatScheme: scheme.key,
          vatBasis: input.vatBasis,
          vatFilingFrequency: input.vatFilingFrequency,
          profitMethod: input.profitMethod,
          profitVatTreatment: treatment,
          flatRateScheme: null,
        });
      },
    }),
  );

  registry.register(
    defineCommand({
      name: 'tax_profile.get',
      description: 'The tax profile period valid on a date, or null when none is.',
      input: z.object({ date: isoDate }),
      output: z.object({ period: taxProfilePeriodOutput.nullable() }),
      scope: 'ledger:read',
      risk: 'read',
      handler: async ({ date }, context) => ({ period: toOutput(await context.tx.get(TAX_PROFILE_STORE).at(date)) }),
    }),
  );

  registry.register(
    defineCommand({
      name: 'tax_profile.list',
      description: 'All tax profile periods of the organization, oldest first.',
      input: z.object({}),
      output: z.object({ periods: z.array(taxProfilePeriodOutput) }),
      scope: 'ledger:read',
      risk: 'read',
      handler: async (_input, context) => ({
        periods: (await context.tx.get(TAX_PROFILE_STORE).list()).map((period) => taxProfilePeriodOutput.parse(period)),
      }),
    }),
  );
}

function toOutput(period: TaxProfilePeriod | undefined): z.output<typeof taxProfilePeriodOutput> | null {
  return period === undefined ? null : taxProfilePeriodOutput.parse(period);
}
