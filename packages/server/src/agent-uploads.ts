/**
 * `receipt.request_upload` and `receipt.cancel_upload` (ADR-0073): an agent cannot write the bytes of a document into a tool call, so it
 * asks for a short-lived key and sends each file with it to `PUT /api/agent-uploads/<number>` (web/agent-uploads.ts). The key belongs to
 * the agent's grant, only its SHA-256 is stored and it reaches neither the audit log nor the server's log.
 */
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { AGENT_UPLOAD_STORE, DomainError, defineCommand, type CommandRegistry, type HandlerContext } from '@marie/core';
import {
  MAX_RECEIPT_FILES,
  RECEIPT_FILE_ROLES,
  assertEditable,
  assertKindFits,
  defaultKindOf,
  direction,
  extractionHintInput,
  hintOf,
  kind,
  requireReceipt,
} from '@marie/receipts';
import { z } from 'zod';

export const AGENT_UPLOAD_MINUTES = 15;
export const MAX_FILES_PER_UPLOAD = 50;
export const MAX_OPEN_UPLOADS = 10;

export const agentUploadKeyHash = (key: string): Buffer => createHash('sha256').update(key, 'utf8').digest();

const fileName = z.string().min(1).max(1000);

/** A new receipt, as the input of `receipt.capture`. */
const newReceiptEntry = z.strictObject({
  fileName,
  direction,
  kind: kind.optional(),
  extractionHint: extractionHintInput.optional(),
  readLater: z.boolean().optional(),
  morePages: z.boolean().optional(),
});
/** A further file of a receipt, as the input of `receipt.attach_file`. */
const furtherFileEntry = z.strictObject({
  fileName,
  receiptId: z.uuid(),
  role: z.enum(RECEIPT_FILE_ROLES).optional(),
});

/** What is stored for one number and what the upload route reads again. */
export const agentUploadSpec = z.union([newReceiptEntry, furtherFileEntry]);
export type AgentUploadSpec = z.output<typeof agentUploadSpec>;

export interface AgentUploadCommandOptions {
  /** The address the app is reached at (the port is known late, so it is read per call). */
  readonly baseUrl?: () => string;
}

/** The grant of the calling agent; the keys of uploads and downloads belong to it. */
export const grantOf = (context: HandlerContext): string => {
  const grantId = context.actor.grantId;
  if (grantId === undefined) throw new DomainError('not_an_agent', 'Only a connected agent can ask for such an address.');
  return grantId;
};

/** The same refusals the upload would get, at once: the kind must fit the direction, the receipt must exist and take a further file. */
async function checkEntries(context: HandlerContext, files: readonly AgentUploadSpec[]): Promise<void> {
  const added = new Map<string, number>();
  for (const entry of files) {
    if ('direction' in entry) {
      assertKindFits(entry.direction, entry.kind ?? defaultKindOf(entry.direction));
      continue;
    }
    const receipt = await requireReceipt(context, entry.receiptId);
    assertEditable(receipt);
    const count = (added.get(entry.receiptId) ?? 0) + 1;
    added.set(entry.receiptId, count);
    if (receipt.files.length + count > MAX_RECEIPT_FILES) throw new DomainError('too_many_files', `A receipt holds at most ${MAX_RECEIPT_FILES} files.`);
  }
}

export function registerAgentUploadCommands(registry: CommandRegistry, options: AgentUploadCommandOptions = {}): void {
  registry.register(
    defineCommand({
      name: 'receipt.request_upload',
      description:
        'Get a short-lived address to send documents to as files, instead of putting them into a tool call (ADR-0073). Use this whenever you have a shell; receipt.capture and receipt.attach_file are for programs that send bytes themselves. ' +
        `files lists 1 to ${MAX_FILES_PER_UPLOAD} documents, one entry each: {fileName, direction, kind?, extractionHint?, readLater?, morePages?} for a new receipt (the fields of receipt.capture), ` +
        'or {fileName, receiptId, role?} for a further file of an existing receipt (receipt.attach_file). The result has one url per file (by number), a key, the time it ends and an example curl command for the first file. ' +
        `The key is valid for ${AGENT_UPLOAD_MINUTES} minutes, can only upload these files and reads nothing; a number is used up when its file is stored. ` +
        'Send the file as the body of a PUT with the headers Authorization: Bearer <key> and X-Marie-Request: 1. Never use curl -k. Send only files the person named. ' +
        `At most ${MAX_OPEN_UPLOADS} open uploads per connected agent (too_many_uploads); end one with receipt.cancel_upload. Nothing is ready or booked by an upload.`,
      input: z.object({ files: z.array(agentUploadSpec).min(1).max(MAX_FILES_PER_UPLOAD) }),
      output: z.object({
        uploadId: z.uuid(),
        key: z.string(),
        expiresAt: z.string(),
        files: z.array(z.object({ number: z.int().min(1), fileName: z.string(), url: z.string() })),
        /** The curl command for the first file; replace the placeholder path. */
        example: z.string(),
      }),
      scope: 'receipts:write',
      risk: 'draft',
      inverse: 'receipt.cancel_upload',
      channels: ['mcp'],
      actors: ['agent'],
      auditInput: (input) => ({
        fileCount: input.files.length,
        files: input.files.map((entry) =>
          'direction' in entry
            ? { fileName: entry.fileName, direction: entry.direction, kind: entry.kind ?? null, hasExtractionHint: hintOf(entry.extractionHint) !== null, ...(entry.readLater === true && { readLater: true }), ...(entry.morePages === true && { morePages: true }) }
            : { fileName: entry.fileName, receiptId: entry.receiptId, role: entry.role ?? 'page' },
        ),
      }),
      auditOutput: (output) => ({ uploadId: output.uploadId, fileCount: output.files.length, expiresAt: output.expiresAt }),
      handler: async ({ files }, context) => {
        const grantId = grantOf(context);
        const baseUrl = options.baseUrl?.();
        if (baseUrl === undefined) throw new DomainError('upload_address_unknown', 'This installation knows no address an agent could upload to.');
        await checkEntries(context, files);
        const store = context.tx.get(AGENT_UPLOAD_STORE);
        if ((await store.countOpen(grantId, context.now)) >= MAX_OPEN_UPLOADS) {
          throw new DomainError('too_many_uploads', `There are ${MAX_OPEN_UPLOADS} open uploads already: finish one, end it with receipt.cancel_upload, or wait until it ends.`);
        }
        const id = randomUUID();
        const key = randomBytes(32).toString('base64url');
        const expiresAt = new Date(context.now.getTime() + AGENT_UPLOAD_MINUTES * 60_000);
        await store.create({ id, grantId, keyHash: agentUploadKeyHash(key), createdAt: context.now, expiresAt, files });
        const listed = files.map((entry, index) => ({ number: index + 1, fileName: entry.fileName, url: `${baseUrl}/api/agent-uploads/${index + 1}` }));
        // A placeholder for the path, never the file name: names can come from strangers and this line goes into a shell.
        const example = `curl -sS -g -T '/path/to/file' -H 'Authorization: Bearer ${key}' -H 'X-Marie-Request: 1' '${listed[0]?.url ?? ''}'`;
        return { uploadId: id, key, expiresAt: expiresAt.toISOString(), files: listed, example };
      },
    }),
  );

  registry.register(
    defineCommand({
      name: 'receipt.cancel_upload',
      description: 'End an upload address of receipt.request_upload before its time: the key no longer works. Files already stored stay. Only the agent that asked for it can end it.',
      input: z.object({ uploadId: z.uuid() }),
      output: z.object({ uploadId: z.uuid() }),
      scope: 'receipts:write',
      risk: 'draft',
      inverse: 'receipt.request_upload',
      channels: ['mcp'],
      actors: ['agent'],
      handler: async ({ uploadId }, context) => {
        const ended = await context.tx.get(AGENT_UPLOAD_STORE).cancel(uploadId, grantOf(context), context.now);
        if (!ended) throw new DomainError('unknown_upload', 'This agent has no upload with that id.');
        return { uploadId };
      },
    }),
  );
}
