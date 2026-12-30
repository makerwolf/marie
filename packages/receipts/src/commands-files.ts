/**
 * The commands that give a receipt several files (ADR-0065): arrange them, take the files of another receipt, split one off, and add one after the booking.
 * `receipt.attach_file` (a new file at the end) lives in `commands.ts` next to the capture. Nothing here reads a document or changes a value of a receipt.
 */
import { NO_RECORD_NOTE, RECORD_NOTE_MAX } from '@marie/core';
import { defineCommand, type CommandRegistry, type CountryRegistry, type HandlerContext } from '@marie/core';
import { FILE_STORE, base64Length, checkUpload, decodeBase64, sanitizeFileName, sha256Hex } from '@marie/files';
import { organizationOf } from '@marie/ledger';
import { z } from 'zod';
import {
  askForReading,
  assertEditable,
  id,
  pageRangeOutput,
  receiptStateOf,
  redactReceiptForAudit,
  receiptWithStateOutput,
  repository,
  requireReceipt,
  retainUntilSafe,
  roleOfAddedFile,
  toDetailWithState,
  today,
  type ReceiptCommandOptions,
} from './commands-shared.js';
import { MAX_RECEIPT_FILES, RECEIPT_FILE_ROLES, ReceiptError, defaultKindOf, type FileSource, type PageRange, type ReceiptDetail, type ReceiptFileRecord, type ReceiptFileRole } from './repository.js';

const role = z.enum(RECEIPT_FILE_ROLES);

/** Booked, imported, with a booking draft or with its tax booked (ADR-0070): the files only grow (ADR-0065 section 3). */
const isFrozen = (receipt: ReceiptDetail): boolean => receipt.status === 'booked' || receipt.status === 'imported' || receipt.journalEntryId !== null || receipt.owedTaxEntryId !== null;

/** Takes the row locks of the receipts in id order, so that two commands that touch the same two receipts never wait for each other. */
async function lockInOrder(context: HandlerContext, ...ids: readonly string[]): Promise<void> {
  for (const receiptId of [...new Set(ids)].sort()) await repository(context).lockForUpdate(receiptId);
}

/** What the retention of the receipt's files is: the latest `retainUntil` among them, else the period that follows its date. */
async function retentionOf(context: HandlerContext, countries: CountryRegistry, receipt: ReceiptDetail): Promise<string> {
  const latest = receipt.files.reduce<string | null>((best, file) => (best === null || file.retainUntil > best ? file.retainUntil : best), null);
  if (latest !== null) return latest;
  const organization = await organizationOf(context);
  return retainUntilSafe(countries, organization.country, receipt.issueDate ?? today(context), today(context));
}

/** Refuses a merge of `source` into `target` that the rules of ADR-0065 section 2 do not allow; changes nothing. */
function assertCanTake(context: HandlerContext, options: ReceiptCommandOptions, target: ReceiptDetail, source: ReceiptDetail): void {
  if (source.id === target.id) throw new ReceiptError('invalid_input', 'A receipt cannot take its own files.');
  if (source.mergedIntoId !== null) throw new ReceiptError('merged_receipt', 'The other receipt was merged into a receipt already; its files are there.');
  if (isFrozen(source)) throw new ReceiptError('frozen', source.owedTaxEntryId !== null ? 'The tax of the other receipt is booked; reverse the tax entry first, then move its files.' : 'The other receipt is booked, imported or has a booking draft; its files cannot be moved.');
  if (source.status === 'duplicate') throw new ReceiptError('wrong_status', 'The other receipt is marked as a duplicate; reopen or reject it first.');
  if (source.series !== null) throw new ReceiptError('series_receipt', 'The other receipt belongs to a receipt series; its files stay with it.');
  if (source.extraction?.method === 'structured') throw new ReceiptError('structured_run', 'The values of the other receipt come from a structured e-invoice; it is a document of its own and cannot be merged.');
  if (source.direction !== target.direction) throw new ReceiptError('invalid_input', `The other receipt is ${source.direction === 'income' ? 'an income' : 'an expense'} receipt, this one is ${target.direction === 'income' ? 'an income' : 'an expense'} receipt; change the direction of one first.`);
  if (source.files.length === 0) throw new ReceiptError('file_not_found', 'The other receipt has no file to move.');
  // Two ranges of one split file would join (`joinedRange`): that changes the pages of the target, which are fixed once it is booked.
  if (isFrozen(target) && source.files.some((file) => target.files.some((held) => held.id === file.id))) {
    throw new ReceiptError('frozen', 'This receipt is booked, imported or has a booking and holds pages of the same file; its pages cannot change any more. Reverse the booking first, or keep the other pages as a receipt of their own.');
  }
  if (options.extraction?.isBusy(context.organizationId, source.id) === true) throw new ReceiptError('job_running', 'A job is reading the other receipt; wait until it is done.');
  if (target.files.length + source.files.length > MAX_RECEIPT_FILES) {
    throw new ReceiptError('too_many_files', `A receipt holds at most ${MAX_RECEIPT_FILES} files; this one has ${target.files.length}, the other ${source.files.length}.`);
  }
}

/** `receipt.merge` and `receipt.add_late_file` add the note of the other receipt, after an empty line, when both fit (ADR-0075 section 5); the other keeps its own. */
async function appendNote(context: HandlerContext, targetId: string, sourceId: string): Promise<void> {
  const notes = repository(context).notes;
  const found = await notes.of([targetId, sourceId]);
  const added = found.get(sourceId)?.note?.text;
  if (added === undefined) return;
  const target = found.get(targetId) ?? NO_RECORD_NOTE;
  const text = target.note === null ? added : `${target.note.text}\n\n${added}`;
  if (text.length <= RECORD_NOTE_MAX) await notes.write(targetId, text, target.noteVersion);
}

function assertLate(receipt: ReceiptDetail): void {
  if (isFrozen(receipt)) return;
  throw new ReceiptError(
    'wrong_status',
    `The receipt is ${receipt.status} and not booked, imported or in booking: a late file is for those. Use receipt.attach_file (a new file) or receipt.merge (a receipt that exists) for a receipt that is still open.`,
  );
}

/** What names a receipt to the person who approves. */
const named = (receipt: ReceiptDetail) => ({ id: receipt.id, supplierName: receipt.supplierName, documentNumber: receipt.documentNumber, issueDate: receipt.issueDate, currency: receipt.currency, grossTotal: receipt.grossTotal });

/**
 * Moves all files of `source` to the end of `target` and sets `source` aside as merged (ADR-0065 section 2). The pages of the source take `pageRole`, its attachments stay
 * attachments; an XML file, and every file on a target whose values come from a structured e-invoice, is an attachment. The source is open (inbox, needs_review, ready) or rejected,
 * has the same direction, no series, no structured e-invoice, no running job and no booking draft.
 */
async function takeFilesOf(
  context: HandlerContext,
  countries: CountryRegistry,
  options: ReceiptCommandOptions,
  target: ReceiptDetail,
  source: ReceiptDetail,
  pageRole: ReceiptFileRole,
): Promise<void> {
  assertCanTake(context, options, target, source);
  const repo = repository(context);
  const moved: { fileId: string; role: ReceiptFileRole; joinInto?: PageRange | null }[] = [];
  for (const [index, file] of source.files.entries()) {
    const held = target.files.find((candidate) => candidate.id === file.id);
    if (held !== undefined) {
      // One file of a document that was split: the two ranges join when they touch, else the pages in between belong to nobody or to another receipt (ADR-0066 section 2).
      moved.push({ fileId: file.id, role: held.role, joinInto: await joinedRange(context, options, held, file) });
      continue;
    }
    if (target.files.length === 0 && index === 0) moved.push({ fileId: file.id, role: 'page' });
    else {
      const forced = file.role === 'attachment' || file.mimeType === 'application/xml' || target.extraction?.method === 'structured';
      moved.push({ fileId: file.id, role: forced ? 'attachment' : pageRole });
    }
  }
  const retainUntil = await retentionOf(context, countries, target);
  await repo.moveFiles({ fromReceiptId: source.id, toReceiptId: target.id, files: moved });
  await repo.markMerged(source.id, target.id, `Merged into receipt ${target.id}`);
  await repo.extendRetention(target.id, retainUntil);
}

/**
 * The range that two links of one file make together when their ranges touch; `null` when it covers the whole file (the file has as many pages: the range goes). `file_ranges_apart` when
 * they do not touch, `frozen` when the receipt that holds one of them is booked (its range cannot change).
 */
async function joinedRange(context: HandlerContext, options: ReceiptCommandOptions, a: ReceiptFileRecord, b: ReceiptFileRecord): Promise<PageRange | null> {
  if (a.pageFrom === null || a.pageTo === null || b.pageFrom === null || b.pageTo === null) throw new ReceiptError('file_pages_taken', 'Both receipts hold this file without a page range.');
  const [first, second] = a.pageFrom <= b.pageFrom ? [a, b] : [b, a];
  if ((first.pageTo as number) + 1 !== second.pageFrom) {
    throw new ReceiptError('file_ranges_apart', `The receipts hold pages ${a.pageFrom}-${a.pageTo} and ${b.pageFrom}-${b.pageTo} of the same file; pages in between belong to nobody or to another receipt, so the two cannot be joined. Merge the receipt of the pages in between first, or detach the file.`);
  }
  const joined = { pageFrom: first.pageFrom as number, pageTo: second.pageTo as number };
  if (joined.pageFrom === 1 && options.pageCount !== undefined) {
    try {
      const bytes = await context.tx.get(FILE_STORE).read(context.organizationId, a.storageKey);
      if ((await options.pageCount(bytes, a.mimeType)) === joined.pageTo) return null;
    } catch {
      // the pages cannot be counted: the range stays, it means the same
    }
  }
  return joined;
}

export function registerReceiptFileCommands(registry: CommandRegistry, countries: CountryRegistry, maxFileBytes: number, options: ReceiptCommandOptions): void {
  const extraction = options.extraction;
  const withState = (context: HandlerContext, detail: ReceiptDetail) => toDetailWithState(context, extraction, detail, false, countries);

  registry.register(
    defineCommand({
      name: 'receipt.arrange_files',
      description:
        'Give the files of a receipt their order and roles (ADR-0065): files is the complete list, every file of the receipt exactly once. role is page (a part of the document, read together with the other pages) or attachment (kept, never read). ' +
        'The first file must be a page. An XML file is a page only in the first place, else an attachment. When the values of the receipt come from a structured e-invoice, its file stays first and every other file is an attachment. ' +
        'Nothing is read and no value changes; a page that comes before one the latest run read shows as unreadPages once the run did not read it. Only for a receipt that is not booked, imported, rejected or frozen (no booking draft): the files of those only grow (receipt.add_late_file).',
      input: z.object({ receiptId: id, files: z.array(z.object({ fileId: id, role })).min(1).max(MAX_RECEIPT_FILES) }),
      output: receiptWithStateOutput,
      scope: 'receipts:write',
      risk: 'draft',
      inverse: 'receipt.arrange_files',
      auditOutput: (output) => redactReceiptForAudit(output),
      handler: async (input, context) => {
        const repo = repository(context);
        await repo.lockForUpdate(input.receiptId);
        const receipt = await requireReceipt(context, input.receiptId);
        assertEditable(receipt);
        const given = input.files;
        const heldIds = receipt.files.map((file) => file.id);
        if (given.length !== heldIds.length || new Set(given.map((file) => file.fileId)).size !== given.length || given.some((file) => !heldIds.includes(file.fileId))) {
          throw new ReceiptError('invalid_input', 'The list must hold every file of the receipt exactly once.');
        }
        const first = given[0];
        if (first === undefined || first.role !== 'page') throw new ReceiptError('invalid_input', 'The first file of a receipt is a page.');
        const mimeOf = (fileId: string) => receipt.files.find((file) => file.id === fileId)?.mimeType ?? '';
        if (receipt.extraction?.method === 'structured') {
          if (first.fileId !== heldIds[0]) throw new ReceiptError('structured_run', 'The values of this receipt come from a structured e-invoice; its file stays first.');
          if (given.slice(1).some((file) => file.role !== 'attachment')) throw new ReceiptError('structured_run', 'The values of this receipt come from a structured e-invoice; every other file is an attachment.');
        }
        for (const [index, file] of given.entries()) {
          if (index > 0 && file.role === 'page' && mimeOf(file.fileId) === 'application/xml') throw new ReceiptError('invalid_input', 'An XML file is a page only in the first place; give it the role attachment.');
        }
        await repo.arrangeFiles(input.receiptId, given);
        return withState(context, await requireReceipt(context, input.receiptId));
      },
    }),
  );

  registry.register(
    defineCommand({
      name: 'receipt.merge',
      description:
        'Move all files of another receipt to the end of this one (ADR-0065): the second photo that was uploaded as a receipt of its own. The pages of the other receipt take role (page by default); its attachments stay attachments; ' +
        'an XML file, and every file when this receipt\'s values come from a structured e-invoice, becomes an attachment. The other receipt (fromReceiptId) is then rejected with a short reason and names this one (mergedInto); it is not deleted, and it cannot be reopened: ' +
        'receipt.detach_file splits a file off again. Nothing is read and no value of either receipt changes: the values of this receipt stay, a page that came after the latest reading shows as unreadPages (receipt.extract with replace reads again). ' +
        'The note of the other receipt (receipt.set_note) is added to this one\'s after an empty line, unless both together are longer than 2000 characters (then nothing is added); the other receipt keeps its own. ' +
        'The retention of the moved files becomes that of this receipt. This receipt must be editable (not booked, imported, rejected or frozen; for a booked receipt see receipt.add_late_file). ' +
        'The other receipt must be in the inbox, needs_review, ready or rejected (and not merged before) with at least one file, the same direction, no receipt series, no structured e-invoice, no booking draft and no job reading it (job_running). ' +
        'At most 20 files in all (too_many_files).',
      input: z.object({ receiptId: id, fromReceiptId: id, role: role.default('page') }),
      output: receiptWithStateOutput,
      scope: 'receipts:write',
      risk: 'draft',
      inverse: 'receipt.detach_file',
      auditOutput: (output) => redactReceiptForAudit(output),
      handler: async (input, context) => {
        await lockInOrder(context, input.receiptId, input.fromReceiptId);
        const target = await requireReceipt(context, input.receiptId);
        const source = await requireReceipt(context, input.fromReceiptId);
        assertEditable(target);
        await takeFilesOf(context, countries, options, target, source, input.role ?? 'page');
        await appendNote(context, target.id, source.id);
        return withState(context, await requireReceipt(context, input.receiptId));
      },
    }),
  );

  registry.register(
    defineCommand({
      name: 'receipt.detach_file',
      description:
        'Split a file off a receipt (ADR-0065): it becomes a receipt of its own in the inbox (same direction, nothing read, no values), the way back from receipt.merge and from a page that came to the wrong receipt. ' +
        'The last file of a receipt stays (last_file). The first file of a receipt whose values come from a structured e-invoice stays too (structured_run). When the first file is split off, the next page becomes the first; ' +
        'refused (invalid_input) when only attachments would stay. Only for a receipt that is not booked, imported, rejected or frozen (the files of those cannot be taken away). ' +
        'Output: receiptId (this receipt), newReceiptId (the new one) and this receipt as it is now.',
      input: z.object({ receiptId: id, fileId: id }),
      output: z.object({ receiptId: id, newReceiptId: id, receipt: receiptWithStateOutput }),
      scope: 'receipts:write',
      risk: 'draft',
      inverse: 'receipt.merge',
      auditOutput: (output) => ({ receiptId: output.receiptId, newReceiptId: output.newReceiptId, receipt: redactReceiptForAudit(output.receipt) }),
      handler: async (input, context) => {
        const repo = repository(context);
        await repo.lockForUpdate(input.receiptId);
        const receipt = await requireReceipt(context, input.receiptId);
        assertEditable(receipt);
        const file = receipt.files.find((candidate) => candidate.id === input.fileId);
        if (file === undefined) throw new ReceiptError('file_not_found', 'The receipt has no such file.');
        if (receipt.files.length <= 1) throw new ReceiptError('last_file', 'This is the last file of the receipt; it stays. Reject the receipt instead if the document is not wanted.');
        const remaining = receipt.files.filter((candidate) => candidate.id !== input.fileId);
        if (receipt.extraction?.method === 'structured' && file.id === receipt.files[0]?.id) {
          throw new ReceiptError('structured_run', 'The values of this receipt come from a structured e-invoice; its file stays first.');
        }
        // The first file is always a page: when it is split off, the first page of the rest moves up.
        let order = remaining;
        if (receipt.files[0]?.id === file.id) {
          const firstPage = remaining.find((candidate) => candidate.role === 'page');
          if (firstPage === undefined) throw new ReceiptError('invalid_input', 'Only attachments would stay; give one of them the role page first (receipt.arrange_files) or reject this receipt.');
          order = [firstPage, ...remaining.filter((candidate) => candidate.id !== firstPage.id)];
        }
        const newReceiptId = await repo.createEmptyReceipt({ kind: defaultKindOf(receipt.direction), direction: receipt.direction });
        await repo.moveFiles({ fromReceiptId: receipt.id, toReceiptId: newReceiptId, files: [{ fileId: file.id, role: 'page' }] });
        if (order.some((candidate, index) => candidate.id !== remaining[index]?.id || (index === 0 && candidate.role !== 'page'))) {
          await repo.arrangeFiles(receipt.id, order.map((candidate, index) => ({ fileId: candidate.id, role: index === 0 ? 'page' : candidate.role })));
        }
        return { receiptId: receipt.id, newReceiptId, receipt: await withState(context, await requireReceipt(context, receipt.id)) };
      },
    }),
  );

  registry.register(
    defineCommand({
      name: 'receipt.split',
      description:
        'Cut the receipt along the pages of one PDF file that holds several documents (ADR-0066): a marketplace hands over one PDF for an order several sellers fulfilled. MARIE cuts no PDF: the file stays whole and every receipt names its pages ' +
        '(pageFrom, pageTo of each file in receipt.get; the same file is then held by several receipts, receipt.capture names them in duplicateOfAll). ranges are the pages of the documents in order, 1-based and inclusive, not overlapping, ' +
        'inside the pages the receipt holds of this file now (the whole file, or its range): at least two ranges, or one that is smaller than what the receipt holds (it then keeps only these pages; the rest are named by no receipt). ' +
        'The receipt keeps the first range; every further range becomes a receipt of its own (same direction, in the inbox, no values). The other files of the receipt stay with it. ' +
        'Nothing is read at the command, but the values of the receipt were read from the mixed pages: after the split every part is read as a newly captured receipt is (by the model when one is set up, else by the rules), ' +
        'the first part replacing what the receipt had, also what a person entered; a receipt that is ready goes back to needs_review. ' +
        'The way back is receipt.merge (it joins ranges that touch). Only for a PDF file with the role page of a receipt that is in the inbox, needs_review or ready (not booked, imported, rejected, frozen), ' +
        'has no receipt series and whose values were not read from this file as a structured e-invoice (structured_run); a file that was booked whole is split only after the booking was reversed. ' +
        'Refused: page_range_invalid (ranges not in order, overlapping, or outside the pages the receipt holds), page_count_unavailable (the PDF cannot be opened), job_running, invalid_input (not a PDF, or a split that changes nothing), file_pages_taken (another receipt holds some of the pages). ' +
        'Output: this receipt as it is now, and the new receipts with their pages.',
      input: z.object({
        receiptId: id,
        fileId: id,
        /** The documents, in order: the first stays with this receipt. */
        ranges: z.array(pageRangeOutput).min(1).max(MAX_RECEIPT_FILES),
      }),
      output: z.object({ receipt: receiptWithStateOutput, newReceipts: z.array(z.object({ id, pageFrom: z.int().min(1), pageTo: z.int().min(1) })) }),
      scope: 'receipts:write',
      risk: 'draft',
      inverse: 'receipt.merge',
      auditOutput: (output) => ({ receipt: redactReceiptForAudit(output.receipt), newReceipts: output.newReceipts }),
      handler: async (input, context) => {
        const repo = repository(context);
        await repo.lockForUpdate(input.receiptId);
        const receipt = await requireReceipt(context, input.receiptId);
        assertEditable(receipt);
        const file = receipt.files.find((candidate) => candidate.id === input.fileId);
        if (file === undefined) throw new ReceiptError('file_not_found', 'The receipt has no such file.');
        if (file.mimeType !== 'application/pdf') throw new ReceiptError('invalid_input', 'Only a PDF file is split into pages.');
        if (file.role !== 'page') throw new ReceiptError('invalid_input', 'Only a file with the role page is split.');
        if (receipt.series !== null) throw new ReceiptError('series_receipt', 'This receipt belongs to a receipt series; its file stays with it.');
        if (receipt.extraction?.method === 'structured' && receipt.files[0]?.id === file.id) {
          throw new ReceiptError('structured_run', 'The values of this receipt were read from a structured e-invoice in this file; it speaks for the whole document.');
        }
        if (extraction?.isBusy(context.organizationId, receipt.id) === true) throw new ReceiptError('job_running', 'A job is reading this receipt; wait until it is done.');
        if (options.pageCount === undefined) throw new ReceiptError('page_count_unavailable', 'This server cannot count the pages of a PDF.');
        let total: number | undefined;
        try {
          total = await options.pageCount(await context.tx.get(FILE_STORE).read(context.organizationId, file.storageKey), file.mimeType);
        } catch {
          total = undefined;
        }
        if (total === undefined || total < 1) throw new ReceiptError('page_count_unavailable', 'The pages of this PDF cannot be counted.');
        const heldFrom = file.pageFrom ?? 1;
        const heldTo = Math.min(file.pageTo ?? total, total);
        const ranges = input.ranges;
        for (const [index, range] of ranges.entries()) {
          if (range.pageTo < range.pageFrom || range.pageFrom < heldFrom || range.pageTo > heldTo) {
            throw new ReceiptError('page_range_invalid', `A range must lie inside pages ${heldFrom} to ${heldTo} of this file and end on or after its first page.`);
          }
          const before = ranges[index - 1];
          if (before !== undefined && range.pageFrom <= before.pageTo) throw new ReceiptError('page_range_invalid', 'The ranges must be in order and must not overlap.');
        }
        const first = ranges[0] as PageRange;
        if (ranges.length === 1 && first.pageFrom === heldFrom && first.pageTo === heldTo) {
          throw new ReceiptError('invalid_input', 'The range is all the receipt holds of this file already: nothing would change.');
        }
        // The values were read from the mixed pages; a ready receipt goes back to review so that the reading can replace them.
        if (receipt.status === 'ready') await repo.setStatus(receipt.id, { status: 'needs_review', reviewedBy: null, rejectedReason: null });
        await repo.setFileRange(receipt.id, file.id, { pageFrom: first.pageFrom, pageTo: first.pageTo });
        const created: { id: string; pageFrom: number; pageTo: number }[] = [];
        for (const range of ranges.slice(1)) {
          const newId = await repo.createEmptyReceipt({ kind: defaultKindOf(receipt.direction), direction: receipt.direction });
          await repo.linkFile(newId, file.id, { pageFrom: range.pageFrom, pageTo: range.pageTo }, 'page');
          created.push({ id: newId, pageFrom: range.pageFrom, pageTo: range.pageTo });
        }
        // The parts are read as newly captured receipts are; the first part replaces what the receipt had.
        const kept = await requireReceipt(context, receipt.id);
        await askForReading(context, options, kept, kept.status === 'needs_review' ? { replaces: receiptStateOf(kept) } : {});
        for (const part of created) await askForReading(context, options, await requireReceipt(context, part.id), {});
        const detail = await withState(context, await requireReceipt(context, receipt.id));
        return { receipt: detail, newReceipts: created };
      },
    }),
  );

  registry.register(
    defineCommand({
      name: 'receipt.add_late_file',
      description:
        'Add a file to a receipt that is booked, imported or has a booking draft (ADR-0065 section 3): the second page found later, a delivery note, the document of an imported receipt that came without one. ' +
        'Either file (a new document: fileName, contentBase64) or fromReceiptId (all files of another receipt with its note, as receipt.merge moves them: the other receipt is rejected and names this one), exactly one of them. ' +
        'The file goes to the end, with the role (page by default; an XML file on a receipt that has a file is an attachment). No value of the receipt changes and no entry is made or changed; the file is marked addedLate with its time and cannot be moved, reordered or given another role while the receipt stays booked. ' +
        'It works in a closed year too, and it cannot be taken back, so an agent needs a person\'s approval; an agent gives fromReceiptId, never file (capture the document first with receipt.capture: the person who approves must be able to look at it). Only for such a frozen receipt (wrong_status otherwise: for a receipt that is still open use receipt.attach_file with a new file or receipt.merge with a receipt that exists). ' +
        'The same rules as receipt.merge hold for the other receipt, and a new file must be new to the organization (duplicate_file). At most 20 files (too_many_files). Nothing is read.',
      input: z
        .object({
          receiptId: id,
          role: role.default('page'),
          file: z.object({ fileName: z.string().min(1).max(1000), contentBase64: z.string().min(1).max(base64Length(maxFileBytes)) }).optional(),
          fromReceiptId: id.optional(),
        })
        .refine((value) => (value.file === undefined) !== (value.fromReceiptId === undefined), { message: 'Give exactly one of file and fromReceiptId.' }),
      output: receiptWithStateOutput,
      scope: 'receipts:write',
      risk: 'irreversible',
      // The audit log (and an approval) says what was offered, not the document again.
      auditInput: (input) => {
        const bytes = input.file === undefined ? undefined : Buffer.from(input.file.contentBase64, 'base64');
        return {
          receiptId: input.receiptId,
          role: input.role ?? 'page',
          ...(input.fromReceiptId !== undefined && { fromReceiptId: input.fromReceiptId }),
          ...(input.file !== undefined && bytes !== undefined && { file: { fileName: input.file.fileName, size: bytes.length, sha256: sha256Hex(bytes) } }),
        };
      },
      auditOutput: (output) => redactReceiptForAudit(output),
      // Shown to the person who approves; a command that would be refused is never held.
      preview: async (input, context) => {
        if (input.fromReceiptId === undefined) {
          throw new ReceiptError('invalid_input', 'An agent gives fromReceiptId, not file: capture the document first (receipt.capture), so that the person who approves can look at it.');
        }
        const receipt = await requireReceipt(context, input.receiptId);
        assertLate(receipt);
        const source = await requireReceipt(context, input.fromReceiptId);
        assertCanTake(context, options, receipt, source);
        return { receipt: named(receipt), from: named(source), role: input.role ?? 'page', files: source.files.map((file) => ({ id: file.id, originalName: file.originalName })) };
      },
      handler: async (input, context) => {
        const repo = repository(context);
        await lockInOrder(context, input.receiptId, ...(input.fromReceiptId === undefined ? [] : [input.fromReceiptId]));
        const receipt = await requireReceipt(context, input.receiptId);
        assertLate(receipt);
        const requested = input.role ?? 'page';
        if (input.fromReceiptId !== undefined) {
          const source = await requireReceipt(context, input.fromReceiptId);
          await takeFilesOf(context, countries, options, receipt, source, requested);
          await appendNote(context, receipt.id, source.id);
          return withState(context, await requireReceipt(context, input.receiptId));
        }
        if (input.file === undefined) throw new ReceiptError('invalid_input', 'Give exactly one of file and fromReceiptId.');
        if (receipt.files.length >= MAX_RECEIPT_FILES) throw new ReceiptError('too_many_files', `A receipt holds at most ${MAX_RECEIPT_FILES} files.`);
        if (receipt.files.length === 0 && requested === 'attachment') throw new ReceiptError('invalid_input', 'The first file of a receipt is a page: give role page.');
        const bytes = decodeBase64(input.file.contentBase64, maxFileBytes);
        const mimeType = checkUpload(bytes, { maxBytes: maxFileBytes });
        if ((await repo.findByContent(sha256Hex(bytes))) !== undefined) throw new ReceiptError('duplicate_file', 'This document is stored for another receipt already.');
        const organization = await organizationOf(context);
        const source: FileSource = context.channel === 'mcp' ? 'mcp' : context.channel === 'mail' ? 'mail' : 'upload';
        const blob = await context.tx.get(FILE_STORE).put(context.organizationId, bytes);
        const retainUntil = await retentionOf(context, countries, receipt);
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
        await repo.extendRetention(input.receiptId, retainUntil);
        return withState(context, await requireReceipt(context, input.receiptId));
      },
    }),
  );
}
