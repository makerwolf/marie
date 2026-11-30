/**
 * The import of issued invoices from another system (docs/spikes/0017-import-sevdesk-notes.md, "Open years: issued invoices";
 * docs/spikes/0024-invoices-notes.md, "Invoices issued in another system"). Country-neutral and independent of the source: the
 * source system is a name the caller gives, the ids are the ones the source used.
 *
 * `invoice.import_issued` makes an ISSUED invoice of origin `import`. MARIE did not render it: the number is the one of the other
 * system (nothing is taken from a sequence of MARIE), the file is the ORIGINAL PDF, stored write-once, and no e-invoice data is
 * written. MARIE's own check for issuing (`invoice.issue`: mandatory details, simplified form, notes) is NOT run, and nothing here
 * claims that it was: the document was issued elsewhere, and the record says so (`origin`). The seller, the buyer and the tax
 * profile are not snapshotted, because what was printed is the file and the file only; the buyer's address as printed is kept
 * as text. Everything after the import is the ordinary machinery: the status follows the posted payments (database triggers),
 * the document is frozen, it can be paid, refunded, sent, downloaded and cancelled, and it cannot be reopened.
 */
import { defineCommand, divideRounded, type CommandRegistry, type CountryRegistry } from '@marie/core';
import { OutsideKnowledgeError } from '@marie/country-api';
import { DEFAULT_MAX_FILE_BYTES, FILE_STORE, base64Length, checkUpload, decodeBase64, sanitizeFileName, sha256Hex } from '@marie/files';
import { IMPORT_STORE, LEDGER_STORE, organizationOf } from '@marie/ledger';
import { z } from 'zod';
import { requireContact, todayOf } from './engine.js';
import { InvoicingError } from './errors.js';
import { DOCUMENT_STORE, UNITS, type DocumentTotals, type ImportedInvoiceInput, type NewDocumentLine } from './repository.js';
import { id, isoDate } from './schemas.js';

const name = z.string().regex(/^[a-z][a-z0-9_]{0,39}$/, 'lower case letters, digits and "_"');

export interface InvoiceImportOptions {
  /** Largest original file accepted for an imported invoice, in bytes. Default 20 MB. */
  readonly maxFileBytes?: number;
}

const importedLine = z.object({
  description: z.string().min(1).max(2000),
  /** Thousandths: 1.5 is 1500. */
  quantityMilli: z.int().min(1),
  unit: z.enum(UNITS),
  /** Net, minor units per unit. */
  unitPrice: z.int().min(0),
  discountBp: z.int().min(1).max(10_000).nullable(),
  discountAmount: z.int().min(0).nullable(),
  /** The income account of the organization. */
  accountId: id,
  taxCodeKey: z.string().min(1).max(100),
  /** The rate of the source, in basis points. */
  rateBp: z.int().min(0).max(100_000),
  /** Net and tax of the line as the other system has them. */
  net: z.int(),
  tax: z.int(),
});

export function registerInvoiceImportCommands(registry: CommandRegistry, countries: CountryRegistry, options: InvoiceImportOptions = {}): void {
  const maxFileBytes = options.maxFileBytes ?? DEFAULT_MAX_FILE_BYTES;

  registry.register(
    defineCommand({
      name: 'invoice.import_issued',
      description:
        'Bring in an invoice that another system issued and that is still open (ADR-0022, section 3). It becomes an ISSUED invoice of origin import: the number of the other system exactly as it is ' +
        "(nothing is taken from MARIE's sequence), the dates, the contact if there is one, the buyer's address as it was printed, the texts, the lines (income account, tax code, net, tax and rate as the other system has them), " +
        'the totals, and the ORIGINAL PDF as its file (stored write-once with the retention of an issued invoice). MARIE does not render it and writes no e-invoice data. ' +
        "MARIE's own check for issuing is NOT run: the document was issued elsewhere, and its record says so. It has no snapshot of the seller, the buyer or the tax profile, because MARIE took none. " +
        'Afterwards it can be paid (invoice.record_payment, bank_transaction.match), refunded, sent, downloaded and cancelled; invoice.reopen is refused (imported_document). ' +
        'Without a PDF the invoice still comes in (it cannot be sent or downloaded). The external reference (source kind of the caller, target type document) is written in the same transaction; ' +
        'a second call for the same source record changes nothing. A number that another invoice has is refused (number_conflict).',
      input: z.object({
        runId: id.optional(),
        sourceSystem: name,
        sourceKind: name,
        sourceId: z.string().min(1).max(200),
        number: z.string().trim().min(1).max(100),
        /** The contact in MARIE; null when there is none (the address as printed is kept). */
        contactId: id.nullable(),
        /** The buyer's address block as printed, lines separated by a line feed. */
        buyerAddress: z.string().trim().min(1).max(1000).nullable(),
        issueDate: isoDate,
        serviceFrom: isoDate,
        serviceTo: isoDate,
        dueDate: isoDate.nullable(),
        currency: z.string().regex(/^[A-Z]{3}$/, 'ISO 4217 code, upper case'),
        /** The language of the original is not known to MARIE: German unless the caller says otherwise. */
        language: z.enum(['de-AT', 'en']).default('de-AT'),
        headerText: z.string().trim().min(1).max(2000).nullable(),
        footerText: z.string().trim().min(1).max(2000).nullable(),
        lines: z.array(importedLine).min(1).max(200),
        totals: z.object({ net: z.int(), tax: z.int(), gross: z.int() }),
        /** The date the record relates to, for the retention period: the latest of the invoice date and its payments. */
        relatesTo: isoDate,
        /** The original PDF, base64. */
        pdfBase64: z.string().min(1).max(base64Length(maxFileBytes)).optional(),
      }),
      output: z.object({
        id,
        /** False when the source record was imported before. */
        created: z.boolean(),
        number: z.string(),
        status: z.string(),
        fileStored: z.boolean(),
        /** The bytes belong to another file already (the hash is unique): the invoice has no file. */
        fileShared: z.boolean(),
        retentionBasis: z.enum(['record_date', 'capture_date']).nullable(),
        retentionExpired: z.boolean(),
      }),
      scope: 'import:write',
      risk: 'irreversible',
      auditInput: (input) => {
        const { pdfBase64, ...rest } = input;
        const bytes = pdfBase64 === undefined ? undefined : Buffer.from(pdfBase64, 'base64');
        return { ...rest, pdf: bytes === undefined ? null : { size: bytes.length, sha256: sha256Hex(bytes) } };
      },
      handler: async (input, context) => {
        const imports = context.tx.get(IMPORT_STORE);
        const documents = context.tx.get(DOCUMENT_STORE);
        const existing = await imports.findReference(input);
        if (existing !== undefined) {
          const found = await documents.get(existing.targetId);
          if (found === undefined || found.number === null) throw new InvoicingError('not_found', 'The document of this reference does not exist.');
          return { id: found.id, created: false, number: found.number, status: found.status, fileStored: false, fileShared: false, retentionBasis: null, retentionExpired: false };
        }
        const organization = await organizationOf(context);
        if (input.currency !== organization.baseCurrency) throw new InvoicingError('foreign_currency_unsupported', 'Foreign currencies are not supported yet.');
        if (input.serviceTo < input.serviceFrom) throw new InvoicingError('invalid_input', 'The service period ends before it starts.');
        if (input.contactId !== null) await requireContact(context, input.contactId, { allowArchived: true });
        if ((await documents.invoicesByNumber([input.number])).length > 0) {
          throw new InvoicingError('number_conflict', 'An invoice with this number exists already. Nothing was imported.');
        }
        const module = countries.get(organization.country);
        let codes: readonly { key: string; direction: string }[];
        try {
          codes = module.tax.codes(module.tax.rateDate({ paymentDate: input.serviceTo, supplyDate: input.serviceTo }).date);
        } catch (error) {
          if (error instanceof OutsideKnowledgeError) throw new InvoicingError('outside_knowledge', error.message);
          throw error;
        }
        const accounts = await context.tx.get(LEDGER_STORE).listAccounts({ activeOnly: false });
        const lines: NewDocumentLine[] = input.lines.map((line, index) => {
          const at = `Line ${index + 1}`;
          const account = accounts.find((candidate) => candidate.id === line.accountId);
          if (account === undefined) throw new InvoicingError('account_not_found', `${at}: no account ${line.accountId}.`);
          if (account.kind !== 'income' || !account.active) throw new InvoicingError('invalid_line', `${at}: account ${account.key} must be an active income account.`);
          const code = codes.find((candidate) => candidate.key === line.taxCodeKey);
          if (code === undefined) throw new InvoicingError('tax_code_not_allowed', `${at}: tax code ${line.taxCodeKey} is not valid on ${input.serviceTo}.`);
          if (code.direction === 'input') throw new InvoicingError('tax_code_not_allowed', `${at}: tax code ${line.taxCodeKey} is for purchases and cannot be used on an invoice.`);
          if (line.discountBp !== null && line.discountAmount !== null) throw new InvoicingError('invalid_line', `${at}: give a discount in percent or an amount, not both.`);
          // quantity times price is the amount before the discount; what the other system calls the net is that less the discount
          const base = Number(divideRounded(BigInt(line.quantityMilli) * BigInt(line.unitPrice), 1000n));
          const discountNet = base - line.net;
          if (discountNet < 0) throw new InvoicingError('invalid_line', `${at}: the net amount is more than quantity times price.`);
          return {
            position: index + 1,
            description: line.description,
            quantityMilli: line.quantityMilli,
            unit: line.unit,
            unitPrice: line.unitPrice,
            discountBp: line.discountBp,
            discountAmount: line.discountAmount,
            accountId: account.id,
            taxCodeKey: line.taxCodeKey,
            rateBp: line.rateBp,
            unitPriceNet: line.unitPrice,
            discountNet,
            net: line.net,
            tax: line.tax,
            gross: line.net + line.tax,
          };
        });
        const net = lines.reduce((sum, line) => sum + line.net, 0);
        const tax = lines.reduce((sum, line) => sum + line.tax, 0);
        if (net !== input.totals.net || tax !== input.totals.tax || net + tax !== input.totals.gross) {
          throw new InvoicingError('validation_failed', 'The lines of the document do not add up to its totals.');
        }
        if (input.totals.gross <= 0) throw new InvoicingError('validation_failed', 'The total must be above zero.');
        const groups = new Map<string, { taxCodeKey: string; rateBp: number; net: number; tax: number }>();
        for (const line of lines) {
          const key = `${line.taxCodeKey}|${line.rateBp}`;
          const group = groups.get(key) ?? { taxCodeKey: line.taxCodeKey, rateBp: line.rateBp, net: 0, tax: 0 };
          groups.set(key, { ...group, net: group.net + line.net, tax: group.tax + line.tax });
        }
        const totals: DocumentTotals = { net, tax, gross: net + tax, byRate: [...groups.values()] };

        // The original file: the bytes as they are, a PDF only, retention as for an issued invoice (the date of the record, else the day of the import).
        let pdf: ImportedInvoiceInput['pdf'] = null;
        let retentionBasis: 'record_date' | 'capture_date' | null = null;
        let retentionExpired = false;
        if (input.pdfBase64 !== undefined) {
          const bytes = decodeBase64(input.pdfBase64, maxFileBytes);
          const mimeType = checkUpload(bytes, { maxBytes: maxFileBytes });
          if (mimeType !== 'application/pdf') throw new InvoicingError('invalid_input', 'The original file of an invoice must be a PDF.');
          let until: string;
          try {
            until = module.retention.retainUntil('issued_invoice', input.relatesTo);
            retentionBasis = 'record_date';
          } catch (error) {
            // Never invent a rule: where the module cannot answer, the file keeps what an invoice issued today would get.
            if (!(error instanceof OutsideKnowledgeError)) throw error;
            until = module.retention.retainUntil('issued_invoice', todayOf(context));
            retentionBasis = 'capture_date';
          }
          retentionExpired = until < todayOf(context);
          const blob = await context.tx.get(FILE_STORE).put(context.organizationId, bytes);
          pdf = { sha256: blob.sha256, size: blob.size, mimeType, originalName: sanitizeFileName(`invoice-${input.number}.pdf`), storageKey: blob.storageKey, retainUntil: until };
        }

        const document = await documents.importIssued({
          number: input.number,
          contactId: input.contactId,
          buyerAddress: input.buyerAddress,
          issueDate: input.issueDate,
          serviceFrom: input.serviceFrom,
          serviceTo: input.serviceTo,
          dueDate: input.dueDate,
          currency: input.currency,
          language: input.language,
          headerText: input.headerText,
          footerText: input.footerText,
          totals,
          lines,
          pdf,
        });
        await imports.addReference({
          sourceSystem: input.sourceSystem,
          sourceKind: input.sourceKind,
          sourceId: input.sourceId,
          sourceNumber: input.number,
          sourceFingerprint: null,
          targetType: 'document',
          targetId: document.id,
          importRunId: input.runId ?? null,
        });
        const fileStored = pdf !== null && document.renderedPdfFileId !== null;
        return {
          id: document.id,
          created: true,
          number: input.number,
          status: document.status,
          fileStored,
          fileShared: pdf !== null && document.renderedPdfFileId === null,
          retentionBasis: fileStored ? retentionBasis : null,
          retentionExpired: fileStored && retentionExpired,
        };
      },
    }),
  );

  registry.register(
    defineCommand({
      name: 'invoice.find_by_number',
      description:
        'Read only: which of these invoice numbers exist already, whatever their origin, with the id of the invoice, whether it was issued by MARIE or imported, and the external reference it was imported from (source system, kind and id), if any. ' +
        'Used to check the numbers of invoices that are about to be imported against the invoices that exist.',
      input: z.object({ numbers: z.array(z.string().min(1).max(100)).min(1).max(1000) }),
      output: z.object({
        found: z.array(
          z.object({
            number: z.string(),
            id,
            origin: z.enum(['marie', 'import']),
            reference: z.object({ sourceSystem: z.string(), sourceKind: z.string(), sourceId: z.string() }).nullable(),
          }),
        ),
      }),
      scope: 'invoices:read',
      risk: 'read',
      handler: async (input, context) => {
        const imports = context.tx.get(IMPORT_STORE);
        const hits = await context.tx.get(DOCUMENT_STORE).invoicesByNumber(input.numbers);
        const found = [];
        for (const hit of hits) {
          const reference = await imports.findReferenceByTarget({ targetType: 'document', targetId: hit.id });
          found.push({
            number: hit.number,
            id: hit.id,
            origin: hit.origin,
            reference: reference === undefined ? null : { sourceSystem: reference.sourceSystem, sourceKind: reference.sourceKind, sourceId: reference.sourceId },
          });
        }
        return { found };
      },
    }),
  );
}
