/**
 * Reading the content of a stored file, whichever record owns it (a receipt, an issued document): the one path to
 * bytes for agents and for the download endpoint. Reading and logging happen in the same unit of work, so no bytes
 * leave without an entry in the file access log.
 */
import { storeKey, type HandlerContext } from '@marie/core';
import { FILE_ACCESS_LOG, type FileAccessKind } from './access-log.js';
import { FileError } from './errors.js';
import { FILE_STORE, sha256Hex } from './store.js';

export interface LocatedFile {
  readonly id: string;
  readonly sha256: string;
  readonly size: number;
  readonly mimeType: string;
  readonly originalName: string;
  readonly storageKey: string;
  /** The record the file belongs to. */
  readonly owner: { readonly kind: 'receipt' | 'document' | 'bank_statement' | 'archived_invoice'; readonly id: string };
}

/** Finds a file by its own id and says which record owns it. Implemented by the database package. */
export interface FileLocator {
  locate(fileId: string): Promise<LocatedFile | undefined>;
}

export const FILE_LOCATOR = storeKey<FileLocator>('file-locator');

export interface FileContent {
  readonly file: LocatedFile;
  readonly bytes: Uint8Array;
}

export interface FileStreamContent {
  readonly file: LocatedFile;
  readonly head: Uint8Array;
  readonly openStream: () => AsyncIterable<Uint8Array>;
}

async function locateAndAuthorize(context: HandlerContext, fileId: string): Promise<LocatedFile> {
  const file = await context.tx.get(FILE_LOCATOR).locate(fileId);
  if (file === undefined) throw new FileError('file_not_found', 'No such file.');
  return file;
}

async function recordAccess(context: HandlerContext, file: LocatedFile, kindOption?: FileAccessKind): Promise<void> {
  const { actor } = context;
  // An agent's read is an agent's read, whatever the caller says: that is what makes the file "left MARIE".
  const kind: FileAccessKind = actor.type === 'agent' ? 'agent' : (kindOption ?? 'view');
  await context.tx.get(FILE_ACCESS_LOG).record({
    kind,
    actorType: actor.type,
    actorId: actor.id,
    ...(actor.onBehalfOfUserId !== undefined && { onBehalfOfUserId: actor.onBehalfOfUserId }),
    ...(actor.grantId !== undefined && { grantId: actor.grantId }),
    channel: context.channel,
    fileId: file.id,
    ...(file.owner.kind === 'receipt' ? { receiptId: file.owner.id } : file.owner.kind === 'bank_statement' ? { bankStatementId: file.owner.id } : file.owner.kind === 'archived_invoice' ? { archivedInvoiceId: file.owner.id } : { documentId: file.owner.id }),
  });
}

/**
 * The bytes of a file for the actor of `context`, logged. Authorisation (the scope) is the caller's.
 * Throws `FileError` `file_not_found` for an unknown id, `blob_missing` or `blob_corrupt` when the store and the database
 * disagree (then nothing is logged).
 */
export async function readFileContent(context: HandlerContext, fileId: string, options: { readonly kind?: FileAccessKind } = {}): Promise<FileContent> {
  const file = await locateAndAuthorize(context, fileId);
  const bytes = await context.tx.get(FILE_STORE).read(context.organizationId, file.storageKey);
  if (sha256Hex(bytes) !== file.sha256 || bytes.length !== file.size) {
    throw new FileError('blob_corrupt', 'The stored file does not match what was recorded when it was stored.');
  }
  await recordAccess(context, file, options.kind);
  return { file, bytes };
}

/**
 * Streaming variant of `readFileContent` for HTTP downloads: verifies the stored blob's hash and size before logging the
 * read or yielding any bytes, and keeps only `headBytes` buffered upfront for MIME sniffing.
 */
export async function readFileStream(context: HandlerContext, fileId: string, options: { readonly kind?: FileAccessKind; readonly headBytes?: number } = {}): Promise<FileStreamContent> {
  const file = await locateAndAuthorize(context, fileId);
  const store = context.tx.get(FILE_STORE);
  const headBytes = options.headBytes ?? 64 * 1024;
  let opened;
  if (store.openRead !== undefined) {
    opened = await store.openRead(context.organizationId, file.storageKey, headBytes);
  } else {
    const bytes = await store.read(context.organizationId, file.storageKey);
    opened = {
      sha256: sha256Hex(bytes),
      size: bytes.length,
      head: bytes.subarray(0, headBytes),
      openStream: async function* () {
        if (bytes.length > 0) yield bytes;
      },
    };
  }
  if (opened.sha256 !== file.sha256 || opened.size !== file.size) {
    throw new FileError('blob_corrupt', 'The stored file does not match what was recorded when it was stored.');
  }
  await recordAccess(context, file, options.kind);
  return { file, head: opened.head, openStream: opened.openStream };
}
