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
 *
 * `invoice.import_cancellation` brings in the cancellation document that the other system issued for such an invoice, the same way: an
 * ISSUED document of type `cancellation` and origin `import`, the number as given, the original PDF, no snapshot, nothing rendered. It is
 * linked to the invoice, which becomes `cancelled` by the mechanism MARIE's own cancellation uses. An invoice can also be marked as an
 * advance invoice of the other system (`importedAs`); nothing else differs for it.
 */
import { defineCommand, divideRounded, type CommandRegistry, type CountryRegistry, type HandlerContext } from '@marie/core';
import { OutsideKnowledgeError } from '@marie/country-api';
import { DEFAULT_MAX_FILE_BYTES, FILE_STORE, base64Length, checkUpload, decodeBase64, sanitizeFileName, sha256Hex } from '@marie/files';
import { IMPORT_STORE, LEDGER_STORE, organizationOf } from '@marie/ledger';
import { richTextInput } from '@marie/richtext';
import { z } from 'zod';
import { ARCHIVED_INVOICE_STORE } from './archive.js';
import { requireContact, requireDocument, toDocumentOutput, todayOf, unitNameOf } from './engine.js';
import { spreadDiscountAndTax } from './totals.js';
import { InvoicingError } from './errors.js';
import { DOCUMENT_STORE, ITEM_STORE, UNITS, type DocumentLineRecord, type DocumentTotals, type ImportedInvoiceInput, type NewDocumentLine } from './repository.js';
import { documentOutput, id, isoDate, lineName, titleInput, titleValue, unitName } from './schemas.js';

const name = z.string().regex(/^[a-z][a-z0-9_]{0,39}$/, 'lower case letters, digits and "_"');

/** The original file: the bytes as they are, a PDF only, retention as for an issued invoice (the date of the record, else the day of the import). */
export async function storeOriginalPdf(
  context: HandlerContext,
  module: ReturnType<CountryRegistry['get']>,
  args: { readonly pdfBase64: string | undefined; readonly relatesTo: string; readonly fileName: string; readonly maxFileBytes: number; readonly label?: string },
): Promise<{ pdf: ImportedInvoiceInput['pdf']; retentionBasis: 'record_date' | 'capture_date' | null; retentionExpired: boolean }> {
  if (args.pdfBase64 === undefined) return { pdf: null, retentionBasis: null, retentionExpired: false };
  const bytes = decodeBase64(args.pdfBase64, args.maxFileBytes);
  const mimeType = checkUpload(bytes, { maxBytes: args.maxFileBytes });
  if (mimeType !== 'application/pdf') throw new InvoicingError('invalid_input', `The original file of ${args.label ?? 'an invoice'} must be a PDF.`);
  let until: string;
  let retentionBasis: 'record_date' | 'capture_date';
  try {
    until = module.retention.retainUntil('issued_invoice', args.relatesTo);
    retentionBasis = 'record_date';
  } catch (error) {
    // Never invent a rule: where the module cannot answer, the file keeps what an invoice issued today would get.
    if (!(error instanceof OutsideKnowledgeError)) throw error;
    until = module.retention.retainUntil('issued_invoice', todayOf(context));
    retentionBasis = 'capture_date';
  }
  const blob = await context.tx.get(FILE_STORE).put(context.organizationId, bytes);
  const pdf = { sha256: blob.sha256, size: blob.size, mimeType, originalName: sanitizeFileName(args.fileName), storageKey: blob.storageKey, retainUntil: until };
  return { pdf, retentionBasis, retentionExpired: until < todayOf(context) };
}

export interface InvoiceImportOptions {
  /** Largest original file accepted for an imported invoice, in bytes. Default 20 MB. */
  readonly maxFileBytes?: number;
}

const importedLine = z.object({
  /** One line, at most 300 characters (ADR-0054). */
  name: lineName,
  /** The structure or a plain string; empty: none. */
  description: richTextInput.default(null),
  /** Thousandths: 1.5 is 1500. */
  quantityMilli: z.int().min(1),
  unit: z.enum(UNITS),
  /** The name of the unit `own` (at most 20 characters); with no other unit. */
  unitName: unitName.nullable().optional(),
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
  /** The item of the catalogue the position of the other system pointed at (ADR-0036); it may be archived. */
  itemId: id.nullable().optional(),
});

type ImportedLine = z.infer<typeof importedLine>;

/**
 * The lines of an imported invoice or estimate: the tax codes are checked on `rateOn` (output tax only), the accounts are active income accounts, the items exist, the
 * net of a line is at most quantity times price, and the lines add up to the totals the caller gave. Everything the other system printed is kept as it is.
 */
async function prepareImportedLines(
  context: HandlerContext,
  module: ReturnType<CountryRegistry['get']>,
  input: readonly ImportedLine[],
  rateOn: string,
  expected: { readonly net: number; readonly tax: number; readonly gross: number },
  /** An amount discount on the whole document, net (ADR-0037, point 8): the net of the lines is then BEFORE it, and their tax is worked out again here (the tax of the lines the caller gives is not used). */
  discount: { readonly amount: number } | null = null,
): Promise<{ lines: NewDocumentLine[]; totals: DocumentTotals }> {
  let codes: readonly { key: string; direction: string }[];
  try {
    codes = module.tax.codes(module.tax.rateDate({ paymentDate: rateOn, supplyDate: rateOn }).date);
  } catch (error) {
    if (error instanceof OutsideKnowledgeError) throw new InvoicingError('outside_knowledge', error.message);
    throw error;
  }
  const accounts = await context.tx.get(LEDGER_STORE).listAccounts({ activeOnly: false });
  const itemStore = context.tx.get(ITEM_STORE);
  for (const [index, line] of input.entries()) {
    if (line.itemId !== undefined && line.itemId !== null && (await itemStore.get(line.itemId)) === undefined) throw new InvoicingError('item_not_found', `Line ${index + 1}: no item ${line.itemId}.`);
  }
  let lines: NewDocumentLine[] = input.map((line, index) => {
    const at = `Line ${index + 1}`;
    const account = accounts.find((candidate) => candidate.id === line.accountId);
    if (account === undefined) throw new InvoicingError('account_not_found', `${at}: no account ${line.accountId}.`);
    if (account.kind !== 'income' || !account.active) throw new InvoicingError('invalid_line', `${at}: account ${account.key} must be an active income account.`);
    const code = codes.find((candidate) => candidate.key === line.taxCodeKey);
    if (code === undefined) throw new InvoicingError('tax_code_not_allowed', `${at}: tax code ${line.taxCodeKey} is not valid on ${rateOn}.`);
    if (code.direction === 'input') throw new InvoicingError('tax_code_not_allowed', `${at}: tax code ${line.taxCodeKey} is for purchases and cannot be used on an invoice.`);
    if (line.discountBp !== null && line.discountAmount !== null) throw new InvoicingError('invalid_line', `${at}: give a discount in percent or an amount, not both.`);
    const ownUnit = unitNameOf(line, 'invalid_line', `${at}: `);
    // quantity times price is the amount before the discount; what the other system calls the net is that less the discount
    const base = Number(divideRounded(BigInt(line.quantityMilli) * BigInt(line.unitPrice), 1000n));
    const discountNet = base - line.net;
    if (discountNet < 0) throw new InvoicingError('invalid_line', `${at}: the net amount is more than quantity times price.`);
    return {
      position: index + 1,
      name: line.name,
      description: line.description,
      quantityMilli: line.quantityMilli,
      unit: line.unit,
      ...(ownUnit !== null && { unitName: ownUnit }),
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
      ...(line.itemId !== undefined && line.itemId !== null && { itemId: line.itemId }),
    };
  });
  let spread: ReturnType<typeof spreadDiscountAndTax> | undefined;
  if (discount !== null) {
    try {
      spread = spreadDiscountAndTax(lines.map((line) => ({ net: line.net, taxCodeKey: line.taxCodeKey, rateBp: line.rateBp })), 'net', discount);
    } catch (error) {
      if (error instanceof RangeError) throw new InvoicingError('invalid_input', `The discount on the document: ${error.message}`);
      throw error;
    }
    const shares = spread.shares;
    const taxes = spread.tax;
    lines = lines.map((line, index) => {
      const net = line.net - (shares[index] as number);
      return { ...line, documentDiscountNet: shares[index] as number, net, tax: taxes[index] as number, gross: net + (taxes[index] as number) };
    });
  }
  const net = lines.reduce((sum, line) => sum + line.net, 0);
  const tax = lines.reduce((sum, line) => sum + line.tax, 0);
  if (net !== expected.net || tax !== expected.tax || net + tax !== expected.gross) {
    throw new InvoicingError('validation_failed', 'The lines of the document do not add up to its totals.');
  }
  if (expected.gross <= 0) throw new InvoicingError('validation_failed', 'The total must be above zero.');
  const groups = new Map<string, { taxCodeKey: string; rateBp: number; net: number; tax: number }>();
  for (const line of lines) {
    const key = `${line.taxCodeKey}|${line.rateBp}`;
    const group = groups.get(key) ?? { taxCodeKey: line.taxCodeKey, rateBp: line.rateBp, net: 0, tax: 0 };
    groups.set(key, { ...group, net: group.net + line.net, tax: group.tax + line.tax });
  }
  if (spread !== undefined) return { lines, totals: { net, tax, gross: net + tax, byRate: spread.byRate, discountNet: spread.discountNet } };
  return { lines, totals: { net, tax, gross: net + tax, byRate: [...groups.values()] } };
}

const titleList = z.array(z.object({ id, title: titleInput })).max(500).default([]);

/** The titles of records that were imported before (ADR-0068, section 4): which have none yet, and filling those. A title that is there or was removed is never touched. */
function registerImportTitleCommands(registry: CommandRegistry): void {
  registry.register(
    defineCommand({
      name: 'import.titles_missing',
      description: 'Of the given documents and archived invoices, those that have no title and never had one removed (ADR-0068): what an import may still fill with import.set_titles.',
      input: z.object({ documentIds: z.array(id).max(1000).default([]), archivedIds: z.array(id).max(1000).default([]) }),
      output: z.object({ documentIds: z.array(id), archivedIds: z.array(id) }),
      scope: 'ledger:read',
      risk: 'read',
      handler: async (input, context) => {
        const documents = await context.tx.get(DOCUMENT_STORE).titledIds(input.documentIds);
        const archived = await context.tx.get(ARCHIVED_INVOICE_STORE).titledIds(input.archivedIds);
        return { documentIds: input.documentIds.filter((entry) => !documents.has(entry)), archivedIds: input.archivedIds.filter((entry) => !archived.has(entry)) };
      },
    }),
  );

  registry.register(
    defineCommand({
      name: 'import.set_titles',
      description:
        'Fill the titles (ADR-0068) of imported documents and archived invoices with what the old system said, only where there is none: a title that a record has, or had removed by a person, stays as it is. ' +
        'At most 500 of each per call.',
      input: z.object({ documents: titleList, archived: titleList }),
      output: z.object({ added: z.int() }),
      scope: 'import:write',
      risk: 'irreversible',
      handler: async (input, context) => {
        let added = 0;
        for (const [store, entries] of [
          [context.tx.get(DOCUMENT_STORE), input.documents],
          [context.tx.get(ARCHIVED_INVOICE_STORE), input.archived],
        ] as const) {
          for (const entry of entries) {
            const title = titleValue(entry.title);
            if (title !== null && (await store.setTitle(entry.id, title, { onlyIfNone: true }))) added += 1;
          }
        }
        return { added };
      },
    }),
  );
}

export function registerInvoiceImportCommands(registry: CommandRegistry, countries: CountryRegistry, options: InvoiceImportOptions = {}): void {
  const maxFileBytes = options.maxFileBytes ?? DEFAULT_MAX_FILE_BYTES;

  registerImportTitleCommands(registry);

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
        'a second call for the same source record changes nothing. A number that another invoice has is refused (number_conflict). ' +
        'importedAs: "advance_invoice" says that the other system issued it as an advance invoice: it comes in with kind advance (ADR-0023) and a final invoice of MARIE can name and deduct it. The cancellation document of an invoice that was cancelled there comes in with invoice.import_cancellation.',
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
        /** What the other system shows as the totals: after the discount on the whole document, when there is one. */
        totals: z.object({ net: z.int(), tax: z.int(), gross: z.int() }),
        /**
         * A discount on the whole invoice, as an amount in net (ADR-0037, point 8), as for `estimate.import_issued`: the `net` of each line is then before it, MARIE spreads it
         * and works out the tax again, and the result must give `totals` (else `validation_failed`). Refused with `importedAs: "advance_invoice"` (`document_discount_not_allowed`).
         */
        discount: z.object({ amount: z.int().min(1) }).strict().nullable().optional(),
        /** The date the record relates to, for the retention period: the latest of the invoice date and its payments. */
        relatesTo: isoDate,
        /** The original PDF, base64. */
        pdfBase64: z.string().min(1).max(base64Length(maxFileBytes)).optional(),
        /** The title the other system had (ADR-0068). */
        title: titleInput.optional(),
        /** `advance_invoice` when the other system issued it as an advance invoice (it comes in with kind advance); absent for an ordinary invoice. */
        importedAs: z.enum(['advance_invoice']).optional(),
        /**
         * The date whose tax codes the lines are checked against, instead of the end of the service period. For an invoice whose supply lies before what the
         * country module knows and that the other system saw paid later: the date of its (first) payment, which is what decides the rate of the booking of the
         * payment (`invoice.record_payment` with `rateByPaymentDate`). The invoice keeps its own dates.
         */
        rateDate: isoDate.optional(),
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
        const discount = input.discount ?? null;
        if (discount !== null && input.importedAs === 'advance_invoice') throw new InvoicingError('document_discount_not_allowed', 'An advance invoice has no discount on the whole document (ADR-0037).');
        const { lines, totals } = await prepareImportedLines(context, module, input.lines, input.rateDate ?? input.serviceTo, input.totals, discount);

        const stored = await storeOriginalPdf(context, module, { pdfBase64: input.pdfBase64, relatesTo: input.relatesTo, fileName: `invoice-${input.number}.pdf`, maxFileBytes });
        const { pdf, retentionBasis, retentionExpired } = stored;

        const document = await documents.importIssued({
          type: 'invoice',
          kind: input.importedAs === 'advance_invoice' ? 'advance' : 'regular',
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
          discount,
          lines,
          pdf,
          title: titleValue(input.title) ?? null,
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
      name: 'invoice.import_cancellation',
      description:
        'Bring in a cancellation document that another system issued for an invoice that was brought in with invoice.import_issued. It becomes an ISSUED document of type cancellation and origin import: ' +
        "the number of the other system exactly as it is (nothing is taken from MARIE's cancellation sequence), the issue date, the ORIGINAL PDF as its file (stored write-once with the retention of an issued invoice), " +
        "and the contact, the buyer's address as printed, the lines and the totals of the invoice, negated the way MARIE's own cancellation documents carry them. MARIE does not render it, takes no snapshot and writes no e-invoice data; " +
        "MARIE's own check for issuing is NOT run: the document was issued elsewhere, and its record says so. The cancellation is linked to the invoice (relation cancels), which becomes cancelled. " +
        'It works for an imported invoice without a contact (unlike invoice.cancel, which renders a document of MARIE). ' +
        'Refused: the invoice was not imported (not_imported), has payments (has_payments; pay back or reverse them first), is cancelled already (already_cancelled), is not issued (wrong_status), ' +
        'the issue date is before the invoice date (invalid_input), the number belongs to another cancellation document (number_conflict). ' +
        'The external reference (source kind of the caller, target type document) is written in the same transaction; a second call for the same source record changes nothing and answers created: false.',
      input: z.object({
        runId: id.optional(),
        sourceSystem: name,
        sourceKind: name,
        /** The id of the cancellation record in the source (not the invoice's). */
        sourceId: z.string().min(1).max(200),
        /** The invoice in MARIE that the cancellation cancels: an invoice of origin import. */
        invoiceId: id,
        number: z.string().trim().min(1).max(100),
        issueDate: isoDate,
        /** The language of the original is not known to MARIE: German unless the caller says otherwise. */
        language: z.enum(['de-AT', 'en']).default('de-AT'),
        headerText: z.string().trim().min(1).max(2000).nullable().default(null),
        footerText: z.string().trim().min(1).max(2000).nullable().default(null),
        /** The date the record relates to, for the retention period: the latest of the invoice date and its payments. Default: the issue date. */
        relatesTo: isoDate.optional(),
        /** The original PDF, base64. */
        pdfBase64: z.string().min(1).max(base64Length(maxFileBytes)).optional(),
      }),
      output: z.object({
        cancellation: documentOutput,
        original: documentOutput,
        /** False when the source record was imported before. */
        created: z.boolean(),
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
          if (found === undefined || found.type !== 'cancellation') throw new InvoicingError('not_found', 'The document of this reference does not exist.');
          const link = found.links.find((entry) => entry.relation === 'cancels' && entry.fromDocumentId === found.id);
          if (link === undefined) throw new InvoicingError('not_found', 'The cancellation of this reference is not linked to an invoice.');
          return { cancellation: await toDocumentOutput(context, found), original: await toDocumentOutput(context, await requireDocument(context, link.toDocumentId)), created: false };
        }
        const original = await requireDocument(context, input.invoiceId, { forUpdate: true });
        if (original.type !== 'invoice') throw new InvoicingError('wrong_status', 'Only an invoice can be cancelled.');
        if (original.origin !== 'import') {
          throw new InvoicingError('not_imported', 'This invoice was issued by MARIE. A cancellation document issued in another system can only cancel an invoice that was issued in another system; cancel this one with invoice.cancel.');
        }
        if (original.status === 'cancelled') throw new InvoicingError('already_cancelled', 'The invoice is cancelled already.');
        if (original.status === 'draft' || original.status === 'reopened') throw new InvoicingError('wrong_status', 'Only an issued invoice can be cancelled.');
        const live = original.payments.filter((payment) => payment.state !== 'reversed');
        if (live.some((payment) => payment.state === 'draft') || live.reduce((sum, payment) => sum + payment.amount, 0) !== 0) {
          throw new InvoicingError(
            'has_payments',
            'Payments are recorded on this invoice. Pay back what was paid in full (invoice.record_refund, then post it), or reverse the posted payment entries (journal.reverse) or discard the draft ones (journal.draft.discard) first; then bring in the cancellation.',
          );
        }
        if (original.status !== 'issued') throw new InvoicingError('wrong_status', 'Only an issued invoice can be cancelled.');
        if (original.number === null) throw new InvoicingError('nothing_to_cancel', 'The invoice has no number.');
        if (input.issueDate < original.issueDate) throw new InvoicingError('invalid_input', 'The cancellation is dated before the invoice it cancels.');
        if ((await documents.cancellationsByNumber([input.number])).length > 0) {
          throw new InvoicingError('number_conflict', 'A cancellation document with this number exists already. Nothing was imported.');
        }
        const module = countries.get((await organizationOf(context)).country);
        // Lines and totals the way MARIE's own cancellation documents carry them: the invoice's, negated.
        const lines: DocumentLineRecord[] = original.lines.map((line) => ({
          ...line,
          quantityMilli: -line.quantityMilli,
          discountAmount: line.discountAmount === null ? null : -line.discountAmount,
          discountNet: -line.discountNet,
          net: -line.net,
          tax: -line.tax,
          gross: -line.gross,
        }));
        const totals: DocumentTotals = {
          net: -original.totals.net,
          tax: -original.totals.tax,
          gross: -original.totals.gross,
          byRate: original.totals.byRate.map((rate) => ({ ...rate, net: -rate.net, tax: -rate.tax })),
        };
        const { pdf } = await storeOriginalPdf(context, module, { pdfBase64: input.pdfBase64, relatesTo: input.relatesTo ?? input.issueDate, fileName: `cancellation-${input.number}.pdf`, maxFileBytes });
        const document = await documents.importIssued({
          type: 'cancellation',
          kind: 'regular',
          number: input.number,
          contactId: original.contactId,
          buyerAddress: original.buyerAddress,
          issueDate: input.issueDate,
          serviceFrom: original.serviceFrom,
          serviceTo: original.serviceTo,
          dueDate: null,
          currency: original.currency,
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
        await documents.linkCancellation(document.id, original.id);
        return {
          cancellation: await toDocumentOutput(context, await requireDocument(context, document.id)),
          original: await toDocumentOutput(context, await requireDocument(context, original.id)),
          created: true,
        };
      },
    }),
  );

  registry.register(
    defineCommand({
      name: 'estimate.import_issued',
      description:
        'Bring in an estimate (Angebot) that another system issued (docs/spikes/0017-import-sevdesk-notes.md, "Estimates"). It becomes an ISSUED estimate of origin import: the number of the other system exactly as it is ' +
        "(nothing is taken from MARIE's estimate sequence), the date, the contact if there is one, the buyer's address as it was printed, the texts, the lines (income account, tax code, net, tax and rate as the other system has them), " +
        'the totals, and the ORIGINAL PDF as its file (stored write-once with the retention of an issued invoice). It has no validity (validUntil is empty) and no snapshot of the seller, the buyer or the tax profile; MARIE does not render it. ' +
        'status says what the other system had made of it: issued, accepted or declined (estimate.mark changes it afterwards, like for any estimate). ' +
        'The tax codes are checked on rateDate (default: the estimate date), because the date of an old estimate may lie before what the country module knows. ' +
        'The external reference (source kind of the caller, target type document) is written in the same transaction; a second call for the same source record changes nothing. ' +
        'A number that another estimate has is refused (number_conflict).',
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
        currency: z.string().regex(/^[A-Z]{3}$/, 'ISO 4217 code, upper case'),
        /** The language of the original is not known to MARIE: German unless the caller says otherwise. */
        language: z.enum(['de-AT', 'en']).default('de-AT'),
        headerText: z.string().trim().min(1).max(2000).nullable(),
        footerText: z.string().trim().min(1).max(2000).nullable(),
        status: z.enum(['issued', 'accepted', 'declined']),
        lines: z.array(importedLine).min(1).max(200),
        /** What the other system shows as the totals: after the discount on the whole document, when there is one. */
        totals: z.object({ net: z.int(), tax: z.int(), gross: z.int() }),
        /**
         * A discount on the whole estimate, as an amount in net (ADR-0037, point 8). The `net` of each line is then before it, and MARIE spreads it over the tax rates and the lines
         * as it does for its own estimates and works out the tax again (`tax` of the lines is not used); the result must give `totals`, or nothing is imported (`validation_failed`).
         */
        discount: z.object({ amount: z.int().min(1) }).strict().nullable().optional(),
        /** The original PDF, base64. */
        pdfBase64: z.string().min(1).max(base64Length(maxFileBytes)).optional(),
        /** The title the other system had (ADR-0068). */
        title: titleInput.optional(),
        /** The date whose tax codes the lines are checked against, instead of the estimate date (old estimates lie before what the country module knows): the cut-over date. */
        rateDate: isoDate.optional(),
      }),
      output: z.object({
        id,
        /** False when the source record was imported before. */
        created: z.boolean(),
        number: z.string(),
        status: z.string(),
        fileStored: z.boolean(),
        /** The bytes belong to another file already (the hash is unique): the estimate has no file. */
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
          if (found === undefined || found.type !== 'estimate' || found.number === null) throw new InvoicingError('not_found', 'The estimate of this reference does not exist.');
          return { id: found.id, created: false, number: found.number, status: found.status, fileStored: false, fileShared: false, retentionBasis: null, retentionExpired: false };
        }
        const organization = await organizationOf(context);
        if (input.currency !== organization.baseCurrency) throw new InvoicingError('foreign_currency_unsupported', 'Foreign currencies are not supported yet.');
        if (input.contactId !== null) await requireContact(context, input.contactId, { allowArchived: true });
        if ((await documents.estimatesByNumber([input.number])).length > 0) {
          throw new InvoicingError('number_conflict', 'An estimate with this number exists already. Nothing was imported.');
        }
        const module = countries.get(organization.country);
        const discount = input.discount ?? null;
        const { lines, totals } = await prepareImportedLines(context, module, input.lines, input.rateDate ?? input.issueDate, input.totals, discount);
        const { pdf, retentionBasis, retentionExpired } = await storeOriginalPdf(context, module, {
          pdfBase64: input.pdfBase64,
          relatesTo: input.issueDate,
          fileName: `estimate-${input.number}.pdf`,
          maxFileBytes,
          label: 'an estimate',
        });
        const created = await documents.importIssued({
          type: 'estimate',
          kind: 'regular',
          number: input.number,
          contactId: input.contactId,
          buyerAddress: input.buyerAddress,
          issueDate: input.issueDate,
          // an estimate has no due date, and its date of supply is its date (a rule of the database)
          serviceFrom: input.issueDate,
          serviceTo: input.issueDate,
          dueDate: null,
          currency: input.currency,
          language: input.language,
          headerText: input.headerText,
          footerText: input.footerText,
          totals,
          discount,
          lines,
          pdf,
          title: titleValue(input.title) ?? null,
        });
        await imports.addReference({
          sourceSystem: input.sourceSystem,
          sourceKind: input.sourceKind,
          sourceId: input.sourceId,
          sourceNumber: input.number,
          sourceFingerprint: null,
          targetType: 'document',
          targetId: created.id,
          importRunId: input.runId ?? null,
        });
        const document = input.status === 'issued' ? created : await documents.setEstimateStatus(created.id, input.status);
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
      name: 'estimate.import_link',
      description:
        'Link an estimate that another system issued to the invoice that was made from it there (relation converted_to, like estimate.convert makes it; docs/spikes/0017-import-sevdesk-notes.md, "Estimates"). ' +
        'Both documents must have been brought in (origin import): the estimate with estimate.import_issued, the invoice with invoice.import_issued. The invoice may be in any status but draft, the estimate is issued, accepted or declined; ' +
        'its status does not change. Several invoices may come from one estimate. Such a link is never deleted. A second call for the same pair changes nothing and answers created: false. ' +
        'Refused: a document that does not exist (not_found), a document that is not of origin import or of the wrong type (invalid_input).',
      input: z.object({ runId: id.optional(), estimateId: id, invoiceId: id }),
      output: z.object({ estimateId: id, invoiceId: id, created: z.boolean() }),
      scope: 'import:write',
      risk: 'irreversible',
      handler: async (input, context) => {
        const documents = context.tx.get(DOCUMENT_STORE);
        const estimate = await requireDocument(context, input.estimateId, { forUpdate: true });
        const invoice = await requireDocument(context, input.invoiceId, { forUpdate: true });
        if (estimate.type !== 'estimate' || invoice.type !== 'invoice') throw new InvoicingError('invalid_input', 'An estimate is linked to an invoice.');
        if (estimate.origin !== 'import' || invoice.origin !== 'import') {
          throw new InvoicingError('invalid_input', 'Only an estimate and an invoice that were brought in from another system are linked this way; estimate.convert makes the link for the documents of MARIE.');
        }
        if (estimate.links.some((link) => link.relation === 'converted_to' && link.fromDocumentId === estimate.id && link.toDocumentId === invoice.id)) {
          return { estimateId: estimate.id, invoiceId: invoice.id, created: false };
        }
        if (estimate.status === 'draft' || invoice.status === 'draft') throw new InvoicingError('invalid_input', 'A draft is not linked.');
        await documents.linkConversion(estimate.id, invoice.id);
        return { estimateId: estimate.id, invoiceId: invoice.id, created: true };
      },
    }),
  );

  registry.register(
    defineCommand({
      name: 'estimate.find_by_number',
      description:
        'Read only: which of these estimate numbers exist already, whatever their origin, with the id of the estimate, whether it was issued by MARIE or imported, and the external reference it was imported from (source system, kind and id), if any. ' +
        'Used to check the numbers of estimates that are about to be imported against the estimates that exist.',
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
      scope: 'estimates:read',
      risk: 'read',
      handler: async (input, context) => {
        const imports = context.tx.get(IMPORT_STORE);
        const hits = await context.tx.get(DOCUMENT_STORE).estimatesByNumber(input.numbers);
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

  registry.register(
    defineCommand({
      name: 'invoice.find_cancellation_by_number',
      description:
        'Read only: which of these cancellation document numbers exist already, whatever their origin, with the id of the cancellation document, whether it was issued by MARIE or imported, and the external reference it was imported from (source system, kind and id), if any. ' +
        'Used to check the numbers of cancellation documents that are about to be imported against the ones that exist.',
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
        const hits = await context.tx.get(DOCUMENT_STORE).cancellationsByNumber(input.numbers);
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
