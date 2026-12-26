/**
 * What the review page knows about the several files of a receipt (ADR-0065): the names of the files in the strip, the open or frozen state that decides
 * which button is offered, and the rules of arranging that the server enforces (a reason for each control that is off). Pure functions over `receipt.get`.
 */
import type { QueryClient } from '@tanstack/react-query';
import type { CommandOutput } from '../../api/client';
import { keepNote } from '../notes/noteCache';
import type { ReceiptDetail } from './receiptModel';
import { frozenReason } from './receiptModel';

export type ReceiptFile = ReceiptDetail['files'][number];
export type FileRole = ReceiptFile['role'];

/** Test doubles and old answers may lack the role: such a file is a page. */
export const roleOf = (file: Pick<ReceiptFile, 'role'> | { role?: undefined }): FileRole => file.role ?? 'page';

export interface FileLabel {
  readonly file: ReceiptFile;
  readonly role: FileRole;
  /** 1-based, counted among the files of the same role. */
  readonly number: number;
}

/** "Seite 1", "Seite 2", "Anlage 1" ...: pages and attachments are counted apart, in the order of the files. */
export function labelFiles(files: readonly ReceiptFile[]): FileLabel[] {
  let pages = 0;
  let attachments = 0;
  return files.map((file) => {
    const role = roleOf(file);
    if (role === 'page') pages += 1;
    else attachments += 1;
    return { file, role, number: role === 'page' ? pages : attachments };
  });
}

/**
 * What the person may do with the files of this receipt: add one while it is open, hand one in late once it is booked, imported or in booking, nothing
 * for a rejected, duplicate or merged one.
 */
export type FileMode = 'open' | 'late' | 'none';

export function fileModeOf(receipt: Pick<ReceiptDetail, 'status' | 'journalEntryId'> & Partial<Pick<ReceiptDetail, 'owedTaxEntryId'>>): FileMode {
  if (receipt.status === 'rejected' || receipt.status === 'duplicate') return 'none';
  return frozenReason(receipt) === undefined ? 'open' : 'late';
}

/** The values of the receipt come from a structured e-invoice: its file stays first and every other file is an attachment. */
export const isStructured = (receipt: Pick<ReceiptDetail, 'extraction'>): boolean => receipt.extraction?.method === 'structured';

export type ArrangeReason = 'first' | 'last' | 'structured' | 'attachmentFirst' | 'xmlRole' | 'firstRole' | 'onlyOne' | 'onlyAttachments';

export interface ArrangeFile {
  readonly fileId: string;
  readonly role: FileRole;
}

const isXml = (file: Pick<ReceiptFile, 'mimeType'>): boolean => file.mimeType === 'application/xml' || file.mimeType === 'text/xml';

/** The order after a move, with the roles the server's rules want: the first is a page, an XML file is a page only in the first place. */
export function normalised(files: readonly ReceiptFile[], order: readonly ArrangeFile[]): ArrangeFile[] {
  return order.map((entry, index) => {
    const file = files.find((candidate) => candidate.id === entry.fileId);
    if (index === 0) return { fileId: entry.fileId, role: 'page' };
    if (file !== undefined && isXml(file)) return { fileId: entry.fileId, role: 'attachment' };
    return entry;
  });
}

/** Why a file cannot move up or down, or undefined when it can. */
export function moveReason(receipt: Pick<ReceiptDetail, 'files' | 'extraction'>, index: number, direction: 'up' | 'down'): ArrangeReason | undefined {
  const { files } = receipt;
  if (direction === 'up' && index === 0) return 'first';
  if (direction === 'down' && index === files.length - 1) return 'last';
  const other = direction === 'up' ? index - 1 : index + 1;
  // A move that touches the first place: the first file of an e-invoice stays, and an attachment is no first file.
  if ((index === 0 || other === 0) && isStructured(receipt)) return 'structured';
  const entering = direction === 'up' ? files[index] : files[other];
  if ((index === 0 || other === 0) && entering !== undefined && roleOf(entering) === 'attachment') return 'attachmentFirst';
  return undefined;
}

/** Why the role of a file cannot be switched, or undefined when it can. */
export function roleReason(receipt: Pick<ReceiptDetail, 'files' | 'extraction'>, index: number): ArrangeReason | undefined {
  const file = receipt.files[index];
  if (file === undefined) return undefined;
  if (index === 0) return isStructured(receipt) ? 'structured' : 'firstRole';
  if (isStructured(receipt)) return 'structured';
  if (isXml(file)) return 'xmlRole';
  return undefined;
}

/** Why a file cannot be split off, or undefined when it can. */
export function detachReason(receipt: Pick<ReceiptDetail, 'files' | 'extraction'>, index: number): ArrangeReason | undefined {
  const { files } = receipt;
  if (files.length <= 1) return 'onlyOne';
  if (index === 0 && isStructured(receipt)) return 'structured';
  if (index === 0 && !files.slice(1).some((file) => roleOf(file) === 'page')) return 'onlyAttachments';
  return undefined;
}

/** What follows a change of the files: the receipt itself, the lists and the overview ask again; another receipt that was involved too. */
export async function refreshAfterFiles(client: QueryClient, receiptId: string, updated?: Omit<CommandOutput<'receipt.get'>, 'note' | 'noteVersion'>, alsoReceiptIds: readonly string[] = []): Promise<void> {
  // With another receipt involved, its note may have come along: read it again.
  if (updated !== undefined) keepNote(client, 'receipt.get', receiptId, updated, { noteChanged: alsoReceiptIds.length > 0 });
  const keys = [
    ['command', 'receipt.list'],
    ['command', 'overview.get'],
    ...(updated === undefined ? [['command', 'receipt.get', { id: receiptId }]] : []),
    ...alsoReceiptIds.map((id) => ['command', 'receipt.get', { id }]),
  ];
  await Promise.all(keys.map((queryKey) => client.invalidateQueries({ queryKey })));
}

/** The pages of a file that a receipt holds (ADR-0066), or undefined for the whole file. Older answers and test doubles may lack the fields. */
export function pageRangeOf(file: { readonly pageFrom?: number | null; readonly pageTo?: number | null }): { from: number; to: number } | undefined {
  const from = file.pageFrom ?? null;
  const to = file.pageTo ?? null;
  return from === null || to === null ? undefined : { from, to };
}

/** Translation key and values for "Seiten 3–4 von 7" / "Seite 3 von 7"; the total is left out while the viewer has not counted it. */
export function rangeLabelOf(
  range: { from: number; to: number },
  count: number | undefined,
): {
  key: 'rfiles.range.pages' | 'rfiles.range.page' | 'rfiles.range.pagesOnly' | 'rfiles.range.pageOnly';
  values: Record<string, number>;
} {
  const single = range.from === range.to;
  const key = single ? (count === undefined ? 'rfiles.range.pageOnly' : 'rfiles.range.page') : count === undefined ? 'rfiles.range.pagesOnly' : 'rfiles.range.pages';
  return {
    key,
    values: {
      from: range.from,
      to: range.to,
      ...(count !== undefined && { count }),
    },
  };
}
