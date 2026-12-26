/**
 * The note of a record (ADR-0075) lives in the answer of its `get`. Many commands answer with the record without the note, and their answer is written
 * into that cache: these helpers keep the note there. Nothing else in the cache is read again, so a page does not reload its form over a note.
 */
import type { QueryClient } from '@tanstack/react-query';

export type NoteKind = 'journal_entry' | 'receipt' | 'bank_transaction';

export interface NoteFields {
  readonly note: { text: string; updatedAt: string } | null;
  readonly noteVersion: number;
}

const getKey = (command: string, id: string) => ['command', command, { id }] as const;

/**
 * Writes the answer of another command into the cache of `get`, with the note that is there. Where nothing is cached, or the command changes
 * the note itself (`noteChanged`), the record is read again. Returns what was written.
 */
export function keepNote<T extends object>(client: QueryClient, command: 'receipt.get' | 'journal.get', id: string, output: T, options: { readonly noteChanged?: boolean } = {}): T & NoteFields {
  const queryKey = getKey(command, id);
  const cached = client.getQueryData<Partial<NoteFields>>(queryKey);
  const value = { ...output, note: cached?.note ?? null, noteVersion: cached?.noteVersion ?? 0 };
  client.setQueryData(queryKey, value);
  if (cached === undefined || options.noteChanged === true) void client.invalidateQueries({ queryKey, exact: true });
  return value;
}

/** The same for a bank movement, whose `get` answers `{ transaction }`. */
export function keepTransactionNote<T extends object>(client: QueryClient, id: string, transaction: T): void {
  const queryKey = getKey('bank_transaction.get', id);
  const cached = client.getQueryData<{ transaction: Partial<NoteFields> }>(queryKey)?.transaction;
  client.setQueryData(queryKey, { transaction: { ...transaction, note: cached?.note ?? null, noteVersion: cached?.noteVersion ?? 0 } });
  if (cached === undefined) void client.invalidateQueries({ queryKey, exact: true });
}

const GET = { journal_entry: 'journal.get', receipt: 'receipt.get', bank_transaction: 'bank_transaction.get' } as const;

/** Puts a note that the server answered into the cached record, in place. A read that is still under way would bring the older note: it is dropped. */
export async function writeNote(client: QueryClient, kind: NoteKind, id: string, { note, noteVersion }: NoteFields): Promise<void> {
  const queryKey = getKey(GET[kind], id);
  await client.cancelQueries({ queryKey, exact: true });
  client.setQueryData<object>(queryKey, (old) => {
    if (old === undefined) return old;
    if (kind === 'bank_transaction' && 'transaction' in old && typeof old.transaction === 'object') return { ...old, transaction: { ...old.transaction, note, noteVersion } };
    return { ...old, note, noteVersion };
  });
}

/** The lists show a mark with the note; the journal also marks the entry of a receipt with one. */
export async function refreshNoteLists(client: QueryClient, kind: NoteKind): Promise<void> {
  const lists = kind === 'journal_entry' ? ['journal.list'] : kind === 'receipt' ? ['receipt.list', 'journal.list'] : ['bank_transaction.list'];
  await Promise.all(lists.map((command) => client.invalidateQueries({ queryKey: ['command', command] })));
}
