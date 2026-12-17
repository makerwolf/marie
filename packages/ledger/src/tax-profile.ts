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
import { OutsideKnowledgeError } from '@marie/country-api';
import { installTemplate, installTemplateInput } from './chart.js';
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
        'presentation of VAT in the profit calculation sets it (profitVatTreatment may then be left out). ' +
        'profitVatTreatment can differ from the latest period\'s only from 1 January (profit_vat_treatment_change_mid_year) and only while no entry is posted (profit_vat_treatment_change_unsupported: the transition correction is not computed).',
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
        if (latest !== undefined && treatment !== latest.profitVatTreatment) {
          // No change during the running business year; the country module names where its rule is written.
          const ruleSource = countries.get(organization.country).taxProfile.profitVatTreatmentRuleSource;
          const cite = ruleSource === undefined ? '' : ` (${ruleSource})`;
          if (!input.validFrom.endsWith('-01-01')) {
            throw new LedgerError(
              'profit_vat_treatment_change_mid_year',
              `The treatment of VAT in the profit calculation can change only between years, not during a business year${cite}: a new period with another treatment must start on 1 January.`,
            );
          }
          // Between years it is allowed but needs a transition correction that MARIE does not compute yet.
          if ((await context.tx.get(LEDGER_STORE).countEntries('posted')) > 0) {
            throw new LedgerError(
              'profit_vat_treatment_change_unsupported',
              `The latest period uses the ${latest.profitVatTreatment} treatment of VAT in the profit calculation. A change between years can be allowed${cite}, but needs a transition correction that MARIE does not compute yet, so it is not supported once an entry is posted. Earlier years keep their method.`,
            );
          }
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
      name: 'tax_profile.options',
      description:
        "What the organization's country module offers when a tax profile is first set: the VAT schemes with their " +
        'consequences and the suggested defaults, and the date range the module has rules for. Read only.',
      input: z.object({}),
      output: z.object({
        country: z.string(),
        knowledgeFrom: isoDate,
        knowledgeUntil: isoDate,
        schemes: z.array(
          z.object({
            key: z.string(),
            chargesVat: z.boolean(),
            mayDeductInputVat: z.boolean(),
            /** Null: the taxpayer chooses; the default below is only a suggestion then. */
            forcedProfitVatTreatment: profitVatTreatment.nullable(),
            defaults: z.object({ vatBasis, vatFilingFrequency, profitMethod, profitVatTreatment }),
          }),
        ),
      }),
      scope: 'ledger:read',
      risk: 'read',
      handler: async (_input, context) => {
        const organization = await organizationOf(context);
        const module = countries.get(organization.country);
        return {
          country: module.meta.code,
          knowledgeFrom: module.meta.knowledgeFrom,
          knowledgeUntil: module.meta.knowledgeUntil,
          schemes: module.taxProfile.schemes().map((scheme) => ({
            key: scheme.key,
            chargesVat: scheme.chargesVat,
            mayDeductInputVat: scheme.mayDeductInputVat,
            forcedProfitVatTreatment: scheme.forcedProfitVatTreatment?.value ?? null,
            // The defaults of the first set-up (the same as the development bootstrap's): VAT after payment, monthly
            // filing where the scheme charges VAT, cash basis, net treatment unless the scheme forces one.
            defaults: {
              vatBasis: 'cash' as const,
              vatFilingFrequency: scheme.chargesVat ? ('monthly' as const) : ('none' as const),
              profitMethod: 'cash_basis' as const,
              profitVatTreatment: scheme.forcedProfitVatTreatment?.value ?? ('net' as const),
            },
          })),
        };
      },
    }),
  );

  registry.register(
    defineCommand({
      name: 'tax_code.list',
      description:
        "The tax codes of the organization's country module that are valid on a date (key, direction, category, rate in basis points, " +
        'whether input tax may be deducted), in the order of the module. Read only. Empty when the date lies outside the range the module knows; knownFrom and knownUntil give that range.',
      input: z.object({ on: isoDate }),
      output: z.object({
        /** The range the country module knows; a date outside it has no codes. */
        knownFrom: isoDate,
        knownUntil: isoDate,
        codes: z.array(
          z.object({
            key: z.string(),
            direction: z.enum(['output', 'input', 'both']),
            category: z.string(),
            rateBp: z.int(),
            inputDeductible: z.boolean(),
            /** An output code whose supply is exempt without input tax deduction: a screen shows a hint (ADR-0046). */
            noInputDeduction: z.boolean().optional(),
            /** The kind of line the code's supplies make in the recapitulative statement (ADR-0051 slice 5); absent: they are not reported. */
            recapitulativeKind: z.enum(['goods', 'service', 'triangular']).optional(),
            validFrom: isoDate,
            validUntil: isoDate.nullable(),
            /** Short names by locale, from the country module; empty when the module has none. */
            labels: z.record(z.string(), z.string()),
          }),
        ),
      }),
      scope: 'ledger:read',
      risk: 'read',
      handler: async ({ on }, context) => {
        const organization = await organizationOf(context);
        const module = countries.get(organization.country);
        const known = { knownFrom: module.meta.knowledgeFrom, knownUntil: module.meta.knowledgeUntil };
        try {
          return {
            ...known,
            codes: countries
              .get(organization.country)
              .tax.codes(on)
              .map((code) => ({
                key: code.key,
                direction: code.direction,
                category: code.category,
                rateBp: code.rate,
                inputDeductible: code.inputDeductible ?? true,
                noInputDeduction: code.noInputDeduction ?? false,
                ...(code.recapitulativeKind !== undefined && { recapitulativeKind: code.recapitulativeKind }),
                validFrom: code.validFrom,
                validUntil: code.validUntil ?? null,
                labels: { ...code.labels },
              })),
          };
        } catch (error) {
          if (error instanceof OutsideKnowledgeError) return { ...known, codes: [] };
          throw error;
        }
      },
    }),
  );

  registry.register(
    defineCommand({
      name: 'chart.install_country_template',
      description:
        "Install the chart template of the organization's country module for a VAT scheme, as chart.install_template does " +
        'with a template the caller supplies. Running it again creates nothing, except that an installed account without a default tax code gets the one the template names now. The labels are in the first locale of the module unless one is given.',
      input: z.object({ vatScheme: z.string().min(1).max(100), on: isoDate, locale: z.string().min(2).max(35).optional() }),
      output: z.object({ created: z.int(), existing: z.int(), updated: z.int() }),
      scope: 'ledger:write',
      risk: 'book',
      inverse: 'account.set_active',
      handler: async (input, context) => {
        const organization = await organizationOf(context);
        const module = countries.get(organization.country);
        if (!module.taxProfile.schemes().some((scheme) => scheme.key === input.vatScheme)) {
          throw new LedgerError('tax_profile_invalid', `"${input.vatScheme}" is not a VAT scheme of country ${organization.country}.`);
        }
        const locale = input.locale ?? module.meta.locales[0] ?? 'en';
        let template;
        try {
          template = installTemplateInput.parse({
            locale,
            accounts: module.chart.template(input.vatScheme, input.on),
            systemAccounts: module.chart.systemAccounts(input.vatScheme),
          });
        } catch (error) {
          // A date outside what the country module knows is a refusal of the request, as in the other commands, not an internal error.
          if (error instanceof OutsideKnowledgeError) throw new LedgerError('outside_knowledge', error.message);
          throw error;
        }
        const result = await installTemplate(context.tx.get(LEDGER_STORE), template);
        return { created: result.created.length, existing: result.existing, updated: result.updated.length };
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
