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
import { FormError } from '@marie/country-api';
import { z } from 'zod';
import { FILING_STORE } from './filing-repository.js';
import { differences, filingOutput, registerFilingCommands, returnPeriodOf, toFilingLines, toFilingOutput } from './filings.js';
import { computeVatReturn, mapFormError, periodInput, VatReturnError, vatReturnOutput, type VatReturn } from './vat-return-figures.js';
import { organizationOf } from './tax-profile.js';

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

export function registerVatReturnCommands(registry: CommandRegistry, countries: CountryRegistry): void {
  registry.register(
    defineCommand({
      name: 'vat_return.compute',
      description:
        'Compute the periodic VAT return for a calendar month or quarter from the posted ledger. Entries count by the tax point date of ' +
        'their lines, not the entry date. Returns every line of the form with its amount and the journal lines behind it (reversals ' +
        'net out), the figures the authority computes as estimates, and problems: tax codes the country module does not know, lines that ' +
        'cannot be placed, rules of the form that the figures break. Also reports the state of the period (filing): the prepared or ' +
        'submitted filing, and whether the live figures differ from it. Read-only; nothing is stored or filed.',
      input: z.object({ period: periodInput }),
      output: computeOutput,
      scope: 'ledger:read',
      risk: 'read',
      handler: async (input, context) => {
        const result = await computeVatReturn(input.period, context, countries);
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
        'The tax number is an input because the organization does not store one yet. Read-only: nothing is submitted.',
      input: z
        .object({
          period: periodInput.optional(),
          filingId: z.uuid().optional().describe('A stored filing: the file is built from its figures. Not together with period.'),
          taxNumber: z.string().regex(/^\d{9}$/, 'Nine digits'),
        })
        .refine((value) => (value.period === undefined) !== (value.filingId === undefined), {
          message: 'Give either period or filingId.',
          path: ['filingId'],
        }),
      output: z.object({ fileName: z.string(), mediaType: z.string(), content: z.string() }),
      scope: 'ledger:read',
      risk: 'read',
      handler: async (input, context) => {
        const module = countries.get((await organizationOf(context)).country);
        let source: Pick<VatReturn, 'formKey' | 'formVersion' | 'lines' | 'problems'>;
        let period;
        if (input.filingId !== undefined) {
          const filing = await context.tx.get(FILING_STORE).get(input.filingId);
          if (filing === undefined) throw new VatReturnError('filing_not_found', `No filing ${input.filingId}.`);
          if (filing.status === 'discarded') throw new VatReturnError('filing_wrong_status', 'The filing was discarded; export a prepared or submitted one.');
          period = returnPeriodOf(filing);
          source = { formKey: filing.formKey, formVersion: filing.formVersion, lines: filing.lines.map((line) => ({ ...line, contributions: [...line.contributions] })), problems: [] };
        } else if (input.period !== undefined) {
          period = input.period;
          source = await computeVatReturn(period, context, countries);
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
            lines: source.lines.filter((line) => line.origin === 'derived' || line.amount !== 0 || line.lineKey === '000').map(({ lineKey, amount }) => ({ lineKey, amount })),
            parameters: { taxNumber: input.taxNumber },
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
