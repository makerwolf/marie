/**
 * Receipt series: the recurring bills of another system (docs/spikes/0017-import-sevdesk-notes.md, "Recurring vouchers"; migration 0068).
 * The old system keeps a template (interval, start, end, supplier, a document) and makes an ordinary voucher from it each time. MARIE keeps the
 * template as a series and the vouchers as receipts that name it (`receipt.series`). A series is written by an import only, once, and never changes;
 * a receipt joins a series once, also a frozen or booked one.
 */
import { defineCommand, type CommandRegistry, type CountryRegistry } from '@marie/core';
import { base64Length, encodeBase64, sha256Hex } from '@marie/files';
import { IMPORT_STORE } from '@marie/ledger';
import { z } from 'zod';
import { prepareImportedFile } from './commands-booking.js';
import { currency, fileOutput, id, isoDate, minorUnits, repository, seriesOutput, status } from './commands-shared.js';
import { readSeriesFile } from './file-content.js';
import { ReceiptError, type FileRecord, type ReceiptSeriesRecord } from './repository.js';

const sourceSystem = z.string().regex(/^[a-z][a-z0-9_]{0,39}$/);
const sourceKind = z.string().regex(/^[a-z][a-z0-9_]{0,39}$/);

const toSeriesOutput = (series: ReceiptSeriesRecord): z.output<typeof seriesOutput> => seriesOutput.parse(series);
const toFileOutput = (file: FileRecord): z.output<typeof fileOutput> =>
  fileOutput.parse({ id: file.id, sha256: file.sha256, size: file.size, mimeType: file.mimeType, originalName: file.originalName, source: file.source, retainUntil: file.retainUntil, createdAt: file.createdAt });

export function registerReceiptSeriesCommands(registry: CommandRegistry, countries: CountryRegistry, maxFileBytes: number): void {
  registry.register(
    defineCommand({
      name: 'receipt_series.import',
      description:
        'Import the template of a recurring bill of another system as a receipt series: its name, supplier, description, interval in whole months, start and end, and the document of the template ' +
        '(a contract), stored once and never changed. A series is no receipt and books nothing; the receipts made from it are linked with receipt_series.import_link. ' +
        'If the source record was imported before, nothing changes and the existing series is returned (created: false). The file is stored like the file of an imported receipt (same checks, retention by the country module for the date `relatesTo`; ' +
        'where the module cannot answer, the file keeps the period of today and the result says so, retentionBasis capture_date). Bytes that belong to a receipt or another series already are not stored twice: the series has no file (fileShared).',
      input: z.object({
        runId: id.optional(),
        sourceSystem,
        sourceKind,
        sourceId: z.string().min(1).max(200),
        name: z.string().min(1).max(300),
        supplierName: z.string().min(1).max(300).nullable(),
        description: z.string().min(1).max(2000).nullable(),
        /** Whole months between two receipts: 1 for monthly, 12 for yearly. */
        intervalMonths: z.int().min(1).max(1200),
        startDate: isoDate,
        endDate: isoDate.nullable(),
        /** The date the record relates to, for the retention period of the file: the latest of the series' own dates and its receipts. */
        relatesTo: isoDate,
        file: z.object({ fileName: z.string().min(1).max(1000), contentBase64: z.string().min(1).max(base64Length(maxFileBytes)) }).optional(),
      }),
      output: z.object({
        id,
        /** False when the source record was imported before. */
        created: z.boolean(),
        fileStored: z.boolean(),
        fileShared: z.boolean(),
        retentionBasis: z.enum(['record_date', 'capture_date']).nullable(),
        retentionExpired: z.boolean(),
      }),
      scope: 'import:write',
      risk: 'irreversible',
      auditInput: (input) => {
        const { file, ...rest } = input;
        const bytes = file === undefined ? undefined : Buffer.from(file.contentBase64, 'base64');
        return { ...rest, file: file === undefined || bytes === undefined ? null : { fileName: file.fileName, size: bytes.length, sha256: sha256Hex(bytes) } };
      },
      handler: async (input, context) => {
        const imports = context.tx.get(IMPORT_STORE);
        const existing = await imports.findReference(input);
        if (existing !== undefined) {
          return { id: existing.targetId, created: false, fileStored: false, fileShared: false, retentionBasis: null, retentionExpired: false };
        }
        if (input.endDate !== null && input.endDate < input.startDate) throw new ReceiptError('invalid_input', 'endDate is before startDate.');
        const { file, retentionBasis, retentionExpired } = await prepareImportedFile(context, countries, maxFileBytes, input.file, input.relatesTo);
        const { series, fileShared } = await repository(context).createImportedSeries({
          name: input.name,
          supplierName: input.supplierName,
          description: input.description,
          intervalMonths: input.intervalMonths,
          startDate: input.startDate,
          endDate: input.endDate,
          ...(file !== undefined && { file }),
        });
        await imports.addReference({
          sourceSystem: input.sourceSystem,
          sourceKind: input.sourceKind,
          sourceId: input.sourceId,
          targetType: 'receipt_series',
          targetId: series.id,
          importRunId: input.runId ?? null,
        });
        const fileStored = file !== undefined && !fileShared;
        return { id: series.id, created: true, fileStored, fileShared, retentionBasis: fileStored ? retentionBasis : null, retentionExpired: fileStored && retentionExpired };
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
        const joined = await repo.joinSeries(input.receiptId, input.seriesId);
        return { seriesId: input.seriesId, receiptId: input.receiptId, created: joined === 'joined' };
      },
    }),
  );

  registry.register(
    defineCommand({
      name: 'receipt_series.list',
      description: 'List receipt series, oldest first, with how many receipts each has. Page with afterId.',
      input: z.object({ limit: z.int().min(1).max(200).default(50), afterId: id.optional() }),
      output: z.object({ series: z.array(seriesOutput), nextAfterId: id.nullable() }),
      scope: 'receipts:read',
      risk: 'read',
      handler: async (input, context) => {
        const rows = await repository(context).listSeries({ limit: input.limit, afterId: input.afterId });
        return { series: rows.map(toSeriesOutput), nextAfterId: rows.length === input.limit ? (rows.at(-1)?.id ?? null) : null };
      },
    }),
  );

  registry.register(
    defineCommand({
      name: 'receipt_series.get',
      description:
        'Get one receipt series with the metadata of the document of its template (not the bytes) and its receipts (id, issue date, gross amount, currency, status), oldest issue date first.',
      input: z.object({ id }),
      output: seriesOutput.extend({
        file: fileOutput.nullable(),
        receipts: z.array(z.object({ id, issueDate: isoDate.nullable(), grossTotal: minorUnits.nullable(), currency: currency.nullable(), status })),
      }),
      scope: 'receipts:read',
      risk: 'read',
      handler: async (input, context) => {
        const series = await repository(context).getSeries(input.id);
        if (series === undefined) throw new ReceiptError('not_found', `No receipt series ${input.id}.`);
        return { ...toSeriesOutput(series), file: series.file === null ? null : toFileOutput(series.file), receipts: series.receipts.map((receipt) => ({ ...receipt })) };
      },
    }),
  );

  registry.register(
    defineCommand({
      name: 'receipt_series.get_file',
      description:
        'The document of a receipt series (the contract of the template) as base64 with its type and SHA-256. Needs the scope files:read: whoever receives the document (an agent, ' +
        'and the model it runs on) sees everything on it, including personal data of third parties. Every call is written to the file access log.',
      input: z.object({ seriesId: id }),
      output: z.object({ fileId: id, name: z.string(), mimeType: z.string(), sha256: z.string(), size: z.int(), contentBase64: z.string() }),
      scope: 'files:read',
      risk: 'read',
      handler: async (input, context) => {
        const { file, bytes } = await readSeriesFile(context, input.seriesId);
        return { fileId: file.id, name: file.originalName, mimeType: file.mimeType, sha256: file.sha256, size: file.size, contentBase64: encodeBase64(bytes) };
      },
    }),
  );
}
