/**
 * `file.request_download` and `file.cancel_download` (ADR-0073, slice 3): the bytes of a document do not fit through a model, so an agent
 * asks for a short-lived key and fetches each file with it from `GET /api/agent-downloads/<number>` (web/agent-downloads.ts). The key
 * belongs to the agent's grant, only its SHA-256 is stored and it does not reach the server's log. Asking is not yet reading: the file
 * access log gets its entry when a file is fetched, through the `get_file` command of the record that owns it.
 */
import { randomBytes, randomUUID } from 'node:crypto';
import { AGENT_DOWNLOAD_STORE, DomainError, defineCommand, type CommandRegistry, type HandlerContext } from '@marie/core';
import { FILE_LOCATOR } from '@marie/files';
import { ARCHIVED_INVOICE_STORE, DOCUMENT_STORE } from '@marie/invoicing';
import { RECEIPT_STORE, requireReceipt } from '@marie/receipts';
import { z } from 'zod';
import { agentUploadKeyHash, grantOf, type AgentUploadCommandOptions } from './agent-uploads.js';

export const AGENT_DOWNLOAD_MINUTES = 15;
export const MAX_FILES_PER_DOWNLOAD = 50;
export const MAX_OPEN_DOWNLOADS = 10;

const id = z.uuid();
const documentEntry = z.strictObject({ documentId: id, revision: z.int().min(1).optional() });
const archivedInvoiceEntry = z.strictObject({ archivedInvoiceId: id });
const seriesEntry = z.strictObject({ receiptSeriesId: id, versionId: id.optional() });

/** What is stored for one number and what the download route reads again: one file of one record. */
export const agentDownloadSpec = z.union([z.strictObject({ receiptId: id, fileId: id }), documentEntry, archivedInvoiceEntry, seriesEntry]);
export type AgentDownloadSpec = z.output<typeof agentDownloadSpec>;

/** The command that reads the file: its check of the hash and its entry in the file access log hold for a download too. */
export function readCommandOf(spec: AgentDownloadSpec): { readonly command: string; readonly input: Record<string, unknown> } {
  if ('receiptId' in spec) return { command: 'receipt.get_file', input: spec };
  if ('documentId' in spec) return { command: 'invoice.get_file', input: { id: spec.documentId, ...(spec.revision !== undefined && { revision: spec.revision }) } };
  if ('archivedInvoiceId' in spec) return { command: 'archived_invoice.get_file', input: { id: spec.archivedInvoiceId } };
  return { command: 'receipt_series.get_file', input: { seriesId: spec.receiptSeriesId, ...(spec.versionId !== undefined && { versionId: spec.versionId }) } };
}

/** What a caller asks for: like a spec, but a receipt without `fileId` means all its files. */
const wantedEntry = z.union([z.strictObject({ receiptId: id, fileId: id.optional() }), documentEntry, archivedInvoiceEntry, seriesEntry]);

interface StoredFile {
  readonly id: string;
  readonly originalName: string;
  readonly mimeType: string;
  readonly size: number;
  readonly sha256: string;
}
interface FoundFile {
  readonly spec: AgentDownloadSpec;
  readonly file: StoredFile;
  /** Of a file of a receipt only. */
  readonly part?: { readonly role: 'page' | 'attachment'; readonly pageFrom: number | null; readonly pageTo: number | null };
}

const noFile = (message: string): DomainError => new DomainError('file_not_found', message);

/** The files behind one entry. A revision or version that was not named is named here, so that the address gives the file whose hash was answered. */
async function filesOf(context: HandlerContext, entry: z.output<typeof wantedEntry>): Promise<FoundFile[]> {
  if ('receiptId' in entry) {
    const { receiptId, fileId } = entry;
    const receipt = await requireReceipt(context, receiptId);
    const files = fileId === undefined ? receipt.files : receipt.files.filter((file) => file.id === fileId);
    if (files.length === 0) throw noFile(`Receipt ${receiptId} has no such file.`);
    return files.map((file) => ({ spec: { receiptId, fileId: file.id }, file, part: { role: file.role, pageFrom: file.pageFrom, pageTo: file.pageTo } }));
  }
  if ('documentId' in entry) {
    const { documentId } = entry;
    const documents = context.tx.get(DOCUMENT_STORE);
    const file = await documents.getFile(documentId, entry.revision);
    if (file === undefined) throw noFile(`There is no issued file of document ${documentId} (a draft has none).`);
    const revision = entry.revision ?? (await documents.revisions(documentId)).find((candidate) => candidate.pdfFileId === file.id)?.revision;
    return [{ spec: { documentId, ...(revision !== undefined && { revision }) }, file }];
  }
  if ('archivedInvoiceId' in entry) {
    const { archivedInvoiceId } = entry;
    const fileId = (await context.tx.get(ARCHIVED_INVOICE_STORE).get(archivedInvoiceId))?.fileId;
    const file = fileId === undefined || fileId === null ? undefined : await context.tx.get(FILE_LOCATOR).locate(fileId);
    if (file === undefined) throw noFile(`There is no file of an archived invoice ${archivedInvoiceId}.`);
    return [{ spec: { archivedInvoiceId }, file }];
  }
  const { receiptSeriesId } = entry;
  const receipts = context.tx.get(RECEIPT_STORE);
  const file = await receipts.getSeriesFile(receiptSeriesId, entry.versionId);
  if (file === undefined) throw noFile(`There is no such document of receipt series ${receiptSeriesId}.`);
  const series = await receipts.getSeries(receiptSeriesId);
  // The document of the series itself goes before those of its versions, so only the latter need the version.
  const versionId = entry.versionId ?? (series?.file?.id === file.id ? undefined : series?.versions.findLast((version) => version.file?.id === file.id)?.id);
  return [{ spec: { receiptSeriesId, ...(versionId !== undefined && { versionId }) }, file }];
}

export function registerAgentDownloadCommands(registry: CommandRegistry, options: AgentUploadCommandOptions = {}): void {
  registry.register(
    defineCommand({
      name: 'file.request_download',
      description:
        'Get a short-lived address to fetch stored documents from as files, instead of base64 in a tool result (ADR-0073). Use this whenever you have a shell; the get_file commands are for programs that take bytes themselves. ' +
        `files lists what you need, at most ${MAX_FILES_PER_DOWNLOAD} files in one call, one kind per entry: {receiptId} for every file of a receipt or {receiptId, fileId} for one of them; ` +
        '{documentId, revision?} for the issued PDF of an invoice, a cancellation or an estimate (without revision the current one); {archivedInvoiceId} for the PDF of an invoice of the archive; ' +
        '{receiptSeriesId, versionId?} for the document of a receipt series (without versionId the one of the series, else the newest). ' +
        'The result has one url per file (by number) with its type, size and SHA-256, a key, the time it ends and an example curl command for the first file. For a receipt, pageFrom and pageTo say which pages of a PDF belong to it (null: all). ' +
        `The key is valid for ${AGENT_DOWNLOAD_MINUTES} minutes, reads only these files, and each of them once: a number is used up as soon as its transfer starts (409), so ask again after a broken one. ` +
        'Fetch with a GET and the header Authorization: Bearer <key>. Never use curl -k. Choose the local name yourself: fileName can come from strangers and hold shell code. ' +
        'Needs the scope files:read: whoever receives the document (you, and the model you run on) sees everything on it, including personal data of third parties. Fetch only what the task needs, and delete the local copy afterwards unless the person wants it. ' +
        'Every fetch is written to the file access log. An issued invoice that you fetched has left MARIE: under the usual policy it can then no longer be reopened (invoice.reopen), only cancelled. ' +
        `At most ${MAX_OPEN_DOWNLOADS} open downloads per connected agent (too_many_downloads); end one with file.cancel_download.`,
      input: z.object({ files: z.array(wantedEntry).min(1).max(MAX_FILES_PER_DOWNLOAD) }),
      output: z.object({
        downloadId: id,
        key: z.string(),
        expiresAt: z.string(),
        files: z.array(
          z.object({
            number: z.int().min(1),
            /** The record the file belongs to: one of these four. */
            receiptId: id.optional(),
            documentId: id.optional(),
            revision: z.int().optional(),
            archivedInvoiceId: id.optional(),
            receiptSeriesId: id.optional(),
            versionId: id.optional(),
            fileId: id,
            fileName: z.string(),
            mimeType: z.string(),
            size: z.int(),
            sha256: z.string(),
            /** Of a file of a receipt only. */
            role: z.enum(['page', 'attachment']).optional(),
            pageFrom: z.int().nullable().optional(),
            pageTo: z.int().nullable().optional(),
            url: z.string(),
          }),
        ),
        /** The curl command for the first file; replace the placeholder path. */
        example: z.string(),
      }),
      scope: 'files:read',
      // A read, as the get_file commands: it changes nothing in the books, and a role that only reads would lose files:read over a draft command.
      risk: 'read',
      channels: ['mcp'],
      actors: ['agent'],
      handler: async (input, context) => {
        const grantId = grantOf(context);
        const baseUrl = options.baseUrl?.();
        if (baseUrl === undefined) throw new DomainError('download_address_unknown', 'This installation knows no address an agent could download from.');

        // The same file of the same record asked for twice is one download.
        const wanted = new Map<string, FoundFile>();
        for (const entry of input.files) for (const found of await filesOf(context, entry)) wanted.set(JSON.stringify(found.spec), found);
        if (wanted.size > MAX_FILES_PER_DOWNLOAD) {
          throw new DomainError('too_many_files', `These are ${wanted.size} files; one download takes at most ${MAX_FILES_PER_DOWNLOAD}. Ask for fewer at once.`);
        }

        const store = context.tx.get(AGENT_DOWNLOAD_STORE);
        if ((await store.countOpen(grantId, context.now)) >= MAX_OPEN_DOWNLOADS) {
          throw new DomainError('too_many_downloads', `There are ${MAX_OPEN_DOWNLOADS} open downloads already: finish one, end it with file.cancel_download, or wait until it ends.`);
        }
        const downloadId = randomUUID();
        const key = randomBytes(32).toString('base64url');
        const expiresAt = new Date(context.now.getTime() + AGENT_DOWNLOAD_MINUTES * 60_000);
        const found = [...wanted.values()];
        await store.create({ id: downloadId, grantId, keyHash: agentUploadKeyHash(key), createdAt: context.now, expiresAt, files: found.map(({ spec }) => spec) });
        const files = found.map(({ spec, file, part }, index) => ({
          number: index + 1,
          ...spec,
          fileId: file.id,
          fileName: file.originalName,
          mimeType: file.mimeType,
          size: file.size,
          sha256: file.sha256,
          ...part,
          url: `${baseUrl}/api/agent-downloads/${index + 1}`,
        }));
        // -f: a refusal ends with an error and leaves no file that looks like the document. A placeholder for the path, never the file name.
        const example = `curl -sS -f -o '/path/to/file' -H 'Authorization: Bearer ${key}' '${files[0]?.url ?? ''}'`;
        return { downloadId, key, expiresAt: expiresAt.toISOString(), files, example };
      },
    }),
  );

  registry.register(
    defineCommand({
      name: 'file.cancel_download',
      description: 'End a download address of file.request_download before its time: the key no longer works. Files already fetched are not called back. Only the agent that asked for it can end it.',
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
