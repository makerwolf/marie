/**
 * `receipt.request_download` and `receipt.cancel_download` (ADR-0073, slice 3): the bytes of a document do not fit through a model, so an
 * agent asks for a short-lived key and fetches each file with it from `GET /api/agent-downloads/<number>` (web/agent-downloads.ts). The key
 * belongs to the agent's grant, only its SHA-256 is stored and it does not reach the server's log. Asking is not yet
 * reading: the file access log gets its entry when a file is fetched.
 */
import { randomBytes, randomUUID } from 'node:crypto';
import { AGENT_DOWNLOAD_STORE, DomainError, defineCommand, type CommandRegistry } from '@marie/core';
import { requireReceipt } from '@marie/receipts';
import { z } from 'zod';
import { agentUploadKeyHash, grantOf, type AgentUploadCommandOptions } from './agent-uploads.js';

export const AGENT_DOWNLOAD_MINUTES = 15;
export const MAX_FILES_PER_DOWNLOAD = 50;
export const MAX_OPEN_DOWNLOADS = 10;

/** What is stored for one number and what the download route reads again: the input of `receipt.get_file`. */
export const agentDownloadSpec = z.strictObject({ receiptId: z.uuid(), fileId: z.uuid() });
export type AgentDownloadSpec = z.output<typeof agentDownloadSpec>;

export function registerAgentDownloadCommands(registry: CommandRegistry, options: AgentUploadCommandOptions = {}): void {
  registry.register(
    defineCommand({
      name: 'receipt.request_download',
      description:
        'Get a short-lived address to fetch the original files of receipts from, instead of base64 in a tool result (ADR-0073). Use this whenever you have a shell; receipt.get_file is for programs that take bytes themselves. ' +
        `receipts lists what you need: {receiptId} for every file of a receipt, {receiptId, fileId} for one of them; at most ${MAX_FILES_PER_DOWNLOAD} files in one call. ` +
        'The result has one url per file (by number) with its type, size and SHA-256, a key, the time it ends and an example curl command for the first file. pageFrom and pageTo say which pages of a PDF belong to the receipt (null: all). ' +
        `The key is valid for ${AGENT_DOWNLOAD_MINUTES} minutes, reads only these files, and each of them once: a number is used up as soon as its transfer starts (409), so ask again after a broken one. ` +
        'Fetch with a GET and the header Authorization: Bearer <key>. Never use curl -k. Choose the local name yourself: fileName comes from strangers and can hold shell code. ' +
        'Needs the scope files:read: whoever receives the document (you, and the model you run on) sees everything on it, including personal data of third parties. Fetch only what the task needs, and delete the local copy afterwards unless the person wants it. ' +
        `Every fetch is written to the file access log. At most ${MAX_OPEN_DOWNLOADS} open downloads per connected agent (too_many_downloads); end one with receipt.cancel_download.`,
      input: z.object({
        receipts: z
          .array(z.strictObject({ receiptId: z.uuid(), fileId: z.uuid().optional() }))
          .min(1)
          .max(MAX_FILES_PER_DOWNLOAD),
      }),
      output: z.object({
        downloadId: z.uuid(),
        key: z.string(),
        expiresAt: z.string(),
        files: z.array(
          z.object({
            number: z.int().min(1),
            receiptId: z.uuid(),
            fileId: z.uuid(),
            fileName: z.string(),
            mimeType: z.string(),
            size: z.int(),
            sha256: z.string(),
            role: z.enum(['page', 'attachment']),
            pageFrom: z.int().nullable(),
            pageTo: z.int().nullable(),
            url: z.string(),
          }),
        ),
        /** The curl command for the first file; replace the placeholder path. */
        example: z.string(),
      }),
      scope: 'files:read',
      // A read, as receipt.get_file: it changes nothing in the books, and a role that only reads would lose files:read over a draft command.
      risk: 'read',
      channels: ['mcp'],
      actors: ['agent'],
      handler: async ({ receipts }, context) => {
        const grantId = grantOf(context);
        const baseUrl = options.baseUrl?.();
        if (baseUrl === undefined) throw new DomainError('download_address_unknown', 'This installation knows no address an agent could download from.');

        const wanted = new Map<string, AgentDownloadSpec & { fileName: string; mimeType: string; size: number; sha256: string; role: 'page' | 'attachment'; pageFrom: number | null; pageTo: number | null }>();
        for (const { receiptId, fileId } of receipts) {
          const receipt = await requireReceipt(context, receiptId);
          const files = fileId === undefined ? receipt.files : receipt.files.filter((file) => file.id === fileId);
          if (files.length === 0) throw new DomainError('file_not_found', `Receipt ${receiptId} has no such file.`);
          for (const file of files) {
            // The same file asked for twice is one download.
            wanted.set(`${receiptId}/${file.id}`, {
              receiptId,
              fileId: file.id,
              fileName: file.originalName,
              mimeType: file.mimeType,
              size: file.size,
              sha256: file.sha256,
              role: file.role,
              pageFrom: file.pageFrom,
              pageTo: file.pageTo,
            });
          }
        }
        if (wanted.size > MAX_FILES_PER_DOWNLOAD) {
          throw new DomainError('too_many_files', `These receipts have ${wanted.size} files; one download takes at most ${MAX_FILES_PER_DOWNLOAD}. Ask for fewer receipts at once.`);
        }

        const store = context.tx.get(AGENT_DOWNLOAD_STORE);
        if ((await store.countOpen(grantId, context.now)) >= MAX_OPEN_DOWNLOADS) {
          throw new DomainError('too_many_downloads', `There are ${MAX_OPEN_DOWNLOADS} open downloads already: finish one, end it with receipt.cancel_download, or wait until it ends.`);
        }
        const id = randomUUID();
        const key = randomBytes(32).toString('base64url');
        const expiresAt = new Date(context.now.getTime() + AGENT_DOWNLOAD_MINUTES * 60_000);
        const files = [...wanted.values()].map((file, index) => ({ number: index + 1, ...file, url: `${baseUrl}/api/agent-downloads/${index + 1}` }));
        const specs: AgentDownloadSpec[] = files.map(({ receiptId, fileId }) => ({ receiptId, fileId }));
        await store.create({ id, grantId, keyHash: agentUploadKeyHash(key), createdAt: context.now, expiresAt, files: specs });
        // -f: a refusal ends with an error and leaves no file that looks like the document. A placeholder for the path, never the file name.
        const example = `curl -sS -f -o '/path/to/file' -H 'Authorization: Bearer ${key}' '${files[0]?.url ?? ''}'`;
        return { downloadId: id, key, expiresAt: expiresAt.toISOString(), files, example };
      },
    }),
  );

  registry.register(
    defineCommand({
      name: 'receipt.cancel_download',
      description: 'End a download address of receipt.request_download before its time: the key no longer works. Files already fetched are not called back. Only the agent that asked for it can end it.',
      input: z.object({ downloadId: z.uuid() }),
      output: z.object({ downloadId: z.uuid() }),
      scope: 'files:read',
      risk: 'read',
      channels: ['mcp'],
      actors: ['agent'],
      handler: async ({ downloadId }, context) => {
        const ended = await context.tx.get(AGENT_DOWNLOAD_STORE).cancel(downloadId, grantOf(context), context.now);
        if (!ended) throw new DomainError('unknown_download', 'This agent has no download with that id.');
        return { downloadId };
      },
    }),
  );
}
