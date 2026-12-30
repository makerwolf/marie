/**
 * Receipt series (docs/adr/0043, 0044; migrations 0068, 0069). A series is the template of a recurring bill: a grid of periods (first period and
 * an interval in whole months), a kind (one document per period, or one document for all periods) and versions of what a receipt holds, valid
 * from a date. Receipts of the periods are made from it: by the job of the server on the due day, or by hand with `receipt_series.create_receipt`.
 *
 * A series of another system (`receipt_series.import`) has no kind and no template and makes nothing until a person gives it both; receipts of
 * an import join it with `receipt_series.import_link`. Creating or changing a series or its template is irreversible for an agent (it waits for a
 * person, as `organization_profile.set` does): a template makes receipts every period.
 */
import { defineCommand, type CommandRegistry, type CountryRegistry, type HandlerContext } from '@marie/core';
import { FILE_STORE, base64Length, checkUpload, decodeBase64, encodeBase64, sanitizeFileName, sha256Hex } from '@marie/files';
import { IMPORT_STORE, LEDGER_STORE, organizationOf } from '@marie/ledger';
import { z } from 'zod';
import { prepareImportedFile } from './commands-booking.js';
import {
  assertEditable,
  currency,
  fileOutput,
  id,
  isoDate,
  minorUnits,
  paymentHints,
  receiptWithStateOutput,
  redactReceiptForAudit,
  repository,
  requireReceipt,
  retainUntilSafe,
  seriesOutput,
  seriesVersionOutput,
  status,
  toDetailWithState,
  today,
} from './commands-shared.js';
import { readSeriesFile } from './file-content.js';
import {
  ReceiptError,
  SERIES_KINDS,
  type FileRecord,
  type FileSource,
  type NewFileRecord,
  type NewSeriesVersion,
  type PaymentHints,
  type ReceiptDetail,
  type ReceiptPatch,
  type ReceiptSeriesDetail,
  type ReceiptSeriesRecord,
  type SeriesVersionLine,
  documentLines,
} from './repository.js';
import { computeSeriesHints, HINT_ITEMS_PER_KIND, type HintSeries } from './series-hints.js';
import { addDays, isOnGrid, nextPeriodAfter, seriesPeriodList, versionFor, type SeriesGrid } from './series-periods.js';

/**
 * The reason stored on the empty receipt of a series that a captured receipt replaced (`receipt_series.assign_receipt`). A fixed English text, as every
 * stored reason is (the field holds what a person or a command wrote; there are no reason codes); the web app shows its own sentence for exactly this text.
 */
export const REPLACED_BY_DOCUMENT_REASON = 'replaced by an uploaded document';

const sourceSystem = z.string().regex(/^[a-z][a-z0-9_]{0,39}$/);
const sourceKind = z.string().regex(/^[a-z][a-z0-9_]{0,39}$/);

const intervalMonths = z.int().min(1).max(1200);
const kindInput = z.enum(SERIES_KINDS);

const templateLine = z.object({
  description: z.string().min(1).max(300),
  /** The category: an expense account. */
  accountId: id.nullable().default(null),
  taxCodeKey: z.string().min(1).max(100).nullable().default(null),
  /** Net amount of the line as a receipt of the period holds it, minor units. */
  net: minorUnits,
  tax: minorUnits.default(0),
});

/** The template of a series that an import brings in running: valid from the first period; lines name the account of the organization. */
const importedTemplate = z.object({
  supplierName: z.string().min(1).max(300).nullable(),
  supplierVatId: z.string().min(1).max(50).nullable(),
  currency,
  paymentHints: paymentHints.default({}),
  dueDays: z.int().min(0).max(3650).default(0),
  lines: z.array(templateLine).min(1).max(100),
});

const documentInput = z.object({ fileName: z.string().min(1).max(1000), contentBase64: z.string().min(1) });

/** Whole-template fields; each one of them is optional where `fromReceiptId` fills what is left out. */
const templateFields = {
  supplierName: z.string().min(1).max(300).nullable().optional(),
  supplierVatId: z.string().min(1).max(50).nullable().optional(),
  currency: currency.optional(),
  paymentHints: paymentHints.optional(),
  /** Days from the period to the due date of its receipt (default 0, or what the receipt that the series is made from had). */
  dueDays: z.int().min(0).max(3650).optional(),
  lines: z.array(templateLine).max(100).optional(),
};

const periodStateOutput = z.object({
  period: isoDate,
  state: z.enum(['receipt', 'open', 'upcoming', 'no_template']),
  receipt: z
    .object({
      id,
      status,
      /** The receipt has a document. */
      hasFile: z.boolean(),
      /** A captured receipt may take this period (`receipt_series.assign_receipt`): the receipt was made by the series, has no file, no booking and no booking draft. */
      replaceable: z.boolean(),
    })
    .optional(),
});

const seriesDetailOutput = seriesOutput.extend({
  /** The document of an imported series (a contract); a made series keeps its documents with the versions. */
  file: fileOutput.nullable(),
  versions: z.array(seriesVersionOutput),
  /** Every period of the grid from the first one up to today, and the next one. Empty without kind and first period. */
  periods: z.array(periodStateOutput),
  /** All receipts that name the series, the imported ones too (they have no `seriesPeriod`). */
  receipts: z.array(z.object({ id, issueDate: isoDate.nullable(), grossTotal: minorUnits.nullable(), currency: currency.nullable(), status, seriesPeriod: isoDate.nullable(), hasFile: z.boolean() })),
});

const toFileOutput = (file: FileRecord): z.output<typeof fileOutput> =>
  fileOutput.parse({ id: file.id, sha256: file.sha256, size: file.size, mimeType: file.mimeType, originalName: file.originalName, source: file.source, retainUntil: file.retainUntil, createdAt: file.createdAt });

const isRunning = (series: ReceiptSeriesRecord, now: string): boolean =>
  series.kind !== null && series.firstPeriod !== null && series.versionCount > 0 && (series.endDate === null || series.endDate >= now);

const toSeriesOutput = (series: ReceiptSeriesRecord, now: string): z.output<typeof seriesOutput> =>
  seriesOutput.parse({ ...series, running: isRunning(series, now) });

/** The grid of a series, when it has one (a kind and a first period). */
function gridOf(series: ReceiptSeriesRecord): SeriesGrid | undefined {
  if (series.kind === null || series.firstPeriod === null) return undefined;
  return { firstPeriod: series.firstPeriod, intervalMonths: series.intervalMonths, endDate: series.endDate };
}

function toDetailOutput(series: ReceiptSeriesDetail, now: string): z.output<typeof seriesDetailOutput> {
  const grid = gridOf(series);
  const taken = new Map<string, { id: string; status: ReceiptDetail['status']; hasFile: boolean; replaceable: boolean }>();
  for (const receipt of series.receipts) {
    if (receipt.seriesPeriod === null) continue;
    // a period can have two receipts, a rejected one and one that is not: the one that is not rejected stands for it
    const known = taken.get(receipt.seriesPeriod);
    if (known !== undefined && !(known.status === 'rejected' && receipt.status !== 'rejected')) continue;
    taken.set(receipt.seriesPeriod, { id: receipt.id, status: receipt.status, hasFile: receipt.hasFile, replaceable: isReplaceable(receipt) });
  }
  return seriesDetailOutput.parse({
    ...toSeriesOutput(series, now),
    file: series.file === null ? null : toFileOutput(series.file),
    versions: series.versions.map((version) => ({ ...version, hasFile: version.file !== null, file: version.file === null ? null : toFileOutput(version.file) })),
    periods: grid === undefined ? [] : seriesPeriodList(grid, now, series.versions, taken),
    receipts: series.receipts.map(({ origin: _origin, hasEntry: _hasEntry, ...receipt }) => receipt),
  });
}

/** What a captured receipt may replace: the empty receipt a series made (no file, no booking, no booking draft) that nobody has booked or set aside. */
const isReplaceable = (receipt: { origin: string; hasFile: boolean; hasEntry: boolean; status: ReceiptDetail['status'] }): boolean =>
  receipt.origin === 'series' && !receipt.hasFile && !receipt.hasEntry && (receipt.status === 'inbox' || receipt.status === 'needs_review' || receipt.status === 'ready');

async function requireSeries(context: HandlerContext, seriesId: string): Promise<ReceiptSeriesDetail> {
  const series = await repository(context).getSeries(seriesId);
  if (series === undefined) throw new ReceiptError('not_found', `No receipt series ${seriesId}.`);
  return series;
}

/** The expense accounts a template names must exist and be usable, as the lines of a receipt must. */
async function checkTemplateLines(context: HandlerContext, lines: ReadonlyArray<{ accountId: string | null }>): Promise<void> {
  if (!lines.some((line) => line.accountId !== null)) return;
  const accounts = await context.tx.get(LEDGER_STORE).listAccounts({ activeOnly: false });
  lines.forEach((line, index) => {
    if (line.accountId === null) return;
    const account = accounts.find((candidate) => candidate.id === line.accountId);
    if (account === undefined) throw new ReceiptError('unknown_account', `Line ${index + 1}: no account ${line.accountId}.`);
    if (!account.active) throw new ReceiptError('inactive_account', `Line ${index + 1}: account ${account.key} is archived.`);
    if (account.kind !== 'expense') throw new ReceiptError('invalid_input', `Line ${index + 1}: account ${account.key} is ${account.kind}; a template line needs an expense category.`);
  });
}

/** A document that a template version holds (a contract, a prescription): checked by its content, stored like the file of a captured receipt, kept as long as the receipt it relates to must be. */
async function prepareVersionFile(
  context: HandlerContext,
  countries: CountryRegistry,
  maxFileBytes: number,
  given: z.output<typeof documentInput> | undefined,
  relatesTo: string,
): Promise<NewFileRecord | undefined> {
  if (given === undefined) return undefined;
  const bytes = decodeBase64(given.contentBase64, maxFileBytes);
  const mimeType = checkUpload(bytes, { maxBytes: maxFileBytes });
  const organization = await organizationOf(context);
  const blob = await context.tx.get(FILE_STORE).put(context.organizationId, bytes);
  const source: FileSource = context.channel === 'mcp' ? 'mcp' : context.channel === 'mail' ? 'mail' : 'upload';
  return {
    sha256: blob.sha256,
    size: blob.size,
    mimeType,
    originalName: sanitizeFileName(given.fileName),
    storageKey: blob.storageKey,
    source,
    retainUntil: retainUntilSafe(countries, organization.country, relatesTo, today(context)),
  };
}

const withoutBytes = <T extends { file?: z.output<typeof documentInput> | undefined }>(input: T) => {
  const { file, ...rest } = input;
  const bytes = file === undefined ? undefined : Buffer.from(file.contentBase64, 'base64');
  return { ...rest, file: file === undefined || bytes === undefined ? null : { fileName: file.fileName, size: bytes.length, sha256: sha256Hex(bytes) } };
};

/**
 * What the audit log keeps of a series template: counts, the currency and the hash of the document, never the supplier, its VAT id,
 * the IBAN and reference of the payment hints, the line texts or the document's file name (all of them can name a person or a bank account).
 */
const auditTemplate = (template: { validFrom?: string | undefined; currency?: string | undefined; dueDays?: number | undefined; lines?: readonly unknown[] | undefined; supplierName?: string | null | undefined; supplierVatId?: string | null | undefined; paymentHints?: object | undefined; file?: z.output<typeof documentInput> | undefined }) => {
  const document = withoutBytes({ file: template.file }).file;
  return {
    validFrom: template.validFrom ?? null,
    currency: template.currency ?? null,
    dueDays: template.dueDays ?? null,
    lineCount: template.lines?.length ?? 0,
    hasSupplier: template.supplierName != null,
    hasVatId: template.supplierVatId != null,
    hasPaymentHints: template.paymentHints !== undefined && Object.keys(template.paymentHints).length > 0,
    file: document === null ? null : { size: document.size, sha256: document.sha256 },
  };
};

/** The series as the audit log keeps it: ids, the grid and counts; no name, description, supplier, versions or receipts. */
const auditSeries = (output: { id: string; kind: string | null; intervalMonths: number; firstPeriod: string | null; endDate: string | null; origin: string; versionCount: number; receiptCount: number; running: boolean }) => ({
  id: output.id,
  kind: output.kind,
  intervalMonths: output.intervalMonths,
  firstPeriod: output.firstPeriod,
  endDate: output.endDate,
  origin: output.origin,
  versionCount: output.versionCount,
  receiptCount: output.receiptCount,
  running: output.running,
});

/** What a template of a made series needs once the fields are put together (from the input, and from the receipt it is made from). */
interface TemplateDraft {
  readonly supplierName: string | null;
  readonly supplierVatId: string | null;
  readonly currency: string;
  readonly paymentHints: PaymentHints;
  readonly dueDays: number;
  readonly lines: ReadonlyArray<Omit<SeriesVersionLine, 'position'>>;
}

function daysBetween(from: string, to: string): number {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);
}

function resolveTemplate(fields: { supplierName?: string | null | undefined; supplierVatId?: string | null | undefined; currency?: string | undefined; paymentHints?: PaymentHints | undefined; dueDays?: number | undefined; lines?: ReadonlyArray<z.output<typeof templateLine>> | undefined }, from: ReceiptDetail | undefined): TemplateDraft {
  const lines =
    fields.lines !== undefined && fields.lines.length > 0
      ? fields.lines.map((line) => ({ description: line.description, accountId: line.accountId, taxCodeKey: line.taxCodeKey, net: line.net, tax: line.tax }))
      : documentLines(from?.lines ?? []).map((line) => ({ description: line.description, accountId: line.accountId, taxCodeKey: line.taxCodeKey, net: line.net, tax: line.tax }));
  if (lines.length === 0) throw new ReceiptError('invalid_input', 'The template needs at least one line (give lines, or the receipt it is made from must have some).');
  const currencyCode = fields.currency ?? from?.currency ?? undefined;
  if (currencyCode === undefined) throw new ReceiptError('invalid_input', 'The template needs a currency (give one, or the receipt it is made from must have one).');
  // What a receipt says about itself (that it was paid already) is not part of what the next one holds.
  const hintsFromReceipt: PaymentHints | undefined = from === undefined ? undefined : Object.fromEntries(Object.entries(from.paymentHints).filter(([key]) => key !== 'alreadyPaid'));
  const dueFromReceipt = from?.issueDate != null && from.dueDate != null ? Math.max(0, daysBetween(from.issueDate, from.dueDate)) : 0;
  return {
    supplierName: fields.supplierName !== undefined ? fields.supplierName : (from?.supplierName ?? null),
    supplierVatId: fields.supplierVatId !== undefined ? fields.supplierVatId : (from?.supplierVatId ?? null),
    currency: currencyCode,
    paymentHints: fields.paymentHints ?? hintsFromReceipt ?? {},
    dueDays: fields.dueDays ?? dueFromReceipt,
    lines,
  };
}

/** The hints on a day: every series, every receipt with a period. Used by `receipt_series.hints` and by the overview (counts). */
export async function seriesHintsOf(context: HandlerContext, on: string): Promise<ReturnType<typeof computeSeriesHints>> {
  const repo = repository(context);
  const series: HintSeries[] = [];
  let afterId: string | undefined;
  for (;;) {
    const page = await repo.listSeries({ limit: 200, ...(afterId !== undefined && { afterId }) });
    for (const row of page) series.push({ id: row.id, name: row.name, kind: row.kind, running: isRunning(row, on) });
    if (page.length < 200) break;
    afterId = page[page.length - 1]?.id;
  }
  return computeSeriesHints(on, series, await repo.listSeriesPeriodReceipts());
}

export function registerReceiptSeriesCommands(registry: CommandRegistry, countries: CountryRegistry, maxFileBytes: number): void {
  const fileField = documentInput.extend({ contentBase64: z.string().min(1).max(base64Length(maxFileBytes)) });

  registry.register(
    defineCommand({
      name: 'receipt_series.import',
      description:
        'Import the template of a recurring bill of another system as a receipt series: its name, supplier, description, interval in whole months, start and end, and the document of the template ' +
        '(a contract), stored once and never changed. A series is no receipt and books nothing; the receipts made from it are linked with receipt_series.import_link. ' +
        'Without `kind`, `firstPeriod` and `template` the series has no kind and no template: it makes nothing until receipt_series.set_template and receipt_series.update (kind, firstPeriod) give it both. ' +
        'A series the old system still ran gives all three (never one or two): it is written with its kind, its first period and one template version valid from the first period in the same transaction, and from then on the job makes its receipts. ' +
        'If the source record was imported before, nothing changes and the existing series is returned (created: false); only an existing series that has no kind and no template yet is completed by a call that gives all three (templateSet: true), one that has either is never changed. The file is stored like the file of an imported receipt (same checks, retention by the country module for the date `relatesTo`; ' +
        'where the module cannot answer, the file keeps the period of today and the result says so, retentionBasis capture_date). Bytes that belong to a receipt or another series already are not stored twice: the series has no file (fileShared).',
      input: z
        .object({
          runId: id.optional(),
          sourceSystem,
          sourceKind,
          sourceId: z.string().min(1).max(200),
          name: z.string().min(1).max(300),
          supplierName: z.string().min(1).max(300).nullable(),
          description: z.string().min(1).max(2000).nullable(),
          /** Whole months between two receipts: 1 for monthly, 12 for yearly. */
          intervalMonths,
          startDate: isoDate,
          endDate: isoDate.nullable(),
          /** The date the record relates to, for the retention period of the file: the latest of the series' own dates and its receipts. */
          relatesTo: isoDate,
          file: fileField.optional(),
          /** A series that keeps recurring: kind, first period and template come together. */
          kind: kindInput.optional(),
          firstPeriod: isoDate.optional(),
          template: importedTemplate.optional(),
        })
        .refine((value) => (value.kind === undefined) === (value.firstPeriod === undefined) && (value.kind === undefined) === (value.template === undefined), {
          message: 'Give kind, firstPeriod and template together, or none of them.',
        }),
      output: z.object({
        id,
        /** False when the source record was imported before. */
        created: z.boolean(),
        /** True when the call gave the series its kind, first period and template (a new series, or an existing one that had none). */
        templateSet: z.boolean(),
        fileStored: z.boolean(),
        fileShared: z.boolean(),
        retentionBasis: z.enum(['record_date', 'capture_date']).nullable(),
        retentionExpired: z.boolean(),
      }),
      scope: 'import:write',
      risk: 'irreversible',
      auditInput: (input) => ({
        runId: input.runId ?? null,
        sourceSystem: input.sourceSystem,
        sourceKind: input.sourceKind,
        sourceId: input.sourceId,
        intervalMonths: input.intervalMonths,
        startDate: input.startDate,
        endDate: input.endDate,
        relatesTo: input.relatesTo,
        kind: input.kind ?? null,
        firstPeriod: input.firstPeriod ?? null,
        template: input.template === undefined ? null : auditTemplate(input.template),
        file: auditTemplate({ file: input.file }).file,
      }),
      handler: async (input, context) => {
        const imports = context.tx.get(IMPORT_STORE);
        const repo = repository(context);
        const running = input.kind !== undefined && input.firstPeriod !== undefined && input.template !== undefined ? { kind: input.kind, firstPeriod: input.firstPeriod, template: input.template } : undefined;
        const versionOf = (given: NonNullable<typeof running>): NewSeriesVersion => ({
          validFrom: given.firstPeriod,
          supplierName: given.template.supplierName,
          supplierVatId: given.template.supplierVatId,
          currency: given.template.currency,
          paymentHints: given.template.paymentHints,
          dueDays: given.template.dueDays,
          lines: given.template.lines.map((line) => ({ description: line.description, accountId: line.accountId, taxCodeKey: line.taxCodeKey, net: line.net, tax: line.tax })),
        });
        const existing = await imports.findReference(input);
        if (existing !== undefined) {
          // an earlier run made it without a kind and a template: the call completes it; one that has either is never changed
          let templateSet = false;
          if (running !== undefined) {
            await repo.lockSeries(existing.targetId);
            const series = await repo.getSeries(existing.targetId);
            if (series !== undefined && series.kind === null && series.versions.length === 0) {
              if (series.endDate !== null && series.endDate < running.firstPeriod) throw new ReceiptError('invalid_input', 'endDate is before firstPeriod.');
              await checkTemplateLines(context, running.template.lines);
              await repo.updateSeries(series.id, { kind: running.kind, firstPeriod: running.firstPeriod });
              await repo.addSeriesVersion(series.id, versionOf(running));
              templateSet = true;
            }
          }
          return { id: existing.targetId, created: false, templateSet, fileStored: false, fileShared: false, retentionBasis: null, retentionExpired: false };
        }
        if (input.endDate !== null && input.endDate < input.startDate) throw new ReceiptError('invalid_input', 'endDate is before startDate.');
        if (running !== undefined) {
          if (input.endDate !== null && input.endDate < running.firstPeriod) throw new ReceiptError('invalid_input', 'endDate is before firstPeriod.');
          await checkTemplateLines(context, running.template.lines);
        }
        const { file, retentionBasis, retentionExpired } = await prepareImportedFile(context, countries, maxFileBytes, input.file, input.relatesTo);
        const { series, fileShared } = await repo.createImportedSeries({
          name: input.name,
          supplierName: input.supplierName,
          description: input.description,
          intervalMonths: input.intervalMonths,
          startDate: input.startDate,
          endDate: input.endDate,
          ...(file !== undefined && { file }),
          ...(running !== undefined && { kind: running.kind, firstPeriod: running.firstPeriod }),
        });
        if (running !== undefined) await repo.addSeriesVersion(series.id, versionOf(running));
        await imports.addReference({
          sourceSystem: input.sourceSystem,
          sourceKind: input.sourceKind,
          sourceId: input.sourceId,
          targetType: 'receipt_series',
          targetId: series.id,
          importRunId: input.runId ?? null,
        });
        const fileStored = file !== undefined && !fileShared;
        return { id: series.id, created: true, templateSet: running !== undefined, fileStored, fileShared, retentionBasis: fileStored ? retentionBasis : null, retentionExpired: fileStored && retentionExpired };
      },
    }),
  );

  registry.register(
    defineCommand({
      name: 'receipt_series.import_link',
      description:
        'Make a receipt that an import brought in a member of a receipt series that an import brought in (the voucher the old system made from its recurring template). ' +
        'Works on a receipt in any status, a frozen (imported) or a booked one too: nothing else about the receipt changes. A second call for the same pair changes nothing and answers created: false. ' +
        'Refused: a receipt or series that does not exist (not_found), a receipt that belongs to another series or that no import made (invalid_input).',
      input: z.object({ runId: id.optional(), seriesId: id, receiptId: id }),
      output: z.object({ seriesId: id, receiptId: id, created: z.boolean() }),
      scope: 'import:write',
      risk: 'irreversible',
      handler: async (input, context) => {
        const repo = repository(context);
        await repo.lockForUpdate(input.receiptId);
        const receipt = await repo.get(input.receiptId);
        if (receipt !== undefined && receipt.origin !== 'import') throw new ReceiptError('invalid_input', 'Only a receipt that an import made joins a receipt series with this command.');
        if (receipt?.direction === 'income') throw new ReceiptError('direction_not_for_series', 'A receipt series makes and takes expense receipts only; this receipt is an income receipt.');
        const joined = await repo.joinSeries(input.receiptId, input.seriesId);
        return { seriesId: input.seriesId, receiptId: input.receiptId, created: joined === 'joined' };
      },
    }),
  );

  registry.register(
    defineCommand({
      name: 'receipt_series.create',
      description:
        'Make a receipt series: the template of a recurring bill, from which a receipt is made for every period (rent, insurance, leasing, a subscription). ' +
        'kind per_period: every period has its own document (a monthly invoice of a provider), its receipt waits for the file; kind standing: one document for all periods ' +
        '(a contract, a prescription) given as `template.file`. The periods are firstPeriod + n × intervalMonths, keeping the day of the month of firstPeriod (clamped to the end of a short month); ' +
        'none after endDate. The first template version is valid from `template.validFrom` (default: firstPeriod) and holds supplier, VAT id, currency, payment hints (IBAN, reference), dueDays and lines. ' +
        '`fromReceiptId`: that receipt (any status, booked too) joins the series, and what the template leaves out (supplier, currency, payment hints, lines, due days) is taken from it. ' +
        'From then on the server makes the receipt of every period on its day, and catches up days it was off; periods before firstPeriod are never made. Receipts are made in needs_review, without a file, and never booked. ' +
        'An agent\'s call waits for a person.',
      input: z.object({
        name: z.string().min(1).max(300),
        description: z.string().min(1).max(2000).nullable().default(null),
        kind: kindInput,
        intervalMonths,
        /** The first period the series makes a receipt for. Choose the next one to let earlier periods be; a past date makes the job catch up (at most 24 receipts per run). */
        firstPeriod: isoDate,
        endDate: isoDate.nullable().default(null),
        template: z
          .object({
            /** The version holds from this date on; default firstPeriod. */
            validFrom: isoDate.optional(),
            ...templateFields,
            /** The document of the first version: the contract or prescription (kind standing), or a sample. */
            file: fileField.optional(),
          })
          .default({}),
        fromReceiptId: id.optional(),
      }),
      output: seriesDetailOutput.extend({ fileStored: z.boolean(), fileShared: z.boolean() }),
      scope: 'receipts:write',
      risk: 'irreversible',
      auditInput: (input) => ({
        kind: input.kind,
        intervalMonths: input.intervalMonths,
        firstPeriod: input.firstPeriod,
        endDate: input.endDate,
        fromReceiptId: input.fromReceiptId ?? null,
        template: auditTemplate(input.template),
      }),
      auditOutput: (output) => ({ ...auditSeries(output), fileStored: output.fileStored, fileShared: output.fileShared }),
      handler: async (input, context) => {
        const repo = repository(context);
        let from: ReceiptDetail | undefined;
        if (input.fromReceiptId !== undefined) {
          await repo.lockForUpdate(input.fromReceiptId);
          from = await repo.get(input.fromReceiptId);
          if (from === undefined) throw new ReceiptError('not_found', `No receipt ${input.fromReceiptId}.`);
          if (from.series !== null) throw new ReceiptError('invalid_input', 'The receipt belongs to a series already.');
          if (from.direction === 'income') throw new ReceiptError('direction_not_for_series', 'A receipt series makes and takes expense receipts only; this receipt is an income receipt.');
        }
        const { validFrom: givenFrom, file, ...fields } = input.template;
        const draft = resolveTemplate(fields, from);
        await checkTemplateLines(context, draft.lines);
        const startDate = from?.issueDate != null && from.issueDate < input.firstPeriod ? from.issueDate : input.firstPeriod;
        if (input.endDate !== null && input.endDate < input.firstPeriod) throw new ReceiptError('invalid_input', 'endDate is before firstPeriod.');
        const validFrom = givenFrom ?? input.firstPeriod;
        const storedFile = await prepareVersionFile(context, countries, maxFileBytes, file, validFrom);

        const series = await repo.createSeries({
          name: input.name,
          description: input.description,
          supplierName: draft.supplierName,
          kind: input.kind,
          intervalMonths: input.intervalMonths,
          startDate,
          firstPeriod: input.firstPeriod,
          endDate: input.endDate,
        });
        const { fileShared } = await repo.addSeriesVersion(series.id, { validFrom, ...draft, ...(storedFile !== undefined && { file: storedFile }) });
        if (from !== undefined) await repo.joinSeries(from.id, series.id);
        const now = today(context);
        return { ...toDetailOutput(await requireSeries(context, series.id), now), fileStored: storedFile !== undefined && !fileShared, fileShared };
      },
    }),
  );

  registry.register(
    defineCommand({
      name: 'receipt_series.update',
      description:
        'Change a receipt series: name, description, supplier name, endDate (null: no end; a date ends the series, no period after it is made) and, for a series without receipts of its periods, ' +
        'kind and firstPeriod (the way an imported series gets both; with a template it then starts making receipts). kind and firstPeriod are refused with series_started once a receipt of a period exists; ' +
        'endDate is refused when a receipt exists for a later period. Receipts that exist stay as they are. An agent\'s call waits for a person.',
      input: z
        .object({
          id,
          name: z.string().min(1).max(300).optional(),
          description: z.string().min(1).max(2000).nullable().optional(),
          supplierName: z.string().min(1).max(300).nullable().optional(),
          endDate: isoDate.nullable().optional(),
          kind: kindInput.optional(),
          firstPeriod: isoDate.optional(),
        })
        .refine((value) => Object.keys(value).some((key) => key !== 'id'), { message: 'Give at least one field to change.' }),
      output: seriesDetailOutput,
      scope: 'receipts:write',
      risk: 'irreversible',
      // Name, description and supplier name are free text: the log keeps which fields were changed and the grid values.
      auditInput: ({ id: seriesId, ...patch }) => ({ id: seriesId, changed: Object.keys(patch).sort(), kind: patch.kind ?? null, firstPeriod: patch.firstPeriod ?? null, endDate: patch.endDate ?? null }),
      auditOutput: auditSeries,
      handler: async ({ id: seriesId, ...patch }, context) => {
        const repo = repository(context);
        await repo.lockSeries(seriesId);
        const series = await requireSeries(context, seriesId);
        const endDate = patch.endDate === undefined ? series.endDate : patch.endDate;
        const firstPeriod = patch.firstPeriod ?? series.firstPeriod;
        if (endDate !== null && endDate < series.startDate) throw new ReceiptError('invalid_input', 'endDate is before startDate.');
        if (endDate !== null && firstPeriod !== null && endDate < firstPeriod) throw new ReceiptError('invalid_input', 'endDate is before firstPeriod.');
        if (endDate !== null && series.receipts.some((receipt) => receipt.seriesPeriod !== null && receipt.seriesPeriod > endDate)) {
          throw new ReceiptError('invalid_input', 'A receipt exists for a period after that end date.');
        }
        await repo.updateSeries(seriesId, patch);
        return toDetailOutput(await requireSeries(context, seriesId), today(context));
      },
    }),
  );

  registry.register(
    defineCommand({
      name: 'receipt_series.set_template',
      description:
        'Add a version of the template of a receipt series, valid from a date: from then on (until the next version) receipts of the periods hold these values. Versions are kept: ' +
        'periods before validFrom keep what held then, and a receipt names the version it was made from. One version per validFrom date (invalid_input otherwise). ' +
        'For a series with one document for all periods, give the new document (the new prescription) as `file`; a new amount or tax rate without a new document is saved. ' +
        'Lines are needed (at least one); the supplier and the rest are as the receipt holds them. An agent\'s call waits for a person.',
      input: z.object({
        seriesId: id,
        validFrom: isoDate,
        supplierName: z.string().min(1).max(300).nullable().default(null),
        supplierVatId: z.string().min(1).max(50).nullable().default(null),
        currency,
        paymentHints: paymentHints.default({}),
        dueDays: z.int().min(0).max(3650).default(0),
        lines: z.array(templateLine).min(1).max(100),
        file: fileField.optional(),
      }),
      output: seriesDetailOutput.extend({ fileStored: z.boolean(), fileShared: z.boolean() }),
      scope: 'receipts:write',
      risk: 'irreversible',
      inverse: 'receipt_series.remove_template_version',
      auditInput: (input) => ({ seriesId: input.seriesId, ...auditTemplate(input) }),
      auditOutput: (output) => ({ ...auditSeries(output), fileStored: output.fileStored, fileShared: output.fileShared }),
      handler: async (input, context) => {
        const repo = repository(context);
        await repo.lockSeries(input.seriesId);
        await requireSeries(context, input.seriesId);
        const lines = input.lines.map((line) => ({ description: line.description, accountId: line.accountId, taxCodeKey: line.taxCodeKey, net: line.net, tax: line.tax }));
        await checkTemplateLines(context, lines);
        const storedFile = await prepareVersionFile(context, countries, maxFileBytes, input.file, input.validFrom);
        const version: NewSeriesVersion = {
          validFrom: input.validFrom,
          supplierName: input.supplierName,
          supplierVatId: input.supplierVatId,
          currency: input.currency,
          paymentHints: input.paymentHints,
          dueDays: input.dueDays,
          lines,
          ...(storedFile !== undefined && { file: storedFile }),
        };
        const { fileShared } = await repo.addSeriesVersion(input.seriesId, version);
        return { ...toDetailOutput(await requireSeries(context, input.seriesId), today(context)), fileStored: storedFile !== undefined && !fileShared, fileShared };
      },
    }),
  );

  registry.register(
    defineCommand({
      name: 'receipt_series.remove_template_version',
      description:
        'Remove a version of the template of a receipt series that no receipt was made from (template_in_use otherwise: a version that a receipt names is kept for good). ' +
        'An agent\'s call waits for a person.',
      input: z.object({ seriesId: id, versionId: id }),
      output: seriesDetailOutput,
      scope: 'receipts:write',
      risk: 'irreversible',
      auditOutput: auditSeries,
      handler: async (input, context) => {
        const repo = repository(context);
        await repo.lockSeries(input.seriesId);
        await requireSeries(context, input.seriesId);
        await repo.removeSeriesVersion(input.seriesId, input.versionId);
        return toDetailOutput(await requireSeries(context, input.seriesId), today(context));
      },
    }),
  );

  registry.register(
    defineCommand({
      name: 'receipt_series.create_receipt',
      description:
        'Make the receipt of one period of a receipt series, as the server does by itself on the due day (use it for a period the server left out). The period must not be in the future.' +
        'The period must be a date of the grid of the series (firstPeriod + n × intervalMonths), not after endDate, and a version of the template must be valid on it (no_template otherwise). ' +
        'The receipt has no file and status needs_review (for both kinds); its values are those of the version valid on the period: supplier, VAT id, currency, payment hints, lines; ' +
        'issue date = the period, due date = the period + dueDays, totals from the lines. If the period has a receipt already (any status, a rejected one too) nothing is made and that receipt is returned (created: false). ' +
        'Refused: period_not_on_grid, period_in_future, no_template (also a series without kind, first period or template).',
      input: z.object({ seriesId: id, period: isoDate }),
      output: z.object({ created: z.boolean(), receipt: receiptWithStateOutput }),
      scope: 'receipts:write',
      risk: 'draft',
      inverse: 'receipt.reject',
      auditOutput: (output) => ({ created: output.created, receipt: redactReceiptForAudit(output.receipt) }),
      handler: async (input, context) => {
        const repo = repository(context);
        await repo.lockSeries(input.seriesId);
        const series = await requireSeries(context, input.seriesId);
        const grid = gridOf(series);
        if (grid === undefined || series.versions.length === 0) throw new ReceiptError('no_template', 'The series has no kind, no first period or no template yet.');
        if (!isOnGrid(grid, input.period)) throw new ReceiptError('period_not_on_grid', `${input.period} is not a period of this series.`);
        if (input.period > today(context)) throw new ReceiptError('period_in_future', `The period ${input.period} has not come yet.`);
        const existing = await repo.getSeriesReceiptForPeriod(input.seriesId, input.period);
        if (existing !== undefined) return { created: false, receipt: await toDetailWithState(context, undefined, existing) };
        const version = versionFor(series.versions, input.period);
        if (version === undefined) throw new ReceiptError('no_template', `No template version of the series is valid on ${input.period}.`);
        const net = version.lines.reduce((sum, line) => sum + line.net, 0);
        const tax = version.lines.reduce((sum, line) => sum + line.tax, 0);
        const receipt = await repo.createSeriesReceipt({
          seriesId: input.seriesId,
          versionId: version.id,
          period: input.period,
          supplierName: version.supplierName,
          supplierVatId: version.supplierVatId,
          currency: version.currency,
          paymentHints: version.paymentHints,
          issueDate: input.period,
          dueDate: addDays(input.period, version.dueDays),
          netTotal: net,
          taxTotal: tax,
          grossTotal: net + tax,
          lines: version.lines.map((line) => ({ description: line.description, accountId: line.accountId, taxCodeKey: line.taxCodeKey, net: line.net, tax: line.tax })),
        });
        // The documents of the series must be kept as long as its latest receipt requires (ADR-0044 point 7); the date only moves forward.
        const organization = await organizationOf(context);
        await repo.extendSeriesRetention(input.seriesId, retainUntilSafe(countries, organization.country, input.period, today(context)));
        return { created: true, receipt: await toDetailWithState(context, undefined, receipt) };
      },
    }),
  );


  registry.register(
    defineCommand({
      name: 'receipt_series.assign_receipt',
      description:
        'Give a receipt that was captured on its own (it has a file, no series, is neither booked, rejected nor frozen, has no booking draft) a period of a receipt series: it joins the series and takes the period, once and for good. ' +
        'The period must be a date of the grid, not after the next upcoming period, and a template version must be valid on it (no_template otherwise). ' +
        'If the period has a receipt already, that one must be made by the series itself, without a file, not booked, with no booking draft: it is rejected in the same transaction (reason "' + REPLACED_BY_DOCUMENT_REASON + '") ' +
        'and the captured receipt takes its place; anything else is refused (period_taken). A period whose only receipt is rejected is free. ' +
        'If the receipt has no lines, the lines of the template version of the period are copied (and the totals, when it has none); an empty supplier, supplier VAT id, currency, IBAN or payment reference is filled from the version; a value that is filled is never overwritten. ' +
        'Its dates and document are not touched. The receipt then waits in needs_review. It cannot be undone (a series link never changes), so an agent\'s call waits for a person. ' +
        'Refused: period_not_on_grid, period_in_future, no_template, period_taken, direction_not_for_series (an income receipt), invalid_input (the receipt belongs to a series already), file_not_found (the receipt has no file), frozen, wrong_status.',
      input: z.object({ seriesId: id, period: isoDate, receiptId: id }),
      output: z.object({
        receipt: receiptWithStateOutput,
        /** The empty receipt of the series that was rejected for it; null when the period had none. */
        replacedReceiptId: id.nullable(),
        /** The lines of the template version were copied into the receipt. */
        copiedLines: z.boolean(),
      }),
      scope: 'receipts:write',
      risk: 'irreversible',
      auditOutput: (output) => ({ receipt: redactReceiptForAudit(output.receipt), replacedReceiptId: output.replacedReceiptId, copiedLines: output.copiedLines }),
      handler: async (input, context) => {
        const repo = repository(context);
        await repo.lockSeries(input.seriesId);
        const series = await requireSeries(context, input.seriesId);
        const grid = gridOf(series);
        if (grid === undefined || series.versions.length === 0) throw new ReceiptError('no_template', 'The series has no kind, no first period or no template yet.');
        if (!isOnGrid(grid, input.period)) throw new ReceiptError('period_not_on_grid', `${input.period} is not a period of this series.`);
        const next = nextPeriodAfter(grid, today(context));
        if (next !== null && input.period > next) throw new ReceiptError('period_in_future', `The period ${input.period} lies after the next one (${next}).`);
        const version = versionFor(series.versions, input.period);
        if (version === undefined) throw new ReceiptError('no_template', `No template version of the series is valid on ${input.period}.`);

        await repo.lockForUpdate(input.receiptId);
        const receipt = await requireReceipt(context, input.receiptId);
        assertEditable(receipt);
        if (receipt.series !== null) throw new ReceiptError('invalid_input', 'The receipt belongs to a series already.');
        if (receipt.direction === 'income') throw new ReceiptError('direction_not_for_series', 'A receipt series makes and takes expense receipts only; this receipt is an income receipt.');
        if (receipt.files.length === 0) throw new ReceiptError('file_not_found', 'Only a receipt with a file takes a period of a series: add the document first.');

        let replacedReceiptId: string | null = null;
        const holder = await repo.getSeriesReceiptForPeriod(input.seriesId, input.period);
        if (holder !== undefined && holder.status !== 'rejected') {
          const replaceable = holder.origin === 'series' && holder.files.length === 0 && holder.journalEntryId === null && holder.owedTaxEntryId === null && (holder.status === 'inbox' || holder.status === 'needs_review' || holder.status === 'ready');
          if (!replaceable) throw new ReceiptError('period_taken', `The period ${input.period} has a receipt that cannot be replaced (it has a document, a booking or was not made by the series).`);
          await repo.lockForUpdate(holder.id);
          await repo.setStatus(holder.id, { status: 'rejected', reviewedBy: null, rejectedReason: REPLACED_BY_DOCUMENT_REASON });
          replacedReceiptId = holder.id;
        }

        await repo.assignToSeries({ receiptId: receipt.id, seriesId: input.seriesId, period: input.period, versionId: version.id });

        // What is empty is filled from the version; what is filled stays.
        const patch: ReceiptPatch = {
          ...(receipt.supplierName === null && version.supplierName !== null && { supplierName: version.supplierName }),
          ...(receipt.supplierVatId === null && version.supplierVatId !== null && { supplierVatId: version.supplierVatId }),
          ...(receipt.currency === null && { currency: version.currency }),
        };
        const hints: PaymentHints = {
          ...receipt.paymentHints,
          ...(receipt.paymentHints.iban === undefined && version.paymentHints.iban !== undefined && { iban: version.paymentHints.iban }),
          ...(receipt.paymentHints.reference === undefined && version.paymentHints.reference !== undefined && { reference: version.paymentHints.reference }),
        };
        const hintsChanged = hints.iban !== receipt.paymentHints.iban || hints.reference !== receipt.paymentHints.reference;
        const copiedLines = receipt.lines.length === 0 && version.lines.length > 0;
        const net = version.lines.reduce((sum, line) => sum + line.net, 0);
        const tax = version.lines.reduce((sum, line) => sum + line.tax, 0);
        const totals: ReceiptPatch = copiedLines && receipt.netTotal === null && receipt.taxTotal === null && receipt.grossTotal === null ? { netTotal: net, taxTotal: tax, grossTotal: net + tax } : {};
        const fields: ReceiptPatch = { ...patch, ...totals, ...(hintsChanged && { paymentHints: hints }) };
        if (Object.keys(fields).length > 0) await repo.updateHeader(receipt.id, fields);
        if (copiedLines) {
          await repo.replaceLines(
            receipt.id,
            version.lines.map((line) => ({ description: line.description, accountId: line.accountId, taxCodeKey: line.taxCodeKey, net: line.net, tax: line.tax, asset: null })),
          );
        }
        // Data changed, or the receipt was waiting in the inbox: whatever review there was no longer covers it.
        if (Object.keys(fields).length > 0 || copiedLines || receipt.status === 'inbox') await repo.setStatus(receipt.id, { status: 'needs_review', reviewedBy: null, rejectedReason: null });

        const organization = await organizationOf(context);
        const retainUntil = retainUntilSafe(countries, organization.country, input.period, today(context));
        await repo.extendSeriesRetention(input.seriesId, retainUntil);
        await repo.extendRetention(receipt.id, retainUntil);
        return { receipt: await toDetailWithState(context, undefined, await requireReceipt(context, receipt.id)), replacedReceiptId, copiedLines };
      },
    }),
  );

  const hintItem = z.object({
    receiptId: id,
    seriesId: id,
    seriesName: z.string(),
    period: isoDate,
    dueDate: isoDate.nullable(),
    grossTotal: minorUnits.nullable(),
    currency: currency.nullable(),
  });
  const hintList = z.object({ count: z.int().min(0), items: z.array(hintItem) });
  registry.register(
    defineCommand({
      name: 'receipt_series.hints',
      description:
        'What needs a look among the receipts of recurring bills, three lists with the complete count and up to ' + HINT_ITEMS_PER_KIND + ' items each (series name, period, due date, gross amount, currency): ' +
        '`overdue` (a receipt of a series that is neither booked nor rejected and whose due date lies more than overdueAfterDays days back, the oldest first), ' +
        '`waitingForDocument` (a receipt of a series of the kind per_period without a file that is neither booked nor rejected), ' +
        '`stalled` (a running series whose three newest receipts are all overdue: a contract that ended unnoticed; the item is the newest of them, the answer is to end the series). ' +
        'A period that a captured receipt took over from an empty one counts once, by the receipt that is not rejected. The day is today (or `on`). Read-only.',
      input: z.object({ on: isoDate.optional() }),
      output: z.object({ overdueAfterDays: z.int(), overdue: hintList, waitingForDocument: hintList, stalled: hintList }),
      scope: 'receipts:read',
      risk: 'read',
      handler: async (input, context) => seriesHintsOf(context, input.on ?? today(context)),
    }),
  );

  registry.register(
    defineCommand({
      name: 'receipt_series.list',
      description:
        'List receipt series, oldest first, with how many receipts and template versions each has, its kind (null: no template yet) and whether it is running (kind, first period and a template, not ended). Page with afterId.',
      input: z.object({ limit: z.int().min(1).max(200).default(50), afterId: id.optional() }),
      output: z.object({ series: z.array(seriesOutput), nextAfterId: id.nullable() }),
      scope: 'receipts:read',
      risk: 'read',
      handler: async (input, context) => {
        const rows = await repository(context).listSeries({ limit: input.limit, afterId: input.afterId });
        const now = today(context);
        return { series: rows.map((row) => toSeriesOutput(row, now)), nextAfterId: rows.length === input.limit ? (rows.at(-1)?.id ?? null) : null };
      },
    }),
  );

  registry.register(
    defineCommand({
      name: 'receipt_series.get',
      description:
        'Get one receipt series: kind, first period, origin, the document of an imported series (metadata, not the bytes), the template versions with their lines (hasFile says whether a version has a document), ' +
        'its receipts (id, issue date, gross amount, currency, status, seriesPeriod; imported ones have no period), and `periods`: every period of the grid from the first one up to today and the next one, ' +
        'each as { period, state: receipt | open | upcoming | no_template, receipt?: { id, status } } (open: due, has a template, no receipt yet; a rejected receipt keeps its period taken).',
      input: z.object({ id }),
      output: seriesDetailOutput,
      scope: 'receipts:read',
      risk: 'read',
      handler: async (input, context) => toDetailOutput(await requireSeries(context, input.id), today(context)),
    }),
  );

  registry.register(
    defineCommand({
      name: 'receipt_series.get_file',
      description:
        'The document of a receipt series as base64 with its type and SHA-256: of the template version `versionId` when given (the contract or prescription of that version), else the document of the series itself ' +
        '(an imported contract), else the one of its newest version that has one. A model with a shell should use file.request_download and fetch the file from the address it answers with instead. Needs the scope files:read: whoever receives the document (an agent, ' +
        'and the model it runs on) sees everything on it, including personal data of third parties. Every call is written to the file access log (under the series).',
      input: z.object({ seriesId: id, versionId: id.optional() }),
      output: z.object({ fileId: id, name: z.string(), mimeType: z.string(), sha256: z.string(), size: z.int(), contentBase64: z.string() }),
      scope: 'files:read',
      risk: 'read',
      handler: async (input, context) => {
        const { file, bytes } = await readSeriesFile(context, input.seriesId, input.versionId);
        return { fileId: file.id, name: file.originalName, mimeType: file.mimeType, sha256: file.sha256, size: file.size, contentBase64: encodeBase64(bytes) };
      },
    }),
  );
}
