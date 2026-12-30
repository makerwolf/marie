/**
 * Receipt commands (docs/DATA_MODEL.md 6, docs/spikes/0016-receipts-files-notes.md).
 * Country-neutral: the retention period, the tax codes and the posting rules come
 * from the country module of the organization through the `CountryRegistry`; the
 * bytes of files live behind the `FileStore` port.
 *
 * Scopes: `receipts:read` (list, get), `receipts:write` (capture, update, review,
 * book), `files:read` (the original document itself). The last one is separate on
 * purpose: giving an agent the document means giving it to whatever model the agent
 * runs on (docs/AI.md), which is a different decision from letting it see the
 * extracted fields.
 *
 *   inbox --update--> needs_review --mark_ready--> ready --book (draft entry)--> ready + draft
 *      \                  \                           \--journal.post--> booked
 *       \-----------------\--reject--> rejected --reopen--> needs_review | inbox
 *
 * The step from `ready` to `booked` is not a command: it is the posting of the
 * entry (see the migration), and it is undone by discarding the draft or
 * reversing the posted entry.
 */
import { COMMIT_HOOKS, followDocument, defineCommand, type CommandRegistry, type CountryRegistry, type HandlerContext } from '@marie/core';
import {
  FILE_STORE,
  base64Length,
  checkUpload,
  decodeBase64,
  DEFAULT_MAX_FILE_BYTES,
  sanitizeFileName,
  sha256Hex,
} from '@marie/files';
import { LEDGER_STORE, LedgerError, assetRulesOf, checkAssetChoice, entryOutput, organizationOf } from '@marie/ledger';
import { z } from 'zod';
import { bookReceipt } from './commands-booking.js';
import { registerReceiptOwedTaxCommands } from './commands-owed-tax.js';
import { registerReceiptFileCommands } from './commands-files.js';
import { registerExtractionSettingsCommands } from './commands-extraction-settings.js';
import { registerReceiptImportAndFileCommands } from './commands-import-files.js';
import { countryModuleOf, intraCommunityPurchaseCodeOf, owedCodeForCategory, proposalEnvironmentOf, registerReceiptProposalCommands, taxCodeRatesOf } from './commands-proposals.js';
import { describeFromHistory, supplierKeyOf } from './supplier-history.js';
import { namesUnrelated } from './supplier-name.js';
import { registerReceiptSeriesCommands } from './commands-series.js';
import {
  MODEL_READABLE,
  askForRulesReading,
  readingSetting,
  noProviderMessage,
  ownIdentityOf,
  supplierNameOf,
  type ModelExtractionRequest,
  type ReceiptCommandOptions,
  assertEditable,
  assertKindFits,
  direction,
  extractionHintInput,
  hintOf,
  id,
  isoDate,
  kind,
  lineInput,
  minorUnits,
  paymentHints,
  personOf,
  predictionInput,
  receiptChecks,
  receiptWithStateOutput,
  auditWithoutDuplicates,
  redactReceiptForAudit,
  repository,
  requireReceipt,
  codesWithTax,
  codesOwedByRecipient,
  retainUntil,
  retainUntilSafe,
  roleOfAddedFile,
  furtherPagesOf,
  firstRangeOf,
  receiptStateOf,
  currency,
  toDetailWithState,
  today,
  resolvePrivateShares,
  type ResolvedLine,
  inputTaxCodesOf,
} from './commands-shared.js';
import { paymentDifferenceProblems } from './checks.js';
import { JOINT_RULES_REASONS, MODEL_FAILURE_CODES, problemOf, proposeFromPrediction, type DocumentNoteCode } from './extraction.js';
import {
  EXTRACTION_OUTCOMES,
  FILE_SOURCES,
  MAX_RECEIPT_FILES,
  RECEIPT_FILE_ROLES,
  ReceiptError,
  defaultKindOf,
  documentLines,
  kindFitsDirection,
  type FileSource,
  type NewReceiptLine,
  type ReceiptDetail,
  type ReceiptDirection,
  type ReceiptPatch,
} from './repository.js';
import { BUYER_NOT_ORGANIZATION, buyerIsNotOrganization, proposeFromStructured, type StructuredInvoice } from './structured.js';

export type { BookReceiptInput, ImportedFileInput, ReceiptBookingPlan } from './commands-booking.js';
export { REPLACED_BY_DOCUMENT_REASON, seriesHintsOf } from './commands-series.js';
export { OWED_TAX_OPEN_LIMIT, owedTaxPort } from './commands-owed-tax.js';
export { attachReceiptBooking, bookReceipt, planReceiptBooking, storeReceiptBooking } from './commands-booking.js';
export type { ExtractionPort, ExtractionRequest, ModelExtractionRequest, OwnIdentity, ReceiptCommandOptions, RulesExtractionRequest, ReadingFile } from './commands-shared.js';

/**
 * The logic of `receipt.mark_ready`: the receipt becomes ready to book and the acting person or agent is recorded as its reviewer. A receipt that is ready
 * already stays as it is (its reviewer too). Refused (`ReceiptError`) when it may not be edited or the checks find an error. Commands that review a
 * receipt for a reason of their own (a bank proposal for a receipt of a series) call this and no copy of it.
 */
export async function markReceiptReady(context: HandlerContext, receiptId: string, countries?: CountryRegistry): Promise<void> {
  const receipt = await requireReceipt(context, receiptId);
  if (receipt.status === 'ready') return;
  assertEditable(receipt);
  const errors = (await receiptChecks(context, receipt, countries, [])).filter((check) => check.severity === 'error');
  if (errors.length > 0) {
    throw new ReceiptError('not_ready', `The receipt cannot be marked ready: ${errors.map((check) => check.message).join(' ')}`);
  }
  await repository(context).setStatus(receiptId, { status: 'ready', reviewedBy: { type: context.actor.type, id: context.actor.id }, rejectedReason: null });
}

/** The longest description of a line (as in the extraction). */
const LINE_DESCRIPTION_MAX = 300;

export function registerReceiptCommands(registry: CommandRegistry, countries: CountryRegistry, options: ReceiptCommandOptions = {}): void {
  const maxFileBytes = options.maxFileBytes ?? DEFAULT_MAX_FILE_BYTES;
  const extraction = options.extraction;

  const withState = (context: Parameters<typeof toDetailWithState>[0], detail: Parameters<typeof toDetailWithState>[2], asking = false) =>
    toDetailWithState(context, extraction, detail, asking, countries);

  registry.register(
    defineCommand({
      name: 'receipt.capture',
      description:
        'Store an incoming document (PDF, JPEG, PNG or XML, base64) as a receipt in the inbox. A model should use receipt.request_upload and send the file to the address it answers with instead: one request through MCP is at most 1 MiB. direction says what the document is about: expense (default) is a document ' +
        'about money paid out (an invoice, a till receipt, a credit note of a supplier); income is a document of another party about money received (a payout statement, a credit note ' +
        'in place of an invoice, a grant notice). The kind must fit the direction (kind_not_for_direction): expense takes invoice, till_receipt, credit_note, other; income takes self_billing, other (default other). ' +
        'Reading the document never changes the direction. The type of the file is decided from the content, ' +
        'not from the name. If the same bytes were captured before, nothing is stored again and the result points to the existing receipt (duplicateOf). The same document in another file (a scan, a photo) has other bytes: it is stored, and the `duplicates` of receipt.get name the other receipts once its values are read. ' +
        'If the file is or contains a structured e-invoice (CII/ZUGFeRD/Factur-X, UBL, ebInterface; XML, or a PDF with an attached XML), its values ' +
        'are proposed: the receipt then starts in needs_review with header, payment hints and one line per VAT breakdown row (no category, no tax code), ' +
        'and the result says where they came from (extraction). Otherwise, when the organization turned a local model on (extractionState.providerOn; its setting says extractionState.setting, see extraction_settings.get), a job reads the document in the background after this command: the receipt stays in the inbox until the job ends (extractionState.jobRunning), then it is in needs_review with the values the model read as a proposal, each with a level (see receipt.get), or it has a failed run and stays in the inbox. Without a model the rules of MARIE read the text of the document on the server (a PDF with a text layer; a photo, a scan or a PDF without text only when the server has the model files of its text recognition, see extraction_settings.get textRecognition): the receipt then goes to needs_review with a run of the method rules, or stays in the inbox when nothing useful was read; otherwise enter the values with receipt.update. ' +
        'With a model the rules read the same text next to the model (for a photo or scan the text that the server recognised, once per document) and the two readings are merged per field: agreeing values are confirmed (reason readers_agree), different ones keep the value from the text and are marked (readers_differ), values only the rules read are marked read_by_rules; if the model fails, the values of the rules are stored instead (a run of the method rules with the cause as a problem). ' +
        'readLater: true keeps the model from starting: the receipt waits unread in the inbox until receipt.extract is called (to ask the person first what the document is for). Nothing is ever ready or booked by capture. ' +
        'morePages: true says that further pages of the same document follow: nothing is read after the capture, neither by the model nor by the rules (a structured e-invoice in the first file is still parsed). Then call receipt.attach_file for each further page and receipt.extract once, so that all pages are read together (ADR-0065).',
      input: z.object({
        /** Metadata only: shortened and cleaned, never used as a path. */
        fileName: z.string().min(1).max(1000),
        contentBase64: z.string().min(1).max(base64Length(maxFileBytes)),
        /** Defaults from the channel the call came in on. */
        source: z.enum(FILE_SOURCES).optional(),
        /** `expense` (default): a document about money paid out. `income`: a document of another party about money received (a payout statement, a credit note in place of an invoice). */
        direction: direction.default('expense'),
        /** Default `invoice` for an expense, `other` for income. An expense takes invoice, till_receipt, credit_note, other; income takes self_billing, other (kind_not_for_direction otherwise). */
        kind: kind.optional(),
        /** What the document is, in the person's words (at most 200 characters); the assigning step of the model reading uses it. Not booked. Ignored for a structured e-invoice (no model reads it). */
        extractionHint: extractionHintInput.optional(),
        /** True: the model does not start by itself; `receipt.extract` starts it. A structured e-invoice is read either way. */
        readLater: z.boolean().optional(),
        /** True: further pages follow with `receipt.attach_file`; nothing is read after this capture (no model, no rules), `receipt.extract` reads all pages once. */
        morePages: z.boolean().optional(),
      }),
      output: z.object({
        /** False when the bytes existed already. */
        created: z.boolean(),
        /** The receipt that holds these bytes already, if any (the oldest when several do). Then `receipt` is that one. */
        duplicateOf: id.nullable(),
        /** Every receipt that holds these bytes already, oldest first (ADR-0066: a file with several documents is held by several receipts, each with its pages); empty for a new file. */
        duplicateOfAll: z.array(id),
        receipt: receiptWithStateOutput,
      }),
      scope: 'receipts:write',
      risk: 'draft',
      inverse: 'receipt.reject',
      // The audit log says what was offered, not the document again.
      auditInput: (input) => {
        const bytes = Buffer.from(input.contentBase64, 'base64');
        return { fileName: input.fileName, source: input.source ?? null, direction: input.direction, kind: input.kind ?? null, hasExtractionHint: hintOf(input.extractionHint) !== null, ...(input.readLater === true && { readLater: true }), ...(input.morePages === true && { morePages: true }), size: bytes.length, sha256: sha256Hex(bytes) };
      },
      auditOutput: (output) => ({ created: output.created, duplicateOf: output.duplicateOf, duplicateOfAll: output.duplicateOfAll, receipt: redactReceiptForAudit(output.receipt) }),
      handler: async (input, context) => {
        // `?? 'expense'`: a caller that runs the handler without the schema (a test of the transaction) leaves the default out.
        const captureDirection = input.direction ?? 'expense';
        const captureKind = input.kind ?? defaultKindOf(captureDirection);
        assertKindFits(captureDirection, captureKind);
        const bytes = decodeBase64(input.contentBase64, maxFileBytes);
        const mimeType = checkUpload(bytes, { maxBytes: maxFileBytes });
        const sha256 = sha256Hex(bytes);
        const repo = repository(context);

        const holders = await repo.findAllByContent(sha256);
        const existing = holders[0];
        if (existing !== undefined) {
          // Nothing new is recorded. But if the store lost the bytes (a disk that was restored from an old backup),
          // this upload is the chance to put them back: the same hash, the same key, written without overwriting.
          const store = context.tx.get(FILE_STORE);
          const known = existing.files.find((file) => file.sha256 === sha256);
          if (known !== undefined && !(await store.exists(context.organizationId, known.storageKey))) {
            await store.put(context.organizationId, bytes);
          }
          // The same file again, its receipt still unread in the inbox (the reading was never asked for, or read nothing): the rules read it now (ADR-0060).
          const asking = await askForRulesReading(context, options, existing);
          return { created: false, duplicateOf: existing.id, duplicateOfAll: holders.map((holder) => holder.id), receipt: await withState(context, existing, asking) };
        }

        const organization = await organizationOf(context);
        const source: FileSource = input.source ?? (context.channel === 'mcp' ? 'mcp' : context.channel === 'mail' ? 'mail' : 'upload');
        // Bytes first: the database refuses nothing about them, and a rolled-back command leaves at most a harmless orphan.
        const blob = await context.tx.get(FILE_STORE).put(context.organizationId, bytes);
        let invoice: StructuredInvoice | undefined;
        if (options.readStructured !== undefined) {
          try {
            invoice = await options.readStructured(bytes, mimeType);
          } catch {
            invoice = undefined; // a reader that fails never stops the capture
          }
        }
        const proposal = invoice === undefined ? undefined : proposeFromStructured(invoice, captureKind, captureDirection);
        let notForUs = false;
        // The buyer of an e-invoice is the organization only for an expense; the document of an income receipt names the other party as its issuer.
        if (captureDirection === 'expense' && invoice !== undefined && invoice.buyer?.vatId != null && options.ownVatId !== undefined) {
          try {
            notForUs = buyerIsNotOrganization(invoice, await options.ownVatId(context));
          } catch {
            notForUs = false; // a lookup that fails never stops a capture
          }
        }
        const { receipt, duplicate } = await repo.createFromFile({
          file: {
            sha256: blob.sha256,
            size: blob.size,
            mimeType,
            originalName: sanitizeFileName(input.fileName),
            storageKey: blob.storageKey,
            source,
            retainUntil: retainUntil(countries, organization.country, today(context)),
          },
          kind: proposal?.kind ?? captureKind,
          direction: captureDirection,
          ...(invoice !== undefined &&
            proposal !== undefined && {
              proposal: { patch: proposal.patch, lines: proposal.lines },
              extraction: {
                method: 'structured' as const,
                syntax: invoice.syntax,
                specification: invoice.specification,
                container: invoice.container,
                result: invoice,
                problems: [
                  ...invoice.problems,
                  ...proposal.extraProblems,
                  ...(notForUs ? [{ code: BUYER_NOT_ORGANIZATION, message: 'The buyer VAT id of the e-invoice differs from the VAT id of the organization.' }] : []),
                ].map((problem) => ({ code: problem.code, message: problem.message })),
              },
            }),
        });
        // A hint helps the model only: a structured e-invoice (no model run) takes none, a known document keeps what it has.
        const hint = hintOf(input.extractionHint);
        if (!duplicate && proposal === undefined && hint !== null) await repo.updateHeader(receipt.id, { extractionHint: hint });
        if (!duplicate && proposal?.patch.issueDate !== undefined && proposal.patch.issueDate !== null) {
          // As receipt.update does: the file is kept for the period that follows the date of the document.
          await repo.extendRetention(receipt.id, retainUntilSafe(countries, organization.country, proposal.patch.issueDate, today(context)));
        }
        // No structured values and a model is on: it reads the document after this command has committed, never inside it.
        let asking = false;
        const file = receipt.files[0];
        const userId = personOf(context);
        const reading = input.readLater !== true && input.morePages !== true && !duplicate && proposal === undefined && MODEL_READABLE.test(mimeType) && file !== undefined && userId !== undefined ? await readingSetting(context, options) : undefined;
        if (extraction !== undefined && reading !== undefined && file !== undefined && userId !== undefined) {
          if (extraction.reserve(context.organizationId, receipt.id)) {
            asking = true;
            const request: ModelExtractionRequest = { kind: 'model', organizationId: context.organizationId, receiptId: receipt.id, fileId: file.id, storageKey: file.storageKey, mimeType, userId, own: await ownIdentityOf(context, options), ...(furtherPagesOf(receipt.files).length > 0 && { furtherPages: furtherPagesOf(receipt.files) }), ...reading };
            context.tx.get(COMMIT_HOOKS).add(
              () => extraction.start(request),
              () => extraction.release(context.organizationId, receipt.id),
            );
          }
        } else if (!duplicate && proposal === undefined && input.morePages !== true) {
          // No structured values and no model set up (or none asked for yet): the rules read the text layer of a PDF after the commit (ADR-0060). A question about the model (readLater) does not hold them back.
          asking = await askForRulesReading(context, options, receipt);
        }
        return { created: !duplicate, duplicateOf: duplicate ? receipt.id : null, duplicateOfAll: duplicate ? [receipt.id] : [], receipt: await withState(context, (await repo.get(receipt.id)) ?? receipt, asking) };
      },
    }),
  );

  registry.register(
    defineCommand({
      name: 'receipt.attach_file',
      description:
        'Add a document (PDF, JPEG, PNG or XML, base64) to a receipt as a further file, at the end of its files (ADR-0065): the second photo of a receipt, the delivery note, ' +
        'A model should use receipt.request_upload and send the file to the address it answers with instead: one request through MCP is at most 1 MiB. ' +
        'or the document a receipt series made on its due day waits for. A receipt holds up to 20 files (too_many_files). role says what the file is: page (default; a part of the document, ' +
        'read together with the other pages) or attachment (kept with the receipt, never read). The first file of a receipt is always a page. An XML file on a receipt that has a file, and any file on a receipt whose values ' +
        'came from a structured e-invoice, is stored as an attachment whatever role says. The file is checked by its content, stored and kept like a captured one (the retention follows the issue date of the receipt, else today). ' +
        'Only for a receipt that is neither booked, imported, rejected nor frozen (no booking draft): for a booked receipt see receipt.add_late_file, for a receipt that exists as a receipt of its own see receipt.merge. ' +
        'The bytes must be new to the organization (duplicate_file: the same document is stored for another receipt already). ' +
        'Nothing is read from the document and no value of the receipt changes: no model runs and no e-invoice is parsed; a page that came after the latest reading shows as unreadPages, and receipt.extract with replace reads the document again with all its pages. The receipt keeps its status.',
      input: z.object({
        receiptId: id,
        file: z.object({
          /** Metadata only: shortened and cleaned, never used as a path. */
          fileName: z.string().min(1).max(1000),
          contentBase64: z.string().min(1).max(base64Length(maxFileBytes)),
        }),
        /** `page` (default) or `attachment`; see the description. */
        role: z.enum(RECEIPT_FILE_ROLES).default('page'),
      }),
      output: receiptWithStateOutput,
      scope: 'receipts:write',
      risk: 'draft',
      inverse: 'receipt.detach_file',
      // The audit log says what was offered, not the document again.
      auditInput: (input) => {
        const bytes = Buffer.from(input.file.contentBase64, 'base64');
        return { receiptId: input.receiptId, fileName: input.file.fileName, role: input.role ?? 'page', size: bytes.length, sha256: sha256Hex(bytes) };
      },
      auditOutput: (output) => redactReceiptForAudit(output),
      handler: async (input, context) => {
        const repo = repository(context);
        await repo.lockForUpdate(input.receiptId);
        const receipt = await requireReceipt(context, input.receiptId);
        assertEditable(receipt);
        if (receipt.files.length >= MAX_RECEIPT_FILES) throw new ReceiptError('too_many_files', `A receipt holds at most ${MAX_RECEIPT_FILES} files.`);
        const requested = input.role ?? 'page';
        if (receipt.files.length === 0 && requested === 'attachment') throw new ReceiptError('invalid_input', 'The first file of a receipt is a page: give role page, or attach the file to a receipt that has one.');
        const bytes = decodeBase64(input.file.contentBase64, maxFileBytes);
        const mimeType = checkUpload(bytes, { maxBytes: maxFileBytes });
        const sha256 = sha256Hex(bytes);
        const existing = await repo.findByContent(sha256);
        if (existing !== undefined) throw new ReceiptError('duplicate_file', 'This document is stored for another receipt already.');
        const organization = await organizationOf(context);
        const source: FileSource = context.channel === 'mcp' ? 'mcp' : context.channel === 'mail' ? 'mail' : 'upload';
        const blob = await context.tx.get(FILE_STORE).put(context.organizationId, bytes);
        await repo.attachFile(
          input.receiptId,
          {
            sha256: blob.sha256,
            size: blob.size,
            mimeType,
            originalName: sanitizeFileName(input.file.fileName),
            storageKey: blob.storageKey,
            source,
            retainUntil: retainUntilSafe(countries, organization.country, receipt.issueDate ?? today(context), today(context)),
          },
          roleOfAddedFile(receipt, mimeType, requested),
        );
        return withState(context, await requireReceipt(context, input.receiptId));
      },
    }),
  );

  registry.register(
    defineCommand({
      name: 'receipt.extract',
      description:
        'Ask for the document of a receipt to be read, all its pages together (ADR-0065: the files with the role page, up to the first two and the last where only three can be read): by the local model of the organization when one is set up, else by the rules of MARIE alone (no model needed, a PDF with a text layer, or a scan or photo when the server has its text recognition; no_provider when nothing can read the first file). One in the inbox (a retry after a failed run, or a receipt captured before the model was turned on), ' +
        'or, with replace: true, one in needs_review that was read before or filled by hand (the prompt got better, a first run failed half, a better model was chosen). For all receipts that wait in the inbox, see receipt.extract_inbox. ' +
        'The command returns at once; a job reads the document in the background (minutes at most), then stores the run. Poll receipt.get: extractionState.jobRunning is true meanwhile. A run stores the files it read (extraction.fileIds); unreadPages of receipt.get says how many pages came after the latest run. ' +
        'With a model the text of the document (a text layer, or for a photo or scan the text recognised by the server) is also read by the rules of MARIE and the two readings are merged per field (reasons readers_agree, readers_differ, read_by_rules); when the model fails on a first reading, the values of the rules are stored with the cause as a problem, on a second reading (replace) the receipt stays as it is and a failed run is stored. ' +
        'What replace does: every header value the new run reads OVERWRITES the value of the receipt, also one a person changed; a value the run does not read stays as it is. ' +
        'The lines of the receipt (with their categories, tax codes, private shares and asset choices) are REPLACED by the lines the run proposes, but only if the run proposes at least one; a run without lines leaves the lines alone. ' +
        'The receipt stays in needs_review. A failed run changes nothing on the receipt and is stored as a failed run; if the receipt was changed or left needs_review while the model read, the run is stored and not applied (outcome not_applied). ' +
        'Earlier runs stay stored; receipt.get shows the newest one. For a receipt in the inbox replace changes nothing. ' +
        'extractionHint (optional, at most 200 characters) is stored on the receipt first and used by the assigning step; it is also the description of the line when the reading gives exactly one line; null or empty clears it, absent keeps it. ' +
        'Refused: no_provider (no model is set up and the rules cannot read the first file either: extractionState.setting says whether a model is on), replace_required (the receipt is in needs_review and replace was not given: reading again overwrites what a person entered), ' +
        'wrong_status (the receipt is neither in the inbox nor in needs_review: a ready receipt goes back to review first with receipt.update, a booked, rejected or imported one is not read), ' +
        'structured_run (its values were read from a structured e-invoice: the model is never used for those), series_receipt (the receipt belongs to a receipt series), file_not_found (no file), ' +
        'invalid_input (the file is not a PDF, JPEG or PNG), job_running (a job is working for this receipt already).',
      input: z.object({
        id,
        /** Needed for a receipt in `needs_review`: the new run overwrites its values and replaces its lines. */
        replace: z.boolean().optional(),
        /** Stored on the receipt before the reading starts (null or empty clears it); absent keeps the stored hint. The assigning step uses it. */
        extractionHint: extractionHintInput.nullable().optional(),
        /**
         * True: read the file as one document, although the rules found several documents in it (the proposal of a first reading, `extraction.documentRanges` of receipt.get; ADR-0066 section 4).
         * The job then does not look for documents at all. Absent or false: a PDF without a range may give a new proposal and no values.
         */
        asOneDocument: z.boolean().optional(),
      }),
      output: receiptWithStateOutput,
      scope: 'receipts:write',
      risk: 'draft',
      inverse: 'receipt.reject',
      auditOutput: (output) => redactReceiptForAudit(output),
      handler: async ({ id: receiptId, replace, extractionHint: givenHint, asOneDocument }, context) => {
        const reading = await readingSetting(context, options);
        if (extraction === undefined) throw new ReceiptError('no_provider', await noProviderMessage(context, extraction));
        const receipt = await requireReceipt(context, receiptId);
        const first = receipt.files[0];
        // No model: the rules read, when they can read this document at all (a PDF; a scan or photo only with the server's text recognition). Otherwise nothing reads it.
        const byRules =
          reading === undefined &&
          first !== undefined &&
          MODEL_READABLE.test(first.mimeType) &&
          (first.mimeType === 'application/pdf' || (await extraction.textRecognition?.()) === true) &&
          (receipt.status === 'inbox' || receipt.status === 'needs_review') &&
          receipt.extraction?.method !== 'structured' &&
          receipt.series === null;
        if (reading === undefined && !byRules) throw new ReceiptError('no_provider', await noProviderMessage(context, extraction));
        if (receipt.status !== 'inbox' && receipt.status !== 'needs_review') {
          throw new ReceiptError('wrong_status', `The receipt is ${receipt.status}; only a receipt in the inbox or in needs_review can be read.`);
        }
        if (receipt.extraction?.method === 'structured') throw new ReceiptError('structured_run', 'The values of this receipt were read from a structured e-invoice; a model is not used for it.');
        if (receipt.series !== null) throw new ReceiptError('series_receipt', 'This receipt belongs to a receipt series; a model does not read it.');
        const again = receipt.status === 'needs_review';
        if (again && replace !== true) {
          throw new ReceiptError(
            'replace_required',
            'This receipt was read or filled in already. Reading it again overwrites the header values the reading finds and replaces the lines (if it proposes any), also what a person entered; give replace: true to do that.',
          );
        }
        const file = receipt.files[0];
        if (file === undefined) throw new ReceiptError('file_not_found', 'The receipt has no file.');
        if (!MODEL_READABLE.test(file.mimeType)) throw new ReceiptError('invalid_input', `A reading takes PDF, JPEG and PNG documents, not ${file.mimeType}.`);
        const userId = personOf(context);
        if (userId === undefined) throw new ReceiptError('invalid_input', 'The reading acts for a person; this caller acts for none.');
        if (byRules) {
          if (extraction.isBusy(context.organizationId, receiptId)) throw new ReceiptError('job_running', 'A job is reading this receipt already.');
          if (givenHint !== undefined) await repository(context).updateHeader(receiptId, { extractionHint: hintOf(givenHint) });
          const current = givenHint !== undefined ? await requireReceipt(context, receiptId) : receipt;
          const asked = await askForRulesReading(context, options, current, { ...(again && { replaces: receiptStateOf(current) }), ...(asOneDocument === true && { asOneDocument: true }) });
          if (!asked) throw new ReceiptError('job_running', 'A job is reading this receipt already.');
          return withState(context, current, true);
        }
        if (!extraction.reserve(context.organizationId, receiptId)) throw new ReceiptError('job_running', 'A job is reading this receipt already.');
        // The hint is on the receipt before the job starts (the job reads it from there); a failed command rolls this back and the reservation is released.
        if (givenHint !== undefined) await repository(context).updateHeader(receiptId, { extractionHint: hintOf(givenHint) });
        const current = givenHint !== undefined ? await requireReceipt(context, receiptId) : receipt;
        const further = furtherPagesOf(current.files);
        const request: ModelExtractionRequest = {
          kind: 'model',
          organizationId: context.organizationId,
          receiptId,
          fileId: file.id,
          storageKey: file.storageKey,
          mimeType: file.mimeType,
          userId,
          own: await ownIdentityOf(context, options),
          ...(further.length > 0 && { furtherPages: further }),
          ...firstRangeOf(file),
          ...(asOneDocument === true && { asOneDocument: true }),
          ...(reading as NonNullable<typeof reading>),
          ...(again && { replaces: receiptStateOf(current) }),
        };
        context.tx.get(COMMIT_HOOKS).add(
          () => extraction.start(request),
          () => extraction.release(context.organizationId, receiptId),
        );
        return withState(context, current, true);
      },
    }),
  );

  registry.register(
    defineCommand({
      name: 'receipt.store_extraction',
      description:
        'For the extraction job of the server only (channel job; every other caller is refused with job_only): stores a run of a local model (method model, the default) or of the rules that read the text layer of a PDF or the text recognised from a scan or photo (method rules, no provider, no model) for the file of a receipt and, ' +
        'when the receipt is still in the inbox, proposes its values (header, payment hints, one line per row of the tax breakdown whose arithmetic passed; a category and a tax code only where the job assigned a category or the document names the supply as above) ' +
        'and moves it to needs_review. A note of the text layer that says "intra-Community supply" gives the acquisition tax code of the organization\'s country to the lines of an expense receipt without tax ' +
        '(only when the country module has exactly one such code, and not for a supplier whose VAT id starts with the organization\'s own country code). If the receipt was changed meanwhile, the run is kept and the receipt is left alone (outcome not_applied). A failed run (result.status failed) ' +
        'stores a problem code and no values. A rules run takes no provider, model, digest, categories or failure result (replaces it takes, for a second reading without a model) (a failed or empty reading stores no run); its supplier name is never the reader\'s guess: the command ' +
        'looks the VAT id up among the contacts and the earlier receipts of the same direction (name_by_vat_id) and, else, the guess (supplierNameGuess, never stored or audited) as a search key (name_by_search); none found, no name. ' +
        'A model run may carry providerHost (the host of the OpenAI-compatible provider that answered) and tokens (prompt, cached, completion and reasoning counts the provider reported, reading and assigning together); a rules run takes them only together with modelFailure, as what the failed model was billed. ' +
        'A rules run may carry modelFailure (the code of a model that was asked first and failed): its problem is added to the run, the receipt gets the values of the rules. ' +
        'A model run may carry rulesVersion: the rules read the text of the document (text layer or recognised text) next to the model and the prediction is the merge of both (reasons readers_agree, readers_differ, read_by_rules); the stored pipeline version is then ' +
        '"<pipelineVersion>+<rulesVersion>", and for such a run the VAT id of the merge, when the rules read it, looks up the supplier name in the books first (name_by_vat_id, the model\'s name differing from it adds readers_differ), ' +
        'else the model\'s name stays, and only when the model gave none supplierNameGuess may find one by search (it belongs to a rules run or a model run with rulesVersion). ' +
        'furtherFileIds names the page files after the first that the job read (ADR-0065), stored with the run as extraction.fileIds; one that was moved away to another receipt meanwhile makes the run not_applied. ' +
        'The confidence in the input is a rule value, not a probability. Neither the proposed values nor the receipt are part of the audit log or of the output; read the result with receipt.get.',
      input: z.object({
        receiptId: id,
        fileId: id,
        /** The page files after the first that the job read, in order (ADR-0065). Each must belong to the receipt; one that was moved away meanwhile makes the run `not_applied`. Absent: the first file only. */
        furtherFileIds: z.array(id).max(MAX_RECEIPT_FILES - 1).optional(),
        /** `model` (default): a run of a local model. `rules`: the rules over the text layer of a PDF or the recognised text of a scan or photo (ADR-0060). Each takes only its own fields. */
        method: z.enum(['model', 'rules']).default('model'),
        /** Model runs only. */
        provider: z.string().min(1).max(50).optional(),
        /** Model runs only. */
        model: z.string().min(1).max(200).optional(),
        /** Model runs only. */
        modelDigest: z.string().min(1).max(200).nullable().optional(),
        /** Model runs, and rules runs with `modelFailure`: the host of the OpenAI-compatible provider that answered (ADR-0063 point 7). */
        providerHost: z.string().min(1).max(253).optional(),
        /** Model runs, and rules runs with `modelFailure`: the token counts the provider reported, reading and assigning together (ADR-0063 point 6). */
        tokens: z.object({ prompt: z.int().min(0).nullable(), cached: z.int().min(0).nullable(), completion: z.int().min(0).nullable(), reasoning: z.int().min(0).nullable() }).optional(),
        /** What the reader guessed for the supplier's name (rules runs only): a search key for the names of the books, never a value, never stored, never audited. */
        supplierNameGuess: z.string().min(1).max(300).optional(),
        /** Model runs only: the rules read the text of the document next to the model and `result.prediction` is the merge of both (ADR-0060 slice 3). The version of the rules. */
        rulesVersion: z
          .string()
          .regex(/^[A-Za-z0-9._-]{1,40}$/)
          .optional(),
        /** Rules runs only: a model was asked first and failed with this code; its problem is added to the run, the values are those of the rules. */
        modelFailure: z.enum(MODEL_FAILURE_CODES).optional(),
        pipelineVersion: z.string().min(1).max(100),
        durationMs: z.int().min(0).max(86_400_000),
        /** The assigning step of the job failed or timed out: the run is stored without categories and says so (`categories_not_assigned`). */
        assignFailed: z.boolean().optional(),
        /** The state of the receipt when a second reading was asked for (`receipt.extract` with `replace`); absent for a first reading. Never audited. */
        replaces: z.string().min(1).max(100).optional(),
        /**
         * Rules runs only (ADR-0066 section 4): the file holds several documents, one range per document, in order, not overlapping, at least two. The run is stored with the outcome
         * not_applied and no values; the receipt stays in the inbox. Only for a first reading (not with replaces) of a receipt whose first file has no range.
         */
        documentRanges: z.array(z.object({ pageFrom: z.int().min(1), pageTo: z.int().min(1) })).min(2).max(MAX_RECEIPT_FILES).optional(),
        result: z.discriminatedUnion('status', [
          z.object({
            status: z.literal('read'),
            prediction: predictionInput,
            /** The category the assigning step chose for each proposed line, in order (null: none); checked again by this command. */
            categories: z.array(id.nullable()).max(50).optional(),
          }),
          z.object({ status: z.literal('failed'), failure: z.enum(MODEL_FAILURE_CODES) }),
        ]),
      }),
      // Not the receipt: the audit log keeps the output too, and the values of a proposal are document content.
      output: z.object({ outcome: z.enum(EXTRACTION_OUTCOMES), fieldsStored: z.int() }),
      scope: 'receipts:write',
      risk: 'draft',
      inverse: 'receipt.update',
      channels: ['job'],
      // What was offered, not what was read: the audit log is kept for good and the proposed values are document content.
      auditInput: (input) => ({
        receiptId: input.receiptId,
        fileId: input.fileId,
        ...(input.furtherFileIds !== undefined && { furtherFileIds: input.furtherFileIds }),
        method: input.method ?? 'model',
        provider: input.provider ?? null,
        model: input.model ?? null,
        ...(input.providerHost !== undefined && { providerHost: input.providerHost }),
        ...(input.tokens !== undefined && { tokens: input.tokens }),
        pipelineVersion: input.pipelineVersion,
        ...(input.rulesVersion !== undefined && { rulesVersion: input.rulesVersion }),
        ...(input.modelFailure !== undefined && { modelFailure: input.modelFailure }),
        durationMs: input.durationMs,
        status: input.result.status,
        ...(input.assignFailed === true && { assignFailed: true }),
        ...(input.replaces !== undefined && { replace: true }),
        ...(input.documentRanges !== undefined && { documentRanges: input.documentRanges.length }),
        ...(input.result.status === 'failed' && { failure: input.result.failure }),
        ...(input.result.status === 'read' && { fieldsGiven: Object.entries(input.result.prediction.fields).filter(([, field]) => field?.value != null).map(([name]) => name) }),
      }),
      handler: async (input, context) => {
        if (context.channel !== 'job') throw new ReceiptError('job_only', 'Only the extraction job of the server stores a model run.');
        const repo = repository(context);
        await repo.lockForUpdate(input.receiptId);
        const receipt = await requireReceipt(context, input.receiptId);
        if (!receipt.files.some((file) => file.id === input.fileId)) throw new ReceiptError('file_not_found', 'No such file.');
        const furtherGiven = input.furtherFileIds ?? [];
        if (furtherGiven.includes(input.fileId) || new Set(furtherGiven).size !== furtherGiven.length) throw new ReceiptError('invalid_input', 'furtherFileIds names the first file or a file twice.');
        // A page that was moved away to another receipt while the job read: the run is kept with the pages that are still here and is not applied.
        const furtherFileIds = furtherGiven.filter((fileId) => receipt.files.some((file) => file.id === fileId));
        const pagesMoved = furtherFileIds.length !== furtherGiven.length;
        const byRules = input.method === 'rules';
        // Strict per method: each takes only its own fields.
        if (byRules) {
          if (input.modelFailure === undefined && (input.providerHost !== undefined || input.tokens !== undefined)) {
            throw new ReceiptError('invalid_input', 'A run of the rules has a provider host and token counts only for a model that was asked first and failed.');
          }
          if (input.provider !== undefined || input.model !== undefined || input.modelDigest !== undefined || input.assignFailed !== undefined || input.rulesVersion !== undefined) {
            throw new ReceiptError('invalid_input', 'A run of the rules has no provider, model, digest, assign flag or rules version.');
          }
          if (input.result.status !== 'read' || input.result.categories !== undefined) throw new ReceiptError('invalid_input', 'A run of the rules stores values only: a failed or empty reading is no run, and the rules assign no categories.');
          if (input.result.prediction.fields.supplierName !== undefined) throw new ReceiptError('invalid_input', 'A run of the rules never proposes its own guess of the supplier name; give it as supplierNameGuess.');
        } else {
          if (input.provider === undefined || input.model === undefined || input.modelDigest === undefined) throw new ReceiptError('invalid_input', 'A run of a model needs provider, model and modelDigest.');
          if (input.modelFailure !== undefined) throw new ReceiptError('invalid_input', 'modelFailure belongs to a run of the rules.');
          if (input.supplierNameGuess !== undefined && input.rulesVersion === undefined) throw new ReceiptError('invalid_input', 'supplierNameGuess belongs to a run of the rules or to a model run with rulesVersion.');
          if (input.rulesVersion !== undefined && input.result.status !== 'read') throw new ReceiptError('invalid_input', 'rulesVersion belongs to a model run that read values: a failed run has none.');
        }
        if (input.modelFailure !== undefined && input.replaces !== undefined) throw new ReceiptError('invalid_input', 'A model that failed on a second reading leaves the receipt as it is: no run of the rules is stored.');
        if (input.documentRanges !== undefined) {
          if (!byRules || input.replaces !== undefined || input.modelFailure !== undefined || furtherGiven.length > 0) {
            throw new ReceiptError('invalid_input', 'documentRanges belong to a first reading by the rules of a single file.');
          }
          const ranges = input.documentRanges;
          if (ranges.some((range, index) => range.pageTo < range.pageFrom || (index > 0 && range.pageFrom <= (ranges[index - 1] as { pageTo: number }).pageTo))) {
            throw new ReceiptError('page_range_invalid', 'The ranges must be in order, not overlap, and each must end on or after its first page.');
          }
          const own = receipt.files.find((file) => file.id === input.fileId);
          if (own?.pageFrom != null) throw new ReceiptError('invalid_input', 'The file has a page range already: it is not searched for several documents.');
          // A proposal is a first reading that finds nothing to apply: the receipt stays where it is (in the inbox) and no value changes.
          await repo.addModelRun({ method: 'rules', receiptId: input.receiptId, fileId: input.fileId, furtherFileIds: [], pipelineVersion: input.pipelineVersion, durationMs: input.durationMs, outcome: 'not_applied', problems: [], fields: [], documentRanges: ranges });
          return { outcome: 'not_applied' as const, fieldsStored: 0 };
        }
        const run = byRules
          ? {
              method: 'rules' as const,
              receiptId: input.receiptId,
              fileId: input.fileId,
              furtherFileIds,
              ...(input.providerHost !== undefined && { providerHost: input.providerHost }),
              ...(input.tokens !== undefined && { tokens: input.tokens }),
              pipelineVersion: input.pipelineVersion,
              durationMs: input.durationMs,
            }
          : {
              method: 'model' as const,
              receiptId: input.receiptId,
              fileId: input.fileId,
              furtherFileIds,
              provider: input.provider as string,
              model: input.model as string,
              modelDigest: input.modelDigest as string | null,
              ...(input.providerHost !== undefined && { providerHost: input.providerHost }),
              ...(input.tokens !== undefined && { tokens: input.tokens }),
              // a joint run says that the rules took part: the version of the rules stands behind a plus sign
              pipelineVersion: (input.rulesVersion === undefined ? input.pipelineVersion : `${input.pipelineVersion}+${input.rulesVersion}`).slice(0, 100),
              durationMs: input.durationMs,
            };

        if (input.result.status === 'failed' && run.method === 'model') {
          await repo.addModelRun({ ...run, outcome: 'failed', problems: [problemOf(input.result.failure)], fields: [] });
          return { outcome: 'failed' as const, fieldsStored: 0 };
        }
        if (input.result.status !== 'read') throw new ReceiptError('invalid_input', 'No values to store.');
        let prediction = input.result.prediction;
        if (byRules) {
          // The supplier's name comes from the books (ADR-0060 section 5), never from the reader's guess.
          const known = await supplierNameOf(context, options, receipt, prediction.fields.supplierVatId?.value ?? null, input.supplierNameGuess ?? null);
          if (known !== null) prediction = { ...prediction, fields: { ...prediction.fields, supplierName: { value: known.name, confidence: known.confidence, reasons: [known.source] } } };
        } else if (input.rulesVersion !== undefined) {
          // A joint run (ADR-0060 slice 3): the name is the model's. When the rules read the VAT id and the books know exactly one name for it, the books win, and a model's name
          // that has nothing to do with it makes the two readers differ. Only when the model gave no name may the guess of the rules find one by search.
          const vat = prediction.fields.supplierVatId;
          const byRules = vat?.value != null && (vat.reasons ?? []).some((reason) => JOINT_RULES_REASONS.has(reason));
          const modelName = prediction.fields.supplierName?.value?.trim() ?? '';
          const fromBooks = byRules && vat?.value != null ? await supplierNameOf(context, options, receipt, vat.value, null) : null;
          if (fromBooks !== null && fromBooks.source === 'name_by_vat_id') {
            const reasons = [fromBooks.source, ...(modelName !== '' && namesUnrelated(modelName, fromBooks.name) ? ['readers_differ'] : [])];
            prediction = { ...prediction, fields: { ...prediction.fields, supplierName: { value: fromBooks.name, confidence: fromBooks.confidence, reasons } } };
          } else if (modelName === '' && input.supplierNameGuess !== undefined) {
            const found = await supplierNameOf(context, options, receipt, null, input.supplierNameGuess);
            if (found !== null) prediction = { ...prediction, fields: { ...prediction.fields, supplierName: { value: found.name, confidence: found.confidence, reasons: [found.source] } } };
          }
        }
        let proposal = proposeFromPrediction(prediction, receipt.kind, receipt.direction);
        const assigned = input.result.categories;
        // The history needs no model: a run of the rules and one whose assigning gave nothing take the supplier's category too (ADR-0057 "history before content").
        const withCategories = proposal.lines.length > 0;
        // A note on the document that says "intra-Community supply" gives the acquisition code of the organization's country to the lines without tax (ADR-0057
        // "A tax note on the document"): expense receipts only, not for a supplier of the own country. Which of the country's codes: ADR-0070 section 1.
        let noteCode: DocumentNoteCode | null = null;
        const on = proposal.patch.serviceDateTo ?? proposal.patch.issueDate ?? receipt.serviceDateTo ?? receipt.issueDate ?? today(context);
        // The supplier history serves the categories and the descriptions of the lines (ADR-0057); a receipt of a series has none.
        const supplier = supplierKeyOf({ supplierName: proposal.patch.supplierName ?? receipt.supplierName, supplierVatId: proposal.patch.supplierVatId ?? receipt.supplierVatId });
        const history = supplier === null || receipt.series !== null ? [] : await repo.supplierHistory({ direction: receipt.direction, excludeReceiptId: receipt.id, supplier });
        if (receipt.direction === 'expense' && prediction.fields.taxNote?.value === 'intra_community_supply' && proposal.lines.some((line) => line.tax === 0 && line.net !== 0)) {
          const own = (await organizationOf(context)).country.toUpperCase();
          const vatId = (proposal.patch.supplierVatId ?? receipt.supplierVatId ?? '').trim().toUpperCase();
          const chosen = vatId.startsWith(own) ? null : intraCommunityPurchaseCodeOf(await inputTaxCodesOf(context, countries, on), history);
          if (chosen !== null) noteCode = { note: 'intra_community_supply', ...chosen };
        }
        // A parking ticket that shows no tax: category and tax code as the country module knows them (ADR-0057 "A parking ticket without tax").
        const parking =
          receipt.direction === 'expense' && prediction.fields.taxNote?.value === 'parking_without_tax' && proposal.lines.some((line) => line.tax === 0 && line.net !== 0)
            ? ((await countryModuleOf(context, countries)).chart.parkingWithoutTax ?? null)
            : null;
        if (withCategories) {
          // The categories are checked here, against the books of this organization (active, of the receipt's direction), and the tax codes follow the rules of
          // the supplier history (ADR-0057 section 5): what earlier receipts of the supplier had, else the default code of the category, never at 0 %.
          const accounts = new Map((await context.tx.get(LEDGER_STORE).listAccounts({ activeOnly: false })).map((account) => [account.id, account]));
          const rates = await taxCodeRatesOf(context, countries, receipt.direction, on);
          if (parking !== null && rates.has(parking.taxCodeKey)) noteCode = { note: 'parking_without_tax', taxCodeKey: parking.taxCodeKey };
          // A supplier outside the EU whose invoice shows no tax: the code of the country module for a service from there (ADR-0057 "A supplier outside the EU without
          // tax"). One code that the earlier receipts of the supplier agree on for their lines without tax goes first: a person chose it.
          const ownCountry = (await organizationOf(context)).country.toUpperCase();
          const ownVatId = (proposal.patch.supplierVatId ?? receipt.supplierVatId ?? '').trim().toUpperCase().startsWith(ownCountry);
          if (receipt.direction === 'expense' && prediction.fields.taxNote?.value === 'third_country_without_tax' && !ownVatId) {
            const earlier = new Set(history.flatMap((entry) => entry.lines.filter((line) => line.tax === 0 && line.net !== 0 && line.taxCodeKey !== null).map((line) => line.taxCodeKey as string)));
            const chosen = earlier.size === 1 ? ([...earlier][0] as string) : undefined;
            const usual = (await countryModuleOf(context, countries)).chart.serviceFromThirdCountry?.taxCodeKey;
            if (chosen !== undefined && rates.has(chosen)) noteCode = { note: 'third_country_without_tax', taxCodeKey: chosen, fromHistory: true };
            else if (usual !== undefined && rates.has(usual)) noteCode = { note: 'third_country_without_tax', taxCodeKey: usual };
          }
          // A category whose input tax is not deducted takes the owed code without deduction, line by line (ADR-0070 section 2).
          if (noteCode !== null && receipt.direction === 'expense') {
            const codes = await inputTaxCodesOf(context, countries, on);
            const key = noteCode.taxCodeKey;
            noteCode = { ...noteCode, codeFor: (accountId) => owedCodeForCategory(codes, key, accountId === null ? null : (accounts.get(accountId)?.defaultTaxCode ?? null)) };
          }
          // The words of the ticket decide before the model's choice, the supplier history still goes first (`assignCategories`).
          const parkingAccount = parking === null ? undefined : [...accounts.values()].find((account) => account.templateKey === parking.categoryKey && account.active)?.id;
          const categories = parkingAccount === undefined ? (assigned ?? []) : proposal.lines.map((line, index) => (line.tax === 0 ? parkingAccount : (assigned?.[index] ?? null)));
          proposal = proposeFromPrediction(
            prediction,
            receipt.kind,
            receipt.direction,
            { categories, environment: proposalEnvironmentOf(accounts, receipt.direction, rates, await codesOwedByRecipient(context, countries, on)), history },
            noteCode,
          );
        } else if (noteCode !== null) {
          proposal = proposeFromPrediction(prediction, receipt.kind, receipt.direction, undefined, noteCode);
        }
        // The description of the lines: the person's hint for a single line, else the text of the same document earlier from this supplier (ADR-0057).
        const hint = receipt.extractionHint?.trim() ?? '';
        if (proposal.lines.length === 1 && hint !== '') {
          proposal = { ...proposal, lines: proposal.lines.map((line) => ({ ...line, description: hint.slice(0, LINE_DESCRIPTION_MAX) })) };
        } else {
          const described = describeFromHistory(proposal.lines, history);
          if (described !== null) proposal = { ...proposal, lines: proposal.lines.map((line, index) => ({ ...line, description: described[index] ?? line.description })) };
        }
        const problemsOfRun = [
          ...proposal.problems,
          ...(input.assignFailed === true ? [problemOf('categories_not_assigned')] : []),
          // the model was asked first and failed: the values are those of the rules, and the run says why the model did not read
          ...(input.modelFailure !== undefined ? [problemOf(input.modelFailure)] : []),
        ];
        // A first reading applies to a receipt in the inbox; a second one (`replaces`) to one in needs_review that is still in the state it had when it was asked for.
        const open =
          !pagesMoved &&
          (input.replaces === undefined
            ? receipt.status === 'inbox' && receipt.journalEntryId === null
            : receipt.status === 'needs_review' && receipt.journalEntryId === null && receipt.series === null && receiptStateOf(receipt) === input.replaces);
        if (!open) {
          await repo.addModelRun({ ...run, outcome: 'not_applied', problems: [...problemsOfRun, problemOf('not_applied')], fields: proposal.fields });
          return { outcome: 'not_applied' as const, fieldsStored: proposal.fields.length };
        }
        let patch: ReceiptPatch = proposal.patch;
        // The tax stated in the base currency belongs to a document in a foreign currency (as receipt.update): a read that turns the currency into the base currency drops it.
        if (input.replaces !== undefined && patch.currency != null && receipt.statedTaxBase !== null && patch.currency === (await organizationOf(context)).baseCurrency) {
          patch = { ...patch, statedTaxBase: null };
        }
        if (Object.values(patch).some((value) => value !== undefined)) await repo.updateHeader(input.receiptId, patch);
        if (proposal.lines.length > 0) await repo.replaceLines(input.receiptId, proposal.lines);
        if (input.replaces === undefined) await repo.setStatus(input.receiptId, { status: 'needs_review', reviewedBy: null, rejectedReason: null });
        await repo.addModelRun({ ...run, outcome: 'applied', problems: problemsOfRun, fields: proposal.fields });
        if (proposal.patch.issueDate !== undefined && proposal.patch.issueDate !== null) {
          const organization = await organizationOf(context);
          await repo.extendRetention(input.receiptId, retainUntilSafe(countries, organization.country, proposal.patch.issueDate, today(context)));
        }
        return { outcome: 'applied' as const, fieldsStored: proposal.fields.length };
      },
    }),
  );

  registry.register(
    defineCommand({
      name: 'receipt.update',
      description:
        'Enter or correct the data of a receipt by hand: header fields (null clears one) and, if given, all lines (replacing the earlier ones). ' +
        'Moves a ready receipt back to needs_review. Not possible once the receipt has a booking draft or is booked. ' +
        'direction (expense or income) can be changed while the receipt is not booked: the lines keep description, net and tax, lose their category and tax code ' +
        '(and any asset choice), the kind becomes the default of the new direction unless the call gives one that fits, and the receipt goes back to needs_review. ' +
        'The kind must fit the direction (kind_not_for_direction): expense takes invoice, till_receipt, credit_note, other; income takes self_billing, other. ' +
        'A line of an income receipt needs an income category and a tax code of the output direction. A receipt of a series stays an expense (direction_not_for_series). ' +
        'A line with paymentDifference: true is not part of the document: its net is what the payment differs from grossTotal (positive: more was paid), for example 2 cents a bank debited on top; it is booked with the other lines, so the bank account moves paidTotal and its tax code must carry no tax and must not be tax owed as the recipient (payment_difference_* codes say what is refused). ' +
        'statedTaxBase: the tax the document states in the base currency (minor units), only for a receipt in a foreign currency (invalid_input otherwise); it is cleared when the currency changes to the base currency. ' +
        'Booking an income receipt warns (stated_tax_differs) when the tax of MARIE\'s own conversion differs from it and books its own amount; an expense receipt ignores it. ' +
        'extractionHint: what the document is, in the person\'s words (at most 200 characters, null or empty clears it); the assigning step of a model reading uses it. It is not booked and changing only it ' +
        'does not move the receipt out of its status or start a reading; it is refused (series_receipt, structured_run) for a receipt of a series or one read from a structured e-invoice, which no model reads.',
      input: z
        .object({
          id,
          kind: kind.optional(),
          direction: direction.optional(),
          supplierName: z.string().min(1).max(300).nullable().optional(),
          supplierVatId: z.string().min(1).max(50).nullable().optional(),
          documentNumber: z.string().min(1).max(100).nullable().optional(),
          issueDate: isoDate.nullable().optional(),
          serviceDateFrom: isoDate.nullable().optional(),
          serviceDateTo: isoDate.nullable().optional(),
          dueDate: isoDate.nullable().optional(),
          currency: currency.nullable().optional(),
          netTotal: minorUnits.nullable().optional(),
          taxTotal: minorUnits.nullable().optional(),
          grossTotal: minorUnits.nullable().optional(),
          statedTaxBase: z.int().min(0).nullable().optional(),
          extractionHint: extractionHintInput.nullable().optional(),
          paymentHints: paymentHints.optional(),
          lines: z.array(lineInput).max(100).optional(),
        })
        .refine((value) => Object.keys(value).some((key) => key !== 'id'), { message: 'Give at least one field to change.' }),
      output: receiptWithStateOutput,
      auditOutput: (output) => auditWithoutDuplicates(output),
      scope: 'receipts:write',
      risk: 'draft',
      inverse: 'receipt.update',
      handler: async (input, context) => {
        const repo = repository(context);
        await repo.lockForUpdate(input.id);
        const receipt = await requireReceipt(context, input.id);
        assertEditable(receipt);
        const { id: receiptId, lines: givenLines, ...given } = input;
        const fields: typeof given = { ...given };
        if (fields.extractionHint !== undefined) {
          fields.extractionHint = hintOf(fields.extractionHint);
          if (fields.extractionHint !== null) {
            if (receipt.series !== null) throw new ReceiptError('series_receipt', 'This receipt belongs to a receipt series; a model does not read it, so a hint has no use.');
            if (receipt.extraction?.method === 'structured') throw new ReceiptError('structured_run', 'The values of this receipt were read from a structured e-invoice; a model is not used for it, so a hint has no use.');
          }
        }
        // The hint alone changes nothing that was reviewed: the status stays, no reading starts.
        const onlyHint = Object.keys(given).every((key) => key === 'extractionHint');

        // Direction (ADR-0045): the kind has to fit the one the receipt has afterwards.
        const directionNow: ReceiptDirection = fields.direction ?? receipt.direction;
        const directionChanges = directionNow !== receipt.direction;
        if (directionChanges) {
          if (receipt.series !== null && directionNow === 'income') throw new ReceiptError('direction_not_for_series', 'A receipt of a receipt series is an expense and stays one.');
          // The kind of the old direction does not carry over unless it fits the new one too (`other` does).
          if (fields.kind === undefined) fields.kind = kindFitsDirection(directionNow, receipt.kind) ? receipt.kind : defaultKindOf(directionNow);
        } else {
          delete fields.direction;
        }
        assertKindFits(directionNow, fields.kind ?? receipt.kind);

        // The tax stated in the base currency belongs to a document in a foreign currency (ADR-0045 slice 3).
        const currencyNow = fields.currency === undefined ? receipt.currency : fields.currency;
        const baseCurrency = (await organizationOf(context)).baseCurrency;
        if (currencyNow === null || currencyNow === baseCurrency) {
          if (fields.statedTaxBase !== undefined && fields.statedTaxBase !== null) {
            throw new ReceiptError('invalid_input', `statedTaxBase is for a receipt in a foreign currency; this one is ${currencyNow === null ? 'without a currency' : `in ${baseCurrency}`}.`);
          }
          if (fields.statedTaxBase === undefined && receipt.statedTaxBase !== null) fields.statedTaxBase = null;
        }

        const from = fields.serviceDateFrom === undefined ? receipt.serviceDateFrom : fields.serviceDateFrom;
        const to = fields.serviceDateTo === undefined ? receipt.serviceDateTo : fields.serviceDateTo;
        if (from !== null && to !== null && to < from) throw new ReceiptError('invalid_input', 'The service period ends before it starts.');

        let lines: ResolvedLine[] | undefined;
        if (givenLines !== undefined) {
          const accounts = await context.tx.get(LEDGER_STORE).listAccounts({ activeOnly: false });
          const on = fields.serviceDateTo ?? fields.issueDate ?? receipt.serviceDateTo ?? receipt.issueDate ?? today(context);
          lines = await resolvePrivateShares(context, countries, givenLines, {
            receipt,
            income: directionNow === 'income',
            on,
            accounts,
          });
          const [differenceProblem] = paymentDifferenceProblems({ direction: directionNow, kind: fields.kind ?? receipt.kind, currency: currencyNow }, lines, baseCurrency, lines.some((line) => line.paymentDifference) ? await codesWithTax(context, countries, on) : undefined);
          if (differenceProblem !== undefined) throw new ReceiptError(differenceProblem.code, differenceProblem.message);
          lines.forEach((line, index) => {
            if (line.privateShareBp === 0 && line.privateShareNote !== null) throw new ReceiptError('invalid_input', `Line ${index + 1}: a note on the private share needs a share above 0.`);
            if (line.privateShareBp === 0) return;
            if (directionNow === 'income') throw new ReceiptError('private_share_on_income', `Line ${index + 1}: an income receipt has no private share.`);
            if (line.asset !== null) {
              throw new ReceiptError('private_share_on_asset', `Line ${index + 1}: the private use of a capitalised asset is not built yet (Q-56); give the line either an asset choice or a private share.`);
            }
          });
          if (lines.some((line) => line.asset !== null)) {
            const kindNow = fields.kind ?? receipt.kind;
            if (directionNow === 'income') throw new ReceiptError('asset_on_income_receipt', 'An income receipt cannot be capitalised as an asset.');
            const rules = await assetRulesOf(context, countries, fields.issueDate ?? receipt.issueDate ?? today(context));
            lines.forEach((line, index) => {
              if (line.asset === null) return;
              if (kindNow === 'credit_note') throw new LedgerError('asset_on_credit_note', `Line ${index + 1}: a credit note cannot be capitalised.`);
              checkAssetChoice(rules, line.asset, `Line ${index + 1}`);
            });
          }
          lines.forEach((line, index) => {
            if (line.accountId === null) return;
            const account = accounts.find((candidate) => candidate.id === line.accountId);
            if (account === undefined) throw new ReceiptError('unknown_account', `Line ${index + 1}: no account ${line.accountId}.`);
            if (!account.active) throw new ReceiptError('inactive_account', `Line ${index + 1}: account ${account.key} is archived.`);
            const wanted = directionNow === 'income' ? 'income' : 'expense';
            if (account.kind !== wanted) throw new ReceiptError('invalid_input', `Line ${index + 1}: account ${account.key} is ${account.kind}; a receipt line needs ${wanted === 'income' ? 'an income' : 'an expense'} category.`);
          });
        }

        const patch: ReceiptPatch = fields;
        if (Object.values(patch).some((value) => value !== undefined)) await repo.updateHeader(receiptId, patch);
        if (directionChanges && lines === undefined) {
          // The categories and tax codes of the old direction do not fit the new one: the amounts stay, the person chooses again.
          // a payment difference belongs to an expense and is not part of the document: it goes
          const kept: NewReceiptLine[] = documentLines(receipt.lines).map((line) => ({ description: line.description, accountId: null, taxCodeKey: null, net: line.net, tax: line.tax, asset: null }));
          await repo.replaceLines(receiptId, kept);
        }
        if (lines !== undefined) {
          const newLines: NewReceiptLine[] = lines.map((line) => ({ description: line.description, accountId: line.accountId, taxCodeKey: line.taxCodeKey, net: line.net, tax: line.tax, asset: line.asset, privateShareBp: line.privateShareBp, privateShareNote: line.privateShareNote, paymentDifference: line.paymentDifference }));
          await repo.replaceLines(receiptId, newLines);
        }
        // Data changed: whatever review there was no longer covers it.
        if (!onlyHint) await repo.setStatus(receiptId, { status: 'needs_review', reviewedBy: null, rejectedReason: null });
        if (fields.issueDate !== undefined && fields.issueDate !== null) {
          const organization = await organizationOf(context);
          await repo.extendRetention(receiptId, retainUntilSafe(countries, organization.country, fields.issueDate, today(context)));
        }
        return withState(context, await requireReceipt(context, receiptId));
      },
    }),
  );

  registry.register(
    defineCommand({
      name: 'receipt.mark_ready',
      description:
        'Declare the entered data complete and consistent: the receipt becomes ready to book, and who said so is recorded. An income receipt also needs income categories and tax codes of the output direction, no asset, and the base currency. ' +
        'Refused with the list of problems when something needed for booking is missing. Warnings (sums that differ by more than one minor unit per line) do not stop it.',
      input: z.object({ id }),
      output: receiptWithStateOutput.extend({ autoBooked: z
    .object({
      booked: z.array(z.object({ transactionId: id, entryId: id })),
      refused: z.int(),
    })
    .optional()
    .describe('Present only when something followed: the organization has switched on the automatic booking of clear bank proposals (bank_settings.set) and a bank movement that was open already named this document by its number and amount; MARIE matched and posted it (the link is marked automatic). `refused`: matches a rule of the books stopped (a filed period, a closed year); the movement stays open.') }),
      auditOutput: (output) => auditWithoutDuplicates(output),
      scope: 'receipts:write',
      risk: 'draft',
      inverse: 'receipt.update',
      handler: async ({ id: receiptId }, context) => {
        await repository(context).lockForUpdate(receiptId);
        const wasReady = (await requireReceipt(context, receiptId)).status === 'ready';
        await markReceiptReady(context, receiptId, countries);
        // a receipt that was ready already is no new document: nothing follows
        const followed = wasReady ? undefined : await followDocument(context, { kind: 'receipt', id: receiptId });
        return { ...(await withState(context, await requireReceipt(context, receiptId))), ...(followed !== undefined && { autoBooked: { booked: [...followed.followed], refused: followed.refused } }) };
      },
    }),
  );

  registry.register(
    defineCommand({
      name: 'receipt.reject',
      description: 'Set a receipt aside with a reason (not a business document, wrong organization, unreadable). It is kept; receipt.reopen brings it back.',
      input: z.object({ id, reason: z.string().min(1).max(500) }),
      output: receiptWithStateOutput,
      auditOutput: (output) => auditWithoutDuplicates(output),
      scope: 'receipts:write',
      risk: 'draft',
      inverse: 'receipt.reopen',
      handler: async ({ id: receiptId, reason }, context) => {
        await repository(context).lockForUpdate(receiptId);
        assertEditable(await requireReceipt(context, receiptId));
        await repository(context).setStatus(receiptId, { status: 'rejected', reviewedBy: null, rejectedReason: reason });
        return withState(context, await requireReceipt(context, receiptId));
      },
    }),
  );

  registry.register(
    defineCommand({
      name: 'receipt.reopen',
      description: 'Take a rejected receipt back: it returns to needs_review (to inbox if nothing was entered). Refused (merged_receipt) for a receipt whose files were moved to another by receipt.merge: split a file off the receipt that took them (receipt.detach_file) instead.',
      input: z.object({ id }),
      output: receiptWithStateOutput,
      auditOutput: (output) => auditWithoutDuplicates(output),
      scope: 'receipts:write',
      risk: 'draft',
      inverse: 'receipt.reject',
      handler: async ({ id: receiptId }, context) => {
        await repository(context).lockForUpdate(receiptId);
        const receipt = await requireReceipt(context, receiptId);
        if (receipt.status !== 'rejected') throw new ReceiptError('wrong_status', `The receipt is ${receipt.status}, not rejected.`);
        if (receipt.mergedIntoId !== null) throw new ReceiptError('merged_receipt', 'This receipt was merged into another; its files are there. Split a file off that receipt (receipt.detach_file) to get a receipt of its own.');
        const touched = receipt.lines.length > 0 || receipt.issueDate !== null || receipt.supplierName !== null || receipt.documentNumber !== null;
        await repository(context).setStatus(receiptId, { status: touched ? 'needs_review' : 'inbox', reviewedBy: null, rejectedReason: null });
        return withState(context, await requireReceipt(context, receiptId));
      },
    }),
  );

  registry.register(
    defineCommand({
      name: 'receipt.book',
      description:
        'Book a ready receipt: an expense receipt as an expense that was paid, an income receipt (direction income) as income that was received. Creates a DRAFT journal entry ' +
        '(posting policy cash basis, as booking.record_expense or booking.record_income) ' +
        'whose lines point back to the receipt. Post it with journal.post; the receipt becomes booked when the entry is posted, and returns to ready ' +
        'if the draft is discarded or the posted entry reversed. A credit note of a supplier (expense) is booked with reversed signs (money received); a self_billing document is income and is not reversed. ' +
        'Without supplyDate the end of the service period, else the issue date, is used. ' +
        'An expense receipt in a foreign currency (only one that shows no tax: reverse charge, intra-community, tax-free) needs baseAmount, the amount of the base currency that was paid for the whole document; ' +
        'the tax base is converted with the rate of the supply day (stored or fetched; fx_rate_missing if there is none, or give vatRate), the money side books baseAmount. ' +
        'An income receipt in a foreign currency, with or without tax shown, needs baseAmount too: the amount of the base currency that arrived for the whole document, tax included. ' +
        'Its tax base and tax are converted with the rate of the day the money was received under cash-basis VAT (tax profile of that day), otherwise of the supply day (or vatRate); ' +
        'the tax shown on the document is converted, the rest of baseAmount is the income. A warning stated_tax_differs says when the receipt\'s statedTaxBase differs from the converted tax; the entry takes the converted tax. ' +
        'description (optional, 1 to 500 characters) is the booking text of the entry; without it the entry is named by the supplier and the document number, else the file name.',
      input: z.object({
        id,
        /** The day the money moved; the entry date. */
        paymentDate: isoDate,
        paymentAccount: z.enum(['bank', 'cash', 'private']).describe('Where the money came from (a credit note: where it went).'),
        bankAccountId: id.optional().describe('Which bank account, when there is more than one; only with the payment account "bank". Without it: the account with the system role bank.'),
        supplyDate: isoDate.optional(),
        rateByPaymentDate: z.literal(true).optional().describe('Select the tax codes by the payment date alone (no supply date): for a receipt whose own date (end of the service period, else the issue date) lies before what the country module knows (tax_code.list says from when: knownFrom), or that was imported from another system. Refused for any other receipt, together with supplyDate, and when the payment date itself lies before knownFrom (payment_date_unknown_to_country).'),
        baseAmount: z.int().positive().optional().describe('A receipt in a foreign currency only, and then required: the amount of the base currency that was paid for the whole document, positive minor units. Refused for a receipt in the base currency.'),
        vatRate: z.string().max(30).optional().describe('A receipt in a foreign currency only: the rate for the tax base (units of the receipt currency for 1 unit of the base currency, up to 8 decimals, such as 1.0850) instead of the stored or fetched rate of the supply day. Kept with the source manual.'),
        description: z.string().trim().min(1).max(500).optional().describe('The booking text of the entry (1 to 500 characters). Without it: the supplier and the document number as on the document, else the file name.'),
      }),
      output: z.object({
        receipt: receiptWithStateOutput,
        entry: entryOutput,
        warnings: z.array(z.object({ code: z.string(), lineIndex: z.int().min(0), message: z.string() })),
      }),
      auditOutput: (output) => ({ ...output, receipt: auditWithoutDuplicates(output.receipt) }),
      scope: 'receipts:write',
      risk: 'draft',
      inverse: 'journal.draft.discard',
      handler: async (input, context) => {
        const booked = await bookReceipt(context, countries, input);
        return { ...booked, receipt: await withState(context, await requireReceipt(context, input.id)) };
      },
    }),
  );

  registerReceiptFileCommands(registry, countries, maxFileBytes, options);
  registerReceiptImportAndFileCommands(registry, countries, maxFileBytes, extraction);
  registerReceiptSeriesCommands(registry, countries, maxFileBytes);
  registerReceiptProposalCommands(registry, countries);
  registerExtractionSettingsCommands(registry, extraction, options);
  registerReceiptOwedTaxCommands(registry, countries, options);
}
