/**
 * VAT return commands: compute the periodic VAT return of a month or quarter
 * from the posted ledger, with the journal lines behind every figure, report
 * the state of the period's filing, and export the return as the file the tax
 * authority takes, from the ledger or from a stored filing. Country-neutral:
 * see `vat-return-figures.ts`. The commands that store, submit and correct a
 * return are in `filings.ts` and registered from here.
 *
 * Read-only: nothing is stored or changed.
 *
 * Scope: `ledger:read` (the figures are a view of the ledger).
 */
import { defineCommand, type CommandRegistry, type CountryRegistry, type HandlerContext } from '@marie/core';
import { FormError, OutsideKnowledgeError, returnPeriodDates, type CountryModule, type ReturnPeriod } from '@marie/country-api';
import { z } from 'zod';
import { FILING_STORE } from './filing-repository.js';
import { differences, filingOutput, registerFilingCommands, returnPeriodOf, toFilingLines, toFilingOutput } from './filings.js';
import { computeVatReturn, externalFilingOver, filedElsewhereError, mapFormError, parametersInput, periodInput, resolveReturnForm, VatReturnError, vatReturnOutput, type VatReturn } from './vat-return-figures.js';
import { organizationOf } from './tax-profile.js';
import { TAX_PROFILE_STORE } from './repository.js';

const computeOutput = vatReturnOutput.extend({
  /** The state of the period: what has been stored and whether the ledger still gives the same figures. */
  filing: z.object({
    /** The prepared or submitted filing of exactly this form and period, if any. */
    active: filingOutput.nullable(),
    /** Whether the live figures differ from the active filing's stored ones; null without an active filing. */
    differsFromActive: z.boolean().nullable(),
    /** Line keys (and `summary:<key>`) that differ. */
    differingKeys: z.array(z.string()),
    /** Prepared or submitted filings of the same form for another, overlapping period (a submitted one locks part of this period). */
    overlapping: z.array(filingOutput),
  }),
});

async function filingState(result: VatReturn, context: HandlerContext): Promise<z.output<typeof computeOutput>['filing']> {
  const others = (await context.tx.get(FILING_STORE).overlapping(result.formKey, result.period.from, result.period.to)).filter(
    (filing) => filing.status === 'prepared' || filing.status === 'submitted',
  );
  const active = others.find((filing) => filing.periodStart === result.period.from && filing.periodEnd === result.period.to);
  const detail = active === undefined ? undefined : await context.tx.get(FILING_STORE).get(active.id);
  const differing = detail === undefined ? [] : differences(detail, { formKey: result.formKey, formVersion: result.formVersion, lines: toFilingLines(result.lines), summary: result.summary });
  return {
    active: active === undefined ? null : toFilingOutput(active),
    differsFromActive: detail === undefined ? null : differing.length > 0,
    differingKeys: differing,
    overlapping: others.filter((filing) => filing !== active).map(toFilingOutput),
  };
}

export const periodStateOutput = z.object({
  /** `month` or `quarter`, with the number of the month or quarter. */
  period: z.object({ kind: z.enum(['month', 'quarter']), year: z.int(), month: z.int().optional(), quarter: z.int().optional() }),
  from: z.iso.date(),
  to: z.iso.date(),
  /**
   * `unavailable`: the figures cannot be computed (see `unavailable`); `empty`: nothing booked; `figures`: booked, nothing stored;
   * `prepared`, `submitted`: a filing of exactly this period; `correction`: a submitted filing of this period was superseded and no
   * new one exists yet; `external`: the person says the period was filed in another system (no figures, no amount, MARIE computes none).
   */
  state: z.enum(['unavailable', 'empty', 'figures', 'prepared', 'submitted', 'correction', 'external']),
  filing: z
    .object({
      id: z.uuid(),
      status: z.enum(['prepared', 'submitted', 'superseded']),
      /** `external`: recorded as filed in another system; it has no figures. */
      origin: z.enum(['marie', 'external']),
      submittedOn: z.iso.date().nullable(),
      preparedAt: z.string(),
    })
    .nullable(),
  /** The live figures differ from the stored ones of `filing` (null without a prepared or submitted filing). */
  differsFromActive: z.boolean().nullable(),
  /** A submitted filing of another, overlapping period covers part of this one (it locks those days). */
  coveredByOther: z.boolean(),
  hasFigures: z.boolean(),
  /** The last day to submit and pay (ISO date) by the country module's rule for the form; null when the module has none. */
  dueDate: z.iso.date().nullable(),
  errorCount: z.int(),
  warningCount: z.int(),
  /** The estimate of the amount payable (negative: a credit), minor units; null when there is none. */
  payable: z.int().nullable(),
  unavailable: z.object({ code: z.string(), message: z.string() }).nullable(),
});

/** The due date of the periodic return of a period; null when the module has no form or no rule for it. */
function dueDateOf(module: CountryModule, period: ReturnPeriod): string | null {
  try {
    const form = module.forms.versions(returnPeriodDates(period).from).find((version) => version.purpose === 'periodic_vat_return');
    return form === undefined ? null : (module.forms.dueDate(form.formKey, period)?.date ?? null);
  } catch (error) {
    if (error instanceof OutsideKnowledgeError) return null;
    throw error;
  }
}

/** The months or quarters of a calendar year, oldest first. */
export function vatReturnPeriodsOf(year: number, kind: 'month' | 'quarter'): ReturnPeriod[] {
  return kind === 'month'
    ? Array.from({ length: 12 }, (_, index) => ({ kind: 'month' as const, year, month: index + 1 }))
    : Array.from({ length: 4 }, (_, index) => ({ kind: 'quarter' as const, year, quarter: index + 1 }));
}

/**
 * The period of the given kind that contains `on` and the `before` periods before it (across the turn of the year), oldest
 * first: what a page that watches the running and the recent returns looks at.
 */
export function vatReturnPeriodsAround(kind: 'month' | 'quarter', on: string, before = 3): ReturnPeriod[] {
  const year = Number(on.slice(0, 4));
  const all = [...vatReturnPeriodsOf(year - 1, kind), ...vatReturnPeriodsOf(year, kind)];
  const index = all.findIndex((period) => {
    const dates = returnPeriodDates(period);
    return dates.from <= on && on <= dates.to;
  });
  return index < 0 ? [] : all.slice(Math.max(0, index - before), index + 1);
}

export type VatPeriodState = z.output<typeof periodStateOutput>;

/**
 * The state of one period of the periodic return, as `vat_return.periods` lists it: what is booked, what is stored, the due
 * date and the estimate of the amount payable. A period the figures cannot be computed for is `unavailable`, not an error.
 * Reads only; `module` is the country module of the organization (looked up when left out).
 */
export async function vatPeriodState(period: ReturnPeriod, context: HandlerContext, countries: CountryRegistry, module?: CountryModule): Promise<VatPeriodState> {
  const country = module ?? countries.get((await organizationOf(context)).country);
  const dates = returnPeriodDates(period);
  const base = {
    period: { kind: period.kind, year: period.year, ...(period.kind === 'month' ? { month: period.month } : { quarter: period.quarter }) },
    from: dates.from,
    to: dates.to,
    dueDate: dueDateOf(country, period),
  };
  try {
    // A period recorded as filed in another system has no figures: it is shown as that, with no amount and no counts.
    const { form } = await resolveReturnForm(period, context, countries);
    const external = await externalFilingOver(form.formKey, dates.from, dates.to, context);
    if (external !== undefined && external.periodStart === dates.from && external.periodEnd === dates.to) {
      return {
        ...base,
        state: 'external' as const,
        filing: { id: external.id, status: 'submitted' as const, origin: 'external' as const, submittedOn: external.submittedOn, preparedAt: external.preparedAt },
        differsFromActive: null,
        coveredByOther: false,
        hasFigures: false,
        errorCount: 0,
        warningCount: 0,
        payable: null,
        unavailable: null,
      };
    }
    // A filing of exactly this period keeps the parameters it was prepared with; `computeVatReturn` takes them from it.
    const result = await computeVatReturn(period, context, countries);
    const all = await context.tx.get(FILING_STORE).overlapping(result.formKey, dates.from, dates.to);
    const exact = all.filter((filing) => filing.periodStart === dates.from && filing.periodEnd === dates.to);
    const active = exact.find((filing) => filing.status === 'prepared' || filing.status === 'submitted');
    const superseded = exact.filter((filing) => filing.status === 'superseded').at(-1);
    const coveredByOther = all.some((filing) => filing.status === 'submitted' && !(filing.periodStart === dates.from && filing.periodEnd === dates.to));
    const state = await filingState(result, context);
    const hasFigures = result.lines.some((line) => line.contributions.length > 0 || line.amount !== 0);
    const shown = active ?? superseded;
    return {
      ...base,
      state: active !== undefined ? (active.status as 'prepared' | 'submitted') : (superseded !== undefined ? ('correction' as const) : hasFigures ? ('figures' as const) : ('empty' as const)),
      filing: shown === undefined || shown.status === 'discarded' ? null : { id: shown.id, status: shown.status as 'prepared' | 'submitted' | 'superseded', origin: shown.origin, submittedOn: shown.submittedOn, preparedAt: shown.preparedAt },
      differsFromActive: state.differsFromActive,
      coveredByOther,
      hasFigures,
      errorCount: result.problems.filter((problem) => problem.severity === 'error').length,
      warningCount: result.problems.filter((problem) => problem.severity === 'warning').length + result.warnings.length,
      payable: result.summary.find((item) => item.key === 'payable')?.amount ?? null,
      unavailable: null,
    };
  } catch (error) {
    if (!(error instanceof VatReturnError)) throw error;
    return { ...base, state: 'unavailable' as const, filing: null, differsFromActive: null, coveredByOther: false, hasFigures: false, errorCount: 0, warningCount: 0, payable: null, unavailable: { code: error.code, message: error.message } };
  }
}

export function registerVatReturnCommands(registry: CommandRegistry, countries: CountryRegistry): void {
  registry.register(
    defineCommand({
      name: 'vat_return.periods',
      description:
        'The periodic VAT return periods of a calendar year (months or quarters, by the filing frequency of the tax profile at the end of the year, ' +
        'unless kind is given) with the state of each in one call: nothing booked, figures available, prepared, submitted, correction started; ' +
        'whether the live figures differ from the stored ones; a submitted filing of another period that covers it; a period recorded as filed in another system (state external, no figures); counts of problems and warnings; ' +
        'the estimate of the amount payable. A period the figures cannot be computed for (outside the knowledge of the country module, inside an imported year) ' +
        'is listed as unavailable with the reason, not as an error. Read-only.',
      input: z.object({ year: z.int().min(2000).max(2100), kind: z.enum(['month', 'quarter']).optional() }),
      output: z.object({
        year: z.int(),
        kind: z.enum(['month', 'quarter']),
        /** The filing frequency of the tax profile at the end of the year; null when no profile covers it. */
        frequency: z.enum(['monthly', 'quarterly', 'none']).nullable(),
        periods: z.array(periodStateOutput),
      }),
      scope: 'ledger:read',
      risk: 'read',
      handler: async (input, context) => {
        const profiles = await context.tx.get(TAX_PROFILE_STORE).list();
        const endOfYear = `${input.year}-12-31`;
        const profile = profiles.find((candidate) => candidate.validFrom <= endOfYear && (candidate.validTo === null || endOfYear < candidate.validTo));
        const kind = input.kind ?? (profile?.vatFilingFrequency === 'quarterly' ? 'quarter' : 'month');
        const module = countries.get((await organizationOf(context)).country);
        const periods = [];
        for (const period of vatReturnPeriodsOf(input.year, kind)) periods.push(await vatPeriodState(period, context, countries, module));
        return { year: input.year, kind, frequency: profile?.vatFilingFrequency ?? null, periods };
      },
    }),
  );

  registry.register(
    defineCommand({
      name: 'vat_return.compute',
      description:
        'Compute the periodic VAT return for a calendar month or quarter from the posted ledger. Entries count by the tax point date of ' +
        'their lines, not the entry date. Returns every line of the form with its amount and the journal lines behind it (reversals ' +
        'net out), the figures the authority computes as estimates, and problems: tax codes the country module does not know, lines that ' +
        'cannot be placed, rules of the form that the figures break. Also reports the state of the period (filing): the prepared or ' +
        'submitted filing, and whether the live figures differ from it. Some forms need an extra fact besides the figures (the output lists them in ' +
        'parameterDeclarations, with whether they are needed): give them in parameters; without parameters the values of the prepared or submitted filing of the period are used. ' +
        'Read-only; nothing is stored or filed.',
      input: z.object({ period: periodInput, parameters: parametersInput }),
      output: computeOutput,
      scope: 'ledger:read',
      risk: 'read',
      handler: async (input, context) => {
        const result = await computeVatReturn(input.period, context, countries, input.parameters);
        return { ...result, filing: await filingState(result, context) };
      },
    }),
  );

  registry.register(
    defineCommand({
      name: 'vat_return.export',
      description:
        'Produce the file for submitting the periodic VAT return of a month or quarter. Give the period to build it from the ledger ' +
        '(same figures as vat_return.compute), or a filingId to build it from the figures stored in that filing, which are never recomputed. ' +
        'Refuses while the figures have problems of severity error, and for periods the country module has no file format for. ' +
        'The tax number is an input because the organization does not store one yet. Extra facts the form needs (parameters, see vat_return.compute) ' +
        'are given for a period; a stored filing is exported with the parameters it was prepared with. Read-only: nothing is submitted.',
      input: z
        .object({
          period: periodInput.optional(),
          filingId: z.uuid().optional().describe('A stored filing: the file is built from its figures. Not together with period.'),
          taxNumber: z.string().trim().min(1).max(64),
          parameters: parametersInput,
        })
        .refine((value) => (value.period === undefined) !== (value.filingId === undefined), {
          message: 'Give either period or filingId.',
          path: ['filingId'],
        })
        .refine((value) => value.filingId === undefined || value.parameters === undefined, {
          message: 'A stored filing is exported with the parameters it was prepared with: give parameters with a period only.',
          path: ['parameters'],
        }),
      output: z.object({ fileName: z.string(), mediaType: z.string(), content: z.string() }),
      scope: 'ledger:read',
      risk: 'read',
      handler: async (input, context) => {
        const module = countries.get((await organizationOf(context)).country);
        let source: Pick<VatReturn, 'formKey' | 'formVersion' | 'lines' | 'problems'> & { parameters?: Readonly<Record<string, string>> };
        let parameters: Record<string, string> = {};
        let period;
        if (input.filingId !== undefined) {
          const filing = await context.tx.get(FILING_STORE).get(input.filingId);
          if (filing === undefined) throw new VatReturnError('filing_not_found', `No filing ${input.filingId}.`);
          if (filing.status === 'discarded') throw new VatReturnError('filing_wrong_status', 'The filing was discarded; export a prepared or submitted one.');
          if (filing.origin === 'external') throw filedElsewhereError(filing);
          period = returnPeriodOf(filing);
          parameters = { ...(filing.parameters ?? {}) };
          source = { formKey: filing.formKey, formVersion: filing.formVersion, lines: filing.lines.map((line) => ({ ...line, contributions: [...line.contributions] })), problems: [] };
        } else if (input.period !== undefined) {
          period = input.period;
          source = await computeVatReturn(period, context, countries, input.parameters);
          parameters = { ...source.parameters };
        } else {
          throw new VatReturnError('invalid_input', 'Give either period or filingId.');
        }
        let file;
        let failure: unknown;
        try {
          file = module.forms.exportFile({
            formKey: source.formKey,
            formVersion: source.formVersion,
            period,
            lines: source.lines.filter((line) => line.origin === 'derived' || line.amount !== 0).map(({ lineKey, amount }) => ({ lineKey, amount })),
            parameters: { ...parameters, taxNumber: input.taxNumber },
            createdAt: context.now,
          });
        } catch (error) {
          failure = error;
        }
        // A period without a file format is reported first: fixing the ledger would not help.
        if (failure instanceof FormError && failure.code === 'period_not_supported') mapFormError(failure);
        const errors = source.problems.filter((problem) => problem.severity === 'error');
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

  registerFilingCommands(registry, countries);
}
