/**
 * The handover package (ADR-0048 section 7): `handover.preview` says what a package of a period would hold, and the one audit
 * event of a download is written by the HTTP route `GET /api/handover-package` itself before the first byte leaves (there is no command for it:
 * a command would let any caller with the scope write invented events). The scope `handover:export` is held by the
 * owner, members and both advisor roles (a fixed addition, see catalog.ts) and never by an agent.
 */
import { defineCommand, DomainError, type CommandRegistry, type CountryRegistry } from '@marie/core';
import { z } from 'zod';
import { handoverBusy, handoverSlots, type HandoverSlots } from './limit.js';
import { buildPlan, MAX_HANDOVER_YEARS, yearsOf } from './plan.js';

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/u, 'Dates are written YYYY-MM-DD.');

function isRealDate(value: string): boolean {
  const date = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

/** Checks a period: real dates, `from` not after `to`, years from 1990 to 2100, at most `MAX_HANDOVER_YEARS` calendar years. */
export function checkRange(from: string, to: string): void {
  if (!isRealDate(from) || !isRealDate(to)) throw new DomainError('invalid_range', 'The dates must be real dates written YYYY-MM-DD.');
  if (from > to) throw new DomainError('invalid_range', 'The start of the period is after its end.');
  if (Number(from.slice(0, 4)) < 1990 || Number(to.slice(0, 4)) > 2100) throw new DomainError('invalid_range', 'The period must lie between 1990 and 2100.');
  if (yearsOf({ from, to }).length > MAX_HANDOVER_YEARS) throw new DomainError('range_too_long', `A package covers at most ${MAX_HANDOVER_YEARS} calendar years.`);
}

const nonNegative = z.int().min(0);
export const countsOutput = z.object({
  entries: nonNegative,
  entryLines: nonNegative,
  accounts: nonNegative,
  receipts: nonNegative,
  invoices: nonNegative,
  openItems: nonNegative,
  vatReturns: nonNegative,
  assets: nonNegative,
  privateRows: nonNegative,
  inquiryPosts: nonNegative,
  statements: nonNegative,
});
const documentsOutput = z.object({ count: nonNegative, bytes: nonNegative });

export function registerHandoverCommands(registry: CommandRegistry, countries: CountryRegistry, options: { readonly version?: string | undefined; readonly slots?: HandoverSlots } = {}): void {
  registry.register(
    defineCommand({
      name: 'handover.preview',
      description:
        'What the handover package of a period would hold (ADR-0048 section 7): the number of rows per table, the number and total size of the document files, the number of files in the archive, ' +
        'and notes with a code and a count (receipts of the period still in review or ready but not booked, draft entries dated in the period, VAT periods without a submitted return, ' +
        'inquiries not done about things of the period, assets whose depreciation of a year is not posted). The notes inform; nothing blocks the download. ' +
        'The download itself is GET /api/handover-package?from=YYYY-MM-DD&to=YYYY-MM-DD (a ZIP; for people only). Refused with invalid_range and range_too_long, with handover_busy when two packages are being made already, and with handover_file_missing when a stored file is gone.',
      input: z.object({ from: isoDate, to: isoDate }),
      output: z.object({
        from: isoDate,
        to: isoDate,
        counts: countsOutput,
        documents: documentsOutput,
        files: nonNegative,
        notes: z.array(z.object({ code: z.string(), count: nonNegative })),
        fileList: z.array(z.object({ path: z.string(), description: z.string() })),
      }),
      scope: 'handover:export',
      risk: 'read',
      actors: ['user'],
      handler: async ({ from, to }, context) => {
        checkRange(from, to);
        // The plan holds a lot in memory while it is made: only a few at once (this and the download share the places).
        const release = (options.slots ?? handoverSlots).tryAcquire();
        if (release === undefined) throw handoverBusy();
        let plan;
        try {
          plan = await buildPlan(context, { registry, countries, version: options.version }, { from, to }, { preview: true });
        } finally {
          release();
        }
        return { from, to, counts: plan.counts, documents: plan.documents, files: plan.entries.length, notes: [...plan.notes], fileList: [...plan.fileList] };
      },
    }),
  );
}
