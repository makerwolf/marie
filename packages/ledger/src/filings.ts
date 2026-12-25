/**
 * Filing commands: a computed VAT return becomes a stored filing, and once it
 * is marked as submitted the figures of its period can no longer change
 * silently (docs/DATA_MODEL.md 9; docs/spikes/0015-filings-notes.md).
 *
 *   prepared --mark_submitted--> submitted --start_correction--> superseded
 *      \--prepare again / discard--> discarded
 *
 * A period the person says was filed in another system (ADR-0022 section 4) is recorded by `vat_return.record_external` as a
 * filing of origin `external`: `submitted`, no lines, no figures. It locks its period like any submitted filing, MARIE computes
 * nothing for it, and the record can only be withdrawn (`vat_return.withdraw_external`).
 *
 * `vat_return.prepare` stores the computed return (the figures, the journal
 * lines behind each one) as a `prepared` filing. `vat_return.mark_submitted`
 * recomputes the period under the ledger lock, refuses when the figures differ
 * from the stored ones, and sets `submitted`; from then on the database refuses
 * to post a tax line into the period (`period_filed`). `vat_return.start_correction`
 * supersedes the filing and so unlocks the period; the next `prepare` links back
 * to it. Nothing is submitted to an authority: "submitted" is what the user
 * tells MARIE.
 *
 * Country-neutral: the form, its lines and its rules come from the country
 * module through the `CountryRegistry`, exactly as for `vat_return.compute`.
 *
 * Scopes: `ledger:read` for `list` and `get`, `filings:write` for the rest.
 */
import { defineCommand, type CommandRegistry, type CountryRegistry, type HandlerContext } from '@marie/core';
import type { ReturnPeriod } from '@marie/country-api';
import { z } from 'zod';
import { organizationOf } from './tax-profile.js';
import {
  FILING_STORE,
  type Filing,
  type FilingDetail,
  type FilingLineData,
  type FilingRepository,
  type FilingSummaryItem,
} from './filing-repository.js';
import { computeVatReturn, formStatusOf, parametersInput, periodInput, resolveReturnForm, VatReturnError, vatReturnOutput, type VatReturn } from './vat-return-figures.js';

const id = z.uuid();
const isoDate = z.iso.date();
const actorOutput = z.object({ type: z.string(), id: z.string() });

export const filingOutput = z.object({
  id,
  formKey: z.string(),
  formVersion: z.string(),
  period: z.object({ kind: z.enum(['month', 'quarter']), from: isoDate, to: isoDate }),
  status: z.enum(['prepared', 'submitted', 'superseded', 'discarded']),
  /** `marie`: computed by MARIE. `external`: the person says it was filed in another system; it has no lines and no figures. */
  origin: z.enum(['marie', 'external']),
  preparedAt: z.string(),
  preparedBy: actorOutput,
  /** The date the user says the return was submitted. */
  submittedOn: isoDate.nullable(),
  markedSubmittedAt: z.string().nullable(),
  markedSubmittedBy: actorOutput.nullable(),
  submissionReference: z.string().nullable(),
  supersededAt: z.string().nullable(),
  discardedAt: z.string().nullable(),
  /** The superseded filing this one corrects. */
  correctsFilingId: id.nullable(),
  /** What the person wrote when recording a period as filed elsewhere. */
  note: z.string().nullable(),
  /** Why the record of a period filed elsewhere was withdrawn. */
  withdrawnReason: z.string().nullable(),
  /** The extra parameters of the form the return was prepared with (e.g. the number of the exemption provision); empty when none. */
  parameters: z.record(z.string(), z.string()),
});

export const filingDetailOutput = filingOutput.extend({
  lines: vatReturnOutput.shape.lines,
  summary: vatReturnOutput.shape.summary,
  /** Warnings the computation raised when the filing was prepared (errors would have refused it). */
  problems: vatReturnOutput.shape.problems,
  warnings: vatReturnOutput.shape.warnings,
});

export function toFilingOutput(filing: Filing): z.output<typeof filingOutput> {
  return filingOutput.parse({
    id: filing.id,
    formKey: filing.formKey,
    formVersion: filing.formVersion,
    period: { kind: filing.periodKind, from: filing.periodStart, to: filing.periodEnd },
    status: filing.status,
    origin: filing.origin,
    preparedAt: filing.preparedAt,
    preparedBy: filing.preparedBy,
    submittedOn: filing.submittedOn,
    markedSubmittedAt: filing.markedSubmittedAt,
    markedSubmittedBy: filing.markedSubmittedBy,
    submissionReference: filing.submissionReference,
    supersededAt: filing.supersededAt,
    discardedAt: filing.discardedAt,
    correctsFilingId: filing.correctsFilingId,
    note: filing.note,
    withdrawnReason: filing.withdrawnReason,
    parameters: filing.parameters ?? {},
  });
}

/**
 * The wording of the lines by locale is not stored with a filing (the stored line keeps the form's own text): it comes from the
 * country module whenever a filing is read, so a stored filing shows in every language the module has.
 */
async function withWording(filing: FilingDetail, context: HandlerContext, countries: CountryRegistry): Promise<FilingDetail> {
  const labels = countries.get((await organizationOf(context)).country).forms.lineLabels(filing.formKey, filing.formVersion);
  return { ...filing, lines: filing.lines.map((line) => (labels[line.lineKey] === undefined ? line : { ...line, labels: labels[line.lineKey] })) };
}

export function toFilingDetailOutput(filing: FilingDetail): z.output<typeof filingDetailOutput> {
  return filingDetailOutput.parse({
    ...toFilingOutput(filing),
    lines: filing.lines,
    summary: filing.summary,
    problems: filing.diagnostics.problems,
    warnings: filing.diagnostics.warnings,
  });
}

/** The calendar month or quarter a filing covers, as the country module takes it. */
export function returnPeriodOf(filing: Pick<Filing, 'periodKind' | 'periodStart'>): ReturnPeriod {
  const year = Number(filing.periodStart.slice(0, 4));
  const month = Number(filing.periodStart.slice(5, 7));
  return filing.periodKind === 'month' ? { kind: 'month', year, month } : { kind: 'quarter', year, quarter: Math.floor((month - 1) / 3) + 1 };
}

/** The lines of a computed return as a filing stores them: every line, also those that net to zero. */
export function toFilingLines(lines: VatReturn['lines']): FilingLineData[] {
  return lines.map((line) => ({
    lineKey: line.lineKey,
    ...(line.label !== undefined && { label: line.label }),
    amount: line.amount,
    origin: line.origin,
    contributions: line.contributions,
  }));
}

function sortedBy<T>(items: readonly T[], key: (item: T) => string): T[] {
  return [...items].sort((a, b) => (key(a) < key(b) ? -1 : key(a) > key(b) ? 1 : 0));
}

interface Figures {
  readonly formKey: string;
  readonly formVersion: string;
  readonly lines: readonly Pick<FilingLineData, 'lineKey' | 'amount' | 'origin' | 'contributions'>[];
  readonly summary: readonly Pick<FilingSummaryItem, 'key' | 'amount'>[];
}

function fingerprints(input: Figures): { form: string; lines: Map<string, string>; summary: Map<string, number> } {
  return {
    form: `${input.formKey}@${input.formVersion}`,
    lines: new Map(
      input.lines.map((line) => [
        line.lineKey,
        JSON.stringify([
          line.amount,
          line.origin,
          sortedBy(line.contributions, (c) => `${c.journalLineId}/${c.side}/${c.amountType}`).map((c) => [c.journalLineId, c.side, c.amountType, c.amount]),
        ]),
      ]),
    ),
    summary: new Map(input.summary.map((item) => [item.key, item.amount])),
  };
}

/**
 * What differs between a stored snapshot and a fresh computation: line keys
 * (an amount or a journal line behind it), `summary:<key>` for the estimates,
 * `form` when the form version changed. Empty when the figures and the
 * journal lines behind them are the same.
 */
export function differences(stored: Figures, live: Figures): string[] {
  const a = fingerprints(stored);
  const b = fingerprints(live);
  const keys: string[] = [];
  if (a.form !== b.form) keys.push('form');
  for (const key of new Set([...a.lines.keys(), ...b.lines.keys()])) {
    if (a.lines.get(key) !== b.lines.get(key)) keys.push(key);
  }
  for (const key of new Set([...a.summary.keys(), ...b.summary.keys()])) {
    if (a.summary.get(key) !== b.summary.get(key)) keys.push(`summary:${key}`);
  }
  return keys.sort();
}

export function assertNoErrors(result: VatReturn, before: string): void {
  const errors = result.problems.filter((problem) => problem.severity === 'error');
  if (errors.length > 0) {
    throw new VatReturnError(
      'has_problems',
      `The figures have ${errors.length} problem(s) of severity error; run vat_return.compute and resolve them before ${before}:\n${errors.map((problem) => `- ${problem.message}`).join('\n')}`,
    );
  }
}

function filings(context: HandlerContext): FilingRepository {
  return context.tx.get(FILING_STORE);
}

/** How a correction of a period filed in another system works is an open point of ADR-0022; until it is decided MARIE refuses. */
function assertNotExternal(filing: Pick<Filing, 'origin' | 'periodStart' | 'periodEnd' | 'submittedOn'>): void {
  if (filing.origin === 'external') {
    throw new VatReturnError(
      'correction_of_external_not_supported',
      `The period ${filing.periodStart} to ${filing.periodEnd} was filed in another system on ${filing.submittedOn ?? 'an unknown date'}; MARIE does not support a correction of such a period yet. Correct it in the system where it was filed. If the record is wrong, withdraw it with vat_return.withdraw_external.`,
    );
  }
}

function describePeriod(filing: Pick<Filing, 'formKey' | 'periodStart' | 'periodEnd'>): string {
  return `${filing.formKey} ${filing.periodStart} to ${filing.periodEnd}`;
}

/** A submitted filing of the same form with an overlapping period: a second return over the same days would double count. */
function submittedOverlap(others: readonly Filing[], except?: string): Filing | undefined {
  return others.find((other) => other.status === 'submitted' && other.id !== except);
}

/** One day of tolerance between the UTC date of the clock and the date the user writes in their own time zone. */
function latestSubmissionDate(now: Date): string {
  return new Date(now.getTime() + 24 * 3600 * 1000).toISOString().slice(0, 10);
}

/**
 * The checks of `vat_return.mark_submitted`, shared with its preview: the
 * filing is prepared, the date is plausible, no other submitted filing
 * overlaps, and a fresh computation gives the figures the filing stored. The
 * handler calls it after taking the ledger lock, so no entry can be posted
 * between this recomputation and the status change.
 */
async function checkSubmittable(
  input: { filingId: string; submittedOn: string },
  context: HandlerContext,
  countries: CountryRegistry,
  options: { lock: boolean },
): Promise<FilingDetail> {
  const repository = filings(context);
  const filing = await repository.get(input.filingId, { forUpdate: options.lock });
  if (filing === undefined) throw new VatReturnError('filing_not_found', `No filing ${input.filingId}.`);
  if (filing.status !== 'prepared') {
    throw new VatReturnError('filing_wrong_status', `The filing is ${filing.status}; only a prepared filing can be marked as submitted.`);
  }
  if (input.submittedOn <= filing.periodEnd) {
    throw new VatReturnError('invalid_submission_date', `A return for ${describePeriod(filing)} cannot have been submitted on ${input.submittedOn}: the period was not over.`);
  }
  if (input.submittedOn > latestSubmissionDate(context.now)) {
    throw new VatReturnError('invalid_submission_date', `The submission date ${input.submittedOn} lies in the future.`);
  }
  const clash = submittedOverlap(await repository.overlapping(filing.formKey, filing.periodStart, filing.periodEnd), filing.id);
  if (clash !== undefined) {
    throw new VatReturnError('period_already_filed', `The submitted filing ${clash.id} (${describePeriod(clash)}) overlaps this period; start a correction of it first.`);
  }
  const live = await computeVatReturn(returnPeriodOf(filing), context, countries, { ...(filing.diagnostics.parameters ?? {}) });
  assertNoErrors(live, 'marking the filing as submitted');
  const changed = differences(filing, live);
  if (changed.length > 0) {
    throw new VatReturnError(
      'changed_since_prepared',
      `The figures changed since the filing was prepared (${changed.join(', ')}): the ledger got a booking or a reversal for the period. Prepare the return again and check it before marking it as submitted.`,
    );
  }
  return filing;
}

const recordExternalInput = z.object({
  period: periodInput,
  submittedOn: isoDate.describe('The date the return was submitted in the other system; after the end of its period, not in the future.'),
  reference: z.string().min(1).max(200).optional().describe('The reference the authority gave, if any.'),
  note: z.string().min(1).max(2000).optional().describe('A note of your own, for example which system it was filed from.'),
});

/**
 * The checks of `vat_return.record_external`, shared with its preview: the country module answers for the period, the date is
 * plausible, and no live filing (prepared or submitted, of MARIE or external) covers any day of the period.
 */
async function checkRecordable(input: z.output<typeof recordExternalInput>, context: HandlerContext, countries: CountryRegistry) {
  const { form, dates } = await resolveReturnForm(input.period, context, countries);
  if (input.submittedOn <= dates.to) {
    throw new VatReturnError('invalid_submission_date', `A return for ${dates.from} to ${dates.to} cannot have been submitted on ${input.submittedOn}: the period was not over.`);
  }
  if (input.submittedOn > latestSubmissionDate(context.now)) {
    throw new VatReturnError('invalid_submission_date', `The submission date ${input.submittedOn} lies in the future.`);
  }
  const live = (await filings(context).overlapping(form.formKey, dates.from, dates.to)).find((other) => other.status === 'prepared' || other.status === 'submitted');
  if (live !== undefined) {
    throw new VatReturnError(
      'period_already_filed',
      live.status === 'prepared'
        ? `The period overlaps the prepared filing ${live.id} (${describePeriod(live)}); discard it first.`
        : `The period overlaps the submitted filing ${live.id} (${describePeriod(live)}${live.origin === 'external' ? ', filed in another system' : ''}); a period has one filing.`,
    );
  }
  return { form, dates };
}

function assertWithdrawable(filing: FilingDetail | undefined, filingId: string): asserts filing is FilingDetail {
  if (filing === undefined) throw new VatReturnError('filing_not_found', `No filing ${filingId}.`);
  if (filing.origin !== 'external') {
    throw new VatReturnError('filing_wrong_status', 'This filing was computed by MARIE; only the record of a period filed in another system can be withdrawn. Use vat_return.start_correction for a filing of MARIE.');
  }
  if (filing.status !== 'submitted') throw new VatReturnError('filing_wrong_status', `The record is ${filing.status}; only a record that still stands can be withdrawn.`);
}

export function registerFilingCommands(registry: CommandRegistry, countries: CountryRegistry): void {
  registry.register(
    defineCommand({
      name: 'vat_return.prepare',
      description:
        'Compute the periodic VAT return of a calendar month or quarter (as vat_return.compute does) and store it as a prepared filing: ' +
        'the figures and the journal lines behind each one. Refused while the figures have problems of severity error, and while a ' +
        'submitted filing covers any day of the period (start a correction of it first). A prepared filing of the same period is discarded ' +
        'and replaced. After a correction was started, the new filing records which filing it corrects. Extra facts the form needs (parameters, see ' +
        'vat_return.compute) are stored with the filing and used for its export and its later checks. Nothing is submitted.',
      input: z.object({ period: periodInput, parameters: parametersInput }),
      output: filingDetailOutput.extend({ replacedFilingId: id.nullable() }),
      scope: 'filings:write',
      risk: 'draft',
      inverse: 'vat_return.discard',
      handler: async ({ period, parameters }, context) => {
        const repository = filings(context);
        await repository.lockLedger();
        // Without parameters given the new filing keeps those of the prepared one it replaces (computeVatReturn takes them from it).
        const result = await computeVatReturn(period, context, countries, parameters);
        assertNoErrors(result, 'preparing the filing');
        const { from, to } = result.period;
        const others = await repository.overlapping(result.formKey, from, to);
        const clash = submittedOverlap(others);
        if (clash !== undefined) {
          throw new VatReturnError(
            'period_already_filed',
            `The period overlaps the submitted filing ${clash.id} (${describePeriod(clash)}). Start a correction of it before preparing the return again.`,
          );
        }
        const samePeriod = others.filter((other) => other.periodStart === from && other.periodEnd === to);
        let replaced: string | null = null;
        for (const prepared of samePeriod.filter((other) => other.status === 'prepared')) {
          await repository.discard(prepared.id);
          replaced = prepared.id;
        }
        const corrects = samePeriod.filter((other) => other.status === 'superseded').at(-1);
        const created = await repository.create({
          formKey: result.formKey,
          formVersion: result.formVersion,
          periodKind: period.kind,
          periodStart: from,
          periodEnd: to,
          lines: toFilingLines(result.lines),
          summary: result.summary,
          diagnostics: { problems: result.problems, warnings: result.warnings, parameters: result.parameters },
          correctsFilingId: corrects?.id ?? null,
          actor: { type: context.actor.type, id: context.actor.id },
        });
        return { ...toFilingDetailOutput(await withWording(created, context, countries)), replacedFilingId: replaced };
      },
    }),
  );

  registry.register(
    defineCommand({
      name: 'vat_return.discard',
      description: 'Discard a prepared filing. It stays stored, with its figures, but no longer counts. A submitted filing cannot be discarded: start a correction instead.',
      input: z.object({ filingId: id }),
      output: filingOutput,
      scope: 'filings:write',
      risk: 'draft',
      inverse: 'vat_return.prepare',
      handler: async ({ filingId }, context) => {
        const repository = filings(context);
        await repository.lockLedger();
        const filing = await repository.get(filingId, { forUpdate: true });
        if (filing === undefined) throw new VatReturnError('filing_not_found', `No filing ${filingId}.`);
        if (filing.status !== 'prepared') throw new VatReturnError('filing_wrong_status', `The filing is ${filing.status}; only a prepared filing can be discarded.`);
        return toFilingOutput(await repository.discard(filingId));
      },
    }),
  );

  registry.register(
    defineCommand({
      name: 'vat_return.mark_submitted',
      description:
        'Record that a prepared filing was submitted to the authority (MARIE does not submit anything). The period is recomputed first; ' +
        'when the ledger changed since the filing was prepared it is refused (changed_since_prepared) and the return must be prepared again. ' +
        'From then on no entry with a tax line in the period can be posted or reversed until a correction is started. Irreversible: needs a human when called by an agent.',
      input: z.object({
        filingId: id,
        submittedOn: isoDate.describe('The date the return was submitted to the authority; after the end of its period, not in the future.'),
        reference: z.string().min(1).max(200).optional().describe('The reference the authority gave, if any.'),
      }),
      output: filingOutput,
      scope: 'filings:write',
      risk: 'irreversible',
      handler: async (input, context) => {
        const repository = filings(context);
        // First: from here until the unit of work ends no entry can be posted into this organization's ledger.
        await repository.lockLedger();
        const filing = await checkSubmittable(input, context, countries, { lock: true });
        return toFilingOutput(
          await repository.markSubmitted(filing.id, {
            submittedOn: input.submittedOn,
            reference: input.reference,
            actor: { type: context.actor.type, id: context.actor.id },
          }),
        );
      },
      // Read-only: what would be locked. Throws when marking would fail.
      preview: async (input, context) => {
        const filing = await checkSubmittable(input, context, countries, { lock: false });
        const form = countries.get((await organizationOf(context)).country).forms.versions(filing.periodStart).find((version) => version.formKey === filing.formKey && version.version === filing.formVersion);
        return {
          wouldSubmit: { ...toFilingOutput(filing), ...(form !== undefined && formStatusOf(form)) },
          submittedOn: input.submittedOn,
          figuresUnchangedSincePrepared: true,
          locksPeriod: { from: filing.periodStart, to: filing.periodEnd },
          summary: filing.summary,
          lines: filing.lines.filter((line) => line.amount !== 0).map(({ lineKey, amount }) => ({ lineKey, amount })),
        };
      },
    }),
  );

  registry.register(
    defineCommand({
      name: 'vat_return.start_correction',
      description:
        'Supersede a submitted filing so that its period can change again: entries can be posted and reversed there, and the next ' +
        'vat_return.prepare for the period records that it corrects this filing. The superseded filing and its figures stay stored. ' +
        'Irreversible: needs a human when called by an agent.',
      input: z.object({ filingId: id }),
      output: filingOutput,
      scope: 'filings:write',
      risk: 'irreversible',
      handler: async ({ filingId }, context) => {
        const repository = filings(context);
        await repository.lockLedger();
        const filing = await repository.get(filingId, { forUpdate: true });
        if (filing === undefined) throw new VatReturnError('filing_not_found', `No filing ${filingId}.`);
        if (filing.status !== 'submitted') throw new VatReturnError('filing_wrong_status', `The filing is ${filing.status}; only a submitted filing can be corrected.`);
        assertNotExternal(filing);
        return toFilingOutput(await repository.supersede(filingId));
      },
      preview: async ({ filingId }, context) => {
        const filing = await filings(context).get(filingId);
        if (filing === undefined) throw new VatReturnError('filing_not_found', `No filing ${filingId}.`);
        if (filing.status !== 'submitted') throw new VatReturnError('filing_wrong_status', `The filing is ${filing.status}; only a submitted filing can be corrected.`);
        assertNotExternal(filing);
        return { wouldSupersede: toFilingOutput(filing), unlocksPeriod: { from: filing.periodStart, to: filing.periodEnd } };
      },
    }),
  );

  registry.register(
    defineCommand({
      name: 'vat_return.record_external',
      description:
        'Record that the return of a calendar month or quarter was already filed in another system (the old system of an import). ' +
        'MARIE stores it as a submitted filing without lines and without figures, trusts your word, and locks the period like any submitted ' +
        'filing: no entry with a tax line can be posted or reversed there. MARIE then computes no figures, prepares no filing, exports nothing ' +
        'and starts no correction for that period. Refused when a prepared or submitted filing covers any day of the period, and for periods ' +
        'the country module does not know. Irreversible in the sense of vat_return.mark_submitted: needs a human when called by an agent; ' +
        'a wrong record is withdrawn with vat_return.withdraw_external. Nothing is sent to an authority.',
      input: recordExternalInput,
      output: filingOutput,
      scope: 'filings:write',
      risk: 'irreversible',
      handler: async (input, context) => {
        const repository = filings(context);
        // First: from here until the unit of work ends no entry can be posted into this organization's ledger.
        await repository.lockLedger();
        const { form, dates } = await checkRecordable(input, context, countries);
        return toFilingOutput(
          await repository.createExternal({
            formKey: form.formKey,
            formVersion: form.version,
            periodKind: input.period.kind,
            periodStart: dates.from,
            periodEnd: dates.to,
            submittedOn: input.submittedOn,
            reference: input.reference,
            note: input.note,
            actor: { type: context.actor.type, id: context.actor.id },
          }),
        );
      },
      // Read-only: what would be locked. Throws when recording would fail.
      preview: async (input, context) => {
        const { form, dates } = await checkRecordable(input, context, countries);
        return {
          wouldRecord: { formKey: form.formKey, formVersion: form.version, ...formStatusOf(form), period: { kind: input.period.kind, from: dates.from, to: dates.to } },
          submittedOn: input.submittedOn,
          reference: input.reference ?? null,
          note: input.note ?? null,
          figures: 'none: MARIE does not know what was filed',
          locksPeriod: { from: dates.from, to: dates.to },
        };
      },
    }),
  );

  registry.register(
    defineCommand({
      name: 'vat_return.withdraw_external',
      description:
        'Withdraw the record of a period that was recorded as filed in another system, because it was wrong. The record stays stored with the reason; ' +
        'afterwards the period is ordinary again and unlocked. Works only on such a record, never on a filing of MARIE (that is corrected with ' +
        'vat_return.start_correction). Irreversible: needs a human when called by an agent.',
      input: z.object({ filingId: id, reason: z.string().min(1).max(2000).describe('Why the record is withdrawn.') }),
      output: filingOutput,
      scope: 'filings:write',
      risk: 'irreversible',
      approvalReasonField: 'reason',
      handler: async ({ filingId, reason }, context) => {
        const repository = filings(context);
        await repository.lockLedger();
        const filing = await repository.get(filingId, { forUpdate: true });
        assertWithdrawable(filing, filingId);
        return toFilingOutput(await repository.withdrawExternal(filingId, reason));
      },
      preview: async ({ filingId, reason }, context) => {
        const filing = await filings(context).get(filingId);
        assertWithdrawable(filing, filingId);
        return { wouldWithdraw: toFilingOutput(filing), reason, unlocksPeriod: { from: filing.periodStart, to: filing.periodEnd } };
      },
    }),
  );

  registry.register(
    defineCommand({
      name: 'vat_return.list',
      description: 'List stored VAT return filings without their lines, oldest first. Filter by status, form or by the days the period overlaps; page with afterId.',
      input: z.object({
        status: z.enum(['prepared', 'submitted', 'superseded', 'discarded']).optional(),
        formKey: z.string().optional(),
        from: isoDate.optional(),
        to: isoDate.optional(),
        limit: z.int().min(1).max(200).default(50),
        afterId: id.optional(),
      }),
      output: z.object({ filings: z.array(filingOutput), nextAfterId: id.nullable() }),
      scope: 'ledger:read',
      risk: 'read',
      handler: async (input, context) => {
        const found = await filings(context).list({
          limit: input.limit,
          ...(input.status !== undefined && { status: input.status }),
          ...(input.formKey !== undefined && { formKey: input.formKey }),
          ...(input.from !== undefined && { from: input.from }),
          ...(input.to !== undefined && { to: input.to }),
          ...(input.afterId !== undefined && { afterId: input.afterId }),
        });
        return { filings: found.map(toFilingOutput), nextAfterId: found.length === input.limit ? (found.at(-1)?.id ?? null) : null };
      },
    }),
  );

  registry.register(
    defineCommand({
      name: 'vat_return.get',
      description: 'Get one stored filing with its lines and, for every figure, the journal lines behind it, exactly as they were when it was prepared.',
      input: z.object({ filingId: id }),
      output: filingDetailOutput,
      scope: 'ledger:read',
      risk: 'read',
      handler: async ({ filingId }, context) => {
        const filing = await filings(context).get(filingId);
        if (filing === undefined) throw new VatReturnError('filing_not_found', `No filing ${filingId}.`);
        return toFilingDetailOutput(await withWording(filing, context, countries));
      },
    }),
  );
}
