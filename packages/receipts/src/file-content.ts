import type { HandlerContext } from '@marie/core';
import { FILE_ACCESS_LOG, FILE_STORE, FileError, sha256Hex } from '@marie/files';
import { RECEIPT_STORE, ReceiptError, type FileRecord } from './repository.js';

export interface StoredFileContent {
  readonly file: FileRecord;
  readonly receiptId: string;
  readonly bytes: Uint8Array;
}

/**
 * Reads the bytes of a stored file for the actor of `context`, and records the read in the file access log in the
 * same unit of work. The one path to file content for agents (`receipt.get_file`) and for humans (the download
 * endpoint of the HTTP API): neither can read bytes without leaving an entry. Authorisation (the scope) is the
 * caller's: the command executor checks `files:read`, the HTTP adapter checks the same scope for its download route.
 * Throws `ReceiptError` `file_not_found` or a `FileError` when the store and the database disagree; then nothing is logged.
 */
export async function readStoredFile(
  context: HandlerContext,
  ref: { readonly receiptId?: string | undefined; readonly fileId?: string | undefined },
): Promise<StoredFileContent> {
  const receipts = context.tx.get(RECEIPT_STORE);
  let located: { file: FileRecord; receiptId: string } | undefined;
  if (ref.receiptId !== undefined) {
    const file = await receipts.getFile(ref.receiptId, ref.fileId);
    located = file === undefined ? undefined : { file, receiptId: ref.receiptId };
  } else if (ref.fileId !== undefined) {
    located = await receipts.getFileById(ref.fileId);
  }
  if (located === undefined) throw new ReceiptError('file_not_found', 'No such file.');
  const { file } = located;

  const bytes = await context.tx.get(FILE_STORE).read(context.organizationId, file.storageKey);
  // The database and the store must agree: the hash recorded when the file came in is the one that counts.
  if (sha256Hex(bytes) !== file.sha256 || bytes.length !== file.size) {
    throw new FileError('blob_corrupt', 'The stored file does not match what was recorded when it was captured.');
  }
  const { actor } = context;
  await context.tx.get(FILE_ACCESS_LOG).record({
    // Bytes handed out by a command are a download (the web app's viewer reads through the file endpoint as a view).
    kind: actor.type === 'agent' ? 'agent' : 'download',
    actorType: actor.type,
    actorId: actor.id,
    ...(actor.onBehalfOfUserId !== undefined && { onBehalfOfUserId: actor.onBehalfOfUserId }),
    ...(actor.grantId !== undefined && { grantId: actor.grantId }),
    channel: context.channel,
    fileId: file.id,
    receiptId: located.receiptId,
  });
  return { file, receiptId: located.receiptId, bytes };
}

/**
 * Reads the bytes of the document of a receipt series (the contract a recurring bill came with; of one template version when `versionId` is given, else of the series, else of its
 * newest version that has one) and records the read in the file access log
 * in the same unit of work, as `readStoredFile` does for a receipt. Throws `ReceiptError` `file_not_found` when the series has no file.
 */
export async function readSeriesFile(context: HandlerContext, seriesId: string, versionId?: string): Promise<{ readonly file: FileRecord; readonly bytes: Uint8Array }> {
  const file = await context.tx.get(RECEIPT_STORE).getSeriesFile(seriesId, versionId);
  if (file === undefined) throw new ReceiptError('file_not_found', 'No such file.');
  const bytes = await context.tx.get(FILE_STORE).read(context.organizationId, file.storageKey);
  if (sha256Hex(bytes) !== file.sha256 || bytes.length !== file.size) {
    throw new FileError('blob_corrupt', 'The stored file does not match what was recorded when it was captured.');
  }
  const { actor } = context;
  await context.tx.get(FILE_ACCESS_LOG).record({
    kind: actor.type === 'agent' ? 'agent' : 'download',
    actorType: actor.type,
    actorId: actor.id,
    ...(actor.onBehalfOfUserId !== undefined && { onBehalfOfUserId: actor.onBehalfOfUserId }),
    ...(actor.grantId !== undefined && { grantId: actor.grantId }),
    channel: context.channel,
    fileId: file.id,
    // A document of a template version is logged under its series: the series owns it.
    receiptSeriesId: seriesId,
  });
  return { file, bytes };
}
