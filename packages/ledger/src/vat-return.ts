/**
 * VAT return commands: compute the periodic VAT return of a month or quarter
 * from the posted ledger, with the journal lines behind every figure, and
 * export it as the file the tax authority takes. Country-neutral: which form
 * it is, which tax codes feed which line, the rules of the form and the file
 * format come from the organization's country module through the
 * `CountryRegistry` (`forms.finalize`, `forms.exportFile`); the ledger only
 * sums (`report-lines.ts`).
 *
 * Read-only: nothing is stored. Stored returns, period locks and submission
 * are later slices.
 *
 * Scope: `ledger:read` (the figures are a view of the ledger).
 */
import { defineCommand, DomainError, type CommandRegistry, type CountryRegistry, type HandlerContext } from '@marie/core';
import { FormError, OutsideKnowledgeError, returnPeriodDates, type FormVersion, type ReturnPeriod } from '@marie/country-api';
import { z } from 'zod';
import { aggregateReportLines } from './report-lines.js';
import { LEDGER_STORE, TAX_PROFILE_STORE } from './repository.js';
import { organizationOf } from './tax-profile.js';

export type VatReturnErrorCode =
  | 'outside_knowledge'
  | 'no_vat_return_form'
  | 'unknown_form'
  | 'period_not_supported'
  | 'invalid_parameters'
  | 'checks_failed'
  | 'has_problems';

/** The return cannot be computed or exported; the message says why. */
export class VatReturnError extends DomainError<VatReturnErrorCode> {
  constructor(code: VatReturnErrorCode, message: string) {
    super(code, message);
    this.name = 'VatReturnError';
  }
}

const periodInput = z
  .discriminatedUnion('kind', [
    z.object({ kind: z.literal('month'), year: z.int().min(2000).max(2100), month: z.int().min(1).max(12) }),
    z.object({ kind: z.literal('quarter'), year: z.int().min(2000).max(2100), quarter: z.int().min(1).max(4) }),
  ])
  .describe('A calendar month (kind "month", month 1 to 12) or quarter (kind "quarter", quarter 1 to 4).');

const contributionOutput = z.object({
  entryId: z.uuid(),
  sequenceNo: z.int(),
  entryDate: z.iso.date(),
  entryDescription: z.string(),
  journalLineId: z.string(),
  position: z.int(),
  accountId: z.uuid(),
  accountKey: z.string(),
  taxCode: z.string(),
  taxPointDate: z.iso.date(),
  side: z.enum(['output', 'input']),
  amountType: z.enum(['base', 'tax']),
  /** What this journal line adds to the figure, signed minor units. */
  amount: z.int(),
});

const vatReturnOutput = z.object({
  formKey: z.string(),
  formVersion: z.string(),
  period: z.object({ from: z.iso.date(), to: z.iso.date() }),
  lines: z.array(
    z.object({
      lineKey: z.string(),
      label: z.string().optional(),
      /** Minor units. */
      amount: z.int(),
      /** `derived`: computed by the form's own rules, no journal line behind it. */
      origin: z.enum(['ledger', 'derived']),
      /** The journal lines behind the figure, in entry order; a reversal shows as a negative contribution. */
      contributions: z.array(contributionOutput),
    }),
  ),
  summary: z.array(
    z.object({
      key: z.string(),
      label: z.string(),
      amount: z.int(),
      /** True when the authority computes the figure; this is the module's own calculation of it. */
      estimate: z.boolean(),
      lineKey: z.string().optional(),
      note: z.string().optional(),
    }),
  ),
  /** Things that make the figures incomplete or break a rule of the form (`error`), or deserve a look (`warning`). */
  problems: z.array(
    z.object({
      source: z.enum(['ledger', 'form']),
      severity: z.enum(['error', 'warning']),
      rule: z.string(),
      message: z.string(),
      lineKeys: z.array(z.string()),
      entryId: z.uuid().optional(),
      journalLineId: z.string().optional(),
    }),
  ),
  /** About the request itself, e.g. a period kind that differs from the filing frequency of the tax profile. */
  warnings: z.array(z.object({ code: z.string(), message: z.string() })),
});

type VatReturn = z.output<typeof vatReturnOutput>;

function mapFormError(error: unknown): never {
  if (error instanceof OutsideKnowledgeError) throw new VatReturnError('outside_knowledge', error.message);
  if (error instanceof FormError) throw new VatReturnError(error.code, error.message);
  throw error;
}

async function computeVatReturn(period: ReturnPeriod, context: HandlerContext, countries: CountryRegistry): Promise<VatReturn> {
  const organization = await organizationOf(context);
  const module = countries.get(organization.country);
  const dates = returnPeriodDates(period);

  let form: FormVersion | undefined;
  try {
    form = module.forms.versions(dates.from).find((version) => version.purpose === 'periodic_vat_return');
    if (form !== undefined && !module.forms.versions(dates.to).some((version) => version.formKey === form?.formKey && version.version === form.version)) {
      throw new VatReturnError('no_vat_return_form', `The period ${dates.from} to ${dates.to} spans two versions of ${form.formKey}; not supported.`);
    }
  } catch (error) {
    if (error instanceof OutsideKnowledgeError) throw new VatReturnError('outside_knowledge', error.message);
    throw error;
  }
  if (form === undefined) {
    throw new VatReturnError('no_vat_return_form', `Country ${organization.country} has no periodic VAT return form for ${dates.from}.`);
  }

  const profiles = await context.tx.get(TAX_PROFILE_STORE).list();
  const schemes = module.taxProfile.schemes();
  const profileAt = (date: string) => profiles.find((profile) => profile.validFrom <= date && (profile.validTo === null || date < profile.validTo));
  const records = await context.tx.get(LEDGER_STORE).listTaxLines(dates);

  const aggregation = aggregateReportLines({
    form: { formKey: form.formKey, formVersion: form.version },
    period: dates,
    records,
    taxCodesOn: (date) => module.tax.codes(date),
    fallbackDates: [module.meta.knowledgeUntil, module.meta.knowledgeFrom],
    mayDeductInputTax: (date) => {
      const profile = profileAt(date);
      return profile === undefined ? undefined : schemes.find((scheme) => scheme.key === profile.vatScheme)?.mayDeductInputVat;
    },
  });

  let finalized;
  try {
    finalized = module.forms.finalize({
      formKey: form.formKey,
      formVersion: form.version,
      period,
      amounts: aggregation.lines.map((line) => ({ lineKey: line.lineKey, amount: line.amount })),
    });
  } catch (error) {
    return mapFormError(error);
  }

  const contributionsOf = new Map(aggregation.lines.map((line) => [line.lineKey, line.contributions]));
  const lines = finalized.lines.map((line) => ({
    lineKey: line.lineKey,
    ...(line.label !== undefined && { label: line.label }),
    amount: line.amount,
    origin: line.origin,
    contributions: (contributionsOf.get(line.lineKey) ?? []).map(({ lineId, ...rest }) => ({ ...rest, journalLineId: lineId })),
  }));
  // A figure that nets out to zero (a booking and its reversal) is no line of the form, but its journal lines are still shown.
  for (const line of aggregation.lines) {
    if (lines.some((existing) => existing.lineKey === line.lineKey)) continue;
    lines.push({
      lineKey: line.lineKey,
      amount: 0,
      origin: 'ledger',
      contributions: line.contributions.map(({ lineId, ...rest }) => ({ ...rest, journalLineId: lineId })),
    });
  }
  lines.sort((a, b) => (a.lineKey < b.lineKey ? -1 : a.lineKey > b.lineKey ? 1 : 0));

  const problems: VatReturn['problems'] = [
    ...aggregation.issues.map((issue) => ({
      source: 'ledger' as const,
      severity: issue.severity,
      rule: issue.code,
      message: issue.message,
      lineKeys: [],
      entryId: issue.entryId,
      journalLineId: issue.lineId,
    })),
    ...finalized.problems.map((problem) => ({
      source: 'form' as const,
      severity: problem.severity,
      rule: problem.rule,
      message: problem.message,
      lineKeys: [...problem.lineKeys],
    })),
  ];

  const warnings: VatReturn['warnings'] = [];
  const profile = profileAt(dates.to);
  if (profile === undefined) {
    warnings.push({ code: 'no_tax_profile', message: `No tax profile period covers ${dates.to}; the filing frequency cannot be compared.` });
  } else if (period.kind === 'month' ? profile.vatFilingFrequency !== 'monthly' : profile.vatFilingFrequency !== 'quarterly') {
    warnings.push({
      code: 'period_kind_differs_from_profile',
      message:
        profile.vatFilingFrequency === 'none'
          ? `The tax profile of ${dates.to} says no periodic returns are filed; this ${period.kind} return is for the records.`
          : `The tax profile of ${dates.to} says ${profile.vatFilingFrequency} filing; this is a ${period.kind} return.`,
    });
  }

  return {
    formKey: form.formKey,
    formVersion: form.version,
    period: dates,
    lines,
    summary: finalized.summary.map((item) => ({ ...item })),
    problems,
    warnings,
  };
}

export function registerVatReturnCommands(registry: CommandRegistry, countries: CountryRegistry): void {
  registry.register(
    defineCommand({
      name: 'vat_return.compute',
      description:
        'Compute the periodic VAT return for a calendar month or quarter from the posted ledger. Entries count by the tax point date of ' +
        'their lines, not the entry date. Returns every line of the form with its amount and the journal lines behind it (reversals ' +
        'net out), the figures the authority computes as estimates, and problems: tax codes the country module does not know, lines that ' +
        'cannot be placed, rules of the form that the figures break. Read-only; nothing is stored or filed.',
      input: z.object({ period: periodInput }),
      output: vatReturnOutput,
      scope: 'ledger:read',
      risk: 'read',
      handler: (input, context) => computeVatReturn(input.period, context, countries),
    }),
  );

  registry.register(
    defineCommand({
      name: 'vat_return.export',
      description:
        'Produce the file for submitting the periodic VAT return of a month or quarter (same figures as vat_return.compute). Refuses ' +
        'while the figures have problems of severity error, and for periods the country module has no file format for. ' +
        'The tax number is an input because the organization does not store one yet. Read-only: nothing is submitted.',
      input: z.object({
        period: periodInput,
        taxNumber: z.string().regex(/^\d{9}$/, 'Nine digits'),
      }),
      output: z.object({ fileName: z.string(), mediaType: z.string(), content: z.string() }),
      scope: 'ledger:read',
      risk: 'read',
      handler: async (input, context) => {
        const result = await computeVatReturn(input.period, context, countries);
        const module = countries.get((await organizationOf(context)).country);
        let file;
        let failure: unknown;
        try {
          file = module.forms.exportFile({
            formKey: result.formKey,
            formVersion: result.formVersion,
            period: input.period,
            lines: result.lines.filter((line) => line.origin === 'derived' || line.amount !== 0 || line.lineKey === '000').map(({ lineKey, amount }) => ({ lineKey, amount })),
            parameters: { taxNumber: input.taxNumber },
            createdAt: context.now,
          });
        } catch (error) {
          failure = error;
        }
        // A period without a file format is reported first: fixing the ledger would not help.
        if (failure instanceof FormError && failure.code === 'period_not_supported') mapFormError(failure);
        const errors = result.problems.filter((problem) => problem.severity === 'error');
        if (errors.length > 0) {
          throw new VatReturnError(
            'has_problems',
            `The figures have ${errors.length} problem(s) of severity error; run vat_return.compute and resolve them first:\n${errors.map((problem) => `- ${problem.message}`).join('\n')}`,
          );
        }
        if (failure !== undefined) mapFormError(failure);
        if (file === undefined) throw new Error('exportFile returned nothing; this is a bug.');
        return file;
      },
    }),
  );
}
