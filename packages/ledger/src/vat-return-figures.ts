/**
 * The figures of a VAT return: computed from the posted ledger with the
 * journal lines behind every figure. Shared by the read commands
 * (`vat-return.ts`) and the filing commands (`filings.ts`). Country-neutral:
 * which form it is, which tax codes feed which line and the rules of the form
 * come from the organization's country module through the `CountryRegistry`;
 * the ledger only sums (`report-lines.ts`).
 */
import { DomainError, type CountryRegistry, type HandlerContext, storeKey } from '@marie/core';
import { FormError, OutsideKnowledgeError, returnPeriodDates, type CountryModule, type FormParameter, type FormVersion, type ReturnPeriod } from '@marie/country-api';
import { z } from 'zod';
import { FILING_STORE, type Filing } from './filing-repository.js';
import { IMPORT_STORE } from './imports.js';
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
  | 'has_problems'
  | 'filing_not_found'
  | 'filing_wrong_status'
  | 'period_already_filed'
  | 'changed_since_prepared'
  | 'invalid_submission_date'
  | 'invalid_input'
  | 'imported_year'
  | 'filed_elsewhere'
  | 'correction_of_external_not_supported';

/** The return cannot be computed or exported; the message says why. */
export class VatReturnError extends DomainError<VatReturnErrorCode> {
  constructor(code: VatReturnErrorCode, message: string) {
    super(code, message);
    this.name = 'VatReturnError';
  }
}

export const periodInput = z
  .discriminatedUnion('kind', [
    z.object({ kind: z.literal('month'), year: z.int().min(2000).max(2100), month: z.int().min(1).max(12) }),
    z.object({ kind: z.literal('quarter'), year: z.int().min(2000).max(2100), quarter: z.int().min(1).max(4) }),
  ])
  .describe('A calendar month (kind "month", month 1 to 12) or quarter (kind "quarter", quarter 1 to 4).');

/**
 * Extra parameters of the form besides the tax number, for `vat_return.compute`, `prepare` and `export`: a record of strings. The
 * keys are those the country module declares for the form (`forms.parameters`, listed in the output of `vat_return.compute`);
 * an unknown key is refused, the module validates the values.
 */
export const parametersInput = z
  .record(z.string().min(1).max(64), z.string().max(200))
  .optional()
  .describe('Extra facts the form needs, by the keys the country module declares (see parameterDeclarations of vat_return.compute), e.g. the number of the exemption provision for a line. Unknown keys are refused.');

export const parameterDeclarationOutput = z.object({
  key: z.string(),
  /** The name of the field by locale. */
  labels: z.record(z.string(), z.string()),
  /** What to enter and why, by locale. */
  hints: z.record(z.string(), z.string()),
  /** The form line that makes the parameter necessary (when it is not zero), if any. */
  neededWhenLine: z.string().optional(),
  /** True when the line of `neededWhenLine` is not zero in these figures. */
  needed: z.boolean(),
});

/** The extra parameters the country module declares for a form version (none when it declares none). */
export function declaredParameters(module: CountryModule, form: Pick<FormVersion, 'formKey' | 'version'>): readonly FormParameter[] {
  return module.forms.parameters?.(form.formKey, form.version) ?? [];
}

/**
 * The parameters as the module takes them: keys must be declared (else `invalid_parameters`), values are trimmed and empty ones
 * dropped. The module validates the content itself (a malformed value comes back as a problem or as `invalid_parameters`).
 */
export function resolveParameters(module: CountryModule, form: Pick<FormVersion, 'formKey' | 'version'>, given: Readonly<Record<string, string>> | undefined): Record<string, string> {
  const declared = new Set(declaredParameters(module, form).map((parameter) => parameter.key));
  const result: Record<string, string> = {};
  for (const [key, value] of Object.entries(given ?? {})) {
    if (!declared.has(key)) {
      throw new VatReturnError(
        'invalid_parameters',
        `Unknown parameter "${key}" for ${form.formKey} ${form.version}.${declared.size === 0 ? ' This form takes none.' : ` Known: ${[...declared].join(', ')}.`}`,
      );
    }
    if (value.trim() !== '') result[key] = value.trim();
  }
  return result;
}

export const contributionOutput = z.object({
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

export const vatReturnOutput = z.object({
  formKey: z.string(),
  formVersion: z.string(),
  /** `assumed`: the form was not published yet and the lines of `assumedFrom` were carried over (screens say so). Absent on an older stored result. */
  formStatus: z.enum(['published', 'assumed']).optional(),
  /** The version whose lines were carried over; present when `formStatus` is `assumed`. */
  assumedFrom: z.string().optional(),
  period: z.object({ from: z.iso.date(), to: z.iso.date() }),
  lines: z.array(
    z.object({
      lineKey: z.string(),
      label: z.string().optional(),
      /** The line's wording by locale; the module's first locale is the form's own, others are unofficial translations. */
      labels: z.record(z.string(), z.string()).optional(),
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
      /** Stable key of `note`, for screens that show the note in their own language. */
      noteKey: z.string().optional(),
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
  /** The extra parameters the figures were computed with (given, or taken from the stored filing of the period). */
  parameters: z.record(z.string(), z.string()),
  /** The extra parameters the form declares, and whether these figures need each one. */
  parameterDeclarations: z.array(parameterDeclarationOutput),
});

export type VatReturn = z.output<typeof vatReturnOutput>;

export function mapFormError(error: unknown): never {
  if (error instanceof OutsideKnowledgeError) throw new VatReturnError('outside_knowledge', error.message);
  if (error instanceof FormError) throw new VatReturnError(error.code, error.message);
  throw error;
}

/** The submitted record of a period that the person says was filed in another system, if one overlaps the days. */
export async function externalFilingOver(formKey: string, from: string, to: string, context: HandlerContext): Promise<Filing | undefined> {
  return (await context.tx.get(FILING_STORE).overlapping(formKey, from, to)).find((filing) => filing.origin === 'external' && filing.status === 'submitted');
}

export function filedElsewhereError(filing: Pick<Filing, 'periodStart' | 'periodEnd' | 'submittedOn'>): VatReturnError {
  return new VatReturnError(
    'filed_elsewhere',
    `The period ${filing.periodStart} to ${filing.periodEnd} was filed in another system on ${filing.submittedOn ?? 'an unknown date'} (as recorded by a person). MARIE computes no figures for it and does not know the amount that was filed. ` +
      'If the record is wrong, withdraw it with vat_return.withdraw_external.',
  );
}

/**
 * The periodic return form of the country module for the days of a period, with the checks every VAT command shares: years that
 * came from another system as closed are never filed from MARIE, the period must not span two versions of the form, and the
 * module must know the form. Throws a `VatReturnError` otherwise.
 */
export async function resolveReturnForm(period: ReturnPeriod, context: HandlerContext, countries: CountryRegistry): Promise<{ module: CountryModule; form: FormVersion; dates: { from: string; to: string } }> {
  const organization = await organizationOf(context);
  const module = countries.get(organization.country);
  const dates = returnPeriodDates(period);

  // Years that came from another system are shown as booked and never filed from MARIE, whatever the module knows about them.
  const firstYear = Number(dates.from.slice(0, 4));
  const lastYear = Number(dates.to.slice(0, 4));
  const imported = (await context.tx.get(LEDGER_STORE).listFiscalYears()).filter((year) => year.imported && year.year >= firstYear && year.year <= lastYear);
  if (imported.length > 0) {
    throw new VatReturnError(
      'imported_year',
      `Imported year: no filings are computed. The period ${dates.from} to ${dates.to} lies in the imported year ${imported.map((year) => year.year).join(', ')}, which is kept as booked in the old system; file and correct it where it was filed.`,
    );
  }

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
  return { module, form, dates };
}

/**
 * A warning when the period starts before the cut-over of a completed import run and lies in a year that run left open: the
 * figures then hold only what was taken over from the other system and booked in MARIE (ADR-0022). Uses what the run stores.
 */
async function cutoverWarning(dates: { from: string; to: string }, context: HandlerContext): Promise<VatReturn['warnings'][number] | undefined> {
  let runs;
  try {
    runs = await context.tx.get(IMPORT_STORE).listRuns({ limit: 50 });
  } catch (error) {
    // A unit of work without import support has no runs.
    if (error instanceof Error && error.message.includes('is not available in this unit of work')) return undefined;
    throw error;
  }
  const year = Number(dates.from.slice(0, 4));
  const run = runs.find((candidate) => candidate.status === 'completed' && dates.from < candidate.cutoverDate && (candidate.closedThroughYear === null || year > candidate.closedThroughYear));
  if (run === undefined) return undefined;
  return {
    code: 'period_before_cutover',
    message:
      `The period ${dates.from} to ${dates.to} starts before the cut-over date ${run.cutoverDate} of an import from ${run.sourceSystem}. The figures hold only what was taken over from the old system and booked in MARIE. ` +
      'If this period was filed in the old system, record it as filed elsewhere (vat_return.record_external) instead of using these figures.',
  };
}

/** `formStatus` and `assumedFrom` of a form version, as the outputs and previews carry them. */
export function formStatusOf(form: FormVersion): { formStatus: 'published' | 'assumed'; assumedFrom?: string } {
  return { formStatus: form.status, ...(form.status === 'assumed' && form.assumedFrom !== undefined && { assumedFrom: form.assumedFrom }) };
}

/**
 * A port the receipts package fills in (ADR-0070): how many unpaid purchases owe a tax in the period that is not booked yet. The
 * ledger knows nothing of receipts; without the port in the unit of work there is no such warning.
 */
export interface OwedTaxPort {
  countOpen(context: HandlerContext, range: { readonly from: string; readonly to: string }): Promise<number>;
}

export const OWED_TAX_PORT = storeKey<OwedTaxPort>('owedTaxPort');

export async function computeVatReturn(
  period: ReturnPeriod,
  context: HandlerContext,
  countries: CountryRegistry,
  parameters?: Readonly<Record<string, string>>,
): Promise<VatReturn> {
  const { module, form, dates } = await resolveReturnForm(period, context, countries);

  // A period the person says was filed in another system has no figures here.
  const external = await externalFilingOver(form.formKey, dates.from, dates.to, context);
  if (external !== undefined) throw filedElsewhereError(external);

  // Without parameters given, a prepared or submitted filing of exactly this period keeps the value it was prepared with.
  let given = parameters;
  if (given === undefined) {
    const stored = (await context.tx.get(FILING_STORE).overlapping(form.formKey, dates.from, dates.to)).find(
      (filing) => filing.periodStart === dates.from && filing.periodEnd === dates.to && filing.origin === 'marie' && (filing.status === 'prepared' || filing.status === 'submitted'),
    );
    given = stored?.parameters;
  }
  const applied = resolveParameters(module, form, given);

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
      ...(Object.keys(applied).length > 0 && { parameters: applied }),
    });
  } catch (error) {
    return mapFormError(error);
  }

  const contributionsOf = new Map(aggregation.lines.map((line) => [line.lineKey, line.contributions]));
  const lines = finalized.lines.map((line) => ({
    lineKey: line.lineKey,
    ...(line.label !== undefined && { label: line.label }),
    ...(line.labels !== undefined && { labels: line.labels }),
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

  const cutover = await cutoverWarning(dates, context);
  if (cutover !== undefined) warnings.push(cutover);
  const owed = (await context.tx.tryGet?.(OWED_TAX_PORT)?.countOpen(context, dates)) ?? 0;
  if (owed > 0) {
    warnings.push({ code: 'owed_tax_not_booked', message: `${owed} unpaid purchase(s) owe tax in this period that is not booked; see receipt.owed_tax_open and receipt.book_owed_tax.` });
  }

  return {
    formKey: form.formKey,
    formVersion: form.version,
    ...formStatusOf(form),
    period: dates,
    lines,
    summary: finalized.summary.map((item) => ({ ...item })),
    problems,
    warnings,
    parameters: applied,
    parameterDeclarations: declaredParameters(module, form).map((parameter) => ({
      key: parameter.key,
      labels: { ...parameter.labels },
      hints: { ...parameter.hints },
      ...(parameter.neededWhenLine !== undefined && { neededWhenLine: parameter.neededWhenLine }),
      needed: parameter.neededWhenLine !== undefined && lines.some((line) => line.lineKey === parameter.neededWhenLine && line.amount !== 0),
    })),
  };
}

